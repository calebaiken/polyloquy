import 'dart:io';

import 'package:oidc/oidc.dart';

import 'agency_pairing.dart';
import 'oidc_transport.dart';
import 'session_authorization.dart';

class _RawTokenGuard extends OidcHook<OidcTokenHookRequest, OidcTokenResponse> {
  String? previous;
  @override
  Future<OidcTokenResponse> modifyResponse(OidcTokenResponse response) async {
    final refresh = response.refreshToken;
    if (refresh == null ||
        refresh.isEmpty ||
        refresh == previous ||
        response.idToken == null ||
        response.accessToken == null ||
        response.scope?.contains('offline_access') == true) {
      throw const AuthFailure(
        'Identity service did not supply a new complete session. Sign in again.',
      );
    }
    return response;
  }
}

class _OwnedManager extends OidcUserManager {
  final AgencyPairing pairing;
  final NativeBrowserFlow? browser;
  _OwnedManager(
    this.pairing,
    OidcHttpClient client,
    _RawTokenGuard guard,
    this.browser,
  ) : super.lazy(
        discoveryDocumentUri: Uri.parse(
          '${pairing.issuer}/.well-known/openid-configuration',
        ),
        clientCredentials: OidcClientAuthentication.none(
          clientId: pairing.clientId,
        ),
        store: OidcMemoryStore(),
        httpClient: client,
        settings: OidcUserManagerSettings(
          redirectUri: pairing.redirectUri,
          scope: const ['openid', 'polyloquy:owner'],
          expectedIssuer: pairing.issuer,
          strictIssuerValidation: true,
          allowedIdTokenAlgorithms: const ['RS256'],
          initMode: OidcInitMode.blockingValidate,
          expiryTolerance: Duration.zero,
          refreshBefore: null,
          userInfoSettings: const OidcUserInfoSettings(
            sendUserInfoRequest: false,
            followDistributedClaims: false,
          ),
          prompt: const ['login'],
          acrValues: const ['2'],
          pushedAuthorizationRequestsMode:
              OidcPushedAuthorizationRequestsMode.never,
          revokeTokensOnLogout: false,
          hooks: OidcUserManagerHooks(token: guard),
          options: const OidcPlatformSpecificOptions(
            ios: OidcNativeOptionsApple(flowTimeoutSeconds: 180),
          ),
        ),
      );
  // The application owns all refresh/lifecycle decisions. The inherited
  // expired-token listener can refresh even when refreshBefore is null.
  @override
  void attachLifecycleListeners() {}
  @override
  Map<String, dynamic> prepareForRedirectFlow(
    OidcPlatformSpecificOptions options,
  ) => {};
  @override
  Future<OidcAuthorizeResponse?> getAuthorizationResponse(
    OidcProviderMetadata metadata,
    OidcAuthorizeRequest request,
    OidcPlatformSpecificOptions options,
    Map<String, dynamic> preparationResult,
  ) async {
    if (request.codeChallengeMethod != 'S256' ||
        request.redirectUri != pairing.redirectUri ||
        request.clientId != pairing.clientId ||
        request.responseType.length != 1 ||
        request.responseType.single != 'code' ||
        request.idTokenHint != null) {
      throw const AuthFailure(
        'Identity service did not permit the required secure sign-in flow',
      );
    }
    if (browser == null) {
      final raw = await OidcAppleHostApi().authorizeApple(
        request.generateUri(metadata.authorizationEndpoint!).toString(),
        pairing.redirectUri.toString(),
        pairing.redirectUri.scheme,
        true,
        options.ios.toJson(),
      );
      if (raw == null) return null;
      final response = validateAuthorizationCallback(
        raw,
        pairing,
        request.state!,
      );
      return OidcEndpoints.parseAuthorizeResponse(
        responseUri: response,
        overrides: {'redirect_uri': pairing.redirectUri.toString()},
      );
    }
    final response = await browser!.authorize(
      pairing,
      metadata.authorizationEndpoint!,
      request.toMap(),
    );
    return OidcEndpoints.parseAuthorizeResponse(
      responseUri: response,
      overrides: {'redirect_uri': pairing.redirectUri.toString()},
    );
  }
}

/// Maintained OIDC validation with application-owned refresh authority.
/// Its library store is empty memory; persisted tokens never enter init().
class NativeOidcDriver implements AuthDriver {
  final AgencyPairing pairing;
  final OidcHttpClient _http;
  final _RawTokenGuard _guard = _RawTokenGuard();
  final NativeBrowserFlow? _browser;
  late final _OwnedManager _manager;
  bool _closed = false;
  bool _busy = false;
  NativeOidcDriver(this.pairing, {NativeBrowserFlow? testBrowser})
    : _http = OidcHttpClient(pairing),
      _browser =
          testBrowser ?? (Platform.isWindows ? NativeBrowserFlow() : null) {
    if (testBrowser == null &&
        ((pairing.platform == 'windows' && !Platform.isWindows) ||
            (pairing.platform == 'ios' && !Platform.isIOS))) {
      throw const AuthFailure('This setup belongs to another platform');
    }
    _manager = _OwnedManager(pairing, _http, _guard, _browser);
  }
  Future<void> _init() async {
    if (_closed) throw const AuthFailure('Session closed');
    await _manager.init();
    final meta = _manager.discoveryDocument;
    if (meta.issuer.toString() != pairing.issuer.toString() ||
        meta.authorizationEndpoint.toString() !=
            '${pairing.issuer}/protocol/openid-connect/auth' ||
        meta.tokenEndpoint.toString() !=
            '${pairing.issuer}/protocol/openid-connect/token' ||
        meta.jwksUri.toString() !=
            '${pairing.issuer}/protocol/openid-connect/certs') {
      throw const AuthFailure(
        'Identity endpoint changed; obtain trusted setup',
      );
    }
    if (_closed) throw const AuthFailure('Session closed');
  }

