import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/session_authorization.dart';
import 'package:polyloquy/oidc_transport.dart';

import 'auth_support.dart';

class _Authorization implements AgencyAuthorization {
  @override
  AgencyPairing pairing;
  int context = 0, calls = 0;
  final rejected = <int>[];
  Future<AuthorizationStamp> Function()? held;
  _Authorization(this.pairing);
  @override
  Object get authorizationContext => context;
  @override
  Future<AuthorizationStamp> authorize() async {
    calls++;
    return held != null
        ? held!()
        : AuthorizationStamp({
            ...pairing.bindingHeaders,
            'authorization': 'Bearer synthetic-access',
          }, () {});
  }

  @override
  void reject(int status) {
    rejected.add(status);
  }
}

AgencyPairing _pairing(int port) => AgencyPairing.parse(
  jsonEncode(setupFields(origin: 'http://127.0.0.1:$port')),
  testLoopback: true,
);
Future<void> main() async {
  test('secure requests carry exact binding in headers and freeze mutable authorization to the original origin and generation', () async {
    var received = 0;
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      received++;
      expect(request.headers.value('authorization'), 'Bearer synthetic-access');
      expect(
        request.headers.value('x-polyloquy-agency'),
        pairingFixture().agencyId,
      );
      request.response.headers.contentType = ContentType.json;
      request.response.write('{"ok":true}');
      await request.response.close();
    });
    final authorization = _Authorization(_pairing(server.port)),
        api = AgencyApi.secure(_Authorization(_pairing(server.port)));
    try {
      expect(await api.request('/api/health'), {'ok': true});
      expect(received, 1);
      final old = AgencyApi.secure(authorization),
          entered = Completer<void>(),
          release = Completer<AuthorizationStamp>();
      authorization.held = () {
        entered.complete();
        return release.future;
      };
      final pending = old.request('/api/health');
      final denied = expectLater(pending, throwsA(isA<AgencyException>()));
      await entered.future;
      authorization.pairing = AgencyPairing.parse(
        jsonEncode(setupFields(origin: 'https://foreign.example')),
      );
      authorization.context++;
      release.complete(
        AuthorizationStamp({
          'authorization': 'Bearer foreign-owner-token',
        }, () {}),
      );
      await denied;
      expect(received, 1);
      expect(old.origin.host, '127.0.0.1');
      expect(old.namespace, contains('127.0.0.1'));
      await expectLater(
        old.request('/api/health'),
        throwsA(isA<AgencyException>()),
      );
      expect(authorization.calls, 1);
      old.close();
    } finally {
      api.close();
      await server.close(force: true);
    }
  });
  test(
    'closed transport cannot send after a delayed authorization completes',
    () async {
      var received = 0;
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((request) async {
        received++;
        await request.response.close();
      });
      final auth = _Authorization(_pairing(server.port)),
          held = Completer<AuthorizationStamp>(),
          entered = Completer<void>();
      auth.held = () {
        entered.complete();
        return held.future;
      };
      final api = AgencyApi.secure(auth);
      try {
        final request = api.request(
          '/api/rooms',
          method: 'POST',
          body: {'name': 'unsent'},
        );
        final denied = expectLater(request, throwsA(isA<AgencyException>()));
        await entered.future;
        api.close();
        held.complete(
          AuthorizationStamp({
            'authorization': 'Bearer synthetic-access',
          }, () {}),
        );
        await denied;
        expect(received, 0);
      } finally {
        api.close();
        await server.close(force: true);
      }
    },
  );
  test('business conflict retains sign-in while an empty revoked response invalidates it', () async {
    var mode = 'business';
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      request.response.statusCode = mode == 'business' ? 409 : 401;
      if (mode == 'business') {
        request.response.headers.contentType = ContentType.json;
        request.response.write('{"error":"Business conflict"}');
      }
      await request.response.close();
    });
    final auth = _Authorization(_pairing(server.port)),
        api = AgencyApi.secure(_Authorization(_pairing(server.port)));
    final bound = AgencyApi.secure(auth);
    try {
      await expectLater(
        bound.request('/api/rooms'),
        throwsA(isA<AgencyException>()),
      );
      expect(auth.rejected, isEmpty);
      mode = 'revoked';
      await expectLater(
        bound.request('/api/state'),
        throwsA(isA<AgencyException>()),
      );
      expect(auth.rejected, [401]);
    } finally {
      api.close();
      bound.close();
      await server.close(force: true);
    }
  });
  test('owned browser callback rejects malformed state host method and UTF8 then accepts the exact bounded callback', () async {
    final probe = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0),
        port = probe.port;
    await probe.close();
    final p = AgencyPairing.parse(
      jsonEncode({
        ...setupFields(),
        'redirectUri': 'http://127.0.0.1:$port/callback',
      }),
    );
    final statuses = <int>[];
    late NativeBrowserFlow browser;
    browser = NativeBrowserFlow(
      timeout: const Duration(seconds: 4),
      launch: (uri) async {
        final client = HttpClient();
        try {
          for (final path in [
            '/wrong?state=expected&code=x',
            '/callback?state=foreign&code=x',
            '/callback?state=expected&code=x&code=y',
          ]) {
            final response = await (await client.getUrl(
              Uri.parse('http://127.0.0.1:$port$path'),
            )).close();
            statuses.add(response.statusCode);
            await response.drain<void>();
          }
          for (final target in [
            '/callback?state=%FF&code=x',
            'http://foreign.invalid/callback?state=expected&code=x',
            '/callback?state=expected&code=x',
          ]) {
            final raw = await Socket.connect(
              InternetAddress.loopbackIPv4,
              port,
            );
            final body = target == '/callback?state=expected&code=x';
            raw.write(
              'GET $target HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nConnection: close\r\n${body ? 'Content-Length: 1\r\n' : ''}\r\n${body ? 'x' : ''}',
            );
            await raw.flush();
            final text = await utf8.decoder
                .bind(raw)
                .join()
                .timeout(const Duration(seconds: 2));
            expect(text, startsWith('HTTP/1.1 400'));
            raw.destroy();
          }
          final request = await client.getUrl(
            p.redirectUri.replace(
              queryParameters: {
                'state': 'expected',
                'code': 'valid',
                'iss': p.issuer.toString(),
              },
            ),
          );
          final response = await request.close();
          expect(response.statusCode, 200);
          expect(
            response.headers.value('content-security-policy'),
            contains("default-src 'none'"),
          );
          final page = await utf8.decoder.bind(response).join();
          expect(page, isNot(contains('google')));
          expect(page, isNot(contains('http')));
        } finally {
          client.close(force: true);
        }
        return true;
      },
    );
    try {
      final callback = await browser.authorize(
        p,
        Uri.parse('${p.issuer}/protocol/openid-connect/auth'),
        {
          'state': 'expected',
          'nonce': 'expected-nonce',
          'response_type': 'code',
          'code_challenge_method': 'S256',
          'code_challenge': 'synthetic-challenge',
        },
      );
      expect(statuses, [400, 400, 400]);
      expect(callback.queryParameters['code'], 'valid');
    } finally {
      browser.close();
    }
  });
  test('owned browser cancellation closes the listener and cannot complete with a late callback', () async {
    final probe = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0),
        port = probe.port;
    await probe.close();
    final p = AgencyPairing.parse(
      jsonEncode({
        ...setupFields(),
        'redirectUri': 'http://127.0.0.1:$port/callback',
      }),
    );
    final entered = Completer<void>();
    final browser = NativeBrowserFlow(
      launch: (_) async {
        entered.complete();
        return true;
      },
    );
    final pending = browser.authorize(
      p,
      Uri.parse('${p.issuer}/protocol/openid-connect/auth'),
      {
        'state': 'expected',
        'nonce': 'expected',
        'response_type': 'code',
        'code_challenge_method': 'S256',
      },
    );
    final denied = expectLater(pending, throwsA(isA<AuthFailure>()));
    await entered.future;
    browser.close();
    await denied;
    final rebound = await ServerSocket.bind(InternetAddress.loopbackIPv4, port);
    await rebound.close();
  });
}
