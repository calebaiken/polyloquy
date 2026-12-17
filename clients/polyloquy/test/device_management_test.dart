import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_devices.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/device_management.dart';
import 'package:polyloquy/main.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/owner_enrollment.dart';
import 'package:polyloquy/session_authorization.dart';

import 'auth_support.dart';

const _currentId = '55555555-5555-4555-8555-555555555555';
const _peerId = '66666666-6666-4666-8666-666666666666';
const _peerName = 'Studio workstation';
const _revoke = '/api/devices/$_peerId/revoke';
const _blockedJob = {
  'state': 'blocked',
  'phase': 'verify_binding',
  'attempts': 1,
  'nextAttemptAt': 0,
  'reason': 'private-cleanup-diagnostic',
};

class _Authorization implements AgencyAuthorization {
  _Authorization(this.pairing);

  @override
  final AgencyPairing pairing;
  int generation = 1;
  bool active = true;
  final denied = <int>[];
  @override
  Object get authorizationContext => generation;
  @override
  Future<AuthorizationStamp> authorize() async {
    if (!active) throw const AuthFailure('Session is closed');
    final original = generation;
    return AuthorizationStamp(
      {
        ...pairing.bindingHeaders,
        'authorization': 'Bearer signed-loopback-test',
      },
      () {
        if (!active || original != generation) {
          throw const AuthFailure('Session changed');
        }
      },
    );
  }

  @override
  void reject(int status) {
    denied.add(status);
  }
}

Map<String, Object?> _devices(AgencyPairing p, {bool revoked = false}) => {
  'items': [
    <String, Object?>{
      'id': _peerId,
      'label': _peerName,
      'clientId': 'polyloquy-device-9f22990b499840b9be5c4dcc618fed9c',
      'epoch': p.epoch,
      'createdAt': '2026-04-02T13:00:00.000Z',
      'state': revoked ? 'revoked' : 'active',
      if (revoked) ...{
        'revokedAt': '2026-04-03T13:00:00.000Z',
        'idpCleanup': 'pending',
      },
    },
    {
      'id': _currentId,
      'label': 'This test machine',
      'clientId': p.clientId,
      'epoch': p.epoch,
      'createdAt': '2026-04-01T13:00:00.000Z',
      'state': 'active',
    },
  ],
  'limit': 100,
  'historyTruncated': false,
};

class _Scenario {
  _Scenario(this.pairing);
  final AgencyPairing pairing;
  final paths = <String>[], bodies = <String>[];
  final headers = <Map<String, String?>>[];
  String Function()? listing;
  int revokeStatus = 200;
  String revokeBody = '{"revoked":true,"idpCleanup":"pending"}';
  bool revoked = false;
  final invites = _InviteWire();

  ({int status, String body}) handle(
    String method,
    String path,
    String body,
    Map<String, String?> stamps,
  ) {
    paths.add('$method $path');
    bodies.add(body);
    headers.add(stamps);
    if (path.startsWith('/api/enrollments')) {
      return invites.handle(method, path, body);
    }
    if (method == 'GET' && path == '/api/session') {
      return (status: 200, body: jsonEncode(sessionFixture(pairing)));
    }
    if (method == 'GET' && path == '/api/state') {
      return (
        status: 200,
        body: jsonEncode({
          'eventCursor': 0,
          for (final field in [
            'rooms',
            'threads',
            'agents',
            'messages',
            'runs',
            'models',
            'approvals',
            'artifacts',
          ])
            field: [],
        }),
      );
    }
    if (method == 'GET' && path == '/api/devices') {
      return (
        status: 200,
        body:
            listing?.call() ?? jsonEncode(_devices(pairing, revoked: revoked)),
      );
    }
    if (method == 'POST' && path == _revoke) {
      if (revokeStatus == 200) revoked = true;
      return (status: revokeStatus, body: revokeBody);
    }
    return (status: 404, body: '{"error":"Unknown test route"}');
  }
}

Future<void> _overLoopback(
  Future<void> Function(_Authorization, _Scenario, AgencyDeviceDirectory) body,
) => HttpOverrides.runZoned(() async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  final p = AgencyPairing.parse(
    jsonEncode(setupFields(origin: 'http://127.0.0.1:${server.port}')),
    testLoopback: true,
  );
  final authorization = _Authorization(p), scenario = _Scenario(p);
  final directory = AgencyDeviceDirectory.secure(authorization);
  server.listen((request) async {
    final payload = await utf8.decoder.bind(request).join();
    final result = scenario.handle(
      request.method,
      request.uri.toString(),
      payload,
      {
        for (final key in ['authorization', ...p.bindingHeaders.keys])
          key: request.headers.value(key),
      },
    );
    request.response.statusCode = result.status;
    request.response.headers.contentType = ContentType.json;
    request.response.write(result.body);
    await request.response.close();
  });
  try {
    await body(authorization, scenario, directory);
  } finally {
    directory.close();
    await server.close(force: true);
  }
}, createHttpClient: _NativeHttp().createHttpClient);

