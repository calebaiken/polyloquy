// Opt-in standalone engine probe. This is never imported by the application.
// Only public setup and a separate disposable-fixture control capability enter
// this process. Tokens remain private and only fixed-schema observations leave it.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/native_oidc.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/oidc_transport.dart';
import 'package:polyloquy/session_authorization.dart';

void require(bool condition, String code) {
  if (!condition) throw StateError(code);
}

final clock = Stopwatch()..start();
void frame(String event, [Map<String, Object?> values = const {}]) {
  stdout.writeln(
    jsonEncode({
      'nativeLab': 1,
      'event': event,
      'pid': pid,
      'elapsedUs': clock.elapsedMicroseconds,
      ...values,
    }),
  );
}

class Fixture {
  final Map<String, dynamic> config;
  final String role, operation, root;
  Fixture(this.config, this.role, this.operation, this.root);
  bool get checksRefreshLoss =>
      operation == 'refresh_ack_loss' || operation == 'ack_restart';

  AgencyPairing pairing() {
    final setup = Map<String, dynamic>.from(config['pairings'][role]);
    if (role == 'owner' && operation != 'login_control')
      setup['ownerSubject'] = 'deliberately-wrong-owner';
    return AgencyPairing.parse(jsonEncode(setup), testLoopback: true);
  }

  WindowsCredentialStore store() {
    final run = (config['runId'] as String).replaceAll('-', '');
    return WindowsCredentialStore.forTest(
      'Polyloquy.test.${run}_$role',
      '$root/native-locks/$run/$role.lock',
    );
  }

  Future<Map<String, dynamic>> control(
    String path,
    Map<String, String> body,
  ) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
    try {
      final control = config['fixtureControl'] as Map;
      final uri = Uri.parse(control['origin'] as String);
      require(
        uri.scheme == 'http' &&
            uri.host == '127.0.0.1' &&
            uri.hasPort &&
            uri.path.isEmpty &&
            !uri.hasQuery,
        'control_origin',
      );
      final request = await client.postUrl(uri.resolve(path));
      request.followRedirects = false;
      request.headers.set('authorization', 'Bearer ${control['capability']}');
      request.headers.contentType = ContentType.json;
      request.write(jsonEncode(body));
      final response = await request.close().timeout(
        const Duration(seconds: 6),
      );
      final bytes = <int>[];
      await for (final part in response.timeout(const Duration(seconds: 6))) {
        require(bytes.length + part.length <= 2048, 'control_response_bound');
        bytes.addAll(part);
      }
      require(
        response.statusCode == (path == '/launch' ? 202 : 200),
        'control_status',
      );
      return Map<String, dynamic>.from(jsonDecode(utf8.decode(bytes)));
    } finally {
      client.close(force: true);
    }
  }

  Future<void> barrier(String name) async {
    frame('barrier', {'role': role, 'name': name});
    final deadline = DateTime.now().add(const Duration(seconds: 160));
    while (DateTime.now().isBefore(deadline)) {
      if ((await control('/control', {
            'role': role,
            'barrier': name,
          }))['released'] ==
          true)
        return;
      await Future<void>.delayed(const Duration(milliseconds: 100));
    }
    throw StateError('bounded_barrier_deadline');
  }
}

class AuditStore implements CredentialStore {
  final CredentialStore inner;
  int opens = 0, reads = 0, writes = 0, removes = 0, closes = 0;
  final phases = <String>[];
  String? lastWrite;
  AuditStore(this.inner);
  @override
  Future<void> open() async {
    opens++;
    await inner.open();
  }

  @override
  Future<String?> read() async {
    reads++;
    final result = await inner.read();
    if (result != null) {
      final record = jsonDecode(result) as Map;
      final phase = record['phase'];
      require(
        {'active', 'rotating', 'signing_in', 'signed_out'}.contains(phase),
        'unexpected_record_phase',
      );
      if (phase != 'signed_out') {
        require(
          record.length == (phase == 'active' ? 4 : 3) &&
              record['version'] == 1 &&
              record['pairing'] is Map,
          'unexpected_record_shape',
        );
      }
      frame('protected_record', {
        'phase': phase,
        'bytes': utf8.encode(result).length,
        'refreshPresent': record.containsKey('refresh'),
        'fields': record.length,
      });
    } else {
      frame('protected_record_absent');
    }
    if (lastWrite != null) {
      require(result == lastWrite, 'protected_readback_mismatch');
      frame('protected_readback', {
        'phase': phases.last,
        'bytes': utf8.encode(result!).length,
      });
      lastWrite = null;
    }
    return result;
  }

