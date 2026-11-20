import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_devices.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/native_session.dart';

import 'auth_support.dart';

void main() {
  test(
    'Dart enrolls with Fastify, loads agency state and revokes a peer without losing its own session',
    () => exerciseEnrollment(MemoryCredentials(), verifyDevices: true),
    timeout: const Timeout(Duration(seconds: 75)),
  );
  test(
    'Windows enrollment survives Credential Manager reopen and local sign-out clears it',
    verifyWindowsEnrollment,
    skip: !Platform.isWindows,
    timeout: const Timeout(Duration(seconds: 90)),
  );
}

Future<void> verifyWindowsEnrollment() async {
  final directory = await Directory.systemTemp.createTemp(
    'polyloquy-enrollment-vault-',
  );
  final lock = File('${directory.path}/session.lock');
  final random = Random.secure();
  final suffix = base64Url.encode(
    List.generate(24, (_) => random.nextInt(256)),
  );
  WindowsCredentialStore vault() =>
      WindowsCredentialStore.forTest('Polyloquy.test.$suffix', lock.path);
  final original = vault();
  var targetWasAbsent = false;
  Directory? cacheDirectory;
  try {
    final system32 = '${Platform.environment['SystemRoot']}/System32';
    final owner = await Process.run('$system32/whoami.exe', [
      '/user',
      '/fo',
      'csv',
      '/nh',
    ]);
    final sid = RegExp(r'\bS-1-(?:\d+-)+\d+\b')
        .firstMatch(owner.stdout as String)
        ?.group(0);
    if (owner.exitCode != 0 || sid == null) {
      fail('Could not identify the test account.');
    }
    final acl = await Process.run('$system32/icacls.exe', [
      directory.path,
      '/inheritance:r',
      '/grant:r',
      '*$sid:(OI)(CI)F',
      '*S-1-5-18:(OI)(CI)F',
    ]);
    if (acl.exitCode != 0) {
      fail('Could not restrict the fixture lock directory.');
    }
    await original.open();
    if (await original.read() != null) {
      fail('Expected a fresh test target.');
    }
    targetWasAbsent = true;
    cacheDirectory = await original.cacheDirectory();
    final enrolled = await exerciseEnrollment(original);
    final reopened = vault();
    final cold = NativeSession(reopened, testLoopback: true);
    try {
      final storedPairing = await cold.storedPairing();
      expect(storedPairing?.namespace == enrolled.pairing.namespace, isTrue);
      expect(await reopened.read() == enrolled.record, isTrue);
      await cold.logout(revoke: false);
    } finally {
      await cold.dispose();
    }
    await original.open();
    expect(await original.read() == null, isTrue);
    expect(await original.readCacheKey(), isNull);
    expect(await cacheDirectory.list().isEmpty, isTrue);
  } finally {
    try {
      if (targetWasAbsent) {
        await original.open();
        if (await original.read() != null) {
          await original.remove();
        }
        if (await original.read() != null) {
          fail('Test credential cleanup failed.');
        }
      }
    } finally {
      await original.close();
      await cacheDirectory?.delete();
      if (await lock.exists()) {
        await lock.delete();
      }
      await directory.delete();
    }
  }
}

// A failed assertion must not print the actual credential or its JSON.
bool matchesProtectedRecord(String? raw, Map<String, Object?> expected) {
  if (raw == null) return false;
  try {
    return equals(expected).matches(jsonDecode(raw), {});
  } on FormatException {
    return false;
  }
}

