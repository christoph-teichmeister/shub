// Chrome pane backend: one headless Chrome (a copy of the user's profile, so logins and extensions work) streamed to the web app.
// /api/chrome is a WebSocket: JPEG frames (binary) go out, JSON control and input messages come in. Chrome is driven over a
// DevTools pipe (no debugging port). Desktop only: the profile carries real logins, so the socket must come from
// 127.0.0.1 without proxy headers (same test as the session browser); phone and tailnet callers get 403.
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { ROUTES } from '../../shared/api.ts';
import { HttpError, isUser, requireUser } from '../api/router.ts';
import { keepAlive, onUpgrade } from '../api/upgrade.ts';
import type { Context } from '../context.ts';
import type { Services } from '../services.ts';
import type { ShubModule } from '../module.ts';
import { local } from '../preview/index.ts';
import { Cdp, type CdpEvent } from './cdp.ts';

// What a logged-in Chrome needs from the real profile; the rest (caches, history, 5 GB) stays behind.
const COPY = [
  'Preferences',
  'Secure Preferences',
  'Cookies',
  'Login Data',
  'Web Data',
  'Extensions',
  'Local Extension Settings',
  'Extension State',
  'Extension Rules',
  'Extension Scripts',
  'Managed Extension Settings',
  'Extension Cookies',
  'Local Storage',
  'Sync Extension Settings',
];

export function seedProfile(from: string, to: string): void {
  mkdirSync(join(to, 'Default'), { recursive: true });
  if (existsSync(join(from, 'Local State'))) cpSync(join(from, 'Local State'), join(to, 'Local State'));
  for (const name of COPY) {
    const src = join(from, 'Default', name);
    if (existsSync(src)) cpSync(src, join(to, 'Default', name), { recursive: true });
  }
}

/** Only http(s) is navigable: no file:, chrome:, javascript: through the pane. */
export function navigable(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

const num = (v: unknown, max = 100_000) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(-max, Math.min(max, v)) : 0;
const MOUSE = new Set(['mousePressed', 'mouseReleased', 'mouseMoved', 'mouseWheel']);
const KEY = new Set(['keyDown', 'rawKeyDown', 'keyUp']);
const BUTTON = new Set(['none', 'left', 'middle', 'right']);

/** Whitelist of what a client may make Chrome do; anything else is dropped. */
export function toCdp(msg: any): { method: string; params: object } | null {
  switch (msg?.t) {
    case 'mouse':
      if (!MOUSE.has(msg.type)) return null;
      return {
        method: 'Input.dispatchMouseEvent',
        params: {
          type: msg.type,
          x: num(msg.x),
          y: num(msg.y),
          button: BUTTON.has(msg.button) ? msg.button : 'none',
          buttons: num(msg.buttons, 31),
          clickCount: num(msg.clickCount, 3),
          modifiers: num(msg.modifiers, 15),
          deltaX: num(msg.deltaX),
          deltaY: num(msg.deltaY),
        },
      };
    case 'key':
      if (!KEY.has(msg.type)) return null;
      return {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: msg.type,
          key: String(msg.key ?? '').slice(0, 32),
          code: String(msg.code ?? '').slice(0, 32),
          text: typeof msg.text === 'string' ? msg.text.slice(0, 8) : undefined,
          windowsVirtualKeyCode: num(msg.vk, 255),
          modifiers: num(msg.modifiers, 15),
          commands: msg.selectAll ? ['selectAll'] : undefined,
        },
      };
    case 'text':
      return typeof msg.text === 'string'
        ? { method: 'Input.insertText', params: { text: msg.text.slice(0, 100_000) } }
        : null;
    default:
      return null;
  }
}

const CURSORS = new Set([
  'default', 'pointer', 'text', 'vertical-text', 'move', 'grab', 'grabbing', 'crosshair', 'help', 'wait', 'progress',
  'not-allowed', 'no-drop', 'copy', 'alias', 'cell', 'context-menu', 'zoom-in', 'zoom-out', 'all-scroll',
  'col-resize', 'row-resize', 'n-resize', 'e-resize', 's-resize', 'w-resize', 'ne-resize', 'nw-resize', 'se-resize',
  'sw-resize', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize',
]); // prettier-ignore

