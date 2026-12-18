// Opt-in Windows integration lab. The only browser substitute hands the
// authorization URL to the parent. Code exchange and refresh stay in Flutter.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_devices.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/native_oidc.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/oidc_transport.dart';
import 'package:polyloquy/owner_enrollment.dart';

void check(bool ok) {
  if (!ok) throw StateError('Pair rehearsal failed');
}

Future<void> emit(String kind, [String? value]) async {
  stdout.writeln(jsonEncode({'kind': kind, 'value': value}));
  await stdout.flush();
}

Future<int> probe(AgencyPairing pairing) async {
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
  try {
    final request = await client.getUrl(pairing.origin.resolve('/api/session'));
    request.followRedirects = false;
    final response = await request.close().timeout(const Duration(seconds: 8));
    await response.drain<void>();
    return response.statusCode;
  } finally {
    client.close(force: true);
  }
}

Future<void> requireConsumed(AgencyApi api, String path, Json body) async {
  try {
    await api.request(path, method: 'POST', body: body, strictJsonBytes: 4096);
  } on AgencyException catch (error) {
    if (error.status == 409) return;
    rethrow;
  }
  throw StateError('One-time enrollment action repeated');
}

Future<void> invite(NativeSession session, String deviceId) async {
  final owner = OwnerEnrollment(session, deviceId);
  final api = AgencyApi.secure(session);
  try {
    final ready = await owner.create(
      'Second Windows lab',
      EnrollmentPlatform.windows,
    );
    final setup = owner.setup(ready);
    check(owner.canDeliver(ready));
    final invitation = await owner.deliver(ready);
    check(!owner.canDeliver(ready));
    // The UI refuses a second delivery. Exercise the server guard directly.
    await requireConsumed(api, '/api/enrollments/${ready.id}/delivery', {});
    await emit(
      'invitation',
      jsonEncode({
        'setup': setup.toJson(),
        'enrollmentId': invitation.id,
        'ticket': invitation.ticket,
      }),
    );
  } finally {
    owner.close();
    api.close();
  }
}

Future<void> revokePeer(NativeSession session) async {
  final directory = AgencyDeviceDirectory.secure(session);
  try {
    final devices = (await directory.load()).items;
    final other = devices.singleWhere((d) => !d.isCurrent);
    check(devices.length == 2 && other.canRevoke);
    final result = await directory.revoke(other);
    check(result.deviceId == other.id && result.idpCleanup == 'pending');
    final fresh = (await directory.load()).items;
    check(
      fresh.singleWhere((d) => d.isCurrent).isActive &&
          !fresh.singleWhere((d) => d.id == other.id).isActive,
    );
  } finally {
    directory.close();
  }
}

const prompt = 'Check whether the same task survives a lost receipt.';

const mailBody = 'Review the precision before starting any work.';

Future<void> exerciseMail(AgencyModel model, String phase, String draft) async {
  final box = model.inbox;
  final agent = model.mockAgents.keys.single;
  final privateNote = 'Inbox $draft';
  await box.open(direction: 'outbox');
  try {
    if (phase == 'prepare') {
      check(box.items.isEmpty && box.pending == null && box.draft.body.isEmpty);
      check(box.setDraft(body: privateNote, agentIds: [agent]));
      return;
    }
    if (phase == 'submit') {
      check(box.items.isEmpty && box.pending == null && box.draft.body.isEmpty);
      check(
        box.setDraft(body: mailBody, kind: 'work_request', agentIds: [agent]),
      );
      check(
        !await box.send(
          body: box.draft.body,
          kind: box.draft.kind,
          agentIds: box.draft.agentIds,
        ),
      );
      check(box.pending?.body == mailBody);
      return;
    }
    final row = box.items.single;
    check(
      row.threadId == model.threadId &&
          row.body == mailBody &&
          row.kind == 'work_request' &&
          row.deliveries.single.agentId == agent &&
          row.deliveries.single.task == null,
    );
    if (phase == 'retry' || phase == 'pending') {
      check(
        box.canRetryPending &&
            box.pending?.body == mailBody &&
            box.draft.kind == 'work_request' &&
            box.draft.agentIds.single == agent,
      );
      if (phase == 'pending') return;
      check(await box.retrySend());
      check(
        box.pending == null &&
            box.draft.body.isEmpty &&
            box.items.single.id == row.id,
      );
    } else {
      check(
        box.pending == null &&
            box.draft.body == privateNote &&
            box.draft.agentIds.single == agent,
      );
    }
  } finally {
    box.closeMailbox();
  }
}

