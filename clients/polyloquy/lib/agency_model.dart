import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';

import 'agency_api.dart';
import 'agency_pairing.dart' show isAgencyUuid;
import 'session_authorization.dart';

String commandKey() => List.generate(
  20,
  (_) => Random.secure().nextInt(256).toRadixString(16).padLeft(2, '0'),
).join();

class _PendingSubmission {
  final String origin, roomId, threadId, agentId, agentLabel, prompt, requestKey;
  const _PendingSubmission({
    required this.origin,
    required this.roomId,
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

  bool matchesReceipt(dynamic run) {
    if (run is! Json ||
        !isAgencyUuid(run['id']) ||
        run['roomId'] != roomId ||
        run['threadId'] != threadId ||
        run['requestKey'] != requestKey ||
        run['mode'] != 'manual') {
      return false;
    }
    final participants = run['participants'];
    final limits = run['limits'];
    return participants is List &&
        participants.length == 1 &&
        participants.single is Json &&
        participants.single['agentId'] == agentId &&
        limits is Json &&
        limits['maxInvocations'] == 1 &&
        limits['maxRetries'] == 0;
  }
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
  // These are display projections for the current API instance. A thread entry
  // contains only its messages. Room summaries and the global pickers stay
  // separate so returning to a thread never restores an obsolete directory.
  static const _readingCacheBytes = 4 * 1024 * 1024;
  static const _readingCacheEntries = 24;
  final _readings = <(String, String), List<int>>{};
  bool _verifiedSelection = false;
  bool get hasDiscussionReading =>
      threadId.isNotEmpty && snapshot.containsKey('messages');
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

  Future<void> _stopReadStream() {
    _generation++;
    final events = _events;
    _events = null;
    _cancelEventRefresh();
    _reconnect?.cancel();
    return events?.cancel() ?? Future<void>.value();
  }

  void _storeReading((String, String) scope, Json data) {
    _readings.remove(scope);
    final bytes = utf8.encode(jsonEncode(data));
    if (bytes.length > _readingCacheBytes) return;
    _readings[scope] = bytes;
    var total = _readings.values.fold<int>(0, (sum, bytes) => sum + bytes.length);
    while (_readings.length > _readingCacheEntries ||
        total > _readingCacheBytes) {
      total -= _readings.remove(_readings.keys.first)!.length;
    }
  }

  Json _readProjection((String, String) scope) {
    final bytes = _readings.remove(scope);
    if (bytes == null) return {};
    _readings[scope] = bytes;
    return jsonDecode(utf8.decode(bytes)) as Json;
  }

  Json _roomReading() => {
    for (final key in ['threads', 'agents', 'runs']) key: snapshot[key],
  };

  void _rememberSelection() {
    if (!_verifiedSelection || roomId.isEmpty) return;
    _storeReading((roomId, ''), _roomReading());
    if (threadId.isNotEmpty) {
      _storeReading((roomId, threadId), {'messages': snapshot['messages']});
    }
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
    final stopped = _stopReadStream();
    final generation = _generation;
    connected = false;
    _changed();
    await stopped;
    if (generation == _generation) await refresh();
  }

  Future<void> connect(String origin) async {
    final next = AgencyApi(origin);
    if (_api?.namespace == next.namespace) {
      next.close();
      await foreground();
      return;
    }
    final stopped = _stopReadStream();
    final generation = _generation;
    _api?.close();
    _api = next;
    _readings.clear();
    _verifiedSelection = false;
    _failures = 0;
    roomId = '';
    threadId = '';
    snapshot = {};
    error = '';
    notice = '';
    connected = false;
    _changed();
    // Cached intents are bounded and origin-scoped; another connection cannot retry them.
    await stopped;
    if (generation == _generation) await refresh();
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
    _readings.clear();
    _verifiedSelection = false;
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
    if (!list('rooms').any((room) => room['id'] == id)) return;
    if (id == roomId) return refresh();
    await _selectScope(id, '');
  }

  Future<void> selectThread(String id) async {
    if (!list('threads').any((thread) => thread['id'] == id)) return;
    if (id == threadId) return refresh();
    await _selectScope(roomId, id);
  }

  Future<void> _selectScope(String room, String thread) async {
    final stopped = _stopReadStream();
    final generation = _generation;
    _rememberSelection();
    final details = room == roomId
        ? _roomReading()
        : _readProjection((room, ''));
    snapshot = {
      'rooms': snapshot['rooms'],
      'models': snapshot['models'],
      ...details,
      if (thread.isNotEmpty) ..._readProjection((room, thread)),
    };
    roomId = room;
    threadId = thread;
    connected = false;
    _verifiedSelection = false;
    error = '';
    notice = '';
    _changed();
    await stopped;
    if (generation == _generation) await refresh();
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
      final rooms = (next['rooms'] as List).map((room) => room['id']).toSet();
      final threads = (next['threads'] as List)
          .map((thread) => thread['id'])
          .toSet();
      if (roomId.isNotEmpty && !rooms.contains(roomId) ||
          threadId.isNotEmpty && !threads.contains(threadId)) {
        throw const AgencyException(
          'The selected workspace or discussion is unavailable.',
          404,
        );
      }
      _readings.removeWhere((scope, _) {
        final (room, thread) = scope;
        return !rooms.contains(room) ||
            room == roomId && thread.isNotEmpty && !threads.contains(thread);
      });
      snapshot = next;
      _verifiedSelection = true;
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
      final denied = cause is AgencyException &&
          const {401, 403, 404, 409}.contains(cause.status);
      // A late denial on this API can retire an earlier cached scope even
      // after navigation. A reply from a retired API never touches its successor.
      if (!_disposed &&
          identical(api, _api) &&
          (generation == _generation || denied)) {
        connected = false;
        error = '$cause';
        if (denied) {
          // Access or scope changed. Drop prior readings before any further
          // navigation, then obtain a fresh directory through the same API.
          final wasScoped = roomId.isNotEmpty;
          unawaited(_stopReadStream());
          _readings.clear();
          _verifiedSelection = false;
          roomId = '';
          threadId = '';
          snapshot = {};
          if (wasScoped) _reloadAgain = true;
        }
        if (!_reloadAgain) _scheduleReconnect();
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
      roomId: roomId,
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
      final receipt = await api.request(
        '/api/threads/${command.threadId}/runs',
        method: 'POST',
        body: command.body,
      );
      if (!command.matchesReceipt(receipt)) {
        throw const AgencyException(
          'Could not confirm this run. Retry the original request to check its admission.',
        );
      }
      if (!identical(_pending[scope], command)) return;
      _pending.remove(scope);
      final sameDraft =
          _drafts[scope] == command.prompt &&
          (_selectedAgents[scope] ?? command.agentId) == command.agentId;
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
