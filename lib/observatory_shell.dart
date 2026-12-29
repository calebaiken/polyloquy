part of 'main.dart';

const _destinations = {
  4: ('Home', Icons.home_outlined),
  0: ('Discussions', Icons.chat_bubble_outline_rounded),
  5: ('Workspace', Icons.vertical_split_outlined),
  1: ('Agents', Icons.person_outline_rounded),
  6: ('Archive', Icons.menu_book_outlined),
  2: ('Activity', Icons.monitor_heart_outlined),
  3: ('Inbox', Icons.inbox_outlined),
  7: ('Settings', Icons.settings_outlined),
};
const _orbit = CustomPaint(size: Size.square(26), painter: OrbitMark());

class _ConnectionActions extends StatelessWidget {
  const _ConnectionActions({required this.vertical, required this.children});
  final bool vertical;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => vertical
      ? Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 8,
          children: children,
        )
      : Wrap(spacing: 12, runSpacing: 8, children: children);
}

extension _ObservatoryShell on _AgencyScreenState {
  String _value(String key, String id, String field, String fallback) =>
      model
          .list(key)
          .where((row) => row['id'] == id)
          .firstOrNull?[field]
          ?.toString() ??
      fallback;
  String get _room => _value('rooms', model.roomId, 'name', 'Workspace');
  String get _topic =>
      _value('threads', model.threadId, 'title', 'Discussions');
  bool get _chat => tab == 0 || tab == 5;
  String get _title => _destinations[tab]!.$1;
  bool get _wide => MediaQuery.sizeOf(context).width >= 920;

