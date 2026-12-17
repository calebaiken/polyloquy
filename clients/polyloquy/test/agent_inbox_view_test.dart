import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_inbox.dart';
import 'package:polyloquy/agent_inbox_view.dart';

const _room = '00000000-0000-4000-8000-000000000001';
const _thread = '00000000-0000-4000-8000-000000000002';
const _agent = '00000000-0000-4000-8000-000000000003';
const _message = '00000000-0000-4000-8000-000000000004';
const _delivery = '00000000-0000-4000-8000-000000000005';
const _task = '00000000-0000-4000-8000-000000000006';
const _run = '00000000-0000-4000-8000-000000000007';
const _result = '00000000-0000-4000-8000-000000000008';
const _response = '00000000-0000-4000-8000-000000000009';
const _participant = '00000000-0000-4000-8000-000000000010';

class _MailboxApi extends AgencyApi {
  _MailboxApi() : super('http://127.0.0.1:4317');

  bool discardNextReceipt = false;
  bool read = false;
  String? state;
  String? sourceBody;
  Json? message;
  int bulkResults = 0;
  bool newestFirst = false;
  final writes = <(String, Json)>[];
  final listRequests = <Uri>[];

  Json get delivery => {
    'id': _delivery,
    'roomId': _room,
    'threadId': _thread,
    'communicationId': _message,
    'agentId': _agent,
    'status': read ? 'read' : 'delivered',
    if (state != null) 'taskId': _task,
  };
  Json get task => {
    'id': _task,
    'roomId': _room,
    'threadId': _thread,
    'runId': _run,
    'communicationId': _message,
    'deliveryId': _delivery,
    'agentId': _agent,
    'state': state,
    'resultMessageIds': [if (state == 'completed') _result],
    if (state == 'completed') 'responseCommunicationId': _response,
  };

  @override
  Future<dynamic> sendReviewedCommunication(
    String roomId,
    Json body, {
    required void Function() assertReviewCurrent,
  }) {
    assertReviewCurrent();
    return request(
      '/api/rooms/$roomId/communications',
      method: 'POST',
      body: body,
    );
  }

  @override
  Future<dynamic> request(
    String path, {
    String method = 'GET',
    Json? body,
    int? strictJsonBytes,
    void Function()? assertRequestCurrent,
  }) async {
    assertRequestCurrent?.call();
    final uri = Uri.parse(path);
    if (method == 'GET' && uri.path.endsWith('/communications')) {
      listRequests.add(uri);
      final query = uri.queryParameters;
      final agent = query['agentId'];
      if (bulkResults > 0 && agent == null && query['direction'] == 'inbox') {
        final after = int.parse(query['after']!);
        final reverse = query['order'] == 'newest';
        final sequence = [for (var n = 1; n <= bulkResults; n++) n];
        final remaining = reverse
            ? sequence.reversed.where((n) => after == 0 || n < after)
            : sequence.where((n) => n > after);
        final visible = remaining.take(25).toList();
        String id(int n) =>
            '00000000-0000-4000-8000-${n.toString().padLeft(12, '0')}';
        return <String, dynamic>{
          'limit': 25,
          if (reverse) 'order': 'newest',
          'hasMore': remaining.length > visible.length,
          'nextCursor': visible.lastOrNull ?? after,
          'items': [
            for (final index in visible)
              <String, dynamic>{
                'cursor': index,
                'communication': <String, dynamic>{
                  'id': id(100 + index),
                  'rootId': id(100 + index),
                  'kind': 'result',
                  'roomId': _room,
                  'threadId': _thread,
                  'body': 'Report $index',
                  'sender': <String, dynamic>{
                    'kind': 'agent',
                    'agentId': _agent,
                    'messageId': id(200 + index),
                  },
                  'recipientHuman': true,
                  'recipientAgentIds': <String>[],
                  'createdAt': '2026-11-19T12:00:00Z',
                },
                'deliveries': [
                  <String, dynamic>{
                    'id': id(300 + index),
                    'threadId': _thread,
                    'roomId': _room,
                    'communicationId': id(100 + index),
                    'status': 'delivered',
                  },
                ],
                'tasks': <Json>[],
              },
          ],
        };
      }
      final visible =
          message != null &&
          query['after'] == '0' &&
          (query['direction'] == 'inbox' ? agent == _agent : agent == null);
      return <String, dynamic>{
        'limit': 25,
        'hasMore': false,
        'nextCursor': visible ? 1 : 0,
        'items': [
          if (visible)
            <String, dynamic>{
              'cursor': 1,
              'communication': message,
              'deliveries': [delivery],
              'tasks': [if (state != null) task],
            },
        ],
      };
    }
    if (method != 'POST' || body == null) {
      throw StateError('Unexpected test request');
    }
    writes.add((uri.path, body));
    if (uri.path.endsWith('/communications')) {
      final source = body['sourceMessageId'];
      message = {
        'id': _message,
        'rootId': _message,
        'roomId': _room,
        'threadId': _thread,
        'kind': body['kind'],
        'body': source == null ? body['body'] : sourceBody,
        'sender': <String, dynamic>{
          'kind': source == null ? 'human' : 'agent',
          if (source != null) 'agentId': _agent,
          'messageId': ?source,
        },
        'sourceMessageId': ?source,
        'recipientAgentIds': [_agent],
        'recipientHuman': false,
        'createdAt': '2026-11-19T12:00:00Z',
      };
      if (discardNextReceipt) {
        discardNextReceipt = false;
        throw const AgencyException('Fixture lost the delivery response.');
      }
      return message;
    }
    if (uri.path.endsWith('/read')) {
      read = true;
      return delivery;
    }
    if (uri.path.endsWith('/activate')) {
      read = true;
      state = 'running';
      return task;
    }
    if (uri.path.endsWith('/control') && body['action'] == 'cancel') {
      state = 'cancelled';
      return task;
    }
    throw StateError('Unexpected test command');
  }
}

