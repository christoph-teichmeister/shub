// Passkeys (docs/SECURITY.md): registered while signed in, used when this browser lost its device key. Only for the
// machine this page came from: a passkey belongs to one address.
import type { Device, PasskeyOptions } from '../../../../shared/api.ts';
import { api } from './api.ts';
import { b64url, here, newKeys, rememberDevice, selectedOrigin, signWithDevice } from './device.ts';

/** WebAuthn needs a secure context and a host name: an IP address such as 127.0.0.1 is no rpId. */
export const passkeysSupported = (): boolean =>
  isSecureContext && 'PublicKeyCredential' in window && !/^([\d.]+|\[.*\])$/.test(location.hostname);

/** True while the app shows the machine this page came from. */
export const onOwnMachine = async (): Promise<boolean> => (await selectedOrigin()) === here;

const fromB64url = (value: string) =>
  Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function addPasskey(): Promise<void> {
  const options = await api<PasskeyOptions>('passkeyRegisterOptions', { origin: here });
  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge: fromB64url(options.challenge),
      rp: { id: options.rpId, name: 'shub' },
      user: {
        id: new TextEncoder().encode(options.userId!),
        name: options.userName!,
        displayName: options.userName!,
      },
      pubKeyCredParams: [-7, -257].map((alg) => ({ type: 'public-key' as const, alg })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      attestation: 'none',
    },
  })) as PublicKeyCredential;
  const response = credential.response as AuthenticatorAttestationResponse;
  const publicKey = response.getPublicKey();
  if (!publicKey) throw new Error('this browser does not hand out the passkey’s public key');
  await api('passkeyRegister', {
    origin: here,
    body: {
      clientDataJSON: b64url(response.clientDataJSON),
      authenticatorData: b64url(response.getAuthenticatorData()),
      publicKey: b64url(publicKey),
      deviceSignature: await signWithDevice(options.hostId!, options.challenge),
    },
  });
}

/** Asks for a passkey and registers a fresh device key with it; the next sign-in uses that key. */
export async function signInWithPasskey(): Promise<Device> {
  const options = await api<PasskeyOptions>('passkeyLoginOptions', { origin: here });
  const credential = (await navigator.credentials.get({
    publicKey: { challenge: fromB64url(options.challenge), rpId: options.rpId, userVerification: 'required' },
  })) as PublicKeyCredential;
  const response = credential.response as AuthenticatorAssertionResponse;
  const { keys, publicKey } = await newKeys();
  const { device } = await api<{ device: Device }>('passkeyLogin', {
    origin: here,
    body: {
      id: credential.id,
      clientDataJSON: b64url(response.clientDataJSON),
      authenticatorData: b64url(response.authenticatorData),
      signature: b64url(response.signature),
      publicKey,
    },
  });
  const health = await api<{ machine?: string }>('health', { origin: here }).catch(() => null);
  await rememberDevice({ origin: here, deviceId: device.id, keys, name: health?.machine ?? location.hostname });
  return device;
}
