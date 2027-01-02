import { chromium, expect, test, type Locator, type Page, type Route } from '@playwright/test';
import type { Approval, ProjectView, Session } from '../shared/api.ts';
import { contrastRatio } from '../web/src/lib/tokens/contrast.ts';

const project: ProjectView = {
  id: 'ai-portal',
  name: 'ai-portal',
  path: '~/PycharmProjects/work/ai-portal',
  group: 'Work',
  visibility: 'pinned',
  order: 0,
  icon: { kind: 'auto' },
  buttons: [{ id: 'wt', label: 'Worktree start', skill: '/worktree-start', ask: 'text', confirm: false }],
  resolvedIcon: { kind: 'gitlab', host: 'gitlab.example.com' },
  accent: '#f92672',
};

const session: Session = {
  id: 's1',
  kind: 'claude',
  projectId: 'ai-portal',
  name: 'MR 2136 review',
  cwd: project.path,
  status: 'needs-you',
  claudeSessionId: null,
  permissionMode: 'default',
  startedBy: 'chris',
  automated: false,
  parentId: null,
  links: [],
  createdAt: '2026-10-19T14:02:00Z',
  lastActivityAt: '2026-10-19T14:02:00Z',
  statusSince: '2026-10-19T14:02:00Z',
};

const dormant: ProjectView = {
  ...project,
  id: 'street-tours',
  name: 'street-tours',
  path: '~/PycharmProjects/private/street-tours',
  group: 'Private',
  visibility: 'dormant',
  buttons: [],
  resolvedIcon: { kind: 'github', host: 'github.com' },
};

const config = {
  version: 1,
  groups: ['Work'],
  projects: [project, dormant],
  themes: [],
  activeTheme: 'monokai',
  notifications: { desktopNeedsYou: true, pushNeedsYou: true, pushYourTurn: false, noPushWhileDesktopFocused: true },
  plugins: [],
};

const API: Record<string, unknown> = {
  '/api/bots': [],
  '/api/sounds': [],
  '/api/health': { ok: true, version: '2026.10.0', apiVersion: 1, machine: 'laptop' },
  '/api/breaks': {
    lockedUntil: null,
    snoozeUntil: null,
    reason: [],
    near: false,
    load: { sessions: 1, decisions: 2, minutes: 10 },
    settings: { enabled: true, sessions: 5, decisionsPerHour: 10, streakMinutes: 45 },
  },
  '/api/usage': { fiveHour: { used: 42, resetsAt: 1_900_000_000 }, sevenDay: { used: 95 } },
  '/api/config': config,
  '/api/projects': [project, dormant],
  '/api/projects/clone': { root: '', folders: [], repos: [] },
  '/api/sessions': [session],
  '/api/sessions/restorable': [],
  '/api/approvals': [],
  '/api/plugins': [],
  '/api/worktrees': [
    {
      projectId: 'ai-portal',
      path: '/home/chris/PycharmProjects/work/ai-portal/.claude/worktrees/2200',
      name: '2200',
      branch: 'feature/#2200-api',
      state: 'remote-gone',
      lastCommitAt: null,
    },
  ],
  '/api/worktrees/children': [],
  '/api/auth/me': { caller: { kind: 'user', id: 'user' }, device: null, machine: true },
  '/api/devices': [],
  '/api/remote/callers': [],
  '/api/remote/crews': [],
  '/api/group/conflicts': [],
  '/api/group/handovers': [],
  '/api/group/transcripts': { running: false, done: 0, total: 0, size: 3_145_728 },
  '/api/group/folder': { folder: '/home/me/Sync/shub', items: 42, scannedAt: '2026-11-15T08:00:00Z', conflicts: 0 },
  '/api/group/peers': [
    { id: 'h2', name: 'Laptop', url: 'https://laptop.tail.ts.net', state: 'in-sync' },
    { id: 'h3', name: 'Mini', state: 'offline', since: '2026-10-20T10:00:00Z' },
  ],
  '/api/phone-setup': {
    tailscale: {
      installed: true,
      running: true,
      dnsName: 'pc.tail.ts.net',
      https: true,
      phones: ['Pixel'],
      offlinePhones: [],
      served: true,
    },
    publicUrl: 'https://pc.tail.ts.net',
    publicUrlSource: 'config',
  },
  '/api/updates': {
    current: '2026.10.0',
    channel: 'stable',
    mode: 'ask',
    managedBy: 'launcher',
    latest: '2026.10.1',
    changelog: '## 2026.10.1\n\n### Features\n\n- launcher: add shub doctor',
    checkedAt: '2026-10-19T14:00:00Z',
    previous: '2026.9.0',
  },
  '/api/updates/changelog': [],
  '/api/sessions/s1/services': [],
  '/api/sessions/s1/permission': { dialog: null },
  '/api/projects/ai-portal/old-sessions': [],
  '/api/projects/street-tours/old-sessions': [],
  '/api/projects/ai-portal/skills': [
    { name: 'worktree-start', description: 'Start work on an isolated git worktree', scope: 'global', path: '' },
    { name: 'refine-ticket', description: 'Interactive refinement of a ticket', scope: 'global', path: '' },
  ],
};

type Mock = unknown | { status: number; json: unknown };
interface Call {
  method: string;
  path: string;
  body: unknown;
  /** Which machine was called: the app's own or another one a phone app knows. */
  origin: string;
}

/** Fulfilled responses still go through the browser's CORS check when another machine is called. */
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

