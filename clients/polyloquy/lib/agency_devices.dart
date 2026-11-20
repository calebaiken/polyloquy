import 'agency_api.dart';
import 'agency_pairing.dart';
import 'session_authorization.dart';

final class AgencyDevice {
  final AgencyDeviceDirectory _directory;
  final String id, label;
  final bool isCurrent, isActive;
  final String? idpCleanup;
  final bool cleanupBlocked;

  AgencyDevice._(
    this._directory,
    this.id,
    this.label,
    this.isCurrent,
    this.isActive,
    this.idpCleanup,
    this.cleanupBlocked,
  );

  bool get canRevoke => _directory._canRevoke(this);
}

final class AgencyDeviceList {
  final List<AgencyDevice> items;
  final bool historyTruncated;

  AgencyDeviceList._(List<AgencyDevice> items, this.historyTruncated)
    : items = List.unmodifiable(items);
}

final class DeviceRevocationResult {
  final String deviceId, idpCleanup;
  DeviceRevocationResult._(this.deviceId, this.idpCleanup);
}

const _invalidList = AgencyException('The device list could not be verified.');
const _uncertain =
    'Revocation could not be confirmed. Refresh the device list before trying again.';
final _clientPattern = RegExp(r'^polyloquy-device-[a-zA-Z0-9_-]{16,80}$');
final _labelControls = RegExp(
  r'[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]',
);

final class AgencyDeviceDirectory {
  final AgencyAuthorization _authorization;
  final AgencyApi _api;
  final AgencyPairing _pairing;
  final Object _context;
  Map<String, AgencyDevice> _loaded = {};
  bool _closed = false, _busy = false;

  AgencyDeviceDirectory.secure(AgencyAuthorization authorization)
    : _authorization = authorization,
      _pairing = authorization.pairing,
      _context = authorization.authorizationContext,
      _api = AgencyApi.secure(authorization);

  bool get _current {
    if (_closed) return false;
    try {
      return _authorization.authorizationContext == _context &&
          _authorization.pairing.namespace == _api.namespace;
    } catch (_) {
      return false;
    }
  }

  void _checkCurrent() {
    if (!_current) {
      throw const AgencyException(
        'Device session changed. Reopen device management.',
      );
    }
  }

  bool _canRevoke(AgencyDevice device) =>
      !_busy &&
      _current &&
      device.isActive &&
      !device.isCurrent &&
      identical(_loaded[device.id], device);

  Future<AgencyDeviceList> load() async {
    _checkCurrent();
    if (_busy) {
      throw const AgencyException('A device operation is already in progress.');
    }
    _busy = true;
    _loaded = {};
    try {
      final session = await _api.request('/api/session', strictJsonBytes: 4096);
      _checkCurrent();
      _pairing.verifySession(session);
      if (session is! Json || session.length != 7) throw _invalidList;
      final currentId = session['deviceId'] as String;
      final page = await _api.request(
        '/api/devices',
        strictJsonBytes: 128 * 1024,
      );
      _checkCurrent();
      if (page is! Json ||
          page.length != 3 ||
          page['limit'] is! int ||
          page['limit'] != 100 ||
          page['historyTruncated'] is! bool ||
          page['items'] is! List) {
        throw _invalidList;
      }
      final rows = page['items'] as List;
      final truncated = page['historyTruncated'] as bool;
      if (rows.length > 100 || (truncated && rows.length != 100)) {
        throw _invalidList;
      }
      final devices = <String, AgencyDevice>{};
      final ids = <String>{}, clients = <String>{};
      for (final row in rows) {
        final device = _readDevice(row, currentId, clients);
        if (!ids.add(device.id.toLowerCase())) throw _invalidList;
        devices[device.id] = device;
      }
      if (devices[currentId]?.isCurrent != true) throw _invalidList;
      _loaded = devices;
      return AgencyDeviceList._(devices.values.toList(), truncated);
    } on AgencyException catch (error) {
      if (error.status == 401) {
        throw const AgencyException('Session unavailable. Sign in again.', 401);
      }
      throw AgencyException(_invalidList.message, error.status);
    } catch (_) {
      throw _invalidList;
    } finally {
      _busy = false;
    }
  }

