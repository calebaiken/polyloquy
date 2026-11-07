import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidc/oidc.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/native_oidc.dart';
import 'package:polyloquy/oidc_transport.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/native_session.dart';

import 'auth_support.dart';

// Synthetic HTTP provider with real in-memory RSA signatures, not Keycloak,
// a native browser/plugin, an owner account or an installed-client acceptance.
class _Provider {
  final JsonWebKey key;
  late HttpServer server;
  late AgencyPairing pairing;
  String? nonce, challenge;
  int codes = 0, refreshes = 0, userinfos = 0;
  int lifetime = 300;
  List<String> pkceMethods = ['S256'];
  bool corruptAccessSignature = false;
  Completer<void>? tokenGate, tokenEntered;
  Map<String, dynamic> accessPatch = {}, idPatch = {};
  bool wrongNonce = false, omitRefresh = false, omitId = false;
  bool serverFailed = false;
  final seenPaths = <String>[];
  int browserLaunches = 0;
  final issuedTokens = <String, Map<String, dynamic>>{};
  Map<String, dynamic> keyFacts = {};
  _Provider(this.key);
  String jwt(Map<String, dynamic> claims) {
    final builder = JsonWebSignatureBuilder()
      ..jsonContent = claims
      ..setProtectedHeader('typ', 'JWT')
      ..setProtectedHeader('kid', 'native-fixture')
      ..addRecipient(key, algorithm: 'RS256');
    final encoded = builder.build().toCompactSerialization();
    final header = jsonDecode(
      utf8.decode(
        base64Url.decode(base64Url.normalize(encoded.split('.').first)),
      ),
    );
    keyFacts = {
      'headerKidMatchesPublished': header['kid'] == 'native-fixture',
      'algorithm': header['alg'],
      'use': key.toJson()['use'],
      'key_ops': key.toJson()['key_ops'],
    };
    return encoded;
  }

  Future<void> start() async {
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final callback = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    final port = callback.port;
    await callback.close();
    pairing = AgencyPairing.parse(
      jsonEncode({
        ...setupFields(
          origin: 'http://127.0.0.1:${server.port}',
          issuer: 'http://127.0.0.1:${server.port}/realms/private',
        ),
        'redirectUri': 'http://127.0.0.1:$port/callback',
      }),
      testLoopback: true,
    );
    server.listen((request) async {
      try {
        request.response.headers.contentType = ContentType.json;
        final root = pairing.issuer.toString(), path = request.uri.path;
        seenPaths.add(path);
        dynamic output;
        if (path.endsWith('/.well-known/openid-configuration')) {
          output = {
            'issuer': root,
            'authorization_endpoint': '$root/protocol/openid-connect/auth',
            'token_endpoint': '$root/protocol/openid-connect/token',
            'jwks_uri': '$root/protocol/openid-connect/certs',
            'response_types_supported': ['code'],
            'subject_types_supported': ['public'],
            'id_token_signing_alg_values_supported': ['RS256'],
            'token_endpoint_auth_methods_supported': ['none'],
            'scopes_supported': ['openid', 'polyloquy:owner'],
            'code_challenge_methods_supported': pkceMethods,
            'grant_types_supported': ['authorization_code', 'refresh_token'],
          };
        } else if (path.endsWith('/certs')) {
          final public = {...key.toJson()}
            ..removeWhere(
              (name, _) =>
                  {'d', 'p', 'q', 'dp', 'dq', 'qi', 'oth'}.contains(name),
            );
          public['kid'] = 'native-fixture';
          // A public verification JWK cannot carry the private key's sign use.
          public['key_ops'] = ['verify'];
          output = {
            'keys': [public],
          };
        } else if (path.endsWith('/token/introspect')) {
          expect(
            request.headers.value('authorization'),
            'Basic ${base64Encode(utf8.encode('polyloquy-api:synthetic-introspection-only-32-bytes'))}',
          );
          final body = <int>[];
          await for (final part in request) {
            if (body.length + part.length > 32768) {
              throw StateError('fixture introspection cap');
            }
            body.addAll(part);
          }
          final fields = Uri.splitQueryString(utf8.decode(body));
          output = issuedTokens[fields['token']] ?? {'active': false};
        } else if (path.endsWith('/token')) {
          final bytes = <int>[];
          await for (final part in request) {
            if (bytes.length + part.length > 16384) {
              throw StateError('fixture body cap');
            }
            bytes.addAll(part);
          }
          final fields = Uri.splitQueryString(utf8.decode(bytes));
          expect(fields['client_id'], pairing.clientId);
          expect(fields.containsKey('client_secret'), false);
          expect(request.headers.value('authorization'), null);
          if (fields['grant_type'] == 'authorization_code') {
            codes++;
            expect(fields['redirect_uri'], pairing.redirectUri.toString());
            final verifier = fields['code_verifier']!;
            expect(
              base64Url
                  .encode(sha256.convert(ascii.encode(verifier)).bytes)
                  .replaceAll('=', ''),
              challenge,
            );
          } else {
            expect(fields['grant_type'], 'refresh_token');
            refreshes++;
            if (tokenEntered != null && !tokenEntered!.isCompleted) {
              tokenEntered!.complete();
            }
            await tokenGate?.future;
          }
          final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
          final shared = {
            'iss': root,
            'sub': pairing.ownerSubject,
            'iat': now,
            'exp': now + lifetime,
            'auth_time': now,
            'acr': '2',
            'sid': 'synthetic-session',
          };
          var access = jwt({
            ...shared,
            'aud': 'polyloquy-api',
            'azp': pairing.clientId,
            'typ': 'Bearer',
            'jti': 'synthetic-$codes-$refreshes',
            'scope': 'openid polyloquy:owner',
            ...accessPatch,
          });
          final id = jwt({
            ...shared,
            'aud': pairing.clientId,
            'azp': pairing.clientId,
            'nonce': wrongNonce ? 'foreign-nonce' : nonce,
            ...idPatch,
          });
          if (corruptAccessSignature) {
            final parts = access.split('.');
            parts[2] =
                '${parts[2].startsWith('A') ? 'B' : 'A'}${parts[2].substring(1)}';
            access = parts.join('.');
          }
          issuedTokens[access] = {
            'active': true,
            'sub': pairing.ownerSubject,
            'client_id': pairing.clientId,
            'exp': now + lifetime,
          };
          output = {
            'token_type': 'Bearer',
            'expires_in': lifetime,
            'scope': 'openid polyloquy:owner',
            'access_token': access,
            if (!omitId) 'id_token': id,
            if (!omitRefresh)
              'refresh_token': 'synthetic-refresh-$codes-$refreshes',
          };
        } else {
          userinfos++;
          request.response.statusCode = 404;
          output = {'error': 'Unexpected fixture endpoint'};
        }
        request.response.write(jsonEncode(output));
        await request.response.close();
      } catch (_) {
        serverFailed = true;
        try {
          request.response.statusCode = 500;
          await request.response.close();
        } catch (_) {}
      }
    });
  }

