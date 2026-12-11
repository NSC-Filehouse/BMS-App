const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { canSubmitBmsOffer, createBmsOfferClient, offerApiConfigured, offerRequest, usesBmsOfferApi } = require('../src/offers/bms-offer-api');
const { processSubmission } = require('../src/offers/erp-submission');
const { offerDate } = require('../src/offers/values');

const request = {
  angelegtVon: 'NSC', externeReferenz: 'BMS-App-0-Angebot-20', kunde: '00123', waehrung: 'EUR',
  positionen: [{ artikel: 'A', menge: 2000, preis: 1380 }],
};
const created = {
  mandant: 'TES', nummer: '0-01-26-00042', kunde: '00123', externeReferenz: request.externeReferenz,
  vorgangId: '4de4f1b3-3518-4ea6-9d0b-a541851728bb', aktivitaetId: 321,
  positionen: [{ posNr: 1, artikel: 'A' }], warnungen: [], ablagepfad: null,
  summen: { waehrung: 'EUR', netto: '2760', rabattprozent: 0, rabatt: 0, nachRabatt: 2760, mwstSatz: 0.19, mwst: 524.4, brutto: 3284.4 },
};
const job = {
  id: 20, mandant: 'TES', state: 'pending', lease: 'lease', createKey: 'key-for-offer',
  documentKey: 'key-for-document', request: JSON.stringify(request), attempt: 1,
};
const settings = {
  enabled: true, baseAddress: 'https://erp.example.invalid', apiKey: 'test-key', environment: 'test',
  mandants: ['TES'], negotiate: true, timeoutSec: 8,
};

function fakeDatabase({ ownsLease = true } = {}) {
  const calls = [];
  async function run(sql, params) {
    calls.push({ sql, params });
    return { rows: ownsLease ? [{ id: job.id }] : [] };
  }
  return { calls, run, transaction: work => work(run) };
}

test('the MAJA request uses catalog values and converts per-unit prices without sending address or internal IDs', () => {
  const result = JSON.parse(JSON.stringify(offerRequest(
    { senderCode: 'NSC', companyId: 0, contactName: 'Kontakt', contactId: 9, language: 'en' },
    { customerId: '00123', deliveryTerms: 'FCA', deliveryTermsId: 7, deliveryAddress: 'Werkstraße 1',
      durationUntil: new Date(offerDate()), deliveryAddressId: 29, packaging: 'Sackware', packagingId: 78, paymentId: 43 },
    [{ articleIndex: 'A', quantity: 2, price: 18.5, priceBasis: 1, unit: 'Stück', deliveryDate: new Date('2026-12-07'), description: 'Charge 5' }],
    20,
  )));
  assert.deepEqual(result, {
    angelegtVon: 'NSC', externeReferenz: request.externeReferenz, kunde: '00123', waehrung: 'EUR',
    zahlungsbedingungId: 43, lieferbedingung: 'FCA', verpackung: 'Sackware', kontaktperson: 'Kontakt',
    gueltigkeit: { bis: offerDate() },
    positionen: [{ artikel: 'A', menge: 2, preis: 18500, einheit: 'Stück', zusatztext: 'Charge 5', lieferdatum: '2026-12-07' }],
  });
  assert.throws(() => offerRequest({}, {}, new Array(100), 20), { status: 422 });
  assert.equal('gueltigkeit' in JSON.parse(JSON.stringify(offerRequest({}, {}, [{}], 20))), false);
  assert.throws(() => offerRequest({}, { durationUntil: '2010-01-01' }, [{}], 20), { status: 400 });
});

test('the client sends DELETE with the rollback key only after verifying the MAJA environment', async () => {
  const calls = [];
  const client = createBmsOfferClient(settings, async (url, options) => {
    calls.push({ url, ...options });
    return { status: options.method === 'GET' ? 404 : 200, environment: 'test',
      contentType: 'application/json', body: Buffer.from('{}') };
  });
  await client.rollback('TES', created.nummer, 'rollback-key');
  assert.deepEqual(calls.map(call => call.method), ['GET', 'DELETE']);
  assert.equal(new URL(calls[0].url).pathname, `/api/v1/mandanten/TES/angebote/${created.nummer}`);
  assert.equal(new URL(calls[1].url).pathname, `/api/v1/mandanten/TES/angebote/${created.nummer}`);
  assert.equal(calls[1].headers['Idempotency-Key'], 'rollback-key');

  const refused = createBmsOfferClient(settings, async (_url, options) => {
    assert.equal(options.method, 'GET');
    return { status: 403, contentType: 'application/problem+json', body: Buffer.from('{}') };
  });
  assert.equal((await refused.rollback('TES', created.nummer, 'rollback-key')).preflight, true);
});

