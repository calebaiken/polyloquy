import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';
import 'package:url_launcher/url_launcher.dart';

import 'agency_pairing.dart';

Uri validateAuthorizationCallback(
  String raw,
  AgencyPairing pairing,
  String expectedState,
) {
  const failure = AuthFailure(
    'Sign-in callback did not match this installation',
  );
  try {
    if (utf8.encode(raw).length > 8192 ||
        !raw.startsWith('${pairing.redirectUri}?')) {
      throw failure;
    }
    final uri = Uri.parse(raw), fields = uri.queryParametersAll;
    const allowed = {
      'code',
      'state',
      'iss',
      'session_state',
      'error',
      'error_description',
    };
    if (uri.hasFragment ||
        !fields.keys.every(allowed.contains) ||
        fields.values.any((v) => v.length != 1) ||
        fields['state']?.single != expectedState ||
        fields.containsKey('code') == fields.containsKey('error') ||
        fields['code']?.single == '' ||
        fields['error']?.single == '' ||
        fields.containsKey('iss') &&
            fields['iss']?.single != pairing.issuer.toString()) {
      throw failure;
    }
    return uri;
  } catch (_) {
    throw failure;
  }
}

/// No redirect, automatic token retry, userinfo or unpinned discovery endpoint.
class OidcHttpClient extends http.BaseClient {
  final AgencyPairing pairing;
  final http.Client _inner;
  int _codeBudget = 0, _refreshBudget = 0;
  bool _closed = false;
  OidcHttpClient(this.pairing, {http.Client? inner})
    : _inner =
          inner ??
          IOClient(
            HttpClient()..connectionTimeout = const Duration(seconds: 10),
          );
  void permitCode() {
    _codeBudget = 1;
    _refreshBudget = 0;
  }

  void permitRefresh() {
    _refreshBudget = 1;
    _codeBudget = 0;
  }

  void seal() {
    _codeBudget = 0;
    _refreshBudget = 0;
  }

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) =>
      _perform(request).timeout(
        const Duration(seconds: 15),
        onTimeout: () {
          close();
          throw const AuthFailure('Identity request timed out; sign in again');
        },
      );
  Future<http.StreamedResponse> _perform(http.BaseRequest request) async {
    const failed = AuthFailure(
      'Identity service unavailable or response refused. Sign in again.',
    );
    final base = pairing.issuer, uri = request.url;
    if (_closed ||
        uri.origin != base.origin ||
        uri.userInfo.isNotEmpty ||
        uri.hasFragment ||
        request.headers.keys.any(
          (key) => key.toLowerCase() == 'authorization',
        )) {
      throw failed;
    }
    final root = base.path;
    final allowedGet = {
      '$root/.well-known/openid-configuration',
      '$root/protocol/openid-connect/certs',
    };
    if (!(request.method == 'GET' && allowedGet.contains(uri.path) ||
            request.method == 'POST' &&
                uri.path == '$root/protocol/openid-connect/token') ||
        uri.hasQuery) {
      throw failed;
    }
    request.followRedirects = false;
    request.maxRedirects = 0;
    final bytes = <int>[];
    await for (final chunk in request.finalize().timeout(
      const Duration(seconds: 10),
    )) {
      if (bytes.length + chunk.length > 16384) throw failed;
      bytes.addAll(chunk);
    }
    if (request.method == 'POST') {
      final fields = Uri(query: utf8.decode(bytes, allowMalformed: false))
          .queryParametersAll;
      if (fields.values.any((v) => v.length != 1) ||
          fields['client_id']?.single != pairing.clientId ||
          fields.containsKey('client_secret')) {
        throw failed;
      }
      final grant = fields['grant_type']?.single;
      if (grant == 'authorization_code' && _codeBudget == 1) {
        _codeBudget = 0;
      } else if (grant == 'refresh_token' && _refreshBudget == 1) {
        _refreshBudget = 0;
      } else {
        throw failed;
      }
    }
    final outgoing = http.Request(request.method, uri)
      ..headers.addAll(request.headers)
      ..bodyBytes = bytes
      ..followRedirects = false
      ..maxRedirects = 0;
    try {
      final response = await _inner
          .send(outgoing)
          .timeout(const Duration(seconds: 10));
      final output = <int>[];
      await for (final chunk in response.stream.timeout(
        const Duration(seconds: 10),
      )) {
        if (output.length + chunk.length > 65536) throw failed;
        output.addAll(chunk);
      }
      if (response.statusCode >= 300 && response.statusCode < 400) throw failed;
      return http.StreamedResponse(
        Stream.value(output),
        response.statusCode,
        headers: response.headers,
        request: request,
        contentLength: output.length,
      );
    } catch (_) {
      close();
      throw failed;
    }
  }

  @override
  void close() {
    _closed = true;
    seal();
    _inner.close();
  }
}

