const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config');
const calls = [];
const orderMailCalls = [];
let directoryError = false;
let concurrentCustomerId = '';
let order;
let customer;
let creditValues;
let pickupRows;
let originalPackagingLookupError;
let stockAmount;
let plannedOrders;
let creditSqlFailure;
let creditProcessingFailure;
let activeTransaction;
let purchaseLinks;
const transactions = [];
const pickupQueries = [];
const position = {
  id: 1, lineNo: 1, beNumber: '3-02-26-001-01', article: 'Article',
  amountInKg: 100000, price: 2000, costPrice: 1000, warehouse: 'L1',
  deliveryDate: '2026-11-01', originalPackagingType: 'Sackware', originalPackagingTypeId: 1,
};
const positionColumns = ['tap_id', 'tap_ta_id', 'tap_line_no', 'tap_be_number', 'tap_article',
  'tap_amount_in_kg', 'tap_price', 'tap_ep', 'tap_warehouse', 'tap_delivery_date',
  'tap_Verpackungsart', 'tap_Verpackungsart_id'];

function reset(customerId = '14104', interCompany = true, companyId = 3, orderStatus = 0) {
  calls.length = 0;
  orderMailCalls.length = 0;
  directoryError = false;
  concurrentCustomerId = '';
  pickupQueries.length = 0;
  originalPackagingLookupError = false;
  stockAmount = 200000;
  plannedOrders = [];
  creditSqlFailure = '';
  creditProcessingFailure = false;
  activeTransaction = null;
  purchaseLinks = [];
  transactions.length = 0;
  position.amountInKg = 100000;
  position.beNumber = '3-02-26-001-01';
  position.warehouse = 'L1';
  position.articleIndex = 'A1';
  position.originalPackagingType = 'Sackware';
  position.price = 2000;
  position.originalPackagingTypeId = 1;
  position.packagingTypeChanged = false;
  pickupRows = [{ warehouseId: 'L1', isStrecke: true, pickupName1: 'Factory', pickupStreet: 'Plant road 1', pickupPostalCode: '7190', pickupCity: 'Feluy', pickupCountry: 'B', countryCode: 'BE' }];
  order = {
    ta_id: 42, ta_company_id: companyId, ta_ClientReferenceId: customerId, ta_CreatedBy: 'NSC',
    ta_Status: orderStatus, ta_client_name: 'Customer', ta_client_address: 'Street 1, City',
    ta_delivery_type: 'DAP', ta_packaging_type: 'Sackware', ta_packaging_type_id: 1,
    ta_delivery_address: 'Street 1, City', ta_special_payment_text: '30 Tage',
  };
  customer = { customerId, interCompany, iban: 'DE123', insolvent: false };
  creditValues = { amount: 0, unpaidInvoicesAmount: 0 };
}

async function sqlQuery(database, sql, params = []) {
  calls.push({ database, sql, params, transaction: activeTransaction });
  if (creditSqlFailure && sql.includes(creditSqlFailure)) {
    throw new Error(`Invalid object name ${creditSqlFailure}`);
  }
  if (sql.includes('sp_getapplock')) return [{ lockResult: 0 }];
  if (sql.includes('ta_procurement_notified_at') && sql.includes('COL_LENGTH')) return [{ ready: 1 }];
  if (sql.includes('purchaseLineCount')) return purchaseLinks;
  if (sql.includes('[INFORMATION_SCHEMA].[COLUMNS]')) {
    return (params[1] === 'tbl_Temp_Auftrag' ? Object.keys(order) : positionColumns).map((col) => ({ col }));
  }
  if (sql.includes('[md_KdNR]')) {
    if (directoryError) throw new Error('directory unavailable');
    return [{ mandantId: 7, customerId: '14104' }, { mandantId: 5, customerId: 'LF0400' }];
  }
  if (sql.includes('NULLIF(LTRIM(RTRIM(COALESCE(p.[tap_Verpackungsart]')) return position.originalPackagingType ? [] : [position];
  if (sql.includes('AS ownerShortCode')) {
    const statuses = sql.match(/COALESCE\(o\.\[ta_Status\], 0\) IN \(([^)]+)\)/)[1].split(',').map(Number);
    const excludedId = sql.includes('o.[ta_id] <> ?') ? params[1] : null;
    return plannedOrders.filter((planned) => statuses.includes(planned.status) && planned.id !== excludedId)
      .map((planned) => ({ beNumber: position.beNumber, warehouseId: position.warehouse, ownerShortCode: 'MBÜ', amountInKg: planned.amount }));
  }
  if (sql.includes('SUM(')) return [];
  if (sql.includes('INSERT INTO') && sql.includes('[OrderMailOutbox]')) return [{ id: 100 }];
  if (sql.includes('INSERT INTO') && sql.includes('[CreditLimitMailOutbox]')) return [{ id: 101 }];
  if (sql.includes('INSERT INTO') && sql.includes('[CreditLimitRequestState]')) return [{ id: 102 }];
  if (sql.includes('[CreditLimitRequestState]')) return [];
  if (sql.includes('[OrderMailOutbox]')) return [];
  if (sql.includes('[Timeline]')) return [{ ok: 1 }];
  if (sql.includes('[tbl_Temp_Auf_Position]')) return [position];
  if (sql.includes('[tbl_Temp_Auftrag]')) {
    if (sql.includes('UPDATE')) { order.ta_Status = 1; return []; }
    if (sql.includes('WITH (UPDLOCK, HOLDLOCK)') && concurrentCustomerId) {
      order.ta_ClientReferenceId = concurrentCustomerId;
    }
    return [{ ...order, customerId: order.ta_ClientReferenceId, createdBy: 'NSC' }];
  }
  return [];
}

