import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart' show sha256;
import 'package:flutter/foundation.dart';

import 'agency_activity.dart';
import 'agency_api.dart';
import 'agency_inbox.dart';
import 'agency_pairing.dart' show isAgencyUuid;
import 'agency_run_plan.dart';
import 'offline_discussions.dart';
import 'session_authorization.dart';

String commandKey() => List.generate(
  20,
  (_) => Random.secure().nextInt(256).toRadixString(16).padLeft(2, '0'),
).join();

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

class AgencyModel extends ChangeNotifier {
  AgencyApi? _api;
  AgencyApi? get agencyApi => _api;
  int _snapshotRevision = 0;

  /// Advances after each authoritative read, including unchanged snapshots.
  int get snapshotRevision => _snapshotRevision;
  Json _snapshot = {};
  Json get snapshot => _snapshot;
  List<ActivityEntry>? _activity;
  List<ActivityEntry> get activity =>
      _activity ??= ActivityEntry.fromWorkspace(snapshot, roomId);
  Map<String, String>? _authors;
  Map<String, MockAgent>? _mockAgents;
  set snapshot(Json data) {
    _snapshot = data;
    _activity = null;
    _authors = null;
    _mockAgents = null;
  }

  String roomId = '', threadId = '', error = '', notice = '';
  bool busy = false, connected = false, refreshing = false;
  int _generation = 0, _failures = 0;
  bool _disposed = false;
  Completer<void>? _queuedRefresh;

  void _cancelQueuedRefresh() {
    final queued = _queuedRefresh;
    _queuedRefresh = null;
    queued?.complete();
  }

  // Invalidated on navigation, suspension, lost streams and failed reads,
  // even when a subsequent refresh returns to the same discussion.
  int _interactionEpoch = 0;
  Json? _runReviewSnapshot;
  String _selectedRunId = '';
  bool _runAcceptsApprovals = false, _interactiveSuspended = false;
  List<Json> _pendingApprovals = const [], _runArtifacts = const [];
  String get selectedRunId => _selectedRunId;
  List<Json> get pendingApprovals => connected ? _pendingApprovals : const [];
  List<Json> get runArtifacts => connected ? _runArtifacts : const [];
  bool get canReviewApprovals =>
      _api?.pairedWindows != true &&
      connected &&
      !busy &&
      !refreshing &&
      _runAcceptsApprovals;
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
  bool _loadingDiscussions = false, _cacheReadFailed = false;
  String? _discussionCacheWarning;
  String? get discussionCacheWarning => _discussionCacheWarning;
  Future<void> waitForDiscussionCache() => _discussionCacheTail;
  bool _verifiedSelection = false;
  bool get hasDiscussionReading =>
      threadId.isNotEmpty && snapshot.containsKey('messages');
  final Map<String, String> _drafts = {};
  final Map<String, String> _selectedAgents = {};
  final Map<String, PendingSubmission> _pending = {};
  String get draftScope => jsonEncode([_api?.namespace, roomId, threadId]);
  String get draft => _drafts[draftScope] ?? '';
  String get agentId =>
      _selectedAgents[draftScope] ??
      _pending[draftScope]?.plan.agents.singleOrNull?.id ??
      '';
  bool get hasPendingSubmission => _pending.containsKey(draftScope);
  String get pendingAgentLabel => _pending[draftScope]?.plan.label ?? '';
  String get pendingPrompt => _pending[draftScope]?.prompt ?? '';
  bool get canRetryPending =>
      connected && !_interactiveSuspended && !busy && hasPendingSubmission;
  bool get pendingLimitReached =>
      !hasPendingSubmission &&
      (_pending.length >= 20 ||
          (_discussionCache != null &&
              !_savedDiscussions.containsKey((roomId, threadId)) &&
              _savedDiscussions.values
                      .where((entry) => entry.hasUnconfirmedWrite)
                      .length >=
                  EncryptedDiscussionCache.maxDiscussions));
  List<Json> list(String key) => rows(snapshot, key);
  // Resolve historical names from the run's frozen roster, never the current
  // directory. Ambiguous or foreign identities keep their generic origin.
  Map<String, String> get discussionAuthors =>
      _authors ??= Map.unmodifiable(_indexAuthors());