Future<void> exercise(
  NativeSession session,
  WindowsCredentialStore vault,
  String phase,
  String draft,
  bool revokePending,
) async {
  final model = AgencyModel();
  try {
    final cache = session.authenticatedDiscussionCache()!;
    await model.connectSecure(session, cache: cache);
    check(model.connected);
    if (phase == 'prepare') await model.createRoom('Isolated work');
    await model.selectRoom(model.list('rooms').single['id'] as String);
    if (phase == 'prepare') {
      await model.createThread('One request');
      await model.createAgent('Observer');
    }
    await model.selectThread(model.list('threads').single['id'] as String);
    check(model.connected);
    check(model.mockAgents.length == 1);
    check(model.mockAgents.values.single.label == 'Observer');
    if (phase == 'prepare' || phase == 'submit') {
      check(
        model.draft.isEmpty &&
            model.list('messages').isEmpty &&
            model.list('runs').isEmpty &&
            !model.hasPendingSubmission,
      );
      await exerciseMail(model, phase, draft);
      if (phase == 'submit') {
        model.selectAgent(model.mockAgents.keys.single);
        model.setDraft(prompt);
        check(model.canSubmit);
        await model.submit();
        check(model.hasPendingSubmission && model.error.isNotEmpty);
      }
      model.setDraft(draft);
    } else {
      check(
        model.draft == draft &&
            model.hasPendingSubmission ==
                (phase == 'retry' || phase == 'pending'),
      );
      await model.foreground();
      if (phase == 'retry' || phase == 'pending') {
        check(model.canRetryPending && model.pendingPrompt == prompt);
        if (phase == 'retry') await model.retryPending();
      }
      check(
        model.connected &&
            model.hasPendingSubmission == (phase == 'pending') &&
            model.draft == draft,
      );
      await exerciseMail(model, phase, draft);
      final messages = model.list('messages');
      final run = model.list('runs').single;
      check(
        messages.length == 2 &&
            messages.first['content'] == prompt &&
            run['state'] == 'completed' &&
            run['invocations'] == 1,
      );
      final view = jsonEncode([
        run['id'],
        for (final m in messages) [m['id'], m['content']],
      ]);
      await emit('history', sha256.convert(utf8.encode(view)).toString());
    }
    await model.waitForDiscussionCache();
    final saved = (await cache.read()).single;
    final unresolved = phase == 'submit' || phase == 'pending';
    check(
      model.discussionCacheWarning == null &&
          saved.draft == draft &&
          (phase == 'retry'
              ? saved.inbox == null
              : saved.inbox?.hasPending == unresolved) &&
          (unresolved
              ? saved.pending?.prompt == prompt
              : saved.pending == null),
    );
    if (phase == 'pending') {
      final keys = jsonEncode([
        saved.pending!.requestKey,
        saved.inbox!.requestKey!,
      ]);
      await emit('unconfirmed', sha256.convert(utf8.encode(keys)).toString());
    }
    final file =
        (await (await vault.cacheDirectory()).list().toList()).single as File;
    final data = latin1.decode(await file.readAsBytes());
    check(
      !data.contains(draft) &&
          !data.contains(prompt) &&
          !data.contains(mailBody),
    );
    if (revokePending && phase == 'logout') {
      await model.createThread('Owner continuity');
      check(
        model.connected &&
            model.list('threads').length == 2 &&
            model.list('threads').any((t) => t['title'] == 'Owner continuity'),
      );
    }
  } finally {
    model.dispose();
  }
}