/** The CSS cursor of the element at (x, y); headless Chrome draws none, so the pane asks the page. */
export const cursorProbe = (x: number, y: number): string =>
  `(() => { const e = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)}); if (!e) return 'default';
    const c = getComputedStyle(e).cursor; if (c !== 'auto') return c;
    if (e.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, [contenteditable=""], [contenteditable="true"]')) return 'text';
    // Chrome shows the I-beam over selectable text; approximated as an element that holds text itself.
    const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    return own && getComputedStyle(e).userSelect !== 'none' ? 'text' : 'default'; })()`;

/** A computed cursor like `url(a.png) 2 2, pointer` -> its fallback keyword, only if it is a known one. */
export function cursorName(value: unknown): string {
  const name = String(value).split(',').at(-1)!.trim();
  return CURSORS.has(name) ? name : 'default';
}

/** Headless Chrome has no clipboard: pages that copy (GitLab "Copy link") call this binding, the pane puts the text on the user's. */
export const COPY_HOOK = `(() => {
  if (window.__shubCopy) return; window.__shubCopy = true;
  const send = (t) => { try { if (t) shubCopy(String(t).slice(0, 100000)); } catch {} };
  if (navigator.clipboard) navigator.clipboard.writeText = (t) => (send(t), Promise.resolve());
  const exec = document.execCommand.bind(document);
  document.execCommand = (cmd, ...a) => {
    if (String(cmd).toLowerCase() === 'copy') {
      const e = document.activeElement;
      send(e && typeof e.selectionStart === 'number' ? e.value.slice(e.selectionStart, e.selectionEnd) : getSelection().toString());
    }
    return exec(cmd, ...a);
  };
})()`;

/** The page's selected text, also inside a focused input; headless Chrome's own Ctrl+C reaches no clipboard. */
export const SELECTION = `(() => {
  const e = document.activeElement;
  return e && typeof e.selectionStart === 'number' ? e.value.slice(e.selectionStart, e.selectionEnd) : getSelection().toString();
})()`;

/** Frames only flow when the page changes; this ping lets the pane tell a still page from a dead socket. */
export function heartbeat(ws: WebSocket, every = 10_000): void {
  const timer = setInterval(() => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ t: 'ping' })), every);
  ws.on('close', () => clearInterval(timer));
}