  Map<String, String> _indexAuthors() {
    final roster = <(String, String), Json?>{};
    for (final run in list('runs')) {
      final id = run['id'], participants = run['participants'];
      if (id is! String ||
          run['roomId'] != roomId ||
          run['threadId'] != threadId ||
          participants is! List) {
        continue;
      }
      for (final p in participants.whereType<Json>()) {
        final pid = p['id'];
        if (pid is! String) continue;
        final key = (id, pid);
        roster[key] = roster.containsKey(key) ? null : p;
      }
    }
    final result = <String, String>{};
    for (final message in list('messages')) {
      if (message['origin'] != 'agent' ||
          message['roomId'] != roomId ||
          message['threadId'] != threadId ||
          message['agentId'] is! String ||
          message['agentVersion'] is! int) {
        continue;
      }
      final p = roster[(message['runId'], message['participantId'])];
      if (p != null &&
          p['agentId'] == message['agentId'] &&
          p['agentVersion'] == message['agentVersion'] &&
          p['modelId'] == message['modelId'] &&
          p['label'] is String) {
        result[message['id'] as String] =
            '${p['label']} · v${p['agentVersion']}';
      }
    }
    return result;
  }

  bool get supportsMockRuns => snapshot['mockRunPreconditions'] == true;

  Map<String, MockAgent> get mockAgents =>
      _mockAgents ??= Map.unmodifiable(_indexMockAgents());

  Map<String, MockAgent> _indexMockAgents() {
    final models = <String, bool>{};
    for (final m in list('models')) {
      final id = m['id'];
      if (id is String) {
        models[id] =
            !models.containsKey(id) &&
            m['provider'] == 'mock' &&
            m['enabled'] == true;
      }
    }
    final result = <String, MockAgent>{};
    final seen = <String>{};
    for (final a in list('agents')) {
      final id = a['id'], label = a['label'], version = a['version'];
      final model = a['modelId'];
      if (id is! String || id.isEmpty) continue;
      if (!seen.add(id)) {
        result.remove(id);
        continue;
      }
      if (a['roomId'] != roomId ||
          a['enabled'] != true ||
          model is! String ||
          models[model] != true ||
          version is! int ||
          version < 1) {
        continue;
      }
      result[id] = (
        id: id,
        label: label is String ? label : id,
        modelId: model,
        version: version,
      );
    }
    return result;
  }

  bool get canStartDiscussion =>
      connected &&
      supportsMockRuns &&
      !_cacheReadFailed &&
      !_interactiveSuspended &&
      !busy &&
      !hasPendingSubmission &&
      !pendingLimitReached &&
      threadId.isNotEmpty &&
      draft.trim().isNotEmpty;
  bool get canSubmit => canStartDiscussion && mockAgents.containsKey(agentId);

  AgencyInbox? _inbox;
  int _inboxRevision = -1;
  AgencyInbox get inbox {
    if (_inbox == null) {
      _inbox = AgencyInbox(persist: _saveInbox);
      _bindInbox(_inbox!);
    }
    return _inbox!;
  }

  void _bindInbox(AgencyInbox mailbox) {
    final live = connected && !_interactiveSuspended;
    mailbox.bind(
      _api,
      roomId: roomId,
      threadId: threadId,
      agents: list('agents'),
      models: list('models'),
      newestFirst: snapshot['newestMailboxFirst'] == true,
      messages: list('messages'),
      runs: list('runs'),
      connected: live,
      draftReady:
          _discussionCache == null || (_verifiedSelection && !_cacheReadFailed),
      restored: live && _verifiedSelection
          ? _savedDiscussions[(roomId, threadId)]?.inbox
          : null,
    );
    if (_inboxRevision != snapshotRevision) {
      _inboxRevision = snapshotRevision;
      if (live && mailbox.isOpen) mailbox.invalidate();
    }
  }

  void _changed() {
    if (_disposed) return;
    if (_inbox case final mailbox?) _bindInbox(mailbox);
    notifyListeners();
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
    _interactionEpoch++;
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
    _cacheReadFailed = false;
    _discussionCacheWarning = null;
    _savedDiscussions.clear();
  }