require.cache[require.resolve('../src/db/access')] = { exports: {
  canConnectToDatabase: async () => { throw new Error('Unexpected database availability lookup'); },
  runSQLQueryFx: async () => { throw new Error('Unexpected FX query'); },
  runSQLQuerySqlServer: sqlQuery,
  runSQLQueryAccess: async (database, sql) => {
    if (sql.includes('AS mfiBase')) return [{ amount: stockAmount, reserved: 0, storageId: 'L1' }];
    if (sql.includes('AS packagingType')) {
      if (originalPackagingLookupError) throw new Error('Original packaging lookup unavailable');
      return [];
    }
    if (sql.includes('AS warehouseName1')) { pickupQueries.push(sql); return pickupRows; }
    if (sql.includes('FROM [dbo].[tblKunden]')) return [customer];
    if (sql.includes('tblKun_KreditLimit')) return [{ ...creditValues }];
    return [];
  },
  withSqlTransaction: async (database, work) => {
    const transaction = { status: 'active' };
    const previousOrder = { ...order };
    transactions.push(transaction);
    activeTransaction = transaction;
    try {
      const result = await work({
        query: async (sql, params) => ({ rows: await sqlQuery(database, sql, params) }),
      });
      transaction.status = 'committed';
      return result;
    } catch (error) {
      transaction.status = 'rolled_back';
      order = previousOrder;
      throw error;
    } finally {
      activeTransaction = null;
    }
  },
} };
require.cache[require.resolve('../src/db/customer-access')] = { exports: {
  getCustomerAccessScope: async () => ({ isFullAccess: true }),
  loadVisibleCustomer: async () => { throw new Error('Unexpected customer access lookup'); },
} };
require.cache[require.resolve('../src/db/users')] = { exports: {
  getUserIdentityByShortCode: async () => ({ email: 'ad@example.com', fullName: 'Test AD' }),
  getUserIdentityByEmail: async () => { throw new Error('Unexpected identity lookup'); },
  getUserIdentityFromRequestContext: async () => { throw new Error('Unexpected request authentication'); },
} };
require.cache[require.resolve('../src/db/customer-order-requirements')] = { exports: {
  loadCustomerOrderRequirements: async () => ({ customerFound: true, missingFields: [] }),
} };
require.cache[require.resolve('../src/db/order-mail-outbox')] = { exports: {
  processOrderMailOutboxById: async (id) => {
    assert.equal(activeTransaction, null);
    assert.equal(transactions[0].status, 'committed');
    orderMailCalls.push(id);
    return { status: 'sent' };
  },
} };
const creditOutboxPath = require.resolve('../src/db/credit-limit-request-outbox');
const creditOutbox = require(creditOutboxPath);
require.cache[creditOutboxPath] = { exports: {
  ...creditOutbox,
  processCreditLimitMailOutboxById: async () => {
    if (creditProcessingFailure) throw new Error('Credit mail processing unavailable');
    return { status: 'sent' };
  },
} };
const mailPath = require.resolve('../src/mail/order-mail');
require.cache[mailPath] = { exports: {
  ...require(mailPath),
  validateOrderMailConfig: () => ({ ok: true }),
  resolveOrderMailRecipient: () => ({ ok: true, address: 'orders@example.com', source: 'test' }),
} };
config.creditLimitMail.enabled = true;
config.orderMail.enabled = true;
const router = require('../src/routes/temp-orders.routes');

