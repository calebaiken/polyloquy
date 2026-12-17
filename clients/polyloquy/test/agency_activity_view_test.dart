import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_activity.dart';
import 'package:polyloquy/agency_activity_view.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';

const room = '10000000-0000-4000-8000-000000000000';
const thread = '20000000-0000-4000-8000-000000000000';
const other = '20000000-0000-4000-8000-000000000001';
String runId(int i) =>
    '30000000-0000-4000-8000-${i.toString().padLeft(12, '0')}';

Json summary(int i) => {
  'id': runId(i),
  'threadId': i == 0 ? other : thread,
  'roomId': room,
  'state': i == 0 ? 'waiting_approval' : 'completed',
  'mode': 'panel',
  'participants': [
    {'label': i == 0 ? 'Saved name' : 'Reviewer'},
  ],
  'invocations': 1,
  'spentUsd': 0,
};

Json directory(int count) => {
  'threads': [
    {'id': thread, 'roomId': room, 'title': 'Original'},
    {'id': other, 'roomId': room, 'title': 'Target discussion'},
  ],
  'runs': List.generate(count, summary),
};

class _ActivityModel extends AgencyModel {
  _ActivityModel() {
    roomId = room;
    threadId = thread;
    connected = true;
    snapshot = directory(26);
  }
  final opened = <ActivityEntry>[];
  @override
  Future<void> openActivityRun(ActivityEntry entry) async {
    opened.add(entry);
  }
}

void main() {
  test(
    'Activity omits duplicate, orphan, malformed and cross-room targets',
    () {
      final snapshot = directory(4);
      (snapshot['threads'] as List).add({'id': thread, 'roomId': room});
      (snapshot['runs'] as List<Json>).addAll([
        summary(4)..['threadId'] = runId(8),
        summary(5)
          ..['threadId'] = other
          ..['roomId'] = thread,
        summary(6)
          ..['threadId'] = other
          ..['id'] = 'invalid',
      ]);
      expect(ActivityEntry.fromWorkspace(snapshot, room).single.id, runId(0));
      (snapshot['runs'] as List).add(summary(0));
      expect(ActivityEntry.fromWorkspace(snapshot, room), isEmpty);
    },
  );

  for (final width in [320.0, 402.0, 1280.0]) {
    testWidgets('Activity paginates and finds another discussion at $width', (
      tester,
    ) async {
      tester.view.physicalSize = Size(width, 874);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final model = _ActivityModel();
      addTearDown(model.dispose);
      Future<void> mount({bool foreground = true}) async {
        await tester.pumpWidget(
          MaterialApp(
            home: MediaQuery(
              data: MediaQueryData(
                textScaler: TextScaler.linear(width == 320 ? 1.5 : 1),
              ),
              child: Scaffold(
                body: SingleChildScrollView(
                  padding: const EdgeInsets.all(16),
                  child: AgencyActivityView(
                    model: model,
                    foreground: foreground,
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
      }

      Future<void> tap(String label) async {
        final target = find.text(label).first;
        await tester.ensureVisible(target);
        await tester.pumpAndSettle();
        await tester.tap(target);
        await tester.pumpAndSettle();
      }

      await mount();
      expect(find.text('Original'), findsNWidgets(25));
      expect(find.text('Target discussion'), findsNothing);
      await tap('Show older runs');
      expect(find.text('Target discussion'), findsOneWidget);
      await tap('Waiting for approval (1)');
      expect(find.text('Original'), findsNothing);
      await tester.enterText(find.byType(TextField), 'Reviewer');
      await tester.pumpAndSettle();
      expect(find.text('No runs match these filters.'), findsOneWidget);
      await tap('All activity');
      expect(find.text('Original'), findsNWidgets(25));
      for (final query in ['sAVed Name', 'Target', runId(0)]) {
        await tester.enterText(find.byType(TextField), query);
        await tester.pumpAndSettle();
        expect(find.text('Target discussion'), findsOneWidget);
        expect(find.text('Original'), findsNothing);
      }
      expect(model.opened, isEmpty);
      await tap('Open discussion and review');
      expect(model.opened.single.id, runId(0));
      await mount(foreground: false);
      await tap('Open discussion and review');
      model.connected = false;
      await mount();
      await tap('Open discussion and review');
      expect(model.opened, hasLength(1));
      expect(tester.takeException(), isNull);
    });
  }
}
