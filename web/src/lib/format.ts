// Small display formatters shared by views.

/** A timestamp in the viewer's own date and time format. */
export const when = (iso: string): string => new Date(iso).toLocaleString();

const MINUTE = 60_000;
const DAY = 86_400_000;

/** A chat message's time: "14:05", with day and month before it when it is not from today. */
export const messageTime = (iso: string, now = Date.now()): string => {
  const at = new Date(iso);
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date(now).toDateString()
    ? time
    : `${at.toLocaleDateString([], { day: '2-digit', month: '2-digit' })} ${time}`;
};

/** As a chat list says it: the time today ("14:05"), "yesterday", else the date. */
export const chatTime = (iso: string, now = Date.now()): string => {
  const at = new Date(iso);
  const day = new Date(now);
  if (at.toDateString() === day.toDateString())
    return at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  day.setDate(day.getDate() - 1);
  return at.toDateString() === day.toDateString() ? 'yesterday' : at.toLocaleDateString();
};

/** A countdown as minutes and seconds, e.g. "4:05". */
export const mmss = (ms: number): string =>
  `${Math.floor(ms / MINUTE)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** Time since `iso` as a compact span: "<1m", "4m", "1h 5m", "2h", "3d". */
export const elapsed = (iso: string, now = Date.now()): string => {
  const min = Math.max(0, Math.floor((now - Date.parse(iso)) / MINUTE));
  if (min < 1) return '<1m';
  if (min < 60) return `${min}m`;
  if (min < 1440) return min % 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min / 60}h`;
  return `${Math.floor(min / 1440)}d`;
};

/** How long ago, short: "5 min", "3 h", "2 d" (phone session lists). */
export const shortAge = (iso: string): string => {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / MINUTE));
  return min < 60 ? `${min} min` : min < 1440 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} d`;
};

/** Whole days ago: "today", "3d"; "" without a time (a worktree's last commit). */
export const dayAge = (iso: string | null): string => {
  const days = iso ? Math.floor((Date.now() - Date.parse(iso)) / DAY) : null;
  return days === null ? '' : days < 1 ? 'today' : `${days}d`;
};

/** "today", "yesterday", "5 days ago", "3 weeks ago", "2 months ago" (projects found on first run). */
export const ago = (iso: string): string => {
  const days = Math.floor((Date.now() - Date.parse(iso)) / DAY);
  if (days < 1) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
};
