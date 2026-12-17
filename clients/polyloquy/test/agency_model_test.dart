import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_run_plan.dart';

void main() {
  test(
    'selection waits for the new scope during a background refresh',
    () async {
      final agency = await _RecordingAgency.start();
      final model = agency.model;
      const deadline = Duration(seconds: 8);
      final started = Completer<void>();
      final release = Completer<void>();
      final nextRead = Completer<void>();
      final deliver = Completer<void>();
      var reads = 0;
      try {
        await model.connect(agency.origin);
        await model.selectRoom('room');
        agency.beforeSnapshot = () async {
          if (++reads == 1) {
            started.complete();
            await release.future;
          } else {
            if (!nextRead.isCompleted) nextRead.complete();
            await deliver.future;
          }
        };
        final background = model.refresh();
        await started.future.timeout(deadline);
        final selection = model
            .selectThread('thread-0')
            .then((_) => model.connected);
        expect(model.connected, isFalse);
        // The second reader must join the navigation and see its new scope.
        final refresh = model.refresh().then((_) => model.connected);
        release.complete();
        await background.timeout(deadline);
        await nextRead.future.timeout(deadline);
        expect(model.connected, isFalse);
        deliver.complete();
        expect(await selection.timeout(deadline), isTrue);
        expect(await refresh.timeout(deadline), isTrue);
        expect(model.threadId, 'thread-0');
        expect(model.mockAgents.values.first.label, 'Alpha');
        expect(reads, 2);
        expect(agency.calls, isEmpty);
      } finally {
        if (!release.isCompleted) release.complete();
        if (!deliver.isCompleted) deliver.complete();
        await agency.close();
      }
    },
  );
  test(
    'an incompatible snapshot retires the current stream and keeps the draft',
    () async {
      final agency = await _RecordingAgency.start();
      final model = agency.model;
      const deadline = Duration(seconds: 8);
      var opened = Completer<void>();
      agency.onEvents = (_) => opened.complete();

      try {
        await model.connect(agency.origin);
        final api = model.agencyApi;
        await model.selectRoom('room');
        await opened.future.timeout(deadline);
        opened = Completer<void>();
        await model.selectThread('thread-0');
        await opened.future.timeout(deadline);
        model.setDraft('Keep this local draft');

        agency.snapshotProtocolVersion = 2;
        agency.eventCursor = 5;
        final rejected = model.refresh();
        await model.refresh();
        await rejected;
        expect(model.connected, isFalse);
        expect(model.refreshing, isFalse);
        expect(model.snapshot['eventCursor'], 0);
        expect(model.draft, 'Keep this local draft');
        expect(model.agencyApi, same(api));
        expect(agency.eventCursors, [0, 0]);

        agency.snapshotProtocolVersion = 1;
        opened = Completer<void>();
        await model.refresh();
        await opened.future.timeout(deadline);
        expect(model.connected, isTrue);
        expect(model.snapshot['eventCursor'], 5);
        expect(agency.eventCursors, [0, 0, 5]);
        expect(model.draft, 'Keep this local draft');
        expect(agency.calls, isEmpty);
      } finally {
        await agency.close();
      }
    },
  );

  test(
    'an incompatible stream invalidates a snapshot already in flight',
    () async {
      final agency = await _RecordingAgency.start();
      final model = agency.model;
      const deadline = Duration(seconds: 8);
      const incompatibility = 'Unsupported synchronization protocol version';
      final streamRequested = Completer<void>();
      final rejectStream = Completer<void>();
      final snapshotRequested = Completer<void>();
      final releaseSnapshot = Completer<void>();
      final rejected = Completer<void>();
      void observeRejection() {
        if (model.error == incompatibility && !rejected.isCompleted) {
          rejected.complete();
        }
      }

      model.addListener(observeRejection);
      agency.beforeEvents = (response) async {
        if (!streamRequested.isCompleted) streamRequested.complete();
        await rejectStream.future;
        response.headers.set('X-Polyloquy-Sync-Version', '2');
      };
      try {
        await model.connect(agency.origin);
        await model.selectRoom('room');
        await streamRequested.future.timeout(deadline);
        agency.beforeSnapshot = () async {
          if (!snapshotRequested.isCompleted) snapshotRequested.complete();
          await releaseSnapshot.future;
        };
        final pending = model.refresh();
        await snapshotRequested.future.timeout(deadline);
        final queued = model.refresh();
        rejectStream.complete();
        await rejected.future.timeout(deadline);
        // Protocol rejection must release queued readers without another read.
        await queued.timeout(deadline);

        agency.eventCursor = 5;
        releaseSnapshot.complete();
        await pending.timeout(deadline);
        expect(model.connected, isFalse);
        expect(model.snapshot['eventCursor'], 0);
        expect(model.error, incompatibility);
        expect(agency.eventCursors, [0]);
        expect(agency.calls, isEmpty);
      } finally {
        model.removeListener(observeRejection);
        if (!rejectStream.isCompleted) rejectStream.complete();
        if (!releaseSnapshot.isCompleted) releaseSnapshot.complete();
        await agency.close();
      }
    },
  );

  test('a future event cursor recovers from a fresh snapshot without sending the draft', () async {
    final agency = await _RecordingAgency.start();
    final model = agency.model;
    const deadline = Duration(seconds: 8);
    var opened = Completer<void>();
    agency.onEvents = (_) => opened.complete();
    agency.eventCursor = 32;

    try {
      await model.connect(agency.origin);
      await model.selectRoom('room');
      await opened.future.timeout(deadline);
      expect(agency.eventCursors, [32]);

      opened = Completer<void>();
      agency.rewindOnNextStream = 2;
      await model.selectThread('thread-0');
      model.setDraft('Keep this local draft');
      await opened.future.timeout(deadline);

      expect(agency.eventCursors, [32, 32, 2]);
      expect(model.connected, isTrue);
      expect(model.snapshot['eventCursor'], 2);
      expect(model.threadId, 'thread-0');
      expect(model.draft, 'Keep this local draft');
      expect(agency.calls, isEmpty);
    } finally {
      await agency.close();
    }
  });

  test('live updates resume after navigating or foregrounding with a refresh queued', () async {
    final runs = <Map<String, dynamic>>[];
    final agency = await _RecordingAgency.start(runs: runs);
    final model = agency.model;
    var opened = Completer<HttpResponse>();
    agency.onEvents = (response) => opened.complete(response);
    Completer<Timer>? holdNextRefresh;
    const timeout = Duration(seconds: 8);

    Future<void> emit(HttpResponse response, int id) async {
      response.write(
        'id: $id\ndata: ${jsonEncode({'id': id, 'roomId': 'room', 'type': 'run.updated'})}\n\n',
      );
      await response.flush();
    }

    Future<void> observeRefresh(HttpResponse response, int id) async {
      final before = model.snapshotRevision;
      final refreshed = Completer<void>();
      void observe() {
        if (!refreshed.isCompleted && model.snapshotRevision > before) {
          refreshed.complete();
        }
      }

      model.addListener(observe);
      try {
        await emit(response, id);
        await refreshed.future.timeout(timeout);
      } finally {
        model.removeListener(observe);
      }
    }

    try {
      await runZoned(
        () async {
          await model.connect(agency.origin);
          final api = model.agencyApi;
          expect(api, isNotNull);
          await model.selectRoom('room');
          var stream = await opened.future.timeout(timeout);
          var id = 0;
          for (final navigate in [true, false]) {
            final queued = Completer<Timer>();
            holdNextRefresh = queued;
            await emit(stream, ++id);
            final timer = await queued.future.timeout(timeout);
            expect(timer.isActive, isTrue);
            opened = Completer<HttpResponse>();
            if (navigate) {
              await model.selectThread('thread-0');
              model.setDraft('Unsent draft');
            } else {
              await model.foreground();
            }
            expect(timer.isActive, isFalse);
            expect(model.agencyApi, same(api));
            stream = await opened.future.timeout(timeout);
            final runId = 'after-$id';
            runs.add({'id': runId, 'roomId': 'room'});
            await observeRefresh(stream, ++id);
            expect(model.list('runs').last['id'], runId);
            await observeRefresh(stream, ++id);
            expect(model.threadId, 'thread-0');
            expect(model.draft, 'Unsent draft');
            expect(agency.calls, isEmpty);
          }
          model.clearConnection();
          expect(model.agencyApi, isNull);
        },
        zoneSpecification: ZoneSpecification(
          createTimer: (self, parent, zone, delay, callback) {
            final queued = holdNextRefresh;
            if (queued != null && delay == const Duration(milliseconds: 100)) {
              // Hold the actual debounce pending until the transition cancels it.
              holdNextRefresh = null;
              final timer = parent.createTimer(
                zone,
                const Duration(minutes: 1),
                callback,
              );
              queued.complete(timer);
              return timer;
            }
            return parent.createTimer(zone, delay, callback);
          },
        ),
      );
    } finally {
      await agency.close();
    }
  });

  test('uncertain writes preserve the same command until explicit retry; reconnect never submits drafts', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final keys = <String>[];
    var invocations = 0;
    final seen = <String>{};
    final listener = server.listen((request) async {
      if (request.uri.path == '/api/events') {
        request.response.headers.contentType = ContentType(
          'text',
          'event-stream',
        );
        request.response.write(': connected\n\n');
        await request.response.flush();
        return;
      }
      request.response.headers.contentType = ContentType.json;
      if (request.method == 'POST') {
        final body =
            jsonDecode(await utf8.decoder.bind(request).join()) as Json;
        keys.add(body['requestKey'] as String);
        if (seen.add(body['requestKey'] as String)) invocations++;
        if (keys.length == 1) {
          final socket = await request.response.detachSocket(
            writeHeaders: false,
          );
          socket.destroy();
          return;
        }
        request.response.write(jsonEncode(_receipt(request.uri, body)));
      } else {
        final room = request.uri.queryParameters['roomId'];
        final thread = request.uri.queryParameters['threadId'];
        request.response.write(
          jsonEncode({
            'eventCursor': 0,
            'mockRunPreconditions': true,
            'rooms': [
              {'id': 'room', 'name': 'Room'},
            ],
            'threads': room == null
                ? []
                : [
                    {'id': 'thread-a', 'roomId': room},
                    {'id': 'thread-b', 'roomId': room},
                  ],
            'models': [
              {'id': 'mock', 'provider': 'mock', 'enabled': true},
            ],
            'agents': room == null
                ? []
                : [
                    {
                      'id': 'agent',
                      'version': 1,
                      'roomId': room,
                      'modelId': 'mock',
                      'enabled': true,
                    },
                  ],
            'messages': thread == null ? [] : <Object>[],
            'runs': [],
            'approvals': [],
            'artifacts': [],
          }),
        );
      }
      await request.response.close();
    });
    final model = AgencyModel();
    try {
      await model.connect('http://127.0.0.1:${server.port}');
      await model.selectRoom('room');
      await model.selectThread('thread-a');
      model.selectAgent('agent');
      model.setDraft('An explicit owner work request');
      await model.submit();
      expect(model.draft, 'An explicit owner work request');
      expect(keys.length, 1);
      expect(model.error, isNotEmpty);
      await model.foreground();
      expect(keys.length, 1);
      expect(model.draft, 'An explicit owner work request');
      model.selectAgent('agent');
      await model.retryPending();
      expect(keys.length, 2);
      expect(keys[0], keys[1]);
      expect(invocations, 1);
      expect(model.draft, '');
      model.setDraft('First draft');
      await model.selectThread('thread-b');
      expect(model.draft, '');
      model.setDraft('Other draft');
      await model.selectThread('thread-a');
      expect(model.draft, 'First draft');
      expect(keys.length, 2);
    } finally {
      model.dispose();
      await listener.cancel();
      await server.close(force: true);
    }
  });

  test('group retry preserves the ordered roster and budget without sending a newer draft', () async {
    final agency = await _RecordingAgency.start();
    addTearDown(agency.close);
    final model = agency.model;
    await model.connect(agency.origin);
    await model.selectRoom('room');
    await model.selectThread('thread-0');
    final agents = model.mockAgents.values.toList().reversed.toList();
    final plan = MockRunPlan(DiscussionMode.debate, agents);
    agents.clear();
    model.setDraft('Compare the experiments');
    await model.submitPlan(plan);
    expect(model.pendingAgentLabel, 'Debate · Beta, Alpha');
    final original = agency.calls.single.body;
    expect(original['limits'], {
      'maxInvocations': 5,
      'maxRetries': 0,
      'rounds': 2,
    });
    expect(original['participants'], [
      {'agentId': 'agent-b', 'expectedMockVersion': 1},
      {'agentId': 'agent-a', 'expectedMockVersion': 1},
    ]);
    model.setDraft('A new question');
    await model.foreground();
    expect(agency.calls, hasLength(1));
    for (final change in <Json Function(Json)>[
      (r) => {
        ...r,
        'participants': (r['participants'] as List).reversed.toList(),
      },
      (r) => {
        ...r,
        'models': [
          {'id': 'mock', 'provider': 'openai'},
        ],
      },
      (r) => {
        ...r,
        'limits': {...r['limits'] as Json, 'rounds': 3},
      },
      (r) => {
        ...r,
        'participants': [
          {...r['participants'][0] as Json, 'agentVersion': 2},
          r['participants'][1],
        ],
      },
    ]) {
      agency.changeReceipt = change;
      await model.retryPending();
      expect(model.hasPendingSubmission, isTrue);
    }
    agency.changeReceipt = null;
    await model.retryPending();
    expect(agency.calls, hasLength(6));
    for (final call in agency.calls) {
      expect(call.body, original);
    }
    expect(model.draft, 'A new question');
    expect(model.hasPendingSubmission, isFalse);
  });

  test(
    'a pre-admission conflict restores the draft and never re-sends it',
    () async {
      final agency = await _RecordingAgency.start(loseResponses: 0);
      addTearDown(agency.close);
      final model = agency.model;
      await model.connect(agency.origin);
      await model.selectRoom('room');
      await model.selectThread('thread-0');
      model.setDraft('Wait for a confirmed roster');
      final plan = MockRunPlan(DiscussionMode.panel, model.mockAgents.values);
      agency.rejectSelection = true;
      await model.submitPlan(plan);
      expect(model.hasPendingSubmission, isFalse);
      expect(model.error, contains('Mock selection changed'));
      expect(model.draft, 'Wait for a confirmed roster');
      await model.foreground();
      await model.retryPending();
      expect(agency.calls, hasLength(1));
      agency.rejectSelection = false;
      await model.submitPlan(plan);
      expect(agency.calls, hasLength(2));
      expect(
        agency.calls.last.body['requestKey'],
        isNot(agency.calls.first.body['requestKey']),
      );
      expect(model.draft, isEmpty);
    },
  );

  test(
    'only a matching run receipt resolves the original submission',
    () async {
      final agency = await _RecordingAgency.start(loseResponses: 0);
      final model = agency.model;
      try {
        await model.connect(agency.origin);
        await model.selectRoom('room');
        await model.selectThread('thread-0');
        model.selectAgent('agent-a');
        model.setDraft('Inspect the evidence');
        final invalid = <dynamic Function(Json)>[
          (_) => null,
          (_) => <String, dynamic>{},
          (r) => {...r, 'id': 'invalid'},
          (r) => {...r, 'roomId': 'other'},
          (r) => {...r, 'threadId': 'other'},
          (r) => {...r, 'requestKey': 'other'},
          (r) => {...r, 'mode': 'panel'},
          (r) => {
            ...r,
            'participants': [
              {'agentId': 'agent-b'},
            ],
          },
          (r) => {
            ...r,
            'participants': [
              {'agentId': 'agent-a'},
              {'agentId': 'agent-b'},
            ],
          },
          (r) => {
            ...r,
            'limits': {'maxInvocations': 2, 'maxRetries': 0},
          },
          (r) => {
            ...r,
            'limits': {'maxInvocations': 1, 'maxRetries': 1},
          },
        ];
        for (final change in invalid) {
          agency.changeReceipt = change;
          if (agency.calls.isEmpty) {
            await model.submit();
          } else {
            await model.retryPending();
          }
          expect(model.hasPendingSubmission, isTrue);
          expect(model.canSubmit, isFalse);
          expect(model.error, contains('Retry the original request'));
          expect(model.notice, isEmpty);
          expect(model.draft, 'Inspect the evidence');
        }
        await model.foreground();
        expect(agency.calls.length, invalid.length);
        agency.changeReceipt = null;
        await model.retryPending();
        expect(agency.calls.length, invalid.length + 1);
        for (final call in agency.calls) {
          expect(call.path, agency.calls.first.path);
          expect(call.body, agency.calls.first.body);
        }
        expect(model.hasPendingSubmission, isFalse);
        expect(model.draft, isEmpty);
        expect(model.notice, startsWith('Run admitted.'));
      } finally {
        await agency.close();
      }
    },
  );

  test('an earlier session receipt preserves a new same-text draft', () async {
    final agency = await _RecordingAgency.start(loseResponses: 0);
    final delayed = _DelayedRunApi(agency.origin);
    final model = _DelayedRunModel(delayed);
    Future<void> writeDraft() async {
      await model.connect(agency.origin);
      await model.selectRoom('room');
      await model.selectThread('thread-0');
      model.selectAgent('agent-a');
      model.setDraft('Inspect the evidence');
    }

    try {
      await writeDraft();
      final submitted = model.submit();
      await delayed.received.future.timeout(const Duration(seconds: 8));
      expect(model.hasPendingSubmission, isTrue);
      model.clearConnection();
      await writeDraft();
      expect(model.hasPendingSubmission, isFalse);
      delayed.release.complete();
      await submitted;
      expect(agency.calls, hasLength(1));
      expect(model.draft, 'Inspect the evidence');
      expect(model.notice, isEmpty);
    } finally {
      if (!delayed.release.isCompleted) delayed.release.complete();
      model.dispose();
      delayed.close();
      await agency.close();
    }
  });

  test('original uncertain intent survives discussion and agent changes without replacing the new draft', () async {
    final agency = await _RecordingAgency.start();
    final model = agency.model;
    try {
      await model.connect(agency.origin);
      await model.selectRoom('room');
      await model.selectThread('thread-0');
      model.selectAgent('agent-a');
      model.setDraft('Original request');
      await model.submit();
      expect(agency.calls.length, 1);
      expect(model.hasPendingSubmission, isTrue);
      final key = agency.calls.first.body['requestKey'];
      await model.connect(agency.origin);
      expect(model.hasPendingSubmission, isTrue);
      expect(agency.calls.length, 1);
      await model.selectThread('thread-1');
      model.selectAgent('agent-b');
      model.setDraft('Other discussion draft');
      await model.selectThread('thread-0');
      expect(model.agentId, 'agent-a');
      model.selectAgent('agent-b');
      model.setDraft('New request for Beta');
      expect(model.canSubmit, isFalse);
      await model.submit();
      expect(agency.calls.length, 1);
      expect(model.pendingAgentLabel, 'Alpha');
      expect(model.pendingPrompt, 'Original request');
      await model.retryPending();
      expect(agency.calls.length, 2);
      expect(agency.calls.last.path, '/api/threads/thread-0/runs');
      expect(agency.calls.last.body['requestKey'], key);
      expect(agency.calls.last.body['participants'], [
        {'agentId': 'agent-a', 'expectedMockVersion': 1},
      ]);
      expect(agency.calls.last.body['prompt'], 'Original request');
      expect(model.draft, 'New request for Beta');
      expect(model.agentId, 'agent-b');
      expect(model.hasPendingSubmission, isFalse);
      await model.submit();
      expect(agency.calls.length, 3);
      expect(agency.calls.last.body['requestKey'], isNot(key));
      expect(agency.calls.last.body['participants'], [
        {'agentId': 'agent-b', 'expectedMockVersion': 1},
      ]);
      expect(model.draft, '');
      await model.selectThread('thread-1');
      expect(model.agentId, 'agent-b');
      expect(model.draft, 'Other discussion draft');
    } finally {
      await agency.close();
    }
  });

  test('draft eviction retains unresolved intents and reaching the pending limit refuses a new command', () async {
    final agency = await _RecordingAgency.start(
      loseResponses: 20,
      threadCount: 22,
    );
    final model = agency.model;
    try {
      await model.connect(agency.origin);
      await model.selectRoom('room');
      for (var i = 0; i < 20; i++) {
        printOnFailure(
          'Pending-cap iteration $i: selecting discussion; ${agency.calls.length} HTTP commands observed',
        );
        await model.selectThread('thread-$i');
        model.selectAgent('agent-a');
        model.setDraft('Original $i');
        printOnFailure('Pending-cap iteration $i: submitting original request');
        await model.submit();
        printOnFailure('Pending-cap iteration $i: request returned');
      }
      expect(agency.calls.length, 20);
      final firstKey = agency.calls.first.body['requestKey'];
      printOnFailure(
        'Pending-cap originals recorded; selecting the new discussion',
      );
      await model.selectThread('thread-20');
      printOnFailure('Pending-cap selected new discussion');
      model.selectAgent('agent-b');
      model.setDraft('New unsent draft');
      expect(model.pendingLimitReached, isTrue);
      await model.submit();
      expect(agency.calls.length, 20);
      await model.selectThread('thread-0');
      printOnFailure('Pending-cap returned to original discussion');
      expect(model.hasPendingSubmission, isTrue);
      expect(model.pendingPrompt, 'Original 0');
      await model.retryPending();
      printOnFailure('Pending-cap original retry returned');
      expect(agency.calls.length, 21);
      expect(agency.calls.last.body['requestKey'], firstKey);
      expect(agency.calls.last.body['prompt'], 'Original 0');
      await model.selectThread('thread-20');
      expect(model.pendingLimitReached, isFalse);
      expect(model.draft, 'New unsent draft');
      expect(model.canSubmit, isTrue);
    } finally {
      await agency.close();
    }
  });

  test('development controls reject live and malformed runs before sending a command', () async {
    final agency = await _RecordingAgency.start(
      loseResponses: 0,
      runs: [
        {
          'id': 'live',
          'roomId': 'room',
          'models': [
            {'id': 'paid', 'provider': 'openai'},
          ],
          'participants': [
            {'modelId': 'paid'},
          ],
        },
        {
          'id': 'malformed',
          'roomId': 'room',
          'models': [
            {'provider': 'mock'},
          ],
          'participants': [{}],
        },
        {
          'id': 'mock',
          'roomId': 'room',
          'models': [
            {'id': 'mock', 'provider': 'mock'},
          ],
          'participants': [
            {'modelId': 'mock'},
          ],
        },
      ],
    );
    final model = agency.model;
    try {
      await model.connect(agency.origin);
      await model.selectRoom('room');
      await model.control('live', 'resume');
      await model.control('malformed', 'resume');
      expect(agency.calls, isEmpty);
      await model.control('mock', 'resume');
      expect(agency.calls.single.path, '/api/runs/mock/control');
      expect(agency.calls.single.body, {'action': 'resume'});
    } finally {
      await agency.close();
    }
  });
}

