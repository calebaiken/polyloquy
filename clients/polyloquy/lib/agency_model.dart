import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';

import 'agency_api.dart';
import 'session_authorization.dart';

String commandKey() => List.generate(
  20,
  (_) => Random.secure().nextInt(256).toRadixString(16).padLeft(2, '0'),
).join();

class _PendingSubmission {
  final String origin, threadId, agentId, agentLabel, prompt, requestKey;
  const _PendingSubmission({
    required this.origin,
    required this.threadId,
    required this.agentId,
    required this.agentLabel,
    required this.prompt,
    required this.requestKey,
  });
  Json get body => {
    'prompt': prompt,
    'mode': 'manual',
    'participants': [
      {'agentId': agentId},
    ],
    'limits': {'maxInvocations': 1, 'maxRetries': 0},
    'requestKey': requestKey,
  };
}

class AgencyModel extends ChangeNotifier {
  AgencyApi? _api;
  AgencyApi? get agencyApi => _api;
  int _snapshotRevision = 0;
  /// Advances after each authoritative read, including unchanged snapshots.
  int get snapshotRevision => _snapshotRevision;
  Json snapshot = {};
  String roomId = '', threadId = '', error = '', notice = '';
  bool busy = false, connected = false, refreshing = false;
  int _generation = 0, _failures = 0;
  bool _disposed = false, _reloadAgain = false;
  StreamSubscription<int>? _events;
  Timer? _reconnect, _debounce;
  final Map<String, String> _drafts = {};
  final Map<String, String> _selectedAgents = {};
  final Map<String, _PendingSubmission> _pending = {};
  String get draftScope => jsonEncode([_api?.namespace, roomId, threadId]);
  String get draft => _drafts[draftScope] ?? '';
  String get agentId =>
      _selectedAgents[draftScope] ?? _pending[draftScope]?.agentId ?? '';
  bool get hasPendingSubmission => _pending.containsKey(draftScope);
  String get pendingAgentLabel => _pending[draftScope]?.agentLabel ?? '';
  String get pendingPrompt => _pending[draftScope]?.prompt ?? '';
  bool get canRetryPending => connected && !busy && hasPendingSubmission;
  bool get pendingLimitReached =>
      _pending.length >= 20 && !hasPendingSubmission;
  List<Json> list(String key) => rows(snapshot, key);
  Json? get selectedAgent =>
      list('agents').where((agent) => agent['id'] == agentId).firstOrNull;
  bool get canSubmit =>
      connected &&
      !busy &&
      !hasPendingSubmission &&
      !pendingLimitReached &&
      threadId.isNotEmpty &&
      selectedAgent?['enabled'] == true &&
      list('models').any(
        (model) =>
            model['id'] == selectedAgent?['modelId'] &&
            model['provider'] == 'mock',
      ) &&
      draft.trim().isNotEmpty;

  void _changed() {
    if (!_disposed) notifyListeners();
  }

  void _cancelEventRefresh() {
    _debounce?.cancel();
    _debounce = null;
  }

  void setDraft(String value) {
    final text = value.length > 24000 ? value.substring(0, 24000) : value;
    _drafts[draftScope] = text;
    while (_drafts.length > 20) {
      final first = _drafts.keys.first;
      _drafts.remove(first);
    }
    _changed();
  }

  void selectAgent(String id) {
    _selectedAgents[draftScope] = id;
    while (_selectedAgents.length > 20) {
      _selectedAgents.remove(_selectedAgents.keys.first);
    }
    _changed();
  }

  Future<void> foreground() async {
    await _events?.cancel();
    _events = null;
    _generation++;
    _cancelEventRefresh();
    _reconnect?.cancel();
    await refresh();
  }

  Future<void> connect(String origin) async {
    final next = AgencyApi(origin);
    if (_api?.namespace == next.namespace) {
      next.close();
      await foreground();
      return;
    }
    await _events?.cancel();
    _events = null;
    _reconnect?.cancel();
    _cancelEventRefresh();
    _api?.close();
    _api = next;
    _generation++;
    _failures = 0;
    roomId = '';
    threadId = '';
    snapshot = {};
    error = '';
    notice = '';
    connected = false;
    // Cached intents are bounded and origin-scoped; another connection cannot retry them.
    await refresh();
  }

  /// Security transitions clear every memory projection and uncertain intent.
  /// They never send a cached approval, draft or authority change.
  void clearConnection({String message = ''}) {
    _generation++;
    unawaited(_events?.cancel());
    _events = null;
    _reconnect?.cancel();
    _cancelEventRefresh();
    _api?.close();
    _api = null;
    _reloadAgain = false;
    _failures = 0;
    connected = false;
    roomId = '';
    threadId = '';
    snapshot = {};
    _drafts.clear();
    _pending.clear();
    _selectedAgents.clear();
    notice = message;
    error = '';
    _changed();
  }

  Future<void> connectSecure(AgencyAuthorization authorization) async {
    final next = AgencyApi.secure(authorization);
    clearConnection();
    _api = next;
    await refresh();
  }

  Future<void> selectRoom(String id) async {
    await _events?.cancel();
    _events = null;
    _generation++;
    _cancelEventRefresh();
    _reconnect?.cancel();
    roomId = id;
    threadId = '';
    snapshot = {'rooms': list('rooms'), 'models': list('models')};
    _changed();
    await refresh();
  }

  Future<void> selectThread(String id) async {
    await _events?.cancel();
    _events = null;
    _generation++;
    _cancelEventRefresh();
    _reconnect?.cancel();
    threadId = id;
    snapshot = {...snapshot, 'messages': []};
    _changed();
    await refresh();
  }

