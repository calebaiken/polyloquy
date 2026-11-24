import 'dart:async';

import 'package:flutter/material.dart';

import 'agency_api.dart';
import 'agency_model.dart';

class AgencyObjectivesSection extends StatefulWidget {
  final AgencyModel model;
  final String? focusedObjectiveId;
  final int focusRequest;
  final ValueChanged<String> onOpenDiscussion;

  const AgencyObjectivesSection({
    super.key,
    required this.model,
    required this.onOpenDiscussion,
    this.focusedObjectiveId,
    this.focusRequest = 0,
  });

  @override
  State<AgencyObjectivesSection> createState() =>
      _AgencyObjectivesSectionState();
}

class _AgencyObjectivesSectionState extends State<AgencyObjectivesSection> {
  late AgencyApi? _binding;
  late String _room;
  bool _expanded = false;
  int _expandGeneration = 0;
  String _statusFilter = 'all';
  String _detailId = '';
  Json? _detail;
  bool _detailLoading = false;
  String _detailError = '';
  int _evidenceRequestId = 0;

  @override
  void initState() {
    super.initState();
    _binding = widget.model.agencyApi;
    _room = widget.model.roomId;
    widget.model.addListener(_onModelChanged);
    _focusIfNeeded(widget.focusedObjectiveId);
  }

