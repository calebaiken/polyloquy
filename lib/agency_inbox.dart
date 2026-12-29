import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart' show sha256;
import 'package:flutter/foundation.dart';

import 'agency_api.dart';
import 'agency_pairing.dart' show isAgencyUuid;

part 'inbox_local_state.dart';

const _invalid = AgencyException(
  'The agency mailbox response could not be verified.',
);
const _forwardChanged = AgencyException(
  'The saved response or its workspace changed. Review the current response before forwarding.',
);
const _maxBodyLength = 24000;
const _maxForwardSources = 24;
final _participantId = RegExp(r'^[A-Za-z0-9_-]{1,80}$');
const _states = {
  'queued',
  'running',
  'paused',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'blocked',
};

String _id(dynamic v) {
  if (!isAgencyUuid(v)) throw _invalid;
  return v as String;
}

String? _optionalId(Json data, String key) =>
    data.containsKey(key) ? _id(data[key]) : null;

List<String> _ids(dynamic value, int limit) {
  if (value is! List || value.length > limit) throw _invalid;
  final result = value.map(_id).toList();
  if (result.toSet().length != result.length) throw _invalid;
  return List.unmodifiable(result);
}

class InboxTask {
  final String id, runId, state;
  final List<String> resultMessageIds;
  final String? responseCommunicationId, controlRevision;
  InboxTask._(Json data)
    : id = _id(data['id']),
      runId = _id(data['runId']),
      controlRevision = _optionalId(data, 'controlRevision'),
      state = data['state'] is String && _states.contains(data['state'])
          ? data['state'] as String
          : throw _invalid,
      resultMessageIds = _ids(data['resultMessageIds'], 256),
      responseCommunicationId = _optionalId(data, 'responseCommunicationId');
}

class InboxDelivery {
  final String id, status;
  final String? agentId;
  final InboxTask? task;
  final String _kind, _communication, _thread;
  final int? _agentVersion;
  InboxDelivery._(
    Json data,
    this._kind,
    this._communication,
    this._thread,
    this._agentVersion,
    this.task,
  ) : id = _id(data['id']),
      agentId = _optionalId(data, 'agentId'),
      status = const {'delivered', 'read'}.contains(data['status'])
          ? data['status'] as String
          : throw _invalid;
}

class InboxRow {
  final String id, threadId, kind, body, createdAt, rootId;
  final String? senderAgentId, parentId, sourceMessageId, taskId;
  final List<String> recipientAgentIds;
  final bool recipientHuman;
  final List<InboxDelivery> deliveries;
  InboxRow._(
    Json c,
    this.senderAgentId,
    this.recipientAgentIds,
    List<InboxDelivery> deliveries,
  ) : id = _id(c['id']),
      threadId = _id(c['threadId']),
      rootId = _id(c['rootId']),
      kind = c['kind'] as String,
      body = c['body'] as String,
      createdAt = c['createdAt'] as String,
      recipientHuman = c['recipientHuman'] as bool,
      parentId = _optionalId(c, 'parentId'),
      sourceMessageId = _optionalId(c, 'sourceMessageId'),
      taskId = _optionalId(c, 'taskId'),
      deliveries = List.unmodifiable(deliveries);
}

class InboxDraft {
  final String body, kind;
  final List<String> agentIds;
  const InboxDraft._(this.body, this.kind, this.agentIds);
}

class InboxForwardSource {
  final String messageId, agentId, body, label;
  final String _runId, _participantId, _savedDigest;
  const InboxForwardSource._(
    this.messageId,
    this.agentId,
    this.body,
    this.label,
    this._runId,
    this._participantId,
    this._savedDigest,
  );

  bool _sameContent(InboxForwardSource other) =>
      messageId == other.messageId &&
      agentId == other.agentId &&
      _runId == other._runId &&
      _participantId == other._participantId &&
      _savedDigest == other._savedDigest;

  bool _same(InboxForwardSource other) =>
      label == other.label && _sameContent(other);
}

class InboxPending {
  final String body, kind;
  final List<String> agentIds;
  final InboxForwardSource? forwardSource;
  final String _thread, _key;
  final InboxDraft? _submittedDraft;
  bool _retryRefused = false;
  InboxPending._(
    this.body,
    this.kind,
    List<String> ids,
    this._thread,
    this._key,
    this._submittedDraft,
    this.forwardSource,
  ) : agentIds = List.unmodifiable(ids);
  Json get _payload => {
    'threadId': _thread,
    'kind': kind,
    if (forwardSource case final source?)
      'sourceMessageId': source.messageId
    else
      'body': body,
    'mentions': [
      for (final id in agentIds) {'kind': 'agent', 'agentId': id},
    ],
    'requestKey': _key,
  };
}

