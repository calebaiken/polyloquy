import 'package:flutter/material.dart';

import 'agency_api.dart';
import 'agency_devices.dart';
import 'owner_enrollment.dart';
import 'owner_invitation_panel.dart';
import 'session_authorization.dart';

class DeviceManagement extends StatefulWidget {
  final AgencyAuthorization authorization;
  final Future<void> Function()? onVerifyOwnerMfa;
  const DeviceManagement({
    super.key,
    required this.authorization,
    this.onVerifyOwnerMfa,
  });

  @override
  State<DeviceManagement> createState() => _DeviceManagementState();
}

class _DeviceManagementState extends State<DeviceManagement>
    with WidgetsBindingObserver {
  AgencyDeviceDirectory? _directory;
  OwnerEnrollment? _owner;
  PausedInvitation? _paused;
  late Object _authorizationContext;
  AgencyDeviceList? _list;
  AgencyDevice? _selected;
  int _selectionVersion = 0;
  final _cancelFocus = FocusNode();
  final _returnFocus = FocusNode();
  String? _returnFocusId;
  bool _needsMfa = false;
  bool _busy = false;
  String _notice = '';

  @override
  void initState() {
    super.initState();
    _authorizationContext = widget.authorization.authorizationContext;
    WidgetsBinding.instance.addObserver(this);
  }

  bool get _foreground {
    final state = WidgetsBinding.instance.lifecycleState;
    return state == null || state == AppLifecycleState.resumed;
  }

  bool _current(AgencyDeviceDirectory directory) =>
      mounted &&
      _foreground &&
      identical(directory, _directory) &&
      widget.authorization.authorizationContext == _authorizationContext;

  void _clear() {
    final directory = _directory;
    _directory = null;
    _paused = null;
    _owner?.close();
    _owner = null;
    _selected = null;
    _returnFocusId = null;
    _needsMfa = false;
    _list = null;
    _busy = false;
    _notice = '';
    directory?.close();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed && _directory != null) {
      final paused = _owner == null ? _paused : _owner!.pause;
      setState(() {
        _clear();
        _paused = paused;
      });
    }
  }

  @override
  void didUpdateWidget(DeviceManagement oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.authorization, widget.authorization) ||
        _authorizationContext != widget.authorization.authorizationContext) {
      _clear();
      _authorizationContext = widget.authorization.authorizationContext;
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _clear();
    _cancelFocus.dispose();
    _returnFocus.dispose();
    super.dispose();
  }

  Future<void> _open() async {
    if (!mounted ||
        _directory != null ||
        !_foreground ||
        _authorizationContext != widget.authorization.authorizationContext) {
      return;
    }
    late final AgencyDeviceDirectory directory;
    try {
      directory = AgencyDeviceDirectory.secure(widget.authorization);
    } catch (_) {
      setState(
        () => _notice = 'Could not open installations for this session.',
      );
      return;
    }
    _directory = directory;
    await _load(directory);
  }

  Future<void> _load(
    AgencyDeviceDirectory directory, {
    String notice = '',
    String? refreshedNotice,
  }) async {
    if (_busy || _owner != null || !_current(directory)) return;
    setState(() {
      _selected = null;
      _returnFocusId = null;
      _needsMfa = false;
      _list = null;
      _busy = true;
      _notice = notice.isEmpty ? 'Loading installations…' : notice;
    });
    try {
      final devices = await directory.load();
      if (!_current(directory)) return;
      setState(() {
        _list = devices;
        _notice = refreshedNotice ?? notice;
        _busy = false;
      });
    } catch (error) {
      if (!_current(directory)) return;
      final message = error is AgencyException
          ? error.message
          : 'Could not load installations. Check your connection and refresh.';
      setState(() {
        _busy = false;
        _notice = notice.isEmpty ? message : '$notice $message';
      });
    }
  }

  void _select(AgencyDeviceDirectory directory, AgencyDevice device) {
    if (!_current(directory) ||
        _busy ||
        _selected != null ||
        _owner != null ||
        !device.canRevoke ||
        _list?.items.contains(device) != true) {
      return;
    }
    setState(() {
      _selected = device;
      _selectionVersion++;
      _returnFocusId = null;
      _notice = '';
    });
    _focusAfterLayout(directory, _cancelFocus);
  }

  void _focusAfterLayout(AgencyDeviceDirectory directory, FocusNode node) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current(directory) && node.context != null && node.canRequestFocus) {
        node.requestFocus();
      }
    });
  }

  Future<void> _confirm(
    AgencyDeviceDirectory directory,
    AgencyDevice device,
    int version,
  ) async {
    if (!_current(directory) ||
        _busy ||
        version != _selectionVersion ||
        !identical(device, _selected)) {
      return;
    }
    final target = '${device.label} (${device.id})';
    setState(() {
      _selected = null;
      _list = null;
      _busy = true;
      _notice = 'Revoking access for $target…';
    });
    try {
      final result = await directory.revoke(device);
      if (!_current(directory)) return;
      _busy = false;
      final revoked = 'Agency access revoked for $target.';
      await _load(
        directory,
        notice: result.idpCleanup == 'pending'
            ? '$revoked Identity-provider cleanup is pending.'
            : revoked,
        refreshedNotice: revoked,
      );
    } catch (error) {
      if (!_current(directory)) return;
      setState(() {
        _busy = false;
        _needsMfa = error is AgencyException && error.status == 403;
        _notice = _needsMfa
            ? 'Recent owner MFA is required. Verify your identity, then reopen the list and choose the installation again.'
            : error is AgencyException
            ? error.message
            : 'Revocation could not be confirmed. Refresh the device list before trying again.';
      });
    }
  }

  Widget _row(AgencyDeviceDirectory directory, AgencyDevice device) => Row(
    children: [
      Expanded(
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(device.label, style: Theme.of(context).textTheme.titleSmall),
              Text(device.id, style: Theme.of(context).textTheme.bodySmall),
              Text(
                [
                  if (device.isCurrent) 'This installation',
                  device.isActive ? 'Active' : 'Revoked',
                ].join(' · '),
              ),
              if (device.cleanupBlocked)
                const Text(
                  'Identity-provider cleanup is blocked. Contact your agency operator.',
                )
              else if (!device.isActive && device.idpCleanup == 'pending')
                const Text('Identity-provider cleanup pending'),
              if (!device.isActive && device.idpCleanup == 'complete')
                const Text('Identity-provider cleanup complete'),
            ],
          ),
        ),
      ),
      if (device.canRevoke)
        TextButton(
          focusNode: _returnFocusId == device.id ? _returnFocus : null,
          onPressed: () => _select(directory, device),
          child: Text(
            'Revoke',
            semanticsLabel: 'Revoke ${device.label}, ${device.id}',
          ),
        ),
    ],
  );

  @override
  Widget build(BuildContext context) {
    final directory = _directory;
    if (directory == null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          OutlinedButton(
            onPressed: _open,
            child: const Text('Manage installations'),
          ),
          if (_notice.isNotEmpty)
            Semantics(liveRegion: true, child: Text(_notice)),
        ],
      );
    }
    final list = _list;
    final selected = _selected;
    final version = _selectionVersion;
    final verify = widget.onVerifyOwnerMfa;
    final owner = _owner;
    if (owner != null) {
      return OwnerInvitationPanel(
        key: ObjectKey(owner),
        owner: owner,
        paused: _paused,
        onVerify: verify == null
            ? null
            : () async {
                if (!_current(directory)) return;
                setState(_clear);
                await verify();
              },
        onClose: () {
          if (!_current(directory) || !identical(_owner, owner)) return;
          owner.close();
          _owner = null;
          _paused = null;
          _load(directory);
        },
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text(
            'Installations',
            style: Theme.of(context).textTheme.titleMedium,
          ),
        ),
        if (_notice.isNotEmpty)
          Semantics(liveRegion: true, child: Text(_notice)),
        if (selected != null) ...[
          const SizedBox(height: 8),
          Semantics(
            liveRegion: true,
            child: Text(
              'Revoke access for ${selected.label}?',
              semanticsLabel:
                  'Revoke access for ${selected.label}, ${selected.id}?',
            ),
          ),
          Text(selected.id),
          const Text(
            'This installation will lose access to the agency. Restoring access requires a new enrollment.',
          ),
          Wrap(
            spacing: 8,
            children: [
              OutlinedButton(
                focusNode: _cancelFocus,
                onPressed: () {
                  if (_current(directory) &&
                      version == _selectionVersion &&
                      identical(_selected, selected)) {
                    setState(() {
                      _selected = null;
                      _returnFocusId = selected.id;
                    });
                    _focusAfterLayout(directory, _returnFocus);
                  }
                },
                child: const Text('Cancel'),
              ),
              FilledButton(
                onPressed: () => _confirm(directory, selected, version),
                child: const Text('Confirm revocation'),
              ),
            ],
          ),
        ],
        Visibility(
          visible: selected == null,
          maintainState: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (list != null) ...[
                if (list.historyTruncated)
                  const Text('Older installations are omitted from this list.'),
                if (list.items.isEmpty)
                  const Text('No installations were returned.'),
                if (list.items.isNotEmpty)
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxHeight: 360),
                    child: ListView.separated(
                      primary: false,
                      shrinkWrap: true,
                      itemCount: list.items.length,
                      itemBuilder: (context, i) =>
                          _row(directory, list.items[i]),
                      separatorBuilder: (context, i) =>
                          const Divider(height: 1),
                    ),
                  ),
              ],
              Wrap(
                spacing: 8,
                children: [
                  if (list != null &&
                      list.items.any((device) => device.isCurrent))
                    FilledButton(
                      onPressed: () {
                        if (!_current(directory) ||
                            _busy ||
                            _owner != null ||
                            !identical(_list, list) ||
                            _selected != null) {
                          return;
                        }
                        final current = list.items.singleWhere(
                          (d) => d.isCurrent,
                        );
                        setState(() {
                          _owner = OwnerEnrollment(
                            widget.authorization,
                            current.id,
                          );
                        });
                      },
                      child: const Text('Invite installation'),
                    ),
                  if (_needsMfa && verify != null)
                    OutlinedButton(
                      onPressed: () async {
                        if (!_current(directory) ||
                            version != _selectionVersion ||
                            !_needsMfa ||
                            _busy ||
                            widget.onVerifyOwnerMfa == null) {
                          return;
                        }
                        setState(_clear);
                        await verify();
                      },
                      child: const Text('Verify owner MFA'),
                    ),
                  OutlinedButton(
                    onPressed: _busy ? null : () => _load(directory),
                    child: const Text('Refresh list'),
                  ),
                  TextButton(
                    onPressed: _busy ? null : () => setState(_clear),
                    child: const Text('Close list'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }
}
