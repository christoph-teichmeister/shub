import { test, type Page } from '@playwright/test';
import type { ProjectView, Session } from '../shared/api.ts';

// Marketing screenshots for the README. Everything is invented demo data; /api and the terminals are mocked.
const OUT = 'docs/screenshots';
const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

const project = (id: string, group: string, accent: string, order: number): ProjectView => ({
  id,
  name: id,
  path: `~/code/${id}`,
  group,
  visibility: 'pinned',
  order,
  icon: { kind: 'auto' },
  buttons: [{ id: 'wt', label: 'Worktree start', skill: '/worktree-start', ask: 'text', confirm: false }],
  resolvedIcon: { kind: 'github', host: 'github.com' },
  accent,
});

const projects = [
  project('webshop', 'Work', '#f92672', 0),
  project('mobile-app', 'Work', '#66d9ef', 1),
  project('infra', 'Work', '#a6e22e', 2),
  project('blog', 'Private', '#fd971f', 3),
];

const sess = (id: string, projectId: string, name: string, status: Session['status'], min: number): Session => ({
  id,
  kind: 'claude',
  projectId,
  name,
  cwd: `~/code/${projectId}`,
  status,
  claudeSessionId: null,
  permissionMode: 'default',
  startedBy: 'demo',
  automated: false,
  parentId: null,
  links: [],
  createdAt: ago(min + 30),
  lastActivityAt: ago(min),
  statusSince: ago(min),
});

const sessions: Session[] = [
  {
    ...sess('s1', 'webshop', 'Fix checkout rounding', 'needs-you', 2),
    pendingPermission: { tool: 'Bash', summary: 'npm test -- checkout' },
  },
  sess('s2', 'webshop', 'Add coupon codes', 'working', 1),
  sess('s3', 'mobile-app', 'Dark mode for settings', 'your-turn', 6),
  sess('s4', 'mobile-app', 'Review PR 87', 'waiting', 12),
  sess('s5', 'infra', 'Upgrade Postgres to 17', 'working', 3),
  sess('s6', 'blog', 'Draft post on tmux', 'your-turn', 25),
];

const config = {
  version: 1,
  groups: ['Work', 'Private'],
  projects,
  themes: [],
  activeTheme: 'base',
  notifications: { desktopNeedsYou: true, pushNeedsYou: true, pushYourTurn: false, noPushWhileDesktopFocused: true },
  plugins: [],
};

const api: Record<string, unknown> = {
  '/api/health': { ok: true, version: '2026.12.0', apiVersion: 1, machine: 'laptop' },
  '/api/breaks': {
    lockedUntil: null,
    snoozeUntil: null,
    reason: [],
    near: false,
    load: { sessions: 4, decisions: 3, minutes: 10 },
    settings: { enabled: true, sessions: 5, decisionsPerHour: 10, streakMinutes: 45 },
  },
  '/api/usage': { fiveHour: { used: 42, resetsAt: Math.floor(now / 1000) + 7200 }, sevenDay: { used: 31 } },
  '/api/config': config,
  '/api/projects': projects,
  '/api/sessions': sessions,
  '/api/sessions/restorable': [],
  '/api/approvals': [],
  '/api/plugins': [],
  '/api/worktrees': [],
  '/api/worktrees/children': [],
  '/api/auth/me': { caller: { kind: 'user', id: 'user' }, device: null, machine: true },
  '/api/devices': [],
  '/api/group/conflicts': [],
  '/api/updates': {
    current: '2026.12.0',
    channel: 'stable',
    mode: 'ask',
    managedBy: 'launcher',
    latest: null,
    changelog: '',
    checkedAt: ago(5),
    previous: null,
  },
  '/api/updates/changelog': [],
};