  @override
  Future<void> replace(String value) async {
    final data = jsonDecode(value) as Map;
    final phase = data['phase'] as String;
    require(
      {'signing_in', 'rotating', 'active', 'signed_out'}.contains(phase),
      'record_phase',
    );
    require(
      phase == 'active' || !data.containsKey('refresh'),
      'marker_contains_refresh',
    );
    require(
      !data.containsKey('access') &&
          !data.containsKey('accessToken') &&
          !data.containsKey('idToken'),
      'record_contains_access',
    );
    await inner.replace(value);
    writes++;
    phases.add(phase);
    lastWrite = value;
    frame('protected_write', {
      'phase': phase,
      'bytes': utf8.encode(value).length,
    });
  }

  @override
  Future<void> remove() async {
    removes++;
    lastWrite = null;
    await inner.remove();
  }

  @override
  Future<void> close() async {
    await inner.close();
    closes++;
  }

  Map<String, Object?> summary() => {
    'opens': opens,
    'reads': reads,
    'writes': writes,
    'removes': removes,
    'closes': closes,
    'phases': phases,
  };

  Future<void> confirmRotatingMarker(
    AgencyPairing pairing,
    bool signedIn,
  ) async {
    final value = await read();
    require(value != null, 'missing_rotating_marker');
    final marker = jsonDecode(value!) as Map;
    final binding = marker['pairing'];
    final expected = pairing.toJson();
    require(
      !signedIn &&
          marker.length == 3 &&
          marker['version'] == 1 &&
          marker['phase'] == 'rotating' &&
          binding is Map &&
          binding.length == expected.length &&
          expected.entries.every((entry) => binding[entry.key] == entry.value),
      'rotating_marker_binding',
    );
    frame('rotating_marker_confirmed', {
      'signedIn': signedIn,
      'bindingMatches': true,
    });
  }
}

class AuditDriver implements AuthDriver {
  final AuthDriver inner;
  final AgencyPairing pairing;
  final Fixture fixture;
  int logins = 0, refreshes = 0, closes = 0;
  AuditDriver(this.inner, this.pairing, this.fixture);
  void accepted(AuthTokens tokens, {String? previous}) {
    final envelope = jsonEncode({
      'version': 1,
      'phase': 'active',
      'pairing': pairing.toJson(),
      'refresh': tokens.refreshToken,
    });
    frame('driver_validated', {
      'refreshBytes': utf8.encode(tokens.refreshToken).length,
      'recordBytes': utf8.encode(envelope).length,
      'publicBindingBytes': utf8.encode(jsonEncode(pairing.toJson())).length,
      'recordCapacity': WindowsCredentialStore.maxBytes,
      'fitsProtectedRecord':
          utf8.encode(envelope).length <= WindowsCredentialStore.maxBytes,
      'rotated': previous == null ? null : tokens.refreshToken != previous,
      'ownerMatches': tokens.claims['sub'] == pairing.ownerSubject,
      'issuerMatches': tokens.claims['iss'] == pairing.issuer.toString(),
      'installationMatches': tokens.claims['azp'] == pairing.clientId,
      'achievedMfa': tokens.claims['acr'] == '2',
    });
  }

  @override
  Future<AuthTokens> login() async {
    logins++;
    frame('driver_entry', {'operation': 'login'});
    final result = await inner.login();
    accepted(result);
    return result;
  }

  @override
  Future<AuthTokens> refresh(String refreshToken) async {
    if (fixture.operation == 'pending_cut')
      await fixture.barrier('pending_before_refresh');
    refreshes++;
    frame('driver_entry', {'operation': 'refresh'});
    final result = await inner.refresh(refreshToken);
    accepted(result, previous: refreshToken);
    if (fixture.role == 'pending' && fixture.operation == 'refresh_ack_loss') {
      throw const AuthFailure(
        'Test fixture withheld the validated refresh result from the session.',
        'sdk_refresh_ack_lost',
      );
    }
    return result;
  }

  @override
  Future<void> close() async {
    await inner.close();
    closes++;
  }
}

Future<int> rawRequest(
  AgencyPairing pairing,
  String path,
  Map<String, String> headers, {
  bool write = false,
}) async {
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
  try {
    final request = await client.openUrl(
      write ? 'POST' : 'GET',
      pairing.origin.resolve(path),
    );
    request.followRedirects = false;
    headers.forEach(request.headers.set);
    if (write) {
      request.headers.contentType = ContentType.json;
      request.write('{"name":"Refused fixture write"}');
    }
    final response = await request.close().timeout(const Duration(seconds: 15));
    await response.drain<void>().timeout(const Duration(seconds: 15));
    return response.statusCode;
  } finally {
    client.close(force: true);
  }
}

