import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { challengeMessage, type Config } from '../../shared/api.ts';
import type { Context } from '../context.ts';
import { GroupStore } from '../group/index.ts';
import { rightsFor } from '../permissions/rules.ts';
import type { Services } from '../services.ts';
import { openState } from '../state/index.ts';
import { AuthService } from './index.ts';

const ORIGIN = 'https://box.tail.ts.net';
const RP = 'box.tail.ts.net';

function setup() {
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-passkey-'));
  const services = {
    state: openState(stateDir),
    config: { get: () => ({ plugins: [], publicUrl: ORIGIN }) as unknown as Config },
    permissions: { rightsFor },
  } as unknown as Services;
  services.group = new GroupStore(services.state.db, services.state.migrate);
  const auth = new AuthService({ paths: { stateDir }, port: 4780, bus: { emit() {} } } as unknown as Context, services);
  auth.init();
  const done = () => (services.state.db.close(), rmSync(stateDir, { recursive: true, force: true }));
  return { auth, services, done };
}

const deviceKey = () =>
  generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }) as Record<string, unknown>;

interface Forge {
  type?: string;
  origin?: string;
  rpId?: string;
  flags?: number;
  counter?: number;
  challenge?: string;
  signWith?: KeyObject;
}

/** A software authenticator: what the browser would hand to the server. */
function authenticator() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const id = randomBytes(16);
  const clientData = (type: string, challenge: string, f: Forge) =>
    Buffer.from(
      JSON.stringify({ type: f.type ?? type, challenge: f.challenge ?? challenge, origin: f.origin ?? ORIGIN }),
    );
  const authData = (flags: number, f: Forge, extra = Buffer.alloc(0)) => {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(f.counter ?? 0);
    const rpIdHash = createHash('sha256')
      .update(f.rpId ?? RP)
      .digest();
    return Buffer.concat([rpIdHash, Buffer.from([f.flags ?? flags]), counter, extra]);
  };
  return {
    id: id.toString('base64url'),
    create(challenge: string, f: Forge = {}) {
      const length = Buffer.from([0, id.length]);
      return {
        clientDataJSON: clientData('webauthn.create', challenge, f).toString('base64url'),
        authenticatorData: authData(0x45, f, Buffer.concat([Buffer.alloc(16), length, id])).toString('base64url'),
        publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
      };
    },
    get(challenge: string, f: Forge = {}) {
      const client = clientData('webauthn.get', challenge, f);
      const data = authData(0x05, f);
      const signed = Buffer.concat([data, createHash('sha256').update(client).digest()]);
      return {
        id: this.id,
        clientDataJSON: client.toString('base64url'),
        authenticatorData: data.toString('base64url'),
        signature: sign('sha256', signed, f.signWith ?? privateKey).toString('base64url'),
        publicKey: deviceKey(),
      };
    },
  };
}

/** A device whose private half the test keeps, to sign the registration with. */
const signers = new Map<string, KeyObject>();
function createSigner(auth: AuthService, name: string, kind: 'phone' | 'desktop', via?: string) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicKey = JSON.stringify(pair.publicKey.export({ format: 'jwk' }));
  const device = auth.createDevice(name, kind, { publicKey, via }, true);
  signers.set(device.id, pair.privateKey);
  return device;
}
const deviceSignature = (hostId: string, challenge: string, key: KeyObject) =>
  sign('sha256', Buffer.from(challengeMessage(hostId, challenge)), { key, dsaEncoding: 'ieee-p1363' }).toString(
    'base64url',
  );

function pairedPhone(auth: AuthService) {
  const phone = createSigner(auth, 'Pixel', 'phone', 'box');
  auth.setLevel(phone.id, 'prompts');
  return phone;
}

function register(auth: AuthService, deviceId: string, key = authenticator()) {
  const { challenge, hostId } = auth.passkeyRegisterOptions(deviceId, ORIGIN);
  const signature = deviceSignature(hostId!, challenge, signers.get(deviceId)!);
  auth.registerPasskey(deviceId, ORIGIN, { ...key.create(challenge), deviceSignature: signature });
  return key;
}

const login = (auth: AuthService, key: ReturnType<typeof authenticator>, f: Forge = {}, loopback = false) => {
  const { challenge } = auth.passkeyLoginOptions(ORIGIN);
  return auth.passkeyLogin(key.get(challenge, f), ORIGIN, loopback);
};

