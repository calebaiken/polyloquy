// Windows test process. Only the parent lab supplies synthetic records via pipes.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/native_session.dart';

import '../test/auth_support.dart';

final _input = StreamIterator(
  stdin.transform(utf8.decoder).transform(const LineSplitter()),
);

void check(bool value) {
  if (!value) throw StateError('Windows restart check failed');
}

Future<Json> receive() async {
  check(await _input.moveNext() && _input.current.length <= 16384);
  return jsonDecode(_input.current) as Json;
}

Future<void> signal(String phase) async {
  stdout.writeln('POLYLOQUY:$phase');
  await stdout.flush();
}

// No manual refresh during these waits. Only an event, a save's normal
// readback, or the model's reconnect timer can advance this projection.
Future<void> exerciseLiveEdits(
  AgencyModel model,
  bool peer,
  String draft,
) async {
  final agent = model.mockAgents.values.single;
  final api = model.agencyApi!;
  check(agent.version == 1 && !model.hasPendingSubmission);
  bool sees(int version, String label) {
    final current = model.mockAgents[agent.id];
    return model.connected &&
        !model.refreshing &&
        !model.busy &&
        current?.version == version &&
        current?.label == label;
  }

  Future<void> until(bool Function() matches) async {
    final watch = Stopwatch()..start();
    while (!matches()) {
      check(watch.elapsed < const Duration(seconds: 15));
      await Future<void>.delayed(const Duration(milliseconds: 20));
    }
  }

  Future<AgentProfileSave> edit(int version, String label) =>
      model.saveAgentProfile(
        binding: api,
        room: model.roomId,
        agentId: agent.id,
        expectedVersion: version,
        label: label,
        role: 'Observer',
        responsibilities: '',
        context: '',
        enabled: true,
      );

  await signal('watching');
  check((await receive())['race'] == true);
  final outcome = await edit(1, peer ? 'Peer choice' : 'Writer choice');
  check(outcome == AgentProfileSave.saved || outcome == AgentProfileSave.stale);
  await signal(outcome == AgentProfileSave.saved ? 'saved' : 'conflict');
  final winner = (await receive())['winner'] as String;
  await until(() => sees(2, winner));
  await signal('same-version');
  if (peer) {
    await until(() => !model.connected);
    check(
      model.draft == draft &&
          !model.canSubmit &&
          !model.canEditAgent(api, model.roomId, agent.id),
    );
    await signal('disconnected');
    await until(() => sees(3, 'While disconnected'));
    check(model.draft == draft);
    await signal('caught-up');
    check((await receive())['publish'] == true);
    check(await edit(3, 'Shared observer') == AgentProfileSave.saved);
  } else {
    check((await receive())['publish'] == true);
    check(await edit(2, 'While disconnected') == AgentProfileSave.saved);
    await signal('edited');
  }
  await until(() => sees(4, 'Shared observer'));
  check(model.draft == (peer ? draft : '') && !model.hasPendingSubmission);
  await signal('live');
  if (!peer) check((await receive())['submit'] == true);
}

Future<void> expectDenied(Future<Object?> Function() work) async {
  try {
    await work();
  } on AuthFailure {
    return;
  }
  throw StateError('Unexpected authority');
}

