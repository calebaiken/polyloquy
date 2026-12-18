import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/offline_discussions.dart';
import 'package:polyloquy/session_authorization.dart';

import 'auth_support.dart';
import 'cache_credentials.dart';

const _room = '11111111-2222-4222-8222-333333333333';
const _thread = '22222222-3333-4333-8333-444444444444';
const _oldThread = '33333333-4444-4444-8444-555555555555';
const _otherThread = '66666666-7777-4777-8777-888888888888';
const _agent = '44444444-5555-4555-8555-666666666666';
const _run = '55555555-6666-4666-8666-777777777777';

class _Cache implements DiscussionCache {
  List<OfflineDiscussion> entries = [];
  Future<void> Function(List<OfflineDiscussion>)? beforeWrite;
  Future<void> Function()? beforeClear;
  int clears = 0;

  bool unreadable = false;

  @override
  Future<List<OfflineDiscussion>> read() async {
    if (unreadable) throw const OfflineCacheFailure();
    return entries;
  }

  @override
  Future<void> write(List<OfflineDiscussion> next) async {
    await beforeWrite?.call(next);
    entries = List.unmodifiable(next);
  }

  @override
  Future<void> clear() async {
    clears++;
    await beforeClear?.call();
    entries = [];
  }
}

class _Authorization implements AgencyAuthorization {
  @override
  final AgencyPairing pairing;
  _Authorization(String origin)
    : pairing = AgencyPairing.parse(
        jsonEncode(setupFields(origin: origin)),
        testLoopback: true,
      );

  @override
  Object get authorizationContext => 0;

  @override
  Future<AuthorizationStamp> authorize() async => AuthorizationStamp({
    ...pairing.bindingHeaders,
    'authorization': 'Bearer fixture',
  }, () {});

  @override
  void reject(int status) {}
}

class _Agency {
  final HttpServer server;
  final posts = <Json>[];
  int threadResponse = HttpStatus.ok;
  Future<void> Function()? beforeThreadRead;
  bool uncertain = false;
  bool conflict = false;
  final otherThreads = <String>[];
  _Agency(this.server);

  String get origin => 'http://127.0.0.1:${server.port}';

  Future<void> serve(HttpRequest request) async {
    final response = request.response;
    if (request.uri.path == '/api/events') {
      response.bufferOutput = false;
      response.headers.contentType = ContentType('text', 'event-stream');
      response.done.catchError((Object _) {});
      response.write(': connected\n\n');
      await response.flush();
      return;
    }
    response.headers.contentType = ContentType.json;
    final mailbox = request.uri.path.endsWith('/communications');
    if (mailbox && request.method == 'GET') {
      response.write('{"items":[],"limit":25,"hasMore":false,"nextCursor":0}');
      await response.close();
      return;
    }
    if (request.method == 'POST') {
      final body = jsonDecode(await utf8.decoder.bind(request).join()) as Json;
      posts.add(body);
      if (conflict) {
        response.statusCode = HttpStatus.conflict;
        response.write(
          '{"error":"Mock selection changed. Review the agents before sending again."}',
        );
      } else if (uncertain) {
        response.statusCode = HttpStatus.serviceUnavailable;
        response.write('{"error":"Receipt unavailable"}');
      } else if (mailbox) {
        response.write(
          jsonEncode({
            'id': _run,
            'roomId': _room,
            'threadId': body['threadId'],
            'body': body['body'],
            'kind': body['kind'],
            'recipientHuman': false,
            'sender': {'kind': 'human'},
            'recipientAgentIds': [
              for (final m in body['mentions']) m['agentId'],
            ],
          }),
        );
      } else {
        response.write(
          jsonEncode({
            'id': _run,
            'roomId': _room,
            'threadId': _thread,
            'requestKey': body['requestKey'],
            'mode': body['mode'],
            'participants': [
              for (final p in body['participants'] as List)
                {
                  'agentId': p['agentId'],
                  'agentVersion': p['expectedMockVersion'],
                  'modelId': 'mock',
                },
            ],
            'models': [
              {'id': 'mock', 'provider': 'mock'},
            ],
            'limits': body['limits'],
          }),
        );
      }
      await response.close();
      return;
    }
    final inRoom = request.uri.queryParameters['roomId'] == _room;
    final inThread = request.uri.queryParameters['threadId'] == _thread;
    if (inThread) await beforeThreadRead?.call();
    if (inThread && threadResponse != HttpStatus.ok) {
      response.statusCode = threadResponse;
      response.write('{"error":"Thread unavailable"}');
    } else {
      response.write(
        jsonEncode({
          'eventCursor': 1,
          'mockRunPreconditions': true,
          'rooms': [
            {'id': _room, 'name': 'Verified workspace'},
          ],
          'threads': [
            if (inRoom) ...[
              {'id': _thread, 'roomId': _room, 'title': 'Verified discussion'},
              for (final id in otherThreads)
                {'id': id, 'roomId': _room, 'title': 'Another discussion'},
              {
                'id': _otherThread,
                'roomId': _room,
                'title': 'Other discussion',
              },
            ],
          ],
          'agents': [
            if (inRoom)
              {
                'id': _agent,
                'version': 1,
                'roomId': _room,
                'enabled': true,
                'modelId': 'mock',
                'label': 'Agent',
              },
          ],
          'models': [
            {'id': 'mock', 'provider': 'mock', 'enabled': true},
          ],
          'messages': [
            if (inThread)
              {
                'id': 'message',
                'roomId': _room,
                'threadId': _thread,
                'origin': 'user',
                'kind': 'message',
                'status': 'complete',
                'content': 'Verified message',
                'attachment': 'Only the display fields may become offline data',
              },
          ],
          'runs': [],
          'approvals': [],
          'artifacts': [],
        }),
      );
    }
    await response.close();
  }
}

