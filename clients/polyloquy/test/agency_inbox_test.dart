import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_inbox.dart';

String id(int n) => '00000000-0000-4000-8000-${n.toString().padLeft(12, '0')}';
final room = id(1),
    thread = id(2),
    agent = id(3),
    message = id(4),
    delivery = id(5);
const when = '2026-11-19T01:02:03.000Z';

class _Api extends AgencyApi {
  _Api() : super('http://127.0.0.1:12345');
  final writes = <(String, Json)>[];
  Future<void> Function(Json body)? beforeWrite;
  final reads = <Uri>[];
  FutureOr<dynamic> Function(Uri) getPage = (_) => page([]);
  FutureOr<dynamic> Function(String, Json) write = (_, _) =>
      throw StateError('no write expected');
  @override
  Future<dynamic> request(
    String path, {
    String method = 'GET',
    Json? body,
    int? strictJsonBytes,
    void Function()? assertRequestCurrent,
  }) async {
    if (method == 'GET') {
      final uri = Uri.parse(path);
      reads.add(uri);
      return getPage(uri);
    }
    if (beforeWrite != null) await beforeWrite!(body!);
    assertRequestCurrent?.call();
    writes.add((path, body!));
    return write(path, body);
  }
}

Json page(List<Json> entries, {int after = 0, bool more = false}) => {
  'items': entries,
  'nextCursor': entries.isEmpty ? after : entries.last['cursor'],
  'hasMore': more,
  'limit': 25,
};

Json entry({
  int cursor = 1,
  String? messageId,
  String? deliveryId,
  String kind = 'work_request',
}) {
  final mid = messageId ?? message;
  return {
    'cursor': cursor,
    'communication': {
      'id': mid,
      'roomId': room,
      'threadId': thread,
      'rootId': mid,
      'body': 'original',
      'kind': kind,
      'sender': {'kind': 'human'},
      'recipientHuman': false,
      'recipientAgentIds': [agent],
      'createdAt': when,
    },
    'deliveries': [
      {
        'id': deliveryId ?? delivery,
        'roomId': room,
        'threadId': thread,
        'communicationId': mid,
        'agentId': agent,
        'status': 'delivered',
      },
    ],
    'tasks': <Json>[],
  };
}

Json receipt(Json b) => {
  'id': message,
  'roomId': room,
  'threadId': b['threadId'],
  'body': b['body'],
  'kind': b['kind'],
  'sender': {'kind': 'human'},
  'recipientHuman': false,
  'recipientAgentIds': [for (final x in b['mentions']) x['agentId']],
};

void _bind(
  AgencyInbox box,
  _Api? api, {
  String? currentThread,
  int version = 1,
  bool connected = true,
  bool newestFirst = false,
}) {
  box.bind(
    api,
    roomId: room,
    threadId: currentThread ?? thread,
    agents: [
      {
        'id': agent,
        'roomId': room,
        'version': version,
        'label': 'Reader',
        'enabled': true,
        'modelId': 'mock',
      },
    ],
    models: [
      {'id': 'mock', 'provider': 'mock', 'enabled': true},
    ],
    connected: connected,
    newestFirst: newestFirst,
  );
}

