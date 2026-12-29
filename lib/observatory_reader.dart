part of 'main.dart';

extension _ObservatoryReader on _AgencyScreenState {
  Future<void> _findInDiscussion() async {
    if (!_foreground || !_chat || model.threadId.isEmpty) return;
    final scope = model.draftScope;
    final binding = model.agencyApi;
    final topic = _topic;
    var query = '';
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (context) => StatefulBuilder(
          builder: (ctx, update) => ListenableBuilder(
            listenable: model,
            builder: (ctx, _) {
              if (!mounted ||
                  !_foreground ||
                  scope != model.draftScope ||
                  binding != model.agencyApi ||
                  !model.hasDiscussionReading) {
                return Scaffold(
                  appBar: AppBar(),
                  body: const Center(
                    child: Text(
                      'Discussion unavailable. Return to the workspace.',
                    ),
                  ),
                );
              }
              final authors = model.discussionAuthors;
              final normalized = query.trim().toLowerCase();
              String author(Json m) =>
                  authors[m['id']] ??
                  (m['origin'] == 'user' ? 'You' : '${m['origin']}');
              final rows = model
                  .list('messages')
                  .where(
                    (m) =>
                        m['roomId'] == model.roomId &&
                        m['threadId'] == model.threadId &&
                        (normalized.isEmpty ||
                            author(m).toLowerCase().contains(normalized) ||
                            '${m['content']}'.toLowerCase().contains(
                              normalized,
                            )),
                  )
                  .toList();
              void resize(double value) {
                _edit(() => readingSize = value);
                update(() {});
              }

              return Scaffold(
                appBar: AppBar(
                  title: Text(topic, overflow: TextOverflow.ellipsis),
                  actions: [
                    IconButton(
                      tooltip: 'Smaller text',
                      onPressed: readingSize <= 14
                          ? null
                          : () => resize(readingSize - 2),
                      icon: const Icon(Icons.text_decrease),
                    ),
                    IconButton(
                      tooltip: 'Larger text',
                      onPressed: readingSize >= 24
                          ? null
                          : () => resize(readingSize + 2),
                      icon: const Icon(Icons.text_increase),
                    ),
                  ],
                ),
                body: SafeArea(
                  child: Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 780),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Padding(
                            padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
                            child: TextField(
                              autofocus: true,
                              textInputAction: TextInputAction.search,
                              onChanged: (text) => update(() => query = text),
                              decoration: const InputDecoration(
                                labelText: 'Find text or author',
                                prefixIcon: Icon(Icons.search),
                              ),
                            ),
                          ),
                          Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 18,
                              vertical: 8,
                            ),
                            child: Text(
                              '${rows.length} ${rows.length == 1 ? 'message' : 'messages'} · ${model.connected ? 'Current discussion' : 'Offline copy'}',
                              style: InkTone.meta,
                            ),
                          ),
                          Expanded(
                            child: rows.isEmpty
                                ? const Center(
                                    child: Text(
                                      'No matching messages.',
                                      style: InkTone.detail,
                                    ),
                                  )
                                : ListView.builder(
                                    key: ValueKey(normalized),
                                    keyboardDismissBehavior:
                                        ScrollViewKeyboardDismissBehavior
                                            .onDrag,
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 18,
                                    ),
                                    itemCount: rows.length,
                                    itemBuilder: (context, index) {
                                      final row = rows[index];
                                      final text = '${row['content']}';
                                      return Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          const Divider(),
                                          Row(
                                            children: [
                                              Expanded(
                                                child: Text(
                                                  author(row),
                                                  style: InkTone.heading
                                                      .copyWith(fontSize: 16),
                                                ),
                                              ),
                                              IconButton(
                                                tooltip: 'Copy message',
                                                icon: const Icon(
                                                  Icons.copy_outlined,
                                                ),
                                                onPressed: () async {
                                                  if (!mounted ||
                                                      !_foreground ||
                                                      binding !=
                                                          model.agencyApi ||
                                                      scope !=
                                                          model.draftScope) {
                                                    return;
                                                  }
                                                  var result = 'Message copied';
                                                  try {
                                                    await Clipboard.setData(
                                                      ClipboardData(text: text),
                                                    );
                                                  } on PlatformException {
                                                    result = 'Could not copy message';
                                                  }
                                                  if (ctx.mounted) {
                                                    ScaffoldMessenger.of(ctx)
                                                      ..hideCurrentSnackBar()
                                                      ..showSnackBar(
                                                        SnackBar(
                                                          content: Text(result),
                                                        ),
                                                      );
                                                  }
                                                },
                                              ),
                                            ],
                                          ),
                                          SelectableText(
                                            text,
                                            style: TextStyle(
                                              fontSize: readingSize,
                                              height: 1.55,
                                            ),
                                          ),
                                          const SizedBox(height: 16),
                                        ],
                                      );
                                    },
                                  ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}