test('the test client uses the non-writing offer check before the first creation', async () => {
  const calls = [];
  const client = createBmsOfferClient(settings, async (url, options) => {
    calls.push({ url, ...options });
    return { status: url.endsWith('/angebote') ? 201 : 200, contentType: 'application/json',
      environment: 'test', body: Buffer.from('{}') };
  });
  await client.create('TES', job.request, job.createKey);
  await client.create('TES', job.request, job.createKey);
  await client.pdf('TES', created.nummer);
  assert.deepEqual(calls.map(c => c.method), ['POST', 'POST', 'POST', 'GET']);
  assert.ok(calls.every(c => c.negotiate && c.headers['X-Api-Key'] === settings.apiKey));
  assert.equal(calls[0].url, `${settings.baseAddress}/api/v1/mandanten/TES/angebote/pruefung`);
  assert.equal(calls[0].body, job.request);
  assert.equal(calls[0].headers['Idempotency-Key'], undefined);
  assert.equal(calls[1].url, `${settings.baseAddress}/api/v1/mandanten/TES/angebote`);
  assert.equal(calls[1].headers['Idempotency-Key'], job.createKey);
  assert.equal(calls[2].body, calls[1].body);
  assert.equal(calls[3].url, `${settings.baseAddress}/api/v1/mandanten/TES/dokumente/angebot/${created.nummer}?modus=vorhanden`);
});

test('the production client sends only the requested operations and checks the response environment', async () => {
  const production = { ...settings, environment: 'produktiv', mandants: ['FRU'], negotiate: false };
  const number = '3-01-26-00325';
  const calls = [];
  let environment = 'produktiv';
  const client = createBmsOfferClient(production, async (url, { method, headers }) => {
    calls.push([method, new URL(url).pathname, headers['Idempotency-Key']]);
    return { status: 200, contentType: 'application/json', environment, body: Buffer.from('{}') };
  });
  await client.create('FRU', job.request, job.createKey);
  await client.pdf('FRU', number);
  assert.deepEqual(calls, [
    ['POST', '/api/v1/mandanten/FRU/angebote', job.createKey],
    ['GET', `/api/v1/mandanten/FRU/dokumente/angebot/${number}`, undefined],
  ]);
  await client.createDocument('FRU', number, job.documentKey);
  await client.rollback('FRU', number, 'rollback-key');
  assert.deepEqual(calls.slice(2), [
    ['POST', `/api/v1/mandanten/FRU/angebote/${number}/dokument`, job.documentKey],
    ['DELETE', `/api/v1/mandanten/FRU/angebote/${number}`, 'rollback-key'],
  ]);
  environment = 'test';
  await assert.rejects(client.create('FRU', job.request, job.createKey), { code: 'OFFER_API_ENVIRONMENT' });
});

test('the worker saves the new ERP offer number before a PDF permissions error blocks only document retrieval', async () => {
  const calls = [];
  const client = createBmsOfferClient(settings, async (url, { method }) => {
    const path = new URL(url).pathname;
    calls.push([method, path]);
    if (method === 'POST' && path.endsWith('/angebote')) {
      return { status: 201, contentType: 'application/json', environment: 'test', body: Buffer.from(JSON.stringify(created)) };
    }
    if (path.endsWith('/angebote/pruefung')) {
      return { status: 200, contentType: 'application/json', environment: 'test', body: Buffer.from('{}') };
    }
    const pdf = path.includes('/dokumente/');
    return {
      status: pdf ? 403 : 404, contentType: 'application/problem+json', environment: 'test',
      body: Buffer.from(JSON.stringify({ code: pdf ? 'AUTH.RECHT_FEHLT' : 'ANGEBOT.NICHT_GEFUNDEN' })),
    };
  });
  const createDb = fakeDatabase();
  await processSubmission(job, client, createDb);
  assert.deepEqual(calls, [
    ['POST', '/api/v1/mandanten/TES/angebote/pruefung'], ['POST', '/api/v1/mandanten/TES/angebote'],
  ]);
  assert.match(createDb.calls[0].sql, /State=N'document'/);
  assert.equal(createDb.calls[1].params[0], created.nummer);

  const documentDb = fakeDatabase();
  await processSubmission({ ...job, state: 'document', response: createDb.calls[0].params[0] }, client, documentDb);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], ['GET', `/api/v1/mandanten/TES/dokumente/angebot/${created.nummer}`]);
  assert.equal(documentDb.calls.length, 1);
  assert.deepEqual(documentDb.calls[0].params.slice(0, 2), ['blocked', 'AUTH.RECHT_FEHLT']);
  assert.doesNotMatch(documentDb.calls[0].sql, /ResponseBody|CreateKey/);
});

