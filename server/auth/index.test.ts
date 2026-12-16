import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config, Right } from '../../shared/api.ts';
import type { Context } from '../context.ts';
import { rightsFor } from '../permissions/rules.ts';
import type { Services } from '../services.ts';
import { GroupStore } from '../group/index.ts';
import { openState } from '../state/index.ts';
import { AuthService } from './index.ts';

test('plugin rights are granted AND requested by the manifest', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-auth-'));
  const granted: Right[] = ['read', 'buttons.write', 'sessions.start'];
  const services = {
    state: openState(stateDir),
    group: undefined as unknown as GroupStore,
    config: {
      get: () => ({ plugins: [{ name: 'demo', enabled: true, grantedRights: granted }] }) as unknown as Config,
    },
    permissions: { rightsFor },
    plugins: { requestedRights: (name: string) => (name === 'demo' ? ['read', 'sessions.start'] : []) },
  } as unknown as Services;
  services.group = new GroupStore(services.state.db, services.state.migrate);
  const auth = new AuthService({ paths: { stateDir } } as Context, services);
  auth.init();
  const token = auth.issueClientToken({ kind: 'plugin', id: 'plugin:demo', rights: [] });
  const req = { headers: { authorization: `Bearer ${token}` } } as IncomingMessage;
  assert.deepEqual(auth.resolve(req)?.rights, ['read', 'sessions.start']);
  // After a crash (no release), the next start drops plugin tokens; sessions outlive shub and keep theirs.
  const session = auth.issueClientToken({ kind: 'session', id: 'session:s1', rights: [] });
  const restarted = new AuthService({ paths: { stateDir } } as Context, services);
  restarted.init();
  assert.equal(restarted.resolve(req), null);
  const asSession = { headers: { authorization: `Bearer ${session}` } } as IncomingMessage;
  assert.equal(restarted.resolve(asSession)?.id, 'session:s1');
  services.state.db.close();
  rmSync(stateDir, { recursive: true, force: true });
});

test('a phone pairs with its key, waits for approval and signs in with short-lived tokens', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { challengeMessage } = await import('../../shared/api.ts');
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-auth-'));
  const services = {
    state: openState(stateDir),
    config: { get: () => ({ plugins: [] }) as unknown as Config },
    permissions: { rightsFor },
  } as unknown as Services;
  services.group = new GroupStore(services.state.db, services.state.migrate);
  const auth = new AuthService({ paths: { stateDir }, port: 4780, bus: { emit() {} } } as unknown as Context, services);
  auth.init();
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const signNonce = (nonce: string) =>
    sign('sha256', Buffer.from(challengeMessage(services.group.hostId, nonce)), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
  const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } }) as IncomingMessage;

  const { code } = await auth.startPairing();
  const device = auth.redeemPairing(code, 'Pixel', publicKey.export({ format: 'jwk' }));
  assert.equal(device.state, 'pending');
  assert.equal(device.level, 'prompts');
  assert.throws(() => auth.redeemPairing(code, 'again', publicKey.export({ format: 'jwk' })), /unknown or used/);
  // A browser from the pairing flow joins at Prompts too; only the bootstrap desktop gets Control.
  const { code: browserCode } = await auth.startPairing();
  const browser = auth.redeemPairing(browserCode, 'Laptop', publicKey.export({ format: 'jwk' }), null, 'browser');
  assert.equal(browser.kind, 'browser');
  assert.equal(browser.level, 'prompts');
  assert.throws(() => auth.challenge(device.id), /waiting for approval/);

  auth.approve(device.id);
  const { nonce } = auth.challenge(device.id);
  assert.throws(() => auth.signIn(device.id, nonce, 'AAAA'), /bad signature/);
  // A nonce is single-use, even after a failed attempt.
  assert.throws(() => auth.signIn(device.id, nonce, signNonce(nonce)), /unknown or expired/);

  const second = auth.challenge(device.id).nonce;
  const { token } = auth.signIn(device.id, second, signNonce(second));
  const caller = auth.resolve(bearer(token));
  assert.equal(caller?.kind, 'user');
  assert.equal(caller?.deviceId, device.id);
  assert.equal(caller?.level, 'prompts');

  auth.setLevel(device.id, 'view');
  assert.equal(auth.resolve(bearer(token))?.level, 'view');

  auth.deleteDevice(device.id);
  assert.equal(auth.resolve(bearer(token)), null);
  services.state.db.close();
  rmSync(stateDir, { recursive: true, force: true });
});

