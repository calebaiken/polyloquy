import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/session_authorization.dart';

import 'auth_support.dart';

const _room = '10000000-0000-4000-8000-000000000000';
const _thread = '20000000-0000-4000-8000-000000000000';
const _otherThread = '20000000-0000-4000-8000-000000000001';
const _run = '30000000-0000-4000-8000-000000000000';
const _otherRun = '30000000-0000-4000-8000-000000000001';
const _approval = '40000000-0000-4000-8000-000000000000';
const _otherApproval = '40000000-0000-4000-8000-000000000001';
const _invalidApproval = '40000000-0000-4000-8000-000000000002';
const _artifact = '50000000-0000-4000-8000-000000000000';
const _otherArtifact = '50000000-0000-4000-8000-000000000001';
const _created = '2026-11-19T05:00:00.000Z';
const _tool = 'workspace.write_file';
const _text = '  line one\t🙂\nline "two"\\\r\n';

Json _toolRequest({
  String id = _approval,
  String run = _run,
  String content = _text,
}) {
  final args = {'path': 'notes/answer.txt', 'content': content};
  return {
    'id': id,
    'roomId': _room,
    'runId': run,
    'tool': _tool,
    'args': args,
    'digest': sha256
        .convert(utf8.encode(jsonEncode({'tool': _tool, 'args': args})))
        .toString(),
    'state': 'pending',
    'createdAt': _created,
  };
}

Json _artifactRow(String id, String run, String content) => {
  'id': id,
  'roomId': _room,
  'runId': run,
  'name': 'Run notes',
  'content': content,
  'createdAt': _created,
};

