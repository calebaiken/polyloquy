export type ProviderId = 'mock' | 'openai' | 'anthropic' | 'gemini';
export interface ImageInput { mimeType:'image/png'|'image/jpeg'|'image/webp'; data:string }
export type Mode = 'panel' | 'roundtable' | 'debate' | 'delegation' | 'manual';
export type RunState = 'queued' | 'running' | 'paused' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'blocked';
export type JobState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'waiting_approval';
export interface Capabilities {
  contextTokens: number; maxOutputTokens: number; streaming: boolean; tools: boolean;
  images: boolean; reasoning: string[]; usage: boolean;
}
export interface ModelConfig {
  id: string; label: string; provider: ProviderId; model: string; enabled: boolean;
  tier: 'economical' | 'balanced' | 'coding' | 'reasoning' | 'reviewer';
  capabilities: Capabilities;
  pricing: { inputPerMillion: number; outputPerMillion: number } | null;
  latencyMs: number; quality: number; credentialEnv?: string;
}
export interface Agent {
  id: string; roomId: string; modelId: string; label: string; role: string;
  responsibilities: string; context: string; reasoning?: string; enabled: boolean; version: number;
  permissions: { tools: 'human_approval' }; createdAt: string; updatedAt: string;
}
export interface Participant {
  id: string; modelId: string; label: string; role: string; reasoning?: string;
  agentId?: string; agentVersion?: number; agentContext?: string; agentResponsibilities?: string;
}
export interface Room { id: string; name: string; context: string; createdAt: string }
export interface Thread { id: string; roomId: string; title: string; createdAt: string }
export interface AgentCommunication {
  id: string; roomId: string; threadId: string; body: string;
  kind: 'note' | 'work_request' | 'result';
  sender: { kind: 'human' } | { kind: 'agent'; agentId: string; messageId: string };
  recipientAgentIds: string[]; recipientHuman: boolean;
  rootId: string; depth: number; parentId?: string; taskId?: string;
  sourceMessageId?: string; createdAt: string;
}
export interface AgentDelivery {
  id: string; roomId: string; threadId: string; communicationId: string;
  agentId?: string; status: 'delivered' | 'read'; readAt?: string; readBy?: 'owner' | 'activation'; createdAt: string;
  taskId?: string;
}
export interface AgentTask {
  id: string; roomId: string; threadId: string; communicationId: string;
  deliveryId: string; agentId: string; runId: string; state: RunState;
  resultMessageIds: string[]; responseCommunicationId?: string;
  activationFingerprint: string;
  createdAt: string; updatedAt: string;
}
export interface Message {
  id: string; roomId: string; threadId: string; runId?: string; jobId?: string;
  origin: 'user' | 'agent' | 'system'; participantId?: string; modelId?: string;
  agentId?: string; agentVersion?: number;
  kind: 'message' | 'task_request' | 'task_result' | 'synthesis' | 'error';
  content: string; replyTo?: string; references: string[];
  status: 'streaming' | 'complete' | 'interrupted' | 'error'; createdAt: string;
  images?: ImageInput[];
}
export interface RunLimits {
  maxConcurrent: number; maxInvocations: number; rounds: number; maxDepth: number;
  maxOutputTokens: number; timeoutMs: number; maxRetries: number; budgetUsd: number;
}
export interface Run {
  id: string; roomId: string; threadId: string; promptMessageId: string;
  mode: Mode; participants: Participant[]; models: ModelConfig[]; limits: RunLimits; state: RunState;
  spentUsd: number; reservedUsd: number; invocations: number; blocker?: string;
  createdAt: string; updatedAt: string; requestKey: string;
  reviewerParticipantId?: string;
}
export interface Job {
  id: string; runId: string; participantId: string; state: JobState;
  phase: 'response' | 'plan' | 'worker' | 'synthesis' | 'verdict'; round: number;
  depth: number; instruction: string; dependsOn: string[]; replyTo?: string;
  attempts: number; availableAt: number; snapshotId?: string; messageId?: string;
  error?: string; reservedUsd: number; toolRounds: number;
  continuation?: ProviderMessage[]; pendingApprovalIds?: string[];
  pendingToolCalls?: Array<{approvalId:string;toolCallId:string}>;
  ancestorParticipantIds?: string[]; completionJobId?: string; accountedAttempt?: number;
}
export interface ContextSnapshot {
  id: string; roomId: string; threadId: string; messageIds: string[];
  projectContext: string; instruction: string; createdAt: string;
}
export interface UsageRecord {
  id: string; runId: string; jobId: string; modelId: string;
  inputTokens: number; outputTokens: number; costUsd: number; estimated: boolean; createdAt: string;
}
export interface AuditEvent { id: number; roomId?: string; runId?: string; type: string; data: unknown; createdAt: string }
export const SYNC_PROTOCOL_VERSION = 1 as const;
/** Transport-neutral catch-up page. Event IDs are ordered cursors and may contain gaps. */
export interface ReplayPage {
  protocolVersion: typeof SYNC_PROTOCOL_VERSION; roomId: string; events: AuditEvent[];
  nextCursor: number; headCursor: number; hasMore: boolean;
}
export interface Artifact { id: string; roomId: string; runId: string; name: string; content: string; createdAt: string }
export interface Approval {
  id: string; roomId: string; runId: string; jobId?: string;
  tool: string; args: Record<string, unknown>; digest: string;
  state: 'pending' | 'approved' | 'denied' | 'executed'; createdAt: string; result?: string;
}
export interface ToolCall { id: string; name: string; arguments: Record<string, unknown> }
export interface ToolDefinition { name: string; description: string; parameters: Record<string, unknown> }
export interface ProviderMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; toolCallId?: string; toolCalls?: ToolCall[]; native?: {provider:ProviderId;blocks:unknown[]}; images?:ImageInput[] }
export interface ProviderRequest {
  model: ModelConfig; messages: ProviderMessage[]; maxOutputTokens: number;
  reasoning?: string; tools: ToolDefinition[]; signal: AbortSignal;
  onDelta: (delta: string) => void;
  metadata: { phase: Job['phase']; participantId: string; workerIds: string[]; instruction: string; depth?:number; maxDepth?:number };
}
export interface ProviderResult { text: string; toolCalls: ToolCall[]; usage?: { inputTokens: number; outputTokens: number }; native?: {provider:ProviderId;blocks:unknown[]} }
export interface ProviderAdapter {
  id: ProviderId;
  invoke(request: ProviderRequest): Promise<ProviderResult>;
  discover?(signal: AbortSignal, credentialEnv?: string): Promise<Array<{ id: string; label: string }>>;
}

