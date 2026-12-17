import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';

import 'agency_api.dart';
import 'agency_pairing.dart';
import 'native_enrollment.dart';
import 'owner_enrollment.dart';

enum _Step { choose, confirm, lookup, record, reveal, retire, ticket }

/// The enclosing device directory disposes this panel on loss of foreground,
/// navigation or a change of authorization. No routes outlive the directory.
class OwnerInvitationPanel extends StatefulWidget {
  final OwnerEnrollment owner;
  final PausedInvitation? paused;
  final VoidCallback onClose;
  final Future<void> Function()? onVerify;
  const OwnerInvitationPanel({
    super.key,
    required this.owner,
    this.paused,
    required this.onClose,
    this.onVerify,
  });

  @override
  State<OwnerInvitationPanel> createState() => _OwnerInvitationPanelState();
}

class _OwnerInvitationPanelState extends State<OwnerInvitationPanel> {
  final _name = TextEditingController();
  final _lookup = TextEditingController();
  var _step = _Step.choose;
  var _platform = EnrollmentPlatform.windows;
  OwnerInvitation? _record;
  EnrollmentInvitation? _secret;
  String? _setup;
  String _notice = '';
  bool _busy = false, _mfa = false, _attempted = false;
  Timer? _hide, _expiry;
  int _revision = 0;

  bool get _active =>
      mounted &&
      widget.owner.active &&
      (WidgetsBinding.instance.lifecycleState == null ||
          WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed);

  @override
  void dispose() {
    _hide?.cancel();
    _expiry?.cancel();
    _secret = null;
    _setup = null;
    _name.dispose();
    _lookup.dispose();
    super.dispose();
  }

  // Bind a tap to the visible step even if the action finishes before a
  // queued second tap or a keyboard activation arrives.
  VoidCallback? _tap(VoidCallback action) {
    final revision = _revision;
    return _busy
        ? null
        : () {
            if (!_active || _busy || _revision != revision) return;
            _revision++;
            action();
          };
  }

  void _show(_Step step, [String notice = '']) {
    _hide?.cancel();
    setState(() {
      _revision++;
      _step = step;
      _secret = null;
      _notice = notice;
      _mfa = false;
    });
  }

  Future<void> _perform(Future<void> Function() work) async {
    setState(() {
      _busy = true;
      _mfa = false;
      _notice = '';
    });
    try {
      await work();
    } catch (error) {
      if (!_active) return;
      final status = error is AgencyException ? error.status : null;
      final delivering = _step == _Step.reveal;
      if (delivering || _step == _Step.retire) _show(_Step.record);
      _mfa = status == 403;
      _notice = switch (status) {
        401 => 'Sign in again before managing invitations.',
        403 => 'Verify owner MFA, then reopen installations. No action will be repeated automatically.',
        404 => 'Invitation unavailable. Check the ID or ask your operator whether enrollment is enabled.',
        429 => 'Too many requests. Wait before trying again.',
        _ =>
          delivering
              ? 'Ticket delivery is unconfirmed. Check status and retire the unused invitation before replacing it.'
              : _step == _Step.confirm
              ? 'Creation is unconfirmed. Retry this same request to check the reservation. Closing loses this retry key.'
              : 'The agency did not confirm this action. Check the invitation status before trying again.',
      };
    } finally {
      if (_active) {
        setState(() {
          _busy = false;
          _revision++;
        });
      }
    }
  }

  Future<void> _read(Future<OwnerInvitation> Function() operation) =>
      _perform(() async {
        final record = await operation();
        if (!_active) return;
        _expiry?.cancel();
        _record = record;
        _setup = _attempted && !record.expired && record.state == 'ready'
            ? widget.owner.setup(record).namespace
            : null;
        _show(_Step.record);
        if (!record.closed && !record.expired) {
          _expiry = Timer(
            Duration(
              milliseconds:
                  record.expiresAt - DateTime.now().millisecondsSinceEpoch,
            ),
            () {
              if (!_active || !identical(record, _record)) return;
              _setup = null;
              _show(_Step.record);
            },
          );
        }
      });