// Identify the last session operation without capturing arguments or errors.
class _TestVault extends WindowsCredentialStore {
  _TestVault(super.target, super.lockPath) : super.forTest();

  String step = 'idle';

  @override
  Future<void> remove() async {
    step = 'remove';
    await super.remove();
    step = 'readback';
  }

  @override
  Future<String?> read() async {
    final value = await super.read();
    if (step == 'readback') {
      step = value == null ? 'cleared' : 'residual';
    }
    return value;
  }
}

// Only collect presence after a failed logout, while the test vault is still
// leased. Never return values, OS messages, filenames or exception strings.
class _CleanupFailure implements Exception {
  final String presence;
  _CleanupFailure(this.presence);

  static Future<_CleanupFailure> inspect(_TestVault vault) async {
    final step = vault.step;
    Future<String> present(Future<bool> Function() probe) async {
      try {
        return await probe() ? '1' : '0';
      } catch (_) {
        return '?';
      }
    }

    final session = await present(() async => await vault.read() != null);
    final key = await present(() async => await vault.readCacheKey() != null);
    final files = await present(() async {
      final directory = await vault.cacheDirectory();
      return !await directory.list(followLinks: false).isEmpty;
    });
    return _CleanupFailure('$step/$session$key$files');
  }
}

Future<void> requireBlocked<T>(Future<T> Function() operation) async {
  try {
    await operation();
  } on AuthFailure {
    return;
  }
  throw StateError('Revoked client retained access');
}

