// Windows-only engine fixture. A disposable parent owns the grants, keys and
// cache directories. The installed app and its Windows credentials stay untouched.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart' show sha256;
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_inbox.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/offline_discussions.dart';

import '../../../scripts/support/https-client.dart' show LoopbackGrant;

class _LabKeys implements OfflineCacheKeyStore {
  final String key;
  _LabKeys(this.key);

  @override
  Future<String> readCacheKey() async => key;
  @override
  Future<Directory> cacheDirectory() async => Directory.current;
  @override
  Future<void> replaceCacheKey(String value) =>
      throw StateError('Unexpected key replacement');
  @override
  Future<void> removeCacheKey() => throw StateError('Unexpected key removal');
}

void check(bool value) {
  if (!value) throw StateError('Queue check failed');
}

String hash(Object value) =>
    sha256.convert(utf8.encode(jsonEncode(value))).toString();

Future<void> signal(Json data) async {
  stdout.writeln(jsonEncode(data));
  await stdout.flush();
}

Future<void> until(bool Function() ready) async {
  final watch = Stopwatch()..start();
  while (!ready()) {
    check(watch.elapsed < const Duration(seconds: 12));
    await Future<void>.delayed(const Duration(milliseconds: 25));
  }
}

// Inspect the same model and paged mailbox as the UI. Cold starts refresh
// the snapshot. A second stream independently checks replay from the last
// observed cursor, supplied by the harness and never written to the cache.
Future<Json> projection(AgencyModel model, int prior, int count) async {
  final head = model.snapshot['eventCursor'] as int;
  final box = model.inbox;
  await box.open();
  final replies = <InboxRow>[];
  for (;;) {
    await until(() => !box.busy);
    check(box.error.isEmpty && box.connected && box.newestFirst);
    replies.addAll(box.items);
    if (!box.hasMore) break;
    check(replies.length < count);
    await box.nextPage();
  }
  check(
    replies.length == count &&
        replies.every(
          (r) => r.kind == 'result' && r.threadId == model.threadId,
        ),
  );
  final runs = model.list('runs');
  final messages = model.list('messages');
  final usage = model.list('usage');
  check(
    runs.length == count &&
        messages.length == 2 * count &&
        usage.length == count &&
        model.list('jobs').length == count &&
        model.pendingApprovals.isEmpty,
  );
  final data = [
    [
      for (final r in runs)
        [r['id'], r['state'], r['invocations'], (r['spentUsd'] * 1e6).round()],
    ],
    [
      for (final m in messages) [m['id'], m['content']],
    ],
    [
      for (final u in usage)
        [u['id'], u['runId'], u['jobId'], u['inputTokens'], u['outputTokens']],
    ],
    [
      for (final c in replies.reversed)
        [c.id, c.taskId, c.sourceMessageId, c.body],
    ],
  ];
  final events = <int>[];
  await for (final id in model.agencyApi!.events(model.roomId, prior)) {
    check(id > (events.isEmpty ? prior : events.last) && id <= head);
    events.add(id);
    if (id == head) break;
  }
  check(events.isNotEmpty && events.last == head);
  return {
    'prior': prior,
    'head': head,
    'events': events.length,
    'replay': hash(events),
    'projection': hash(data),
  };
}

