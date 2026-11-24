import 'dart:async';

import 'package:flutter/foundation.dart'
    show TargetPlatform, defaultTargetPlatform;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show MethodChannel, TextInputFormatter;

import 'agent_inbox_view.dart';
import 'agency_agent_profile.dart';
import 'agency_api.dart';
import 'agency_inbox.dart';
import 'agency_model.dart';
import 'agency_monitors.dart';
import 'agency_name_button.dart';
import 'agency_objectives.dart';
import 'agency_pairing.dart';
import 'agency_projects.dart';
import 'agency_run_review.dart';
import 'agency_search.dart';
import 'device_management.dart';
import 'native_credential_store.dart';
import 'native_enrollment.dart';
import 'native_session.dart';
import 'offline_discussions.dart';

void main() => runApp(const PolyloquyApp());

class PolyloquyApp extends StatelessWidget {
  final NativeSession Function(void Function())? sessionFactory;
  const PolyloquyApp({super.key, this.sessionFactory});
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
        style: FilledButton.styleFrom(minimumSize: const Size(44, 48)).copyWith(
          side: WidgetStateProperty.resolveWith(
            (states) => states.contains(WidgetState.focused)
                ? const BorderSide(color: Color(0xff121115), width: 2)
                : null,
          ),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(minimumSize: const Size(44, 48))
            .copyWith(
              side: WidgetStateProperty.resolveWith(
                (states) => states.contains(WidgetState.focused)
                    ? const BorderSide(color: Color(0xfff3eee6), width: 2)
                    : null,
              ),
            ),
      ),
    ),
    home: AgencyScreen(sessionFactory: sessionFactory),
  );
}

class AgencyScreen extends StatefulWidget {
  final NativeSession Function(void Function())? sessionFactory;
  const AgencyScreen({super.key, this.sessionFactory});
  @override
  State<AgencyScreen> createState() => _AgencyScreenState();
}

