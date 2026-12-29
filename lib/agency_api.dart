import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' show sha256;

import 'agency_pairing.dart' show isAgencyUuid;
import 'native_enrollment.dart' show hasBindingJsonType;
import 'session_authorization.dart';

typedef Json = Map<String, dynamic>;

const _syncProtocolVersion = 1;
const _syncVersionParameter = 'protocolVersion';
const _nativeSnapshotView = 'native-v1';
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

// A transfer belongs to one snapshot() call. Nothing is published until all
// bytes have been received, checked together and decoded as a single document.
class _SnapshotRead {
  static const _part = AgencyApi.maxResponseBytes;
  static const _invalid = AgencyException('Invalid snapshot range');
  static final _tag = RegExp(r'^"[a-f0-9]{64}"$');
  static final _range = RegExp(r'^bytes (\d{1,8})-(\d{1,8})/(\d{1,8})$');
  final _bytes = BytesBuilder(copy: false);
  String? _etag;
  int? _total;
  bool get multipart => _etag != null;
  bool get needsMore => _bytes.isNotEmpty;

  void prepare(HttpHeaders headers) {
    final start = _bytes.length;
    headers.set(HttpHeaders.rangeHeader, 'bytes=$start-${start + _part - 1}');
    headers.set(HttpHeaders.acceptEncodingHeader, 'identity');
    if (_etag != null) headers.set(HttpHeaders.ifMatchHeader, _etag!);
  }

  Uint8List? receive(HttpClientResponse response, Uint8List body) {
    final headers = response.headers;
    final range = headers.value(HttpHeaders.contentRangeHeader);
    if (response.statusCode == HttpStatus.ok && !multipart && range == null) {
      // Older servers ignore Range. The ordinary response cap still applies.
      return body;
    }
    final match = _range.firstMatch(range ?? '');
    final tag = headers.value(HttpHeaders.etagHeader);
    if (response.statusCode != HttpStatus.partialContent ||
        match == null ||
        tag == null ||
        !_tag.hasMatch(tag) ||
        !hasBindingJsonType(headers) ||
        (headers.value(HttpHeaders.contentEncodingHeader) ?? 'identity') !=
            'identity') {
      throw _invalid;
    }
    final total = int.parse(match[3]!);
    final start = _bytes.length;
    final end = start + body.length;
    if (total <= _part ||
        total > 4 * _part ||
        int.parse(match[1]!) != start ||
        int.parse(match[2]!) != end - 1 ||
        end != (start + _part).clamp(0, total) ||
        (_etag != null && (tag != _etag || total != _total))) {
      throw _invalid;
    }
    _etag = tag;
    _total = total;
    _bytes.add(body);
    if (end < total) return null;
    final all = _bytes.takeBytes();
    if ('"${sha256.convert(all)}"' != tag) throw _invalid;
    return all;
  }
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
  // This companion grant is separate from the OIDC session and its protected cache.
  // It is bound to a single Windows launcher and lives only in this API instance.
  bool _phone = false;
  String? _phoneToken;
  bool get pairedWindows => _phone;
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
  AgencyApi._windowsPhone(this.origin, this._client)
    : _authorization = null,
      _authNamespace = null,
      _authContext = null {
    _phone = true;
    _client.connectionTimeout = const Duration(seconds: 10);
    _client.idleTimeout = const Duration(seconds: 10);
  }

  static Uri windowsOrigin(String input) {
    final match = RegExp(
      r'^https://pq-[0-9a-f]{6}\.[a-z0-9][a-z0-9-]{0,62}\.ts\.net:8443/?$',
    ).firstMatch(input);
    if (match == null || match[0] != input) {
      throw const AgencyException(
        'Paste the private HTTPS address from the Windows pairing page.',
      );
    }
    return Uri.parse(input).replace(path: '/');
  }

  static Future<AgencyApi> pairWindows(
    String input,
    String code, {
    HttpClient? client,
  }) async {
    final address = windowsOrigin(input);
    if (code.length != 8 || !RegExp(r'^\d{8}$').hasMatch(code)) {
      throw const AgencyException('Enter the eight digits shown on the PC.');
    }
    final api = AgencyApi._windowsPhone(address, client ?? HttpClient());
    try {
      final response = await api._request(
        '/api/pair',
        method: 'POST',
        body: {'code': code},
      );
      final token = response is Json ? response['token'] : null;
      if (token is! String ||
          token.length != 43 ||
          !RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(token) ||
          response['paired'] != true) {
        throw const AgencyException('The PC did not confirm pairing.');
      }
      api._phoneToken = token;
      return api;
    } on AgencyException catch (e) {
      api.close();
      throw AgencyException(
        e.status == 401
            ? 'Check the code or generate a new one on Windows.'
            : 'Pairing failed. Check the Windows address and Tailscale.',
        e.status,
      );
    } catch (_) {
      api.close();
      throw const AgencyException('Cannot reach the PC. Check Tailscale.');
    }
  }

  Future<void> disconnectWindows() async {
    if (!_phone) throw const AgencyException('No Windows pairing.');
    await _request('/api/disconnect', method: 'POST', body: {});
  }