/// Room mailbox views use the active agency transport. Only explicit user
/// commands can write. Opening a page and room-event invalidations only read.
class AgencyInbox extends ChangeNotifier {
  static const pageSize = 25;
  final PersistInbox? persist;
  AgencyInbox({this.persist});
  AgencyApi? _api;
  Object? _bindingIdentity;
  String _room = '', _thread = '', _direction = 'inbox';
  String? _address;
  bool _connected = false,
      _open = false,
      _reading = false,
      _again = false,
      _disposed = false;
  // The mutation can outlive a page or room. Keep the lock through its actual
  // completion so a navigation cycle cannot submit the same intent twice.
  Object? _writing;
  int _generation = 0, _after = 0, _next = 0;
  bool _more = false, _fresh = false, _newestFirst = false;
  List<Json> _agents = const [], _models = const [];
  List<InboxRow> _items = const [];
  List<InboxForwardSource> _forwardSources = const [];
  InboxForwardSource? _forwardSource;
  final _pending = <(String, String), InboxPending>{};
  final _drafts = <(String, String), InboxDraft>{};
  String _error = '', _notice = '';

  String get namespace => _api?.namespace ?? '';
  Object? get bindingIdentity => _bindingIdentity;
  String get roomId => _room;
  String get threadId => _thread;
  String? get mailboxAgentId => _address;
  String get direction => _direction;
  String get error => _error;
  String get notice => _notice;
  List<InboxRow> get items => _items;
  List<Json> get agents => _agents;
  bool _draftReady = true;
  bool get draftReady => _draftReady;
  bool get connected => _connected && _api != null && isAgencyUuid(_room);
  bool get isOpen => _open;
  bool get busy => _reading || _writing != null;
  bool get hasMore => _more;
  bool get newestFirst => _newestFirst;
  bool get hasPrevious => _after != 0;
  InboxPending? get pending => _pending[(_room, _thread)];
  List<InboxForwardSource> get forwardSources =>
      connected ? _forwardSources : const [];
  InboxForwardSource? get forwardSource => connected ? _forwardSource : null;
  bool get canRetryPending {
    final intent = pending;
    return _ready && intent != null && _canDeliverIntent(intent);
  }

  bool get canDismissPendingForward {
    final intent = pending;
    return _ready &&
        intent != null &&
        intent.forwardSource != null &&
        !_canDeliverIntent(intent);
  }

  InboxDraft get draft =>
      _drafts[(_room, _thread)] ?? const InboxDraft._('', 'note', []);

  bool setForwardSource(String? id) {
    if (_disposed) return false;
    final source = id == null ? null : _eligibleSource(id);
    if (id != null && (!connected || source == null)) return false;
    if (identical(source, _forwardSource)) return true;
    _forwardSource = source;
    _notify();
    return true;
  }

  bool setDraft({String? body, String? kind, List<String>? agentIds}) {
    if (_disposed ||
        !_draftReady ||
        _api == null ||
        !isAgencyUuid(_room) ||
        !isAgencyUuid(_thread)) {
      return false;
    }
    final before = draft;
    final text = body ?? before.body;
    final type = kind ?? before.kind;
    final ids = agentIds ?? before.agentIds;
    if (text.length > _maxBodyLength ||
        !const {'note', 'work_request'}.contains(type) ||
        ids.length > 8 ||
        ids.toSet().length != ids.length ||
        !ids.every(isAgencyUuid)) {
      _error = 'A draft supports eight recipients and up to 24,000 characters.';
      _notify();
      return false;
    }
    if (text == before.body &&
        type == before.kind &&
        listEquals(ids, before.agentIds)) {
      return true;
    }
    final scope = (_room, _thread);
    if (text.isEmpty && type == 'note' && ids.isEmpty) {
      _drafts.remove(scope);
    } else {
      if (!_drafts.containsKey(scope) && _drafts.length >= 20) {
        _error = 'Send or clear an existing discussion draft before creating another.';
        _notify();
        return false;
      }
      _drafts[scope] = InboxDraft._(text, type, List.unmodifiable(ids));
    }
    _saveLater(scope);
    _notify();
    return true;
  }

