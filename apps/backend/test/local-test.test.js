const test = require('node:test');
const assert = require('node:assert/strict');
const { createCatalogs } = require('../src/db/catalogs');

test('database policy resolves tenant joins and rejects live SQL pools in test mode', () => {
  const catalogs = createCatalogs({ BMS_APP_MODE: 'test' });
  assert.equal(catalogs.centralSql, '[BMS.Entwicklung]');
  assert.equal(catalogs.tenant('fno'), 'BMS.FNO.Entwicklung');
  for (const bad of ['BMS','BMS.FRU','BMS.Entwicklung.dbo','master']) {
    assert.throws(() => catalogs.assertTarget(bad, 'bms'));
  }
  catalogs.assertTarget(catalogs.tenant('FRU'), 'bms');
  assert.throws(() => createCatalogs({ BMS_APP_MODE: 'tset' }));
  assert.throws(() => createCatalogs({ BMS_APP_MODE: 'test', FX_SQL_DATABASE_ML_PLASTICS: 'Live' }));
  assert.equal(createCatalogs({}).tenant('fno'), 'BMS.FNO');
});

test('local push resolves only devices registered to NSC in the local test table', async () => {
  const { createRequire } = require('node:module');
  const filename = require.resolve('../src/db/push');
  const realRequire = createRequire(filename);
  const sent = [];
  const queries = [];
  const config = { ...require('../src/config'), localTest: true,
    push: { vapidPublicKey: 'test', vapidPrivateKey: 'test', vapidSubject: 'mailto:test@example.invalid' } };
  const mocks = {
    '../config': config,
    './app-tables': { appTableName: key => key, appTableSql: key => key === 'pushSubscription' ? 'LocalTestPushSubscription' : key },
    'web-push': { setVapidDetails() {}, async sendNotification(device) { sent.push(device.endpoint); } },
    './access': { async runSQLQuerySqlServer(_db, sql, params) {
      queries.push(sql);
      assert.match(sql, /FROM LocalTestPushSubscription/);
      assert.deepEqual(params, ['n.schroeder@filehouse.net']);
      return [{ endpoint: 'nsc-local-device', language: 'de' }];
    } },
  };
  const mod = { exports: {} };
  new Function('module', 'require', require('node:fs').readFileSync(filename, 'utf8'))(mod,
    name => mocks[name] || realRequire(name));
  await mod.exports.sendDirectPushNotificationToUser({ email: 'sales@example.invalid', body: 'Test' });
  await mod.exports.sendPushNotificationsForTimelineEntries([{ companyId: 3, type: 'purchase_order' }]);
  assert.deepEqual(sent, ['nsc-local-device', 'nsc-local-device']);
  assert.equal(queries.length, 2);
});

test('local delivery rejects even messages addressed to the test account', () => {
  const config = require('../src/config');
  const { nsc, mailForTransport, verifyRecipient } = require('../src/local-test-policy');
  const prior = config.localTest;
  try {
    config.localTest = true;
    const message = { clientMessageId: 'purchase:42', to: [{ address: nsc.email }], subject: 'Bestellung' };
    assert.throws(() => mailForTransport(message), /Mailversand ist im lokalen Test deaktiviert/);
    const { localRecordFilter } = require('../src/db/local-test-records');
    assert.match(localRecordFilter('purchase', 'p.tb_id'), /LocalTestRecord.*purchase.*p\.tb_id/);
    assert.throws(() => verifyRecipient({ ...nsc, active: true, email: 'different' }));
  } finally { config.localTest = prior; }
});

test('local configuration overrides enabled mail transports and ERP HTTP APIs', () => {
  const { execFileSync } = require('node:child_process');
  const filename = require.resolve('../src/config');
  const config = JSON.parse(execFileSync(process.execPath, ['-e', `
    const config = require(${JSON.stringify(filename)});
    const { mailService, orderMail, creditLimitMail, purchaseOrderMail, dailyVlMail, customerApi, offerApi } = config;
    process.stdout.write(JSON.stringify({ enabled: [mailService.enabled, orderMail.enabled, orderMail.ewsFallback,
      creditLimitMail.enabled, purchaseOrderMail.enabled, dailyVlMail.enabled, customerApi.writeEnabled, offerApi.enabled],
      mailEndpoint: mailService.baseAddress, mailKey: mailService.apiKey }));
  `], { encoding: 'utf8', env: { ...process.env, BMS_APP_MODE: 'test', BMS_SQL_DATABASE: 'BMS',
    FILEHOUSE_MAIL_SERVICE_ENABLED: 'true', FILEHOUSE_MAIL_SERVICE_BASE_ADDRESS: 'https://mail.example.invalid',
    FILEHOUSE_MAIL_SERVICE_API_KEY: 'test', BMS_ORDER_MAIL_ENABLED: 'true', BMS_ORDER_MAIL_EWS_FALLBACK: 'true',
    BMS_CREDIT_LIMIT_MAIL_ENABLED: 'true', BMS_PURCHASE_ORDER_MAIL_ENABLED: 'true', BMS_DAILY_VL_MAIL_ENABLED: 'true',
    BMS_CUSTOMER_API_WRITE_ENABLED: 'true', BMS_OFFER_API_ENABLED: 'true',
  } }));
  assert.deepEqual(config.enabled, Array(8).fill(false));
  assert.equal(config.mailEndpoint, '');
  assert.equal(config.mailKey, '');
});
