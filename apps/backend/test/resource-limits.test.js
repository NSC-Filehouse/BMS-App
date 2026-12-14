'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Readable } = require('node:stream');
const multer = require('multer');
const { attachmentStorage } = require('../src/attachment-storage');

test('multipart uploads without a content length have separate per-request budgets', async () => {
  const receive = multer({
    storage: attachmentStorage(8, 'too large'),
    limits: { fileSize: 7 },
  }).array('attachment');
  function upload(files) {
    const parts = files.map(data =>
      '--bms\r\nContent-Disposition: form-data; name="attachment"; filename="a.pdf"\r\n\r\n' + data + '\r\n');
    const req = Readable.from([...parts, '--bms--\r\n'].map(part => Buffer.from(part)), { objectMode: false });
    req.headers = { 'content-type': 'multipart/form-data; boundary=bms', 'transfer-encoding': 'chunked' };
    return new Promise(resolve => receive(req, {}, error => resolve({ files: req.files, error })));
  }
  const [valid, over, single] = await Promise.all([
    upload(['1234', '5678']), upload(['1234', '56789', 'x']), upload(['12345678']),
  ]);
  assert.ifError(valid.error);
  assert.deepEqual(valid.files.map(f => f.buffer.toString()), ['1234', '5678']);
  assert.equal(over.error.status, 413);
  assert.equal(over.error.details.code, 'ATTACHMENT_BATCH_TOO_LARGE');
  assert.ok(over.files.every(file => !file.buffer));
  assert.equal(single.error.code, 'LIMIT_FILE_SIZE');
});

test('daily logs omit routine requests and query strings and expire only matching log files', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bms-log-test-'));
  t.after(() => {
    for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
    fs.rmdirSync(dir);
  });
  const base = path.join(dir, 'log.txt');
  const keep = [base, base + '.2000-01-01.log.bak', base + '.other.log', path.join(dir, 'other.2000-01-01.log')];
  for (const file of keep) fs.writeFileSync(file, 'original');
  const expired = base + '.2000-01-01.log';
  fs.writeFileSync(expired, 'old');
  function log(logging, level) {
    execFileSync(process.execPath, ['-e', `
      const logger = require('./src/logger');
      logger.request('GET', '/routine?q=secret', 200, 1);
      logger.request('GET', '/slow?q=secret', 200, 2000);
      logger.request('POST', '/failed?q=secret', 503, 1);
      logger.request('GET', '/missing?q=secret', 404, 1);
    `], { cwd: path.join(__dirname, '..'), env: { ...process.env,
      LOGGING: logging, LOG_CONSOLE: 'false', LOG_LEVEL: level, LOG_FILE_PATH: base, LOG_EXPIRATION_DAYS: '7',
    } });
  }
  log('false', '0');
  assert.equal(fs.readdirSync(dir).length, keep.length + 1);
  assert.ok(fs.existsSync(expired));
  log('true', '1');
  assert.ok(!fs.existsSync(expired));
  for (const file of keep) assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  const contents = () => fs.readdirSync(dir).filter(name => /^log\.txt\.\d{4}-\d{2}-\d{2}\.log$/.test(name))
    .map(name => fs.readFileSync(path.join(dir, name), 'utf8')).join('');
  assert.doesNotMatch(contents(), /routine|secret/);
  assert.match(contents(), /INFO.*slow/);
  assert.match(contents(), /ERROR.*failed/);
  assert.match(contents(), /WARN.*missing/);
  log('true', '0');
  assert.match(contents(), /DEBUG.*routine/);
  assert.doesNotMatch(contents(), /secret/);
});
