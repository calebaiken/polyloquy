# E0: Separate-runtime shared-state proof

This increment validates a narrow architectural boundary: server work and shared state must survive losing all clients. It uses the existing application and deterministic mocks. It does not provision hosting or claim an installed desktop/iPhone application.

## Reproduce

Requires the existing Node 24 toolchain and installed project dependencies:

```sh
npm run verify:agency
```

The runner executes the paginated replay regressions and an isolated child-process scenario. It uses temporary databases, workspace directories and per-client test caches, dynamic loopback ports and only task-owned processes. Cleanup verifies temporary paths and terminates only those fixture processes. No model API key or paid inference is needed.

## Observable scenario

1. Launch the actual Fastify/SQLite/scheduler application in its own process. This process is a local stand-in for a VPS; it is not an OS security sandbox or a separate physical machine.
2. Start two independent transport-client processes labelled desktop and mobile, connected to that same server. Create a room, thread and persistent mock agent; both clients read the same entity IDs and authoritative state.
3. Submit a delayed agent run with a persisted request key. Observe it active, then fully close both client processes.
4. Obtain the completion receipt from the server process through test IPC, without reconnecting a network client to drive/poll the run. Verify the server's scheduler completed the work independently.
5. Reconnect fresh desktop/mobile transport processes. Both recover the same discussion, completed run, agent provenance and result. Catch up from prior cursors through ordered room-scoped JSON replay.
6. Retry the original request key/payload and verify it refers to the same run without another prompt or inference. Exercise stale cached reading/draft preservation when the owned server is unavailable. Test caches are fixture behavior, not a production native cache implementation.
7. Separately seed more than 500 interleaved room events and verify complete pagination, increasing IDs with allowed gaps, room isolation, repeatable reads and malformed/future cursor handling.

The test emits a structured diagnostic with server/client process IDs and observed outcomes. Current results and source identity belong in [STATUS](STATUS.md) and the scoped review; raw execution logs remain local and ignored.

## Verified result

The current full run passed all 77 tests, retaining the 74-test A1 baseline. Its independent runtime completed with both original clients exited, zero HTTP connections and one invocation. Fresh clients recovered identical completed state; 17 missed events replayed across 6 pages. The persisted request retried idempotently, separate drafts survived client process recreation, and cached reading remained available as stale after server shutdown. Strict typecheck, frontend/backend builds and dependency audit passed. Raw process IDs and source hashes are local evidence, not native-device acceptance.

## What this establishes

The execution framework can run in a process independent of its clients, backed by one persistent SQLite authority. Two separate consumers converge on that authority. Lost-response run retries remain idempotent, and non-browser clients can use a bounded JSON catch-up API without a second message store or scheduler.

## What remains unverified

Actual Windows/iOS installed clients, native mobile UX, TLS, authentication, device pairing/revocation, secure persistent cache storage, a container/VM network boundary, Linux packaging, a separate physical machine, supervised production service operation and a real paid VPS. Native acceptance must repeat the user's desktop/iPhone scenario against the same separate secured server, including both apps closed during execution. The current React interface remains a local development/admin interface and design reference.