  void clearDraft() {
    if (!_draftReady) return;
    final scope = (_room, _thread);
    if (_drafts.remove(scope) != null) {
      _saveLater(scope);
      _notify();
    }
  }

  InboxLocalState? _local((String, String) scope) {
    final draft = _drafts[scope], intent = _pending[scope];
    if (draft == null && intent == null) return null;
    return InboxLocalState._(scope.$1, scope.$2, draft, intent);
  }

  void _saveLater((String, String) scope) {
    final save = persist, api = _api;
    if (save != null && api != null) {
      unawaited(save(api, scope, _local(scope)));
    }
  }

  // The agency has retired a scope. Never revive its in-memory retry on a
  // later snapshot, even if the same identifiers become visible again.
  void forgetLocalState([(String, String)? scope]) {
    if (scope == null) {
      _drafts.clear();
      _pending.clear();
    } else {
      _drafts.remove(scope);
      _pending.remove(scope);
    }
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  void _resetPage() {
    ++_generation;
    _reading = _again = _fresh = _more = false;
    _after = _next = 0;
    _items = const [];
    _forwardSource = null;
    _error = _notice = '';
  }

  void bind(
    AgencyApi? api, {
    required String roomId,
    required String threadId,
    required List<Json> agents,
    required List<Json> models,
    required bool connected,
    bool newestFirst = false,
    InboxLocalState? restored,
    bool draftReady = true,
    List<Json> messages = const [],
    List<Json> runs = const [],
  }) {
    if (_disposed) return;
    _draftReady = draftReady;
    final changedApi = !identical(_api, api);
    final changedRoom = _room != roomId;
    final changedThread = _thread != threadId;
    final changedOnline = _connected != connected;
    final changedOrder = _newestFirst != newestFirst;
    _newestFirst = newestFirst;
    if (changedApi || changedRoom || changedThread || changedOrder) {
      _resetPage();
      _forwardSources = const [];
      if (changedApi) {
        _bindingIdentity = api == null ? null : Object();
        _pending.clear();
        _drafts.clear();
        _writing = null;
      }
      if (changedApi || changedRoom) {
        _address = null;
        _direction = 'inbox';
      }
    } else if (changedOnline && !connected) {
      ++_generation;
      _reading = _again = _fresh = false;
    }
    _api = api;
    _room = roomId;
    _thread = threadId;
    _connected = connected;
    final scope = (roomId, threadId);
    if (connected &&
        restored != null &&
        restored.roomId == roomId &&
        restored.threadId == threadId &&
        !_drafts.containsKey(scope) &&
        !_pending.containsKey(scope)) {
      if (restored._draft case final draft?) _drafts[scope] = draft;
      if (restored._pending case final intent?) _pending[scope] = intent;
    }
    final uniqueAgents = <String, Json>{};
    final seen = <String>{};
    for (final a in agents) {
      final id = a['id'],
          label = a['label'],
          version = a['version'],
          model = a['modelId'];
      if (a['roomId'] != roomId || !isAgencyUuid(id)) continue;
      if (!seen.add(id)) {
        uniqueAgents.remove(id);
        continue;
      }
      if (label is! String ||
          label.trim().isEmpty ||
          label.length > 80 ||
          version is! int ||
          version < 1 ||
          model is! String ||
          model.isEmpty ||
          model.length > 80 ||
          a['enabled'] is! bool) {
        continue;
      }
      uniqueAgents[id] = Map.unmodifiable({
        'id': id,
        'roomId': roomId,
        'label': label,
        'version': version,
        'modelId': model,
        'enabled': a['enabled'],
      });
    }
    _agents = List.unmodifiable(uniqueAgents.values);
    _models = List.unmodifiable(
      models.map((m) => Map<String, dynamic>.unmodifiable(m)),
    );
    _projectForwardSources(messages, runs);
    final lostAddress =
        _address != null && _agent(_address) == null && connected;
    if (lostAddress) {
      _resetPage();
      _address = null;
    }
    _notify();
    if (changedApi ||
        changedRoom ||
        changedThread ||
        changedOrder ||
        changedOnline ||
        lostAddress) {
      invalidate();
    }
  }

  Json? _agent(String? id) => _agents.where((a) => a['id'] == id).firstOrNull;

  InboxForwardSource? _eligibleSource(String id) =>
      _forwardSources.where((source) => source.messageId == id).firstOrNull;

  Map<String, Json> _uniqueById(List<Json> input) {
    final rows = <String, Json>{};
    final seen = <String>{};
    for (final row in input) {
      final id = row['id'];
      if (!isAgencyUuid(id)) continue;
      if (seen.add(id)) {
        rows[id] = row;
      } else {
        rows.remove(id);
      }
    }
    return rows;
  }

  void _projectForwardSources(List<Json> messages, List<Json> runs) {
    if (!connected || !isAgencyUuid(_thread)) {
      _forwardSources = const [];
      _forwardSource = null;
      return;
    }
    final previouslyEligible = {
      for (final source in _forwardSources) source.messageId: source,
    };
    final retained = {
      _forwardSource?.messageId,
      pending?.forwardSource?.messageId,
    };
    final runsById = _uniqueById(runs);
    final choices = <InboxForwardSource>[];
    for (final message in _uniqueById(messages).values.toList().reversed) {
      final id = message['id'] as String;
      if (choices.length >= _maxForwardSources && !retained.contains(id)) {
        continue;
      }
      final agentId = message['agentId'],
          runId = message['runId'],
          participantId = message['participantId'],
          content = message['content'];
      if (message['roomId'] != _room ||
          message['threadId'] != _thread ||
          message['origin'] != 'agent' ||
          message['status'] != 'complete' ||
          !isAgencyUuid(agentId) ||
          !isAgencyUuid(runId) ||
          participantId is! String ||
          _participantId.matchAsPrefix(participantId)?.end !=
              participantId.length ||
          content is! String) {
        continue;
      }
      final agent = _agent(agentId);
      final run = runsById[runId];
      final participants = run?['participants'];
      if (agent == null ||
          run == null ||
          run['roomId'] != _room ||
          run['threadId'] != _thread ||
          run['state'] != 'completed' ||
          participants is! List) {
        continue;
      }
      final author = participants
          .whereType<Json>()
          .where((participant) => participant['id'] == participantId)
          .singleOrNull;
      if (author == null || author['agentId'] != agentId) continue;
      final source = InboxForwardSource._(
        id,
        agentId,
        content.length <= _maxBodyLength
            ? content
            : content.substring(0, _maxBodyLength),
        agent['label'] as String,
        runId,
        participantId,
        sha256.convert(utf8.encode(jsonEncode(content))).toString(),
      );
      final previous = previouslyEligible[id];
      choices.add(
        previous != null && previous._same(source) ? previous : source,
      );
    }
    _forwardSources = List.unmodifiable(choices);
    if (!choices.any((source) => identical(source, _forwardSource))) {
      _forwardSource = null;
    }
  }

  bool _mockAgent(InboxDelivery d) {
    final a = _agent(d.agentId);
    if (a == null ||
        d._agentVersion == null ||
        d._agentVersion < 1 ||
        a['enabled'] != true ||
        a['version'] != d._agentVersion) {
      return false;
    }
    final model = _models.where((m) => m['id'] == a['modelId']).singleOrNull;
    return model != null &&
        model['provider'] == 'mock' &&
        model['enabled'] == true;
  }

  Future<void> open({String? agentId, String direction = 'inbox'}) async {
    if (_disposed) return;
    final keepOfflinePage =
        !connected && _address == agentId && _direction == direction;
    final cached = keepOfflinePage ? _items : const <InboxRow>[];
    _resetPage();
    _open = false;
    if (!const {'inbox', 'outbox'}.contains(direction) ||
        (agentId != null && _agent(agentId) == null)) {
      _error = 'Select an address in this workspace.';
      _notify();
      return;
    }
    _address = agentId;
    _direction = direction;
    _open = true;
    _items = cached;
    _notify();
    await refresh();
  }

  void closeMailbox() {
    if (_disposed) return;
    _open = false;
    _forwardSource = null;
    ++_generation;
    _reading = _again = _fresh = false;
    _error = _notice = '';
    _notify();
  }

  void invalidate() {
    if (!_open || !connected || _disposed) return;
    if (busy) {
      _again = true;
      return;
    }
    unawaited(refresh());
  }

  Future<void> nextPage() async {
    if (!_open || !connected || busy || !_fresh || !_more) return;
    _after = _next;
    _items = const [];
    await refresh();
  }

  Future<void> firstPage() async {
    if (!_open || !connected || busy) return;
    _after = 0;
    _items = const [];
    await refresh();
  }

  static String _safeError(Object e, String fallback) {
    if (e is AgencyException) {
      if (e.status == 401) return 'Session unavailable. Sign in again.';
      if (e.status == 403) return 'The agency refused this mailbox action.';
    }
    return fallback;
  }

  Future<void> refresh() async {
    if (!_open || !connected || _disposed) return;
    if (busy) {
      _again = true;
      return;
    }
    final generation = _generation;
    final api = _api!;
    _reading = true;
    _fresh = false;
    _error = '';
    _notify();
    try {
      final path = Uri(
        path: '/api/rooms/$_room/communications',
        queryParameters: {
          'agentId': ?_address,
          'direction': _direction,
          if (_newestFirst) 'order': 'newest',
          'after': '$_after',
          'limit': '$pageSize',
        },
      ).toString();
      final page = await api.request(
        path,
        strictJsonBytes: api.authenticated ? AgencyApi.maxResponseBytes : null,
      );
      if (_generation != generation) return;
      if (page is! Json ||
          (_newestFirst
              ? page['order'] != 'newest'
              : page.containsKey('order')) ||
          page['items'] is! List ||
          page['limit'] != pageSize ||
          page['hasMore'] is! bool) {
        throw _invalid;
      }
      final raw = page['items'] as List;
      if (raw.length > pageSize ||
          page['hasMore'] == true && raw.length != pageSize) {
        throw _invalid;
      }
      var cursor = _after;
      final result = <InboxRow>[];
      final ids = <String>{},
          deliveryIds = <String>{},
          taskIds = <String>{},
          runIds = <String>{};
      for (final entry in raw) {
        if (entry is! Json) throw _invalid;
        final next = entry['cursor'];
        if (next is! int ||
            next <= 0 ||
            (_newestFirst ? cursor != 0 && next >= cursor : next <= cursor)) {
          throw _invalid;
        }
        cursor = next;
        final row = _parse(entry);
        if (!ids.add(row.id)) throw _invalid;
        for (final delivery in row.deliveries) {
          final task = delivery.task;
          if (!deliveryIds.add(delivery.id) ||
              task != null &&
                  (!taskIds.add(task.id) || !runIds.add(task.runId))) {
            throw _invalid;
          }
        }
        result.add(row);
      }
      if (page['nextCursor'] is! int || page['nextCursor'] != cursor) {
        throw _invalid;
      }
      _items = List.unmodifiable(result);
      _next = cursor;
      _more = page['hasMore'] as bool;
      _fresh = true;
    } catch (e) {
      if (_generation == generation) {
        _error = _safeError(
          e,
          'Could not refresh the mailbox. Refresh to try again.',
        );
      }
    } finally {
      if (_generation == generation) {
        _reading = false;
        await _finish();
      }
    }
  }

  Future<void> _finish() async {
    _notify();
    if (_again && !busy) {
      _again = false;
      await refresh();
    }
  }

  InboxRow _parse(Json entry) {
    final c = entry['communication'],
        ds = entry['deliveries'],
        ts = entry['tasks'];
    if (c is! Json ||
        c['roomId'] != _room ||
        ds is! List ||
        ts is! List ||
        ds.length > 9 ||
        ts.length > ds.length ||
        !const {'note', 'work_request', 'result'}.contains(c['kind']) ||
        c['body'] is! String ||
        (c['body'] as String).length > _maxBodyLength ||
        c['createdAt'] is! String ||
        (c['createdAt'] as String).length > 40 ||
        DateTime.tryParse(c['createdAt']) == null ||
        c['recipientHuman'] is! bool) {
      throw _invalid;
    }
    final thread = _id(c['threadId']), id = _id(c['id']);
    final recipients = _ids(c['recipientAgentIds'], 8);
    final sender = c['sender'];
    if (sender is! Json || !const {'human', 'agent'}.contains(sender['kind'])) {
      throw _invalid;
    }
    final senderId = sender['kind'] == 'agent' ? _id(sender['agentId']) : null;
    if (senderId != null) _id(sender['messageId']);
    final expected = <String?>{
      ...recipients,
      if (c['recipientHuman'] == true) null,
    };
    if (expected.isEmpty ||
        (_direction == 'outbox'
            ? senderId != _address
            : !expected.contains(_address))) {
      throw _invalid;
    }
    final seenDeliveries = <String>{};
    final tasks = <String, Json>{};
    for (final t in ts) {
      if (t is! Json) throw _invalid;
      final key = _id(t['id']);
      if (tasks.containsKey(key)) throw _invalid;
      tasks[key] = t;
    }
    final deliveries = <InboxDelivery>[];
    for (final d in ds) {
      if (d is! Json ||
          d['roomId'] != _room ||
          d['threadId'] != thread ||
          d['communicationId'] != id ||
          !seenDeliveries.add(_id(d['id']))) {
        throw _invalid;
      }
      final address = _optionalId(d, 'agentId');
      if (!expected.remove(address)) throw _invalid;
      final taskId = _optionalId(d, 'taskId');
      final t = tasks.remove(taskId);
      if (taskId != null &&
          (t == null ||
              t['deliveryId'] != d['id'] ||
              t['roomId'] != _room ||
              t['communicationId'] != id ||
              t['threadId'] != thread ||
              address == null ||
              t['agentId'] != address)) {
        throw _invalid;
      }
      final version = _agent(address)?['version'];
      deliveries.add(
        InboxDelivery._(
          d,
          c['kind'],
          id,
          thread,
          version is int && version > 0 ? version : null,
          t == null ? null : InboxTask._(t),
        ),
      );
    }
    if (expected.isNotEmpty || tasks.isNotEmpty) throw _invalid;
    return InboxRow._(c, senderId, recipients, deliveries);
  }

  bool get _ready => _open && connected && !busy && !_disposed;
  bool _current(InboxDelivery d) =>
      _ready &&
      _fresh &&
      (_direction == 'outbox' || _address == d.agentId) &&
      _items.any((row) => row.deliveries.contains(d));
  bool canRead(InboxDelivery d) => _current(d) && d.status != 'read';
  bool canActivate(InboxDelivery d) =>
      _current(d) &&
      d.task == null &&
      d._kind == 'work_request' &&
      d._agentVersion != null &&
      _mockAgent(d);

  InboxDelivery? _taskDelivery(InboxTask t) {
    for (final row in _items) {
      for (final d in row.deliveries) {
        if (identical(d.task, t)) return d;
      }
    }
    return null;
  }

  bool canControl(InboxTask t, String action) {
    final d = _taskDelivery(t);
    if (d == null || !_current(d) || !_mockAgent(d)) return false;
    return switch (action) {
      'pause' => const {
        'queued',
        'running',
        'waiting_approval',
      }.contains(t.state),
      'resume' => const {
        'paused',
        'interrupted',
        'waiting_approval',
      }.contains(t.state),
      'cancel' => !const {
        'completed',
        'failed',
        'cancelled',
        'blocked',
      }.contains(t.state),
      _ => false,
    };
  }

  Future<void> markRead(InboxDelivery d) async {
    if (!canRead(d)) return;
    await _write(
      'deliveries/${d.id}/read',
      {},
      (r) =>
          r['id'] == d.id &&
          r['roomId'] == _room &&
          r['threadId'] == d._thread &&
          r['communicationId'] == d._communication &&
          r['agentId'] == d.agentId &&
          r['status'] == 'read',
      'Delivery marked read.',
    );
  }

  Future<void> activate(InboxDelivery d) async {
    if (!canActivate(d)) return;
    await _write(
      'deliveries/${d.id}/activate',
      {'expectedAgentVersion': d._agentVersion},
      (r) => _matchesTask(r, d),
      'Work request activated.',
      target: d,
    );
  }

  bool _matchesTask(Json r, InboxDelivery d) =>
      isAgencyUuid(r['id']) &&
      isAgencyUuid(r['runId']) &&
      r['roomId'] == _room &&
      r['threadId'] == d._thread &&
      r['deliveryId'] == d.id &&
      r['agentId'] == d.agentId &&
      r['communicationId'] == d._communication &&
      _states.contains(r['state']);
  Future<void> control(InboxTask task, String action) async {
    if (!canControl(task, action)) return;
    final d = _taskDelivery(task)!;
    await _write(
      'tasks/${task.id}/control',
      {
        'action': action,
        if (task.controlRevision != null)
          'expectedControlRevision': task.controlRevision,
      },
      (r) =>
          _matchesTask(r, d) && r['id'] == task.id && r['runId'] == task.runId,
      'Task action confirmed.',
      target: d,
      controlling: task,
    );
  }

  bool _ownsWrite(AgencyApi api, int generation, Object operation) =>
      !_disposed &&
      identical(api, _api) &&
      generation == _generation &&
      identical(_writing, operation) &&
      connected &&
      _open;

  Future<void> _write(
    String route,
    Json body,
    bool Function(Json) accepts,
    String success, {
    InboxDelivery? target,
    InboxTask? controlling,
  }) async {
    final generation = _generation;
    final operation = Object();
    final api = _api!;
    _writing = operation;
    _fresh = false;
    _notice = _error = '';
    _notify();
    try {
      final r = await api.request(
        '/api/rooms/$_room/$route',
        method: 'POST',
        body: body,
        strictJsonBytes: api.authenticated ? 32768 : null,
        assertRequestCurrent: () {
          if (!_ownsWrite(api, generation, operation) ||
              (target != null && !_mockAgent(target))) {
            throw const AgencyException('Mailbox action is no longer current.');
          }
        },
      );
      if (generation != _generation) return;
      if (r is! Json || !accepts(r)) throw _invalid;
      _notice = success;
      _again = true;
    } catch (e) {
      if (generation == _generation) {
        _error = controlling != null && e is AgencyException && e.status == 409
            ? 'Task changed. Refresh the mailbox and review its current state.'
            : _safeError(
                e,
                'Could not confirm the action. Refresh the mailbox before trying again.',
              );
        _again = false;
      }
    } finally {
      if (identical(_writing, operation)) {
        _writing = null;
        await _finish();
      }
    }
  }

  Future<bool> send({
    required String body,
    required String kind,
    required List<String> agentIds,
  }) async {
    if (!_ready || !isAgencyUuid(_thread) || pending != null) return false;
    final text = body.trim();
    if (text.isEmpty ||
        text.length > _maxBodyLength ||
        !const {'note', 'work_request'}.contains(kind) ||
        !_validRecipients(agentIds)) {
      _error = 'Select up to eight current workspace agents and enter a message of up to 24,000 characters.';
      _notify();
      return false;
    }
    final currentDraft = _drafts[(_room, _thread)];
    final matchingDraft =
        currentDraft != null &&
        currentDraft.body.trim() == text &&
        currentDraft.kind == kind &&
        listEquals(currentDraft.agentIds, agentIds);
    return _startDelivery(
      text,
      kind,
      agentIds,
      submittedDraft: matchingDraft ? currentDraft : null,
    );
  }

  Future<bool> forward(
    InboxForwardSource reviewed, {
    required String kind,
    required List<String> agentIds,
  }) async {
    if (!_ready || pending != null || !identical(forwardSource, reviewed)) {
      _error = _forwardChanged.message;
      _notify();
      return false;
    }
    if (!const {'note', 'work_request'}.contains(kind) ||
        !_validRecipients(agentIds)) {
      _error = 'Select up to eight current workspace agents to receive the saved response.';
      _notify();
      return false;
    }
    return _startDelivery(reviewed.body, kind, agentIds, reviewed: reviewed);
  }

  bool _validRecipients(List<String> agentIds) =>
      agentIds.isNotEmpty &&
      agentIds.length <= 8 &&
      agentIds.toSet().length == agentIds.length &&
      agentIds.every((id) => _agent(id) != null);

  bool _canDeliverIntent(InboxPending intent) {
    final original = intent.forwardSource;
    if (original == null) return true;
    if (intent._retryRefused) return false;
    final current = _eligibleSource(original.messageId);
    return current != null &&
        current._sameContent(original) &&
        _validRecipients(intent.agentIds);
  }

  Future<bool> _startDelivery(
    String body,
    String kind,
    List<String> agentIds, {
    InboxDraft? submittedDraft,
    InboxForwardSource? reviewed,
  }) async {
    if (!_draftReady) return false;
    if (_pending.length >= 20) {
      _error = 'Resolve an earlier delivery before sending another message.';
      _notify();
      return false;
    }
    final random = Random.secure();
    final key = List.generate(
      20,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    final intent = InboxPending._(
      body,
      kind,
      agentIds,
      _thread,
      key,
      submittedDraft,
      reviewed,
    );
    _pending[(_room, _thread)] = intent;
    return _send(intent, initial: true);
  }

  Future<bool> retrySend() async {
    final intent = pending;
    if (!canRetryPending || intent == null) return false;
    return _send(intent);
  }

  bool dismissPendingForward(InboxPending intent) {
    if (!identical(pending, intent) || !canDismissPendingForward) {
      return false;
    }
    _pending.remove((_room, _thread));
    _saveLater((_room, _thread));
    _forwardSource = null;
    _error = '';
    _notice = 'Local retry cleared. Check Outbox for any earlier delivery.';
    _notify();
    return true;
  }

  bool _matchesSender(Json receipt, InboxForwardSource? original) {
    final sender = receipt['sender'];
    if (sender is! Json) return false;
    if (original == null) return sender['kind'] == 'human';
    return sender['kind'] == 'agent' &&
        sender['agentId'] == original.agentId &&
        sender['messageId'] == original.messageId &&
        receipt['sourceMessageId'] == original.messageId &&
        isAgencyUuid(receipt['rootId']);
  }

  Future<bool> _send(InboxPending intent, {bool initial = false}) async {
    final initialForward = initial && intent.forwardSource != null;
    final scope = (_room, _thread);
    final generation = _generation;
    final api = _api!;
    final operation = Object();
    final original = intent.forwardSource;
    void assertDeliveryCurrent() {
      if (!_ownsWrite(api, generation, operation) ||
          !identical(_pending[scope], intent) ||
          !_canDeliverIntent(intent) ||
          (initialForward && !identical(forwardSource, original))) {
        if (original != null) throw _forwardChanged;
        throw const AgencyException('Mailbox selection changed.');
      }
    }

    _writing = operation;
    _notice = _error = '';
    _notify();
    try {
      final save = persist;
      if (save != null) {
        assertDeliveryCurrent();
        if (!await save(api, scope, _local(scope))) {
          if (initial && identical(_pending[scope], intent)) {
            _pending.remove(scope);
            _saveLater(scope);
          }
          if (generation == _generation) {
            _error = 'Could not save the delivery securely. Nothing was sent. Check local storage and try again.';
          }
          return false;
        }
        // Navigation or suspension during the disk write cancels transport.
        assertDeliveryCurrent();
      }
      final r = original == null
          ? await api.request(
              '/api/rooms/${scope.$1}/communications',
              method: 'POST',
              body: intent._payload,
              assertRequestCurrent: assertDeliveryCurrent,
            )
          : await api.sendReviewedCommunication(
              scope.$1,
              intent._payload,
              assertReviewCurrent: assertDeliveryCurrent,
            );
      if (r is! Json ||
          !isAgencyUuid(r['id']) ||
          r['roomId'] != scope.$1 ||
          r['threadId'] != scope.$2 ||
          r['body'] != intent.body ||
          r['kind'] != intent.kind ||
          !_matchesSender(r, original) ||
          r['recipientHuman'] != false ||
          !listEquals(_ids(r['recipientAgentIds'], 8), intent.agentIds)) {
        throw _invalid;
      }
      if (identical(_pending[scope], intent)) {
        _pending.remove(scope);
        if (intent._submittedDraft != null &&
            identical(_drafts[scope], intent._submittedDraft)) {
          _drafts.remove(scope);
        }
        _saveLater(scope);
      }
      if (generation != _generation) return false;
      if (original != null && identical(forwardSource, original)) {
        _forwardSource = null;
      }
      _notice = 'Message delivered to the addressed inboxes.';
      _again = true;
      return true;
    } catch (e) {
      final refused =
          original != null &&
          e is AgencyException &&
          const {400, 404, 409}.contains(e.status);
      if (refused && !initialForward && identical(_pending[scope], intent)) {
        intent._retryRefused = true;
        _saveLater(scope);
      }
      if (initialForward &&
          (identical(e, _forwardChanged) || refused) &&
          identical(_pending[scope], intent)) {
        _pending.remove(scope);
        _saveLater(scope);
      }
      if (generation == _generation) {
        if (identical(e, _forwardChanged) || refused) {
          _forwardSource = null;
          _error = identical(e, _forwardChanged)
              ? _forwardChanged.message
              : initialForward
              ? 'The agency refused this saved response. Review the current response before forwarding.'
              : 'The agency refused the retry. Check Outbox for any earlier delivery.';
        } else {
          _error = _safeError(
            e,
            'Delivery could not be confirmed. Retry the original message to check its delivery.',
          );
        }
      }
      return false;
    } finally {
      if (identical(_writing, operation)) {
        _writing = null;
        await _finish();
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _bindingIdentity = null;
    ++_generation;
    _api = null;
    _items = const [];
    _forwardSources = const [];
    _forwardSource = null;
    _pending.clear();
    _drafts.clear();
    super.dispose();
  }
}
