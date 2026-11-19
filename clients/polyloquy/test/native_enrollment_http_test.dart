import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/native_session.dart';

import 'auth_support.dart';

void main() {
  test('Dart enrollment consumes one real Fastify invitation and loads agency state', () async {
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
          if (Platform.environment[key] != null)
            key: Platform.environment[key]!,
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
      final fixture = await frame('prepare');
      final pairing = AgencyPairing.parse(
        jsonEncode(fixture['setup']),
        testLoopback: true,
      );
      final access = fixture['access'] as String;
      final ticket = fixture['ticket'] as String;
      final store = MemoryCredentials();
      final driver = FakeAuthDriver(pairing)
        ..onLogin = () async => tokenFixture(pairing, access: access);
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
      expect(store.writes.map((s) => jsonDecode(s)['phase']), [
        'signing_in',
        'active',
      ]);
      expect(
        store.writes.any((s) => s.contains(access) || s.contains(ticket)),
        isFalse,
      );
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
      expect(await process.exitCode.timeout(const Duration(seconds: 10)), 0);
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
  }, timeout: const Timeout(Duration(seconds: 75)));
}
