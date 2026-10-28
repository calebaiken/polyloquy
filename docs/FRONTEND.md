# Functional frontend scaffold

The user directed a Crimson Archive first design pass after the accepted foundation handoff and chose a balanced workspace with conversation first and compact run details. The current interface uses Observatory Dark, local EB Garamond/Inter/JetBrains Mono assets, accessible controls and a responsive conversation/activity layout. See [current design evidence](design/README.md). The original foundation screenshots and source manifest are historical and remain separate.

## Component structure
- `web/App.tsx`: selection state, mutation feedback, thread-scoped activity, discoverable approvals and application composition. Mobile navigation traps focus, sets background inert and restores focus after closing. Automatic thread selection verifies room ownership before selecting a candidate.
- `web/useForum.ts`: authoritative API snapshots, room-scoped SSE, reconnect refresh, coalesced updates and cancellation of stale requests when selection changes.
- `web/api.ts`: same-origin JSON transport and browser-facing entity types. No credentials are read or stored by the frontend.
- `web/Sidebar.tsx`: room/thread navigation and creation disclosures, within the desktop248px navigation area or compact modal drawer.
- `web/RoomContext.tsx`: project context for future immutable snapshots.
- `web/AgentsPanel.tsx`: reusable room-scoped profiles, explicit stale-draft recovery, enable/disable and focused execution history. Agent context and responsibilities stay bounded; profile tools inherit exact human approval. The composer submits saved agent references for server-owned resolution and keeps ad-hoc instances available. History requests abort on scope/selection changes and reject late prior responses.
- `web/Composer.tsx`: explicit participant instances or automatic task routing, roles, reasoning controls, five conversation modes and server-enforced execution/budget limits. Automatic selection sends task/risk/capability requirements to the server, which chooses the primary model and a separate reviewer when required. Manual selection overrides routing preferences. Delegation requires a manually selected lead and workers. Manual conversation mode invokes selected instances once.
- `web/Conversation.tsx`: simultaneously visible model responses, plain text content, server-provided provenance, reply links, references and persisted user-image thumbnails. Its scroll region follows new content while the reader stays near the end; long responses can expand on request.
- `web/RunInspector.tsx`: jobs, nested task lineage/depth, pause/resume/cancel, blockers, usage/reservations, exact-action approvals and artifact contents. Terminal runs expose denied pending actions with a reason and no stale approval controls. Job tables use a labelled keyboard-focusable scroll region on small screens.
- `web/ToolsPanel.tsx`: requests an approval for a room-confined file or artifact action.
- `web/ModelRegistry.tsx`: editable model metadata, capabilities, pricing and credential environment-variable names. Remote model IDs can be discovered when the server has access. No assumed real model availability or pricing is encoded.
- `web/RoutingPanel.tsx`: persistent cost/latency/quality weights and route previews without invoking models. The composer can submit an automatically routed run or use explicit instances.
- `web/design.css`: current theme tokens, local font faces, layout, controls/states, focus and responsive rules. The former `web/style.css` is retained as the foundation baseline and is no longer imported.
- `web/Icons.tsx`: local inline SVG icons and semantic status badges with a symbol and plain-language label.

## Behavior and accessibility
The browser renders provider content as text and never injects model HTML. Form controls have labels, navigation has current-state markers, keyboard focus is visible, and a skip link reaches the main content. Run controls and approvals remain server-authorized operations. Streaming uses durable accumulated message snapshots; reconnecting never concatenates duplicated deltas. Switching rooms closes the old stream and aborts pending snapshot reads. The interface reports backend errors and connection state and provides a manual refresh control.

The composer accepts up to two local PNG, JPEG or WebP images of at most 512 KiB each. Type/count/size validation occurs before FileReader encoding. Encoded attachments participate in request deduplication and clear after successful submission. Manual selection requires image capability for every participant; automatic selection requests image-capable models and the server enforces that requirement. Default mock models do not declare image support. This transport and display support does not establish live-provider image verification.

## Verification boundary
Source implementation alone is not browser acceptance. Current integrated checks, rendered desktop/mobile captures, keyboard/contrast/state evidence and independent seven-dimension design review are stored under docs/design. Live provider quality remains unverified without credentials. FontFaceSet confirms all three base families; Inter600 remains unconfirmed in the available probe, separately from successful delivery/hash checks for all five font files.
