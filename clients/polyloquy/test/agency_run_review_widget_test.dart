import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_run_review.dart';

class _ReviewModel extends AgencyModel {
  _ReviewModel() {
    connected = true;
  }

  final Json review = {
    'tool': 'workspace.write_file',
    'args': {'path': 'draft\u202etxt', 'content': 'exact text'},
  };
  final Json artifact = {'name': 'Lab note', 'content': 'Reviewed output'};
  final submitted = <(Json, String)>[];

  @override
  bool get canReviewApprovals => connected && !refreshing;

  @override
  List<Json> get pendingApprovals => connected ? [review] : [];

  @override
  List<Json> get runArtifacts => connected ? [artifact] : [];

  @override
  Future<bool> decideApproval(Json reviewed, String decision) async {
    submitted.add((reviewed, decision));
    return true;
  }

  void loseConnection() {
    connected = false;
    notifyListeners();
  }

  void showRefresh(bool value) {
    refreshing = value;
    notifyListeners();
  }
}

Future<void> _mount(WidgetTester tester, _ReviewModel model) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: ListenableBuilder(
          listenable: model,
          builder: (_, _) => AgencyRunReview(model: model, foreground: true),
        ),
      ),
    ),
  );
}

void main() {
  testWidgets('submits the same row only after an explicit exact review', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final model = _ReviewModel();
    addTearDown(model.dispose);
    await _mount(tester, model);

    expect(find.text('Approve this action'), findsNothing);
    await tester.tap(find.text('Review tool action'));
    await tester.pumpAndSettle();
    expect(find.text('Review exact tool action'), findsOneWidget);
    expect(find.textContaining(r'draft\u202etxt'), findsOneWidget);
    expect(find.textContaining('exact text'), findsOneWidget);
    expect(model.submitted, isEmpty);
    final approve = find.widgetWithText(FilledButton, 'Approve this action');
    model.showRefresh(true);
    await tester.pump();
    expect(find.text('Review exact tool action'), findsOneWidget);
    expect(tester.widget<FilledButton>(approve).onPressed, isNull);
    model.showRefresh(false);
    await tester.pump();
    await tester.tap(find.text('Approve this action'));
    await tester.pumpAndSettle();
    expect(model.submitted, [(model.review, 'approve')]);
  });

  testWidgets('losing live scope dismisses approval details with no decision', (
    tester,
  ) async {
    final model = _ReviewModel();
    addTearDown(model.dispose);
    await _mount(tester, model);
    await tester.tap(find.text('Review tool action'));
    await tester.pumpAndSettle();
    model.loseConnection();
    await tester.pumpAndSettle();
    expect(find.text('Approve this action'), findsNothing);
    expect(find.textContaining('exact text'), findsNothing);
    expect(model.submitted, isEmpty);
  });

  testWidgets('artifact text clears when the app loses focus', (tester) async {
    final model = _ReviewModel();
    addTearDown(model.dispose);
    await _mount(tester, model);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.tap(find.text('Lab note'));
    await tester.pumpAndSettle();
    expect(find.text('Reviewed output'), findsOneWidget);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await tester.pumpAndSettle();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(find.text('Reviewed output'), findsNothing);
    expect(model.submitted, isEmpty);
  });
}
