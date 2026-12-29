import 'dart:async';

import 'package:flutter/foundation.dart'
    show TargetPlatform, defaultTargetPlatform;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart'
    show
        Clipboard,
        ClipboardData,
        MethodChannel,
        PlatformException,
        TextInputFormatter,
        LogicalKeyboardKey;

import 'agent_inbox_view.dart';
import 'agency_activity_view.dart';
import 'agency_agent_profile.dart';
import 'agency_api.dart';
import 'agency_group_composer.dart';
import 'agency_inbox.dart';
import 'agency_model.dart';
import 'agency_name_button.dart';
import 'agency_pairing.dart';
import 'device_management.dart';
import 'discussion_order.dart';
import 'native_credential_store.dart';
import 'native_enrollment.dart';
import 'native_session.dart';
import 'offline_discussions.dart';
import 'agency_run_review.dart';
import 'observatory.dart';

part 'observatory_shell.dart';
part 'observatory_discussion.dart';
part 'observatory_home.dart';
part 'observatory_reader.dart';

void main() => runApp(const PolyloquyApp());

class PolyloquyApp extends StatelessWidget {
  final NativeSession Function(void Function())? sessionFactory;
  const PolyloquyApp({super.key, this.sessionFactory});
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Polyloquy',
    debugShowCheckedModeBanner: false,
    theme: observatoryTheme(),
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
  AgencyInbox get inbox => model.inbox;
  bool _foreground = true;
  final origin = TextEditingController(text: 'http://127.0.0.1:4317');
  final draft = TextEditingController();
  final _agentSearch = TextEditingController();
  String get _filter => _agentSearch.text;
  final setup = TextEditingController();
  final _windowsAddress = TextEditingController();
  final _windowsCode = TextEditingController();
  bool _enteringWindows = false;
  int _windowsAttempt = 0;
  String _windowsError = '';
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
  int tab = 4, segment = 0;
  bool inspector = true;
  double readingSize = 16;
  bool get _iphone => defaultTargetPlatform == TargetPlatform.iOS;
  List<DiscussionRow>? _timeline;
  bool _threaded = false;
  Json? _timelineSource;
  void _edit(VoidCallback change) => setState(change);
  void _go(int next) {
    if (tab == next) return;
    setState(() {
      if (_enteringWindows) _cancelWindows();
      if (_enteringInvitation) _clearInvitation();
      if (tab == 3) inbox.closeMailbox();
      tab = next;
      segment = 0;
    });
  }

  void _openThread(String id, {bool workspace = false}) {
    if (model.busy) return;
    _go(workspace ? 5 : 0);
    if (segment != 0) _edit(() => segment = 0);
    unawaited(model.selectThread(id));
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    model.addListener(changed);
  }