Future<void> main() async {
  Fixture? fixture;
  NativeSession? session;
  AgencyApi? api;
  AuditStore? audit;
  final drivers = <AuditDriver>[];
  var exitCode = 1;
  try {
    require(Platform.isWindows, 'windows_only');
    final path = Platform.environment['POLYLOQUY_NATIVE_LAB_CONFIG'];
    require(path != null, 'explicit_fixture_input');
    final file = File(path!).absolute;
    final root = file.parent.resolveSymbolicLinksSync();
    require(
      RegExp(r'keycloak-postgres-runtime-[a-f0-9-]{36}$').hasMatch(root) &&
          file.uri.pathSegments.last == 'native-client-input.json',
      'restricted_fixture_path',
    );
    require(file.lengthSync() <= 32768, 'fixture_input_bound');
    final config = jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
    final role = Platform.environment['POLYLOQUY_NATIVE_LAB_ROLE'] ?? '';
    final operation =
        Platform.environment['POLYLOQUY_NATIVE_LAB_OPERATION'] ?? '';
    require(
      config['kind'] == 'Disposable native Keycloak Windows lab' &&
          RegExp(r'^[a-f0-9-]{36}$').hasMatch(config['runId'] as String) &&
          {'A', 'B', 'state', 'nonce', 'owner', 'pending'}.contains(role) &&
          {
            'login',
            'login_control',
            'restore',
            'hold',
            'compete',
            'pending_cut',
            'refresh_ack_loss',
            'ack_restart',
            'logout',
            'admit',
            'reconnect',
            'outage',
            'cleanup',
          }.contains(operation),
      'fixture_contract',
    );
    fixture = Fixture(config, role, operation, root);
    require(
      !fixture.checksRefreshLoss || role == 'pending',
      'pending_role_required',
    );
    frame('start', {
      'role': role,
      'operation': operation,
      'scope': 'Actual SDK/Windows store, injected form bridge; no installed browser acceptance',
    });
    final selected = fixture;
    audit = AuditStore(selected.store());
    if (operation == 'cleanup') {
      await audit.open();
      await audit.remove();
      require(await audit.read() == null, 'cleanup_record_remaining');
      await audit.close();
      frame('credential_absent', {'role': role});
      exitCode = 0;
      return;
    }
    session = NativeSession(
      audit,
      testLoopback: true,
      probe: selected.checksRefreshLoss
          ? (_, _, {bool revoke = false}) async {
              frame('unexpected_agency_probe');
              throw StateError('unexpected_agency_probe');
            }
          : null,
      driverFactory: (pairing) {
        if (operation == 'ack_restart') {
          frame('unexpected_driver_request');
          throw StateError('unexpected_driver_request');
        }
        final driver = AuditDriver(
          NativeOidcDriver(
            pairing,
            testBrowser: NativeBrowserFlow(
              launch: (uri) async {
                final result = await selected.control('/launch', {
                  'role': role,
                  'url': uri.toString(),
                });
                return result['accepted'] == true;
              },
            ),
          ),
          pairing,
          selected,
        );
        drivers.add(driver);
        frame('driver_constructed');
        return driver;
      },
    );
    if (operation == 'compete') await selected.barrier('cold_start');
    if (operation == 'login' || operation == 'login_control') {
      await session.login(selected.pairing());
    } else {
      await session.restore();
    }
    require(
      !selected.checksRefreshLoss && session.signedIn,
      'unexpected_session_state',
    );
    frame('session_admitted');
    api = AgencyApi.secure(session);
    final state = await api.request('/api/state') as Map;
    require(state['rooms'] is List, 'actual_state_unavailable');
    frame('api_read', {'rooms': (state['rooms'] as List).length});
    if (operation == 'hold' || operation == 'compete') {
      final recordBefore = await audit.read();
      await selected.barrier('lease_held');
      require(
        recordBefore != null && await audit.read() == recordBefore,
        'lease_owner_record_changed',
      );
      frame('lease_owner_record_preserved', {'unchanged': true});
    }
    if (operation == 'login' && role == 'A') {
      final stamp = await session.authorize();
      final anonymous = await rawRequest(
        session.pairing,
        '/api/rooms',
        {},
        write: true,
      );
      final wrong = await rawRequest(session.pairing, '/api/rooms', {
        ...stamp.headers,
        'x-polyloquy-epoch': '00000000-0000-4000-8000-000000000000',
      }, write: true);
      require(anonymous == 401 && wrong == 409, 'invalid_authority_admitted');
      final after = await api.request('/api/state') as Map;
      require(
        (after['rooms'] as List).length == (state['rooms'] as List).length,
        'denied_write_side_effect',
      );
      final room = await api.request(
        '/api/rooms',
        method: 'POST',
        body: {'name': 'Disposable native SDK room'},
      ) as Map;
      final thread = await api.request(
        '/api/rooms/${room['id']}/threads',
        method: 'POST',
        body: {'title': 'Native SDK work'},
      ) as Map;
      frame('api_write', {
        'roomId': room['id'],
        'threadId': thread['id'],
        'anonymousStatus': anonymous,
        'wrongEpochStatus': wrong,
      });
    }
    if (operation == 'admit' || operation == 'reconnect') {
      final work = config['work'] as Map;
      final run = await api.request(
        '/api/threads/${work['threadId']}/runs',
        method: 'POST',
        body: Map<String, dynamic>.from(work['body']),
      ) as Map;
      frame('run_receipt', {'runId': run['id'], 'state': run['state']});
    }
    if (operation == 'outage') {
      final stamp = await session.authorize();
      await selected.barrier('idp_unavailable');
      final denied = await rawRequest(
        session.pairing,
        '/api/rooms',
        stamp.headers,
        write: true,
      );
      require(denied == 401, 'unavailable_introspection_admitted_write');
      frame('introspection_unavailable', {
        'status': denied,
        'fault':
            'Actual confidential provider client disabled; not a process crash',
      });
    }
    if (operation == 'logout') {
      final stamp = await session.authorize();
      final oldHeaders = Map<String, String>.from(stamp.headers);
      final streamClient = HttpClient();
      var streamEnded = false;
      final streamDone = Completer<void>();
      StreamSubscription<List<int>>? subscription;
      late final bool remote;
      try {
        final streamRequest = await streamClient.getUrl(
          session.pairing.origin.resolve(
            '/api/events?roomId=${config['roomId']}&after=0',
          ),
        );
        oldHeaders.forEach(streamRequest.headers.set);
        final streamResponse = await streamRequest.close().timeout(
          const Duration(seconds: 15),
        );
        require(streamResponse.statusCode == 200, 'event_stream_not_admitted');
        subscription = streamResponse.listen(
          (_) {},
          onDone: () {
            streamEnded = true;
            if (!streamDone.isCompleted) streamDone.complete();
          },
          onError: (Object _) {
            streamEnded = true;
            if (!streamDone.isCompleted) streamDone.complete();
          },
        );
        require(!streamEnded, 'event_stream_closed_before_logout');
        frame('raw_server_stream_open');
        remote = await session.logout();
        await streamDone.future.timeout(const Duration(seconds: 8));
        frame('raw_server_stream_closed_after_logout');
      } finally {
        try {
          await subscription?.cancel();
        } finally {
          streamClient.close(force: true);
        }
      }
      require(
        remote && !session.signedIn && await audit.read() == null,
        'logout_not_confirmed',
      );
      final denied = await rawRequest(
        selected.pairing(),
        '/api/state',
        oldHeaders,
      );
      require(denied == 401, 'tombstone_not_enforced');
      frame('logout', {
        'localRecordAbsent': true,
        'remoteLocalGrantRevoked': remote,
        'oldAccessStatus': denied,
        'idpRetirementExecuted': false,
      });
    }
    exitCode = 0;
  } on AuthFailure catch (error) {
    frame('auth_refused', {'code': error.code ?? 'auth_failure'});
    if (fixture?.checksRefreshLoss == true) {
      try {
        await audit!.confirmRotatingMarker(
          fixture!.pairing(),
          session!.signedIn,
        );
      } catch (_) {
        frame('probe_refused', {'code': 'fixture_or_runtime_failure'});
      }
    }
  } catch (_) {
    frame('probe_refused', {'code': 'fixture_or_runtime_failure'});
  } finally {
    api?.close();
    try {
      await session?.dispose();
      if (session == null) await audit?.close();
    } catch (_) {
      frame('cleanup_unconfirmed');
      exitCode = 1;
    }
    frame('end', {
      'exitCode': exitCode,
      'signedInAfterClose': session?.signedIn ?? false,
      'store': audit?.summary(),
      'driverCount': drivers.length,
      'loginEntries': drivers.fold<int>(0, (v, d) => v + d.logins),
      'refreshEntries': drivers.fold<int>(0, (v, d) => v + d.refreshes),
      'driverCloses': drivers.fold<int>(0, (v, d) => v + d.closes),
    });
    await stdout.flush();
    exit(exitCode);
  }
}
