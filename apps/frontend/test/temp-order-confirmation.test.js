import test from 'node:test';
import assert from 'node:assert/strict';
import { saveTempOrder } from '../src/utils/saveTempOrder.js';

const create = { id: null, requestId: 'request', body: 'draft', firstAttempt: true };

test('only a confirmed positive order ID acknowledges creation after a lost response', async () => {
  for (const response of [null, {}, { data: { id: 0 } }, { data: { id: true } }, new TypeError('offline')]) {
    const calls = [];
    const api = async (path, options) => {
      calls.push([path, options.method || 'GET']);
      if (calls.length > 1) return { data: { id: 43 } };
      if (response instanceof Error) throw response;
      return response;
    };
    assert.deepEqual(await saveTempOrder(api, create), { id: 43 });
    assert.deepEqual(calls, [['/temp-orders', 'POST'], ['/temp-orders/creation-status/request', 'GET']]);
  }
});

test('missing receipts, mismatched edit IDs and changed retries leave the save unconfirmed', async () => {
  await assert.rejects(saveTempOrder(async () => null, create));
  await assert.rejects(saveTempOrder(async () => ({ data: { id: 4 } }), { ...create, id: '3' }));
  for (const options of [{ ...create, firstAttempt: false }, { ...create, procurement: true }]) {
    let calls = 0;
    await assert.rejects(saveTempOrder(async () => { calls++; throw new TypeError('offline'); }, options));
    assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(saveTempOrder(async () => { calls++; throw Object.assign(new Error(), { status: 409 }); }, create));
  assert.equal(calls, 1);
});