function request(method, routePath, body = {}) {
  const route = router.stack.find((layer) => layer.route?.path === routePath && layer.route.methods[method]).route;
  return new Promise((resolve, reject) => {
    const req = {
      params: { id: '42' }, body, query: {}, userIdentity: { shortCode: 'NSC', fullName: 'Test AD' },
      userEmail: 'ad@example.com', mandant: 'Source',
      database: { firmaId: order.ta_company_id, databaseName: 'BMS.FRU', shortName: 'FRU' },
    };
    const res = { status: () => res, json: resolve };
    route.stack.at(-1).handle(req, res, reject);
  });
}

test('actual preview route hides credit prompt for Frupack/CHG and Plastics/Polymer', async () => {
  for (const [companyId, customerId] of [[3, '14104'], [2, 'LF0400']]) {
    reset(customerId, true, companyId);
    const response = await request('get', '/temp-orders/:id/credit-limit-preview');
    assert.equal(response.data.shouldPrompt, false);
  }
});

test('actual preview retains credit prompt for external customers, missing flags and directory failures', async () => {
  for (const [customerId, flag, failure] of [['external', true, false], ['14104', false, false], ['14104', true, true]]) {
    reset(customerId, flag);
    directoryError = failure;
    const response = await request('get', '/temp-orders/:id/credit-limit-preview');
    assert.equal(response.data.shouldPrompt, true);
    assert.equal(response.data.projectedExposure, 200000);
    assert.equal(Object.hasOwn(response.data, 'requestedLimit'), false);
  }
});

test('actual preview compares unpaid invoices plus the current order and returns both amounts', async () => {
  reset('external', false);
  creditValues = { amount: 220000, unpaidInvoicesAmount: 25000 };
  const response = await request('get', '/temp-orders/:id/credit-limit-preview');

  assert.equal(response.data.shouldPrompt, true);
  assert.equal(response.data.unpaidInvoicesAmount, 25000);
  assert.equal(response.data.currentOrderAmount, 200000);
  assert.equal(response.data.projectedExposure, 225000);
  assert.equal(response.data.availableCreditAmount, 195000);
});

test('direct finalize POST completes internal orders without credit inserts, including returned orders', async () => {
  for (const status of [0, 3]) {
    reset('14104', true, 3, status);
    const response = await request('post', '/temp-orders/:id/finalize', { sendCreditLimitRequest: true });
    assert.equal(response.data.orderStatus, 1);
    assert.equal(response.meta.creditLimitMail.creditRequest.status, 'suppressed_internal');
    assert.equal(calls.some((call) => call.sql.includes('INSERT INTO') && call.sql.includes('[CreditLimitMailOutbox]')), false);
    assert.deepEqual(orderMailCalls, [100]);
  }
});

test('local finalization completes an intercompany order without writing or processing mail', async () => {
  const { localTest, orderMail, creditLimitMail } = config;
  const previous = { orderMailEnabled: orderMail.enabled, creditLimitMailEnabled: creditLimitMail.enabled };
  try {
    config.localTest = true;
    orderMail.enabled = false;
    creditLimitMail.enabled = false;
    reset();
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data, meta } = await request('post', '/temp-orders/:id/finalize', { sendCreditLimitRequest: true });
      assert.equal(data.orderStatus, 1);
      assert.equal(meta.mailStatus, 'disabled');
    }
    assert.equal(calls.some(({ sql }) => /(?:INSERT INTO|UPDATE)\s+\[BMSApp\]\.\[(?:OrderMailOutbox|CreditLimitMailOutbox)\]/.test(sql)), false);
    assert.deepEqual(orderMailCalls, []);
  } finally {
    config.localTest = localTest;
    orderMail.enabled = previous.orderMailEnabled;
    creditLimitMail.enabled = previous.creditLimitMailEnabled;
  }
});

