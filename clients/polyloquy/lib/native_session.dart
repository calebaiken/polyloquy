import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'agency_pairing.dart';
import 'credential_store.dart';
import 'native_enrollment.dart';
import 'native_oidc.dart';
import 'session_authorization.dart';

typedef SessionProbe = Future<dynamic> Function(
  AgencyPairing,
  String, {
  bool revoke,
});

Future<dynamic> probeAgencySession(
  AgencyPairing pairing,
  String access, {
  bool revoke = false,
}) async {
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
  try {
    return await (() async {
      final request = await client.openUrl(
        revoke ? 'POST' : 'GET',
        pairing.origin.resolve(revoke ? '/api/session/logout' : '/api/session'),
      );
      request.followRedirects = false;
      request.headers.set('authorization', 'Bearer $access');
      if (revoke) {
        pairing.bindingHeaders.forEach(request.headers.set);
        request.headers.contentType = ContentType.json;
        request.write('{}');
      }
      final response = await request.close();
      final bytes = <int>[];
      await for (final chunk in response) {
        if (bytes.length + chunk.length > 32768) {
          throw const AuthFailure('Invalid agency session');
        }
        bytes.addAll(chunk);
      }
      if (response.statusCode != 200) {
        throw AuthFailure(
          'Agency session unavailable or revoked',
          'agency_status_${response.statusCode}',
        );
      }
      if (!hasBindingJsonType(response.headers)) {
        throw const AuthFailure('Invalid agency session response.');
      }
      final body = utf8.decode(bytes, allowMalformed: false);
      return revoke ? jsonDecode(body) : AgencyPairing.decodeBindingFields(body);
    })().timeout(const Duration(seconds: 8));
  } finally {
    client.close(force: true);
  }
}

/// The application owns one refresh exchange and one protected record.
/// Tokens from uncertain operations are never retried or restored from cache.
class NativeSession implements AgencyAuthorization {
  final CredentialStore store;
  final AuthDriver Function(AgencyPairing) driverFactory;
  final SessionProbe probe;
  final bool testLoopback;
  final void Function()? onInvalidated;
  AgencyPairing? _pairing;
  AuthTokens? _tokens;
  AuthDriver? _driver;
  Future<void>? _opening, _operation, _closing;
  Future<void> _vaultTail = Future.value();
  int _generation = 0;
  bool _disposed = false;
  String? cleanupWarning;
  NativeSession(
    this.store, {
    AuthDriver Function(AgencyPairing)? driverFactory,
    SessionProbe? probe,
    this.onInvalidated,
    this.testLoopback = false,
  }) : driverFactory = driverFactory ?? ((p) => NativeOidcDriver(p)),
       probe = probe ?? probeAgencySession;
  @override
  AgencyPairing get pairing =>
      _pairing ?? (throw const AuthFailure('Sign in to your agency'));
  bool get signedIn => _tokens != null && !_disposed;
  bool get busy => _operation != null || _closing != null;

  /// Observes existing work only. It never authenticates, retries or clears state.
  Future<void> waitForIdle() async {
    final operation = _operation;
    try {
      await operation;
    } catch (_) {}
    // A failed operation can create a closing future while it settles.
    await _closing;
  }

  @override
  Object get authorizationContext => _generation;
  Future<void> _open() {
    if (_disposed) throw const AuthFailure('Session closed');
    if (_opening != null) return _opening!;
    late final Future<void> opening;
    opening = store
        .open()
        .then((_) async {
          if (_disposed) {
            await store.close();
            throw const AuthFailure('Session closed');
          }
        })
        .catchError((Object _) {
          if (identical(_opening, opening)) _opening = null;
          throw const AuthFailure(
            'Protected storage unavailable. Close other Polyloquy instances, unlock your device and retry.',
          );
        });
    _opening = opening;
    return opening;
  }

  void _current(int generation) {
    if (_disposed || generation != _generation) {
      throw const AuthFailure('Session changed; sign in again');
    }
  }

  Future<T> _vault<T>(Future<T> Function() work) {
    final result = _vaultTail.then((_) => work());
    _vaultTail = result.then<void>((_) {}, onError: (Object _) {});
    return result;
  }