void main() {
  test(
    'shows only the exact reviewed action and selected-run artifacts',
    () async {
      final fixture = await _ApprovalAgency.start();
      addTearDown(fixture.close);
      final model = fixture.model;
      final foreign = _toolRequest(id: _otherApproval, run: _otherRun);
      final forged = _toolRequest(id: _invalidApproval);
      forged['args'] = {'path': 'notes/altered.txt', 'content': _text};
      fixture.approvals.addAll([foreign, forged]);
      final artifactName = '${'x' * 120} - response 1';
      final artifactContent = 't' * 256000;
      fixture.artifacts.addAll([
        _artifactRow(_artifact, _run, artifactContent)..['name'] = artifactName,
        _artifactRow(_otherArtifact, _otherRun, 'Other discussion'),
      ]);
      await model.refresh();

      final reviewed = model.pendingApprovals.single;
      expect(reviewed['id'], _approval);
      expect(reviewed['args'], {'path': 'notes/answer.txt', 'content': _text});
      final artifact = model.runArtifacts.single;
      expect(artifact['name'], artifactName);
      expect(artifact['content'] == artifactContent, isTrue);
      expect(model.list('approvals'), isEmpty);
      expect(model.list('artifacts'), isEmpty);
      expect(() => reviewed['digest'] = 'edited', throwsUnsupportedError);
      expect(
        () => (reviewed['args'] as Json)['content'] = 'edited',
        throwsUnsupportedError,
      );

      model.selectRun(_otherRun);
      expect(model.selectedRunId, _run);
      await model.refresh();
      expect(model.pendingApprovals.single, same(reviewed));
      expect(model.runArtifacts.single, same(artifact));
      expect(await model.decideApproval(Map.of(reviewed), 'approve'), isFalse);
      expect(fixture.decisions, isEmpty);

      expect(await model.decideApproval(reviewed, 'approve'), isTrue);
      expect(fixture.decisions.single, {
        'decision': 'approve',
        'digest': reviewed['digest'],
      });
      expect(model.pendingApprovals, isEmpty);
      expect(model.runArtifacts.single['id'], _artifact);

      model.suspendRunReview();
      expect(model.runArtifacts, isEmpty);
      await model.foreground();
      expect(model.runArtifacts.single['id'], _artifact);
    },
  );

  test(
    'Activity opens only the requested discussion and preserves drafts',
    () async {
      final fixture = await _ApprovalAgency.start();
      addTearDown(fixture.close);
      final model = fixture.model;
      fixture.approvals.add(_toolRequest(id: _otherApproval, run: _otherRun));
      fixture.artifacts.add(
        _artifactRow(_otherArtifact, _otherRun, 'Other output'),
      );
      model.setDraft('Unsent original');
      final stale = model.activity.first;
      expect(stale.id, _otherRun);
      await model.refresh();
      await model.openActivityRun(stale);
      expect(model.threadId, _thread);
      expect(model.selectedRunId, _run);

      await model.openActivityRun(model.activity.first);
      expect(model.threadId, _otherThread);
      expect(model.selectedRunId, _otherRun);
      expect(model.pendingApprovals.single['id'], _otherApproval);
      expect(model.runArtifacts.single['content'], 'Other output');
      expect(model.draft, isEmpty);
      model.setDraft('Unsent other');
      await model.openActivityRun(model.activity.last);
      expect(model.draft, 'Unsent original');
      expect(model.pendingApprovals.single['id'], _approval);
      expect(model.runArtifacts, isEmpty);
      expect(fixture.commands, isEmpty);
      expect(fixture.decisions, isEmpty);
    },
  );

  for (final interruption in [
    'suspension',
    'navigation',
    'disconnect',
    'reassigned run',
  ]) {
    test('Activity drops an in-flight review after $interruption', () async {
      final fixture = await _ApprovalAgency.start();
      addTearDown(fixture.close);
      final model = fixture.model;
      fixture.approvals.add(_toolRequest(id: _otherApproval, run: _otherRun));
      final entered = Completer<void>();
      final release = Completer<AuthorizationStamp>();
      fixture.authorization.nextAuthorization = () {
        entered.complete();
        return release.future;
      };
      final opening = model.openActivityRun(model.activity.first);
      await entered.future.timeout(const Duration(seconds: 5));
      expect(model.pendingApprovals, isEmpty);
      expect(model.selectedRunId, isEmpty);
      Future<void>? later;
      switch (interruption) {
        case 'suspension':
          model.suspendRunReview();
        case 'navigation':
          later = model.selectThread(_thread);
        case 'disconnect':
          model.clearConnection();
        case 'reassigned run':
          fixture.otherTarget = _thread;
      }
      release.complete(fixture.authorization.stamp());
      await opening;
      await later;
      if (interruption == 'suspension') await model.foreground();
      if (interruption == 'navigation') expect(model.threadId, _thread);
      if (interruption == 'disconnect') expect(model.roomId, isEmpty);
      expect(model.selectedRunId, isEmpty);
      expect(model.pendingApprovals, isEmpty);
      expect(model.runArtifacts, isEmpty);
      expect(fixture.commands, isEmpty);
      expect(fixture.decisions, isEmpty);
    });
  }

  test(
    'peer decisions and lost replies require another explicit review',
    () async {
      final fixture = await _ApprovalAgency.start();
      addTearDown(fixture.close);
      final model = fixture.model;
      final reviewed = model.pendingApprovals.single;
      fixture.decisionResponse = (response, row) async {
        row['state'] = 'denied';
        response.statusCode = 409;
        response.write(jsonEncode({'error': 'Approval was already decided'}));
        await response.close();
      };
      expect(await model.decideApproval(reviewed, 'approve'), isFalse);
      expect(model.error, contains('already decided'));
      expect(model.pendingApprovals, isEmpty);
      expect(fixture.decisions, hasLength(1));

      fixture.approvals.add(_toolRequest(id: _otherApproval));
      await model.refresh();
      final uncertain = model.pendingApprovals.single;
      fixture.decisionResponse = (response, _) async {
        (await response.detachSocket(writeHeaders: false)).destroy();
      };
      expect(await model.decideApproval(uncertain, 'deny'), isFalse);
      expect(model.error, contains('could not be confirmed'));
      expect(model.pendingApprovals.single, isNot(same(uncertain)));
      expect(await model.decideApproval(uncertain, 'deny'), isFalse);
      await model.foreground();
      expect(fixture.decisions, hasLength(2));
    },
  );

  test(
    'control binds the reviewed revision and never retries a conflict',
    () async {
      final fixture = await _ApprovalAgency.start();
      addTearDown(fixture.close);
      final model = fixture.model;
      fixture.controlConflict = true;
      await model.control(_run, 'resume');
      expect(fixture.controls, [
        {'action': 'resume', 'expectedControlRevision': _approval},
      ]);
      expect(model.error, contains('Run changed'));
      expect(model.connected, isTrue);
      fixture.revision = _otherApproval;
      await model.foreground();
      expect(fixture.controls, hasLength(1));
      fixture.controlConflict = false;
      await model.control(_run, 'cancel');
      expect(fixture.controls.last, {
        'action': 'cancel',
        'expectedControlRevision': _otherApproval,
      });
      fixture.revision = 'damaged';
      await model.refresh();
      await model.control(_run, 'cancel');
      expect(fixture.controls, hasLength(2));
    },
  );

  for (final transition in ['reconnected', 'changed run', 'new revision']) {
    test('delayed control stays retired after $transition', () async {
      final fixture = await _ApprovalAgency.start();
      addTearDown(fixture.close);
      final model = fixture.model;
      final entered = Completer<void>();
      final release = Completer<AuthorizationStamp>();
      fixture.authorization.nextAuthorization = () {
        entered.complete();
        return release.future;
      };
      final write = model.control(_run, 'cancel');
      await entered.future.timeout(const Duration(seconds: 5));
      if (transition == 'reconnected') {
        fixture.eventOpened = Completer<void>();
        await fixture.stream.close();
        await fixture.eventOpened.future.timeout(const Duration(seconds: 6));
      } else {
        if (transition == 'new revision') {
          fixture.revision = _otherApproval;
        } else {
          fixture.state = 'completed';
        }
        await model.refresh();
      }
      expect(model.connected, isTrue);
      release.complete(fixture.authorization.stamp());
      await write;
      expect(fixture.commands, isEmpty);
    });
  }

  for (final action in ['run', 'control', 'create']) {
    test(
      'a delayed $action cannot cross a lifecycle or discussion change',
      () async {
        final fixture = await _ApprovalAgency.start();
        addTearDown(fixture.close);
        final model = fixture.model;
        model.selectAgent(_agent);
        model.setDraft('First draft');
        final entered = Completer<void>();
        final release = Completer<AuthorizationStamp>();
        fixture.authorization.nextAuthorization = () {
          entered.complete();
          return release.future;
        };
        final write = switch (action) {
          'run' => model.submit(),
          'control' => model.control(_run, 'cancel'),
          _ => model.createThread('Another discussion'),
        };
        await entered.future.timeout(const Duration(seconds: 5));
        if (action == 'control') {
          await model.selectThread(_otherThread);
          await model.selectThread(_thread);
        } else {
          model.suspendRunReview();
        }
        release.complete(fixture.authorization.stamp());
        await write;
        expect(fixture.commands, isEmpty);
        await model.foreground();
        expect(fixture.commands, isEmpty);
        if (action == 'run') {
          expect(model.canRetryPending, isTrue);
          expect(model.pendingPrompt, 'First draft');
          model.setDraft('A later draft');
          await model.retryPending();
          expect(model.hasPendingSubmission, isFalse);
          expect(model.draft, 'A later draft');
        } else if (action == 'control') {
          await model.control(_run, 'cancel');
        } else {
          await model.createThread('Another discussion');
        }
        expect(fixture.commands, hasLength(1));
      },
    );
  }

  test(
    'suspending review while authorization is pending prevents the POST',
    () async {
      final fixture = await _ApprovalAgency.start();
      addTearDown(fixture.close);
      final model = fixture.model;
      final reviewed = model.pendingApprovals.single;
      final entered = Completer<void>();
      final release = Completer<AuthorizationStamp>();
      fixture.authorization.nextAuthorization = () {
        entered.complete();
        return release.future;
      };

      final decision = model.decideApproval(reviewed, 'deny');
      await entered.future;
      model.suspendRunReview();
      expect(model.canReviewApprovals, isFalse);
      expect(model.pendingApprovals, isEmpty);
      release.complete(fixture.authorization.stamp());
      expect(await decision, isFalse);
      expect(fixture.decisions, isEmpty);

      await model.foreground();
      expect(model.canReviewApprovals, isTrue);
      expect(model.pendingApprovals.single, isNot(same(reviewed)));
      expect(await model.decideApproval(reviewed, 'deny'), isFalse);
      expect(fixture.decisions, isEmpty);
    },
  );
}