test('a different MAJA environment or a mandant outside the rollout cannot trigger offer creation in test', async () => {
  const paths = [];
  const client = createBmsOfferClient(settings, async url => {
    paths.push(new URL(url).pathname);
    return { status: 404, contentType: 'application/json', environment: 'produktiv', body: Buffer.from('{}') };
  });
  await assert.rejects(client.create('TES', job.request, job.createKey), { code: 'OFFER_API_ENVIRONMENT' });
  await assert.rejects(client.create('FRU', job.request, job.createKey), { status: 503 });
  assert.deepEqual(paths, ['/api/v1/mandanten/TES/angebote/pruefung']);
  assert.equal(usesBmsOfferApi('tes', settings), true);
  assert.equal(usesBmsOfferApi('FRU', settings), false);
  assert.equal(usesBmsOfferApi('TES', { ...settings, enabled: false }), false);
});

test('all-mandant mode uses the selected mandant and still requires a valid API configuration', async () => {
  const all = { ...settings, mandants: ['*'] };
  assert.equal(offerApiConfigured(all), true);
  assert.equal(canSubmitBmsOffer('FRU', all), true);
  assert.equal(canSubmitBmsOffer('PLA', all), true);
  assert.equal(canSubmitBmsOffer('*', all), false);
  assert.equal(canSubmitBmsOffer('FRU', { ...all, apiKey: '' }), false);
  assert.equal(offerApiConfigured({ ...settings, mandants: [] }), false);

  const calls = [];
  const client = createBmsOfferClient(all, async (url, { method }) => {
    calls.push({ url, method });
    return {
      status: url.endsWith('/angebote') ? 201 : 200, contentType: 'application/json',
      environment: 'test', body: Buffer.from('{}'),
    };
  });
  await client.create('FRU', job.request, job.createKey);
  await client.create('PLA', job.request, job.createKey);
  assert.deepEqual(calls.filter(call => call.method === 'POST').map(call => new URL(call.url).pathname), [
    '/api/v1/mandanten/FRU/angebote/pruefung', '/api/v1/mandanten/FRU/angebote',
    '/api/v1/mandanten/PLA/angebote/pruefung', '/api/v1/mandanten/PLA/angebote',
  ]);
});

test('a 201 stores the ERP number and sums before the separate PDF stage', async () => {
  const db = fakeDatabase();
  await processSubmission(job, {
    async create(mandant, body, key) {
      assert.deepEqual([mandant, body, key], ['TES', job.request, job.createKey]);
      return { status: 201, data: created };
    },
    pdf: () => assert.fail('PDF must wait until the ERP response is committed'),
  }, db);
  assert.match(db.calls[0].sql, /State=N'document'/);
  assert.deepEqual(JSON.parse(db.calls[0].params[0]), created);
  assert.deepEqual(db.calls[1].params, [created.nummer, 2760, 0, 0, 2760, 19, 524.4, 3284.4, job.id]);
  assert.doesNotMatch(db.calls[1].sql, /tag_status=2/);
  assert.match(db.calls[2].sql, /SET anP_AngebotsNr=/);
  assert.deepEqual(db.calls[2].params, [created.nummer, job.id]);
});

