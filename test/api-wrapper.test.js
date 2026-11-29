'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');

/** Runs the CommonJS wrapper against a local synthetic API. */
function runWrapper(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve(__dirname, '../skills/api/wrapper.js'), ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('API wrapper sends the configured token for reads and mutations', async (t) => {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, authorization: request.headers.authorization });
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ ok: true }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const address = server.address();
  const env = {
    ...process.env,
    SUPERMARKET_API_URL: `http://127.0.0.1:${address.port}`,
    SUPERMARKET_API_TOKEN: 'synthetic-wrapper-token',
  };
  const search = await runWrapper(['search', 'whole milk'], env);
  const add = await runWrapper(['add', 'product-1', '2'], env);

  assert.equal(search.code, 0, search.stderr);
  assert.equal(add.code, 0, add.stderr);
  assert.match(search.stdout, /"ok":true/);
  assert.match(add.stdout, /"ok":true/);
  assert.deepEqual(requests, [
    { method: 'GET', url: '/search?q=whole+milk', authorization: 'Bearer synthetic-wrapper-token' },
    { method: 'POST', url: '/add?id=product-1&qty=2', authorization: 'Bearer synthetic-wrapper-token' },
  ]);
});

test('API wrapper rejects a cleartext remote endpoint before sending its token', async () => {
  const result = await runWrapper(['search', 'milk'], {
    ...process.env,
    SUPERMARKET_API_URL: 'http://example.invalid:7876',
    SUPERMARKET_API_TOKEN: 'synthetic-wrapper-token',
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /must use HTTPS unless it is a loopback address/);
});

test('API wrapper rejects redirects without sending a follow-up request', async (t) => {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url);
    if (request.url.startsWith('/add?')) response.writeHead(307, { location: '/unexpected' });
    response.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const result = await runWrapper(['add', 'product-1', '2'], {
    ...process.env,
    SUPERMARKET_API_URL: `http://127.0.0.1:${server.address().port}`,
    SUPERMARKET_API_TOKEN: 'synthetic-wrapper-token',
  });

  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(requests, ['/add?id=product-1&qty=2']);
});
