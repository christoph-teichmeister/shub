import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { api, CliError } from './client.ts';

test('a proxy HTML error page becomes a CliError, not a SyntaxError', async () => {
  const server = createServer((_req, res) => {
    res.statusCode = 502;
    res.end('<html><body><h1>502 Bad Gateway</h1></body></html>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.SHUB_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.SHUB_TOKEN = 't';
  try {
    await assert.rejects(
      api('GET', '/api/x'),
      (err) => err instanceof CliError && /failed \(502\): 502 Bad Gateway/.test(err.message),
    );
  } finally {
    server.close();
  }
});
