import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { z } from 'zod';
import type {
  ProjectBinding,
  ProjectEvidence,
  ProjectEvidenceKind,
  ProjectFileInspection,
  ProjectSyncResult,
  Room,
} from '../shared/types.js';
import { DomainError, Store } from './storage.js';

export interface ProjectDirectoryOptions {
  approvedRoots?: string[];
  allowedGitHubOwners?: string[];
  allowTestLoopbackGitHub?: boolean;
  maxEvidencePerBinding?: number;
}

const MAX_FILE_EXCERPT_BYTES = 16 * 1024;
const MAX_GITHUB_JSON_BYTES = 512 * 1024;
const MAX_EVIDENCE_PER_BINDING_DEFAULT = 200;
const RAW_TOKEN_PREFIX_RE = /^(GHP_|GITHUB_PAT_|GHU_|GHS_|GHO_|SK_)/;
const SAFE_ENV_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const GITHUB_REPO_RE = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/;
const SHA_RE = /^[0-9a-f]{40}$/;

const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g;

export function sanitizeUntrustedText(raw: string, maxChars: number): string {
  const cleaned = raw
    .replace(/\0/g, '')
    .replace(BIDI_CONTROL_RE, '')
    .replace(/\r\n?/g, '\n');
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(0, maxChars);
}

export function assertSafeRelativePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (
    !trimmed ||
    trimmed.length > 240 ||
    isAbsolute(trimmed) ||
    trimmed.includes(':') ||
    trimmed.includes('\0')
  ) {
    throw new DomainError(400, 'Use a bounded relative file path within the project');
  }
  const parts = trimmed.split(/[\\/]/);
  for (const part of parts) {
    if (
      !part ||
      part === '.' ||
      part === '..' ||
      /[. ]$/.test(part) ||
      /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(part)
    ) {
      throw new DomainError(400, 'Use a relative file path without traversal or device names');
    }
  }
  return parts.join('/');
}

export function assertSafeGitRef(rawRef: string): string {
  const ref = rawRef.trim();
  if (
    !/^[A-Za-z0-9._/-]{1,120}$/.test(ref) ||
    ref.startsWith('-') ||
    ref.startsWith('/') ||
    ref.endsWith('/') ||
    ref.endsWith('.lock') ||
    ref.includes('..') ||
    ref.includes('//') ||
    ref.includes('@{')
  ) {
    throw new DomainError(400, 'Invalid git reference name');
  }
  return ref;
}

export function assertSafeCredentialEnv(rawName: string): string {
  const name = rawName.trim();
  if (RAW_TOKEN_PREFIX_RE.test(name) || !SAFE_ENV_NAME_RE.test(name)) {
    throw new DomainError(
      400,
      'credentialEnv must name an uppercase environment variable, never a raw token',
    );
  }
  return name;
}

function scrubSecret(message: string, secret?: string): string {
  let out = message;
  if (secret && secret.length > 0) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{12,}|sk_[A-Za-z0-9_-]{8,})\b/gi, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}/gi, 'Bearer [REDACTED]');
}

function parseGitHubRepo(raw: string): { owner: string; repo: string; canonical: string } {
  const trimmed = raw.trim();
  const match = GITHUB_REPO_RE.exec(trimmed);
  if (!match) {
    throw new DomainError(400, 'GitHub target must use owner/repo format');
  }
  const owner = match[1]!;
  const repo = match[2]!;
  if (
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    owner.includes('..') ||
    repo.includes('..')
  ) {
    throw new DomainError(400, 'GitHub repository name cannot contain path traversal segments');
  }
  return { owner, repo, canonical: `${owner}/${repo}` };
}

function validateApiOrigin(rawOrigin: string | undefined, allowLoopback: boolean): string {
  const value = (rawOrigin ?? 'https://api.github.com').trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new DomainError(400, 'Invalid GitHub API origin');
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    /[?#]/.test(value) ||
    (parsed.pathname !== '' && parsed.pathname !== '/')
  ) {
    throw new DomainError(400, 'GitHub API origin must be a clean base origin');
  }
  const isLoopbackHttp =
    allowLoopback &&
    parsed.protocol === 'http:' &&
    parsed.hostname === '127.0.0.1' &&
    Boolean(parsed.port);
  if (parsed.protocol !== 'https:' && !isLoopbackHttp) {
    throw new DomainError(400, 'GitHub API origin must use HTTPS');
  }
  return parsed.origin;
}

