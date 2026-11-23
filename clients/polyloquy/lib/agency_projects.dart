import 'dart:async';

import 'package:flutter/material.dart';

import 'agency_api.dart';
import 'agency_model.dart';

class AgencyProjectsSection extends StatefulWidget {
  final AgencyModel model;

  const AgencyProjectsSection({super.key, required this.model});

  @override
  State<AgencyProjectsSection> createState() => _AgencyProjectsSectionState();
}

class _AgencyProjectsSectionState extends State<AgencyProjectsSection> {
  late AgencyApi? _binding;
  late String _room;
  bool _expanded = false;
  String? _syncingId;
  String? _togglingId;
  String _syncNotice = '';
  String _error = '';

  @override
  void initState() {
    super.initState();
    _binding = widget.model.agencyApi;
    _room = widget.model.roomId;
    widget.model.addListener(_onModelChanged);
  }

  @override
  void didUpdateWidget(covariant AgencyProjectsSection oldWidget) {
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
    _syncingId = null;
    _togglingId = null;
    _syncNotice = '';
    _error = '';
    if (mounted) setState(() {});
  }

  void _openCreateDialog() {
    final model = widget.model;
    final binding = model.agencyApi;
    final room = model.roomId;
    if (binding == null || !model.canManageProjects(binding, room)) return;
    unawaited(
      showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (_) =>
            _ProjectBindingDialog(model: model, binding: binding, room: room),
      ),
    );
  }

  void _openInspectDialog(Json projectBinding) {
    final model = widget.model;
    final binding = model.agencyApi;
    final room = model.roomId;
    final id = projectBinding['id'];
    if (binding == null ||
        !model.connected ||
        room.isEmpty ||
        id is! String ||
        projectBinding['state'] != 'active') {
      return;
    }
    unawaited(
      showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (_) => _InspectFileDialog(
          model: model,
          binding: binding,
          room: room,
          projectBinding: projectBinding,
        ),
      ),
    );
  }

  Future<void> _sync(Json projectBinding) async {
    final model = widget.model;
    final bindingApi = model.agencyApi;
    final room = model.roomId;
    final id = projectBinding['id'];
    if (bindingApi == null ||
        id is! String ||
        !model.canEditProject(bindingApi, room, id) ||
        projectBinding['state'] != 'active' ||
        _syncingId == id) {
      return;
    }
    setState(() {
      _syncingId = id;
      _syncNotice = '';
      _error = '';
    });
    try {
      final result = await model.syncProjectBinding(
        binding: bindingApi,
        room: room,
        bindingId: id,
      );
      if (!mounted ||
          !identical(model.agencyApi, bindingApi) ||
          model.roomId != room) {
        return;
      }
      if (result == null) {
        setState(() {
          _syncingId = null;
          _error = 'Project sync could not complete.';
        });
        return;
      }
      final rev = '${result['revision']}';
      final shortRev = rev.length >= 8 ? rev.substring(0, 8) : rev;
      setState(() {
        _syncingId = null;
        _syncNotice =
            'Synced ${projectBinding['label']}: '
            '${result['created']} created, '
            '${result['updated']} updated, '
            '${result['unchanged']} unchanged @ $shortRev';
      });
    } catch (cause) {
      if (!mounted ||
          !identical(model.agencyApi, bindingApi) ||
          model.roomId != room) {
        return;
      }
      setState(() {
        _syncingId = null;
        _error = '$cause';
      });
    }
  }

  Future<void> _toggleState(Json projectBinding) async {
    final model = widget.model;
    final bindingApi = model.agencyApi;
    final room = model.roomId;
    final id = projectBinding['id'];
    final version = projectBinding['version'];
    if (bindingApi == null ||
        id is! String ||
        version is! int ||
        !model.canEditProject(bindingApi, room, id) ||
        _togglingId == id) {
      return;
    }
    final nextState = projectBinding['state'] == 'active'
        ? 'disabled'
        : 'active';
    setState(() {
      _togglingId = id;
      _syncNotice = '';
      _error = '';
    });
    final outcome = await model.saveProjectBinding(
      binding: bindingApi,
      room: room,
      bindingId: id,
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
      _error = switch (outcome) {
        ProjectSave.saved => '',
        ProjectSave.stale =>
          'Project binding changed elsewhere. Refresh and retry.',
        ProjectSave.unavailable => 'Project bindings are unavailable.',
        ProjectSave.failed => 'Unable to update project binding.',
      };
    });
  }

  @override
  void dispose() {
    widget.model.removeListener(_onModelChanged);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final model = widget.model;
    final bindingApi = model.agencyApi;
    final room = model.roomId;
    final bindings = model.list('projectBindings');
    final evidence = model.list('projectEvidence');
    final canCreate =
        bindingApi != null && model.canManageProjects(bindingApi, room);

    return Card(
      margin: const EdgeInsets.only(bottom: 16),
      child: ExpansionTile(
        initiallyExpanded: _expanded,
        onExpansionChanged: (open) => _expanded = open,
        title: Text('Project bindings (${bindings.length})'),
        childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'Read-only bindings to approved local repositories or GitHub projects. '
            'Repository files, commits, and issues are untrusted data and never run models or grant tool permission.',
          ),
          const SizedBox(height: 12),
          if (_error.isNotEmpty) ...[
            Text(
              _error,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
            const SizedBox(height: 8),
          ],
          if (_syncNotice.isNotEmpty) ...[
            Semantics(liveRegion: true, child: Text(_syncNotice)),
            const SizedBox(height: 8),
          ],
          OutlinedButton.icon(
            onPressed: canCreate ? _openCreateDialog : null,
            icon: const Icon(Icons.folder_outlined),
            label: const Text('New project binding'),
          ),
          if (bindings.isEmpty)
            const Padding(
              padding: EdgeInsets.only(top: 12),
              child: Text(
                'No read-only project bindings configured in this workspace yet.',
              ),
            ),
          for (final item in bindings)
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
                      'read_only · ${item['kind']} · ${item['state']} · Version ${item['version']}',
                    ),
                    SelectableText('Target: ${item['canonicalTarget']}'),
                    if (item['lastRevision'] is String &&
                        (item['lastRevision'] as String).isNotEmpty)
                      Text(
                        'Revision ${(item['lastRevision'] as String).length >= 8 ? (item['lastRevision'] as String).substring(0, 8) : item['lastRevision']}'
                        '${item['lastRef'] != null ? ' (${item['lastRef']})' : ''}',
                      ),
                    if (item['credentialEnv'] is String &&
                        (item['credentialEnv'] as String).isNotEmpty)
                      Text(
                        'Credential env: ${item['credentialEnv']} (${item['credentialConfigured'] == true ? 'configured' : 'unset'})',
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
                                  _syncingId != item['id'] &&
                                  model.canEditProject(
                                    bindingApi,
                                    room,
                                    item['id'] as String,
                                  )
                              ? () => unawaited(_sync(item))
                              : null,
                          child: Text(
                            _syncingId == item['id']
                                ? 'Syncing…'
                                : 'Sync ${item['label']}',
                          ),
                        ),
                        OutlinedButton(
                          onPressed:
                              model.connected && item['state'] == 'active'
                              ? () => _openInspectDialog(item)
                              : null,
                          child: Text('Inspect file · ${item['label']}'),
                        ),
                        OutlinedButton(
                          onPressed:
                              bindingApi != null &&
                                  item['id'] is String &&
                                  _togglingId != item['id'] &&
                                  model.canEditProject(
                                    bindingApi,
                                    room,
                                    item['id'] as String,
                                  )
                              ? () => unawaited(_toggleState(item))
                              : null,
                          child: Text(
                            item['state'] == 'active'
                                ? 'Disable ${item['label']}'
                                : 'Enable ${item['label']}',
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          const Divider(height: 24),
          Text(
            'Imported project evidence (${evidence.length})',
            style: Theme.of(context).textTheme.titleSmall,
          ),
          if (evidence.isEmpty)
            const Padding(
              padding: EdgeInsets.only(top: 8),
              child: Text(
                'Sync an active binding to import revision, issue, check, or file evidence.',
              ),
            ),
          for (final ev in evidence)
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
                      '${ev['kind']} · untrusted · ${ev['title']}'
                      '${ev['state'] != null ? ' · ${ev['state']}' : ''}',
                      style: Theme.of(context).textTheme.labelMedium,
                    ),
                    if (ev['summary'] is String &&
                        (ev['summary'] as String).isNotEmpty)
                      SelectableText('${ev['summary']}'),
                    if (ev['revision'] is String &&
                        (ev['revision'] as String).isNotEmpty)
                      Text(
                        'Revision ${(ev['revision'] as String).length >= 8 ? (ev['revision'] as String).substring(0, 8) : ev['revision']}',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _ProjectBindingDialog extends StatefulWidget {
  final AgencyModel model;
  final AgencyApi binding;
  final String room;

  const _ProjectBindingDialog({
    required this.model,
    required this.binding,
    required this.room,
  });

  @override
  State<_ProjectBindingDialog> createState() => _ProjectBindingDialogState();
}

class _ProjectBindingDialogState extends State<_ProjectBindingDialog> {
  final _form = GlobalKey<FormState>();
  final _target = TextEditingController();
  final _label = TextEditingController();
  final _allowedRefs = TextEditingController();
  final _apiOrigin = TextEditingController();
  final _credentialEnv = TextEditingController();
  String _kind = 'local_git';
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
      _sameBinding && _model.canManageProjects(widget.binding, widget.room);

  @override
  void initState() {
    super.initState();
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
    final refs = _allowedRefs.text
        .split(',')
        .map((s) => s.trim())
        .where((s) => s.isNotEmpty)
        .toList(growable: false);
    final outcome = await _model.createProjectBinding(
      binding: widget.binding,
      room: widget.room,
      requestKey: _requestKey,
      kind: _kind,
      target: _target.text.trim(),
      label: _label.text.trim().isEmpty ? null : _label.text.trim(),
      allowedRefs: refs,
      apiOrigin: _kind == 'github' && _apiOrigin.text.trim().isNotEmpty
          ? _apiOrigin.text.trim()
          : null,
      credentialEnv:
          _kind == 'github' && _credentialEnv.text.trim().isNotEmpty
          ? _credentialEnv.text.trim()
          : null,
    );
    if (!mounted || !_sameBinding) return;
    if (outcome == ProjectSave.saved) {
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
        ProjectSave.stale =>
          'A project binding with that target or key already exists.',
        ProjectSave.unavailable => 'Project bindings are unavailable.',
        _ =>
          'Unable to add project binding. Check target path or repository scope.',
      };
    });
  }

  @override
  void dispose() {
    _model.removeListener(_onModelChanged);
    _target.dispose();
    _label.dispose();
    _allowedRefs.dispose();
    _apiOrigin.dispose();
    _credentialEnv.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: !_saving,
      child: AlertDialog(
        title: const Text('New project binding'),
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
                  key: ValueKey('project-kind-$_kind'),
                  initialValue: _kind,
                  isExpanded: true,
                  decoration: const InputDecoration(
                    labelText: 'Binding source',
                  ),
                  items: const [
                    DropdownMenuItem<String>(
                      value: 'local_git',
                      child: Text('Local git repository'),
                    ),
                    DropdownMenuItem<String>(
                      value: 'github',
                      child: Text('GitHub repository'),
                    ),
                  ],
                  onChanged: _saving
                      ? null
                      : (value) {
                          if (value != null) {
                            setState(() {
                              _touchDraft();
                              _kind = value;
                            });
                          }
                        },
                ),
                const SizedBox(height: 8),
                TextFormField(
                  controller: _target,
                  enabled: !_saving,
                  maxLength: 500,
                  onChanged: (_) => _touchDraft(),
                  decoration: InputDecoration(
                    labelText: 'Repository target',
                    hintText: _kind == 'local_git'
                        ? 'Approved local repository path'
                        : 'owner/repo',
                  ),
                  validator: (value) => (value ?? '').trim().isEmpty
                      ? 'This field is required.'
                      : null,
                ),
                const SizedBox(height: 8),
                TextFormField(
                  controller: _label,
                  enabled: !_saving,
                  maxLength: 120,
                  onChanged: (_) => _touchDraft(),
                  decoration: const InputDecoration(
                    labelText: 'Binding label (optional)',
                  ),
                ),
                const SizedBox(height: 8),
                TextFormField(
                  controller: _allowedRefs,
                  enabled: !_saving,
                  maxLength: 240,
                  onChanged: (_) => _touchDraft(),
                  decoration: const InputDecoration(
                    labelText: 'Allowed refs (optional)',
                    hintText: 'main, release',
                  ),
                ),
                if (_kind == 'github') ...[
                  const SizedBox(height: 8),
                  TextFormField(
                    controller: _apiOrigin,
                    enabled: !_saving,
                    maxLength: 300,
                    onChanged: (_) => _touchDraft(),
                    decoration: const InputDecoration(
                      labelText: 'GitHub API origin (optional)',
                      hintText: 'https://api.github.com',
                    ),
                  ),
                  const SizedBox(height: 8),
                  TextFormField(
                    controller: _credentialEnv,
                    enabled: !_saving,
                    maxLength: 80,
                    onChanged: (_) => _touchDraft(),
                    decoration: const InputDecoration(
                      labelText: 'Token environment variable (optional)',
                      hintText: 'GITHUB_TOKEN',
                      helperText:
                          'Enter an env var name, never paste a secret token.',
                    ),
                  ),
                ],
                const SizedBox(height: 12),
                const Text(
                  'Read-only binding only. Syncing repository data never runs a model or grants tool execution.',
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
            onPressed: _writable && !_saving ? _save : null,
            child: Text(_saving ? 'Binding…' : 'Bind read-only project'),
          ),
        ],
      ),
    );
  }
}