  @override
  void didUpdateWidget(covariant AgencyObjectivesSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.model != widget.model) {
      oldWidget.model.removeListener(_onModelChanged);
      widget.model.addListener(_onModelChanged);
      _resetForScope();
    }
    if (widget.focusedObjectiveId != oldWidget.focusedObjectiveId ||
        widget.focusRequest != oldWidget.focusRequest) {
      _focusIfNeeded(widget.focusedObjectiveId);
    }
  }

  void _focusIfNeeded(String? objectiveId) {
    if (objectiveId == null || objectiveId.isEmpty) return;
    if (!widget.model.list('objectives').any((o) => o['id'] == objectiveId)) {
      return;
    }
    if (!_expanded) {
      _expanded = true;
      _expandGeneration++;
    }
    unawaited(_loadEvidence(objectiveId));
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
    _evidenceRequestId++;
    _detailId = '';
    _detail = null;
    _detailLoading = false;
    _detailError = '';
    if (mounted) setState(() {});
  }

  Future<void> _loadEvidence(String objectiveId) async {
    final model = widget.model;
    final binding = model.agencyApi;
    final room = model.roomId;
    if (binding == null || !model.connected || room.isEmpty) return;

    final request = ++_evidenceRequestId;
    setState(() {
      _detailId = objectiveId;
      _detail = null;
      _detailError = '';
      _detailLoading = true;
    });
    try {
      final result = await model.loadObjectiveDetail(
        binding: binding,
        room: room,
        objectiveId: objectiveId,
      );
      if (!mounted ||
          request != _evidenceRequestId ||
          !identical(model.agencyApi, binding) ||
          model.roomId != room) {
        return;
      }
      setState(() {
        _detail = result;
        _detailLoading = false;
        if (result == null) {
          _detailError = 'Objective evidence is unavailable.';
        }
      });
    } catch (cause) {
      if (!mounted || request != _evidenceRequestId) return;
      setState(() {
        _detailLoading = false;
        _detailError = '$cause';
      });
    }
  }

  void _openDialog(Json? objective) {
    final model = widget.model;
    final binding = model.agencyApi;
    final room = model.roomId;
    if (binding == null || !model.canManageObjectives(binding, room)) return;
    unawaited(
      showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (_) => _ObjectiveDialog(
          model: model,
          binding: binding,
          room: room,
          initial: objective,
        ),
      ),
    );
  }

  @override
  void dispose() {
    widget.model.removeListener(_onModelChanged);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final model = widget.model;
    final binding = model.agencyApi;
    final room = model.roomId;
    final objectives = model.list('objectives');
    final agents = model.list('agents');
    final threads = model.list('threads');
    final visible = _statusFilter == 'all'
        ? objectives
        : objectives.where((o) => o['status'] == _statusFilter).toList();
    final canCreate =
        binding != null && model.canManageObjectives(binding, room);

    String agentLabel(Object? id) {
      if (id is! String || id.isEmpty) return 'Unassigned';
      final match = agents.where((a) => a['id'] == id).firstOrNull;
      return match?['label'] as String? ?? 'Saved agent';
    }

    final detailObj = objectives.where((o) => o['id'] == _detailId).firstOrNull;
    final evidenceList = (_detail?['evidence'] as List? ?? [])
        .map((item) => Map<String, dynamic>.from(item as Map))
        .toList(growable: false);

    return Card(
      margin: const EdgeInsets.only(bottom: 16),
      child: ExpansionTile(
        key: ValueKey('objectives-$_expandGeneration'),
        initiallyExpanded: _expanded,
        onExpansionChanged: (open) => _expanded = open,
        title: Text('Objectives (${objectives.length})'),
        childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'Durable goals and linked evidence for this workspace. Objectives never run a model.',
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            key: ValueKey('objective-filter-$_statusFilter'),
            initialValue: _statusFilter,
            isExpanded: true,
            decoration: const InputDecoration(
              labelText: 'Filter objectives by status',
            ),
            items: [
              const DropdownMenuItem<String>(
                value: 'all',
                child: Text('All statuses'),
              ),
              ...objectiveStatuses.map(
                (status) => DropdownMenuItem<String>(
                  value: status,
                  child: Text(status),
                ),
              ),
            ],
            onChanged: (value) {
              if (value != null) setState(() => _statusFilter = value);
            },
          ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: canCreate ? () => _openDialog(null) : null,
            icon: const Icon(Icons.flag_outlined),
            label: const Text('New durable objective'),
          ),
          if (visible.isEmpty)
            const Padding(
              padding: EdgeInsets.only(top: 12),
              child: Text('No objectives recorded for this filter yet.'),
            ),
          for (final obj in visible)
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
                      '${obj['title']}',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    Text(
                      '${obj['status']} · Version ${obj['version']} · Owner: ${agentLabel(obj['ownerAgentId'])} · ${(obj['links'] as List? ?? const []).length} evidence link(s)',
                    ),
                    if (obj['description'] is String &&
                        (obj['description'] as String).isNotEmpty) ...[
                      const SizedBox(height: 6),
                      SelectableText('${obj['description']}'),
                    ],
                    if (obj['blocker'] is String &&
                        (obj['blocker'] as String).isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text('Blocker: ${obj['blocker']}'),
                    ],
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        OutlinedButton(
                          onPressed: binding != null &&
                                  obj['id'] is String &&
                                  model.canEditObjective(
                                    binding,
                                    room,
                                    obj['id'] as String,
                                  )
                              ? () => _openDialog(obj)
                              : null,
                          child: const Text('Edit objective'),
                        ),
                        OutlinedButton(
                          onPressed: model.connected && obj['id'] is String
                              ? () => unawaited(
                                  _loadEvidence(obj['id'] as String),
                                )
                              : null,
                          child: const Text('Inspect evidence'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          if (_detailId.isNotEmpty) ...[
            const Divider(height: 24),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Expanded(
                  child: Text(
                    'Evidence · ${detailObj?['title'] ?? 'Objective'}',
                    style: Theme.of(context).textTheme.titleSmall,
                  ),
                ),
                TextButton(
                  onPressed: _detailLoading || !model.connected
                      ? null
                      : () => unawaited(_loadEvidence(_detailId)),
                  child: const Text('Refresh evidence'),
                ),
              ],
            ),
            if (_detailLoading) const Text('Loading objective evidence…'),
            if (_detailError.isNotEmpty)
              Text(
                _detailError,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            if (!_detailLoading && _detailError.isEmpty && _detail != null) ...[
              if (evidenceList.isEmpty)
                const Text('No evidence links attached to this objective yet.'),
              for (final item in evidenceList)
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
                          '${item['kind']} · ${item['title'] ?? item['label'] ?? item['id']}'
                          '${item['state'] != null ? ' · ${item['state']}' : ''}',
                          style: Theme.of(context).textTheme.labelMedium,
                        ),
                        if (item['missing'] == true)
                          const Text('Missing or out of scope')
                        else if (item['snippet'] is String &&
                            (item['snippet'] as String).isNotEmpty)
                          SelectableText('${item['snippet']}'),
                        if (item['threadId'] is String &&
                            threads.any((t) => t['id'] == item['threadId']))
                          Padding(
                            padding: const EdgeInsets.only(top: 6),
                            child: OutlinedButton(
                              onPressed: () => widget.onOpenDiscussion(
                                item['threadId'] as String,
                              ),
                              child: const Text('Open discussion'),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
            ],
          ],
        ],
      ),
    );
  }
}

class _ObjectiveDialog extends StatefulWidget {
  final AgencyModel model;
  final AgencyApi binding;
  final String room;
  final Json? initial;

