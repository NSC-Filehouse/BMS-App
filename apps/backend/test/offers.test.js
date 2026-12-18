const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createRequire } = require('node:module');
const express = require('express');
const { normalize, totals } = require('../src/offers/values');
const { headerFields, positionFields } = require('../src/offers/storage');
const { offerDurationOptions, normalizeOfferDuration, resolveOfferDuration } = require('../src/offers/duration');
const { synchronizeReservations } = require('../src/offers/reservations');
const crypto = require('node:crypto');
const {
  compact,
  catalogWhere,
  groupArticles,
} = require('../src/offers/catalog');
const { resolveProductGroup } = require('../src/product-grouping');

function enableFruOfferApi(t) {
  const config = require('../src/config');
  const original = config.offerApi;
  config.offerApi = { ...original, enabled: true, mandants: ['FRU'], baseAddress: 'https://erp.example.invalid',
    apiKey: 'test-key', environment: 'test' };
  t.after(() => { config.offerApi = original; });
}

test('duration defaults follow the selling company and TES accepts selections independently of MAJA', t => {
  enableFruOfferApi(t);
  const issue = '2026-12-09';
  const requested = { durationWorkdays: 14, durationUntil: null };
  for (const id of [3, 10, 11, 12, 19, 4, 5, 7, 9]) {
    const legacyMandant = { firmaId: id, shortName: 'OTHER' };
    assert.deepEqual(resolveOfferDuration(legacyMandant, issue, requested), {
      durationWorkdays: [3, 10, 11, 12, 19].includes(id) ? 5 : 10, durationUntil: null,
    });
    assert.equal(offerDurationOptions(legacyMandant), null);
  }
  const fru = { firmaId: 3, shortName: 'FRU' };
  const tes = { firmaId: 0, shortName: 'TES' };
  const testOptions = offerDurationOptions(tes);
  assert.deepEqual(testOptions.workdays, [1, 3, 5, 10, 14, 30]);
  assert.deepEqual(resolveOfferDuration(tes, issue, requested), requested);
  assert.deepEqual(resolveOfferDuration(tes, issue, { durationUntil: testOptions.max }),
    { durationUntil: testOptions.max, durationWorkdays: null });
  assert.deepEqual(offerDurationOptions(fru).workdays, [1, 3, 5, 10, 14, 30]);
  assert.deepEqual(resolveOfferDuration(fru, issue, requested), requested);
  const plastics = { firmaId: 2, shortName: 'PLA' };
  assert.deepEqual(resolveOfferDuration(plastics, issue), { durationWorkdays: null, durationUntil: '2027-01-08' });
  assert.equal(resolveOfferDuration(plastics, '2028-01-30').durationUntil, '2028-02-29');
  const legacy = { durationUntil: null, durationWorkdays: null };
  assert.deepEqual(resolveOfferDuration(fru, issue, {}, legacy), legacy);
  assert.deepEqual(resolveOfferDuration({ firmaId: 0 }, issue), legacy);
  const previous = { durationUntil: new Date('2027-01-01'), durationWorkdays: null };
  assert.deepEqual(resolveOfferDuration(plastics, issue, requested, previous), { ...previous, durationUntil: '2027-01-01' });
});

test('offer duration accepts exactly one supported working-day count or calendar date', () => {
  for (const n of [1, 3, 5, 10, 14, 30]) {
    assert.deepEqual(normalizeOfferDuration({ durationWorkdays: n }), { durationWorkdays: n, durationUntil: null });
  }
  assert.deepEqual(normalizeOfferDuration({ durationUntil: '2028-02-29' }, '2026-03-01'),
    { durationWorkdays: null, durationUntil: '2028-02-29' });
  for (const input of [{}, { durationWorkdays: 2 }, { durationUntil: '2026-02-29' },
    { durationUntil: '2028-02-28' }, { durationUntil: '2030-03-01' },
    { durationUntil: '0000-01-01' }, { durationUntil: '2027-01-01', durationWorkdays: 5 }]) {
    assert.throws(() => normalizeOfferDuration(input, '2028-02-29'), { status: 400 });
  }
  assert.equal(normalizeOfferDuration({ durationUntil: '2030-02-28' }, '2028-02-29').durationUntil, '2030-02-28');
});

test('offer code search includes supplier and former names and grouping uses the VL article identity', () => {
  assert.equal(compact('ML 1803'), 'ml1803');
  assert.equal(compact('ML-1803'), 'ml1803');
  const where = catalogWhere({ q: 'ML1803' });
  assert.deepEqual(where.params, ['%ml1803%']);
  assert.match(where.sql, /agA_Artikelname_Lieferant/);
  assert.match(where.sql, /agA_AlteBezeichnung/);
  assert.doesNotMatch(where.sql, /ag_Gruppenname/);
  const article = {
    articleIndex: '01298',
    article: 'PE ML1803 Absorber',
    masterArticleName: 'PE ML1803 Absorber',
  };
  const group = groupArticles([article])[0];
  assert.equal(group.key, resolveProductGroup(article).key);
  assert.equal(group.name, 'PE ML1803 Absorber');
});

const input = () => ({
  customerId: '100',
  contactId: 71,
  packagingId: 1,
  deliveryTermsId: 1,
  deliveryAddress: 'Werkstraße 1, 12345 Musterstadt',
  clientRequestId: crypto.randomUUID(),
  positions: [
    {
      articleIndex: 'A',
      article: 'Artikel Ä',
      quantity: 11000,
      unit: 'KG',
      price: 2650,
      priceBasis: 1000,
    },
    {
      articleIndex: 'A',
      article: 'Artikel Ä',
      quantity: 5500,
      unit: 'KG',
      price: 2990,
      priceBasis: 1000,
    },
  ],
});
test('offer price basis, repeated article lines and decimal cent rounding follow BMS quantities', () => {
  const n = normalize(input());
  assert.equal(n.positions.length, 2);
  assert.equal(n.positions[0].total, 29150);
  assert.equal(n.positions[1].total, 16445);
  assert.equal(totals(n.positions, 0, 0).netAmount, 45595);
  assert.equal(totals(n.positions, 0, 0).totalAmount, 45595);
  assert.deepEqual(
    totals([{ quantity: 1, price: 1.005, priceBasis: 1 }], 0, 0),
    {
      lineTotals: [1.01],
      netAmount: 1.01,
      discountAmount: 0,
      subtotal: 1.01,
      vatAmount: 0,
      totalAmount: 1.01,
    },
  );
  assert.equal(totals(n.positions, 100, 0).totalAmount, 0);
});
test('invalid units, dates, quantities, prices, discount and reservation amounts cannot enter SQL', () => {
  for (const change of [
    { deliveryAddressId: -1 },
    { positions: [] },
    { customerId: '' },
  ])
    assert.throws(() => normalize({ ...input(), ...change }), { status: 400 });
  for (const change of [
    { deliveryDate: '2026-02-30' },
    { quantity: 0 },
    { price: -1 },
    { priceBasis: 0 },
    { quantity: '1e6' },
    { quantity: 1.0001 },
    { reserve: true, unit: 'STK' },
    {
      reserve: true,
      reserveQuantity: 99999,
      reserveUntil: '2026-11-11',
      beNumber: 'X',
      warehouseId: 'L',
    },
  ]) {
    const body = input();
    body.positions = [{ ...body.positions[0], ...change }];
    assert.throws(() => normalize(body), { status: 400 });
  }
});

function loadWithMocks(filename, mocks) {
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  vm.runInNewContext(
    fs.readFileSync(filename, 'utf8'),
    {
      require: (name) => mocks[name] || localRequire(name),
      module,
      exports: module.exports,
      Buffer,
      console,
      Intl,
      Date,
      URLSearchParams,
    },
    { filename },
  );
  return module.exports;
}