class _NativeHttp extends HttpOverrides {}

Future<void> _press(WidgetTester tester, String label) async {
  final action = find.text(label);
  await tester.ensureVisible(action);
  await tester.tap(action);
  await _settleDeviceReads(tester);
}

Future<void> _settleDeviceReads(WidgetTester tester) async {
  // An indeterminate progress bar keeps scheduling frames until the real
  // stream has completed. Let the stream advance before settling animations.
  bool inviting() => tester
      .widgetList<LinearProgressIndicator>(find.byType(LinearProgressIndicator))
      .any((progress) => progress.semanticsLabel == 'Contacting agency');
  await tester.pump();
  if (!inviting()) await tester.pumpAndSettle();
  bool reading() =>
      inviting() ||
      tester
          .widgetList<OutlinedButton>(
            find.widgetWithText(OutlinedButton, 'Refresh list'),
          )
          .any((button) => button.onPressed == null) ||
      find.text('Loading authoritative agency data…').evaluate().isNotEmpty;
  for (var pass = 0; pass < 40 && reading(); pass++) {
    // Network streams can complete without scheduling a Flutter frame. Allow
    // the asynchronous work to run, then render and inspect the actual state.
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 5)),
    );
    await tester.pump(const Duration(milliseconds: 5));
  }
  await tester.pumpAndSettle();
  expect(
    reading(),
    isFalse,
    reason: 'Wait for the invitation, device or agency request to finish.',
  );
}

class _WidgetTransport extends HttpOverrides {
  _WidgetTransport(this.wire);
  final _Scenario wire;
  @override
  HttpClient createHttpClient(SecurityContext? context) => _Client(wire);
}

Future<void> _withWidgetTransport(
  WidgetTester tester,
  _Scenario wire,
  Future<void> Function() run,
) async {
  // Pointer dispatch and frame callbacks can run in the binding's zone.
  final previous = HttpOverrides.current;
  final local = _WidgetTransport(wire);
  HttpOverrides.global = local;
  try {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await run();
  } finally {
    HttpOverrides.global = previous;
  }
}

Future<void> _openList(WidgetTester tester, _Scenario wire) async {
  final before = wire.paths.length;
  String status() => tester
      .widgetList<Text>(find.byType(Text))
      .map((w) => w.data ?? '')
      .where(
        (s) =>
            s.contains('installations') ||
            s.contains('verified') ||
            s.contains('Signing') ||
            s.contains('Loading') ||
            s.contains('Session') ||
            s.contains('Sign-in') ||
            s.contains('Signed in'),
      )
      .join(' / ');
  expect(
    find.text('Manage installations'),
    findsOneWidget,
    reason: '${wire.paths} ${status()}',
  );
  await _press(tester, 'Manage installations');
  await tester.pump();
  expect(
    wire.paths.skip(before),
    ['GET /api/session', 'GET /api/devices'],
    reason:
        'The foreground screen must read the session and device directory. ${status()}',
  );
  expect(find.text('The device list could not be verified.'), findsNothing);
}

const _invId = '77777777-7777-4777-8777-777777777777';
const _newDevice = '88888888-8888-4888-8888-888888888888';
const _client = 'polyloquy-device-99999999-9999-4999-8999-999999999999';
final _testTicket = 'aB2_' * 10 + '3-Z';

class _InviteWire {
  final created = DateTime.now().millisecondsSinceEpoch;
  final data = <String, dynamic>{};
  int code = 200;
  bool delivered = false;
  bool retired = false;
  bool loseTicket = false;
  bool duplicate = false;
  void Function()? onResponse;

  ({int status, String body}) handle(String method, String path, String body) {
    onResponse?.call();
    if (code != 200) {
      return (
        status: code,
        body: jsonEncode({'error': 'upstream-private-value'}),
      );
    }
    if (path == '/api/enrollments/$_invId/delivery') {
      if (delivered) return (status: 409, body: '{}');
      delivered = true;
      if (loseTicket) return (status: 503, body: '{}');
      return (
        status: 200,
        body: jsonEncode({
          'enrollmentId': _invId,
          'ticket': _testTicket,
          'expiresAt': created + 600000,
        }),
      );
    }
    if (path == '/api/enrollments/$_invId/retire') retired = true;
    final response = jsonEncode({
      'id': _invId,
      'clientId': _client,
      'deviceId': _newDevice,
      'label': 'Studio',
      'platform': 'ios',
      'createdAt': created,
      'expiresAt': created + 600000,
      'state': retired ? 'retired' : 'ready',
      'deliveryAvailable': !retired && !delivered,
      ...data,
    });
    return (
      status: 200,
      body: duplicate ? '{"id":"$_invId",${response.substring(1)}' : response,
    );
  }
}