class _InspectFileDialog extends StatefulWidget {
  final AgencyModel model;
  final AgencyApi binding;
  final String room;
  final Json projectBinding;

  const _InspectFileDialog({
    required this.model,
    required this.binding,
    required this.room,
    required this.projectBinding,
  });

  @override
  State<_InspectFileDialog> createState() => _InspectFileDialogState();
}

class _InspectFileDialogState extends State<_InspectFileDialog> {
  final _path = TextEditingController();
  bool _saveEvidence = false;
  bool _reading = false;
  bool _retired = false;
  String? _error;
  Json? _inspection;

  AgencyModel get _model => widget.model;
  bool get _sameBinding =>
      !_retired &&
      identical(_model.agencyApi, widget.binding) &&
      _model.roomId == widget.room &&
      _model.connected;

  @override
  void initState() {
    super.initState();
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

  Future<void> _read() async {
    final trimmed = _path.text.trim();
    final bindingId = widget.projectBinding['id'];
    if (!_sameBinding || _reading || trimmed.isEmpty || bindingId is! String) {
      return;
    }
    setState(() {
      _reading = true;
      _error = null;
    });
    try {
      final result = await _model.readProjectFile(
        binding: widget.binding,
        room: widget.room,
        bindingId: bindingId,
        path: trimmed,
        saveEvidence: _saveEvidence,
      );
      if (!mounted || !_sameBinding) return;
      setState(() {
        _reading = false;
        _inspection = result;
        if (result == null) {
          _error = 'File inspection is unavailable.';
        }
      });
    } catch (cause) {
      if (!mounted || !_sameBinding) return;
      setState(() {
        _reading = false;
        _error = '$cause';
      });
    }
  }

  @override
  void dispose() {
    _model.removeListener(_onModelChanged);
    _path.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final inspection = _inspection;
    final rev = '${inspection?['revision'] ?? ''}';
    final shortRev = rev.length >= 8 ? rev.substring(0, 8) : rev;

    return PopScope(
      canPop: !_reading,
      child: AlertDialog(
        title: Text('Inspect file · ${widget.projectBinding['label']}'),
        scrollable: true,
        content: SizedBox(
          width: 480,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (_error case final error?)
                Text(
                  error,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              TextField(
                controller: _path,
                enabled: !_reading,
                maxLength: 240,
                onChanged: (_) => setState(() {}),
                decoration: const InputDecoration(
                  labelText: 'Relative file path',
                  hintText: 'README.md',
                ),
              ),
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Save excerpt as evidence'),
                value: _saveEvidence,
                onChanged: _reading
                    ? null
                    : (value) => setState(() => _saveEvidence = value ?? false),
              ),
              if (inspection != null) ...[
                const SizedBox(height: 8),
                Text(
                  'Untrusted repository data — read-only · ${inspection['path']} @ $shortRev'
                  '${inspection['truncated'] == true ? ' · truncated to 16 KiB' : ''}',
                  style: Theme.of(context).textTheme.labelMedium,
                ),
                const SizedBox(height: 6),
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    border: Border.all(
                      color: Theme.of(context).colorScheme.outlineVariant,
                    ),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: SelectableText('${inspection['content'] ?? ''}'),
                ),
              ],
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: _reading
                ? null
                : () {
                    final route = ModalRoute.of(context);
                    if (route?.isCurrent == true) route?.navigator?.pop();
                  },
            child: const Text('Close'),
          ),
          FilledButton(
            onPressed: _sameBinding && !_reading && _path.text.trim().isNotEmpty
                ? _read
                : null,
            child: Text(_reading ? 'Reading…' : 'Read file excerpt'),
          ),
        ],
      ),
    );
  }
}
