import 'dart:async';

import 'package:flutter/material.dart';

import 'agency_api.dart';
import 'agency_model.dart';

void main() => runApp(const PolyloquyApp());

class PolyloquyApp extends StatelessWidget {
  const PolyloquyApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Polyloquy',
    debugShowCheckedModeBanner: false,
    theme: ThemeData(
      useMaterial3: true,
      brightness: Brightness.dark,
      scaffoldBackgroundColor: const Color(0xff121115),
      colorScheme: const ColorScheme.dark(
        primary: Color(0xffe19bad),
        onPrimary: Color(0xff121115),
        secondary: Color(0xffe0ba76),
        surface: Color(0xff1e1b23),
        onSurface: Color(0xfff3eee6),
        error: Color(0xfff09fa9),
      ),
      visualDensity: VisualDensity.standard,
      inputDecorationTheme: const InputDecorationTheme(
        border: OutlineInputBorder(),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(minimumSize: const Size(44, 48)),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(minimumSize: const Size(44, 48)),
      ),
    ),
    home: const AgencyScreen(),
  );
}

class AgencyScreen extends StatefulWidget {
  const AgencyScreen({super.key});
  @override
  State<AgencyScreen> createState() => _AgencyScreenState();
}

class _AgencyScreenState extends State<AgencyScreen>
    with WidgetsBindingObserver {
  final model = AgencyModel();
  final origin = TextEditingController(text: 'http://127.0.0.1:4317');
  final draft = TextEditingController();
  int tab = 0;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    model.addListener(changed);
  }

  void changed() {
    if (!mounted) return;
    if (draft.text != model.draft) {
      draft.value = TextEditingValue(
        text: model.draft,
        selection: TextSelection.collapsed(offset: model.draft.length),
      );
    }
    setState(() {});
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(model.foreground());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    model.removeListener(changed);
    model.dispose();
    origin.dispose();
    draft.dispose();
    super.dispose();
  }

  Future<void> nameDialog(
    String title,
    Future<void> Function(String) save,
  ) async {
    final controller = TextEditingController();
    final value = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLength: 120,
          decoration: const InputDecoration(labelText: 'Name'),
          onSubmitted: (text) {
            if (text.trim().isNotEmpty) Navigator.pop(context, text.trim());
          },
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () {
              if (controller.text.trim().isNotEmpty) {
                Navigator.pop(context, controller.text.trim());
              }
            },
            child: const Text('Create'),
          ),
        ],
      ),
    );
    if (value != null && mounted) await save(value);
    WidgetsBinding.instance.addPostFrameCallback((_) => controller.dispose());
  }

  Widget card(Widget child) => Card(
    margin: const EdgeInsets.only(bottom: 16),
    child: Padding(padding: const EdgeInsets.all(16), child: child),
  );
  Widget picker(
    String label,
    String selected,
    List<Json> values,
    ValueChanged<String> change,
    String field,
  ) => DropdownButtonFormField<String>(
    key: ValueKey('$label/$selected/${values.length}'),
    initialValue: values.any((item) => item['id'] == selected)
        ? selected
        : null,
    isExpanded: true,
    decoration: InputDecoration(labelText: label),
    items: values
        .map(
          (item) => DropdownMenuItem(
            value: item['id'] as String,
            child: Text('${item[field]}', overflow: TextOverflow.ellipsis),
          ),
        )
        .toList(),
    onChanged: model.busy
        ? null
        : (value) {
            if (value != null) change(value);
          },
  );
  Widget navigation() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      picker('Workspace', model.roomId, model.list('rooms'), (id) {
        unawaited(model.selectRoom(id));
      }, 'name'),
      const SizedBox(height: 12),
      OutlinedButton.icon(
        onPressed: model.connected && !model.busy
            ? () => nameDialog('New workspace', model.createRoom)
            : null,
        icon: const Icon(Icons.add),
        label: const Text('New workspace'),
      ),
      if (model.roomId.isNotEmpty) ...[
        const SizedBox(height: 16),
        picker('Discussion', model.threadId, model.list('threads'), (id) {
          unawaited(model.selectThread(id));
        }, 'title'),
        const SizedBox(height: 12),
        OutlinedButton.icon(
          onPressed: model.connected && !model.busy
              ? () => nameDialog('New discussion', model.createThread)
              : null,
          icon: const Icon(Icons.forum_outlined),
          label: const Text('New discussion'),
        ),
      ],
    ],
  );
  Widget conversation() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      if (model.threadId.isEmpty)
        card(
          const Text('Select or create a workspace and discussion to begin.'),
        ),
      ...model
          .list('messages')
          .map(
            (message) => card(
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${message['origin']} · ${message['kind']} · ${message['status']}',
                    style: Theme.of(context).textTheme.labelMedium,
                  ),
                  const SizedBox(height: 8),
                  SelectableText('${message['content']}'),
                ],
              ),
            ),
          ),
      if (model.threadId.isNotEmpty)
        card(
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              picker(
                'Persistent agent',
                model.agentId,
                model.list('agents'),
                model.selectAgent,
                'label',
              ),
              const SizedBox(height: 12),
              TextField(
                controller: draft,
                onChanged: model.setDraft,
                minLines: 3,
                maxLines: 8,
                maxLength: 24000,
                enabled: !model.busy,
                decoration: const InputDecoration(
                  labelText: 'Message draft',
                  helperText: 'Drafts stay in app memory until sent.',
                ),
              ),
              const SizedBox(height: 12),
              if (model.hasPendingSubmission && !model.busy) ...[
                const Text(
                  'An earlier submission may already be running. Retry it before sending a different request in this discussion.',
                ),
                ExpansionTile(
                  title: Text('Earlier request to ${model.pendingAgentLabel}'),
                  children: [SelectableText(model.pendingPrompt)],
                ),
                OutlinedButton(
                  onPressed: model.canRetryPending ? model.retryPending : null,
                  child: Text(
                    'Retry original request to ${model.pendingAgentLabel}',
                  ),
                ),
                const SizedBox(height: 12),
              ],
              if (model.pendingLimitReached)
                const Text(
                  'Resolve an earlier submission before sending more requests.',
                ),
              FilledButton.icon(
                onPressed: model.canSubmit ? model.submit : null,
                icon: const Icon(Icons.send_outlined),
                label: Text(
                  model.busy ? 'Submitting…' : 'Send to selected mock agent',
                ),
              ),
            ],
          ),
        ),
    ],
  );
  Widget agents() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      if (model.roomId.isEmpty)
        card(
          const Text('Select a workspace to inspect its persistent agents.'),
        ),
      if (model.roomId.isNotEmpty)
        OutlinedButton.icon(
          onPressed: model.connected && !model.busy
              ? () => nameDialog('New persistent mock agent', model.createAgent)
              : null,
          icon: const Icon(Icons.person_add_alt),
          label: const Text('New persistent mock agent'),
        ),
      const SizedBox(height: 16),
      ...model
          .list('agents')
          .map(
            (agent) => card(
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${agent['label']}',
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  Text('${agent['role']} · ${agent['modelId']}'),
                  Text(
                    'Version ${agent['version']} · ${agent['enabled'] == true ? 'Enabled' : 'Disabled'}',
                  ),
                  const SizedBox(height: 8),
                  SelectableText('${agent['id']}'),
                  const SizedBox(height: 8),
                  OutlinedButton(
                    onPressed: () {
                      model.selectAgent(agent['id'] as String);
                      setState(() => tab = 0);
                    },
                    child: const Text('Select agent'),
                  ),
                ],
              ),
            ),
          ),
    ],
  );
  Widget activity() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      if (model.list('runs').isEmpty)
        card(const Text('No executions in this workspace.')),
      ...model
          .list('runs')
          .reversed
          .map(
            (run) => card(
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${run['state']} · ${run['mode']}',
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  Text(
                    '${run['invocations']} invocation(s) · USD ${run['spentUsd']}',
                  ),
                  SelectableText('${run['id']}'),
                  if (run['blocker'] != null) Text('${run['blocker']}'),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      if ([
                        'queued',
                        'running',
                        'waiting_approval',
                      ].contains(run['state']))
                        OutlinedButton(
                          onPressed: model.canControl(run)
                              ? () =>
                                    model.control(run['id'] as String, 'pause')
                              : null,
                          child: const Text('Pause'),
                        ),
                      if ([
                        'paused',
                        'interrupted',
                        'waiting_approval',
                      ].contains(run['state']))
                        OutlinedButton(
                          onPressed: model.canControl(run)
                              ? () =>
                                    model.control(run['id'] as String, 'resume')
                              : null,
                          child: const Text('Resume explicitly'),
                        ),
                      if (![
                        'completed',
                        'cancelled',
                        'failed',
                        'blocked',
                      ].contains(run['state']))
                        OutlinedButton(
                          onPressed: model.canControl(run)
                              ? () =>
                                    model.control(run['id'] as String, 'cancel')
                              : null,
                          child: const Text('Cancel run'),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ),
    ],
  );
  Widget connection() => card(
    Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text(
          'LOCAL NATIVE SPIKE · authentication not integrated',
          style: TextStyle(
            color: Color(0xffe0ba76),
            fontWeight: FontWeight.bold,
          ),
        ),
        const SizedBox(height: 8),
        const Text(
          'Loopback development server only. Secure remote pairing, encrypted persistent cache and full mobile parity remain open gates.',
        ),
        const SizedBox(height: 16),
        TextField(
          controller: origin,
          enabled: !model.busy,
          keyboardType: TextInputType.url,
          decoration: const InputDecoration(labelText: 'Local agency origin'),
        ),
        const SizedBox(height: 12),
        Wrap(
          spacing: 12,
          runSpacing: 8,
          children: [
            FilledButton(
              onPressed: model.busy
                  ? null
                  : () async {
                      try {
                        await model.connect(origin.text.trim());
                      } catch (error) {
                        if (mounted) setState(() => model.error = '$error');
                      }
                    },
              child: const Text('Connect'),
            ),
            OutlinedButton(
              onPressed: model.refreshing ? null : model.refresh,
              child: const Text('Refresh'),
            ),
          ],
        ),
        const SizedBox(height: 12),
        Semantics(
          liveRegion: true,
          child: Text(
            model.refreshing
                ? 'Refreshing authoritative state…'
                : model.connected
                ? 'Connected · server owns execution'
                : 'Disconnected · cached view may be stale',
          ),
        ),
      ],
    ),
  );
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Polyloquy'),
      bottom: const PreferredSize(
        preferredSize: Size.fromHeight(28),
        child: Padding(
          padding: EdgeInsets.only(bottom: 8),
          child: Text('Your AI R&D agency, always online.'),
        ),
      ),
    ),
    body: LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= 960;
        final content = Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            connection(),
            if (!wide) card(navigation()),
            if (model.error.isNotEmpty)
              card(
                Semantics(
                  liveRegion: true,
                  child: Text(
                    model.error,
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ),
              ),
            if (model.notice.isNotEmpty)
              card(Semantics(liveRegion: true, child: Text(model.notice))),
            switch (tab) {
              0 => conversation(),
              1 => agents(),
              _ => activity(),
            },
          ],
        );
        return Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (wide)
              SizedBox(
                width: 280,
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(16),
                  child: navigation(),
                ),
              ),
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(16),
                child: Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 880),
                    child: content,
                  ),
                ),
              ),
            ),
          ],
        );
      },
    ),
    bottomNavigationBar: NavigationBar(
      selectedIndex: tab,
      onDestinationSelected: (value) => setState(() => tab = value),
      destinations: const [
        NavigationDestination(
          icon: Icon(Icons.forum_outlined),
          label: 'Conversation',
        ),
        NavigationDestination(
          icon: Icon(Icons.groups_outlined),
          label: 'Agents',
        ),
        NavigationDestination(icon: Icon(Icons.history), label: 'Activity'),
      ],
    ),
  );
}