void main() {
  late AgencyInbox box;
  late _Api api;
  setUp(() {
    box = AgencyInbox();
    api = _Api();
    _bind(box, api);
  });
  tearDown(() {
    box.dispose();
    api.close();
  });

  for (final action in ['send', 'activate', 'read', 'control', 'profile']) {
    test(
      'delayed mailbox $action checks the current view before writing',
      () async {
        final item = entry();
        if (action == 'control') {
          (item['deliveries'] as List).single['taskId'] = id(7);
          item['tasks'] = [
            {
              'id': id(7),
              'roomId': room,
              'threadId': thread,
              'runId': id(8),
              'deliveryId': delivery,
              'communicationId': message,
              'agentId': agent,
              'state': 'running',
              'resultMessageIds': [],
            },
          ];
        }
        api.getPage = (_) => page([item]);
        await box.open(agentId: agent);
        final d = box.items.single.deliveries.single;
        final started = Completer<void>();
        final release = Completer<void>();
        Object? key;
        api.beforeWrite = (body) {
          key = body['requestKey'];
          started.complete();
          return release.future;
        };
        final attempt = switch (action) {
          'send' => box.send(body: 'Queued', kind: 'note', agentIds: [agent]),
          'read' => box.markRead(d),
          'control' => box.control(d.task!, 'cancel'),
          _ => box.activate(d),
        };
        await started.future.timeout(const Duration(seconds: 5));
        if (action == 'profile') {
          _bind(box, api, version: 2);
        } else {
          box.closeMailbox();
          await box.open(agentId: agent);
        }
        release.complete();
        await attempt;
        expect(api.writes, isEmpty);
        if (action == 'send') {
          expect(key, isNotNull);
          expect(box.pending?.body, 'Queued');
          api.beforeWrite = null;
          api.write = (_, body) => receipt(body);
          expect(await box.retrySend(), isTrue);
          expect(api.writes.single.$2['requestKey'], key);
        }
      },
    );
  }

  test('task control binds the mailbox revision and requires fresh intent after conflict', () async {
    final item = entry();
    (item['deliveries'] as List).single['taskId'] = id(7);
    final task = <String, dynamic>{
      'id': id(7),
      'roomId': room,
      'threadId': thread,
      'runId': id(8),
      'deliveryId': delivery,
      'communicationId': message,
      'agentId': agent,
      'state': 'paused',
      'controlRevision': id(9),
      'resultMessageIds': [],
    };
    item['tasks'] = [task];
    api.getPage = (_) => page([item]);
    await box.open(agentId: agent);
    final old = box.items.single.deliveries.single.task!;
    api.write = (_, _) => throw const AgencyException('Conflict', 409);
    await box.control(old, 'resume');
    expect(api.writes.single.$2, {
      'action': 'resume',
      'expectedControlRevision': id(9),
    });
    expect(box.error, contains('Task changed'));
    expect(box.canControl(old, 'resume'), isFalse);
    task['controlRevision'] = id(10);
    await box.refresh();
    await box.control(old, 'resume');
    expect(api.writes, hasLength(1));
    api.write = (_, _) => task;
    await box.control(box.items.single.deliveries.single.task!, 'resume');
    expect(api.writes.last.$2['expectedControlRevision'], id(10));
    task['controlRevision'] = 'malformed';
    await box.refresh();
    expect(box.error, isNotEmpty);
    expect(
      box.canControl(box.items.single.deliveries.single.task!, 'resume'),
      isFalse,
    );
    expect(api.writes, hasLength(2));
  });

  test('passive reads, stale handles and version-bound activation', () async {
    api.getPage = (_) => page([entry()]);
    await box.open(agentId: agent);
    final old = box.items.single.deliveries.single;
    expect(box.canActivate(old), true);
    _bind(box, api, version: 2);
    await box.activate(old);
    expect(api.writes, isEmpty);
    await box.refresh();
    final current = box.items.single.deliveries.single;
    expect(box.canActivate(current), true);
    await box.activate(old);
    expect(api.writes, isEmpty);
    final task = <String, dynamic>{
      'id': id(7),
      'runId': id(8),
      'roomId': room,
      'threadId': thread,
      'communicationId': message,
      'deliveryId': delivery,
      'agentId': agent,
      'state': 'running',
      'resultMessageIds': [],
    };
    api.write = (path, b) {
      expect(path, '/api/rooms/$room/deliveries/$delivery/activate');
      expect(b, {'expectedAgentVersion': 2});
      final updated = entry();
      (updated['deliveries'] as List).single['taskId'] = id(7);
      updated['tasks'] = [task];
      api.getPage = (_) => page([updated]);
      return task;
    };
    await box.activate(current);
    final t = box.items.single.deliveries.single.task!;
    expect(t.id, id(7));
    expect(box.canControl(t, 'pause'), true);
    expect(box.canControl(t, 'resume'), false);
    final writeCount = api.writes.length;
    await box.open(direction: 'outbox');
    await box.control(t, 'cancel');
    expect(api.writes.length, writeCount);
  });

  test(
    'ambiguous send keeps original body, key, recipient and newer draft',
    () async {
      await box.open(direction: 'outbox');
      box.setDraft(body: 'original', kind: 'work_request', agentIds: [agent]);
      api.write = (_, _) =>
          throw const AgencyException('private server diagnostic');
      expect(
        await box.send(
          body: 'original',
          kind: 'work_request',
          agentIds: [agent],
        ),
        false,
      );
      final original = api.writes.single.$2;
      expect(box.error, isNot(contains('private server diagnostic')));
      box.setDraft(body: 'changed');
      box.closeMailbox();
      _bind(box, api, currentThread: id(9));
      expect(box.pending, isNull);
      expect(box.draft.body, isEmpty);
      _bind(box, api);
      await box.open();
      expect(box.draft.body, 'changed');
      expect(box.pending!.body, 'original');
      expect(api.writes.length, 1);
      api.write = (_, b) => receipt(b);
      expect(await box.retrySend(), true);
      expect(api.writes.last.$2, original);
      expect(box.pending, isNull);
      expect(box.draft.body, 'changed');
      expect(
        await box.send(
          body: 'changed',
          kind: 'work_request',
          agentIds: [agent],
        ),
        true,
      );
      expect(box.draft.body, isEmpty);
    },
  );

  test(
    'scope changes discard late responses and preserve offline data read-only',
    () async {
      final wait = Completer<dynamic>();
      api.getPage = (_) => wait.future;
      final first = box.open(agentId: agent);
      api.getPage = (_) => page([entry()]);
      await box.open(direction: 'outbox');
      final current = box.items.single.deliveries.single;
      wait.complete(page([]));
      await first;
      expect(box.items.single.id, message);
      _bind(box, api, connected: false);
      expect(box.items.single.id, message);
      expect(box.canRead(current), false);
      await box.markRead(current);
      expect(api.writes, isEmpty);
      await box.send(body: 'offline', kind: 'note', agentIds: [agent]);
      expect(api.writes, isEmpty);
      _bind(box, api, connected: true);
      await Future<void>.delayed(Duration.zero);
      expect(box.canRead(current), false);
      box.setDraft(body: 'private');
      final replacement = _Api();
      addTearDown(replacement.close);
      _bind(box, replacement);
      expect(box.draft.body, isEmpty);
      expect(box.items, isEmpty);
      expect(box.pending, isNull);
    },
  );

  test('malformed pages and cross-address deliveries never provide usable controls', () async {
    final wrongScope = entry();
    wrongScope['communication']['roomId'] = id(55);
    final mismatchedDelivery = entry();
    mismatchedDelivery['deliveries'][0]['communicationId'] = id(56);
    final mismatchedPage = page([entry()]);
    mismatchedPage['nextCursor'] = 99;
    Json withTask(Json row, String taskId, String runId) {
      final deliveryRow = row['deliveries'][0] as Json;
      deliveryRow['taskId'] = taskId;
      row['tasks'] = [
        {
          'id': taskId,
          'runId': runId,
          'roomId': room,
          'threadId': thread,
          'agentId': agent,
          'communicationId': deliveryRow['communicationId'],
          'deliveryId': deliveryRow['id'],
          'state': 'running',
          'resultMessageIds': [],
        },
      ];
      return row;
    }

    final original = withTask(entry(), id(60), id(61));
    for (final bad in [
      page([wrongScope]),
      page([mismatchedDelivery]),
      mismatchedPage,
      page([entry(cursor: 0)]),
      page([entry(), entry(cursor: 2, messageId: id(70))]),
      page([
        original,
        withTask(
          entry(cursor: 2, messageId: id(70), deliveryId: id(71)),
          id(60),
          id(72),
        ),
      ]),
      page([
        original,
        withTask(
          entry(cursor: 2, messageId: id(70), deliveryId: id(71)),
          id(72),
          id(61),
        ),
      ]),
    ]) {
      api.getPage = (_) => bad;
      await box.open(agentId: agent);
      expect(box.error, isNotEmpty);
      expect(box.items, isEmpty);
    }
    api.getPage = (_) => page([entry()]);
    await box.open();
    expect(box.items, isEmpty);
    expect(box.error, isNotEmpty);
    await box.open(agentId: agent);
    expect(box.error, isEmpty);
    final selected = box.items.single.deliveries.single;
    api.write = (_, _) => {'id': delivery, 'roomId': id(60), 'status': 'read'};
    await box.markRead(selected);
    expect(box.error, isNotEmpty);
    expect(box.canActivate(selected), false);
  });

  test(
    'paging uses validated cursor and returns to first page without writes',
    () async {
      api.getPage = (uri) {
        final after = int.parse(uri.queryParameters['after']!);
        return after == 0
            ? page([
                for (var i = 1; i <= 25; i++)
                  entry(
                    cursor: i,
                    messageId: id(i + 500),
                    deliveryId: id(i + 600),
                  ),
              ], more: true)
            : page([entry(cursor: 29)]);
      };
      await box.open(agentId: agent);
      expect(api.reads.single.queryParameters.containsKey('order'), isFalse);
      expect(box.items.length, 25);
      expect(box.hasMore, true);
      await box.nextPage();
      expect(api.reads.last.queryParameters['after'], '25');
      expect(box.hasPrevious, true);
      expect(box.items.single.id, message);
      await box.firstPage();
      expect(box.hasPrevious, false);
      expect(box.items.length, 25);
      expect(api.writes, isEmpty);
    },
  );

  test(
    'newest pages reject missing order, increasing and replayed cursors',
    () async {
      _bind(box, api, newestFirst: true);
      Json recent(List<int> cursors, {bool more = false}) => {
        ...page([
          for (final n in cursors)
            entry(cursor: n, messageId: id(n + 500), deliveryId: id(n + 600)),
        ], more: more),
        'order': 'newest',
      };
      for (final bad in [
        page([entry()]),
        recent([0]),
        recent([3, 4]),
        recent([5, 5]),
        {
          ...recent([13]),
          'nextCursor': 14,
        },
      ]) {
        api.getPage = (_) => bad;
        await box.open(agentId: agent);
        expect(box.error, isNotEmpty);
        expect(box.items, isEmpty);
      }
      api.getPage = (_) => recent(List.generate(25, (i) => 36 - i), more: true);
      await box.open(agentId: agent);
      expect(api.reads.last.queryParameters['order'], 'newest');
      expect(box.items.first.id, id(536));
      api.getPage = (_) => recent([12]);
      await box.nextPage();
      expect(api.reads.last.queryParameters['after'], '12');
      expect(box.error, isNotEmpty);
      expect(box.items, isEmpty);
      // A new snapshot from an older server cannot reuse the descending cursor.
      api.getPage = (_) => page([entry()]);
      _bind(box, api);
      await Future<void>.delayed(Duration.zero);
      expect(api.reads.last.queryParameters['after'], '0');
      expect(api.reads.last.queryParameters.containsKey('order'), isFalse);
      expect(box.items.single.id, message);
      expect(api.writes, isEmpty);
    },
  );

  test(
    'twenty unresolved sends and drafts refuse a new scope without eviction',
    () async {
      api.write = (_, _) => throw const AgencyException('unavailable');
      for (var i = 0; i < 20; i++) {
        _bind(box, api, currentThread: id(100 + i));
        await box.open();
        expect(box.setDraft(body: 'draft $i', agentIds: [agent]), true);
        expect(
          await box.send(body: 'draft $i', kind: 'note', agentIds: [agent]),
          false,
        );
      }
      _bind(box, api, currentThread: id(200));
      await box.open();
      expect(box.setDraft(body: 'overflow'), false);
      expect(
        await box.send(body: 'overflow', kind: 'note', agentIds: [agent]),
        false,
      );
      expect(api.writes.length, 20);
      _bind(box, api, currentThread: id(100));
      expect(box.pending!.body, 'draft 0');
      expect(box.draft.body, 'draft 0');
      box.clearDraft();
      expect(box.pending, isNotNull);
      _bind(box, null, connected: false);
      expect(box.pending, isNull);
      expect(box.items, isEmpty);
    },
  );
}