class _Setup {
  final AgencyInbox inbox = AgencyInbox();
  final _MailboxApi api = _MailboxApi();
  final discussions = <String>[];

  void bind({
    String threadId = _thread,
    int version = 1,
    bool connected = true,
    String? sourceBody,
    _MailboxApi? transport,
  }) {
    final connection = transport ?? api;
    connection.sourceBody = sourceBody;
    inbox.bind(
      connection,
      newestFirst: connection.newestFirst,
      roomId: _room,
      threadId: threadId,
      agents: [
        {
          'id': _agent,
          'label': 'Lyra',
          'roomId': _room,
          'enabled': true,
          'modelId': 'mock-echo',
          'version': version,
        },
      ],
      models: [
        {'id': 'mock-echo', 'provider': 'mock', 'enabled': true},
      ],
      messages: [
        if (sourceBody != null)
          {
            'id': _result,
            'roomId': _room,
            'threadId': threadId,
            'origin': 'agent',
            'status': 'complete',
            'agentId': _agent,
            'runId': _run,
            'participantId': _participant,
            'content': sourceBody,
          },
      ],
      runs: [
        if (sourceBody != null)
          {
            'id': _run,
            'roomId': _room,
            'threadId': threadId,
            'state': 'completed',
            'participants': [
              {'id': _participant, 'agentId': _agent},
            ],
          },
      ],
      connected: connected,
    );
  }

  Future<void> mount(WidgetTester tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    bind();
    await showPage(tester);
  }