  Widget _layout() {
    final size = MediaQuery.sizeOf(context);
    final mobile = !_wide;
    final split = tab == 5 && size.width >= 1170 && inspector;
    final keyboard = MediaQuery.viewInsetsOf(context).bottom > 0;
    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.keyK, control: true): _search,
        const SingleActivator(LogicalKeyboardKey.keyK, meta: true): _search,
        if (_chat && model.threadId.isNotEmpty) ...{
          const SingleActivator(LogicalKeyboardKey.keyF, control: true):
              _findInDiscussion,
          const SingleActivator(LogicalKeyboardKey.keyF, meta: true):
              _findInDiscussion,
        },
      },
      child: Scaffold(
        drawer: mobile
            ? Drawer(
                backgroundColor: InkTone.rail,
                child: SafeArea(
                  child: Builder(
                    builder: (ctx) => _rail(() => Navigator.pop(ctx)),
                  ),
                ),
              )
            : null,
        bottomNavigationBar: mobile && !keyboard && size.height >= 455
            ? _mobileNav()
            : null,
        body: SafeArea(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (!mobile)
                SizedBox(
                  width: size.width >= 1440 ? 255 : 227,
                  child: _rail(() {}),
                ),
              Expanded(
                child: Column(
                  children: [
                    if (!keyboard ||
                        size.height - MediaQuery.viewInsetsOf(context).bottom >
                            365)
                      _header(),
                    if (model.refreshing)
                      const LinearProgressIndicator(
                        minHeight: 2,
                        semanticsLabel: 'Contacting agency',
                      ),
                    if (model.error.isNotEmpty ||
                        model.notice.isNotEmpty ||
                        model.discussionCacheWarning != null)
                      ConstrainedBox(
                        constraints: BoxConstraints(
                          maxHeight: size.height * .115,
                        ),
                        child: SingleChildScrollView(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 18,
                            vertical: 5,
                          ),
                          child: Semantics(
                            liveRegion: true,
                            child: Text(
                              [
                                model.error,
                                model.notice,
                                ?model.discussionCacheWarning,
                              ].where((v) => v.isNotEmpty).join('\n'),
                              style: TextStyle(
                                color: model.error.isEmpty
                                    ? InkTone.gold
                                    : InkTone.rose,
                              ),
                            ),
                          ),
                        ),
                      ),
                    Expanded(
                      child: KeyedSubtree(
                        key: ValueKey(tab),
                        child: _chat ? _discussion(split) : _page(),
                      ),
                    ),
                  ],
                ),
              ),
              if (split)
                SizedBox(
                  width: (size.width * .285).clamp(328.0, 460.0),
                  child: _inspector(),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _navRow(
    IconData icon,
    String label,
    bool active,
    VoidCallback? action, {
    bool indent = false,
  }) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Material(
        color: active ? InkTone.selected : Colors.transparent,
        borderRadius: BorderRadius.circular(7),
        clipBehavior: Clip.antiAlias,
        child: Semantics(
          selected: active,
          button: true,
          child: InkWell(
            onTap: action,
            child: Container(
              constraints: const BoxConstraints(minHeight: 44),
              decoration: BoxDecoration(
                border: Border(
                  left: BorderSide(
                    color: active ? InkTone.red : Colors.transparent,
                    width: 3,
                  ),
                ),
              ),
              padding: EdgeInsets.fromLTRB(indent ? 29 : 10, 8, 8, 8),
              child: Row(
                children: [
                  Icon(
                    icon,
                    size: 19,
                    color: active ? InkTone.title : InkTone.muted,
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      label,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 15,
                        color: active ? InkTone.title : InkTone.muted,
                        fontWeight: active ? FontWeight.w600 : FontWeight.w400,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _rail(VoidCallback close) {
    Widget destination(int id) {
      final (name, icon) = _destinations[id]!;
      return _navRow(icon, name, tab == id, () {
        close();
        _go(id);
      });
    }

    final rooms = model.list('rooms');
    return DecoratedBox(
      decoration: const BoxDecoration(
        color: InkTone.rail,
        border: Border(right: BorderSide(color: InkTone.line)),
      ),
      child: Column(
        children: [
          const SizedBox(
            height: 68,
            child: Padding(
              padding: EdgeInsets.symmetric(horizontal: 21),
              child: Row(
                children: [
                  _orbit,
                  SizedBox(width: 14),
                  Expanded(
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      alignment: Alignment.centerLeft,
                      child: Text(
                        'Polyloquy',
                        style: TextStyle(
                          fontSize: 24,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          const Divider(height: 1),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(12, 14, 12, 18),
              children: [
                for (final key in _destinations.keys)
                  if (key != 7 &&
                      (key != 3 || model.agencyApi?.pairedWindows != true))
                    destination(key),
                const Divider(height: 34, indent: 10, endIndent: 10),
                const Padding(
                  padding: EdgeInsets.fromLTRB(11, 0, 0, 9),
                  child: Text(
                    'PROJECTS',
                    style: TextStyle(
                      letterSpacing: 2.3,
                      color: InkTone.muted,
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                for (final room in rooms) ...[
                  _navRow(
                    room['id'] == model.roomId
                        ? Icons.folder_open_outlined
                        : Icons.folder_outlined,
                    '${room['name']}',
                    false,
                    model.busy
                        ? null
                        : () {
                            close();
                            _go(5);
                            unawaited(model.selectRoom(room['id'] as String));
                          },
                  ),
                  if (room['id'] == model.roomId)
                    for (final thread in model.list('threads'))
                      _navRow(
                        Icons.tag,
                        '${thread['title']}',
                        _chat && thread['id'] == model.threadId,
                        model.busy
                            ? null
                            : () {
                                close();
                                _openThread(
                                  thread['id'] as String,
                                  workspace: tab != 0,
                                );
                              },
                        indent: true,
                      ),
                ],
                if (!model.connected && rooms.isEmpty)
                  const Padding(
                    padding: EdgeInsets.only(left: 11, right: 10),
                    child: Text(
                      'Connect an agency to see your workspaces.',
                      style: InkTone.detail,
                    ),
                  ),
                if (model.connected) _create(workspace: true),
              ],
            ),
          ),
          const Divider(height: 1),
          Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              children: [
                destination(7),
                Row(
                  children: [
                    const SizedBox(width: 12),
                    Icon(
                      Icons.circle,
                      size: 8,
                      color: model.connected ? InkTone.mint : InkTone.muted,
                    ),
                    const SizedBox(width: 9),
                    Expanded(
                      child: Text(
                        model.connected ? 'Connected' : 'Offline',
                        style: InkTone.meta,
                      ),
                    ),
                    const Text(
                      String.fromEnvironment(
                        'POLYLOQUY_CLIENT_VERSION',
                        defaultValue: '0.1.27',
                      ),
                      style: InkTone.meta,
                    ),
                    const SizedBox(width: 9),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _mobileNav() => ColoredBox(
    color: InkTone.rail,
    child: SafeArea(
      top: false,
      child: Container(
        decoration: const BoxDecoration(
          border: Border(top: BorderSide(color: InkTone.line)),
        ),
        padding: const EdgeInsets.symmetric(horizontal: 7),
        child: Row(
          children: [
            for (final i in [4, 0, 5, 1, 2])
              Expanded(
                child: Semantics(
                  selected: tab == i,
                  button: true,
                  child: InkWell(
                    onTap: () => _go(i),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(
                          width: 38,
                          height: 2,
                          color: tab == i ? InkTone.red : Colors.transparent,
                        ),
                        const SizedBox(height: 11),
                        Icon(
                          _destinations[i]!.$2,
                          size: 22,
                          color: tab == i ? InkTone.rose : InkTone.muted,
                        ),
                        const SizedBox(height: 5),
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 4),
                          child: FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Text(
                              _iphone && i == 0
                                  ? 'Chats'
                                  : _destinations[i]!.$1,
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w500,
                                color: tab == i ? InkTone.rose : InkTone.muted,
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(height: 9),
                      ],
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    ),
  );

  Widget _header() => Container(
    height: _wide ? 69 : 58,
    decoration: const BoxDecoration(
      color: InkTone.rail,
      border: Border(bottom: BorderSide(color: InkTone.line)),
    ),
    padding: EdgeInsets.symmetric(horizontal: _wide ? 22 : 4),
    child: Row(
      children: [
        if (!_wide) ...[
          Builder(
            builder: (ctx) => IconButton(
              tooltip: 'Menu',
              onPressed: () => Scaffold.of(ctx).openDrawer(),
              icon: const Icon(Icons.menu),
            ),
          ),
          _orbit,
          const SizedBox(width: 12),
        ],
        if (_wide) ...[
          Icon(
            _chat && model.roomId.isNotEmpty
                ? Icons.folder_outlined
                : _destinations[tab]!.$2,
          ),
          const SizedBox(width: 12),
        ],
        Expanded(
          child: Text(
            _iphone &&
                    _chat &&
                    model.threadId.isNotEmpty &&
                    MediaQuery.sizeOf(context).height < 455
                ? _topic
                : _wide && _chat && model.roomId.isNotEmpty
                ? '$_room    /    #  $_topic'
                : _title,
            overflow: TextOverflow.ellipsis,
            style: _wide
                ? InkTone.detail.copyWith(fontSize: 16)
                : InkTone.heading,
          ),
        ),
        if (_iphone &&
            _chat &&
            model.threadId.isNotEmpty &&
            MediaQuery.sizeOf(context).height < 455)
          _readerButton(),
        IconButton(
          tooltip: _iphone ? 'Search' : 'Search  Ctrl+K',
          onPressed: _search,
          icon: const Icon(Icons.search_rounded, size: 24),
        ),
        if (tab == 5 && MediaQuery.sizeOf(context).width >= 1170)
          IconButton(
            tooltip: inspector ? 'Hide inspector' : 'Show inspector',
            onPressed: () => _edit(() => inspector = !inspector),
            icon: const Icon(Icons.vertical_split_outlined),
          )
        else if (model.connected)
          IconButton(
            tooltip: 'Refresh agency',
            onPressed: model.refreshing ? null : model.refresh,
            icon: const Icon(Icons.refresh),
          )
        else if (!_wide && tab != 7)
          IconButton(
            tooltip: 'Connection settings',
            onPressed: () => _go(7),
            icon: const Icon(Icons.settings_outlined),
          ),
      ],
    ),
  );

  Future<void> _search() async {
    final revision = model.snapshotRevision;
    final session = model.agencyApi;
    final results = <(String, IconData, VoidCallback)>[
      for (final e in _destinations.entries)
        if (e.key != 3 || model.agencyApi?.pairedWindows != true)
          (e.value.$1, e.value.$2, () => _go(e.key)),
      for (final r in model.list('rooms'))
        (
          '${r['name']}',
          Icons.folder_outlined,
          () {
            _go(5);
            unawaited(model.selectRoom(r['id'] as String));
          },
        ),
      for (final t in model.list('threads'))
        (
          '${t['title']}',
          Icons.tag,
          () {
            _openThread(t['id'] as String);
          },
        ),
    ];
    var query = '';
    final selected = await showDialog<int>(
      context: context,
      builder: (ctx) => ListenableBuilder(
        listenable: model,
        builder: (ctx, _) {
          if (session != model.agencyApi ||
              revision != model.snapshotRevision) {
            return AlertDialog(
              title: const Text('Search results changed'),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(ctx),
                  child: const Text('Close'),
                ),
              ],
            );
          }
          return StatefulBuilder(
            builder: (ctx, update) => AlertDialog(
              title: TextField(
                autofocus: true,
                onChanged: (s) => update(() => query = s.toLowerCase().trim()),
                decoration: const InputDecoration(
                  hintText: 'Find a page, project or discussion',
                  prefixIcon: Icon(Icons.search),
                ),
              ),
              content: SizedBox(
                width: 480,
                child: SingleChildScrollView(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (!results.any(
                        (r) => r.$1.toLowerCase().contains(query),
                      ))
                        const Text('No results'),
                      for (final (i, r)
                          in results.indexed
                              .where(
                                (e) => e.$2.$1.toLowerCase().contains(query),
                              )
                              .take(30))
                        ListTile(
                          leading: Icon(r.$2),
                          title: Text(r.$1),
                          onTap: () => Navigator.pop(ctx, i),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
    if (mounted &&
        selected != null &&
        session == model.agencyApi &&
        revision == model.snapshotRevision) {
      results[selected].$3();
    }
  }

  Widget _page() => SingleChildScrollView(
    padding: EdgeInsets.symmetric(
      horizontal: _wide ? 32 : 18,
      vertical: _wide ? 28 : 18,
    ),
    child: Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 1020),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_wide && tab != 4) ...[
              Text(_title, style: InkTone.heading.copyWith(fontSize: 30)),
              const SizedBox(height: 20),
            ],
            switch (tab) {
              1 => _directory(),
              2 => activity(),
              3 =>
                _foreground
                    ? AgentInboxView(
                        key: ValueKey((
                          model.agencyApi,
                          model.roomId,
                          model.threadId,
                        )),
                        inbox: inbox,
                        onOpenDiscussion: _openInboxDiscussion,
                      )
                    : const SizedBox.shrink(),
              6 => _archive(),
              7 => _connections(),
              _ => _home(),
            },
          ],
        ),
      ),
    ),
  );

  Widget _connections() => LayoutBuilder(
    builder: (context, limits) {
      if (_iphone &&
          (model.agencyApi?.pairedWindows == true || _enteringWindows)) {
        return _windowsPanel();
      }
      if (_iphone) return connection();
      if (limits.maxWidth < 780) {
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [connection(), localConnection()],
        );
      }
      return Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(flex: 3, child: connection()),
          const SizedBox(width: 20),
          Expanded(flex: 2, child: localConnection()),
        ],
      );
    },
  );

  Widget _create({bool workspace = false}) => workspace || model.roomId.isEmpty
      ? AgencyNameButton(
          model: model,
          title: 'New workspace',
          icon: Icons.add,
          onCreate: model.createRoom,
        )
      : AgencyNameButton(
          model: model,
          title: 'New discussion',
          icon: Icons.chat_bubble_outline,
          roomId: model.roomId,
          onCreate: (title) async {
            final source = tab;
            final binding = model.agencyApi;
            final room = model.roomId;
            final before = model.threadId;
            await model.createThread(title);
            if (mounted &&
                _foreground &&
                tab == source &&
                binding == model.agencyApi &&
                room == model.roomId &&
                model.connected &&
                before != model.threadId &&
                model.threadId.isNotEmpty) {
              _go(source == 5 ? 5 : 0);
              _edit(() => segment = 0);
            }
          },
        );

  Widget _archive() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      const Text('Discussion history', style: InkTone.heading),
      const SizedBox(height: 8),
      if (model.roomId.isEmpty) ...[
        const Text(
          'Open your read-only local copies from the private agency panel.',
          style: InkTone.detail,
        ),
        TextButton(
          onPressed: () => _go(7),
          child: const Text('Go to connection settings'),
        ),
      ] else ...[
        Text(_room, style: const TextStyle(color: InkTone.gold)),
        if (model.list('threads').isEmpty)
          const Text('No discussions in this workspace yet.'),
        for (final t in model.list('threads'))
          ListTile(
            leading: const Icon(Icons.menu_book_outlined, color: InkTone.gold),
            title: Text(
              '${t['title']}',
              style: const TextStyle(fontFamily: 'Newsreader', fontSize: 21),
            ),
            onTap: model.busy
                ? null
                : () {
                    _openThread(t['id'] as String);
                  },
          ),
      ],
    ],
  );

  Widget _directory() {
    final agents = model.list('agents');
    final available = agents.where((a) => a['enabled'] == true);
    final query = _filter.trim().toLowerCase();
    final rows = (segment == 1 ? available : agents).where(
      (a) => [
        'label',
        'role',
        'modelId',
      ].any((k) => '${a[k]}'.toLowerCase().contains(query)),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          controller: _agentSearch,
          onChanged: (_) => _edit(() {}),
          decoration: const InputDecoration(
            hintText: 'Search agents or expertise',
            prefixIcon: Icon(Icons.search),
          ),
        ),
        _tabs([
          'All agents (${agents.length})',
          'Enabled (${available.length})',
        ]),
        if (model.roomId.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 20),
            child: Text(
              'Select a workspace to inspect its persistent agents.',
              style: InkTone.detail,
            ),
          )
        else ...[
          if (rows.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 18),
              child: Text('No matching agents.'),
            ),
          for (final a in rows) _agent(a),
          const SizedBox(height: 18),
          Align(
            alignment: Alignment.centerLeft,
            child: AgencyNameButton(
              model: model,
              title: 'New persistent mock agent',
              icon: Icons.person_add_alt,
              roomId: model.roomId,
              onCreate: model.createAgent,
            ),
          ),
        ],
      ],
    );
  }

  Widget _agent(Json a) {
    final id = a['id'] as String;
    final mark = IdentityMark(id);
    return Column(
      children: [
        ExpansionTile(
          tilePadding: EdgeInsets.zero,
          leading: mark,
          title: Text(
            '${a['label']}',
            style: InkTone.heading.copyWith(color: mark.color),
          ),
          subtitle: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('${a['role']}', style: InkTone.detail),
              Text(
                '${a['enabled'] == true ? 'Enabled' : 'Disabled'} · v${a['version']} · ${a['modelId']}',
                style: InkTone.meta,
              ),
            ],
          ),
          children: [
            SelectableText(id, style: InkTone.meta),
            Wrap(
              spacing: 10,
              children: [
                OutlinedButton(
                  onPressed:
                      model.busy ||
                          model.threadId.isEmpty ||
                          !model.mockAgents.containsKey(id) ||
                          !model.connected
                      ? null
                      : () {
                          model.selectAgent(id);
                          _go(0);
                        },
                  child: const Text('Select agent'),
                ),
                AgencyAgentProfileButton(model: model, agent: a),
              ],
            ),
          ],
        ),
        const Divider(height: 1),
      ],
    );
  }
}