OfflineDiscussion _oldReading({
  String threadId = _thread,
  String draft = 'Protected unsent draft',
}) => OfflineDiscussion(
  roomId: _room,
  threadId: threadId,
  roomName: 'Cached workspace',
  threadTitle: 'Cached discussion',
  capturedAt: DateTime.now().toUtc().subtract(const Duration(days: 1)),
  messages: const [
    OfflineMessage(
      origin: 'user',
      kind: 'message',
      status: 'complete',
      content: 'Old reading',
    ),
  ],
  draft: draft,
);

void main() {
  late _Agency agency;
  late AgencyModel model;
  late _Cache cache;

  setUp(() async {
    agency = _Agency(await HttpServer.bind(InternetAddress.loopbackIPv4, 0));
    agency.server.listen(agency.serve);
    model = AgencyModel();
    cache = _Cache();
  });
  tearDown(() async {
    model.dispose();
    await model.waitForDiscussionCache();
    await agency.server.close(force: true);
  });

  Future<void> selectDiscussion(AgencyModel target) async {
    await target.connectSecure(_Authorization(agency.origin), cache: cache);
    await target.selectRoom(_room);
    await target.selectThread(_thread);
    await target.waitForDiscussionCache();
  }

  Future<bool> sendMail() async {
    final box = model.inbox;
    await box.open();
    box.setDraft(
      body: 'Check the result',
      kind: 'work_request',
      agentIds: [_agent],
    );
    return box.send(
      body: box.draft.body,
      kind: box.draft.kind,
      agentIds: box.draft.agentIds,
    );
  }

  test(
    'an Inbox retry and a run retry survive the same cold start separately',
    () async {
      await selectDiscussion(model);
      model.selectAgent(_agent);
      model.setDraft('Original run');
      agency.uncertain = true;
      await model.submit();
      expect(await sendMail(), isFalse);
      final original = agency.posts.last;
      expect(original['kind'], 'work_request');
      expect(original['requestKey'], isNot(agency.posts.first['requestKey']));
      model.inbox.setDraft(body: 'Separate note', kind: 'note');
      model.setDraft('Later discussion draft');
      await model.waitForDiscussionCache();
      expect(cache.entries.single.pending, isNotNull);
      expect(cache.entries.single.inbox!.requestKey, original['requestKey']);
      model.dispose();
      model = AgencyModel();
      await model.connectSecure(_Authorization(agency.origin), cache: cache);
      await model.selectRoom(_room);
      await model.selectThread(_otherThread);
      expect(model.inbox.draft.body, isEmpty);
      expect(model.inbox.pending, isNull);
      agency.threadResponse = 503;
      await model.selectThread(_thread);
      expect(model.inbox.setDraft(body: 'too early'), isFalse);
      expect(model.inbox.pending, isNull);
      agency.threadResponse = 200;
      agency.uncertain = false;
      await model.foreground();
      await model.inbox.open();
      expect(model.hasPendingSubmission, isTrue);
      expect(model.draft, 'Later discussion draft');
      expect(model.inbox.canRetryPending, isTrue);
      expect(model.inbox.draft.body, 'Separate note');
      expect(agency.posts, hasLength(2));
      expect(await model.inbox.retrySend(), isTrue);
      expect(agency.posts, hasLength(3));
      expect(agency.posts.last, original);
      await model.waitForDiscussionCache();
      expect(model.inbox.pending, isNull);
      expect(model.inbox.draft.body, 'Separate note');
      final stored = cache.entries.singleWhere((e) => e.threadId == _thread);
      expect(stored.inbox!.hasPending, isFalse);
      expect(stored.pending!.body, agency.posts.first);
      expect(stored.forOfflineReading().inbox, isNull);
      expect(stored.forOfflineReading().pending, isNull);
    },
  );

  test('resume blocks both retries until revalidation and forgets a revoked session', () async {
    final store = await cacheCredentialsFixture();
    final session = NativeSession(
      store,
      testLoopback: true,
      driverFactory: FakeAuthDriver.new,
      probe: (pairing, access, {revoke = false}) async =>
          sessionFixture(pairing),
      onInvalidated: model.clearConnection,
    );
    addTearDown(session.dispose);
    final pairing = _Authorization(agency.origin).pairing;
    await session.login(pairing);
    final protected = session.authenticatedDiscussionCache()!;
    await model.connectSecure(session, cache: protected);
    await model.selectRoom(_room);
    await model.selectThread(_thread);

    model.selectAgent(_agent);
    model.setDraft('Unconfirmed prompt');
    agency.uncertain = true;
    await model.submit();
    expect(await sendMail(), isFalse);
    model.setDraft('Newer discussion edit');
    model.inbox.setDraft(body: 'Newer inbox edit', kind: 'note');
    await model.waitForDiscussionCache();
    final saved = (await protected.read()).single;
    expect(saved.pending?.prompt, 'Unconfirmed prompt');
    expect(saved.inbox?.hasPending, isTrue);
    expect(saved.draft, 'Newer discussion edit');
    expect(model.canRetryPending, isTrue);
    expect(model.inbox.canRetryPending, isTrue);
    expect(agency.posts, hasLength(2));

    // Same order as the app's lifecycle handler. Keep this model alive.
    model.suspendRunReview();
    model.inbox.closeMailbox();
    final requested = Completer<void>(), release = Completer<void>();
    agency.threadResponse = HttpStatus.unauthorized;
    agency.beforeThreadRead = () async {
      if (!requested.isCompleted) requested.complete();
      await release.future;
    };
    var offeredRetry = false;
    void observe() {
      if (model.canRetryPending || model.inbox.canRetryPending) {
        offeredRetry = true;
      }
    }

    model.addListener(observe);
    model.inbox.addListener(observe);
    final resuming = model.foreground();
    try {
      await requested.future.timeout(const Duration(seconds: 5));
      expect(session.signedIn, isTrue);
      expect(model.connected, isFalse);
      expect(model.hasPendingSubmission, isTrue);
      await model.inbox.open();
      await model.retryPending();
      expect(await model.inbox.retrySend(), isFalse);
      expect(agency.posts, hasLength(2));
    } finally {
      release.complete();
    }
    await resuming;
    await session.waitForIdle();
    await model.waitForDiscussionCache();
    expect(session.signedIn, isFalse);
    expect(session.busy, isFalse);
    expect(session.cleanupWarning, isNull);
    expect(session.authenticatedDiscussionCache(), isNull);
    expect(store.value, isNull);
    expect(store.key, isNull);
    expect(await store.directory.list().isEmpty, isTrue);
    expect(model.snapshot, isEmpty);
    expect(model.hasPendingSubmission, isFalse);
    expect(model.inbox.pending, isNull);
    expect(model.draft, isEmpty);
    expect(model.inbox.draft.body, isEmpty);
    expect(offeredRetry, isFalse);

    // Even signing in again to the same scope must not resurrect either intent.
    agency.beforeThreadRead = null;
    agency.threadResponse = HttpStatus.ok;
    await session.login(pairing);
    await model.connectSecure(
      session,
      cache: session.authenticatedDiscussionCache(),
    );
    await model.selectRoom(_room);
    await model.selectThread(_thread);
    await model.inbox.open();
    expect(model.connected, isTrue);
    expect(model.hasPendingSubmission, isFalse);
    expect(model.inbox.pending, isNull);
    expect(model.draft, isEmpty);
    expect(model.inbox.draft.body, isEmpty);
    expect(offeredRetry, isFalse);
    expect(agency.posts, hasLength(2));
    await model.waitForDiscussionCache();
    await session.logout(revoke: false);
  });

  test(
    'confirmed delivery retires only the corresponding restored draft',
    () async {
      await selectDiscussion(model);
      agency.uncertain = true;
      expect(await sendMail(), isFalse);
      await model.waitForDiscussionCache();
      final original = agency.posts.single;
      model.clearConnection();
      agency.uncertain = false;
      await selectDiscussion(model);
      await model.inbox.open();
      expect(model.inbox.draft.body, 'Check the result');
      expect(await model.inbox.retrySend(), isTrue);
      expect(agency.posts, [original, original]);
      await model.waitForDiscussionCache();
      expect(model.inbox.draft.body, isEmpty);
      expect(cache.entries.single.inbox, isNull);
      await selectDiscussion(model);
      expect(model.inbox.pending, isNull);
      expect(model.inbox.draft.agentIds, isEmpty);
    },
  );

  test('a failed protected write never transmits a new delivery', () async {
    await selectDiscussion(model);
    cache.beforeWrite = (entries) async {
      if (entries.any((e) => e.inbox?.hasPending == true)) {
        throw const OfflineCacheFailure();
      }
    };
    expect(await sendMail(), isFalse);
    await model.waitForDiscussionCache();
    expect(agency.posts, isEmpty);
    expect(model.inbox.error, contains('Nothing was sent'));
    expect(model.inbox.draft.kind, 'work_request');
    expect(model.inbox.pending, isNull);
    expect(cache.entries.single.inbox!.hasPending, isFalse);
  });

  test(
    'a blocked Inbox write loses transport authority when the view changes',
    () async {
      await selectDiscussion(model);
      final began = Completer<void>(), release = Completer<void>();
      cache.beforeWrite = (entries) async {
        if (entries.any((e) => e.inbox?.hasPending == true)) {
          if (!began.isCompleted) began.complete();
          await release.future;
        }
      };
      final sent = sendMail();
      await began.future;
      expect(agency.posts, isEmpty);
      model.inbox.closeMailbox();
      release.complete();
      expect(await sent, isFalse);
      expect(agency.posts, isEmpty);
      await model.waitForDiscussionCache();
      expect(cache.entries.single.inbox!.hasPending, isTrue);
    },
  );

  test(
    'a denied scope removes both mailbox changes and the protected retry',
    () async {
      await selectDiscussion(model);
      agency.uncertain = true;
      await sendMail();
      await model.waitForDiscussionCache();
      agency.threadResponse = 403;
      await model.refresh();
      await model.waitForDiscussionCache();
      expect(cache.entries, isEmpty);
      agency.threadResponse = 200;
      await selectDiscussion(model);
      expect(model.inbox.draft.body, isEmpty);
      expect(model.inbox.pending, isNull);
      expect(agency.posts, hasLength(1));
    },
  );

  test(
    'stored drafts require a successful read of the exact discussion',
    () async {
      cache.entries = [_oldReading(), _oldReading(threadId: _oldThread)];
      await model.connectSecure(_Authorization(agency.origin), cache: cache);
      expect(model.draft, isEmpty);
      expect(model.list('messages'), isEmpty);

      await model.selectRoom(_room);
      await model.waitForDiscussionCache();
      expect(cache.entries.map((entry) => entry.threadId), [_thread]);
      expect(model.draft, isEmpty);
      agency.threadResponse = HttpStatus.serviceUnavailable;
      await model.selectThread(_thread);
      expect(model.draft, isEmpty);
      expect(model.connected, isFalse);
      expect(model.canSubmit, isFalse);

      agency.threadResponse = HttpStatus.ok;
      await model.refresh();
      await model.waitForDiscussionCache();
      expect(model.draft, 'Protected unsent draft');
      expect(model.list('messages').single['content'], 'Verified message');
      expect(cache.entries.single.messages.single.content, 'Verified message');
      final capture = cache.entries.single.capturedAt;
      model.setDraft('Edited draft');
      await model.waitForDiscussionCache();
      expect(cache.entries.single.draft, 'Edited draft');
      expect(cache.entries.single.capturedAt, capture);
      expect(agency.posts, isEmpty);
    },
  );

  test(
    'removes the stored draft before any submission reaches the server',
    () async {
      await selectDiscussion(model);
      model.selectAgent(_agent);
      model.setDraft('Run this once');
      await model.waitForDiscussionCache();
      expect(cache.entries.single.draft, 'Run this once');

      final started = Completer<void>(), permit = Completer<void>();
      cache.beforeWrite = (entries) async {
        expect(entries.single.draft, isEmpty);
        if (!started.isCompleted) started.complete();
        await permit.future;
      };
      agency.uncertain = true;
      final submitted = model.submit();
      try {
        await started.future.timeout(const Duration(seconds: 3));
        expect(agency.posts, isEmpty);
        expect(cache.entries.single.draft, 'Run this once');
      } finally {
        permit.complete();
      }
      await submitted;
      expect(agency.posts, hasLength(1));
      expect(model.hasPendingSubmission, isTrue);
      expect(cache.entries.single.draft, isEmpty);
      cache.beforeWrite = null;

      // Simulate losing the in-process pending record. A new model must not
      // offer the old text under a new request key.
      model.clearConnection();
      final reopened = AgencyModel();
      try {
        await selectDiscussion(reopened);
        reopened.selectAgent(_agent);
        expect(reopened.draft, isEmpty);
        expect(reopened.hasPendingSubmission, isTrue);
        expect(reopened.pendingPrompt, 'Run this once');
        expect(reopened.canSubmit, isFalse);
        expect(agency.posts, hasLength(1));
      } finally {
        reopened.dispose();
      }
    },
  );

  test(
    'a new unsent draft survives reconnect, uncertain retry and cold reopen',
    () async {
      const pending = 'Earlier request with a missing receipt';
      const newer = 'Independent unsent draft written offline';
      const deadline = Duration(seconds: 3);
      await selectDiscussion(model);
      model.selectAgent(_agent);
      model.setDraft(pending);
      await model.waitForDiscussionCache();
      agency.uncertain = true;
      await model.submit();
      final original = agency.posts.single;
      expect(original['prompt'], pending);
      expect(model.pendingPrompt, pending);
      expect(cache.entries.single.draft, isEmpty);

      final firstWrite = Completer<void>(), releaseFirst = Completer<void>();
      final writtenDrafts = <String>[];
      cache.beforeWrite = (entries) async {
        writtenDrafts.add(entries.single.draft);
        if (firstWrite.isCompleted) return;
        firstWrite.complete();
        await releaseFirst.future;
      };
      try {
        await model.refresh();
        await firstWrite.future.timeout(deadline);
        agency.threadResponse = HttpStatus.serviceUnavailable;
        await model.refresh();
        expect(model.connected, isFalse);
        model.setDraft(newer);
        agency.threadResponse = HttpStatus.ok;
        await model.foreground();
        expect(model.connected, isTrue);
        expect(cache.entries.single.draft, isEmpty);
        expect(agency.posts, [original]);
      } finally {
        releaseFirst.complete();
      }
      await model.waitForDiscussionCache();
      expect(writtenDrafts, isNot(contains(pending)));
      expect(cache.entries.single.draft, newer);

      final retryWrite = Completer<String>(), releaseRetry = Completer<void>();
      cache.beforeWrite = (entries) async {
        if (retryWrite.isCompleted) return;
        retryWrite.complete(entries.single.draft);
        await releaseRetry.future;
      };
      final retried = model.retryPending();
      try {
        expect(await retryWrite.future.timeout(deadline), newer);
        expect(agency.posts, [original]);
      } finally {
        releaseRetry.complete();
      }
      await retried;
      await model.waitForDiscussionCache();
      expect(agency.posts, [original, original]);
      expect(model.pendingPrompt, pending);
      expect(cache.entries.single.draft, newer);
      cache.beforeWrite = null;

      final previous = model;
      model = AgencyModel();
      previous.dispose();
      await previous.waitForDiscussionCache();
      await model.connectSecure(_Authorization(agency.origin), cache: cache);
      await model.selectRoom(_room);
      await model.selectThread(_otherThread);
      expect(model.connected, isTrue);
      expect(model.draft, isEmpty);
      agency.threadResponse = HttpStatus.serviceUnavailable;
      await model.selectThread(_thread);
      expect(model.draft, isEmpty);
      agency.threadResponse = HttpStatus.ok;
      await model.foreground();
      expect(model.draft, newer);
      expect(model.hasPendingSubmission, isTrue);
      expect(model.pendingPrompt, pending);
      expect(agency.posts, [original, original]);
      agency.uncertain = false;
      await model.retryPending();
      await model.waitForDiscussionCache();
      expect(agency.posts, [original, original, original]);
      expect(model.hasPendingSubmission, isFalse);
      expect(model.draft, newer);
      await selectDiscussion(model);
      expect(model.hasPendingSubmission, isFalse);
      expect(model.draft, newer);
      expect(agency.posts, hasLength(3));
    },
  );

  test(
    'uncertain cache writes prevent sending and require explicit retry',
    () async {
      await selectDiscussion(model);
      model.selectAgent(_agent);
      model.setDraft('Do not send until local storage is safe');
      await model.waitForDiscussionCache();
      cache.beforeWrite = (_) async =>
          throw const FileSystemException('fixture');

      await model.submit();
      expect(agency.posts, isEmpty);
      expect(model.hasPendingSubmission, isTrue);
      expect(model.error, contains('Request has not been sent'));
      expect(model.discussionCacheWarning, isNotNull);

      cache.beforeWrite = null;
      await model.refresh();
      await model.waitForDiscussionCache();
      expect(agency.posts, isEmpty);
      await model.retryPending();
      expect(agency.posts, hasLength(1));
      expect(model.hasPendingSubmission, isFalse);
      expect(model.draft, isEmpty);
      expect(model.discussionCacheWarning, isNull);
    },
  );

  Future<void> loseReceipt() async {
    await selectDiscussion(model);
    model.selectAgent(_agent);
    model.setDraft('Exact submitted prompt');
    agency.uncertain = true;
    await model.submit();
    await model.waitForDiscussionCache();
    expect(cache.entries.single.pending!.body, agency.posts.single);
  }

  test(
    'offline edit before verified scope selection preserves dormant retry',
    () async {
      await loseReceipt();
      final original = agency.posts.single;
      model.clearConnection();
      await model.connectSecure(_Authorization(agency.origin), cache: cache);
      await model.selectRoom(_room);
      agency.threadResponse = HttpStatus.serviceUnavailable;
      await model.selectThread(_thread);
      expect(model.hasPendingSubmission, isFalse);
      model.setDraft('New offline idea');
      await model.waitForDiscussionCache();
      expect(cache.entries.single.draft, 'New offline idea');
      expect(cache.entries.single.pending!.body, original);
      agency.threadResponse = HttpStatus.ok;
      await model.foreground();
      expect(model.pendingPrompt, original['prompt']);
      expect(model.draft, 'New offline idea');
      model.suspendRunReview();
      await model.retryPending();
      expect(agency.posts, [original]);
      await model.foreground();
      agency.conflict = true;
      await model.retryPending();
      expect(agency.posts, [original, original]);
      expect(model.draft, 'New offline idea');
      expect(model.hasPendingSubmission, isFalse);
    },
  );

  test(
    'profile conflict after restart returns the original for a new review',
    () async {
      await loseReceipt();
      await selectDiscussion(model);
      agency.conflict = true;
      await model.retryPending();
      await model.waitForDiscussionCache();
      expect(model.hasPendingSubmission, isFalse);
      expect(model.draft, 'Exact submitted prompt');
      expect(cache.entries.single.pending, isNull);
      expect(cache.entries.single.draft, model.draft);
      expect(agency.posts.last, agency.posts.first);
    },
  );

  test(
    'an unreadable cache cannot be silently overwritten by an empty session',
    () async {
      await loseReceipt();
      final previous = cache.entries.single.pending!.requestKey;
      cache.unreadable = true;
      await selectDiscussion(model);
      model.selectAgent(_agent);
      model.setDraft('Should stay blocked');
      expect(model.discussionCacheWarning, isNotNull);
      expect(model.canSubmit, isFalse);
      await model.submit();
      await model.waitForDiscussionCache();
      expect(agency.posts, hasLength(1));
      expect(cache.entries.single.pending!.requestKey, previous);
      cache.unreadable = false;
      await selectDiscussion(model);
      expect(model.hasPendingSubmission, isTrue);
    },
  );

  test(
    'eight unconfirmed runs survive navigation and prevent a ninth submission',
    () async {
      agency.otherThreads.addAll(
        List.generate(7, (i) => 'aaaaaaa$i-1111-4111-8111-111111111111'),
      );
      await loseReceipt();
      for (final id in agency.otherThreads) {
        await model.selectThread(id);
        model.selectAgent(_agent);
        model.setDraft('Test $id');
        await model.submit();
        expect(model.hasPendingSubmission, isTrue);
      }
      await model.waitForDiscussionCache();
      final keys = cache.entries.map((e) => e.pending!.requestKey).toSet();
      expect(keys, hasLength(8));
      await selectDiscussion(model);
      await model.selectThread(_otherThread);
      model.selectAgent(_agent);
      model.setDraft('Another task');
      expect(model.pendingLimitReached, isTrue);
      await model.submit();
      await model.waitForDiscussionCache();
      expect(agency.posts, hasLength(8));
      expect(cache.entries.map((e) => e.pending!.requestKey).toSet(), keys);
      await model.selectThread(_thread);
      agency.uncertain = false;
      await model.retryPending();
      expect(agency.posts.last, agency.posts.first);
      await model.selectThread(_otherThread);
      expect(model.canSubmit, isTrue);
    },
  );

  test(
    'verified denial retires the in-memory retry as well as the file',
    () async {
      await loseReceipt();
      agency.threadResponse = HttpStatus.forbidden;
      await model.refresh();
      await model.waitForDiscussionCache();
      expect(cache.entries, isEmpty);
      agency.threadResponse = HttpStatus.ok;
      await model.foreground();
      await model.selectRoom(_room);
      await model.selectThread(_thread);
      expect(model.hasPendingSubmission, isFalse);
      expect(model.draft, isEmpty);
      expect(agency.posts, hasLength(1));
    },
  );

  test('authoritative scope denial clears stored readings', () async {
    await selectDiscussion(model);
    model.setDraft('Withdrawn scope draft');
    await model.waitForDiscussionCache();
    expect(cache.entries.single.draft, 'Withdrawn scope draft');

    agency.threadResponse = HttpStatus.forbidden;
    await model.refresh();
    await model.waitForDiscussionCache();
    expect(cache.clears, 1);
    expect(cache.entries, isEmpty);
    expect(model.draft, isEmpty);
    expect(model.canSubmit, isFalse);
    expect(agency.posts, isEmpty);
  });

  test(
    'a successful directory omission purges stale cache if rewrite fails',
    () async {
      cache.entries = [_oldReading(), _oldReading(threadId: _oldThread)];
      await model.connectSecure(_Authorization(agency.origin), cache: cache);
      expect(model.connected, isTrue);
      final clearing = Completer<void>(), permit = Completer<void>();
      cache.beforeWrite = (entries) async {
        expect(entries.map((entry) => entry.threadId), [_thread]);
        throw const FileSystemException('Cannot rewrite fixture');
      };
      cache.beforeClear = () async {
        clearing.complete();
        await permit.future;
      };

      final selected = model.selectRoom(_room);
      try {
        await clearing.future.timeout(const Duration(seconds: 3));
        expect(cache.entries.map((entry) => entry.threadId), [
          _thread,
          _oldThread,
        ]);
        expect(model.connected, isFalse);
        expect(model.list('threads'), isEmpty);
        model.clearConnection();
      } finally {
        permit.complete();
      }
      await selected;
      await model.waitForDiscussionCache();
      expect(cache.clears, 1);
      expect(cache.entries, isEmpty);
      expect(model.agencyApi, isNull);
      expect(model.snapshot, isEmpty);
      expect(model.connected, isFalse);
      expect(agency.posts, isEmpty);
    },
  );

  test(
    'clearing a connection during local suppression prevents its POST',
    () async {
      await selectDiscussion(model);
      model.selectAgent(_agent);
      model.setDraft('Pending local flush');
      await model.waitForDiscussionCache();
      final started = Completer<void>(), permit = Completer<void>();
      cache.beforeWrite = (_) async {
        if (!started.isCompleted) started.complete();
        await permit.future;
      };

      final submitted = model.submit();
      try {
        await started.future.timeout(const Duration(seconds: 3));
        model.clearConnection();
      } finally {
        permit.complete();
      }
      await submitted;
      expect(agency.posts, isEmpty);
      expect(model.agencyApi, isNull);
      expect(model.hasPendingSubmission, isFalse);
    },
  );
}
