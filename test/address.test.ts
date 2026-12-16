import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressUrl } from '../web/src/lib/address.ts';

test('addressUrl keeps urls, adds a scheme to hosts, searches the rest', () => {
  assert.equal(addressUrl('https://a.b/c'), 'https://a.b/c');
  assert.equal(addressUrl('gitlab.com/x/y'), 'https://gitlab.com/x/y');
  assert.equal(addressUrl('localhost:8000/admin'), 'http://localhost:8000/admin');
  assert.equal(addressUrl('127.0.0.1:4780'), 'http://127.0.0.1:4780');
  assert.equal(addressUrl('foo bar'), 'https://www.google.com/search?q=foo%20bar');
  assert.equal(addressUrl('cats'), 'https://www.google.com/search?q=cats');
  assert.equal(addressUrl('what is x.y now'), 'https://www.google.com/search?q=what%20is%20x.y%20now');
});
