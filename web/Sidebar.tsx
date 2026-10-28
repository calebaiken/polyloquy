import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Room, Thread } from '../shared/types.js';
import { Icon } from './Icons.js';

interface Props {
  rooms: Room[]; threads: Thread[]; roomId: string; threadId: string; busy: boolean;
  selectRoom: (id: string) => void; selectThread: (id: string) => void;
  createRoom: (name: string) => Promise<boolean>; createThread: (title: string) => Promise<boolean>;
}

export function Sidebar({ rooms, threads, roomId, threadId, busy, selectRoom, selectThread, createRoom, createThread }: Props) {
  const [roomName, setRoomName] = useState('');
  const [threadTitle, setThreadTitle] = useState('');
  const [roomForm, setRoomForm] = useState(false);
  const [threadForm, setThreadForm] = useState(false);
  const addRoom = async (event: FormEvent) => { event.preventDefault(); if (roomName.trim() && await createRoom(roomName.trim())) { setRoomName(''); setRoomForm(false); } };
  const addThread = async (event: FormEvent) => { event.preventDefault(); if (threadTitle.trim() && await createThread(threadTitle.trim())) { setThreadTitle(''); setThreadForm(false); } };
  return <aside className="sidebar" aria-label="Forum navigation">
    <div className="sidebar-intro"><p className="eyebrow">Your archive</p><p>Space to think,<br /><em>together.</em></p></div>
    <div className="nav-heading"><h2>Rooms</h2><span>{rooms.length.toString().padStart(2, '0')}</span></div>
    <nav aria-label="Rooms"><ul className="navigation-list">{rooms.map((room, index) => <li key={room.id}><button type="button" className="nav-item" aria-current={room.id === roomId ? 'page' : undefined} onClick={() => selectRoom(room.id)}><span aria-hidden="true" className="nav-number">{(index + 1).toString().padStart(2, '0')}</span><span>{room.name}</span></button></li>)}</ul></nav>
    {!rooms.length && <p>Create a room to keep project context separate.</p>}
    <button className="nav-add" aria-expanded={roomForm} aria-controls="room-create-form" onClick={() => setRoomForm(!roomForm)}><Icon name="plus" size={16} />New room</button>
    {roomForm && <form id="room-create-form" className="nav-create" onSubmit={event => { void addRoom(event); }}>
      <label htmlFor="new-room">New room name</label><input id="new-room" value={roomName} maxLength={120} onChange={event => setRoomName(event.target.value)} required />
      <button disabled={busy || !roomName.trim()}>Create room</button>
    </form>}
    <div className="nav-heading thread-heading"><h2>Threads</h2><span>{threads.length.toString().padStart(2, '0')}</span></div>
    {roomId ? <>
      <nav aria-label="Threads"><ul className="navigation-list threads">{threads.map(thread => <li key={thread.id}><button type="button" className="nav-item" aria-current={thread.id === threadId ? 'page' : undefined} onClick={() => selectThread(thread.id)}><Icon name="message" size={16} /><span>{thread.title}</span></button></li>)}</ul></nav>
      {!threads.length && <p>Create a thread in this room.</p>}
      <button className="nav-add" aria-expanded={threadForm} aria-controls="thread-create-form" onClick={() => setThreadForm(!threadForm)}><Icon name="plus" size={16} />New thread</button>
      {threadForm && <form id="thread-create-form" className="nav-create" onSubmit={event => { void addThread(event); }}><label htmlFor="new-thread">New thread title</label><input id="new-thread" value={threadTitle} maxLength={160} onChange={event => setThreadTitle(event.target.value)} required /><button disabled={busy || !threadTitle.trim()}>Create thread</button></form>}
    </> : <p>Select a room first.</p>}
    <div className="sidebar-footer"><span className="eyebrow">Local-first / model-agnostic</span><p>Keep the question open.<br />Make the evidence clear.</p></div>
  </aside>;
}
