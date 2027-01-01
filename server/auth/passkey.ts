// WebAuthn without a library (docs/SECURITY.md): a passkey brings a browser that lost its device key back. The browser
// hands over the public key as SPKI (`getPublicKey()`) and no attestation is asked for, so there is no CBOR to parse;
// what is left is comparing clientDataJSON and authenticatorData and checking one signature.
import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import { HttpError } from '../api/router.ts';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** The challenge route needs no login: keep the map from growing without end. */
const MAX_CHALLENGES = 1000;
const MAX_MISSES = 20;
const MISS_WINDOW_MS = 5 * 60 * 1000;

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_CREDENTIAL_DATA = 0x40;

/** Where a passkey works: the page's origin as the server knows it, and its host name as rpId. */
export interface RelyingParty {
  origin: string;
  rpId: string;
}

/**
 * The relying party of a request, from its Origin header matched against the addresses this machine is reached at:
 * the public (tailnet) URL and localhost. An IP address is no rpId, so 127.0.0.1 has no passkeys.
 */
export function relyingParty(origin: string | undefined, port: number, publicUrl: string | undefined): RelyingParty {
  const own = [`http://localhost:${port}`, ...(publicUrl ? [new URL(publicUrl).origin] : [])];
  const match = own.map((o) => o.toLowerCase()).find((o) => o === origin?.toLowerCase());
  if (!match) throw new HttpError(403, 'passkeys work only in shub opened at this machine’s own address');
  return { origin: match, rpId: new URL(match).hostname };
}

const bytes = (value: unknown): Buffer => {
  if (typeof value !== 'string' || !value || value.length > 10_000) throw new HttpError(400, 'bad passkey response');
  return Buffer.from(value, 'base64url');
};

/** Single-use challenges, each for one purpose ("login" or "register:<deviceId>"), and the failures per caller. */
export class Challenges {
  #open = new Map<string, { purpose: string; expires: number }>();
  #misses = new Map<string, { count: number; until: number }>();

  issue(purpose: string): string {
    const now = Date.now();
    for (const [c, e] of this.#open) if (e.expires < now) this.#open.delete(c);
    if (this.#open.size >= MAX_CHALLENGES) this.#open.delete(this.#open.keys().next().value!);
    const challenge = randomBytes(32).toString('base64url');
    this.#open.set(challenge, { purpose, expires: now + CHALLENGE_TTL_MS });
    return challenge;
  }

  /** True once, for the purpose it was issued for. */
  take(challenge: string, purpose: string): boolean {
    const entry = this.#open.get(challenge);
    this.#open.delete(challenge);
    return !!entry && entry.purpose === purpose && entry.expires >= Date.now();
  }

  /** Runs `attempt`; after too many refused ones the caller waits. */
  limited<T>(caller: string, attempt: () => T): T {
    const now = Date.now();
    for (const [k, m] of this.#misses) if (m.until < now) this.#misses.delete(k);
    const miss = this.#misses.get(caller);
    if (miss && miss.count >= MAX_MISSES) throw new HttpError(429, 'too many failed passkey attempts; try again later');
    try {
      return attempt();
    } catch (err) {
      this.#misses.set(caller, { count: (miss?.count ?? 0) + 1, until: now + MISS_WINDOW_MS });
      throw err;
    }
  }
}

/** Checks what both ceremonies share and returns the authenticator data. The challenge is used up either way. */
function checkCeremony(
  type: 'webauthn.create' | 'webauthn.get',
  body: { clientDataJSON?: unknown; authenticatorData?: unknown },
  rp: RelyingParty,
  challenges: Challenges,
  purpose: string,
): { clientData: Buffer; authData: Buffer; counter: number } {
  const clientData = bytes(body.clientDataJSON);
  const authData = bytes(body.authenticatorData);
  let client: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    client = JSON.parse(clientData.toString('utf8')) as typeof client;
  } catch {
    throw new HttpError(400, 'bad passkey response');
  }
  if (typeof client.challenge !== 'string' || !challenges.take(client.challenge, purpose))
    throw new HttpError(401, 'unknown or expired challenge');
  if (client.type !== type) throw new HttpError(401, 'wrong passkey ceremony');
  if (client.origin !== rp.origin || client.crossOrigin === true) throw new HttpError(401, 'wrong origin');
  const rpIdHash = createHash('sha256').update(rp.rpId).digest();
  if (authData.length < 37 || !authData.subarray(0, 32).equals(rpIdHash)) throw new HttpError(401, 'wrong rpId');
  const flags = authData[32];
  if (!(flags & FLAG_USER_PRESENT) || !(flags & FLAG_USER_VERIFIED))
    throw new HttpError(401, 'the passkey did not verify you (fingerprint, face or PIN)');
  return { clientData, authData, counter: authData.readUInt32BE(33) };
}

/** P-256 (ES256) or RSA of at least 2048 bits (RS256, Windows Hello). */
function passkeyKey(spki: Buffer): KeyObject {
  let key: KeyObject;
  try {
    key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  } catch {
    throw new HttpError(400, 'unreadable passkey public key');
  }
  const p256 = key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  const rsa = key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048;
  if (!p256 && !rsa) throw new HttpError(400, 'unsupported passkey algorithm');
  return key;
}

export interface NewPasskey {
  credentialId: string;
  publicKey: string; // SPKI, base64url
  counter: number;
}

/** A finished `navigator.credentials.create()`. Only a signed-in device gets here, so its public key is taken as is. */
export function verifyRegistration(
  body: { clientDataJSON?: unknown; authenticatorData?: unknown; publicKey?: unknown },
  rp: RelyingParty,
  challenges: Challenges,
  deviceId: string,
): NewPasskey {
  const { authData, counter } = checkCeremony('webauthn.create', body, rp, challenges, `register:${deviceId}`);
  // rpIdHash(32) flags(1) counter(4) aaguid(16) idLength(2) id
  const length = authData.length >= 55 && authData[32] & FLAG_CREDENTIAL_DATA ? authData.readUInt16BE(53) : 0;
  if (!length || authData.length < 55 + length) throw new HttpError(400, 'bad passkey response');
  const spki = bytes(body.publicKey);
  passkeyKey(spki);
  return {
    credentialId: authData.subarray(55, 55 + length).toString('base64url'),
    publicKey: spki.toString('base64url'),
    counter,
  };
}

/** A finished `navigator.credentials.get()` against a stored passkey; returns the new signature counter. */
export function verifyAssertion(
  body: { clientDataJSON?: unknown; authenticatorData?: unknown; signature?: unknown },
  stored: { publicKey: string; counter: number },
  rp: RelyingParty,
  challenges: Challenges,
): number {
  const { clientData, authData, counter } = checkCeremony('webauthn.get', body, rp, challenges, 'login');
  const signed = Buffer.concat([authData, createHash('sha256').update(clientData).digest()]);
  if (!verify('sha256', signed, passkeyKey(Buffer.from(stored.publicKey, 'base64url')), bytes(body.signature)))
    throw new HttpError(401, 'bad signature');
  // Synced passkeys always say 0; a counter that does count must go up, or the credential was copied.
  if ((counter || stored.counter) && counter <= stored.counter) throw new HttpError(401, 'passkey counter went back');
  return counter;
}
