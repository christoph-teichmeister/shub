import { BOARD_STATES, type Board, type BoardItem, type BoardState } from '../../shared/api.ts';

const MAX = { stages: 12, groups: 30, items: 300, text: 300 };

const text = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > MAX.text) {
    throw new Error(`${what}: a text of up to ${MAX.text} characters`);
  }
  return v.trim();
};

const list = (v: unknown, max: number, what: string): unknown[] => {
  if (!Array.isArray(v) || v.length > max) throw new Error(`${what}: a list of up to ${max}`);
  return v;
};

/** A board written by a session, checked and cut down to the known fields. Throws with what is wrong. */
export function parseBoard(input: unknown): Board {
  const raw = (input ?? {}) as { stages?: unknown; groups?: unknown };
  const stages = list(raw.stages ?? [], MAX.stages, 'stages').map((s) => text(s, 'stage name'));
  let count = 0;
  const item = (v: unknown): BoardItem => {
    const i = (v ?? {}) as Partial<Record<keyof BoardItem, unknown>>;
    if (++count > MAX.items) throw new Error(`items: up to ${MAX.items}`);
    const out: BoardItem = { title: text(i.title, 'item title') };
    if (i.url !== undefined) {
      // It becomes a link in shub's own page: nothing but the web.
      if (!/^https?:\/\//.test(text(i.url, 'url'))) throw new Error('url: http(s) only');
      out.url = text(i.url, 'url');
    }
    if (i.stage !== undefined) {
      if (!Number.isInteger(i.stage) || (i.stage as number) < 0 || (i.stage as number) > stages.length) {
        throw new Error(`stage: a whole number from 0 to ${stages.length}`);
      }
      out.stage = i.stage as number;
    }
    if (i.status !== undefined && i.status !== '') out.status = text(i.status, 'status');
    if (i.state !== undefined) {
      if (!BOARD_STATES.includes(i.state as BoardState)) throw new Error(`state: one of ${BOARD_STATES.join(', ')}`);
      out.state = i.state as BoardState;
    }
    return out;
  };
  const groups = list(raw.groups, MAX.groups, 'groups').map((v) => {
    const g = (v ?? {}) as { title?: unknown; items?: unknown };
    return { title: text(g.title, 'group title'), items: list(g.items, MAX.items, 'items').map(item) };
  });
  return { stages, groups };
}