test('free samples have zero order value and finalize with an explicit zero VK in the order mail', async () => {
  for (const price of [0, '0.00']) {
    reset();
    position.price = price;
    const preview = await request('get', '/temp-orders/:id/credit-limit-preview');
    assert.equal(preview.data.currentOrderAmount, 0);
    const response = await request('post', '/temp-orders/:id/finalize');
    assert.equal(response.data.orderStatus, 1);
    const insert = calls.find(call => call.sql.includes('INSERT INTO') && call.sql.includes('[OrderMailOutbox]'));
    assert.ok(insert.params.some(value => typeof value === 'string' && value.includes('VK: 0,00 EUR/t')));
    assert.deepEqual(orderMailCalls, [100]);
  }
});

test('finalization rejects missing, negative and invalid sales prices without queuing a mail', async () => {
  for (const price of [undefined, null, '', ' ', -1, -0.01, NaN, Infinity, 'abc', false, [], {}]) {
    reset();
    position.price = price;
    await assert.rejects(request('post', '/temp-orders/:id/finalize'), error => error.status === 400 && error.details.code === 'INVALID_TEMP_ORDER_PAYLOAD');
    assert.equal(calls.some(call => call.sql.includes('INSERT INTO') && call.sql.includes('[OrderMailOutbox]')), false);
    assert.equal(orderMailCalls.length, 0);
  }
});

test('a linked order can be sent before VL assignment, with the purchase reference in the CS mail', async () => {
  reset();
  position.beNumber = '';
  position.warehouse = '';
  order.ta_delivery_type = 'FCA';
  order.ta_delivery_address_id = null;
  order.ta_delivery_address_changed = 1;
  order.ta_delivery_address = 'Customer pickup site';
  purchaseLinks = [{ id: position.id, purchaseId: 22, purchaseStatus: 0, purchaseArticleIndex: position.articleIndex }];
  const response = await request('post', '/temp-orders/:id/finalize');
  assert.equal(response.data.orderStatus, 1);
  assert.equal(pickupQueries.length, 0);
  const insert = calls.find(call => call.sql.includes('INSERT INTO') && call.sql.includes('[OrderMailOutbox]'));
  assert.ok(insert.params.some(value => typeof value === 'string' && value.includes('BE-/VL-Zuordnung offen, verknüpfte App-Bestellung #22')));
});

test('finalization still requires a VL source for positions without a matching purchase link', async () => {
  reset();
  position.beNumber = '';
  position.warehouse = '';
  await assert.rejects(request('post', '/temp-orders/:id/finalize'), error => error.details.code === 'INVALID_TEMP_ORDER_PAYLOAD');
  assert.deepEqual(orderMailCalls, []);
});

test('finalization sends the selected order packaging even without an original packaging value', async () => {
  for (const lookupFails of [false, true]) {
    reset();
    position.originalPackagingType = null;
    position.originalPackagingTypeId = null;
    position.packagingTypeChanged = true;
    originalPackagingLookupError = lookupFails;
    const response = await request('post', '/temp-orders/:id/finalize');
    assert.equal(response.data.orderStatus, 1);
    assert.equal(position.packagingTypeChanged, false);
    const insert = calls.find(call => call.sql.includes('INSERT INTO') && call.sql.includes('[OrderMailOutbox]'));
    assert.ok(insert.params.some(value => typeof value === 'string' && value.includes('Verpackungsart: Sackware')));
    assert.deepEqual(orderMailCalls, [100]);
  }
});

test('direct finalize POST still queues credit for an external customer', async () => {
  reset('external', false);
  const response = await request('post', '/temp-orders/:id/finalize', {
    sendCreditLimitRequest: true,
    creditLimitAmount: 245000.75,
  });
  assert.equal(response.meta.creditLimitMail.creditRequest.status, 'queued');
  const creditInsert = calls.find((call) => call.sql.includes('INSERT INTO') && call.sql.includes('[CreditLimitMailOutbox]'));
  assert.ok(creditInsert);
  assert.equal(creditInsert.params[7], 'ad@example.com');
  assert.equal(creditInsert.params[8], 'Test AD');
  assert.match(creditInsert.params[10], /Kreditwunsch: 245\.000,75 EUR/);
  assert.deepEqual(orderMailCalls, [100]);
  assert.notEqual(creditInsert.transaction, calls.find(call => call.sql.includes('SET [ta_Status] = 1')).transaction);
  assert.equal(creditInsert.transaction.status, 'committed');
});