test('the shared MAJA queue freezes the selected Incoterm in the customer master language', async () => {
  const { queueErpSubmission } = loadWithMocks(path.resolve(__dirname, '../src/offers/erp-submission.js'), {
    '../config': { sql: {}, catalogs: require('../src/db/catalogs').createCatalogs({}), offerApi: { baseAddress: 'https://erp.example.invalid', environment: 'produktiv' } },
    './bms-offer-api': { ...require('../src/offers/bms-offer-api'), assertBmsOfferAvailable: () => {} },
  });
  const database = { shortName: 'FRU', databaseName: 'BMS.FRU' };
  const offer = { erpApi: true, companyId: 3, senderCode: 'NSC', language: 'de' };
  const header = { customerId: '01234', deliveryTerms: 'CFR / Kosten Und Fracht', deliveryTermsId: 20, durationWorkdays: 5 };
  const positions = [{ articleIndex: '04574', quantity: 24750, price: 1200, priceBasis: 1000 }];
  let terms = [
    { language: 'en', text: 'CFR / Cost And Freight' },
    { language: 'en', text: 'CFR / Cost And Freight' },
    { language: 'en', text: 'FCA / Free Carrier' },
  ];
  const writes = [];
  const query = async (sql, params = []) => {
    if (sql.includes("OBJECT_ID(N'BMSApp.OfferErpSubmission'")) return { rows: [{ ready: 1 }] };
    if (sql.includes('tblLieferbedingungen')) {
      assert.match(sql, /\[BMS.FRU\]\.dbo\.tblKunden[\s\S]+kd_SprachID/);
      assert.deepEqual(Array.from(params), [header.customerId]);
      return { rows: terms };
    }
    if (sql.startsWith('SELECT State AS state')) return { rows: [] };
    assert.match(sql, /^INSERT INTO \[BMSApp\]\.\[OfferErpSubmission\]/);
    writes.push(JSON.parse(params[5]));
    return { rows: [] };
  };
  await queueErpSubmission(query, database, 1037, offer, header, positions);
  assert.equal(writes[0].lieferbedingung, 'CFR / Cost And Freight');
  assert.deepEqual(writes[0].gueltigkeit, { werktage: 5 });
  assert.equal(header.deliveryTerms, 'CFR / Kosten Und Fracht');
  assert.equal(header.deliveryTermsId, 20);

  terms = [{ language: 'de', text: 'CFR / Kosten Und Fracht' }, { language: 'de', text: 'CFR / Weitere Variante' }];
  await queueErpSubmission(query, database, 1034, offer, header, positions);
  assert.equal(writes[1].lieferbedingung, 'CFR / Kosten Und Fracht');

  terms = [{ language: 'en', text: 'CFR / Cost And Freight' }, { language: 'en', text: 'CFR / Another variant' }];
  await assert.rejects(queueErpSubmission(query, database, 1037, offer, header, positions), error =>
    error.status === 422 && error.details?.code === 'OFFER_API_DELIVERY_TERMS_UNAVAILABLE');
  assert.equal(writes.length, 2);
});