Json _receipt(Uri uri, Json body) => {
  'id': '48df3cf8-bc85-4666-94a6-b3eb5d3518cd',
  'roomId': 'room',
  'threadId': uri.pathSegments[2],
  'mode': body['mode'],
  'requestKey': body['requestKey'],
  'participants': [
    for (final p in body['participants'] as List)
      {
        'agentId': p['agentId'],
        'agentVersion': p['expectedMockVersion'],
        'modelId': 'mock',
      },
  ],
  'models': [
    {'id': 'mock', 'provider': 'mock'},
  ],
  'limits': body['limits'],
};

class _DelayedRunApi extends AgencyApi {
  _DelayedRunApi(super.address);
  final received = Completer<void>();
  final release = Completer<void>();

  @override
  Future<dynamic> request(
    String path, {
    String method = 'GET',
    Json? body,
    int? strictJsonBytes,
    void Function()? assertRequestCurrent,
  }) async {
    final result = await super.request(
      path,
      method: method,
      body: body,
      strictJsonBytes: strictJsonBytes,
      assertRequestCurrent: assertRequestCurrent,
    );
    received.complete();
    await release.future;
    return result;
  }
}

class _DelayedRunModel extends AgencyModel {
  final AgencyApi delayed;
  _DelayedRunModel(this.delayed);

