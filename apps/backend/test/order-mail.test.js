const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');

const {
  ORDER_MAIL_SUBJECT,
  UNFINALIZED_ORDER_REMINDER_SUBJECT,
  formatOrderMailBody,
  formatUnfinalizedOrderReminderBody,
  parseMandantAddressMap,
  resolveMandantMailDistributor,
  resolveOrderMailRecipient,
  sendOrderMail,
  cleanEwsText,
  shouldUseEwsFallback,
  validateMailServiceConfig,
  validateOrderMailConfig,
} = require('../src/mail/order-mail');
const { MailServiceClientError } = require('@filehouse/mailservice-client');
const config = require('../src/config');
const {
  VL_COMPLETION_MAIL_SUBJECT,
  formatVlCompletionMailBody,
} = require('../src/mail/vl-completion-mail');
const {
  eventKeyForOrder,
  getVlMailRecipients,
  resolveVlMailOnBehalfOfAddress,
} = require('../src/db/vl-completion-mail');
const { buildSaleTimelineEntries } = require('../src/db/vl-sale-push');
const {
  compareMfiValues,
  formatMfiValue,
  getMfiSortValue,
  sortVlItems,
} = require('../src/mfi-sort');

test('MFI sorting uses the first numeric bound and keeps text ranges readable', () => {
  assert.equal(getMfiSortValue('2-3,99'), 2);
  assert.equal(getMfiSortValue('3,5'), 3.5);
  assert.equal(formatMfiValue('2-3,99'), '2-3,99');
  assert.ok(compareMfiValues('2-3,99', '10-12') < 0);

  const sorted = sortVlItems([
    { plastic: 'PP', plasticSubCategory: 'GF', article: 'ten', mfi: '10-12' },
    { plastic: 'PP', plasticSubCategory: 'GF', article: 'two', mfi: '2-3,99' },
    { plastic: 'PP', plasticSubCategory: 'GF', article: 'empty', mfi: '' },
    { plastic: 'PP', plasticSubCategory: 'GF', article: 'three', mfi: '3,5' },
  ]);

  assert.deepEqual(sorted.map((item) => item.article), ['two', 'three', 'ten', 'empty']);
});

test('test recipient overrides customer service and accounting recipients', () => {
  const result = resolveOrderMailRecipient(2, {
    testRecipient: 'n.schroeder@filehouse.net',
    customerServiceAddressMap: 'cs@mlplastics.de|2',
    accountingMailboxMap: 'buchhaltung@mlplastics.de|2',
  });

  assert.deepEqual(result, {
    ok: true,
    address: 'n.schroeder@filehouse.net',
    source: 'test_override',
  });
});

test('test mandant 0 sends order mail to the dedicated recipient', () => {
  const result = resolveOrderMailRecipient(0, {
    testRecipient: 'n.schroeder@filehouse.net',
    customerServiceAddressMap: 'cs@mlplastics.de|2',
    accountingMailboxMap: 'buchhaltung@mlplastics.de|2',
  });

  assert.deepEqual(result, {
    ok: true,
    address: 'm.frank@filehouse.net',
    source: 'test_mandant_override',
  });
});

test('customer service is preferred and accounting is the fallback', () => {
  const config = {
    testRecipient: '',
    customerServiceAddressMap: 'cs@mlplastics.de|2',
    accountingMailboxMap: 'buchhaltung@mlplastics.de|2,buchhaltung@mlconnect.de|6',
  };

  assert.equal(resolveOrderMailRecipient(2, config).address, 'cs@mlplastics.de');
  assert.deepEqual(resolveOrderMailRecipient(6, config), {
    ok: true,
    address: 'buchhaltung@mlconnect.de',
    source: 'accounting',
  });
  assert.deepEqual(resolveOrderMailRecipient(18, config), {
    ok: false,
    reason: 'missing_recipient',
  });
});