  const _ObjectiveDialog({
    required this.model,
    required this.binding,
    required this.room,
    required this.initial,
  });

  @override
  State<_ObjectiveDialog> createState() => _ObjectiveDialogState();
}

class _ObjectiveDialogState extends State<_ObjectiveDialog> {
  final _form = GlobalKey<FormState>();
  final _title = TextEditingController();
  final _description = TextEditingController();
  final _blocker = TextEditingController();
  String _status = 'open';
  String? _ownerAgentId;
  String? _threadId;
  List<Json> _originalLinks = const [];
  List<Json> _pendingLinks = [];
  String _selectedEvidence = '';
  String _requestKey = commandKey();
  int _version = 1;
  bool _saving = false, _conflict = false, _retired = false;
  String? _error;

  bool get _editing => widget.initial != null;
  AgencyModel get _model => widget.model;
  bool get _sameBinding =>
      !_retired &&
      identical(_model.agencyApi, widget.binding) &&
      _model.roomId == widget.room;
  Json? get _latest => _editing
      ? _model
            .list('objectives')
            .where((item) => item['id'] == widget.initial!['id'])
            .firstOrNull
      : null;
  bool get _writable =>
      _sameBinding &&
      (_editing
          ? _model.canEditObjective(
              widget.binding,
              widget.room,
              widget.initial!['id'] as String,
            )
          : _model.canManageObjectives(widget.binding, widget.room));
  bool get _stale {
    if (!_editing) return false;
    final version = _latest?['version'];
    return _conflict || version is int && version != _version;
  }

  void _touchDraft() {
    if (!_editing) _requestKey = commandKey();
  }

  void _load(Json objective) {
    _version = objective['version'] as int;
    _title.text = objective['title'] as String? ?? '';
    _description.text = objective['description'] as String? ?? '';
    _blocker.text = objective['blocker'] as String? ?? '';
    _status = objective['status'] as String? ?? 'open';
    _ownerAgentId = objective['ownerAgentId'] as String?;
    _threadId = objective['threadId'] as String?;
    final links = (objective['links'] as List? ?? [])
        .map((item) => Map<String, dynamic>.from(item as Map))
        .toList(growable: false);
    _originalLinks = links;
    _pendingLinks = links.map((item) => Map<String, dynamic>.from(item)).toList();
    _selectedEvidence = '';
    _conflict = false;
    _error = null;
  }