test('Vorkasse finalization after Nein never reads credit state when no bank reminder is needed', async () => {
  for (const amount of [0, null]) {
    reset('external', false);
    order.ta_special_payment_text = 'Vorkasse';
    creditValues.amount = amount;
    creditSqlFailure = '[CreditLimitRequestState]';
    const response = await request('post', '/temp-orders/:id/finalize', { sendCreditLimitRequest: false });
    assert.equal(response.data.orderStatus, 1);
    assert.equal(response.meta.creditLimitMail.creditRequest.status, 'not_applicable');
    assert.equal(calls.some(call => call.sql.includes('[CreditLimitRequestState]')), false);
    assert.equal(calls.some(call => call.sql.includes('[CreditLimitMailOutbox]')), false);
    assert.deepEqual(orderMailCalls, [100]);
  }
});

test('optional credit SQL failures roll back only notifications and preserve the committed order', async () => {
  for (const sendCreditLimitRequest of [false, true]) {
    for (const table of ['[CreditLimitRequestState]', '[CreditLimitMailOutbox]']) {
      reset('external', false);
      order.ta_special_payment_text = 'Vorkasse';
      if (!sendCreditLimitRequest) {
        customer.iban = '';
        customer.mainSalesRepresentative = 'AD';
      }
      creditSqlFailure = table;
      const response = await request('post', '/temp-orders/:id/finalize', {
        sendCreditLimitRequest, creditLimitAmount: 245000,
      });
      assert.equal(response.data.orderStatus, 1);
      assert.equal(order.ta_Status, 1);
      assert.equal(response.meta.creditLimitMail.status, 'failed');
      assert.equal(response.meta.creditLimitMail.code, 'CREDIT_LIMIT_MAIL_QUEUE_FAILED');
      assert.deepEqual(response.meta.creditLimitMail.outboxIds, []);
      assert.deepEqual(transactions.map(transaction => transaction.status), ['committed', 'rolled_back']);
      assert.deepEqual(orderMailCalls, [100]);
    }
  }
});

test('Nein still permits an independent bank reminder without sending a credit request', async () => {
  reset('external', false);
  customer.iban = '';
  customer.mainSalesRepresentative = 'AD';
  const response = await request('post', '/temp-orders/:id/finalize', { sendCreditLimitRequest: false });
  assert.equal(response.data.orderStatus, 1);
  assert.equal(response.meta.creditLimitMail.creditRequest.status, 'not_applicable');
  assert.equal(response.meta.creditLimitMail.bankReminder.status, 'queued');
  const inserts = calls.filter(call => call.sql.includes('INSERT INTO') && call.sql.includes('[CreditLimitMailOutbox]'));
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].params[3], 'bank_details_reminder');
  assert.deepEqual(orderMailCalls, [100]);
});

test('optional credit worker failures cannot turn a sent order into a failed response', async () => {
  reset('external', false);
  creditProcessingFailure = true;
  const response = await request('post', '/temp-orders/:id/finalize', {
    sendCreditLimitRequest: true, creditLimitAmount: 245000,
  });
  assert.equal(response.data.orderStatus, 1);
  assert.equal(response.meta.creditLimitMail.creditRequest.status, 'queued');
  assert.deepEqual(response.meta.creditLimitMailStatuses, ['failed']);
  assert.deepEqual(orderMailCalls, [100]);
});

test('a repeated finalize does not queue optional notifications again', async () => {
  reset('external', false);
  const body = { sendCreditLimitRequest: true, creditLimitAmount: 245000 };
  await request('post', '/temp-orders/:id/finalize', body);
  const insertCount = calls.filter(call => call.sql.includes('INSERT INTO') && call.sql.includes('[CreditLimitMailOutbox]')).length;
  const response = await request('post', '/temp-orders/:id/finalize', body);
  assert.equal(response.meta.alreadyFinalized, true);
  assert.equal(calls.filter(call => call.sql.includes('INSERT INTO') && call.sql.includes('[CreditLimitMailOutbox]')).length, insertCount);
  assert.deepEqual(response.meta.creditLimitMail.outboxIds, []);
});