  Future<AuthTokens> _validated(OidcUser? user) async {
    const failure = AuthFailure('Identity response refused. Sign in again.');
    if (_closed || user == null || user.parsedIdToken.isVerified != true) {
      throw failure;
    }
    final token = user.token,
        access = token.accessToken,
        refresh = token.refreshToken;
    if (access == null ||
        refresh == null ||
        access.length > 16384 ||
        refresh.isEmpty ||
        refresh.length > 16384 ||
        token.tokenType?.toLowerCase() != 'bearer') {
      throw failure;
    }
    final verified = await JsonWebToken.decodeAndVerify(
      access,
      _manager.keyStore,
      allowedArguments: const ['RS256'],
    );
    final claims = verified.claims.toJson(),
        id = user.parsedIdToken.claims.toJson(),
        now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final aud = claims['aud'];
    if (claims['iss'] != pairing.issuer.toString() ||
        claims['sub'] != pairing.ownerSubject ||
        id['sub'] != pairing.ownerSubject ||
        claims['azp'] != pairing.clientId ||
        !(aud == 'polyloquy-api' ||
            aud is List && aud.contains('polyloquy-api')) ||
        claims['typ'] != 'Bearer' ||
        claims['acr'] != '2' ||
        id['acr'] != '2' ||
        claims['iat'] is! int ||
        claims['exp'] is! int ||
        claims['auth_time'] is! int ||
        claims['iat'] > now + 5 ||
        claims['exp'] <= now ||
        claims['exp'] - claims['iat'] > 300 ||
        claims['exp'] <= claims['iat'] ||
        claims['auth_time'] < 0 ||
        claims['auth_time'] > now ||
        claims.containsKey('nbf') &&
            (claims['nbf'] is! int || claims['nbf'] > now) ||
        claims['jti'] is! String ||
        claims['jti'].isEmpty ||
        claims['sid'] is! String ||
        claims['sid'].isEmpty ||
        claims.containsKey('act') ||
        claims.containsKey('may_act') ||
        claims['scope'] is! String ||
        !(claims['scope'] as String).split(' ').contains('polyloquy:owner') ||
        (claims['scope'] as String).split(' ').contains('offline_access')) {
      throw failure;
    }
    if (_closed) throw failure;
    return AuthTokens(
      access,
      refresh,
      Map<String, dynamic>.unmodifiable(claims),
    );
  }

  @override
  Future<AuthTokens> login() async {
    if (_busy || _closed) {
      throw const AuthFailure('An identity operation is still pending');
    }
    _busy = true;
    var stage = 'identity_configuration';
    try {
      await _init();
      stage = 'browser_authorization';
      _guard.previous = null;
      _http.permitCode();
      final user = await _manager.loginAuthorizationCodeFlow(
        includeIdTokenHintFromCurrentUser: false,
        maxAgeOverride: const Duration(minutes: 5),
      );
      stage = 'signed_token_validation';
      final result = await _validated(user);
      if (DateTime.now().millisecondsSinceEpoch ~/ 1000 -
              result.claims['auth_time'] >
          300) {
        throw const AuthFailure('Recent MFA sign-in required');
      }
      return result;
    } catch (_) {
      throw AuthFailure(
        'Sign-in did not complete. Check your setup and try again.',
        stage,
      );
    } finally {
      _http.seal();
      _busy = false;
    }
  }

  @override
  Future<AuthTokens> refresh(String refreshToken) async {
    if (_busy || _closed) {
      throw const AuthFailure('An identity operation is still pending');
    }
    _busy = true;
    try {
      await _init();
      _guard.previous = refreshToken;
      _http.permitRefresh();
      final user = await _manager.refreshToken(
        overrideRefreshToken: refreshToken,
      );
      return await _validated(user);
    } catch (_) {
      throw const AuthFailure(
        'Session renewal was uncertain or refused. Sign in again.',
      );
    } finally {
      _http.seal();
      _busy = false;
    }
  }

  @override
  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    _http.close();
    _browser?.close();
    if (Platform.isIOS) {
      try {
        await OidcAppleHostApi().cancelApple();
      } catch (_) {
        /* Ownership remains with the caller until the original flow settles. */
      }
    }
    try {
      await _manager.dispose();
    } catch (_) {}
  }
}