  AgencyDevice _readDevice(dynamic row, String currentId, Set<String> clients) {
    const allowed = {
      'id',
      'clientId',
      'label',
      'epoch',
      'state',
      'createdAt',
      'revokedAt',
      'idpCleanup',
      'cleanupStatus',
    };
    if (row is! Json || !row.keys.every(allowed.contains)) throw _invalidList;
    final id = row['id'], client = row['clientId'], label = row['label'];
    final epoch = row['epoch'],
        state = row['state'],
        cleanup = row['idpCleanup'];
    if (!isAgencyUuid(id) ||
        !isAgencyUuid(epoch) ||
        client is! String ||
        client.length > 96 ||
        !_clientPattern.hasMatch(client) ||
        !clients.add(client) ||
        label is! String ||
        label.isEmpty ||
        label.length > 80 ||
        !_timestamp(row['createdAt']) ||
        !{'active', 'revoked'}.contains(state)) {
      throw _invalidList;
    }
    final active = state == 'active', current = id == currentId;
    if (current != (client == _pairing.clientId) ||
        (current && !active) ||
        (active &&
            (epoch != _pairing.epoch ||
                row.containsKey('revokedAt') ||
                row.containsKey('idpCleanup') ||
                row.containsKey('cleanupStatus'))) ||
        (!active && !_timestamp(row['revokedAt'])) ||
        (row.containsKey('idpCleanup') &&
            !{'pending', 'complete'}.contains(cleanup))) {
      throw _invalidList;
    }
    var cleanupBlocked = false;
    if (row.containsKey('cleanupStatus')) {
      final job = row['cleanupStatus'];
      if (job is! Json ||
          !{'pending', 'blocked', 'complete'}.contains(job['state']) ||
          (job['state'] == 'complete') != (cleanup == 'complete')) {
        throw _invalidList;
      }
      cleanupBlocked = job['state'] == 'blocked';
    }
    final safeLabel = label.replaceAll(_labelControls, ' ').trim();
    return AgencyDevice._(
      this,
      id as String,
      safeLabel.isEmpty ? 'Unnamed installation' : safeLabel,
      current,
      active,
      cleanup as String?,
      cleanupBlocked,
    );
  }

  static bool _timestamp(dynamic value) =>
      value is String &&
      value.length <= 32 &&
      value.endsWith('Z') &&
      DateTime.tryParse(value) != null;

  Future<DeviceRevocationResult> revoke(AgencyDevice device) async {
    _checkCurrent();
    if (!_canRevoke(device)) {
      throw const AgencyException(
        'Select another active device from a fresh list.',
      );
    }
    _busy = true;
    _loaded = {};
    try {
      final result = await _api.request(
        '/api/devices/${device.id}/revoke',
        method: 'POST',
        body: {},
        strictJsonBytes: 1024,
      );
      _checkCurrent();
      if (result is! Json ||
          result.length != 2 ||
          result['revoked'] != true ||
          !{'pending', 'complete'}.contains(result['idpCleanup'])) {
        throw const AgencyException(_uncertain);
      }
      return DeviceRevocationResult._(
        device.id,
        result['idpCleanup'] as String,
      );
    } on AgencyException catch (error) {
      if (error.status == 401) {
        throw const AgencyException('Session unavailable. Sign in again.', 401);
      }
      if (error.status == 403) {
        throw const AgencyException(
          'Access refused. Sign in again with owner MFA to revoke a device.',
          403,
        );
      }
      throw AgencyException(_uncertain, error.status);
    } catch (_) {
      throw const AgencyException(_uncertain);
    } finally {
      _busy = false;
    }
  }

  void close() {
    _closed = true;
    _loaded = {};
    _api.close();
  }
}