  void changed() {
    if (!mounted) return;
    if (model.roomId.isEmpty && _agentSearch.text.isNotEmpty) {
      _agentSearch.clear();
    }
    if (!identical(_timelineSource, model.snapshot)) {
      _timelineSource = null;
      _timeline = null;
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
        _windowsCode.clear();
        if (_enteringWindows && _signing) _cancelWindows();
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
    _windowsAttempt++;
    _windowsAddress.dispose();
    _windowsCode.dispose();
    _ticket.dispose();
    setup.dispose();
    origin.dispose();
    draft.dispose();
    _agentSearch.dispose();
    super.dispose();
  }

  void _sessionInvalidated() {
    tab = 4;
    _discardSavedDiscussions();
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
  Widget _submissionWarnings() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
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
          child: Text('Retry original request to ${model.pendingAgentLabel}'),
        ),
        const SizedBox(height: 12),
      ],
      if (model.pendingLimitReached)
        const Text(
          'Resolve an earlier submission before sending more requests.',
        ),
      if (model.connected && !model.supportsMockRuns)
        const Text(
          'Update the agency server to verify selected profiles before starting a run.',
        ),
    ],
  );
  Widget activity() => AgencyActivityView(
    key: ValueKey((model.agencyApi, model.roomId)),
    model: model,
    foreground: _foreground,
  );
  void _cancelWindows() {
    _windowsAttempt++;
    _enteringWindows = false;
    _signing = false;
    _windowsError = '';
    _windowsCode.clear();
  }

  Future<void> _pairWindows() async {
    if (!_iphone ||
        !_enteringWindows ||
        !_foreground ||
        _signing ||
        _native?.signedIn == true ||
        _native?.busy == true ||
        model.agencyApi != null ||
        model.busy ||
        _openingSavedDiscussions) {
      return;
    }
    final attempt = ++_windowsAttempt;
    final code = _windowsCode.text.trim();
    _windowsCode.clear();
    setState(() {
      _signing = true;
      _windowsError = '';
    });
    try {
      final paired = await AgencyApi.pairWindows(
        _windowsAddress.text.trim(),
        code,
      );
      if (!mounted ||
          attempt != _windowsAttempt ||
          !_foreground ||
          model.agencyApi != null) {
        try {
          await paired.disconnectWindows();
        } catch (_) {
        } finally {
          paired.close();
        }
        return;
      }
      await model.connectToWindows(paired);
      if (mounted && attempt == _windowsAttempt) {
        setState(_cancelWindows);
        if (model.connected) _go(4);
      }
    } on AgencyException catch (error) {
      if (mounted && attempt == _windowsAttempt) {
        setState(() => _windowsError = error.message);
      }
    } finally {
      if (mounted && attempt == _windowsAttempt) {
        setState(() => _signing = false);
      }
    }
  }

  Widget _windowsPanel() {
    final paired = model.agencyApi?.pairedWindows == true;
    return card(
      Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Row(
            children: [
              Icon(Icons.desktop_windows_rounded, color: InkTone.gold),
              SizedBox(width: 10),
              Expanded(child: Text('Windows agency', style: InkTone.heading)),
            ],
          ),
          const SizedBox(height: 12),
          if (paired) ...[
            Text(
              model.connected
                  ? 'Connected through Tailscale'
                  : 'Waiting for your PC',
            ),
            const SizedBox(height: 12),
            const Text(
              'Workspaces, discussions and mock agents are shared with Windows. Use the PC for inbox, profile edits, run controls and approvals.',
            ),
            const SizedBox(height: 12),
            const Text(
              'This connection stays in memory. Pair again if the app closes or the PC restarts.',
            ),
            const SizedBox(height: 12),
            OutlinedButton(
              onPressed: model.busy ? null : model.disconnectWindows,
              child: const Text('Disconnect Windows'),
            ),
          ] else ...[
            const Text(
              'Turn on Tailscale. Open Start Polyloquy with iPhone on your PC and choose New code.',
            ),
            const SizedBox(height: 16),
            TextField(
              controller: _windowsAddress,
              keyboardType: TextInputType.url,
              autocorrect: false,
              enableSuggestions: false,
              enabled: !_signing,
              decoration: const InputDecoration(
                labelText: 'Private HTTPS address',
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _windowsCode,
              keyboardType: TextInputType.number,
              obscureText: true,
              autofillHints: null,
              enableSuggestions: false,
              autocorrect: false,
              maxLength: 8,
              enabled: !_signing,
              decoration: const InputDecoration(labelText: 'Eight-digit code'),
              onSubmitted: (_) => _pairWindows(),
            ),
            if (_windowsError.isNotEmpty)
              Semantics(
                liveRegion: true,
                child: Text(
                  _windowsError,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              ),
            const SizedBox(height: 10),
            FilledButton(
              onPressed: _signing ? null : _pairWindows,
              child: Text(_signing ? 'Pairing…' : 'Pair this iPhone'),
            ),
            OutlinedButton(
              onPressed: () => setState(_cancelWindows),
              child: const Text('Cancel pairing'),
            ),
            const SizedBox(height: 12),
            const Text(
              'Only mock agents can run through this connection.',
              style: InkTone.detail,
            ),
          ],
        ],
      ),
    );
  }

  Widget connection() => card(
    Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Row(
          children: [
            Icon(Icons.lock_outline_rounded, color: InkTone.gold),
            SizedBox(width: 10),
            Expanded(child: Text('Private agency', style: InkTone.heading)),
          ],
        ),
        if (_iphone &&
            !_enteringInvitation &&
            _mfaPairing == null &&
            _native?.signedIn != true &&
            model.agencyApi == null) ...[
          const SizedBox(height: 12),
          OutlinedButton.icon(
            icon: const Icon(Icons.desktop_windows_rounded),
            label: const Text('Pair with Windows'),
            onPressed:
                _signing ||
                    model.busy ||
                    _native?.busy == true ||
                    _openingSavedDiscussions
                ? null
                : () => setState(() {
                    _enteringWindows = true;
                    _authError = '';
                    _authNotice = '';
                  }),
          ),
        ],
        const SizedBox(height: 8),
        if (_native?.signedIn != true && _mfaPairing == null)
          Text(
            _iphone
                ? 'For a hosted agency, paste the iPhone setup and sign in with your browser.'
                : 'Paste your server setup below. Sign in securely in your browser.',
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
            autocorrect: false,
            enableSuggestions: false,
            enableIMEPersonalizedLearning: false,
            smartDashesType: SmartDashesType.disabled,
            smartQuotesType: SmartQuotesType.disabled,
            minLines: 2,
            maxLines: 4,
            enabled: !_signing && _native?.busy != true,
            decoration: const InputDecoration(
              labelText: 'Private agency setup',
            ),
          ),
        if (_native?.signedIn == true) ...[
          Text('Signed in · ${_native!.pairing.origin.host}'),
          if (!model.connected && !_signing)
            OutlinedButton.icon(
              onPressed: model.refreshing ? null : model.refresh,
              icon: const Icon(Icons.refresh),
              label: const Text('Retry agency connection'),
            ),
        ],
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
        _ConnectionActions(
          vertical: _iphone,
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
          'This alpha supports mock agents only.',
          style: InkTone.detail,
        ),
      ],
    ),
  );
  Widget localConnection() => card(
    Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Row(
          children: [
            Icon(Icons.terminal_rounded, color: InkTone.gold),
            SizedBox(width: 10),
            Expanded(child: Text('Local development', style: InkTone.heading)),
          ],
        ),
        const SizedBox(height: 8),
        const Text(
          'Connect to a local server with mock agents. Drafts stay in memory.',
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
                        if (mounted && model.connected && tab == 7) _go(4);
                      } catch (error) {
                        if (mounted) setState(() => model.error = '$error');
                      }
                    },
              child: const Text('Connect'),
            ),
            if (model.agencyApi != null)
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
                : model.agencyApi == null
                ? 'Disconnected'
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

  Widget _agencyScaffold() => _layout();

  void _openInboxDiscussion(String id) {
    if (!_foreground ||
        tab != 3 ||
        !model.connected ||
        !model.list('threads').any((thread) => thread['id'] == id)) {
      return;
    }
    _go(0);
    if (id != model.threadId) unawaited(model.selectThread(id));
  }
}
