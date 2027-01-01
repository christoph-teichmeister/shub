import { test } from 'node:test';
import assert from 'node:assert/strict';

test('persistent storage is asked for once a device key exists, and only if the browser can', async () => {
  const records: { origin: string }[] = [];
  let asked = 0;
  const done = (result: unknown) => {
    const req: { result: unknown; onsuccess?: () => void } = { result };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };
  const store = { getAll: () => done([...records]), delete: () => done(undefined) };
  const db = { transaction: () => ({ objectStore: () => store }) };
  const set = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  set('location', { origin: 'https://shub.test' });
  set('indexedDB', { open: () => done(db) });
  set('navigator', { storage: { persist: async () => (asked++, false) } });
  const { machines, forgetDevice } = await import('../web/src/lib/stores/device.ts');

  assert.equal((await machines()).length, 0);
  assert.equal(asked, 0);

  records.push({ origin: 'https://shub.test' });
  await forgetDevice('https://other.test'); // drops the cached list
  assert.equal((await machines()).length, 1);
  assert.equal(asked, 1);

  set('navigator', {});
  await forgetDevice('https://other.test');
  assert.equal((await machines()).length, 1);

  await forgetDevice('https://other.test');
  set('indexedDB', {
    open: () => {
      throw new Error('read failed');
    },
  });
  assert.equal((await machines()).length, 0);
  set('indexedDB', { open: () => done(db) });
  assert.equal((await machines()).length, 1); // the failure was not cached
});