Future<void> run() async {
  final config = await receive();
  final phase = config['phase'] as String;
  final id = config['id'] as String;
  check(Platform.isWindows && RegExp(r'^[a-f0-9]{32}$').hasMatch(id));
  final root = Directory.current;
  check(
    root.resolveSymbolicLinksSync() == root.path &&
        root.path.endsWith('\\polyloquy-restart-$id'),
  );
  final peer = config['peer'] == true;
  final vault = WindowsCredentialStore.forTest(
    peer ? 'Polyloquy.test.$id-peer' : 'Polyloquy.test.$id',
    '${root.path}/${peer ? 'peer' : 'session'}.lock',
  );
  if (phase == 'contend') {
    await expectDenied(vault.open);
    await expectDenied(vault.read);
    await expectDenied(vault.readCacheKey);
    await signal('excluded');
    return;
  }
  final pairing = AgencyPairing.parse(
    jsonEncode(config['setup']),
    testLoopback: true,
  );
  check(
    pairing.platform == 'windows' &&
        pairing.origin.scheme == 'http' &&
        pairing.origin.host == '127.0.0.1' &&
        pairing.issuer.host == '127.0.0.1',
  );
  final driver = FakeAuthDriver(pairing);
  final session = NativeSession(
    vault,
    testLoopback: true,
    driverFactory: (saved) {
      check(saved.namespace == pairing.namespace);
      return driver;
    },
  );
  Future<void> empty() async {
    check(
      await vault.read() == null &&
          await vault.readCacheKey() == null &&
          await (await vault.cacheDirectory()).list().isEmpty,
    );
  }

  try {
    await vault.open();
    if (phase == 'cleanup') {
      await session.logout(revoke: false);
      await empty();
      await signal('cleared');
      return;
    }
    if (phase == 'verify') {
      await empty();
      check((await session.readSavedDiscussions()).isEmpty);
      await expectDenied(session.restore);
      check(
        driver.refreshCalls == 0 && driver.loginCalls == 0 && !session.signedIn,
      );
      await signal('empty');
      return;
    }
    final room = config['room'] as String;
    final thread = config['thread'] as String;
    final draft = config['draft'] as String;
    final prompt = config['prompt'] as String;
    if (phase == 'write' || phase == 'peer-initial') {
      await empty();
      await signal('vacant');
      final grant = await receive();
      driver.onLogin = () async => tokenFixture(
        pairing,
        access: grant['access'] as String,
        refresh: grant['next'] as String,
      );
      await session.login(pairing);
      check(driver.loginCalls == 1 && driver.refreshCalls == 0);
    } else {
      check(
        phase == 'restore' ||
            phase == 'revoke' ||
            phase == 'peer-read' ||
            phase == 'peer-final',
      );
      final old = await vault.read();
      final saved = (await session.readSavedDiscussions()).singleWhere(
        (d) => d.threadId == thread,
      );
      check(
        saved.roomId == room &&
            saved.threadId == thread &&
            saved.draft == draft &&
            saved.pending == null &&
            (phase == 'peer-read'
                ? saved.messages.isEmpty
                : saved.messages.first.content == prompt) &&
            !session.signedIn &&
            session.authenticatedDiscussionCache() == null,
      );
      if (phase == 'revoke' || phase == 'peer-final') {
        check(
          saved.messages.length == 2 &&
              saved.messages.last.content == config['reply'],
        );
      }
      await expectDenied(session.authorize);
      check(
        old != null &&
            await vault.read() == old &&
            driver.loginCalls == 0 &&
            driver.refreshCalls == 0,
      );
      await signal('offline');
      final grant = await receive();
      driver.onRefresh = (previous) async {
        final record = jsonDecode((await vault.read())!) as Json;
        check(
          previous == grant['previous'] &&
              record['phase'] == 'rotating' &&
              !record.containsKey('refresh'),
        );
        return tokenFixture(
          pairing,
          access: grant['access'] as String,
          refresh: grant['next'] as String,
        );
      };
      if (phase == 'revoke') {
        try {
          await session.restore();
          throw StateError('Revoked installation reconnected');
        } on AuthFailure catch (error) {
          check(error.code == 'agency_status_401');
        }
        check(
          !session.signedIn &&
              driver.refreshCalls == 1 &&
              await vault.readCacheKey() == null &&
              await (await vault.cacheDirectory()).list().isEmpty,
        );
        await expectDenied(session.readSavedDiscussions);
        await expectDenied(session.authorize);
        await expectDenied(session.restore);
        check(driver.refreshCalls == 1);
        await signal('purged');
        check((await receive())['signOut'] == true);
        await session.logout(revoke: false);
        await empty();
        await signal('signed-out');
        return;
      }
      await session.restore();
      check(
        driver.refreshCalls == 1 &&
            driver.loginCalls == 0 &&
            jsonDecode((await vault.read())!)['refresh'] == grant['next'],
      );
    }
    final model = AgencyModel();
    try {
      final cache = session.authenticatedDiscussionCache()!;
      await model.connectSecure(session, cache: cache);
      check(model.connected && model.draft.isEmpty);
      await model.selectRoom(room);
      await model.selectThread(config['other'] as String);
      check(
        model.connected && model.draft.isEmpty && !model.hasPendingSubmission,
      );
      await model.selectThread(thread);
      check(
        model.connected && model.hasPendingSubmission == (phase == 'restore'),
      );
      if (peer) {
        if (phase == 'peer-initial') {
          check(
            model.draft.isEmpty &&
                model.list('messages').isEmpty &&
                model.list('runs').isEmpty,
          );
          model.setDraft(draft);
        } else {
          check(model.draft == draft);
        }
      }
      if (config['live'] == true &&
          (phase == 'write' || phase == 'peer-initial')) {
        await exerciseLiveEdits(model, peer, draft);
      }
      if (config['live'] == true) {
        final current = model.mockAgents.values.single;
        check(current.version == 4 && current.label == 'Shared observer');
      }
      if (phase == 'write') {
        model.selectAgent(model.mockAgents.keys.single);
        model.setDraft(prompt);
        check(model.canSubmit);
        await model.submit();
        check(model.hasPendingSubmission && model.error.isNotEmpty);
        await model.waitForDiscussionCache();
        final pending = (await cache.read()).singleWhere(
          (d) => d.threadId == thread,
        );
        check(pending.draft.isEmpty && pending.pending?.prompt == prompt);
        await model.refresh();
        check(model.list('messages').first['content'] == prompt);
        model.setDraft(draft);
      } else if (phase != 'peer-initial') {
        final messages = model.list('messages');
        check(
          model.draft == draft &&
              messages.length == 2 &&
              messages.first['content'] == prompt &&
              messages.last['content'] == config['reply'] &&
              model.list('runs').single['state'] == 'completed' &&
              model.list('runs').single['id'] == config['run'],
        );
        if (config['messageIds'] case final List<dynamic> ids) {
          check(
            ids.length == 2 &&
                messages.first['id'] == ids.first &&
                messages.last['id'] == ids.last,
          );
          check(model.list('runs').single['invocations'] == 1);
        }
        await model.foreground();
        check(
          model.connected &&
              (peer
                  ? !model.hasPendingSubmission && !model.canRetryPending
                  : model.canRetryPending && model.pendingPrompt == prompt) &&
              model.draft == draft,
        );
        if (!peer) {
          await signal('awaiting-retry');
          check((await receive())['retry'] == true);
          await model.retryPending();
          check(
            model.connected &&
                !model.hasPendingSubmission &&
                model.draft == draft &&
                model.list('runs').single['id'] == config['run'],
          );
        }
      }
      await model.waitForDiscussionCache();
      check(model.discussionCacheWarning == null);
      final persisted = (await cache.read()).singleWhere(
        (d) => d.threadId == thread,
      );
      check(
        persisted.draft == draft &&
            (persisted.pending != null) == (phase == 'write'),
      );
      final file =
          (await (await vault.cacheDirectory()).list().toList()).single as File;
      check(
        !latin1
            .decode(await file.readAsBytes())
            .contains((await vault.readCacheKey())!),
      );
      if (phase == 'write') {
        await signal('persisted');
        await receive(); // The parent terminates this process with the lease held.
        throw StateError('Unexpected writer continuation');
      }
      if (peer && phase != 'peer-initial') {
        check(
          persisted.messages.length == 2 &&
              persisted.messages.last.content == config['reply'],
        );
      }
      await signal('converged');
    } finally {
      model.dispose();
    }
    if (phase == 'peer-final') {
      await session.logout(revoke: false);
      await empty();
      await signal('cleared');
    }
  } finally {
    await session.dispose();
  }
}

Future<void> main() async {
  try {
    await run().timeout(const Duration(seconds: 65));
    await signal('done');
    exit(0);
  } catch (_, trace) {
    // Do not export exceptions, credentials, paths or raw stack traces.
    final line = RegExp(r'windows_restart\.dart:(\d+)')
        .allMatches('$trace')
        .take(3)
        .map((m) => m[1])
        .join(',');
    await signal('failed-$line');
    exit(1);
  }
}
