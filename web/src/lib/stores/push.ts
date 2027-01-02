// Web push on this device: service worker (web/public/sw.js). A desktop browser subscribes with the machine's
// VAPID key; a phone app that knows several machines owns one VAPID pair and hands it to each machine, so every
// machine can push to the one subscription this origin can have.
import { api } from './api.ts';
import { machines } from './device.ts';
import { store, stored } from '../stored.ts';

interface AppVapid {
  publicKey: string;
  privateKey: string;
}
const VAPID = 'shub.vapid';
/** This device turned push on: kept so a lost subscription is made again. */
const WANTED = 'shub.push';

const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** The app's own VAPID pair. Its private half only lets a machine send pushes to this phone. */
async function appVapid(): Promise<AppVapid> {
  const saved = localStorage.getItem(VAPID);
  if (saved) {
    try {
      return JSON.parse(saved) as AppVapid;
    } catch {
      // corrupt: generate a new pair below
    }
  }
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const vapid = {
    publicKey: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)),
    privateKey: (await crypto.subtle.exportKey('jwk', pair.privateKey)).d!,
  };
  localStorage.setItem(VAPID, JSON.stringify(vapid));
  return vapid;
}

export const pushSupported = (): boolean =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64url.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** True when this browser already has a push subscription. */
export async function pushEnabled(): Promise<boolean> {
  if (!pushSupported()) return false;
  const reg = await navigator.serviceWorker.getRegistration();
  return !!(await reg?.pushManager.getSubscription());
}

/** Asks for notification permission, subscribes and registers the subscription with shub. */
export async function subscribePush(): Promise<void> {
  if (!pushSupported()) throw new Error('This browser has no web push');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked');
  await register();
  store(WANTED, '1');
}

/**
 * Hands the subscription to the machines again, without a prompt: a machine drops one its push service refused, the
 * browser may drop or replace it, and a machine joined through the group never got it.
 */
export async function resyncPush(): Promise<void> {
  if (!pushSupported() || Notification.permission !== 'granted') return;
  if (!stored(WANTED) && !(await pushEnabled())) return;
  await register();
  store(WANTED, '1');
}

/** `retry`: a machine that says its push service refused this subscription gets a new one, once. */
async function register(retry = true): Promise<void> {
  const reg =
    (await navigator.serviceWorker.getRegistration()) ??
    (await navigator.serviceWorker.register('/sw.js', { type: 'module' }));
  await navigator.serviceWorker.ready;
  const list = await machines();
  const vapid = list.length ? await appVapid() : undefined;
  const publicKey = vapid?.publicKey ?? (await api<{ publicKey: string }>('pushKey')).publicKey;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another key (before the app knew several machines, or a new machine key) is useless.
  const key = sub?.options?.applicationServerKey;
  if (sub && key && b64url(key) !== publicKey) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  let gone = false;
  if (!vapid) gone = !!(await api<{ gone?: boolean }>('pushSubscribe', { body: sub.toJSON() }))?.gone;
  else {
    const failed: string[] = [];
    for (const m of list) {
      await sharePush(m.origin, sub).then(
        (refused) => (gone ||= refused),
        () => failed.push(m.name),
      );
    }
    if (failed.length === list.length) throw new Error('No machine took the push subscription');
  }
  if (gone && retry) {
    await sub.unsubscribe();
    await register(false);
  }
}

/** Hands this phone's subscription and the app's VAPID pair to one machine (e.g. right after adding it). */
export async function sharePush(origin: string, sub?: PushSubscription | null): Promise<boolean> {
  sub ??= await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (!sub) return false;
  const body = { ...sub.toJSON(), vapid: await appVapid() };
  return !!(await api<{ gone?: boolean }>('pushSubscribe', { origin, body }))?.gone;
}