void _invitationTests() {
  test(
    'owner checks proof headers, immutable setup and only delivers once',
    () async {
      await _overLoopback((auth, wire, directory) async {
        final owner = OwnerEnrollment(auth, _currentId);
        addTearDown(owner.close);
        final first = await owner.create('Studio', EnrollmentPlatform.ios);
        expect(owner.setup(first).toJson(), {
          ...auth.pairing.toJson(),
          'platform': 'ios',
          'clientId': _client,
          'redirectUri': 'app.polyloquy:/callback',
        });
        expect(owner.setup(first).namespace, isNot(contains(_testTicket)));
        expect(owner.canDeliver(first), true);
        final fresh = await owner.status(first.id);
        await expectLater(
          owner.deliver(first),
          throwsA(isA<AgencyException>()),
        );
        final sent = owner.deliver(fresh);
        await expectLater(
          owner.deliver(fresh),
          throwsA(isA<AgencyException>()),
        );
        expect((await sent).ticket == _testTicket, true);
        expect(owner.canDeliver(fresh), false);
        await expectLater(
          owner.deliver(fresh),
          throwsA(isA<AgencyException>()),
        );
        final retired = await owner.retire(fresh);
        expect(retired.state, 'retired');
        expect(wire.paths, [
          'POST /api/enrollments',
          'GET /api/enrollments/$_invId',
          'POST /api/enrollments/$_invId/delivery',
          'POST /api/enrollments/$_invId/retire',
        ]);
        for (final headers in wire.headers) {
          expect(headers, {
            'authorization': 'Bearer signed-loopback-test',
            ...auth.pairing.bindingHeaders,
          });
        }
        final firstBody = jsonDecode(wire.bodies.first) as Json;
        expect(
          firstBody.remove('requestKey'),
          matches(RegExp(r'^[a-zA-Z0-9_-]{32}$')),
        );
        expect(firstBody, {
          'platform': 'ios',
          'label': 'Studio',
          'redirectUri': 'app.polyloquy:/callback',
        });
        expect(wire.bodies.skip(1), ['', '{}', '{}']);
      });
    },
  );
  test(
    'ambiguous creation retries the same request, lost delivery is not retried',
    () async {
      await _overLoopback((auth, wire, directory) async {
        final owner = OwnerEnrollment(auth, _currentId);
        addTearDown(owner.close);
        wire.invites.code = 503;
        await expectLater(
          owner.create('Studio', EnrollmentPlatform.ios),
          throwsA(
            isA<AgencyException>().having(
              (e) => e.message,
              'redacted',
              isNot(contains('upstream-private-value')),
            ),
          ),
        );
        wire.invites.code = 200;
        await expectLater(
          owner.create('Other', EnrollmentPlatform.ios),
          throwsA(isA<AgencyException>()),
        );
        final ready = await owner.create('Studio', EnrollmentPlatform.ios);
        expect(wire.bodies.length, 2);
        expect(wire.bodies.first, wire.bodies.last);
        wire.invites.loseTicket = true;
        await expectLater(
          owner.deliver(ready),
          throwsA(isA<AgencyException>()),
        );
        wire.invites.delivered = false;
        final again = await owner.status(ready.id);
        expect(owner.canDeliver(again), false);
        await expectLater(
          owner.deliver(again),
          throwsA(isA<AgencyException>()),
        );
        expect(
          wire.paths.where((path) => path.endsWith('/delivery')),
          hasLength(1),
        );
      });
    },
  );
  test(
    'status lookup cannot reconstruct a callback or grant ticket access',
    () async {
      await _overLoopback((auth, wire, directory) async {
        final owner = OwnerEnrollment(auth, _currentId);
        addTearDown(owner.close);
        await expectLater(
          owner.status('../$_invId'),
          throwsA(isA<AgencyException>()),
        );
        final record = await owner.status(_invId);
        expect(() => owner.setup(record), throwsA(isA<AgencyException>()));
        expect(owner.canDeliver(record), false);
        wire.invites.data['clientId'] =
            'polyloquy-device-00000000-0000-4000-8000-000000000001';
        await expectLater(
          owner.status(record.id),
          throwsA(isA<AgencyException>()),
        );
        wire.invites.data.clear();
        expect((await owner.retire(record)).state, 'retired');
        expect(wire.paths, [
          'GET /api/enrollments/$_invId',
          'GET /api/enrollments/$_invId',
          'POST /api/enrollments/$_invId/retire',
        ]);
      });
    },
  );
  test(
    'malformed, duplicate and cross-installation responses fail closed',
    () async {
      await _overLoopback((auth, wire, directory) async {
        for (final patch in <Json>[
          {'platform': 'windows'},
          {'label': 'Another'},
          {'clientId': auth.pairing.clientId},
          {'deviceId': _currentId},
          {'id': 'not-an-id'},
          {'expiresAt': wire.invites.created + 600001},
          {'additional': 'private'},
          {'state': 'retired'},
          {'duplicate': true},
        ]) {
          final owner = OwnerEnrollment(auth, _currentId);
          wire.invites.data
            ..clear()
            ..addAll(patch);
          wire.invites.duplicate =
              wire.invites.data.remove('duplicate') == true;
          await expectLater(
            owner.create('Studio', EnrollmentPlatform.ios),
            throwsA(isA<AgencyException>()),
          );
          owner.close();
        }
        expect(wire.paths, everyElement('POST /api/enrollments'));
      });
    },
  );
  test('expired tickets and authorizations replaced during delivery never return a secret', () async {
    await _overLoopback((auth, wire, directory) async {
      final owner = OwnerEnrollment(auth, _currentId);
      addTearDown(owner.close);
      final expired = OwnerEnrollment(auth, _currentId);
      addTearDown(expired.close);
      wire.invites.data.addAll({'createdAt': 1, 'expiresAt': 600001});
      final old = await expired.create('Studio', EnrollmentPlatform.ios);
      await expectLater(expired.deliver(old), throwsA(isA<AgencyException>()));
      wire.invites.data.clear();
      final ready = await owner.create('Studio', EnrollmentPlatform.ios);
      wire.invites.onResponse = () {
        auth.generation++;
      };
      await expectLater(owner.deliver(ready), throwsA(isA<AgencyException>()));
      expect(owner.active, false);
      expect(
        wire.paths.where((path) => path.endsWith('/delivery')),
        hasLength(1),
      );
    });
  });
  test(
    'resume refuses changed sessions and mismatched registration data',
    () async {
      await _overLoopback((auth, wire, directory) async {
        final original = OwnerEnrollment(auth, _currentId);
        await original.create('Studio', EnrollmentPlatform.ios);
        final saved = original.pause!;
        original.close();
        final same = OwnerEnrollment(auth, _currentId);
        addTearDown(same.close);
        wire.invites.data['label'] = 'Different';
        await expectLater(same.resume(saved), throwsA(isA<AgencyException>()));
        auth.generation++;
        final changed = OwnerEnrollment(auth, _currentId);
        addTearDown(changed.close);
        await expectLater(
          changed.resume(saved),
          throwsA(isA<AgencyException>()),
        );
        expect(wire.paths, [
          'POST /api/enrollments',
          'GET /api/enrollments/$_invId',
        ]);
      });
    },
  );
  for (final background in [false, true]) {
    testWidgets(
      'owner confirms a separate setup and a one-time ticket, background=$background',
      (tester) async {
        final auth = _Authorization(pairingFixture());
        final wire = _Scenario(auth.pairing);
        tester.view.physicalSize = const Size(375, 812);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        await _withWidgetTransport(tester, wire, () async {
          await tester.pumpWidget(
            MaterialApp(
              home: Scaffold(
                body: SingleChildScrollView(
                  child: DeviceManagement(authorization: auth),
                ),
              ),
            ),
          );
          Future<void> press(String label) => _press(tester, label);
          await _openList(tester, wire);
          await press('Invite installation');
          await tester.enterText(find.byType(TextField), 'Studio');
          await press('iPhone');
          await press('Review invitation');
          expect(wire.paths, hasLength(2));
          await press('Create invitation');
          final text = tester
              .widget<SelectableText>(
                find.byKey(const ValueKey('installation-setup')),
              )
              .data!;
          expect(jsonDecode(text)['clientId'], _client);
          expect(text.contains(_testTicket), isFalse);
          if (background) {
            tester.binding.handleAppLifecycleStateChanged(
              AppLifecycleState.inactive,
            );
            await tester.pump();
            tester.binding.handleAppLifecycleStateChanged(
              AppLifecycleState.resumed,
            );
            await tester.pumpAndSettle();
            await _openList(tester, wire);
            await press('Invite installation');
            await press('Resume invitation');
            expect(wire.paths.last, 'GET /api/enrollments/$_invId');
            expect(
              wire.paths.where((p) => p == 'POST /api/enrollments'),
              hasLength(1),
            );
            expect(
              tester
                  .widget<SelectableText>(
                    find.byKey(const ValueKey('installation-setup')),
                  )
                  .data,
              text,
            );
          }
          await press('Prepare ticket');
          expect(wire.paths.where((p) => p.endsWith('/delivery')), isEmpty);
          final stale = tester
              .widget<FilledButton>(
                find.widgetWithText(FilledButton, 'Show ticket once'),
              )
              .onPressed!;
          await press('Show ticket once');
          stale();
          await tester.pump();
          expect(find.text('Hide ticket'), findsOneWidget);
          expect(find.byType(SelectableText), findsNothing);
          expect(
            tester.binding.rootElement!.toStringDeep().contains(_testTicket),
            isFalse,
          );
          if (background) {
            tester.binding.handleAppLifecycleStateChanged(
              AppLifecycleState.inactive,
            );
            await tester.pump();
            tester.binding.handleAppLifecycleStateChanged(
              AppLifecycleState.resumed,
            );
            await tester.pumpAndSettle();
            expect(find.text('Manage installations'), findsOneWidget);
          } else {
            await tester.pump(const Duration(seconds: 61));
            await tester.pumpAndSettle();
            expect(find.text('Prepare ticket'), findsNothing);
            await press('Retire invitation');
            await press('Back');
            expect(wire.invites.retired, isFalse);
            await press('Retire invitation');
            await press('Confirm retirement');
            expect(wire.invites.retired, isTrue);
          }
          expect(find.text('Hide ticket'), findsNothing);
          expect(
            wire.paths.where((p) => p.endsWith('/delivery')),
            hasLength(1),
          );
          await tester.pumpWidget(const SizedBox.shrink());
        });
      },
    );
  }
  testWidgets(
    'owner verifies MFA explicitly without replaying a denied action',
    (tester) async {
      final auth = _Authorization(pairingFixture());
      final wire = _Scenario(auth.pairing);
      var verified = 0;
      wire.invites.code = 403;
      await _withWidgetTransport(tester, wire, () async {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: SingleChildScrollView(
                child: DeviceManagement(
                  authorization: auth,
                  onVerifyOwnerMfa: () async {
                    verified++;
                  },
                ),
              ),
            ),
          ),
        );
        await _openList(tester, wire);
        await _press(tester, 'Invite installation');
        await _press(tester, 'Find by enrollment ID');
        await tester.enterText(find.byType(TextField), _invId);
        await _press(tester, 'Check invitation');
        expect(find.textContaining('upstream-private-value'), findsNothing);
        expect(verified, 0);
        await _press(tester, 'Verify owner MFA');
        expect(verified, 1);
        expect(wire.paths, [
          'GET /api/session',
          'GET /api/devices',
          'GET /api/enrollments/$_invId',
        ]);
        expect(find.text('Manage installations'), findsOneWidget);
        await tester.pumpWidget(const SizedBox.shrink());
      });
    },
  );
}

