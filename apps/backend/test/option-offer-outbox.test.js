const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config');

const calls = [];
let existingOffer;
require.cache[require.resolve('../src/db/access')] = { exports: {
  runSQLQueryAccess: async (_database, sql) => {
    assert.match(sql, /SELECT.*[\s\S]*(dbo.tblKunden|dbo.tblBest_Position)/);
    return sql.includes('dbo.tblKunden') ? [{ id: '100', street: 'Werkstraße', country: 'D', paymentId: 8 }] : [{ packaging: 'Sackware' }];
  },
  runSQLQuerySqlServer: async (database, sql, params) => {
    calls.push({ sql, params, transaction: false });
    if (sql.includes('tblSprachenTexte')) return [{ id: 34, de: 'Sackware', en: 'Bags' }];
    if (sql.includes('tblZahltext_Sprachen')) return [{ id: 8, language: 'de', text: '30 Tage netto' }];
    if (sql.includes('AS confirmedValidUntil')) return [{
      confirmedValidUntil: '2027-01-31',
      confirmedValidityText: 'Dieses Angebot ist bis einschließlich 31.01.2027 gültig.',
    }];
    if (sql.includes('tbl_Temp_Ang_Position')) return [
      { articleIndex: 'A', article: 'A & B', quantity: 1000, unit: 'KG', price: 1320, priceBasis: 1000 },
      { articleIndex: 'B', article: 'B', quantity: 2, unit: 'ST', price: 20, priceBasis: 1 },
    ];
    return [];
  },
  withSqlTransaction: async (database, work) => work({
    query: async (sql, params) => {
      calls.push({ sql, params, transaction: true });
      if (sql.includes('COL_LENGTH')) return { rows: [{ ready: 1 }] };
      if (sql.includes('WITH (UPDLOCK')) return { rows: existingOffer ? [existingOffer] : [] };
      if (sql.includes('INSERT INTO [BMSApp].[tbl_Temp_Angebot]')) return { rows: [{ tag_id: 81 }] };
      if (sql.includes('OUTPUT inserted.Id AS id')) return { rows: [{ id: 42 }] };
      return { rows: [{ Id: 42 }] };
    },
  }),
} };

require.cache[require.resolve('../src/db/users')] = { exports: {
  getUserIdentityByShortCode: async (code, companyId) => {
    assert.equal(companyId, 3);
    return code === 'ERI' ? { email: 'eris@example.invalid' } : null;
  },
} };

const { withSqlTransaction } = require('../src/db/access');
const { deliverOffer, claimOffer, queueManualOffer, queueOptionOffers } = require('../src/db/option-offer-outbox');
const offer = {
  messageKey: '42-key', senderCode: 'AD', senderEmail: 'ad@example.invalid', senderName: 'Vertrieb',
  recipientEmail: 'customer@example.invalid', contactName: 'Muster', language: 'de',
  article: 'PPC 7600 OG', validUntil: '2099-12-31', quantityKg: 24750, salePrice: 1320,
  availableQuantityKg: 49500, incotermCode: 'CFR',
};
const fruOffer = { ...offer, companyId: 3, senderCompanyId: 3, erpApi: true };
const bmsDocument = {
  messageKey: offer.messageKey, source: 'bms', number: 'AN-42', subject: 'BMS-Angebot',
  body: 'BMS-Originaltext', isBodyHtml: false, pdfBase64: Buffer.from('%PDF-1.6\nTest-only').toString('base64'),
};
const pdf = Buffer.from('%PDF-1.7\nExact ERP bytes');
const row = { id: 42, tempOfferId: 81, attempt: 1, erpStatus: 2, createdBy: 'AD', offerNumber: 'AN-42', pdf, issueDate: '2026-11-23', sellerId: 'POL', sellerName: 'Musterverkäufer',
  customerAddress: 'Musterweg 1\n20095 Hamburg\nD', offerJson: JSON.stringify(offer), documentJson: JSON.stringify(bmsDocument) };
