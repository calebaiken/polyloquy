import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'agency_pairing.dart' show isAgencyUuid;
import 'native_enrollment.dart' show hasBindingJsonType;
import 'session_authorization.dart';

typedef Json = Map<String, dynamic>;

const _syncProtocolVersion = 1;
const _syncVersionParameter = 'protocolVersion';
const _syncVersionHeader = 'x-polyloquy-sync-version';
const _unsupportedSyncVersion = AgencyException(
  'Unsupported synchronization protocol version',
  HttpStatus.notAcceptable,
);

final _approvalDigest = RegExp(r'^[0-9a-f]{64}$');
// The agency sends a heartbeat every 15 seconds.
const _eventIdleTimeout = Duration(seconds: 45);

bool isApprovalDigest(Object? value) =>
    value is String && value.length == 64 && _approvalDigest.hasMatch(value);

dynamic _decodeUniqueJson(String text) {
  // JSON decoding retains only the last duplicate member. Every unquoted
  // colon belongs to one object member in valid JSON, including nested maps.
  var fields = 0, depth = 0;
  var quoted = false;
  for (var i = 0; i < text.length; i++) {
    final c = text.codeUnitAt(i);
    if (quoted) {
      if (c == 0x5c) {
        i++;
      } else if (c == 0x22) {
        quoted = false;
      }
    } else if (c == 0x22) {
      quoted = true;
    } else if (c == 0x3a) {
      fields++;
    } else if (c == 0x7b || c == 0x5b) {
      if (++depth > 8) throw const FormatException();
    } else if (c == 0x7d || c == 0x5d) {
      depth--;
    }
  }
  final value = jsonDecode(text);
  int survivingFields(dynamic item) {
    if (item is List) {
      return item.fold<int>(
        0,
        (total, child) => total + survivingFields(child),
      );
    }
    if (item is Map) {
      return item.values.fold<int>(
        item.length,
        (total, child) => total + survivingFields(child),
      );
    }
    return 0;
  }

  if (fields != survivingFields(value)) throw const FormatException();
  return value;
}

class AgencyException implements Exception {
  final String message;
  final int? status;
  const AgencyException(this.message, [this.status]);
  @override
  String toString() => message;
}

/// Development transport stays loopback-only; secure connections require the
/// separate trusted pairing and verified native-session authorization path.
/// Nothing in this class stores provider keys, schedules work or retries writes.
class AgencyApi {
  final Uri origin;
  final HttpClient _client;
  final AgencyAuthorization? _authorization;
  final String? _authNamespace;
  final Object? _authContext;
  final Set<HttpClient> _eventClients = {};
  final Map<HttpClient, Completer<void>> _eventSignals = {};
  bool _closed = false;
  static const maxResponseBytes = 4 * 1024 * 1024;

  AgencyApi(String address, {HttpClient? client})
    : origin = _validateOrigin(address),
      _authorization = null,
      _authNamespace = null,
      _authContext = null,
      _client = client ?? HttpClient() {
    _client.connectionTimeout = const Duration(seconds: 10);
    _client.idleTimeout = const Duration(seconds: 10);
  }

  AgencyApi.secure(AgencyAuthorization authorization, {HttpClient? client})
    : origin = authorization.pairing.origin,
      _authorization = authorization,
      _authNamespace = authorization.pairing.namespace,
      _authContext = authorization.authorizationContext,
      _client = client ?? HttpClient() {
    _client.connectionTimeout = const Duration(seconds: 10);
    _client.idleTimeout = const Duration(seconds: 10);
  }
  String get namespace => _authNamespace ?? origin.toString();
  bool get authenticated => _authorization != null;
  Future<AuthorizationStamp?> _authorize() async {
    final authorization = _authorization;
    if (authorization == null) return null;
    void check() {
      if (_closed ||
          authorization.pairing.namespace != _authNamespace ||
          authorization.authorizationContext != _authContext) {
        throw const AgencyException(
          'Agency connection changed; reconnect deliberately',
        );
      }
    }

    check();
    final stamp = await authorization.authorize();
    check();
    stamp.assertCurrent();
    return AuthorizationStamp(
      Map<String, String>.unmodifiable(stamp.headers),
      () {
        check();
        stamp.assertCurrent();
      },
    );
  }