Future<void> exercise() async {
  final root = Directory.current;
  check(
    Platform.isWindows &&
        root.resolveSymbolicLinksSync() == root.path &&
        RegExp(r'^polyloquy-oidc-lab-[a-zA-Z0-9]{6}$')
            .hasMatch(root.parent.uri.pathSegments.reversed.elementAt(1)) &&
        [
          'reader-0',
          'reader-1',
        ].contains(root.uri.pathSegments.reversed.elementAt(1)),
  );
  final input = StreamIterator(
    stdin.transform(utf8.decoder).transform(const LineSplitter()),
  );
  Future<Json> receive() async {
    check(await input.moveNext() && input.current.length < 16384);
    return jsonDecode(input.current) as Json;
  }

  final config = await receive();
  final auth = LoopbackGrant(config);
  final pair = auth.pairing;
  check(
    !pair.testLoopback &&
        pair.platform == 'windows' &&
        pair.origin.scheme == 'https',
  );
  SecurityContext.defaultContext.setTrustedCertificatesBytes(
    utf8.encode(config['cert'] as String),
  );
  final cache = EncryptedDiscussionCache(
    _LabKeys(config['key'] as String),
    pair,
  );
  final model = AgencyModel();
  final room = config['room'] as String, thread = config['thread'] as String;
  var draft = config['draft'] as String;
  final turn = config['turn'] as int;
  final pending = config['pending'] == true;
  try {
    final saved = await cache.read();
    if (turn == 0) {
      check(saved.isEmpty);
    } else {
      final entry = saved.single;
      check(
        entry.roomId == room &&
            entry.threadId == thread &&
            entry.draft == draft &&
            entry.hasUnconfirmedWrite == pending &&
            entry.messages.length == (turn - 1) * 16,
      );
      check(entry.forOfflineReading().inbox == null);
    }
    await model.connectSecure(auth, cache: cache);
    final session = await model.agencyApi!.request('/api/session');
    pair.verifySession(session);
    check(
      session['deviceId'] == config['device'] && model.inbox.pending == null,
    );
    await model.selectRoom(room);
    check(model.inbox.pending == null && !model.inbox.canRetryPending);
    await model.selectThread(thread);
    check(
      model.connected &&
          model.roomId == room &&
          model.threadId == thread &&
          model.mockAgents.length == 8 &&
          model.discussionCacheWarning == null,
    );
    final box = model.inbox;
    if (turn == 0) {
      model.setDraft(draft);
    } else {
      check(model.draft == draft && (box.pending != null) == pending);
      if (pending) {
        check(box.pending!.body == 'Independent bounded batch $turn');
        if (turn.isEven) check(box.draft.body == 'New draft $turn');
      }
      await signal(await projection(model, config['prior'] as int, turn * 8));
      if (turn == 3) {
        // The parent stops the agency after both independent reads. Do not
        // call foreground or refresh. Only the retry timer may reconnect.
        final revision = model.snapshotRevision;
        await until(() => !model.connected);
        check(!box.connected && !box.canRetryPending && !await box.retrySend());
        check(
          model.hasDiscussionReading && model.list('messages').length == 48,
        );
        draft += ' edited offline';
        model.setDraft(draft);
        await model.waitForDiscussionCache();
        final offline = (await cache.read()).single;
        check(offline.draft == draft && offline.hasUnconfirmedWrite == pending);
        await signal({'offline': true});
        await until(
          () =>
              model.snapshotRevision > revision &&
              model.connected &&
              box.connected &&
              !model.refreshing &&
              !box.busy,
        );
        check(
          model.draft == draft &&
              box.canRetryPending == pending &&
              model.snapshot['eventCursor'] == config['head'],
        );
        await signal({'resumed': true});
      }
      final instruction = await receive();
      check(instruction['retry'] == pending && box.canRetryPending == pending);
      if (pending) {
        check(await box.retrySend());
        await until(() => !box.busy);
        check(box.pending == null);
        check(box.draft.body == (turn.isEven ? 'New draft $turn' : ''));
      }
    }
    await box.open(direction: 'outbox');
    await until(() => !box.busy && !model.refreshing);
    await model.waitForDiscussionCache();
    final latest = (await cache.read()).single;
    check(
      !latest.hasUnconfirmedWrite &&
          latest.draft == draft &&
          latest.messages.length == turn * 16,
    );
    check(
      box.error.isEmpty && box.pending == null && box.items.length == turn * 2,
    );
    final revision = model.snapshotRevision;
    await signal({'ready': true, 'cursor': model.snapshot['eventCursor']});
    final order = await receive();
    if (turn == 4) {
      check(order['finish'] == true);
      return;
    }
    final text = 'Independent bounded batch ${turn + 1}';
    final sender = order['send'] == true;
    if (sender) {
      final ids = (config['agents'] as List).cast<String>();
      check(box.setDraft(body: text, kind: 'work_request', agentIds: ids));
      check(!await box.send(body: text, kind: 'work_request', agentIds: ids));
      check(box.pending?.body == text);
    }
    // Both models must update without a manual foreground or refresh.
    await until(
      () =>
          model.snapshotRevision > revision &&
          !model.refreshing &&
          !box.busy &&
          box.items.length == turn * 2 + 1,
    );
    final row = box.items.first;
    check(
      row.body == text &&
          row.deliveries.length == 8 &&
          row.deliveries.every(
            (d) => d.task == null && d.status == 'delivered',
          ),
    );
    if (sender) {
      // A newer unsent edit must survive the original delivery's retry.
      if (turn.isOdd) {
        check(box.setDraft(body: 'New draft ${turn + 1}'));
      }
      model.suspendRunReview();
      check(!box.canRetryPending && !await box.retrySend());
    }
    await model.waitForDiscussionCache();
    final persisted = (await cache.read()).single;
    check(
      persisted.hasUnconfirmedWrite == sender &&
          persisted.draft == draft &&
          model.connected &&
          model.discussionCacheWarning == null,
    );
    await signal({
      'observed': row.id,
      'keyHash': sender ? hash(persisted.inbox!.requestKey!) : null,
    });
  } finally {
    model.dispose();
  }
}

Future<void> main() async {
  try {
    await exercise().timeout(const Duration(seconds: 70));
    await signal({'done': true});
    exit(0);
  } catch (_, trace) {
    final lines = RegExp(r'windows_queue\.dart:(\d+)')
        .allMatches('$trace')
        .take(3)
        .map((m) => m[1])
        .toList();
    await signal({'failed': lines});
    exit(1);
  }
}
