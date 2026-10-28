import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Room } from '../shared/types.js';

export function RoomContext({ room, busy, save }: { room: Room; busy: boolean; save: (context: string) => Promise<void> }) {
  const [context, setContext] = useState(room.context);
  const submit = (event: FormEvent) => { event.preventDefault(); void save(context); };
  return <details className="panel"><summary>Project context — {room.name}</summary><form onSubmit={submit}><label htmlFor="room-context">Context for future invocations in this room</label><textarea id="room-context" rows={5} maxLength={20_000} value={context} onChange={event => setContext(event.target.value)} /><p>Executing tasks use immutable context snapshots. Edits apply to future snapshots in this room.</p><button disabled={busy || context === room.context}>Save project context</button></form></details>;
}
