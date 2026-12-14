'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { MailServiceClient, toMailSubmissionRequest } = require('../src');

test('binary mail over 1 MiB streams the same UTF-8 JSON and exact Content-Length to a local receiver', async t => {
  const request = {
    body: 'Grüße 📦', subject: 'Angebot "A"', to: [{ address: 'test@example.invalid' }],
    attachments: [
      { fileName: 'Angebot "ä".pdf', content: Buffer.alloc(800000, 247), contentType: 'application/pdf' },
      { FileName: '2', Content: new Uint8Array(300003).fill(133).subarray(1, 300002) },
      { fileName: '3', content: new Uint8Array([0, 9, 255]).buffer },
      { fileName: '4', contentBase64: 'Zg==' },
    ],
    calendar: { summary: 'Termin', startUtc: '2026-01-01T10:00Z', endUtc: '2026-01-01T11:00Z' },
  };
  let received, length;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = Buffer.concat(chunks);
    length = req.headers['content-length'];
    res.end('{"Id":"test"}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const client = new MailServiceClient({ baseAddress: 'http://127.0.0.1:' + server.address().port, apiKey: 'test' });
  let streamed = false;
  const original = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    streamed = options.duplex === 'half' && typeof options.body[Symbol.asyncIterator] === 'function';
    return original(url, options);
  };
  try {
    client.fetchImpl = globalThis.fetch;
    assert.equal((await client.submitMail(request)).id, 'test');
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(streamed, true);
  const expected = Buffer.from(JSON.stringify(toMailSubmissionRequest(request)));
  assert.equal(length, String(expected.length));
  assert.equal(received.equals(expected), true);
  assert.throws(() => toMailSubmissionRequest({ ...request, attachments: [{ fileName: 'empty', content: Buffer.alloc(0) }] }), /empty/);
});
