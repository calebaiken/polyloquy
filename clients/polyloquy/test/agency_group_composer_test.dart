import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_group_composer.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_run_plan.dart';

class _Model extends AgencyModel {
  final sent = <MockRunPlan>[];
  _Model() {
    connected = true;
    roomId = 'room';
    threadId = 'topic';
    snapshot = {
      'mockRunPreconditions': true,
      'models': [
        {'id': 'mock', 'provider': 'mock', 'enabled': true},
        {'id': 'live', 'provider': 'openai', 'enabled': true},
      ],
      'agents': [
        for (final name in ['Alpha', 'Beta', 'Live', 'Retired', 'Foreign'])
          {
            'id': name,
            'label': name,
            'roomId': name == 'Foreign' ? 'other' : 'room',
            'modelId': name == 'Live' ? 'live' : 'mock',
            'version': 1,
            'enabled': name != 'Retired',
          },
      ],
    };
    setDraft('Review this observation');
  }
  @override
  Future<void> submitPlan(MockRunPlan plan) async => sent.add(plan);
}

void main() {
  test('rosters reject repeated identities, unbounded groups and invalid single-agent plans', () {
    final model = _Model();
    addTearDown(model.dispose);
    final pair = model.mockAgents.values.toList();
    expect(pair.map((a) => a.id), ['Alpha', 'Beta']);
    expect(
      () => MockRunPlan(DiscussionMode.panel, [pair.first, pair.first]),
      throwsArgumentError,
    );
    expect(() => MockRunPlan(DiscussionMode.manual, pair), throwsArgumentError);
    expect(
      () => MockRunPlan(DiscussionMode.panel, [
        for (var i = 0; i < 9; i++)
          (id: 'a$i', version: 1, label: 'A', modelId: 'mock'),
      ]),
      throwsArgumentError,
    );
    expect(MockRunPlan(DiscussionMode.panel, pair).invocationLimit, 2);
    expect(MockRunPlan(DiscussionMode.roundtable, pair).invocationLimit, 4);
    expect(MockRunPlan(DiscussionMode.debate, pair).invocationLimit, 5);
    expect(MockRunPlan(DiscussionMode.delegation, pair).invocationLimit, 3);
    model.snapshot.remove('mockRunPreconditions');
    expect(model.canStartDiscussion, isFalse);
  });

  for (final width in [390.0, 1280.0]) {
    testWidgets(
      'group selection at width $width preserves order and blocks stale reviews',
      (tester) async {
        tester.view.physicalSize = Size(width, 844);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final model = _Model();
        addTearDown(model.dispose);
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: SingleChildScrollView(
                child: ListenableBuilder(
                  listenable: model,
                  builder: (_, _) => AgencyGroupComposer(model: model),
                ),
              ),
            ),
          ),
        );
        Future<void> tap(String text) async {
          final found = find.text(text).last;
          await tester.ensureVisible(found);
          await tester.tap(found);
          await tester.pumpAndSettle();
        }

        await tap('Group discussion');
        expect(find.text('Live'), findsNothing);
        await tap('Beta');
        expect(find.text('Start mock panel'), findsNothing);
        await tap('Alpha');
        await tap('Panel');
        await tap('Delegation');
        expect(find.text('Delegation · Beta, Alpha'), findsOneWidget);
        expect(find.textContaining('Up to 3 mock calls'), findsOneWidget);
        final old = tester
            .widget<FilledButton>(find.byType(FilledButton))
            .onPressed!;
        await tap('Start mock delegation');
        expect(model.sent.single.agents.first.id, 'Beta');
        expect(model.sent.single.limits['maxDepth'], 1);
        model.setDraft('New observation');
        old();
        await tester.pumpAndSettle();
        expect(model.sent, hasLength(1));
        final agents = model.snapshot['agents'] as List;
        model.snapshot = {
          ...model.snapshot,
          'agents': [
            {...agents.first as Json, 'version': 2},
            ...agents.skip(1),
          ],
        };
        model.setDraft('Revised');
        await tester.pumpAndSettle();
        expect(find.text('Start mock delegation'), findsNothing);
        await tap('Clear group');
        expect(find.textContaining('Version 2'), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
      },
    );
  }
}
