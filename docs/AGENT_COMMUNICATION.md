# Durable agent communication: first alpha increment

This increment adds persistent inbox/outbox communication to the existing forum. It preserves the local-owner security boundary: current Host/Origin checks, server-held provider credentials, exact-action tool approvals and scheduler limits. It is not remote authentication. [E1's approved design](E1_APPROVAL.md) governs the next security increment.

## Behavior

An owner sends a note or work request to one through eight **typed agent mentions** in a room discussion. A mention is `{kind:'agent', agentId:'stable-agent-uuid'}`. Labels and `@name` text grant no dispatch authority. Agents sharing a model remain independent mailboxes and execution identities. Disabled agents remain reachable but cannot activate new work.

Delivery creates a durable communication and one delivery per addressee. Reading a mailbox neither consumes delivery nor schedules inference. Incoming and outgoing views use bounded pages of up to 100 communications. Cursor gaps are normal across addresses and rooms. By default cursors increase. When a snapshot advertises `newestMailboxFirst`, clients can request `order=newest` to read in descending order. In either direction start at zero, then pass the last `nextCursor` as the exclusive `after` boundary. On a new address, direction or order, restart at zero.

The owner explicitly activates a delivered **work request**, providing the current agent profile version. Notes and result deliveries cannot activate. Activation atomically records the task, delivery and existing engine run/jobs/prompt before any scheduler tick. Each delivery activates at most once; exact retries return the same task/run, and changed activation input returns409. Profile edits after activation do not change frozen execution snapshots.

The new activation path intentionally accepts only configured **mock providers** until a separately verified live-provider increment. Existing forum/provider capabilities remain available. Inbox runs force one concurrent invocation, one total invocation, no retries, one round and no delegation. Budget, context, timeout/output limits and tool approvals still apply. A communication lineage permits at most eight activated tasks and three reply/relay hops. New explicit human requests can start independent lineages; generated text never starts one.

Run updates project durable task state and link result message IDs. Completed work creates one passive result communication from the proven agent execution to the original human or agent sender. The complete response remains in the conversation; communication copies are capped at24,000 characters and retain the original source message ID. No result activates a reply or parses generated mentions. Owner-authorized forwarding uses an existing completed saved-agent response; the server resolves its original content, agent ID and execution provenance. Caller-supplied sender/origin fields are rejected. A task-derived forward cannot reset its lineage by changing its parent.

Task state/result projection is repairable from authoritative runs at startup in batches of100 and on task reads. This covers a crash after a completed run committed but before a notification projected its result. Repair is transactional/idempotent and never invokes a model. Consequently a task GET or mailbox read may repair derived task/result records and emit their notifications; delivery itself remains nonconsuming.

Pause, explicit resume and cancellation reuse the engine's existing controls. Interrupted work never automatically repeats an uncertain invocation after restart. Retrying activation returns that same interrupted task; explicit resume/cancel is a separate current owner command. Already authorized server work does not depend on connected clients.

## Local API

| Method/path | Contract |
|---|---|
| `POST /api/rooms/:roomId/communications` | Strict body: `requestKey`, `threadId`, `kind: note|work_request`, typed `mentions`, exactly one of `body` or `sourceMessageId`, optional `replyToCommunicationId`. Idempotent within room. |
| `GET /api/rooms/:roomId/communications` | Accepts optional `agentId` (absent means owner), `direction=inbox` or `outbox`, `order=newest`, nonnegative safe `after` and `limit` from 1 to 100. Returns communications, deliveries, linked tasks, `limit`, `nextCursor` and `hasMore`. Descending responses also echo `order`. |
| `POST /api/rooms/:roomId/deliveries/:id/read` | Empty strict body. Idempotently marks owner read state. |
| `POST /api/rooms/:roomId/deliveries/:id/activate` | `expectedAgentVersion`, optional existing limits object. Creates at most one task/run; forced bounds above prevail. |
| `GET /api/rooms/:roomId/tasks/:id` | Current scoped task, run/result links; repairs a missed derived projection. |
| `POST /api/rooms/:roomId/tasks/:id/control` | Strict `{action: pause|resume|cancel}`; existing engine transition rules. |

`communication.created`, `delivery.updated` and `task.updated` notifications share the existing durable room event/replay log. Migration3 adds communications, deliveries and tasks without replacing prior tables/data; indexed scope/run/recipient/root fields support bounded reads. Local IDs/cursors are not future multi-user authorization. E1 must bind all these routes and events to the approved owner/device/workspace authority.

## Admin UI and validation boundaries

The existing React interface gains an expandable **Agent communication** section in the conversation column: typed recipient controls, note/work-request delivery, owner-authorized forwarding, incoming/outgoing mailboxes, read markers, explicit activation, task controls and discussion navigation. It uses Observatory Dark with existing local typography/tokens. Its draft store is bounded to20 in-memory room/discussion entries; it survives navigation, not application termination. It contains no credentials, schedules nothing offline and is not the planned encrypted native offline cache.

Regression tests exercise actual Fastify/SQLite operations, malformed/foreign scopes and forged authority, disabled/stale profiles, mock-only activation, passive notes/results, lost-response retries/reopen, same-model agents, maximum depth/eight-task lineage, cancellation/interruption, notification loss, and transaction failure after staged engine writes. A StrictMode DOM test uses actual HTTP and verifies owner controls, passive delivery, single activation/result, read state and scoped drafts. This is component/integration evidence; browser captures, native devices, authentication, Linux operations and live billing remain separate gates.

Reproduce the focused suite with `node --max-old-space-size=128 --import tsx --test --test-concurrency=1 tests/communications.test.ts tests/communications-ui.test.ts`. Run the retained complete suite and builds before accepting a publication revision.

## Pause, restart and resume

The server commits each run control together with its job, message, approval and event changes. Cancellation signals reach active providers only after the write succeeds. Resuming schedules work only after commit. A failed write leaves the previous state and replay cursor intact.

If the process stops after cancellation but before the provider settles, recovery accounts for the outstanding attempt using its reserved estimate. This includes zero-cost attempts. A prior usage row is respected even on a legacy job without an attempt marker. The job and run stay cancelled. No provider call is made during that repair.

Run `node scripts/verify-cancel-restart.mjs` after `npm run build`, or invoke the script by absolute path from a verified extracted package with its production dependencies installed. A child process exits synchronously between cancellation commit and mock provider settlement. The test verifies the outstanding reservation directly in SQLite, then reopens twice and retries the original command each time. It expects four cancelled jobs, one invocation, one estimate, zero remaining reservation and an unchanged event cursor on the second restart. The temporary directory is retained for inspection.

Recovery selects incomplete work directly in SQLite. Run `node scripts/benchmark-recovery.mjs` after `npm run build` for a synthetic fixture with 2,500 settled runs, each with a cancelled job and a denied approval. It reports a warmup, five timed samples, their median and the number of prepared statements. It measures the in-memory recovery step only. Disk I/O, application startup and deployment are separate measurements.

Pausing prevents further dispatch. An invocation already in progress can finish while its run stays paused. If this completes the last job, resuming finalizes the run and delivers one result without invoking the model again. A repeated resume of the completed run returns HTTP 409. Retrying the original activation with unchanged input returns the same task and result. Cancellation emits one task transition. A budget block stops queued siblings, including candidates selected earlier in the same scheduler pass. Late provider failures still count toward usage and cannot schedule retries after the block.

Run `node scripts/verify-inbox-restart.mjs` from a trusted checkout after `npm run build`. For a verified extracted server package with production dependencies installed, run the same script by absolute path with the package root as the working directory. It starts three successive local-mode server processes on ephemeral loopback ports. It uses mock models, closes HTTP connections, observes SQLite settlement, and forcibly stops only the fixture processes. The script prints the temporary synthetic database directory and leaves it available for inspection. Check the exit code as well as the counts.

The separate two-installation test in `tests/authentication.test.ts` uses signed test tokens, loopback identity endpoints, the authenticated server, and distinct device grants. It compares replay and mailbox data, revokes one grant, reopens the server and checks that only the active grant can retrieve the original result. Installed application and real identity-provider sign-in remain separate tests.