  static Uri _validateOrigin(String address) {
    final value = Uri.tryParse(address);
    if (value == null ||
        value.scheme != 'http' ||
        !['127.0.0.1', 'localhost', '::1'].contains(value.host) ||
        value.userInfo.isNotEmpty ||
        value.hasQuery ||
        value.hasFragment ||
        (value.path.isNotEmpty && value.path != '/') ||
        !value.hasPort) {
      throw const AgencyException(
        'This development prototype accepts an explicit HTTP loopback origin and port only. Remote pairing requires E1.',
      );
    }
    return value.replace(path: '/');
  }

  Future<dynamic> request(
    String path, {
    String method = 'GET',
    Json? body,
    int? strictJsonBytes,
  }) => _request(
    path,
    method: method,
    body: body,
    strictJsonBytes: strictJsonBytes,
  );

  Future<dynamic> updateAgentProfile(
    String room,
    String agentId,
    Json changes, {
    required void Function() assertRequestCurrent,
  }) {
    if (!isAgencyUuid(room) || !isAgencyUuid(agentId)) {
      throw const AgencyException('Invalid agent profile scope');
    }
    return _request(
      '/api/rooms/$room/agents/$agentId',
      method: 'PATCH',
      body: changes,
      strictJsonBytes: authenticated ? 64 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
  }

  Future<Json> searchRoomHistory(
    String room, {
    required String query,
    String scope = 'all',
    String? threadId,
    String? agentId,
    String? cursor,
    int limit = 20,
    required void Function() assertRequestCurrent,
  }) async {
    final trimmed = query.trim();
    if (!isAgencyUuid(room) ||
        trimmed.isEmpty ||
        trimmed.length > 200 ||
        !const {
          'all',
          'messages',
          'threads',
          'artifacts',
          'communications',
          'objectives',
          'project_evidence',
          'monitor_proposals',
        }.contains(scope) ||
        (threadId != null && !isAgencyUuid(threadId)) ||
        (agentId != null && !isAgencyUuid(agentId)) ||
        (cursor != null && (cursor.isEmpty || cursor.length > 256)) ||
        limit < 1 ||
        limit > 50) {
      throw const AgencyException('Invalid search query');
    }
    final path = Uri(
      path: '/api/rooms/$room/search',
      queryParameters: {
        'q': trimmed,
        'scope': scope,
        'limit': '$limit',
        'threadId': ?threadId,
        'agentId': ?agentId,
        'cursor': ?cursor,
      },
    ).toString();
    final response = await _request(
      path,
      method: 'GET',
      strictJsonBytes: authenticated ? 512 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        response['roomId'] != room ||
        response['hits'] is! List ||
        response['hasMore'] is! bool) {
      throw const AgencyException('Invalid search response');
    }
    return response;
  }

  Future<Json> createObjective(
    String room,
    Json payload, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room)) {
      throw const AgencyException('Invalid objective scope');
    }
    final response = await _request(
      '/api/rooms/$room/objectives',
      method: 'POST',
      body: payload,
      strictJsonBytes: authenticated ? 128 * 1024 : null,
      expectedSuccess: 201,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        !isAgencyUuid(response['id']) ||
        response['roomId'] != room ||
        response['version'] is! int ||
        (response['version'] as int) < 1) {
      throw const AgencyException('Invalid objective receipt');
    }
    return response;
  }

  Future<Json> updateObjective(
    String room,
    String objectiveId,
    Json changes, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room) || !isAgencyUuid(objectiveId)) {
      throw const AgencyException('Invalid objective scope');
    }
    final response = await _request(
      '/api/rooms/$room/objectives/$objectiveId',
      method: 'PATCH',
      body: changes,
      strictJsonBytes: authenticated ? 128 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        response['id'] != objectiveId ||
        response['roomId'] != room ||
        response['version'] is! int ||
        (response['version'] as int) < 1) {
      throw const AgencyException('Invalid objective receipt');
    }
    return response;
  }

  Future<Json> objectiveDetail(
    String room,
    String objectiveId, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room) || !isAgencyUuid(objectiveId)) {
      throw const AgencyException('Invalid objective scope');
    }
    final response = await _request(
      '/api/rooms/$room/objectives/$objectiveId',
      method: 'GET',
      strictJsonBytes: authenticated ? 256 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        response['objective'] is! Json ||
        response['objective']['id'] != objectiveId ||
        response['objective']['roomId'] != room ||
        response['evidence'] is! List) {
      throw const AgencyException('Invalid objective detail response');
    }
    return response;
  }

  Future<Json> createProjectBinding(
    String room,
    Json payload, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room)) {
      throw const AgencyException('Invalid project scope');
    }
    final response = await _request(
      '/api/rooms/$room/projects',
      method: 'POST',
      body: payload,
      strictJsonBytes: authenticated ? 128 * 1024 : null,
      expectedSuccess: 201,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        !isAgencyUuid(response['id']) ||
        response['roomId'] != room ||
        response['version'] is! int ||
        (response['version'] as int) < 1) {
      throw const AgencyException('Invalid project binding receipt');
    }
    return response;
  }

  Future<Json> updateProjectBinding(
    String room,
    String bindingId,
    Json changes, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room) || !isAgencyUuid(bindingId)) {
      throw const AgencyException('Invalid project scope');
    }
    final response = await _request(
      '/api/rooms/$room/projects/$bindingId',
      method: 'PATCH',
      body: changes,
      strictJsonBytes: authenticated ? 128 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        response['id'] != bindingId ||
        response['roomId'] != room ||
        response['version'] is! int ||
        (response['version'] as int) < 1) {
      throw const AgencyException('Invalid project binding receipt');
    }
    return response;
  }

  Future<Json> syncProjectBinding(
    String room,
    String bindingId,
    Json payload, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room) || !isAgencyUuid(bindingId)) {
      throw const AgencyException('Invalid project scope');
    }
    final response = await _request(
      '/api/rooms/$room/projects/$bindingId/sync',
      method: 'POST',
      body: payload,
      strictJsonBytes: authenticated ? 512 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        response['binding'] is! Json ||
        response['revision'] is! String ||
        response['items'] is! List) {
      throw const AgencyException('Invalid project sync response');
    }
    return response;
  }

  Future<Json> readProjectFile(
    String room,
    String bindingId,
    Json payload, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room) || !isAgencyUuid(bindingId)) {
      throw const AgencyException('Invalid project scope');
    }
    final response = await _request(
      '/api/rooms/$room/projects/$bindingId/file',
      method: 'POST',
      body: payload,
      strictJsonBytes: authenticated ? 256 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        response['bindingId'] != bindingId ||
        response['content'] is! String ||
        response['untrustedData'] != true) {
      throw const AgencyException('Invalid project file response');
    }
    return response;
  }

  Future<List<Json>> projectEvidence(
    String room,
    String bindingId, {
    String? kind,
    String? revision,
    int limit = 50,
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room) ||
        !isAgencyUuid(bindingId) ||
        (kind != null &&
            !const {
              'revision',
              'issue',
              'check_run',
              'file_excerpt',
            }.contains(kind)) ||
        limit < 1 ||
        limit > 100) {
      throw const AgencyException('Invalid project evidence query');
    }
    final path = Uri(
      path: '/api/rooms/$room/projects/$bindingId/evidence',
      queryParameters: {
        'kind': ?kind,
        'revision': ?revision,
        'limit': '$limit',
      },
    ).toString();
    final response = await _request(
      path,
      method: 'GET',
      strictJsonBytes: authenticated ? 512 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! List ||
        response.any(
          (item) =>
              item is! Map ||
              item['id'] is! String ||
              item['roomId'] != room ||
              item['bindingId'] != bindingId,
        )) {
      throw const AgencyException('Invalid project evidence response');
    }
    return response
        .map((item) => Map<String, dynamic>.from(item as Map))
        .toList(growable: false);
  }

  Future<Json> createProjectMonitor(
    String room,
    Json payload, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room)) {
      throw const AgencyException('Invalid monitor scope');
    }
    final response = await _request(
      '/api/rooms/$room/monitors',
      method: 'POST',
      body: payload,
      strictJsonBytes: authenticated ? 128 * 1024 : null,
      expectedSuccess: 201,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        !isAgencyUuid(response['id']) ||
        response['roomId'] != room ||
        response['version'] is! int ||
        (response['version'] as int) < 1 ||
        response['approvalPolicy'] != 'human_approval') {
      throw const AgencyException('Invalid project monitor receipt');
    }
    return response;
  }

  Future<Json> updateProjectMonitor(
    String room,
    String monitorId,
    Json changes, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room) || !isAgencyUuid(monitorId)) {
      throw const AgencyException('Invalid monitor scope');
    }
    final response = await _request(
      '/api/rooms/$room/monitors/$monitorId',
      method: 'PATCH',
      body: changes,
      strictJsonBytes: authenticated ? 128 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        response['id'] != monitorId ||
        response['roomId'] != room ||
        response['version'] is! int ||
        (response['version'] as int) < 1) {
      throw const AgencyException('Invalid project monitor receipt');
    }
    return response;
  }

  Future<Json> checkProjectMonitor(
    String room,
    String monitorId, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room) || !isAgencyUuid(monitorId)) {
      throw const AgencyException('Invalid monitor scope');
    }
    final response = await _request(
      '/api/rooms/$room/monitors/$monitorId/check',
      method: 'POST',
      body: const {},
      strictJsonBytes: authenticated ? 256 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        response['monitor'] is! Json ||
        response['monitor']['id'] != monitorId ||
        response['outcome'] is! String) {
      throw const AgencyException('Invalid monitor check response');
    }
    return response;
  }

  Future<Json> decideMonitorProposal(
    String room,
    String proposalId,
    Json payload, {
    required void Function() assertRequestCurrent,
  }) async {
    if (!isAgencyUuid(room) || !isAgencyUuid(proposalId)) {
      throw const AgencyException('Invalid proposal scope');
    }
    final response = await _request(
      '/api/rooms/$room/monitor-proposals/$proposalId/decide',
      method: 'POST',
      body: payload,
      strictJsonBytes: authenticated ? 128 * 1024 : null,
      assertReviewCurrent: assertRequestCurrent,
    );
    if (response is! Json ||
        response['id'] != proposalId ||
        response['roomId'] != room ||
        response['state'] is! String ||
        response['version'] is! int ||
        (response['version'] as int) < 1) {
      throw const AgencyException('Invalid monitor proposal receipt');
    }
    return response;
  }

  Future<Json> decideApproval(
    String id,
    String decision,
    String digest, {
    required void Function() assertReviewCurrent,
  }) async {
    if (!isAgencyUuid(id) ||
        !const {'approve', 'deny'}.contains(decision) ||
        !isApprovalDigest(digest)) {
      throw const AgencyException('Invalid approval decision');
    }
    final response = await _request(
      '/api/approvals/$id',
      method: 'POST',
      body: {'decision': decision, 'digest': digest},
      strictJsonBytes: authenticated ? maxResponseBytes : null,
      assertReviewCurrent: assertReviewCurrent,
    );
    if (response is! Json ||
        response['id'] != id ||
        response['digest'] != digest) {
      throw const AgencyException('Invalid approval receipt');
    }
    return response;
  }

  Future<dynamic> sendReviewedCommunication(
    String roomId,
    Json body, {
    required void Function() assertReviewCurrent,
  }) {
    if (!isAgencyUuid(roomId) ||
        !isAgencyUuid(body['sourceMessageId']) ||
        body.containsKey('body')) {
      throw const AgencyException('Invalid saved-response forwarding request');
    }
    return _request(
      '/api/rooms/$roomId/communications',
      method: 'POST',
      body: body,
      strictJsonBytes: authenticated ? 160 * 1024 : null,
      expectedSuccess: 201,
      assertReviewCurrent: assertReviewCurrent,
    );
  }

  Future<dynamic> _request(
    String path, {
    required String method,
    Json? body,
    int? strictJsonBytes,
    int expectedSuccess = 200,
    void Function()? assertReviewCurrent,
  }) async {
    if (_closed) throw const AgencyException('Connection closed');
    if (strictJsonBytes != null &&
        (!authenticated ||
            strictJsonBytes < 1 ||
            strictJsonBytes > maxResponseBytes)) {
      throw const AgencyException('Invalid authenticated response limit');
    }
    if (!path.startsWith('/api/') ||
        path.startsWith('//') ||
        Uri.parse(path).hasAuthority) {
      throw const AgencyException('Invalid API path');
    }
    HttpClientRequest? pending;
    AuthorizationStamp? stamp;
    AgencyException? snapshotDenial;
    try {
      stamp = await _authorize();
      stamp?.assertCurrent();
      if (_closed) throw const AgencyException('Connection closed');
      assertReviewCurrent?.call();
      pending = await _client
          .openUrl(method, origin.resolve(path))
          .timeout(const Duration(seconds: 10));
      pending.followRedirects = false;
      if (_closed) {
        pending.abort();
        throw const AgencyException('Connection closed');
      }
      try {
        stamp?.assertCurrent();
        assertReviewCurrent?.call();
      } catch (_) {
        pending.abort();
        rethrow;
      }
      stamp?.headers.forEach(pending.headers.set);
      if (body != null) {
        pending.headers.contentType = ContentType.json;
        pending.add(utf8.encode(jsonEncode(body)));
      }
      stamp?.assertCurrent();
      final response = await pending.close().timeout(
        const Duration(seconds: 15),
      );
      stamp?.assertCurrent();
      if (method == 'GET' && Uri.parse(path).path == '/api/state') {
        if (response.statusCode == HttpStatus.notAcceptable) {
          pending.abort();
          throw _unsupportedSyncVersion;
        }
        if (const {403, 404, 409}.contains(response.statusCode)) {
          // A proxy denial can invalidate local readings even without JSON.
          snapshotDenial = AgencyException(
            'The selected agency scope is unavailable.',
            response.statusCode,
          );
        }
      }
      if (response.statusCode == 401) {
        pending.abort();
        _authorization?.reject(401);
        throw const AgencyException(
          'Session unavailable or revoked. Sign in again.',
          401,
        );
      }
      if (strictJsonBytes != null &&
          (!hasBindingJsonType(response.headers) ||
              (response.statusCode >= 200 &&
                  response.statusCode < 300 &&
                  response.statusCode != expectedSuccess))) {
        pending.abort();
        throw AgencyException(
          'Unexpected authenticated response',
          response.statusCode,
        );
      }
      final chunks = <int>[];
      await for (final chunk in response.timeout(const Duration(seconds: 15))) {
        stamp?.assertCurrent();
        if (chunks.length + chunk.length >
            (strictJsonBytes ?? maxResponseBytes)) {
          pending.abort();
          throw const AgencyException(
            'Response exceeds the prototype cache limit. Refresh a smaller discussion.',
          );
        }
        chunks.addAll(chunk);
      }
      final dynamic result;
      try {
        final text = utf8.decode(chunks);
        result = strictJsonBytes == null
            ? jsonDecode(text)
            : _decodeUniqueJson(text);
      } catch (_) {
        throw const AgencyException('Server returned malformed JSON');
      }
      stamp?.assertCurrent();
      if (response.statusCode < 200 || response.statusCode >= 300) {
        if (response.statusCode == 401 ||
            response.statusCode == 409 &&
                result is Map &&
                result['error'] ==
                    'Agency, restore epoch or workspace binding changed; pair and refresh authoritative state') {
          _authorization?.reject(response.statusCode);
        }
        throw AgencyException(
          result is Map && result['error'] is String
              ? (result['error'] as String).substring(
                  0,
                  (result['error'] as String).length.clamp(0, 1500),
                )
              : 'Request failed (${response.statusCode})',
          response.statusCode,
        );
      }
      stamp?.assertCurrent();
      return result;
    } on AgencyException catch (error) {
      if (error.status == null && snapshotDenial != null) throw snapshotDenial;
      rethrow;
    } catch (_) {
      pending?.abort();
      if (snapshotDenial != null) throw snapshotDenial;
      throw const AgencyException(
        'Server unavailable. Cached reading and unsent drafts remain local; writes are never retried automatically.',
      );
    }
  }

  Future<Json> snapshot({String roomId = '', String threadId = ''}) async {
    final query = Uri(
      queryParameters: {
        _syncVersionParameter: '$_syncProtocolVersion',
        if (roomId.isNotEmpty) 'roomId': roomId,
        if (threadId.isNotEmpty) 'threadId': threadId,
      },
    ).query;
    final result = await request('/api/state?$query');
    if (result is! Map<String, dynamic> ||
        result['eventCursor'] is! int ||
        (result['eventCursor'] as int) < 0) {
      throw const AgencyException('Invalid server snapshot');
    }
    final version = result[_syncVersionParameter];
    if (result.containsKey(_syncVersionParameter) &&
        (version is! num || version != _syncProtocolVersion)) {
      throw _unsupportedSyncVersion;
    }
    for (final key in [
      'rooms',
      'threads',
      'agents',
      'messages',
      'runs',
      'models',
      'approvals',
      'artifacts',
    ]) {
      if (result[key] is! List ||
          (result[key] as List).any(
            (item) => item is! Map || item['id'] is! String,
          )) {
        throw const AgencyException('Invalid server entities');
      }
    }
    if (roomId.isNotEmpty) {
      for (final key in [
        'threads',
        'agents',
        'messages',
        'runs',
        'approvals',
        'artifacts',
      ]) {
        if ((result[key] as List).any((item) => item['roomId'] != roomId)) {
          throw const AgencyException('Out-of-scope snapshot rejected');
        }
      }
      for (final key in [
        'objectives',
        'projectBindings',
        'projectEvidence',
        'projectMonitors',
        'monitorProposals',
      ]) {
        if (result[key] is List &&
            (result[key] as List).any(
              (item) =>
                  item is! Map ||
                  item['id'] is! String ||
                  item['roomId'] != roomId,
            )) {
          throw const AgencyException('Out-of-scope snapshot rejected');
        }
      }
    }
    if (threadId.isNotEmpty &&
        (result['messages'] as List).any(
          (item) => item['threadId'] != threadId,
        )) {
      throw const AgencyException('Out-of-scope discussion rejected');
    }
    return result;
  }

  /// Existing durable room events are invalidation signals; always upsert snapshots,
  /// never concatenate accumulated text or dispatch from an event/model response.
  Stream<int> events(
    String roomId,
    int after, {
    Duration idleTimeout = _eventIdleTimeout,
  }) {
    final connection = HttpClient()
      ..connectionTimeout = const Duration(seconds: 10);
    StreamSubscription<int>? upstream;
    late StreamController<int> controller;
    var stopping = false;
    final canceled = Completer<void>();
    Future<void> stop() async {
      stopping = true;
      if (!canceled.isCompleted) canceled.complete();
      _eventClients.remove(connection);
      _eventSignals.remove(connection);
      // Interrupt an outstanding read before awaiting generator cancellation.
      connection.close(force: true);
      try {
        await upstream?.cancel();
      } catch (_) {
        // An intentional abort may complete the HTTP read with an error.
      }
    }

    controller = StreamController<int>(
      onListen: () {
        if (_closed) {
          controller.addError(const AgencyException('Connection closed'));
          unawaited(controller.close());
          connection.close(force: true);
          return;
        }
        _eventClients.add(connection);
        _eventSignals[connection] = canceled;
        upstream =
            _readEvents(
              connection,
              roomId,
              after,
              idleTimeout,
              canceled.future,
              () => stopping,
            ).listen(
              controller.add,
              onError: (Object error, StackTrace stack) {
                if (!stopping && !controller.isClosed) {
                  if (!_closed) controller.addError(error, stack);
                  unawaited(controller.close());
                }
              },
              onDone: () {
                if (!controller.isClosed) unawaited(controller.close());
              },
              cancelOnError: true,
            );
      },
      onPause: () => upstream?.pause(),
      onResume: () => upstream?.resume(),
      onCancel: stop,
    );
    return controller.stream;
  }

  Stream<int> _readEvents(
    HttpClient connection,
    String roomId,
    int after,
    Duration idleTimeout,
    Future<void> canceled,
    bool Function() isStopped,
  ) async* {
    var finished = false;
    Future<T> openingOrCanceled<T>(Future<T> operation) => Future.any<T>([
      operation,
      canceled.then<T>(
        (_) => throw const AgencyException('Event stream canceled'),
      ),
    ]);
    try {
      if (isStopped()) return;
      final stamp = await openingOrCanceled(_authorize());
      if (isStopped()) return;
      stamp?.assertCurrent();
      final path = Uri(
        path: '/api/events',
        queryParameters: {
          'roomId': roomId,
          'after': '$after',
          _syncVersionParameter: '$_syncProtocolVersion',
        },
      );
      final opening = connection.getUrl(origin.resolveUri(path));
      unawaited(
        opening.then<void>((request) {
          if (isStopped() || finished) request.abort();
        }, onError: (Object _) {}),
      );
      final pending = await openingOrCanceled(
        opening.timeout(const Duration(seconds: 10)),
      );
      pending.followRedirects = false;
      stamp?.assertCurrent();
      stamp?.headers.forEach(pending.headers.set);
      final response = await openingOrCanceled(
        pending.close().timeout(const Duration(seconds: 15)),
      );
      stamp?.assertCurrent();
      if (response.statusCode != 200 ||
          response.headers.contentType?.mimeType != 'text/event-stream') {
        pending.abort();
        if (response.statusCode == 401 || response.statusCode == 409) {
          _authorization?.reject(response.statusCode);
        }
        if (response.statusCode == HttpStatus.notAcceptable) {
          throw _unsupportedSyncVersion;
        }
        throw const AgencyException('Event stream unavailable');
      }
      final versions = response.headers[_syncVersionHeader];
      if (versions != null &&
          (versions.length != 1 || versions.single != '$_syncProtocolVersion')) {
        pending.abort();
        throw _unsupportedSyncVersion;
      }
      var cursor = after;
      var frameId = '';
      var frame = '';
      var rawFrameBytes = 0, rawLineBytes = 0;
      var previousCarriageReturn = false;
      // Heartbeat comments and chunks of an in-progress frame both show
      // transport activity. Neither advances the cursor on its own.
      final active = response.timeout(
        idleTimeout,
        onTimeout: (sink) {
          sink.addError(const AgencyException('Live event stream is idle'));
          sink.close();
        },
      );
      final bounded = active.transform(
        StreamTransformer<List<int>, List<int>>.fromHandlers(
          handleData: (chunk, sink) {
            for (final byte in chunk) {
              if (++rawFrameBytes > maxResponseBytes) {
                pending.abort();
                sink.addError(
                  const AgencyException('Event frame exceeds limit'),
                );
                return;
              }
              if (previousCarriageReturn && byte == 10) {
                previousCarriageReturn = false;
                continue;
              }
              if (byte == 10 || byte == 13) {
                if (rawLineBytes == 0) rawFrameBytes = 0;
                rawLineBytes = 0;
                previousCarriageReturn = byte == 13;
              } else {
                previousCarriageReturn = false;
                rawLineBytes++;
              }
            }
            sink.add(chunk);
          },
        ),
      );
      await for (final line
          in bounded.transform(utf8.decoder).transform(const LineSplitter())) {
        if (line.length > maxResponseBytes ||
            frame.length + line.length > maxResponseBytes) {
          pending.abort();
          throw const AgencyException('Event frame exceeds limit');
        }
        if (line.startsWith('id:')) frameId = line.substring(3).trim();
        if (line.startsWith('data:')) frame += '${line.substring(5).trim()}\n';
        if (line.isNotEmpty) continue;
        if (frame.isNotEmpty) {
          final dynamic event;
          try {
            event = jsonDecode(frame);
          } catch (_) {
            pending.abort();
            throw const AgencyException('Malformed event; refresh snapshot');
          }
          final id = int.tryParse(frameId);
          if (event is! Map ||
              id == null ||
              id < 0 ||
              id > 9007199254740991 ||
              id != event['id'] ||
              event['roomId'] != roomId ||
              event['type'] is! String) {
            pending.abort();
            throw const AgencyException('Event scope/identity mismatch');
          }
          if (id > cursor) {
            cursor = id;
            stamp?.assertCurrent();
            yield id;
          }
        }
        frame = '';
        frameId = '';
      }
    } finally {
      finished = true;
      _eventClients.remove(connection);
      _eventSignals.remove(connection);
      connection.close(force: true);
    }
  }

  void close() {
    _closed = true;
    final connections = List<HttpClient>.of(_eventClients);
    final signals = List<Completer<void>>.of(_eventSignals.values);
    _eventClients.clear();
    _eventSignals.clear();
    for (final signal in signals) {
      if (!signal.isCompleted) signal.complete();
    }
    for (final connection in connections) {
      connection.close(force: true);
    }
    _client.close(force: true);
  }
}

List<Json> rows(Json snapshot, String key) => (snapshot[key] as List? ?? [])
    .map((item) => Map<String, dynamic>.from(item as Map))
    .toList(growable: false);