  @override
  void initState() {
    super.initState();
    if (widget.initial != null) {
      _load(widget.initial!);
    } else if (_model.threadId.isNotEmpty) {
      _threadId = _model.threadId;
    }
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

  static String _linkKey(Json link) => '${link['kind']}:${link['id']}';

  List<(String, String, String, String)> _evidenceOptions() {
    final linked = _pendingLinks.map(_linkKey).toSet();
    final options = <(String, String, String, String)>[];
    for (final run in _model.list('runs')) {
      final id = run['id'];
      if (id is String) {
        final key = 'run:$id';
        if (!linked.contains(key)) {
          options.add((key, 'run', id, 'Run · ${run['mode']} (${run['state']})'));
        }
      }
    }
    for (final artifact in _model.runArtifacts) {
      final id = artifact['id'];
      if (id is String) {
        final key = 'artifact:$id';
        if (!linked.contains(key)) {
          options.add((key, 'artifact', id, 'Artifact · ${artifact['name']}'));
        }
      }
    }
    for (final msg in _model.list('messages')) {
      final id = msg['id'];
      if (id is String && msg['status'] == 'complete') {
        final key = 'message:$id';
        if (!linked.contains(key)) {
          final text = (msg['content'] as String? ?? '');
          final preview = text.length > 48 ? text.substring(0, 48) : text;
          options.add((key, 'message', id, 'Message · ${msg['origin']}: $preview'));
        }
      }
    }
    for (final ev in _model.list('projectEvidence')) {
      final id = ev['id'];
      if (id is String) {
        final key = 'project_evidence:$id';
        if (!linked.contains(key)) {
          options.add((
            key,
            'project_evidence',
            id,
            'Project ${ev['kind']} · ${ev['title']} [untrusted]',
          ));
        }
      }
    }
    for (final proposal in _model.list('monitorProposals')) {
      final id = proposal['id'];
      if (id is String) {
        final key = 'monitor_proposal:$id';
        if (!linked.contains(key)) {
          final title = '${proposal['title'] ?? ''}';
          final untrustedSuffix = title.contains('[untrusted]')
              ? ''
              : ' [untrusted]';
          options.add((
            key,
            'monitor_proposal',
            id,
            'Proposal (${proposal['state']}) · $title$untrustedSuffix',
          ));
        }
      }
    }
    return options;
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

    final ObjectiveSave outcome;
    if (!_editing) {
      final links = _pendingLinks
          .map(
            (link) => <String, dynamic>{
              'kind': link['kind'],
              'id': link['id'],
              if (link['label'] is String &&
                  (link['label'] as String).trim().isNotEmpty)
                'label': (link['label'] as String).trim(),
            },
          )
          .toList(growable: false);
      outcome = await _model.createObjective(
        binding: widget.binding,
        room: widget.room,
        requestKey: _requestKey,
        title: _title.text.trim(),
        description: _description.text,
        status: _status,
        blocker: _blocker.text,
        threadId: _threadId,
        ownerAgentId: _ownerAgentId,
        links: links,
      );
    } else {
      final originalKeys = _originalLinks.map(_linkKey).toSet();
      final nextKeys = _pendingLinks.map(_linkKey).toSet();
      final addLinks = _pendingLinks
          .where((link) => !originalKeys.contains(_linkKey(link)))
          .map(
            (link) => <String, dynamic>{
              'kind': link['kind'],
              'id': link['id'],
              if (link['label'] is String &&
                  (link['label'] as String).trim().isNotEmpty)
                'label': (link['label'] as String).trim(),
            },
          )
          .toList(growable: false);
      final removeLinks = _originalLinks
          .where((link) => !nextKeys.contains(_linkKey(link)))
          .map((link) => <String, dynamic>{'kind': link['kind'], 'id': link['id']})
          .toList(growable: false);
      outcome = await _model.saveObjective(
        binding: widget.binding,
        room: widget.room,
        objectiveId: widget.initial!['id'] as String,
        expectedVersion: _version,
        title: _title.text.trim(),
        description: _description.text,
        status: _status,
        blocker: _blocker.text,
        threadId: _threadId,
        ownerAgentId: _ownerAgentId,
        addLinks: addLinks,
        removeLinks: removeLinks,
      );
    }

    if (!mounted || !_sameBinding) return;
    if (outcome == ObjectiveSave.saved) {
      if (route!.isCurrent) {
        Navigator.of(context).pop();
      } else if (route.isActive) {
        route.navigator?.removeRoute(route);
      }
      return;
    }
    setState(() {
      _saving = false;
      _conflict = outcome == ObjectiveSave.stale;
      _error = switch (outcome) {
        ObjectiveSave.failed =>
          'The objective could not be saved. Review your fields and retry.',
        ObjectiveSave.unavailable => 'Objectives are unavailable.',
        _ => null,
      };
    });
  }

  @override
  Widget build(BuildContext context) {
    final latest = _latest;
    final latestVersion = latest?['version'];
    final canReload =
        _editing &&
        _writable &&
        latestVersion is int &&
        latestVersion > _version;
    final agents = _model.list('agents');
    final threads = _model.list('threads');
    final options = _evidenceOptions();

    return PopScope(
      canPop: !_saving,
      child: AlertDialog(
        title: Text(_editing ? 'Edit objective' : 'New durable objective'),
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
                    'The saved objective changed. Your draft is still here. '
                    'Reloading replaces it with the saved objective.',
                  ),
                  TextButton(
                    onPressed: canReload && !_saving
                        ? () => setState(() => _load(latest!))
                        : null,
                    child: const Text('Reload saved objective'),
                  ),
                ],
                if (_error case final error?) Text(error),
                TextFormField(
                  controller: _title,
                  enabled: !_saving,
                  maxLength: 160,
                  onChanged: (_) => _touchDraft(),
                  decoration: const InputDecoration(labelText: 'Objective title'),
                  validator: (value) {
                    final text = value ?? '';
                    if (text.trim().isEmpty) return 'This field is required.';
                    return text.length > 160
                        ? 'Use at most 160 characters.'
                        : null;
                  },
                ),
                const SizedBox(height: 8),
                TextFormField(
                  controller: _description,
                  enabled: !_saving,
                  minLines: 2,
                  maxLines: 4,
                  maxLength: 8000,
                  onChanged: (_) => _touchDraft(),
                  decoration: const InputDecoration(
                    labelText: 'Objective description',
                  ),
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  key: ValueKey('obj-status-$_status'),
                  initialValue: _status,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Objective status'),
                  items: objectiveStatuses
                      .map(
                        (value) => DropdownMenuItem<String>(
                          value: value,
                          child: Text(value),
                        ),
                      )
                      .toList(),
                  onChanged: _saving
                      ? null
                      : (value) {
                          if (value != null) {
                            setState(() {
                              _touchDraft();
                              _status = value;
                            });
                          }
                        },
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  key: ValueKey('obj-owner-$_ownerAgentId-${agents.length}'),
                  initialValue:
                      _ownerAgentId != null &&
                          agents.any((a) => a['id'] == _ownerAgentId)
                      ? _ownerAgentId!
                      : '',
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Owner agent'),
                  items: [
                    const DropdownMenuItem<String>(
                      value: '',
                      child: Text('Unassigned'),
                    ),
                    ...agents.map(
                      (agent) => DropdownMenuItem<String>(
                        value: agent['id'] as String,
                        child: Text(
                          '${agent['label']}',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                  ],
                  onChanged: _saving
                      ? null
                      : (value) {
                          setState(() {
                            _touchDraft();
                            _ownerAgentId =
                                (value == null || value.isEmpty) ? null : value;
                          });
                        },
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  key: ValueKey('obj-thread-$_threadId-${threads.length}'),
                  initialValue:
                      _threadId != null &&
                          threads.any((t) => t['id'] == _threadId)
                      ? _threadId!
                      : '',
                  isExpanded: true,
                  decoration: const InputDecoration(
                    labelText: 'Linked discussion',
                  ),
                  items: [
                    const DropdownMenuItem<String>(
                      value: '',
                      child: Text('None'),
                    ),
                    ...threads.map(
                      (thread) => DropdownMenuItem<String>(
                        value: thread['id'] as String,
                        child: Text(
                          '${thread['title']}',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                  ],
                  onChanged: _saving
                      ? null
                      : (value) {
                          setState(() {
                            _touchDraft();
                            _threadId =
                                (value == null || value.isEmpty) ? null : value;
                          });
                        },
                ),
                const SizedBox(height: 8),
                TextFormField(
                  controller: _blocker,
                  enabled: !_saving,
                  maxLength: 500,
                  onChanged: (_) => _touchDraft(),
                  decoration: const InputDecoration(labelText: 'Blocker note'),
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  key: ValueKey(
                    'obj-evidence-$_selectedEvidence-${options.length}',
                  ),
                  initialValue:
                      options.any((opt) => opt.$1 == _selectedEvidence)
                      ? _selectedEvidence
                      : '',
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Link evidence'),
                  items: [
                    const DropdownMenuItem<String>(
                      value: '',
                      child: Text('Select run, artifact, or message'),
                    ),
                    ...options.map(
                      (opt) => DropdownMenuItem<String>(
                        value: opt.$1,
                        child: Text(opt.$4, overflow: TextOverflow.ellipsis),
                      ),
                    ),
                  ],
                  onChanged: _saving
                      ? null
                      : (value) {
                          if (value != null) {
                            setState(() => _selectedEvidence = value);
                          }
                        },
                ),
                const SizedBox(height: 8),
                OutlinedButton(
                  onPressed:
                      !_saving &&
                          _selectedEvidence.isNotEmpty &&
                          _pendingLinks.length < 50
                      ? () {
                          final match = options
                              .where((opt) => opt.$1 == _selectedEvidence)
                              .firstOrNull;
                          if (match == null) return;
                          setState(() {
                            _touchDraft();
                            _pendingLinks.add({
                              'kind': match.$2,
                              'id': match.$3,
                              'label': match.$4,
                            });
                            _selectedEvidence = '';
                          });
                        }
                      : null,
                  child: const Text('Add evidence link'),
                ),
                for (final link in _pendingLinks)
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            '${link['label'] ?? '${link['kind']} ${link['id']}'}',
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        TextButton(
                          onPressed: _saving
                              ? null
                              : () {
                                  setState(() {
                                    _touchDraft();
                                    final target = _linkKey(link);
                                    _pendingLinks.removeWhere(
                                      (item) => _linkKey(item) == target,
                                    );
                                  });
                                },
                          child: const Text('Remove'),
                        ),
                      ],
                    ),
                  ),
                const SizedBox(height: 12),
                const Text(
                  'Objectives are durable records. Saving an objective never runs a model.',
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
            child: Text(
              _saving
                  ? 'Saving…'
                  : _editing
                  ? 'Save changes'
                  : 'Create objective',
            ),
          ),
        ],
      ),
    );
  }

  @override
  void dispose() {
    _model.removeListener(_onModelChanged);
    _title.dispose();
    _description.dispose();
    _blocker.dispose();
    super.dispose();
  }
}