function rollbackFixture() {
  const identity = { shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder', active: true };
  const db = { shortName: 'FRU', firmaId: 3 };
  const request = { userIdentity: identity, database: db };
  const target = { mandant: 'FRU', baseAddress: 'https://erp.example.invalid', environment: 'produktiv', number: '3-01-26-00004' };
  const state = {
    operation: null, submission: { ...target, state: 'done' },
    offer: { id: 20, status: 2, bmsOfferNumber: target.number, createdBy: 'NSC', positions: [] },
    mailState: 'pending', events: [],
    response: { status: 200, data: { nummer: target.number, mandant: 'FRU' } },
  };
  async function query(sql, params = []) {
    assert.equal((sql.match(/\?/g) || []).length, params.length, sql);
    if (sql.includes("OBJECT_ID(N'BMSApp.OfferErpRollback'")) return { rows: [{ ready: 1 }] };
    if (sql.startsWith('SELECT TempOfferId AS id,CompanyId')) {
      assert.deepEqual(Array.from(params), [20]);
      return { rows: state.operation ? [{ ...state.operation, lease: state.operation.lease?.toUpperCase() ?? null,
        busy: Boolean(state.operation.lease) }] : [] };
    }
    if (sql.startsWith('SELECT State AS state,Mandant')) return { rows: state.submission ? [{ ...state.submission }] : [] };
    if (sql.startsWith('INSERT INTO [BMSApp].[OfferErpRollback]')) {
      const [id, companyId, actor, mandant, baseAddress, environment, number, operationKey, originalStatus, originalSubmissionState, lease] = params;
      state.operation = { id, companyId, actor, mandant, baseAddress, environment, number, operationKey,
        originalStatus, originalSubmissionState, lease, state: 'pending', uncertain: true };
    } else if (sql.includes("SET State=N'rollback',LeaseId=NULL")) state.submission.state = 'rollback';
    else if (sql.includes('SET tag_status=6,tag_modified_at=')) state.offer.status = 6;
    else if (sql.includes('SET LeaseId=?,LeaseUntil=')) {
      state.operation.lease = params[0];
      if (state.operation.state === 'pending') state.operation.uncertain = true;
    } else if (sql.includes('SET OriginalOfferStatus=')) {
      const [originalStatus, originalSubmissionState, lease] = params;
      Object.assign(state.operation, { originalStatus, originalSubmissionState, lease, state: 'pending', uncertain: true });
    } else if (sql.includes('SET State=?,LastError=?,Uncertain=?')) {
      const [result, error, uncertain, , lease] = params;
      assert.equal(state.operation.lease, lease);
      Object.assign(state.operation, { state: result, error, uncertain, lease: null });
      return { rows: [{ id: 20 }] };
    } else if (sql.includes("SET State=? WHERE TempOfferId=? AND State=N'rollback'")) state.submission.state = params[0];
    else if (sql.includes('SET tag_status=?,tag_modified_at=')) state.offer.status = params[0];
    else if (sql.includes("SET State=N'erp_deleted',ResponseBody=?")) {
      assert.equal(state.operation.lease, params[2]);
      Object.assign(state.operation, { state: 'erp_deleted', receipt: JSON.parse(params[0]), uncertain: false });
      return { rows: [{ id: 20 }] };
    } else if (sql.startsWith('DELETE FROM [BMSApp].[tbl_Temp_Ang_Position]')) state.events.push('delete positions');
    else if (sql.startsWith('DELETE FROM [BMSApp].[tbl_Temp_Angebot]')) {
      state.events.push('delete offer');
      state.offer = null;
      state.submission = null;
    } else if (sql.includes("SET State=N'done',LeaseId=NULL")) Object.assign(state.operation, { state: 'done', lease: null, error: null });
    else assert.fail(`Unexpected SQL: ${sql}`);
    return { rows: [] };
  }
  const { rollbackOffer, offerRollbackControl } = loadWithMocks(path.resolve(__dirname, '../src/offers/erp-rollback.js'), {
    '../config': { sql: {}, offerApi: { baseAddress: target.baseAddress, environment: target.environment } },
    '../logger': { error() {} },
    '../db/access': { withSqlTransaction: async (_database, work) => work({ query }) },
    '../db/option-offer-outbox': {
      offerMailSchemaReady: async () => true,
      assertOfferMailIdle: async () => {
        if (state.mailState === 'sending') throw Object.assign(new Error('Mail already sending'), { status: 409 });
      },
      discardOfferMailAfterRollback: async () => {
        assert.equal(state.operation.state, 'erp_deleted');
        if (state.failCleanup) throw new Error('Temporary cleanup failure');
        state.mailState = null;
        state.events.push('delete outbox');
      },
    },
    './storage': { ...require('../src/offers/storage'), read: async (_query, id, companyId, actor) =>
      id === state.offer?.id && companyId === db.firmaId && state.offer.createdBy === actor ? { ...state.offer } : null },
    './order-conversion': { assertOfferPositionsEditable: async () => {} },
    './reservations': { synchronizeReservations: async () => state.events.push('release reservations') },
    './bms-offer-api': {
      canSubmitBmsOffer: mandant => mandant === 'FRU',
      createBmsOfferClient: () => ({ rollback: async (mandant, number, key) => {
        assert.equal(state.offer.status, 6);
        assert.equal(state.submission.state, 'rollback');
        assert.equal(state.operation.state, 'pending');
        assert.equal(state.mailState, 'pending');
        state.events.push([mandant, number, key]);
        if (state.response instanceof Error) throw state.response;
        return state.response;
      } }),
    },
  });
  return { state, request, query, control: offerRollbackControl, rollback: (req = request) => rollbackOffer(req, 20, () => {}) };
}

test('only AKI and NSC can roll back their own API offers after an active mail send is finished', async () => {
  const { state, request, rollback, query, control } = rollbackFixture();
  const aki = { ...request, userIdentity: { shortCode: 'AKI', personNumber: 1, userId: 'kimaz', active: true } };
  const mfr = { ...request, userIdentity: { shortCode: 'MFR', personNumber: 130, userId: 'm.frank', active: true } };
  await assert.rejects(rollback(aki), { status: 404 });
  await assert.rejects(rollback(mfr), { status: 403 });
  const offer = { ...state.offer, generated: true, erpSubmission: { state: 'done' } };
  assert.equal((await control(query, request, offer)).canDelete, true);
  assert.equal(await control(query, aki, offer), null);
  state.mailState = 'sending';
  await assert.rejects(rollback(), { status: 409 });
  assert.equal(state.operation, null);
  assert.equal(state.offer.status, 2);
  assert.deepEqual(state.events, []);
});

test('ERP refusal preserves the offer and resumes PDF/mail, but an uncertain result keeps both paused', async () => {
  const { state, rollback } = rollbackFixture();
  state.response = { status: 409, data: { code: 'AKTIVITAET.GEAENDERT', hindernisse: [{ nachricht: 'Aktivität gelesen' }] } };
  await assert.rejects(rollback(), { status: 409, message: 'AKTIVITAET.GEAENDERT · Aktivität gelesen' });
  assert.equal(state.operation.state, 'refused');
  assert.equal(state.offer.status, 2);
  assert.equal(state.submission.state, 'done');
  state.response = new Error('MAJA timeout');
  await assert.rejects(rollback(), { status: 502 });
  assert.equal(state.offer.status, 6);
  assert.equal(state.submission.state, 'rollback');
  assert.equal(state.operation.lease, null);
  state.response = { status: 404, data: { code: 'ANGEBOT.NICHT_GEFUNDEN' } };
  await assert.rejects(rollback(), { status: 502 });
  assert.equal(state.offer.status, 6);
  state.response = { status: 200, data: { nummer: '3-01-26-00004' } };
  await rollback();
  assert.equal(new Set(state.events.filter(Array.isArray).map(([, , key]) => key)).size, 1);
  assert.equal(state.operation.state, 'done');
});

test('confirmed ERP rollback resumes local cleanup with an uppercase SQL lease and no second DELETE', async () => {
  const { state, rollback } = rollbackFixture();
  state.failCleanup = true;
  await assert.rejects(rollback(), { status: 503 });
  assert.equal(state.operation.state, 'erp_deleted');
  assert.equal(state.offer.status, 6);
  assert.equal(state.mailState, 'pending');
  state.failCleanup = false;
  await rollback();
  await rollback();
  const [erpCall, ...local] = state.events;
  assert.deepEqual(erpCall.slice(0, 2), ['FRU', '3-01-26-00004']);
  assert.deepEqual(local, ['delete outbox', 'release reservations', 'delete positions', 'delete offer']);
  assert.equal(state.operation.state, 'done');
  assert.equal(state.offer, null);
});

async function fixture(t) {
  const state = { headers: [], positions: [], calls: [], transactionCount: 0, schemaReady: false, stock: [],
    drafts: [], mail: [], erpStates: new Map(), erpJobs: new Map(), erpCalls: [], recipientEmail: 'kunde@example.invalid' };
  let nextId = 1;
  function project(row, fields) {
    return Object.fromEntries(
      Object.entries(fields).map(([key, col]) => [key, row[col]]),
    );
  }
  const query = async (sql, params = []) => {
    assert.equal((sql.match(/\?/g) || []).length, params.length, sql);
    state.calls.push({ sql, params });
    if (sql.includes("OBJECT_ID(N'BMSApp.OfferErpSubmission'")) return { rows: [{ ready: Number(state.schemaReady) }] };
    if (sql.startsWith('SELECT TempOfferId AS id, State AS erpState')) {
      return { rows: params.filter(id => state.erpStates.has(id)).map(id => ({ id, erpState: state.erpStates.get(id) })) };
    }
    if (sql.includes("UPDATE s SET State=N'document', LeaseId=?")) {
      const [lease, id, companyId, mandant, baseAddress, environment, owner] = params;
      const job = state.erpJobs.get(id);
      const offer = state.headers.find(row => row.tag_id === id && row.tag_company_id === companyId
        && row.tag_status === 6 && (owner === undefined || row.tag_created_by === owner));
      if (!offer || !job || offer.BMS_Angebotsnummer !== JSON.parse(job.response).nummer || job.lease
        || job.mandant !== mandant || job.baseAddress !== baseAddress || job.environment !== environment
        || !['blocked', 'document'].includes(job.state)) return { rows: [] };
      Object.assign(job, { lease, state: 'document', attempt: 1 });
      return { rows: [{ ...job, id }] };
    }
    if (sql.includes("SET State=N'done',ResponseBody=?")) {
      const [response, id, lease] = params;
      const job = state.erpJobs.get(id);
      assert.equal(job.lease, lease);
      Object.assign(job, { state: 'done', response, lease: null });
      return { rows: [{ id }] };
    }
    if (sql.includes('SET State=?,LastError=?,RetryAt=')) {
      const [status, error, , id, lease] = params;
      const job = state.erpJobs.get(id);
      assert.equal(job.lease, lease);
      Object.assign(job, { state: status, error, lease: null });
      return { rows: [] };
    }
    if (sql.includes('SET tag_status=2,tag_offer_pdf=?')) {
      const [pdf, id] = params;
      Object.assign(state.headers.find(row => row.tag_id === id), { tag_status: 2, pdf });
      return { rows: [{ id }] };
    }
    if (sql.includes('COL_LENGTH')) return { rows: [{ ready: Number(sql.includes('tag_offer_pdf') || state.schemaReady) }] };
    if (sql.includes('OUTPUT inserted.Id AS id') && sql.includes('OptionOfferMailOutbox')) {
      const row = { id: state.mail.length + 1, tempOfferId: params[3], status: 'pending' };
      state.mail.push(row);
      return { rows: [row] };
    }
    if (sql.includes('SELECT 1 AS generated')) {
      return { rows: state.mail.filter(row => row.tempOfferId === params[0] && row.generated) };
    }
    if (sql.includes('SELECT State AS state, LastError AS error, ResponseBody AS response')) {
      const job = state.erpJobs.get(params[0]);
      return { rows: job ? [job] : [] };
    }
    if (sql.includes('WHERE TempOfferId=?')) return { rows: state.mail.filter(row => row.tempOfferId === params[0]) };
    if (sql.startsWith('DELETE FROM BMSApp.OptionOfferDocument WHERE OptionOfferMailId=?')) {
      return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM BMSApp.OptionOfferMailOutbox WHERE Id=?')) {
      state.mail = state.mail.filter(row => row.id !== params[0]);
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO BMSApp.OptionOfferDocument')) {
      state.drafts.push(JSON.parse(params[1]));
      return { rows: [] };
    }
    if (sql.includes('AS pdfReady')) {
      const offer = state.headers.find(row => row.tag_id === params[0] && row.tag_company_id === params[1]);
      const mail = state.mail.find(row => row.tempOfferId === params[0]);
      return { rows: [{ pdfReady: [2, 4, 5].includes(offer?.tag_status) && offer.pdf ? 1 : 0,
        mailStatus: mail?.status, generated: Number(Boolean(mail?.generated)),
        noMailSubmission: Number(!mail?.mailServiceId && !mail?.sentAt) }] };
    }
    if (sql.includes('h.tag_offer_pdf AS pdf')) {
      return { rows: state.headers.filter(row => row.tag_id === params[0] && row.tag_company_id === params[1]
        && (params.length < 3 || row.tag_created_by === params[2]) && [2, 4, 5].includes(row.tag_status) && row.pdf)
        .map(row => ({ number: 'AN-42', pdf: Buffer.from(row.pdf) })) };
    }
    if (sql.includes('tagp_order_position_id IS NOT NULL')) {
      return { rows: state.positions.filter((p) => p.tagp_offer_id === params[0] && p.tagp_order_position_id)
        .map((p) => ({ id: p.tagp_id })) };
    }
    if (sql.includes('SELECT DISTINCT o.ta_id AS id')) return { rows: [] };
    if (/INSERT INTO/.test(sql)) {
      const columns = sql
        .slice(sql.indexOf('(') + 1, sql.indexOf(')'))
        .replace(/[\[\]]/g, '')
        .split(',');
      const row = Object.fromEntries(
        columns.map((c, i) => [c.trim(), params[i]]),
      );
      if (sql.includes('tbl_Temp_Angebot')) {
        row.tag_id = nextId++;
        row.tag_status = 0;
        row.version = '0x0000000000000001';
        state.headers.push(row);
        return { rows: [row] };
      }
      row.tagp_id = state.positions.length + 1;
      state.positions.push(row);
      return { rows: [row] };
    }
    if (
      sql.startsWith('SELECT') &&
      sql.includes('FROM [BMSApp].[tbl_Temp_Ang_Position]')
    ) {
      return {
        rows: state.positions
          .filter((p) => p.tagp_offer_id === params[0])
          .map((p) => ({ ...project(p, positionFields), id: p.tagp_id })),
      };
    }
    if (sql.includes('SELECT COUNT(*)'))
      return {
        rows: [
          {
            total: state.headers.filter(
              (h) =>
                h.tag_company_id === params[0] &&
                (!sql.includes('h.tag_created_by=?') || h.tag_created_by === params[1]),
            ).length,
          },
        ],
      };
    if (sql.includes('SELECT tag_id AS id'))
      return {
        rows: state.headers
          .filter(
            (h) =>
              h.tag_company_id === params[0] &&
              h.tag_created_by === params[1] &&
              h.tag_client_request_id === params[2],
          )
          .map((h) => ({ id: h.tag_id })),
      };
    if (
      sql.startsWith('SELECT') &&
      sql.includes('FROM [BMSApp].[tbl_Temp_Angebot]')
    ) {
      const list = sql.includes('OFFSET');
      const ownerRequired = sql.includes('AND h.tag_created_by=?');
      const headers = state.headers.filter((h) =>
        list
          ? h.tag_company_id === params[0] && (!ownerRequired || h.tag_created_by === params[1])
          : h.tag_id === params[0] &&
            h.tag_company_id === params[1] &&
            (!ownerRequired || h.tag_created_by === params[2]),
      );
      return {
        rows: headers.map((h) => ({
          ...project(h, headerFields),
          id: h.tag_id,
          status: h.tag_status,
          bmsOfferNumber: h.BMS_Angebotsnummer ?? h.tag_bms_offer_number ?? null,
          version: h.version,
          createdBy: h.tag_created_by,
        })),
      };
    }
    if (sql.includes('SET tag_status=5')) {
      const h = state.headers.find((h) => h.tag_id === params[1] && h.tag_company_id === params[2]);
      h.tag_status = 5;
      h.version = '0x0000000000000003';
      return { rows: [{ status: h.tag_status, version: h.version }] };
    }
    if (sql.startsWith('UPDATE')) {
      const h = state.headers.find((h) => h.tag_id === params.at(-1));
      if (sql.includes('tag_status=1')) h.tag_status = 1;
      else {
        Object.values(headerFields).forEach((col, i) => (h[col] = params[i]));
        h.tag_status = 0;
      }
      h.version = '0x0000000000000002';
      return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM [BMSApp].[tbl_Temp_Ang_Position]')) {
      state.positions = state.positions.filter(
        (p) => p.tagp_offer_id !== params[0],
      );
      return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM [BMSApp].[tbl_Temp_Angebot]')) {
      state.headers = state.headers.filter((p) => p.tag_id !== params[0]);
      state.erpJobs.delete(params[0]);
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  };
  const foreignStock = {
    ...require('../src/db/foreign-stock-purchase'),
    loadForeignStock: async (_req, source) => ({ source, supplier: { id: 'DK1111' }, availableAmount: 25000 }),
  };
  const conversion = loadWithMocks(path.resolve(__dirname, '../src/offers/order-conversion.js'), {
    '../db/foreign-stock-purchase': foreignStock,
    '../db/access': { runSQLQueryAccess: async (_database, sql, params) =>
      sql.includes('FROM OPENJSON(?)') ? (state.resolveSuppliers?.(JSON.parse(params[0])) || []) : state.stock },
    '../db/temp-order-planning': {
      ...require('../src/db/temp-order-planning'),
      loadTempOrderPlanning: async () => new Map(),
    },
  });
  const mail = loadWithMocks(path.resolve(__dirname, '../src/offers/erp-mail.js'), {
    '../options/customer-offers': {
      loadOfferContacts: async (_database, [customerId]) => [{
        customerId, id: 71, name: 'Testkontakt', email: state.recipientEmail, language: 'de',
          department: 'Einkauf',
      }],
    },
  });
  const outbox = loadWithMocks(path.resolve(__dirname, '../src/db/option-offer-outbox.js'), {
    './access': { runSQLQuerySqlServer: async (_database, sql, params) => (await query(sql, params)).rows },
    '../offers/erp-mail': mail,
  });
  const erp = loadWithMocks(path.resolve(__dirname, '../src/offers/erp-submission.js'), {
    '../config': { sql: {}, offerApi: { baseAddress: 'https://erp.example.invalid', environment: 'test' } },
    '../db/access': {
      runSQLQuerySqlServer: async (_database, sql, params) => (await query(sql, params)).rows,
      withSqlTransaction: async (_database, work) => work({ query }),
    },
    './bms-offer-api': {
      ...require('../src/offers/bms-offer-api'),
      canSubmitBmsOffer: mandant => mandant === 'TES',
      createBmsOfferClient: () => ({
        pdf: (mandant, number) => {
          state.erpCalls.push({ mandant, number });
          return state.erpPdfResponse;
        },
      }),
    },
  });
  const route = loadWithMocks(
    path.resolve(__dirname, '../src/routes/temp-offers.routes.js'),
    {
      '../middlewares/mandant.middleware': {
        requireMandant(req, res, next) {
          const who = req.header('x-test-user') || 'NSC';
          req.database = {
            firmaId: Number(req.header('x-test-company') || 0),
            databaseName: 'BMS.TES',
            shortName: req.header('x-test-mandant') || 'TES',
          };
          req.userIdentity =
            who === 'NSC'
              ? {
                  shortCode: 'NSC',
                  personNumber: 227,
                  userId: 'n.schroeder',
                  active: true,
                }
              : who === 'OBA'
              ? { shortCode: 'OBA', personNumber: 276, userId: 'Bader', active: true }
              : who === 'MFR'
              ? { shortCode: 'MFR', personNumber: 130, userId: 'm.frank', active: true }
              : who === 'AKI'
              ? { shortCode: 'AKI', personNumber: 1, userId: 'kimaz', active: true }
              : who === 'KMU'
              ? { shortCode: 'KMU', personNumber: 126, userId: 'musah', active: true }
              : who === 'PBO'
              ? { shortCode: 'PBO', personNumber: 81, userId: 'bohmbach', active: true }
              : {
                  shortCode: who,
                  personNumber: 999,
                  userId: 'other',
                  active: true,
                };
          req.userIdentity.email = 'vertrieb@example.invalid';
          req.userIdentity.fullName = 'Test Vertrieb';
          req.userIdentity.mainCompanyId = Number(req.header('x-test-main-company') || 0);
          next();
        },
      },
      '../db/access': {
        runSQLQuerySqlServer: async (db, sql, params) =>
          (await query(sql, params)).rows,
        runSQLQueryAccess: async (_db, sql) =>
          sql.includes('agA_Artikelindex AS')
            ? [{ articleIndex: 'A', article: 'Artikel Ä' }]
            : sql.includes('dbo.tblKun_Ansprech')
              ? [{ name: 'Testkontakt', department: 'Einkauf', language: 'de' }]
              : sql.includes('SELECT agA_Artikelindex')
              ? [{ agA_Artikelindex: 'A' }]
              : [],
        withSqlTransaction: async (_db, work) => {
          state.transactionCount++;
          const before = structuredClone({
            headers: state.headers,
            positions: state.positions,
            mail: state.mail,
            drafts: state.drafts,
          });
          try {
            return await work({ query });
          } catch (e) {
            state.headers = before.headers;
            state.positions = before.positions;
            state.mail = before.mail;
            state.drafts = before.drafts;
            throw e;
          }
        },
      },
      '../offers/terms': {
        loadOfferOptions: async () => ({
          payments: [{ id: 8, text: '30 Tage netto' }],
          packagingTypes: [{ id: 1, text: 'Sackware' }],
          incoterms: [{ id: 1, text: 'FCA' }, { id: 2, text: 'DAP' }],
        }),
      },
      '../offers/order-conversion': conversion,
      '../db/linked-procurement': { procurementSchemaReady: async () => state.schemaReady },
      '../db/foreign-stock-purchase': foreignStock,
      '../db/delivery-addresses': {
        loadCustomerDeliveryAddresses: async () => [{ id: 357, text: 'Werkstraße 2' }],
      },
      '../offers/erp-mail': mail,
      '../offers/erp-submission': erp,
      '../db/option-offer-outbox': outbox,
      '../db/customer-access': {
        getCustomerAccessScope: async () => ({ isFullAccess: true }),
        loadVisibleCustomer: async (_db, id) =>
          id === '100'
            ? { kd_KdNR: '100', kd_Name1: 'Testkunde', kd_Strasse: 'Straße 1', kd_LK: 'D', kd_Zahltext: 8 }
            : null,
      },
    },
  );
  const app = express();
  app.use(express.json());
  app.use(route);
  app.use((e, req, res, next) =>
    res
      .status(e.status || 500)
      .json({ message: e.message, code: e.details?.code }),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  async function call(url, method = 'GET', body, headers = {}) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return res.headers.get('content-type')?.startsWith('application/pdf')
      ? { status: res.status, pdf: Buffer.from(await res.arrayBuffer()) }
      : { status: res.status, json: await res.json() };
  }
  return { state, call, query, conversion };
}
test('manual offers require a loading location only for FCA', async (t) => {
  const { state, call } = await fixture(t);
  const missing = { ...input(), deliveryAddress: '   ' };
  const rejected = await call('/temp-offers', 'POST', missing);
  assert.equal(rejected.status, 400);
  assert.match(rejected.json.message, /Ladeort/);
  const created = await call('/temp-offers', 'POST', input());
  assert.equal(created.status, 201);
  const { id, version } = created.json.data;
  assert.equal((await call(`/temp-offers/${id}`, 'PUT', { ...missing, version })).status, 400);
  assert.equal((await call('/temp-offers', 'POST', { ...missing, deliveryTermsId: 2 })).status, 201);
  state.headers[0][headerFields.deliveryAddress] = '';
  assert.equal((await call(`/temp-offers/${id}/release`, 'POST', { version })).status, 400);
  assert.equal(state.mail.length, 0);
});

test('a MAJA offer can switch between calendar date and working days through the editor endpoints', async t => {
  enableFruOfferApi(t);
  const { call } = await fixture(t);
  const headers = { 'x-test-company': '3', 'x-test-mandant': 'FRU', 'x-test-main-company': '3' };
  const meta = await call('/temp-offers/meta', 'GET', null, headers);
  const { initial, max } = meta.json.data.duration;
  assert.equal(initial.durationWorkdays, 5);
  const created = await call('/temp-offers', 'POST', { ...input(), durationUntil: max }, headers);
  assert.equal(created.status, 201);
  const saved = created.json.data;
  assert.equal(saved.durationUntil, max);
  assert.equal(saved.durationWorkdays, null);
  const url = `/temp-offers/${saved.id}`;
  const updated = await call(url, 'PUT', { ...saved, durationUntil: null, durationWorkdays: 14 }, headers);
  assert.equal(updated.status, 200);
  const detail = await call(url, 'GET', null, headers);
  assert.equal(detail.json.data.durationWorkdays, 14);
  assert.equal(detail.json.data.durationUntil, null);
});

for (const [companyId, shortName, workdays] of [
  [3, 'FRU', 5], [5, 'POL', 10],
]) test(`ordinary ${shortName} employees can create, edit and release offers including another employee’s draft`, async (t) => {
  const { state, call } = await fixture(t);
  const headers = { 'x-test-company': String(companyId), 'x-test-mandant': shortName, 'x-test-main-company': String(companyId) };
  const { status, json } = await call('/temp-offers', 'POST', input(), { ...headers, 'x-test-user': 'AD1' });
  assert.equal(status, 201);
  const offer = json.data;
  const path = `/temp-offers/${offer.id}`;
  const other = { ...headers, 'x-test-user': 'AD2' };
  assert.equal(offer.durationWorkdays, workdays);
  assert.equal(offer.durationUntil, null);
  const detail = await call(path, 'GET', undefined, other);
  assert.equal(detail.status, 200);
  assert.equal(Boolean(detail.json.data.readOnly), false);
  const edited = await call(path, 'PUT', { ...offer, durationWorkdays: null, durationUntil: '2027-01-15' }, other);
  assert.equal(edited.status, 200);
  assert.equal(edited.json.data.durationWorkdays, workdays);
  assert.equal(edited.json.data.durationUntil, null);
  assert.equal((await call(`${path}/erp-rollback`, 'DELETE', { version: offer.version }, other)).status, 403);
  assert.equal((await call(path, 'GET', undefined, { ...other, 'x-test-main-company': '19' })).status, 403);
  assert.equal((await call(path, 'GET', undefined, { ...other, 'x-test-company': '2', 'x-test-mandant': 'PLA' })).status, 403);
  const released = await call(`${path}/release`, 'POST', { version: edited.json.data.version }, other);
  assert.equal(released.status, 200);
  assert.equal(state.drafts[0].senderCode, 'AD2');
  assert.equal(state.drafts[0].senderCompanyId, companyId);
});

test('editing retains the stored option position only for the same offer line and article', async (t) => {
  const { state, call } = await fixture(t);
  const { json: { data: offer } } = await call('/temp-offers', 'POST', input());
  state.headers[0].tag_status = 3;
  state.positions[0].tagp_option_position_id = 1908;

  const updated = await call(`/temp-offers/${offer.id}`, 'PUT', {
    ...offer,
    positions: [
      { ...offer.positions[1], optionPositionId: 1908 },
      { ...offer.positions[0], price: 2500, optionPositionId: 9999 },
    ],
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.data.positions[0].optionPositionId, null);
  assert.equal(updated.json.data.positions[1].optionPositionId, 1908);
});

test('manual release enqueues a verified recipient and the detail serves only the completed ERP file', async (t) => {
  const { state, call } = await fixture(t);
  const { json: { data: offer } } = await call('/temp-offers', 'POST', {
    ...input(), deliveryTermsId: 2, deliveryAddressId: 357,
  });
  assert.deepEqual({
    contactId: offer.contactId, department: offer.department, paymentId: offer.paymentId,
    deliveryTermsId: offer.deliveryTermsId, packagingId: offer.packagingId, deliveryAddressId: offer.deliveryAddressId,
    netAmount: offer.netAmount, lineTotal: offer.positions[0].total,
  }, {
    contactId: 71, department: 'Einkauf', paymentId: 8,
    deliveryTermsId: 2, packagingId: 1, deliveryAddressId: 357,
    netAmount: 45595, lineTotal: 29150,
  });
  const url = `/temp-offers/${offer.id}`;
  const body = { version: offer.version };
  assert.equal((await call(`${url}/not-interested`, 'POST', body)).status, 409);
  state.recipientEmail = '';
  assert.equal((await call(`${url}/release`, 'POST', body)).status, 422);
  assert.equal(state.headers[0].tag_status, 0);
  assert.equal(state.mail.length, 0);
  state.recipientEmail = 'kunde@example.invalid';
  const released = await call(`${url}/release`, 'POST', body);
  assert.equal(released.status, 200);
  assert.equal(released.json.data.status, 1);
  assert.equal(released.json.data.mailStatus, 'pending');
  assert.equal(state.drafts[0].recipientEmail, state.recipientEmail);
  assert.equal(state.drafts[0].customerCountry, 'D');
  assert.equal(state.drafts[0].contactId, 71);
  assert.equal(state.drafts[0].incotermId, 2);
  const pdf = Buffer.from('%PDF-1.7\nERP');
  state.headers[0].pdf = pdf;
  assert.equal((await call(`${url}/pdf`)).status, 404);
  const current = { version: released.json.data.version };
  assert.equal((await call(`${url}/not-interested`, 'POST', current)).status, 409);
  state.headers[0].tag_status = 2;
  assert.equal((await call(`${url}/pdf`, 'GET', null, { 'x-test-company': '3' })).status, 404);
  assert.equal((await call(url)).json.data.pdfReady, true);
  assert.deepEqual((await call(`${url}/pdf`)).pdf, pdf);
  assert.equal((await call(url)).json.data.canMarkNotInterested, true);
  assert.equal((await call(`${url}/not-interested`, 'POST', current, { 'x-test-user': 'OBA' })).status, 404);
  assert.equal((await call(`${url}/not-interested`, 'POST', body)).status, 409);
  state.mail[0].generated = true;
  assert.equal((await call(url)).json.data.canMarkNotInterested, true);
  const declined = await call(`${url}/not-interested`, 'POST', current);
  assert.equal(declined.json.data.status, 5);
  assert.equal((await call(url)).json.data.canMarkNotInterested, false);
  state.schemaReady = true;
  const conversion = await call(`${url}/order-draft`);
  assert.equal(conversion.status, 409);
  assert.equal(conversion.json.code, 'OFFER_ORDER_NOT_INTERESTED');
  assert.deepEqual((await call(`${url}/pdf`)).pdf, pdf);
});
test('order drafts carry edited and explicitly blank offer texts but let stock supply unchanged defaults', async t => {
  const { call, state } = await fixture(t);
  const payload = input();
  Object.assign(payload.positions[0], { articleText: 'Vom AD\nErste Wahl', articleTextOriginal: 'Stamm' });
  Object.assign(payload.positions[1], { articleText: '', articleTextOriginal: 'Stamm' });
  const created = await call('/temp-offers', 'POST', payload);
  assert.equal(created.status, 201);
  state.schemaReady = true;
  state.stock = [{ articleIndex: 'A', beNumber: '0-02-26-001-01', warehouseId: 'A1', amount: 25000 }];
  const url = '/temp-offers/' + created.json.data.id + '/order-draft';
  const draft = await call(url);
  assert.equal(draft.status, 200);
  assert.deepEqual(draft.json.data.positions.map(p => p.articleText), ['Vom AD\nErste Wahl', '']);
  state.positions[0].tagp_description = 'Stamm';
  const restored = await call(url);
  assert.equal(restored.json.data.positions[0].articleText, undefined);
});

test('a foreign VL offer preserves its source and requires purchase even when TES has the article', async (t) => {
  const { call, state } = await fixture(t);
  const source = { mandantId: 10, beNumber: '10-02-26-001-01', warehouseId: 'A1', group: false };
  const payload = input();
  payload.positions[0].foreignStock = source;
  const created = await call('/temp-offers', 'POST', payload);
  assert.equal(created.status, 201);
  const offer = created.json.data;
  assert.deepEqual(JSON.parse(offer.positions[0].foreignStock), source);
  assert.equal(offer.positions[0].beNumber, null);
  state.schemaReady = true;
  state.headers[0].tag_status = 2;
  state.stock = [{ articleIndex: 'A', beNumber: '0-02-26-001-01', warehouseId: 'A1', amount: 25000 }];
  const draft = await call(`/temp-offers/${offer.id}/order-draft`);
  assert.equal(draft.status, 200);
  assert.equal(draft.json.data.positions[0].requiresPurchase, true);
  assert.deepEqual(draft.json.data.positions[0].candidates, []);
  assert.equal(draft.json.data.positions[0].optionSupplier.id, 'DK1111');
});

for (const [user, company, mandant] of [
  ['PBO', '3', 'FRU'], ['AD1', '3', 'FRU'], ['AD2', '5', 'POL'],
]) test(`${user} can convert a ${mandant} offer and prepare a purchase for the uncovered line`, async t => {
  const { state, call } = await fixture(t);
  const headers = { 'x-test-user': user, 'x-test-company': company, 'x-test-mandant': mandant, 'x-test-main-company': company };
  const created = await call('/temp-offers', 'POST', input(), headers);
  assert.equal(created.status, 201);
  state.schemaReady = true;
  state.stock = [{ articleIndex: 'A', beNumber: `${company}-02-26-001-01`, warehouseId: 'A1', amount: 12000 }];
  const draft = await call(`/temp-offers/${created.json.data.id}/order-draft?preparePurchases=1`, 'GET', null, headers);
  assert.equal(draft.status, 200);
  assert.deepEqual(draft.json.data.positions.map(line => line.requiresPurchase), [false, true]);
});

test('authorized purchasers can open a scoped order draft, which retains prices and leaves insufficient stock unresolved', async (t) => {
  const { state, call } = await fixture(t);
  const body = input();
  body.customerReference = 'K-422';
  body.positions[0] = { ...body.positions[0], quantity: 11, unit: 't', priceBasis: 1 };
  body.positions[1] = { ...body.positions[1], sourceSupplierId: 'LF42' };
  const created = await call('/temp-offers', 'POST', body);
  assert.equal(created.status, 201);
  const url = `/temp-offers/${created.json.data.id}/order-draft`;
  for (const other of ['OBA', 'OTHER']) {
    const before = state.calls.length;
    const denied = await call(url, 'GET', null, { 'x-test-user': other });
    assert.equal(denied.status, 403);
    assert.equal(state.calls.length, before);
  }
  assert.equal((await call(url)).status, 503);
  for (const shortCode of ['AKI', 'MFR', 'KMU']) {
    const headers = { 'x-test-user': shortCode };
    const own = await call('/temp-offers', 'POST', input(), headers);
    assert.equal(own.status, 201, shortCode);
    const draft = await call(`/temp-offers/${own.json.data.id}/order-draft`, 'GET', null, headers);
    assert.equal(draft.status, 503, shortCode);
  }
  state.schemaReady = true;
  assert.equal((await call(url, 'GET', null, { 'x-test-company': '13' })).status, 404);
  state.stock = [
    { articleIndex: 'A', beNumber: '0-02-26-001-01', warehouseId: 'A1', amount: 12000, costPrice: 1975 },
    { articleIndex: 'A', beNumber: '13-02-26-001-01', warehouseId: 'A1', amount: 25000, costPrice: 1975 },
  ];
  state.resolveSuppliers = (sources) => {
    assert.deepEqual(JSON.parse(JSON.stringify(sources)), [{
      id: created.json.data.positions[1].id, articleIndex: 'A', sourceSupplierId: 'LF42', beNumber: null,
    }]);
    return [{ positionId: sources[0].id, id: 'LF42', name: 'Lieferant', city: 'Köln' }];
  };
  const result = await call(url);
  assert.equal(result.status, 200);
  assert.equal(result.json.data.clientReferenceId, '100');
  assert.equal(result.json.data.customerOrderNumber, 'K-422');
  const [stocked, shortage] = result.json.data.positions;
  assert.equal(stocked.offerPositionId, created.json.data.positions[0].id);
  assert.equal(stocked.amountInKg, 11000);
  assert.equal(stocked.price, 2650);
  assert.equal(stocked.beNumber, state.stock[0].beNumber);
  assert.equal(stocked.requiresPurchase, false);
  assert.equal(shortage.beNumber, undefined);
  assert.equal(shortage.requiresPurchase, true);
  assert.deepEqual(shortage.optionSupplier, { id: 'LF42', name: 'Lieferant', city: 'Köln' });
  assert.deepEqual(shortage.candidates.map((candidate) => candidate.beNumber), [state.stock[0].beNumber]);
  assert.equal(state.positions.some((position) => position.tagp_order_position_id), false);
});

test('creating an order revalidates the offer version, selected lines, and customer before linking', async (t) => {
  const { state, call, query, conversion } = await fixture(t);
  state.schemaReady = true;
  const { json: { data: offer } } = await call('/temp-offers', 'POST', input());
  const req = {
    userIdentity: { shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder', active: true },
    database: { firmaId: 0 },
  };
  const positions = [{ articleIndex: 'A', offerPositionId: offer.positions[0].id }, { articleIndex: 'B' }];
  const body = { offerSourceId: offer.id, offerSourceVersion: offer.version };
  assert.throws(() => conversion.orderConversionInput({ ...req, userIdentity: null }, {}, positions), { status: 403 });
  assert.throws(() => conversion.orderConversionInput(req, body, [positions[0], positions[0]]), { status: 400 });
  const source = conversion.orderConversionInput(req, body, positions);
  assert.deepEqual([...source.positionIds], [offer.positions[0].id, null]);
  await conversion.assertOrderConversion(query, req, source, offer.customerId, positions);
  await assert.rejects(conversion.assertOrderConversion(query, req, source, '101', positions), { status: 400 });
  await assert.rejects(conversion.assertOrderConversion(query, req, { ...source, version: '0x0000000000000002' }, '100', positions), { status: 409 });
  await assert.rejects(conversion.assertOrderConversion(query, req, source, '100', [{ articleIndex: 'B' }]), { status: 409 });
  state.positions[0].tagp_order_position_id = 22;
  await assert.rejects(conversion.assertOrderConversion(query, req, source, '100', positions), { status: 409 });
  const removed = await call(`/temp-offers/${offer.id}`, 'DELETE', { version: offer.version });
  assert.equal(removed.status, 409);
  assert.equal(removed.json.code, 'OFFER_POSITIONS_LINKED');
});
test('offer pilot gate and owner/tenant predicates protect list, details and every mutation, even for full-access users', async (t) => {
  const { state, call } = await fixture(t);
  const body = input();
  const created = await call('/temp-offers', 'POST', body);
  assert.equal(created.status, 201);
  const id = created.json.data.id;
  for (const [method, suffix] of [
    ['GET', ''],
    ['PUT', ''],
    ['DELETE', ''],
    ['POST', '/release'],
  ]) {
    const denied = await call(
      `/temp-offers/${id}${suffix}`,
      method,
      method === 'GET'
        ? undefined
        : { ...body, version: created.json.data.version },
      { 'x-test-user': 'OTHER' },
    );
    assert.equal(denied.status, 403);
    const foreign = await call(
      `/temp-offers/${id}${suffix}`,
      method,
      method === 'GET'
        ? undefined
        : { ...body, version: created.json.data.version },
      { 'x-test-company': '3' },
    );
    assert.equal(foreign.status, 404);
  }
  state.headers[0].tag_created_by = 'AKI';
  const mfr = { 'x-test-user': 'MFR' };
  assert.equal((await call(`/temp-offers/${id}`, 'GET', undefined, mfr)).status, 404);
  assert.equal((await call('/temp-offers?ownerScope=all', 'GET', undefined, mfr)).json.meta.total, 0);
  assert.equal((await call('/temp-offers/not-an-id', 'PUT', body)).status, 404);
});
test('AKI can switch between own and all offers in the active mandant', async (t) => {
  const { call } = await fixture(t);
  const mandant = { 'x-test-company': '3' };
  const aki = { ...mandant, 'x-test-user': 'AKI' };
  const body = input();
  const { json } = await call('/temp-offers', 'POST', body, mandant);
  const { id, version } = json.data;
  assert.equal((await call('/temp-offers?ownerScope=all', 'GET', undefined, aki)).json.meta.total, 1);
  assert.equal((await call('/temp-offers?ownerScope=mine', 'GET', undefined, aki)).json.meta.total, 0);
  assert.equal((await call(`/temp-offers/${id}`, 'GET', undefined, aki)).json.data.readOnly, true);
  assert.equal((await call(`/temp-offers/${id}`, 'GET', undefined, { ...aki, 'x-test-company': '2' })).status, 404);
  assert.equal((await call(`/temp-offers/${id}`, 'PUT', { ...body, version }, aki)).status, 404);
});

test('NSC can view an AKI offer and switch back to own offers', async (t) => {
  const { call } = await fixture(t);
  const { json } = await call('/temp-offers', 'POST', input(), { 'x-test-user': 'AKI' });
  const { id } = json.data;
  assert.equal((await call('/temp-offers')).json.meta.total, 1);
  assert.equal((await call('/temp-offers?ownerScope=mine')).json.meta.total, 0);
  const detail = await call(`/temp-offers/${id}`);
  assert.equal(detail.json.data.createdBy, 'AKI');
  assert.equal(detail.json.data.readOnly, true);
});

test('NSC can delete rejected option and VL offers locally only before ERP creation and mail submission', async (t) => {
  const { state, call } = await fixture(t);
  state.schemaReady = true;
  for (const source of [{ optionId: 1926 }, { stockKey: 'vl-position' }]) {
    const { json: { data: { id, version } } } = await call('/temp-offers', 'POST', input());
    const offer = state.headers.find(row => row.tag_id === id);
    offer.tag_status = 3;
    const job = { state: 'rejected', response: null, lease: null };
    const mail = { id, tempOfferId: id, status: 'failed', generated: true, ...source };
    state.erpJobs.set(id, job);
    state.mail.push(mail);
    const url = `/temp-offers/${id}`;

    const detail = await call(url);
    assert.equal(detail.status, 200, JSON.stringify(detail.json));
    assert.equal(detail.json.data.canDeleteRejectedOffer, true);
    assert.equal((await call(url, 'DELETE', { version }, { 'x-test-user': 'AKI' })).status, 404);
    state.mail.find(row => row.tempOfferId === id).mailServiceId = 'already-processed';
    assert.equal((await call(url)).json.data.canDeleteRejectedOffer, false);
    assert.equal((await call(url, 'DELETE', { version })).status, 409);
    state.mail.find(row => row.tempOfferId === id).mailServiceId = null;
    job.response = JSON.stringify({ nummer: '0-01-26-00100' });
    assert.equal((await call(url)).json.data.canDeleteRejectedOffer, false);
    assert.equal((await call(url, 'DELETE', { version })).status, 409);
    job.response = null;
    assert.equal((await call(url, 'DELETE', { version })).status, 200);
    assert.equal((await call(url)).status, 404);
    assert.ok(!state.mail.some(row => row.tempOfferId === id));
    assert.ok(!state.erpJobs.has(id));
  }
  assert.ok(!state.calls.some(({ sql }) => /DELETE FROM .*tblOptionenPositionen/.test(sql)));
  assert.deepEqual(state.erpCalls, []);
});

test('recovering an existing ERP PDF uses the stored number, authorizes the retry and saves the document', async (t) => {
  const { state, call } = await fixture(t);
  const nsc = { 'x-test-user': 'NSC' };
  const { json: { data: { id } } } = await call('/temp-offers', 'POST', input(), nsc);
  const number = '0-01-26-00004';
  const job = { state: 'blocked', mandant: 'TES', baseAddress: 'https://erp.example.invalid', environment: 'test',
    response: JSON.stringify({ nummer: number }), lease: 'active-worker' };
  state.schemaReady = true;
  state.erpJobs.set(id, job);
  Object.assign(state.headers[0], { tag_status: 6, BMS_Angebotsnummer: number });
  const retryUrl = `/temp-offers/${id}/pdf/retry`;

  assert.equal((await call(retryUrl, 'POST', undefined, nsc)).json.code, 'OFFER_PDF_NOT_READY');
  job.lease = null;
  assert.equal((await call(retryUrl, 'POST', undefined, { 'x-test-user': 'AKI' })).status, 404);
  assert.equal((await call(retryUrl, 'POST', undefined, { ...nsc, 'x-test-company': '3' })).status, 404);
  assert.deepEqual(state.erpCalls, []);

  state.erpPdfResponse = { status: 403, data: { code: 'AUTH.RECHT_FEHLT' } };
  assert.equal((await call(retryUrl, 'POST', undefined, nsc)).json.code, 'OFFER_PDF_NOT_READY');
  assert.equal(job.state, 'blocked');
  assert.equal(job.error, 'AUTH.RECHT_FEHLT');
  assert.equal(state.headers[0].tag_status, 6);

  const pdf = Buffer.from('%PDF-1.7\nNachgeliefert');
  state.erpPdfResponse = { status: 200, contentType: 'application/pdf', body: pdf };
  const recovered = await call(retryUrl, 'POST', { number: '0-01-26-99999' }, nsc);
  assert.deepEqual(recovered, { status: 200, pdf });
  assert.deepEqual((await call(`/temp-offers/${id}/pdf`, 'GET', undefined, nsc)).pdf, pdf);
  assert.deepEqual(state.erpCalls, [{ mandant: 'TES', number }, { mandant: 'TES', number }]);
  assert.equal(job.state, 'done');
  assert.equal(state.headers[0].tag_status, 2);
});

test('offer list loads ERP PDF states only for visible API offers with a BMS number', async (t) => {
  const { state, call } = await fixture(t);
  const nsc = { 'x-test-user': 'NSC' };
  const visible = await call('/temp-offers', 'POST', input(), nsc);
  const withoutNumber = await call('/temp-offers', 'POST', input(), nsc);
  const otherOwner = await call('/temp-offers', 'POST', input(), { 'x-test-user': 'AKI' });
  const visibleId = visible.json.data.id;
  Object.assign(state.headers[0], { tag_status: 6, BMS_Angebotsnummer: '0-01-26-00004' });
  state.headers[1].tag_status = 6;
  Object.assign(state.headers[2], { tag_status: 6, BMS_Angebotsnummer: '0-01-26-00005' });
  state.erpStates.set(visibleId, 'blocked');
  state.erpStates.set(otherOwner.json.data.id, 'document');
  const listUrl = '/temp-offers?ownerScope=mine';

  const beforeMigration = await call(listUrl, 'GET', undefined, nsc);
  assert.equal(beforeMigration.status, 200);
  assert.equal(beforeMigration.json.data.find(row => row.id === visibleId).erpState, undefined);

  state.schemaReady = true;
  const result = await call(listUrl, 'GET', undefined, nsc);
  assert.equal(result.status, 200);
  const byId = new Map(result.json.data.map(row => [row.id, row]));
  assert.equal(byId.get(visibleId).bmsOfferNumber, '0-01-26-00004');
  assert.equal(byId.get(visibleId).erpState, 'blocked');
  assert.equal(byId.get(withoutNumber.json.data.id).erpState, undefined);
  assert.ok(!byId.has(otherOwner.json.data.id));
  const stateQueries = state.calls.filter(({ sql }) => sql.startsWith('SELECT TempOfferId AS id, State AS erpState'));
  assert.deepEqual(stateQueries.map(({ params }) => params), [[visibleId]]);
});

test('executives can list and manage other authors’ offers within the active mandant', async (t) => {
  const { state, call } = await fixture(t);
  const mandant = { 'x-test-company': '3' };
  const executive = { ...mandant, 'x-test-user': 'OBA' };
  const body = input();
  const created = await call('/temp-offers', 'POST', body, mandant);
  const { id, version } = created.json.data;
  assert.equal((await call('/temp-offers', 'GET', undefined, executive)).json.meta.total, 1);
  assert.equal((await call(`/temp-offers/${id}`, 'GET', undefined, executive)).json.data.createdBy, 'NSC');
  assert.equal((await call(`/temp-offers/${id}`, 'GET', undefined, { ...executive, 'x-test-company': '2' })).status, 404);
  const edited = await call(`/temp-offers/${id}`, 'PUT', { ...body, version }, executive);
  assert.equal(edited.status, 200);
  assert.equal(state.headers[0].tag_created_by, 'NSC');
  assert.ok(state.calls.some(({ sql, params }) => sql.startsWith('UPDATE') && params.at(-2) === 'OBA'));
  assert.equal((await call(`/temp-offers/${id}/release`, 'POST', { version: edited.json.data.version }, executive)).status, 200);
});

test('editing another author’s offer keeps reservation ownership and records the acting user', async () => {
  const calls = [];
  const version = '0x0000000000000001';
  const req = { database: { firmaId: 3, databaseName: 'BMS.FRU' }, offerCustomerId: '100', userIdentity: { shortCode: 'OBA' } };
  const position = {
    reserve: true, lineKey: 'key', beNumber: '03-123', warehouseId: 1,
    articleIndex: 'A', reserveQuantity: 50, reserveUntil: '2099-01-01',
  };
  const query = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('sp_getapplock')) return { rows: [{ lockResult: 0 }] };
    if (sql.includes('AS version,bePR_reserviertVon')) return { rows: [{ owner: 'NSC', version }] };
    if (sql.startsWith('DELETE') || sql.includes('SELECT bePR_BEposID') || sql.includes('tap_amount_in_kg')) return { rows: [] };
    if (sql.includes('AS articleIndex')) return { rows: [{ amount: 100, articleIndex: 'A', unit: 'KG' }] };
    if (sql.startsWith('INSERT')) return { rows: [{ version: Buffer.from('0000000000000002', 'hex') }] };
    throw new Error(sql);
  };
  await synchronizeReservations(query, req, 1, [{ ...position, reservationVersion: version }], [position], 'NSC');
  const insert = calls.find(({ sql }) => sql.startsWith('INSERT'));
  assert.equal(insert.params[4], 'NSC');
  assert.match(insert.params.at(-1), /^OBA /);
});

test('saving preserves repeated articles, validates customer, retries without duplicates and rejects stale edits', async (t) => {
  const { state, call } = await fixture(t);
  const body = input();
  Object.assign(body.positions[0], { articleText: 'Stamm', articleTextOriginal: 'Stamm' });
  Object.assign(body.positions[1], { articleText: 'Zweite\nZeile', articleTextOriginal: 'Stamm' });
  let result = await call('/temp-offers', 'POST', body);
  assert.equal(result.status, 201);
  assert.equal(state.positions.length, 2);
  assert.equal(result.json.data.positions[1].description, 'Zweite\nZeile');
  const replay = await call('/temp-offers', 'POST', body);
  assert.equal(replay.json.data.id, result.json.data.id);
  assert.equal(state.headers.length, 1);
  assert.equal(
    (await call('/temp-offers', 'POST', { ...input(), customerId: '999' }))
      .status,
    404,
  );
  const id = result.json.data.id;
  const originalVersion = result.json.data.version;
  result = await call(`/temp-offers/${id}`, 'PUT', {
    ...body,
    version: originalVersion,
    positions: result.json.data.positions.map((p, index) => ({ ...p, articleText: index ? '' : 'Manuell' })),
    internalNote: 'Geändert',
  });
  assert.equal(result.status, 200);
  assert.equal(result.json.data.internalNote, 'Geändert');
  assert.deepEqual(result.json.data.positions.map(p => p.description), ['Manuell', '']);
  assert.deepEqual(result.json.data.positions.map(p => p.articleTextOriginal), ['Stamm', 'Stamm']);
  assert.equal(state.positions.length, 2);
  assert.equal(
    (
      await call(`/temp-offers/${id}`, 'PUT', {
        ...body,
        version: originalVersion,
      })
    ).status,
    409,
  );
  const released = await call(`/temp-offers/${id}/release`, 'POST', {
    version: result.json.data.version,
  });
  assert.equal(released.status, 200);
  assert.equal(released.json.data.status, 1);
  assert.equal(
    (
      await call(`/temp-offers/${id}`, 'DELETE', {
        version: released.json.data.version,
      })
    ).status,
    409,
  );
});

test('offer reservation conflicts never overwrite another reservation or claim a mismatched article', async () => {
  const req = {
    database: { firmaId: 0, databaseName: 'BMS.TES' },
    userIdentity: { shortCode: 'NSC' },
    offerCustomerId: '100',
  };
  const p = {
    reserve: true,
    lineKey: crypto.randomUUID(),
    beNumber: '0-02-26-00001-01',
    warehouseId: 'L',
    articleIndex: 'A',
    reserveQuantity: 100,
    reserveUntil: '2099-01-01',
  };
  const calls = [];
  const q = async (sql, params) => {
    calls.push(sql);
    if (sql.includes('sp_getapplock')) return { rows: [{ lockResult: 0 }] };
    if (sql.includes('SELECT bePR_BEposID'))
      return { rows: [{ bePR_BEposID: p.beNumber }] };
    throw Error(sql);
  };
  await assert.rejects(synchronizeReservations(q, req, 1, [], [p]), {
    status: 409,
  });
  assert.equal(
    calls.some((s) => s.startsWith('INSERT') || s.startsWith('DELETE')),
    false,
  );
  const changed = async (sql) =>
    sql.includes('sp_getapplock')
      ? { rows: [{ lockResult: 0 }] }
      : { rows: [{ version: '0x0000000000000002', owner: 'NSC' }] };
  await assert.rejects(
    synchronizeReservations(
      changed,
      req,
      1,
      [{ ...p, reservationVersion: '0x0000000000000001' }],
      [],
    ),
    { status: 409 },
  );
  const sourceMismatch = async (sql) => {
    if (sql.includes('sp_getapplock')) return { rows: [{ lockResult: 0 }] };
    if (sql.includes('SELECT bePR_BEposID')) return { rows: [] };
    if (sql.includes('AS articleIndex'))
      return { rows: [{ amount: 1000, articleIndex: 'B', unit: 'KG' }] };
    throw Error(sql);
  };
  await assert.rejects(
    synchronizeReservations(sourceMismatch, req, 1, [], [p]),
    { status: 400 },
  );
  const plannedStock = async (sql) => {
    if (sql.includes('sp_getapplock')) return { rows: [{ lockResult: 0 }] };
    if (sql.includes('SELECT bePR_BEposID')) return { rows: [] };
    if (sql.includes('AS articleIndex'))
      return { rows: [{ amount: 100, articleIndex: 'A', unit: 'KG' }] };
    if (sql.includes('tap_amount_in_kg')) return { rows: [{ amountInKg: 40 }] };
    throw Error(sql);
  };
  await assert.rejects(
    synchronizeReservations(
      plannedStock,
      req,
      1,
      [],
      [{ ...p, reserveQuantity: 61 }],
    ),
    { status: 409 },
  );
});
