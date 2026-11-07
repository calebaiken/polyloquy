import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/main.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/session_authorization.dart';

import 'auth_support.dart';

class _RevokedOnRead extends NativeSession {
  final void Function() invalidated;
  bool active = false;
  _RevokedOnRead(this.invalidated) : super(MemoryCredentials());
  @override
  AgencyPairing get pairing => pairingFixture();
  @override
  bool get signedIn => active;
  @override
  Future<void> login(AgencyPairing pairing) async {
    active = true;
  }

  @override
  Future<AuthorizationStamp> authorize() async {
    active = false;
    invalidated();
    throw const AuthFailure('Synthetic session revoked during data load');
  }
}

void main() {
  testWidgets(
    'data-load session invalidation cannot leave a signed-in success notice',
    (tester) async {
      await tester.pumpWidget(
        PolyloquyApp(
          sessionFactory: (invalidated) => _RevokedOnRead(invalidated),
        ),
      );
      await tester.enterText(
        find.byType(TextField).first,
        jsonEncode(pairingFixture().toJson()),
      );
      await tester.tap(find.text('Sign in with browser'));
      await tester.pumpAndSettle();
      expect(
        find.text('Session ended while loading agency data. Sign in again.'),
        findsOneWidget,
      );
      expect(find.textContaining('Signed in to '), findsNothing);
      expect(find.textContaining('Signed in ·'), findsNothing);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    },
  );
  testWidgets('invalid setup never opens protected storage or a browser', (
    tester,
  ) async {
    var factories = 0;
    await tester.pumpWidget(
      PolyloquyApp(
        sessionFactory: (invalidated) {
          factories++;
          return NativeSession(MemoryCredentials());
        },
      ),
    );
    await tester.enterText(find.byType(TextField).first, 'invalid setup');
    await tester.tap(find.text('Sign in with browser'));
    await tester.pumpAndSettle();
    expect(factories, 0);
    expect(find.textContaining('Obtain a fresh setup'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets(
    'canceling sign-in clears local record and ignores a late browser result',
    (tester) async {
      final store = MemoryCredentials(),
          p = pairingFixture(),
          driver = FakeAuthDriver(pairingFixture()),
          held = Completer<AuthTokens>();
      var probes = 0;
      driver.onLogin = () => held.future;
      await tester.pumpWidget(
        PolyloquyApp(
          sessionFactory: (invalidated) => NativeSession(
            store,
            onInvalidated: invalidated,
            driverFactory: (_) => driver,
            probe: (p, access, {revoke = false}) async {
              probes++;
              return sessionFixture(p);
            },
          ),
        ),
      );
      await tester.enterText(
        find.byType(TextField).first,
        jsonEncode(p.toJson()),
      );
      await tester.tap(find.text('Sign in with browser'));
      await tester.pumpAndSettle();
      expect(driver.loginCalls, 1);
      expect(jsonDecode(store.value!)['phase'], 'signing_in');
      await tester.tap(find.text('Cancel sign-in / sign out'));
      await tester.pumpAndSettle();
      expect(store.value, null);
      held.complete(tokenFixture(p));
      await tester.pumpAndSettle();
      expect(probes, 0);
      expect(find.textContaining('Signed in ·'), findsNothing);
      expect(store.value, null);
      expect(tester.takeException(), isNull);
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Sign in with browser'),
            )
            .onPressed,
        isNotNull,
      );
      expect(
        tester
            .widget<OutlinedButton>(
              find.widgetWithText(OutlinedButton, 'Resume saved agency'),
            )
            .onPressed,
        isNotNull,
      );
      expect(
        tester.widget<TextField>(find.byType(TextField).first).enabled,
        isTrue,
      );
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    },
  );
}
