/goal Build and verify the complete technical foundation of my local-first, multi-provider AI harness and collaborative chat forum, following `Multi-Model-Forum-Harness-Spec-v0.1.md`. Continue autonomously through architecture, backend implementation, model integrations, orchestration, persistence, testing, and a functional frontend scaffold. The completion condition is a working, verified application ready for collaborative visual customization. STOP before undertaking substantial frontend styling, branding, or aesthetic design decisions; that phase requires my direct participation.

# PROJECT OBJECTIVE

Build a robust, extensible application where I can communicate simultaneously with multiple AI models, choose which models participate and how many instances are active, and enable models to communicate, collaborate, debate, and delegate tasks to one another.

The platform must combine:

1. A persistent forum-style conversation interface.
2. Hierarchical multi-agent orchestration.
3. Provider-agnostic model integration.
4. Model-to-model communication and task delegation.
5. Intelligent cost-aware routing.
6. Project-specific context and memory.
7. Durable execution, verification, and safety controls.

This is intended to become the central AI orchestration platform for my research, programming, automation, and other projects.

# 1. INITIAL INVESTIGATION

Begin by inspecting the repository and reading the implementation specification in full.

Read all applicable AGENTS.md files and existing project instructions.

Determine whether the repository contains existing implementation work or is a new project.

Preserve existing user-owned code and configuration.

Create a development roadmap with independently verifiable milestones. Maintain a persistent implementation log identifying completed work, outstanding tasks, observed test results, and important architectural decisions.

Use the specification as the authoritative product contract.

Where the specification leaves a minor implementation detail unresolved, make a technically defensible decision and document the rationale.

Do not repeatedly ask for routine implementation choices.

# 2. ARCHITECTURAL FOUNDATION

Implement the proposed TypeScript-based architecture, adapting specific libraries only when justified by compatibility, performance, or maintainability.

Preferred components:

- TypeScript with strict type checking.
- React and Vite for the frontend.
- Fastify for backend APIs.
- SQLite with WAL mode and migrations for persistence.
- Server-Sent Events for real-time streaming.
- Zod for runtime validation.
- Modular provider adapters.
- A durable scheduler and job queue.
- A centralized tool and permission broker.
- Automated testing and observability.

Build an actual modular application, not a collection of disconnected prototypes.

Maintain clear separation between:

- User interface
- Forum and conversation domain
- Orchestration engine
- Provider integrations
- Model registry
- Context and memory
- Tool execution
- Security and approvals
- Storage and event streaming
- Usage accounting

The application must remain practical for a Windows 11 laptop with approximately 8 GB RAM. Use remote model inference where configured; do not require local frontier-model inference.

# 3. MULTI-MODEL INTEGRATION

Create a provider-neutral adapter system supporting:

- OpenAI models, including configurable Astra, Sol, Terra, and Luna variants.
- Anthropic Claude models.
- Google Gemini models.
- Deterministic mock providers for development and testing.
- Future providers through a documented adapter contract.

Do not hardcode assumed model availability or pricing.

Users must be able to configure models using their provider's supported authentication mechanisms.

Implement model capability detection and configuration for supported reasoning controls, context limits, streaming, tools, multimodal inputs, and usage reporting.

No provider credentials should be exposed to the frontend, committed to Git, or included in logs.

If valid API credentials are unavailable, complete integrations against mocked provider contracts and report live verification as pending. Never fabricate successful live-provider tests.

# 4. MULTI-AGENT ORCHESTRATION

Implement a deterministic orchestration engine supporting:

**Panel mode:** Selected models respond independently to the same prompt.

**Roundtable mode:** Models receive previous contributions and discuss a topic through bounded conversation rounds.

**Debate mode:** Models assume opposing or reviewing roles, examine arguments, and provide evidence-based conclusions.

**Delegation mode:** A designated lead model assigns bounded subtasks to other configured models, receives their results, and synthesizes the outcome.

**Manual mode:** I control which models respond and when.

Support structured agent-to-agent messages, task requests, task results, replies, and references.

Implement configurable participant counts, maximum concurrent invocations, discussion rounds, delegation depth, execution limits, and cancellation.

Models must not trigger unlimited conversations merely by mentioning each other.

All agent-to-agent exchanges must be attributable and inspectable.

# 5. INTELLIGENT MODEL ROUTING

Implement the foundation for hierarchical, cost-aware routing.

Support assigning:

- Routine extraction and repetitive work to economical models.
- Moderate tasks to balanced models.
- Complex software engineering to capable coding models.
- Deep scientific reasoning to stronger models.
- Independent verification to separately selected reviewers.

Routing should account for task requirements, supported model capabilities, cost, latency, risk, and verification needs.

Manual model selection must override automatic routing preferences without bypassing security rules.

Allow routing preferences to evolve without rewriting the orchestration engine.

# 6. PERSISTENCE AND RECOVERY

Implement persistent rooms, threads, participants, messages, runs, jobs, artifacts, and usage records.

Required capabilities:

- Conversation history survives restart.
- Threads remain organized within rooms.
- Messages preserve their originating model and reply relationships.
- Work in progress has explicit execution states.
- Interrupted operations are recoverable or truthfully marked interrupted.
- Event streams support reconnection and replay.
- Users can inspect completed and failed tasks.
- Project context remains isolated between workspaces.

Avoid storing unnecessary duplicate conversation history inside every model invocation.

Use immutable context snapshots when executing model tasks.