const _agent = '60000000-0000-4000-8000-000000000000';

class _Authorization implements AgencyAuthorization {
  @override
  final AgencyPairing pairing;
  @override
  final Object authorizationContext = Object();
  Future<AuthorizationStamp> Function()? nextAuthorization;
  _Authorization(this.pairing);

  AuthorizationStamp stamp() => AuthorizationStamp({
    ...pairing.bindingHeaders,
    'authorization': 'Bearer synthetic-access',
  }, () {});

  @override
  Future<AuthorizationStamp> authorize() async {
    final next = nextAuthorization;
    nextAuthorization = null;
    return next == null ? stamp() : await next();
  }

  @override
  void reject(int status) {}
}

class _ApprovalAgency {
  final HttpServer server;
  final _Authorization authorization;
  final model = AgencyModel();
  final approvals = [_toolRequest()];
  final artifacts = <Json>[];
  final decisions = <Json>[];
  final commands = <String>[];
  final controls = <Json>[];
  String revision = _approval;
  bool controlConflict = false;
  late HttpResponse stream;
  String state = 'waiting_approval';
  String otherTarget = _otherThread;
  Completer<void> eventOpened = Completer<void>();
  late final StreamSubscription<HttpRequest> requests;
  Future<void> Function(HttpResponse, Json)? decisionResponse;