const createBindingSchema = z.object({
  requestKey: z.string().min(8).max(100),
  kind: z.enum(['local_git', 'github']),
  target: z.string().trim().min(1).max(500),
  label: z.string().trim().min(1).max(120).optional(),
  apiOrigin: z.string().trim().max(300).optional(),
  credentialEnv: z.string().trim().max(80).optional(),
  allowedRefs: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
}).strict();

const updateBindingSchema = z.object({
  expectedVersion: z.number().int().min(1),
  label: z.string().trim().min(1).max(120).optional(),
  allowedRefs: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  state: z.enum(['active', 'disabled']).optional(),
}).strict();

const evidenceQuerySchema = z.object({
  kind: z.enum(['revision', 'issue', 'check_run', 'file_excerpt']).optional(),
  revision: z.string().trim().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

const syncInputSchema = z.object({
  ref: z.string().trim().min(1).max(120).optional(),
  issueLimit: z.coerce.number().int().min(1).max(25).default(10),
  paths: z.array(z.string().trim().min(1).max(240)).max(5).default([]),
}).strict();

const readFileInputSchema = z.object({
  path: z.string().trim().min(1).max(240),
  ref: z.string().trim().min(1).max(120).optional(),
  saveEvidence: z.boolean().default(false),
}).strict();

interface CandidateEvidence {
  kind: ProjectEvidenceKind;
  externalKey: string;
  title: string;
  summary: string;
  url?: string;
  revision?: string;
  ref?: string;
  path?: string;
  state?: string;
  metadata: Record<string, unknown>;
}

function hashEvidence(item: CandidateEvidence): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        kind: item.kind,
        title: item.title,
        summary: item.summary,
        url: item.url ?? null,
        revision: item.revision ?? null,
        ref: item.ref ?? null,
        path: item.path ?? null,
        state: item.state ?? null,
        metadata: item.metadata,
      }),
    )
    .digest('hex');
}

function safeGitEnv(): NodeJS.ProcessEnv {
  const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const env: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: nullDevice,
  };
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'COMSPEC']) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  return env;
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader !== null) {
    const parsedLength = Number(lengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes && maxBytes === MAX_GITHUB_JSON_BYTES) {
      throw new DomainError(502, 'Remote GitHub response exceeded bounded size limit');
    }
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return { bytes: buf.slice(0, maxBytes), truncated: true };
    }
    return { bytes: buf, truncated: false };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) chunks.push(value.slice(0, remaining));
        total = maxBytes;
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: merged, truncated };
}

/** Authorized read-only bindings to approved local git repos or GitHub repositories. Passive data only. */
export class ProjectDirectory {
  private readonly approvedRoots: string[];
  private readonly allowedGitHubOwners?: Set<string>;
  private readonly allowTestLoopbackGitHub: boolean;
  private readonly maxEvidencePerBinding: number;

  constructor(readonly store: Store, options: ProjectDirectoryOptions = {}) {
    this.approvedRoots = (options.approvedRoots ?? []).map(r => resolve(r));
    this.allowedGitHubOwners =
      options.allowedGitHubOwners && options.allowedGitHubOwners.length > 0
        ? new Set(options.allowedGitHubOwners.map(o => o.trim().toLowerCase()).filter(Boolean))
        : undefined;
    this.allowTestLoopbackGitHub = options.allowTestLoopbackGitHub ?? false;
    this.maxEvidencePerBinding = Math.max(10, options.maxEvidencePerBinding ?? MAX_EVIDENCE_PER_BINDING_DEFAULT);
  }

  private present(binding: ProjectBinding): ProjectBinding {
    return {
      ...binding,
      ...(binding.credentialEnv
        ? { credentialConfigured: Boolean(process.env[binding.credentialEnv]) }
        : {}),
    };
  }

  get(roomId: string, id: string): ProjectBinding {
    const binding = this.store.get<ProjectBinding>('project_bindings', id);
    if (!binding || binding.roomId !== roomId) {
      throw new DomainError(404, 'Project binding not in selected room');
    }
    return this.present(binding);
  }

  list(roomId: string): ProjectBinding[] {
    this.store.require<Room>('rooms', roomId);
    return this.store
      .list<ProjectBinding>('project_bindings', { roomId })
      .map(binding => this.present(binding));
  }