  Future<void> _replace(
    int generation,
    String phase,
    AgencyPairing pairing, {
    String? refresh,
  }) => _vault(() async {
    _current(generation);
    final value = jsonEncode({
      'version': 1,
      'phase': phase,
      'pairing': pairing.toJson(),
      'refresh': ?refresh,
    });
    if (utf8.encode(value).length > WindowsCredentialStore.maxBytes) {
      throw const AuthFailure(
        'Session exceeds protected storage capacity. Sign in again.',
      );
    }
    await store.replace(value);
    if (await store.read() != value) {
      throw const AuthFailure('Protected session could not be verified');
    }
    _current(generation);
  });
  Future<Map<String, dynamic>?> _read() async {
    await _open();
    final raw = await _vault(store.read);
    if (raw == null) return null;
    try {
      if (utf8.encode(raw).length > WindowsCredentialStore.maxBytes) {
        throw const FormatException();
      }
      final data = jsonDecode(raw);
      if (data is! Map<String, dynamic> ||
          data['version'] != 1 ||
          data['pairing'] is! Map ||
          !{'active', 'rotating', 'signing_in'}.contains(data['phase']) ||
          data.length != (data['phase'] == 'active' ? 4 : 3)) {
        throw const FormatException();
      }
      if (data['phase'] == 'active' &&
          (data['refresh'] is! String || (data['refresh'] as String).isEmpty)) {
        throw const FormatException();
      }
      return data;
    } catch (_) {
      throw const AuthFailure(
        'Stored session is incomplete. Clear it and sign in again.',
      );
    }
  }

  Future<AgencyPairing?> storedPairing() async {
    final data = await _read();
    if (data == null) return null;
    return AgencyPairing.parse(
      jsonEncode(data['pairing']),
      testLoopback: testLoopback,
    );
  }

  Future<void> _start(Future<void> Function(int) work) {
    if (_disposed || busy) {
      throw const AuthFailure(
        'Wait for the current sign-in or session operation to finish',
      );
    }
    final generation = _generation;
    late final Future<void> operation;
    operation = work(generation)
        .catchError((Object error) async {
          if (generation == _generation && !_disposed) {
            _tokens = null;
            onInvalidated?.call();
            _cancelDriver();
          }
          throw AuthFailure(
            'Session unavailable or uncertain. Sign in again; old credentials will not be retried.',
            error is AuthFailure ? error.code : 'session_operation',
          );
        })
        .whenComplete(() {
          if (identical(_operation, operation)) _operation = null;
        });
    _operation = operation;
    return operation;
  }

  void _cancelDriver() {
    final driver = _driver;
    _driver = null;
    if (driver == null) return;
    late final Future<void> closing;
    closing = driver.close().catchError((Object _) {}).whenComplete(() {
      if (identical(_closing, closing)) _closing = null;
    });
    _closing = closing;
    unawaited(closing);
  }

  Future<void> _accept(
    int generation,
    AgencyPairing pairing,
    AuthTokens tokens, {
    EnrollmentInvitation? invitation,
  }) async {
    _current(generation);
    if (tokens.claims['sub'] != pairing.ownerSubject ||
        tokens.claims['iss'] != pairing.issuer.toString() ||
        tokens.claims['azp'] != pairing.clientId) {
      throw const AuthFailure('Session identity changed');
    }
    final claimedDevice = await invitation?.claim(
      pairing,
      tokens.accessToken,
      () => _current(generation),
    );
    _current(generation);
    final session = await probe(pairing, tokens.accessToken, revoke: false);
    pairing.verifySession(session);
    if (claimedDevice != null && session['deviceId'] != claimedDevice) {
      throw const AuthFailure('Enrollment and agency session devices differ.');
    }
    _current(generation);
    await _replace(generation, 'active', pairing, refresh: tokens.refreshToken);
    _current(generation);
    _tokens = tokens;
  }

  Future<void> login(AgencyPairing pairing) => _login(pairing, null);

  Future<void> enroll(
    AgencyPairing pairing, {
    required String enrollmentId,
    required String ticket,
  }) => _login(pairing, EnrollmentInvitation(enrollmentId, ticket));

  Future<void> _login(AgencyPairing pairing, EnrollmentInvitation? invitation) {
    if (busy || _disposed) {
      throw const AuthFailure('A session operation is still pending');
    }
    final previousDriver = _driver;
    _driver = null;
    _generation++;
    _tokens = null;
    _pairing = pairing;
    onInvalidated?.call();
    return _start((generation) async {
      await previousDriver?.close();
      _current(generation);
      await _open();
      _current(generation);
      await _replace(generation, 'signing_in', pairing);
      _driver = driverFactory(pairing);
      final tokens = await _driver!.login();
      await _accept(generation, pairing, tokens, invitation: invitation);
    });
  }