/// Bounded transport for the standard Windows OAuth loopback response.
/// OIDC protocol/PKCE/state/nonce validation remains in the maintained library.
class NativeBrowserFlow {
  final Future<bool> Function(Uri) launch;
  final Duration timeout;
  HttpServer? _server;
  Completer<Uri>? _completion;
  bool _closed = false;
  NativeBrowserFlow({
    Future<bool> Function(Uri)? launch,
    this.timeout = const Duration(minutes: 3),
  }) : launch =
           launch ??
           ((uri) => launchUrl(uri, mode: LaunchMode.externalApplication));
  Future<Uri> authorize(
    AgencyPairing pairing,
    Uri endpoint,
    Map<String, dynamic> fields,
  ) async {
    const failed = AuthFailure('Sign-in canceled or callback refused.');
    if (_closed ||
        _completion != null ||
        endpoint.toString() !=
            '${pairing.issuer}/protocol/openid-connect/auth' ||
        fields['response_type'] != 'code' ||
        fields['code_challenge_method'] != 'S256' ||
        fields['state'] is! String ||
        fields['nonce'] is! String ||
        fields.containsKey('id_token_hint') ||
        fields.containsKey('access_token')) {
      throw failed;
    }
    final redirect = pairing.redirectUri;
    final completion = Completer<Uri>();
    _completion = completion;
    // Observe an early cancellation even if listener binding/launch is pending.
    unawaited(completion.future.then<void>((_) {}, onError: (Object _) {}));
    Timer? timer;
    try {
      final server = await HttpServer.bind(
        InternetAddress.loopbackIPv4,
        redirect.port,
        backlog: 8,
        shared: false,
      );
      _server = server;
      server.idleTimeout = const Duration(seconds: 5);
      if (_closed) throw failed;
      timer = Timer(timeout, () {
        if (!completion.isCompleted) completion.completeError(failed);
      });
      var attempts = 0;
      server.listen(
        (request) async {
          attempts++;
          try {
            request.response.persistentConnection = false;
            request.response.headers
              ..set('cache-control', 'no-store')
              ..set(
                'content-security-policy',
                "default-src 'none'; frame-ancestors 'none'",
              )
              ..set('referrer-policy', 'no-referrer');
            final expectedHost = '127.0.0.1:${redirect.port}';
            final query = request.uri.queryParametersAll;
            const allowed = {
              'state',
              'code',
              'iss',
              'session_state',
              'error',
              'error_description',
            };
            final valid =
                attempts <= 16 &&
                request.method == 'GET' &&
                !request.uri.hasAuthority &&
                request.uri.scheme.isEmpty &&
                request.contentLength <= 0 &&
                request.headers.value(HttpHeaders.transferEncodingHeader) ==
                    null &&
                utf8.encode(request.uri.toString()).length <= 8192 &&
                request.headers.value('host') == expectedHost &&
                request.uri.path == redirect.path &&
                !request.uri.hasFragment &&
                query.keys.every(allowed.contains) &&
                query.values.every((v) => v.length == 1) &&
                query['code']?.single != '' &&
                query['error']?.single != '' &&
                query['state']?.single == fields['state'] &&
                (!query.containsKey('iss') ||
                    query['iss']?.single == pairing.issuer.toString()) &&
                (query.containsKey('code') != query.containsKey('error'));
            request.response.statusCode = valid ? 200 : 400;
            request.response.headers.contentType = ContentType.html;
            request.response.write(
              '<!doctype html><title>Polyloquy</title><p>Return to Polyloquy to finish signing in.</p>',
            );
            try {
              await request.response.close();
            } catch (_) {}
            if (valid && !completion.isCompleted) {
              completion.complete(redirect.replace(query: request.uri.query));
            }
            if (attempts >= 16 && !completion.isCompleted) {
              completion.completeError(failed);
            }
          } catch (_) {
            try {
              request.response.persistentConnection = false;
              request.response.statusCode = 400;
              await request.response.close();
            } catch (_) {}
            if (attempts >= 16 && !completion.isCompleted) {
              completion.completeError(failed);
            }
          }
        },
        onError: (Object _) {
          if (!completion.isCompleted) completion.completeError(failed);
        },
      );
      final parameters = <String, dynamic>{};
      for (final entry in fields.entries) {
        final value = entry.value;
        if (value != null) {
          parameters[entry.key] = value is Iterable
              ? value.join(' ')
              : value.toString();
        }
      }
      parameters['redirect_uri'] = redirect.toString();
      if (!await launch(endpoint.replace(queryParameters: parameters))
          .timeout(const Duration(seconds: 10))) {
        throw failed;
      }
      return await completion.future;
    } catch (_) {
      throw failed;
    } finally {
      timer?.cancel();
      final server = _server;
      _server = null;
      if (server != null) await server.close(force: true);
      _completion = null;
    }
  }

  void close() {
    _closed = true;
    final pending = _completion;
    if (pending != null && !pending.isCompleted) {
      pending.completeError(const AuthFailure('Sign-in canceled'));
    }
    unawaited(_server?.close(force: true));
  }
}