void main() {
  _invitationTests();
  test(
    'the scripted widget transport serves a verified session and inventory',
    () async {
      final auth = _Authorization(pairingFixture());
      final wire = _Scenario(auth.pairing);
      final api = AgencyApi.secure(auth, client: _Client(wire));
      try {
        final session = await api.request(
          '/api/session',
          strictJsonBytes: 4096,
        );
        auth.pairing.verifySession(session);
        expect(session.length, 7);
        final directory = await HttpOverrides.runZoned(
          () async => AgencyDeviceDirectory.secure(auth),
          createHttpClient: (_) => _Client(wire),
        );
        try {
          expect((await directory.load()).items, hasLength(2));
        } finally {
          directory.close();
        }
      } finally {
        api.close();
      }
    },
  );
  test('secure HTTP revokes only an observed peer and sends its exact binding once', () async {
    await _overLoopback((authorization, wire, directory) async {
      final page = await directory.load();
      final self = page.items.singleWhere((d) => d.isCurrent);
      final peer = page.items.singleWhere((d) => !d.isCurrent);
      expect(self.id, _currentId);
      expect(self.canRevoke, isFalse);
      expect(peer.id, _peerId);
      expect(peer.canRevoke, isTrue);
      expect(page.historyTruncated, isFalse);
      await expectLater(
        directory.revoke(self),
        throwsA(isA<AgencyException>()),
      );
      final receipt = await directory.revoke(peer);
      expect(receipt.deviceId, _peerId);
      expect(receipt.idpCleanup, 'pending');
      await expectLater(
        directory.revoke(peer),
        throwsA(isA<AgencyException>()),
      );
      expect(wire.paths, [
        'GET /api/session',
        'GET /api/devices',
        'POST $_revoke',
      ]);
      expect(wire.bodies, ['', '', '{}']);
      for (final stamp in wire.headers) {
        expect(stamp, {
          'authorization': 'Bearer signed-loopback-test',
          ...authorization.pairing.bindingHeaders,
        });
      }
      final changed = (await directory.load()).items.singleWhere(
        (d) => d.id == _peerId,
      );
      expect(changed.canRevoke, isFalse);
      expect(changed.isActive, isFalse);
      expect(changed.idpCleanup, 'pending');
      expect(changed.cleanupBlocked, isFalse);
    });
  });

  test(
    'blocked cleanup keeps the pending receipt and cannot be revoked again',
    () async {
      await _overLoopback((authorization, wire, directory) async {
        final list = _devices(authorization.pairing, revoked: true);
        final peer = (list['items'] as List).first as Map;
        peer['cleanupStatus'] = _blockedJob;
        wire.listing = () => jsonEncode(list);
        final blocked = (await directory.load()).items.singleWhere(
          (d) => d.id == _peerId,
        );
        expect(blocked.isActive, isFalse);
        expect(blocked.idpCleanup, 'pending');
        expect(blocked.cleanupBlocked, isTrue);
        expect(blocked.canRevoke, isFalse);
        await expectLater(
          directory.revoke(blocked),
          throwsA(isA<AgencyException>()),
        );
        expect(wire.paths.where((path) => path.startsWith('POST')), isEmpty);
      });
    },
  );

  test('a ticket to revoke a peer cannot move between directory instances or sessions', () async {
    await _overLoopback((authorization, wire, directory) async {
      final old = (await directory.load()).items.singleWhere(
        (d) => !d.isCurrent,
      );
      final other = AgencyDeviceDirectory.secure(authorization);
      try {
        await other.load();
        await expectLater(other.revoke(old), throwsA(isA<AgencyException>()));
        final latest = (await directory.load()).items.singleWhere(
          (d) => !d.isCurrent,
        );
        await expectLater(
          directory.revoke(old),
          throwsA(isA<AgencyException>()),
        );
        authorization.generation++;
        await expectLater(
          directory.revoke(latest),
          throwsA(isA<AgencyException>()),
        );
      } finally {
        other.close();
      }
      expect(wire.paths.where((path) => path.startsWith('POST')), isEmpty);
    });
  });

  test('ambiguous responses consume the selection once and recent MFA refusal is redacted', () async {
    await _overLoopback((authorization, wire, directory) async {
      var peer = (await directory.load()).items.singleWhere(
        (d) => !d.isCurrent,
      );
      wire.revokeBody =
          '{"revoked":false,"revoked":true,"idpCleanup":"pending"}';
      await expectLater(
        directory.revoke(peer),
        throwsA(isA<AgencyException>()),
      );
      await expectLater(
        directory.revoke(peer),
        throwsA(isA<AgencyException>()),
      );
      expect(wire.paths.where((path) => path == 'POST $_revoke'), hasLength(1));
      final check = (await directory.load()).items.singleWhere(
        (d) => !d.isCurrent,
      );
      expect(check.canRevoke, isFalse);
      // Start a separate active device observation to exercise the provider's recent-MFA gate.
      wire.revoked = false;
      peer = (await directory.load()).items.singleWhere((d) => !d.isCurrent);
      wire.revokeStatus = 403;
      wire.revokeBody = '{"error":"private-diagnostic-sentinel"}';
      await expectLater(
        directory.revoke(peer),
        throwsA(
          isA<AgencyException>()
              .having((e) => e.status, 'status', 403)
              .having(
                (e) => e.message,
                'redaction',
                isNot(contains('private-diagnostic-sentinel')),
              ),
        ),
      );
      await expectLater(
        directory.revoke(peer),
        throwsA(isA<AgencyException>()),
      );
      expect(wire.paths.where((path) => path == 'POST $_revoke'), hasLength(2));
    });
  });

  test(
    'a malformed inventory loses its selection and never authorizes a POST',
    () async {
      await _overLoopback((authorization, wire, directory) async {
        final peer = (await directory.load()).items.singleWhere(
          (d) => !d.isCurrent,
        );
        wire.listing = () =>
            jsonEncode(_devices(authorization.pairing))
                .replaceFirst('"limit":', '"limit":100,"limit":');
        await expectLater(directory.load(), throwsA(isA<AgencyException>()));
        await expectLater(
          directory.revoke(peer),
          throwsA(isA<AgencyException>()),
        );
        wire.listing = () =>
            jsonEncode(_devices(authorization.pairing))
                .replaceFirst(_currentId, _peerId);
        await expectLater(directory.load(), throwsA(isA<AgencyException>()));
        expect(wire.paths.where((path) => path.startsWith('POST')), isEmpty);
      });
    },
  );

  test('signed-out access stops before the first HTTP request', () async {
    await _overLoopback((authorization, wire, directory) async {
      authorization.active = false;
      await expectLater(directory.load(), throwsA(isA<AgencyException>()));
      expect(wire.paths, isEmpty);
    });
  });

  test('revoked history keeps a prior epoch and permits missing legacy cleanup status', () async {
    await _overLoopback((authorization, wire, directory) async {
      final list = _devices(authorization.pairing, revoked: true);
      final rows = list['items'] as List;
      final oldPeer = rows.first as Map;
      oldPeer['epoch'] = '77777777-7777-4777-8777-777777777777';
      oldPeer.remove('idpCleanup');
      wire.listing = () => jsonEncode(list);
      final history = (await directory.load()).items.singleWhere(
        (d) => !d.isCurrent,
      );
      expect(history.isActive, isFalse);
      expect(history.canRevoke, isFalse);
      expect(history.idpCleanup, isNull);
      expect(history.cleanupBlocked, isFalse);
      await expectLater(
        directory.revoke(history),
        throwsA(isA<AgencyException>()),
      );
      expect(wire.paths.where((path) => path.startsWith('POST')), isEmpty);
    });
  });

  testWidgets(
    'installations screen cancels or clears a stale confirmation and never repeats a submission',
    (tester) async {
      final auth = _Authorization(pairingFixture());
      final wire = _Scenario(auth.pairing);
      await _withWidgetTransport(tester, wire, () async {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(body: DeviceManagement(authorization: auth)),
          ),
        );
        Future<void> press(String label) => _press(tester, label);
        await _openList(tester, wire);
        expect(find.text(_peerName), findsOneWidget);
        expect(find.text('Revoke'), findsOneWidget);
        await press('Revoke');
        expect(find.textContaining(_peerId), findsWidgets);
        VoidCallback confirm() => tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Confirm revocation'),
            )
            .onPressed!;
        final cancelled = confirm();
        await press('Cancel');
        cancelled();
        await tester.pumpAndSettle();
        expect(find.text('Confirm revocation'), findsNothing);
        expect(wire.paths.where((path) => path == 'POST $_revoke'), isEmpty);
        await press('Revoke');
        cancelled();
        await tester.pumpAndSettle();
        expect(wire.paths.where((path) => path == 'POST $_revoke'), isEmpty);
        final backgrounded = confirm();
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.inactive,
        );
        await tester.pumpAndSettle();
        expect(find.text('Confirm revocation'), findsNothing);
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pumpAndSettle();
        await _openList(tester, wire);
        await press('Revoke');
        backgrounded();
        await tester.pumpAndSettle();
        expect(wire.paths.where((path) => path == 'POST $_revoke'), isEmpty);
        wire.revokeStatus = 403;
        wire.revokeBody = '{"error":"private-diagnostic-sentinel"}';
        await press('Confirm revocation');
        expect(
          wire.paths.where((path) => path == 'POST $_revoke'),
          hasLength(1),
        );
        expect(find.textContaining('MFA'), findsOneWidget);
        expect(
          find.textContaining('private-diagnostic-sentinel'),
          findsNothing,
        );
        expect(find.text('Revoke'), findsNothing);
        expect(find.text('Confirm revocation'), findsNothing);
        wire.revokeStatus = 200;
        wire.revokeBody = '{"revoked":true,"idpCleanup":"pending"}';
        wire.listing = () {
          final list = _devices(auth.pairing, revoked: wire.revoked);
          if (wire.revoked) {
            final peer = (list['items'] as List).first as Map;
            peer['cleanupStatus'] = _blockedJob;
          }
          return jsonEncode(list);
        };
        await press('Refresh list');
        await press('Revoke');
        final submitted = confirm();
        await press('Confirm revocation');
        submitted();
        await tester.pumpAndSettle();
        expect(
          wire.paths.where((path) => path == 'POST $_revoke'),
          hasLength(2),
        );
        expect(find.text('Revoked'), findsOneWidget);
        expect(
          find.textContaining('Agency access revoked for'),
          findsOneWidget,
        );
        expect(find.textContaining('cleanup is pending'), findsNothing);
        expect(
          find.textContaining('Contact your agency operator'),
          findsOneWidget,
        );
        expect(find.text('Revoke'), findsNothing);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pump();
      });
    },
  );

  testWidgets(
    'a refreshed revoked row distinguishes pending, blocked, completed and unreported provider cleanup',
    (tester) async {
      final auth = _Authorization(pairingFixture());
      final wire = _Scenario(auth.pairing);
      String? cleanup = 'pending';
      bool blocked = false;
      wire.listing = () {
        final list = _devices(auth.pairing, revoked: true);
        final row = (list['items'] as List).first as Map;
        if (cleanup == null) {
          row.remove('idpCleanup');
        } else {
          row['idpCleanup'] = cleanup;
        }
        if (blocked) row['cleanupStatus'] = _blockedJob;
        return jsonEncode(list);
      };
      await _withWidgetTransport(tester, wire, () async {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(body: DeviceManagement(authorization: auth)),
          ),
        );
        await _openList(tester, wire);
        expect(find.text('Revoked'), findsOneWidget);
        expect(find.text('Identity-provider cleanup pending'), findsOneWidget);
        expect(find.text('Identity-provider cleanup complete'), findsNothing);
        blocked = true;
        await _press(tester, 'Refresh list');
        expect(find.text('Revoked'), findsOneWidget);
        expect(
          find.textContaining('Contact your agency operator'),
          findsOneWidget,
        );
        expect(find.text('Identity-provider cleanup pending'), findsNothing);
        expect(find.textContaining('private-cleanup-diagnostic'), findsNothing);
        expect(find.text('Revoke'), findsNothing);
        blocked = false;
        cleanup = 'complete';
        await _press(tester, 'Refresh list');
        expect(find.text('Identity-provider cleanup pending'), findsNothing);
        expect(find.text('Identity-provider cleanup complete'), findsOneWidget);
        expect(
          find.textContaining('Contact your agency operator'),
          findsNothing,
        );
        cleanup = null;
        await _press(tester, 'Refresh list');
        expect(find.text('Revoked'), findsOneWidget);
        expect(find.text('Identity-provider cleanup pending'), findsNothing);
        expect(find.text('Identity-provider cleanup complete'), findsNothing);
        expect(find.text('Revoke'), findsNothing);
        expect(wire.paths.where((path) => path.startsWith('POST')), isEmpty);
        await tester.pumpWidget(const SizedBox.shrink());
      });
    },
  );

  testWidgets(
    'a recent MFA refusal reopens the verified pairing and requires a fresh revocation decision',
    (tester) async {
      final p = pairingFixture(), wire = _Scenario(p);
      final pendingMfa = Completer<AuthTokens>();
      final pairings = <AgencyPairing>[], probes = <bool>[];
      final store = MemoryCredentials();
      await _withWidgetTransport(tester, wire, () async {
        await tester.pumpWidget(
          PolyloquyApp(
            sessionFactory: (invalidated) => NativeSession(
              store,
              onInvalidated: invalidated,
              driverFactory: (bound) {
                pairings.add(bound);
                return FakeAuthDriver(bound)
                  ..onLogin = () async => pairings.length == 1
                      ? tokenFixture(bound, access: 'synthetic-older')
                      : pendingMfa.future;
              },
              probe: (bound, access, {revoke = false}) async {
                probes.add(revoke);
                return sessionFixture(bound);
              },
            ),
          ),
        );
        final field = find.widgetWithText(TextField, 'Private agency setup');
        final controller = tester.widget<TextField>(field).controller!;
        await tester.enterText(field, jsonEncode(p.toJson()));
        await _press(tester, 'Sign in with browser');
        expect(pairings, hasLength(1));
        // The input controller may retain a previous or edited unverified value.
        controller.text = jsonEncode(
          setupFields(origin: 'https://other.example'),
        );
        await _openList(tester, wire);
        await _press(tester, 'Revoke');
        wire.revokeStatus = 403;
        wire.revokeBody = '{"error":"private-diagnostic-sentinel"}';
        await _press(tester, 'Confirm revocation');
        await _press(tester, 'Verify owner MFA');
        expect(pairings, hasLength(2));
        expect(pairings.last.namespace, pairings.first.namespace);
        expect(pairings.last.origin, p.origin);
        expect(find.text('Confirm revocation'), findsNothing);
        expect(
          wire.paths.where((path) => path == 'POST $_revoke'),
          hasLength(1),
        );
        pendingMfa.complete(tokenFixture(p, access: 'synthetic-recent'));
        await _settleDeviceReads(tester);
        expect(
          wire.paths.where((path) => path == 'POST $_revoke'),
          hasLength(1),
        );
        expect(find.text('Revoke'), findsNothing);
        expect(probes, [false, false]);
        expect(wire.paths, isNot(contains('POST /api/session/logout')));
        expect(jsonDecode(store.value!)['phase'], 'active');
        await _openList(tester, wire);
        await _press(tester, 'Revoke');
        wire.revokeStatus = 200;
        wire.revokeBody = '{"revoked":true,"idpCleanup":"pending"}';
        await _press(tester, 'Confirm revocation');
        final posts = [
          for (var i = 0; i < wire.paths.length; i++)
            if (wire.paths[i] == 'POST $_revoke')
              wire.headers[i]['authorization'],
        ];
        expect(posts, ['Bearer synthetic-older', 'Bearer synthetic-recent']);
        expect(find.text('Revoke'), findsNothing);
        expect(find.text('Revoked'), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pump();
      });
    },
  );
}