  Future<void> refresh() async {
    final api = _api;
    if (api == null || _disposed) return;
    if (refreshing) {
      _reloadAgain = true;
      return;
    }
    final generation = _generation;
    refreshing = true;
    _changed();
    try {
      final next = await api.snapshot(roomId: roomId, threadId: threadId);
      if (_disposed || generation != _generation) return;
      snapshot = next;
      _snapshotRevision++;
      connected = true;
      error = '';
      _failures = 0;
      if (agentId.isNotEmpty &&
          !list('agents').any((agent) => agent['id'] == agentId)) {
        _selectedAgents.remove(draftScope);
      }
      if (roomId.isNotEmpty && _events == null) {
        _subscribe(api, generation, next['eventCursor'] as int);
      }
    } catch (cause) {
      if (!_disposed && generation == _generation) {
        connected = false;
        error = '$cause';
        _scheduleReconnect();
      }
    } finally {
      refreshing = false;
      _changed();
      if (_reloadAgain && !_disposed) {
        _reloadAgain = false;
        unawaited(refresh());
      }
    }
  }

  void _subscribe(AgencyApi api, int generation, int cursor) {
    _events = api
        .events(roomId, cursor)
        .listen(
          (_) {
            if (_disposed || generation != _generation || _debounce != null) {
              return;
            }
            _debounce = Timer(const Duration(milliseconds: 100), () {
              _debounce = null;
              unawaited(refresh());
            });
          },
          onError: (Object cause) {
            _streamLost(generation);
          },
          onDone: () {
            _streamLost(generation);
          },
          cancelOnError: true,
        );
  }

  void _streamLost(int generation) {
    if (_disposed || generation != _generation) return;
    _events = null;
    connected = false;
    error = 'Live connection lost. Cached reading and drafts are retained.';
    _changed();
    _scheduleReconnect();
  }

  void _scheduleReconnect() {
    if (_disposed || _reconnect?.isActive == true) return;
    final seconds = min(30, 1 << min(_failures++, 5));
    _reconnect = Timer(
      Duration(milliseconds: seconds * 1000 + Random().nextInt(500)),
      () {
        unawaited(refresh());
      },
    );
  }

  Future<void> action(
    Future<void> Function(AgencyApi api) work,
    String success,
  ) async {
    final api = _api;
    if (api == null || busy || !connected) return;
    final generation = _generation;
    busy = true;
    error = '';
    notice = '';
    _changed();
    try {
      await work(api);
      if (generation == _generation && !_disposed) {
        notice = success;
        await refresh();
      }
    } catch (cause) {
      if (generation == _generation && !_disposed) error = '$cause';
    } finally {
      busy = false;
      _changed();
    }
  }

  Future<void> createRoom(String name) => action((api) async {
    await api.request('/api/rooms', method: 'POST', body: {'name': name});
  }, 'Workspace created.');
  Future<void> createThread(String title) => action((api) async {
    await api.request(
      '/api/rooms/$roomId/threads',
      method: 'POST',
      body: {'title': title},
    );
  }, 'Discussion created.');
  Future<void> createAgent(String label) => action((api) async {
    await api.request(
      '/api/rooms/$roomId/agents',
      method: 'POST',
      body: {
        'modelId': 'mock-alpha',
        'label': label,
        'role': 'Research collaborator',
      },
    );
  }, 'Persistent mock agent created.');
  Future<void> submit() async {
    if (!canSubmit) return;
    final scope = draftScope;
    final command = _PendingSubmission(
      origin: _api!.namespace,
      threadId: threadId,
      agentId: agentId,
      agentLabel: selectedAgent?['label'] as String? ?? agentId,
      prompt: draft,
      requestKey: commandKey(),
    );
    _pending[scope] = command;
    await _sendPending(scope, command);
  }

  Future<void> retryPending() async {
    if (!canRetryPending) return;
    await _sendPending(draftScope, _pending[draftScope]!);
  }

  Future<void> _sendPending(String scope, _PendingSubmission command) async {
    await action((api) async {
      if (api.namespace != command.origin) {
        throw const AgencyException(
          'Return to the original connection to retry this request.',
        );
      }
      await api.request(
        '/api/threads/${command.threadId}/runs',
        method: 'POST',
        body: command.body,
      );
      final sameDraft =
          _drafts[scope] == command.prompt &&
          (_selectedAgents[scope] ?? command.agentId) == command.agentId;
      if (identical(_pending[scope], command)) _pending.remove(scope);
      if (sameDraft) _drafts[scope] = '';
    }, 'Run admitted. Work continues on the server when this app closes.');
  }

  bool canControl(Json run) {
    final frozenModels = run['models'];
    final participants = run['participants'];
    return connected &&
        !busy &&
        run['roomId'] == roomId &&
        frozenModels is List &&
        frozenModels.isNotEmpty &&
        frozenModels.every(
          (item) =>
              item is Map && item['id'] is String && item['provider'] == 'mock',
        ) &&
        participants is List &&
        participants.isNotEmpty &&
        participants.every(
          (item) =>
              item is Map &&
              item['modelId'] is String &&
              frozenModels.any((model) => model['id'] == item['modelId']),
        );
  }

  Future<void> control(String runId, String actionName) async {
    final run = list('runs').where((item) => item['id'] == runId).firstOrNull;
    if (run == null ||
        !canControl(run) ||
        !['pause', 'resume', 'cancel'].contains(actionName)) {
      error = 'Development controls are available for verified mock runs only.';
      _changed();
      return;
    }
    await action((api) async {
      await api.request(
        '/api/runs/$runId/control',
        method: 'POST',
        body: {'action': actionName},
      );
    }, 'Run $actionName requested.');
  }

  @override
  void dispose() {
    _disposed = true;
    _generation++;
    _events?.cancel();
    _reconnect?.cancel();
    _cancelEventRefresh();
    _api?.close();
    super.dispose();
  }
}