class _AgencyScreenState extends State<AgencyScreen>
    with WidgetsBindingObserver {
  final model = AgencyModel();
  final inbox = AgencyInbox();
  int _inboxRevision = -1;
  String _lastRoomId = '';
  String? _inspectedObjectiveId;
  int _objectiveFocusRequest = 0;
  bool _foreground = true;
  final origin = TextEditingController(text: 'http://127.0.0.1:4317');
  final draft = TextEditingController();
  final setup = TextEditingController();
  final _enrollmentId = TextEditingController();
  final _ticket = TextEditingController();
  bool _enteringInvitation = false;
  static const _secureInput = MethodChannel('app.polyloquy/secure_input');
  bool _ticketPromptOpen = false;
  int _invitationGeneration = 0;
  NativeSession? _native;
  AgencyPairing? _mfaPairing;
  bool _signing = false;
  String _authError = '', _authNotice = '';
  String _authStatus = '';
  final _authFeedbackKey = GlobalKey();
  int? _observingIdleAction;
  int _authAction = 0;
  int _savedDiscussionsAction = 0;
  bool _openingSavedDiscussions = false;
  List<OfflineDiscussion>? _savedDiscussions;
  OfflineDiscussion? _savedDiscussion;
  int tab = 0;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    model.addListener(changed);
  }

  void changed() {
    if (!mounted) return;
    if (_lastRoomId != model.roomId) {
      _lastRoomId = model.roomId;
      _inspectedObjectiveId = null;
    }
    inbox.bind(
      model.agencyApi,
      roomId: model.roomId,
      threadId: model.threadId,
      agents: model.list('agents'),
      models: model.list('models'),
      messages: model.list('messages'),
      runs: model.list('runs'),
      connected: _foreground && model.connected,
    );
    if (_inboxRevision != model.snapshotRevision) {
      _inboxRevision = model.snapshotRevision;
      if (_foreground && tab == 3) inbox.invalidate();
    }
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
    final foreground = state == AppLifecycleState.resumed;
    if (foreground != _foreground) {
      _foreground = foreground;
      if (!foreground) {
        model.suspendRunReview();
        inbox.closeMailbox();
        _discardSavedDiscussions();
      }
      changed();
    }
    if (foreground) unawaited(model.foreground());
    // Opening an app-owned Win32 dialog moves focus away from the Flutter
    // view. The runner cancels the native Edit if the app loses activation.
    final ownDialogFocus =
        state == AppLifecycleState.inactive && _ticketPromptOpen;
    if (!foreground && !ownDialogFocus && _enteringInvitation) {
      setState(_clearInvitation);
    }
  }

  void _clearInvitation() {
    _invitationGeneration++;
    _ticketPromptOpen = false;
    _enrollmentId.clear();
    _ticket.clear();
    _enteringInvitation = false;
  }

  Future<void> _enterWindowsTicket() async {
    if (!_enteringInvitation || _ticketPromptOpen || !_foreground) return;
    final generation = _invitationGeneration;
    setState(() {
      _ticket.clear();
      _authError = '';
      _ticketPromptOpen = true;
    });
    try {
      final value = await _secureInput.invokeMethod<String>('enrollmentTicket');
      if (!mounted || generation != _invitationGeneration) return;
      setState(() {
        _ticketPromptOpen = false;
        if (!_foreground) {
          _clearInvitation();
        } else if (value != null) {
          if (EnrollmentInvitation.validTicket(value)) {
            _ticket.text = value;
          } else {
            _authError = 'Enter a valid single-use ticket.';
          }
        }
      });
    } catch (_) {
      if (!mounted || generation != _invitationGeneration) return;
      setState(() {
        _ticketPromptOpen = false;
        _authError = 'The Windows ticket field could not be opened. Try again.';
        if (!_foreground) _clearInvitation();
      });
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    model.removeListener(changed);
    inbox.dispose();
    final pendingCache = model.waitForDiscussionCache();
    model.dispose();
    _authAction++;
    _discardSavedDiscussions();
    final session = _native;
    if (session != null) {
      unawaited(
        pendingCache.whenComplete(session.dispose).catchError((Object _) {}),
      );
    }
    _clearInvitation();
    _enrollmentId.dispose();
    _ticket.dispose();
    setup.dispose();
    origin.dispose();
    draft.dispose();
    super.dispose();
  }

  void _sessionInvalidated() {
    _discardSavedDiscussions();
    _inspectedObjectiveId = null;
    _authNotice = '';
    _authError =
        _native?.cleanupWarning ??
        (_signing ? '' : 'Session ended. Sign in again.');
    model.clearConnection();
    _showAuthFeedback(_authAction);
  }

  void _showAuthFeedback(int action) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || action != _authAction) return;
      _observeSessionIdle(action);
      final feedback = _authFeedbackKey.currentContext;
      if (feedback != null) {
        unawaited(
          Scrollable.ensureVisible(
            feedback,
            alignment: 0.1,
          ).catchError((Object _) {}),
        );
      }
    });
  }

  void _observeSessionIdle(int action) {
    final session = _native;
    if (session == null || !session.busy || _observingIdleAction == action) {
      return;
    }
    _observingIdleAction = action;
    unawaited(
      session
          .waitForIdle()
          .then((_) {
            // Refresh current controls only; old results never change status/authority.
            if (mounted && identical(session, _native)) setState(() {});
          })
          .catchError((Object _) {})
          .whenComplete(() {
            if (_observingIdleAction == action) _observingIdleAction = null;
          }),
    );
  }

  NativeSession _nativeSession() => _native ??=
      (widget.sessionFactory?.call(_sessionInvalidated) ??
      NativeSession(
        nativeCredentialStore(),
        onInvalidated: _sessionInvalidated,
      ));

  void _discardSavedDiscussions() {
    _savedDiscussionsAction++;
    _openingSavedDiscussions = false;
    _savedDiscussions = null;
    _savedDiscussion = null;
  }

  Future<void> _openSavedDiscussions() async {
    if (!_foreground ||
        _openingSavedDiscussions ||
        _signing ||
        model.busy ||
        model.agencyApi != null ||
        _native?.busy == true ||
        _native?.signedIn == true) {
      return;
    }
    final action = ++_savedDiscussionsAction;
    bool current() =>
        mounted && _foreground && action == _savedDiscussionsAction;
    setState(() {
      _openingSavedDiscussions = true;
      _authError = '';
      _authNotice = '';
    });
    try {
      final entries = await _nativeSession().readSavedDiscussions();
      if (!current() || model.agencyApi != null) return;
      setState(() {
        if (entries.isEmpty) {
          _authNotice = 'No saved discussions are available on this device.';
        } else {
          _savedDiscussions = entries;
        }
      });
    } catch (_) {
      if (!current()) return;
      setState(
        () => _authError = 'Could not open saved discussions. Unlock this device and try again.',
      );
    } finally {
      if (current()) {
        setState(() => _openingSavedDiscussions = false);
        if (_savedDiscussions == null) _showAuthFeedback(_authAction);
      }
    }
  }

  Widget _savedDiscussionsView(List<OfflineDiscussion> entries) {
    final selected = _savedDiscussion;
    final date = MaterialLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Saved discussions'),
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          tooltip: selected == null
              ? 'Close saved discussions'
              : 'Back to discussions',
          onPressed: () => setState(() {
            if (selected == null) {
              _discardSavedDiscussions();
            } else {
              _savedDiscussion = null;
            }
          }),
        ),
      ),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Padding(
              padding: EdgeInsets.all(16),
              child: Text('Offline copy. Read only. Content may be stale.'),
            ),
            if (selected == null)
              Expanded(
                child: ListView.builder(
                  itemCount: entries.length,
                  itemBuilder: (context, index) {
                    final entry = entries[index];
                    return ListTile(
                      title: Text(entry.threadTitle),
                      subtitle: Text(
                        '${entry.roomName} · ${date.formatMediumDate(entry.capturedAt.toLocal())}',
                      ),
                      onTap: () => setState(() => _savedDiscussion = entry),
                    );
                  },
                ),
              )
            else ...[
              ListTile(
                title: Text(selected.threadTitle),
                subtitle: Text(
                  '${selected.roomName} · ${date.formatMediumDate(selected.capturedAt.toLocal())}',
                ),
              ),
              Expanded(
                child: ListView.builder(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  itemCount:
                      selected.messages.length +
                      (selected.draft.isEmpty ? 0 : 1),
                  itemBuilder: (context, index) {
                    if (index == selected.messages.length) {
                      return card(
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const Text('Saved draft'),
                            SelectableText(selected.draft),
                          ],
                        ),
                      );
                    }
                    final message = selected.messages[index];
                    return card(
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${message.origin} · ${message.kind} · ${message.status}',
                            style: Theme.of(context).textTheme.labelMedium,
                          ),
                          SelectableText(message.content),
                        ],
                      ),
                    );
                  },
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  void _submitInvitation() {
    if (!_enteringInvitation || _signing || _ticketPromptOpen) return;
    try {
      final invitation = EnrollmentInvitation(_enrollmentId.text, _ticket.text);
      unawaited(_signIn(invitation: invitation));
    } on AuthFailure {
      setState(() {
        _clearInvitation();
        _authError = 'Check the enrollment ID and single-use ticket.';
      });
      _showAuthFeedback(_authAction);
    }
  }

  Future<void> _signIn({
    bool resume = false,
    EnrollmentInvitation? invitation,
    AgencyPairing? ownerMfaPairing,
  }) async {
    if (_signing || model.busy || _native?.busy == true) return;
    if (ownerMfaPairing != null) {
      final session = _native;
      if (session == null ||
          !identical(
            ownerMfaPairing,
            session.signedIn ? session.pairing : _mfaPairing,
          )) {
        return;
      }
    }
    final action = ++_authAction;
    setState(() {
      _discardSavedDiscussions();
      _clearInvitation();
      _mfaPairing = ownerMfaPairing;
      _signing = true;
      _authError = '';
      _authNotice = '';
      _authStatus = ownerMfaPairing != null
          ? 'Verify owner MFA for this installation in your browser. If you close the browser, the request will expire.'
          : resume
          ? 'Restoring the protected agency session…'
          : invitation != null
          ? 'Enrolling this installation. Complete sign-in in your browser.'
          : 'Signing in with your browser… Complete the browser step, or cancel below.';
    });
    _showAuthFeedback(action);
    try {
      final pairing = resume
          ? null
          : ownerMfaPairing ?? AgencyPairing.parse(setup.text.trim());
      final session = _nativeSession();
      if (resume) {
        await session.restore();
      } else if (invitation != null) {
        await session.enroll(
          pairing!,
          enrollmentId: invitation.id,
          ticket: invitation.ticket,
        );
      } else {
        await session.login(pairing!);
      }
      if (!mounted || action != _authAction) return;
      setState(() => _authStatus = 'Loading authoritative agency data…');
      await model.connectSecure(
        session,
        cache: session.authenticatedDiscussionCache(),
      );
      if (!mounted || action != _authAction) return;
      setState(() {
        if (!session.signedIn) {
          _authError =
              'Session ended while loading agency data. Sign in again.';
        } else if (ownerMfaPairing != null) {
          _mfaPairing = null;
          _authNotice = 'Signed in again. Open Manage installations and select the installation again.';
        } else if (!model.connected) {
          _authNotice = 'Sign-in verified. Agency data is unavailable; use Refresh to retry loading it.';
        } else {
          _authNotice = 'Signed in to ${session.pairing.origin.host}.';
        }
      });
    } catch (error) {
      if (mounted && action == _authAction) {
        setState(
          () => _authError =
              error is AuthFailure && error.code == 'offline_cache_cleanup'
              ? error.message
              : ownerMfaPairing != null
              ? 'Owner verification did not finish. Retry owner MFA to sign in to this installation.'
              : invitation != null
              ? 'Enrollment could not be confirmed. Check your agency setup and use Sign in with browser to see whether this installation was enrolled.'
              : error is AuthFailure
              ? error.message
              : 'Sign-in unavailable. Check your setup and unlock your device.',
        );
      }
    } finally {
      if (mounted && action == _authAction) {
        setState(() => _signing = false);
        _showAuthFeedback(action);
      }
    }
  }

  Future<void> _signOut() async {
    final action = ++_authAction;
    setState(() {
      _discardSavedDiscussions();
      _clearInvitation();
      _inspectedObjectiveId = null;
      _mfaPairing = null;
      _signing = true;
      _authError = '';
      _authNotice = '';
      _authStatus =
          'Clearing this local session and checking agency revocation…';
    });
    _showAuthFeedback(action);
    try {
      final confirmed = await _native?.logout() ?? false;
      if (!mounted || action != _authAction) return;
      model.clearConnection();
      setState(
        () => _authNotice = confirmed
            ? 'Signed out locally. This installation is revoked on the agency.'
            : 'Signed out locally. Remote revocation is unconfirmed; use another owner device or your operator to revoke this installation.',
      );
    } catch (_) {
      if (!mounted || action != _authAction) return;
      model.clearConnection();
      setState(
        () => _authError = 'Session stopped. Protected storage could not be cleared; retry local sign-out.',
      );
    } finally {
      if (mounted && action == _authAction) {
        setState(() => _signing = false);
        _showAuthFeedback(action);
      }
    }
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
      AgencyNameButton(
        model: model,
        title: 'New workspace',
        icon: Icons.add,
        onCreate: model.createRoom,
      ),
      if (model.roomId.isNotEmpty) ...[
        const SizedBox(height: 16),
        picker('Discussion', model.threadId, model.list('threads'), (id) {
          unawaited(model.selectThread(id));
        }, 'title'),
        const SizedBox(height: 12),
        AgencyNameButton(
          model: model,
          title: 'New discussion',
          icon: Icons.forum_outlined,
          roomId: model.roomId,
          onCreate: model.createThread,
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
      if (model.threadId.isNotEmpty &&
          !model.connected &&
          (model.hasDiscussionReading || !model.refreshing))
        card(
          Text(
            model.hasDiscussionReading
                ? 'Showing the last view received from the agency.'
                : 'Reconnect to load this discussion.',
          ),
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
                decoration: InputDecoration(
                  labelText: 'Message draft',
                  helperText: _native?.signedIn == true
                      ? 'Verified discussions and unsent drafts can be saved on this device.'
                      : 'Drafts stay in app memory until sent.',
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
        AgencyNameButton(
          model: model,
          title: 'New persistent mock agent',
          icon: Icons.person_add_alt,
          roomId: model.roomId,
          onCreate: model.createAgent,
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
                  const SizedBox(height: 8),
                  AgencyAgentProfileButton(model: model, agent: agent),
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
                      if (run['threadId'] == model.threadId && model.connected)
                        OutlinedButton(
                          onPressed: _foreground
                              ? () => model.selectRun(run['id'] as String)
                              : null,
                          child: const Text('Actions and artifacts'),
                        ),
                    ],
                  ),
                    if (model.selectedRunId == run['id'] && model.connected)
                      AgencyRunReview(
                        key: ValueKey(run['id']),
                        model: model,
                        foreground: _foreground,
                      ),
                  ],
                ),
              ),
            ),
      if (model.roomId.isNotEmpty) ...[
        AgencySearchSection(
          key: ValueKey(('search', model.agencyApi, model.roomId)),
          model: model,
          onOpenDiscussion: _openActivityDiscussion,
          onInspectObjective: (id) => setState(() {
            _inspectedObjectiveId = id;
            _objectiveFocusRequest++;
          }),
        ),
        AgencyObjectivesSection(
          key: ValueKey(('objectives', model.agencyApi, model.roomId)),
          model: model,
          focusedObjectiveId: _inspectedObjectiveId,
          focusRequest: _objectiveFocusRequest,
          onOpenDiscussion: _openActivityDiscussion,
        ),
        AgencyProjectsSection(
          key: ValueKey(('projects', model.agencyApi, model.roomId)),
          model: model,
        ),
        AgencyMonitorsSection(
          key: ValueKey(('monitors', model.agencyApi, model.roomId)),
          model: model,
        ),
      ],
    ],
  );
  Widget connection() => card(
    Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text(
          'Private agency',
          style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
        ),
        const SizedBox(height: 8),
        const Text(
          'Use setup from your own server. Sign-in opens your system browser; provider keys stay on the agency.',
        ),
        const SizedBox(height: 12),
        if (_authError.isNotEmpty || _authNotice.isNotEmpty || _signing)
          Padding(
            key: _authFeedbackKey,
            padding: const EdgeInsets.only(bottom: 12),
            child: Semantics(
              liveRegion: true,
              child: Text(
                _signing
                    ? _authStatus
                    : _authError.isNotEmpty
                    ? _authError
                    : _authNotice,
                style: TextStyle(
                  color: _authError.isNotEmpty
                      ? Theme.of(context).colorScheme.error
                      : Theme.of(context).colorScheme.onSurface,
                ),
              ),
            ),
          ),
        if (_native?.signedIn != true && _mfaPairing == null)
          TextField(
            controller: setup,
            minLines: 2,
            maxLines: 4,
            enabled: !_signing && _native?.busy != true,
            decoration: const InputDecoration(
              labelText: 'Private agency setup',
            ),
          ),
        if (_native?.signedIn == true)
          Text('Signed in · ${_native!.pairing.origin.host}'),
        if (_enteringInvitation) ...[
          const SizedBox(height: 12),
          TextField(
            controller: _enrollmentId,
            autocorrect: false,
            enableSuggestions: false,
            enableIMEPersonalizedLearning: false,
            decoration: const InputDecoration(labelText: 'Enrollment ID'),
          ),
          const SizedBox(height: 12),
          if (defaultTargetPlatform == TargetPlatform.windows)
            OutlinedButton.icon(
              onPressed: _ticketPromptOpen ? null : _enterWindowsTicket,
              icon: const Icon(Icons.lock_outline),
              label: Text(
                _ticket.text.isEmpty
                    ? 'Enter single-use ticket'
                    : 'Replace single-use ticket',
              ),
            )
          else
            TextField(
              controller: _ticket,
              obscureText: true,
              autocorrect: false,
              enableSuggestions: false,
              enableIMEPersonalizedLearning: false,
              autofillHints: null,
              inputFormatters: [
                TextInputFormatter.withFunction((_, proposed) {
                  // Keep a 44-unit edit invalid at submission. Clear larger
                  // edits so a paste cannot submit a valid prefix or old value.
                  if (proposed.text.length <= 44) return proposed;
                  return const TextEditingValue(
                    selection: TextSelection.collapsed(offset: 0),
                  );
                }),
              ],
              decoration: const InputDecoration(labelText: 'Single-use ticket'),
            ),
        ],
        const SizedBox(height: 12),
        Wrap(
          spacing: 12,
          runSpacing: 8,
          children: [
            if (_enteringInvitation) ...[
              FilledButton(
                onPressed: _ticketPromptOpen ? null : _submitInvitation,
                child: const Text('Enroll with browser'),
              ),
              OutlinedButton(
                onPressed: () => setState(_clearInvitation),
                child: const Text('Cancel enrollment'),
              ),
            ],
            if (_mfaPairing case final pairing?
                when !_signing && _native?.signedIn != true) ...[
              FilledButton(
                onPressed: model.busy || _native?.busy == true
                    ? null
                    : () => _signIn(ownerMfaPairing: pairing),
                child: const Text('Retry owner MFA'),
              ),
              TextButton(
                onPressed: () => setState(() {
                  _mfaPairing = null;
                  _authError = '';
                }),
                child: const Text('Use other setup'),
              ),
            ],
            if (_native?.signedIn != true &&
                !_enteringInvitation &&
                _mfaPairing == null) ...[
              FilledButton(
                onPressed: _signing || model.busy || _native?.busy == true
                    ? null
                    : () => _signIn(),
                child: const Text('Sign in with browser'),
              ),
              OutlinedButton(
                onPressed: _signing || model.busy || _native?.busy == true
                    ? null
                    : () => _signIn(resume: true),
                child: const Text('Resume saved agency'),
              ),
              OutlinedButton(
                onPressed:
                    _openingSavedDiscussions ||
                        _signing ||
                        model.busy ||
                        model.agencyApi != null ||
                        _native?.busy == true
                    ? null
                    : _openSavedDiscussions,
                child: Text(
                  _openingSavedDiscussions
                      ? 'Opening saved discussions…'
                      : 'Open saved discussions',
                ),
              ),
              OutlinedButton(
                onPressed: _signing || model.busy || _native?.busy == true
                    ? null
                    : () => setState(() {
                        _authError = '';
                        _authNotice = '';
                        _enteringInvitation = true;
                      }),
                child: const Text('Use enrollment invitation'),
              ),
            ],
            if (_native != null && !(_signing && _mfaPairing != null))
              OutlinedButton(
                onPressed: () => _signOut(),
                child: Text(
                  _signing
                      ? 'Cancel sign-in / sign out'
                      : 'Sign out and clear local data',
                ),
              ),
          ],
        ),
        if (!_signing && _native?.signedIn == true) ...[
          const SizedBox(height: 12),
          DeviceManagement(
            key: ValueKey((_authAction, tab, _native!.authorizationContext)),
            authorization: _native!,
            onVerifyOwnerMfa: model.busy || _native!.busy
                ? null
                : () => _signIn(ownerMfaPairing: _native!.pairing),
          ),
        ],
        if (_native != null) ...[
          const SizedBox(height: 8),
          const Text(
            'Sign-out clears saved discussions and unsent drafts on this app. Server work continues.',
          ),
        ],
        const SizedBox(height: 12),
        const Text(
          'Development preview · native browser, storage and installation acceptance remain open. Actions remain limited to mock agents.',
        ),
        const Divider(height: 32),
        const Text(
          'LOCAL DEVELOPMENT · mock agents only',
          style: TextStyle(
            color: Color(0xffe0ba76),
            fontWeight: FontWeight.bold,
          ),
        ),
        const SizedBox(height: 8),
        const Text(
          'Use a loopback development server without signing in. Development drafts stay in memory.',
        ),
        const SizedBox(height: 16),
        TextField(
          controller: origin,
          enabled: !model.busy && !_signing && _native?.signedIn != true,
          keyboardType: TextInputType.url,
          decoration: const InputDecoration(labelText: 'Local agency origin'),
        ),
        const SizedBox(height: 12),
        Wrap(
          spacing: 12,
          runSpacing: 8,
          children: [
            FilledButton(
              onPressed:
                  model.busy ||
                      _signing ||
                      _openingSavedDiscussions ||
                      _native?.signedIn == true ||
                      _native?.busy == true
                  ? null
                  : () async {
                      if (_enteringInvitation || _mfaPairing != null) {
                        setState(() {
                          _clearInvitation();
                          _mfaPairing = null;
                        });
                      }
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
  Widget build(BuildContext context) {
    if (_savedDiscussions case final entries?) {
      return _savedDiscussionsView(entries);
    }
    return _agencyScaffold();
  }

  Widget _agencyScaffold() => Scaffold(
    appBar: AppBar(title: const Text('Polyloquy')),
    body: LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= 960;
        final content = Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Padding(
              padding: EdgeInsets.only(bottom: 12),
              child: Text(
                'Your AI R&D agency, always online.',
                textAlign: TextAlign.center,
              ),
            ),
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
            if (model.discussionCacheWarning case final warning?)
              card(Semantics(liveRegion: true, child: Text(warning))),
            switch (tab) {
              0 => conversation(),
              1 => agents(),
              2 => activity(),
              _ =>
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
      onDestinationSelected: (value) => setState(() {
        if (tab != value && _enteringInvitation) _clearInvitation();
        if (tab == 3 && value != tab) inbox.closeMailbox();
        tab = value;
      }),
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
        NavigationDestination(icon: Icon(Icons.inbox_outlined), label: 'Inbox'),
      ],
    ),
  );

  void _openInboxDiscussion(String id) {
    if (!_foreground ||
        tab != 3 ||
        !model.connected ||
        !model.list('threads').any((thread) => thread['id'] == id)) {
      return;
    }
    inbox.closeMailbox();
    setState(() => tab = 0);
    if (id != model.threadId) unawaited(model.selectThread(id));
  }

  void _openActivityDiscussion(String id) {
    if (!_foreground ||
        tab != 2 ||
        !model.connected ||
        !model.list('threads').any((thread) => thread['id'] == id)) {
      return;
    }
    setState(() => tab = 0);
    if (id != model.threadId) unawaited(model.selectThread(id));
  }
}