test.beforeEach(() => {
  calls.length = 0;
  existingOffer = null;
  config.optionOfferMail.customerDeliveryEnabled = false;
  config.optionOfferMail.customerDeliveryMandantIds = [3];
  config.optionOfferMail.replyAddresses = 'angebot@frupack.de|3';
  config.offerApi.environment = 'produktiv';
});

test('manual mail keeps edits through queueing and retries with the confirmed BMS values', async () => {
  config.optionOfferMail.customerDeliveryEnabled = true;
  const input = { ...fruOffer, kind: 'app', mailText: 'Wie besprochen, Angebot {Angebotsnummer}.\n\n{Gültigkeit}' };
  await withSqlTransaction('mock', ({ query }) => queueManualOffer(query, input, 81, offer.senderCode));
  const offerJson = calls.find(call => call.sql.includes('INSERT INTO BMSApp.OptionOfferDocument')).params[1];
  const messages = [];
  for (const attempt of [1, 2]) {
    await deliverOffer({ submitMail: async mail => { messages.push(mail); return { id: 'm', status: 'Pending' }; } },
      { ...row, offerJson, attempt, status: 'sending' });
  }
  assert.equal(messages.length, 2);
  assert.equal(messages[0].body, messages[1].body);
  assert.match(messages[0].body, /Wie besprochen, Angebot AN-42\.<br><br>Dieses Angebot ist bis einschließlich 31\.01\.2027 gültig\./);
  assert.equal(messages[0].body.match(/31\.01\.2027/g).length, 1);
  assert.match(messages[0].body, /Dieses Angebot ist freibleibend/);
  assert.deepEqual(messages[0].to, [{ address: offer.recipientEmail }]);
  assert.equal(messages[0].attachments.length, 3);
});

test('accepted mail keeps its MailService ID and creates no ERP activity yet', async () => {
  await deliverOffer({
    submitMail: async request => {
      assert.equal(request.clientMessageId, 'bms-app:offer-preview:42-key');
      assert.deepEqual(request.to, [{ address: offer.senderEmail }]);
      assert.equal(request.cc, undefined);
      assert.deepEqual(request.attachments[0].content, pdf);
      assert.equal(request.attachments[1].contentType, 'application/xml');
      assert.equal(request.attachments.length, 3);
      assert.match(request.attachments[2].fileName, /^AGB Deutsch /);
      assert.match(request.body, /freibleibendes Angebot AN-42/);
      assert.doesNotMatch(request.body, /BMS-Originaltext/);
      return { id: 'mail-123', status: 'Pending' };
    },
  }, { ...row, status: 'sending' });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].params, ['submitted', 'mail-123', null, 42, 1]);
  assert.equal(calls[1].transaction, false);
});

test('customer dispatch copies the sending AD and directs reply drafts to the sales mailbox', async () => {
  config.optionOfferMail.customerDeliveryEnabled = true;
  const draft = { ...row, createdBy: 'OTHER', status: 'sending', offerJson: JSON.stringify({ ...fruOffer, replyAddress: 'angebot@frupack.de' }) };
  let submitted;
  await deliverOffer({ submitMail: async request => { submitted = request; return { id: 'm', status: 'Pending' }; } }, draft);
  assert.deepEqual(submitted.to, [{ address: offer.recipientEmail }]);
  assert.deepEqual(submitted.cc, [{ address: offer.senderEmail }]);
  assert.match(submitted.attachments[1].content.toString(), /<cbc:EndDate>2027-01-31<\/cbc:EndDate>/);
  assert.match(submitted.body, /Dieses Angebot ist bis einschließlich 31\.01\.2027 gültig\./);
  assert.doesNotMatch(submitted.body, /5 Werktage/);
  assert.equal(submitted.clientMessageId, 'bms-app:customer-offer:42-key');
  const drafts = [...submitted.body.matchAll(/href="(mailto:[^"]+)"/g)].map(m => new URL(m[1].replaceAll('&amp;', '&')));
  assert.equal(drafts.length, 2);
  for (const link of drafts) {
    assert.equal(link.pathname, 'angebot@frupack.de');
    assert.equal(link.searchParams.get('cc'), offer.senderEmail);
    assert.match(link.searchParams.get('subject'), /AN-42/);
  }
});

