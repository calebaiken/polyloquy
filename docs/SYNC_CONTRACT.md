# Shared agency state and synchronization

The server supplies scoped snapshots, replay and a live event stream. The shared Flutter client consumes those projections through the [native session](NATIVE_AUTH.md). See [alpha progress](ALPHA_PROGRESS.md) for the evidence boundaries of the local test environment.

## One authority

One VPS stores agency accounts, agents, teams, projects, threads/messages, tasks, runs/jobs, approvals, artifacts, memory and events. Devices hold projections and drafts. A device cannot create another authoritative conversation or agent memory because it is offline. Clients never schedule inference locally or receive provider keys.

Persistent cache keys include the verified pairing and discussion scope. Switching account or agency, restoring an incompatible epoch, revoking a device or logging out must stop old streams and invalidate or remove the relevant cache when the client detects the change. An offline device cannot observe revocation immediately. [Saved discussions](NATIVE_AUTH.md#saved-discussions) describe the encrypted retention limit.

### Discussion and mailbox recovery

The server retains the original run, participant versions and model snapshots. After a lost response, an explicit retry uses the same key, text, ordered participants, profile versions, mode and limits. An exact repeat returns the original execution even after a profile edit. A fresh submission requires the currently enabled mock profiles. A confirmed pre-admission profile conflict lets the owner review and submit the preserved draft again. Approval decisions are separate operations and are never queued by this mechanism.

Starting in 0.1.19, the native client stores a versioned retry record inside each affected [encrypted discussion](NATIVE_AUTH.md#saved-discussions). Format 1 binds the request key, original prompt, mode and ordered profile snapshots to the enclosing discussion and pairing. Reconstruct only the fixed mock run fields and limits defined by that version. Any future changes to the serialized admission contract must preserve the old mapping or reject unsupported retries. The offline reading view omits retry records. A fresh authorized scope read restores the explicit retry control. No navigation, foreground transition or startup issues a write to recover a run.

The authenticated native inbox saves drafts and unresolved passive deliveries with the [encrypted discussion](../clients/polyloquy/lib/inbox_local_state.dart). **Retry delivery** reuses the original request key, message and ordered recipients. A newer edit stays in the composer. Only a verified read of the matching room and thread exposes this action. The offline reader hides pending writes. Activation, approval and task control requests are excluded from this cache.

A new Flutter process reads a fresh snapshot and opens its live stream after that snapshot’s cursor. The discussion cache stores no cursor. The [Windows queue exercise](../scripts/linux-rehearsal/STACK.md#verify-the-shared-flutter-client-on-windows) keeps the previous cursor in its test controller for a second, independent replay check.

The first page of an updated [mailbox](AGENT_COMMUNICATION.md) follows the most recent deliveries. An older page retains its exclusive boundary on refresh. The client rejects a missing or mismatched order marker, cursor reversal, repeated cursor or inconsistent final cursor before enabling actions. Without the snapshot capability it uses the original ascending query.

## Snapshot and event protocol

### Version negotiation

Snapshot, live event and JSON replay requests accept the optional query parameter `protocolVersion=1`. An omitted parameter selects the original version 1 contract. Supply one canonical positive decimal version of up to nine ASCII digits. Malformed or repeated values receive HTTP 400. A well-formed unsupported version receives HTTP 406 before a response is projected or a stream is opened.

Snapshot and replay JSON include the numeric marker `protocolVersion: 1`. Live event responses include `X-Polyloquy-Sync-Version: 1`. Updated native and browser clients request version 1 when loading a snapshot and opening events. A snapshot without the marker follows the approved legacy version 1 path. An explicit mismatch stops the stream, leaves the last compatible reading and draft available, and reports the incompatibility. An explicit refresh can retry version 1. Native clients check the live response header before consuming frames. Serve snapshot and live routes under the same version policy. Browser EventSource cannot expose a rejection status, so it backs off and obtains a fresh snapshot after a terminal stream error.

### Applying snapshots and events

1. After any required authentication and binding validation, fetch an authorized snapshot with an event watermark. Current `/api/state` returns authoritative room/thread data and `eventCursor` through the single database owner. Snapshot construction and its watermark contain no asynchronous yield. Distributed workers will require an explicit transactional snapshot contract.
2. Subscribe to the existing room-scoped SSE stream after that cursor. Current streams send full accumulated message updates, not append-only text deltas. Upsert by entity ID and server revision; never concatenate replayed partial text.
3. Catch up through SSE replay or bounded JSON pages. Event IDs strictly increase globally and may contain gaps within a room. Timestamps are display metadata, not ordering authority. Clients must not require adjacent IDs.
4. Persist a cursor only after its corresponding state/cache update succeeds. Ignore already applied IDs, reject out-of-scope events and never advance from a malformed frame. Unknown future event types should trigger a scoped snapshot refresh rather than speculative state mutation.
5. A snapshot reset replaces the projection, avoiding duplicate messages/tasks. A cursor ahead of the restored server returns409 on JSON catch-up and requires fresh snapshot/binding validation. A future epoch change must force this even when numeric cursor ranges overlap. Retention gaps must eventually return an explicit reset requirement; current events have no pruning policy.

The server publishes each committed batch in cursor order. A task projection that commits a result during delivery queues its notifications behind the older events. Live frames carry the payload saved for their own cursor even when execution code updates the same object later in the transaction.

The server sends a heartbeat comment every 15 seconds. The native client closes a live response after 45 seconds without incoming bytes. The existing reconnect path marks the view disconnected and requests a fresh snapshot with backoff. Heartbeat comments and partial bytes renew the timer. Only complete, validated events advance the cursor.

The live endpoint rejects an effective cursor ahead of the current agency head with HTTP 422 before allocating a stream. `Last-Event-ID` takes precedence over the query cursor. Native clients use the ordinary lost-stream path to fetch a fresh snapshot. The browser retires a terminal EventSource, invalidates any snapshot read that began before that failure, and opens a replacement from a fresh snapshot cursor. Ordinary browser reconnects continue through the existing EventSource. [HTML EventSource processing model](https://html.spec.whatwg.org/multipage/server-sent-events.html#processing-model)

The shared client keeps recently read discussions and room navigation in memory for the current connection. Readings are marked stale during a disconnect or a scope change until a fresh snapshot arrives. If the selected scope is unavailable, the client discards the cached reading and returns to the directory. Browsing an offline discussion never submits its draft.

### Implemented local JSON catch-up

`GET /api/events/replay?roomId=...&after=0&limit=100`

```ts
interface ReplayPage {
  protocolVersion: 1;
  roomId: string;
  events: AuditEvent[];
  nextCursor: number;
  headCursor: number;
  hasMore: boolean;
}
```

`roomId` is required. `after` is a nonnegative safe integer. `limit` is 1–500 and defaults to 100. Unknown query fields are rejected. The server reads up to `limit + 1` room events and returns the longest safe prefix within the row limit and a 4 MiB UTF-8 JSON budget. The envelope and commas count toward the budget. A page can end before the row limit. `hasMore` indicates a remaining event. `nextCursor` is the last returned ID or the supplied cursor on an empty page. `headCursor` is the global high-water mark, which can include other rooms. Never advance past unapplied events.

Read the next page after `nextCursor` while `hasMore` is true. New writes may increase the head between pages; this is catch-up, not a permanently frozen historical export. A later SSE connection after the last applied cursor closes the read/subscribe gap. Repeating a read neither consumes delivery state nor changes the database. Missing room gives404; future cursor gives409; malformed query gives400. Existing local Host/Origin/cross-site checks apply unchanged. Room scoping here is the current local-owner boundary, not multi-user authorization.

If the very next event cannot fit, the server returns HTTP 413. Refresh the authoritative snapshot before reconnecting. A read never skips an oversized event or returns an empty page with `hasMore` set.

SSE catch-up reads at most 64 rows per turn. When a write fills the output buffer, delivery pauses until drain and then rereads SQLite after the accepted ID. This includes commits made during the pause. The stream closes after 15 seconds without drain. Secure streams retain the 1 MiB queued-output and frame limit, check delivery rights at each write, and close on revocation even while paused. The client can recover from the authoritative snapshot on disconnect.

Large multi-device load testing, retention policy and production capacity measurements remain open.

## Writes, conflicts and offline behavior

A pause, resume or cancel applies to the revision the user saw. The run snapshot and its inbox task expose the same opaque UUID, `controlRevision`. The updated Flutter and web clients send it as `expectedControlRevision` to either control endpoint. The agency compares it with the stored run inside the writer transaction before applying the action. A malformed value returns HTTP 400. A stale value returns HTTP 409. Refresh and review the current run before issuing another command. Clients do not retry controls automatically.

Each persisted state change gets a fresh revision. If another device resumes and pauses a run again, the earlier pause is distinguishable even when the two timestamps match. Accounting updates at the same state retain an existing revision. A run saved before this feature exposes its run ID until the first new save. This avoids rewriting earlier records during a read. The revision carries no authority. Existing authentication, scope, state and approval checks still apply.

Deploy the agency first, then update the clients. Older clients can still submit an action without a revision and updated clients can use an older agency that omits revisions. In either case the server cannot detect a stale action solely from a return to the same state. See the [two-device control rehearsal](../scripts/linux-rehearsal/STACK.md#race-two-windows-controls).

The shared client rechecks a command after waiting for authorization and again after opening the HTTP request, before writing the body. A return to the same discussion after a disconnect, suspension or navigation does not revive a pending write. A run control also checks the run's current state and mock participants. Inbox actions belong to the open mailbox and its current connection. Activation and task controls recheck the target agent and version. A new server event can still race an already transmitted action. The server remains responsible for final admission and state checks.

If no receipt was confirmed, the owner can deliberately retry a discussion submission using its original key. The paired client also persists a pending Inbox delivery before transmission, using the same serialized encrypted cache writes. On a verified return to the original discussion, an explicit retry uses the original delivery key, message kind, text, recipients and any forwarding source. A matching receipt clears that request while preserving any newer draft. Development mode keeps this state in memory. Opening the app or recovering connectivity sends neither command automatically. Creation and control operations have no automatic retry. Check authoritative state before repeating an operation whose result is uncertain.

- Persist a command's idempotency key before transmission. An uncertain/lost response retries the **same key and payload**. Current run creation supports this and rejects key reuse with a different payload. Other mutations need explicit idempotency support before a general offline outbox can ship.
- Agent edits already use `expectedVersion`; a409 preserves the draft and requires explicit reload/reconciliation. Device clocks cannot resolve conflicts by overwriting newer server state.
- Offline reading uses a clearly stale, bounded local projection. Drafts remain local until the user sends them. Cache access needs a deliberate platform security/retention policy; model keys, access tokens and refresh tokens must not appear in general snapshot/draft storage.
- Offline run intents, approvals, destructive commands and permission changes are **not automatically submitted on reconnect**. Refresh state and authorization first, then require current user intent. Approval decisions must still match the live exact-action digest and pending state. Device revocation must invalidate both API and stream access.
- An unreachable server preserves local reading/drafts and reports disconnected/stale state. Reconnect uses bounded exponential backoff with jitter, a manual retry, cancellation on scope/account changes and no inference retry merely because a client reconnects.
- Native mobile background suspension is expected. No always-open phone socket is required for server work. Notifications can prompt a foreground catch-up, but are not an authoritative state store or a substitute for the full mobile client.

## Production gates

Before remote use, verify the deployed synchronization negotiation, persistent agency/epoch identity, per-resource and stream authorization, device credential rotation and revocation, cache confidentiality and cleanup, idempotency for every queueable write, approval replay tests and secure attachment transfer. Multi-process scheduling requires leases, fencing, crash recovery and accounting exercises. Native acceptance requires Windows and iPhone tests against the same separate server, including both clients closed during execution.
