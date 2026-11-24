import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart' show sha256;
import 'package:flutter/foundation.dart';

import 'agency_api.dart';
import 'agency_pairing.dart' show isAgencyUuid;
import 'offline_discussions.dart';
import 'session_authorization.dart';

String commandKey() => List.generate(
  20,
  (_) => Random.secure().nextInt(256).toRadixString(16).padLeft(2, '0'),
).join();

class _PendingSubmission {
  final String origin,
      roomId,
      threadId,
      agentId,
      agentLabel,
      prompt,
      requestKey;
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

class _ApprovalReviewChanged extends AgencyException {
  const _ApprovalReviewChanged()
    : super('This approval changed or is unavailable. Review it again.');
}

Json? _frozenApproval(Json row) {
  final tool = row['tool'], args = row['args'], digest = row['digest'];
  final expectedKeys = switch (tool) {
    'workspace.read_file' => const ['path'],
    'workspace.write_file' => const ['path', 'content'],
    'artifact.create' => const ['name', 'content'],
    _ => null,
  };
  if (expectedKeys == null ||
      args is! Json ||
      args.length != expectedKeys.length ||
      !isApprovalDigest(digest) ||
      !isAgencyUuid(row['id']) ||
      !isAgencyUuid(row['roomId']) ||
      !isAgencyUuid(row['runId']) ||
      (row.containsKey('jobId') && !isAgencyUuid(row['jobId'])) ||
      !_isTimestamp(row['createdAt'])) {
    return null;
  }
  final exactArgs = <String, dynamic>{};
  for (final key in expectedKeys) {
    final value = args[key];
    final limit = switch (key) {
      'path' => 240,
      'name' => 120,
      _ => 100000,
    };
    if (value is! String ||
        value.length > limit ||
        key != 'content' && value.isEmpty) {
      return null;
    }
    exactArgs[key] = value;
  }
  // The broker hashes JSON.stringify with its strict schema's argument order.
  final encoded = jsonEncode({'tool': tool, 'args': exactArgs});
  if (sha256.convert(utf8.encode(encoded)).toString() != digest) return null;
  return Map.unmodifiable({
    'id': row['id'],
    'roomId': row['roomId'],
    'runId': row['runId'],
    if (row.containsKey('jobId')) 'jobId': row['jobId'],
    'tool': tool,
    'args': Map<String, dynamic>.unmodifiable(exactArgs),
    'digest': digest,
    'state': row['state'],
    'createdAt': row['createdAt'],
  });
}

bool _isTimestamp(Object? value) =>
    value is String && DateTime.tryParse(value) != null;

bool _sameApproval(Json first, Json second) => const [
  'id',
  'roomId',
  'runId',
  'jobId',
  'tool',
  'digest',
  'createdAt',
].every((key) => first[key] == second[key]);

enum AgentProfileSave { saved, stale, unavailable, failed }

enum ObjectiveSave { saved, stale, unavailable, failed }

enum ProjectSave { saved, stale, unavailable, failed }

enum MonitorSave { saved, stale, unavailable, failed }

const projectBindingKinds = <String>['local_git', 'github'];

const monitorStates = <String>['active', 'paused', 'disabled'];

const objectiveStatuses = <String>[
  'open',
  'in_progress',
  'blocked',
  'completed',
  'cancelled',
];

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
  int _runReviewEpoch = 0;
  Json? _runReviewSnapshot;
  String _selectedRunId = '';
  bool _runAcceptsApprovals = false, _interactiveSuspended = false;
  List<Json> _pendingApprovals = const [], _runArtifacts = const [];
  String get selectedRunId => _selectedRunId;
  List<Json> get pendingApprovals => connected ? _pendingApprovals : const [];
  List<Json> get runArtifacts => connected ? _runArtifacts : const [];
  bool get canReviewApprovals =>
      connected && !busy && !refreshing && _runAcceptsApprovals;
  StreamSubscription<int>? _events;
  Timer? _reconnect, _debounce;
  // These are display projections for the current API instance. A thread entry
  // contains only its messages. Room summaries and the global pickers stay
  // separate so returning to a thread never restores an obsolete directory.
  static const _readingCacheBytes = 4 * 1024 * 1024;
  static const _readingCacheEntries = 24;
  final _readings = <(String, String), List<int>>{};
  DiscussionCache? _discussionCache;
  final _savedDiscussions = <(String, String), OfflineDiscussion>{};
  Future<void> _discussionCacheTail = Future.value();
  Future<void>? _queuedDiscussionSave;
  bool _loadingDiscussions = false;
  String? _discussionCacheWarning;
  String? get discussionCacheWarning => _discussionCacheWarning;
  Future<void> waitForDiscussionCache() => _discussionCacheTail;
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
    _invalidateRunReview();
    final events = _events;
    _events = null;
    _cancelEventRefresh();
    _reconnect?.cancel();
    return events?.cancel() ?? Future<void>.value();
  }

  void _invalidateRunReview() {
    _runReviewEpoch++;
    _runReviewSnapshot = null;
    _runAcceptsApprovals = false;
    _pendingApprovals = const [];
    _runArtifacts = const [];
  }

  Json? _findRun(Json data, String id) {
    if (!isAgencyUuid(id) || !isAgencyUuid(roomId) || !isAgencyUuid(threadId)) {
      return null;
    }
    final matches = rows(data, 'runs').where((run) => run['id'] == id);
    final run = matches.firstOrNull;
    if (run == null ||
        matches.skip(1).isNotEmpty ||
        run['roomId'] != roomId ||
        run['threadId'] != threadId) {
      return null;
    }
    return run;
  }

  Iterable<Json> _selectedRunRows(Json data, String collection) {
    final records = rows(data, collection);
    final counts = <Object?, int>{};
    for (final record in records) {
      final id = record['id'];
      counts[id] = (counts[id] ?? 0) + 1;
    }
    return records.where(
      (record) =>
          counts[record['id']] == 1 &&
          record['roomId'] == roomId &&
          record['runId'] == _selectedRunId,
    );
  }

  void _projectSelectedRun({bool keepReview = true}) {
    final previous = keepReview ? _pendingApprovals : const <Json>[];
    final previousArtifacts = keepReview ? _runArtifacts : const <Json>[];
    _pendingApprovals = const [];
    _runArtifacts = const [];
    _runAcceptsApprovals = false;
    final data = _runReviewSnapshot;
    if (data == null || _selectedRunId.isEmpty) return;
    final run = _findRun(data, _selectedRunId);
    if (run == null) {
      _selectedRunId = '';
      return;
    }
    _runAcceptsApprovals = const {
      'queued',
      'running',
      'paused',
      'waiting_approval',
    }.contains(run['state']);
    if (_runAcceptsApprovals) {
      final approvals = <Json>[];
      final previousById = {for (final item in previous) item['id']: item};
      for (final row in _selectedRunRows(data, 'approvals')) {
        if (row['state'] != 'pending') continue;
        final approval = _frozenApproval(row);
        if (approval == null) continue;
        final prior = previousById[approval['id']];
        approvals.add(
          prior != null && _sameApproval(prior, approval) ? prior : approval,
        );
      }
      _pendingApprovals = List.unmodifiable(approvals);
    }
    final artifacts = <Json>[];
    final previousById = {
      for (final item in previousArtifacts) item['id']: item,
    };
    for (final row in _selectedRunRows(data, 'artifacts')) {
      final name = row['name'], content = row['content'];
      if (isAgencyUuid(row['id']) &&
          name is String &&
          name.isNotEmpty &&
          // A completed job adds its phase and round to a participant label.
          name.length <= 160 &&
          content is String &&
          // Permit the server's full 256,000-byte provider output. Tool
          // artifacts have a separate, smaller character cap.
          content.length <= 256000 &&
          _isTimestamp(row['createdAt'])) {
        final artifact = <String, dynamic>{
          'id': row['id'],
          'roomId': row['roomId'],
          'runId': row['runId'],
          'name': name,
          'content': content,
          'createdAt': row['createdAt'],
        };
        final prior = previousById[artifact['id']];
        artifacts.add(
          prior != null && mapEquals(prior, artifact)
              ? prior
              : Map.unmodifiable(artifact),
        );
      }
    }
    _runArtifacts = List.unmodifiable(artifacts);
  }

  void selectRun(String id) {
    if (id == _selectedRunId ||
        (id.isNotEmpty && _findRun(snapshot, id) == null)) {
      return;
    }
    _selectedRunId = id;
    _projectSelectedRun(keepReview: false);
    _changed();
  }

  void suspendRunReview() {
    _interactiveSuspended = true;
    _invalidateRunReview();
    _changed();
  }

  void _storeReading((String, String) scope, Json data) {
    _readings.remove(scope);
    final bytes = utf8.encode(jsonEncode(data));
    if (bytes.length > _readingCacheBytes) return;
    _readings[scope] = bytes;
    var total = _readings.values.fold<int>(
      0,
      (sum, bytes) => sum + bytes.length,
    );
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
    for (final key in [
      'objectives',
      'projectBindings',
      'projectEvidence',
      'projectMonitors',
      'monitorProposals',
    ])
      if (snapshot.containsKey(key)) key: snapshot[key],
  };

  void _rememberSelection() {
    if (!_verifiedSelection || roomId.isEmpty) return;
    _storeReading((roomId, ''), _roomReading());
    if (threadId.isNotEmpty) {
      _storeReading((roomId, threadId), {'messages': snapshot['messages']});
    }
  }

  Future<T> _cacheWork<T>(Future<T> Function() work) {
    final result = _discussionCacheTail.then((_) => work());
    _discussionCacheTail = result.then<void>((_) {}, onError: (Object _) {});
    return result;
  }

  bool _ownsCache(AgencyApi api, DiscussionCache cache) =>
      identical(_api, api) && identical(_discussionCache, cache);

  void _cacheWarning(AgencyApi api, DiscussionCache cache, String? warning) {
    if (_ownsCache(api, cache) && _discussionCacheWarning != warning) {
      _discussionCacheWarning = warning;
      _changed();
    }
  }

  void _detachDiscussionCache() {
    _discussionCache = null;
    _queuedDiscussionSave = null;
    _loadingDiscussions = false;
    _discussionCacheWarning = null;
    _savedDiscussions.clear();
  }

  Future<void> _writeDiscussions(AgencyApi api, DiscussionCache cache) async {
    if (!_ownsCache(api, cache)) return;
    // Capture at execution time so a queued write uses current suppression.
    final entries = _savedDiscussions.values.toList().reversed.toList();
    try {
      await cache.write(entries);
      _cacheWarning(api, cache, null);
    } catch (_) {
      _cacheWarning(api, cache, 'Saved discussions could not be updated.');
      rethrow;
    }
  }

  Future<void> _saveDiscussions() {
    final api = _api, cache = _discussionCache;
    if (api == null || cache == null) return Future.value();
    final queued = _queuedDiscussionSave;
    if (queued != null) return queued;
    late final Future<void> save;
    save = _cacheWork(() async {
      if (identical(_queuedDiscussionSave, save)) _queuedDiscussionSave = null;
      await _writeDiscussions(api, cache);
    });
    _queuedDiscussionSave = save;
    return save;
  }

  void _saveDiscussionsInBackground() {
    unawaited(_saveDiscussions().catchError((Object _) {}));
  }

  Future<void> _clearDiscussionStorage(
    AgencyApi api,
    DiscussionCache cache,
  ) async {
    if (!_ownsCache(api, cache)) return;
    try {
      await cache.clear();
      _cacheWarning(api, cache, null);
    } catch (_) {
      _cacheWarning(api, cache, 'Saved discussions could not be cleared.');
      rethrow;
    }
  }

  Future<void> _discardSavedDiscussions(AgencyApi api, DiscussionCache cache) {
    _savedDiscussions.clear();
    _queuedDiscussionSave = null;
    return _cacheWork(() => _clearDiscussionStorage(api, cache));
  }

  Future<void> _commitDiscussionPrune(AgencyApi api, DiscussionCache cache) {
    _queuedDiscussionSave = null;
    // Keep rewrite and fallback in a single queue operation so ordinary
    // teardown cannot release the native lease between the two steps.
    return _cacheWork(() async {
      try {
        await _writeDiscussions(api, cache);
      } catch (_) {
        if (!_ownsCache(api, cache)) return;
        _savedDiscussions.clear();
        await _clearDiscussionStorage(api, cache);
      }
    });
  }

  static String _shorten(String value, int limit) {
    if (value.length <= limit) return value;
    final last = value.codeUnitAt(limit - 1);
    return value.substring(
      0,
      last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit,
    );
  }

  OfflineMessage? _offlineMessage(Json message) {
    final origin = message['origin'], kind = message['kind'];
    final status = message['status'], content = message['content'];
    if (origin is! String ||
        kind is! String ||
        status is! String ||
        content is! String) {
      return null;
    }
    const metadata = EncryptedDiscussionCache.maxMessageMetadataLength;
    return OfflineMessage(
      origin: _shorten(origin, metadata),
      kind: _shorten(kind, metadata),
      status: _shorten(status, metadata),
      content: _shorten(content, EncryptedDiscussionCache.maxMessageLength),
    );
  }

  void _setSavedDraft((String, String) scope, String text) {
    if (_disposed) return;
    final entry = _savedDiscussions[scope];
    if (entry == null || entry.draft == text) return;
    _savedDiscussions[scope] = entry.withDraft(text);
    _saveDiscussionsInBackground();
  }

  void _rememberVerifiedDiscussion(Json next) {
    if (!isAgencyUuid(roomId) || !isAgencyUuid(threadId)) return;
    final room = rows(next, 'rooms').where((row) => row['id'] == roomId).first;
    final thread = rows(
      next,
      'threads',
    ).where((row) => row['id'] == threadId).first;
    final roomName = room['name'], threadTitle = thread['title'];
    if (roomName is! String || threadTitle is! String) return;
    final scope = (roomId, threadId);
    final cached = _savedDiscussions.remove(scope);
    if (cached != null && cached.draft.isNotEmpty) {
      // The authenticated snapshot already confirmed the exact selected scope.
      if (!_drafts.containsKey(draftScope)) _storeDraft(cached.draft);
    }
    const titleLimit = EncryptedDiscussionCache.maxTitleLength;
    final messages = rows(next, 'messages').reversed
        .take(EncryptedDiscussionCache.maxMessages)
        .map(_offlineMessage)
        .whereType<OfflineMessage>()
        .toList();
    _savedDiscussions[scope] = OfflineDiscussion(
      roomId: roomId,
      threadId: threadId,
      roomName: _shorten(roomName, titleLimit),
      threadTitle: _shorten(threadTitle, titleLimit),
      capturedAt: DateTime.now().toUtc(),
      messages: List.unmodifiable(messages.reversed),
      draft: _unsentDraft(draftScope),
    );
    if (_savedDiscussions.length > EncryptedDiscussionCache.maxDiscussions) {
      _savedDiscussions.remove(_savedDiscussions.keys.first);
    }
    _saveDiscussionsInBackground();
  }

  void _storeDraft(String text) {
    _drafts[draftScope] = text;
    while (_drafts.length > 20) {
      final first = _drafts.keys.first;
      _drafts.remove(first);
    }
  }

  String _unsentDraft(String scope) {
    final text = _drafts[scope] ?? '';
    // The request key stays in memory, so its submitted text must not reopen
    // as a new draft. Different text is still an unsent edit.
    return _pending[scope]?.prompt == text ? '' : text;
  }

  void setDraft(String value) {
    final text = _shorten(value, EncryptedDiscussionCache.maxDraftLength);
    _storeDraft(text);
    _setSavedDraft((roomId, threadId), _unsentDraft(draftScope));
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
    _interactiveSuspended = false;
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
    _detachDiscussionCache();
    _readings.clear();
    _verifiedSelection = false;
    _failures = 0;
    roomId = '';
    threadId = '';
    _selectedRunId = '';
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
    _invalidateRunReview();
    unawaited(_events?.cancel());
    _events = null;
    _reconnect?.cancel();
    _cancelEventRefresh();
    _api?.close();
    _api = null;
    _detachDiscussionCache();
    _reloadAgain = false;
    _failures = 0;
    connected = false;
    roomId = '';
    threadId = '';
    _selectedRunId = '';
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

  Future<void> connectSecure(
    AgencyAuthorization authorization, {
    DiscussionCache? cache,
  }) async {
    final next = AgencyApi.secure(authorization);
    clearConnection();
    _api = next;
    _discussionCache = cache;
    if (cache != null) {
      _loadingDiscussions = true;
      try {
        final cached = await _cacheWork(() async {
          if (!_ownsCache(next, cache) || _disposed) {
            return <OfflineDiscussion>[];
          }
          return cache.read();
        });
        if (!_ownsCache(next, cache) || _disposed) return;
        final recent = cached
            .take(EncryptedDiscussionCache.maxDiscussions)
            .toList()
            .reversed;
        for (final entry in recent) {
          final scope = (entry.roomId, entry.threadId);
          _savedDiscussions[scope] = entry;
        }
      } catch (_) {
        _cacheWarning(next, cache, 'Saved discussions could not be opened.');
      } finally {
        if (_ownsCache(next, cache)) _loadingDiscussions = false;
      }
    }
    if (!identical(_api, next) || _disposed) return;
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
    _selectedRunId = '';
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
    if (api == null || _disposed || _loadingDiscussions) return;
    if (refreshing) {
      _reloadAgain = true;
      return;
    }
    final generation = _generation;
    final reviewEpoch = _runReviewEpoch;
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
      final cache = _discussionCache;
      if (cache != null) {
        final priorLength = _savedDiscussions.length;
        _savedDiscussions.removeWhere((scope, _) {
          final (room, thread) = scope;
          return !rooms.contains(room) ||
              room == roomId && !threads.contains(thread);
        });
        if (priorLength != _savedDiscussions.length) {
          // A successful directory read can also retire saved access. Commit
          // the pruning before publishing the new snapshot or enabling writes.
          final retirement = _commitDiscussionPrune(api, cache);
          connected = false;
          _changed();
          try {
            await retirement;
          } catch (_) {
            // The session cache adapter stops local authority if retirement
            // fails. Never publish a snapshot after an unresolved purge.
            return;
          }
          if (_disposed ||
              generation != _generation ||
              !_ownsCache(api, cache)) {
            return;
          }
        }
        _rememberVerifiedDiscussion(next);
      }
      snapshot = Map.of(next)
        ..remove('approvals')
        ..remove('artifacts');
      if (!_interactiveSuspended &&
          reviewEpoch == _runReviewEpoch &&
          threadId.isNotEmpty) {
        _runReviewSnapshot = next;
        _projectSelectedRun();
      }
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
      final status = cause is AgencyException ? cause.status : null;
      final denied = const {401, 403, 404, 409}.contains(status);
      // A late denial on this API can retire an earlier cached scope even
      // after navigation. A reply from a retired API never touches its successor.
      if (!_disposed &&
          identical(api, _api) &&
          (generation == _generation || denied)) {
        _invalidateRunReview();
        connected = false;
        error = '$cause';
        if (status == 406) _reloadAgain = false;
        if (denied || status == 406) unawaited(_stopReadStream());
        if (denied) {
          // Access or scope changed. Drop prior readings before any further
          // navigation, then obtain a fresh directory through the same API.
          final wasScoped = roomId.isNotEmpty;
          _readings.clear();
          final cache = _discussionCache;
          if (cache != null) {
            unawaited(
              _discardSavedDiscussions(api, cache).catchError((Object _) {}),
            );
          }
          _verifiedSelection = false;
          roomId = '';
          threadId = '';
          _selectedRunId = '';
          snapshot = {};
          if (wasScoped) _reloadAgain = true;
        }
        if (!_reloadAgain && status != 406) _scheduleReconnect();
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
            _streamLost(generation, cause);
          },
          onDone: () {
            _streamLost(generation);
          },
          cancelOnError: true,
        );
  }

  void _streamLost(int generation, [Object? cause]) {
    if (_disposed || generation != _generation) return;
    _events = null;
    _invalidateRunReview();
    connected = false;
    if (cause is AgencyException && cause.status == 406) {
      error = cause.message;
      _reloadAgain = false;
      // Discard any snapshot request that began before the stream rejection.
      unawaited(_stopReadStream());
    } else {
      error = 'Live connection lost. Cached reading and drafts are retained.';
      _scheduleReconnect();
    }
    _changed();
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

  bool _agentProfileScope(AgencyApi binding, String room) =>
      !_disposed &&
      !_interactiveSuspended &&
      identical(_api, binding) &&
      room == roomId;

  Json? _editableAgent(String room, String agentId) {
    if (!isAgencyUuid(room) || !isAgencyUuid(agentId)) return null;
    final agent = list('agents')
        .where((agent) => agent['id'] == agentId)
        .singleOrNull;
    final version = agent?['version'];
    if (agent == null ||
        agent['roomId'] != room ||
        version is! int ||
        version < 1 ||
        agent['label'] is! String ||
        agent['role'] is! String ||
        (agent['responsibilities'] != null &&
            agent['responsibilities'] is! String) ||
        (agent['context'] != null && agent['context'] is! String) ||
        agent['enabled'] is! bool ||
        agent['modelId'] is! String) {
      return null;
    }
    final model = list('models')
        .where((model) => model['id'] == agent['modelId'])
        .singleOrNull;
    return model?['provider'] == 'mock' ? agent : null;
  }

  bool canEditAgent(AgencyApi binding, String room, String agentId) =>
      _agentProfileScope(binding, room) &&
      connected &&
      !busy &&
      _editableAgent(room, agentId) != null;

  Future<AgentProfileSave> saveAgentProfile({
    required AgencyApi binding,
    required String room,
    required String agentId,
    required int expectedVersion,
    required String label,
    required String role,
    required String responsibilities,
    required String context,
    required bool enabled,
  }) async {
    if (!canEditAgent(binding, room, agentId)) {
      return AgentProfileSave.unavailable;
    }
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) && generation == _generation;

    final current = _editableAgent(room, agentId)!;
    if (current['version'] != expectedVersion) {
      await refresh();
      return inScope() ? AgentProfileSave.stale : AgentProfileSave.unavailable;
    }

    final name = label.trim(), agentRole = role.trim();
    if (name.isEmpty ||
        name.length > 80 ||
        agentRole.isEmpty ||
        agentRole.length > 160 ||
        responsibilities.length > 2000 ||
        context.length > 8000) {
      return AgentProfileSave.failed;
    }
    final changes = {
      'label': name,
      'role': agentRole,
      'responsibilities': responsibilities,
      'context': context,
      'enabled': enabled,
    };
    final modelId = current['modelId'];
    const conflictMessage =
        'Agent profile changed. Refresh before saving again.';
    busy = true;
    _changed();
    try {
      var outcome = AgentProfileSave.failed;
      try {
        final receipt = await binding.updateAgentProfile(
          room,
          agentId,
          {'expectedVersion': expectedVersion, ...changes},
          assertRequestCurrent: () {
            if (!inScope() || !connected) {
              throw const AgencyException('Agent profile is unavailable.');
            }
            if (_editableAgent(room, agentId)?['version'] != expectedVersion) {
              throw const AgencyException(conflictMessage, 409);
            }
          },
        );
        if (receipt is Json &&
            receipt['id'] == agentId &&
            receipt['roomId'] == room &&
            receipt['modelId'] == modelId &&
            receipt['version'] is int &&
            receipt['version'] == expectedVersion + 1 &&
            changes.entries.every(
              (field) => receipt[field.key] == field.value,
            )) {
          outcome = AgentProfileSave.saved;
        }
      } on AgencyException catch (cause) {
        if (cause.status == 401 || cause.status == 403) {
          return AgentProfileSave.unavailable;
        }
        if (cause.status == 409 && cause.message == conflictMessage) {
          outcome = AgentProfileSave.stale;
        }
      }
      if (!inScope()) return AgentProfileSave.unavailable;
      // Even an unconfirmed write may have reached the server. Read back the
      // profile and leave any later submission to the owner.
      await refresh();
      return inScope() ? outcome : AgentProfileSave.unavailable;
    } finally {
      busy = false;
      _changed();
    }
  }

  Json? _editableObjective(String room, String objectiveId) {
    if (!isAgencyUuid(room) || !isAgencyUuid(objectiveId)) return null;
    final objective = list('objectives')
        .where((item) => item['id'] == objectiveId)
        .singleOrNull;
    final version = objective?['version'];
    if (objective == null ||
        objective['roomId'] != room ||
        version is! int ||
        version < 1 ||
        objective['title'] is! String ||
        objective['description'] is! String ||
        objective['status'] is! String ||
        !objectiveStatuses.contains(objective['status']) ||
        objective['links'] is! List) {
      return null;
    }
    return objective;
  }

  bool canManageObjectives(AgencyApi binding, String room) =>
      _agentProfileScope(binding, room) &&
      connected &&
      !busy &&
      isAgencyUuid(room);

  bool canEditObjective(AgencyApi binding, String room, String objectiveId) =>
      canManageObjectives(binding, room) &&
      _editableObjective(room, objectiveId) != null;

  bool _validObjectiveLinks(List<Json> links) => links.every(
    (link) =>
        const {
          'message',
          'run',
          'artifact',
          'task',
          'communication',
          'project_evidence',
          'monitor_proposal',
        }.contains(link['kind']) &&
        link['id'] is String &&
        (link['id'] as String).isNotEmpty &&
        (link['id'] as String).length <= 100 &&
        (!link.containsKey('label') ||
            (link['label'] is String &&
                (link['label'] as String).trim().isNotEmpty &&
                (link['label'] as String).trim().length <= 120)),
  );

  Future<ObjectiveSave> createObjective({
    required AgencyApi binding,
    required String room,
    required String requestKey,
    required String title,
    required String description,
    required String status,
    String? blocker,
    String? threadId,
    String? ownerAgentId,
    List<Json> links = const [],
  }) async {
    if (!canManageObjectives(binding, room)) {
      return ObjectiveSave.unavailable;
    }
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) && generation == _generation;

    final trimmedTitle = title.trim();
    final trimmedBlocker = blocker?.trim() ?? '';
    if (requestKey.length < 8 ||
        requestKey.length > 100 ||
        trimmedTitle.isEmpty ||
        trimmedTitle.length > 160 ||
        description.length > 8000 ||
        !objectiveStatuses.contains(status) ||
        trimmedBlocker.length > 500 ||
        (threadId != null && !isAgencyUuid(threadId)) ||
        (ownerAgentId != null && !isAgencyUuid(ownerAgentId)) ||
        links.length > 50 ||
        !_validObjectiveLinks(links)) {
      return ObjectiveSave.failed;
    }

    final payload = <String, dynamic>{
      'requestKey': requestKey,
      'title': trimmedTitle,
      'description': description,
      'status': status,
      if (trimmedBlocker.isNotEmpty) 'blocker': trimmedBlocker,
      'threadId': ?threadId,
      'ownerAgentId': ?ownerAgentId,
      'links': links,
    };
    busy = true;
    _changed();
    try {
      var outcome = ObjectiveSave.failed;
      try {
        final receipt = await binding.createObjective(
          room,
          payload,
          assertRequestCurrent: () {
            if (!inScope() || !connected) {
              throw const AgencyException('Objectives are unavailable.');
            }
          },
        );
        if (isAgencyUuid(receipt['id']) &&
            receipt['roomId'] == room &&
            receipt['title'] == trimmedTitle) {
          outcome = ObjectiveSave.saved;
        }
      } on AgencyException catch (cause) {
        if (cause.status == 401 || cause.status == 403) {
          return ObjectiveSave.unavailable;
        }
        if (cause.status == 409) {
          outcome = ObjectiveSave.stale;
        }
      }
      if (!inScope()) return ObjectiveSave.unavailable;
      await refresh();
      return inScope() ? outcome : ObjectiveSave.unavailable;
    } finally {
      busy = false;
      _changed();
    }
  }

  Future<ObjectiveSave> saveObjective({
    required AgencyApi binding,
    required String room,
    required String objectiveId,
    required int expectedVersion,
    required String title,
    required String description,
    required String status,
    String? blocker,
    String? threadId,
    String? ownerAgentId,
    List<Json> addLinks = const [],
    List<Json> removeLinks = const [],
  }) async {
    if (!canEditObjective(binding, room, objectiveId)) {
      return ObjectiveSave.unavailable;
    }
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) && generation == _generation;

    final current = _editableObjective(room, objectiveId)!;
    if (current['version'] != expectedVersion) {
      await refresh();
      return inScope() ? ObjectiveSave.stale : ObjectiveSave.unavailable;
    }

    final trimmedTitle = title.trim();
    final trimmedBlocker = blocker?.trim() ?? '';
    if (trimmedTitle.isEmpty ||
        trimmedTitle.length > 160 ||
        description.length > 8000 ||
        !objectiveStatuses.contains(status) ||
        trimmedBlocker.length > 500 ||
        (threadId != null && !isAgencyUuid(threadId)) ||
        (ownerAgentId != null && !isAgencyUuid(ownerAgentId)) ||
        addLinks.length > 20 ||
        removeLinks.length > 20 ||
        !_validObjectiveLinks(addLinks) ||
        !_validObjectiveLinks(removeLinks)) {
      return ObjectiveSave.failed;
    }

    final changes = <String, dynamic>{
      'expectedVersion': expectedVersion,
      'title': trimmedTitle,
      'description': description,
      'status': status,
      'blocker': trimmedBlocker.isEmpty ? null : trimmedBlocker,
      'threadId': threadId,
      'ownerAgentId': ownerAgentId,
      if (addLinks.isNotEmpty) 'addLinks': addLinks,
      if (removeLinks.isNotEmpty) 'removeLinks': removeLinks,
    };
    const conflictMessage = 'Objective changed. Refresh before saving again.';
    busy = true;
    _changed();
    try {
      var outcome = ObjectiveSave.failed;
      try {
        final receipt = await binding.updateObjective(
          room,
          objectiveId,
          changes,
          assertRequestCurrent: () {
            if (!inScope() || !connected) {
              throw const AgencyException('Objectives are unavailable.');
            }
            if (_editableObjective(room, objectiveId)?['version'] !=
                expectedVersion) {
              throw const AgencyException(conflictMessage, 409);
            }
          },
        );
        if (receipt['id'] == objectiveId &&
            receipt['roomId'] == room &&
            receipt['version'] is int &&
            receipt['version'] == expectedVersion + 1 &&
            receipt['title'] == trimmedTitle &&
            receipt['status'] == status) {
          outcome = ObjectiveSave.saved;
        }
      } on AgencyException catch (cause) {
        if (cause.status == 401 || cause.status == 403) {
          return ObjectiveSave.unavailable;
        }
        if (cause.status == 409) {
          outcome = ObjectiveSave.stale;
        }
      }
      if (!inScope()) return ObjectiveSave.unavailable;
      await refresh();
      return inScope() ? outcome : ObjectiveSave.unavailable;
    } finally {
      busy = false;
      _changed();
    }
  }

  Future<Json?> searchRoomHistory({
    required AgencyApi binding,
    required String room,
    required String query,
    String scope = 'all',
    String? threadId,
    String? agentId,
    String? cursor,
    int limit = 20,
  }) async {
    if (!_agentProfileScope(binding, room) || !connected) return null;
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) &&
        generation == _generation &&
        connected;
    final result = await binding.searchRoomHistory(
      room,
      query: query,
      scope: scope,
      threadId: threadId,
      agentId: agentId,
      cursor: cursor,
      limit: limit,
      assertRequestCurrent: () {
        if (!inScope()) {
          throw const AgencyException('Search scope changed.');
        }
      },
    );
    return inScope() ? result : null;
  }

  Future<Json?> loadObjectiveDetail({
    required AgencyApi binding,
    required String room,
    required String objectiveId,
  }) async {
    if (!_agentProfileScope(binding, room) ||
        !connected ||
        !isAgencyUuid(objectiveId)) {
      return null;
    }
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) &&
        generation == _generation &&
        connected;
    final result = await binding.objectiveDetail(
      room,
      objectiveId,
      assertRequestCurrent: () {
        if (!inScope()) {
          throw const AgencyException('Objective scope changed.');
        }
      },
    );
    return inScope() ? result : null;
  }

  Json? _editableProject(String room, String bindingId) {
    if (!isAgencyUuid(room) || !isAgencyUuid(bindingId)) return null;
    final binding = list('projectBindings')
        .where((item) => item['id'] == bindingId)
        .firstOrNull;
    if (binding == null ||
        binding['roomId'] != room ||
        binding['version'] is! int ||
        (binding['version'] as int) < 1) {
      return null;
    }
    return binding;
  }

  bool canManageProjects(AgencyApi binding, String room) =>
      _agentProfileScope(binding, room) &&
      connected &&
      !busy &&
      isAgencyUuid(room);

  bool canEditProject(AgencyApi binding, String room, String bindingId) =>
      canManageProjects(binding, room) &&
      _editableProject(room, bindingId) != null;

  static bool _validCredentialEnv(String raw) {
    final name = raw.trim();
    if (RegExp(r'^(GHP_|GITHUB_PAT_|GHU_|GHS_|GHO_|SK_)').hasMatch(name)) {
      return false;
    }
    return RegExp(r'^[A-Z][A-Z0-9_]{1,63}$').hasMatch(name);
  }

  Future<ProjectSave> createProjectBinding({
    required AgencyApi binding,
    required String room,
    required String requestKey,
    required String kind,
    required String target,
    String? label,
    List<String> allowedRefs = const [],
    String? apiOrigin,
    String? credentialEnv,
  }) async {
    if (!canManageProjects(binding, room)) {
      return ProjectSave.unavailable;
    }
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) && generation == _generation;

    final trimmedTarget = target.trim();
    final trimmedLabel = label?.trim() ?? '';
    final trimmedOrigin = apiOrigin?.trim() ?? '';
    final trimmedEnv = credentialEnv?.trim() ?? '';
    if (requestKey.length < 8 ||
        requestKey.length > 100 ||
        !projectBindingKinds.contains(kind) ||
        trimmedTarget.isEmpty ||
        trimmedTarget.length > 500 ||
        trimmedLabel.length > 120 ||
        allowedRefs.length > 20 ||
        (kind == 'local_git' &&
            (trimmedOrigin.isNotEmpty || trimmedEnv.isNotEmpty)) ||
        (trimmedEnv.isNotEmpty && !_validCredentialEnv(trimmedEnv))) {
      return ProjectSave.failed;
    }

    final payload = <String, dynamic>{
      'requestKey': requestKey,
      'kind': kind,
      'target': trimmedTarget,
      if (trimmedLabel.isNotEmpty) 'label': trimmedLabel,
      if (allowedRefs.isNotEmpty) 'allowedRefs': allowedRefs,
      if (trimmedOrigin.isNotEmpty) 'apiOrigin': trimmedOrigin,
      if (trimmedEnv.isNotEmpty) 'credentialEnv': trimmedEnv,
    };
    busy = true;
    _changed();
    try {
      var outcome = ProjectSave.failed;
      try {
        final receipt = await binding.createProjectBinding(
          room,
          payload,
          assertRequestCurrent: () {
            if (!inScope() || !connected) {
              throw const AgencyException('Project bindings are unavailable.');
            }
          },
        );
        if (isAgencyUuid(receipt['id']) &&
            receipt['roomId'] == room &&
            receipt['kind'] == kind) {
          outcome = ProjectSave.saved;
        }
      } on AgencyException catch (cause) {
        if (cause.status == 401 || cause.status == 403) {
          return ProjectSave.unavailable;
        }
        if (cause.status == 409) {
          outcome = ProjectSave.stale;
        }
      }
      if (!inScope()) return ProjectSave.unavailable;
      await refresh();
      return inScope() ? outcome : ProjectSave.unavailable;
    } finally {
      busy = false;
      _changed();
    }
  }

  Future<ProjectSave> saveProjectBinding({
    required AgencyApi binding,
    required String room,
    required String bindingId,
    required int expectedVersion,
    String? label,
    List<String>? allowedRefs,
    String? state,
  }) async {
    if (!canEditProject(binding, room, bindingId)) {
      return ProjectSave.unavailable;
    }
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) && generation == _generation;

    final current = _editableProject(room, bindingId)!;
    if (current['version'] != expectedVersion) {
      await refresh();
      return inScope() ? ProjectSave.stale : ProjectSave.unavailable;
    }

    final trimmedLabel = label?.trim();
    if ((trimmedLabel == null && allowedRefs == null && state == null) ||
        (trimmedLabel != null &&
            (trimmedLabel.isEmpty || trimmedLabel.length > 120)) ||
        (allowedRefs != null && allowedRefs.length > 20) ||
        (state != null && !const {'active', 'disabled'}.contains(state))) {
      return ProjectSave.failed;
    }

    final changes = <String, dynamic>{
      'expectedVersion': expectedVersion,
      'label': ?trimmedLabel,
      'allowedRefs': ?allowedRefs,
      'state': ?state,
    };
    busy = true;
    _changed();
    try {
      var outcome = ProjectSave.failed;
      try {
        final receipt = await binding.updateProjectBinding(
          room,
          bindingId,
          changes,
          assertRequestCurrent: () {
            if (!inScope() || !connected) {
              throw const AgencyException('Project bindings are unavailable.');
            }
            if (_editableProject(room, bindingId)?['version'] !=
                expectedVersion) {
              throw const AgencyException(
                'Project binding changed elsewhere. Refresh and retry.',
                409,
              );
            }
          },
        );
        if (receipt['id'] == bindingId &&
            receipt['roomId'] == room &&
            receipt['version'] is int &&
            receipt['version'] == expectedVersion + 1) {
          outcome = ProjectSave.saved;
        }
      } on AgencyException catch (cause) {
        if (cause.status == 401 || cause.status == 403) {
          return ProjectSave.unavailable;
        }
        if (cause.status == 409) {
          outcome = ProjectSave.stale;
        }
      }
      if (!inScope()) return ProjectSave.unavailable;
      await refresh();
      return inScope() ? outcome : ProjectSave.unavailable;
    } finally {
      busy = false;
      _changed();
    }
  }

  Future<Json?> syncProjectBinding({
    required AgencyApi binding,
    required String room,
    required String bindingId,
    String? ref,
    List<String> paths = const [],
  }) async {
    if (!canEditProject(binding, room, bindingId)) return null;
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) && generation == _generation;
    final current = _editableProject(room, bindingId);
    if (current == null || current['state'] != 'active') return null;

    final payload = <String, dynamic>{
      if (ref != null && ref.trim().isNotEmpty) 'ref': ref.trim(),
      if (paths.isNotEmpty) 'paths': paths,
    };
    final result = await binding.syncProjectBinding(
      room,
      bindingId,
      payload,
      assertRequestCurrent: () {
        if (!inScope() || !connected) {
          throw const AgencyException('Project scope changed.');
        }
      },
    );
    if (!inScope()) return null;
    await refresh();
    return inScope() ? result : null;
  }

  Future<Json?> readProjectFile({
    required AgencyApi binding,
    required String room,
    required String bindingId,
    required String path,
    String? ref,
    bool saveEvidence = false,
  }) async {
    if (!_agentProfileScope(binding, room) ||
        !connected ||
        !isAgencyUuid(bindingId)) {
      return null;
    }
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) &&
        generation == _generation &&
        connected;
    final trimmedPath = path.trim();
    if (trimmedPath.isEmpty || trimmedPath.length > 240) {
      throw const AgencyException('Relative file path is required.');
    }
    final payload = <String, dynamic>{
      'path': trimmedPath,
      if (ref != null && ref.trim().isNotEmpty) 'ref': ref.trim(),
      'saveEvidence': saveEvidence,
    };
    final result = await binding.readProjectFile(
      room,
      bindingId,
      payload,
      assertRequestCurrent: () {
        if (!inScope()) {
          throw const AgencyException('Project scope changed.');
        }
      },
    );
    if (!inScope()) return null;
    if (saveEvidence && result['evidence'] is Json) {
      await refresh();
    }
    return inScope() ? result : null;
  }

  Json? _editableMonitor(String room, String monitorId) {
    if (!isAgencyUuid(room) || !isAgencyUuid(monitorId)) return null;
    final monitor = list('projectMonitors')
        .where((item) => item['id'] == monitorId)
        .firstOrNull;
    if (monitor == null ||
        monitor['roomId'] != room ||
        monitor['version'] is! int ||
        (monitor['version'] as int) < 1) {
      return null;
    }
    return monitor;
  }

  Json? _editableProposal(String room, String proposalId) {
    if (!isAgencyUuid(room) || !isAgencyUuid(proposalId)) return null;
    final proposal = list('monitorProposals')
        .where((item) => item['id'] == proposalId)
        .firstOrNull;
    if (proposal == null ||
        proposal['roomId'] != room ||
        proposal['version'] is! int ||
        (proposal['version'] as int) < 1) {
      return null;
    }
    return proposal;
  }

  bool canManageMonitors(AgencyApi binding, String room) =>
      _agentProfileScope(binding, room) &&
      connected &&
      !busy &&
      isAgencyUuid(room);

  bool canEditMonitor(AgencyApi binding, String room, String monitorId) =>
      canManageMonitors(binding, room) &&
      _editableMonitor(room, monitorId) != null;

  bool canDecideProposal(AgencyApi binding, String room, String proposalId) {
    if (!canManageMonitors(binding, room)) return false;
    final proposal = _editableProposal(room, proposalId);
    return proposal != null && proposal['state'] == 'proposed';
  }

  Future<MonitorSave> createProjectMonitor({
    required AgencyApi binding,
    required String room,
    required String requestKey,
    required String bindingId,
    required String threadId,
    required String targetAgentId,
    required String label,
    String? ref,
    int intervalSeconds = 300,
    int cooldownSeconds = 300,
    String timezone = 'UTC',
    int maxProposalsPerDay = 5,
    double maxBudgetUsdPerDay = 0.5,
  }) async {
    if (!canManageMonitors(binding, room)) {
      return MonitorSave.unavailable;
    }
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) && generation == _generation;

    final trimmedLabel = label.trim();
    final trimmedRef = ref?.trim() ?? '';
    final trimmedTimezone = timezone.trim();
    if (requestKey.length < 8 ||
        requestKey.length > 100 ||
        !isAgencyUuid(bindingId) ||
        !isAgencyUuid(threadId) ||
        !isAgencyUuid(targetAgentId) ||
        trimmedLabel.isEmpty ||
        trimmedLabel.length > 120 ||
        trimmedRef.length > 120 ||
        intervalSeconds < 15 ||
        intervalSeconds > 86400 ||
        cooldownSeconds < 0 ||
        cooldownSeconds > 86400 ||
        trimmedTimezone.isEmpty ||
        trimmedTimezone.length > 80 ||
        maxProposalsPerDay < 1 ||
        maxProposalsPerDay > 50 ||
        maxBudgetUsdPerDay < 0 ||
        maxBudgetUsdPerDay > 100) {
      return MonitorSave.failed;
    }

    final payload = <String, dynamic>{
      'requestKey': requestKey,
      'bindingId': bindingId,
      'threadId': threadId,
      'targetAgentId': targetAgentId,
      'label': trimmedLabel,
      if (trimmedRef.isNotEmpty) 'ref': trimmedRef,
      'intervalSeconds': intervalSeconds,
      'cooldownSeconds': cooldownSeconds,
      'timezone': trimmedTimezone,
      'maxProposalsPerDay': maxProposalsPerDay,
      'maxBudgetUsdPerDay': maxBudgetUsdPerDay,
    };
    busy = true;
    _changed();
    try {
      var outcome = MonitorSave.failed;
      try {
        final receipt = await binding.createProjectMonitor(
          room,
          payload,
          assertRequestCurrent: () {
            if (!inScope() || !connected) {
              throw const AgencyException('Proactive monitors are unavailable.');
            }
          },
        );
        if (isAgencyUuid(receipt['id']) &&
            receipt['roomId'] == room &&
            receipt['bindingId'] == bindingId) {
          outcome = MonitorSave.saved;
        }
      } on AgencyException catch (cause) {
        if (cause.status == 401 || cause.status == 403) {
          return MonitorSave.unavailable;
        }
        if (cause.status == 409) {
          outcome = MonitorSave.stale;
        }
      }
      if (!inScope()) return MonitorSave.unavailable;
      await refresh();
      return inScope() ? outcome : MonitorSave.unavailable;
    } finally {
      busy = false;
      _changed();
    }
  }

  Future<MonitorSave> updateProjectMonitor({
    required AgencyApi binding,
    required String room,
    required String monitorId,
    required int expectedVersion,
    String? label,
    int? intervalSeconds,
    int? cooldownSeconds,
    String? timezone,
    int? maxProposalsPerDay,
    double? maxBudgetUsdPerDay,
    String? state,
  }) async {
    if (!canEditMonitor(binding, room, monitorId)) {
      return MonitorSave.unavailable;
    }
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) && generation == _generation;

    final current = _editableMonitor(room, monitorId)!;
    if (current['version'] != expectedVersion) {
      await refresh();
      return inScope() ? MonitorSave.stale : MonitorSave.unavailable;
    }

    final trimmedLabel = label?.trim();
    final trimmedTimezone = timezone?.trim();
    if ((trimmedLabel == null &&
            intervalSeconds == null &&
            cooldownSeconds == null &&
            trimmedTimezone == null &&
            maxProposalsPerDay == null &&
            maxBudgetUsdPerDay == null &&
            state == null) ||
        (trimmedLabel != null &&
            (trimmedLabel.isEmpty || trimmedLabel.length > 120)) ||
        (intervalSeconds != null &&
            (intervalSeconds < 15 || intervalSeconds > 86400)) ||
        (cooldownSeconds != null &&
            (cooldownSeconds < 0 || cooldownSeconds > 86400)) ||
        (trimmedTimezone != null &&
            (trimmedTimezone.isEmpty || trimmedTimezone.length > 80)) ||
        (maxProposalsPerDay != null &&
            (maxProposalsPerDay < 1 || maxProposalsPerDay > 50)) ||
        (maxBudgetUsdPerDay != null &&
            (maxBudgetUsdPerDay < 0 || maxBudgetUsdPerDay > 100)) ||
        (state != null && !monitorStates.contains(state))) {
      return MonitorSave.failed;
    }

    final changes = <String, dynamic>{
      'expectedVersion': expectedVersion,
      'label': ?trimmedLabel,
      'intervalSeconds': ?intervalSeconds,
      'cooldownSeconds': ?cooldownSeconds,
      'timezone': ?trimmedTimezone,
      'maxProposalsPerDay': ?maxProposalsPerDay,
      'maxBudgetUsdPerDay': ?maxBudgetUsdPerDay,
      'state': ?state,
    };
    busy = true;
    _changed();
    try {
      var outcome = MonitorSave.failed;
      try {
        final receipt = await binding.updateProjectMonitor(
          room,
          monitorId,
          changes,
          assertRequestCurrent: () {
            if (!inScope() || !connected) {
              throw const AgencyException('Proactive monitors are unavailable.');
            }
            if (_editableMonitor(room, monitorId)?['version'] !=
                expectedVersion) {
              throw const AgencyException(
                'Project monitor changed elsewhere. Refresh and retry.',
                409,
              );
            }
          },
        );
        if (receipt['id'] == monitorId &&
            receipt['roomId'] == room &&
            receipt['version'] is int &&
            receipt['version'] == expectedVersion + 1) {
          outcome = MonitorSave.saved;
        }
      } on AgencyException catch (cause) {
        if (cause.status == 401 || cause.status == 403) {
          return MonitorSave.unavailable;
        }
        if (cause.status == 409) {
          outcome = MonitorSave.stale;
        }
      }
      if (!inScope()) return MonitorSave.unavailable;
      await refresh();
      return inScope() ? outcome : MonitorSave.unavailable;
    } finally {
      busy = false;
      _changed();
    }
  }

  Future<Json?> checkProjectMonitor({
    required AgencyApi binding,
    required String room,
    required String monitorId,
  }) async {
    if (!canEditMonitor(binding, room, monitorId)) return null;
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) && generation == _generation;
    final current = _editableMonitor(room, monitorId);
    if (current == null || current['state'] != 'active') return null;

    final result = await binding.checkProjectMonitor(
      room,
      monitorId,
      assertRequestCurrent: () {
        if (!inScope() || !connected) {
          throw const AgencyException('Monitor scope changed.');
        }
      },
    );
    if (!inScope()) return null;
    await refresh();
    return inScope() ? result : null;
  }

  Future<MonitorSave> decideMonitorProposal({
    required AgencyApi binding,
    required String room,
    required String proposalId,
    required int expectedVersion,
    required String decision,
  }) async {
    if (!canDecideProposal(binding, room, proposalId)) {
      return MonitorSave.unavailable;
    }
    if (!const {'deliver', 'dismiss'}.contains(decision)) {
      return MonitorSave.failed;
    }
    final generation = _generation;
    bool inScope() =>
        _agentProfileScope(binding, room) && generation == _generation;

    final current = _editableProposal(room, proposalId)!;
    if (current['version'] != expectedVersion) {
      await refresh();
      return inScope() ? MonitorSave.stale : MonitorSave.unavailable;
    }

    busy = true;
    _changed();
    try {
      var outcome = MonitorSave.failed;
      try {
        final receipt = await binding.decideMonitorProposal(
          room,
          proposalId,
          {'expectedVersion': expectedVersion, 'decision': decision},
          assertRequestCurrent: () {
            if (!inScope() || !connected) {
              throw const AgencyException('Monitor proposal is unavailable.');
            }
            final live = _editableProposal(room, proposalId);
            if (live == null ||
                live['state'] != 'proposed' ||
                live['version'] != expectedVersion) {
              throw const AgencyException(
                'Monitor proposal changed elsewhere. Refresh and retry.',
                409,
              );
            }
          },
        );
        if (receipt['id'] == proposalId &&
            receipt['roomId'] == room &&
            receipt['version'] == expectedVersion + 1 &&
            receipt['state'] ==
                (decision == 'deliver' ? 'delivered' : 'dismissed')) {
          outcome = MonitorSave.saved;
        }
      } on AgencyException catch (cause) {
        if (cause.status == 401 || cause.status == 403) {
          return MonitorSave.unavailable;
        }
        if (cause.status == 409) {
          outcome = MonitorSave.stale;
        }
      }
      if (!inScope()) return MonitorSave.unavailable;
      await refresh();
      return inScope() ? outcome : MonitorSave.unavailable;
    } finally {
      busy = false;
      _changed();
    }
  }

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

  Future<bool> decideApproval(Json reviewed, String decision) async {
    final api = _api;
    final generation = _generation;
    final room = roomId, thread = threadId, run = _selectedRunId;
    bool inScope() =>
        !_disposed &&
        identical(_api, api) &&
        generation == _generation &&
        roomId == room &&
        threadId == thread;
    bool inSelection() => inScope() && _selectedRunId == run;
    bool currentReview() =>
        inSelection() &&
        connected &&
        !refreshing &&
        _runAcceptsApprovals &&
        _pendingApprovals.any((row) => identical(reviewed, row));

    if (api == null ||
        busy ||
        !const {'approve', 'deny'}.contains(decision) ||
        !currentReview()) {
      error = const _ApprovalReviewChanged().message;
      _changed();
      return false;
    }
    busy = true;
    error = '';
    notice = '';
    _changed();
    var accepted = false;
    String? failure;
    try {
      final response = await api.decideApproval(
        reviewed['id'] as String,
        decision,
        reviewed['digest'] as String,
        assertReviewCurrent: () {
          if (!currentReview()) throw const _ApprovalReviewChanged();
        },
      );
      final receipt = _frozenApproval(response);
      if (receipt == null || !_sameApproval(reviewed, receipt)) {
        throw const AgencyException('Invalid approval receipt');
      }
      if (receipt['state'] == (decision == 'approve' ? 'executed' : 'denied')) {
        accepted = true;
      } else if (decision == 'approve' && receipt['state'] == 'denied') {
        failure = 'The agency did not execute the approved action.';
      } else {
        throw const AgencyException('Invalid approval outcome');
      }
    } on _ApprovalReviewChanged catch (cause) {
      failure = cause.message;
    } on AgencyException catch (cause) {
      failure = cause.status == 409
          ? 'This approval changed or was already decided. Review the updated run.'
          : 'The decision could not be confirmed. Review the updated run before making another decision.';
    } finally {
      if (inScope()) {
        // A read started before this attempt may still include the old request.
        // Only a later authoritative read can make a new review available.
        _invalidateRunReview();
        await refresh();
        if (inSelection() && !_interactiveSuspended) {
          error = failure ?? error;
          if (accepted) {
            notice = decision == 'approve'
                ? 'Approved action executed.'
                : 'Action denied.';
          }
        }
      }
      busy = false;
      _changed();
    }
    return accepted && inSelection() && !_interactiveSuspended;
  }

  Future<void> _sendPending(String scope, _PendingSubmission command) async {
    await action((api) async {
      if (api.namespace != command.origin) {
        throw const AgencyException(
          'Return to the original connection to retry this request.',
        );
      }
      final cache = _discussionCache;
      if (cache != null) {
        final generation = _generation;
        _setSavedDraft((command.roomId, command.threadId), _unsentDraft(scope));
        try {
          await _saveDiscussions();
        } catch (_) {
          throw const AgencyException(
            'Request has not been sent. Secure local storage could not be updated. Retry the original request after storage is available.',
          );
        }
        if (_disposed ||
            !_ownsCache(api, cache) ||
            !connected ||
            generation != _generation ||
            !identical(_pending[scope], command)) {
          throw const AgencyException(
            'Request has not been sent. Return to the original discussion to retry.',
          );
        }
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
      if (_disposed || !identical(_pending[scope], command)) return;
      _pending.remove(scope);
      final sameDraft =
          _drafts[scope] == command.prompt &&
          (_selectedAgents[scope] ?? command.agentId) == command.agentId;
      if (sameDraft) _drafts[scope] = '';
      _setSavedDraft((command.roomId, command.threadId), _drafts[scope] ?? '');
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
    _invalidateRunReview();
    _events?.cancel();
    _reconnect?.cancel();
    _cancelEventRefresh();
    _api?.close();
    super.dispose();
  }
}
