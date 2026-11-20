import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_name_button.dart';

class _Transport extends Fake implements AgencyApi {
  @override
  String get namespace => 'same-synthetic-agency';
}

class _Model extends AgencyModel {
  AgencyApi? _transport;
  @override
  AgencyApi? get agencyApi => _transport;

  void bind(AgencyApi? api, String room, {bool online = true}) {
    _transport = api;
    roomId = room;
    connected = api != null && online;
    notifyListeners();
  }
}

void main() {
  const workspace = 'New workspace';
  const discussion = 'New discussion';
  const agent = 'New persistent mock agent';

  Future<void> mount(
    WidgetTester tester,
    _Model model,
    String title,
    List<String> saved,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ListenableBuilder(
            listenable: model,
            builder: (context, _) => AgencyNameButton(
              model: model,
              title: title,
              icon: Icons.add,
              roomId: title == workspace ? null : model.roomId,
              onCreate: (name) async => saved.add(name),
            ),
          ),
        ),
      ),
    );
  }

  Future<void> open(WidgetTester tester, String title) async {
    await tester.tap(find.widgetWithText(OutlinedButton, title));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsOneWidget);
  }

  for (final title in [workspace, discussion, agent]) {
    testWidgets(
      '$title purges its open draft and rejects old session callbacks',
      (tester) async {
        final model = _Model()..bind(_Transport(), 'room');
        final saved = <String>[];
        await mount(tester, model, title, saved);
        final oldOpen = tester
            .widget<OutlinedButton>(find.byType(OutlinedButton))
            .onPressed!;
        await open(tester, title);
        await tester.enterText(find.byType(TextField), 'old private name');
        final oldText = tester.widget<TextField>(find.byType(TextField));
        final oldCreate = tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, 'Create'))
            .onPressed!;
        final oldCancel = tester
            .widget<TextButton>(find.widgetWithText(TextButton, 'Cancel'))
            .onPressed!;
        // A 401 clears the model synchronously. A new session can subsequently
        // bind to the very same agency and workspace.
        model.bind(null, '');
        model.bind(_Transport(), 'room');
        oldText.onSubmitted!('late input');
        oldCreate();
        await tester.pumpAndSettle();
        expect(find.byType(AlertDialog), findsNothing);
        expect(find.text('old private name'), findsNothing);
        oldOpen();
        await tester.pumpAndSettle();
        expect(find.byType(AlertDialog), findsNothing);
        await open(tester, title);
        oldCancel();
        oldCreate();
        oldText.onChanged!('late input');
        await tester.pumpAndSettle();
        expect(find.byType(AlertDialog), findsOneWidget);
        expect(
          tester
              .widget<EditableText>(find.byType(EditableText))
              .controller
              .text,
          isEmpty,
        );
        expect(saved, isEmpty);
        await tester.enterText(find.byType(TextField), '  fresh name  ');
        await tester.tap(find.text('Create'));
        await tester.pumpAndSettle();
        expect(saved, ['fresh name']);
        expect(tester.takeException(), isNull);
      },
    );
  }

  for (final title in [discussion, agent]) {
    testWidgets(
      '$title closes when its workspace changes within the same session',
      (tester) async {
        final api = _Transport();
        final model = _Model()..bind(api, 'one');
        final saved = <String>[];
        await mount(tester, model, title, saved);
        await open(tester, title);
        await tester.enterText(find.byType(TextField), 'private room one');
        model.bind(api, 'two');
        await tester.pumpAndSettle();
        expect(find.byType(AlertDialog), findsNothing);
        expect(find.text('private room one'), findsNothing);
        expect(saved, isEmpty);
      },
    );
  }

  testWidgets(
    'workspace creation keeps its draft through a same-session disconnect and requires explicit submit',
    (tester) async {
      final api = _Transport();
      final model = _Model()..bind(api, 'one');
      final saved = <String>[];
      await mount(tester, model, workspace, saved);
      await open(tester, workspace);
      await tester.enterText(find.byType(TextField), '  my workspace  ');
      model.bind(api, 'two', online: false);
      await tester.tap(find.text('Create'));
      await tester.pumpAndSettle();
      expect(find.byType(AlertDialog), findsOneWidget);
      model.bind(api, 'two');
      await tester.pumpAndSettle();
      expect(saved, isEmpty);
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      expect(saved, ['my workspace']);
    },
  );

  testWidgets(
    'completed dialog cannot dispatch across an immediate authority change',
    (tester) async {
      final model = _Model()..bind(_Transport(), 'one');
      final saved = <String>[];
      await mount(tester, model, discussion, saved);
      await open(tester, discussion);
      final text = tester.widget<TextField>(find.byType(TextField));
      text.onSubmitted!('in transit');
      model.bind(_Transport(), 'one');
      await tester.pumpAndSettle();
      expect(saved, isEmpty);
      expect(find.byType(AlertDialog), findsNothing);
    },
  );
}