  Future<void> _deliver(OwnerInvitation selected) => _perform(() async {
    final invitation = await widget.owner.deliver(selected);
    if (!_active || _step != _Step.reveal || selected.expired) return;
    _step = _Step.ticket;
    _secret = invitation;
    _hide = Timer(const Duration(minutes: 1), _dismiss);
  });

  void _dismiss() {
    if (!_active) return;
    _show(
      _Step.record,
      'Ticket hidden. Check status after completing sign-in on the new device.',
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!_active) return const SizedBox.shrink();
    final selected = _record;
    final verify = widget.onVerify;
    final name = _name.text.trim();
    final secret = _secret;
    final title = Theme.of(context).textTheme.titleMedium;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text('Installation invitation', style: title),
        ),
        const SizedBox(height: 8),
        if (_notice.isNotEmpty)
          Semantics(liveRegion: true, child: Text(_notice)),
        if (_busy)
          const LinearProgressIndicator(semanticsLabel: 'Contacting agency'),
        if (_step == _Step.choose) ...[
          if (widget.paused case final paused?)
            OutlinedButton(
              onPressed: _tap(
                () => _read(() async {
                  final verified = await widget.owner.resume(paused);
                  _attempted = true;
                  return verified;
                }),
              ),
              child: const Text('Resume invitation'),
            ),
          const Text(
            'Add another installation for your own account. Keep both devices with you.',
          ),
          TextField(
            controller: _name,
            maxLength: 80,
            autocorrect: false,
            enableSuggestions: false,
            decoration: const InputDecoration(labelText: 'Installation name'),
          ),
          Wrap(
            spacing: 8,
            children: [
              for (final option in EnrollmentPlatform.values)
                ChoiceChip(
                  label: Text(option.title),
                  selected: _platform == option,
                  onSelected: (_) => setState(() {
                    _platform = option;
                  }),
                ),
            ],
          ),
          FilledButton(
            onPressed: _tap(() {
              if (!validInstallationName(_name.text.trim())) {
                _show(_Step.choose, 'Enter a name without control characters.');
                return;
              }
              _show(_Step.confirm);
            }),
            child: const Text('Review invitation'),
          ),
          TextButton(
            onPressed: _tap(() => _show(_Step.lookup)),
            child: const Text('Find by enrollment ID'),
          ),
        ],
        if (_step == _Step.confirm) ...[
          Text('Add $name (${_platform.title}) to this agency?', style: title),
          Text(widget.owner.active ? _platform.callback : ''),
          const Text(
            'The ticket expires in ten minutes. Signing in with your account and MFA gives this installation owner access.',
          ),
          FilledButton(
            onPressed: _tap(() {
              _attempted = true;
              _read(() => widget.owner.create(name, _platform));
            }),
            child: Text(
              _attempted ? 'Retry same request' : 'Create invitation',
            ),
          ),
          if (!_attempted)
            TextButton(
              onPressed: _tap(() => _show(_Step.choose)),
              child: const Text('Edit details'),
            ),
        ],
        if (_step == _Step.lookup) ...[
          TextField(
            controller: _lookup,
            enabled: !_busy,
            autocorrect: false,
            enableSuggestions: false,
            decoration: const InputDecoration(labelText: 'Enrollment ID'),
          ),
          FilledButton(
            onPressed: _tap(() {
              final id = _lookup.text.trim();
              if (!isAgencyUuid(id)) {
                _show(_Step.lookup, 'Check the enrollment ID.');
                return;
              }
              _read(() => widget.owner.status(id));
            }),
            child: const Text('Check invitation'),
          ),
        ],
        if (selected != null && _step != _Step.ticket) ...[
          Text('${selected.label} · ${selected.platform.title}', style: title),
          const Text('Enrollment ID'),
          SelectableText(selected.id),
          Text(switch (selected.state) {
            'consumed' => 'Claimed. Manage access from the installation list.',
            'retired' => 'Retired. The ticket cannot grant access.',
            _ when selected.expired =>
              'Expired. Retire this invitation before creating a replacement.',
            'ready' =>
              'Ready until ${DateTime.fromMillisecondsSinceEpoch(selected.expiresAt).toLocal().toString().split(".").first} (local time).',
            'uncertain' =>
              'Registration is uncertain. Contact the agency operator.',
            _ => 'Registration in progress.',
          }),
          if (_step == _Step.record) ...[
            if (_setup != null && !selected.expired) ...[
              const Text(
                'Transfer this public setup and enrollment ID privately to the new device. Verify the agency address before signing in.',
              ),
              SelectableText(
                _setup!,
                key: const ValueKey('installation-setup'),
              ),
            ],
            if (widget.owner.canDeliver(selected))
              FilledButton(
                onPressed: _tap(() => _show(_Step.reveal)),
                child: const Text('Prepare ticket'),
              )
            else if (selected.state == 'ready' && !selected.expired)
              Text(
                _attempted
                    ? 'Ticket cannot be shown again. If lost, retire the invitation.'
                    : 'Lookup is read-only except for retirement. Use the original issuing screen for ticket delivery.',
              ),
            OutlinedButton(
              onPressed: _tap(
                () => _read(() => widget.owner.status(selected.id)),
              ),
              child: const Text('Refresh status'),
            ),
            if (!selected.closed)
              TextButton(
                onPressed: _tap(() => _show(_Step.retire)),
                child: const Text('Retire invitation'),
              ),
          ],
          if (_step == _Step.reveal) ...[
            const Text(
              'Enter the ticket directly on your other device. It appears once for up to a minute. Keep it off screen shares and out of messages.',
            ),
            FilledButton(
              onPressed: _tap(() => _deliver(selected)),
              child: const Text('Show ticket once'),
            ),
          ],
          if (_step == _Step.retire) ...[
            const Text(
              'Cancel this unused invitation? If already claimed, revoke that installation instead.',
            ),
            FilledButton(
              onPressed: _tap(() => _read(() => widget.owner.retire(selected))),
              child: const Text('Confirm retirement'),
            ),
          ],
          if (_step == _Step.retire || _step == _Step.reveal)
            TextButton(
              onPressed: _tap(() => _show(_Step.record)),
              child: const Text('Back'),
            ),
        ],
        if (_step == _Step.ticket &&
            secret != null &&
            selected != null &&
            !selected.expired) ...[
          const Text(
            'Single-use ticket · Enter all 43 characters in order, without spaces.',
          ),
          _TicketView(secret.ticket),
          FilledButton(
            onPressed: _tap(_dismiss),
            child: const Text('Hide ticket'),
          ),
        ],
        if (_mfa && verify != null)
          OutlinedButton(
            onPressed: _tap(() {
              verify();
            }),
            child: const Text('Verify owner MFA'),
          ),
        if (_step != _Step.ticket)
          TextButton(
            onPressed: _tap(widget.onClose),
            child: const Text('Back to installations'),
          ),
      ],
    );
  }
}