/** Mocks /api. `overrides` keys are "METHOD /path" or "/path"; `{status, json}` values set the status. */
async function mockApi(page: Page, overrides: Record<string, Mock> = {}): Promise<{ errors: string[]; calls: Call[] }> {
  const errors: string[] = [];
  const calls: Call[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/api/**', (r) => {
    const method = r.request().method();
    const url = new URL(r.request().url());
    const path = url.pathname;
    if (method === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS });
    // Uploads (pasted pictures) are binary: record their type and size instead of failing to parse them.
    let body: unknown;
    try {
      body = r.request().postDataJSON();
    } catch {
      body = { type: r.request().headers()['content-type'], bytes: r.request().postDataBuffer()?.length };
    }
    calls.push({ method, path, body, origin: url.origin });
    const table: Record<string, Mock> = { ...API, ...overrides };
    const key = `${method} ${path}` in table ? `${method} ${path}` : path;
    if (key in table && (method === 'GET' || key.includes(' '))) {
      const hit = table[key];
      if (hit && typeof hit === 'object' && 'status' in hit) {
        return r.fulfill({ ...(hit as { status: number; json: unknown }), headers: CORS });
      }
      return r.fulfill({ json: hit, headers: CORS });
    }
    if (method !== 'GET') return r.fulfill({ json: { ok: true }, headers: CORS });
    // The phone overview asks every project for its other hosts' sessions: none by default.
    if (/^\/api\/projects\/[^/]+\/old-sessions$/.test(path)) return r.fulfill({ json: [], headers: CORS });
    // A bot's page loads its profile and desk beside the chat: empty by default.
    if (/^\/api\/bots\/[^/]+\/desk$/.test(path)) return r.fulfill({ json: { desk: null }, headers: CORS });
    if (/^\/api\/bots\/[^/]+\/profile$/.test(path))
      return r.fulfill({
        json: {
          project: 'ai-portal',
          version: 'v1',
          role: { path: 'bot.md', text: 'Looks after the portal.', version: 'r1' },
          memory: [],
          hours: { days: ['mon'], from: '09:00', to: '17:00' },
          checks: [],
          wakesToday: 0,
          reports: [],
        },
        headers: CORS,
      });
    // The phone chat view loads the conversation of the open session: empty by default.
    if (/^\/api\/sessions\/[^/]+\/messages$/.test(path)) return r.fulfill({ json: [], headers: CORS });
    return r.fulfill({ status: 404, json: { error: `no mock for ${path}` }, headers: CORS });
  });
  await page.routeWebSocket('**/api/events', (ws) => ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 })));
  await page.routeWebSocket('**/api/terminals/**', (ws) => ws.send('\u001b[32m●\u001b[0m mocked terminal\r\n'));
  return { errors, calls };
}

test('the preview server never reaches a live shub: what the test does not mock answers 503', async ({ request }) => {
  const res = await request.get('/api/health');
  expect(res.status()).toBe(503);
  expect(await res.json()).toEqual({ error: 'not mocked in the smoke test: /api/health' });
});

test('app shell, wordmark and projects render', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/');
  const nav = page.getByRole('navigation', { name: 'Projects' });
  await expect(nav).toBeVisible();
  await expect(nav.getByLabel('shub, a session needs you')).toBeVisible();
  await expect(nav.getByRole('link', { name: 'ai-portal' })).toBeVisible();
  // Auto-detected GitLab/GitHub projects show letters, not one shared logo.
  await expect(nav.getByRole('link', { name: 'ai-portal' }).locator('.tile')).toHaveText('AP');
  await expect(nav.getByRole('link', { name: 'street-tours' })).toHaveCount(0);
  // Unfolded, the session rows show the state; the project badge appears only once the row is folded.
  await expect(nav.getByText('1 needs you')).toHaveCount(0);
  await expect(page).toHaveTitle('(1) shub');
  await expect(page.getByTitle(/^5h limit: 42% used/)).toBeVisible();
  await expect(page.getByTitle(/^7d limit: 95% used/)).toBeVisible();

  await nav.getByRole('link', { name: 'ai-portal' }).click({ position: { x: 20, y: 10 } }); // the hover actions cover the rest of the row
  await expect(page.getByRole('heading', { name: 'ai-portal', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'MR 2136 review' })).toBeVisible();
  await expect(page.locator('.xterm')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'MR 2136 review' })).toHaveAccessibleDescription(
    /needs you: Claude is blocked/,
  );
  await nav.getByRole('button', { name: 'Hide sessions of ai-portal' }).click();
  await expect(nav.getByText('1 needs you')).toBeVisible();

  await page.keyboard.press('Alt+Slash');
  await expect(page.getByRole('dialog', { name: 'Shortcuts' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('status legend lists the five states', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Help' }).click();
  await page.getByRole('menuitem', { name: 'What the status marks mean' }).click();
  const dialog = page.getByRole('dialog', { name: 'Status legend' });
  for (const state of ['needs you', 'your turn', 'working', 'waiting', 'paused'])
    await expect(dialog.locator('dt').filter({ hasText: state })).toBeVisible();
  await expect(dialog.getByText('Parked until something outside happens')).toBeVisible();
  expect(errors).toEqual([]);
});

test('sidebar groups collapse and stay collapsed after reload', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/');
  const nav = page.getByRole('navigation', { name: 'Projects' });
  const toggle = nav.getByRole('button', { name: 'Work', exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('link', { name: 'ai-portal' })).toBeVisible();

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(nav.getByRole('link', { name: 'ai-portal' })).toHaveCount(0);
  await expect(nav.getByRole('region', { name: 'Work', exact: true }).getByText('1 needs you')).toBeVisible();

  await page.reload();
  await expect(nav.getByRole('button', { name: 'Work', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await nav.getByRole('button', { name: 'Work', exact: true }).click();
  await expect(nav.getByRole('link', { name: 'ai-portal' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('sidebar hides, stays hidden after reload and comes back with Alt B', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/');
  const nav = page.getByRole('navigation', { name: 'Projects' });
  await nav.getByRole('button', { name: 'Hide sidebar (Alt B)' }).click();
  await expect(nav.getByRole('button', { name: 'Project settings for ai-portal' })).toBeHidden();
  await expect(nav).toHaveJSProperty('offsetWidth', 56);
  // The rail keeps the project icons with their status.
  await expect(nav.getByRole('link', { name: /^ai-portal\s+1 needs you/ })).toBeVisible();
  // Everything the open sidebar shows has a place in the rail.
  await expect(nav.getByRole('button', { name: /^Search or add project/ })).toBeVisible();
  await expect(nav.getByRole('button', { name: '1 need you, jump to the next (Alt J)' })).toBeVisible();
  await expect(nav.getByRole('link', { name: /settings$/ })).toBeVisible();
  await page.screenshot({ path: 'test-results/rail.png' });

  await page.reload();
  await expect(nav.getByRole('button', { name: 'Show sidebar (Alt B)' })).toBeVisible();
  await page.keyboard.press('Alt+KeyB');
  await expect(nav.getByRole('link', { name: 'ai-portal' })).toBeVisible();
  await expect(nav.getByRole('button', { name: 'Hide sidebar (Alt B)' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('global Claude drawer slides in with the sidebar timing (Alt G)', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/');
  await page.keyboard.press('Alt+KeyG');
  // The minified CSS writes the 200ms token as .2s; the slide must still take 200ms.
  const durations = await page
    .locator('.drawer')
    .evaluate((el) => el.getAnimations().map((a) => a.effect?.getComputedTiming().duration));
  expect(durations).toEqual([200]);
  // A modal dialog: focus moves in, and Tab never reaches the page behind (past the last button it leaves for the
  // browser's own controls, here the body, and comes back to the first). Escape closes it.
  const drawer = page.getByRole('dialog', { name: 'Global Claude' });
  const focus = () =>
    drawer.evaluate((d) =>
      d.contains(document.activeElement) ? 'drawer' : document.activeElement === document.body ? 'browser' : 'page',
    );
  await expect.poll(focus).toBe('drawer');
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab');
    seen.push(await focus());
  }
  expect(seen).toEqual(['drawer', 'drawer', 'drawer', 'browser', 'drawer']);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  expect(errors).toEqual([]);
});

test.describe('chunks that do not arrive', () => {
  // The service worker would fetch the chunks itself, past page.route.
  test.use({ serviceWorkers: 'block' });
  const aborted = (e: string) => e.includes('net::ERR_FAILED');

  test('a lazy view offers a reload', async ({ page }) => {
    const { errors } = await mockApi(page);
    await page.route('**/assets/Stats-*.js', (r) => r.abort());
    await page.goto('/#/stats');
    await expect(page.getByRole('heading', { name: 'This view did not load' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    expect(errors.filter((e) => !aborted(e))).toEqual([]);
  });

  test('the terminal draws on the DOM renderer without the WebGL addon', async ({ page }) => {
    const { errors } = await mockApi(page);
    await page.route('**/assets/addon-webgl-*.js', (r) => r.abort());
    await page.goto('/#/p/ai-portal/s1');
    await expect(page.locator('.xterm-rows')).toContainText('mocked terminal');
    expect(errors.filter((e) => !aborted(e))).toEqual([]);
  });
});

test('login on 401: the host browser bootstraps with the token', async ({ page }) => {
  const { errors, calls } = await mockApi(page, {
    '/api/config': { status: 401, json: { error: 'login required' } },
    'POST /api/auth/bootstrap': { device: { id: 'desk-1', state: 'active', level: 'control' } },
    'POST /api/auth/pairing/redeem': { device: { id: 'phone-1', state: 'pending', level: 'prompts' } },
    'POST /api/auth/challenge': { status: 409, json: { error: 'waiting for approval' } },
  });
  await page.goto('/#/');
  await expect(page.getByText('your Claude sessions')).toBeVisible();
  await page.getByLabel('Access token').fill('secret');
  // Login reloads the page; wait for that, or the reload races the goto below.
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await reloaded;
  await expect
    .poll(() => calls.find((c) => c.path === '/api/auth/bootstrap')?.body)
    .toMatchObject({ token: 'secret', publicKey: { kty: 'EC', crv: 'P-256' } });
  expect(errors.filter((e) => !e.includes('401') && !e.includes('409'))).toEqual([]);
});

test('the machine chips come from the group: one pairing signs the browser in on every host with its own key', async ({
  page,
}) => {
  const { calls, errors } = await mockApi(page, {
    'POST /api/auth/bootstrap': { device: { id: 'desk-1', state: 'active', level: 'control' } },
    'POST /api/auth/challenge': { nonce: 'n1', hostId: 'host-1' },
    'POST /api/auth/session': { token: 't1', expiresAt: '2099-01-01T00:00:00Z' },
  });
  await page.route('https://laptop.tail.ts.net/api/sessions', (r) => r.fulfill({ json: [], headers: CORS }));
  // First browser on this host: the token creates its key; the group lists the Laptop (default mock).
  await page.route(
    '**/api/config',
    (r) => r.fulfill({ status: 401, json: { error: 'login required' }, headers: CORS }),
    {
      times: 1,
    },
  );
  await page.goto('/#/');
  await page.getByLabel('Access token').fill('secret');
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await reloaded;
  // The machine chip opens the other machines as a menu.
  const machine = page.getByRole('button', { name: /^Machine / });
  await machine.click();
  await expect(page.getByRole('menuitem', { name: /Laptop/ })).toBeVisible();
  await page.keyboard.press('Escape');
  // It signs in on the Laptop as the same device, with no pairing there.
  await expect
    .poll(() => calls.find((c) => c.origin === 'https://laptop.tail.ts.net' && c.path === '/api/auth/challenge')?.body)
    .toEqual({ deviceId: 'desk-1' });
  expect(calls.some((c) => c.path === '/api/auth/pairing/redeem')).toBe(false);
  expect(errors.filter((e) => !e.includes('401'))).toEqual([]);

  // Remove hides the host in this browser only: no sign-out (that would revoke the device group-wide), and it stays
  // hidden after a reload although the group still lists it.
  await page.goto('/#/settings/devices');
  await page.getByRole('listitem').filter({ hasText: 'Laptop' }).getByRole('button', { name: 'Remove' }).click();
  await expect(machine).toHaveCount(0); // one machine left: no switcher
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(machine).toHaveCount(0);
  expect(calls.some((c) => c.path === '/api/auth/logout')).toBe(false);
  expect(calls.filter((c) => c.path === '/api/group/peers').length).toBeGreaterThan(1);
});

test('switching machines in the bot view stays there: the same bot if that machine has it, else the list', async ({
  page,
}) => {
  const ada = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const { errors } = await mockApi(page, {
    'POST /api/auth/bootstrap': { device: { id: 'desk-1', state: 'active', level: 'control' } },
    'POST /api/auth/challenge': { nonce: 'n1', hostId: 'host-1' },
    'POST /api/auth/session': { token: 't1', expiresAt: '2099-01-01T00:00:00Z' },
    '/api/bots': [ada],
  });
  let here: unknown[] = [ada];
  await page.route(
    (url) => url.hostname === '127.0.0.1' && url.pathname === '/api/bots',
    (r) => r.fulfill({ json: here }),
  );
  await page.route('**/api/config', (r) => r.fulfill({ status: 401, json: { error: 'login required' } }), { times: 1 });
  await page.goto('/#/');
  await page.getByLabel('Access token').fill('secret');
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await reloaded;
  const machine = page.getByRole('button', { name: /^Machine / });
  const switchMachine = async () => {
    await machine.click();
    const loaded = page.waitForEvent('load');
    await page.getByRole('menu').locator('[role=menuitem]:enabled').first().click();
    await loaded;
  };

  // The list stays the list, a bot's profile stays its profile.
  await page.goto('/#/bots');
  await switchMachine();
  await expect(page).toHaveURL(/#\/bots\/list$/);

  await page.goto('/#/bot/ada/profile');
  await switchMachine();
  await expect(page).toHaveURL(/#\/bot\/ada\/profile$/);

  await page.goto('/#/bot/ada');
  await switchMachine();
  await expect(page.getByRole('link', { name: 'Profile of Ada' })).toBeVisible();
  await expect(page).toHaveURL(/#\/bot\/ada$/);

  // The machine switched back to has another bot only: its list, without the "New bot" form.
  here = [{ ...ada, slug: 'bob', name: 'Bob' }];
  await switchMachine();
  await expect(page).toHaveURL(/#\/bots\/list$/);
  await expect(page.getByRole('list', { name: 'Bots' })).toContainText('Bob');
  await expect(page.getByRole('form', { name: 'New bot' })).toHaveCount(0);
  expect(errors.filter((e) => !e.includes('401'))).toEqual([]);
});

test('the phone bot list has the machine chips, and switching there stays in the bot list', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ada = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const { errors } = await mockApi(page, {
    'POST /api/auth/bootstrap': { device: { id: 'desk-1', state: 'active', level: 'control' } },
    'POST /api/auth/challenge': { nonce: 'n1', hostId: 'host-1' },
    'POST /api/auth/session': { token: 't1', expiresAt: '2099-01-01T00:00:00Z' },
    '/api/bots': [ada],
  });
  await page.route('**/api/config', (r) => r.fulfill({ status: 401, json: { error: 'login required' } }), { times: 1 });
  await page.goto('/#/');
  await page.getByLabel('Access token').fill('secret');
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await reloaded;

  await page.goto('/#/bots');
  const chips = page.getByRole('navigation', { name: 'Machines' });
  const other = chips.locator('button:not([aria-current]):not([aria-label="Add a machine"])').first();
  const name = await other.locator('.name').innerText();
  const loaded = page.waitForEvent('load');
  await other.click();
  await loaded;
  await expect(page).toHaveURL(/#\/bots\/list$/);
  await expect(chips.locator('[aria-current]')).toContainText(name);
  await expect(page.getByRole('list', { name: 'Bots' })).toContainText('Ada');
  expect(errors.filter((e) => !e.includes('401'))).toEqual([]);

  // A switch reloads the page: no chips while the "New bot" form is open.
  await page.getByRole('button', { name: 'New bot' }).click();
  await expect(chips).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel' }).click();

  // A machine that does not answer says so.
  await page.route('**/api/**', (r) => r.abort());
  await other.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByText('No bots yet')).toHaveCount(0);
});

test('when the group cannot be asked, the per-browser machines are all there is', async ({ page }) => {
  await mockApi(page, {
    '/api/group/peers': { status: 500, json: { error: 'boom' } },
    'POST /api/auth/bootstrap': { device: { id: 'desk-1', state: 'active', level: 'control' } },
    'POST /api/auth/challenge': { nonce: 'n1', hostId: 'host-1' },
    'POST /api/auth/session': { token: 't1', expiresAt: '2099-01-01T00:00:00Z' },
  });
  await page.route('**/api/config', (r) => r.fulfill({ status: 401, json: { error: 'login required' } }), { times: 1 });
  await page.goto('/#/');
  await page.getByLabel('Access token').fill('secret');
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await reloaded;
  await expect(page.getByRole('navigation', { name: 'Machines' }).getByRole('button')).toHaveCount(0);
});

test('machines that do not answer show offline after the timeout, and their polls do not pile up', async ({ page }) => {
  const t0 = Date.parse('2026-10-29T10:00:00Z');
  await page.clock.install({ time: t0 });
  const hosts = ['Laptop', 'Mini', 'Tower'];
  const { errors } = await mockApi(page, {
    'POST /api/auth/bootstrap': { device: { id: 'desk-1', state: 'active', level: 'control' } },
    'POST /api/auth/challenge': { nonce: 'n1' },
    'POST /api/auth/session': { token: 't1', expiresAt: '2099-01-01T00:00:00Z' },
    '/api/group/peers': hosts.map((name) => ({
      id: name,
      name,
      url: `https://${name.toLowerCase()}.tail.ts.net`,
      state: 'in-sync',
    })),
  });
  let asked = 0;
  // They sign in, then never answer their session lists (switched off mid-request).
  await page.route(/^https:\/\/\w+\.tail\.ts\.net\/api\/sessions$/, () => void asked++);
  await page.route(
    '**/api/config',
    (r) => r.fulfill({ status: 401, json: { error: 'login required' }, headers: CORS }),
    { times: 1 },
  );
  await page.goto('/#/');
  await page.getByLabel('Access token').fill('secret');
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await reloaded;
  await expect.poll(() => asked).toBe(1);
  // From here on time only moves when the test says so. 10 s per silent machine: the round takes 30 s, so the
  // 20 s poll timer fires while it runs, and must not start a second round.
  await page.clock.pauseAt(t0 + 8_000);
  await page.clock.fastForward(10_000);
  await expect.poll(() => asked).toBe(2);
  await page.clock.fastForward(10_000);
  await expect.poll(() => asked).toBe(3);
  await page.waitForTimeout(300);
  expect(asked).toBe(3);
  await page.getByRole('button', { name: /^Machine / }).click();
  await expect(page.getByRole('menuitem', { name: /Laptop/ })).toHaveAccessibleName(/offline/);
  await expect(page.getByRole('menuitem', { name: /Mini/ })).toHaveAccessibleName(/offline/);
  expect(errors.filter((e) => !e.includes('401'))).toEqual([]);
});

test('a phone pairs with a code and waits for approval', async ({ page }) => {
  const { errors, calls } = await mockApi(page, {
    'POST /api/auth/pairing/redeem': { device: { id: 'phone-1', state: 'pending', level: 'prompts' } },
    'POST /api/auth/challenge': { status: 409, json: { error: 'waiting for approval' } },
  });
  await page.goto('/pair/abc123');
  await page.getByLabel('Device name').fill('Pixel');
  await page.getByRole('button', { name: 'Pair this device' }).click();
  // Not approved on the machine yet: the challenge answers 409 and the page waits.
  await expect(
    page.getByText(/Now approve Pixel in Settings > Devices, on your computer or a trusted Control phone/),
  ).toBeVisible();
  const redeem = calls.find((c) => c.path === '/api/auth/pairing/redeem')?.body as Record<string, unknown>;
  expect(redeem).toMatchObject({ code: 'abc123', deviceName: 'Pixel', publicKey: { kty: 'EC', crv: 'P-256' } });
  expect(redeem.publicKey).not.toHaveProperty('d');
  // The waiting text shows before the challenge goes out.
  await expect.poll(() => calls.find((c) => c.path === '/api/auth/challenge')?.body).toEqual({ deviceId: 'phone-1' });
  expect(errors.filter((e) => !e.includes('401') && !e.includes('409'))).toEqual([]);
});

test('the approval wait stops when the sign-in page closes', async ({ page }) => {
  await page.clock.install();
  const { errors, calls } = await mockApi(page, {
    'POST /api/auth/pairing/redeem': { device: { id: 'phone-1', state: 'pending', level: 'prompts' } },
    'POST /api/auth/challenge': { status: 409, json: { error: 'waiting for approval' } },
  });
  await page.goto('/pair/abc123');
  await page.getByLabel('Device name').fill('Pixel');
  await page.getByRole('button', { name: 'Pair this device' }).click();
  await expect(
    page.getByText(/Now approve Pixel in Settings > Devices, on your computer or a trusted Control phone/),
  ).toBeVisible();
  // Back later: the sign-in page waits again, then the user leaves it.
  await page.goto('/#/login');
  await expect(page.getByText(/Now approve .* in Settings > Devices/)).toBeVisible();
  // Settings, not Stats: every call it makes is mocked, so no unmocked 404 lands in the error log at a random moment.
  await page.evaluate(() => (location.hash = '#/settings/appearance'));
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  const asked = () => calls.filter((c) => c.path === '/api/auth/challenge').length;
  const before = asked();
  await page.clock.fastForward(10_000);
  await page.waitForTimeout(300);
  expect(asked()).toBe(before);
  expect(errors.filter((e) => !e.includes('401') && !e.includes('409'))).toEqual([]);
});

test('the game is one iframe that survives leaving and coming back, and Restart game is the only reset', async ({
  page,
}) => {
  const { errors } = await mockApi(page);
  await page.route('https://aidle-digital.web.app/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<title>game</title><p>game</p>' }),
  );
  await page.goto('/#/game');
  const frame = page.locator('iframe[title="Game"]');
  await expect(frame).toHaveAttribute('src', 'https://aidle-digital.web.app/');
  await frame.evaluate((el) => ((el as HTMLIFrameElement & { mark?: number }).mark = 7));
  await page.keyboard.press('Alt+KeyV');
  await expect(page.getByRole('navigation', { name: 'Projects' })).toBeVisible();
  await expect(frame).toBeHidden();
  await page.keyboard.press('Alt+KeyV');
  await expect(frame).toBeVisible();
  expect(await frame.evaluate((el) => (el as HTMLIFrameElement & { mark?: number }).mark)).toBe(7);
  expect(errors).toEqual([]);
});

test('app settings and project settings', async ({ page }) => {
  const { errors, calls } = await mockApi(page, {
    'PATCH /api/settings': { ...config, activeTheme: 'dracula' },
    '/api/projects/ai-portal/worktrees': [{ path: '~/PycharmProjects/work/ai-portal', branch: 'main' }],
  });
  await page.goto('/#/settings/appearance');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await page
    .getByRole('group', { name: 'Theme' })
    .getByRole('button', { name: /Dracula/ })
    .click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dracula');
  expect(calls.find((c) => c.method === 'PATCH' && c.path === '/api/settings')?.body).toEqual({
    activeTheme: 'dracula',
  });
  await page.getByRole('navigation', { name: 'Settings areas' }).getByRole('link', { name: 'Sessions' }).click();
  await expect(page.getByLabel('Phone push: a session needs me')).toBeChecked();

  await page.goto('/#/settings/updates');
  const updates = page.getByRole('region', { name: 'Updates' });
  await expect(updates.getByText('shub 2026.10.1 is available')).toBeVisible();
  await expect(updates.getByRole('listitem').filter({ hasText: 'launcher: add shub doctor' })).toBeVisible();
  await expect(updates.getByLabel('Release channel')).toHaveValue('stable');
  await updates.getByRole('button', { name: 'Install 2026.10.1' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/api/updates/install')?.body).toEqual({ version: '2026.10.1' });
  await expect(updates.getByRole('button', { name: 'Roll back to 2026.9.0' })).toBeVisible();

  await page.goto('/#/settings/project/ai-portal');
  await expect(page.getByRole('heading', { name: 'Project settings' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('ai-portal');
  await expect(page.getByLabel('Group').locator('option')).toHaveText(['Work', 'Private', 'New group…']);
  await page.getByLabel('Group').selectOption('New group…');
  await page.getByLabel('New group name').fill('Side');
  await expect(page.getByLabel('Show worktree-start as Quick action')).toBeHidden();
  await page.getByText(/shown as Quick actions/).click();
  await expect(page.getByLabel('Show worktree-start as Quick action')).toBeChecked();
  await page.getByLabel('Show refine-ticket as Quick action').check();
  await page.getByLabel('Permission mode for refine-ticket').selectOption('locked');
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await expect
    .poll(
      () =>
        (calls.find((c) => c.method === 'PATCH') && calls.filter((c) => c.method === 'PATCH').at(-1)?.body) as {
          buttons?: unknown[];
        },
    )
    .toMatchObject({
      name: 'ai-portal',
      group: 'Side',
      buttons: [
        { skill: '/worktree-start' },
        { skill: '/refine-ticket', label: 'Refine ticket', lockDefaultMode: true },
      ],
    });

  const lastPatch = () => calls.filter((c) => c.method === 'PATCH').at(-1)?.body as { mainCheckout?: unknown };
  await page.getByLabel('Protect this folder as the main checkout').check();
  await expect(page.getByLabel('Branch')).toHaveValue('main');
  await expect.poll(lastPatch).toMatchObject({ mainCheckout: { branch: 'main', updateMinutes: 15 } });
  await page.getByLabel('Update every (minutes, 0 = never)').fill('30');
  await expect.poll(lastPatch).toMatchObject({ mainCheckout: { branch: 'main', updateMinutes: 30 } });
  await page.getByLabel('Protect this folder as the main checkout').uncheck();
  await expect.poll(lastPatch).toMatchObject({ mainCheckout: null });
  expect(errors).toEqual([]);
});

test('terminal settings send only the changed field and update the sample', async ({ page }) => {
  const { errors, calls } = await mockApi(page, {
    'PATCH /api/settings': {
      ...config,
      themes: [{ id: 'monokai', name: 'Monokai', builtIn: true, tokens: {}, terminal: { fontSize: 16 } }],
    },
  });
  await page.goto('/#/settings/appearance');
  const section = page.getByRole('region', { name: 'Terminal' });
  await expect(section.getByLabel('Size (px)')).toHaveValue('15');
  await section.getByLabel('Size (px)').fill('16');
  await section.getByLabel('Size (px)').press('Enter');
  await expect.poll(() => calls.find((c) => c.path === '/api/settings')?.body).toEqual({ terminal: { fontSize: 16 } });
  await expect(section.getByLabel('Font sample')).toHaveCSS('font-size', '16px');
  await section.getByRole('button', { name: 'Reset to defaults' }).click();
  await expect
    .poll(() => calls.filter((c) => c.path === '/api/settings').at(-1)?.body)
    .toEqual({ terminal: { fontSize: null } });
  expect(errors).toEqual([]);
});

test('own terminal settings stay in this browser and win over the shared ones', async ({ page }) => {
  const { errors, calls } = await mockApi(page, {
    '/api/config': {
      ...config,
      themes: [{ id: 'monokai', name: 'Monokai', builtIn: true, tokens: {}, terminal: { fontSize: 15 } }],
    },
  });
  await page.goto('/#/settings/appearance');
  const section = page.getByRole('region', { name: 'Terminal' });
  await section.getByRole('button', { name: 'This device only' }).click();
  await section.getByLabel('Size (px)').fill('11');
  await section.getByLabel('Size (px)').press('Enter');
  await expect(section.getByLabel('Font sample')).toHaveCSS('font-size', '11px');
  expect(await page.evaluate(() => localStorage.getItem('shub.terminal.device'))).toBe('{"fontSize":11}');
  await page.reload();
  await expect(section.getByLabel('Size (px)')).toHaveValue('11');
  await section.getByRole('button', { name: 'Reset to theme' }).click();
  await expect(section.getByLabel('Size (px)')).toHaveValue('15');
  await section.getByRole('button', { name: 'This theme' }).click();
  expect(await page.evaluate(() => localStorage.getItem('shub.terminal.device'))).toBeNull();
  expect(calls.filter((c) => c.path === '/api/settings')).toEqual([]);
  expect(errors).toEqual([]);
});

test('update dot on the user chip; read-only updates from a git checkout', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/');
  await expect(page.getByRole('link', { name: /Update available/ })).toBeVisible();

  const git = { current: '2026.10.0', channel: 'stable', managedBy: 'git', checkedAt: null };
  await mockApi(page, { '/api/updates': git });
  await page.goto('/#/settings/updates');
  await page.reload();
  const updates = page.getByRole('region', { name: 'Updates' });
  await expect(updates.getByText('git manages its updates')).toBeVisible();
  await expect(updates.getByRole('button', { name: /Install|Check now/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('settings > Sync shows the sync folder and how it is doing', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/settings/sync');
  const folder = page.getByRole('region', { name: 'Sync folder' });
  await expect(folder.getByText('Connected')).toBeVisible();
  await expect(folder.getByText(/42 items/)).toBeVisible();
  await expect(page.getByText('3 MB of transcripts on this machine.')).toBeVisible();
  await folder.getByText('How it works and how to set it up').click();
  await expect(folder.getByText(/a sync tool moves the folder/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('settings > Sync without a folder says nothing is shared and greys the switches', async ({ page }) => {
  const { errors } = await mockApi(page, { '/api/group/folder': { items: 0, conflicts: 0 } });
  await page.goto('/#/settings/sync');
  await expect(page.getByText('No folder set: nothing is shared with your other machines.')).toBeVisible();
  await expect(page.getByLabel('Themes')).toBeDisabled();
  expect(errors).toEqual([]);
});

test('settings saves the sync folder', async ({ page }) => {
  const { errors, calls } = await mockApi(page, {
    '/api/group/folder': { items: 0, conflicts: 0 },
    'POST /api/settings': { json: {} },
  });
  await page.goto('/#/settings/sync');
  await page.getByLabel('Folder on this machine').fill('~/Sync/shub');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/api/settings')?.body).toEqual({ syncFolder: '~/Sync/shub' });
  expect(errors).toEqual([]);
});

test('settings asks for the sync folder status every 10 s only while Sync is open', async ({ page }) => {
  await page.clock.install();
  const { errors, calls } = await mockApi(page);
  const polls = () => calls.filter((c) => c.path === '/api/group/folder').length;
  await page.goto('/#/settings/sessions');
  await expect(page.getByRole('heading', { name: 'Sessions', exact: true })).toBeVisible();
  await page.clock.runFor(25_000);
  expect(polls()).toBe(0);
  await page.goto('/#/settings/sync');
  await expect.poll(polls).toBe(1);
  await page.clock.runFor(10_000);
  await expect.poll(polls).toBe(2);
  expect(errors).toEqual([]);
});

test('a sync conflict shows as a badge and Settings > Sync, and picking a version resolves it', async ({ page }) => {
  const conflict = {
    key: 'config:terminal',
    ours: { hosts: [], deleted: false, body: { fontSize: 14 } },
    theirs: { hosts: ['Laptop'], deleted: false, body: { fontSize: 16 } },
  };
  const { errors, calls } = await mockApi(page, {
    '/api/group/conflicts': [conflict],
    'POST /api/group/resolve': { status: 204 },
  });
  await page.goto('/#/settings/sync');
  const section = page.getByRole('region', { name: 'Conflicts' });
  await expect(section.getByText('config:terminal')).toBeVisible();
  await section.getByRole('button', { name: 'Compare' }).click();
  const dialog = page.getByRole('dialog', { name: 'Two versions of config:terminal' });
  await expect(dialog.getByText('Laptop')).toBeVisible();
  await expect(dialog.getByText('14')).toBeVisible();
  await expect(dialog.getByText('16')).toBeVisible();
  await dialog.getByRole('button', { name: 'Take the other' }).click();
  await expect
    .poll(() => calls.find((c) => c.path === '/api/group/resolve')?.body)
    .toEqual({ key: 'config:terminal', pick: 'theirs' });
  expect(errors).toEqual([]);
});

test('settings: calls to action on top, search across all areas', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/settings');
  const attention = page.getByRole('region', { name: 'Needs attention' });
  await expect(attention.getByText('2026.10.1')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sessions', exact: true })).toBeVisible();

  await page.keyboard.press('/');
  await page.keyboard.type('push');
  await expect(page.getByLabel('Phone push: a session needs me')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Devices', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Appearance' })).toHaveCount(0);
  await expect(attention).toHaveCount(0);
  // Search reads the rendered text: a word only in a hint finds its card, other areas hide.
  await page.getByLabel('Search all settings').fill('sandboxes');
  await expect(page.getByRole('region', { name: 'Permission mode for new sessions' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeHidden();
  await expect(page.getByRole('region', { name: 'Devices', exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('settings-search')?.size ?? 0)).toBeGreaterThan(0);

  // A hit inside a folded part opens it; ending the search folds it again.
  await page.getByLabel('Search all settings').fill('letter spacing');
  await expect(page.getByLabel('Letter spacing (px)')).toBeVisible();
  await page.getByLabel('Search all settings').press('Escape');
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('settings-search')?.size)).toBe(0);
  await page.goto('/#/settings/appearance');
  await expect(page.getByLabel('Letter spacing (px)')).toBeHidden();
  await page.goto('/#/settings');
  await expect(page.getByRole('region', { name: 'Appearance' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Sessions', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('approval dialog and search', async ({ page }) => {
  const approval: Approval = {
    id: 'a1',
    requestedBy: 'session:s1',
    action: 'session.start',
    projectId: 'ai-portal',
    summary: 'Start a session in ai-portal (free prompt)',
    detail: 'Add this line to ~/.zshrc',
    createdAt: '2026-10-19T14:02:00Z',
    state: 'pending',
  };
  const { errors, calls } = await mockApi(page, {
    '/api/approvals': [approval],
    'POST /api/approvals/a1': { ...approval, state: 'rejected' },
    'POST /api/sessions': { status: 200, json: session },
  });
  await page.goto('/#/');
  const dialog = page.getByRole('dialog', { name: 'A session wants to start a new session' });
  await expect(dialog.getByText('Add this line to ~/.zshrc')).toBeVisible();
  await dialog.getByRole('button', { name: 'Reject' }).click();
  await expect(dialog).toBeHidden();
  expect(calls.find((c) => c.path === '/api/approvals/a1')?.body).toEqual({ approve: false });

  await page.keyboard.press('Alt+KeyK');
  const search = page.getByRole('dialog', { name: 'Search projects and sessions' });
  await expect(search.getByRole('option', { name: /street-tours/ })).toBeVisible();
  await page.keyboard.type('portal');
  await expect(search.getByText('Pinned')).toBeVisible();
  await expect(search.getByRole('option', { name: /ai-portal/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(search).toBeHidden();
  // Enter starts a session right away.
  await expect
    .poll(() => calls.find((c) => c.path === '/api/sessions' && c.body)?.body)
    .toMatchObject({ projectId: 'ai-portal', kind: 'claude' });

  // Adding a project lives in the search now.
  await page.keyboard.press('Alt+KeyK');
  await search.getByRole('option', { name: /Add a project/ }).click();
  await expect(page).toHaveURL(/#\/settings\/project\/new$/);
  expect(errors).toEqual([]);
});

test('first run import screen', async ({ page }) => {
  const { errors, calls } = await mockApi(page, {
    '/api/projects': [],
    '/api/projects/import': [
      {
        path: '/home/me/dotfiles',
        name: 'dotfiles',
        sessions: 96,
        lastUsedAt: new Date().toISOString(),
        suggested: 'pinned',
        resolvedIcon: { kind: 'github' },
      },
    ],
  });
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Pick your projects' })).toBeVisible();
  await expect(page.getByLabel('Add dotfiles')).toBeChecked();
  await expect(page.getByLabel('Group for dotfiles').locator('option')).toHaveText(['Work', 'New group…']);
  await page.getByLabel('Group for dotfiles').selectOption('New group…');
  await page.getByLabel('New group for dotfiles').fill('Side');
  await page.getByLabel('New group for dotfiles').press('Tab');
  await expect(page.getByLabel('Group for dotfiles')).toHaveValue('Side');
  await page.getByRole('button', { name: 'Add 1 project' }).click();
  await expect
    .poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/projects')?.body)
    .toMatchObject({
      name: 'dotfiles',
      group: 'Side',
    });
  expect(errors).toEqual([]);
});

test('first run without Claude history explains the words and leads with Add a folder', async ({ page }) => {
  const { errors } = await mockApi(page, { '/api/projects': [], '/api/projects/import': [] });
  await page.goto('/#/');
  await expect(page.getByText('A project is a folder you run Claude in.')).toBeVisible();
  await expect(page.getByText('No Claude history yet: point shub at any code folder.')).toBeVisible();
  await page.getByRole('button', { name: 'Add a folder' }).click();
  await expect(page).toHaveURL(/#\/settings\/project\/new$/);
  expect(errors).toEqual([]);
});

test('add a project by cloning a GitHub repository into private or work', async ({ page }) => {
  const { errors, calls } = await mockApi(page, {
    '/api/projects/clone': {
      root: '/home/me/code',
      folders: ['private', 'work'],
      repos: [{ name: 'me/shub', url: 'https://github.com/me/shub' }],
    },
    'POST /api/projects/clone': { path: '/home/me/code/work/shub' },
    'POST /api/projects': { ...project, id: 'shub', name: 'shub' },
  });
  await page.goto('/#/settings/project/new');
  await page.getByRole('button', { name: 'GitHub' }).click();
  await page.getByLabel('Repository').fill('https://github.com/me/shub');
  await page.getByRole('button', { name: 'work', exact: true }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('shub');
  await page.locator('form').getByRole('button', { name: 'Add project' }).click();
  await expect
    .poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/projects/clone')?.body)
    .toEqual({ url: 'https://github.com/me/shub', folder: 'work', name: 'shub' });
  await expect
    .poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/projects')?.body)
    .toMatchObject({ name: 'shub', path: '/home/me/code/work/shub' });
  expect(errors).toEqual([]);
});

test('no project open: quickstart steps; the empty sidebar offers Add project', async ({ page }) => {
  const { errors } = await mockApi(page, {
    '/api/projects': [dormant],
    '/api/config': { ...config, projects: [], groups: [] },
  });
  await page.goto('/#/p/none');
  await expect(page.getByText('Press New session.')).toBeVisible();
  await expect(page.getByText('a Claude not tied to a project, optional')).toBeVisible();
  await expect(page.getByText('Press Alt ? for all shortcuts.')).toBeVisible();
  await page.getByRole('button', { name: 'Add project', exact: true }).click();
  await expect(page).toHaveURL(/#\/settings\/project\/new$/);
  // The global Claude is optional, and the drawer says so.
  await page.keyboard.press('Alt+KeyG');
  await expect(page.getByText('Optional: a general Claude, not tied to a project.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a project without sessions explains what a session is', async ({ page }) => {
  const { errors } = await mockApi(page, { '/api/sessions': [] });
  await page.goto('/#/p/ai-portal');
  await expect(page.getByText(/A session is Claude Code running in this project's folder/)).toBeVisible();
  await expect(page.getByText(/Start one here or press Alt N\./)).toBeVisible();
  expect(errors).toEqual([]);
});

test('login with a wrong token tells where to find it, without markdown backticks', async ({ page }) => {
  const { errors } = await mockApi(page, {
    '/api/config': { status: 401, json: { error: 'login required' } },
    'POST /api/auth/bootstrap': { status: 401, json: { error: 'bad token' } },
  });
  await page.goto('/#/');
  await expect(page.getByText(/Run shub token in a terminal/)).toBeVisible();
  await page.getByLabel('Access token').fill('nope');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/Wrong token\. Print it again with shub token/)).toBeVisible();
  await expect(page.locator('body')).not.toContainText('`');
  expect(errors.filter((e) => !e.includes('401'))).toEqual([]);
});

test('the pairing form says a code is needed away from the host', async ({ page }) => {
  const { errors } = await mockApi(page, { '/api/config': { status: 401, json: { error: 'login required' } } });
  // Open the page under another host name: the form then asks for a pairing code, not the host token.
  await page.route('http://shub.test/**', (r) =>
    r
      .fetch({ url: r.request().url().replace('http://shub.test', 'http://127.0.0.1:4791') })
      .then((res) => r.fulfill({ response: res })),
  );
  await page.goto('http://shub.test/#/login');
  await expect(
    page.getByText('Not on the machine that runs shub? You need a pairing code, not the token.'),
  ).toBeVisible();
  expect(errors.filter((e) => !e.includes('401'))).toEqual([]);
});

const showTerminal = async (page: Page) => {
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Show terminal' }).click();
};

test('phone answers a single-select question with one tap', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const summary = 'Open it how? (Worktree / Checkout)';
  const asking = {
    ...session,
    status: 'needs-you',
    pendingPermission: {
      tool: 'AskUserQuestion',
      summary,
      questions: [{ question: 'Open it how?', multiSelect: false, options: ['Worktree', 'Checkout'] }],
    },
  };
  const { errors, calls } = await mockApi(page, { '/api/sessions': [asking] });
  await page.goto('/#/');
  await page.getByRole('group', { name: 'Answer' }).getByRole('button', { name: 'Checkout' }).click();
  await expect
    .poll(() => calls.find((c) => c.path === '/api/sessions/s1/answer')?.body)
    .toEqual({ summary, answers: [{ picked: [1] }] });
  expect(errors).toEqual([]);
});

test('a link in a question opens in a new tab and does not answer it', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.route('https://example.com/**', (route) => route.fulfill({ body: 'ok' }));
  const questions = [
    {
      question: 'Merge the PR (https://example.com/pull/5)?',
      multiSelect: false,
      options: ['Yes', 'No'],
      descriptions: ['See [the notes](https://example.com/notes).', ''],
    },
  ];
  const asking = {
    ...session,
    status: 'needs-you',
    pendingPermission: { tool: 'AskUserQuestion', summary: 'Merge?', questions },
  };
  const { errors, calls } = await mockApi(page, { '/api/sessions': [asking] });
  await page.goto('/#/');
  const form = page.getByRole('group', { name: 'Answer' });
  for (const name of ['https://example.com/pull/5', 'the notes']) {
    const opened = context.waitForEvent('page');
    await form.getByRole('link', { name }).click();
    await (await opened).close();
  }
  expect(calls.filter((c) => c.path === '/api/sessions/s1/answer')).toEqual([]);
  await form.getByRole('button', { name: /^Yes/ }).click({ position: { x: 5, y: 5 } });
  await expect.poll(() => calls.some((c) => c.path === '/api/sessions/s1/answer')).toBe(true);
  expect(errors).toEqual([]);
});

test('phone: a message to a paused session goes through the server, which wakes it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors, calls } = await mockApi(page, {
    '/api/sessions': [{ ...session, status: 'paused' }],
    '/api/sessions/s1/messages': [{ id: 'm1', role: 'assistant', text: 'Done for today.' }],
  });
  await page.goto('/#/p/ai-portal/s1');
  await expect(page.getByText('This session is paused. A message wakes it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
  await page.getByLabel('Message to Claude').fill('Good morning');
  await page.screenshot({ path: 'test-results/wake-phone.png' });
  await page.getByRole('button', { name: 'Send' }).click();
  await expect
    .poll(() => calls.find((c) => c.path === '/api/sessions/s1/paste')?.body)
    .toEqual({ text: 'Good morning', submit: true });
  expect(errors).toEqual([]);
});

for (const [view, width] of [
  ['phone overview', 390],
  ['phone chat', 390],
  ['desktop bot chat', 1280],
] as const)
  test(`${view} shows a long question, labels and descriptions in full`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const question = `Which way? ${'This sentence makes the question long. '.repeat(8)}End of question.`;
    const label = `Worktree ${'with a very long label '.repeat(5)}end`;
    const bot = view === 'desktop bot chat';
    const asking = {
      ...session,
      ...(bot && { name: 'Ada', bot: 'ada' }),
      status: 'needs-you',
      pendingPermission: {
        tool: 'AskUserQuestion',
        summary: `${question.slice(0, 199)}…`,
        questions: [
          {
            question,
            multiSelect: false,
            options: [label, 'Checkout'],
            descriptions: ['Keeps the main checkout untouched.', ''],
          },
        ],
      },
    };
    const { errors } = await mockApi(page, {
      '/api/sessions': [asking],
      ...(bot && {
        '/api/bots': [{ slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 }],
        'POST /api/bots/ada/wake': { status: 200, json: asking },
        '/api/bots/ada/desk': { desk: null },
      }),
    });
    await page.goto(bot ? '/#/p/ai-portal' : view === 'phone chat' ? '/#/p/ai-portal/s1' : '/#/');
    if (bot) await openBotChat(page);
    const form = page.getByRole('group', { name: 'Answer', exact: true });
    await expect(form.getByText(question)).toBeVisible();
    await expect(form.getByRole('button', { name: /Worktree.*end Keeps the main checkout untouched\./ })).toBeVisible();
    await expect(page.getByText(`${question.slice(0, 199)}…`)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `test-results/askq-${view.replaceAll(' ', '-')}.png` });
    expect(errors).toEqual([]);
  });

for (const [view, width] of [
  ['phone', 390],
  ['desktop', 1280],
] as const)
  test(`${view}: the typing bubble tells what runs and stops the turn`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const busy = {
      ...session,
      name: 'Ada',
      bot: 'ada',
      status: 'working',
      statusSince: new Date(Date.now() - 754_000).toISOString(),
      pendingPermission: null,
      activity: 'Run the tests',
      agents: [{ id: 'a1', type: 'Explore', activity: 'Searching the files' }],
      tasks: [{ id: 'b1', type: 'shell', text: 'Search the old logs for the error' }],
    };
    const { errors, calls } = await mockApi(page, {
      '/api/sessions': [busy],
      '/api/bots': [{ slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 }],
      'POST /api/bots/ada/wake': { status: 200, json: busy },
    });
    // The phone opens the session's chat itself, the desktop the bot's page.
    await page.goto(view === 'phone' ? '/#/p/ai-portal/s1' : '/#/p/ai-portal');
    if (view === 'desktop') await openBotChat(page);
    const dots = page.getByRole('button', { name: /What is (Ada|Claude) doing/ });
    await expect(dots).toContainText(/12:\d\d/);
    await expect(page.getByText('Run the tests')).toHaveCount(0);
    await dots.click();
    await expect(page.getByText('Run the tests')).toBeVisible();
    await expect(page.getByText('Shell: Search the old logs for the error')).toBeVisible();
    await expect(page.getByText('Helper (Explore): Searching the files')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `test-results/typing-${view}.png` });
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.poll(() => calls.some((c) => c.method === 'POST' && c.path === '/api/sessions/s1/stop')).toBe(true);
    expect(errors).toEqual([]);
  });

test('phone answers a two-question form with options and own text in one request', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const asking = {
    ...session,
    status: 'needs-you',
    pendingPermission: {
      tool: 'AskUserQuestion',
      summary: 'Q1? (A / B) +1 more',
      questions: [
        { question: 'Q1?', multiSelect: false, options: ['A', 'B'] },
        { question: 'Q2?', multiSelect: true, options: ['X', 'Y', 'Z'] },
      ],
    },
  };
  const { errors, calls } = await mockApi(page, { '/api/sessions': [asking] });
  await page.goto('/#/');
  const form = page.getByRole('group', { name: 'Answer' });
  await form.getByRole('button', { name: 'B', exact: true }).click();
  await form.getByRole('button', { name: /X/ }).click();
  await form.getByRole('button', { name: /Z/ }).click();
  await form.getByRole('textbox', { name: 'Your own answer' }).fill('W 1');
  await form.getByRole('button', { name: 'Send answers' }).click();
  await expect
    .poll(() => calls.find((c) => c.path === '/api/sessions/s1/answer')?.body)
    .toEqual({ summary: 'Q1? (A / B) +1 more', answers: [{ picked: [1] }, { picked: [0, 2], other: 'W 1' }] });
  expect(calls.filter((c) => c.path === '/api/sessions/s1/keys')).toEqual([]);
  expect(errors).toEqual([]);
});

test('a refused answer says why', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const summary = 'Which?';
  const questions = [{ question: summary, multiSelect: false, options: ['One', 'Two'] }];
  const asking = { ...session, pendingPermission: { tool: 'AskUserQuestion', summary, questions } };
  await mockApi(page, { '/api/sessions': [asking] });
  await page.route('**/api/sessions/s1/answer', (r) =>
    r.fulfill({ status: 409, json: { error: 'Not on screen: answer in the terminal' } }),
  );
  await page.goto('/#/');
  await page.getByRole('group', { name: 'Answer' }).getByRole('button', { name: 'One' }).click();
  // Below the buttons and as a toast: a small card may have the first one scrolled away.
  await expect(page.getByText('Not on screen: answer in the terminal')).toHaveCount(2);
});

test('phone overview answers a permission', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const asking = { ...session, pendingPermission: { tool: 'Bash', summary: 'pytest core/tests' } };
  const { errors, calls } = await mockApi(page, { '/api/sessions': [asking] });
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Needs you · 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Yes', exact: true }).click();
  await expect.poll(() => calls.find((c) => c.path === '/api/sessions/s1/keys')?.body).toEqual({ keys: ['1'] });
  await page.getByRole('link', { name: 'Open', exact: true }).click();
  await showTerminal(page); // Claude sessions open as a chat on the phone
  await expect(page.getByRole('group', { name: 'Quick keys' })).toBeVisible();
  await page.getByLabel('Message to Claude').fill('go on');
  await page.getByLabel('Message to Claude').press('Enter');
  await expect
    .poll(() => calls.filter((c) => c.path === '/api/sessions/s1/keys').at(-1)?.body)
    .toEqual({ keys: ['go on', 'Enter'] });
  expect(errors).toEqual([]);
});

test('the phone never shows the game', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await mockApi(page, { '/api/sessions': [session] });
  await page.goto('/#/game');
  await expect(page.getByRole('heading', { name: 'Needs you · 1' })).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('phone runs a command Claude handed over after a second tap', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const other = { ...session, id: 's2', name: 'Other one' };
  const pendingCommands = [{ command: 'cd ~ && git pull' }, { command: 'make', session: 's2' }];
  const handing = { ...session, status: 'needs-you', pendingCommands };
  const { errors, calls } = await mockApi(page, { '/api/sessions': [handing, other] });
  let events: { send(m: string): void } | undefined;
  await page.routeWebSocket('**/api/events', (ws) => {
    events = ws;
    ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
  });
  await page.goto('/#/');
  await expect(page.getByText('▶ 2 commands').first()).toBeVisible();
  await page.getByRole('link', { name: 'Open', exact: true }).first().click();
  const chip = page.getByRole('region', { name: 'Commands from Claude' });
  await expect(chip.locator('code')).toHaveText(['cd ~ && git pull', 'make']);
  await expect(chip.getByText('Runs in Other one')).toBeVisible();
  await expect(chip.getByRole('button', { name: 'Run in Other one' })).toBeVisible();
  await chip.getByRole('button', { name: 'Run in session' }).click();
  expect(calls.some((c) => c.path === '/api/sessions/s1/command')).toBe(false);
  // Claude hands over another list between the taps: the first tap no longer counts.
  const changed = [{ command: 'rm -rf build' }, ...pendingCommands];
  events!.send(JSON.stringify({ type: 'session.updated', session: { ...handing, pendingCommands: changed } }));
  await expect(chip.locator('code')).toHaveText(['rm -rf build', 'cd ~ && git pull', 'make']);
  await expect(chip.getByRole('button', { name: 'Tap again to run' })).toHaveCount(0);
  await chip.getByRole('button', { name: 'Run in session' }).first().click();
  await chip.getByRole('button', { name: 'Tap again to run' }).click();
  await expect
    .poll(() => calls.find((c) => c.path === '/api/sessions/s1/command')?.body)
    .toEqual({ index: 0, command: 'rm -rf build', action: 'run' });
  expect(errors).toEqual([]);
});

test('Copy says Copied only when the clipboard took the command', async ({ page }) => {
  const pendingCommands = [{ command: 'make' }];
  const { errors } = await mockApi(page, { '/api/sessions': [{ ...session, pendingCommands }] });
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('Clipboard blocked'));
  });
  await page.goto('/#/p/ai-portal/s1');
  await page.getByRole('region', { name: 'Commands from Claude' }).getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByText('Clipboard blocked')).toBeVisible();
  expect(await page.locator('.toast').allInnerTexts()).not.toContain('Copied'); // no retry: it would wait it out
  expect(errors).toEqual([]);
});

test('theme editor blinks the colour you point at in the preview', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/settings/theme/new');
  const side = page.locator('.p-side');
  const bg = () => side.evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect.poll(bg).toBe('rgb(46, 46, 53)');
  await page.getByLabel('Pick Sidebar and menus', { exact: true }).hover();
  // Base panel #2e2e35 pulses towards its inverse, so it leaves the real colour.
  await expect.poll(bg).not.toBe('rgb(46, 46, 53)');
  await page.mouse.move(0, 0);
  await expect(page.locator('.preview')).not.toHaveClass(/flashing/);
  await expect.poll(bg).toBe('rgb(46, 46, 53)');
  // Terminal colours are their own tokens and blink in the preview's terminal too.
  const red = () =>
    page
      .locator('.t-red')
      .first()
      .evaluate((el) => getComputedStyle(el).color);
  const before = await red();
  await page.getByLabel('Pick Red', { exact: true }).hover();
  await expect.poll(red).not.toBe(before);
  await page.screenshot({ path: 'test-results/theme-editor.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('theme editor saves the terminal look with the theme and shows it in the preview', async ({ page }) => {
  const { errors, calls } = await mockApi(page, { 'PUT /api/themes/my-theme': {}, 'PATCH /api/settings': config });
  await page.goto('/#/settings/theme/new');
  await page.getByLabel('Name', { exact: true }).fill('My theme');
  const group = page.locator('details.group', { has: page.locator('summary', { hasText: /^Terminal$/ }) });
  await group.getByLabel('Font', { exact: true }).fill("'IBM Plex Mono'");
  await group.getByLabel('Font', { exact: true }).press('Tab');
  await group.getByLabel('Size (px)').fill('16');
  await group.getByLabel('Size (px)').press('Tab');
  await expect(page.locator('.p-term')).toHaveCSS('font-size', '16px');
  await page.getByRole('button', { name: 'Save and use' }).click();
  await expect
    .poll(() => calls.find((c) => c.path === '/api/themes/my-theme')?.body)
    .toMatchObject({ name: 'My theme', terminal: { fontFamily: "'IBM Plex Mono'", fontSize: 16 } });
  expect(errors).toEqual([]);
});

test('contrast ratio follows WCAG', () => {
  expect(contrastRatio('#000', '#fff')).toBeCloseTo(21, 1);
  expect(contrastRatio('#f8f8f2', '#272822')!).toBeGreaterThan(4.5);
  expect(contrastRatio('#777777', '#ffffff')!).toBeCloseTo(4.48, 1);
  expect(contrastRatio('var(--x)', '#fff')).toBeNull();
});

test('a selection Claude copies with OSC 52 lands in the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { errors } = await mockApi(page);
  let replies = 0;
  // As tmux forwards it: empty selection field, base64 of UTF-8. The `?` read request must stay unanswered.
  const b64 = Buffer.from('Opus · Claude\n').toString('base64');
  await page.routeWebSocket('**/api/terminals/**', (ws) => {
    ws.onMessage((m) => typeof m === 'string' && m.includes('\u001b]52') && replies++);
    ws.send(`\u001b]52;;${b64}\u0007\u001b]52;c;?\u0007`);
  });
  await page.goto('/#/p/ai-portal/s1');
  await expect(page.locator('.xterm')).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Opus · Claude\n');
  expect(replies).toBe(0);
  expect(errors).toEqual([]);
});

test("a session's terminal and second Claude are panes in its control center, not sidebar rows", async ({ page }) => {
  const shell: Session = { ...session, id: 'sh1', kind: 'shell', name: 'shell', status: 'your-turn', parentId: 's1' };
  const second: Session = { ...session, id: 's2', name: 'Second Claude', status: 'working', parentId: 's1' };
  const { errors, calls } = await mockApi(page, {
    '/api/sessions': [{ ...session, status: 'your-turn' }, second],
    'POST /api/sessions': { status: 200, json: shell },
  });
  await page.goto('/#/p/ai-portal/s1');
  const nav = page.getByRole('navigation');
  await expect(page.getByRole('tab', { name: 'MR 2136 review' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Second Claude' })).toBeVisible();
  await expect(nav.getByRole('link', { name: /Second Claude/ })).toHaveCount(0);
  // The pane that works shows on the session's row.
  await expect(nav.getByRole('link', { name: /MR 2136 review/ })).toHaveAttribute('title', /working/);

  // Closing the session asks first, because its panes end with it; closing a pane does not.
  await page.getByRole('button', { name: 'Close MR 2136 review' }).click();
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText('Close MR 2136 review and its pane?');
  await expect(ask).toContainText('Second Claude (working)');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);

  await page.getByRole('button', { name: /^New/ }).click();
  await page.getByRole('menuitem', { name: 'Terminal in this session' }).click();
  await expect(page.getByRole('tab', { name: 'shell' })).toHaveAttribute('aria-selected', 'true');
  const start = calls.find((c) => c.method === 'POST' && c.path === '/api/sessions');
  expect(start?.body).toEqual({ projectId: 'ai-portal', kind: 'shell', parentId: 's1' });
  expect(errors).toEqual([]);
});

test('the Worktrees dialog finds a worktree and opens a terminal in it as its own tab', async ({ page }) => {
  const path = '/home/chris/PycharmProjects/work/ai-portal/.claude/worktrees/2200';
  const shell: Session = { ...session, id: 'sh1', kind: 'shell', name: 'Terminal · 2200', cwd: path, parentId: null };
  const { errors, calls } = await mockApi(page, { 'POST /api/sessions': { status: 200, json: shell } });
  await page.goto('/#/p/ai-portal/s1');
  await page.getByRole('button', { name: 'Worktrees', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Worktrees of ai-portal' });
  await expect(dialog.getByText('feature/#2200-api')).toBeVisible();
  await dialog.getByLabel('Search').fill('nothing like it');
  await expect(dialog.getByText('No worktree matches.')).toBeVisible();
  await dialog.getByLabel('Search').fill('2200');
  await dialog.getByRole('button', { name: 'Terminal in 2200' }).click();
  await expect(dialog).toBeHidden();
  const start = calls.find((c) => c.method === 'POST' && c.path === '/api/sessions');
  expect(start?.body).toMatchObject({ projectId: 'ai-portal', kind: 'shell', cwd: path });
  expect(errors).toEqual([]);
});

test('worktrees of closed sessions fold under their own row in the project', async ({ page }) => {
  const path = '/home/chris/PycharmProjects/work/ai-portal/.claude/worktrees/review-3600';
  const { errors } = await mockApi(page, {
    '/api/worktrees/children': [
      {
        projectId: 'ai-portal',
        path,
        name: 'review-3600',
        branch: '',
        state: 'detached',
        lastCommitAt: null,
        originSessionId: 'closed-session',
        conversation: null,
        busy: false,
      },
    ],
  });
  await page.goto('/#/p/ai-portal/s1');
  const row = page.getByRole('button', { name: 'Orphaned worktrees 1 worktree' });
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: /review-3600/ })).toBeHidden();
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: /review-3600/ })).toBeVisible();
  await page.getByRole('button', { name: /review-3600/ }).hover();
  await page.getByRole('button', { name: 'Menu for review-3600' }).click();
  await expect(page.getByRole('menuitem', { name: 'Close worktree' })).toBeVisible();
  await page.keyboard.press('Escape');
  await row.hover();
  await page.getByRole('button', { name: 'Clean up all' }).click();
  await expect(page.getByRole('dialog', { name: /Close 1 orphaned worktree\?/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('worktrees a session created sit under it; a click resumes the conversation there', async ({ page }) => {
  const base = '/home/chris/PycharmProjects/work/ai-portal/.claude/worktrees';
  const child = (name: string, over: object) => ({
    projectId: 'ai-portal',
    path: `${base}/${name}`,
    name,
    branch: '',
    state: 'detached',
    lastCommitAt: null,
    originSessionId: 's1',
    conversation: null,
    busy: false,
    ...over,
  });
  const conversation = '0b0e4c2a-6a39-4d55-9f7e-0c6a1d2c3b4a';
  const children = [
    child('review-3445', { conversation }),
    child('review-3548', { busy: true }),
    child('review-3511', { state: 'merged' }),
  ];
  const resumed: Session = { ...session, id: 's2', name: 'review-3445', cwd: `${base}/review-3445` };
  const { errors, calls } = await mockApi(page, {
    '/api/worktrees/children': children,
    'POST /api/sessions': { status: 200, json: resumed },
    '/api/sessions/s2/services': [],
  });
  await page.goto('/#/p/ai-portal/s1');
  // Folded under the session until opened.
  await expect(page.getByRole('button', { name: /review-3445/ })).toBeHidden();
  await page.getByRole('button', { name: '3 worktrees' }).click();
  await expect(page.getByRole('button', { name: /review-3445/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /review-3548/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: /review-3511/ })).toContainText('merged');
  await page.getByRole('button', { name: /review-3445/ }).click();
  // The click only queues the request, so wait for it to land.
  await expect
    .poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/sessions')?.body)
    .toEqual({
      projectId: 'ai-portal',
      kind: 'claude',
      cwd: `${base}/review-3445`,
      name: 'review-3445',
      resumeClaudeSessionId: conversation,
    });
  await expect(page).toHaveURL(/#\/p\/ai-portal\/s2$/);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/');
  // The resumed session now runs in review-3445, so only the other two are dormant.
  await page.getByText(/^More · /).click(); // quiet rows fold into one section
  await expect(page.getByRole('heading', { name: 'Worktrees · 2' })).toBeVisible();
  await expect(page.getByRole('button', { name: /ai-portal · review-3511/ })).toContainText('merged');
  expect(errors).toEqual([]);
});

test('a terminal tab opens with Alt Shift T and starts Claude where it was cd-ed to, typed or clicked', async ({
  page,
}) => {
  const shell: Session = {
    ...session,
    id: 'sh1',
    kind: 'shell',
    name: 'Terminal 1',
    status: 'your-turn',
    parentId: null,
  };
  const here: Session = {
    ...session,
    id: 's9',
    name: 'Session 9',
    cwd: '/home/chris/PycharmProjects/work/ai-portal/web',
  };
  const { errors, calls } = await mockApi(page, {
    'POST /api/sessions': { status: 200, json: shell },
    'POST /api/sessions/sh1/claude-here': { status: 200, json: here },
    '/api/sessions/s8/services': [],
    '/api/sessions/s9/services': [],
  });
  let events: { send(m: string): void } | undefined;
  await page.routeWebSocket('**/api/events', (ws) => {
    events = ws;
    ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
  });
  await page.goto('/#/p/ai-portal/s1');
  await expect(page.getByRole('tab', { name: 'MR 2136 review' })).toBeVisible();
  await page.keyboard.press('Alt+Shift+t');
  await expect(page.getByRole('tab', { name: 'Terminal 1' })).toHaveAttribute('aria-selected', 'true');
  const start = calls.find((c) => c.method === 'POST' && c.path === '/api/sessions');
  expect(start?.body).toEqual({ projectId: 'ai-portal', kind: 'shell' });

  // `claude` typed in the terminal: the server says which terminal started it, and its open tab follows.
  const typed: Session = { ...here, id: 's8', name: 'Session 8' };
  events!.send(JSON.stringify({ type: 'session.started', session: typed, from: 'sh1' }));
  await expect(page.getByRole('tab', { name: 'Session 8' })).toHaveAttribute('aria-selected', 'true');

  await page
    .getByRole('navigation')
    .getByRole('link', { name: /Terminal 1/ })
    .click();
  await page.getByRole('button', { name: 'Start Claude here' }).click();
  await expect(page.getByRole('tab', { name: 'Session 9' })).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});

test('active group keeps a project for 10 minutes after its last session closes', async ({ page }) => {
  const mocks: Record<string, unknown> = {
    '/api/config': { ...config, activeGroup: true },
    'PATCH /api/settings': { ...config, activeGroup: false },
  };
  const { errors } = await mockApi(page, mocks);
  let events: { send(m: string): void } | undefined;
  await page.routeWebSocket('**/api/events', (ws) => {
    events = ws;
    ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
  });
  await page.clock.install();
  await page.goto('/#/p/ai-portal/s1');
  const activeGroup = page.getByRole('region', { name: 'Active' });
  await expect(activeGroup.getByRole('group', { name: 'ai-portal' })).toBeVisible();
  await expect(activeGroup.getByRole('group', { name: 'street-tours' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Work', exact: true })).toHaveCount(0); // the switch hides the normal groups

  events!.send(JSON.stringify({ type: 'session.closed', sessionId: 's1' }));
  mocks['/api/sessions'] = [];
  await page.clock.runFor(500); // the closing fade drops the session after 400 ms
  await expect(activeGroup.getByTitle(/Leaves the Active group in \d+:\d\d$/)).toBeVisible();
  await page.clock.fastForward('09:00');
  await expect(activeGroup.getByTitle(/Leaves the Active group in [01]:\d\d$/)).toBeVisible();
  // The fake clock may restart on reload, so only check the countdown is still there, then run past any grace.
  await page.reload();
  await expect(activeGroup.getByTitle(/Leaves the Active group in \d+:\d\d$/)).toBeVisible();
  await page.clock.fastForward('10:01');
  await expect(activeGroup.getByRole('group', { name: 'ai-portal' })).toHaveCount(0);
  await expect(activeGroup.getByText('Nothing here')).toBeVisible();
  await page.getByRole('group', { name: 'Show projects' }).getByRole('button', { name: 'All' }).click();
  await expect(page.getByRole('region', { name: 'Work', exact: true })).toBeVisible();
  await expect(activeGroup).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the tab bar + menu starts a session, a terminal or a project button; the tab ✕ closes', async ({ page }) => {
  const other: Session = { ...session, id: 's2', name: 'Docs pass', status: 'your-turn' };
  const { errors, calls } = await mockApi(page, {
    '/api/sessions': [session, other],
    '/api/sessions/s2/services': [],
  });
  await page.goto('/#/p/ai-portal/s2');
  await expect(page.getByRole('heading', { name: 'ai-portal', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'Close Docs pass' }).click();
  await expect.poll(() => calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/sessions/s2']);

  await page.getByRole('button', { name: 'New', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'New in ai-portal' });
  await expect(menu.getByRole('menuitem')).toHaveText([
    /New Claude session/,
    /New terminal/,
    /Claude in this session/,
    /Terminal in this session/,
    /Worktree start…/,
  ]);
  await menu.getByRole('menuitem', { name: /New terminal/ }).click();
  await expect(menu).toHaveCount(0);
  const start = calls.find((c) => c.method === 'POST' && c.path === '/api/sessions');
  expect(start?.body).toEqual({ projectId: 'ai-portal', kind: 'shell' });

  expect(errors).toEqual([]);
});

test("a quick switch never shows the previous session's containers", async ({ page }) => {
  const other: Session = { ...session, id: 's2', name: 'Docs pass', status: 'your-turn' };
  const container = (name: string) => ({
    id: name,
    name,
    project: 'ai-portal',
    workingDir: project.path,
    image: name,
    kind: 'other',
    state: 'running',
    status: 'Up 1 minute',
    ports: [],
  });
  const { errors } = await mockApi(page, {
    '/api/sessions': [session, other],
    '/api/sessions/s2/services': [container('docs-web')],
    '/api/services/docs-web/logs': { lines: [] },
  });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let asked!: () => void;
  const s1Asked = new Promise<void>((r) => (asked = r));
  // MR 2136 review's containers answer late, after the switch to Docs pass.
  await page.route('**/api/sessions/s1/services', async (r) => {
    asked();
    await held;
    await r.fulfill({ json: [container('review-web')] });
  });
  await page.goto('/#/p/ai-portal/s1');
  await page.keyboard.press('Alt+KeyD');
  await s1Asked;
  await page.goto('/#/p/ai-portal/s2');
  await expect(page.getByText('Docs pass').first()).toBeVisible();
  await page.keyboard.press('Alt+KeyD');
  await expect(page.getByText('docs-web').first()).toBeVisible();
  release();
  await page.waitForTimeout(500);
  await expect(page.getByText('docs-web').first()).toBeVisible();
  await expect(page.getByText('review-web')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('update curtain stays opaque until the reloaded page has its data', async ({ page }) => {
  const { errors } = await mockApi(page);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/sessions', async (r) => {
    await held;
    await r.fallback();
  });
  await page.addInitScript(() => sessionStorage.setItem('shub-updated', '2026.10.1'));
  await page.goto('/#/');
  const curtain = page.locator('.curtain');
  await page.waitForTimeout(300);
  await expect(curtain).toHaveClass(/shown/);
  expect(await curtain.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');

  release();
  await expect(curtain).not.toHaveClass(/shown/);
  await expect(page.getByText('Updated to shub 2026.10.1.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('the update toast shows the release notes since the replaced version', async ({ page }) => {
  const { errors } = await mockApi(page, {
    '/api/updates': {
      ...(API['/api/updates'] as object),
      current: '2026.10.2',
      last: {
        at: '2026-10-21T10:00:00Z',
        from: '2026.10.0',
        to: '2026.10.2',
        ok: true,
        message: 'Updated to 2026.10.2.',
      },
    },
    '/api/updates/changelog': [
      {
        version: '2026.10.2',
        publishedAt: '2026-10-21T09:00:00Z',
        notes: '### Fixes\n\n- terminal: keep the scroll position',
      },
      {
        version: '2026.10.1',
        publishedAt: '2026-10-20T09:00:00Z',
        notes: '### Features\n\n- launcher: add shub doctor',
      },
      {
        version: '2026.10.0',
        publishedAt: '2026-10-19T09:00:00Z',
        notes: '### Features\n\n- already installed before',
      },
    ],
  });
  await page.addInitScript(() => sessionStorage.setItem('shub-updated', '2026.10.2'));
  await page.goto('/#/');
  const toast = page.locator('.toast').filter({ hasText: 'Updated to shub 2026.10.2.' });
  await expect(toast.getByRole('listitem').filter({ hasText: 'terminal: keep the scroll position' })).toBeVisible();
  await expect(toast.getByRole('listitem').filter({ hasText: 'launcher: add shub doctor' })).toBeVisible();
  await expect(toast).not.toContainText('already installed before');
  expect(errors).toEqual([]);
});

test('a tab menu parks the session with a background check', async ({ page }) => {
  const { errors, calls } = await mockApi(page);
  await page.goto('/#/p/ai-portal/s1');
  await page.getByRole('tablist').getByRole('button', { name: 'Menu for MR 2136 review' }).click();
  await page.getByRole('menuitem', { name: 'Wait for…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Wait for…' });
  await dialog.getByLabel('Waiting for').fill("Kai's answer on MR !2213");
  await dialog.getByLabel('How should shub check it happened?').fill('Has Kai commented on MR !2213 in ai/ai-portal?');
  await dialog.getByLabel('Check every').selectOption('60');
  await dialog.getByLabel('When it happened').selectOption('send');
  await dialog
    .getByLabel('Prompt', { exact: true })
    .fill('Kai answered: {summary}. Verify it, then address his comments.');
  if (process.env.SHUB_SHOT) await page.screenshot({ path: process.env.SHUB_SHOT });
  await expect(dialog.getByRole('button', { name: 'Wait and check' })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole('button', { name: 'Wait and check' }).click();
  await expect(dialog).toHaveCount(0);
  expect(calls.find((c) => c.method === 'PATCH' && c.path === '/api/sessions/s1')?.body).toEqual({
    waitingFor: "Kai's answer on MR !2213",
    waitCheck: 'Has Kai commented on MR !2213 in ai/ai-portal?',
    waitEveryMinutes: 60,
    waitOnDone: 'Kai answered: {summary}. Verify it, then address his comments.',
  });
  expect(errors).toEqual([]);
});

test('sessions: sidebar sorts by status, a dragged row is pinned on top', async ({ page }) => {
  const paused: Session = { ...session, id: 's2', name: 'Paused one', status: 'paused' };
  const working: Session = { ...session, id: 's3', name: 'Working one', status: 'working' };
  const { errors, calls } = await mockApi(page, { '/api/sessions': [session, paused, working] });
  await page.goto('/#/p/ai-portal/s1');
  const rows = page.getByRole('region', { name: 'Work', exact: true }).getByRole('link', { name: /one|review/ });
  await expect(page.getByRole('tab')).toHaveText(['MR 2136 review']);
  await expect(rows).toHaveText([/MR 2136 review/, /Working one/, /Paused one/]);

  await rows.nth(2).dragTo(rows.nth(0), { targetPosition: { x: 4, y: 2 } });
  await expect(rows).toHaveText([/Paused one/, /MR 2136 review/, /Working one/]);
  const reorders = calls.filter((c) => c.path === '/api/sessions/reorder').map((c) => c.body);
  expect(reorders).toEqual([{ positions: { s2: 0 } }]);
  expect(errors).toEqual([]);
});

test('a pane that needs you moves its session up the sidebar and shows on the phone', async ({ page }) => {
  const quiet: Session = { ...session, id: 's1', name: 'Quiet one', status: 'your-turn' };
  const other: Session = { ...session, id: 's2', name: 'Other one', status: 'working' };
  const pane: Session = { ...session, id: 's3', name: 'Second Claude', status: 'needs-you', parentId: 's2' };
  const { errors } = await mockApi(page, {
    '/api/sessions': [quiet, other, pane],
    '/api/sessions/s2/services': [],
    '/api/sessions/s3/services': [],
  });
  await page.goto('/#/p/ai-portal/s2');
  const rows = page.getByRole('region', { name: 'Work', exact: true }).getByRole('link', { name: /one/ });
  await expect(rows).toHaveText([/Other one/, /Quiet one/]);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/p/ai-portal/s3');
  const panes = page.getByRole('navigation', { name: 'Panes' });
  await expect(panes.getByRole('link')).toHaveText(['Other one', 'Second Claude']);
  await expect(panes.getByRole('link', { name: 'Second Claude' })).toHaveAttribute('aria-current', 'page');
  expect(errors).toEqual([]);
});

test('a phone app adds a second machine by address and typed code', async ({ page }) => {
  const { calls, errors } = await mockApi(page, {
    'POST /api/auth/pairing/redeem': { device: { id: 'phone-1', state: 'pending', level: 'prompts' } },
    'POST /api/auth/challenge': { nonce: 'n1', hostId: 'host-1' },
    'POST /api/auth/session': { token: 't1', expiresAt: '2099-01-01T00:00:00Z' },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  // First machine: the one the app comes from, approved at once in this mock.
  await page.goto('/pair/ABCDEFGH');
  await page.getByRole('button', { name: 'Pair this device' }).click();
  await expect(page.getByText(/signed in as/)).toBeVisible();

  await page.goto('/#/');
  await page.getByRole('button', { name: 'Add a machine' }).click();
  await page.route('https://pc.example.ts.net/api/health', (r) =>
    r.fulfill({ json: { ok: true, version: '2026.10.0', apiVersion: 1, machine: 'pc' }, headers: CORS }),
  );
  // The second machine has not approved the phone yet.
  await page.route('https://pc.example.ts.net/api/auth/challenge', (r) =>
    r.fulfill({ status: 409, json: { error: 'waiting for approval' }, headers: CORS }),
  );
  await page.getByLabel('Address').fill('pc.example.ts.net');
  await page.getByLabel('Pairing code').fill('abcd-efgh');
  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  await expect(page.getByText(/Now approve this device on pc/)).toBeVisible();
  const redeem = calls.find((c) => c.origin === 'https://pc.example.ts.net' && c.path === '/api/auth/pairing/redeem');
  expect(redeem?.body).toMatchObject({ code: 'abcd-efgh', publicKey: { kty: 'EC', crv: 'P-256' } });
  expect(errors.filter((e) => !e.includes('409'))).toEqual([]);
});

test('a desktop browser pairs, adds a host, switches between hosts and starts over when its key is lost', async ({
  page,
}) => {
  const { calls, errors } = await mockApi(page, {
    '/api/group/peers': [], // a group of one host until the second is paired
    'POST /api/auth/bootstrap': { device: { id: 'desk-1', state: 'active', level: 'control' } },
    'POST /api/auth/pairing/redeem': { device: { id: 'dev-1', state: 'pending', level: 'control' } },
    'POST /api/auth/challenge': { nonce: 'n1', hostId: 'host-1' },
    'POST /api/auth/session': { token: 't1', expiresAt: '2099-01-01T00:00:00Z' },
  });
  // Each host answers the join offer with its own info (one route table: the answer follows the caller's origin).
  await page.route('**/api/group/join/offer', (r) =>
    r.fulfill({
      json: { id: r.request().url().includes('pc.example') ? 'pc-host' : 'laptop-host', name: 'h', publicKey: {} },
      headers: CORS,
    }),
  );
  // First browser on the host: the token creates its key (first-browser bootstrap), signed in at once.
  await page.route(
    '**/api/config',
    (r) => r.fulfill({ status: 401, json: { error: 'login required' }, headers: CORS }),
    {
      times: 1,
    },
  );
  await page.goto('/#/');
  await page.getByLabel('Access token').fill('secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: 'ai-portal' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^Machine / })).toHaveCount(0); // one host: no switcher

  // A second host: pair by address and code from Settings > Devices; it approves at once in this mock.
  await page.route('https://pc.example.ts.net/api/health', (r) =>
    r.fulfill({ json: { ok: true, version: '2026.10.0', apiVersion: 1, machine: 'pc' }, headers: CORS }),
  );
  await page.goto('/#/settings/devices');
  await page.getByRole('button', { name: '+ Add a machine' }).click();
  await page.getByLabel('Address').fill('pc.example.ts.net');
  await page.getByLabel('Pairing code').fill('abcd-efgh');
  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  const redeem = () =>
    calls.find((c) => c.origin === 'https://pc.example.ts.net' && c.path === '/api/auth/pairing/redeem');
  await expect.poll(() => redeem()?.body).toMatchObject({ code: 'abcd-efgh', kind: 'browser' });
  // The approved browser carried each host's info to the other: both hosts join one group.
  const joined = (origin: string) =>
    calls.find((c) => c.origin === origin && c.path === '/api/group/join')?.body as { host: { id: string } };
  await expect.poll(() => joined('https://pc.example.ts.net')?.host.id).toBe('laptop-host');
  expect(joined(new URL(page.url()).origin)?.host.id).toBe('pc-host');
  // It switched to the new host; both show as chips, the shown one marked.
  await expect
    .poll(() => calls.some((c) => c.origin === 'https://pc.example.ts.net' && c.path === '/api/sessions'))
    .toBe(true);
  const machine = page.getByRole('button', { name: /^Machine / });
  await expect(machine).toHaveAccessibleName(/pc.*shown/);
  await machine.click();
  await page.getByRole('menuitem', { name: /laptop/ }).click();
  await expect(machine).toHaveAccessibleName(/laptop.*shown/);

  // Site data cleared: the host forgot the key (404), the app drops it and offers the sign-in again.
  await page.route('**/api/auth/challenge', (r) =>
    r.fulfill({ status: 404, json: { error: 'unknown device' }, headers: CORS }),
  );
  await page.route('**/api/config', (r) =>
    r.fulfill({ status: 401, json: { error: 'login required' }, headers: CORS }),
  );
  await page.reload();
  await expect(page.getByLabel('Access token')).toBeVisible();
  expect(errors.filter((e) => !/40[14]/.test(e))).toEqual([]);
});

test('the notes panel (Alt M) saves what you type and offers theirs when Claude changed the file', async ({ page }) => {
  const draft = { path: '/state/notes/s1.md', text: '# Draft\n', rev: 'r1' };
  const { errors, calls } = await mockApi(page, {
    '/api/sessions/s1/notes': draft,
    'PUT /api/sessions/s1/notes': { rev: 'r2' },
  });
  await page.goto('/#/p/ai-portal/s1');
  await page.getByRole('button', { name: 'Notes' }).click();
  const editor = page.getByRole('textbox', { name: 'Markdown draft' });
  await expect(editor).toHaveValue('# Draft\n');
  await editor.fill('# Draft\nmore');
  await expect.poll(() => calls.find((c) => c.method === 'PUT')?.body).toEqual({ text: '# Draft\nmore', rev: 'r1' });
  await expect(page.getByText('saved', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('heading', { name: 'Draft' })).toBeVisible();
  await page.getByRole('button', { name: 'Write', exact: true }).click();
  await expect(editor).toHaveValue('# Draft\nmore');
  await page.getByRole('button', { name: 'Hide notes (Alt M)' }).click();
  await expect(editor).toHaveCount(0);
  await page.keyboard.press('Alt+m');
  await expect(editor).toBeVisible();
  expect(errors).toEqual([]);
});

test('notes: a save that lost against Claude shows the bar; Take theirs loads the file', async ({ page }) => {
  const { calls } = await mockApi(page, {
    '/api/sessions/s1/notes': { path: '/state/notes/s1.md', text: 'claude wrote this', rev: 'r9' },
    'PUT /api/sessions/s1/notes': { status: 409, json: { error: 'the notes changed meanwhile' } },
  });
  await page.goto('/#/p/ai-portal/s1');
  await expect(page.getByText('MR 2136 review').first()).toBeVisible();
  await page.keyboard.press('Alt+m');
  const editor = page.getByRole('textbox', { name: 'Markdown draft' });
  await editor.fill('mine');
  await expect(page.getByRole('alert').filter({ hasText: 'changed the file' })).toContainText(
    'changed the file while you typed',
  );
  await page.getByRole('button', { name: 'Take theirs' }).click();
  await expect(editor).toHaveValue('claude wrote this');
  expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});

test('notes: a poll answered after a save does not bring the older text back', async ({ page }) => {
  const { errors } = await mockApi(page);
  let file = { path: '/state/notes/s1.md', text: '# Draft\n', rev: 'r1' };
  let gets = 0;
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let pollSent!: () => void;
  const polling = new Promise<void>((r) => (pollSent = r));
  await page.route('**/api/sessions/s1/notes', async (r) => {
    if (r.request().method() === 'PUT') {
      file = { ...file, text: (r.request().postDataJSON() as { text: string }).text, rev: 'r2' };
      return r.fulfill({ json: { rev: file.rev } });
    }
    // The first poll reads the file before the save and answers only after it; later polls stay unanswered.
    const before = file;
    if (++gets > 2) return;
    if (gets === 2) {
      pollSent();
      await held;
    }
    return r.fulfill({ json: before });
  });
  await page.goto('/#/p/ai-portal/s1');
  await expect(page.getByText('MR 2136 review').first()).toBeVisible();
  await page.keyboard.press('Alt+m');
  const editor = page.getByRole('textbox', { name: 'Markdown draft' });
  await expect(editor).toHaveValue('# Draft\n');
  await polling;
  await editor.fill('# Draft\nmore');
  await expect.poll(() => file.rev).toBe('r2');
  await expect(page.getByText('saved', { exact: true })).toBeVisible();
  release();
  await page.waitForTimeout(500);
  await expect(editor).toHaveValue('# Draft\nmore');
  expect(errors).toEqual([]);
});

test('phone offers push once, and Not now keeps it away', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Headless Chromium reports notifications as denied; a real phone starts at "default".
  await page.addInitScript(() => Object.defineProperty(Notification, 'permission', { get: () => 'default' }));
  const { errors } = await mockApi(page, { '/api/sessions': [session] });
  await page.goto('/#/');
  const offer = page.getByRole('region', { name: 'Push notifications' });
  await expect(offer).toBeVisible();
  await offer.getByRole('button', { name: 'Not now' }).click();
  await expect(offer).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Needs you · 1' })).toBeVisible();
  await expect(offer).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('phone keeps the message when sending it failed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await mockApi(page, {
    '/api/sessions': [session],
    'POST /api/sessions/s1/keys': { status: 503, json: { error: 'tmux is gone' } },
  });
  await page.goto('/#/p/ai-portal/s1');
  await showTerminal(page); // Claude sessions open as a chat on the phone
  const field = page.getByLabel('Message to Claude');
  await field.fill('run the tests');
  await field.press('Enter');
  await expect(page.getByText('tmux is gone')).toBeVisible();
  await expect(field).toHaveValue('run the tests');
  expect(errors.filter((e) => !e.includes('503'))).toEqual([]);
});

test('phone toast sits at the top and the message field is 16 px, so iOS does not zoom', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await mockApi(page, {
    '/api/sessions': [session],
    '/api/updates': { ...(API['/api/updates'] as object), staged: '2026.10.1' },
  });
  await page.goto('/#/p/ai-portal/s1');
  const toastBox = page.locator('.toast').first();
  await expect(toastBox).toBeVisible();
  expect((await toastBox.boundingBox())!.y).toBeLessThan(60);
  const size = await page.getByLabel('Message to Claude').evaluate((el) => getComputedStyle(el).fontSize);
  expect(size).toBe('16px');
  expect(errors).toEqual([]);
});

test('phone permission bar is one line until tapped and keeps Always apart from Yes and No', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const asking = {
    ...session,
    pendingPermission: { tool: 'Bash', summary: 'pytest core/tests -k a_very_long_filter' },
  };
  const options = [
    { key: '1', label: 'Yes' },
    { key: '2', label: 'Yes, and don’t ask again for pytest commands' },
    { key: '3', label: 'No' },
  ];
  const { errors, calls } = await mockApi(page, {
    '/api/sessions': [asking],
    '/api/sessions/s1/permission': { dialog: { text: 'pytest', options } },
  });
  await page.goto('/#/p/ai-portal/s1');
  const line = page.getByRole('button', { name: /Allow Bash\?/ });
  await expect(line).toHaveAttribute('aria-expanded', 'false');
  await line.click();
  await expect(line).toHaveAttribute('aria-expanded', 'true');
  const group = page.getByRole('group', { name: 'Answer the permission question' });
  await group.getByRole('button', { name: 'Always' }).click();
  await expect
    .poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/sessions/s1/permission')?.body)
    .toEqual({ key: '2', text: 'pytest' });
  expect(errors).toEqual([]);
});

test('phone offers no Always where the dialog has only Yes and No', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const asking = { ...session, pendingPermission: { tool: 'Bash', summary: 'deploy.sh' } };
  const options = [
    { key: '1', label: 'Yes' },
    { key: '2', label: 'No' },
  ];
  const { errors, calls } = await mockApi(page, {
    '/api/sessions': [asking],
    '/api/sessions/s1/permission': { dialog: { text: 'deploy', options } },
  });
  await page.goto('/#/p/ai-portal/s1');
  await expect.poll(() => calls.some((c) => c.path === '/api/sessions/s1/permission')).toBe(true);
  const group = page.getByRole('group', { name: 'Answer the permission question' });
  await expect(group.getByRole('button', { name: 'No', exact: true })).toBeVisible();
  await expect(group.getByRole('button', { name: 'Always' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('phone quick keys hide with the toggle and stay hidden', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await mockApi(page, { '/api/sessions': [session] });
  await page.goto('/#/p/ai-portal/s1');
  await showTerminal(page); // quick keys belong to the terminal, the chat has none
  const keys = page.getByRole('group', { name: 'Quick keys' });
  await expect(keys).toBeVisible();
  await page.getByRole('button', { name: 'Toggle quick keys' }).click();
  await expect(keys).toHaveCount(0);
  await page.reload();
  await showTerminal(page);
  await expect(page.getByLabel('Message to Claude')).toBeVisible();
  await expect(keys).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('phone new session sheet searches every project once the list is long', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const more = Array.from({ length: 5 }, (_, i) => ({ ...project, id: `p${i}`, name: `proj-${i}`, order: i + 1 }));
  const { errors, calls } = await mockApi(page, {
    '/api/sessions': [],
    '/api/projects': [project, dormant, ...more],
  });
  await page.goto('/#/');
  await page.getByRole('button', { name: 'New session' }).click();
  const sheet = page.getByRole('dialog', { name: 'New session in' });
  await expect(sheet.getByRole('button', { name: 'street-tours' })).toHaveCount(0);
  await sheet.getByLabel('Find a project').fill('street');
  await sheet.getByRole('button', { name: 'street-tours' }).click();
  await expect
    .poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/sessions')?.body)
    .toMatchObject({
      projectId: 'street-tours',
    });
  expect(errors).toEqual([]);
});

for (const [view, width] of [
  ['phone chat', 390],
  ['desktop bot chat', 1280],
  ['desktop bot without a chat', 1280],
] as const)
  test(`asleep, ${view}: paperclip, paste and drop attach, sending wakes with the files`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const bot = view !== 'phone chat';
    const fresh = view === 'desktop bot without a chat';
    const { errors, calls } = await mockApi(page, {
      '/api/sessions': fresh ? [] : [{ ...session, status: 'paused', ...(bot ? { bot: 'ada' } : {}) }],
      '/api/sessions/s1/messages': [{ id: 'm1', role: 'assistant', text: 'Done for today.' }],
      ...(bot
        ? {
            '/api/bots': [{ slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 }],
            'POST /api/bots/ada/tell': {},
          }
        : {}),
    });
    let saved = 0;
    await page.route('**/api/pastes', (r) => r.fulfill({ json: { path: `/s/pastes/${saved++}.png` } }));
    await page.goto(bot ? '/#/bot/ada' : '/#/p/ai-portal/s1');
    const attach = page.getByRole('button', { name: 'Attach a picture' });
    await expect(attach).toBeEnabled();
    const chooser = page.waitForEvent('filechooser');
    await attach.click();
    await (await chooser).setFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('png') });
    const attached = page.getByRole('list', { name: 'Attached' }).getByRole('listitem');
    await expect(attached).toHaveCount(1);
    for (const type of ['paste', 'drop'])
      await page.getByLabel(/^Message to/).evaluate((el, type) => {
        const data = new DataTransfer();
        data.items.add(new File(['png'], `${type}.png`, { type: 'image/png' }));
        const init = { bubbles: true, cancelable: true };
        el.dispatchEvent(
          type === 'paste'
            ? new ClipboardEvent(type, { ...init, clipboardData: data })
            : new DragEvent(type, { ...init, dataTransfer: data }),
        );
      }, type);
    await expect(attached).toHaveCount(3);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const files = [0, 1, 2].map((n) => `/s/pastes/${n}.png`);
    await expect
      .poll(() => calls.find((c) => /\/(paste|tell)$/.test(c.path))?.body)
      .toEqual(bot ? { message: '', files } : { text: ' ', submit: true, files });
    await expect(attached).toHaveCount(0);
    expect(errors).toEqual([]);
  });

test('phone attaches pictures: they wait with an x each and go out with the message', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors, calls } = await mockApi(page, {
    '/api/sessions': [session],
    'POST /api/pastes': { path: '/s/pastes/x.png' },
  });
  // The pdf gets the same mocked path as the picture; the removed one is the first.
  await page.route('**/api/pastes', async (r) => {
    calls.push({
      method: 'POST',
      path: '/api/pastes',
      body: { type: r.request().headers()['content-type'], bytes: r.request().postDataBuffer()?.length },
      origin: '',
    });
    const name = decodeURIComponent(r.request().headers()['x-filename'] ?? '');
    await r.fulfill({ json: { path: `/s/pastes/${name === 'shot.png' ? 'a.png' : 'x.png'}` } });
  });
  await page.goto('/#/p/ai-portal/s1');
  await expect(page.getByRole('button', { name: 'Attach a picture' })).toBeVisible();
  await page.getByLabel('Pictures to send', { exact: true }).setInputFiles({
    name: 'shot.png',
    mimeType: 'image/png',
    buffer: Buffer.from('not really a png'),
  });
  const attached = page.getByRole('list', { name: 'Attached' });
  await expect(attached.getByRole('img', { name: 'shot.png' })).toBeAttached();
  expect(calls.find((c) => c.path === '/api/pastes')?.body).toEqual({ type: 'image/png', bytes: 16 });
  await page.getByLabel('Pictures to send', { exact: true }).setInputFiles({
    name: 'notes.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('pdf'),
  });
  await expect(attached.getByRole('listitem')).toHaveCount(2);
  await attached.getByRole('button', { name: 'Remove shot.png' }).click();
  await expect(attached.getByRole('listitem')).toHaveCount(1);
  expect(calls.filter((c) => c.path === '/api/sessions/s1/paste')).toEqual([]);
  await page.getByLabel('Message to Claude').fill('read this');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(attached).toBeHidden();
  await expect
    .poll(() => calls.find((c) => c.path === '/api/sessions/s1/paste')?.body)
    .toEqual({ text: 'read this', submit: true, files: ['/s/pastes/x.png'] });
  expect(errors).toEqual([]);
});

test('a swipe in the phone terminal becomes mouse-wheel reports for the app inside', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await mockApi(page, { '/api/sessions': [session] });
  const sent: string[] = [];
  // Claude's fullscreen UI: mouse tracking on (button events, SGR encoding).
  await page.routeWebSocket('**/api/terminals/**', (ws) => {
    ws.send('\u001b[?1000h\u001b[?1006h');
    ws.onMessage((m) => sent.push(typeof m === 'string' ? m : m.toString()));
  });
  await page.goto('/#/p/ai-portal/s1');
  await showTerminal(page); // Claude sessions open as a chat on the phone
  const screen = page.locator('.xterm-screen');
  await expect(screen).toBeVisible();
  const box = (await screen.boundingBox())!;
  const x = box.x + box.width / 2;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const top = box.y + 40;
  await touch('touchStart', top);
  for (let i = 1; i <= 10; i++) await touch('touchMove', top + i * 20); // finger down: older output
  await touch('touchEnd', 0);
  // SGR wheel up is button 64.
  await expect.poll(() => sent.filter((m) => m.startsWith('\u001b[<64;')).length).toBeGreaterThan(3);
  expect(sent.some((m) => m.startsWith('\u001b[<65;'))).toBe(false);
  expect(errors).toEqual([]);
});

test('the phone terminal opens no keyboard: typing goes through the message field', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await mockApi(page, { '/api/sessions': [session] });
  await page.goto('/#/p/ai-portal/s1');
  await showTerminal(page); // Claude sessions open as a chat on the phone
  await expect(page.locator('.xterm-helper-textarea')).toHaveAttribute('inputmode', 'none');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/#/p/ai-portal/s1');
  await expect(page.locator('.xterm-helper-textarea')).not.toHaveAttribute('inputmode', 'none');
  expect(errors).toEqual([]);
});

test('phone quick keys page up and down through the chat', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors, calls } = await mockApi(page, { '/api/sessions': [session] });
  await page.goto('/#/p/ai-portal/s1');
  await showTerminal(page); // the keys live in the terminal view
  await page.getByRole('button', { name: 'Page up' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/api/sessions/s1/keys')?.body).toEqual({ keys: ['PageUp'] });
  await page.getByRole('button', { name: 'Page down' }).click();
  await expect
    .poll(() => calls.filter((c) => c.path === '/api/sessions/s1/keys').at(-1)?.body)
    .toEqual({ keys: ['PageDown'] });
  expect(errors).toEqual([]);
});

type Marked = { alive?: boolean };
const announceUpdate = () =>
  navigator.serviceWorker.dispatchEvent(
    new MessageEvent('message', { data: { type: 'app-updated', version: '2099.1.0' } }),
  );

const leaveApp = () => {
  document.hasFocus = () => false; // a real focus move; the headless page always has focus
  window.dispatchEvent(new Event('blur'));
};

test('update toasts once, then applies on the next focus move, never over unsent text', async ({ page }) => {
  await mockApi(page);
  await page.goto('/#/');
  await expect(page.getByRole('navigation', { name: 'Projects' })).toBeVisible();
  await page.evaluate(() => {
    (window as Marked).alive = true; // disappears if the page reloads
    const input = document.body.appendChild(document.createElement('input'));
    input.value = 'unsent draft';
    input.focus();
  });
  await page.evaluate(announceUpdate);
  await expect(
    page.getByText('shub 2099.1.0 is downloaded. It applies when you switch away from the app.'),
  ).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as Marked).alive)).toBe(true); // no reload without a focus move

  await page.evaluate(leaveApp); // unsent draft: still no reload
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as Marked).alive)).toBe(true);

  await page
    .evaluate(() => {
      document.querySelector('input')?.remove();
      window.dispatchEvent(new Event('blur'));
    })
    .catch(() => {}); // the reload destroys the context
  await expect
    .poll(() => page.evaluate(() => (window as Marked).alive).catch(() => undefined)) // mid-reload
    .toBeUndefined();
});

test('clicking a Markdown draft path in the terminal opens it in the notes panel', async ({ page }) => {
  const path = '/tmp/claude-1000/-home-chris-proj/61590bf5/scratchpad/1968-description.md';
  const { errors, calls } = await mockApi(page, {
    '/api/markdown-link': { file: path, url: null },
    '/api/note-file': { text: '# Ticket 1968\n', rev: 'r1' },
  });
  await page.routeWebSocket('**/api/terminals/**', (ws) => ws.send(`Draft is ready:\r\n${path}\r\n`));
  await page.goto('/#/p/ai-portal/s1');
  const screen = page.locator('.xterm-screen');
  await expect(screen).toBeVisible();
  const box = (await screen.boundingBox())!;
  // The path is on the second row; sweep down the rows until xterm marks a link under the pointer, then click.
  let y = box.y;
  await expect(async () => {
    y += 6;
    await page.mouse.move(box.x + 60, y);
    await expect(page.locator('.xterm-cursor-pointer')).toHaveCount(1, { timeout: 150 });
  }).toPass({ timeout: 10_000, intervals: [50] });
  await page.mouse.click(box.x + 60, y);
  await expect(page.getByRole('textbox', { name: 'Markdown draft' })).toHaveValue('# Ticket 1968\n');
  expect(errors).toEqual([]);
});

test('the overview and shortcuts have buttons for what the keys do', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/overview');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Next needing you' }).click();
  await page.getByRole('button', { name: 'Shortcuts (Alt ?)' }).click();
  const dialog = page.getByRole('dialog', { name: 'Shortcuts' });
  await expect(dialog.getByRole('heading', { name: 'Navigation' })).toBeVisible();
  await expect(dialog.getByText('On macOS, Alt is the Option key.')).toBeVisible();
  expect(errors).toEqual([]);
});
test('overview: a long question in a pane header stays on one line, icon and text aligned', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  const summary = 'AskUserQuestion: #30 Kennzahlen "Köpfe" und "Verfügbarkeit" mit einer sehr langen Frage dahinter';
  const asking = { ...session, status: 'needs-you', pendingPermission: { tool: 'AskUserQuestion', summary } };
  const { errors } = await mockApi(page, { '/api/sessions': [asking] });
  await page.goto('/#/overview');
  const ask = page.locator('button.ask').first();
  await expect(ask).toBeVisible();
  const [icon, text, box] = await Promise.all([
    ask.locator('svg').boundingBox(),
    ask.locator('span').boundingBox(),
    ask.boundingBox(),
  ]);
  const mid = (b: { y: number; height: number } | null) => b!.y + b!.height / 2;
  expect(Math.abs(mid(icon) - mid(text))).toBeLessThan(2);
  expect(box!.height).toBeLessThan(30);
  expect(errors).toEqual([]);
});

test('server down: the banner says so with the last good time, and Retry now brings the data back', async ({
  page,
}) => {
  await mockApi(page, { '/api/sessions': [session] });
  await page.goto('/#/p/ai-portal/s1');
  await expect(page.getByText('MR 2136 review').first()).toBeVisible();
  const banner = page.getByRole('alert').filter({ hasText: 'does not answer' });
  await expect(banner).toHaveCount(0);

  const down = (r: Route) => r.abort();
  await page.route('**/api/**', down);
  await page.evaluate(() => dispatchEvent(new Event('online'))); // the events socket reconnects and reloads everything
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('It may be off.');
  await expect(banner).toContainText(/Showing data from \d/);

  await page.unroute('**/api/**', down);
  await banner.getByRole('button', { name: 'Retry now' }).click();
  await expect(banner).toHaveCount(0);
});

test('a 401 says you are signed out before the login form', async ({ page }) => {
  await mockApi(page);
  await page.route('**/api/config', (r) => r.fulfill({ status: 401, json: { error: 'login required' } }), { times: 1 });
  await page.goto('/#/');
  await expect(page.getByRole('alert').filter({ hasText: 'Signed out. Sign in again.' })).toBeVisible();
  await expect(page.getByLabel('Access token')).toBeVisible();
});

test('a failing call that is not a network error shows a toast instead of only logging', async ({ page }) => {
  await mockApi(page, { '/api/usage': { status: 500, json: { error: 'usage store is broken' } } });
  await page.goto('/#/');
  await expect(page.getByRole('alert').filter({ hasText: 'usage store is broken' })).toBeVisible();
});

test('a failing call toasts once, however often the data reloads', async ({ page }) => {
  await mockApi(page, { '/api/usage': { status: 500, json: { error: 'usage store is broken' } } });
  await page.goto('/#/');
  const toast = page.getByRole('alert').filter({ hasText: 'usage store is broken' });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Dismiss' }).click();
  await page.evaluate(() => dispatchEvent(new Event('online'))); // reconnect reloads everything
  await page.waitForTimeout(500);
  await expect(toast).toHaveCount(0);
});

test('a version mismatch says which side is older, politely', async ({ page }) => {
  await mockApi(page, { '/api/health': { ok: true, version: '2026.10.0', apiVersion: 0, machine: 'laptop' } });
  await page.goto('/#/');
  const banner = page.getByRole('status').filter({ hasText: 'runs an older shub' });
  await expect(banner).toBeVisible();
});

test('settings say "Saved" after a save and a failed save speaks plainly', async ({ page }) => {
  const { errors } = await mockApi(page, { 'PATCH /api/settings': config });
  await page.goto('/#/settings/sessions');
  const status = page.getByTestId('save-status');
  await expect(status).toHaveText('Changes save automatically');
  await page.getByRole('button', { name: /Accept edits/ }).click();
  await expect(status).toHaveText('Saved');
  await mockApi(page, { 'PATCH /api/settings': { status: 502, json: {} } });
  await page.getByRole('button', { name: /Plan/ }).click();
  await expect(page.getByText("Can't reach shub. Is it running?")).toBeVisible();
  expect(errors.filter((e) => !/502/.test(e))).toEqual([]);
});

test('a project change that cannot be saved says which field needs a value', async ({ page }) => {
  await mockApi(page);
  await page.goto('/#/settings/project/ai-portal');
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('ai-portal');
  await page.getByRole('textbox', { name: 'Name' }).fill('');
  await expect(page.getByTestId('save-status')).toHaveText('Not saved: Name needs a value');
  await page.getByRole('textbox', { name: 'Name' }).fill('ai-portal-2');
  await expect(page.getByTestId('save-status')).not.toContainText('Not saved');
});

test('a prompt-skipping default and the trust switch ask first', async ({ page }) => {
  const { errors, calls } = await mockApi(page, { 'PATCH /api/settings': config });
  await page.goto('/#/settings/sessions');
  const writes = () => calls.filter((c) => c.method === 'PATCH' && c.path === '/api/settings').map((c) => c.body);

  // Tapping the mode that is already the default does nothing.
  await page.getByRole('button', { name: /^Ask first/ }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(writes()).toEqual([]);

  await page.getByRole('button', { name: /^Bypass/ }).click();
  const ask = page.getByRole('dialog', { name: 'Make Bypass the default?' });
  await expect(ask).toContainText(
    'Every new session can edit files and run commands without asking. Use only in sandboxes.',
  );
  await ask.getByRole('button', { name: 'Cancel' }).click();
  expect(writes()).toEqual([]);

  await page.getByRole('button', { name: /^Bypass/ }).click();
  await ask.getByRole('button', { name: 'Make default' }).click();
  await expect.poll(writes).toEqual([{ defaultPermissionMode: 'bypassPermissions' }]);

  // A safe mode needs no question.
  await page.getByRole('button', { name: /^Plan/ }).click();
  await expect.poll(writes).toHaveLength(2);

  const trust = page.getByRole('checkbox', { name: 'Skip the approval' });
  await expect(page.getByText('Sessions may act without asking')).toBeVisible();
  await trust.click({ force: true });
  const trustAsk = page.getByRole('dialog', { name: 'Let sessions act without your approval?' });
  await expect(trustAsk).toBeVisible();
  await expect(trust).not.toBeChecked();
  await trustAsk.getByRole('button', { name: 'Cancel' }).click();
  expect(writes()).toHaveLength(2);
  await expect(trustAsk).toBeHidden();
  await trust.click({ force: true });
  await trustAsk.getByRole('button', { name: 'Turn on' }).click();
  await expect.poll(() => writes().length).toBe(3);
  expect(writes()[2]).toEqual({ trustSessions: true });
  expect(errors).toEqual([]);
});

test('closing an idle Claude session is at once, with an undo toast that resumes it', async ({ page }) => {
  const idle: Session = { ...session, status: 'your-turn', claudeSessionId: 'c-1' };
  const { errors, calls } = await mockApi(page, {
    '/api/sessions': [idle],
    'POST /api/sessions': { status: 200, json: { ...idle, id: 's9' } },
  });
  let events: { send(m: string): void } | undefined;
  await page.routeWebSocket('**/api/events', (ws) => {
    events = ws;
    ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
  });
  await page.goto('/#/p/ai-portal/s1');
  await page.getByRole('button', { name: 'Close MR 2136 review' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/sessions/s1']);
  events!.send(JSON.stringify({ type: 'session.closed', sessionId: 's1' })); // the toast follows the server event, whoever closed it

  const undo = page.locator('.toast').filter({ hasText: 'Closed MR 2136 review' });
  await expect(undo).toContainText('resume the conversation');
  await undo.getByRole('button', { name: 'Resume' }).click();
  await expect
    .poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/sessions')?.body)
    .toMatchObject({ projectId: 'ai-portal', kind: 'claude', resumeClaudeSessionId: 'c-1' });
  expect(errors).toEqual([]);
});

test('the overview explains itself once, and the dismissal sticks', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/overview');
  const intro = page.getByRole('note').filter({ hasText: 'All running sessions as live terminals, normally up to 6' });
  await expect(intro).toBeVisible();
  await intro.getByRole('button', { name: 'Dismiss' }).click();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(intro).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a narrow window says why the overview shows the phone view', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize({ width: 400, height: 800 });
  await page.goto('/#/overview');
  await expect(page.getByText('The overview needs a wider window, so this is the phone view.')).toBeVisible();
});

test('the break lock covers the app with the reason, and Override ends it', async ({ page }) => {
  const locked = {
    lockedUntil: Date.now() + 15 * 60_000,
    snoozeUntil: null,
    reason: ['6 sessions running at once'],
    near: false,
    load: { sessions: 6, decisions: 2, minutes: 10 },
    settings: { enabled: true, sessions: 5, decisionsPerHour: 10, streakMinutes: 45 },
  };
  const { errors, calls } = await mockApi(page, {
    '/api/breaks': locked,
    'POST /api/breaks/override': { ...locked, lockedUntil: null, snoozeUntil: Date.now() + 20 * 60_000 },
  });
  await page.goto('/#/');
  const lock = page.getByRole('dialog', { name: 'Take 15.' });
  await expect(lock).toBeVisible();
  await expect(lock.getByText('6 sessions running at once')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(lock).toBeVisible(); // Escape does not leave the lock
  const hold = lock.getByRole('button', { name: /Hold 5 s/ });
  await hold.click(); // a plain click does not override
  await expect(lock).toBeVisible();
  const box = (await hold.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(lock).toBeHidden({ timeout: 8000 });
  await page.mouse.up();
  expect(calls.some((c) => c.method === 'POST' && c.path === '/api/breaks/override')).toBe(true);
  expect(errors).toEqual([]);
});

test('after a snooze, Resume pause starts the break again', async ({ page }) => {
  const snoozed = {
    lockedUntil: null,
    snoozeUntil: Date.now() + 20 * 60_000,
    reason: [],
    near: false,
    load: { sessions: 6, decisions: 2, minutes: 10 },
    settings: { enabled: true, sessions: 5, decisionsPerHour: 10, streakMinutes: 45 },
  };
  const { calls } = await mockApi(page, {
    '/api/breaks': snoozed,
    'POST /api/breaks/start': { ...snoozed, lockedUntil: Date.now() + 15 * 60_000, snoozeUntil: null },
  });
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Resume pause' }).click();
  await expect(page.getByRole('dialog', { name: 'Take 15.' })).toBeVisible();
  expect(calls.some((c) => c.method === 'POST' && c.path === '/api/breaks/start')).toBe(true);
});

test('the notes panel stays open after a reload and after opening another session', async ({ page }) => {
  const other: Session = { ...session, id: 's2', name: 'Other one', status: 'working' };
  const draft = { path: '/state/notes/s1.md', text: '# Draft\n', rev: 'r1' };
  await mockApi(page, {
    '/api/sessions': [session, other],
    '/api/sessions/s1/notes': draft,
    '/api/sessions/s2/services': [],
  });
  await page.goto('/#/p/ai-portal/s1');
  await page.getByRole('button', { name: 'Notes' }).click();
  const editor = page.getByRole('textbox', { name: 'Markdown draft' });
  await expect(editor).toBeVisible();
  await page
    .getByRole('link', { name: /Other one/ })
    .first()
    .click();
  await expect(editor).toHaveCount(0);
  await page
    .getByRole('link', { name: /MR 2136/ })
    .first()
    .click();
  await expect(editor).toBeVisible();
  await page.reload();
  await expect(editor).toBeVisible();
});

test('a minimized project flies back up when Alt+N starts a session in it', async ({ page }) => {
  const other: ProjectView = {
    ...project,
    id: 'dotfiles',
    name: 'dotfiles',
    path: '~/dotfiles',
    resolvedIcon: { kind: 'auto' } as never,
  };
  const mine: Session = { ...session, id: 's2', name: 'Fresh', status: 'working', projectId: 'dotfiles' };
  const mocks: Record<string, unknown> = {
    '/api/config': { ...config, activeGroup: true, projects: [project, other] },
    '/api/projects': [project, other],
    '/api/sessions': [
      { ...session, status: 'working' },
      { ...mine, id: 's3', name: 'Old' },
    ],
    '/api/sessions/s3/services': [],
    '/api/sessions/s2/services': [],
    'POST /api/sessions': { status: 200, json: mine },
  };
  const { errors } = await mockApi(page, mocks);
  await page.goto('/#/p/dotfiles/s3');
  await page.getByRole('button', { name: 'Hide sessions of dotfiles' }).click();
  const tile = page.getByRole('link', { name: /^dotfiles, 1 session/ });
  await expect(tile).toBeVisible();
  mocks['/api/sessions'] = [{ ...session, status: 'working' }, { ...mine, id: 's3', name: 'Old' }, mine];
  await page.keyboard.press('Alt+KeyN');
  await expect(tile).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'dotfiles' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('an orchestrator whose crew works says so instead of "your turn"', async ({ page }) => {
  const boss: Session = { ...session, status: 'your-turn' };
  const worker: Session = { ...session, id: 's2', name: 'Ticket 12', status: 'working', startedBy: 'session:s1' };
  const { errors } = await mockApi(page, { '/api/sessions': [boss, worker] });
  await page.goto('/#/p/ai-portal/s1');
  await expect(page.getByText('crew working').first()).toBeVisible();
  // Also while it sleeps on `shub session wait`.
  boss.status = 'waiting';
  boss.todos = ['Approve the question'];
  await page.reload();
  await expect(page.getByText('crew working').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('a finished crew member and its idle orchestrator read "waiting", not "your turn"', async ({ page }) => {
  const board = { stages: ['Build'], groups: [] };
  const boss: Session = { ...session, status: 'your-turn', board };
  const worker: Session = { ...session, id: 's2', name: 'Ticket 12', status: 'your-turn', startedBy: 'session:s1' };
  const { errors } = await mockApi(page, { '/api/sessions': [boss, worker] });
  await page.goto('/#/p/ai-portal/s1');
  await expect(page.getByRole('region', { name: 'Crew' }).getByText('waiting')).toBeVisible();
  await expect(page.getByText('your turn', { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/#/');
  await expect(page.getByText('Ticket 12')).toBeAttached();
  await expect(page.getByRole('heading', { name: /Your turn/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('an orchestrator shows its crew and "your turn" list beside the terminal', async ({ page }) => {
  const boss: Session = {
    ...session,
    status: 'working',
    todos: ['Review https://gitlab.example.com/ai/portal/-/merge_requests/7.'],
    board: {
      stages: ['Refine', 'Build', 'Review', 'Live'],
      groups: [
        {
          title: 'M0 quick wins',
          items: [
            { title: '#12 Wrong year at new year', url: 'https://example.com/12', stage: 4, status: 'live' },
            {
              title: '#14 Export file name must not contain the old year anywhere',
              stage: 2,
              status: 'in review',
              state: 'wait',
            },
          ],
        },
      ],
    },
  };
  const worker: Session = {
    ...session,
    id: 's2',
    name: 'Ticket 12',
    startedBy: 'session:s1',
    links: [{ source: 'shub', label: 'MR !7', url: 'https://gitlab.example.com/ai/portal/-/merge_requests/7' }],
  };
  const { errors } = await mockApi(page, { '/api/sessions': [boss, worker] });
  await page.goto('/#/p/ai-portal/s1');
  const panel = page.getByRole('region', { name: 'Crew' });
  await expect(
    panel.getByRole('link', { name: 'https://gitlab.example.com/ai/portal/-/merge_requests/7' }),
  ).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Ticket 12' })).toHaveAttribute('href', '#/p/ai-portal/s2');
  await expect(panel.getByRole('link', { name: 'MR !7' })).toBeVisible();
  await expect(panel.getByText('needs you')).toBeVisible();
  await expect(panel.getByRole('link', { name: '#12', exact: true })).toBeVisible();
  await expect(panel.getByText('1 Waiting')).toBeVisible();
  await expect(panel.getByRole('row', { name: /Wrong year at new year/ })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await panel.getByRole('button', { name: 'Hide crew' }).click();
  await expect(panel).toHaveCount(0);
  await page.getByRole('button', { name: /^Crew/ }).click();
  await expect(panel).toBeVisible();
  expect(errors).toEqual([]);
});

/** The sidebar's "Bots" view, then the bot: its page with the chat in the middle. */
async function openBotChat(page: Page) {
  await page.getByRole('link', { name: /Bots/ }).click();
  await page.getByRole('list', { name: 'Bots' }).getByRole('button', { name: /Ada/ }).click();
}

test('a bot opens as a chat in the bot view, its terminal in the sessions view', async ({ page }) => {
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  const { calls } = await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [awake],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    '/api/bots/ada/desk': { desk: null },
    'POST /api/bots/ada/fresh': { status: 200, json: { ...awake, id: 'b2', status: 'new' } },
  });
  let events!: { send: (data: string) => void };
  await page.routeWebSocket('**/api/events', (ws) => {
    events = ws;
    ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
  });
  await page.goto('/#/p/ai-portal');
  await openBotChat(page);
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible();
  // Chat and desk only; the header leads to the profile page. No terminal toggle, no tabs.
  await expect(page.getByRole('link', { name: 'Profile of Ada' })).toHaveAttribute('href', '#/bot/ada/profile');
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New session' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Terminal', exact: true })).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Desk' })).toBeVisible();
  // The two fixed requests, one click each.
  const tidy = page.getByRole('complementary', { name: 'Desk' }).getByRole('button', { name: 'Desk aufräumen' });
  await tidy.click();
  await expect.poll(() => calls.find((c) => c.path === '/api/bots/ada/tell')?.body).toEqual({ run: 'tidy' });
  await expect(page.getByRole('button', { name: 'Executive TLDR Summary' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Offenes abarbeiten' })).toBeEnabled();
  const columns = [page.getByRole('region', { name: 'Chat', exact: true })];
  // The chat fills its column, however wide the window is.
  await page.setViewportSize({ width: 3200, height: 800 });
  const width = async (l: Locator) => Math.round((await l.boundingBox())!.width);
  const log = page.getByRole('log', { name: 'Conversation' });
  await expect.poll(async () => (await width(columns[0]!)) - (await width(log))).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 720 });
  let index = 0;
  const delta = (text: string) =>
    events.send(
      JSON.stringify({ type: 'session.stream', sessionId: 'b1', messageId: 'm1', index: index++, delta: text }),
    );
  events.send(JSON.stringify({ type: 'session.status', sessionId: 'b1', status: 'working' }));
  await expect(page.getByRole('status').filter({ hasText: 'Ada is typing' })).toBeVisible();
  delta('First line\n');
  delta('Second line\n');
  delta(`${'word '.repeat(60)}end`);
  // It types itself in: the last word is not there at once.
  await expect(page.getByRole('log', { name: 'Conversation' })).toContainText('First');
  await expect(page.getByRole('log', { name: 'Conversation' })).not.toContainText('end');
  await expect(page.getByRole('log', { name: 'Conversation' })).toContainText('end');
  await expect(page.getByRole('log', { name: 'Conversation' })).toContainText('Second line');
  events.send(JSON.stringify({ type: 'session.status', sessionId: 'b1', status: 'your-turn' }));
  await page.getByRole('button', { name: 'Ada menu' }).click();
  await page.getByRole('menuitem', { name: 'Fresh start' }).click();
  const ask = page.getByRole('dialog', { name: /Are you sure/ });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toBeHidden();
  expect(calls.some((c) => c.path === '/api/bots/ada/fresh')).toBe(false);
  await page.getByRole('button', { name: 'Ada menu' }).click();
  await page.getByRole('menuitem', { name: 'Fresh start' }).click();
  await ask.getByRole('button', { name: 'Fresh start' }).click();
  await expect.poll(() => calls.some((c) => c.path === '/api/bots/ada/fresh')).toBe(true);
  // The page follows the new session and stays in the bot view; "Sessions" leads back and lists it with its marker.
  await page.getByRole('link', { name: 'Profile of Ada' }).click();
  await page.getByRole('link', { name: 'Open session' }).and(page.locator('[href$="/b2"]')).click();
  await expect(page.getByRole('img', { name: 'Bot', exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeHidden();
  await page.getByRole('navigation', { name: 'Switch view' }).getByRole('link', { name: /Bots/ }).click();
  await expect(page).toHaveURL(/#\/bot\/ada$/); // the last opened bot
  await page.getByRole('navigation', { name: 'Switch view' }).getByRole('link', { name: 'Sessions' }).click();
  await expect(page).toHaveURL(/\/b2$/);
});

test('a bot chat shows a sent message at once, gives it back when sending fails', async ({ page }) => {
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [awake],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    '/api/bots/ada/desk': { desk: null },
  });
  let messages: object[] = [];
  await page.route('**/api/sessions/b1/messages*', (r) => r.fulfill({ json: messages }));
  let status = 500;
  await page.route('**/api/sessions/b1/paste', (r) => r.fulfill({ status, json: { error: 'no' } }));
  let events!: { send: (data: string) => void };
  await page.routeWebSocket('**/api/events', (ws) => {
    events = ws;
    ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
  });
  await page.goto('/#/p/ai-portal');
  await openBotChat(page);
  const log = page.getByRole('log', { name: 'Conversation' });
  const input = page.getByRole('textbox', { name: 'Message to Ada' });
  await expect(log).toBeVisible();

  await input.fill('hello there');
  await input.press('Enter'); // the error toast may lie over the button
  await expect(input).toHaveValue('hello there');
  await expect(log.getByText('hello there')).toHaveCount(0);

  status = 200;
  await input.press('Enter'); // the error toast may lie over the button
  await expect(input).toHaveValue('');
  await expect(log.getByText('hello there')).toHaveCount(1);

  // The bot reads first: no typing dots at once, though it works already.
  events.send(JSON.stringify({ type: 'session.status', sessionId: 'b1', status: 'working' }));
  await expect(page.getByRole('button', { name: 'Stop Claude' })).toBeVisible();
  const typing = page.getByRole('status').filter({ hasText: 'Ada is typing' });
  await expect(typing).toHaveCount(0);
  await expect(typing).toBeVisible();

  messages = [...messages, { id: 'u1', role: 'user', text: 'hello there' }];
  events.send(JSON.stringify({ type: 'session.messages', sessionId: 'b1' }));
  // The transcript's copy replaced the bubble: still one, and it did not fly in again.
  await expect(log.locator('.user:not(.fresh)')).toHaveText('hello there');
  await expect(log.getByText('hello there')).toHaveCount(1);
});

test('a chat takes a picture on the desktop, sends it alone and shows it in the conversation', async ({ page }) => {
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  const { calls } = await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [awake],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    'POST /api/pastes': { status: 200, json: { path: '/s/pastes/shot.png' } },
    '/api/bots/ada/desk': { desk: null },
    '/api/sessions/b1/messages': [{ id: 'u1', role: 'user', text: '[Image #1] old one', images: ['/s/pastes/a.png'] }],
  });
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==',
    'base64',
  );
  await page.route('**/api/image*', (r) => r.fulfill({ body: png, contentType: 'image/png' }));
  await page.goto('/#/p/ai-portal');
  await openBotChat(page);
  const log = page.getByRole('log', { name: 'Conversation' });
  await expect(log.getByRole('img', { name: 'Your attachment' })).toHaveAttribute('src', /^blob:/);
  await expect(log).not.toContainText('[Image #1]');
  // A tap shows the whole picture.
  await log.getByRole('img', { name: 'Your attachment' }).click();
  const viewer = page.getByRole('dialog', { name: 'Image' });
  await expect(viewer.getByRole('img')).toHaveAttribute('src', /^blob:/);
  await viewer.getByRole('button', { name: 'Close' }).click();

  await page.locator('input[accept="image/*"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByLabel('Attached').getByRole('img', { name: 'shot.png' })).toBeVisible();
  await page.getByRole('region', { name: 'Chat' }).getByRole('button', { name: 'Send' }).click();
  await expect(log.getByRole('img', { name: 'shot.png' })).toBeVisible();
  await expect(page.getByLabel('Attached')).toBeHidden();
  await expect
    .poll(() => calls.map((c) => c.body))
    .toContainEqual({ text: ' ', submit: true, files: ['/s/pastes/shot.png'] });
  expect(calls.filter((c) => c.path === '/api/sessions/b1/keys')).toEqual([]);
});

test('an unread bot message is marked until its chat is opened', async ({ page }) => {
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0, unread: '2026-01-01T00:00:00.000Z' };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  const { calls } = await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [awake],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    '/api/bots/ada/desk': { desk: null },
  });
  await page.goto('/#/p/ai-portal');
  const bots = page.getByRole('navigation', { name: 'Switch view' }).getByRole('link', { name: /Bots/ });
  await expect(bots.getByRole('img', { name: 'Something new' })).toBeVisible();
  await bots.click();
  await expect.poll(() => calls.some((c) => c.path.startsWith('/api/bots/ada/seen'))).toBe(true);
});

test('a chat marked unread stays marked while open, until it is opened again', async ({ page }) => {
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  let marked: string | undefined;
  const { calls } = await mockApi(page, {
    '/api/sessions': [awake],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    '/api/bots/ada/desk': { desk: null },
  });
  await page.route('**/api/bots', (r) => r.fulfill({ json: [{ ...bot, marked }] }));
  await page.route('**/api/bots/ada/unread', (r) => {
    marked = '2026-01-01T00:00:00.000Z';
    return r.fulfill({ json: { ok: true } });
  });
  const seen = () => calls.filter((c) => c.path.startsWith('/api/bots/ada/seen')).length;
  await page.goto('/#/bot/ada');
  await page.getByRole('button', { name: 'Ada menu' }).click();
  await page.getByRole('menuitem', { name: 'Mark as unread' }).click();
  // The mocks send no event: the reload both fetches the mark and opens the chat again.
  await expect.poll(() => marked).toBeTruthy();
  expect(seen()).toBe(0);
  await page.reload();
  await expect.poll(seen).toBeGreaterThan(0);
});

for (const [device, size] of [
  ['desktop', { width: 1280, height: 860 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`the bots page, a new bot and the desk on the ${device}`, async ({ page }) => {
    await page.setViewportSize(size);
    const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 1 };
    const desk = {
      updated: '2026-01-05 09:30',
      decisions: [
        {
          question: 'Ship [the draft](https://example.com/draft) [now](javascript:alert(1))?',
          choices: ['Ship', 'Wait'],
          advice: 'Recommendation: **wait**.',
        },
      ],
      notes: '',
      todos: [{ text: 'Upload the menu photo', note: 'Landscape is fine.' }],
      prepared: '- [notes](https://example.com/notes) <img src=x onerror=alert(1)> [bad](javascript:alert(1))',
      working: '- reading the logs',
    };
    // Started by an earlier, closed session of the bot and by the current one.
    const crew = (id: string, name: string, startedBy: string) => ({ ...session, id, name, startedBy });
    const current = { ...session, id: 'b1', name: 'Ada', bot: 'ada' };
    const { calls } = await mockApi(page, {
      '/api/bots': [{ ...bot, sessionIds: ['b0', 'b1'] }],
      '/api/sessions': [
        current,
        crew('c1', 'Read the logs', 'session:b0'),
        crew('c2', 'Tidy up', 'session:b1'),
        crew('c3', 'Someone else', 'session:zz'),
      ],
      '/api/bots/ada/desk': { desk },
      'POST /api/bots': { status: 200, json: { slug: 'ada' } },
      'POST /api/bots/ada/tell': { status: 200, json: { ok: true } },
    });
    await page.goto('/#/');
    await page.getByRole('link', { name: /Bots/ }).click();
    await expect(page.getByRole('list', { name: 'Bots' })).toContainText('1 open');
    await page.screenshot({ path: `test-results/bots-${device}.png` });

    await page.getByRole('button', { name: 'New bot' }).click();
    // Scoped to the dialog: the bot's profile beside it has a Name field too.
    const create = page.getByRole('form', { name: 'New bot' });
    await create.getByRole('textbox', { name: 'Name' }).fill('Bo Peep');
    await expect(create.getByRole('textbox', { name: 'Id' })).toHaveValue('bo-peep');
    await create.getByRole('button', { name: 'Create' }).click();
    await expect
      .poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/bots')?.body)
      .toMatchObject({
        id: 'bo-peep',
        projectId: 'ai-portal',
      });

    // In one column the desk opens on demand.
    if (device === 'phone') {
      await expect(page.getByRole('complementary')).toHaveCount(0);
      await page.getByRole('button', { name: /^Desk( ·|$)/ }).click();
    }
    await expect(page.getByRole('heading', { name: 'For you to do' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'the draft' })).toHaveAttribute('href', 'https://example.com/draft');
    const members = page.getByRole('region', { name: 'Crew' }).getByRole('link');
    await expect(members).toHaveText([/Read the logs/, /Tidy up/]);
    await expect(members.first()).toHaveAttribute('href', /c1/);
    await page.screenshot({ path: `test-results/desk-${device}.png` });
    // The trays open with the keyboard too.
    await page.getByRole('button', { name: /^Ready · 1/ }).press('Enter');
    await expect(page.getByRole('link', { name: 'notes' })).toBeVisible();
    // Quoted text stays text: no element of its own, no script link.
    await expect(page.locator('img[src="x"], a[href^="javascript"]')).toHaveCount(0);
    await page.screenshot({ path: `test-results/desk-ready-${device}.png` });
    await page.getByRole('button', { name: /^For you · 2/ }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: 'Later' })).toBeDisabled();
    const own = page.getByRole('textbox', { name: /^Your own answer/ });
    await own.fill('Ship it on Friday');
    // Not before the to-do above is through: nothing is sent while something is under way.
    await expect(page.locator('form.own').getByRole('button', { name: 'Send' })).toBeEnabled();
    await own.press('Enter');
    await expect(page.getByRole('button', { name: 'Ship', exact: true })).toBeDisabled();
    await expect(own).toHaveCount(0);
    expect(calls.filter((c) => c.path === '/api/bots/ada/tell').map((c) => c.body)).toEqual([
      { todo: 'Upload the menu photo', choice: 'done' },
      { question: desk.decisions[0]!.question, answer: 'Ship it on Friday' },
    ]);

    // A to-do of the user's own, with a note.
    await page.getByRole('textbox', { name: 'New to-do' }).fill('Call the printer');
    await page.getByRole('textbox', { name: 'Note' }).fill('After lunch');
    await page.screenshot({ path: `test-results/desk-add-${device}.png` });
    await page.getByRole('textbox', { name: 'New to-do' }).press('Enter');
    await expect(page.getByRole('textbox', { name: 'New to-do' })).toHaveValue('');
    expect(calls.findLast((c) => c.path === '/api/bots/ada/tell')!.body).toEqual({
      add: 'Call the printer',
      note: 'After lunch',
    });
  });
}

test('a tapped answer sends no second digit once the question is gone', async ({ page }) => {
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const asking = {
    ...session,
    id: 'b1',
    name: 'Ada',
    bot: 'ada',
    status: 'needs-you',
    pendingPermission: {
      tool: 'AskUserQuestion',
      summary: 'Open it how?',
      questions: [{ question: 'Open it how?', multiSelect: false, options: ['Worktree', 'Checkout'] }],
    },
  };
  const { calls } = await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [asking],
    'POST /api/bots/ada/wake': { status: 200, json: asking },
    '/api/bots/ada/desk': { desk: null },
  });
  let events: { send(m: string): void } | undefined;
  await page.routeWebSocket('**/api/events', (ws) => {
    events = ws;
    ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
  });
  // The server drops the question as soon as the answer arrives, while the form is still sending.
  await page.route('**/api/sessions/b1/answer', async (r) => {
    calls.push({ method: 'POST', path: '/api/sessions/b1/answer', body: r.request().postDataJSON(), origin: '' });
    const answered = { ...asking, status: 'working', pendingPermission: null };
    events!.send(JSON.stringify({ type: 'session.updated', session: answered }));
    await r.fulfill({ json: { ok: true } });
  });
  await page.goto('/#/p/ai-portal');
  await openBotChat(page);
  await page.getByRole('group', { name: 'Answer' }).getByRole('button', { name: 'Checkout' }).click();
  await expect(page.getByRole('group', { name: 'Answer' })).toHaveCount(0);
  expect(calls.filter((c) => c.path === '/api/sessions/b1/answer')).toHaveLength(1);
});

test('a chat stays at the end while its content grows, and clicking it again goes back there', async ({ page }) => {
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  const messages = [
    ...Array.from({ length: 30 }, (_, i) => ({ id: `a${i}`, role: 'assistant', text: `line ${i}` })),
    { id: 'u1', role: 'user', text: 'look', images: ['/s/pastes/a.png'] },
  ];
  await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [awake],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    '/api/bots/ada/desk': { desk: null },
  });
  await page.route('**/api/sessions/b1/messages*', (r) => r.fulfill({ json: messages }));
  let events!: { send: (data: string) => void };
  await page.routeWebSocket('**/api/events', (ws) => {
    events = ws;
    ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
  });
  // The picture arrives well after the first render and is tall.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="600"/>';
  await page.route('**/api/image*', async (r) => {
    await new Promise((done) => setTimeout(done, 500));
    await r.fulfill({ body: svg, contentType: 'image/svg+xml' });
  });
  await page.goto('/#/p/ai-portal/b1');
  const log = page.getByRole('log', { name: 'Conversation' });
  const gap = () => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  const image = log.getByRole('img', { name: 'Your attachment' });
  // Its place is there before it is: nothing jumps when it loads.
  const height = () => image.evaluate((el) => el.closest('.user')!.clientHeight);
  await expect(image).not.toHaveAttribute('src');
  const reserved = await height();
  expect(reserved).toBeGreaterThan(100);
  await expect(image).toHaveAttribute('src', /^blob:/);
  expect(await height()).toBe(reserved);
  await expect.poll(gap).toBeLessThan(2);

  // Up to read: wait for the scroll event, as a reader's scroll has long fired it when the next message arrives.
  await log.evaluate(
    (el) => new Promise((done) => (el.addEventListener('scroll', done, { once: true }), (el.scrollTop = 0))),
  );
  // A new message does not pull a reader down.
  messages.push({ id: 'a99', role: 'assistant', text: 'news' });
  events.send(JSON.stringify({ type: 'session.messages', sessionId: 'b1' }));
  await expect(log.getByText('news')).toBeAttached();
  await expect(page.getByRole('button', { name: '1 new' })).toBeVisible();
  expect(await log.evaluate((el) => el.scrollTop)).toBe(0);
  await page.getByRole('tab', { name: 'Ada' }).click();
  await expect.poll(gap).toBeLessThan(2);
});

for (const [device, width] of [
  ['desktop', 1280],
  ['phone', 390],
] as const)
  test(`${device} chat renders a Markdown table that wraps inside its bubble`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
    const text = [
      'Here is the **fruit** list:',
      '',
      '| Fruit | Ticket | Count | Price per kilogram | Notes about the delivery |',
      '|---|---|--:|--:|---|',
      '| Kiwi | [#16](https://example.test/16) | 12 | 3.50 | **ripe**, keep them cool until the weekend |',
      '| Mango | [#82](https://example.test/82) | 3 | 7.00 | `box-4` arrives a day later than the rest |',
      '',
      'That is all.',
    ].join('\n');
    let messages = [{ id: 'a1', role: 'assistant', text }];
    const { errors } = await mockApi(page, {
      '/api/bots': [{ slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 }],
      '/api/sessions': [awake],
      'POST /api/bots/ada/wake': { status: 200, json: awake },
      '/api/bots/ada/desk': { desk: null },
      '/api/sessions/b1/services': [],
    });
    await page.route('**/api/sessions/b1/messages*', (r) => r.fulfill({ json: messages }));
    let events!: { send: (data: string) => void };
    await page.routeWebSocket('**/api/events', (ws) => {
      events = ws;
      ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
    });
    await page.goto(device === 'phone' ? '/#/p/ai-portal/b1' : '/#/p/ai-portal');
    if (device === 'desktop') await openBotChat(page);
    const table = page.getByRole('table');
    await expect(table.getByRole('row')).toHaveCount(3);
    await expect(table.getByRole('link', { name: '#16' })).toHaveAttribute('href', 'https://example.test/16');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await sideScrollers(page)).toEqual([]);
    await page.screenshot({ path: `test-results/table-${device}.png` });

    // A reply that types itself in ends up as a table too.
    messages = [...messages, { id: 'a2', role: 'assistant', text: '| Nut | Bags |\n|---|---|\n| Cashew | 2 |' }];
    events.send(JSON.stringify({ type: 'session.messages', sessionId: 'b1' }));
    await expect(page.getByRole('table').last().getByRole('cell', { name: 'Cashew' })).toBeVisible();
    expect(errors).toEqual([]);
  });

for (const [view, width] of [
  ['phone', 390],
  ['desktop', 1280],
] as const)
  test(`${view} chat: reply to a message quotes it in the prompt, the quote jumps back`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    const bot = view === 'desktop';
    const filler = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, role: 'assistant', text: `Step ${i} done.` }));
    const open = { ...session, status: 'your-turn', ...(bot && { name: 'Ada', bot: 'ada' }) };
    const { errors, calls } = await mockApi(page, {
      '/api/sessions': [open],
      ...(bot && {
        '/api/bots': [{ slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 }],
        'POST /api/bots/ada/wake': { status: 200, json: open },
      }),
      '/api/sessions/s1/messages': [
        { id: 'a', role: 'assistant', text: 'Use the **new** route?' },
        ...filler,
        { id: 'u', role: 'user', text: '> Step 3 done.\n\nwhich one?' },
      ],
    });
    await page.goto(bot ? '/#/p/ai-portal' : '/#/p/ai-portal/s1');
    if (bot) await openBotChat(page);
    const log = page.getByRole('log', { name: 'Conversation' });
    // The quote of the transcript comes back as a box, without its ">".
    await expect(log.getByText('which one?', { exact: true })).toBeVisible();
    await log.getByRole('button', { name: 'Step 3 done.' }).click();
    await expect(log.locator('[data-id="f3"].flash')).toBeInViewport();

    const first = log.locator('[data-id="a"]');
    await first.scrollIntoViewIfNeeded();
    if (view === 'phone') {
      await first.evaluate((el) => {
        const at = (x: number) => [new Touch({ identifier: 1, target: el, clientX: x, clientY: 100 })];
        for (const [type, x] of [
          ['touchstart', 20],
          ['touchmove', 120],
          ['touchend', 120],
        ] as const)
          el.dispatchEvent(new TouchEvent(type, { touches: at(x), bubbles: true }));
      });
    } else {
      await first.hover();
      await first.getByRole('button', { name: 'Reply' }).click();
    }
    const quoted = page.getByRole('group', { name: 'Replying to' });
    await expect(quoted).toContainText('Use the new route?');
    await page.screenshot({ path: `test-results/chat-reply-${view}.png` });
    await page.getByRole('textbox', { name: /Message to/ }).fill('yes');
    // A second reply adds a quote, it does not replace the first; each can go on its own.
    const last = log.locator('[data-id="f11"]');
    await last.scrollIntoViewIfNeeded();
    for (const _ of [1, 2]) {
      await last.hover();
      await last.getByRole('button', { name: 'Reply' }).click();
    }
    await page.getByRole('button', { name: 'Remove quote' }).last().click();
    await page.getByRole('textbox', { name: /Message to/ }).fill('no');
    await page.screenshot({ path: `test-results/chat-quotes-${view}.png` });
    await page.getByRole('button', { name: 'Send', exact: true }).and(page.locator('.round')).click();
    await expect
      .poll(() => calls.find((c) => c.path === '/api/sessions/s1/paste')?.body)
      .toEqual({ text: '> Use the new route?\n\nyes\n\n> Step 11 done.\n\nno', submit: true });
    await expect(log.locator('.user').last().locator('.quote')).toHaveCount(2);
    await page.screenshot({ path: `test-results/chat-quotes-sent-${view}.png` });
    await expect(quoted).toHaveCount(0);
    expect(errors).toEqual([]);
  });

test('a bot chat answers the permission dialog of a crew session', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  const crew = {
    ...session,
    id: 'c1',
    name: 'Deploy helper',
    status: 'needs-you',
    startedBy: 'session:b1',
    pendingPermission: { tool: 'Bash', summary: 'deploy.sh', description: 'Deploys the demo site' },
  };
  const text = `Bash command\nDeploys the demo site\ndeploy.sh ${'--with-a-long-flag '.repeat(20)}\nDo you want to proceed?`;
  const dialog = {
    text,
    options: [
      { key: '1', label: 'Yes' },
      { key: '2', label: 'No' },
    ],
    blocksIn: '1:57',
  };
  const { errors, calls } = await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [awake, crew],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    '/api/sessions/c1/permission': { dialog },
    '/api/sessions/c1/services': [],
    '/api/sessions/b1/messages': [],
  });
  await page.goto('/#/p/ai-portal');
  await openBotChat(page);
  const card = page.getByRole('region', { name: 'Deploy helper needs you' });
  await expect(card.getByText('Deploys the demo site', { exact: true })).toBeVisible();
  await expect(card.getByText('declines it by itself in 1:57')).toBeVisible();
  await expect(card.getByText('Do you want to proceed?')).toBeVisible();
  await expect(card.getByRole('link', { name: 'Open session' })).toBeVisible();
  await page.screenshot({ path: 'test-results/bot-permission.png' });
  await card.getByRole('button', { name: 'No', exact: true }).click();
  await expect
    .poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/sessions/c1/permission')?.body)
    .toEqual({ key: '2', text });
  expect(errors).toEqual([]);
});

test('a bot chat takes the reply to a crew session that waits without a dialog', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  const crew = { ...session, id: 'c1', name: 'Deploy helper', status: 'needs-you', startedBy: 'session:b1' };
  const { errors, calls } = await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [awake, crew],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    '/api/sessions/c1/permission': { dialog: null },
    '/api/sessions/c1/services': [],
    '/api/sessions/c1/messages': [{ id: 'm1', role: 'assistant', text: 'The bill is unpaid. Retry once you paid?' }],
    'POST /api/sessions/c1/paste': { ok: true },
    '/api/sessions/b1/messages': [],
  });
  await page.goto('/#/p/ai-portal');
  await openBotChat(page);
  const card = page.getByRole('region', { name: 'Deploy helper needs you' });
  await expect(card.getByText('Retry once you paid?')).toBeVisible();
  await card.getByRole('textbox', { name: 'Reply to Deploy helper' }).fill('paid');
  await page.screenshot({ path: 'test-results/bot-crew-wait.png' });
  await card.getByRole('button', { name: 'Send' }).click();
  await expect
    .poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/sessions/c1/paste')?.body)
    .toEqual({ text: 'paid', submit: true });
  expect(errors).toEqual([]);
});

test('a question card under a long chat shows all options without scrolling inside', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const options = ['First', 'Second', 'Third'];
  const long = 'This sentence makes the question long. '.repeat(5);
  const asking = {
    ...session,
    id: 'b1',
    name: 'Ada',
    bot: 'ada',
    status: 'needs-you',
    pendingPermission: {
      tool: 'AskUserQuestion',
      summary: 'Two questions',
      questions: [
        { question: long, multiSelect: false, options, descriptions: options.map(() => long) },
        { question: 'When?', multiSelect: false, options: ['Now', 'Later'] },
      ],
    },
  };
  const messages = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, role: 'assistant', text: long }));
  await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [asking],
    'POST /api/bots/ada/wake': { status: 200, json: asking },
    '/api/sessions/b1/messages': messages,
  });
  await page.goto('/#/p/ai-portal');
  await openBotChat(page);
  const form = page.getByRole('group', { name: 'Answer', exact: true });
  await expect(page.getByRole('log', { name: 'Conversation' })).toContainText(long.trim());
  await expect(form.getByRole('button', { name: /Third/ })).toBeInViewport({ ratio: 1 });
  const hidden = (el: Element) => el.scrollHeight - el.clientHeight;
  expect(await form.evaluate(hidden)).toBeLessThanOrEqual(1);
  expect(await form.locator('xpath=ancestor::div[contains(@class,"prompts")]').evaluate(hidden)).toBeLessThanOrEqual(1);
});

const profileMocks = () => ({
  '/api/bots': [{ slug: 'mira', name: 'Mira', projectId: 'ai-portal', decisions: 0 }],
  '/api/bots/mira/profile': {
    project: 'ai-portal',
    version: 'v1',
    name: 'Mira',
    role: { path: 'bot.md', text: 'Waters the greenhouse.', version: 'r1' },
    memory: [{ path: 'memory/beds.md', text: 'Bed A is thirsty.', version: 'm1' }],
    hours: { days: ['mon', 'fri'], from: '08:00', to: '16:00' },
    checks: [{ name: 'Frost', command: './frost.sh', fails: 3, lines: null }],
    wakesToday: 2,
    reports: [{ at: '2026-10-19T09:00:00Z', text: 'Bed B is dry.' }],
  },
});
const writes = (calls: { method: string; path: string; body: unknown }[]) =>
  calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/api/bots/mira')).map((c) => c.body as any);

test('a bot profile saves its fields by itself, never a half-typed or invalid one', async ({ page }) => {
  const { errors, calls } = await mockApi(page, profileMocks());
  await page.goto('/#/bot/mira/profile');
  await expect(page.getByRole('heading', { name: 'Mira' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^(Save|Edit|Rename|Cancel)/ })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Heartbeat checks, a check is failing' })).toBeVisible();

  await page.getByRole('textbox', { name: 'bot.md' }).fill('Waters everything.');
  await expect.poll(() => writes(calls)).toEqual([{ path: 'bot.md', text: 'Waters everything.', base: 'r1' }]);
  calls.length = 0;

  // A tab switch does not wait for the debounce.
  await page.getByRole('tab', { name: 'Memory' }).click();
  await page.getByRole('textbox', { name: 'memory/beds.md' }).fill('Bed A is fine.');
  await page.getByRole('tab', { name: 'Working hours' }).click();
  expect(writes(calls)).toEqual([{ path: 'memory/beds.md', text: 'Bed A is fine.', base: 'm1' }]);
  calls.length = 0;

  await page.getByRole('tab', { name: 'Memory' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => calls.filter((c) => c.method === 'DELETE').length).toBe(1);
  await page.getByRole('tab', { name: 'Working hours' }).click();
  calls.length = 0;

  await page.getByLabel('From').fill('18:00');
  await expect(page.getByText('Not saved: the start has to be before the end')).toBeVisible();
  await page.getByRole('tab', { name: 'Recent reports' }).click();
  await page.locator('summary').click();
  await expect(page.getByText('Bed B is dry.')).toBeVisible();
  await page.getByRole('tab', { name: 'Working hours' }).click();
  await expect(page.getByLabel('From')).toHaveValue('18:00');
  expect(writes(calls)).toEqual([]);
  await page.getByLabel('From').fill('09:00');
  await expect.poll(() => writes(calls).at(-1)?.hours).toEqual({ days: ['mon', 'fri'], from: '09:00', to: '16:00' });
  calls.length = 0;

  // A command shub runs by itself: not while it is being typed, only once the field is left.
  await page.getByRole('tab', { name: 'Heartbeat checks' }).click();
  await page.getByRole('textbox', { name: 'Command' }).fill('./frost.sh --all');
  await page.waitForTimeout(1200);
  expect(writes(calls)).toEqual([]);
  // Leaving the page does not lose it.
  await page.evaluate(() => (location.hash = '#/bots'));
  await expect.poll(() => writes(calls).at(-1)?.checks).toEqual([{ name: 'Frost', command: './frost.sh --all' }]);
  expect(errors).toEqual([]);
});

test('a bot file changed on disk is not overwritten unasked, and typing survives a refresh', async ({ page }) => {
  const mocks: Record<string, any> = profileMocks();
  const { calls } = await mockApi(page, mocks);
  await page.goto('/#/bot/mira/profile');
  const role = page.getByRole('textbox', { name: 'bot.md' });
  await expect(role).toHaveValue('Waters the greenhouse.');

  // Untouched text follows the disk.
  const disk = (text: string, version: string) =>
    (mocks['/api/bots/mira/profile'] = {
      ...profileMocks()['/api/bots/mira/profile'],
      role: { path: 'bot.md', text, version },
    });
  disk('The bot wrote this.', 'r2');
  await page.getByRole('tab', { name: 'Role' }).click();
  await expect(role).toHaveValue('The bot wrote this.');

  disk('The bot wrote again.', 'r3');
  mocks['PUT /api/bots/mira/file'] = { status: 409, json: { error: 'the file changed meanwhile' } };
  await role.fill('Mine.');
  await expect(page.getByText('Changed on disk meanwhile.')).toBeVisible();
  await expect(role).toHaveValue('Mine.');
  expect(writes(calls)).toEqual([{ path: 'bot.md', text: 'Mine.', base: 'r2' }]);

  delete mocks['PUT /api/bots/mira/file'];
  await page.getByRole('button', { name: 'Overwrite with mine' }).click();
  await expect.poll(() => writes(calls).at(-1)).toEqual({ path: 'bot.md', text: 'Mine.', base: 'r3' });
});

test('a bot profile keeps its header in place on every tab, desktop and phone', async ({ baseURL }) => {
  // Its own browser: headless hides the scrollbars whose coming and going shifted the header.
  const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  // Reduced motion: the header is measured, not the slide between views.
  const page = await browser.newPage({ baseURL, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const mocks = profileMocks();
  mocks['/api/bots/mira/profile'].role.text = 'A long rule.\n'.repeat(80);
  await mockApi(page, mocks);
  for (const [width, url] of [
    [1400, '/#/bot/mira/profile'],
    [390, '/#/bot/mira/profile'],
  ] as const) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(url);
    const avatar = page.locator('.who .bot-avatar');
    for (const scroll of [0, 120]) {
      await page.getByRole('tab', { name: 'Role' }).click();
      await page.getByRole('textbox', { name: 'bot.md' }).waitFor();
      // The header's own scroller: the page or the panel.
      await avatar.evaluate((el, top) => {
        let box = el.parentElement;
        while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
        box!.scrollTop = top;
      }, scroll);
      const at = await avatar.boundingBox();
      for (const tab of ['Memory', 'Working hours', 'Heartbeat checks', 'Recent reports']) {
        await page.getByRole('tab', { name: tab }).click();
        expect(await avatar.boundingBox(), `${width} ${url} ${tab}, scrolled ${scroll}`).toEqual(at);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await browser.close();
});

test('only the bot profile badges the avatar with the project image', async ({ page }) => {
  const svg = (body: string) =>
    `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">${body}</svg>`)}`;
  const image = svg('<rect width="8" height="8" fill="teal"/><path d="M2 2h4v4H2z" fill="white"/>');
  const bot = {
    slug: 'ada',
    name: 'Ada',
    projectId: 'ai-portal',
    decisions: 0,
    avatar: svg('<circle cx="4" cy="4" r="4" fill="orange"/>'),
  };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  await mockApi(page, {
    '/api/projects': [{ ...project, resolvedIcon: { kind: 'image', path: image } }],
    '/api/bots': [bot],
    '/api/sessions': [awake],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    '/api/bots/ada/desk': { desk: null },
  });
  await page.goto('/#/bot/ada');
  await page.getByRole('link', { name: 'Profile of Ada' }).click();
  const badge = page.locator('.who .bot-avatar .badge');
  await expect(badge).toHaveAttribute('src', image);
  await expect(page.locator('.bot-avatar .badge')).toHaveCount(1);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
});

test('the bot list is a chat list: the latest message first, re-sorted live', async ({ page }) => {
  const bot = (slug: string, name: string, at: string, own: boolean) => ({
    slug,
    name,
    projectId: 'ai-portal',
    decisions: 0,
    last: { at, text: `${name} news`, own },
  });
  const ada = bot('ada', 'Ada', '2026-10-01T10:00:00Z', false);
  const bob = bot('bob', 'Bob', '2026-10-02T10:00:00Z', true);
  const bots = [ada, bob];
  await mockApi(page, { '/api/bots': bots });
  let events!: { send: (data: string) => void };
  await page.routeWebSocket('**/api/events', (ws) => {
    events = ws;
    ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
  });
  await page.goto('/#/bots');
  const rows = page.getByRole('list', { name: 'Bots' }).getByRole('button');
  await expect(rows).toHaveText([/Bob.*You: Bob news/, /Ada.*Ada news/]);
  ada.last = { at: new Date().toISOString(), text: 'Done', own: false };
  events.send(JSON.stringify({ type: 'bots.changed' }));
  await expect(rows).toHaveText([/Ada\s*\d{1,2}:\d\d.*Done/, /Bob/]);
});

for (const [device, width] of [
  ['desktop', 1280],
  ['phone', 390],
] as const)
  test(`${device} chat loads older messages on scrolling up, without a jump`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
    const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
    const range = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => ({
        id: `a${from + i}`,
        role: 'assistant',
        text: `line ${from + i}`,
      }));
    await mockApi(page, {
      '/api/bots': [bot],
      '/api/sessions': [awake],
      'POST /api/bots/ada/wake': { status: 200, json: awake },
    });
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    await page.route('**/api/sessions/b1/messages*', async (r) => {
      const older = new URL(r.request().url()).searchParams.has('before');
      if (older) await held;
      await r.fulfill({
        json: older
          ? { messages: range(0, 40), offset: 900, start: 0, reset: false }
          : { messages: range(40, 80), offset: 900, start: 500, reset: true },
      });
    });
    await page.goto('/#/p/ai-portal/b1');
    const log = page.getByRole('log', { name: 'Conversation' });
    await expect(log.getByText('line 79', { exact: true })).toBeInViewport();
    // The follow's own scroll event must have fired, as it has long before a reader scrolls: else the move up is missed.
    await log.evaluate((el) => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await log.evaluate((el) => (el.scrollTop = 100));
    const first = log.getByText('line 40', { exact: true });
    const before = (await first.boundingBox())!.y;
    release();
    await expect(log.getByText('line 0', { exact: true })).toBeAttached();
    await expect.poll(async () => Math.abs((await first.boundingBox())!.y - before)).toBeLessThan(2);
  });

for (const [device, width, touch] of [
  ['desktop', 1280, false],
  ['phone', 390, true],
] as const)
  test.describe(`${device} reactions`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: touch, isMobile: touch });

    test(`${device}: react to a bot chat message and take it back; the bot's reaction sits on yours`, async ({
      page,
    }) => {
      const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
      const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
      const { calls, errors } = await mockApi(page, {
        '/api/bots': [bot],
        '/api/sessions': [awake],
        '/api/sessions/b1/services': [],
        'POST /api/bots/ada/wake': { status: 200, json: awake },
      });
      await page.route('**/api/sessions/b1/messages*', (r) =>
        r.fulfill({
          json: {
            messages: [
              { id: 'u1', role: 'user', text: 'I broke the build' },
              { id: 'a1', role: 'assistant', text: 'It happens to the best.' },
              { id: 'a1:r0', role: 'reaction', emoji: '😂' },
            ],
            offset: 1,
            reset: true,
            start: 0,
            reactions: {},
          },
        }),
      );
      await page.goto('/#/p/ai-portal/b1');
      const log = page.getByRole('log', { name: 'Conversation' });
      await expect(log.locator('[data-id="u1"]').getByTitle('Ada reacted')).toHaveText('😂');
      const reply = log.locator('[data-id="a1"]');
      if (touch) {
        const box = (await reply.boundingBox())!;
        const cdp = await page.context().newCDPSession(page);
        const at = { x: box.x + 20, y: box.y + box.height / 2 };
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        await expect(page.getByRole('group', { name: 'Pick a reaction' })).toBeVisible();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await reply.hover();
        await reply.getByRole('button', { name: 'React' }).click();
      }
      const picker = page.getByRole('group', { name: 'Pick a reaction' });
      await expect(picker).toBeInViewport({ ratio: 1 });
      // Right of the bubble where there is room, else on its right edge (after the opening scale).
      const bubble = (await reply.boundingBox())!;
      await expect
        .poll(async () => {
          const at = (await picker.boundingBox())!;
          const width = page.viewportSize()!.width;
          const want = bubble.x + bubble.width + 8;
          return Math.abs(want + at.width <= width - 4 ? at.x - want : at.x + at.width - (bubble.x + bubble.width));
        })
        .toBeLessThan(2);
      await page.screenshot({ path: `test-results/reactions-${device}-picker.png` });
      await picker.getByRole('button', { name: '👍' }).click();
      const posted = () => calls.filter((c) => c.path === '/api/sessions/b1/reactions').map((c) => c.body);
      await expect.poll(posted).toEqual([{ message: 'a1', emoji: '👍', quote: 'It happens to the best.', own: false }]);
      await page.screenshot({ path: `test-results/reactions-${device}.png` });
      await reply.getByRole('button', { name: 'Remove your reaction 👍' }).click();
      await expect.poll(() => posted().at(-1)).toMatchObject({ emoji: null });
      await expect(reply.getByRole('button', { name: /Remove your reaction/ })).toHaveCount(0);
      // An own message leaves no room on its right: the picker ends at the bubble's right edge, all on screen.
      const own = log.locator('[data-id="u1"]');
      await own.getByRole('button', { name: 'React' }).dispatchEvent('click');
      const mine = (await own.boundingBox())!;
      await expect
        .poll(async () => {
          const at = (await picker.boundingBox())!;
          return Math.abs(at.x + at.width - (mine.x + mine.width));
        })
        .toBeLessThan(2);
      await expect(picker).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: `test-results/reactions-${device}-own.png` });
      expect(errors).toEqual([]);
    });
  });

test('the buttons beside a tall bubble are reachable from low in the message', async ({ page }) => {
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  const { errors } = await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [awake],
    '/api/sessions/b1/services': [],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
  });
  const tall = Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n\n');
  const messages = [
    { id: 'u1', role: 'user', text: tall },
    { id: 'a1', role: 'assistant', text: tall },
  ];
  await page.route('**/api/sessions/b1/messages*', (r) =>
    r.fulfill({ json: { messages, offset: 1, reset: true, start: 0, reactions: {} } }),
  );
  await page.goto('/#/p/ai-portal/b1');
  const log = page.getByRole('log', { name: 'Conversation' });
  for (const [id, own] of [
    ['a1', false],
    ['u1', true],
  ] as const) {
    const bubble = log.locator(`[data-id="${id}"]`);
    // The message's top is scrolled away, its lower part is on screen.
    await bubble.evaluate((el) => el.scrollIntoView({ block: 'end' }));
    const box = (await bubble.boundingBox())!;
    // Low in the bubble, close to the side the buttons are on.
    await page.mouse.move(own ? box.x + 20 : box.x + box.width - 20, box.y + box.height - 40);
    const reply = bubble.getByRole('button', { name: 'Reply' });
    await expect(reply).toBeInViewport({ ratio: 1 });
    const to = (await reply.boundingBox())!;
    // Up and sideways in one stroke, out of the bubble far below the buttons' starting place.
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 40 });
    await page.mouse.down();
    await page.mouse.up();
    const replying = page.getByRole('group', { name: 'Replying to' });
    await expect(replying).toBeVisible();
    await replying.getByRole('button', { name: 'Cancel reply' }).click();
    await expect(replying).toHaveCount(0);
  }
  // The reaction menu opens from a button far down and stays while the pointer goes to it.
  const bubble = log.locator('[data-id="a1"]');
  await bubble.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await bubble.hover({ position: { x: 40, y: (await bubble.boundingBox())!.height - 40 } });
  await bubble.getByRole('button', { name: 'React' }).click();
  const picker = page.getByRole('group', { name: 'Pick a reaction' });
  await expect(picker).toBeInViewport({ ratio: 1 });
  await picker.getByRole('button', { name: '👍' }).click();
  await expect(bubble.getByRole('button', { name: 'Remove your reaction 👍' })).toBeAttached();
  expect(errors).toEqual([]);
});

for (const [device, width, touch] of [
  ['desktop', 1280, false],
  ['phone', 390, true],
] as const)
  test.describe(`${device} chat times and new messages`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: touch, isMobile: touch });

    test(`${device}: a message tells its time; scrolled up, the way down counts what is new`, async ({ page }) => {
      const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
      const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
      const say = (id: string, role: string, at?: string) => ({ id, role, text: `line ${id}`, ...(at && { at }) });
      let messages = [
        say('old', 'assistant'),
        ...Array.from({ length: 30 }, (_, i) => say(`a${i}`, 'assistant', '2026-01-02T12:00:00Z')),
        say('u1', 'user', new Date().toISOString()),
      ];
      const { errors } = await mockApi(page, {
        '/api/bots': [bot],
        '/api/sessions': [awake],
        '/api/sessions/b1/services': [],
        'POST /api/bots/ada/wake': { status: 200, json: awake },
        '/api/bots/ada/desk': { desk: null },
      });
      await page.route('**/api/sessions/b1/messages*', (r) => r.fulfill({ json: messages }));
      let events!: { send: (data: string) => void };
      await page.routeWebSocket('**/api/events', (ws) => {
        events = ws;
        ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
      });
      await page.goto('/#/p/ai-portal/b1');
      const log = page.getByRole('log', { name: 'Conversation' });
      const mine = log.locator('[data-id="u1"]');
      await expect(mine).toBeInViewport();
      // Today is a clock time, another day carries its date; a message without a time shows none.
      await expect(mine.locator('.acts time')).toHaveText(/^\d{1,2}[:.]\d{2}(\s?[AP]M)?$/);
      await expect(log.locator('[data-id="a29"] time')).toHaveText(/0?[12][./]0?[12]/);
      await expect(log.locator('[data-id="old"] time')).toHaveCount(0);
      if (touch) {
        const box = (await mine.boundingBox())!;
        const cdp = await page.context().newCDPSession(page);
        const at = { x: box.x + 20, y: box.y + box.height / 2 };
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        const picker = page.getByRole('group', { name: 'Pick a reaction' });
        await expect(picker.locator('time')).toBeVisible();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.screenshot({ path: `test-results/chat-time-${device}.png` });
        await page.keyboard.press('Escape');
      } else {
        await expect(mine.locator('.acts')).toHaveCSS('opacity', '0');
        await mine.hover();
        await expect(mine.locator('.acts')).toHaveCSS('opacity', '1');
        await page.screenshot({ path: `test-results/chat-time-${device}.png` });
      }

      await log.evaluate(
        (el) => new Promise((done) => (el.addEventListener('scroll', done, { once: true }), (el.scrollTop = 0))),
      );
      const more = (id: string) => {
        messages = [...messages, say(id, 'assistant', new Date().toISOString())];
        events.send(JSON.stringify({ type: 'session.messages', sessionId: 'b1' }));
      };
      more('n1');
      await expect(page.getByRole('button', { name: '1 new' })).toBeVisible();
      more('n2');
      const down = page.getByRole('button', { name: '2 new' });
      await expect(down).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: `test-results/chat-new-${device}.png` });
      await down.click();
      await expect(log.getByText('line n2')).toBeInViewport();
      await expect(down).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  });

for (const [device, width] of [
  ['desktop', 1280],
  ['phone', 390],
] as const)
  test(`${device} bot chat: a bot's reply quotes the message and jumps to it`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
    const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
    const { errors } = await mockApi(page, {
      '/api/bots': [bot],
      '/api/sessions': [awake],
      '/api/sessions/b1/services': [],
      'POST /api/bots/ada/wake': { status: 200, json: awake },
    });
    const messages = [
      { id: 'u1', role: 'user', text: 'Where did I park the bike?' },
      ...Array.from({ length: 30 }, (_, i) => ({ id: `a${i}`, role: 'assistant', text: `line ${i}` })),
      { id: 'r1', role: 'assistant', text: 'By the door.', quote: 'park the bike' },
      { id: 'r2', role: 'assistant', text: 'Nothing to quote.', quote: 'never said' },
    ];
    await page.route('**/api/sessions/b1/messages*', (r) => r.fulfill({ json: messages }));
    await page.goto('/#/p/ai-portal/b1');
    const log = page.getByRole('log', { name: 'Conversation' });
    const quote = log.locator('[data-id="r1"]').getByRole('button', { name: 'Where did I park the bike?' });
    await expect(quote).toBeInViewport();
    await expect(log.locator('[data-id="r2"] .quote')).toHaveCount(0);
    await page.screenshot({ path: `test-results/bot-quote-${device}.png` });
    await quote.click();
    await expect(log.locator('[data-id="u1"]')).toBeInViewport();
    expect(errors).toEqual([]);
  });

test.describe('phone session chat', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a long press on a message shows its time and copy, no reactions', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const at = new Date().toISOString();
    const { errors } = await mockApi(page, {
      '/api/sessions': [{ ...session, status: 'your-turn' }],
      '/api/sessions/s1/messages': [
        { id: 'u', role: 'user', text: 'which one?', at },
        { id: 'a', role: 'assistant', text: 'The new route.', at },
      ],
    });
    await page.goto('/#/p/ai-portal/s1');
    const log = page.getByRole('log', { name: 'Conversation' });
    const cdp = await page.context().newCDPSession(page);
    const menu = page.getByRole('group', { name: 'Message', exact: true });
    for (const [id, text] of [
      ['a', 'The new route.'],
      ['u', 'which one?'],
    ]) {
      const box = (await log.locator(`[data-id="${id}"]`).boundingBox())!;
      const point = { x: box.x + 20, y: box.y + box.height / 2 };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await expect(menu.locator('time')).toBeVisible();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(menu.getByRole('button')).toHaveCount(1);
      await expect(menu).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: `test-results/session-menu-${id}.png` });
      await menu.getByRole('button', { name: 'Copy message' }).click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
      await expect(menu).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
});

for (const [device, width] of [
  ['desktop', 1280],
  ['phone', 390],
] as const)
  test(`${device} chat shows a background task's end as a quiet line, not as your message`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
    const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
    const { errors } = await mockApi(page, {
      '/api/bots': [bot],
      '/api/sessions': [awake],
      '/api/sessions/b1/services': [],
      'POST /api/bots/ada/wake': { status: 200, json: awake },
    });
    const messages = [
      { id: 'u1', role: 'user', text: 'Run the demo build.' },
      { id: 'a1', role: 'assistant', text: 'Running it.' },
      { id: 'e1', role: 'event', text: 'Background command "Demo build" completed (exit code 0)', status: 'completed' },
      { id: 'e2', role: 'event', text: 'Background command "Demo lint" failed (exit code 1)', status: 'failed' },
      { id: 'a2', role: 'assistant', text: 'Build fine, lint is not.' },
    ];
    await page.route('**/api/sessions/b1/messages*', (r) => r.fulfill({ json: messages }));
    await page.goto('/#/p/ai-portal/b1');
    const log = page.getByRole('log', { name: 'Conversation' });
    await expect(log.locator('.event')).toHaveText([/completed.*Demo build/, /failed.*Demo lint/]);
    await expect(log.locator('.event.failed')).toHaveCount(1);
    await expect(log.locator('.user')).toHaveCount(1);
    await page.screenshot({ path: `test-results/chat-event-${device}.png` });
    expect(errors).toEqual([]);
  });

for (const [device, width, theme] of [
  ['desktop', 1280, 'dark'],
  ['desktop', 1280, 'light'],
  ['phone', 390, 'dark'],
  ['phone', 390, 'light'],
] as const)
  test(`${device} ${theme} bot chat shows another bot's message with its avatar and colour`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    // No built-in light theme: a custom one.
    const tokens = { bg: '#ffffff', panel: '#f4f4f5', raised: '#ececef', line: '#e4e4e7', fg: '#18181b' };
    const face = (fill: string) =>
      `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="${fill}"/><circle cx="8" cy="10" r="4" fill="#fff"/></svg>`).toString('base64')}`;
    const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0, color: '#2563eb' };
    const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
    const { errors } = await mockApi(page, {
      '/api/bots': [
        { ...bot, avatar: face('#2563eb') },
        { slug: 'bo', name: 'Bo', projectId: 'ai-portal', decisions: 0, avatar: face('#15803d') },
      ],
      '/api/sessions': [awake],
      '/api/sessions/b1/services': [],
      'POST /api/bots/ada/wake': { status: 200, json: awake },
      ...(theme === 'light' && {
        '/api/config': { ...config, themes: [{ id: 'paper', name: 'Paper', tokens }], activeTheme: 'paper' },
      }),
    });
    const messages = [
      { id: 'u1', role: 'user', text: 'Plan the demo party.' },
      { id: 'a1', role: 'assistant', text: 'On it.' },
      { id: 'u2', role: 'user', from: 'Bo', text: 'The demo cake is ordered.' },
      { id: 'u3', role: 'user', from: 'Bo', text: 'Balloons too.' },
      { id: 'a2', role: 'assistant', text: 'Thanks, noted.' },
      { id: 'u4', role: 'user', from: 'Nobody', text: 'A bot this app does not know.' },
      { id: 'a3', role: 'assistant', to: 'bo', text: 'Please order candles too.' },
    ];
    await page.route('**/api/sessions/b1/messages*', (r) => r.fulfill({ json: messages }));
    await page.goto('/#/p/ai-portal/b1');
    const others = page.getByRole('log', { name: 'Conversation' }).locator('.user.from');
    await expect(others).toHaveCount(3);
    // One avatar per run of the same sender; the unknown one gets the stand-in.
    const rows = page.getByRole('log', { name: 'Conversation' }).locator('.row:has(.from)');
    await expect(rows.locator('.bot-avatar')).toHaveCount(2);
    await expect(rows.locator('.bot-avatar .fallback')).toHaveCount(1);
    const background = (n: number) => others.nth(n).evaluate((el) => getComputedStyle(el).backgroundColor);
    await expect.poll(async () => (await background(0)) !== (await background(2))).toBe(true);
    // What the bot sent Bo is a bubble of its own, tinted like Bo's.
    const told = page.getByRole('log', { name: 'Conversation' }).locator('.assistant.told');
    await expect(told.locator('.sender')).toHaveText('to Bo');
    await expect
      .poll(async () => (await told.evaluate((el) => getComputedStyle(el).backgroundColor)) === (await background(0)))
      .toBe(true);
    await page.screenshot({ path: `test-results/chat-from-bot-${device}-${theme}.png` });
    expect(errors).toEqual([]);
  });

test("a message's buttons show with the pointer anywhere beside it", async ({ page }) => {
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [awake],
    '/api/sessions/b1/services': [],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
  });
  const messages = [
    { id: 'u1', role: 'user', text: 'Hi.' },
    { id: 'a1', role: 'assistant', text: 'Hello.' },
    { id: 'u2', role: 'user', from: 'Bo', text: 'Ping.' },
  ];
  await page.route('**/api/sessions/b1/messages*', (r) => r.fulfill({ json: messages }));
  await page.goto('/#/p/ai-portal/b1');
  const log = page.getByRole('log', { name: 'Conversation' });
  const feed = (await log.boundingBox())!;
  for (const [id, side] of [
    ['u1', 'left'],
    ['a1', 'right'],
    ['u2', 'right'],
  ] as const) {
    const acts = log.locator(`[data-id="${id}"] .acts`);
    const bubble = (await log.locator(`[data-id="${id}"]`).boundingBox())!;
    await page.mouse.move(side === 'left' ? feed.x + 20 : feed.x + feed.width - 30, bubble.y + bubble.height / 2);
    await expect(acts).toHaveCSS('opacity', '1');
  }
  await page.screenshot({ path: 'test-results/chat-row-hover.png' });
});

test('phone view switches slide in from the side they head to', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  await mockApi(page, {
    '/api/bots': [bot],
    '/api/sessions': [awake],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    '/api/bots/ada/desk': { desk: null },
  });
  await page.goto('/#/');
  const moves = (view: string) => page.locator(view).evaluate((el) => getComputedStyle(el).animationName);
  await page.getByRole('link', { name: /Bots/ }).click();
  await expect.poll(() => moves('.bots-page')).toBe('nav-forward');
  await page.getByRole('button', { name: /^Ada/ }).click();
  await expect.poll(() => moves('.bot-page')).toBe('nav-forward');
  await page.getByRole('link', { name: 'All bots' }).click();
  await expect.poll(() => moves('.bots-page')).toBe('nav-back');
  await page.getByRole('link', { name: 'Back to overview' }).click();
  await expect.poll(() => moves('.overview')).toBe('nav-back');
});

test('a bot profile editor fills the height that is left', async ({ page }) => {
  await mockApi(page, profileMocks());
  for (const [width, url] of [
    [1400, '/#/bot/mira/profile'],
    [390, '/#/bot/mira/profile'],
  ] as const)
    for (const [tab, name] of [
      ['Role', 'bot.md'],
      ['Memory', 'memory/beds.md'],
    ]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(url);
      await page.getByRole('tab', { name: tab }).click();
      const editor = page.getByRole('textbox', { name });
      const gap = () => editor.evaluate((el) => window.innerHeight - el.getBoundingClientRect().bottom);
      // Below it only the save note, Delete and the padding.
      await expect.poll(gap, `${width} ${url} ${tab}`).toBeGreaterThanOrEqual(0);
      expect(await gap(), `${width} ${url} ${tab}`).toBeLessThan(110);
      // A low window: the editor keeps its minimum and the page scrolls.
      await page.setViewportSize({ width, height: 320 });
      expect((await editor.boundingBox())!.height).toBeGreaterThanOrEqual(190);
      await editor.scrollIntoViewIfNeeded();
      await expect(editor).toBeInViewport();
    }
});

test('a bot colour is picked on the profile and paints my bubbles in its chat', async ({ page }) => {
  const mocks: Record<string, any> = profileMocks();
  mocks['/api/bots/mira/profile'].color = '';
  const { errors, calls } = await mockApi(page, mocks);
  await page.goto('/#/bot/mira/profile');
  await page.getByRole('button', { name: 'Green' }).click();
  await expect.poll(() => writes(calls)).toEqual([{ base: 'v1', color: '#15803d' }]);
  expect(errors).toEqual([]);

  const chat = { ...session, bot: 'mira', name: 'Mira' };
  await mockApi(page, {
    '/api/bots': [{ slug: 'mira', name: 'Mira', projectId: 'ai-portal', decisions: 0, color: '#ffee00' }],
    '/api/sessions': [chat],
    '/api/sessions/s1/messages': [{ id: 'm1', role: 'user', text: 'Water them.' }],
  });
  await page.goto('/#/bot/mira');
  await page.reload();
  const bubble = page.getByRole('log').getByText('Water them.').locator('xpath=..');
  await expect(bubble).toHaveCSS('background-color', 'rgb(255, 238, 0)');
  await expect(bubble).toHaveCSS('color', 'rgb(0, 0, 0)');
});

test('switching bots fades chat and desk over and leaves nothing hidden, also on quick clicks', async ({ page }) => {
  const bots = ['ada', 'mira', 'zed'].map((slug) => ({ slug, name: slug, projectId: 'ai-portal', decisions: 0 }));
  const { errors } = await mockApi(page, { '/api/bots': bots });
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/#/bot/ada');
  await expect(page.getByText('ada is asleep')).toBeVisible();
  const root = page.locator('html');
  await page.evaluate(() => {
    location.hash = '#/bot/mira';
  });
  await expect(root).toHaveAttribute('data-bot', /leave|enter/);
  await page.evaluate(() => {
    location.hash = '#/bot/zed';
  });
  await expect(page.getByText('zed is asleep')).toBeVisible();
  await expect(root).not.toHaveAttribute('data-bot');
  for (const column of ['.bot-page > .middle', '.bot-page > .right'])
    await expect(page.locator(column)).toHaveCSS('opacity', '1');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    location.hash = '#/bot/ada';
  });
  await expect(page.getByText('ada is asleep')).toBeVisible();
  await expect(root).not.toHaveAttribute('data-bot');
  expect(errors).toEqual([]);
});

test('the bot header leads to the profile page and back, on desktop and phone', async ({ page }) => {
  const bots = [{ slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 }];
  const awake = { ...session, id: 'b1', name: 'Ada', bot: 'ada' };
  const { errors } = await mockApi(page, {
    '/api/bots': bots,
    '/api/sessions': [awake],
    '/api/bots/ada/profile': profileMocks()['/api/bots/mira/profile'],
  });
  for (const width of [1400, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/#/bot/ada');
    await page.getByRole('link', { name: 'Profile of Ada' }).click();
    await expect(page.getByRole('tablist', { name: 'Profile' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open session' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to the bot' }).click();
    await expect(page.getByRole('region', { name: 'Chat', exact: true })).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('switching bots keeps the columns filled and in place while the next one loads', async ({ page }) => {
  const bots = ['ada', 'mira'].map((slug) => ({ slug, name: slug, projectId: 'ai-portal', decisions: 0 }));
  const sessions = bots.map(({ slug }, i) => ({ ...session, id: `s${i + 1}`, bot: slug, name: slug }));
  const { errors } = await mockApi(page, { '/api/bots': bots, '/api/sessions': sessions });
  const slow = (url: string, json: unknown) =>
    page.route(url, async (r) => {
      await new Promise((done) => setTimeout(done, 250));
      await r.fulfill({ json, headers: CORS });
    });
  await slow('**/api/bots/*/desk', { desk: { updated: '', decisions: [], notes: '', working: '', prepared: '' } });
  await slow('**/api/bots/*/profile', profileMocks()['/api/bots/mira/profile']);
  await slow('**/api/sessions/*/messages*', [{ id: 'm1', role: 'user', text: 'Hi' }]);
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/#/bot/ada');
  await expect(page.getByText('Nothing for you.')).toBeVisible();
  await expect(page.getByRole('log').getByText('Hi')).toBeVisible();
  // Every frame of the switch: nothing of the columns may be missing or a different height.
  const worst = await page.evaluate(async () => {
    const seen = () =>
      ['.middle [role="log"]', '.middle .user', '.right section']
        .map((s) => {
          const box = document.querySelector(s);
          return `${s} ${box ? Math.round((box as HTMLElement).offsetHeight) : 'gone'}`;
        })
        .join(', ');
    const all = new Set([seen()]);
    const start = performance.now();
    location.hash = '#/bot/mira';
    while (performance.now() - start < 900) {
      await new Promise(requestAnimationFrame);
      all.add(seen());
    }
    return [...all];
  });
  expect(worst).toHaveLength(1);
  await expect(page.getByRole('link', { name: 'Profile of mira' })).toContainText('mira');
  expect(errors).toEqual([]);
});

test('a bot is put to sleep from its profile and woken again', async ({ page }) => {
  const chat = { ...session, bot: 'mira', name: 'Mira' };
  const mocks: Record<string, any> = {
    ...profileMocks(),
    '/api/sessions': [chat],
    'POST /api/sessions/s1/pause': { status: 200, json: { ...chat, status: 'paused' } },
    'POST /api/bots/mira/tell': { status: 200, json: { ok: true } },
    'POST /api/bots/mira/wake': { status: 200, json: chat },
  };
  const { errors, calls } = await mockApi(page, mocks);
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto('/#/bot/mira');
  await page.getByRole('link', { name: 'Profile of Mira' }).click();
  await page.getByRole('button', { name: 'Put to sleep' }).click();
  await expect.poll(() => calls.some((c) => c.path === '/api/sessions/s1/pause')).toBe(true);
  mocks['/api/sessions'] = [{ ...chat, status: 'paused' }];
  await page.goto('/#/bot/mira');
  await page.reload();
  await expect(page.getByText('Mira is asleep. A message wakes it.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Profile of Mira' })).toContainText('asleep');
  await expect(page.getByRole('button', { name: 'Wake Mira' })).toBeVisible();
  await page.screenshot({ path: 'test-results/wake-bot-desktop.png' });
  // The old chat stays, and the first message goes through the server, which wakes the bot.
  await page.getByLabel('Message to Mira').fill('Good morning');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect
    .poll(() => calls.find((c) => c.path === '/api/bots/mira/tell')?.body)
    .toEqual({ message: 'Good morning' });
  await expect(page.getByRole('log', { name: 'Conversation' })).toContainText('Good morning');
  await page.getByRole('button', { name: 'Wake Mira' }).click();
  await expect.poll(() => calls.some((c) => c.path === '/api/bots/mira/wake')).toBe(true);
  expect(errors).toEqual([]);
});

test('sleeping bots sit in their own part of the bot list', async ({ page }) => {
  const bot = (slug: string, name: string, at: string) => ({
    slug,
    name,
    projectId: 'ai-portal',
    decisions: 0,
    last: { at, text: 'hi', own: false },
  });
  const { errors } = await mockApi(page, {
    // Ada is asleep and chatted last, Bo is awake.
    '/api/bots': [bot('ada', 'Ada', '2026-01-05T10:00:00Z'), bot('bo', 'Bo', '2026-01-05T09:00:00Z')],
    '/api/sessions': [{ ...session, id: 'b1', name: 'Bo', bot: 'bo' }],
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/bots');
  await expect(page.getByRole('list', { name: 'Bots' }).getByRole('listitem')).toHaveText([/Bo/, 'Asleep', /Ada/]);
  expect(errors).toEqual([]);
});

for (const [layout, size] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 844 }],
] as const)
  test(`${layout}: what a gone machine left open is offered where you land, one click continues it`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const offer = { claudeSessionId: 'c1', projectId: 'p', name: 'Fix the login', host: 'tower', complete: true };
    const { errors, calls } = await mockApi(page, {
      '/api/group/handovers': [{ ...offer, lastAt: '2026-10-29T10:00:00Z' }],
      'POST /api/group/continue': { id: 'p-9', projectId: 'p', kind: 'claude', name: 'Fix the login' },
    });
    await page.goto('/#/');
    const section = page.getByRole('region', { name: 'Continue here' });
    await expect(section.getByText('Left open on tower')).toBeVisible();
    await section.getByRole('button', { name: 'Continue here' }).click();
    await expect
      .poll(() => calls.find((c) => c.path === '/api/group/continue')?.body)
      .toEqual({ claudeSessionId: 'c1' });
    await expect(page).toHaveURL(/#\/p\/p\/p-9/);
    expect(errors).toEqual([]);
  });

/** Everything that could show a horizontal scrollbar: it scrolls (or the page does) and its content is wider. */
const sideScrollers = (page: Page) =>
  page.evaluate(() =>
    [document.documentElement, ...document.body.querySelectorAll('*')]
      .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth) // 0: a closed panel
      // A button wider than its box, or past the edge of the window, is cut off: as bad as a scrollbar.
      .filter(
        (el) =>
          el === document.documentElement ||
          el.tagName === 'BUTTON' ||
          /auto|scroll/.test(getComputedStyle(el).overflowX),
      )
      .map((el) => `${el.tagName}.${el.className} ${el.scrollWidth}>${el.clientWidth}`),
  );

for (const [view, width, touch] of [
  ['phone', 360, true],
  ['narrow window', 360, false],
  ['desktop', 1280, false],
] as const)
  test.describe(() => {
    test.use({ hasTouch: touch, isMobile: touch });
    test(`${view} chat never scrolls sideways, whatever it shows`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const long = 'unbroken'.repeat(40);
      const url = `https://example.test/${'segment/'.repeat(30)}end`;
      const cols = Array.from({ length: 9 }, (_, i) => `Column${i}`);
      const md = [
        `# ${long}`,
        `A link ${url} and \`/srv/${long}\` inline.`,
        `> ${long}`,
        `- ${long}\n- [ ] ${long}`,
        '```\n' + `run --flag ${long} ${'--more '.repeat(40)}` + '\n```',
        `| ${cols.join(' | ')} |\n|${'---|'.repeat(9)}\n| ${cols.map((c) => c + 'value').join(' | ')} |`,
        `| Path | Note |\n|---|---|\n| ${long} | ${url} |`,
      ].join('\n\n');
      const awake = {
        ...session,
        id: 'b1',
        name: 'Ada',
        bot: 'ada',
        status: 'needs-you',
        pendingCommands: [
          { command: `run ${long}` },
          { command: url, session: 's2' },
          { command: 'ls', cwd: `/${long}` },
        ],
        pendingChoices: [`${'a whole sentence '.repeat(8)}end`, long],
        pendingPermission: {
          tool: 'AskUserQuestion',
          summary: long,
          questions: [{ question: long, multiSelect: false, options: [long, url], descriptions: [url, long] }],
        },
      };
      const { errors } = await mockApi(page, {
        '/api/bots': [{ slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 }],
        '/api/sessions': [awake, { ...session, id: 's2', name: `${'long session name '.repeat(6)}end` }],
        'POST /api/bots/ada/wake': { status: 200, json: awake },
        '/api/bots/ada/desk': {
          desk: {
            decisions: [{ question: long, advice: md, choices: [long, url] }],
            notes: md,
            working: md,
            prepared: md,
          },
        },
        '/api/sessions/b1/services': [],
        '/api/sessions/b1/messages': [
          { id: 'a1', role: 'assistant', text: md, at: '2026-10-19T14:02:00Z' },
          { id: 'u1', role: 'user', text: `> ${long}\n\n${long} ${url}` },
          { id: 't1', role: 'tool', name: 'Bash', summary: long, status: 'ok', result: long },
          { id: 'a2', role: 'assistant', text: url, quote: long },
        ],
      });
      await page.goto(view !== 'desktop' ? '/#/p/ai-portal/b1' : '/#/p/ai-portal');
      if (view === 'desktop') await openBotChat(page);
      await expect(page.getByRole('table').first()).toBeVisible();
      await expect(page.getByRole('group', { name: 'Answer', exact: true })).toBeVisible();
      await page.getByRole('textbox', { name: /Message to/ }).fill(`${long}\n${url}`);
      for (const d of await page.locator('details').all())
        await d.evaluate((el) => ((el as HTMLDetailsElement).open = true));
      expect(await sideScrollers(page)).toEqual([]);
      // The desk beside the chat is part of the page on a desktop.
      if (view === 'desktop') {
        await expect(page.getByRole('complementary', { name: 'Desk' }).getByRole('table').first()).toBeVisible();
      }
      await page.screenshot({ path: `test-results/chat-wide-${view.replace(' ', '-')}.png` });
      expect(errors).toEqual([]);
    });
  });

