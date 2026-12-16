import { createHash } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import { DomainError } from './storage.js';

// Fixed, aligned byte ranges for native-v1 only. Rebuild from the current
// authorized projection on each GET. No snapshot cache or per-client lease.
const partBytes = 4 * 1024 * 1024;
const transferLimit = 4 * partBytes;

export function nativeRange(range: string, ifMatch?: string): number {
  const match = /^bytes=(0|[1-9]\d{0,7})-(0|[1-9]\d{0,7})$/.exec(range);
  const start = Number(match?.[1]);
  if (!match || start % partBytes !== 0 || start >= transferLimit ||
      Number(match[2]) !== start + partBytes - 1) {
    throw new DomainError(416, 'Unsupported native snapshot range');
  }
  if (start === 0 ? ifMatch !== undefined : !ifMatch || !/^"[a-f0-9]{64}"$/.test(ifMatch)) {
    throw new DomainError(400, 'Invalid snapshot precondition');
  }
  return start;
}

export function nativePart(reply: FastifyReply, snapshot: object, start: number, ifMatch?: string) {
  const json = JSON.stringify(snapshot);
  const length = Buffer.byteLength(json);
  if (length > transferLimit) {
    throw new DomainError(413, 'Snapshot exceeds 16 MiB. Select a smaller discussion.');
  }
  reply.header('Accept-Ranges', 'bytes');
  if (!start && length <= partBytes) {
    return reply.type('application/json; charset=utf-8').send(json);
  }
  // Include every field, including the event cursor. A write between reads
  // must invalidate the whole transfer even if the byte count stayed equal.
  const bytes = Buffer.from(json);
  const tag = '"' + createHash('sha256').update(bytes).digest('hex') + '"';
  if (start && ifMatch !== tag) {
    throw new DomainError(412, 'Snapshot changed while reading. Refresh the discussion.');
  }
  if (start >= length) throw new DomainError(416, 'Snapshot range outside response');
  const end = Math.min(start + partBytes, length);
  return reply.code(206).type('application/json; charset=utf-8')
    .header('ETag', tag)
    .header('Content-Range', `bytes ${start}-${end - 1}/${length}`)
    .send(bytes.subarray(start, end));
}