test('quoted InvoiceReader mailbox lists are parsed', () => {
  const parsed = parseMandantAddressMap('"verwaltung@mlholding.org|1,buchhaltung@frupack.de|3"');
  assert.equal(parsed.get(1), 'verwaltung@mlholding.org');
  assert.equal(parsed.get(3), 'buchhaltung@frupack.de');
});

test('mandant distributor takes precedence when configured', () => {
  assert.deepEqual(resolveMandantMailDistributor(3, {
    distributorAddressMap: 'frupack-europe@frupack.de|3',
  }), {
    ok: true,
    address: 'frupack-europe@frupack.de',
    source: 'mandant_distributor',
  });
});

test('configured mandant distributor is the sole VL mail recipient', async () => {
  const previous = config.orderMail.distributorAddressMap;
  config.orderMail.distributorAddressMap = 'frupack-europe@frupack.de|3';
  try {
    assert.deepEqual(await getVlMailRecipients(3), [{
      address: 'frupack-europe@frupack.de',
      source: 'mandant_distributor',
    }]);
  } finally {
    config.orderMail.distributorAddressMap = previous;
  }
});

test('missing mandant distributor keeps the legacy recipient path available', () => {
  assert.deepEqual(resolveMandantMailDistributor(2, {
    distributorAddressMap: 'frupack-europe@frupack.de|3',
  }), {
    ok: false,
    reason: 'missing_distributor',
  });
});

test('VL on-behalf address is only set for configured distributors', () => {
  assert.equal(resolveVlMailOnBehalfOfAddress({
    address: 'frupack-europe@frupack.de',
    source: 'mandant_distributor',
  }), 'frupack-europe@frupack.de');
  assert.equal(resolveVlMailOnBehalfOfAddress({
    address: 'ad-user@filehouse.net',
    source: 'excel_ad',
  }), null);
  assert.equal(resolveVlMailOnBehalfOfAddress({
    address: 'm.frank@filehouse.net',
    source: 'test_mandant_override_mfr',
  }), null);
});

test('EWS text values are XML escaped after removing invalid control characters', () => {
  assert.equal(
    cleanEwsText('ER&GE <GmbH>\u0001'),
    'ER&amp;GE &lt;GmbH&gt;'
  );
});

test('MailService configuration is sufficient without requiring EWS', () => {
  const mailService = validateMailServiceConfig({
    enabled: true,
    baseAddress: 'https://db03.example.test:3300/',
    apiKey: 'fhm-test-key',
  });
  assert.deepEqual(mailService, { ok: true });

  const combined = validateOrderMailConfig(
    { enabled: true, ewsFallback: true, ews: {} },
    { enabled: true, baseAddress: 'https://db03.example.test:3300/', apiKey: 'fhm-test-key' },
  );
  assert.equal(combined.ok, true);
  assert.equal(combined.mailService.ok, true);
  assert.equal(combined.ews.ok, false);
});