  Future<void> showPage(WidgetTester tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: AgentInboxView(
                inbox: inbox,
                onOpenDiscussion: discussions.add,
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> close(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox.shrink());
    inbox.dispose();
    api.close();
  }
}

Future<void> _tap(WidgetTester tester, String text) async {
  final control = find.text(text).last;
  await tester.ensureVisible(control);
  await tester.tap(control);
  await tester.pumpAndSettle();
}

Future<void> _compose(WidgetTester tester, {bool work = false}) async {
  await _tap(tester, 'New message');
  if (work) await _tap(tester, 'Work request');
  await _tap(tester, 'Lyra');
  await tester.enterText(find.byType(TextField), 'Review this observation');
  await tester.pumpAndSettle();
  await _tap(tester, work ? 'Deliver work request' : 'Deliver note');
}

void main() {
  testWidgets(
    'a narrow mailbox delivers, reads and explicitly activates an addressed request',
    (tester) async {
      final fixture = _Setup();
      await fixture.mount(tester);
      expect(find.text('No messages in this inbox.'), findsOneWidget);
      await _compose(tester, work: true);
      expect(fixture.api.writes.length, 1);
      expect(fixture.api.writes.single.$2['kind'], 'work_request');
      expect(fixture.api.writes.single.$2['mentions'], [
        {'kind': 'agent', 'agentId': _agent},
      ]);
      await _tap(tester, 'Outbox');
      expect(find.text('Review this observation'), findsOneWidget);
      expect(find.text('Lyra · Delivered'), findsOneWidget);
      await _tap(tester, 'Mark read');
      expect(find.text('Lyra · Read'), findsOneWidget);
      await _tap(tester, 'Activate work');
      await _tap(tester, 'Keep pending');
      expect(fixture.api.state, isNull);
      await _tap(tester, 'Activate work');
      await _tap(tester, 'Start mock run');
      expect(fixture.api.writes.last.$2['expectedAgentVersion'], 1);
      expect(find.text('Task · running'), findsOneWidget);
      await _tap(tester, 'Cancel task');
      await _tap(tester, 'Keep task');
      expect(fixture.api.state, 'running');
      await _tap(tester, 'Cancel task');
      await _tap(tester, 'Confirm cancellation');
      expect(find.text('Task · cancelled'), findsOneWidget);
      expect(find.text('Activate work'), findsNothing);
      await _tap(tester, 'Open discussion');
      expect(fixture.discussions, [_thread]);
      expect(tester.takeException(), isNull);
      await fixture.close(tester);
    },
  );

  testWidgets(
    'uncertain delivery requires an explicit retry with the original address and key',
    (tester) async {
      final fixture = _Setup();
      fixture.api.discardNextReceipt = true;
      await fixture.mount(tester);
      await _compose(tester);
      expect(find.text('Delivery unconfirmed'), findsOneWidget);
      expect(find.text('Retry delivery'), findsOneWidget);
      await _tap(tester, 'Outbox');
      expect(fixture.api.writes.length, 1);
      expect(find.text('Activate work'), findsNothing);
      await _tap(tester, 'Retry delivery');
      expect(fixture.api.writes.length, 2);
      expect(fixture.api.writes.first.$2, fixture.api.writes.last.$2);
      expect(find.text('Delivery unconfirmed'), findsNothing);
      expect(find.text('Lyra · Delivered'), findsOneWidget);
      await fixture.close(tester);
    },
  );

  testWidgets(
    'mailbox or profile changes invalidate an activation review; completed tasks expose result links',
    (tester) async {
      final fixture = _Setup();
      await fixture.mount(tester);
      await _compose(tester, work: true);
      await _tap(tester, 'Owner');
      await _tap(tester, 'Lyra');
      expect(fixture.api.listRequests.last.queryParameters['agentId'], _agent);
      expect(find.text('Lyra · Delivered'), findsOneWidget);
      await _tap(tester, 'Activate work');
      fixture.bind(version: 2);
      await tester.pumpAndSettle();
      expect(find.text('Start mock run'), findsNothing);
      expect(fixture.api.writes.length, 1);
      fixture.api.state = 'completed';
      fixture.api.read = true;
      await fixture.inbox.refresh();
      await tester.pumpAndSettle();
      expect(find.text('Task · completed'), findsOneWidget);
      await _tap(tester, 'Message details');
      expect(find.text('Run $_run'), findsOneWidget);
      expect(find.text('Result message $_result'), findsOneWidget);
      expect(find.text('Response communication $_response'), findsOneWidget);
      fixture.bind(connected: false);
      await tester.pumpAndSettle();
      expect(find.text('Task · completed'), findsOneWidget);
      expect(
        find.textContaining('Offline. Showing the last loaded messages.'),
        findsOneWidget,
      );
      expect(find.text('Cancel task'), findsNothing);
      expect(tester.takeException(), isNull);
      await fixture.close(tester);
    },
  );

  testWidgets(
    'draft survives mailbox and tab changes and can be edited offline without a write',
    (tester) async {
      final fixture = _Setup();
      await fixture.mount(tester);
      await _tap(tester, 'New message');
      await _tap(tester, 'Work request');
      await _tap(tester, 'Lyra');
      await tester.enterText(find.byType(TextField), 'Draft in progress');
      await tester.pumpAndSettle();
      await _tap(tester, 'Outbox');
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        'Draft in progress',
      );
      fixture.bind(connected: false);
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'Edited offline');
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Deliver work request'),
            )
            .onPressed,
        isNull,
      );
      expect(fixture.api.writes, isEmpty);
      fixture.inbox.closeMailbox();
      await tester.pumpWidget(const SizedBox.shrink());
      fixture.bind();
      await fixture.showPage(tester);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        'Edited offline',
      );
      expect(
        tester
            .widget<FilterChip>(find.widgetWithText(FilterChip, 'Lyra'))
            .selected,
        isTrue,
      );
      await _tap(tester, 'Deliver work request');
      expect(fixture.api.writes.single.$2['body'], 'Edited offline');
      expect(fixture.inbox.draft.body, isEmpty);
      await fixture.close(tester);
    },
  );

  testWidgets(
    'captured composer actions cannot edit or submit a replacement session at the same address',
    (tester) async {
      final fixture = _Setup();
      await fixture.mount(tester);
      final start = tester
          .widget<ButtonStyleButton>(
            find.widgetWithText(OutlinedButton, 'New message'),
          )
          .onPressed!;
      await _tap(tester, 'New message');
      await _tap(tester, 'Lyra');
      await tester.enterText(find.byType(TextField), 'Old draft');
      await tester.pumpAndSettle();
      final textChanged = tester
          .widget<TextField>(find.byType(TextField))
          .onChanged!;
      final kindChanged = tester
          .widget<ChoiceChip>(find.widgetWithText(ChoiceChip, 'Work request'))
          .onSelected!;
      final toggle = tester
          .widget<FilterChip>(find.widgetWithText(FilterChip, 'Lyra'))
          .onSelected!;
      final discard = tester
          .widget<TextButton>(find.widgetWithText(TextButton, 'Discard draft'))
          .onPressed!;
      final send = tester
          .widget<FilledButton>(
            find.widgetWithText(FilledButton, 'Deliver note'),
          )
          .onPressed!;
      final next = _MailboxApi();
      expect(next.namespace, fixture.api.namespace);
      fixture.bind(transport: next);
      await fixture.inbox.open();
      fixture.inbox.setDraft(body: 'Replacement draft', agentIds: [_agent]);
      // Invoke the detached callbacks before Flutter rebuilds the old controls.
      start();
      textChanged('Stale edit');
      kindChanged(true);
      toggle(false);
      send();
      discard();
      expect(fixture.inbox.draft.body, 'Replacement draft');
      expect(fixture.inbox.draft.kind, 'note');
      expect(fixture.inbox.draft.agentIds, [_agent]);
      expect(next.writes, isEmpty);
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        'Replacement draft',
      );
      expect(tester.takeException(), isNull);
      await fixture.close(tester);
      next.close();
    },
  );

  testWidgets(
    'reviews the exact saved source, rejects a stale action and preserves a typed message',
    (tester) async {
      const first = 'Saved response\n  original excerpt  ';
      const current = 'Updated response\n  current excerpt  ';
      const manual = 'Keep this unsent draft';
      final fixture = _Setup();
      await fixture.mount(tester);
      fixture.bind(sourceBody: first);
      await tester.pumpAndSettle();
      await _tap(tester, 'New message');
      await _tap(tester, 'Lyra');
      await tester.enterText(find.byType(TextField), manual);
      await tester.pumpAndSettle();
      await _tap(tester, 'Forward saved response');
      expect(find.byType(TextField), findsNothing);

      Future<void> choose(String body) async {
        final picker = find.byKey(const ValueKey('inbox-forward-source'));
        await tester.ensureVisible(picker);
        await tester.tap(picker);
        await tester.pumpAndSettle();
        await _tap(tester, 'Lyra · $body');
      }

      await choose(first);
      expect(find.text('Response from Lyra'), findsOneWidget);
      expect(
        tester.widget<SelectableText>(find.byType(SelectableText)).data,
        first,
      );
      expect(fixture.api.writes, isEmpty);

      final forward = find.widgetWithText(FilledButton, 'Forward note');
      final staleSend = tester.widget<FilledButton>(forward).onPressed!;
      fixture.bind(sourceBody: current);
      staleSend();
      await tester.pumpAndSettle();
      expect(fixture.api.writes, isEmpty);
      expect(tester.widget<FilledButton>(forward).onPressed, isNull);
      expect(find.text('Response from Lyra'), findsNothing);

      await _tap(tester, 'Write message');
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        manual,
      );
      await _tap(tester, 'Forward saved response');
      await choose(current);
      expect(
        tester.widget<SelectableText>(find.byType(SelectableText)).data,
        current,
      );
      expect(fixture.api.writes, isEmpty);
      await _tap(tester, 'Forward note');
      final payload = fixture.api.writes.single.$2;
      expect(payload['sourceMessageId'], _result);
      expect(payload.containsKey('body'), isFalse);
      expect(fixture.inbox.draft.body, manual);
      expect(tester.takeException(), isNull);
      await fixture.close(tester);
    },
  );

  testWidgets(
    'retries a saved forward with its original key until it becomes ineligible',
    (tester) async {
      const original = 'Saved response';
      const newer = 'Changed response';
      final fixture = _Setup();
      await fixture.mount(tester);
      fixture.bind(sourceBody: original);
      await tester.pumpAndSettle();

      final inbox = fixture.inbox;
      inbox.setDraft(body: 'Preserve this typed draft');
      expect(inbox.setForwardSource(_result), isTrue);
      final reviewed = inbox.forwardSource!;
      fixture.api.discardNextReceipt = true;
      expect(
        await inbox.forward(reviewed, kind: 'note', agentIds: [_agent]),
        isFalse,
      );
      final pending = inbox.pending!;
      expect(inbox.canRetryPending, isTrue);
      expect(inbox.dismissPendingForward(pending), isFalse);

      fixture.api.discardNextReceipt = true;
      expect(await inbox.retrySend(), isFalse);
      final firstRequest = fixture.api.writes.first.$2;
      expect(fixture.api.writes.last.$2, firstRequest);
      expect(firstRequest['requestKey'], isA<String>());
      expect(firstRequest['sourceMessageId'], _result);
      expect(firstRequest.containsKey('body'), isFalse);
      expect(inbox.pending, same(pending));

      fixture.bind(sourceBody: newer);
      await tester.pumpAndSettle();
      expect(inbox.canRetryPending, isFalse);
      expect(await inbox.retrySend(), isFalse);
      expect(fixture.api.writes, hasLength(2));
      expect(
        find.textContaining('leaves any accepted delivery in Outbox'),
        findsOneWidget,
      );
      await _tap(tester, 'Clear local retry');
      expect(inbox.pending, isNull);
      expect(inbox.forwardSource, isNull);
      expect(inbox.draft.body, 'Preserve this typed draft');
      expect(fixture.api.writes, hasLength(2));
      expect(tester.takeException(), isNull);
      await fixture.close(tester);
    },
  );

  testWidgets(
    'latest result is visible on a narrow screen and history stays anchored',
    (tester) async {
      final fixture = _Setup();
      fixture.api
        ..bulkResults = 27
        ..newestFirst = true;
      await fixture.mount(tester);
      expect(find.text('Report 27').hitTestable(), findsOneWidget);
      expect(find.text('Report 1'), findsNothing);
      await _tap(tester, 'Older messages');
      expect(find.text('Report 2').hitTestable(), findsOneWidget);
      fixture.api.bulkResults++;
      fixture.inbox.invalidate();
      await tester.pumpAndSettle();
      expect(find.text('Report 28'), findsNothing);
      expect(find.text('Report 2'), findsOneWidget);
      await _tap(tester, 'Latest messages');
      expect(find.text('Report 28').hitTestable(), findsOneWidget);
      expect(fixture.api.writes, isEmpty);
      expect(tester.takeException(), isNull);
      await fixture.close(tester);
    },
  );

  testWidgets(
    'owner can page through persisted results and return to the first page',
    (tester) async {
      final fixture = _Setup();
      fixture.api.bulkResults = 26;
      await fixture.mount(tester);
      expect(find.text('Report 1'), findsOneWidget);
      expect(find.text('Report 26'), findsNothing);
      await _tap(tester, 'Next page');
      expect(find.text('Report 26'), findsOneWidget);
      expect(find.text('Report 1'), findsNothing);
      await _tap(tester, 'First page');
      expect(find.text('Report 1'), findsOneWidget);
      expect(fixture.api.writes, isEmpty);
      await fixture.close(tester);
    },
  );
}