test('pairing refuses anything but a P-256 public key', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-auth-'));
  const services = {
    state: openState(stateDir),
    config: { get: () => ({ plugins: [] }) as unknown as Config },
    permissions: { rightsFor },
  } as unknown as Services;
  services.group = new GroupStore(services.state.db, services.state.migrate);
  const auth = new AuthService({ paths: { stateDir }, port: 4780, bus: { emit() {} } } as unknown as Context, services);
  auth.init();
  const { code } = await auth.startPairing();
  assert.throws(() => auth.redeemPairing(code, 'x', undefined), /P-256/);
  assert.throws(() => auth.redeemPairing(code, 'x', { kty: 'EC', crv: 'P-256', x: 'a', y: 'b', d: 'c' }), /P-256/);
  services.state.db.close();
  rmSync(stateDir, { recursive: true, force: true });
});

/** A host of the device group: its own state dir, store and auth. */
function host(emit: (e: { type: string }) => void = () => {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-auth-'));
  const services = {
    state: openState(stateDir),
    config: { get: () => ({ plugins: [] }) as unknown as Config },
    permissions: { rightsFor },
  } as unknown as Services;
  services.group = new GroupStore(services.state.db, services.state.migrate);
  const auth = new AuthService({ paths: { stateDir }, port: 4780, bus: { emit } } as unknown as Context, services);
  auth.init();
  const close = () => (services.state.db.close(), rmSync(stateDir, { recursive: true, force: true }));
  return { auth, group: services.group, close };
}

test('a revoke syncs to a host that was offline and ends the device there at once', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { challengeMessage } = await import('../../shared/api.ts');
  const [a, b] = [host(), host()];
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { code } = await a.auth.startPairing();
  const device = a.auth.redeemPairing(code, 'Pixel', publicKey.export({ format: 'jwk' }));
  assert.ok(device.host, 'the pending device names the host that made the code');
  a.auth.approve(device.id);

  // B meets A: the device is in B's group copy and signs in there.
  for (const item of a.group.list()) b.group.merge(item);
  b.auth.applyGroup();
  assert.equal(b.auth.devices()[0]?.state, 'active');
  const { nonce, hostId } = b.auth.challenge(device.id);
  assert.equal(hostId, b.group.hostId);
  const signature = sign('sha256', Buffer.from(challengeMessage(hostId, nonce)), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  const { token } = b.auth.signIn(device.id, nonce, signature);
  const req = { headers: { authorization: `Bearer ${token}` } } as IncomingMessage;
  assert.equal(b.auth.resolve(req)?.deviceId, device.id);

  // A revokes while B is offline; B applies the tombstone when it is back.
  a.auth.deleteDevice(device.id);
  assert.equal(b.auth.resolve(req)?.deviceId, device.id, 'B has not heard yet');
  for (const item of a.group.list()) b.group.merge(item);
  b.auth.applyGroup();
  assert.equal(b.auth.resolve(req), null);
  assert.deepEqual(b.auth.devices(), []);

  // A stale copy of the old, live item never brings it back.
  b.auth.applyGroup();
  assert.deepEqual(b.auth.devices(), []);
  a.close();
  b.close();
});

test('renaming a device tells the clients', async () => {
  const events: string[] = [];
  const h = host((e) => events.push(e.type));
  const { publicKey } = (await import('node:crypto')).generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const device = h.auth.redeemPairing((await h.auth.startPairing()).code, 'x', publicKey.export({ format: 'jwk' }));
  events.length = 0;
  assert.equal(h.auth.renameDevice(device.id, 'Pixel')?.name, 'Pixel');
  assert.deepEqual(events, ['devices.changed']);
  h.close();
});

test('another shub host in the group is not a device here', () => {
  const h = host();
  h.group.put('device:host-2', { name: 'Laptop', kind: 'host', publicKey: { kty: 'EC' } });
  h.auth.applyGroup();
  assert.deepEqual(h.auth.devices(), []);
  h.close();
});

test('leaked synced files admit nobody: a device item in config, a guessed code and a pending device do nothing', async () => {
  const h = host();
  h.group.setConfig({
    devices: [{ id: 'x', name: 'evil', kind: 'phone', state: 'active', level: 'control', publicKey: '{}' }],
  } as never);
  h.auth.applyGroup();
  assert.deepEqual(h.auth.devices(), []);
  const { publicKey } = (await import('node:crypto')).generateKeyPairSync('ec', { namedCurve: 'P-256' });
  assert.throws(() => h.auth.redeemPairing('AAAAAAAA', 'evil', publicKey.export({ format: 'jwk' })), /unknown or used/);
  const { code } = await h.auth.startPairing();
  const pending = h.auth.redeemPairing(code, 'phone', publicKey.export({ format: 'jwk' }));
  assert.throws(() => h.auth.challenge(pending.id), /waiting for approval/);
  h.close();
});

test('only a browser approved here just now, or a trusted host, may join this host to another', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-auth-'));
  const services = {
    state: openState(stateDir),
    config: { get: () => ({ plugins: [] }) as unknown as Config },
    permissions: { rightsFor },
  } as unknown as Services;
  services.group = new GroupStore(services.state.db, services.state.migrate);
  const auth = new AuthService({ paths: { stateDir }, port: 4780, bus: { emit() {} } } as unknown as Context, services);
  auth.init();
  const jwk = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  const redeem = async (kind: string, origin: string | null) =>
    auth.redeemPairing((await auth.startPairing()).code, kind, jwk(), origin, kind === 'phone' ? 'phone' : 'browser');
  const req = { headers: { host: '192.0.2.1:4780' } } as IncomingMessage;
  const caller = (id: string) => ({ kind: 'user', id: 'chris', rights: [], deviceId: id }) as never;

  const other = await redeem('own', null); // a browser of this host, not from another app
  const mine = await redeem('from-a', 'https://a.ts.net'); // the desktop browser of host A
  auth.approve(other.id);
  assert.equal(auth.joinKind(req, caller(mine.id)), null); // pairing code alone: still pending, no join
  auth.approve(mine.id);
  assert.equal(auth.joinKind(req, caller(mine.id)), 'approved');
  assert.equal(auth.joinKind(req, caller(other.id)), null); // approved, but did not come from another host's app
  auth.finishJoin(caller(mine.id));
  assert.equal(auth.joinKind(req, caller(mine.id)), null); // used up
  assert.deepEqual(
    auth.devices().map((d) => d.id),
    [other.id, mine.id], // nothing is dropped: this host's other browsers stay in the group
  );
  services.state.db.close();
  rmSync(stateDir, { recursive: true, force: true });
});

