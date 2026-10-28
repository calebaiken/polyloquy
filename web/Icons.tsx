import type { CSSProperties } from 'react';

const paths = {
  book: 'M3 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-3H3V4Zm18 0h-6a3 3 0 0 0-3 3v14a4 4 0 0 1 4-3h5V4Z',
  plus: 'M12 5v14M5 12h14',
  arrow: 'm6 12 6-6 6 6M12 6v13',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'm6 6 12 12M6 18 18 6',
  refresh: 'M20 7v5h-5M4 17v-5h5M5.5 8a7 7 0 0 1 12-3L20 8M4 16l2.5 3a7 7 0 0 0 12-3',
  message: 'M21 11a8 8 0 0 1-8 8H7l-4 3V7a4 4 0 0 1 4-4h6a8 8 0 0 1 8 8Z',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  shield: 'M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Zm-4 9 3 3 5-6',
} as const;
export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" style={{ '--icon-size': `${size}px` } as CSSProperties}><path d={paths[name]} /></svg>;
}

export function StatusBadge({ state }: { state: string }) {
  const symbol = ['completed', 'complete', 'executed', 'connected'].includes(state) ? '✓' : ['blocked', 'failed', 'denied', 'interrupted', 'reconnecting'].includes(state) ? '!' : ['paused', 'cancelled'].includes(state) ? 'Ⅱ' : '○';
  return <span className="status" data-state={state}><span aria-hidden="true">{symbol}</span> {state.replaceAll('_', ' ')}</span>;
}
