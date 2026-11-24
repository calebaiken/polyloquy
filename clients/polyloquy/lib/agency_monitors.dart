import 'dart:async';

import 'package:flutter/material.dart';

import 'agency_api.dart';
import 'agency_model.dart';

class AgencyMonitorsSection extends StatefulWidget {
  final AgencyModel model;

  const AgencyMonitorsSection({super.key, required this.model});

  @override
  State<AgencyMonitorsSection> createState() => _AgencyMonitorsSectionState();
}

class _AgencyMonitorsSectionState extends State<AgencyMonitorsSection> {
  late AgencyApi? _binding;
  late String _room;
  bool _expanded = false;
  String? _checkingId;
  String? _togglingId;
  String? _decidingId;
  String _notice = '';
  String _error = '';

  @override
  void initState() {
    super.initState();
    _binding = widget.model.agencyApi;
    _room = widget.model.roomId;
    widget.model.addListener(_onModelChanged);
  }

  @override
  void didUpdateWidget(covariant AgencyMonitorsSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.model != widget.model) {
      oldWidget.model.removeListener(_onModelChanged);
      widget.model.addListener(_onModelChanged);
      _resetForScope();
    }
  }

  void _onModelChanged() {
    if (!mounted) return;
    if (!identical(widget.model.agencyApi, _binding) ||
        widget.model.roomId != _room) {
      _resetForScope();
      return;
    }
    setState(() {});
  }

  void _resetForScope() {
    _binding = widget.model.agencyApi;
    _room = widget.model.roomId;
    _checkingId = null;
    _togglingId = null;
    _decidingId = null;
    _notice = '';
    _error = '';
    if (mounted) setState(() {});
  }

  void _openCreateDialog() {
    final model = widget.model;
    final binding = model.agencyApi;
    final room = model.roomId;
    final thread = model.threadId;
    if (binding == null ||
        thread.isEmpty ||
        !model.canManageMonitors(binding, room)) {
      return;
    }
    unawaited(
      showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (_) => _CreateMonitorDialog(
          model: model,
          binding: binding,
          room: room,
          thread: thread,
        ),
      ),
    );
  }

  Future<void> _check(Json monitor) async {
    final model = widget.model;
    final bindingApi = model.agencyApi;
    final room = model.roomId;
    final id = monitor['id'];
    if (bindingApi == null ||
        id is! String ||
        !model.canEditMonitor(bindingApi, room, id) ||
        monitor['state'] != 'active' ||
        _checkingId == id) {
      return;
    }
    setState(() {
      _checkingId = id;
      _notice = '';
      _error = '';
    });
    try {
      final result = await model.checkProjectMonitor(
        binding: bindingApi,
        room: room,
        monitorId: id,
      );
      if (!mounted ||
          !identical(model.agencyApi, bindingApi) ||
          model.roomId != room) {
        return;
      }
      if (result == null) {
        setState(() {
          _checkingId = null;
          _error = 'Monitor check could not complete.';
        });
        return;
      }
      final updated = result['monitor'] as Json;
      final rev = '${updated['lastRevision'] ?? 'n/a'}';
      final shortRev = rev.length >= 8 ? rev.substring(0, 8) : rev;
      final proposal = result['proposal'] is Json
          ? result['proposal'] as Json
          : null;
      final reasonSuffix = proposal != null ? ' · ${proposal['reason']}' : '';
      setState(() {
        _checkingId = null;
        _notice =
            'Monitor ${monitor['label']}: ${result['outcome']} @ $shortRev$reasonSuffix';
      });
    } catch (cause) {
      if (!mounted ||
          !identical(model.agencyApi, bindingApi) ||
          model.roomId != room) {
        return;
      }
      setState(() {
        _checkingId = null;
        _error = '$cause';
      });
    }
  }

  Future<void> _setState(Json monitor, String nextState) async {
    final model = widget.model;
    final bindingApi = model.agencyApi;
    final room = model.roomId;
    final id = monitor['id'];
    final version = monitor['version'];
    if (bindingApi == null ||
        id is! String ||
        version is! int ||
        !model.canEditMonitor(bindingApi, room, id) ||
        _togglingId == id) {
      return;
    }
    setState(() {
      _togglingId = id;
      _notice = '';
      _error = '';
    });
    final outcome = await model.updateProjectMonitor(
      binding: bindingApi,
      room: room,
      monitorId: id,
      expectedVersion: version,
      state: nextState,
    );
    if (!mounted ||
        !identical(model.agencyApi, bindingApi) ||
        model.roomId != room) {
      return;
    }
    setState(() {
      _togglingId = null;
      _notice = outcome == MonitorSave.saved
          ? 'Monitor ${monitor['label']} updated to $nextState.'
          : '';
      _error = switch (outcome) {
        MonitorSave.saved => '',
        MonitorSave.stale =>
          'Project monitor changed elsewhere. Refresh and retry.',
        MonitorSave.unavailable => 'Proactive monitors are unavailable.',
        MonitorSave.failed => 'Unable to update project monitor.',
      };
    });
  }

  Future<void> _decide(Json proposal, String decision) async {
    final model = widget.model;
    final bindingApi = model.agencyApi;
    final room = model.roomId;
    final id = proposal['id'];
    final version = proposal['version'];
    if (bindingApi == null ||
        id is! String ||
        version is! int ||
        !model.canDecideProposal(bindingApi, room, id) ||
        _decidingId == id) {
      return;
    }
    setState(() {
      _decidingId = id;
      _notice = '';
      _error = '';
    });
    final outcome = await model.decideMonitorProposal(
      binding: bindingApi,
      room: room,
      proposalId: id,
      expectedVersion: version,
      decision: decision,
    );
    if (!mounted ||
        !identical(model.agencyApi, bindingApi) ||
        model.roomId != room) {
      return;
    }
    setState(() {
      _decidingId = null;
      _notice = outcome == MonitorSave.saved
          ? (decision == 'deliver'
                ? 'Proposal sent passively to target agent Inbox.'
                : 'Proposal dismissed.')
          : '';
      _error = switch (outcome) {
        MonitorSave.saved => '',
        MonitorSave.stale =>
          'Monitor proposal changed elsewhere. Refresh and retry.',
        MonitorSave.unavailable => 'Monitor proposal is unavailable.',
        MonitorSave.failed => 'Unable to record proposal decision.',
      };
    });
  }

  @override
  void dispose() {
    widget.model.removeListener(_onModelChanged);
    super.dispose();
  }

  String _bindingLabel(List<Json> bindings, Object? id) {
    if (id is! String) return '';
    for (final b in bindings) {
      if (b['id'] == id) return '${b['label'] ?? id}';
    }
    return id.length >= 8 ? id.substring(0, 8) : id;
  }

  String _agentLabel(List<Json> agents, Object? id) {
    if (id is! String) return '';
    for (final a in agents) {
      if (a['id'] == id) return '${a['label'] ?? id}';
    }
    return id.length >= 8 ? id.substring(0, 8) : id;
  }

  @override
  Widget build(BuildContext context) {
    final model = widget.model;
    final bindingApi = model.agencyApi;
    final room = model.roomId;
    final monitors = model.list('projectMonitors');
    final proposals = model.list('monitorProposals');
    final bindings = model.list('projectBindings');
    final agents = model.list('agents');
    final hasActiveBindings = bindings.any((b) => b['state'] == 'active');
    final hasEnabledAgents = agents.any((a) => a['enabled'] == true);
    final canCreate =
        bindingApi != null &&
        model.threadId.isNotEmpty &&
        hasActiveBindings &&
        hasEnabledAgents &&
        model.canManageMonitors(bindingApi, room);

    return Card(
      margin: const EdgeInsets.only(bottom: 16),
      child: ExpansionTile(
        initiallyExpanded: _expanded,
        onExpansionChanged: (open) => _expanded = open,
        title: Text('Proactive monitors (${monitors.length})'),
        childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'Read-only scheduled checks produce passive evidence-backed proposals under cooldown, '
            'daily rate, and budget caps. Unchanged state remains quiet; delivery to Agent Inbox requires explicit operator approval.',
          ),
          const SizedBox(height: 12),
          if (_error.isNotEmpty) ...[
            Text(
              _error,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
            const SizedBox(height: 8),
          ],
          if (_notice.isNotEmpty) ...[
            Semantics(liveRegion: true, child: Text(_notice)),
            const SizedBox(height: 8),
          ],
          OutlinedButton.icon(
            onPressed: canCreate ? _openCreateDialog : null,
            icon: const Icon(Icons.visibility_outlined),
            label: const Text('Add proactive monitor'),
          ),
          if (!hasActiveBindings || !hasEnabledAgents)
            const Padding(
              padding: EdgeInsets.only(top: 8),
              child: Text(
                'Configure an active project binding, enabled agent, and selected discussion to add a monitor.',
              ),
            ),
          if (monitors.isEmpty)
            const Padding(
              padding: EdgeInsets.only(top: 12),
              child: Text('No proactive monitors configured in this room yet.'),
            ),
          for (final item in monitors)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  border: Border.all(
                    color: Theme.of(context).colorScheme.outlineVariant,
                  ),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '${item['label']}',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    Text(
                      '${item['approvalPolicy']} · ${item['state']} · Version ${item['version']}',
                    ),
                    Text(
                      'Project: ${_bindingLabel(bindings, item['bindingId'])} · '
                      'Agent: ${_agentLabel(agents, item['targetAgentId'])}',
                    ),
                    Text(
                      'Every ${item['intervalSeconds']}s · Cooldown ${item['cooldownSeconds']}s · '
                      'TZ ${item['timezone']} · Caps ${item['maxProposalsPerDay']}/day · USD ${item['maxBudgetUsdPerDay']}/day',
                    ),
                    Text(
                      'Outcome: ${item['lastOutcome'] ?? 'pending'} · '
                      'Quiet checks: ${item['consecutiveQuietChecks'] ?? 0}'
                      '${item['lastRevision'] is String && (item['lastRevision'] as String).isNotEmpty ? ' · Revision ${(item['lastRevision'] as String).length >= 8 ? (item['lastRevision'] as String).substring(0, 8) : item['lastRevision']}' : ''}',
                    ),
                    if (item['lastError'] is String &&
                        (item['lastError'] as String).isNotEmpty)
                      Text(
                        'Last error: ${item['lastError']}',
                        style: TextStyle(
                          color: Theme.of(context).colorScheme.error,
                        ),
                      ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        OutlinedButton(
                          onPressed:
                              bindingApi != null &&
                                  item['id'] is String &&
                                  item['state'] == 'active' &&
                                  _checkingId != item['id'] &&
                                  model.canEditMonitor(
                                    bindingApi,
                                    room,
                                    item['id'] as String,
                                  )
                              ? () => unawaited(_check(item))
                              : null,
                          child: Text(
                            _checkingId == item['id']
                                ? 'Checking…'
                                : 'Check ${item['label']}',
                          ),
                        ),
                        OutlinedButton(
                          onPressed:
                              bindingApi != null &&
                                  item['id'] is String &&
                                  _togglingId != item['id'] &&
                                  model.canEditMonitor(
                                    bindingApi,
                                    room,
                                    item['id'] as String,
                                  )
                              ? () => unawaited(
                                  _setState(
                                    item,
                                    item['state'] == 'active'
                                        ? 'paused'
                                        : 'active',
                                  ),
                                )
                              : null,
                          child: Text(
                            item['state'] == 'active'
                                ? 'Pause ${item['label']}'
                                : 'Resume ${item['label']}',
                          ),
                        ),
                        if (item['state'] != 'disabled')
                          OutlinedButton(
                            onPressed:
                                bindingApi != null &&
                                    item['id'] is String &&
                                    _togglingId != item['id'] &&
                                    model.canEditMonitor(
                                      bindingApi,
                                      room,
                                      item['id'] as String,
                                    )
                                ? () => unawaited(_setState(item, 'disabled'))
                                : null,
                            child: Text('Disable ${item['label']}'),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: 16),
          Text(
            'Proposals (${proposals.length})',
            style: Theme.of(context).textTheme.titleSmall,
          ),
          if (proposals.isEmpty)
            const Padding(
              padding: EdgeInsets.only(top: 6),
              child: Text(
                'New repository revisions or evidence updates create proposals here for explicit review.',
              ),
            ),
          for (final proposal in proposals)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  border: Border.all(
                    color: Theme.of(context).colorScheme.outlineVariant,
                  ),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '${proposal['reason']} · untrusted · ${proposal['state']} · Version ${proposal['version']}',
                      style: Theme.of(context).textTheme.labelMedium,
                    ),
                    Text(
                      '${proposal['title']}',
                      style: Theme.of(context).textTheme.titleSmall,
                    ),
                    if (proposal['summary'] is String &&
                        (proposal['summary'] as String).isNotEmpty)
                      SelectableText('${proposal['summary']}'),
                    if (proposal['revision'] is String &&
                        (proposal['revision'] as String).isNotEmpty)
                      Text(
                        'Revision ${(proposal['revision'] as String).length >= 8 ? (proposal['revision'] as String).substring(0, 8) : proposal['revision']} · ${proposal['id']}',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    if (proposal['state'] == 'proposed') ...[
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          FilledButton(
                            onPressed:
                                bindingApi != null &&
                                    proposal['id'] is String &&
                                    _decidingId != proposal['id'] &&
                                    model.canDecideProposal(
                                      bindingApi,
                                      room,
                                      proposal['id'] as String,
                                    )
                                ? () => unawaited(_decide(proposal, 'deliver'))
                                : null,
                            child: const Text('Send proposal to Inbox'),
                          ),
                          OutlinedButton(
                            onPressed:
                                bindingApi != null &&
                                    proposal['id'] is String &&
                                    _decidingId != proposal['id'] &&
                                    model.canDecideProposal(
                                      bindingApi,
                                      room,
                                      proposal['id'] as String,
                                    )
                                ? () => unawaited(_decide(proposal, 'dismiss'))
                                : null,
                            child: const Text('Dismiss proposal'),
                          ),
                        ],
                      ),
                    ],
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _CreateMonitorDialog extends StatefulWidget {
  final AgencyModel model;
  final AgencyApi binding;
  final String room;
  final String thread;

  const _CreateMonitorDialog({
    required this.model,
    required this.binding,
    required this.room,
    required this.thread,
  });

  @override
  State<_CreateMonitorDialog> createState() => _CreateMonitorDialogState();
}

class _CreateMonitorDialogState extends State<_CreateMonitorDialog> {
  final _form = GlobalKey<FormState>();
  final _label = TextEditingController();
  final _ref = TextEditingController();
  final _interval = TextEditingController(text: '300');
  final _cooldown = TextEditingController(text: '300');
  final _timezone = TextEditingController(text: 'UTC');
  final _maxProposals = TextEditingController(text: '5');
  final _maxBudget = TextEditingController(text: '0.5');
  String _bindingId = '';
  String _targetAgentId = '';
  String _requestKey = commandKey();
  bool _saving = false;
  bool _retired = false;
  String? _error;

  AgencyModel get _model => widget.model;
  bool get _sameBinding =>
      !_retired &&
      identical(_model.agencyApi, widget.binding) &&
      _model.roomId == widget.room;
  bool get _writable =>
      _sameBinding && _model.canManageMonitors(widget.binding, widget.room);

  @override
  void initState() {
    super.initState();
    _syncDefaults();
    _model.addListener(_onModelChanged);
  }

  void _syncDefaults() {
    final activeBindings = _model
        .list('projectBindings')
        .where((b) => b['state'] == 'active')
        .toList(growable: false);
    if (!activeBindings.any((b) => b['id'] == _bindingId)) {
      _bindingId = activeBindings.isNotEmpty
          ? '${activeBindings.first['id']}'
          : '';
    }
    final enabledAgents = _model
        .list('agents')
        .where((a) => a['enabled'] == true)
        .toList(growable: false);
    if (!enabledAgents.any((a) => a['id'] == _targetAgentId)) {
      _targetAgentId = enabledAgents.isNotEmpty
          ? '${enabledAgents.first['id']}'
          : '';
    }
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
    scheduleMicrotask(() {
      if (route != null && route.isActive) navigator?.removeRoute(route);
    });
  }

  void _onModelChanged() {
    if (!mounted || _retired) return;
    if (!_sameBinding) {
      _closeRetired();
    } else {
      setState(_syncDefaults);
    }
  }

  void _touchDraft() {
    _requestKey = commandKey();
  }

  Future<void> _save() async {
    final route = ModalRoute.of(context);
    if (route?.isCurrent != true ||
        _saving ||
        !_writable ||
        _form.currentState?.validate() != true) {
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    final intervalSeconds = int.parse(_interval.text.trim());
    final cooldownSeconds = int.parse(_cooldown.text.trim());
    final maxProposalsPerDay = int.parse(_maxProposals.text.trim());
    final maxBudgetUsdPerDay = double.parse(_maxBudget.text.trim());
    final outcome = await _model.createProjectMonitor(
      binding: widget.binding,
      room: widget.room,
      requestKey: _requestKey,
      bindingId: _bindingId,
      threadId: widget.thread,
      targetAgentId: _targetAgentId,
      label: _label.text.trim(),
      ref: _ref.text.trim().isEmpty ? null : _ref.text.trim(),
      intervalSeconds: intervalSeconds,
      cooldownSeconds: cooldownSeconds,
      timezone: _timezone.text.trim(),
      maxProposalsPerDay: maxProposalsPerDay,
      maxBudgetUsdPerDay: maxBudgetUsdPerDay,
    );
    if (!mounted || !_sameBinding) return;
    if (outcome == MonitorSave.saved) {
      if (route!.isCurrent) {
        Navigator.of(context).pop();
      } else if (route.isActive) {
        route.navigator?.removeRoute(route);
      }
      return;
    }
    setState(() {
      _saving = false;
      _error = switch (outcome) {
        MonitorSave.stale =>
          'A monitor with that request key already exists with different parameters.',
        MonitorSave.unavailable => 'Proactive monitors are unavailable.',
        _ => 'Unable to create proactive monitor. Check schedule and caps.',
      };
    });
  }

  @override
  void dispose() {
    _model.removeListener(_onModelChanged);
    _label.dispose();
    _ref.dispose();
    _interval.dispose();
    _cooldown.dispose();
    _timezone.dispose();
    _maxProposals.dispose();
    _maxBudget.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final activeBindings = _model
        .list('projectBindings')
        .where((b) => b['state'] == 'active')
        .toList(growable: false);
    final enabledAgents = _model
        .list('agents')
        .where((a) => a['enabled'] == true)
        .toList(growable: false);

    return PopScope(
      canPop: !_saving,
      child: AlertDialog(
        title: const Text('Add proactive monitor'),
        scrollable: true,
        content: SizedBox(
          width: 460,
          child: Form(
            key: _form,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (_error case final error?) Text(error),
                DropdownButtonFormField<String>(
                  key: ValueKey('monitor-binding-$_bindingId'),
                  initialValue: _bindingId.isEmpty ? null : _bindingId,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Project binding'),
                  items: [
                    for (final binding in activeBindings)
                      DropdownMenuItem<String>(
                        value: '${binding['id']}',
                        child: Text('${binding['label']}'),
                      ),
                  ],
                  validator: (value) =>
                      value == null || value.isEmpty ? 'Required' : null,
                  onChanged: _saving
                      ? null
                      : (value) {
                          if (value == null) return;
                          setState(() {
                            _touchDraft();
                            _bindingId = value;
                          });
                        },
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  key: ValueKey('monitor-agent-$_targetAgentId'),
                  initialValue: _targetAgentId.isEmpty ? null : _targetAgentId,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Target agent'),
                  items: [
                    for (final agent in enabledAgents)
                      DropdownMenuItem<String>(
                        value: '${agent['id']}',
                        child: Text('${agent['label']}'),
                      ),
                  ],
                  validator: (value) =>
                      value == null || value.isEmpty ? 'Required' : null,
                  onChanged: _saving
                      ? null
                      : (value) {
                          if (value == null) return;
                          setState(() {
                            _touchDraft();
                            _targetAgentId = value;
                          });
                        },
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _label,
                  enabled: !_saving,
                  decoration: const InputDecoration(
                    labelText: 'Monitor label',
                    hintText: 'Watch detector repo',
                  ),
                  validator: (value) {
                    final v = value?.trim() ?? '';
                    if (v.isEmpty || v.length > 120) {
                      return 'Enter a label (1-120 characters).';
                    }
                    return null;
                  },
                  onChanged: (_) => _touchDraft(),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _ref,
                  enabled: !_saving,
                  decoration: const InputDecoration(
                    labelText: 'Ref (optional)',
                    hintText: 'main',
                  ),
                  validator: (value) {
                    final v = value?.trim() ?? '';
                    if (v.length > 120) return 'Max 120 characters.';
                    return null;
                  },
                  onChanged: (_) => _touchDraft(),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _interval,
                  enabled: !_saving,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(
                    labelText: 'Check interval (seconds)',
                  ),
                  validator: (value) {
                    final n = int.tryParse(value?.trim() ?? '');
                    if (n == null || n < 15 || n > 86400) {
                      return 'Enter 15-86400 seconds.';
                    }
                    return null;
                  },
                  onChanged: (_) => _touchDraft(),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _cooldown,
                  enabled: !_saving,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(
                    labelText: 'Cooldown (seconds)',
                  ),
                  validator: (value) {
                    final n = int.tryParse(value?.trim() ?? '');
                    if (n == null || n < 0 || n > 86400) {
                      return 'Enter 0-86400 seconds.';
                    }
                    return null;
                  },
                  onChanged: (_) => _touchDraft(),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _timezone,
                  enabled: !_saving,
                  decoration: const InputDecoration(
                    labelText: 'Timezone (IANA)',
                  ),
                  validator: (value) {
                    final v = value?.trim() ?? '';
                    if (v.isEmpty || v.length > 80) {
                      return 'Enter an IANA timezone.';
                    }
                    return null;
                  },
                  onChanged: (_) => _touchDraft(),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _maxProposals,
                  enabled: !_saving,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(
                    labelText: 'Max proposals / 24h',
                  ),
                  validator: (value) {
                    final n = int.tryParse(value?.trim() ?? '');
                    if (n == null || n < 1 || n > 50) {
                      return 'Enter 1-50 proposals/day.';
                    }
                    return null;
                  },
                  onChanged: (_) => _touchDraft(),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _maxBudget,
                  enabled: !_saving,
                  keyboardType: const TextInputType.numberWithOptions(
                    decimal: true,
                  ),
                  decoration: const InputDecoration(
                    labelText: 'Max room budget USD / 24h',
                  ),
                  validator: (value) {
                    final n = double.tryParse(value?.trim() ?? '');
                    if (n == null || n < 0 || n > 100) {
                      return 'Enter 0-100 USD.';
                    }
                    return null;
                  },
                  onChanged: (_) => _touchDraft(),
                ),
              ],
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: _saving ? null : () => Navigator.of(context).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: _saving || !_writable ? null : _save,
            child: Text(_saving ? 'Creating…' : 'Create proactive monitor'),
          ),
        ],
      ),
    );
  }
}