for (const [view, width] of [
  ['desktop', 1280],
  ['phone', 390],
] as const)
  test(`${view} bot list: right click opens the bot's menu`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const chat = { ...session, name: 'Ada', bot: 'ada' };
    const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0, unread: '2026-10-09T09:30:00Z' };
    const { errors } = await mockApi(page, {
      '/api/sessions': [chat],
      '/api/bots': [bot],
      'POST /api/sessions/s1/pause': { status: 200, json: {} },
      '/api/bots/ada/desk': { desk: null },
    });
    await page.goto('/#/bots');
    await page.getByRole('list', { name: 'Bots' }).getByRole('button', { name: /Ada/ }).click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Ada menu' });
    await expect(menu.getByRole('menuitem')).toHaveText([
      'Mark as read',
      'Put to sleep',
      'Open profile',
      'Fresh start',
    ]);
    await expect(menu.getByRole('separator')).toHaveCount(2);
    await page.screenshot({ path: `test-results/bot-menu-${view}.png` });
    const paused = page.waitForRequest((r) => r.url().endsWith('/api/sessions/s1/pause') && r.method() === 'POST');
    await menu.getByRole('menuitem', { name: 'Put to sleep' }).click();
    await paused;
    await expect(menu).toHaveCount(0);
    expect(errors).toEqual([]);
  });