export const DOWNLOADS = join(homedir(), 'Downloads');
const ZOOMS = [0.25, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
/** The next step of Chrome's zoom ladder; `reset` (or anything unknown) goes back to 100%. */
export function zoomStep(zoom: number, dir: unknown): number {
  const i = ZOOMS.findIndex((z) => z >= zoom - 1e-6);
  if (dir === 'in') return ZOOMS[Math.min(ZOOMS.length - 1, i + 1)];
  if (dir === 'out') return ZOOMS[Math.max(0, i - 1)];
  return 1;
}

const MAX_UPLOAD = 25_000_000;
/** Files from the pane (pasted image, dropped file) as {name, type, data(base64)}, capped; anything else is dropped. */
export function uploads(raw: unknown): { name: string; type: string; data: string }[] {
  if (!Array.isArray(raw)) return [];
  let total = 0;
  const out: { name: string; type: string; data: string }[] = [];
  for (const f of raw.slice(0, 20)) {
    if (typeof f?.data !== 'string' || (total += f.data.length) > MAX_UPLOAD) break;
    out.push({ name: String(f.name ?? 'file').slice(0, 200), type: String(f.type ?? '').slice(0, 100), data: f.data });
  }
  return out;
}

/** Page script: the files as a DataTransfer, delivered as a paste (to the focused element) or a drop (at x, y). */
export function deliver(files: { name: string; type: string; data: string }[], at?: { x: number; y: number }): string {
  return `(() => {
    const dt = new DataTransfer();
    for (const f of ${JSON.stringify(files)}) {
      const bin = atob(f.data), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name, { type: f.type }));
    }
    const at = ${JSON.stringify(at ?? null)};
    if (!at) {
      (document.activeElement || document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return;
    }
    const t = document.elementFromPoint(at.x, at.y) || document.body;
    for (const type of ['dragenter', 'dragover', 'drop'])
      t.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
  })()`;
}

/**
 * Headless Chrome draws no <select> popup: a click on a plain dropdown is caught here and its options go to the pane,
 * which shows a menu and sends the index back. Shortcut: only selects of the top frame can be answered; a select in an iframe stays shut.
 */
export const SELECT_HOOK = `(() => {
  if (window.__shubSelect) return; window.__shubSelect = true;
  addEventListener('mousedown', (e) => {
    const s = e.target.closest && e.target.closest('select');
    if (!s || s.multiple || s.size > 1 || s.disabled || e.button !== 0) return;
    e.preventDefault(); s.focus(); window.__shubEl = s;
    const r = s.getBoundingClientRect();
    try { shubSelect(JSON.stringify({ x: r.left, y: r.bottom, w: innerWidth, h: innerHeight,
      options: [...s.options].map((o, i) => ({ id: String(i), label: o.label || o.text, disabled: o.disabled, on: o.selected })) })); } catch {}
  }, true);
})()`;

/** A select menu from the page as the pane gets it (positions as shares of the viewport); null if it is not one. */
export function selectOf(
  payload: unknown,
): { fx: number; fy: number; options: { id: string; label: string; disabled: boolean; on: boolean }[] } | null {
  try {
    const v = JSON.parse(String(payload));
    if (!Array.isArray(v.options) || !(v.w > 0) || !(v.h > 0)) return null;
    return {
      fx: Math.max(0, Math.min(1, num(v.x) / v.w)),
      fy: Math.max(0, Math.min(1, num(v.y) / v.h)),
      options: v.options.slice(0, 500).map((o: any) => ({
        id: String(o.id),
        label: String(o.label ?? '').slice(0, 200),
        disabled: o.disabled === true,
        on: o.on === true,
      })),
    };
  } catch {
    return null;
  }
}

/** Page script: pick option `index` of the select that was opened, with the events a real pick fires. */
export const pickScript = (index: number): string =>
  `(() => { const s = window.__shubEl; if (!s || !s.options[${index}]) return; s.selectedIndex = ${index};
    s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); s.blur(); })()`;

/** What the context menu needs from the element under (x, y): its link, image and the page's selection. */
export const contextProbe = (x: number, y: number): string =>
  `(() => { const e = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
    const a = e && e.closest('a[href]'), i = e && e.closest('img[src]');
    const f = document.activeElement;
    const text = f && typeof f.selectionStart === 'number' ? f.value.slice(f.selectionStart, f.selectionEnd) : getSelection().toString();
    return { href: a ? a.href : '', src: i ? i.currentSrc || i.src : '', text, editable: !!(e && e.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) }; })()`;

/** Page script: next/previous match of `text`, selected and scrolled to; false when there is none. */
export const findScript = (text: string, back: boolean): string =>
  `window.find(${JSON.stringify(text.slice(0, 500))}, false, ${back}, true)`;

/** A page's alert/confirm/prompt/beforeunload as the pane shows it; the type is Chrome's, anything unknown counts as an alert. */
export function dialogOf(params: Record<string, any>): { kind: string; message: string; value: string } {
  const known = ['alert', 'confirm', 'prompt', 'beforeunload'];
  return {
    kind: known.includes(params.type) ? params.type : 'alert',
    message: String(params.message ?? '').slice(0, 2000),
    value: String(params.defaultPrompt ?? '').slice(0, 2000),
  };
}

const fileName = (s: string) =>
  s
    .replace(/[^\w.\- ]+/g, '_')
    .trim()
    .slice(0, 80) || 'page';

interface Tab {
  id: string;
  title: string;
  url: string;
}

class ChromeHost {
  private proc?: ChromeProc;
  private profile: string;
  /** Which session's pane owns a tab; a tab no pane owns (Chrome's start tab) is nobody's. */
  readonly owner = new Map<string, string>();
  /** Owners of tabs we asked for, in order: Chrome's `targetCreated` for them carries no hint who asked. */
  private expect: string[] = [];
  private click?: { owner: string; at: number };
  constructor(profile: string) {
    this.profile = profile;
  }

  async cdp(): Promise<Cdp> {
    if (this.proc?.alive) return this.proc.cdp;
    if (!existsSync(this.profile)) seedProfile(join(homedir(), '.config', 'google-chrome'), this.profile);
    const child = spawn(
      'google-chrome',
      [
        '--headless=new',
        `--user-data-dir=${this.profile}`,
        '--remote-debugging-pipe',
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=4000,4000', // >= the largest pane (clamped in 'size'), else frames are cut at the window edge
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
    );
    const p = new ChromeProc(child);
    this.proc = p;
    // Registered before any pane's listener, so a pane sees the owner of a new tab already set.
    p.cdp.on('event', (e: CdpEvent) => {
      if (e.method === 'Target.targetCreated' && e.params.targetInfo.type === 'page') {
        const t = e.params.targetInfo;
        // A page's popup belongs to its opener's session; anything else is the tab we just asked for.
        // A noopener link (middle-click, target=_blank with rel=noopener) has no openerId: it goes to the pane that was just clicked.
        const owner = t.openerId ? this.owner.get(t.openerId) : (this.expect.shift() ?? this.clicked());
        if (owner) this.owner.set(t.targetId, owner);
      } else if (e.method === 'Target.targetDestroyed') this.owner.delete(e.params.targetId);
    });
    await p.cdp.send('Target.setDiscoverTargets', { discover: true });
    // Headless drops downloads silently; they go to the user's Downloads folder and the pane says so.
    await p.cdp
      .send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS, eventsEnabled: true })
      .catch(() => {});
    return p.cdp;
  }

  /** A pane saw a mouse press: a tab that appears unannounced within a few seconds is probably its link. */
  pressed(owner: string): void {
    this.click = { owner, at: Date.now() };
  }

  private clicked(): string | undefined {
    return this.click && Date.now() - this.click.at < 3000 ? this.click.owner : undefined;
  }

  /** A new tab for `owner`'s pane. */
  async create(owner: string, url: string): Promise<void> {
    const cdp = await this.cdp();
    this.expect.push(owner);
    await cdp.send('Target.createTarget', { url }).catch((err) => {
      this.expect.pop();
      throw err;
    });
  }

  /** Shows `url` in a fresh tab of `owner`; its older tab with the same url and the empty start tab go, so repeats do not pile up. */
  async open(owner: string, url: string): Promise<void> {
    const cdp = await this.cdp();
    const { targetInfos } = await cdp.send('Target.getTargets');
    const pages = targetInfos.filter((t: any) => t.type === 'page');
    await this.create(owner, url);
    for (const t of pages) {
      const mine = this.owner.get(t.targetId) === owner;
      if (
        (mine && (t.url === url || t.url === 'about:blank')) ||
        (!this.owner.has(t.targetId) && t.url === 'about:blank')
      )
        await cdp.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
    }
  }

  stop(): void {
    this.proc?.child.kill();
    this.proc = undefined;
  }

  /** Forget the copy so the next start copies the real profile again (fresh logins). */
  resync(): void {
    this.stop();
    rmSync(this.profile, { recursive: true, force: true });
  }
}