  @override
  Future<void> action(
    Future<void> Function(AgencyApi api, void Function() assertCurrent) work,
    String success,
  ) =>
      super.action((_, assertCurrent) => work(delayed, assertCurrent), success);
}

class _RecordingAgency {
  final HttpServer server;
  final int loseResponses, threadCount;
  final List<Map<String, dynamic>> runs;
  void Function(HttpResponse)? onEvents;
  Future<void> Function(HttpResponse)? beforeEvents;
  Future<void> Function()? beforeSnapshot;
  dynamic Function(Json)? changeReceipt;
  int eventCursor = 0;
  bool rejectSelection = false;
  int? rewindOnNextStream;
  int? snapshotProtocolVersion;
  final eventCursors = <int>[];
  final model = AgencyModel();
  final calls = <({String path, Map<String, dynamic> body})>[];
  late final StreamSubscription<HttpRequest> listener;
  _RecordingAgency(
    this.server,
    this.loseResponses,
    this.threadCount,
    this.runs,
  );
  String get origin => 'http://127.0.0.1:${server.port}';
  static Future<_RecordingAgency> start({
    int loseResponses = 1,
    int threadCount = 2,
    List<Map<String, dynamic>> runs = const [],
  }) async {
    final agency = _RecordingAgency(
      await HttpServer.bind(InternetAddress.loopbackIPv4, 0),
      loseResponses,
      threadCount,
      runs,
    );
    agency.listener = agency.server.listen(agency.handle);
    return agency;
  }

