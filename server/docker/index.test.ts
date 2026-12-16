import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient } from './index.ts';

test('with a session folder, only containers of that compose project are served', async () => {
  const socket = join(mkdtempSync(join(tmpdir(), 'shub-docker-')), 'd.sock');
  const server = createServer((req, res) => {
    if (req.url === '/version') return res.end(JSON.stringify({ ApiVersion: '1.43' }));
    const dir = req.url?.includes('/mine') ? '/work/a' : '/work/b';
    res.end(JSON.stringify({ Config: { Env: [], Labels: { 'com.docker.compose.project.working_dir': dir } } }));
  });
  await new Promise<void>((r) => server.listen(socket, r));
  try {
    const client = createClient(socket);
    assert.deepEqual((await client.inspect('mine', '/work/a/')).env, []);
    await assert.rejects(client.inspect('other', '/work/a'), /no such container/);
    await assert.rejects(client.logs('other', 10, '/work/a'), /no such container/);
    assert.ok(await client.inspect('other')); // no cwd = the user, unrestricted
  } finally {
    server.close();
  }
});
