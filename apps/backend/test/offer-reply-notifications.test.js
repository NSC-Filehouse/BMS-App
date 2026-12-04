const test = require('node:test');
const assert = require('node:assert/strict');

const updates = [], pushes = [];
require.cache[require.resolve('../src/db/access')] = { exports: {
  runSQLQuerySqlServer: async (db, query, params) => { updates.push(params); return []; }
} };
require.cache[require.resolve('../src/db/push')] = { exports: {
  sendDirectPushNotificationToUser: async push => { pushes.push(push); return { delivered: 1 }; }
} };
const { deliver } = require('../src/db/offer-reply-notifications');
const { canConvertSentOffer } = require('../src/offers/order-conversion');
const sales = { userIdentity: { shortCode: 'AD1', active: true, mainCompanyId: 3 },
  database: { firmaId: 3, shortName: 'FRU' } };
const job = { replyId: 9, offerId: 20, channel: 'push', company: 3, recipient: 'ad@example.invalid', number: 'AN-3', customer: 'Kunde' };

test('all reply types notify the sending AD with a tenant-specific target', async () => {
  for (const kind of ['accepted', 'counter', 'declined']) {
    await deliver({ ...job, kind }, null);
    assert.equal(pushes.at(-1).email, job.recipient);
    assert.equal(pushes.at(-1).data.path, 'offer-replies/3/20');
    assert.equal(updates.at(-1)[0], 1);
  }
});

test('one idempotent mail submission is polled until sent', async () => {
  let request;
  const client = {
    submitMail: async r => { request = r; return { Id: 'm1', Status: 'pending' }; },
    getMail: async id => { assert.equal(id, 'm1'); return { Id: id, Status: 'sent' }; }
  };
  await deliver({ ...job, channel: 'mail', kind: 'accepted' }, client);
  assert.deepEqual(request.to, [{ address: job.recipient }]);
  assert.match(request.body, /offer-replies\/3\/20/);
  assert.match(request.body, /in einen Auftrag umwandeln/);
  assert.equal(request.clientMessageId, 'bms-app:offer-reply:9');
  assert.deepEqual(updates.at(-1).slice(0,2), [0,'m1']);
  client.submitMail = () => assert.fail('Message already submitted');
  await deliver({ ...job, channel: 'mail', kind: 'accepted', serviceId: 'm1' }, client);
  assert.deepEqual(updates.at(-1).slice(0,2), [1,'m1']);
});

test('the sender may convert their dispatched offer in their own writable document mandant', () => {
  assert.equal(canConvertSentOffer(sales, { replySender: 'AD1' }), true);
  assert.equal(canConvertSentOffer(sales, { replySender: 'AD2' }), false);
  assert.equal(canConvertSentOffer({ ...sales, database: { ...sales.database, readOnly: true } }, { replySender: 'AD1' }), false);
});