/// Paint the secret directly. Do not put it in selectable text, clipboard,
/// accessibility announcements, restoration state or widget diagnostics.
class _TicketView extends StatelessWidget {
  final String ticket;
  const _TicketView(this.ticket);
  @override
  Widget build(BuildContext context) {
    final style = TextStyle(
      color: Theme.of(context).colorScheme.onSurface,
      fontFamily: Theme.of(context).platform == TargetPlatform.windows
          ? 'Consolas'
          : 'Menlo',
      fontSize: MediaQuery.textScalerOf(context).scale(20),
      letterSpacing: 1,
    );
    return Semantics(
      label: 'Private ticket visible. Hidden automatically after one minute.',
      child: Wrap(
        spacing: 12,
        runSpacing: 4,
        textDirection: TextDirection.ltr,
        children: [
          for (var i = 0; i < ticket.length; i += 4)
            CustomPaint(
              painter: _Characters(
                ticket.substring(i, min(i + 4, ticket.length)),
                style,
              ),
              size: Size(style.fontSize! * 3.2, style.fontSize! * 1.5),
            ),
        ],
      ),
    );
  }
}

class _Characters extends CustomPainter {
  final String value;
  final TextStyle style;
  _Characters(this.value, this.style);
  @override
  void paint(Canvas canvas, Size size) {
    final text = TextPainter(
      text: TextSpan(text: value, style: style),
      textDirection: TextDirection.ltr,
    )..layout();
    text.paint(canvas, Offset.zero);
    text.dispose();
  }

  @override
  bool shouldRepaint(_Characters old) =>
      old.style != style || old.value != value;
}
