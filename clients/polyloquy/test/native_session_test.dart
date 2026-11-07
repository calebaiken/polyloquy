import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/session_authorization.dart';

import 'auth_support.dart';

void main() {
  test('trusted setup rejects origin issuer redirect identity and unknown-field substitutions', () {
    final good = setupFields();
    expect(pairingFixture().origin.toString(), 'https://agency.example/');
    for (final patch in <Map<String, dynamic>>[
      {'origin': 'http://agency.example'},
      {'origin': 'https://user:secret@agency.example'},
      {'origin': 'https://agency.example/private'},
      {'issuer': 'https://identity.example/realms/private?token=x'},
      {'issuer': 'https://identity.example/realms/private#x'},
      {'issuer': 'https://identity.example/realms/private/'},
      {'clientId': 'shared-client'},
      {'redirectUri': 'http://localhost:18282/callback'},
      {'redirectUri': 'http://127.0.0.1:18282/foreign'},
      {'redirectUri': 'http://127.0.0.1:18282/callback?token=x'},
      {'epoch': 'foreign'},
      {'platform': 'web'},
      {'version': 2},
      {'ownerSubject': ''},
      {'clientSecret': 'refused'},
    ]) {
      expect(
        () => AgencyPairing.parse(jsonEncode({...good, ...patch})),
        throwsA(isA<AuthFailure>()),
        reason: patch.keys.single,
      );
    }
    expect(() => AgencyPairing.parse('x' * 4097), throwsA(isA<AuthFailure>()));
  });
  test('login commits token-free marker before driver and probe before protected refresh record', () async {
    final p = pairingFixture(),
        store = MemoryCredentials(),
        driver = FakeAuthDriver(pairingFixture());
    driver.onLogin = () async {
      expect(jsonDecode(store.value!)['phase'], 'signing_in');
      expect(store.value, isNot(contains('synthetic-refresh')));
      return tokenFixture(p);
    };
    final session = NativeSession(
      store,
      driverFactory: (_) => driver,
      probe: (p, access, {revoke = false}) async {
        expect(jsonDecode(store.value!)['phase'], 'signing_in');
        expect(access, 'synthetic-access');
        return sessionFixture(p);
      },
    );
    try {
      await session.login(p);
      final stored = jsonDecode(store.value!);
      expect(stored['phase'], 'active');
      expect(stored['refresh'], 'synthetic-refresh');
      expect(store.value, isNot(contains('synthetic-access')));
      final stamp = await session.authorize();
      expect(stamp.headers, {
        ...p.bindingHeaders,
        'authorization': 'Bearer synthetic-access',
      });
      stamp.assertCurrent();
    } finally {
      await session.dispose();
    }
  });
  test('cold restore sends one marked refresh and concurrent request callers share its outcome', () async {
    final p = pairingFixture(), store = MemoryCredentials();
    store.value = jsonEncode({
      'version': 1,
      'phase': 'active',
      'pairing': p.toJson(),
      'refresh': 'original',
    });
    final driver = FakeAuthDriver(p),
        held = Completer<AuthTokens>(),
        entered = Completer<void>();
    driver.onRefresh = (old) async {
      expect(old, 'original');
      expect(jsonDecode(store.value!)['phase'], 'rotating');
      expect(store.value, isNot(contains('original')));
      entered.complete();
      return held.future;
    };
    final session = NativeSession(
      store,
      driverFactory: (_) => driver,
      probe: (p, access, {revoke = false}) async => sessionFixture(p),
    );
    try {
      final restoring = session.restore();
      await entered.future;
      final callers = List.generate(8, (_) => session.authorize());
      expect(driver.refreshCalls, 1);
      held.complete(tokenFixture(p, refresh: 'replacement'));
      await restoring;
      expect((await Future.wait(callers)).length, 8);
      expect(driver.refreshCalls, 1);
      expect(jsonDecode(store.value!)['refresh'], 'replacement');
    } finally {
      await session.dispose();
    }
  });
  test('lost refresh outcome leaves no reusable token and restart requires interactive login without replay', () async {
    final p = pairingFixture(),
        store = MemoryCredentials(),
        driver = FakeAuthDriver(pairingFixture());
    store.value = jsonEncode({
      'version': 1,
      'phase': 'active',
      'pairing': p.toJson(),
      'refresh': 'never-replay',
    });
    driver.onRefresh = (_) async => throw StateError('synthetic lost response');
    final session = NativeSession(
      store,
      driverFactory: (_) => driver,
      probe: (p, access, {revoke = false}) async => sessionFixture(p),
    );
    await expectLater(session.restore(), throwsA(isA<AuthFailure>()));
    expect(driver.refreshCalls, 1);
    expect(jsonDecode(store.value!)['phase'], 'rotating');
    expect(store.value, isNot(contains('never-replay')));
    await session.dispose();
    var factories = 0;
    final restarted = NativeSession(
      store,
      driverFactory: (p) {
        factories++;
        return FakeAuthDriver(p);
      },
    );
    try {
      await expectLater(restarted.restore(), throwsA(isA<AuthFailure>()));
      expect(factories, 0);
      expect(restarted.signedIn, false);
    } finally {
      await restarted.dispose();
    }
  });
  test(
    'failed marker persistence stops before any identity exchange',
    () async {
      final p = pairingFixture(),
          store = MemoryCredentials(),
          driver = FakeAuthDriver(pairingFixture());
      store.beforeWrite = (_) async =>
          throw StateError('synthetic storage locked');
      final session = NativeSession(store, driverFactory: (_) => driver);
      try {
        await expectLater(session.login(p), throwsA(isA<AuthFailure>()));
        expect(driver.loginCalls, 0);
        expect(driver.refreshCalls, 0);
        expect(session.signedIn, false);
      } finally {
        await session.dispose();
      }
    },
  );
  test('logout during ignored cancellation discards late refresh and cannot resurrect the protected record', () async {
    final p = pairingFixture(),
        store = MemoryCredentials(),
        driver = FakeAuthDriver(pairingFixture()),
        held = Completer<AuthTokens>(),
        entered = Completer<void>();
    store.value = jsonEncode({
      'version': 1,
      'phase': 'active',
      'pairing': p.toJson(),
      'refresh': 'old',
    });
    driver.onRefresh = (_) async {
      entered.complete();
      return held.future;
    };
    final session = NativeSession(
      store,
      driverFactory: (_) => driver,
      probe: (p, access, {revoke = false}) async => sessionFixture(p),
    );
    final restoring = session.restore();
    final rejected = expectLater(restoring, throwsA(isA<AuthFailure>()));
    await entered.future;
    expect(await session.logout(), false);
    expect(store.value, null);
    expect(session.signedIn, false);
    expect(() => session.login(p), throwsA(isA<AuthFailure>()));
    held.complete(tokenFixture(p, refresh: 'late'));
    await rejected;
    expect(store.value, null);
    expect(session.signedIn, false);
    await session.dispose();
  });
  test('wrong agency epoch in live session readback prevents authority and active storage', () async {
    final p = pairingFixture(), store = MemoryCredentials();
    final session = NativeSession(
      store,
      driverFactory: FakeAuthDriver.new,
      probe: (p, access, {revoke = false}) async => {
        ...sessionFixture(p),
        'epoch': 'foreign',
      },
    );
    try {
      await expectLater(session.login(p), throwsA(isA<AuthFailure>()));
      expect(session.signedIn, false);
      expect(jsonDecode(store.value!)['phase'], 'signing_in');
      await expectLater(session.authorize(), throwsA(isA<AuthFailure>()));
    } finally {
      await session.dispose();
    }
  });
  test('near expiry has one rotating exchange for parallel callers and invalidates prior authorization stamps', () async {
    final p = pairingFixture(),
        store = MemoryCredentials(),
        driver = FakeAuthDriver(pairingFixture()),
        held = Completer<AuthTokens>(),
        entered = Completer<void>();
    driver.onLogin = () async => tokenFixture(p, seconds: 10);
    driver.onRefresh = (_) async {
      entered.complete();
      return held.future;
    };
    final session = NativeSession(
      store,
      driverFactory: (_) => driver,
      probe: (p, access, {revoke = false}) async => sessionFixture(p),
    );
    try {
      await session.login(p);
      final callers = List.generate(8, (_) => session.authorize());
      await entered.future;
      expect(driver.refreshCalls, 1);
      expect(jsonDecode(store.value!)['phase'], 'rotating');
      held.complete(
        tokenFixture(p, access: 'renewed-access', refresh: 'renewed-refresh'),
      );
      final stamps = await Future.wait(callers);
      expect(driver.refreshCalls, 1);
      expect(
        stamps.every(
          (stamp) => stamp.headers['authorization'] == 'Bearer renewed-access',
        ),
        true,
      );
      await session.logout(revoke: false);
      expect(() => stamps.first.assertCurrent(), throwsA(isA<AuthFailure>()));
    } finally {
      if (!held.isCompleted) held.complete(tokenFixture(p));
      await session.dispose();
    }
  });
  test('oversize whole session envelope never exposes access authority or persists an oversized blob', () async {
    final p = pairingFixture(),
        store = MemoryCredentials(),
        driver = FakeAuthDriver(pairingFixture());
    driver.onLogin = () async => tokenFixture(p, refresh: 'x' * 2400);
    final session = NativeSession(
      store,
      driverFactory: (_) => driver,
      probe: (p, access, {revoke = false}) async => sessionFixture(p),
    );
    try {
      await expectLater(session.login(p), throwsA(isA<AuthFailure>()));
      expect(session.signedIn, false);
      expect(utf8.encode(store.value!).length, lessThanOrEqualTo(2560));
      expect(jsonDecode(store.value!)['phase'], 'signing_in');
    } finally {
      await session.dispose();
    }
  });
  test('failed local deletion stays a reported failure and still attempts remote revocation', () async {
    final p = pairingFixture(), store = MemoryCredentials();
    var remoteCalls = 0, invalidations = 0;
    final session = NativeSession(
      store,
      driverFactory: FakeAuthDriver.new,
      onInvalidated: () => invalidations++,
      probe: (p, access, {revoke = false}) async {
        if (revoke) {
          remoteCalls++;
          return {'revoked': true};
        }
        return sessionFixture(p);
      },
    );
    try {
      await session.login(p);
      store.failRemove = true;
      await expectLater(session.logout(), throwsA(isA<AuthFailure>()));
      expect(session.signedIn, false);
      expect(session.cleanupWarning, isNotNull);
      expect(remoteCalls, 1);
      expect(invalidations, greaterThanOrEqualTo(2));
      expect(store.value, isNot(contains('synthetic-refresh')));
    } finally {
      store.failRemove = false;
      await session.dispose();
    }
  });
}