test('a passkey brings the device back under a new row and the old one is revoked', () => {
  const { auth, services, done } = setup();
  const phone = pairedPhone(auth);
  const key = register(auth, phone.id);
  assert.equal(auth.devices()[0].passkey, true);

  const back = login(auth, key);
  assert.notEqual(back.id, phone.id);
  assert.deepEqual([back.name, back.kind, back.level, back.state], ['Pixel', 'phone', 'prompts', 'active']);
  assert.deepEqual(
    auth.devices().map((d) => [d.id, d.passkey]),
    [[back.id, true]],
  );
  assert.ok(services.group.list().find((i) => i.key === `device:${phone.id}`)?.deleted, 'old row is a tombstone');
  assert.ok(auth.challenge(back.id).nonce);
  // And again, from the new row.
  assert.equal(auth.devices().length, 1);
  assert.equal(login(auth, key).name, 'Pixel');
  done();
});

test('passkey sign-in checks challenge, origin, rpId, user verification, signature and counter', () => {
  const { auth, done } = setup();
  const phone = pairedPhone(auth);
  const key = register(auth, phone.id);
  const refused = (f: Forge, why: RegExp) => assert.throws(() => login(auth, key, f), why);
  refused({ challenge: 'made-up' }, /unknown or expired challenge/);
  refused({ origin: 'https://evil.example' }, /wrong origin/);
  refused({ rpId: 'evil.example' }, /wrong rpId/);
  refused({ type: 'webauthn.create' }, /wrong passkey ceremony/);
  refused({ flags: 0x01 }, /did not verify you/);
  refused({ signWith: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey }, /bad signature/);

  const { challenge } = auth.passkeyLoginOptions(ORIGIN);
  const answer = key.get(challenge, { counter: 5 });
  const back = auth.passkeyLogin(answer, ORIGIN, false);
  assert.throws(() => auth.passkeyLogin(answer, ORIGIN, false), /unknown or expired challenge/); // single use
  refused({ counter: 5 }, /counter went back/);
  assert.deepEqual(
    auth.devices().map((d) => d.id),
    [back.id],
    'a refused attempt adds no device',
  );
  // A registration challenge does not sign anyone in.
  const other = auth.passkeyRegisterOptions(back.id, ORIGIN).challenge;
  assert.throws(() => auth.passkeyLogin(key.get(other, { counter: 9 }), ORIGIN, false), /unknown or expired/);
  done();
});

test('a sign-in token alone registers no passkey: the device key signs too', () => {
  const { auth, done } = setup();
  const phone = pairedPhone(auth);
  const { challenge, hostId } = auth.passkeyRegisterOptions(phone.id, ORIGIN);
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const body = { ...authenticator().create(challenge), deviceSignature: deviceSignature(hostId!, challenge, other) };
  assert.throws(() => auth.registerPasskey(phone.id, ORIGIN, body), /bad device signature/);
  assert.equal(auth.devices()[0].passkey, false);
  done();
});

test('only this machine’s own addresses are a relying party', () => {
  const { auth, done } = setup();
  assert.equal(auth.passkeyLoginOptions('http://localhost:4780').rpId, 'localhost');
  assert.equal(auth.passkeyLoginOptions(ORIGIN).rpId, RP);
  for (const origin of [undefined, 'null', 'http://127.0.0.1:4780', 'https://laptop.tail.ts.net'])
    assert.throws(() => auth.passkeyLoginOptions(origin), /own address/);
  done();
});

test('revoking a device, here or through the group, ends its passkey', () => {
  const { auth, services, done } = setup();
  for (const revoke of [
    (id: string) => auth.deleteDevice(id),
    (id: string) => (services.group.remove(`device:${id}`), auth.applyGroup()),
    (id: string) => auth.removePasskey(id),
  ]) {
    const phone = pairedPhone(auth);
    const key = register(auth, phone.id);
    revoke(phone.id);
    assert.throws(() => login(auth, key), /unknown or revoked passkey/);
  }
  // A pending device cannot register one, and a second registration replaces the first.
  const pending = auth.createDevice('New', 'phone', { publicKey: JSON.stringify(deviceKey()) });
  assert.throws(() => auth.passkeyRegisterOptions(pending.id, ORIGIN), /not active/);
  const phone = pairedPhone(auth);
  const first = register(auth, phone.id);
  register(auth, phone.id);
  assert.throws(() => login(auth, first), /unknown or revoked passkey/);
  done();
});

test('the host’s own browser stays desktop only on loopback; failures are rate limited', () => {
  const { auth, done } = setup();
  const desk = createSigner(auth, 'Desk', 'desktop');
  const key = register(auth, desk.id);
  assert.equal(login(auth, key, {}, true).kind, 'desktop');
  assert.equal(login(auth, key, {}, false).kind, 'browser');

  for (let i = 0; i < 20; i++) assert.throws(() => login(auth, authenticator()), /unknown or revoked/);
  assert.throws(() => login(auth, key), /too many failed/);
  done();
});