Future<void> run() async {
  final line = await stdin
      .transform(utf8.decoder)
      .transform(const LineSplitter())
      .first;
  check(line.length <= 16384 && Platform.isWindows);
  final config = jsonDecode(line) as Json;
  final phase = config['phase'] as String;
  final id = config['id'] as String;
  final root = Directory.current;
  check(
    RegExp(r'^[a-f0-9]{32}$').hasMatch(id) &&
        root.resolveSymbolicLinksSync() == root.path &&
        root.path.endsWith('\\pair-$id'),
  );
  final peer = config['peer'] == true;
  final revokePending = config['revokePending'] == true;
  final label = peer ? 'peer' : 'owner';
  check(
    (peer
            ? {
                'submit',
                if (revokePending) ...['pending', 'purged'] else 'retry',
                'denied',
                'cleanup',
              }
            : {'prepare', 'revoke', 'logout', 'cleanup'})
        .contains(phase),
  );
  final vault = _TestVault(
    'Polyloquy.test.$id-$label',
    '${root.path}/$label.lock',
  );
  Future<void> empty() async {
    check(
      await vault.read() == null &&
          await vault.readCacheKey() == null &&
          await (await vault.cacheDirectory()).list().isEmpty,
    );
  }

  final first = phase == 'prepare' || phase == 'submit';
  final session = NativeSession(
    vault,
    driverFactory: (binding) => NativeOidcDriver(
      binding,
      testBrowser: NativeBrowserFlow(
        timeout: const Duration(seconds: 75),
        launch: (uri) async {
          check(first);
          await emit('authorization', uri.toString());
          return true;
        },
      ),
    ),
  );
  try {
    await vault.open();
    if (phase == 'cleanup') {
      await session.logout(revoke: false);
      await empty();
      return;
    }
    final pairing = AgencyPairing.parse(jsonEncode(config['setup']));
    check(
      !pairing.testLoopback &&
          pairing.platform == 'windows' &&
          pairing.issuer.origin == 'https://127.0.0.1:18181' &&
          pairing.origin.host == '127.0.0.1' &&
          pairing.origin.scheme == 'https' &&
          pairing.redirectUri.toString() == 'http://127.0.0.1:18282/callback',
    );
    try {
      await probe(pairing);
      throw StateError('Unexpected certificate trust');
    } on HandshakeException {
      // Trust these two disposable certificates for this process only.
      SecurityContext.defaultContext
        ..setTrustedCertificatesBytes(
          utf8.encode(config['issuerCert'] as String),
        )
        ..setTrustedCertificatesBytes(utf8.encode(config['cert'] as String));
    }
    check(await probe(pairing) == 401);
    Future<void> requirePurged() async {
      await session.waitForIdle();
      final record = jsonDecode((await vault.read())!) as Json;
      check(
        record['phase'] == 'rotating' &&
            !record.containsKey('refresh') &&
            !session.signedIn &&
            session.authenticatedDiscussionCache() == null &&
            await vault.readCacheKey() == null &&
            await (await vault.cacheDirectory()).list().isEmpty,
      );
      await requireBlocked(session.authorize);
    }

    if (phase == 'purged') {
      // Verify the previous denial survived process exit without a logout.
      await requirePurged();
      check((await session.readSavedDiscussions()).isEmpty);
      await requireBlocked(session.restore);
      await requirePurged();
      await session.logout(revoke: false);
      await empty();
      return;
    }
    final draft = 'Private $label draft $id';
    if (first) {
      await empty();
      await emit('vacant');
      if (phase == 'submit' && config['enroll'] == true) {
        final invitation = config['invitation'] as Json;
        await session.enroll(
          pairing,
          enrollmentId: invitation['enrollmentId'] as String,
          ticket: invitation['ticket'] as String,
        );
        final api = AgencyApi.secure(session);
        try {
          await requireConsumed(api, '/api/enrollments/claim', invitation);
        } finally {
          api.close();
        }
      } else {
        await session.login(pairing);
      }
    } else {
      final previous = jsonDecode((await vault.read())!)['refresh'] as String;
      final saved = (await session.readSavedDiscussions()).single;
      check(
        previous.isNotEmpty &&
            saved.draft == draft &&
            saved.pending == null &&
            saved.inbox == null &&
            !session.signedIn &&
            session.authenticatedDiscussionCache() == null,
      );
      if (phase == 'denied') {
        check(saved.messages.length == 2);
        try {
          await session.restore();
          throw StateError('Revoked client reconnected');
        } on AuthFailure catch (error) {
          check(error.code == 'agency_status_401');
        }
        await requirePurged();
        await requireBlocked(session.readSavedDiscussions);
        if (revokePending) return;
        await session.logout(revoke: false);
        await empty();
        return;
      }
      await session.restore();
      final current = jsonDecode((await vault.read())!)['refresh'] as String;
      check(current.isNotEmpty && current != previous);
    }
    check(session.signedIn && session.pairing.namespace == pairing.namespace);
    await exercise(session, vault, phase, draft, revokePending);
    if (phase == 'prepare' && config['enroll'] == true) {
      await invite(session, config['deviceId'] as String);
    }
    if (phase == 'revoke') {
      await revokePeer(session);
      // Keep the revoker active until the peer has proved its denial.
    }
    if (phase == 'logout') {
      // Distinguish local cleanup errors, residual state and a missing
      // server confirmation without printing exceptions or credentials.
      final bool confirmed;
      try {
        confirmed = await session.logout();
        await empty();
      } catch (_) {
        throw await _CleanupFailure.inspect(vault);
      }
      check(confirmed);
    }
  } finally {
    await session.dispose();
  }
}

Future<void> main() async {
  try {
    await run().timeout(const Duration(seconds: 110));
    await emit('done');
    exit(0);
  } on _CleanupFailure catch (failure) {
    await emit('cleanup_failed', failure.presence);
    exit(1);
  } catch (_, stack) {
    final lines = RegExp(r'windows_pair\.dart:(\d+)')
        .allMatches('$stack')
        .take(3)
        .map((m) => m[1])
        .join(',');
    await emit('failed', lines);
    exit(1);
  }
}