test('own test-mandant previews stay internal and mark both reply buttons for the test mandant', async () => {
  const messageKey = '6755b541-b7c1-4ad9-89f2-4cfd584491a0';
  const input = { ...offer, messageKey, companyId: 0 };
  await withSqlTransaction('mock', ({ query }) => queueManualOffer(query, input, 81, offer.senderCode));
  const saved = JSON.parse(calls.find(call => call.sql.includes('INSERT INTO BMSApp.OptionOfferDocument')).params[1]);
  assert.equal(saved.replyAddress, null);
  assert.equal(saved.testReplyAddress, 'angebot@frupack.de');
  let submitted;
  await deliverOffer({ submitMail: async request => { submitted = request; return { id: 'm', status: 'Pending' }; } },
    { ...row, status: 'sending', offerJson: JSON.stringify(saved) });
  assert.deepEqual(submitted.to, [{ address: offer.senderEmail }]);
  assert.equal(submitted.cc, undefined);
  assert.equal(submitted.clientMessageId, 'bms-app:offer-preview:' + messageKey);
  const marker = '[BMS-TES:' + messageKey + ']';
  assert.ok(submitted.subject.startsWith(marker));
  const links = [...submitted.body.matchAll(/href="(mailto:[^"]+)"/g)].map(m => new URL(m[1].replaceAll('&amp;', '&')));
  assert.equal(links.length, 2);
  for (const link of links) {
    assert.equal(link.pathname, 'angebot@frupack.de');
    assert.equal(link.searchParams.get('cc'), offer.senderEmail);
    assert.ok(link.searchParams.get('subject').startsWith(marker + ' AN-42'));
  }
  for (const [companyId, createdBy] of [[0, 'OTHER'], [3, offer.senderCode]]) {
    calls.length = 0;
    await withSqlTransaction('mock', ({ query }) => queueManualOffer(query, { ...input, companyId }, 81, createdBy));
    const data = JSON.parse(calls.find(call => call.sql.includes('INSERT INTO BMSApp.OptionOfferDocument')).params[1]);
    assert.equal(data.testReplyAddress, null);
  }
});

test('only FRU and POL employees in their own mandant can queue customer mail using productive MAJA', async () => {
  config.optionOfferMail.customerDeliveryEnabled = true;
  config.optionOfferMail.customerDeliveryMandantIds = [2, 3, 5];
  config.optionOfferMail.replyAddresses = 'angebot@mlplastics.de|2,angebot@frupack.de|3,angebot@mlpolymer.de|5';
  for (const [changes, environment, replyAddress] of [
    [{}, 'produktiv', 'angebot@frupack.de'],
    [{ senderCompanyId: 2 }, 'produktiv', null],
    [{ senderCompanyId: null }, 'produktiv', null],
    [{ companyId: 5, senderCompanyId: 5 }, 'produktiv', 'angebot@mlpolymer.de'],
    [{ companyId: 5, senderCompanyId: 3 }, 'produktiv', null],
    [{ companyId: 3, senderCompanyId: 5 }, 'produktiv', null],
    [{ companyId: 2, senderCompanyId: 2 }, 'produktiv', null],
    [{ companyId: 5, senderCompanyId: 5 }, 'test', null],
    [{ erpApi: false }, 'produktiv', null],
    [{}, 'test', null],
  ]) {
    calls.length = 0;
    config.offerApi.environment = environment;
    await withSqlTransaction('mock', ({ query }) => queueManualOffer(query, { ...fruOffer, ...changes }, 81));
    const stored = JSON.parse(calls.find(call => call.sql.includes('INSERT INTO BMSApp.OptionOfferDocument')).params[1]);
    assert.equal(stored.replyAddress, replyAddress, JSON.stringify({ changes, environment }));
  }
});