test('concurrent customer change cannot reuse the previously loaded internal exemption', async () => {
  reset();
  concurrentCustomerId = 'external';
  await assert.rejects(request('post', '/temp-orders/:id/finalize', { sendCreditLimitRequest: true }), (error) => (
    error.status === 409 && error.details.code === 'TEMP_ORDER_CUSTOMER_CHANGED'
  ));
  assert.equal(calls.some((call) => call.sql.includes('INSERT INTO')), false);
  assert.equal(orderMailCalls.length, 0);
});

test('pickup preview groups the same planned address and refuses foreign source positions before reading them', async () => {
  reset();
  const response = await request('post', '/temp-orders/pickup-addresses', { positions: [
    { beNumber: '3-02-26-001-01', warehouseId: 'L1' },
    { beNumber: '3-02-26-002-01', warehouseId: 'L1' },
  ] });
  assert.equal(response.data.addresses.length, 1);
  assert.equal(response.data.addresses[0].positions.length, 2);
  assert.equal(response.data.conflict, false);
  pickupQueries.length = 0;
  await assert.rejects(request('post', '/temp-orders/pickup-addresses', { positions: [{ beNumber: '2-02-26-001-01', warehouseId: 'L1' }] }), error => error.status === 403);
  assert.equal(pickupQueries.length, 0);
});

test('FCA finalization queues the persisted corrected pickup address in the mail', async () => {
  reset();
  order.ta_delivery_type = 'FCA / Free Carrier';
  order.ta_delivery_address_id = null;
  order.ta_delivery_address_changed = 1;
  order.ta_delivery_address = 'Corrected factory pickup address';
  const response = await request('post', '/temp-orders/:id/finalize');
  assert.equal(response.data.orderStatus, 1);
  assert.equal(pickupQueries.length, 1);
  const insert = calls.find(call => call.sql.includes('INSERT INTO') && call.sql.includes('[OrderMailOutbox]'));
  assert.ok(insert.params.some(value => typeof value === 'string' && value.includes('Ladeort: Corrected factory pickup address')));
  assert.deepEqual(orderMailCalls, [100]);
});

test('legacy FCA orders with a customer delivery-address FK must be reviewed before any mail is queued', async () => {
  reset();
  order.ta_delivery_type = 'FCA';
  order.ta_delivery_address_id = 51;
  await assert.rejects(request('post', '/temp-orders/:id/finalize'), error => error.status === 409 && error.details.code === 'TEMP_ORDER_PICKUP_ADDRESS_REVIEW_REQUIRED');
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO') && call.sql.includes('[OrderMailOutbox]')), false);
  assert.equal(orderMailCalls.length, 0);
});

test('finalize ignores a competing draft and checks stock inside the serialized transaction', async () => {
  reset('14104', true);
  stockAmount = 23375;
  position.amountInKg = 23375;
  plannedOrders = [{ id: 403, status: 0, amount: 11000 }];
  const result = await request('post', '/temp-orders/:id/finalize');
  assert.equal(result.data.orderStatus, 1);
  assert.equal(orderMailCalls.length, 1);
  const lockIndex = calls.findIndex((call) => call.sql.includes('sp_getapplock'));
  const planningIndex = calls.findIndex((call) => call.sql.includes('AS ownerShortCode'));
  const statusIndex = calls.findIndex((call) => call.sql.includes('SET [ta_Status] = 1'));
  assert.ok(lockIndex >= 0 && planningIndex > lockIndex && statusIndex > planningIndex);
});

test('finalize rejects stock claimed by a returned order before changing status or queuing mail', async () => {
  reset('14104', true);
  stockAmount = 23375;
  position.amountInKg = 23375;
  plannedOrders = [{ id: 403, status: 3, amount: 11000 }];
  await assert.rejects(request('post', '/temp-orders/:id/finalize'),
    (error) => error.details.code === 'TEMP_ORDER_AMOUNT_EXCEEDS_AVAILABLE' && error.details.availableAmount === 12375);
  assert.equal(order.ta_Status, 0);
  assert.equal(orderMailCalls.length, 0);
  assert.ok(!calls.some((call) => call.sql.includes('INSERT INTO') && call.sql.includes('[OrderMailOutbox]')));
});

test('finalize of a returned order excludes its own existing claim', async () => {
  reset('14104', true, 3, 3);
  stockAmount = 23375;
  position.amountInKg = 23375;
  plannedOrders = [{ id: 42, status: 3, amount: 23375 }];
  const result = await request('post', '/temp-orders/:id/finalize');
  assert.equal(result.data.orderStatus, 1);
});