Future<({AgencyPairing pairing, String record})> exerciseEnrollment(
  CredentialStore store, {
  bool verifyDevices = false,
}) async {
  final process = await Process.start(
    'node',
    [
      '--max-old-space-size=128',
      '--import',
      'tsx',
      'clients/polyloquy/test/support/enrollment_agency.mjs',
    ],
    workingDirectory: Directory.current.parent.parent.path,
    environment: {
      for (final key in [
        'SystemRoot',
        'WINDIR',
        'TEMP',
        'TMP',
        'PATH',
        'PATHEXT',
      ])
        if (Platform.environment[key] != null) key: Platform.environment[key]!,
    },
    includeParentEnvironment: false,
  );
  final errors = process.stderr.drain<void>();
  final output = StreamIterator(
    process.stdout.transform(utf8.decoder).transform(const LineSplitter()),
  );
  Future<Map<String, dynamic>> frame(String command) async {
    process.stdin.writeln(command);
    await process.stdin.flush();
    if (!await output.moveNext().timeout(const Duration(seconds: 30)) ||
        output.current.length > 32768) {
      throw StateError('Missing or oversized enrollment fixture frame');
    }
    try {
      return jsonDecode(output.current) as Map<String, dynamic>;
    } catch (_) {
      throw StateError('Invalid enrollment fixture frame');
    }
  }

  NativeSession? session;
  AgencyApi? agency;
  try {
    final fixture = await frame(verifyDevices ? 'prepare-devices' : 'prepare');
    final pairing = AgencyPairing.parse(
      jsonEncode(fixture['setup']),
      testLoopback: true,
    );
    final access = fixture['access'] as String;
    final ticket = fixture['ticket'] as String;
    final driver = FakeAuthDriver(pairing)
      ..onLogin = () async {
        final expected = {
          'version': 1,
          'phase': 'signing_in',
          'pairing': pairing.toJson(),
        };
        expect(matchesProtectedRecord(await store.read(), expected), isTrue);
        return tokenFixture(pairing, access: access);
      };
    session = NativeSession(
      store,
      testLoopback: true,
      driverFactory: (_) => driver,
    );
    await session.enroll(
      pairing,
      enrollmentId: fixture['enrollmentId'] as String,
      ticket: ticket,
    );
    expect(driver.loginCalls, 1);
    expect(session.signedIn, isTrue);
    final record = await store.read();
    final expectedActive = {
      'version': 1,
      'phase': 'active',
      'pairing': pairing.toJson(),
      'refresh': 'synthetic-refresh',
    };
    expect(matchesProtectedRecord(record, expectedActive), isTrue);
    if (store is MemoryCredentials) {
      expect(store.writes.map((s) => jsonDecode(s)['phase']), [
        'signing_in',
        'active',
      ]);
      expect(
        store.writes.any((s) => s.contains(access) || s.contains(ticket)),
        isFalse,
      );
    }
    agency = AgencyApi.secure(session);
    final snapshot = await agency.snapshot();
    expect(snapshot['rooms'], isA<List>());
    expect(snapshot['eventCursor'], greaterThan(0));
    final observed = await frame('inspect');
    final report = jsonEncode(observed);
    if (report.contains(ticket) ||
        report.contains(access) ||
        RegExp(r'[\w-]{16,}\.[\w-]{16,}\.[\w-]{16,}').hasMatch(report)) {
      fail(
        'The fixture returned credential material in its inspection report.',
      );
    }
    expect(observed, {
      'state': 'consumed',
      'claimAttempts': 1,
      'consumedEvents': 1,
      'initialGrants': 1,
      'addedGrants': 1,
      'activeDeviceMatches': true,
      'ticketHashRemoved': true,
      'auditRedacted': true,
      'profileCreates': 1,
      'profileReads': 1,
      'routes': [
        ['POST', '/api/enrollments', 200],
        ['POST', '/api/enrollments/:id/delivery', 200],
        ['POST', '/api/enrollments/claim', 200],
        ['GET', '/api/session', 200],
        ['GET', '/api/state', 200],
      ],
    });
    if (verifyDevices) {
      final olderSession = NativeSession(
        MemoryCredentials(),
        testLoopback: true,
        driverFactory: (_) => FakeAuthDriver(pairing)
          ..onLogin = () async =>
              tokenFixture(pairing, access: fixture['staleAccess'] as String),
      );
      try {
        await olderSession.login(pairing);
        final limited = AgencyDeviceDirectory.secure(olderSession);
        try {
          final peer = (await limited.load()).items.singleWhere(
            (d) => !d.isCurrent,
          );
          await expectLater(
            limited.revoke(peer),
            throwsA(
              isA<AgencyException>().having(
                (e) => e.status,
                'recent MFA refusal',
                403,
              ),
            ),
          );
        } finally {
          limited.close();
        }
      } finally {
        await olderSession.dispose();
      }
      final devices = AgencyDeviceDirectory.secure(session);
      try {
        final initial = await devices.load();
        final actor = initial.items.singleWhere((d) => d.isCurrent);
        final peer = initial.items.singleWhere((d) => !d.isCurrent);
        expect(actor.isActive, isTrue);
        expect(actor.canRevoke, isFalse);
        expect(peer.label, 'Original owner');
        expect(peer.canRevoke, isTrue);
        final receipt = await devices.revoke(peer);
        expect(receipt.deviceId, peer.id);
        expect(receipt.idpCleanup, 'pending');
        final updated = await devices.load();
        expect(updated.items.singleWhere((d) => d.isCurrent).id, actor.id);
        final revoked = updated.items.singleWhere((d) => d.id == peer.id);
        expect(revoked.isActive, isFalse);
        expect(revoked.canRevoke, isFalse);
        expect(revoked.idpCleanup, 'pending');
        expect(await frame('verify-peer-revocation'), {
          'actorState': 'active',
          'targetState': 'revoked',
          'cleanup': 'pending',
          'actorAccess': 200,
          'targetAccess': 401,
          'postStatuses': [403, 200],
          'revocationEvents': 1,
          'attributedEvents': 1,
          'redacted': true,
        });
      } finally {
        devices.close();
      }
    }
    expect(await process.exitCode.timeout(const Duration(seconds: 10)), 0);
    return (pairing: pairing, record: record!);
  } finally {
    agency?.close();
    await session?.dispose();
    try {
      await process.stdin.close();
    } catch (_) {
      // The fixture may already have closed its end after inspection.
    }
    await process.exitCode.timeout(
      const Duration(seconds: 10),
      onTimeout: () {
        process.kill();
        return process.exitCode.timeout(const Duration(seconds: 5));
      },
    );
    await output.cancel();
    await errors;
  }
}