  Future<void> restore() {
    if (_tokens != null || _driver != null) {
      throw const AuthFailure('Sign out before restoring another session');
    }
    return _start((generation) async {
      final saved = await _read();
      _current(generation);
      if (saved == null || saved['phase'] != 'active') {
        throw const AuthFailure(
          'Fresh sign-in required after interrupted renewal',
        );
      }
      final pairing = AgencyPairing.parse(
        jsonEncode(saved['pairing']),
        testLoopback: testLoopback,
      );
      _pairing = pairing;
      _tokens = null;
      onInvalidated?.call();
      await _replace(generation, 'rotating', pairing);
      _driver = driverFactory(pairing);
      await _accept(
        generation,
        pairing,
        await _driver!.refresh(saved['refresh'] as String),
      );
    });
  }

  Future<void> _refresh() => _start((generation) async {
    final tokens = _tokens, driver = _driver, selected = pairing;
    if (tokens == null || driver == null) {
      throw const AuthFailure('Sign in again');
    }
    final saved = await _read();
    _current(generation);
    if (saved == null ||
        saved['phase'] != 'active' ||
        saved['refresh'] != tokens.refreshToken ||
        AgencyPairing.parse(
              jsonEncode(saved['pairing']),
              testLoopback: testLoopback,
            ).namespace !=
            selected.namespace) {
      throw const AuthFailure('Stored session changed');
    }
    await _replace(generation, 'rotating', selected);
    final replacement = await driver.refresh(tokens.refreshToken);
    if (replacement.refreshToken == tokens.refreshToken) {
      throw const AuthFailure('Refresh token was not rotated');
    }
    await _accept(generation, selected, replacement);
  });
  @override
  Future<AuthorizationStamp> authorize() async {
    if (_disposed) throw const AuthFailure('Session closed');
    if (_operation != null) await _operation;
    var token = _tokens;
    if (token == null) throw const AuthFailure('Sign in to your agency');
    final exp = token.claims['exp'];
    if (exp is! int) throw const AuthFailure('Invalid session expiry');
    if (exp * 1000 - DateTime.now().millisecondsSinceEpoch <= 30000) {
      await _refresh();
      token = _tokens;
      if (token == null) throw const AuthFailure('Sign in again');
    }
    final generation = _generation, active = token;
    void check() {
      _current(generation);
      if (!identical(_tokens, active) ||
          active.claims['exp'] is! int ||
          active.claims['exp'] * 1000 <=
              DateTime.now().millisecondsSinceEpoch) {
        throw const AuthFailure('Session changed or expired');
      }
    }

    check();
    return AuthorizationStamp({
      ...pairing.bindingHeaders,
      'authorization': 'Bearer ${active.accessToken}',
    }, check);
  }

  @override
  void reject(int status) {
    if (status == 401 || status == 409) {
      unawaited(logout(revoke: false).catchError((Object _) => false));
    }
  }

  /// Clears local authority immediately. False discloses unconfirmed remote revocation.
  Future<bool> logout({bool revoke = true}) async {
    final tokens = _tokens, selected = _pairing;
    _generation++;
    _tokens = null;
    onInvalidated?.call();
    _cancelDriver();
    var cleared = false, remote = false;
    try {
      await _open();
      await _vault(() async {
        try {
          await store.remove();
          if (await store.read() != null) {
            throw const AuthFailure('Protected session remains');
          }
        } catch (_) {
          // Best effort remove reusable authority even if item deletion failed.
          // A failed delete remains a reported cleanup failure.
          try {
            await store.replace('{"version":1,"phase":"signed_out"}');
          } catch (_) {}
          rethrow;
        }
      });
      cleared = true;
      cleanupWarning = null;
    } catch (_) {
      cleanupWarning = 'Protected data could not be fully cleared. Retry sign-out; revoke this installation from another owner device if needed.';
      onInvalidated?.call();
    }
    if (revoke && tokens != null && selected != null) {
      try {
        final result = await probe(selected, tokens.accessToken, revoke: true);
        remote = result is Map && result['revoked'] == true;
      } catch (_) {}
    }
    if (!cleared) throw AuthFailure(cleanupWarning!);
    return remote;
  }

  Future<void> dispose() async {
    _disposed = true;
    _generation++;
    _tokens = null;
    final operation = _operation;
    _cancelDriver();
    final closing = _closing;
    final opening = _opening;
    try {
      await opening;
    } catch (_) {}
    await closing;
    try {
      await operation;
    } catch (_) {}
    await _vaultTail;
    await store.close();
  }
}