  Future<void> _writeDiscussions(AgencyApi api, DiscussionCache cache) async {
    if (!_ownsCache(api, cache)) return;
    if (_cacheReadFailed) throw const OfflineCacheFailure();
    // Capture at execution time so queued writes use the latest request and draft.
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
    _inbox?.forgetLocalState();
    _pending.clear();
    _drafts.clear();
    _selectedAgents.clear();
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

  void _saveLocalState(
    (String, String) scope,
    String text,
    PendingSubmission? pending,
  ) {
    if (_disposed) return;
    final entry = _savedDiscussions[scope];
    if (entry == null ||
        (entry.draft == text && identical(entry.pending, pending))) {
      return;
    }
    _savedDiscussions[scope] = entry.withLocalState(text, pending);
    _saveDiscussionsInBackground();
  }

  // Mail and discussion writes share one serial cache and the same retirement
  // rules. Stage synchronously so a concurrent snapshot cannot undo an edit.
  Future<bool> _saveInbox(
    AgencyApi api,
    (String, String) scope,
    InboxLocalState? state,
  ) async {
    if (_disposed || !identical(api, _api)) return false;
    final cache = _discussionCache;
    if (cache == null) return true; // Memory-only development connection.
    final entry = _savedDiscussions[scope];
    if (entry == null || _cacheReadFailed) {
      _cacheWarning(
        api,
        cache,
        'Inbox changes are in memory only. Check saved discussions before sending.',
      );
      return false;
    }
    _savedDiscussions[scope] = entry.withInbox(state);
    try {
      await _saveDiscussions();
      return !_disposed &&
          _ownsCache(api, cache) &&
          _savedDiscussions.containsKey(scope) &&
          _savedDiscussions[scope]?.inbox?.requestKey == state?.requestKey;
    } catch (_) {
      return false;
    }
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
    final pending = cached?.pending;
    if (pending != null &&
        pending.origin == _api!.namespace &&
        pending.roomId == roomId &&
        pending.threadId == threadId) {
      // No replay here. Only a verified read of the exact scope exposes Retry.
      _pending.putIfAbsent(draftScope, () => pending);
    }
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
      pending: _pending[draftScope],
      inbox: cached?.inbox,
    );
    if (_savedDiscussions.length > EncryptedDiscussionCache.maxDiscussions) {
      // Never evict a request with an unknown outcome just by visiting a thread.
      final victim = _savedDiscussions.entries.firstWhere(
        (e) => !e.value.hasUnconfirmedWrite,
      );
      _savedDiscussions.remove(victim.key);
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
    // Keep submitted text only with its key. A later edit is an independent draft.
    return _pending[scope]?.prompt == text ? '' : text;
  }

  void setDraft(String value) {
    final text = _shorten(value, EncryptedDiscussionCache.maxDraftLength);
    _storeDraft(text);
    // Before the first verified read, an offline edit must not discard a
    // dormant retry or expose it as a new draft.
    final scope = (roomId, threadId);
    final pending = _pending[draftScope] ?? _savedDiscussions[scope]?.pending;
    _saveLocalState(scope, pending?.prompt == text ? '' : text, pending);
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

  Future<void> connectToWindows(AgencyApi paired) async {
    if (!paired.pairedWindows ||
        _api != null ||
        _disposed ||
        _interactiveSuspended) {
      paired.close();
      throw const AgencyException(
        'Connection changed. Return to Home and try again.',
      );
    }
    clearConnection();
    _api = paired;
    await refresh();
  }

  Future<void> disconnectWindows() async {
    final api = _api;
    if (api == null || !api.pairedWindows || busy) return;
    busy = true;
    _changed();
    var result = 'Windows disconnected.';
    try {
      await api.disconnectWindows();
    } catch (_) {
      result = 'Cleared on this phone. Choose Revoke phone access on the PC to end its session.';
    } finally {
      if (!_disposed && identical(api, _api)) clearConnection(message: result);
      busy = false;
      _changed();
    }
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
    _cancelQueuedRefresh();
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
        if (_ownsCache(next, cache)) _cacheReadFailed = true;
        _cacheWarning(
          next,
          cache,
          'Saved discussions could not be opened. Reconnect to recover previous requests before sending.',
        );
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

  /// Accept only the row presented by the current workspace. The summary
  /// never becomes a source of approval details, even while offline.
  Future<void> openActivityRun(ActivityEntry entry) async {
    if (_disposed ||
        !connected ||
        busy ||
        _interactiveSuspended ||
        entry.run['roomId'] != roomId ||
        !activity.contains(entry)) {
      return;
    }
    if (entry.threadId == threadId) {
      selectRun(entry.id);
      return;
    }
    await _selectScope(roomId, entry.threadId, focusRun: entry.id);
  }

  Future<void> _selectScope(
    String room,
    String thread, {
    String? focusRun,
  }) async {
    final stopped = _stopReadStream();
    final generation = _generation;
    final epoch = _interactionEpoch;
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
    if (generation != _generation) return;
    await refresh();
    if (focusRun == null ||
        generation != _generation ||
        epoch != _interactionEpoch ||
        !connected ||
        _interactiveSuspended ||
        _runReviewSnapshot == null ||
        roomId != room ||
        threadId != thread ||
        _selectedRunId.isNotEmpty) {
      return;
    }

    // A peer may have changed the directory during navigation. Do not
    // follow a moved identity or save a pending intent for reconnect.
    if (activity.any(
      (item) => item.id == focusRun && item.threadId == thread,
    )) {
      selectRun(focusRun);
    } else {
      notice = 'This run is no longer available in the selected discussion.';
      _changed();
    }
  }

  Future<void> refresh() async {
    final api = _api;
    if (api == null || _disposed || _loadingDiscussions) return;
    if (refreshing) {
      // A navigation or write can overlap a background snapshot. Join one
      // follow-up read, since the current one may describe an older scope.
      return (_queuedRefresh ??= Completer<void>()).future;
    }
    final generation = _generation;
    var reviewEpoch = _interactionEpoch;
    refreshing = true;
    _changed();
    try {
      final next = await api.snapshot(
        roomId: roomId,
        threadId: threadId,
        nativeView: true,
      );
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
          final removed =
              !rooms.contains(room) ||
              room == roomId && !threads.contains(thread);
          if (removed) {
            final key = jsonEncode([api.namespace, room, thread]);
            _inbox?.forgetLocalState(scope);
            _pending.remove(key);
            _drafts.remove(key);
            _selectedAgents.remove(key);
          }
          return removed;
        });
        if (priorLength != _savedDiscussions.length) {
          // A successful directory read can also retire saved access. Commit
          // the pruning before publishing the new snapshot or enabling writes.
          final retirement = _commitDiscussionPrune(api, cache);
          if (reviewEpoch == _interactionEpoch) {
            _invalidateRunReview();
            reviewEpoch = _interactionEpoch;
          }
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
        if (!_cacheReadFailed) _rememberVerifiedDiscussion(next);
      }
      snapshot = Map.of(next)
        ..remove('approvals')
        ..remove('artifacts');
      if (!_interactiveSuspended &&
          reviewEpoch == _interactionEpoch &&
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
      if ((roomId.isNotEmpty || api.pairedWindows) && _events == null) {
        _subscribe(api, generation, next['eventCursor'] as int);
      }
    } catch (cause) {
      final status = cause is AgencyException ? cause.status : null;
      final denied = const {401, 403, 404, 409}.contains(status);
      if (!_disposed &&
          identical(api, _api) &&
          api.pairedWindows &&
          (status == 401 || status == 403)) {
        clearConnection(
          message: 'Windows access ended. Pair again from the PC.',
        );
        return;
      }
      // A late denial on this API can retire an earlier cached scope even
      // after navigation. A reply from a retired API never touches its successor.
      if (!_disposed &&
          identical(api, _api) &&
          (generation == _generation || denied)) {
        _invalidateRunReview();
        connected = false;
        error = '$cause';
        final manualRefresh = status == 406 || status == 413;
        if (manualRefresh) _cancelQueuedRefresh();
        if (denied || manualRefresh) unawaited(_stopReadStream());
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
          if (wasScoped) _queuedRefresh ??= Completer<void>();
        }
        if (_queuedRefresh == null && !manualRefresh) _scheduleReconnect();
      }
    } finally {
      final queued = _queuedRefresh;
      _queuedRefresh = null;
      refreshing = false;
      if (queued != null && !_disposed) {
        queued.complete(refresh());
      } else {
        queued?.complete();
        _changed();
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
    if (_api?.pairedWindows == true &&
        cause is AgencyException &&
        cause.status == 401) {
      clearConnection(message: 'Windows access ended. Pair again from the PC.');
      return;
    }
    _events = null;
    _invalidateRunReview();
    connected = false;
    if (cause is AgencyException && cause.status == 406) {
      error = cause.message;
      _cancelQueuedRefresh();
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
    Future<void> Function(AgencyApi api, VoidCallback assertCurrent) work,
    String success,
  ) async {
    final api = _api;
    if (api == null ||
        busy ||
        !connected ||
        _interactiveSuspended ||
        _disposed) {
      return;
    }
    final generation = _generation;
    final epoch = _interactionEpoch;
    final scope = draftScope;
    void assertCurrent() {
      if (_disposed ||
          _interactiveSuspended ||
          !connected ||
          !identical(api, _api) ||
          epoch != _interactionEpoch ||
          generation != _generation ||
          scope != draftScope) {
        throw const AgencyException(
          'Request was not sent. Review the current selection and try again.',
        );
      }
    }

    busy = true;
    error = '';
    notice = '';
    _changed();
    try {
      assertCurrent();
      await work(api, assertCurrent);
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

  Future<void> createRoom(String name) => _createScope(name, workspace: true);
  Future<void> createThread(String title) =>
      _createScope(title, workspace: false);

  // A duplicate name is legal. Follow only the new, unique ID after it also
  // appears in a fresh authoritative directory for this same selection.
  Future<void> _createScope(String name, {required bool workspace}) async {
    final generation = _generation, epoch = _interactionEpoch;
    final key = workspace ? 'rooms' : 'threads';
    final previous = list(key).map((row) => row['id']).toSet();
    final field = workspace ? 'name' : 'title';
    String? created;
    await action((api, assertCurrent) async {
      final result = await api.request(
        workspace ? '/api/rooms' : '/api/rooms/$roomId/threads',
        method: 'POST',
        body: {field: name},
        assertRequestCurrent: assertCurrent,
      );
      if (result is Json &&
          result['id'] is String &&
          result[field] == name &&
          (workspace || result['roomId'] == roomId)) {
        created = result['id'] as String;
      }
    }, workspace ? 'Workspace created.' : 'Discussion created.');
    final id = created;
    if (id == null ||
        !isAgencyUuid(id) ||
        previous.contains(id) ||
        _disposed ||
        !connected ||
        _interactiveSuspended ||
        busy ||
        error.isNotEmpty ||
        generation != _generation ||
        epoch != _interactionEpoch) {
      return;
    }
    final row = list(key).where((row) => row['id'] == id).singleOrNull;
    if (row == null ||
        row[field] != name ||
        (!workspace && row['roomId'] != roomId)) {
      return;
    }
    if (workspace) {
      await selectRoom(id);
    } else {
      await selectThread(id);
    }
  }

  Future<void> createAgent(String label) => action((api, assertCurrent) async {
    await api.request(
      '/api/rooms/$roomId/agents',
      method: 'POST',
      assertRequestCurrent: assertCurrent,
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
      !binding.pairedWindows &&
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
    final epoch = _interactionEpoch;
    bool inScope() =>
        _agentProfileScope(binding, room) &&
        generation == _generation &&
        epoch == _interactionEpoch;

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

  Future<void> submit() async {
    final agent = mockAgents[agentId];
    if (agent == null) return;
    await submitPlan(MockRunPlan(DiscussionMode.manual, [agent]));
  }

  Future<void> submitPlan(MockRunPlan plan) async {
    if (!canStartDiscussion) return;
    final eligible = mockAgents;
    if (plan.agents.any((a) => eligible[a.id] != a)) {
      error = 'Mock selection changed. Review the agents before sending again.';
      _changed();
      return;
    }
    final scope = draftScope;
    final command = PendingSubmission(
      origin: _api!.namespace,
      roomId: roomId,
      threadId: threadId,
      plan: plan,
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

  Future<void> _sendPending(String scope, PendingSubmission command) async {
    await action((api, assertCurrent) async {
      if (api.namespace != command.origin) {
        throw const AgencyException(
          'Return to the original connection to retry this request.',
        );
      }
      final cache = _discussionCache;
      if (cache != null) {
        final generation = _generation;
        final target = (command.roomId, command.threadId);
        _saveLocalState(target, _unsentDraft(scope), command);
        try {
          if (!identical(_savedDiscussions[target]?.pending, command)) {
            throw const OfflineCacheFailure();
          }
          await _saveDiscussions();
        } catch (_) {
          throw const AgencyException(
            'Request has not been sent. Secure local storage could not be updated. Retry the original request after storage is available.',
          );
        }
        if (_disposed ||
            !_ownsCache(api, cache) ||
            !connected ||
            _interactiveSuspended ||
            !identical(_savedDiscussions[target]?.pending, command) ||
            generation != _generation ||
            !identical(_pending[scope], command)) {
          throw const AgencyException(
            'Request has not been sent. Return to the original discussion to retry.',
          );
        }
      }
      final dynamic receipt;
      try {
        receipt = await api.request(
          '/api/threads/${command.threadId}/runs',
          method: 'POST',
          body: command.body,
          assertRequestCurrent: () {
            assertCurrent();
            if (!identical(_pending[scope], command)) {
              throw const AgencyException('Request is no longer pending.');
            }
          },
        );
      } on AgencyException catch (cause) {
        // Only this explicit pre-admission conflict proves no run was created.
        // A lost response or unrelated 409 still needs the original command key.
        if (cause.status == 409 &&
            cause.message ==
                'Mock selection changed. Review the agents before sending again.' &&
            !_disposed &&
            identical(_pending[scope], command)) {
          _pending.remove(scope);
          // The server proved non-admission. Restore the prompt for review
          // unless the user has already written a replacement.
          _drafts.putIfAbsent(scope, () => command.prompt);
          _saveLocalState(
            (command.roomId, command.threadId),
            _drafts[scope] ?? '',
            null,
          );
          if (draftScope == scope) await refresh();
        }
        rethrow;
      }
      if (!command.matchesReceipt(receipt)) {
        throw const AgencyException(
          'Could not confirm this run. Retry the original request to check its admission.',
        );
      }
      if (_disposed || !identical(_pending[scope], command)) return;
      _pending.remove(scope);
      final single = command.plan.agents.singleOrNull;
      final sameDraft =
          _drafts[scope] == command.prompt &&
          (single == null ||
              (_selectedAgents[scope] ?? single.id) == single.id);
      if (sameDraft) _drafts[scope] = '';
      _saveLocalState(
        (command.roomId, command.threadId),
        _drafts[scope] ?? '',
        null,
      );
    }, 'Run admitted. Work continues on the server when this app closes.');
  }

  bool canControl(Json run) =>
      _api?.pairedWindows != true &&
      connected &&
      !_interactiveSuspended &&
      !busy &&
      (!run.containsKey('controlRevision') ||
          isAgencyUuid(run['controlRevision'])) &&
      _mockRun(run);

  bool _mockRun(Json run) {
    final frozenModels = run['models'];
    final participants = run['participants'];
    return run['roomId'] == roomId &&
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
    Json? currentRun() =>
        list('runs').where((item) => item['id'] == runId).singleOrNull;
    final run = currentRun();
    if (run == null ||
        !canControl(run) ||
        !['pause', 'resume', 'cancel'].contains(actionName)) {
      error = 'Development controls are available for verified mock runs only.';
      _changed();
      return;
    }
    await action((api, assertCurrent) async {
      await api.request(
        '/api/runs/$runId/control',
        method: 'POST',
        body: {
          'action': actionName,
          if (run.containsKey('controlRevision'))
            'expectedControlRevision': run['controlRevision'],
        },
        assertRequestCurrent: () {
          assertCurrent();
          final current = currentRun();
          if (current == null ||
              !_mockRun(current) ||
              current['threadId'] != run['threadId'] ||
              current['controlRevision'] != run['controlRevision'] ||
              current['state'] != run['state']) {
            throw const AgencyException(
              'Run changed. Review its current status.',
            );
          }
        },
      );
    }, 'Run $actionName requested.');
  }

  @override
  void dispose() {
    _disposed = true;
    _cancelQueuedRefresh();
    _generation++;
    _invalidateRunReview();
    _events?.cancel();
    _reconnect?.cancel();
    _cancelEventRefresh();
    _inbox?.dispose();
    _api?.close();
    super.dispose();
  }
}
