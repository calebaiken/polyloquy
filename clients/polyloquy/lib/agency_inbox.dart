import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';

import 'agency_api.dart';
import 'agency_pairing.dart' show isAgencyUuid;

const _invalid = AgencyException(
  'The agency mailbox response could not be verified.',
);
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
  final String? responseCommunicationId;
  InboxTask._(Json data)
    : id = _id(data['id']),
      runId = _id(data['runId']),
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

class InboxPending {
  final String body, kind;
  final List<String> agentIds;
  final String _thread, _key;
  final InboxDraft? _submittedDraft;
  InboxPending._(
    this.body,
    this.kind,
    List<String> ids,
    this._thread,
    this._key,
    this._submittedDraft,
  ) : agentIds = List.unmodifiable(ids);
  Json get _payload => {
    'threadId': _thread,
    'kind': kind,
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
  bool _more = false, _fresh = false;
  List<Json> _agents = const [], _models = const [];
  List<InboxRow> _items = const [];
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
  bool get connected => _connected && _api != null && isAgencyUuid(_room);
  bool get isOpen => _open;
  bool get busy => _reading || _writing != null;
  bool get hasMore => _more;
  bool get hasPrevious => _after != 0;
  InboxPending? get pending => _pending[(_room, _thread)];
  InboxDraft get draft =>
      _drafts[(_room, _thread)] ?? const InboxDraft._('', 'note', []);

  bool setDraft({String? body, String? kind, List<String>? agentIds}) {
    if (_disposed ||
        _api == null ||
        !isAgencyUuid(_room) ||
        !isAgencyUuid(_thread)) {
      return false;
    }
    final before = draft;
    final text = body ?? before.body;
    final type = kind ?? before.kind;
    final ids = agentIds ?? before.agentIds;
    if (text.length > 24000 ||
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
    _notify();
    return true;
  }

  void clearDraft() {
    if (_drafts.remove((_room, _thread)) != null) _notify();
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  void _resetPage() {
    ++_generation;
    _reading = _again = _fresh = _more = false;
    _after = _next = 0;
    _items = const [];
    _error = _notice = '';
  }

  void bind(
    AgencyApi? api, {
    required String roomId,
    required String threadId,
    required List<Json> agents,
    required List<Json> models,
    required bool connected,
  }) {
    if (_disposed) return;
    final changedApi = !identical(_api, api);
    final changedRoom = _room != roomId;
    final changedThread = _thread != threadId;
    final changedOnline = _connected != connected;
    if (changedApi || changedRoom || changedThread) {
      _resetPage();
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
        changedOnline ||
        lostAddress) {
      invalidate();
    }
  }

  Json? _agent(String? id) => _agents.where((a) => a['id'] == id).firstOrNull;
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
        if (entry is! Json ||
            entry['cursor'] is! int ||
            entry['cursor'] <= cursor) {
          throw _invalid;
        }
        cursor = entry['cursor'] as int;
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
        (c['body'] as String).length > 24000 ||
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
      {'action': action},
      (r) =>
          _matchesTask(r, d) && r['id'] == task.id && r['runId'] == task.runId,
      'Task action confirmed.',
    );
  }

  Future<void> _write(
    String route,
    Json body,
    bool Function(Json) accepts,
    String success,
  ) async {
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
      );
      if (generation != _generation) return;
      if (r is! Json || !accepts(r)) throw _invalid;
      _notice = success;
      _again = true;
    } catch (e) {
      if (generation == _generation) {
        _error = _safeError(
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
        text.length > 24000 ||
        !const {'note', 'work_request'}.contains(kind) ||
        agentIds.isEmpty ||
        agentIds.length > 8 ||
        agentIds.toSet().length != agentIds.length ||
        agentIds.any((id) => _agent(id) == null)) {
      _error = 'Select up to eight current workspace agents and enter a message of up to 24,000 characters.';
      _notify();
      return false;
    }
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
    final currentDraft = _drafts[(_room, _thread)];
    final matchingDraft =
        currentDraft != null &&
        currentDraft.body.trim() == text &&
        currentDraft.kind == kind &&
        listEquals(currentDraft.agentIds, agentIds);
    final intent = InboxPending._(
      text,
      kind,
      agentIds,
      _thread,
      key,
      matchingDraft ? currentDraft : null,
    );
    _pending[(_room, _thread)] = intent;
    return _send(intent);
  }

  Future<bool> retrySend() async {
    final intent = pending;
    return _ready && intent != null ? _send(intent) : false;
  }

  Future<bool> _send(InboxPending intent) async {
    final scope = (_room, _thread);
    final generation = _generation;
    final operation = Object();
    _writing = operation;
    _notice = _error = '';
    _notify();
    try {
      final r = await _api!.request(
        '/api/rooms/${scope.$1}/communications',
        method: 'POST',
        body: intent._payload,
      );
      final sender = r is Json ? r['sender'] : null;
      if (r is! Json ||
          !isAgencyUuid(r['id']) ||
          r['roomId'] != scope.$1 ||
          r['threadId'] != scope.$2 ||
          r['body'] != intent.body ||
          r['kind'] != intent.kind ||
          sender is! Json ||
          sender['kind'] != 'human' ||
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
      }
      if (generation != _generation) return false;
      _notice = 'Message delivered to the addressed inboxes.';
      _again = true;
      return true;
    } catch (e) {
      if (generation == _generation) {
        _error = _safeError(
          e,
          'Delivery could not be confirmed. Retry the original message to check its delivery.',
        );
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
    _pending.clear();
    _drafts.clear();
    super.dispose();
  }
}