class ChromeProc {
  alive = true;
  cdp: Cdp;
  child: ChildProcess;
  constructor(child: ChildProcess) {
    this.child = child;
    this.cdp = new Cdp(child.stdio[3] as any, child.stdio[4] as any);
    child.on('exit', () => (this.alive = false));
    child.on('error', () => (this.alive = false));
  }
}

function serve(ws: WebSocket, host: ChromeHost, owner: string): void {
  const tabs = new Map<string, Tab>();
  let active: string | null = null;
  let session: string | null = null;
  let view = { w: 1000, h: 700 };
  let zoom = 1;
  let chooser: number | undefined;
  let uploadDir: string | undefined;
  /** The page's viewport in CSS px: the pane's size divided by the zoom. */
  const css = () => ({ w: view.w / zoom, h: view.h / zoom });
  let cdp: Cdp;

  const json = (o: object) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(o));
  const sendTabs = () => json({ t: 'tabs', active, tabs: [...tabs.values()] });
  const call = (method: string, params: object = {}) => cdp.send(method, params, session ?? undefined).catch(() => {});

  async function attach(id: string) {
    if (session) await cdp.send('Target.detachFromTarget', { sessionId: session }).catch(() => {});
    active = id;
    const r = await cdp.send('Target.attachToTarget', { targetId: id, flatten: true });
    session = r.sessionId;
    await cdp.send('Target.activateTarget', { targetId: id }).catch(() => {});
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Runtime.addBinding', { name: 'shubCopy' });
    await call('Runtime.addBinding', { name: 'shubSelect' });
    for (const source of [COPY_HOOK, SELECT_HOOK]) {
      await call('Page.addScriptToEvaluateOnNewDocument', { source });
      await call('Runtime.evaluate', { expression: source });
    }
    // Headless shows no file dialog: Chrome reports the click instead and the pane asks for the files.
    await call('Page.setInterceptFileChooserDialog', { enabled: true });
    // Headless announces itself as "HeadlessChrome", which some sites answer with a bot check; this is the user's own browser.
    const { userAgent } = await cdp.send('Browser.getVersion');
    await call('Emulation.setUserAgentOverride', { userAgent: userAgent.replace('HeadlessChrome', 'Chrome') });
    await resize();
    sendTabs();
  }

  async function resize() {
    await call('Emulation.setDeviceMetricsOverride', {
      width: Math.round(css().w),
      height: Math.round(css().h),
      deviceScaleFactor: zoom,
      mobile: false,
    });
    await call('Page.stopScreencast');
    await call('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: view.w, maxHeight: view.h });
  }

  // At most one cursor lookup per 80 ms; the last position is looked up when it ends.
  let probing = false;
  let probeAt: [number, number] | null = null;
  let cursor = '';
  function probe(x: number, y: number) {
    probeAt = [x, y];
    if (probing || !session) return;
    probing = true;
    const [px, py] = probeAt;
    probeAt = null;
    cdp
      .send('Runtime.evaluate', { expression: cursorProbe(px, py), returnByValue: true }, session)
      .then((r) => {
        const next = cursorName(r.result?.value);
        if (next !== cursor) json({ t: 'cursor', cursor: (cursor = next) });
      })
      .catch(() => {})
      .finally(() =>
        setTimeout(() => {
          probing = false;
          if (probeAt) probe(...probeAt);
        }, 80),
      );
  }

  const names = new Map<string, string>();
  const onEvent = (e: CdpEvent) => {
    if (e.method === 'Target.targetCreated' || e.method === 'Target.targetInfoChanged') {
      const t = e.params.targetInfo;
      if (t.type !== 'page' || host.owner.get(t.targetId) !== owner) return;
      const known = tabs.has(t.targetId);
      tabs.set(t.targetId, { id: t.targetId, title: t.title, url: t.url });
      if (!known && e.method === 'Target.targetCreated') attach(t.targetId).catch(() => {});
      else sendTabs();
    } else if (e.method === 'Target.targetDestroyed') {
      tabs.delete(e.params.targetId);
      if (active === e.params.targetId) {
        active = session = null;
        const next = [...tabs.keys()][0];
        if (next) attach(next).catch(() => {});
      }
      sendTabs();
    } else if (e.method === 'Page.javascriptDialogOpening' && e.sessionId === session) {
      json({ t: 'dialog', ...dialogOf(e.params) });
    } else if (e.method === 'Page.javascriptDialogClosed' && e.sessionId === session) {
      json({ t: 'dialog-closed' });
    } else if (e.method === 'Browser.downloadWillBegin' && tabs.has(e.params.frameId)) {
      names.set(e.params.guid, e.params.suggestedFilename);
    } else if (e.method === 'Browser.downloadProgress' && names.has(e.params.guid) && e.params.state !== 'inProgress') {
      const name = names.get(e.params.guid);
      names.delete(e.params.guid);
      json({
        t: 'note',
        text: e.params.state === 'completed' ? `Saved ${name} to Downloads` : `Download of ${name} failed`,
      });
    } else if (e.method === 'Page.fileChooserOpened' && e.sessionId === session) {
      chooser = e.params.backendNodeId;
      json({ t: 'chooser', multiple: e.params.mode === 'selectMultiple' });
    } else if (e.method === 'Runtime.bindingCalled' && e.sessionId === session && e.params.name === 'shubSelect') {
      const menu = selectOf(e.params.payload);
      if (menu) json({ t: 'select', ...menu });
    } else if (e.method === 'Runtime.bindingCalled' && e.sessionId === session && e.params.name === 'shubCopy') {
      json({ t: 'copy', text: String(e.params.payload).slice(0, 100_000) });
    } else if (e.method === 'Page.screencastFrame' && e.sessionId === session) {
      const ack = () => call('Page.screencastFrameAck', { sessionId: e.params.sessionId });
      // Ack once the socket took the frame: a slow client slows Chrome down instead of piling frames up.
      ws.send(Buffer.from(e.params.data, 'base64'), ack);
    }
  };

  // Registered before any await so a pane that closes while Chrome starts still detaches; one per pane, so removed again.
  const onClose = () => ws.close();
  ws.on('close', () => {
    // A dialog nobody can answer would block the page for good.
    if (session) void cdp?.send('Page.handleJavaScriptDialog', { accept: false }, session).catch(() => {});
    cdp?.off('event', onEvent);
    cdp?.off('close', onClose);
    if (uploadDir) rmSync(uploadDir, { recursive: true, force: true });
  });
  host
    .cdp()
    .then(async (c) => {
      if (ws.readyState !== ws.OPEN) return;
      cdp = c;
      cdp.on('event', onEvent);
      cdp.on('close', onClose);
      const { targetInfos } = await cdp.send('Target.getTargets');
      for (const t of targetInfos)
        if (t.type === 'page' && host.owner.get(t.targetId) === owner)
          tabs.set(t.targetId, { id: t.targetId, title: t.title, url: t.url });
      const first = [...tabs.keys()].at(-1);
      // Nothing of this session's yet: a blank tab, which the listener above attaches.
      if (first) await attach(first);
      else await host.create(owner, 'about:blank');
    })
    .catch(() => ws.close(1011, 'chrome failed to start'));

  ws.on('message', (data, binary) => {
    if (binary) return;
    let msg: any;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.t === 'size') {
      // May arrive before Chrome is up: keep it, attach() applies it.
      view = { w: Math.min(4000, Math.max(200, num(msg.w))), h: Math.min(4000, Math.max(200, num(msg.h))) };
      if (session) void resize();
      return;
    }
    if (!cdp) return;
    // The pane sends where the pointer is as a share of the picture; the page's own px depend on the zoom.
    if (typeof msg.fx === 'number' && typeof msg.fy === 'number') {
      msg.x = Math.max(0, Math.min(1, msg.fx)) * css().w;
      msg.y = Math.max(0, Math.min(1, msg.fy)) * css().h;
    }
    const evaluate = (expression: string) =>
      cdp.send('Runtime.evaluate', { expression, returnByValue: true }, session ?? undefined).catch(() => null);
    switch (msg.t) {
      case 'zoom':
        zoom = zoomStep(zoom, msg.dir);
        json({ t: 'note', text: `Zoom ${Math.round(zoom * 100)}%` });
        if (session) void resize();
        return;
      case 'find':
        if (typeof msg.text !== 'string' || !msg.text) void evaluate('getSelection().removeAllRanges()');
        else
          void evaluate(findScript(msg.text, !!msg.back)).then((r) =>
            json({ t: 'found', ok: r?.result?.value === true }),
          );
        return;
      case 'files': {
        const files = uploads(msg.files);
        if (files.length) void evaluate(deliver(files, msg.drop ? { x: num(msg.x), y: num(msg.y) } : undefined));
        return;
      }
      case 'ctx':
        void evaluate(contextProbe(num(msg.x), num(msg.y))).then((r) => {
          const v = r?.result?.value ?? {};
          json({
            t: 'ctx',
            href: navigable(v.href) ?? '',
            src: navigable(v.src) ?? '',
            text: String(v.text ?? '').slice(0, 100_000),
            editable: v.editable === true,
          });
        });
        return;
      case 'print':
        void call('Page.printToPDF', { printBackground: true }).then((r) => {
          if (!r?.data) return;
          mkdirSync(DOWNLOADS, { recursive: true });
          const file = `${fileName(tabs.get(active ?? '')?.title ?? '')}.pdf`;
          writeFileSync(join(DOWNLOADS, file), Buffer.from(r.data, 'base64'));
          json({ t: 'note', text: `Saved ${file} to Downloads` });
        });
        return;
      case 'dialog':
        void call('Page.handleJavaScriptDialog', {
          accept: msg.accept === true,
          promptText: typeof msg.text === 'string' ? msg.text.slice(0, 2000) : undefined,
        });
        return;
      case 'pick':
        if (Number.isInteger(msg.index) && msg.index >= 0 && msg.index < 10_000) void evaluate(pickScript(msg.index));
        return;
      case 'chosen': {
        const files = uploads(msg.files);
        if (!files.length || chooser === undefined) return;
        uploadDir ??= mkdtempSync(join(tmpdir(), 'shub-chrome-'));
        const paths = files.map((f, i) => {
          const dir = join(uploadDir!, String(i)); // same names stay apart
          mkdirSync(dir, { recursive: true });
          const path = join(dir, basename(f.name) || 'file');
          writeFileSync(path, Buffer.from(f.data, 'base64'));
          return path;
        });
        void call('DOM.setFileInputFiles', { files: paths, backendNodeId: chooser });
        chooser = undefined;
        return;
      }
      case 'nav': {
        const url = navigable(msg.url);
        if (url) void call('Page.navigate', { url });
        return;
      }
      case 'history':
        if (msg.dir === 'reload') void call('Page.reload');
        else void call('Runtime.evaluate', { expression: msg.dir === 'back' ? 'history.back()' : 'history.forward()' });
        return;
      case 'copy':
        void cdp
          .send('Runtime.evaluate', { expression: SELECTION, returnByValue: true }, session ?? undefined)
          .then((r) => r.result?.value && json({ t: 'copy', text: String(r.result.value).slice(0, 100_000) }))
          .catch(() => {});
        return;
      case 'select':
        if (typeof msg.id === 'string' && tabs.has(msg.id)) attach(msg.id).catch(() => {});
        return;
      case 'new':
        void host.create(owner, navigable(msg.url) ?? 'about:blank').catch(() => {});
        return;
      case 'close':
        if (typeof msg.id === 'string' && tabs.size > 1)
          void cdp.send('Target.closeTarget', { targetId: msg.id }).catch(() => {});
        return;
    }
    const input = toCdp(msg);
    if (!input) return;
    void call(input.method, input.params);
    if (msg.t === 'mouse' && msg.type === 'mousePressed') host.pressed(owner);
    if (msg.t === 'mouse' && msg.type === 'mouseMoved') probe(num(msg.x), num(msg.y));
  });
}

