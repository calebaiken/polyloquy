import 'dart:async';

import 'package:flutter/material.dart';

import 'agency_api.dart';
import 'agency_model.dart';

class AgencyAgentProfileButton extends StatelessWidget {
  final AgencyModel model;
  final Json agent;

  const AgencyAgentProfileButton({
    super.key,
    required this.model,
    required this.agent,
  });

  @override
  Widget build(BuildContext context) {
    final binding = model.agencyApi;
    final room = model.roomId;
    final agentId = agent['id'];
    final version = agent['version'];
    final editable =
        binding != null &&
        agentId is String &&
        version is int &&
        version > 0 &&
        model.canEditAgent(binding, room, agentId);
    return OutlinedButton(
      onPressed: editable
          ? () {
              if (!context.mounted ||
                  !model.canEditAgent(binding, room, agentId)) {
                return;
              }
              final profile = model
                  .list('agents')
                  .singleWhere((candidate) => candidate['id'] == agentId);
              unawaited(
                showDialog<void>(
                  context: context,
                  barrierDismissible: false,
                  builder: (_) => _AgentProfileDialog(
                    model: model,
                    binding: binding,
                    room: room,
                    agentId: agentId,
                    initial: profile,
                  ),
                ),
              );
            }
          : null,
      child: const Text('Edit agent profile'),
    );
  }
}

class _AgentProfileDialog extends StatefulWidget {
  final AgencyModel model;
  final AgencyApi binding;
  final String room, agentId;
  final Json initial;

  const _AgentProfileDialog({
    required this.model,
    required this.binding,
    required this.room,
    required this.agentId,
    required this.initial,
  });

  @override
  State<_AgentProfileDialog> createState() => _AgentProfileDialogState();
}

class _AgentProfileDialogState extends State<_AgentProfileDialog> {
  final _form = GlobalKey<FormState>();
  final _label = TextEditingController();
  final _role = TextEditingController();
  final _responsibilities = TextEditingController();
  final _context = TextEditingController();
  late int _version;
  late bool _enabled;
  bool _saving = false, _conflict = false, _retired = false;
  String? _error;

  AgencyModel get _model => widget.model;
  bool get _sameBinding =>
      !_retired &&
      identical(_model.agencyApi, widget.binding) &&
      _model.roomId == widget.room;
  Json? get _latest => _model
      .list('agents')
      .where((agent) => agent['id'] == widget.agentId)
      .firstOrNull;
  bool get _writable =>
      _sameBinding &&
      _model.canEditAgent(widget.binding, widget.room, widget.agentId);
  bool get _stale {
    final version = _latest?['version'];
    return _conflict || version is int && version != _version;
  }

  void _load(Json profile) {
    _version = profile['version'] as int;
    _label.text = profile['label'] as String? ?? '';
    _role.text = profile['role'] as String? ?? '';
    _responsibilities.text = profile['responsibilities'] as String? ?? '';
    _context.text = profile['context'] as String? ?? '';
    _enabled = profile['enabled'] == true;
    _conflict = false;
    _error = null;
  }

  @override
  void initState() {
    super.initState();
    _load(widget.initial);
    _model.addListener(_onModelChanged);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_sameBinding) _closeRetired();
  }

  void _closeRetired() {
    _retired = true;
    final route = ModalRoute.of(context);
    final navigator = route?.navigator;
    // A scope change can occur inside a route transition. Retire only this dialog.
    scheduleMicrotask(() {
      if (route != null && route.isActive) navigator?.removeRoute(route);
    });
  }

  void _onModelChanged() {
    if (!mounted || _retired) return;
    if (!_sameBinding) {
      _closeRetired();
    } else {
      setState(() {});
    }
  }

  Future<void> _save() async {
    final route = ModalRoute.of(context);
    if (route?.isCurrent != true ||
        _saving ||
        _stale ||
        !_writable ||
        _form.currentState?.validate() != true) {
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    final outcome = await _model.saveAgentProfile(
      binding: widget.binding,
      room: widget.room,
      agentId: widget.agentId,
      expectedVersion: _version,
      label: _label.text.trim(),
      role: _role.text.trim(),
      responsibilities: _responsibilities.text,
      context: _context.text,
      enabled: _enabled,
    );
    if (!mounted || !_sameBinding) return;
    if (outcome == AgentProfileSave.saved) {
      if (route!.isCurrent) {
        Navigator.of(context).pop();
      } else if (route.isActive) {
        route.navigator?.removeRoute(route);
      }
      return;
    }
    setState(() {
      _saving = false;
      _conflict = outcome == AgentProfileSave.stale;
      _error = switch (outcome) {
        AgentProfileSave.failed => 'The save could not be confirmed. Refresh the profile and review your changes.',
        AgentProfileSave.unavailable => 'The agent profile is unavailable.',
        _ => null,
      };
    });
  }

  Widget _field(
    String label,
    TextEditingController controller,
    int limit, {
    bool mandatory = false,
    int lines = 1,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 8),
    child: TextFormField(
      controller: controller,
      enabled: !_saving,
      minLines: lines,
      maxLines: lines == 1 ? 1 : lines + 2,
      maxLength: limit,
      decoration: InputDecoration(labelText: label),
      validator: (value) {
        final text = value ?? '';
        if (mandatory && text.trim().isEmpty) return 'This field is required.';
        return text.length > limit ? 'Use at most $limit characters.' : null;
      },
    ),
  );

  @override
  Widget build(BuildContext context) {
    final latest = _latest;
    final latestVersion = latest?['version'];
    final canReload =
        _writable && latestVersion is int && latestVersion > _version;
    return PopScope(
      canPop: !_saving,
      child: AlertDialog(
        title: const Text('Edit agent profile'),
        scrollable: true,
        content: SizedBox(
          width: 460,
          child: Form(
            key: _form,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (_stale) ...[
                  const Text(
                    'The saved profile changed. Your draft is still here. '
                    'Reloading replaces it with the saved profile.',
                  ),
                  TextButton(
                    onPressed: canReload && !_saving
                        ? () => setState(() => _load(latest!))
                        : null,
                    child: const Text('Reload saved profile'),
                  ),
                ],
                if (_error case final error?) Text(error),
                if (!_saving && (_stale && !canReload || _error != null))
                  TextButton(
                    onPressed: _sameBinding && !_model.refreshing
                        ? _model.refresh
                        : null,
                    child: const Text('Refresh profile'),
                  ),
                _field('Agent name', _label, 80, mandatory: true),
                _field('Role', _role, 160, mandatory: true),
                _field('Responsibilities', _responsibilities, 2000, lines: 2),
                _field('Working context', _context, 8000, lines: 2),
                CheckboxListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Available for new runs'),
                  value: _enabled,
                  onChanged: _saving
                      ? null
                      : (value) => setState(() => _enabled = value ?? false),
                ),
              ],
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: _saving
                ? null
                : () {
                    final route = ModalRoute.of(context);
                    if (route?.isCurrent == true) route?.navigator?.pop();
                  },
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: _writable && !_stale && !_saving ? _save : null,
            child: Text(_saving ? 'Saving…' : 'Save changes'),
          ),
        ],
      ),
    );
  }

  @override
  void dispose() {
    _model.removeListener(_onModelChanged);
    _label.dispose();
    _role.dispose();
    _responsibilities.dispose();
    _context.dispose();
    super.dispose();
  }
}