  NativeOidcDriver driver() => NativeOidcDriver(
    pairing,
    testBrowser: NativeBrowserFlow(
      launch: (uri) async {
        browserLaunches++;
        final fields = uri.queryParameters;
        expect(fields['response_type'], 'code');
        expect(fields['code_challenge_method'], 'S256');
        expect(fields['scope'], 'openid polyloquy:owner');
        expect(fields['prompt'], 'login');
        expect(fields['max_age'], '300');
        expect(fields['acr_values'], '2');
        expect(fields['id_token_hint'], null);
        expect(fields['access_token'], null);
        expect(fields['client_secret'], null);
        nonce = fields['nonce'];
        challenge = fields['code_challenge'];
        expect(nonce, isNotEmpty);
        expect(fields['state'], isNotEmpty);
        final client = HttpClient();
        try {
          final response = await (await client.getUrl(
            pairing.redirectUri.replace(
              queryParameters: {
                'code': 'synthetic-code',
                'state': fields['state']!,
                'iss': pairing.issuer.toString(),
              },
            ),
          )).close();
          expect(response.statusCode, 200);
          await response.drain<void>();
        } finally {
          client.close(force: true);
        }
        return true;
      },
    ),
  );
  Future<void> close() async {
    await server.close(force: true);
    expect(
      serverFailed,
      false,
      reason: 'Synthetic provider assertions/handling must succeed independently of expected client denial',
    );
  }
}