# 7. SECURITY, RELIABILITY, AND COST

Implement:

- Explicit filesystem and tool permission boundaries.
- Human approvals for consequential external actions.
- Per-run budget limits and usage estimates.
- Model invocation and concurrency limits.
- Cancellation and timeout handling.
- Provider error classification.
- Bounded retry and escalation policies.
- Duplicate-request protection.
- Detection of repetitive, nonproductive agent loops.
- Structured audit events.

Pay special attention to preventing the repeated-status failure mode where an agent continually reports that work is incomplete without making progress.

A blocked agent must identify the blocker, record the relevant evidence, and stop attempting the same ineffective action.

Never bypass protected actions, permission denials, or unavailable credentials.

# 8. FUNCTIONAL FRONTEND — FOUNDATION ONLY

Build a minimal but genuinely functional interface exposing the backend capabilities.

The interface must support:

- Creating and selecting rooms.
- Creating and browsing threads.
- Sending messages.
- Selecting participating models.
- Choosing conversation modes.
- Viewing multiple model responses simultaneously.
- Streaming responses as they arrive.
- Reading threaded model-to-model discussions.
- Viewing active jobs and task statuses.
- Pausing or cancelling runs.
- Viewing basic spending and usage information.
- Responding to approval requests.
- Opening relevant task results and artifacts.

Use basic accessible styling sufficient to make the application usable and testable.

Ensure that components are responsive and structured for later customization.

**DO NOT independently finalize the product's appearance.**

Do not invest substantial work in custom visual identity, animation systems, decorative effects, elaborate dashboards, or bespoke component styling.

I will personally participate in the frontend design process.

Preserve the frontend as an adaptable functional scaffold.

# 9. TESTING AND QUALITY REQUIREMENTS

Work in independently verifiable implementation milestones.

For each milestone:

1. Implement the necessary functionality.
2. Add meaningful tests.
3. Run type checking and available static analysis.
4. Execute relevant unit and integration tests.
5. Test the actual application behavior.
6. Repair discovered defects.
7. Record verified results and outstanding limitations.
8. Continue to the next milestone when the current one meets its acceptance criteria.

Use deterministic mock providers to test orchestration without spending API credits.

Verify at minimum:

- Multiple selected models can respond to one prompt.
- Unselected models are not invoked.
- Models can exchange bounded messages.
- Delegation requests reach the intended worker.
- Message origin cannot be spoofed by model text.
- Context remains isolated between rooms.
- Cancellation stops future scheduled work.
- Budget controls prevent further scheduling when exhausted.
- Restart recovery preserves durable state.
- Provider failures produce useful error states.
- Streaming and reconnect behavior preserve message integrity.
- Repetitive agent conversations terminate safely.

Do not consider a component complete merely because the code compiles.

# 10. AUTONOMOUS DEVELOPMENT POLICY

Continue pursuing this Goal across eligible turns until its defined completion conditions are satisfied or a legitimate blocker requires intervention.

Prioritize real implementation and measured verification.

Use existing repository tooling, tests, and development conventions where appropriate.

You may use specialized coding workflows or subagents when available and beneficial, provided their scopes are bounded and their changes are coordinated.

Maintain concise progress reports describing concrete implementation outcomes.

Do not waste turns repeating identical status messages.

Do not endlessly plan without implementing.

Do not replace working features with superficial mockups.

Do not introduce unnecessary frameworks or infrastructure complexity.

Do not push, deploy, publish, or perform destructive operations without appropriate authorization.

Do not claim commits, GitHub synchronization, test results, or feature completion without verification.

When an issue occurs, investigate it, attempt reasonable safe recovery, and continue when appropriate.

If blocked by permissions, missing credentials, unavailable external services, or a decision requiring my authority, stop that affected operation and explain what input is necessary.

# 11. FINAL FOUNDATION ACCEPTANCE CRITERIA

The foundation Goal is complete only when:

1. The application starts locally through documented commands.
2. A functional frontend communicates with the actual backend.
3. Database persistence and recovery are operational.
4. Model selection and participant configuration work.
5. The provider adapter architecture is implemented and tested.
6. At least the panel, roundtable, and structured delegation workflows execute correctly through mock providers.
7. Live integrations are tested where valid credentials and access exist, with unverified integrations clearly identified.
8. The application supports actual streaming, cancellation, and run status reporting.
9. Core security and budget controls are enforced.
10. Relevant automated tests pass, and any remaining limitations are documented.
11. The frontend is ready for interactive design and customization.

# 12. MANDATORY HUMAN DESIGN HANDOFF

Once the technical foundation satisfies the above conditions, STOP.

Do not begin significant visual customization.

Provide a report titled:

**FRONTEND DESIGN HANDOFF — AWAITING CALEB**

Include:

- What has been implemented and verified.
- What remains incomplete.
- Test results and outstanding limitations.
- Instructions for launching the local application.
- The current frontend structure and customizable components.
- Screenshots or a preview if supported.
- Recommended visual-design decisions for our next collaborative session.

At this point, the foundation Goal should be considered complete if the acceptance criteria have been met.

Do not automatically create a new frontend design Goal.

Wait for me to review the interface, discuss the intended aesthetic, and direct further design iterations.

The ultimate product will be a highly customized multi-model research and development command center, but **the visual identity and frontend customization phase belongs to our collaboration, not autonomous implementation**.

Begin the repository investigation and implementation process now.