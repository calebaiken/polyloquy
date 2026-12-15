import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/offline_discussions.dart';
import 'package:polyloquy/session_authorization.dart';

import 'auth_support.dart';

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

  @override
  Future<List<OfflineDiscussion>> read() async => entries;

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
  bool uncertain = false;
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
    if (request.method == 'POST') {
      final body = jsonDecode(await utf8.decoder.bind(request).join()) as Json;
      posts.add(body);
      if (uncertain) {
        response.statusCode = HttpStatus.serviceUnavailable;
        response.write('{"error":"Receipt unavailable"}');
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
        expect(reopened.hasPendingSubmission, isFalse);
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
      expect(model.hasPendingSubmission, isFalse);
      expect(agency.posts, [original, original]);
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