void main() {
  late JsonWebKey key;
  setUpAll(() {
    key = JsonWebKey.generate('RS256', keyBitLength: 2048);
  });
  test('real library code flow enforces S256 nonce signature exact owner and new refresh response over HTTP', () async {
    final fixture = _Provider(key);
    await fixture.start();
    final driver = fixture.driver();
    try {
      final login = await driver.login().catchError((Object error) {
        final stage = error is AuthFailure ? error.code : 'non_auth_failure';
        fail(
          'Native OIDC stage=$stage; public fixture endpoints=${fixture.seenPaths}; browserLaunches=${fixture.browserLaunches}; codeExchanges=${fixture.codes}',
        );
      });
      expect(login.claims['sub'], fixture.pairing.ownerSubject);
      expect(fixture.codes, 1);
      final renewed = await driver.refresh(login.refreshToken);
      expect(renewed.refreshToken, isNot(login.refreshToken));
      expect(fixture.refreshes, 1);
      expect(fixture.userinfos, 0);
      final cold = fixture.driver();
      try {
        final restored = await cold.refresh(renewed.refreshToken);
        expect(restored.refreshToken, isNot(renewed.refreshToken));
        expect(fixture.refreshes, 2);
        expect(fixture.browserLaunches, 1);
      } finally {
        await cold.close();
      }
    } finally {
      await driver.close();
      await fixture.close();
    }
  });
  test('wrong nonce and signed foreign owner issuer audience MFA token type and expiry are refused', () async {
    for (final patch in <Map<String, dynamic>>[
      {'sub': 'foreign'},
      {'iss': 'https://foreign.invalid/realms/private'},
      {'aud': 'foreign-api'},
      {'azp': 'polyloquy-device-foreign0123456789012345'},
      {'acr': '1'},
      {'typ': 'ID'},
      {
        'act': {'sub': 'foreign'},
      },
      {'exp': 0},
      {'nbf': DateTime.now().millisecondsSinceEpoch ~/ 1000 + 3600},
      {'nbf': 'invalid-time'},
    ]) {
      final fixture = _Provider(key);
      await fixture.start();
      fixture.accessPatch = patch;
      final driver = fixture.driver();
      try {
        await expectLater(
          driver.login(),
          throwsA(isA<AuthFailure>()),
          reason: patch.keys.first,
        );
        expect(fixture.codes, 1);
        expect(fixture.refreshes, 0);
      } finally {
        await driver.close();
        await fixture.close();
      }
    }
    final fixture = _Provider(key);
    await fixture.start();
    fixture.wrongNonce = true;
    final driver = fixture.driver();
    try {
      await expectLater(driver.login(), throwsA(isA<AuthFailure>()));
      expect(fixture.codes, 1);
    } finally {
      await driver.close();
      await fixture.close();
    }
  });
  test('S256 refusal and invalid access signatures stop before granting native authority', () async {
    final plain = _Provider(key);
    await plain.start();
    plain.pkceMethods = ['plain'];
    final plainDriver = plain.driver();
    try {
      await expectLater(plainDriver.login(), throwsA(isA<AuthFailure>()));
      expect(plain.browserLaunches, 0);
      expect(plain.codes, 0);
    } finally {
      await plainDriver.close();
      await plain.close();
    }
    final forged = _Provider(key);
    await forged.start();
    forged.corruptAccessSignature = true;
    final forgedDriver = forged.driver();
    try {
      await expectLater(forgedDriver.login(), throwsA(isA<AuthFailure>()));
      expect(forged.codes, 1);
    } finally {
      await forgedDriver.close();
      await forged.close();
    }
  });
  test('direct driver callers cannot start a second refresh during an owned exchange', () async {
    final fixture = _Provider(key);
    await fixture.start();
    final driver = fixture.driver();
    try {
      final login = await driver.login();
      fixture.tokenGate = Completer<void>();
      fixture.tokenEntered = Completer<void>();
      final first = driver.refresh(login.refreshToken);
      await fixture.tokenEntered!.future;
      await expectLater(
        driver.refresh(login.refreshToken),
        throwsA(isA<AuthFailure>()),
      );
      expect(fixture.refreshes, 1);
      fixture.tokenGate!.complete();
      await first;
      expect(fixture.refreshes, 1);
    } finally {
      if (fixture.tokenGate?.isCompleted == false) {
        fixture.tokenGate!.complete();
      }
      await driver.close();
      await fixture.close();
    }
  });
  test('raw refresh response cannot silently retain old refresh or identity fields', () async {
    for (final missing in ['refresh', 'id']) {
      final fixture = _Provider(key);
      await fixture.start();
      final driver = fixture.driver();
      try {
        final login = await driver.login();
        fixture.omitRefresh = missing == 'refresh';
        fixture.omitId = missing == 'id';
        await expectLater(
          driver.refresh(login.refreshToken),
          throwsA(isA<AuthFailure>()),
        );
        expect(fixture.refreshes, 1);
      } finally {
        await driver.close();
        await fixture.close();
      }
    }
  });
  test(
    'expired library token cannot initiate a hidden automatic refresh',
    () async {
      final fixture = _Provider(key);
      await fixture.start();
      fixture.lifetime = 3;
      final driver = fixture.driver();
      try {
        await driver.login();
        await Future<void>.delayed(const Duration(milliseconds: 3500));
        expect(fixture.refreshes, 0);
        expect(fixture.codes, 1);
        expect(fixture.userinfos, 0);
      } finally {
        await driver.close();
        await fixture.close();
      }
    },
  );
  test('native OIDC session reads and writes the actual authenticated Node SQLite API and local logout revokes it', () async {
    final fixture = _Provider(key);
    await fixture.start();
    final root = Directory.current.parent.parent;
    expect(
      File('${root.path}/dist/server/app.js').existsSync(),
      true,
      reason: 'Build the retained backend first',
    );
    final process = await Process.start(
      'node',
      [
        '--max-old-space-size=128',
        'clients/polyloquy/test/support/native_agency.mjs',
        fixture.pairing.issuer.toString(),
        fixture.pairing.clientId,
        fixture.pairing.redirectUri.toString(),
      ],
      workingDirectory: root.path,
      environment: {
        for (final key in [
          'SystemRoot',
          'WINDIR',
          'TEMP',
          'TMP',
          'PATH',
          'PATHEXT',
        ])
          if (Platform.environment[key] != null)
            key: Platform.environment[key]!,
        'NODE_OPTIONS': '',
      },
      includeParentEnvironment: false,
    );
    final statuses = <Map<String, dynamic>>[];
    var nativeError = '';
    final errors = process.stderr
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .listen((line) {
          if (nativeError.length < 6000) {
            nativeError +=
                '${line.replaceAll(RegExp(r'[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}'), '[REDACTED_JWT]')}\n';
          }
          try {
            final item = jsonDecode(line);
            if (item is Map<String, dynamic> &&
                item['route'] is String &&
                item['statusCode'] is int &&
                statuses.length < 32) {
              statuses.add({
                'route': item['route'],
                'statusCode': item['statusCode'],
                if (item['diagnostic'] is String)
                  'diagnostic': item['diagnostic'],
              });
            }
          } catch (_) {}
        });
    NativeSession? session;
    AgencyApi? api;
    Object? primaryFailure;
    try {
      final line = await process.stdout
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .first
          .timeout(const Duration(seconds: 15));
      fixture.pairing = AgencyPairing.parse(line, testLoopback: true);
      final store = MemoryCredentials();
      session = NativeSession(
        store,
        testLoopback: true,
        driverFactory: (_) => fixture.driver(),
      );
      await session.login(fixture.pairing).catchError((Object error) {
        fail(
          'Native agency stage=${error is AuthFailure ? error.code : 'non_auth_failure'}; API statuses=$statuses; identity paths=${fixture.seenPaths}; codes=${fixture.codes}; launches=${fixture.browserLaunches}; keyFacts=${fixture.keyFacts}',
        );
      });
      api = AgencyApi.secure(session);
      final created = await api.request(
        '/api/rooms',
        method: 'POST',
        body: {'name': 'Native authenticated fixture'},
      );
      expect(created['id'], isA<String>());
      final snapshot = await api.snapshot();
      expect(
        (snapshot['rooms'] as List).any((room) => room['id'] == created['id']),
        true,
      );
      expect(fixture.codes, 1);
      expect(fixture.refreshes, 0);
      expect(await session.logout(), true);
      expect(store.value, null);
      await expectLater(
        api.request('/api/state'),
        throwsA(isA<AgencyException>()),
      );
    } catch (error) {
      primaryFailure = error;
      rethrow;
    } finally {
      api?.close();
      await session?.dispose();
      try {
        process.stdin.writeln('stop');
        await process.stdin.flush();
      } catch (_) {}
      final exit = await process.exitCode.timeout(
        const Duration(seconds: 8),
        onTimeout: () async {
          process.kill();
          return process.exitCode;
        },
      );
      await errors.cancel();
      await fixture.close();
      if (exit != 0) {
        stderr.writeln(
          'Owned synthetic Node exit=$exit; bounded redacted diagnostics=$nativeError',
        );
      }
      if (primaryFailure == null) {
        expect(
          exit,
          0,
          reason: 'Only the owned synthetic Node process is stopped',
        );
      }
    }
  });
}
