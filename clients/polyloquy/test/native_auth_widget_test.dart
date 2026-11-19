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

class _PendingEnrollment extends NativeSession {
  _PendingEnrollment() : super(MemoryCredentials());

  final outcome = Completer<void>();
  final attempts = <({String pairing, String id, String ticket})>[];

  @override
  Future<void> enroll(
    AgencyPairing pairing, {
    required String enrollmentId,
    required String ticket,
  }) {
    attempts.add((
      pairing: pairing.namespace,
      id: enrollmentId,
      ticket: ticket,
    ));
    return outcome.future;
  }
}

void main() {
  const enrollmentId = '55555555-5555-4555-8555-555555555555';
  const ticket = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  Finder field(String label) => find.widgetWithText(TextField, label);

  Future<TextEditingController> enterInvitation(WidgetTester tester) async {
    final open = find.text('Use enrollment invitation');
    await tester.ensureVisible(open);
    await tester.tap(open);
    await tester.pumpAndSettle();
    final idField = field('Enrollment ID');
    final ticketField = field('Single-use ticket');
    await tester.ensureVisible(idField);
    await tester.enterText(idField, enrollmentId);
    await tester.ensureVisible(ticketField);
    await tester.enterText(ticketField, ticket);
    final input = tester.widget<TextField>(ticketField);
    expect(input.obscureText, isTrue);
    expect(input.enableIMEPersonalizedLearning, isFalse);
    expect(input.enableSuggestions, isFalse);
    expect(input.autofillHints, isNull);
    return input.controller!;
  }

  testWidgets(
    'enrollment submits once and clears the ticket before browser completion',
    (tester) async {
      final session = _PendingEnrollment();
      await tester.pumpWidget(PolyloquyApp(sessionFactory: (_) => session));
      final pairing = pairingFixture();
      await tester.enterText(
        field('Private agency setup'),
        jsonEncode(pairing.toJson()),
      );
      final controller = await enterInvitation(tester);
      final submit = find.widgetWithText(FilledButton, 'Enroll with browser');
      await tester.ensureVisible(submit);
      final submitAgain = tester.widget<FilledButton>(submit).onPressed!;
      await tester.tap(submit);
      submitAgain();
      await tester.pumpAndSettle();
      expect(controller.text, isEmpty);
      expect(field('Single-use ticket'), findsNothing);
      expect(session.attempts, [
        (pairing: pairing.namespace, id: enrollmentId, ticket: ticket),
      ]);
      session.outcome.completeError(const AuthFailure(ticket));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Enrollment could not be confirmed'),
        findsOneWidget,
      );
      expect(find.textContaining(ticket), findsNothing);
      expect(find.text('Sign in with browser'), findsOneWidget);
      expect(session.attempts.length, 1);
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets(
    'invalid input, cancellation, backgrounding, and disposal clear ticket entry',
    (tester) async {
      var factories = 0;
      await tester.pumpWidget(
        PolyloquyApp(
          sessionFactory: (_) {
            factories++;
            return _PendingEnrollment();
          },
        ),
      );
      final invalid = await enterInvitation(tester);
      await tester.enterText(field('Enrollment ID'), 'invalid');
      await tester.ensureVisible(find.text('Enroll with browser'));
      await tester.tap(find.text('Enroll with browser'));
      await tester.pumpAndSettle();
      expect(invalid.text, isEmpty);
      expect(
        find.text('Check the enrollment ID and single-use ticket.'),
        findsOneWidget,
      );

      final canceled = await enterInvitation(tester);
      await tester.ensureVisible(find.text('Cancel enrollment'));
      await tester.tap(find.text('Cancel enrollment'));
      await tester.pumpAndSettle();
      expect(canceled.text, isEmpty);
      expect(field('Single-use ticket'), findsNothing);

      final backgrounded = await enterInvitation(tester);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pump();
      expect(backgrounded.text, isEmpty);
      expect(field('Single-use ticket'), findsNothing);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();

      final disposed = await enterInvitation(tester);
      await tester.pumpWidget(const SizedBox.shrink());
      expect(disposed.text, isEmpty);
      expect(factories, 0);
    },
  );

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