test.describe('bot list on a touch screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a long press opens the menu instead of the bot; Wake wakes a sleeping one', async ({ page }) => {
    const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
    const { errors } = await mockApi(page, {
      '/api/bots': [bot],
      'POST /api/bots/ada/wake': { status: 200, json: { ...session, name: 'Ada', bot: 'ada' } },
    });
    await page.goto('/#/bots');
    const row = page.getByRole('list', { name: 'Bots' }).getByRole('button', { name: /Ada/ });
    const box = (await row.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    const menu = page.getByRole('menu', { name: 'Ada menu' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Mark as unread', 'Wake', 'Open profile']);
    await expect(menu.getByRole('separator')).toHaveCount(1);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.screenshot({ path: 'test-results/bot-menu-longpress.png' });
    await expect(page).toHaveURL(/#\/bots$/);
    const woken = page.waitForRequest((r) => r.url().endsWith('/api/bots/ada/wake') && r.method() === 'POST');
    await menu.getByRole('menuitem', { name: 'Wake' }).tap();
    await woken;
    expect(errors).toEqual([]);
  });
});

test('a new unread of a bot rings once, not the history; Settings picks and mutes the sound', async ({ page }) => {
  await page.addInitScript(() => {
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when) {
      (window as unknown as { tones: number[] }).tones.push(this.frequency.value);
      start.call(this, when);
    };
    (window as unknown as { tones: number[] }).tones = [];
  });
  const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0, unread: '2026-01-01T00:00:00.000Z' };
  await mockApi(page);
  let unread = bot.unread;
  await page.route('**/api/bots', (r) => r.fulfill({ json: [{ ...bot, unread }] }));
  let send: (data: string) => void = () => {};
  await page.routeWebSocket('**/api/events', (ws) => {
    send = (data) => ws.send(data);
    ws.send(JSON.stringify({ type: 'hello', apiVersion: 1 }));
  });
  const tones = () => page.evaluate(() => (window as unknown as { tones: number[] }).tones);
  const reply = async (at: string) => {
    unread = at;
    const loaded = page.waitForResponse('**/api/bots');
    send(JSON.stringify({ type: 'bots.changed' }));
    await loaded;
  };

  await page.goto('/#/settings/sessions');
  const sounds = page.getByRole('group', { name: 'Sound' });
  await expect(sounds).toBeVisible();
  expect(await tones()).toEqual([]);
  await sounds.getByRole('button', { name: 'Knock' }).click();
  await expect.poll(async () => (await tones()).length).toBe(2); // the preview
  await reply('2026-01-02T00:00:00.000Z');
  await expect.poll(async () => (await tones()).length).toBe(4);

  // A chosen upload that is gone: the first built-in sound rings instead.
  await page.route('**/api/sounds/gone.wav', (r) => r.fulfill({ status: 404, json: { error: 'no such sound' } }));
  await page.evaluate(() => localStorage.setItem('shub.sound', '{"sound":"file:gone.wav"}'));
  await reply('2026-01-03T00:00:00.000Z');
  await expect.poll(async () => (await tones()).length).toBe(6);

  await page.getByLabel('Play a sound').uncheck();
  await reply('2026-01-04T00:00:00.000Z');
  await page.waitForTimeout(300);
  expect((await tones()).length).toBe(6);
});

