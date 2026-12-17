// Opt-in Windows storage test. Every phase runs in a separate Flutter engine.
// Identity and agency responses are synthetic. Only the OS vault and disk are real.
import 'dart:convert';
import 'dart:io';

import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/offline_discussions.dart';

import '../test/auth_support.dart';

void check(bool ok) {
  if (!ok) throw StateError('Unexpected Windows retirement state');
}

Future<void> exercise(String id, String phase) async {
  final folder = Directory.current;
  check(
    Platform.isWindows &&
        RegExp(r'^[a-f0-9]{32}$').hasMatch(id) &&
        folder.resolveSymbolicLinksSync() == folder.path &&
        folder.path.endsWith('\\pq-$id'),
  );
  final vault = WindowsCredentialStore.forTest(
    'Polyloquy.test.$id-owner',
    '${folder.path}/owner.lock',
  );
  final session = NativeSession(
    vault,
    driverFactory: (pairing) {
      final driver = FakeAuthDriver(pairing);
      // Exercise a nontrivial credential blob and change it on every renewal.
      driver.onLogin = () async => tokenFixture(pairing, refresh: 'L' * 1100);
      driver.onRefresh = (old) async => tokenFixture(
        pairing,
        refresh: (old.startsWith('Q') ? 'U' : 'Q') * 1100,
      );
      return driver;
    },
    probe: (pairing, _, {revoke = false}) async =>
        revoke ? {'revoked': true} : sessionFixture(pairing),
  );

  Future<void> empty() async {
    check(
      await vault.read() == null &&
          await vault.readCacheKey() == null &&
          await (await vault.cacheDirectory()).list(followLinks: false).isEmpty,
    );
  }

  try {
    await vault.open();
    if (phase == 'clear' || phase == 'confirm') {
      if (phase == 'clear') await session.logout(revoke: false);
      await empty();
      return;
    }
    if (phase == 'seed') {
      await empty();
      await session.login(pairingFixture());
    } else {
      check(phase == 'restore' || phase == 'logout');
      final previous = await vault.read();
      await session.restore();
      check(previous != null && await vault.read() != previous);
    }
    check(session.signedIn);
    final cache = session.authenticatedDiscussionCache()!;
    if (phase != 'seed') check((await cache.read()).single.draft == 'fixture');
    await cache.write([
      OfflineDiscussion(
        roomId: 'aaaaaaaa-1111-4111-8111-111111111111',
        threadId: 'bbbbbbbb-1111-4111-8111-111111111111',
        roomName: 'Storage test',
        threadTitle: 'Retirement',
        capturedAt: DateTime.now().toUtc(),
        messages: const [],
        draft: 'fixture',
      ),
    ]);
    check((await cache.read()).single.draft == 'fixture');
    if (phase == 'logout') {
      check(await session.logout());
      check(!session.signedIn && session.cleanupWarning == null);
      await empty();
    }
  } finally {
    await session.dispose();
  }
}

Future<void> main() async {
  try {
    final line = await stdin
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .first;
    final input = line.split(':');
    check(input.length == 2);
    await exercise(input.first, input.last);
    stdout.writeln('passed');
    await stdout.flush();
    exit(0);
  } catch (_) {
    // No exception strings, paths, identifiers or credential values on stdout.
    exit(1);
  }
}