// A yellow box; lines are padded by their visible width, colour codes not counted.
function box(lines: string[]) {
  const side = '\x1b[33m│\x1b[0m';
  const edge = (l: string, r: string) => `\x1b[33m${l}${'─'.repeat(46)}${r}\x1b[0m\r\n`;
  const pad = (line: string) => ' '.repeat(46 - line.replace(/\x1b\[[\d;]*m/g, '').length);
  return [edge('╭', '╮'), ...lines.map((line) => `${side}${line}${pad(line)}${side}\r\n`), edge('╰', '╯')];
}

// What the Claude pane shows: plain ANSI, no real conversation.
const TERMINAL = [
  '\x1b[1;38;5;209m✻ Claude Code\x1b[0m  \x1b[2mOpus · ~/code/webshop\x1b[0m\r\n\r\n',
  '\x1b[1m>\x1b[0m Checkout totals are off by one cent for 3 items at 33.33. Find out why and fix it.\r\n\r\n',
  '\x1b[32m●\x1b[0m Looks like the total is summed from rounded line prices. Let me read the cart code.\r\n\r\n',
  '\x1b[32m●\x1b[0m \x1b[1mRead\x1b[0m(src/cart/totals.ts)\r\n  \x1b[2m⎿  Read 84 lines\x1b[0m\r\n\r\n',
  '\x1b[32m●\x1b[0m \x1b[1mUpdate\x1b[0m(src/cart/totals.ts)\r\n  \x1b[2m⎿  Sum in cents, round once at the end\x1b[0m\r\n',
  '     \x1b[31m- const total = items.reduce((s, i) => s + round(i.price * i.qty), 0);\x1b[0m\r\n',
  '     \x1b[32m+ const total = round(items.reduce((s, i) => s + i.price * i.qty, 0));\x1b[0m\r\n\r\n',
  ...box([
    ' Bash command',
    '   npm test -- checkout',
    ' Do you want to proceed?',
    ' \x1b[36m❯ 1. Yes\x1b[0m',
    '   2. Yes, and do not ask again for npm test',
    '   3. No, tell Claude what to do instead',
  ]),
].join('');

async function mock(page: Page) {
  await page.route('**/api/**', (r) => {
    const path = new URL(r.request().url()).pathname;
    if (r.request().method() !== 'GET') return r.fulfill({ json: { ok: true } });
    if (path in api) return r.fulfill({ json: api[path] });
    if (/\/(old-sessions|messages|services)$/.test(path)) return r.fulfill({ json: [] });
    return r.fulfill({ status: 404, json: { error: `no mock for ${path}` } });
  });
  await page.routeWebSocket('**/api/events', (ws) => ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 })));
  await page.routeWebSocket('**/api/terminals/**', (ws) => ws.send(TERMINAL));
}

test('desktop: sidebar and control center', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 860 });
  await mock(page);
  await page.goto('/#/p/webshop/s1');
  await page.locator('.xterm').waitFor();
  await page.waitForTimeout(1500); // the mocked terminal output draws
  await page.waitForTimeout(500); // fonts and the status pulse settle
  await page.screenshot({ path: `${OUT}/desktop.png`, animations: 'disabled' });
});

test('desktop: orchestrator with its crew panel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 860 });
  await mock(page);
  const mr = (n: number) => ({ source: 'shub', label: `PR #${n}`, url: `https://github.com/octo/webshop/pull/${n}` });
  const boss = {
    ...sess('o1', 'webshop', 'Sprint orchestrator', 'your-turn', 1),
    todos: [
      'Review and merge https://github.com/octo/webshop/pull/214',
      'Decide: coupon codes per user or per order?',
      'Log in to the payment sandbox so #31 can be tested',
    ],
  };
  const crew = (id: string, name: string, status: Session['status'], links: Session['links']) => ({
    ...sess(id, 'webshop', name, status, 3),
    startedBy: 'session:o1',
    links,
  });
  const all = [
    boss,
    crew('c1', '#28 Fix checkout rounding', 'waiting', [mr(214)]),
    crew('c2', '#31 Add coupon codes', 'needs-you', [mr(215)]),
    crew('c3', '#33 Export orders as CSV', 'working', []),
    ...sessions.filter((s) => s.projectId !== 'webshop'),
  ];
  await page.route('**/api/sessions', (r) => r.fulfill({ json: all }));
  const text = [
    '\x1b[1;38;5;209m✻ Claude Code\x1b[0m  \x1b[2mOpus · ~/code/webshop\x1b[0m\r\n\r\n',
    '\x1b[1m>\x1b[0m Work through the sprint: one session per ticket.\r\n\r\n',
    '\x1b[32m●\x1b[0m Started three sessions: #28, #31 and #33.\r\n\r\n',
    '\x1b[32m●\x1b[0m PR #214 is ready for your review. One question on coupon codes is open.\r\n',
  ].join('');
  await page.routeWebSocket('**/api/terminals/**', (ws) => ws.send(text));
  await page.goto('/#/p/webshop/o1');
  await page.getByRole('region', { name: 'Crew' }).waitFor();
  await page.locator('.xterm').waitFor();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/crew.png`, animations: 'disabled' });
});

test('phone: overview with a question to answer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await page.goto('/#/');
  await page.getByRole('heading', { name: /Needs you/ }).waitFor();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/phone.png`, animations: 'disabled' });
});