// The widget uses the same directory, JSON validation and authorization stamps as
// the loopback checks. Synchronous test frames keep lifecycle cancellation deterministic.
class _Client extends Fake implements HttpClient {
  _Client(this.scenario);
  final _Scenario scenario;
  @override
  Duration? connectionTimeout;
  @override
  Duration idleTimeout = const Duration(seconds: 10);
  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) async =>
      _Request(scenario, method, url);
  @override
  void close({bool force = false}) {}
}

class _Headers extends Fake implements HttpHeaders {
  @override
  ContentType? contentType = ContentType.json;
  final values = <String, String?>{};
  @override
  List<String>? operator [](String name) {
    if (name == HttpHeaders.contentTypeHeader && contentType != null) {
      return [contentType.toString()];
    }
    final value = values[name];
    return value == null ? null : [value];
  }

  @override
  void set(String name, Object value, {bool preserveHeaderCase = false}) {
    values[name] = value.toString();
  }
}

class _Request extends Fake implements HttpClientRequest {
  _Request(this.scenario, this.method, this.url);
  final _Scenario scenario;
  @override
  final String method;
  final Uri url;
  final bytes = <int>[];
  @override
  final _Headers headers = _Headers();
  @override
  bool followRedirects = false;
  @override
  void add(List<int> data) => bytes.addAll(data);
  @override
  Future<HttpClientResponse> close() async {
    final reply = scenario.handle(
      method,
      url.path,
      utf8.decode(bytes),
      headers.values,
    );
    return _Response(reply.status, reply.body);
  }

  @override
  void abort([Object? exception, StackTrace? stackTrace]) {}
}

class _Response extends Stream<List<int>> implements HttpClientResponse {
  _Response(this.statusCode, String body) : bytes = utf8.encode(body);
  @override
  final int statusCode;
  final List<int> bytes;
  @override
  final _Headers headers = _Headers();
  @override
  int get contentLength => bytes.length;
  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => Stream<List<int>>.value(bytes).listen(
    onData,
    onError: onError,
    onDone: onDone,
    cancelOnError: cancelOnError,
  );
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