  String get namespace => _authNamespace ?? origin.toString();
  bool get authenticated => _authorization != null;
  Future<AuthorizationStamp?> _authorize() async {
    if (_phone) {
      final token = _phoneToken;
      return AuthorizationStamp(
        {
          'X-Polyloquy-Client': 'native-ios',
          if (token != null) HttpHeaders.authorizationHeader: 'Bearer $token',
        },
        () {
          if (_closed || token != _phoneToken) {
            throw const AgencyException('Windows pairing changed.');
          }
        },
      );
    }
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
    void Function()? assertRequestCurrent,
  }) => _request(
    path,
    method: method,
    body: body,
    strictJsonBytes: strictJsonBytes,
    assertReviewCurrent: assertRequestCurrent,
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
    _SnapshotRead? snapshotRead,
    void Function()? assertReviewCurrent,
  }) async {
    if (_closed) throw const AgencyException('Connection closed');
    if (_phone) {
      final uri = origin.resolve(path);
      final allowed = method == 'GET'
          ? uri.path == '/api/state' || path == '/api/cursor'
          : method == 'POST' &&
                (path == '/api/pair' ||
                    path == '/api/disconnect' ||
                    path == '/api/rooms' ||
                    RegExp(
                      r'^/api/(?:rooms/[a-f0-9-]{36}/(?:agents|threads)|threads/[a-f0-9-]{36}/runs)$',
                    ).hasMatch(path));
      if (!allowed ||
          uri.origin != origin.origin ||
          uri.userInfo.isNotEmpty ||
          uri.hasFragment ||
          (_phoneToken == null) != (path == '/api/pair')) {
        throw const AgencyException('Use the Windows app for this action.');
      }
    }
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
      snapshotRead?.prepare(pending.headers);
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
      if (_phone &&
          (response.statusCode == 401 || response.statusCode == 403)) {
        pending.abort();
        _phoneToken = null;
        throw const AgencyException('Pair again with Windows.', 401);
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
      final chunks = BytesBuilder(copy: false);
      await for (final chunk in response.timeout(const Duration(seconds: 15))) {
        stamp?.assertCurrent();
        if (chunks.length + chunk.length >
            (strictJsonBytes ?? maxResponseBytes)) {
          pending.abort();
          throw const AgencyException(
            'Response exceeds the prototype cache limit. Refresh a smaller discussion.',
          );
        }
        chunks.add(chunk);
      }
      stamp?.assertCurrent();
      Uint8List? bytes = chunks.takeBytes();
      if (snapshotRead != null &&
          response.statusCode >= 200 &&
          response.statusCode < 300) {
        bytes = snapshotRead.receive(response, bytes);
        if (bytes == null) return null;
      } else if (response.statusCode == HttpStatus.partialContent) {
        throw const AgencyException('Unexpected partial response');
      }
      final dynamic result;
      try {
        final text = utf8.decode(bytes);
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

  // Older v1 servers ignore the optional view parameter and send the full
  // snapshot. Only an explicit native view uses thread-scoped execution rows.
  static void _checkNativeActivity(Json data, String room, String thread) {
    const invalid = AgencyException('Invalid native execution scope');
    final runIds = <String>{};
    final selected = <String>{};
    for (final run in data['runs'] as List) {
      final id = run['id'] as String;
      if (room.isEmpty ||
          run['roomId'] != room ||
          run['threadId'] is! String ||
          !runIds.add(id)) {
        throw invalid;
      }
      if (thread.isNotEmpty && run['threadId'] == thread) selected.add(id);
    }
    for (final key in ['jobs', 'usage', 'approvals', 'artifacts']) {
      final entries = data[key];
      if (entries is! List) throw invalid;
      for (final item in entries) {
        if (item is! Json ||
            item['id'] is! String ||
            !selected.contains(item['runId']) ||
            (key != 'jobs' || item.containsKey('roomId')) &&
                item['roomId'] != room ||
            key == 'approvals' && item['state'] != 'pending') {
          throw invalid;
        }
      }
    }
  }

  Future<Json> snapshot({
    String roomId = '',
    String threadId = '',
    bool nativeView = false,
  }) async {
    final query = Uri(
      queryParameters: {
        _syncVersionParameter: '$_syncProtocolVersion',
        if (nativeView) 'view': _nativeSnapshotView,
        if (roomId.isNotEmpty) 'roomId': roomId,
        if (threadId.isNotEmpty) 'threadId': threadId,
      },
    ).query;
    final read = nativeView ? _SnapshotRead() : null;
    dynamic result;
    do {
      // Each GET rechecks the live grant and the original authorization context.
      result = await _request(
        '/api/state?$query',
        method: 'GET',
        snapshotRead: read,
      );
    } while (read != null && read.needsMore && result == null);
    if (read != null &&
        read.multipart &&
        (result is! Json || result['view'] != _nativeSnapshotView)) {
      throw _unsupportedSyncVersion;
    }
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
    }
    if (threadId.isNotEmpty &&
        (result['messages'] as List).any(
          (item) => item['threadId'] != threadId,
        )) {
      throw const AgencyException('Out-of-scope discussion rejected');
    }
    if (result.containsKey('view')) {
      if (!nativeView ||
          result['view'] != _nativeSnapshotView ||
          version != _syncProtocolVersion) {
        throw _unsupportedSyncVersion;
      }
      _checkNativeActivity(result, roomId, threadId);
    }
    return result;
  }

  Stream<int> _windowsEvents(int after) {
    var cursor = after;
    return Stream<int>.periodic(const Duration(seconds: 3), (n) => n)
        .asyncMap((_) async {
          final value = await _request('/api/cursor', method: 'GET');
          if (value is! Json ||
              value['eventCursor'] is! int ||
              (value['eventCursor'] as int) < cursor) {
            throw const AgencyException('Refresh the Windows connection.');
          }
          return value['eventCursor'] as int;
        })
        .where((next) {
          if (next == cursor) return false;
          cursor = next;
          return true;
        });
  }

  /// Existing durable room events are invalidation signals; always upsert snapshots,
  /// never concatenate accumulated text or dispatch from an event/model response.
  Stream<int> events(
    String roomId,
    int after, {
    Duration idleTimeout = _eventIdleTimeout,
  }) {
    if (_phone) return _windowsEvents(after);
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
          (versions.length != 1 ||
              versions.single != '$_syncProtocolVersion')) {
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
    _phoneToken = null;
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
