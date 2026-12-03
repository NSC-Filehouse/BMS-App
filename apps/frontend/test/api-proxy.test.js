import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import express from 'express';
import { mountApiProxy } from '../server/apiProxy.js';

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('the frontend proxy forwards the configured API prefix, query, tenant and request body', async (t) => {
  const backend = await listen(t, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ url: req.url, method: req.method, tenant: req.headers['x-mandant'], body }));
  });
  const app = express();
  mountApiProxy(app, '/bms-app', backend, '/custom/api');
  const frontend = await listen(t, app);
  const response = await fetch(`${frontend}/bms-app/api/orders?q=A%2FB`, {
    method: 'POST', headers: { 'x-mandant': 'Test' }, body: 'test payload',
  });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), {
    url: '/custom/api/orders?q=A%2FB', method: 'POST', tenant: 'Test', body: 'test payload',
  });
});