export type ObjectiveStatus = 'open' | 'in_progress' | 'blocked' | 'completed' | 'cancelled';
export type EvidenceLinkKind = 'message' | 'run' | 'artifact' | 'task' | 'communication' | 'project_evidence' | 'monitor_proposal';
export interface ObjectiveEvidenceLink {
  kind: EvidenceLinkKind;
  id: string;
  label?: string;
  addedAt: string;
}
export interface Objective {
  id: string;
  roomId: string;
  threadId?: string;
  title: string;
  description: string;
  status: ObjectiveStatus;
  blocker?: string;
  ownerAgentId?: string;
  version: number;
  links: ObjectiveEvidenceLink[];
  createdAt: string;
  updatedAt: string;
}
export interface ObjectiveEvidenceSummary {
  kind: EvidenceLinkKind;
  id: string;
  label?: string;
  addedAt: string;
  threadId?: string;
  runId?: string;
  state?: string;
  title?: string;
  snippet?: string;
  missing: boolean;
}
export interface ObjectiveDetail {
  objective: Objective;
  evidence: ObjectiveEvidenceSummary[];
}
export interface ObjectivePage {
  roomId: string;
  items: Objective[];
  nextCursor: number;
  hasMore: boolean;
  limit: number;
}
export type SearchScope = 'all' | 'messages' | 'threads' | 'artifacts' | 'communications' | 'objectives' | 'project_evidence' | 'monitor_proposals';
export type SearchHitKind = 'message' | 'thread' | 'artifact' | 'communication' | 'objective' | 'project_evidence' | 'monitor_proposal';
export interface SearchHit {
  kind: SearchHitKind;
  id: string;
  roomId: string;
  threadId?: string;
  runId?: string;
  agentId?: string;
  title: string;
  snippet: string;
  status?: string;
  createdAt: string;
  cursor: string;
}
export interface SearchPage {
  roomId: string;
  query: string;
  scope: SearchScope;
  hits: SearchHit[];
  nextCursor?: string;
  hasMore: boolean;
  limit: number;
}