test('POL customer dispatch respects the configured mandants and uses the ML Polymer mailbox', async () => {
  config.optionOfferMail.customerDeliveryEnabled = true;
  config.optionOfferMail.replyAddresses = 'angebot@frupack.de|3,angebot@mlpolymer.de|5';
  const polOffer = { ...fruOffer, companyId: 5, senderCompanyId: 5, replyAddress: 'angebot@mlpolymer.de' };
  const draft = { ...row, status: 'sending', offerJson: JSON.stringify(polOffer) };
  const messages = [];
  const client = { submitMail: async request => { messages.push(request); return { id: 'm', status: 'Pending' }; } };
  await deliverOffer(client, draft);
  assert.equal(messages.length, 0);
  assert.equal(calls.at(-1).params[0], 'failed');
  config.optionOfferMail.customerDeliveryMandantIds = [3, 5];
  await deliverOffer(client, draft);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].to, [{ address: offer.recipientEmail }]);
  assert.deepEqual(messages[0].cc, [{ address: offer.senderEmail }]);
  assert.equal(messages[0].body.match(/mailto:angebot@mlpolymer\.de/g)?.length, 2);
  assert.doesNotMatch(messages[0].body, /@frupack\.de/);
});

test('disabling customer delivery prevents submission of previously queued customer mails', async () => {
  const draft = { ...row, status: 'sending', offerJson: JSON.stringify({ ...fruOffer, replyAddress: 'angebot@frupack.de' }) };
  let submissions = 0;
  const client = { submitMail: async () => { submissions++; } };
  await deliverOffer(client, draft);
  await deliverOffer(client, { ...draft, attempt: 2 });
  assert.equal(submissions, 0);
  assert.deepEqual(calls.map(call => call.params[0]), ['failed', 'unknown']);
  assert.ok(calls.every(call => /Kundenversand.*deaktiviert/.test(call.params[2])));
});

test('a queued customer mail cannot be submitted after its mandant is removed from the configured reply addresses', async () => {
  config.optionOfferMail.customerDeliveryEnabled = true;
  config.optionOfferMail.replyAddresses = '';
  const draft = { ...row, status: 'sending', offerJson: JSON.stringify({ ...fruOffer, replyAddress: 'angebot@frupack.de' }) };
  let submissions = 0;
  await deliverOffer({ submitMail: async () => { submissions++; } }, draft);
  assert.equal(submissions, 0);
  assert.equal(calls[0].params[0], 'failed');
  assert.match(calls[0].params[2], /Kundenversand.*deaktiviert/);
});

test('when another user releases a draft, only the original creator receives the mail', async () => {
  const draft = { ...row, sellerId: 'FRU', sellerName: 'Frupack Plastic GmbH', status: 'sending', createdBy: 'eri ', offerJson: JSON.stringify({ ...offer, kind: 'app', companyId: 3 }) };
  await deliverOffer({ submitMail: async request => {
    assert.deepEqual(request.to, [{ address: 'eris@example.invalid' }]);
    assert.equal(request.fromAddress, offer.senderEmail);
    assert.equal(request.attachments.length, 3);
    assert.match(request.attachments[2].fileName, /^AGB Deutsch /);
    return { id: 'mail-123', status: 'Pending' };
  } }, draft);
  assert.equal(calls.at(-1).params[0], 'submitted');

  await deliverOffer({ submitMail: async () => assert.fail('No recipient fallback') }, { ...draft, createdBy: 'XXX' });
  assert.equal(calls.at(-1).params[0], 'failed');
  assert.match(calls.at(-1).params[2], /Angebotsersteller/);
});

