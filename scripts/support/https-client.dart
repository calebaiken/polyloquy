// Disposable API process for verify-loopback-https.mjs. Test credentials and
// the local certificate arrive through an anonymous pipe, never the CLI.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../../clients/polyloquy/lib/agency_api.dart';
import '../../clients/polyloquy/lib/agency_pairing.dart';
import '../../clients/polyloquy/lib/session_authorization.dart';

final class _TestGrant implements AgencyAuthorization {
  @override
  final AgencyPairing pairing;
  @override
  final authorizationContext = Object();
  final String _access;
  int? rejected;

  _TestGrant(Json input)
    : pairing = AgencyPairing.parse(jsonEncode(input['setup'])),
      _access = input['access'] as String {
    if (pairing.origin.host != '127.0.0.1' ||
        pairing.issuer.host != '127.0.0.1' ||
        !pairing.origin.hasPort ||
        !pairing.issuer.hasPort) {
      throw StateError('Expected an isolated loopback fixture');
    }
  }

  @override
  Future<AuthorizationStamp> authorize() async {
    void current() {
      if (rejected != null) throw StateError('Grant retired');
    }

    current();
    return AuthorizationStamp({
      ...pairing.bindingHeaders,
      'authorization': 'Bearer $_access',
    }, current);
  }

  @override
  void reject(int status) => rejected = status;
}

Future<Object?> command(AgencyApi api, _TestGrant grant, Json input) async {
  switch (input['action']) {
    case 'session':
      final value = await api.request('/api/session');
      grant.pairing.verifySession(value);
      return value['deviceId'];
    case 'snapshot':
      return api.snapshot(roomId: input['room'], threadId: input['thread']);
    case 'large':
      final data = await api.snapshot(
        roomId: input['room'],
        threadId: input['thread'],
        nativeView: true,
      );
      final messages = data['messages'] as List;
      return {
        'view': data['view'],
        'messages': messages.length,
        'intact': messages.asMap().entries.every(
          (e) =>
              e.value['content'] == String.fromCharCode(0x4e00 + e.key) * 20000,
        ),
      };
    case 'replay':
      final room = input['room'] as String;
      final ids = <int>[];
      var after = 0, pages = 0;
      while (true) {
        final page = await api.request(
          '/api/events/replay?roomId=$room&protocolVersion=1&limit=500&after=$after',
        );
        if (++pages > 80 ||
            page['roomId'] != room ||
            page['protocolVersion'] != 1) {
          throw StateError('Invalid replay page');
        }
        for (final event in page['events']) {
          if (event['roomId'] != room ||
              event['id'] <= after ||
              event['data']['content'] !=
                  String.fromCharCode(0x4e00 + ids.length) * 20000) {
            throw StateError('Replay content mismatch');
          }
          after = event['id'];
          ids.add(after);
        }
        if (page['nextCursor'] != after)
          throw StateError('Replay cursor mismatch');
        if (page['hasMore'] == false) break;
      }
      final stream = await api.events(room, 0).take(80).toList();
      return {'json': ids, 'stream': stream, 'pages': pages};
    case 'event':
      // A stream interrupted by an upstream close may end cleanly or with
      // an HTTP read error. A separate session check must prove revocation.
      final events = StreamIterator(api.events(input['room'], input['after']));
      try {
        if (input['hold'] == true) {
          if (!await events.moveNext()) throw StateError('No initial event');
          stdout.writeln(jsonEncode({'result': events.current}));
        }
        return await events.moveNext() ? events.current : 'end';
      } on HttpException {
        return 'interrupted';
      } on SocketException {
        return 'interrupted';
      } finally {
        await events.cancel();
      }
    case 'request':
      return api.request(
        input['path'],
        method: input['method'],
        body: input['body'],
      );
    default:
      throw StateError('Unknown fixture command');
  }
}

Future<void> main() async {
  AgencyApi? api;
  late final _TestGrant grant;
  try {
    await for (final line
        in stdin.transform(utf8.decoder).transform(const LineSplitter())) {
      final input = jsonDecode(line) as Json;
      if (api == null) {
        grant = _TestGrant(input);
        // Process-local trust only. The event stream creates its own HttpClient.
        SecurityContext.defaultContext.setTrustedCertificatesBytes(
          utf8.encode(input['cert'] as String),
        );
        api = AgencyApi.secure(grant);
      }
      try {
        final result = await command(api, grant, input);
        stdout.writeln(jsonEncode({'result': result}));
      } on AgencyException catch (error) {
        stdout.writeln(
          jsonEncode({'status': error.status, 'rejected': grant.rejected}),
        );
      }
    }
  } catch (_) {
    stderr.writeln('Dart HTTPS fixture failed.');
    exitCode = 1;
  } finally {
    api?.close();
  }
}
