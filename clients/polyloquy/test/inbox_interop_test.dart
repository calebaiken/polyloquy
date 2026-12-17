import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_inbox.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/agency_run_plan.dart';
import 'package:polyloquy/native_session.dart';

import 'auth_support.dart';

class _Installation {
  final NativeSession session;
  final AgencyApi api;
  final inbox = AgencyInbox();

  _Installation(this.session) : api = AgencyApi.secure(session);

  static Future<_Installation> connect(Json device) async {
    final pairing = AgencyPairing.parse(
      jsonEncode(device['setup']),
      testLoopback: true,
    );
    final driver = FakeAuthDriver(pairing)
      ..onLogin = () async =>
          tokenFixture(pairing, access: device['access'] as String);
    final session = NativeSession(
      MemoryCredentials(),
      testLoopback: true,
      driverFactory: (_) => driver,
    );
    try {
      await session.login(pairing);
      return _Installation(session);
    } catch (_) {
      await session.dispose();
      rethrow;
    }
  }

  Future<Json> bind(String room, String thread) async {
    final snapshot = await api.snapshot(roomId: room, threadId: thread);
    inbox.bind(
      api,
      roomId: room,
      threadId: thread,
      agents: rows(snapshot, 'agents'),
      models: rows(snapshot, 'models'),
      newestFirst: snapshot['newestMailboxFirst'] == true,
      messages: rows(snapshot, 'messages'),
      runs: rows(snapshot, 'runs'),
      connected: true,
    );
    return snapshot;
  }

  Future<void> close() async {
    inbox.dispose();
    api.close();
    await session.dispose();
  }
}

typedef _Phase = Future<Json> Function(String);

Future<void> _withAgencyFixture(Future<void> Function(_Phase) exercise) async {
  final child = await Process.start(
    'node',
    [
      '--max-old-space-size=128',
      '--import',
      'tsx',
      'clients/polyloquy/test/support/inbox_agency.mjs',
    ],
    workingDirectory: Directory.current.parent.parent.path,
    includeParentEnvironment: false,
    environment: {
      for (final key in [
        'SystemRoot',
        'WINDIR',
        'TEMP',
        'TMP',
        'PATH',
        'PATHEXT',
      ])
        if (Platform.environment[key] != null) key: Platform.environment[key]!,
    },
  );
  final output = StreamIterator(
    child.stdout.transform(utf8.decoder).transform(const LineSplitter()),
  );
  final errors = child.stderr
      .transform(utf8.decoder)
      .transform(const LineSplitter())
      .where(
        RegExp(r'^Native agency test fixture failed at line (\d+|unknown)\.$')
            .hasMatch,
      )
      .join(' ');
  Future<Json> phase(String command) async {
    child.stdin.writeln(command);
    await child.stdin.flush();
    if (!await output.moveNext().timeout(const Duration(seconds: 25)) ||
        output.current.length > 32768) {
      final diagnostic = await errors.timeout(
        const Duration(seconds: 2),
        onTimeout: () => '',
      );
      throw StateError(
        'Native agency fixture stopped at $command. $diagnostic',
      );
    }
    return jsonDecode(output.current) as Json;
  }

  try {
    await exercise(phase);
    expect(await child.exitCode.timeout(const Duration(seconds: 8)), 0);
  } finally {
    await child.stdin.close();
    try {
      await child.exitCode.timeout(const Duration(seconds: 8));
    } on TimeoutException {
      child.kill();
      await child.exitCode.timeout(const Duration(seconds: 5));
    }
    await output.cancel();
    await errors;
  }
}