  listEvidence(roomId: string, bindingId: string, rawQuery: unknown = {}): ProjectEvidence[] {
    this.get(roomId, bindingId);
    const query = evidenceQuerySchema.parse(rawQuery);
    const rows = this.store
      .list<ProjectEvidence>('project_evidence', { roomId })
      .filter(item => {
        if (item.bindingId !== bindingId) return false;
        if (query.kind && item.kind !== query.kind) return false;
        if (query.revision && item.revision !== query.revision) return false;
        return true;
      });
    rows.sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id > b.id ? -1 : 1) : a.updatedAt > b.updatedAt ? -1 : 1));
    return rows.slice(0, query.limit);
  }

  create(roomId: string, raw: unknown): ProjectBinding {
    this.store.require<Room>('rooms', roomId);
    const input = createBindingSchema.parse(raw);
    const requestTableKey = `project:${roomId}:${input.requestKey}`;
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const prior = this.store.get<{ id: string; fingerprint: string; bindingId: string }>('requests', requestTableKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new DomainError(409, 'requestKey was already used for a different project binding');
      }
      return this.get(roomId, prior.bindingId);
    }

    const allowedRefs: string[] = [];
    for (const rawRef of input.allowedRefs ?? []) {
      const ref = assertSafeGitRef(rawRef);
      if (!allowedRefs.includes(ref)) allowedRefs.push(ref);
    }

    let canonicalTarget: string;
    let apiOrigin: string | undefined;
    let credentialEnv: string | undefined;
    let defaultLabel: string;

    if (input.kind === 'local_git') {
      if (input.apiOrigin !== undefined || input.credentialEnv !== undefined) {
        throw new DomainError(400, 'local_git bindings cannot specify apiOrigin or credentialEnv');
      }
      const realRepo = this.resolveApprovedLocalRepo(input.target);
      this.assertIsGitRepo(realRepo);
      canonicalTarget = realRepo;
      const segments = realRepo.split(/[\\/]/).filter(Boolean);
      defaultLabel = segments[segments.length - 1] ?? 'local-repo';
    } else {
      const parsed = parseGitHubRepo(input.target);
      this.assertGitHubOwnerAllowed(parsed.owner);
      canonicalTarget = parsed.canonical;
      apiOrigin = validateApiOrigin(input.apiOrigin, this.allowTestLoopbackGitHub);
      if (input.credentialEnv !== undefined && input.credentialEnv.length > 0) {
        credentialEnv = assertSafeCredentialEnv(input.credentialEnv);
      }
      defaultLabel = parsed.canonical;
    }

    const existing = this.store
      .list<ProjectBinding>('project_bindings', { roomId })
      .find(b => b.kind === input.kind && b.canonicalTarget === canonicalTarget);
    if (existing) {
      throw new DomainError(409, 'Project target is already bound to this room');
    }

    const timestamp = new Date().toISOString();
    const binding: ProjectBinding = {
      id: randomUUID(),
      roomId,
      kind: input.kind,
      label: sanitizeUntrustedText(input.label ?? defaultLabel, 120) || defaultLabel,
      canonicalTarget,
      ...(apiOrigin ? { apiOrigin } : {}),
      ...(credentialEnv ? { credentialEnv } : {}),
      allowedRefs,
      state: 'active',
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    try {
      this.store.tx(() => {
        this.store.put('project_bindings', binding);
        this.store.put('requests', { id: requestTableKey, roomId, fingerprint, bindingId: binding.id });
        this.store.event('project.created', this.present(binding), { roomId });
      });
    } catch (error) {
      if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
        throw new DomainError(409, 'Project target is already bound to this room');
      }
      throw error;
    }
    return this.present(binding);
  }

  update(roomId: string, id: string, raw: unknown): ProjectBinding {
    const { expectedVersion, ...patch } = updateBindingSchema.parse(raw);
    if (patch.label === undefined && patch.allowedRefs === undefined && patch.state === undefined) {
      throw new DomainError(400, 'Provide at least one project binding change');
    }
    let nextRefs: string[] | undefined;
    if (patch.allowedRefs !== undefined) {
      nextRefs = [];
      for (const rawRef of patch.allowedRefs) {
        const safe = assertSafeGitRef(rawRef);
        if (!nextRefs.includes(safe)) nextRefs.push(safe);
      }
    }

    return this.store.tx(() => {
      const stored = this.store.get<ProjectBinding>('project_bindings', id);
      if (!stored || stored.roomId !== roomId) {
        throw new DomainError(404, 'Project binding not in selected room');
      }
      if (stored.version !== expectedVersion) {
        throw new DomainError(409, 'Project binding changed elsewhere. Refresh and retry.');
      }
      const next: ProjectBinding = {
        ...stored,
        label: patch.label !== undefined ? sanitizeUntrustedText(patch.label, 120) : stored.label,
        allowedRefs: nextRefs ?? stored.allowedRefs,
        state: patch.state ?? stored.state,
        version: stored.version + 1,
        updatedAt: new Date().toISOString(),
      };
      this.store.put('project_bindings', next);
      const presented = this.present(next);
      this.store.event('project.updated', presented, { roomId });
      return presented;
    });
  }

  async sync(roomId: string, bindingId: string, raw: unknown = {}): Promise<ProjectSyncResult> {
    const binding = this.requireActiveBinding(roomId, bindingId);
    const input = syncInputSchema.parse(raw);
    const ref = this.resolveTargetRef(binding, input.ref);
    const safePaths: string[] = [];
    for (const p of input.paths) {
      const normalized = assertSafeRelativePath(p);
      if (!safePaths.includes(normalized)) safePaths.push(normalized);
    }

    let revision: string;
    let candidates: CandidateEvidence[];

    if (binding.kind === 'local_git') {
      const repoPath = this.resolveApprovedLocalRepo(binding.canonicalTarget);
      this.assertIsGitRepo(repoPath);
      const synced = this.syncLocalGit(repoPath, ref, safePaths);
      revision = synced.revision;
      candidates = synced.candidates;
    } else {
      const synced = await this.syncGitHub(binding, ref, input.issueLimit);
      revision = synced.revision;
      candidates = synced.candidates;
    }

    const now = new Date().toISOString();
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    const syncedItems: ProjectEvidence[] = [];

    const nextBinding = this.store.tx(() => {
      const current = this.store.get<ProjectBinding>('project_bindings', bindingId);
      if (!current || current.roomId !== roomId) {
        throw new DomainError(404, 'Project binding not in selected room');
      }
      if (current.state !== 'active') {
        throw new DomainError(409, 'Project binding is disabled');
      }

      const existingRows = this.store
        .list<ProjectEvidence>('project_evidence', { roomId })
        .filter(item => item.bindingId === bindingId);
      const byKey = new Map<string, ProjectEvidence>(
        existingRows.map(item => [item.externalKey, item]),
      );

      for (const candidate of candidates) {
        const contentHash = hashEvidence(candidate);
        const prior = byKey.get(candidate.externalKey);
        if (prior && prior.contentHash === contentHash) {
          unchanged++;
          syncedItems.push(prior);
          continue;
        }
        const record: ProjectEvidence = {
          id: prior?.id ?? randomUUID(),
          roomId,
          bindingId,
          kind: candidate.kind,
          externalKey: candidate.externalKey,
          title: candidate.title,
          summary: candidate.summary,
          ...(candidate.url ? { url: candidate.url } : {}),
          ...(candidate.revision ? { revision: candidate.revision } : {}),
          ...(candidate.ref ? { ref: candidate.ref } : {}),
          ...(candidate.path ? { path: candidate.path } : {}),
          ...(candidate.state ? { state: candidate.state } : {}),
          contentHash,
          untrustedData: true,
          metadata: candidate.metadata,
          createdAt: prior?.createdAt ?? now,
          updatedAt: now,
        };
        this.store.put('project_evidence', record);
        byKey.set(record.externalKey, record);
        syncedItems.push(record);
        if (prior) updated++;
        else created++;
      }

      // Enforce per-binding bounded storage, retaining newest updated rows and all rows touched in this sync.
      const touchedIds = new Set(syncedItems.map(item => item.id));
      const allForBinding = [...byKey.values()];
      if (allForBinding.length > this.maxEvidencePerBinding) {
        const removable = allForBinding
          .filter(item => !touchedIds.has(item.id))
          .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0));
        let excess = allForBinding.length - this.maxEvidencePerBinding;
        const delStmt = this.store.db.prepare('DELETE FROM project_evidence WHERE id=? AND room_id=?');
        for (const old of removable) {
          if (excess <= 0) break;
          delStmt.run(old.id, roomId);
          excess--;
        }
      }

      const previousRevision = current.lastRevision;
      const updatedBinding: ProjectBinding = {
        ...current,
        lastRevision: revision,
        lastRef: ref,
        lastSyncedAt: now,
        syncCursor: `${ref}@${revision}`,
        updatedAt: now,
      };
      this.store.put('project_bindings', updatedBinding);
      const presented = this.present(updatedBinding);
      if (created > 0 || updated > 0 || previousRevision !== revision) {
        this.store.event(
          'project.synced',
          {
            bindingId,
            kind: updatedBinding.kind,
            revision,
            ref,
            created,
            updated,
            unchanged,
          },
          { roomId },
        );
      }
      return presented;
    });

    return {
      binding: nextBinding,
      revision,
      ref,
      created,
      updated,
      unchanged,
      syncedAt: now,
      items: syncedItems,
    };
  }

  async readFile(roomId: string, bindingId: string, raw: unknown): Promise<ProjectFileInspection> {
    const binding = this.requireActiveBinding(roomId, bindingId);
    const input = readFileInputSchema.parse(raw);
    const safePath = assertSafeRelativePath(input.path);
    const ref = this.resolveTargetRef(binding, input.ref);

    let revision: string;
    let content: string;
    let byteLength: number;
    let truncated: boolean;

    if (binding.kind === 'local_git') {
      const repoPath = this.resolveApprovedLocalRepo(binding.canonicalTarget);
      this.assertIsGitRepo(repoPath);
      revision = this.runGit(repoPath, ['rev-parse', '--verify', `${ref}^{commit}`]).toString('utf8').trim();
      if (!SHA_RE.test(revision)) {
        throw new DomainError(404, 'Requested git revision was not found');
      }
      try {
        this.runGit(repoPath, ['cat-file', '-e', `${revision}:${safePath}`]);
      } catch {
        throw new DomainError(404, 'File not found at requested revision');
      }
      const rawBuffer = this.runGit(repoPath, ['show', `${revision}:${safePath}`]);
      const excerpt = this.decodeBoundedUtf8Excerpt(rawBuffer, safePath);
      content = excerpt.content;
      byteLength = excerpt.byteLength;
      truncated = excerpt.truncated;
    } else {
      const token = binding.credentialEnv ? process.env[binding.credentialEnv] : undefined;
      const { owner, repo } = parseGitHubRepo(binding.canonicalTarget);
      const apiOrigin = binding.apiOrigin ?? 'https://api.github.com';
      revision = await this.fetchGitHubCommitSha(apiOrigin, owner, repo, ref, token);
      const encodedPath = safePath.split('/').map(segment => encodeURIComponent(segment)).join('/');
      const url = `${apiOrigin}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(revision)}`;
      const response = await this.githubFetch(url, token, 'application/vnd.github.raw+json');
      if (response.status === 404) {
        throw new DomainError(404, 'File not found at requested revision');
      }
      if (!response.ok) {
        throw new DomainError(502, `GitHub file read failed (HTTP ${response.status})`);
      }
      const { bytes, truncated: readTruncated } = await readBoundedBytes(response, MAX_FILE_EXCERPT_BYTES);
      const excerpt = this.decodeBoundedUtf8Excerpt(bytes, safePath, readTruncated);
      content = excerpt.content;
      byteLength = excerpt.byteLength;
      truncated = excerpt.truncated;
    }

    let evidence: ProjectEvidence | undefined;
    if (input.saveEvidence) {
      const now = new Date().toISOString();
      const candidate: CandidateEvidence = {
        kind: 'file_excerpt',
        externalKey: `file:${revision}:${safePath}`,
        title: `File ${safePath}`,
        summary: sanitizeUntrustedText(content, 1000),
        revision,
        ref,
        path: safePath,
        state: truncated ? 'truncated' : 'complete',
        metadata: { byteLength, truncated },
      };
      const contentHash = hashEvidence(candidate);
      evidence = this.store.tx(() => {
        const current = this.requireActiveBinding(roomId, bindingId);
        const existing = this.store
          .list<ProjectEvidence>('project_evidence', { roomId })
          .find(item => item.bindingId === bindingId && item.externalKey === candidate.externalKey);
        const record: ProjectEvidence = {
          id: existing?.id ?? randomUUID(),
          roomId,
          bindingId: current.id,
          kind: 'file_excerpt',
          externalKey: candidate.externalKey,
          title: candidate.title,
          summary: candidate.summary,
          revision,
          ref,
          path: safePath,
          state: candidate.state,
          contentHash,
          untrustedData: true,
          metadata: candidate.metadata,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        if (!existing || existing.contentHash !== contentHash) {
          this.store.put('project_evidence', record);
          this.store.event(
            'project.synced',
            {
              bindingId,
              kind: current.kind,
              revision,
              ref,
              created: existing ? 0 : 1,
              updated: existing ? 1 : 0,
              unchanged: 0,
            },
            { roomId },
          );
        }
        return record;
      });
    }

    return {
      bindingId,
      path: safePath,
      revision,
      ref,
      content,
      byteLength,
      truncated,
      untrustedData: true,
      ...(evidence ? { evidence } : {}),
    };
  }

  private requireActiveBinding(roomId: string, bindingId: string): ProjectBinding {
    const binding = this.get(roomId, bindingId);
    if (binding.state !== 'active') {
      throw new DomainError(409, 'Project binding is disabled');
    }
    return binding;
  }

  private resolveTargetRef(binding: ProjectBinding, requestedRef?: string): string {
    if (requestedRef !== undefined) {
      const ref = assertSafeGitRef(requestedRef);
      if (binding.allowedRefs.length > 0 && !binding.allowedRefs.includes(ref)) {
        throw new DomainError(403, 'Requested ref is outside this binding allowlist');
      }
      return ref;
    }
    if (binding.allowedRefs.length > 0) {
      return binding.allowedRefs[0]!;
    }
    return 'HEAD';
  }

  private resolveApprovedLocalRepo(rawTarget: string): string {
    if (rawTarget.includes('\0')) {
      throw new DomainError(400, 'Invalid project path');
    }
    if (this.approvedRoots.length === 0) {
      throw new DomainError(403, 'Local project roots are not approved');
    }
    const resolvedInput = resolve(rawTarget);
    if (!existsSync(resolvedInput)) {
      throw new DomainError(403, 'Project path is missing or outside approved roots');
    }
    let realTarget: string;
    try {
      realTarget = realpathSync.native(resolvedInput);
    } catch {
      throw new DomainError(403, 'Project path is inaccessible or outside approved roots');
    }
    const inside = this.approvedRoots.some(root => {
      if (!existsSync(root)) return false;
      try {
        const realRoot = realpathSync.native(root);
        const rel = relative(realRoot, realTarget);
        return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
      } catch {
        return false;
      }
    });
    if (!inside) {
      throw new DomainError(403, 'Project path is outside approved roots');
    }
    try {
      if (!lstatSync(realTarget).isDirectory()) {
        throw new DomainError(400, 'Local project target must be a directory');
      }
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError(403, 'Project directory cannot be inspected');
    }
    return realTarget;
  }

  private assertGitHubOwnerAllowed(owner: string): void {
    if (this.allowedGitHubOwners && !this.allowedGitHubOwners.has(owner.toLowerCase())) {
      throw new DomainError(403, 'GitHub repository owner is outside approved owners');
    }
  }

  private assertIsGitRepo(realTarget: string): void {
    const out = this.runGit(realTarget, ['rev-parse', '--is-inside-work-tree']).toString('utf8').trim();
    if (out !== 'true') {
      throw new DomainError(400, 'Target directory is not a valid git repository');
    }
  }

  private runGit(realTarget: string, args: string[]): Buffer {
    try {
      return execFileSync(
        'git',
        [
          '-C',
          realTarget,
          '-c',
          'core.fsmonitor=false',
          '-c',
          'core.hooksPath=',
          '-c',
          'protocol.ext.allow=never',
          ...args,
        ],
        {
          shell: false,
          maxBuffer: 256 * 1024,
          timeout: 5000,
          env: safeGitEnv(),
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
    } catch {
      throw new DomainError(400, 'Read-only git inspection failed');
    }
  }

  private decodeBoundedUtf8Excerpt(
    raw: Uint8Array,
    safePath: string,
    alreadyTruncated = false,
  ): { content: string; byteLength: number; truncated: boolean } {
    if (raw.includes(0)) {
      throw new DomainError(400, `File ${safePath} appears to be binary and cannot be inspected as UTF-8 text`);
    }
    const sliced = raw.byteLength > MAX_FILE_EXCERPT_BYTES ? raw.subarray(0, MAX_FILE_EXCERPT_BYTES) : raw;
    const truncated = alreadyTruncated || raw.byteLength > MAX_FILE_EXCERPT_BYTES;
    const content = sanitizeUntrustedText(Buffer.from(sliced).toString('utf8'), MAX_FILE_EXCERPT_BYTES);
    return {
      content,
      byteLength: sliced.byteLength,
      truncated,
    };
  }

  private syncLocalGit(
    repoPath: string,
    ref: string,
    paths: readonly string[],
  ): { revision: string; candidates: CandidateEvidence[] } {
    const revision = this.runGit(repoPath, ['rev-parse', '--verify', `${ref}^{commit}`]).toString('utf8').trim();
    if (!SHA_RE.test(revision)) {
      throw new DomainError(404, 'Requested git revision was not found');
    }
    const metaRaw = this.runGit(repoPath, ['show', '-s', '--format=%cI%x00%s', revision]).toString('utf8');
    const [committedAtRaw = '', subjectRaw = ''] = metaRaw.split('\0');
    const subject = sanitizeUntrustedText(subjectRaw.trim(), 240);
    const committedAt = sanitizeUntrustedText(committedAtRaw.trim(), 64);
    const treeListRaw = this.runGit(repoPath, ['ls-tree', '-r', '--name-only', revision]).toString('utf8');
    const trackedFiles = treeListRaw.split(/\r?\n/).filter(Boolean);

    const candidates: CandidateEvidence[] = [
      {
        kind: 'revision',
        externalKey: `revision:${revision}`,
        title: subject ? `Commit ${revision.slice(0, 8)}: ${subject}` : `Commit ${revision.slice(0, 8)}`,
        summary: sanitizeUntrustedText(
          `${ref} @ ${revision} (${trackedFiles.length} tracked files)${subject ? ` — ${subject}` : ''}`,
          1000,
        ),
        revision,
        ref,
        state: 'resolved',
        metadata: {
          committedAt,
          subject,
          trackedFilesCount: trackedFiles.length,
        },
      },
    ];

    for (const safePath of paths) {
      const fileBuf = this.runGit(repoPath, ['show', `${revision}:${safePath}`]);
      const excerpt = this.decodeBoundedUtf8Excerpt(fileBuf, safePath);
      candidates.push({
        kind: 'file_excerpt',
        externalKey: `file:${revision}:${safePath}`,
        title: `File ${safePath}`,
        summary: sanitizeUntrustedText(excerpt.content, 1000),
        revision,
        ref,
        path: safePath,
        state: excerpt.truncated ? 'truncated' : 'complete',
        metadata: {
          byteLength: excerpt.byteLength,
          truncated: excerpt.truncated,
        },
      });
    }

    return { revision, candidates };
  }

  private async githubFetch(url: string, token: string | undefined, accept: string): Promise<Response> {
    try {
      return await fetch(url, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
          Accept: accept,
          'User-Agent': 'polyloquy-project-reader/1.0',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? scrubSecret(error.message, token) : 'Request error';
      throw new DomainError(502, `GitHub request failed: ${reason}`);
    }
  }

  private async githubJson<T>(url: string, token: string | undefined): Promise<T> {
    const response = await this.githubFetch(url, token, 'application/vnd.github+json');
    if (response.status === 404) {
      throw new DomainError(404, 'GitHub repository resource was not found');
    }
    if (response.status === 401 || response.status === 403) {
      throw new DomainError(403, `GitHub read access was denied (HTTP ${response.status})`);
    }
    if (!response.ok) {
      throw new DomainError(502, `GitHub API returned HTTP ${response.status}`);
    }
    const { bytes } = await readBoundedBytes(response, MAX_GITHUB_JSON_BYTES);
    try {
      return JSON.parse(Buffer.from(bytes).toString('utf8')) as T;
    } catch {
      throw new DomainError(502, 'Invalid JSON received from GitHub API');
    }
  }

  private async fetchGitHubCommitSha(
    apiOrigin: string,
    owner: string,
    repo: string,
    ref: string,
    token: string | undefined,
  ): Promise<string> {
    const url = `${apiOrigin}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`;
    const payload = await this.githubJson<{ sha?: unknown }>(url, token);
    if (typeof payload.sha !== 'string' || !SHA_RE.test(payload.sha)) {
      throw new DomainError(502, 'GitHub commit response did not return a valid 40-char SHA');
    }
    return payload.sha;
  }

  private async syncGitHub(
    binding: ProjectBinding,
    ref: string,
    issueLimit: number,
  ): Promise<{ revision: string; candidates: CandidateEvidence[] }> {
    const { owner, repo } = parseGitHubRepo(binding.canonicalTarget);
    this.assertGitHubOwnerAllowed(owner);
    const apiOrigin = validateApiOrigin(binding.apiOrigin, this.allowTestLoopbackGitHub);
    const token = binding.credentialEnv ? process.env[binding.credentialEnv] : undefined;

    const commitUrl = `${apiOrigin}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`;
    const commitPayload = await this.githubJson<{
      sha?: unknown;
      html_url?: unknown;
      commit?: { message?: unknown; committer?: { date?: unknown } };
    }>(commitUrl, token);

    if (typeof commitPayload.sha !== 'string' || !SHA_RE.test(commitPayload.sha)) {
      throw new DomainError(502, 'GitHub commit response did not return a valid 40-char SHA');
    }
    const revision = commitPayload.sha;
    const rawMsg = typeof commitPayload.commit?.message === 'string' ? commitPayload.commit.message : '';
    const subject = sanitizeUntrustedText(rawMsg.split(/\r?\n/)[0] ?? '', 240);
    const committedAt =
      typeof commitPayload.commit?.committer?.date === 'string'
        ? sanitizeUntrustedText(commitPayload.commit.committer.date, 64)
        : '';

    const candidates: CandidateEvidence[] = [
      {
        kind: 'revision',
        externalKey: `revision:${revision}`,
        title: subject ? `Commit ${revision.slice(0, 8)}: ${subject}` : `Commit ${revision.slice(0, 8)}`,
        summary: sanitizeUntrustedText(
          `${owner}/${repo} ${ref} @ ${revision}${subject ? ` — ${subject}` : ''}`,
          1000,
        ),
        ...(typeof commitPayload.html_url === 'string' ? { url: sanitizeUntrustedText(commitPayload.html_url, 500) } : {}),
        revision,
        ref,
        state: 'resolved',
        metadata: { committedAt, subject },
      },
    ];

    const issuesUrl = `${apiOrigin}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=all&per_page=${issueLimit}&sort=updated&direction=desc`;
    const issuesPayload = await this.githubJson<
      Array<{
        number?: unknown;
        title?: unknown;
        body?: unknown;
        state?: unknown;
        html_url?: unknown;
        updated_at?: unknown;
        pull_request?: unknown;
      }>
    >(issuesUrl, token);

    if (Array.isArray(issuesPayload)) {
      for (const issue of issuesPayload.slice(0, issueLimit)) {
        if (typeof issue.number !== 'number' || !Number.isInteger(issue.number)) continue;
        const issueTitle = sanitizeUntrustedText(typeof issue.title === 'string' ? issue.title : `Issue #${issue.number}`, 200);
        const issueBody = sanitizeUntrustedText(typeof issue.body === 'string' ? issue.body : '', 700);
        const issueState = typeof issue.state === 'string' ? sanitizeUntrustedText(issue.state, 40) : 'open';
        candidates.push({
          kind: 'issue',
          externalKey: `issue:${issue.number}`,
          title: `#${issue.number}: ${issueTitle}`,
          summary: issueBody || issueTitle,
          ...(typeof issue.html_url === 'string' ? { url: sanitizeUntrustedText(issue.html_url, 500) } : {}),
          revision,
          ref,
          state: issueState,
          metadata: {
            number: issue.number,
            isPullRequest: Boolean(issue.pull_request),
            updatedAt: typeof issue.updated_at === 'string' ? sanitizeUntrustedText(issue.updated_at, 64) : '',
          },
        });
      }
    }

    const checksUrl = `${apiOrigin}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(revision)}/check-runs?per_page=${issueLimit}`;
    const checksPayload = await this.githubJson<{
      check_runs?: Array<{
        id?: unknown;
        name?: unknown;
        status?: unknown;
        conclusion?: unknown;
        html_url?: unknown;
        output?: { summary?: unknown; title?: unknown };
      }>;
    }>(checksUrl, token);

    if (Array.isArray(checksPayload?.check_runs)) {
      for (const check of checksPayload.check_runs.slice(0, issueLimit)) {
        const name = sanitizeUntrustedText(typeof check.name === 'string' ? check.name : 'check', 160);
        const checkKey = typeof check.id === 'number' || typeof check.id === 'string' ? String(check.id) : name;
        const status = typeof check.status === 'string' ? sanitizeUntrustedText(check.status, 40) : 'unknown';
        const conclusion = typeof check.conclusion === 'string' ? sanitizeUntrustedText(check.conclusion, 40) : undefined;
        const stateLabel = conclusion ?? status;
        const outputSummary = sanitizeUntrustedText(
          typeof check.output?.summary === 'string'
            ? check.output.summary
            : typeof check.output?.title === 'string'
              ? check.output.title
              : `${name}: ${stateLabel}`,
          500,
        );
        candidates.push({
          kind: 'check_run',
          externalKey: `check:${revision}:${checkKey}`,
          title: `Check ${name}`,
          summary: outputSummary,
          ...(typeof check.html_url === 'string' ? { url: sanitizeUntrustedText(check.html_url, 500) } : {}),
          revision,
          ref,
          state: stateLabel,
          metadata: { status, ...(conclusion ? { conclusion } : {}) },
        });
      }
    }

    return { revision, candidates };
  }
}