export type ProjectBindingKind = 'local_git' | 'github';
export type ProjectBindingState = 'active' | 'disabled';
export interface ProjectBinding {
  id: string;
  roomId: string;
  kind: ProjectBindingKind;
  label: string;
  canonicalTarget: string;
  apiOrigin?: string;
  credentialEnv?: string;
  credentialConfigured?: boolean;
  allowedRefs: string[];
  state: ProjectBindingState;
  version: number;
  lastRevision?: string;
  lastRef?: string;
  lastSyncedAt?: string;
  syncCursor?: string;
  createdAt: string;
  updatedAt: string;
}
export type ProjectEvidenceKind = 'revision' | 'issue' | 'check_run' | 'file_excerpt';
export interface ProjectEvidence {
  id: string;
  roomId: string;
  bindingId: string;
  kind: ProjectEvidenceKind;
  externalKey: string;
  title: string;
  summary: string;
  url?: string;
  revision?: string;
  ref?: string;
  path?: string;
  state?: string;
  contentHash: string;
  untrustedData: true;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}
export interface ProjectSyncResult {
  binding: ProjectBinding;
  revision: string;
  ref: string;
  created: number;
  updated: number;
  unchanged: number;
  syncedAt: string;
  items: ProjectEvidence[];
}
export interface ProjectFileInspection {
  bindingId: string;
  path: string;
  revision: string;
  ref: string;
  content: string;
  byteLength: number;
  truncated: boolean;
  untrustedData: true;
  evidence?: ProjectEvidence;
}

export type MonitorState = 'active' | 'paused' | 'disabled';
export type MonitorProposalState = 'proposed' | 'dismissed' | 'delivered';
export type MonitorOutcome = 'quiet' | 'proposed' | 'cooldown' | 'rate_limited' | 'budget_limited' | 'error';
export interface ProjectMonitor {
  id: string;
  roomId: string;
  bindingId: string;
  threadId: string;
  targetAgentId: string;
  label: string;
  ref?: string;
  intervalSeconds: number;
  cooldownSeconds: number;
  timezone: string;
  maxProposalsPerDay: number;
  maxBudgetUsdPerDay: number;
  approvalPolicy: 'human_approval';
  state: MonitorState;
  version: number;
  lastCheckedAt?: string;
  nextCheckAt?: string;
  lastProposalAt?: string;
  lastRevision?: string;
  lastCursor?: string;
  lastDigest?: string;
  lastOutcome?: MonitorOutcome;
  lastError?: string;
  consecutiveQuietChecks: number;
  createdAt: string;
  updatedAt: string;
}
export interface MonitorProposal {
  id: string;
  roomId: string;
  monitorId: string;
  bindingId: string;
  threadId: string;
  targetAgentId: string;
  dedupeKey: string;
  reason: 'initial_snapshot' | 'revision_changed' | 'evidence_updated';
  title: string;
  summary: string;
  revision: string;
  ref: string;
  evidenceIds: string[];
  state: MonitorProposalState;
  communicationId?: string;
  version: number;
  untrustedData: true;
  createdAt: string;
  updatedAt: string;
}
export interface MonitorCheckResult {
  monitor: ProjectMonitor;
  outcome: MonitorOutcome;
  catchUpBounded: boolean;
  proposal?: MonitorProposal;
}
