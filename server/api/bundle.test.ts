import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundleOffer } from './bundle.ts';

const root = mkdtempSync(join(tmpdir(), 'shub-bundle-'));
const dist = join(root, 'dist');
mkdirSync(dist);
writeFileSync(join(dist, 'bundle.json'), JSON.stringify({ version: '9.9.9' }));

afterEach(() => mock.restoreAll());

test('a missing release asset is fetched once for concurrent calls and not again for a minute', async () => {
  const fetched = mock.method(globalThis, 'fetch', async () => new Response('no', { status: 404 }));
  await Promise.all([bundleOffer(dist, join(root, 'a')), bundleOffer(dist, join(root, 'a'))]);
  await bundleOffer(dist, join(root, 'a'));
  assert.equal(fetched.mock.callCount(), 2, 'SHA256SUMS and its signature, once each');
});

test('a fetched asset is written to disk and read from there', async () => {
  const fetched = mock.method(globalThis, 'fetch', async () => new Response('x', { status: 200 }));
  const offer = await bundleOffer(dist, join(root, 'b'));
  assert.equal(offer.sums, 'x');
  await bundleOffer(dist, join(root, 'b'));
  assert.equal(fetched.mock.callCount(), 2);
});
