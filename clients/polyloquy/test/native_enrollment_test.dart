import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/native_session.dart';

import 'auth_support.dart';

const invitationId = '77777777-7777-4777-8777-777777777777';
final ticket = 'T' * 43;

void main() {
  for (final outcome in [
    'active',
    'lost after commit',
    'lost before commit',
    'denied',
    'redirect',
    'wrong client',
    'wrong enrollment',
    'different session device',
    'wrong epoch',
    'oversize',
    'duplicate key',
    'malformed claim type',
    'non-JSON session',
    'duplicate session key',
    'logout during claim',
  ]) {
    test('enrollment on loopback: $outcome', () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final pairing = AgencyPairing.parse(
        jsonEncode(setupFields(origin: 'http://127.0.0.1:${server.port}')),
        testLoopback: true,
      );
      final store = MemoryCredentials();
      final session = NativeSession(store, driverFactory: FakeAuthDriver.new);
      final seen = <String>[];
      final enteredClaim = Completer<void>(), release = Completer<void>();
      final canonical = sessionFixture(pairing);
      server.listen((request) async {
        final path = request.uri.toString();
        seen.add('${request.method} $path');
        expect(
          request.headers.value('authorization'),
          'Bearer synthetic-access',
        );
        final response = request.response;
        response.headers.contentType = ContentType.json;
        if (path == '/api/enrollments/claim') {
          expect(session.signedIn, isFalse);
          expect(jsonDecode(store.value!)['phase'], 'signing_in');
          pairing.bindingHeaders.forEach(
            (k, v) => expect(request.headers.value(k), v),
          );
          expect(request.headers.contentType?.mimeType, 'application/json');
          expect(jsonDecode(await utf8.decoder.bind(request).join()), {
            'enrollmentId': invitationId,
            'ticket': ticket,
          });
          enteredClaim.complete();
          if (outcome.startsWith('lost ')) {
            (await response.detachSocket(writeHeaders: false)).destroy();
            return;
          }
          if (outcome == 'logout during claim') await release.future;
          if (outcome == 'denied') response.statusCode = 409;
          if (outcome == 'malformed claim type') {
            response.headers.set('content-type', 'application/json; broken=');
          }
          if (outcome == 'redirect') {
            response.statusCode = 307;
            response.headers.set('location', '/refused');
          }
          final receipt = jsonEncode({
            'enrollmentId': outcome == 'wrong enrollment'
                ? pairing.epoch
                : invitationId,
            'deviceId': canonical['deviceId'],
            'clientId': outcome == 'wrong client' ? 'other' : pairing.clientId,
            'state': 'active',
          });
          response.write(switch (outcome) {
            'oversize' => ' ' * 4097 + receipt,
            'duplicate key' => '{"state":"other",${receipt.substring(1)}',
            _ => receipt,
          });
        } else if (path == '/api/session') {
          expect(session.signedIn, isFalse);
          expect(jsonDecode(store.value!)['phase'], 'signing_in');
          if (outcome == 'lost before commit') response.statusCode = 401;
          if (outcome == 'non-JSON session') {
            response.headers.contentType = ContentType.text;
          }
          final sessionBody = jsonEncode({
            ...canonical,
            if (outcome == 'wrong epoch') 'epoch': pairing.accountId,
            if (outcome == 'different session device')
              'deviceId': pairing.epoch,
          });
          response.write(
            outcome == 'duplicate session key'
                ? '{"epoch":"other",${sessionBody.substring(1)}'
                : sessionBody,
          );
        } else {
          response.statusCode = 404;
        }
        await response.close();
      });
      try {
        final enrolling = session.enroll(
          pairing,
          enrollmentId: invitationId,
          ticket: ticket,
        );
        if (outcome == 'active' || outcome == 'lost after commit') {
          await enrolling;
          expect(session.signedIn, isTrue);
          expect(jsonDecode(store.value!)['refresh'], 'synthetic-refresh');
          (await session.authorize()).assertCurrent();
        } else {
          final failed = expectLater(enrolling, throwsA(isA<AuthFailure>()));
          if (outcome == 'logout during claim') {
            await enteredClaim.future;
            expect(await session.logout(revoke: false), isFalse);
            release.complete();
          }
          await failed;
          expect(session.signedIn, isFalse);
          expect(store.value ?? '', isNot(contains('synthetic-refresh')));
          await expectLater(session.authorize(), throwsA(isA<AuthFailure>()));
        }
        expect(seen, [
          'POST /api/enrollments/claim',
          if ([
            'active',
            'lost after commit',
            'lost before commit',
            'different session device',
            'wrong epoch',
            'non-JSON session',
            'duplicate session key',
          ].contains(outcome))
            'GET /api/session',
        ]);
        for (final value in store.writes) {
          expect(value, isNot(contains(ticket)));
          expect(value, isNot(contains(invitationId)));
          expect(value, isNot(contains('synthetic-access')));
        }
      } finally {
        if (!release.isCompleted) release.complete();
        await session.dispose();
        await server.close(force: true);
      }
    });
  }

  test(
    'invalid invitation is rejected before browser or protected store access',
    () async {
      final store = MemoryCredentials();
      final driver = FakeAuthDriver(pairingFixture());
      final session = NativeSession(store, driverFactory: (_) => driver);
      try {
        for (final (id, secret) in [('bad', ticket), (invitationId, 'wrong')]) {
          expect(
            () => session.enroll(
              pairingFixture(),
              enrollmentId: id,
              ticket: secret,
            ),
            throwsA(isA<AuthFailure>()),
          );
        }
        expect(driver.loginCalls, 0);
        expect(store.opened, isFalse);
      } finally {
        await session.dispose();
      }
    },
  );
}
