import 'dart:convert';
import 'dart:math';

import 'agency_api.dart';
import 'agency_pairing.dart';
import 'native_enrollment.dart';
import 'session_authorization.dart';

enum EnrollmentPlatform {
  windows('Windows', 'http://127.0.0.1:18282/callback'),
  ios('iPhone', 'app.polyloquy:/callback');

  const EnrollmentPlatform(this.title, this.callback);
  final String title, callback;
}

const _invalid = AgencyException('Could not verify the invitation response.');
const _unavailable = AgencyException(
  'Reopen invitations in your current session.',
);
const _unconfirmed = AgencyException(
  'The agency did not confirm the operation.',
);
final _unsafe = RegExp(
  r'[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]',
);
bool validInstallationName(String name) =>
    name.isNotEmpty &&
    name.length <= 80 &&
    name == name.trim() &&
    !_unsafe.hasMatch(name) &&
    utf8.decode(utf8.encode(name)) == name;

final class OwnerInvitation {
  final String id, clientId, deviceId, label, state;
  final EnrollmentPlatform platform;
  final int createdAt, expiresAt;
  final bool deliveryAvailable;

  OwnerInvitation._(
    this.id,
    this.clientId,
    this.deviceId,
    this.label,
    this.state,
    this.platform,
    this.createdAt,
    this.expiresAt,
    this.deliveryAvailable,
  );

  bool get closed => state == 'retired' || state == 'consumed';
  bool get expired => DateTime.now().millisecondsSinceEpoch >= expiresAt;

  static OwnerInvitation _parse(
    dynamic data,
    AgencyPairing owner,
    String currentDevice,
  ) {
    if (data is! Json || data.length != 9) throw _invalid;
    final id = data['id'], device = data['deviceId'], client = data['clientId'];
    final label = data['label'],
        state = data['state'],
        available = data['deliveryAvailable'];
    final created = data['createdAt'], expiry = data['expiresAt'];
    if (!isAgencyUuid(id) ||
        !isAgencyUuid(device) ||
        id == device ||
        id == currentDevice ||
        device == currentDevice ||
        client is! String ||
        !client.startsWith('polyloquy-device-') ||
        !isAgencyUuid(client.substring('polyloquy-device-'.length)) ||
        client == owner.clientId ||
        label is! String ||
        !validInstallationName(label) ||
        !const {
          'reserved',
          'provisioning',
          'ready',
          'uncertain',
          'retired',
          'consumed',
        }.contains(state) ||
        available is! bool ||
        (available && state != 'ready') ||
        created is! int ||
        created < 0 ||
        expiry is! int ||
        expiry > 8640000000000000 ||
        expiry <= created ||
        expiry - created != 600000) {
      throw _invalid;
    }
    final platform = EnrollmentPlatform.values
        .where((p) => p.name == data['platform'])
        .firstOrNull;
    if (platform == null) throw _invalid;
    return OwnerInvitation._(
      id,
      client,
      device,
      label,
      state,
      platform,
      created,
      expiry,
      available,
    );
  }

  bool _matches(OwnerInvitation other) =>
      id == other.id &&
      clientId == other.clientId &&
      deviceId == other.deviceId &&
      label == other.label &&
      platform == other.platform &&
      createdAt == other.createdAt &&
      expiresAt == other.expiresAt;
}

/// Only the confirmed, public reservation is retained across focus loss.
/// A new controller must recheck both session and agency before using it.
final class PausedInvitation {
  final OwnerInvitation _record;
  final Object _context;
  final String _device, _namespace;
  PausedInvitation._(
    this._record,
    this._context,
    this._device,
    this._namespace,
  );
}

/// One owner action at a time, bound to the original login and installation.
/// Never persist the request, setup or ticket. No automatic command retries.
final class OwnerEnrollment {
  final AgencyAuthorization _auth;
  final Object _context;
  final AgencyPairing _owner;
  final String _device;
  final AgencyApi _api;
  OwnerInvitation? _current;
  Json? _intent;
  bool _resumed = false;
  bool get _originated => _intent != null || _resumed;

  PausedInvitation? get pause {
    final record = _current;
    if (record == null || _busy || !canDeliver(record)) return null;
    return PausedInvitation._(record, _context, _device, _owner.namespace);
  }

  Future<OwnerInvitation> resume(PausedInvitation paused) => _run(() async {
    if (_current != null ||
        _intent != null ||
        paused._context != _context ||
        paused._namespace != _owner.namespace ||
        paused._device != _device ||
        paused._record.expired) {
      throw _unavailable;
    }
    final record = paused._record;
    final fresh = OwnerInvitation._parse(
      await _send('/${record.id}'),
      _owner,
      _device,
    );
    _check();
    if (!record._matches(fresh)) throw _invalid;
    _resumed = true;
    _current = fresh;
    return fresh;
  });
  bool _busy = false, _closed = false, _deliveryAttempted = false;