test('the worker never submits a customer mail without the linked status-2 offer and a PDF', async () => {
  const client = { submitMail: async () => assert.fail('Must wait for BMS') };
  for (const overrides of [
    { tempOfferId: null }, { erpStatus: 0 }, { erpStatus: 1 }, { erpStatus: 3 },
    { pdf: null }, { pdf: Buffer.from('not a PDF') }, { offerNumber: '' },
  ]) {
    await deliverOffer(client, { ...row, ...overrides, status: 'sending' });
  }
  assert.ok(calls.every(call => call.params[0] === 'failed'));
  assert.equal(calls.length, 7);

  await claimOffer();
  assert.match(calls.at(-1).sql, /h\.tag_status=2[\s\S]*SUBSTRING\(h\.tag_offer_pdf,1,5\)=0x255044462D/);
  assert.doesNotMatch(calls.at(-1).sql, /BmsDocumentJson IS NOT NULL/);
});

test('a manual offer preview includes the ERP PDF, XML and the customer’s AGB PDF', async () => {
  await deliverOffer({ submitMail: async request => {
    assert.equal(request.subject, 'Ihr Angebot AN-42');
    assert.equal(request.attachments.length, 3);
    assert.match(request.attachments[2].fileName, /^AGB English /);
    assert.deepEqual(request.attachments[0].content, pdf);
    assert.match(request.attachments[1].content.toString(), /A &amp; B[\s\S]*<cbc:Quantity unitCode="C62">2\.000<\/cbc:Quantity>[\s\S]*<cbc:PriceAmount currencyID="EUR">20\.0000<\/cbc:PriceAmount>[\s\S]*<cbc:ID>B<\/cbc:ID>/);
    return { id: 'mail-123', status: 'Pending' };
  } }, { ...row, status: 'sending', documentJson: null, offerJson: JSON.stringify({ ...offer, kind: 'app', companyId: 5, customerCountry: 'A' }) });
  assert.deepEqual(calls[0].params, [81, 5]);
  assert.equal(calls[1].params[0], 'submitted');
});

test('submitting an option or a VL position creates a temp offer, one line and one linked mail job together', async () => {
  for (const source of [{ positionId: 17, packagingId: 34 }, { stockPositionKey: 'stock-key', stockOrderPosition: 'BE-2', stockStorageId: 'L1' }]) {
    calls.length = 0;
    await queueOptionOffers({ firmaId: 3 }, [{
      ...offer, ...source, companyId: 3, messageKey: '0e1b73bb-c7fa-4690-a2cc-26509408d076',
      customerId: '100', customerName: 'Test GmbH', contactId: 11, senderCode: 'NSC',
      incotermId: 7, incotermText: 'CFR', articleIndex: 'A', batch: 'CH01',
    }]);
    const inserts = calls.filter(call => call.sql.includes('INSERT INTO'));
    assert.ok(inserts.every(call => call.transaction));
    assert.equal(inserts.length, 4);
    assert.match(inserts[0].sql, /tbl_Temp_Angebot.*\[tag_status\]/);
    const headerColumns = inserts[0].sql.split('OUTPUT')[0].match(/\[tag_\w+\]/g);
    assert.equal(inserts[0].params[headerColumns.indexOf('[tag_duration_workdays]')], 5);
    assert.equal(inserts[0].params[headerColumns.indexOf('[tag_duration_until]')], null);
    assert.equal(inserts[0].params[headerColumns.indexOf('[tag_packaging_id]')], 34);
    assert.equal(inserts[0].params[headerColumns.indexOf('[tag_contact_id]')], 11);
    assert.equal(inserts[0].params[headerColumns.indexOf('[tag_delivery_terms_id]')], 7);
    assert.equal(inserts[0].params[headerColumns.indexOf('[tag_payment_id]')], 8);
    assert.equal(inserts[0].params[headerColumns.indexOf('[tag_net_amount]')], 32670);
    assert.match(inserts[1].sql, /tbl_Temp_Ang_Position/);
    const positionColumns = inserts[1].sql.split('OUTPUT')[0].match(/\[tagp_\w+\]/g);
    assert.equal(inserts[1].params[positionColumns.indexOf('[tagp_source_be_number]')], source.stockOrderPosition ?? null);
    assert.equal(inserts[1].params[positionColumns.indexOf('[tagp_be_number]')], null);
    assert.equal(inserts[1].params[positionColumns.indexOf('[tagp_option_position_id]')], source.positionId ?? null);
    assert.deepEqual(inserts[2].params.slice(0, 5), [3, source.positionId ?? null, source.stockPositionKey ?? null, 81, '100']);
    assert.match(inserts[3].sql, /OptionOfferDocument/);
    assert.equal(JSON.parse(inserts[3].params[1]).customerCountry, 'D');
    assert.equal(JSON.parse(inserts[3].params[1]).replyAddress, null);
  }
});