  _ApprovalAgency(this.server, this.authorization);

  static Future<_ApprovalAgency> start() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final pairing = AgencyPairing.parse(
      jsonEncode(setupFields(origin: 'http://127.0.0.1:${server.port}')),
      testLoopback: true,
    );
    final agency = _ApprovalAgency(server, _Authorization(pairing));
    agency.requests = server.listen(agency.handle);
    try {
      await agency.model.connectSecure(agency.authorization);
      await agency.model.selectRoom(_room);
      await agency.eventOpened.future.timeout(const Duration(seconds: 5));
      agency.eventOpened = Completer<void>();
      await agency.model.selectThread(_thread);
      await agency.eventOpened.future.timeout(const Duration(seconds: 5));
      agency.model.selectRun(_run);
      return agency;
    } catch (_) {
      await agency.close();
      rethrow;
    }
  }

  Future<void> handle(HttpRequest request) async {
    final response = request.response;
    if (request.headers.value('authorization') != 'Bearer synthetic-access') {
      response.statusCode = 401;
      await response.close();
      return;
    }
    if (request.uri.path == '/api/events') {
      response.bufferOutput = false;
      response.headers.contentType = ContentType('text', 'event-stream');
      response.done.catchError((Object _) {});
      try {
        response.write(': quiet connection\n\n');
        await response.flush();
        stream = response;
        if (!eventOpened.isCompleted) eventOpened.complete();
      } catch (_) {}
      return;
    }
    response.headers.contentType = ContentType.json;
    if (request.method == 'POST') {
      final body = jsonDecode(await utf8.decoder.bind(request).join()) as Json;
      if (!request.uri.path.startsWith('/api/approvals/')) {
        commands.add(request.uri.path);
        if (request.uri.path == '/api/runs/$_run/control') {
          controls.add(body);
          if (controlConflict) response.statusCode = 409;
          response.write(controlConflict ? '{"error":"Run changed"}' : '{}');
        } else if (request.uri.path == '/api/threads/$_thread/runs') {
          response.write(
            jsonEncode({
              'id': _run,
              'roomId': _room,
              'threadId': _thread,
              'mode': body['mode'],
              'requestKey': body['requestKey'],
              'participants': [
                {'agentId': _agent, 'agentVersion': 1, 'modelId': 'mock'},
              ],
              'models': [
                {'id': 'mock', 'provider': 'mock'},
              ],
              'limits': body['limits'],
            }),
          );
        } else {
          response.write('{}');
        }
        await response.close();
        return;
      }
      decisions.add(body);
      final row = approvals.singleWhere(
        (item) => item['id'] == request.uri.pathSegments.last,
      );
      final handler = decisionResponse;
      if (handler != null) return handler(response, row);
      row['state'] = body['decision'] == 'approve' ? 'executed' : 'denied';
      response.write(jsonEncode(row));
    } else {
      final scoped = request.uri.queryParameters['roomId'] == _room;
      response.write(
        jsonEncode({
          'eventCursor': 0,
          'rooms': [
            {'id': _room, 'name': 'Workspace'},
          ],
          'threads': [
            if (scoped)
              for (final id in [_thread, _otherThread])
                {'id': id, 'roomId': _room},
          ],
          'runs': [
            if (scoped) ...[
              {
                'id': _run,
                'roomId': _room,
                'threadId': _thread,
                'state': state,
                'controlRevision': revision,
                'models': [
                  {'id': 'mock', 'provider': 'mock'},
                ],
                'participants': [
                  {'modelId': 'mock'},
                ],
              },
              {
                'id': _otherRun,
                'roomId': _room,
                'threadId': otherTarget,
                'state': 'waiting_approval',
              },
            ],
          ],
          'approvals': scoped ? approvals : [],
          'artifacts': scoped ? artifacts : [],
          'mockRunPreconditions': true,
          'agents': [
            if (scoped)
              {
                'id': _agent,
                'label': 'Synthetic',
                'roomId': _room,
                'modelId': 'mock',
                'version': 1,
                'enabled': true,
              },
          ],
          'messages': [],
          'models': [
            {'id': 'mock', 'provider': 'mock', 'enabled': true},
          ],
        }),
      );
    }
    await response.close();
  }

  Future<void> close() async {
    model.dispose();
    await server.close(force: true);
    await requests.cancel();
  }
}