test('BMS sends the mail-service request with the shared contract', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 202,
      text: async () => JSON.stringify({ Id: 123, ClientMessageId: 'bms-app:test:1', Status: 'Pending' }),
    };
  };

  try {
    const result = await sendOrderMail({
      orderMailConfig: { enabled: true, ewsFallback: true, ews: {} },
      mailServiceConfig: {
        enabled: true,
        baseAddress: 'https://db03.example.test:3300/',
        apiKey: 'fhm-test-key',
        timeoutMs: 1000,
      },
      recipient: 'user@example.com',
      fromAddress: 'sender@example.com',
      fromDisplayName: 'BMS-MailService',
      onBehalfOfAddress: 'verteiler@example.com',
      onBehalfOfDisplayName: 'Außendienst Test',
      ccRecipients: ['copy@example.com'],
      bccRecipients: ['blind-copy@example.com'],
      subject: 'Test subject',
      body: 'Test body',
      clientMessageId: 'bms-app:test:1',
    });

    assert.equal(result.transport, 'mailservice');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://db03.example.test:3300/api/mails');
    assert.equal(requests[0].options.headers['X-Api-Key'], 'fhm-test-key');
    const requestBody = JSON.parse(requests[0].options.body);
    assert.equal(requestBody.ClientMessageId, 'bms-app:test:1');
    assert.equal(requestBody.FromAddress, 'sender@example.com');
    assert.equal(requestBody.FromDisplayName, 'BMS-MailService');
    assert.equal(requestBody.OnBehalfOfAddress, 'verteiler@example.com');
    assert.equal(requestBody.OnBehalfOfDisplayName, 'Außendienst Test');
    assert.equal(requestBody.To[0].Address, 'user@example.com');
    assert.deepEqual(requestBody.Cc, [{ Address: 'copy@example.com' }]);
    assert.deepEqual(requestBody.Bcc, [{ Address: 'blind-copy@example.com' }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('VL completion mail uses the compact sale layout without margin', async () => {
  const body = formatVlCompletionMailBody({
    mandantName: 'Test',
    mandantShortName: 'TES',
    completedAt: '2026-09-08T12:00:00.000Z',
    order: {
      id: 65,
      createdBy: 'NS',
      clientName: 'Muster & Söhne <Kunde>',
      clientReferenceId: 'K-65',
      deliveryAddress: 'Werk 2',
      deliveryAddressId: 3,
      completedBy: 'CS',
      deliveryType: 'CPT',
    },
    positions: [{
      article: 'Artikel A',
      beNumber: 'BE-65',
      warehouse: 'Verkaufslager',
      amountInKg: 1000,
      price: 1234,
      costPrice: 1035,
      deliveryDate: '2026-10-01T00:00:00.000Z',
    }],
    vlItems: [
      {
        plastic: 'PA',
        plasticSubCategory: 'GF',
        amount: 500,
        unit: 'KG',
        article: 'VL 10',
        mfi: '10-12',
        mfiTestMethod: 'ISO',
        acquisitionPrice: 1040,
        warehouse: 'Hamburg',
        beNumber: 'BE-VL-1',
        about: 'Chargenrein',
      },
      {
        plastic: 'PA',
        plasticSubCategory: 'GF',
        amount: 500,
        unit: 'KG',
        article: 'VL 2',
        mfi: '2-3,99',
        mfiTestMethod: 'ISO',
        acquisitionPrice: 1040,
        warehouse: 'Hamburg',
        beNumber: 'BE-VL-2',
        about: 'Chargenrein',
      },
    ],
  });

  assert.equal(VL_COMPLETION_MAIL_SUBJECT, '@BMS-App Verkauf');
  assert.match(body, /<span style="color:#000000;font-weight:700;">NS<\/span> <span style="color:#ff0000;font-weight:700;">sold<\/span> to <span style="color:#ff0000;font-weight:700;">Muster &amp; Söhne &lt;Kunde&gt;<\/span>/);
  assert.doesNotMatch(body, / at 1\.234€|AP /);
  assert.match(body, /font-weight:700/);
  assert.match(body, /color:#ff0000/);
  assert.match(body, /background:#000000;color:#ffffff/);
  assert.match(body, /Verfügbare Mengen Neu/);
  assert.match(body, /padding:0 0 0 9px/);
  assert.match(body, /1\.234€ CPT 1\.000 KG Artikel A - BE-65 - EP 1\.035€/);
  assert.match(body, /<span style="color:#0000ff;"> - Oktober\/2026<\/span>/);
  assert.doesNotMatch(body, /1\.000 KG Artikel A - Verkaufslager BE-65/);
  assert.match(body, /500 KG VL 2 MFI 2-3,99 \(ISO\) zu 1\.040€ ex Hamburg BE-VL-2/);
  assert.doesNotMatch(body, /margin \d/);
  assert.doesNotMatch(body, /Übernahme des Verkaufs in das ERP/);
  assert.ok(body.indexOf('VL 2') < body.indexOf('VL 10'));
});

test('VL completion mail shows the escaped SO once next to the customer, only if available', () => {
  const mail = {
    order: { clientName: 'Kunde A', orderIndex: ' 10-03-26-12345 ' },
    positions: [{ article: 'Artikel A' }, { article: 'Artikel B' }],
  };
  const body = formatVlCompletionMailBody(mail);
  assert.match(body, /Kunde A<\/span> · <strong>SO 10-03-26-12345<\/strong>/);
  assert.equal(body.split('10-03-26-12345').length, 2);
  mail.order.orderIndex = '<SO&1>';
  assert.match(formatVlCompletionMailBody(mail), /SO &lt;SO&amp;1&gt;/);
  mail.order.orderIndex = ' ';
  assert.match(formatVlCompletionMailBody(mail), /Kunde A<\/span><\/div>/);
});

test('VL completion mail renders VK, incoterm and EP per position', () => {
  const body = formatVlCompletionMailBody({
    order: {
      createdBy: 'AKI',
      clientName: 'Rotpunkt',
      deliveryType: 'DDP / FCA',
    },
    positions: [
      { price: 1250, costPrice: 1175, amountInKg: 1000, article: 'Position 1' },
      { price: 1210, costPrice: 1175, amountInKg: 2000, article: 'Position 2' },
    ],
    vlItems: [],
  });

  assert.match(body, /<span style="color:#000000;font-weight:700;">AKI<\/span> <span style="color:#ff0000;font-weight:700;">sold<\/span> to <span style="color:#ff0000;font-weight:700;">Rotpunkt<\/span><\/div>/);
  assert.doesNotMatch(body, / at 1\.250€|AP /);
  assert.match(body, /1\.250€ DDP 1\.000 KG Position 1 - EP 1\.175€/);
  assert.match(body, /1\.210€ FCA 2\.000 KG Position 2 - EP 1\.175€/);
  assert.doesNotMatch(body, /margin \d/);
});

test('VL completion mail omits the legacy Frachtfrei suffix from the incoterm', async () => {
  const body = formatVlCompletionMailBody({
    order: {
      createdBy: 'AKI',
      clientName: 'Rotpunkt',
      deliveryType: 'CPT Frachtfrei',
    },
    positions: [
      { price: 1550, costPrice: 1285, amountInKg: 1000, article: 'Position 1' },
      { price: 1550, costPrice: 1285, amountInKg: 2000, article: 'Position 2' },
    ],
    vlItems: [],
  });

  assert.match(body, /1\.550€ CPT 1\.000 KG Position 1 - EP 1\.285€/);
  assert.doesNotMatch(body, /Frachtfrei/);
});

test('VL completion mail uses only the first three characters of an incoterm source text', async () => {
  const body = formatVlCompletionMailBody({
    order: {
      createdBy: 'AKI',
      clientName: 'Rotpunkt',
      deliveryType: 'DDP Delivered Duty Paid',
    },
    positions: [{ price: 1550, costPrice: 1285, amountInKg: 1000, article: 'Position 1' }],
    vlItems: [],
  });

  assert.match(body, /1\.550€ DDP 1\.000 KG Position 1 - EP 1\.285€/);
  assert.doesNotMatch(body, /Delivered Duty Paid/);
});

test('VL completion mail prefers the ERP sales representative over the app creator', () => {
  const body = formatVlCompletionMailBody({
    order: {
      createdBy: 'HZE',
      salesRepresentativeShortCode: 'VVV',
      clientName: 'Rotpunkt',
    },
    positions: [{ article: 'Artikel A', amountInKg: 1000, price: 1200, costPrice: 1000 }],
    vlItems: [],
  });

  assert.match(body, />VVV<\/span> <span style="color:#ff0000;font-weight:700;">sold/);
  assert.doesNotMatch(body, />HZE<\/span> <span style="color:#ff0000;font-weight:700;">sold/);
});

test('ERP sales representative is carried into the status-2 timeline push entry', () => {
  const entries = buildSaleTimelineEntries({
    order: { id: 151, companyId: 3, orderIndex: '3-03-26-01731' },
    positions: [{ article: 'Artikel A', beNumber: 'BE-1', amountInKg: 1000 }],
    database: { name: 'Frupack', shortName: 'FRU' },
    salesRepresentative: 'ETO',
    userEmail: 'eto@example.test',
  });

  assert.equal(entries[0].userShortCode, 'ETO');
  assert.equal(entries[0].userEmail, 'eto@example.test');
  assert.equal(entries[0].payloadJson.erpOrderIndex, '3-03-26-01731');
});

test('status-2 sales can notify the ERP sales representative through the mandant push', async () => {
  const filename = require.resolve('../src/db/push');
  const realRequire = createRequire(filename);
  const companyId = 10;
  const salesEmail = 'sales@example.test';
  const otherEmail = 'colleague@example.test';
  const sent = [];
  const payloads = [];
  const mocks = {
    '../config': {
      ...config,
      localTest: false,
      push: { vapidPublicKey: 'test', vapidPrivateKey: 'test', vapidSubject: 'mailto:test@example.test' },
    },
    './access': {
      async runSQLQuerySqlServer(_database, sql, params) {
        assert.match(sql, /ps_IsActive\] = 1/);
        assert.match(sql, /pms_Enabled\] = 1/);
        assert.deepEqual(params, [companyId]);
        return [
          { endpoint: 'sales-device', userEmail: salesEmail, language: 'en' },
          { endpoint: 'colleague-device', userEmail: otherEmail, language: 'de' },
        ];
      },
    },
    './databases': { async getMandantsForUser() { return [{ firmaId: companyId }]; } },
    './users': { async getUserIdentityByEmail(email) { return { email, mainCompanyId: companyId }; } },
    'web-push': {
      setVapidDetails() {},
      async sendNotification(device, payload) {
        sent.push(device.endpoint);
        payloads.push(JSON.parse(payload));
      },
    },
  };
  const mod = { exports: {} };
  new Function('module', 'require', readFileSync(filename, 'utf8'))(mod,
    name => mocks[name] || realRequire(name));

  const entries = buildSaleTimelineEntries({
    order: { id: 151, companyId, closingDate: '2026-07-14T06:09:00Z' },
    positions: [{ article: 'Artikel A', amountInKg: 1000 }],
    salesRepresentative: 'ETO',
    userEmail: salesEmail,
  });
  const normalPush = await mod.exports.sendPushNotificationsForTimelineEntries(entries);
  assert.equal(normalPush.delivered, 1);
  assert.deepEqual(sent.splice(0), ['colleague-device']);
  assert.equal(payloads.pop().body, 'ETO · 14.07.2026 08:09\n1.000 KG · Artikel A · VK -\nBE -');

  const sales = buildSaleTimelineEntries({
    order: { id: 152, companyId, clientName: 'Kunde A', orderIndex: '10-03-26-12345', closingDate: '2026-12-15T10:21:00Z' },
    timelineCreatedAt: new Date('2026-12-15T09:29:05Z'),
    positions: [
      { article: 'Artikel A', amountInKg: 24750, price: 2150, beNumber: '10-02-26-12345-01' },
      { article: 'Artikel B', amountInKg: 1250.125, price: 1190.5, beNumber: '10-02-26-12345-02' },
    ],
    salesRepresentative: 'ETO',
    userEmail: salesEmail,
  });
  const salePush = await mod.exports.sendPushNotificationsForTimelineEntries(sales, { includeSender: true });
  assert.equal(salePush.delivered, 4);
  assert.deepEqual(sent, ['sales-device', 'colleague-device', 'sales-device', 'colleague-device']);
  const header = 'ETO · 10-03-26-12345 · 15.12.2026 10:29\n';
  assert.deepEqual(payloads.map(p => p.body), [
    header + '24,750 KG · Artikel A · VK 2,150.00 EUR\nBE 10-02-26-12345-01',
    header + '24.750 KG · Artikel A · VK 2.150,00 EUR\nBE 10-02-26-12345-01',
    header + '1,250.125 KG · Artikel B · VK 1,190.50 EUR\nBE 10-02-26-12345-02',
    header + '1.250,125 KG · Artikel B · VK 1.190,50 EUR\nBE 10-02-26-12345-02',
  ]);
  assert.doesNotMatch(JSON.stringify(payloads), /Kunde A/);
});

test('BMS can send an HTML VL completion body through MailService', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 202,
      text: async () => JSON.stringify({ Id: 124, ClientMessageId: 'bms-app:vl-sale:test' }),
    };
  };

  try {
    await sendOrderMail({
      orderMailConfig: { enabled: true, ewsFallback: false, ews: {} },
      mailServiceConfig: {
        enabled: true,
        baseAddress: 'https://db03.example.test:3300/',
        apiKey: 'fhm-test-key',
        timeoutMs: 1000,
      },
      recipient: 'user@example.com',
      subject: VL_COMPLETION_MAIL_SUBJECT,
      body: '<strong>Sale completed</strong>',
      clientMessageId: 'bms-app:vl-sale:test',
      isBodyHtml: true,
    });

    const requestBody = JSON.parse(requests[0].options.body);
    assert.equal(requestBody.IsBodyHtml, true);
    assert.equal(requestBody.Body, '<strong>Sale completed</strong>');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('BMS omits on-behalf fields for VL mail without a distributor', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 202,
      text: async () => JSON.stringify({ Id: 125, ClientMessageId: 'bms-app:vl-sale:no-distributor' }),
    };
  };

  try {
    await sendOrderMail({
      orderMailConfig: { enabled: true, ewsFallback: false, ews: {} },
      mailServiceConfig: {
        enabled: true,
        baseAddress: 'https://db03.example.test:3300/',
        apiKey: 'fhm-test-key',
        timeoutMs: 1000,
      },
      recipient: 'ad-user@filehouse.net',
      fromAddress: 'sender@example.com',
      subject: VL_COMPLETION_MAIL_SUBJECT,
      body: '<strong>Sale completed</strong>',
      clientMessageId: 'bms-app:vl-sale:no-distributor',
      isBodyHtml: true,
    });

    const requestBody = JSON.parse(requests[0].options.body);
    assert.equal(requestBody.FromAddress, 'sender@example.com');
    assert.equal(Object.hasOwn(requestBody, 'OnBehalfOfAddress'), false);
    assert.equal(Object.hasOwn(requestBody, 'OnBehalfOfDisplayName'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('test mandant VL mail recipient list contains only MFR and NSC', async () => {
  assert.deepEqual(await getVlMailRecipients(0), [
    { address: 'm.frank@filehouse.net', source: 'test_mandant_override_mfr' },
    { address: 'n.schroeder@filehouse.net', source: 'test_mandant_override_nsc' },
  ]);
});

test('status-2 VL mail event stays stable when the order is modified later', () => {
  assert.equal(
    eventKeyForOrder({ id: 70, lastModifiedDate: '2026-09-08T13:54:47.000Z' }),
    '70:status2',
  );
  assert.equal(
    eventKeyForOrder({ id: 70, lastModifiedDate: '2026-09-09T12:19:06.000Z' }),
    '70:status2',
  );
});

test('EWS fallback is restricted to transient MailService failures', () => {
  assert.equal(shouldUseEwsFallback(new MailServiceClientError('server error', { statusCode: 503 })), true);
  assert.equal(shouldUseEwsFallback(new MailServiceClientError('rate limited', { statusCode: 429 })), true);
  assert.equal(shouldUseEwsFallback(new MailServiceClientError('bad request', { statusCode: 400 })), false);
  assert.equal(shouldUseEwsFallback(new Error('network failure')), true);
});

test('mail body contains the complete structured order data', () => {
  const body = formatOrderMailBody({
    mandantName: 'MLPlastics',
    mandantShortName: 'PLA',
    finalizedBy: 'N. Schroeder / NS / n.schroeder@filehouse.net',
    finalizedAt: '2026-08-28T10:00:00.000Z',
    order: {
      id: 42,
      createdBy: 'NS',
      createdByEmail: 'n.schroeder@filehouse.net',
      createdAt: '2026-08-28T09:00:00.000Z',
      clientReferenceId: 'K-100',
      customerOrderNumber: 'PO-2026-4711',
      clientName: 'Testkunde',
      clientAddress: 'Musterstra\u00dfe 1, 80331 M\u00fcnchen',
      clientRepresentative: 'Max Mustermann',
      comment: 'Bitte beachten',
      deliveryType: 'DAP',
      packagingType: 'Palette',
      deliveryAddress: 'Werk 2',
      deliveryAddressId: 3,
      deliveryAddressChanged: true,
      specialPaymentCondition: false,
      specialPaymentText: '30 Tage netto',
      hasAttachment: true,
      attachmentFileName: 'auftrag.pdf',
    },
    positions: [{
      lineNo: 1,
      article: 'Artikel A',
      beNumber: 'BE-1',
      warehouse: 'Lager 1',
      amountInKg: 1000,
      price: 120,
      costPrice: 80,
      deliveryDate: '2026-09-01T00:00:00.000Z',
      originalPackagingType: 'Sackware',
      packagingTypeChanged: true,
      reservationInKg: 500,
      reservationDate: '2026-09-10T00:00:00.000Z',
      mfi: '12',
      about: 'Chargenrein',
      wpzId: 77,
      wpzOriginal: true,
      wpzComment: 'Original verwenden',
    }],
  });

  assert.equal(ORDER_MAIL_SUBJECT, 'BMS-App es liegt ein neuer Auftrag vor');
  for (const expected of [
    'Mandant: MLPlastics (PLA)',
    'Kundennummer: K-100',
    'Kunden-Auftragsnummer: PO-2026-4711',
    'Kundenanschrift: Musterstra\u00dfe 1, 80331 M\u00fcnchen',
    'Position 1',
    'BE-Nummer: BE-1',
    'Lieferadress-ID: 3',
    'VK: 120,00 EUR/t',
    'EP: 80,00 EUR/t',
    'Ursprüngliche Verpackungsart: Sackware',
    'Verpackungsart gewechselt: Ja',
    'WPZ-ID: 77',
    'Anhang: auftrag.pdf',
  ]) {
    assert.match(body, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('marks an insolvent customer at the top of the normal order mail', () => {
  const body = formatOrderMailBody({
    mandantName: 'MLPlastics',
    mandantShortName: 'PLA',
    finalizedBy: 'NS',
    finalizedAt: '2026-09-24T10:00:00.000Z',
    insolvent: true,
    order: { id: 42, clientReferenceId: 'K-100', clientName: 'Testkunde' },
    positions: [],
  });

  const warningIndex = body.indexOf('Kunde insolvent!');
  const introIndex = body.indexOf('In der BMS-App wurde ein neuer Auftrag finalisiert.');
  assert.ok(warningIndex >= 0);
  assert.ok(warningIndex < introIndex);
  assert.match(body, /color:#c00000;font-weight:700/);
});

test('unfinalized order reminder contains the current count', () => {
  assert.equal(
    UNFINALIZED_ORDER_REMINDER_SUBJECT,
    'BMS-App: offene Aufträge noch nicht an BMS übertragen',
  );
  assert.match(
    formatUnfinalizedOrderReminderBody({ count: 3 }),
    /Du hast aktuell 3 eigene Aufträge, die noch nicht final an BMS übertragen wurden\./,
  );
  assert.match(
    formatUnfinalizedOrderReminderBody({ count: 1 }),
    /Du hast aktuell 1 eigenen Auftrag, der noch nicht final an BMS übertragen wurde\./,
  );
});