test('a missing PDF is restored for the existing number, then the original bytes mark the offer ready', async () => {
  const db = fakeDatabase();
  const calls = [];
  const body = Buffer.from('%PDF-1.6 original');
  await processSubmission({ ...job, state: 'document', response: JSON.stringify(created) }, {
    create: () => assert.fail('Must never recreate an offer with a known number'),
    async pdf(mandant, number) {
      assert.deepEqual([mandant, number], ['TES', created.nummer]);
      calls.push('PDF');
      return calls.length === 1 ? { status: 404, data: { code: 'DOKUMENT.NICHT_VORHANDEN' } } : {
        status: 200, contentType: 'application/pdf', body,
      };
    },
    async documentStatus() {
      calls.push('status');
      return { status: 200, data: { nummer: created.nummer, abgelegt: false } };
    },
    async createDocument(mandant, number, key) {
      calls.push('restore');
      assert.deepEqual([mandant, number, key], ['TES', created.nummer, job.documentKey]);
      return { status: 200, data: { ...created, ablagepfad: 'example.pdf' } };
    },
  }, db);
  assert.deepEqual(calls, ['PDF', 'status', 'restore', 'PDF']);
  assert.match(db.calls[0].sql, /State=N'done'/);
  assert.match(db.calls[1].sql, /tag_status=2,tag_offer_pdf/);
  assert.deepEqual(db.calls[1].params, [body, job.id]);
});

test('an uncertain result keeps its frozen request while confirmed validation sets the draft to rework', async () => {
  const uncertain = fakeDatabase();
  await processSubmission(job, { async create() { throw new Error('timeout'); } }, uncertain);
  assert.equal(uncertain.calls[0].params[0], 'pending');
  assert.doesNotMatch(uncertain.calls[0].sql, /CreateKey|RequestBody/);

  const invalid = fakeDatabase();
  await processSubmission(job, { async create() {
    return { status: 422, data: { code: 'VALIDIERUNG.FEHLGESCHLAGEN', fehler: [{ feld: 'positionen[0].menge', nachricht: 'Ungültige Menge' }] } };
  } }, invalid);
  assert.match(invalid.calls[0].sql, /State=N'rejected'/);
  assert.match(invalid.calls[1].sql, /tag_status=3/);
  assert.match(invalid.calls[1].params[0], /Ungültige Menge/);
  assert.match(invalid.calls[2].sql, /OptionOfferMailOutbox SET Status=N'failed'/);
});

test('a confirmed TEST offer stores a locally generated sample and does not request an ERP PDF', async () => {
  const db = fakeDatabase();
  const line = { article: 'HDPE BB58-030', quantity: 2000, unit: 'KG', price: 1380, priceBasis: 1000 };
  const header = { id: job.id, status: 6, bmsOfferNumber: created.nummer, customerName: 'Testkunde', currency: 'EUR' };
  const update = db.run;
  db.run = async (sql, params) => {
    if (sql.includes('h.tag_company_id=?')) {
      assert.deepEqual(params, [job.id, 0]);
      return { rows: [{ ...header }] };
    }
    if (sql.includes('ORDER BY tagp_line_no')) return { rows: Array.from({ length: 10 }, () => line) };
    return update(sql, params);
  };
  const pdf = () => assert.fail('TEST must not call the BMS PDF endpoint');
  const confirmedJob = { ...job, companyId: 0, state: 'document', response: JSON.stringify(created) };
  await processSubmission(confirmedJob, { pdf }, db);
  assert.match(db.calls[0].sql, /State=N'done'/);
  assert.match(db.calls[1].sql, /tag_status=2,tag_offer_pdf/);
  const [buffer, id] = db.calls[1].params;
  const document = await PDFDocument.load(buffer);
  assert.equal(id, job.id);
  assert.equal(document.getTitle(), `MUSTER - TESTANGEBOT ${created.nummer}`);
  assert.equal(document.getPageCount(), 2);

  db.calls.length = 0;
  header.bmsOfferNumber = '0-01-26-12345';
  await processSubmission(confirmedJob, { pdf }, db);
  assert.equal(db.calls.length, 1);
  assert.deepEqual(db.calls[0].params.slice(0, 2), ['blocked', 'Die bestätigte BMS-Nummer passt nicht zum Testangebot.']);
});

test('a worker that has lost its lease cannot change the offer or trigger mail', async () => {
  const db = fakeDatabase({ ownsLease: false });
  await processSubmission(job, { create: async () => ({ status: 201, data: created }) }, db);
  assert.equal(db.calls.length, 1);
  assert.match(db.calls[0].sql, /LeaseId=\?/);
});