test('a question of a bot job lies on its desk, and its jobs are switched in the profile', async ({ page }) => {
  const awake = { ...session, id: 'b1', name: 'Ada', status: 'your-turn', bot: 'ada' };
  const ask = { key: 'run:k:0', text: 'Merge it now?', url: 'https://example.org/1', at: '', from: 'run' };
  const jobs = { configured: true, on: false, changed: false, actions: ['review'], running: [], paused: [], asks: [] };
  const { calls } = await mockApi(page, {
    '/api/bots': [{ slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 1 }],
    '/api/sessions': [awake],
    'POST /api/bots/ada/wake': { status: 200, json: awake },
    '/api/bots/ada/desk': { desk: { decisions: [], todos: [], notes: '', prepared: '', working: '', asks: [ask] } },
    '/api/bots/ada/profile': {
      project: 'ai-portal',
      version: 'v1',
      name: 'Ada',
      role: { path: 'bot.md', text: '', version: 'r1' },
      memory: [],
      hours: { days: ['mon'], from: '09:00', to: '17:00' },
      checks: [],
      wakesToday: 0,
      reports: [],
      jobs,
    },
  });
  await page.goto('/#/p/ai-portal');
  await openBotChat(page);
  const desk = page.getByRole('complementary', { name: 'Desk' });
  await expect(desk).toContainText('Merge it now?');
  await desk.screenshot({ path: 'test-results/bot-job-desk.png' });
  await desk.getByRole('button', { name: 'Done' }).click();
  await expect
    .poll(() => calls.find((c) => c.path === '/api/bots/ada/tell')?.body)
    .toEqual({ ask: 'run:k:0', choice: 'done' });
  await page.getByRole('link', { name: 'Profile of Ada' }).click();
  await page.getByRole('tab', { name: 'Jobs' }).click();
  await page.screenshot({ path: 'test-results/bot-jobs-tab.png' });
  await page.getByRole('checkbox', { name: 'Jobs on' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/api/bots/ada/jobs')?.body).toEqual({ do: 'on' });
});

for (const [device, size] of [
  ['desktop', { width: 1280, height: 860 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`a handed command opens its terminal inside the bot chat on the ${device}`, async ({ page }) => {
    await page.setViewportSize(size);
    const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
    const chat = { ...session, bot: 'ada', pendingCommands: [{ command: 'sudo true' }] };
    const shell = { ...session, id: 'sh1', kind: 'shell', name: 'Terminal 1', parentId: 's1', status: 'idle' };
    const { errors, calls } = await mockApi(page, {
      '/api/bots': [bot],
      '/api/sessions': [chat],
      'POST /api/sessions': { status: 200, json: shell },
    });
    const typed: string[] = [];
    await page.routeWebSocket('**/api/terminals/sh1**', (ws) => {
      ws.onMessage((m) => typed.push(String(m)));
      ws.send('[sudo] password:');
    });
    await page.goto('/#/bot/ada');
    await page.getByRole('button', { name: 'Open in terminal' }).click();
    const panel = page.getByRole('region', { name: 'Terminal in this chat' });
    await expect(panel.locator('.xterm')).toBeVisible();
    await expect(page).toHaveURL(/#\/bot\/ada$/);
    await expect.poll(() => calls.find((c) => c.path === '/api/sessions/sh1/paste')).toBeTruthy();
    await panel.locator('.xterm').click();
    await page.keyboard.type('pw');
    await expect.poll(() => typed.join('')).toContain('pw');
    await expect(panel.getByRole('link', { name: 'Open as tab' })).toHaveAttribute('href', '#/p/ai-portal/sh1');
    // Minimizing keeps the shell: nothing closes it, and it can be shown again.
    await panel.getByRole('button', { name: 'Minimize terminal, it keeps running' }).click();
    await expect(panel).toBeHidden();
    await page.getByRole('button', { name: 'Show Terminal 1' }).click();
    await expect(panel).toBeVisible();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await page.screenshot({ path: `test-results/bot-terminal-buttons-${device}.png` });
    // Closing ends the shell and takes the panel with it.
    await panel.getByRole('button', { name: 'Close terminal, ends the shell' }).click();
    await expect(panel).toBeHidden();
    await expect
      .poll(() => calls.filter((c) => c.method === 'DELETE').map((c) => c.path))
      .toEqual(['/api/sessions/sh1']);
    await expect(page.getByRole('button', { name: 'Show Terminal 1' })).toBeHidden();
    expect(errors).toEqual([]);
  });
}

for (const [device, size] of [
  ['desktop', { width: 1280, height: 860 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`the bot chat opens its terminal at any time on the ${device}`, async ({ page }) => {
    await page.setViewportSize(size);
    const bot = { slug: 'ada', name: 'Ada', projectId: 'ai-portal', decisions: 0 };
    const chat = { ...session, bot: 'ada' };
    const shell = { ...session, id: 'sh1', kind: 'shell', name: 'Terminal 1', parentId: 's1', status: 'idle' };
    const { errors, calls } = await mockApi(page, {
      '/api/bots': [bot],
      '/api/sessions': [chat],
      'POST /api/sessions': { status: 200, json: shell },
    });
    await page.routeWebSocket('**/api/terminals/sh1**', (ws) => ws.send('$ '));
    await page.goto('/#/bot/ada');
    const toggle = page.getByRole('button', { name: /^Terminal( \(Alt T\))?$/ });
    const panel = page.getByRole('region', { name: 'Terminal in this chat' });
    await toggle.click();
    await expect(panel.locator('.xterm')).toBeVisible();
    await page.screenshot({ path: `test-results/bot-terminal-${device}.png` });
    await toggle.click();
    await expect(panel).toBeHidden();
    // The hidden shell comes back; no second one is started.
    await toggle.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press('Alt+t');
    await expect(panel).toBeHidden();
    const starts = calls.filter((c) => c.method === 'POST' && c.path === '/api/sessions');
    expect(starts.map((c) => c.body)).toEqual([{ projectId: 'ai-portal', kind: 'shell', parentId: 's1' }]);
    expect(errors).toEqual([]);
  });
}

test('the start view applies to a bare address only, and is kept in this browser', async ({ page }) => {
  const { errors } = await mockApi(page);
  await page.goto('/#/settings/appearance');
  await page.getByLabel('Open shub on').selectOption('bots');
  await page.goto('/');
  await expect(page).toHaveURL(/\/#\/bots$/);
  // A link that names a view, or a notification's query, wins.
  await page.goto('/#/settings/sessions');
  await page.reload();
  await expect(page).toHaveURL(/\/#\/settings\/sessions$/);
  await page.goto('/?session=gone');
  await expect(page).not.toHaveURL(/#\/bots/);
  await page.goto('/#/settings/appearance');
  await page.getByLabel('Open shub on').selectOption('');
  await page.goto('/');
  await expect(page).not.toHaveURL(/#\/bots/);
  expect(errors).toEqual([]);
});

test('emoji shortcodes: popup picks with Enter without sending, a closed one is replaced', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors, calls } = await mockApi(page, { '/api/sessions': [session] });
  await page.goto('/#/p/ai-portal/s1');
  const field = page.getByLabel('Message to Claude');
  await field.pressSequentially('hi :cr');
  await expect(page.getByRole('option', { name: ':cry:' })).toBeVisible();
  await field.press('Enter');
  await expect(field).toHaveValue('hi 😢');
  await field.pressSequentially(' :slight-smile: :fir');
  await page.getByRole('option', { name: ':fire:' }).click();
  await expect(field).toHaveValue('hi 😢 🙂 🔥');
  await field.pressSequentially(' :ta');
  await field.press('Escape');
  await expect(page.getByRole('listbox', { name: 'Emoji' })).toBeHidden();
  expect(calls.filter((c) => c.path.endsWith('/paste'))).toEqual([]);
  // The terminal's own input line has the same popup.
  await showTerminal(page);
  await field.fill('');
  await field.pressSequentially('ok :+1: :roc');
  await field.press('Tab');
  await expect(field).toHaveValue('ok 👍 🚀');
  expect(errors).toEqual([]);
});

for (const device of ['desktop', 'phone'] as const) {
  test.describe(() => {
    test.use(device === 'phone' ? { hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } } : {});
    test(`${device}: opening or switching a bot chat puts the cursor in its input with a mouse only`, async ({
      page,
    }) => {
      const bots = ['Ada', 'Mira', 'Zed'].map((name) => ({
        slug: name.toLowerCase(),
        name,
        projectId: 'ai-portal',
        decisions: 0,
      }));
      const awake = bots.slice(0, 2).map((b) => ({
        ...session,
        id: `b-${b.slug}`,
        name: b.name,
        status: 'your-turn',
        bot: b.slug,
      }));
      await mockApi(page, { '/api/bots': bots, '/api/sessions': awake });
      await page.route('**/api/sessions/*/messages*', (r) => r.fulfill({ json: [] }));
      await page.goto('/#/bot/ada');
      // Zed is asleep: its first-message field counts as the chat input too.
      for (const name of ['Ada', 'Mira', 'Zed', 'Ada']) {
        await page.evaluate((hash) => (location.hash = hash), `#/bot/${name.toLowerCase()}`);
        const input = page.getByRole('textbox', { name: `Message to ${name}` });
        await expect(input).toBeVisible();
        if (device === 'desktop') await expect(input).toBeFocused();
        else await expect(input).not.toBeFocused();
      }
      if (device === 'phone') return;
      await page.keyboard.press('Alt+KeyK');
      const search = page.getByRole('dialog', { name: 'Search projects and sessions' }).getByRole('combobox');
      await expect(search).toBeFocused();
      await page.evaluate(() => (location.hash = '#/bot/mira'));
      await expect(page.locator('.bot-page').getByLabel('Message to Mira')).toBeVisible();
      await expect(search).toBeFocused();
    });
  });
}