  Future<void> handle(HttpRequest request) async {
    if (request.uri.path == '/api/events') {
      eventCursors.add(int.parse(request.uri.queryParameters['after']!));
      final reset = rewindOnNextStream;
      if (reset != null) {
        rewindOnNextStream = null;
        eventCursor = reset;
        request.response.statusCode = 422;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({'error': 'Refresh the authoritative snapshot.'}),
        );
        await request.response.close();
        return;
      }
      final prepare = beforeEvents;
      if (prepare != null) await prepare(request.response);
      request.response.bufferOutput = false;
      request.response.headers.contentType = ContentType(
        'text',
        'event-stream',
      );
      request.response.done.catchError((Object _) {});
      request.response.write(': quiet connection\n\n');
      try {
        await request.response.flush();
        onEvents?.call(request.response);
      } catch (_) {}
      return;
    }
    request.response.headers.contentType = ContentType.json;
    if (request.method == 'POST') {
      final body = jsonDecode(
        await utf8.decoder.bind(request).join(),
      ) as Map<String, dynamic>;
      calls.add((path: request.uri.path, body: body));
      if (rejectSelection) {
        request.response.statusCode = 409;
        request.response.write(
          jsonEncode({
            'error': 'Mock selection changed. Review the agents before sending again.',
          }),
        );
        await request.response.close();
        return;
      }
      if (calls.length <= loseResponses) {
        (await request.response.detachSocket(writeHeaders: false)).destroy();
        return;
      }
      final receipt = request.uri.path.endsWith('/control')
          ? runs.singleWhere((run) => run['id'] == request.uri.pathSegments[2])
          : _receipt(request.uri, body);
      final change = changeReceipt;
      request.response.write(
        jsonEncode(change == null ? receipt : change(receipt)),
      );
    } else {
      final prepare = beforeSnapshot;
      if (prepare != null) await prepare();
      final room = request.uri.queryParameters['roomId'];
      request.response.write(
        jsonEncode({
          'eventCursor': eventCursor,
          'mockRunPreconditions': true,
          if (snapshotProtocolVersion != null)
            'protocolVersion': snapshotProtocolVersion,
          'rooms': [
            {'id': 'room', 'name': 'Room'},
          ],
          'threads': room == null
              ? []
              : List.generate(
                  threadCount,
                  (i) => {'id': 'thread-$i', 'roomId': room},
                ),
          'models': [
            {'id': 'mock', 'provider': 'mock', 'enabled': true},
          ],
          'agents': room == null
              ? []
              : [
                  {
                    'id': 'agent-a',
                    'version': 1,
                    'roomId': room,
                    'modelId': 'mock',
                    'label': 'Alpha',
                    'enabled': true,
                  },
                  {
                    'id': 'agent-b',
                    'version': 1,
                    'roomId': room,
                    'modelId': 'mock',
                    'label': 'Beta',
                    'enabled': true,
                  },
                ],
          'messages': [],
          'runs': room == null ? [] : runs,
          'approvals': [],
          'artifacts': [],
        }),
      );
    }
    await request.response.close();
  }

  Future<void> close() async {
    model.dispose();
    await server.close(force: true);
    await listener.cancel();
  }
}
