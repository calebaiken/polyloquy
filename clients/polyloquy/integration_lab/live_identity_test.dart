// Explicit Windows lab only. Never use an owner's installation or credential target.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/native_oidc.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/offline_discussions.dart';
import 'package:polyloquy/oidc_transport.dart';

void main() {
  test(
    'Windows HTTPS sign-in, cold restore, draft and device revocation',
    runLab,
    timeout: const Timeout(Duration(seconds: 210)),
  );
}

void require(bool value) {
  if (!value) throw StateError('Fixture check failed');
}

Future<int> probe(AgencyPairing setup, Map<String, String> headers) async {
  final http = HttpClient()..connectionTimeout = const Duration(seconds: 5);
  try {
    final request = await http.getUrl(setup.origin.resolve('/api/session'));
    request.followRedirects = false;
    headers.forEach(request.headers.set);
    final response = await request.close().timeout(const Duration(seconds: 10));
    await response.drain<void>();
    return response.statusCode;
  } finally {
    http.close(force: true);
  }
}

Future<void> runLab() async {
  final env = Platform.environment;
  final repo = Directory.current.parent.parent;
  final lab = Directory(env['POLYLOQUY_IDENTITY_LAB']!).absolute;
  final local = Directory('${repo.path}/docs/local');
  require(
    Platform.isWindows &&
        lab.resolveSymbolicLinksSync() == lab.path &&
        lab.parent.path == local.resolveSymbolicLinksSync() &&
        RegExp(r'^keycloak-postgres-runtime-[a-f0-9-]{36}$')
            .hasMatch(lab.uri.pathSegments.reversed.elementAt(1)),
  );
  final issuerCert = File('${lab.path}/issuer.crt');
  final child = await Process.start(
    'node',
    [
      '--max-old-space-size=128',
      'scripts/verify-keycloak.mjs',
      '--postgres-https-native',
      '${lab.path}/bootstrap.json',
    ],
    workingDirectory: repo.path,
    includeParentEnvironment: false,
    environment: {
      for (final key in [
        'SystemRoot',
        'WINDIR',
        'ProgramFiles',
        'TEMP',
        'TMP',
        'PATH',
        'PATHEXT',
        'POLYLOQUY_TEST_NGINX',
      ])
        key: env[key]!,
      'NODE_EXTRA_CA_CERTS': issuerCert.absolute.path,
    },
  );
  // Only the public setup and test CA enter this process. Keep raw output
  // and exception values out of the reporter even when authorization fails.
  final setup = Completer<Map<String, dynamic>>();
  final finished = Completer<void>();
  final stdoutDone = child.stdout
      .transform(utf8.decoder)
      .transform(const LineSplitter())
      .forEach((line) {
        if (line.startsWith('{"type":"setup",') && !setup.isCompleted) {
          setup.complete(jsonDecode(line) as Map<String, dynamic>);
        }
      })
      .whenComplete(() {
        if (!setup.isCompleted) setup.complete(<String, dynamic>{});
        finished.complete();
      });
  final stderrDone = child.stderr.drain<void>();
  final random = Random.secure();
  final suffix = base64Url.encode(
    List.generate(24, (_) => random.nextInt(256)),
  );
  WindowsCredentialStore vault() => WindowsCredentialStore.forTest(
    'Polyloquy.test.$suffix',
    '${lab.path}/$suffix.lock',
  );
  final original = vault();
  var ours = false, stage = 'provider setup';
  NativeSession? active;
  AgencyApi? api;
  Future<void> send(Map<String, dynamic> data) async {
    child.stdin.writeln(jsonEncode(data));
    await child.stdin.flush();
  }

  try {
    final config = await setup.future.timeout(const Duration(seconds: 50));
    require(config.isNotEmpty);
    final pairing = AgencyPairing.parse(jsonEncode(config['setup']));
    require(
      !pairing.testLoopback &&
          pairing.platform == 'windows' &&
          pairing.issuer.origin == 'https://127.0.0.1:18181' &&
          pairing.origin.host == '127.0.0.1' &&
          pairing.origin.scheme == 'https' &&
          pairing.redirectUri.toString() == 'http://127.0.0.1:18282/callback',
    );
    stage = 'trust boundary';
    var untrustedRefused = false;
    try {
      await probe(pairing, const {});
    } on HandshakeException {
      untrustedRefused = true;
    }
    require(untrustedRefused);
    SecurityContext.defaultContext
      ..setTrustedCertificatesBytes(await issuerCert.readAsBytes())
      ..setTrustedCertificatesBytes(utf8.encode(config['cert'] as String));
    require(await probe(pairing, const {}) == 401);
    stage = 'isolated vault';
    await original.open();
    require(
      await original.read() == null && await original.readCacheKey() == null,
    );
    ours = true;
    final first = NativeSession(
      original,
      driverFactory: (binding) => NativeOidcDriver(
        binding,
        testBrowser: NativeBrowserFlow(
          timeout: const Duration(seconds: 45),
          launch: (uri) async {
            stage = 'authorization callback';
            await send({'authorization': uri.toString()});
            return true;
          },
        ),
      ),
    );
    active = first;
    stage = 'discovery';
    await Future.any<void>([first.login(pairing), finished.future]);
    require(first.signedIn);
    stage = 'room and draft';
    final record = (await original.read())!;
    final refresh = jsonDecode(record)['refresh'] as String;
    require(refresh.isNotEmpty);
    final client = AgencyApi.secure(first);
    api = client;
    final room =
        (await client.request(
              '/api/rooms',
              method: 'POST',
              body: {'name': 'TLS room'},
            ))['id']
            as String;
    final thread =
        (await client.request(
              '/api/rooms/$room/threads',
              method: 'POST',
              body: {'title': 'Offline draft'},
            ))['id']
            as String;
    final marker = 'Unsent $suffix';
    await first.authenticatedDiscussionCache()!.write([
      OfflineDiscussion(
        roomId: room,
        threadId: thread,
        roomName: 'TLS room',
        threadTitle: 'Offline draft',
        capturedAt: DateTime.now(),
        messages: const [],
        draft: marker,
      ),
    ]);
    final cache = await original.cacheDirectory();
    final encrypted = (await cache.list().toList()).single as File;
    require(!latin1.decode(await encrypted.readAsBytes()).contains(marker));
    client.close();
    api = null;
    await first.dispose();
    stage = 'cold read';
    final reopened = vault();
    final cold = NativeSession(reopened);
    active = cold;
    final saved = (await cold.readSavedDiscussions()).single;
    require(
      !cold.signedIn &&
          saved.draft == marker &&
          saved.roomId == room &&
          saved.threadId == thread,
    );
    stage = 'rotating restore';
    await cold.restore();
    final next = (await reopened.read())!;
    final rotated = jsonDecode(next)['refresh'] as String;
    require(cold.signedIn && rotated.isNotEmpty && rotated != refresh);
    final restored = AgencyApi.secure(cold);
    api = restored;
    final snapshot = await restored.snapshot(roomId: room, threadId: thread);
    require(
      snapshot['threads'].single['id'] == thread &&
          snapshot['messages'].isEmpty == true &&
          (await cold.authenticatedDiscussionCache()!.read()).single.draft ==
              marker,
    );
    restored.close();
    api = null;
    stage = 'device retirement';
    final stamp = await cold.authorize();
    final before = await probe(pairing, stamp.headers);
    require(before == 200);
    require(await cold.logout());
    final after = await probe(pairing, stamp.headers);
    require(after == 401);
    require(
      await reopened.read() == null &&
          await reopened.readCacheKey() == null &&
          await cache.list().isEmpty,
    );
    await cold.dispose();
    active = null;
    stage = 'SQL readback and realm cleanup';
    await send({
      'phase': 'complete',
      'untrustedRefused': untrustedRefused,
      'before': before,
      'after': after,
      'profileBytes': max(utf8.encode(record).length, utf8.encode(next).length),
    });
    require(await child.exitCode.timeout(const Duration(seconds: 45)) == 0);
  } catch (error) {
    fail(
      'Windows identity rehearsal stopped during $stage '
      '(${error is AuthFailure ? error.code : error.runtimeType}). '
      'See the redacted lab report.',
    );
  } finally {
    try {
      await child.stdin.close().catchError((_) {});
      await child.exitCode.timeout(const Duration(seconds: 75));
      await Future.wait([stdoutDone, stderrDone]);
    } finally {
      api?.close();
      await active?.dispose();
      try {
        if (ours) {
          await original.open();
          if (await original.read() != null) await original.remove();
          if (await original.readCacheKey() != null) {
            await original.removeCacheKey();
          }
          require(
            await original.read() == null &&
                await original.readCacheKey() == null,
          );
        }
      } finally {
        await original.close();
      }
    }
  }
}