test('the group hosts may call this host cross-origin; a revoked host may not', () => {
  const h = host();
  h.group.put('device:host-2', {
    name: 'Laptop',
    kind: 'host',
    publicKey: { kty: 'EC' },
    url: 'https://laptop.ts.net',
  });
  assert.deepEqual(h.auth.appOrigins(), ['https://laptop.ts.net']);
  h.group.remove('device:host-2');
  assert.deepEqual(h.auth.appOrigins(), []);
  h.close();
});

test('wrong pairing codes are counted per caller: a stranger locks only himself', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const h = host();
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  const miss = (origin: string | null, remote: string) => () =>
    h.auth.redeemPairing('AAAAAAAA', 'x', jwk, origin, 'phone', remote);
  for (let i = 0; i < 20; i++) assert.throws(miss('https://evil.example', '127.0.0.1'), /unknown or used/);
  assert.throws(miss('https://evil.example', '127.0.0.1'), /too many wrong codes/);
  assert.throws(miss('https://evil.example', '100.64.0.7'), /unknown or used/); // another address
  assert.throws(miss(null, '127.0.0.1'), /unknown or used/); // same address, own page
  const { code } = await h.auth.startPairing(); // a new code resets every budget
  assert.throws(miss('https://evil.example', '127.0.0.1'), /unknown or used/);
  assert.equal(h.auth.redeemPairing(code, 'phone', jwk, null, 'phone', '127.0.0.1').state, 'pending');
  h.close();
});

