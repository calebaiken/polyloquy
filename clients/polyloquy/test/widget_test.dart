import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/main.dart';

void main() {
  for (final width in [390.0, 1280.0]) {
    testWidgets(
      'native navigation and honest development connection state at width $width',
      (tester) async {
        tester.view.physicalSize = Size(width, 844);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        await tester.pumpWidget(const PolyloquyApp());
        await tester.pumpAndSettle();
        expect(find.text('Polyloquy'), findsOneWidget);
        expect(
          find.textContaining('installation acceptance remain open'),
          findsOneWidget,
        );
        expect(find.textContaining('Disconnected'), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.tap(find.text('Agents'));
        await tester.pumpAndSettle();
        expect(
          find.textContaining('inspect its persistent agents'),
          findsOneWidget,
        );
        await tester.tap(find.text('Activity'));
        await tester.pumpAndSettle();
        expect(find.text('No executions in this workspace.'), findsOneWidget);
        await tester.tap(find.text('Inbox'));
        await tester.pumpAndSettle();
        expect(
          find.text('Select a workspace to open its mailboxes.'),
          findsOneWidget,
        );
        await tester.tap(find.text('Conversation'));
        await tester.pumpAndSettle();
        expect(find.textContaining('discussion to begin'), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
      },
    );
  }
}