void main() {
  test(
    'two clients reopen a small discussion beside a large artifact history',
    () => _withAgencyFixture((phase) async {
      final data = await phase('prepare-volume');
      final room = data['room'] as String;
      final large = data['large'] as String;
      final small = data['small'] as String;
      final run = data['run'] as String;
      final first = await _Installation.connect(data['owner'] as Json);
      _Installation? second;
      final a = AgencyModel(), b = AgencyModel();
      try {
        second = await _Installation.connect(data['peer'] as Json);
        // Prove the original room-wide response still crosses the normal cap.
        await expectLater(
          first.api.snapshot(roomId: room, threadId: small),
          throwsA(
            isA<AgencyException>().having(
              (e) => e.message,
              'size failure',
              contains('exceeds'),
            ),
          ),
        );
        for (final (client, session) in [
          (a, first.session),
          (b, second.session),
        ]) {
          await client.connectSecure(session);
          await client.selectRoom(room);
          expect(client.connected, isTrue, reason: client.error);
          expect(client.list('threads'), hasLength(2));
          expect(client.canControl(client.list('runs').single), isTrue);
          await client.selectThread(small);
          expect(client.connected, isTrue, reason: client.error);
          expect(client.list('messages'), isEmpty);
          client.selectRun(run);
          expect(client.selectedRunId, isEmpty);
          expect(client.pendingApprovals, isEmpty);
          expect(client.runArtifacts, isEmpty);
        }
        expect(a.snapshot, b.snapshot);
        a.setDraft('Unsent in the small discussion');
        final entry = a.activity.single;
        expect(entry.threadId, large);
        expect(entry.id, run);
        expect(
          entry.title,
          a.list('threads').singleWhere((t) => t['id'] == large)['title'],
        );
        await a.openActivityRun(entry);
        expect(a.connected, isTrue, reason: a.error);
        expect(a.threadId, large);
        expect(a.selectedRunId, run);
        expect(a.pendingApprovals.single['id'], data['pending']);
        expect(a.runArtifacts, hasLength(23));
        for (var i = 0; i < 23; i++) {
          expect(a.runArtifacts[i]['name'], 'Report $i');
          expect(
            a.runArtifacts[i]['content'],
            String.fromCharCode(0x4e00 + i) * 96000,
          );
        }
        expect(b.runArtifacts, isEmpty);
        await a.selectThread(small);
        expect(a.connected, isTrue, reason: a.error);
        expect(a.runArtifacts, isEmpty);
        expect(a.pendingApprovals, isEmpty);
        expect(a.draft, 'Unsent in the small discussion');
        expect(a.snapshot, b.snapshot);
        a.clearConnection();
        b.clearConnection();
        expect(await phase('verify-volume'), {
          'approved': 23,
          'pending': 1,
          'artifacts': 23,
          'invocations': 0,
        });
      } finally {
        a.dispose();
        b.dispose();
        await first.close();
        await second?.close();
      }
    }),
    timeout: const Timeout(Duration(seconds: 80)),
  );

  test(
    'Two authorized native inboxes recover one durable result after both disconnect',
    () => _withAgencyFixture((phase) async {
      _Installation? author, recipient;
      try {
        final setup = await phase('prepare');
        author = await _Installation.connect(setup['owner'] as Json);
        recipient = await _Installation.connect(setup['peer'] as Json);
        final room =
            (await author.api.request(
                  '/api/rooms',
                  method: 'POST',
                  body: {'name': 'Inbox lab'},
                ) as Json)['id']
                as String;
        final thread =
            (await author.api.request(
                  '/api/rooms/$room/threads',
                  method: 'POST',
                  body: {'title': 'Research requests'},
                ) as Json)['id']
                as String;
        final agent =
            (await author.api.request(
                  '/api/rooms/$room/agents',
                  method: 'POST',
                  body: {'label': 'Researcher', 'modelId': 'mock-alpha'},
                ) as Json)['id']
                as String;
        await author.bind(room, thread);
        await recipient.bind(room, thread);
        expect(await phase('history'), {'notes': 26});
        await author.inbox.open(direction: 'outbox');
        expect(author.inbox.items.first.body, 'Earlier note 26');
        expect(
          await author.inbox.send(
            body: 'Summarize the observation.',
            kind: 'work_request',
            agentIds: [agent],
          ),
          isTrue,
        );
        expect(await phase('delivered'), {'passive': true});
        await recipient.inbox.open(agentId: agent);
        expect(recipient.inbox.items, hasLength(25));
        final request = recipient.inbox.items.first;
        expect(author.inbox.items.first.id, request.id);
        expect(request.kind, 'work_request');
        expect(request.body, 'Summarize the observation.');
        final delivery = request.deliveries.single;
        expect(delivery.agentId, agent);
        expect(recipient.inbox.canActivate(delivery), isTrue);
        await recipient.inbox.activate(delivery);
        expect(recipient.inbox.error, isEmpty);
        await author.close();
        author = null;
        await recipient.close();
        recipient = null;
        final receipt = await phase('both-closed');
        expect(receipt['whileDisconnected'], isTrue);

        author = await _Installation.connect(setup['owner'] as Json);
        recipient = await _Installation.connect(setup['peer'] as Json);
        await author.bind(room, thread);
        await recipient.bind(room, thread);
        await author.inbox.open();
        final result = author.inbox.items.single;
        expect(result.id, receipt['resultId']);
        expect(result.kind, 'result');
        expect(result.parentId, request.id);
        expect(result.taskId, receipt['taskId']);
        expect(result.senderAgentId, agent);
        await recipient.inbox.open(agentId: agent);
        expect(recipient.inbox.items.first.id, request.id);
        final confirmed = recipient.inbox.items.first.deliveries.single;
        expect(confirmed.task?.id, receipt['taskId']);
        expect(confirmed.task?.responseCommunicationId, result.id);
        expect(
          confirmed.task?.resultMessageIds,
          contains(result.sourceMessageId),
        );
        expect(confirmed.task?.state, 'completed');
        expect(recipient.inbox.canActivate(confirmed), isFalse);
        await recipient.inbox.nextPage();
        expect(recipient.inbox.items.map((item) => item.body), [
          'Earlier note 2',
          'Earlier note 1',
        ]);
        await recipient.inbox.firstPage();
        expect(recipient.inbox.items.first.id, request.id);
        await author.inbox.markRead(result.deliveries.single);
        expect(author.inbox.error, isEmpty);
        await recipient.inbox.open();
        expect(recipient.inbox.items.single.deliveries.single.status, 'read');
        expect(await phase('verify'), {
          'tasks': 1,
          'runs': 1,
          'jobs': 1,
          'usages': 1,
          'resultCount': 1,
          'invocations': 1,
          'ownerRead': true,
        });
      } finally {
        await author?.close();
        await recipient?.close();
      }
    }),
    timeout: const Timeout(Duration(seconds: 80)),
  );

  test(
    'Two authorized installations forward a saved response and recover one agent result',
    () => _withAgencyFixture((phase) async {
      final setup = await phase('prepare-forwarding');
      _Installation? first, second;
      try {
        final author = first = await _Installation.connect(
          setup['owner'] as Json,
        );
        final recipient = second = await _Installation.connect(
          setup['peer'] as Json,
        );
        Future<String> create(String path, Json body) async {
          final response = await author.api.request(
            path,
            method: 'POST',
            body: body,
          ) as Json;
          return response['id'] as String;
        }

        final room = await create('/api/rooms', {'name': 'Forwarding lab'});
        final thread = await create('/api/rooms/$room/threads', {
          'title': 'Evidence relay',
        });
        final authorAgent = await create('/api/rooms/$room/agents', {
          'label': 'Observation author',
          'modelId': 'mock-alpha',
        });
        final recipientAgent = await create('/api/rooms/$room/agents', {
          'label': 'Observation reviewer',
          'modelId': 'mock-alpha',
        });
        final sourceRun = await create('/api/threads/$thread/runs', {
          'prompt': 'Record a reproducible synthetic observation.',
          'mode': 'manual',
          'participants': [
            {'agentId': authorAgent},
          ],
          'limits': {'maxInvocations': 1, 'maxRetries': 0},
          'requestKey': '1f11c6f0-b095-4a1b-abd7-c7941b5b52ae',
        });
        final sourceReceipt = await phase('forward-source-complete');
        expect(sourceReceipt['runId'], sourceRun);
        final messageId = sourceReceipt['messageId'] as String;
        final snapshot = await author.bind(room, thread);
        await recipient.bind(room, thread);
        final message = rows(
          snapshot,
          'messages',
        ).singleWhere((row) => row['id'] == messageId);
        await author.inbox.open(agentId: authorAgent, direction: 'outbox');
        expect(author.inbox.items, isEmpty);
        expect(author.inbox.setForwardSource(messageId), isTrue);
        final source = author.inbox.forwardSource!;
        expect(source.messageId, messageId);
        expect(source.agentId, authorAgent);
        expect(source.body, message['content']);
        expect(
          await author.inbox.forward(
            source,
            kind: 'work_request',
            agentIds: [recipientAgent],
          ),
          isTrue,
          reason: author.inbox.error,
        );

        final passive = await phase('delivered');
        expect(passive['passive'], isTrue);
        await recipient.inbox.open(agentId: recipientAgent);
        final request = recipient.inbox.items.single;
        expect(request.id, passive['requestId']);
        expect(request.kind, 'work_request');
        expect(request.body, message['content']);
        expect(request.senderAgentId, authorAgent);
        expect(request.sourceMessageId, messageId);
        final delivery = request.deliveries.single;
        expect(delivery.agentId, recipientAgent);
        expect(delivery.task, isNull);
        expect(recipient.inbox.canActivate(delivery), isTrue);
        await recipient.inbox.activate(delivery);
        expect(recipient.inbox.error, isEmpty);
        await author.close();
        first = null;
        await recipient.close();
        second = null;
        final completed = await phase('both-closed');
        expect(completed['whileDisconnected'], isTrue);

        final reopenedAuthor = first = await _Installation.connect(
          setup['owner'] as Json,
        );
        final reopenedRecipient = second = await _Installation.connect(
          setup['peer'] as Json,
        );
        await reopenedAuthor.bind(room, thread);
        await reopenedRecipient.bind(room, thread);
        await reopenedAuthor.inbox.open(agentId: authorAgent);
        final result = reopenedAuthor.inbox.items.single;
        expect(result.id, completed['resultId']);
        expect(result.kind, 'result');
        expect(result.parentId, request.id);
        expect(result.taskId, completed['taskId']);
        expect(result.senderAgentId, recipientAgent);
        final resultDelivery = result.deliveries.single;
        expect(resultDelivery.agentId, authorAgent);
        expect(reopenedAuthor.inbox.canRead(resultDelivery), isTrue);
        await reopenedAuthor.inbox.markRead(resultDelivery);
        expect(reopenedAuthor.inbox.error, isEmpty);
        await reopenedRecipient.inbox.open(agentId: recipientAgent);
        final confirmed =
            reopenedRecipient.inbox.items.single.deliveries.single;
        expect(confirmed.task?.id, completed['taskId']);
        expect(confirmed.task?.responseCommunicationId, result.id);
        expect(
          confirmed.task?.resultMessageIds,
          contains(result.sourceMessageId),
        );
        expect(confirmed.task?.state, 'completed');
        expect(reopenedRecipient.inbox.canActivate(confirmed), isFalse);
        expect(await phase('verify'), {
          'tasks': 1,
          'runs': 2,
          'jobs': 2,
          'usages': 2,
          'resultCount': 1,
          'invocations': 1,
          'agentReadback': true,
        });
      } finally {
        await first?.close();
        await second?.close();
      }
    }),
    timeout: const Timeout(Duration(seconds: 80)),
  );

  test(
    'two authorized clients recover all group modes and frozen author identities',
    () => _withAgencyFixture((phase) async {
      final setup = await phase('prepare-group');
      _Installation? author, peer;
      final model = AgencyModel();
      try {
        final owner = author = await _Installation.connect(
          setup['owner'] as Json,
        );
        final reviewer = peer = await _Installation.connect(
          setup['peer'] as Json,
        );
        Future<String> create(String path, Json body) async =>
            (await owner.api.request(path, method: 'POST', body: body)
                    as Json)['id']
                as String;
        final room = await create('/api/rooms', {'name': 'Team lab'});
        final thread = await create('/api/rooms/$room/threads', {
          'title': 'Peer review',
        });
        final agents = [
          for (final name in ['Analyst', 'Verifier'])
            await create('/api/rooms/$room/agents', {
              'label': name,
              'modelId': 'mock-alpha',
            }),
        ];
        await model.connectSecure(owner.session);
        await model.selectRoom(room);
        await model.selectThread(thread);
        final roster = [for (final id in agents) model.mockAgents[id]!];
        Json? lastCommand;
        for (final mode in [
          DiscussionMode.panel,
          DiscussionMode.debate,
          DiscussionMode.delegation,
          DiscussionMode.roundtable,
        ]) {
          final prompt = 'Test ${mode.name}';
          model.setDraft(prompt);
          final plan = MockRunPlan(mode, roster);
          await model.submitPlan(plan);
          expect(model.error, isEmpty);
          expect(model.hasPendingSubmission, isFalse);
          expect(model.draft, isEmpty);
          await _poll(
            model,
            () => model
                .list('runs')
                .any(
                  (r) =>
                      r['mode'] == mode.name &&
                      (mode == DiscussionMode.roundtable ||
                          r['state'] == 'completed'),
                ),
          );
          final run = model
              .list('runs')
              .singleWhere((r) => r['mode'] == mode.name);
          expect(run['limits']['maxInvocations'], plan.invocationLimit);
          lastCommand = {
            'prompt': prompt,
            ...plan.fields,
            'requestKey': run['requestKey'],
          };
        }
        model.clearConnection();
        await owner.close();
        author = null;
        await reviewer.close();
        peer = null;
        expect(await phase('group-closed'), {
          'actual': {'panel': 2, 'debate': 5, 'delegation': 3, 'roundtable': 4},
          'whileDisconnected': true,
        });
        final reopened = author = await _Installation.connect(
          setup['owner'] as Json,
        );
        final second = peer = await _Installation.connect(
          setup['peer'] as Json,
        );
        await second.api.request(
          '/api/rooms/$room/agents/${agents.first}',
          method: 'PATCH',
          body: {'expectedVersion': 1, 'label': 'Updated analyst'},
        );
        final retried = await second.api.request(
          '/api/threads/$thread/runs',
          method: 'POST',
          body: lastCommand,
        ) as Json;
        expect(retried['state'], 'completed');
        await model.connectSecure(reopened.session);
        await model.selectRoom(room);
        await model.selectThread(thread);
        final readback = await second.api.snapshot(
          roomId: room,
          threadId: thread,
        );
        for (final key in ['messages', 'runs', 'jobs', 'agents', 'usage']) {
          expect(model.list(key), rows(readback, key));
        }
        expect(model.mockAgents[agents.first]?.version, 2);
        expect(model.discussionAuthors.length, 14);
        expect(model.discussionAuthors.values.toSet(), {
          'Analyst · v1',
          'Verifier · v1',
        });
        expect(await phase('verify-group'), {
          'runs': 4,
          'requests': 4,
          'jobs': 14,
          'artifacts': 14,
          'usage': 14,
        });
      } finally {
        model.dispose();
        await author?.close();
        await peer?.close();
      }
    }),
    timeout: const Timeout(Duration(seconds: 90)),
  );

  test(
    'Two authorized native clients converge on one reviewed action and artifact',
    () => _withAgencyFixture((phase) async {
      final setup = await phase('prepare-approvals');
      final owner = await _Installation.connect(setup['owner'] as Json);
      _Installation? peer;
      final ownerModel = AgencyModel(), peerModel = AgencyModel();
      try {
        peer = await _Installation.connect(setup['peer'] as Json);
        final room =
            (await owner.api.request(
                  '/api/rooms',
                  method: 'POST',
                  body: {'name': 'Review lab'},
                ) as Json)['id']
                as String;
        final thread =
            (await owner.api.request(
                  '/api/rooms/$room/threads',
                  method: 'POST',
                  body: {'title': 'Exact review'},
                ) as Json)['id']
                as String;
        final run =
            (await owner.api.request(
                  '/api/threads/$thread/runs',
                  method: 'POST',
                  body: {
                    'prompt': 'Save a reproducible note. [tool:artifact]',
                    'mode': 'manual',
                    'participants': [
                      {
                        'label': 'Writer',
                        'role': 'worker',
                        'modelId': 'mock-alpha',
                      },
                    ],
                    'requestKey': 'c9123d26-d0ba-4ffd-860a-c971f7f02dd8',
                  },
                ) as Json)['id']
                as String;

        for (final (model, session) in [
          (ownerModel, owner.session),
          (peerModel, peer.session),
        ]) {
          await model.connectSecure(session);
          await model.selectRoom(room);
          if (model == peerModel) {
            // The second installation starts from the workspace directory.
            // Only a fresh scoped read may reveal the owner's review.
            expect(model.threadId, isEmpty);
            expect(model.pendingApprovals, isEmpty);
            final entry = model.activity.single;
            expect(entry.title, 'Exact review');
            expect(entry.participants, 'Writer');
            await model.openActivityRun(entry);
            expect(model.threadId, thread);
            expect(model.selectedRunId, run);
          } else {
            await model.selectThread(thread);
            model.selectRun(run);
          }
          await _poll(
            model,
            () =>
                model.canReviewApprovals && model.pendingApprovals.length == 1,
          );
        }
        await _poll(
          ownerModel,
          () =>
              ownerModel.canReviewApprovals &&
              ownerModel.pendingApprovals.length == 1,
        );
        final reviewed = ownerModel.pendingApprovals.single;
        final peerReview = peerModel.pendingApprovals.single;
        expect(reviewed['digest'], peerReview['digest']);
        expect(reviewed['args'], peerReview['args']);
        expect(await ownerModel.decideApproval(reviewed, 'approve'), isTrue);
        expect(await peerModel.decideApproval(peerReview, 'approve'), isFalse);
        // Successful execution also writes the normal job transcript artifact.
        await _poll(peerModel, () => peerModel.runArtifacts.length == 2);
        await _poll(ownerModel, () => ownerModel.runArtifacts.length == 2);
        final args = reviewed['args'] as Json;
        final artifact = peerModel.runArtifacts.singleWhere(
          (row) =>
              row['name'] == args['name'] && row['content'] == args['content'],
        );
        expect(peerModel.runArtifacts, ownerModel.runArtifacts);
        expect(artifact['content'], isNotEmpty);
        expect(await phase('verify-approval'), {
          'artifactId': artifact['id'],
          // The mock makes one tool call followed by one continuation.
          'invocations': 2,
        });
      } finally {
        ownerModel.dispose();
        peerModel.dispose();
        await owner.close();
        await peer?.close();
      }
    }),
    timeout: const Timeout(Duration(seconds: 80)),
  );
}

Future<void> _poll(AgencyModel model, bool Function() ready) async {
  final stop = DateTime.now().add(const Duration(seconds: 12));
  while (!ready() && DateTime.now().isBefore(stop)) {
    await Future<void>.delayed(const Duration(milliseconds: 400));
    await model.refresh();
  }
  expect(ready(), isTrue, reason: model.error);
}