  OwnerEnrollment(AgencyAuthorization auth, this._device)
    : _auth = auth,
      _context = auth.authorizationContext,
      _owner = auth.pairing,
      _api = AgencyApi.secure(auth) {
    if (!isAgencyUuid(_device)) {
      _api.close();
      throw _unavailable;
    }
  }

  bool get active {
    try {
      return !_closed &&
          _auth.authorizationContext == _context &&
          _auth.pairing.namespace == _owner.namespace;
    } catch (_) {
      return false;
    }
  }

  void _check() {
    if (!active) throw _unavailable;
  }

  Future<T> _run<T>(Future<T> Function() operation) async {
    _check();
    if (_busy) throw _unavailable;
    _busy = true;
    try {
      final value = await operation();
      _check();
      return value;
    } on AgencyException catch (error) {
      // No upstream message or response content crosses the UI boundary.
      throw AgencyException(_unconfirmed.message, error.status);
    } catch (_) {
      throw _unconfirmed;
    } finally {
      _busy = false;
    }
  }

  Future<dynamic> _send(String path, [Json? body]) => _api.request(
    '/api/enrollments$path',
    method: body == null ? 'GET' : 'POST',
    body: body,
    strictJsonBytes: 4096,
    assertRequestCurrent: _check,
  );

  OwnerInvitation _accept(dynamic data, {String? id, bool retiring = false}) {
    _check();
    final next = OwnerInvitation._parse(data, _owner, _device);
    final prior = _current;
    if ((id != null && next.id != id) ||
        (_intent != null &&
            (_intent!['platform'] != next.platform.name ||
                _intent!['label'] != next.label)) ||
        (prior != null &&
            (!prior._matches(next) ||
                (prior.closed && prior.state != next.state))) ||
        (retiring && next.state != 'retired')) {
      throw _invalid;
    }
    _current = next;
    return next;
  }

  Future<OwnerInvitation> create(String label, EnrollmentPlatform platform) =>
      _run(() async {
        if (_current != null || !validInstallationName(label)) throw _invalid;
        if (_intent == null) {
          final random = Random.secure();
          _intent = {
            'requestKey': base64UrlEncode(
              List.generate(24, (_) => random.nextInt(256)),
            ),
            'label': label,
            'platform': platform.name,
            'redirectUri': platform.callback,
          };
        }
        // An explicit retry after a lost response must use the original reservation.
        if (_intent!['platform'] != platform.name ||
            _intent!['label'] != label) {
          throw _invalid;
        }
        return _accept(await _send('', _intent));
      });

  Future<OwnerInvitation> status(String id) => _run(() async {
    if (!isAgencyUuid(id) ||
        (_current != null && _current!.id != id) ||
        (_current == null && _intent != null)) {
      throw _invalid;
    }
    return _accept(await _send('/$id'), id: id);
  });

  void _selected(OwnerInvitation selected) {
    _check();
    if (!identical(_current, selected) || selected.closed) throw _invalid;
  }

  bool canDeliver(OwnerInvitation selected) =>
      active &&
      identical(_current, selected) &&
      _originated &&
      !_deliveryAttempted &&
      selected.deliveryAvailable &&
      !selected.expired;

  // Only the originating operation knows the exact callback. Status lookup
  // by ID alone can inspect or retire, never guess a callback for setup.
  AgencyPairing setup(OwnerInvitation selected) {
    _selected(selected);
    if (!_originated || selected.state != 'ready' || selected.expired) {
      throw _invalid;
    }
    return AgencyPairing.parse(
      jsonEncode({
        ..._owner.toJson(),
        'clientId': selected.clientId,
        'redirectUri': selected.platform.callback,
        'platform': selected.platform.name,
      }),
      testLoopback: _owner.testLoopback,
    );
  }

  Future<EnrollmentInvitation> deliver(OwnerInvitation selected) =>
      _run(() async {
        if (!canDeliver(selected)) throw _invalid;
        setup(selected);
        _deliveryAttempted = true;
        final data = await _send('/${selected.id}/delivery', {});
        _selected(selected);
        if (data is! Json ||
            data.length != 3 ||
            data['enrollmentId'] != selected.id ||
            data['expiresAt'] is! int ||
            data['expiresAt'] != selected.expiresAt ||
            selected.expired ||
            data['ticket'] is! String) {
          throw _invalid;
        }
        return EnrollmentInvitation(selected.id, data['ticket']);
      });

  Future<OwnerInvitation> retire(OwnerInvitation selected) => _run(() async {
    _selected(selected);
    return _accept(
      await _send('/${selected.id}/retire', {}),
      id: selected.id,
      retiring: true,
    );
  });

  void close() {
    _closed = true;
    _intent = null;
    _current = null;
    _api.close();
  }
}
