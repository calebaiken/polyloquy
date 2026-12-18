// Windows-only rehearsal. The issuer is either a fixture or the isolated
// Keycloak cluster. Both clients control their own session and cache.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/native_oidc.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/oidc_transport.dart';
import 'package:polyloquy/offline_discussions.dart';
import 'package:polyloquy/session_authorization.dart';

import 'windows_pair.dart' show mailBody, prompt, requireBlocked, revokePeer;
import 'windows_queue.dart' show check, hash, signal, until;

// NativeSession verifies the binding over HTTPS. No renewal on denial.
class _Issuer implements AuthDriver {
  final Json config;
  _Issuer(this.config);

  @override
  Future<AuthTokens> login() async {
    final access = config['access'] as String;
    final payload = access.split('.')[1];
    final claims = jsonDecode(
      utf8.decode(base64Url.decode(base64Url.normalize(payload))),
    ) as Json;
    return AuthTokens(access, config['refresh'] as String, claims);
  }

  @override
  Future<AuthTokens> refresh(String refreshToken) =>
      throw StateError('Unexpected refresh');

  @override
  Future<void> close() async {}
}

Future<void> exercise() async {
  final input = StreamIterator(
    stdin.transform(utf8.decoder).transform(const LineSplitter()),
  );
  Future<Json> read() async {
    check(await input.moveNext() && input.current.length < 16384);
    return jsonDecode(input.current) as Json;
  }

  Future<void> expect(String action) async {
    check((await read())['action'] == action);
  }

  final config = await read();
  final root = Directory.current;
  final id = config['id'] as String;
  check(
    Platform.isWindows &&
        RegExp(r'^[a-f0-9]{32}$').hasMatch(id) &&
        root.resolveSymbolicLinksSync() == root.path &&
        root.path.endsWith('\\live-$id') &&
        RegExp(r'^polyloquy-oidc-lab-[a-zA-Z0-9]{6}$')
            .hasMatch(root.parent.uri.pathSegments.reversed.elementAt(1)),
  );
  final vault = WindowsCredentialStore.forTest(
    'Polyloquy.test.$id',
    root.uri.resolve('test.lock').toFilePath(),
  );
  final model = AgencyModel();
  final keycloak = config['issuerCert'] != null;
  final session = NativeSession(
    vault,
    driverFactory: (binding) => keycloak
        ? NativeOidcDriver(
            binding,
            testBrowser: NativeBrowserFlow(
              timeout: const Duration(seconds: 60),
              launch: (uri) async {
                await signal({'authorization': uri.toString()});
                return true;
              },
            ),
          )
        : _Issuer(config),
    onInvalidated: model.clearConnection,
  );
  Future<void> empty() async {
    check(
      await vault.read() == null &&
          await vault.readCacheKey() == null &&
          await (await vault.cacheDirectory()).list(followLinks: false).isEmpty,
    );
  }

  var owned = false;
  try {
    await vault.open();
    if (config['cleanup'] == true) {
      // Recovery after a failed rehearsal only. Do not attempt a second
      // sign-out on an empty vault or write a fallback marker into it.
      if (await vault.read() != null) await vault.remove();
      if (await vault.readCacheKey() != null ||
          !await (await vault.cacheDirectory()).list().isEmpty) {
        await EncryptedDiscussionCache.clearStorage(vault);
      }
      await empty();
      return;
    }
    await empty();
    if (config['cold'] == true) {
      check((await session.readSavedDiscussions()).isEmpty);
      await requireBlocked(session.restore);
      await requireBlocked(session.authorize);
      await empty();
      return;
    }
    await signal({'vacant': true});
    await expect('login');
    owned = true;
    final binding = AgencyPairing.parse(jsonEncode(config['setup']));
    check(
      !binding.testLoopback &&
          binding.platform == 'windows' &&
          binding.origin.host == '127.0.0.1' &&
          binding.issuer.host == '127.0.0.1' &&
          binding.origin.hasPort &&
          binding.issuer.hasPort &&
          binding.origin.scheme == 'https' &&
          binding.issuer.scheme == 'https',
    );
    if (keycloak) {
      check(
        !config.containsKey('access') &&
            !config.containsKey('refresh') &&
            binding.issuer.origin == 'https://127.0.0.1:18181' &&
            RegExp(r'^/realms/polyloquy-e1-[a-f0-9-]{36}$')
                .hasMatch(binding.issuer.path) &&
            binding.redirectUri.toString() == 'http://127.0.0.1:18282/callback',
      );
      SecurityContext.defaultContext.setTrustedCertificatesBytes(
        utf8.encode(config['issuerCert'] as String),
      );
    }
    SecurityContext.defaultContext.setTrustedCertificatesBytes(
      utf8.encode(config['cert'] as String),
    );
    await session.login(binding);
    if (keycloak) {
      // Correlate relay observations without exporting either native token
      // through stdout. The server has already verified this signed grant.
      final auth = (await session.authorize()).headers['authorization']!;
      final body = auth.split('.')[1];
      final claims = jsonDecode(
        utf8.decode(base64Url.decode(base64Url.normalize(body))),
      ) as Json;
      check(
        claims['azp'] == binding.clientId &&
            claims['sub'] == binding.ownerSubject &&
            claims['iss'] == binding.issuer.toString() &&
            claims['acr'] == '2',
      );
      await signal({'fingerprint': hash(auth), 'expires': claims['exp']});
      await expect('observe');
    }
    final cache = session.authenticatedDiscussionCache()!;
    await model.connectSecure(session, cache: cache);
    final peer = config['peer'] == true;
    if (!peer) await model.createRoom('Live revocation');
    await model.selectRoom(model.list('rooms').single['id'] as String);
    if (!peer) {
      await model.createThread('Two open clients');
      await model.createAgent('Observer');
    }
    await model.selectThread(model.list('threads').single['id'] as String);
    final agent = model.mockAgents.keys.single;
    final box = model.inbox;
    await box.open(direction: 'outbox');
    await until(
      () => model.connected && box.connected && !model.refreshing && !box.busy,
    );
    final draft = 'Unsent revision $id';
    final note = 'Unsent note $id';
    await signal({'room': model.roomId, 'thread': model.threadId});
    // Allow the second login to wait for its next single-use TOTP window.
    // The message observation deadline begins only when both clients are ready.
    if (!peer) await expect('watch');
    if (peer) {
      await expect('mail');
      check(
        box.setDraft(body: mailBody, kind: 'work_request', agentIds: [agent]),
      );
      check(
        !await box.send(
          body: mailBody,
          kind: 'work_request',
          agentIds: [agent],
        ),
      );
      await until(
        () => !box.busy && box.items.length == 1 && box.canRetryPending,
      );
      check(box.pending?.body == mailBody && box.setDraft(body: note));
      await signal({'mail': box.items.single.id});
      await expect('run');
      model.selectAgent(agent);
      model.setDraft(prompt);
      check(model.canSubmit);
      await model.submit();
      check(model.hasPendingSubmission);
    }
    model.setDraft(draft);
    await until(
      () =>
          model.connected &&
          !model.refreshing &&
          !box.busy &&
          box.items.length == 1 &&
          model.list('messages').length == 2 &&
          model.list('runs').single['state'] == 'completed',
    );
    final run = model.list('runs').single;
    check(
      run['invocations'] == 1 &&
          model.list('messages').first['content'] == prompt &&
          box.items.single.body == mailBody &&
          box.items.single.deliveries.single.task == null,
    );
    await model.waitForDiscussionCache();
    final saved = (await cache.read()).single;
    check(
      saved.draft == draft &&
          saved.messages.length == 2 &&
          saved.hasUnconfirmedWrite == peer &&
          model.discussionCacheWarning == null &&
          await vault.read() != null &&
          await vault.readCacheKey() != null,
    );
    final history = hash([
      run['id'],
      box.items.single.id,
      for (final m in model.list('messages')) [m['id'], m['content']],
    ]);
    if (peer) {
      check(
        model.canRetryPending &&
            box.canRetryPending &&
            saved.pending?.prompt == prompt &&
            saved.inbox!.hasPending &&
            (saved.inbox!.encode()[1] as List).first == note,
      );
      final keys = [saved.pending!.requestKey, saved.inbox!.requestKey!];
      final file =
          (await (await vault.cacheDirectory()).list().toList()).single as File;
      final bytes = latin1.decode(await file.readAsBytes());
      final authorization =
          (await session.authorize()).headers['authorization']!;
      final record = jsonDecode((await vault.read())!) as Json;
      check(
        record['phase'] == 'active' && (record['refresh'] as String).isNotEmpty,
      );
      check(
        bytes.length > 28 &&
            ![
              draft,
              note,
              prompt,
              mailBody,
              ...keys,
              authorization.substring('Bearer '.length),
              record['refresh'] as String,
            ].any(bytes.contains),
      );
      model.suspendRunReview();
      box.closeMailbox();
      var enabled = false;
      void monitor() {
        if (model.canRetryPending || box.canRetryPending) enabled = true;
      }

      model.addListener(monitor);
      box.addListener(monitor);
      monitor();
      await model.retryPending();
      check(
        !await box.retrySend() &&
            model.hasPendingSubmission &&
            box.pending != null,
      );
      await signal({'history': history, 'keys': hash(keys)});
      // Either let the ordinary reconnect timer handle the refusal, or
      // resume immediately and try both retries while the real 401 is held.
      if (config['resume'] == true) {
        await until(() => !model.connected);
        final foreground = model.foreground();
        await signal({'resuming': true});
        await expect('denial');
        check(
          session.signedIn &&
              model.refreshing &&
              !model.connected &&
              model.hasPendingSubmission &&
              box.pending != null,
        );
        await model.retryPending();
        check(!await box.retrySend() && !enabled);
        await signal({'blocked': true});
        await foreground;
      }
      await until(() => !session.signedIn);
      await session.waitForIdle();
      await model.waitForDiscussionCache();
      await empty();
      await requireBlocked(session.authorize);
      await requireBlocked(cache.read);
      check(
        !session.busy &&
            session.cleanupWarning == null &&
            session.authenticatedDiscussionCache() == null &&
            !model.connected &&
            model.snapshot.isEmpty &&
            model.agencyApi == null &&
            model.draft.isEmpty &&
            !model.hasPendingSubmission &&
            box.pending == null &&
            box.items.isEmpty &&
            box.draft.body.isEmpty,
      );
      await signal({'purged': true});
      await expect('resume');
      await model.foreground();
      await model.retryPending();
      check(
        !await box.retrySend() &&
            !enabled &&
            !model.connected &&
            model.snapshot.isEmpty,
      );
      await empty();
      model.removeListener(monitor);
      box.removeListener(monitor);
    } else {
      await signal({'history': history});
      await expect('revoke');
      await revokePeer(session);
      await signal({'revoked': true});
      await expect('continue');
      await model.createThread('Owner continuity');
      await until(() => model.list('threads').length == 2 && !model.refreshing);
      check(
        session.signedIn &&
            model.connected &&
            model.draft == draft &&
            model.list('threads').any((t) => t['title'] == 'Owner continuity'),
      );
      await signal({'continued': true});
      await expect('logout');
      check(await session.logout());
      await empty();
    }
    owned = false;
  } finally {
    try {
      if (owned) await session.logout(revoke: false);
    } finally {
      model.dispose();
      await session.dispose();
    }
  }
}

Future<void> main() async {
  try {
    await exercise().timeout(const Duration(seconds: 70));
    await signal({'done': true});
    exit(0);
  } catch (_, trace) {
    final lines = RegExp(r'windows_(?:revocation|pair|queue)\.dart:(\d+)')
        .allMatches('$trace')
        .take(4)
        .map((m) => m[1])
        .toList();
    await signal({'failed': lines});
    exit(1);
  }
}