test('an app origin joins the allow-list only after approval, and only as an http(s) origin', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const h = host();
  const jwk = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  const redeem = async (origin: string | null) =>
    h.auth.redeemPairing((await h.auth.startPairing()).code, 'x', jwk(), origin);
  const evil = await redeem('https://Evil.example');
  assert.deepEqual(h.auth.appOrigins(), []); // pending: not trusted yet
  h.auth.approve(evil.id);
  assert.deepEqual(h.auth.appOrigins(), ['https://evil.example']);
  for (const bad of ['null', 'javascript:alert(1)', 'not a url', 'file:///etc/passwd']) {
    const d = await redeem(bad);
    h.auth.approve(d.id);
  }
  assert.deepEqual(h.auth.appOrigins(), ['https://evil.example']); // junk is stored as no origin
  h.close();
});

test('a second host refuses a pending or revoked device, and a nonce relayed from the first host', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { challengeMessage } = await import('../../shared/api.ts');
  const [a, b] = [host(), host()];
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const device = a.auth.redeemPairing((await a.auth.startPairing()).code, 'Pixel', publicKey.export({ format: 'jwk' }));
  const sync = () => (a.group.list().forEach((i) => b.group.merge(i)), b.auth.applyGroup());
  sync();
  assert.throws(() => b.auth.challenge(device.id), /waiting for approval/); // pending stays pending there

  a.auth.approve(device.id);
  sync();
  const fromA = a.auth.challenge(device.id);
  const signFor = (hostId: string, nonce: string) =>
    sign('sha256', Buffer.from(challengeMessage(hostId, nonce)), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
  // The signature made for A's nonce on A is no use on B, even if B knew the nonce.
  const onB = b.auth.challenge(device.id);
  assert.throws(() => b.auth.signIn(device.id, onB.nonce, signFor(a.group.hostId, onB.nonce)), /bad signature/);
  assert.equal(a.auth.signIn(device.id, fromA.nonce, signFor(fromA.hostId, fromA.nonce)).token.length > 0, true);

  a.auth.deleteDevice(device.id);
  sync();
  assert.throws(() => b.auth.challenge(device.id), /unknown device/);
  a.close();
  b.close();
});

test('a malformed device item in the group is skipped, good ones still apply', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const h = host();
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  const good = { name: 'Pixel', kind: 'phone', level: 'prompts', state: 'active', pairedAt: 'now' };
  h.group.put('device:bad-1', { kind: 'phone' });
  h.group.put('device:bad-2', { ...good, publicKey: 'nope' });
  h.group.put('device:bad-3', { ...good, publicKey: JSON.stringify(jwk), level: 'root' });
  h.group.put('device:bad-4', { ...good, publicKey: JSON.stringify(jwk), kind: 'toaster' });
  h.group.put('device:bad-5', { ...good, publicKey: JSON.stringify(jwk), name: 7 });
  h.group.put('device:ok-1', { ...good, publicKey: JSON.stringify(jwk) });
  const warn = console.warn;
  console.warn = () => {};
  try {
    h.auth.applyGroup();
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(
    h.auth.devices().map((d) => d.id),
    ['ok-1'],
  );
  h.close();
});
