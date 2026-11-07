import { z } from 'zod';
import { CleanupFault, type DeviceRetirementAdapter, type IdentityClient, type RetirementTarget } from './device-cleanup.js';

export interface KeycloakDeviceAdminOptions {
  issuer: string; clientId: string; secret: string;
  /** Explicit operational choice. Default refuses deletion, even after client disable. */
  allowPermanentRetirement?: boolean;
  /** Only injected by isolated fixture code; never read from the runtime environment. */
  testLoopback?: boolean;
}

/** Fixed-realm client-resource operations. No user/session/realm/list/configuration API. */
export class KeycloakDeviceAdmin implements DeviceRetirementAdapter {
  readonly issuer: string;
  readonly #adminBase: string;
  readonly #clientId: string;
  readonly #secret: string;
  readonly #allowRetirement: boolean;
  constructor(options: KeycloakDeviceAdminOptions) {
    let url:URL;try{url=new URL(options.issuer);}catch{throw Error('A fixed canonical dedicated Keycloak realm is required');}
    const path = url.pathname.match(/^((?:\/[a-zA-Z0-9_-]+)*)\/realms\/([a-zA-Z0-9][a-zA-Z0-9_.-]{0,79})$/);
    if (url.href !== options.issuer || url.username || url.password || url.search || url.hash || !path || path[2]!.toLowerCase() === 'master') throw Error('A fixed canonical dedicated Keycloak realm is required');
    if (url.protocol !== 'https:' && !(options.testLoopback && url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port)) throw Error('Keycloak administration requires trusted HTTPS');
    if (!/^polyloquy-retirement-[a-zA-Z0-9_-]{16,80}$/.test(options.clientId) || !/^[\x21-\x7e]{24,1024}$/.test(options.secret)) throw Error('A separate server-only retirement principal is required');
    this.issuer = options.issuer; this.#adminBase = `${url.origin}${path[1]}/admin/realms/${encodeURIComponent(path[2]!)}`;
    this.#clientId = options.clientId; this.#secret = options.secret; this.#allowRetirement = options.allowPermanentRetirement === true;
  }
  private clientUrl(target: RetirementTarget) {
    if (target.issuer !== this.issuer || !z.uuid().safeParse(target.idpClientId).success || !/^polyloquy-device-[a-zA-Z0-9_-]{16,80}$/.test(target.clientId)) throw new CleanupFault('target_mismatch', true);
    return `${this.#adminBase}/clients/${encodeURIComponent(target.idpClientId)}`;
  }
  private async request(url: string, init: RequestInit, accepted: readonly number[], signal: AbortSignal): Promise<{ status: number; value?: unknown }> {
    try {
      const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
      if (!accepted.includes(response.status)) {
        void response.body?.cancel().catch(() => {});
        throw new CleanupFault([401, 403].includes(response.status) ? 'permission_denied' : 'upstream_unavailable');
      }
      if ([204, 404].includes(response.status)) { void response.body?.cancel().catch(() => {}); return { status: response.status }; }
      const reader = response.body?.getReader(); if (!reader) throw new CleanupFault('invalid_response');
      let size = 0; const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          const part = await reader.read(); if (part.done) break; size += part.value.byteLength;
          if (size > 32768) throw new CleanupFault('invalid_response'); chunks.push(part.value);
        }
      } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
      try { return { status: response.status, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) as unknown }; }
      catch { throw new CleanupFault('invalid_response'); }
    } catch (error) {
      if (error instanceof CleanupFault) throw error;
      throw new CleanupFault(signal.aborted ? 'timeout' : 'upstream_unavailable');
    }
  }
  private async authorization(signal: AbortSignal): Promise<string> {
    const response = await this.request(`${this.issuer}/protocol/openid-connect/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${encodeURIComponent(this.#clientId)}:${encodeURIComponent(this.#secret)}`).toString('base64')}` },
      body: new URLSearchParams({ grant_type: 'client_credentials' }),
    }, [200], signal);
    const value = response.value as Record<string, unknown> | undefined;
    if (!value || value.token_type !== 'Bearer' || typeof value.access_token !== 'string' || !/^[a-zA-Z0-9_.-]{1,16384}$/.test(value.access_token) ||
      typeof value.expires_in !== 'number' || value.expires_in <= 0 || value.expires_in > 300 || value.refresh_token !== undefined || value.id_token !== undefined ||
      typeof value.scope!=='string'||!value.scope.split(' ').includes('kc-admin-api')||value.scope.split(' ').includes('polyloquy:owner')) throw new CleanupFault('invalid_response');
    return `Bearer ${value.access_token}`;
  }
  async read(target: RetirementTarget, signal: AbortSignal): Promise<IdentityClient | undefined> {
    const url = this.clientUrl(target), authorization = await this.authorization(signal);
    const response = await this.request(url, { headers: { authorization } }, [200, 404], signal);
    if (response.status === 404) return undefined;
    const value = response.value as Record<string, unknown> | undefined;
    if (!value || value.id !== target.idpClientId || value.clientId !== target.clientId || typeof value.enabled !== 'boolean') throw new CleanupFault('target_mismatch', true);
    return { id: value.id as string, clientId: value.clientId as string, enabled: value.enabled };
  }
  async disable(target: RetirementTarget, signal: AbortSignal): Promise<void> {
    const url = this.clientUrl(target), current = await this.read(target, signal); if (!current || !current.enabled) return;
    const authorization = await this.authorization(signal);
    await this.request(url, { method: 'PUT', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) }, [204, 404], signal);
  }
  async retire(target: RetirementTarget, signal: AbortSignal): Promise<void> {
    if (!this.#allowRetirement) throw new CleanupFault('retirement_not_authorized', true);
    const url = this.clientUrl(target), current = await this.read(target, signal); if (!current) return;
    if (current.enabled) throw new CleanupFault('target_mismatch', true);
    const authorization = await this.authorization(signal);
    await this.request(url, { method: 'DELETE', headers: { authorization } }, [204, 404], signal);
  }
}
