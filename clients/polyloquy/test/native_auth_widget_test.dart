import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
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

  const windowsTicketChannel = MethodChannel('app.polyloquy/secure_input');
  void nativeDialog(Future<String?> Function() reply) {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(windowsTicketChannel, (call) async {
      expect(call.method, 'enrollmentTicket');
      expect(call.arguments, isNull);
      return reply();
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(windowsTicketChannel, null),
    );
  }

  Future<void> press(WidgetTester tester, String label) async {
    final button = find.text(label);
    await tester.ensureVisible(button);
    await tester.tap(button);
    await tester.pumpAndSettle();
  }

  testWidgets(
    'Windows keeps the ticket out of the Flutter fields and waits for explicit browser enrollment',
    (tester) async {
      final session = _PendingEnrollment();
      final replies = <String?>[ticket, null, ticket];
      nativeDialog(() async => replies.removeAt(0));
      await tester.pumpWidget(PolyloquyApp(sessionFactory: (_) => session));
      await tester.enterText(
        field('Private agency setup'),
        jsonEncode(pairingFixture().toJson()),
      );
      await press(tester, 'Use enrollment invitation');
      await tester.enterText(field('Enrollment ID'), enrollmentId);
      expect(field('Single-use ticket'), findsNothing);
      await press(tester, 'Enter single-use ticket');
      expect(find.text(ticket, skipOffstage: false), findsNothing);
      await press(tester, 'Replace single-use ticket');
      expect(find.text('Enter single-use ticket'), findsOneWidget);
      await press(tester, 'Enter single-use ticket');
      expect(session.attempts, isEmpty);
      await press(tester, 'Enroll with browser');
      expect(session.attempts.single.ticket, ticket);
      expect(session.attempts.single.id, enrollmentId);
      expect(find.text('Replace single-use ticket'), findsNothing);
      session.outcome.completeError(
        const AuthFailure('synthetic browser outcome'),
      );
      await tester.pumpAndSettle();
      await tester.pumpWidget(const SizedBox.shrink());
    },
    variant: TargetPlatformVariant.only(TargetPlatform.windows),
  );

  testWidgets(
    'Windows retains only its own prompt through an inactive view and ignores a result from an older form',
    (tester) async {
      var pending = Completer<String?>();
      nativeDialog(() => pending.future);
      await tester.pumpWidget(const PolyloquyApp());
      await press(tester, 'Use enrollment invitation');
      await tester.enterText(field('Enrollment ID'), enrollmentId);
      await press(tester, 'Enter single-use ticket');
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pump();
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();
      pending.complete(ticket);
      await tester.pumpAndSettle();
      expect(find.text('Replace single-use ticket'), findsOneWidget);

      pending = Completer<String?>();
      await press(tester, 'Replace single-use ticket');
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pump();
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();
      pending.complete(null);
      await tester.pumpAndSettle();
      expect(find.text('Enter single-use ticket'), findsOneWidget);
      expect(find.text('Replace single-use ticket'), findsNothing);
      final idField = field('Enrollment ID');
      final controller = tester.widget<TextField>(idField).controller!;
      expect(controller.text, enrollmentId);

      pending = Completer<String?>();
      await press(tester, 'Enter single-use ticket');
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      await tester.pump();
      expect(controller.text, isEmpty);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(idField, findsNothing);
      await press(tester, 'Use enrollment invitation');
      pending.complete(ticket);
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(idField).controller!.text,
        isEmpty,
      );
      expect(find.text('Enter single-use ticket'), findsOneWidget);
      expect(find.text('Replace single-use ticket'), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
    },
    variant: TargetPlatformVariant.only(TargetPlatform.windows),
  );

  testWidgets(
    'Windows discards native replies received before the view resumes',
    (tester) async {
      late Completer<String?> pending;
      nativeDialog(() => pending.future);
      await tester.pumpWidget(const PolyloquyApp());

      for (final reply in [ticket, null]) {
        pending = Completer<String?>();
        await press(tester, 'Use enrollment invitation');
        final idField = field('Enrollment ID');
        final controller = tester.widget<TextField>(idField).controller!;
        expect(controller.text, isEmpty);
        await tester.enterText(idField, enrollmentId);
        await press(tester, 'Enter single-use ticket');
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
        await tester.pump();
        expect(idField, findsOneWidget);

        pending.complete(reply);
        await tester.pumpAndSettle();
        expect(controller.text, isEmpty);
        expect(idField, findsNothing);
        expect(find.text('Replace single-use ticket'), findsNothing);
        expect(find.text(ticket, skipOffstage: false), findsNothing);

        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        await tester.pumpAndSettle();
        expect(idField, findsNothing);
      }
      await tester.pumpWidget(const SizedBox.shrink());
    },
    variant: TargetPlatformVariant.only(TargetPlatform.windows),
  );

  testWidgets(
    'Windows reports native dialog failure without displaying its payload or using a Flutter ticket field',
    (tester) async {
      nativeDialog(
        () async => throw PlatformException(code: 'fixture', message: ticket),
      );
      await tester.pumpWidget(const PolyloquyApp());
      await press(tester, 'Use enrollment invitation');
      await press(tester, 'Enter single-use ticket');
      expect(
        find.textContaining('Windows ticket field could not be opened'),
        findsOneWidget,
      );
      expect(find.text(ticket, skipOffstage: false), findsNothing);
      expect(field('Single-use ticket'), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
    },
    variant: TargetPlatformVariant.only(TargetPlatform.windows),
  );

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
    'iOS clears oversized ticket edits and submits only an exact ticket',
    (tester) async {
      final session = _PendingEnrollment();
      final pairing = pairingFixture();
      await tester.pumpWidget(PolyloquyApp(sessionFactory: (_) => session));
      await tester.enterText(
        field('Private agency setup'),
        jsonEncode(pairing.toJson()),
      );

      for (final (edit, retained) in [
        ('${ticket}A', '${ticket}A'),
        ('$ticket${'A' * 48}', ''),
        ('$ticket😀', ''),
      ]) {
        final controller = await enterInvitation(tester);
        expect(controller.text, ticket);
        await tester.enterText(field('Single-use ticket'), edit);
        expect(controller.text, retained);
        await press(tester, 'Enroll with browser');
        expect(session.attempts, isEmpty);
        expect(
          find.text('Check the enrollment ID and single-use ticket.'),
          findsOneWidget,
        );
      }

      final controller = await enterInvitation(tester);
      await press(tester, 'Enroll with browser');
      expect(controller.text, isEmpty);
      expect(session.attempts, [
        (pairing: pairing.namespace, id: enrollmentId, ticket: ticket),
      ]);
      session.outcome.completeError(
        const AuthFailure('synthetic browser outcome'),
      );
      await tester.pumpAndSettle();
      await tester.pumpWidget(const SizedBox.shrink());
    },
    variant: TargetPlatformVariant.only(TargetPlatform.iOS),
  );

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
