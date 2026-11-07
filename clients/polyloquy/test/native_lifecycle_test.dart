import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/session_authorization.dart';

import 'auth_support.dart';

class _OpeningStore extends MemoryCredentials {
  int attempts = 0, closes = 0;
  bool failFirst = false;
  Completer<void>? gate;
  @override
  Future<void> open() async {
    attempts++;
    if (failFirst && attempts == 1) throw StateError('lease owned');
    await gate?.future;
    opened = true;
  }

  @override
  Future<void> close() async {
    closes++;
    await super.close();
  }
}

class _ClosingDriver extends FakeAuthDriver {
  final Completer<void> release, entered = Completer<void>();
  _ClosingDriver(super.pairing, this.release);
  @override
  Future<void> close() async {
    entered.complete();
    await release.future;
    await super.close();
  }
}

void main() {
  test('passive idle observation also waits for cancellation created by a failed operation', () async {
    final p = pairingFixture(),
        store = MemoryCredentials(),
        release = Completer<void>(),
        result = Completer<AuthTokens>(),
        entered = Completer<void>();
    final driver = _ClosingDriver(p, release);
    driver.onLogin = () {
      entered.complete();
      return result.future;
    };
    final session = NativeSession(store, driverFactory: (_) => driver);
    final login = session.login(p);
    final failed = expectLater(login, throwsA(isA<AuthFailure>()));
    await entered.future;
    var settled = false;
    final idle = session.waitForIdle().then((_) {
      settled = true;
    });
    result.completeError(const AuthFailure('Synthetic refused login'));
    try {
      await driver.entered.future;
      await failed;
      expect(settled, isFalse);
      expect(session.busy, isTrue);
    } finally {
      release.complete();
      await idle;
      await session.dispose();
    }
    expect(settled, isTrue);
    expect(session.busy, isFalse);
  });
  test('dispose retains the protected-store lease until driver cancellation settles', () async {
    final p = pairingFixture(),
        store = MemoryCredentials(),
        release = Completer<void>();
    final driver = _ClosingDriver(p, release);
    final session = NativeSession(
      store,
      driverFactory: (_) => driver,
      probe: (p, access, {revoke = false}) async => sessionFixture(p),
    );
    await session.login(p);
    final disposal = session.dispose();
    try {
      await driver.entered.future;
      await Future<void>.delayed(Duration.zero);
      expect(store.opened, isTrue);
    } finally {
      if (!release.isCompleted) release.complete();
      await disposal;
    }
    expect(store.opened, isFalse);
  });
  test(
    'dispose retains ownership while an old platform flow ignores cancellation',
    () async {
      final p = pairingFixture(),
          store = MemoryCredentials(),
          entered = Completer<void>(),
          result = Completer<AuthTokens>(),
          driver = FakeAuthDriver(pairingFixture());
      driver.onLogin = () {
        entered.complete();
        return result.future;
      };
      final session = NativeSession(
        store,
        driverFactory: (_) => driver,
        probe: (p, access, {revoke = false}) async => sessionFixture(p),
      );
      final login = session.login(p);
      final stopped = expectLater(login, throwsA(isA<AuthFailure>()));
      await entered.future;
      final disposal = session.dispose();
      try {
        await Future<void>.delayed(Duration.zero);
        expect(store.opened, isTrue);
        expect(session.signedIn, isFalse);
      } finally {
        result.complete(tokenFixture(p));
        await stopped;
        await disposal;
      }
      expect(store.opened, isFalse);
    },
  );
  test('failed protected-store ownership can be retried without recreating the session', () async {
    final store = _OpeningStore()..failFirst = true;
    var driverCalls = 0;
    final session = NativeSession(
      store,
      driverFactory: (p) {
        driverCalls++;
        return FakeAuthDriver(p);
      },
      probe: (p, access, {revoke = false}) async => sessionFixture(p),
    );
    try {
      await expectLater(
        session.login(pairingFixture()),
        throwsA(isA<AuthFailure>()),
      );
      expect(driverCalls, 0);
      await session.login(pairingFixture());
      expect(store.attempts, 2);
      expect(driverCalls, 1);
      expect(session.signedIn, true);
    } finally {
      await session.dispose();
    }
  });
  test(
    'dispose waits for a pending open then releases its late acquired lease',
    () async {
      final store = _OpeningStore()..gate = Completer<void>();
      var driverCalls = 0;
      final session = NativeSession(
        store,
        driverFactory: (p) {
          driverCalls++;
          return FakeAuthDriver(p);
        },
      );
      final login = session.login(pairingFixture());
      final denied = expectLater(login, throwsA(isA<AuthFailure>()));
      final disposal = session.dispose();
      expect(store.opened, false);
      store.gate!.complete();
      await disposal;
      await denied;
      expect(store.opened, false);
      expect(store.closes, greaterThan(0));
      expect(driverCalls, 0);
    },
  );
  test(
    'logout queues final erasure after an already pending replacement write',
    () async {
      final p = pairingFixture(),
          store = MemoryCredentials(),
          entered = Completer<void>(),
          release = Completer<void>();
      store.beforeWrite = (value) async {
        if (jsonDecode(value)['phase'] == 'active') {
          entered.complete();
          await release.future;
        }
      };
      final session = NativeSession(
        store,
        driverFactory: FakeAuthDriver.new,
        probe: (p, access, {revoke = false}) async => sessionFixture(p),
      );
      final login = session.login(p);
      final denied = expectLater(login, throwsA(isA<AuthFailure>()));
      await entered.future;
      final logout = session.logout(revoke: false);
      expect(session.signedIn, false);
      release.complete();
      expect(await logout, false);
      await denied;
      expect(store.value, null);
      expect(session.signedIn, false);
      await session.dispose();
    },
  );
}