test('new test previews from options and the VL use the same test reply channel as manual offers', async () => {
  for (const source of [{ positionId: 17, packagingId: 34 }, { stockPositionKey: 'stock-key', stockOrderPosition: 'BE-2' }]) {
    calls.length = 0;
    await queueOptionOffers({ firmaId: 0, shortName: 'TES' }, [{
      ...offer, ...source, companyId: 0, messageKey: '6755b541-b7c1-4ad9-89f2-4cfd584491a0',
      customerId: '100', customerName: 'Test GmbH', contactId: 11,
      incotermId: 7, incotermText: 'CFR', articleIndex: 'A',
    }]);
    const data = JSON.parse(calls.find(call => call.sql.includes('INSERT INTO BMSApp.OptionOfferDocument')).params[1]);
    assert.equal(data.replyAddress, null);
    assert.equal(data.testReplyAddress, 'angebot@frupack.de');
  }
});

test('an option without packaging requires an explicit valid packaging ID before it is queued', async () => {
  const submission = {
    ...offer, companyId: 3, positionId: 17, customerId: '100', customerName: 'Test GmbH',
    contactId: 11, incotermId: 7, incotermText: 'CFR', articleIndex: 'A',
  };
  await assert.rejects(queueOptionOffers({ firmaId: 3 }, [submission]), { status: 422 });
  await assert.rejects(queueOptionOffers({ firmaId: 3 }, [{ ...submission, requestedPackagingId: 999 }]), { status: 422 });
  assert.ok(calls.every(call => !call.transaction));
  await queueOptionOffers({ firmaId: 3 }, [{ ...submission, requestedPackagingId: 34 }]);
  assert.ok(calls.some(call => call.transaction && call.sql.includes('INSERT INTO [BMSApp].[tbl_Temp_Angebot]')));
});

test('a failed preview email cannot create a second ERP offer', async () => {
  existingOffer = { id: 42, status: 'failed', offerStatus: 2, offerNumber: '0-01-26-00042' };
  await assert.rejects(queueOptionOffers({ firmaId: 3 }, [{
    ...offer, companyId: 3, positionId: 17, customerId: '100', customerName: 'Test GmbH',
    contactId: 11, incotermId: 7, incotermText: 'CFR', articleIndex: 'A', packagingId: 34,
  }]), { status: 409 });
  assert.ok(calls.every(call => !call.sql.includes('INSERT INTO')));
});

test('confirmation marks only the outbox for an internal preview', async () => {
  for (const status of ['Sent', 2, '2']) {
    calls.length = 0;
    await deliverOffer({
      submitMail: async () => assert.fail('Already submitted'),
      getMail: async id => {
        assert.equal(id, 'mail-123');
        return { Status: status, SentAt: '2026-11-23T13:40:00Z' };
      },
    }, { ...row, status: 'submitted', mailServiceId: 'mail-123' });
    assert.equal(calls.length, 1);
    assert.match(calls[0].sql, /Status = N'sent'/);
  }
});

test('an ambiguous final failure only tracks the old provider ID', async () => {
  await deliverOffer({ getMail: async () => ({ status: 'Failed' }) },
    { ...row, status: 'submitted', mailServiceId: 'mail-123' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params[0], 'unknown');
  assert.equal(calls[0].params[1], 'mail-123');
});