export function create(ctx: Context, services: Services): { module: ShubModule } {
  const host = new ChromeHost(join(ctx.paths.stateDir, 'chrome-profile'));
  let off: (() => void) | undefined;
  return {
    module: {
      name: 'chrome',
      routes(router) {
        router.add(ROUTES.sessionBrowser, async (req) => {
          const decision = services.permissions.decide(req.caller, { kind: 'session.link', sessionId: req.params.id });
          if (decision.outcome !== 'allow') throw new HttpError(403, decision.reason);
          if (!services.sessions.get(req.params.id)) throw new HttpError(404, 'no such session');
          const url = navigable((await req.json<{ url?: unknown }>()).url);
          if (!url) throw new HttpError(400, 'url must be http(s)');
          ctx.bus.emit({ type: 'browser.open', sessionId: req.params.id, url });
          return { ok: true, url };
        });
        router.add(ROUTES.chromeResync, (req) => {
          requireUser(req.caller);
          host.resync();
          return { ok: true };
        });
      },
      attach(server: Server) {
        const wss = new WebSocketServer({ noServer: true });
        server.on('close', () => wss.close());
        onUpgrade(server, /^\/api\/chrome$/, (req, socket, head, caller) => {
          if (!isUser(caller) || !local(req)) {
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
            return;
          }
          wss.handleUpgrade(req, socket, head, (ws) => {
            keepAlive(ws);
            heartbeat(ws);
            const id = new URL(req.url ?? '/', 'http://x').searchParams.get('session');
            if (!id || !services.sessions.get(id)) return ws.close(1008, 'session required');
            serve(ws, host, id);
          });
        });
      },
      start() {
        // The route, the session name logic and the web app's links all just emit `browser.open`.
        // Tabs belong to the session's pane: a split pane's page opens in the group's root, like the web app does.
        off = ctx.bus.on((e) => {
          if (e.type !== 'browser.open') return;
          const root = services.sessions.get(e.sessionId)?.parentId ?? e.sessionId;
          void host.open(root, e.url).catch((err) => console.error('shub: chrome open', err));
        });
      },
      stop() {
        off?.();
        host.stop();
      },
    },
  };
}
