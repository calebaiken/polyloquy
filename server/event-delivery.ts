import type { ServerResponse } from 'node:http';
import { SYNC_PROTOCOL_VERSION, type AuditEvent, type ReplayPage } from '../shared/types.js';
import type { AgencySecurity, Principal } from './security.js';
import { DomainError, type Store } from './storage.js';

const pageBytes = 4 * 1024 * 1024;
const secureQueueBytes = 1024 * 1024;
const turnRows = 64;

export function replayPage(store: Store, roomId: string, after: number, limit: number): ReplayPage {
  const headCursor = store.cursor();
  if (after > headCursor) throw new DomainError(409, 'Event cursor is ahead of this server. Refresh the authoritative snapshot.');
  // The head has at least as many digits as any next cursor. "false" also
  // bounds "true", so the empty envelope covers either final response.
  const page: ReplayPage = {
    protocolVersion: SYNC_PROTOCOL_VERSION, roomId, events: [], nextCursor: headCursor, headCursor, hasMore: false,
  };
  let bytes = Buffer.byteLength(JSON.stringify(page));
  for (const event of store.replayRows(roomId, after, limit + 1, pageBytes)) {
    if (page.events.length === limit) { page.hasMore = true; break; }
    const size = event ? Buffer.byteLength(JSON.stringify(event)) : Infinity;
    const next = bytes + size + (page.events.length ? 1 : 0);
    if (!event || next > pageBytes) {
      if (!page.events.length) throw new DomainError(413, 'Event exceeds the replay limit. Refresh the authoritative snapshot.');
      page.hasMore = true;
      break;
    }
    page.events.push(event);
    bytes = next;
  }
  page.nextCursor = page.events.at(-1)?.id ?? after;
  return page;
}

interface Subscription {
  store: Store;
  roomId: string;
  after: number;
  output: ServerResponse;
  security?: AgencySecurity;
  principal?: Principal;
  streams: Set<() => void>;
  streamOwners: Map<() => void, string>;
}

export function startEventStream({store, roomId, after, output, security, principal, streams, streamOwners}: Subscription) {
  let cursor = after;
  let closed = false, live = false, connected = false, renewing = false;
  let pending: NodeJS.Immediate | undefined;
  let stalled: NodeJS.Timeout | undefined;
  const authorized = () => !security || !!principal && security.canDeliver(principal);
  const revoked = (id: string) => { if (id === principal?.deviceId) close(true); };
  const disconnected = () => close(true);
  const beat = setInterval(() => {
    if (!authorized()) return close(true);
    if (live) write(': heartbeat\n\n');
  }, 15000).unref();
  const watch = security && principal ? setInterval(() => {
    if (!authorized()) return close(true);
    if (renewing) return;
    renewing = true;
    void security.renew(principal).catch(disconnected).finally(() => { renewing = false; });
  }, 1000).unref() : undefined;

  function close(abort = false) {
    if (closed) return;
    closed = true;
    clearInterval(beat);
    clearInterval(watch);
    clearTimeout(stalled);
    if (pending) clearImmediate(pending);
    output.off('drain', drained);
    output.off('close', disconnected);
    security?.events.off('revoked', revoked);
    store.events.off('event', committed);
    streams.delete(close);
    streamOwners.delete(close);
    if (abort) output.destroy();
    else output.end();
  }

  function drained() {
    clearTimeout(stalled);
    if (!closed) pending = setImmediate(catchUp);
  }

  function write(frame: string) {
    if (closed) return false;
    if (!authorized() || output.destroyed ||
        output.writableLength + (security ? Buffer.byteLength(frame) : 0) > secureQueueBytes) {
      close(true);
      return false;
    }
    // A false return still accepts this frame. Resume after its ID, using
    // SQLite for pending work rather than a per-connection event queue.
    if (!output.write(frame)) {
      live = false;
      output.once('drain', drained);
      stalled = setTimeout(disconnected, 15000).unref();
      return false;
    }
    return true;
  }

  function send(event: AuditEvent) {
    cursor = event.id;
    return write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  function committed(event: AuditEvent) {
    if (!closed && live && event.roomId === roomId && event.id > cursor) {
      try { send(event); } catch { close(true); }
    }
  }

  function catchUp() {
    pending = undefined;
    if (closed) return;
    try {
      if (!authorized()) return close(true);
      let count = 0;
      for (const event of store.replayRows(roomId, cursor, turnRows, security ? secureQueueBytes : pageBytes)) {
        if (!event) return close(true);
        if (!send(event)) return;
        count++;
      }
      if (count === turnRows) {
        pending = setImmediate(catchUp);
        return;
      }
      // No await between observing the end of the room log and switching
      // to direct delivery. Commits during any earlier yield are in the log.
      live = true;
      if (!connected) {
        connected = true;
        write(': connected\n\n');
      }
    } catch { close(true); }
  }

  output.once('close', disconnected);
  security?.events.on('revoked', revoked);
  streams.add(close);
  if (principal) streamOwners.set(close, principal.deviceId);
  store.events.on('event', committed);
  catchUp();
}
