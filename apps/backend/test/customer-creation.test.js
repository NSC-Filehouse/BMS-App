const test = require('node:test');
const assert = require('node:assert/strict');
const {
  canCreateCustomer,
  normalizeCreationRequest,
  isCustomerRollbackDeveloper,
  isCustomerRollbackPreviewExecutable,
} = require('../src/customer-creation-policy');
const { createCustomerApiClient } = require('../src/bms-customer-api');
const { executeCustomerCreation } = require('../src/customer-creation-service');
const id = '44d1d586-c395-46b9-8b0b-8b3da41e6d64';
const identity = { active: true, userId: 'test-user', shortCode: 'TST', mainCompanyId: 3 };
const database = { firmaId: 3, shortName: 'FRU' };
const settings = { enabled: true, writeEnabled: true, stammMandant: 'PLA', baseAddress: 'https://example.com/api/v1/kunden', apiKey: 'test-secret', timeoutMs: 30000 };
const countries = [
  { schluessel: 'DE', euLand: true }, { schluessel: 'US', euLand: false },
  { schluessel: 'BG', euLand: true }, { schluessel: 'PL', euLand: true },
];
const employees = [{ schluessel: 'TST' }, { schluessel: 'XYZ' }];
const salutations = [
  { schluessel: 'H', bezeichnung: 'Herr' }, { schluessel: 'F', bezeichnung: 'Frau' },
  { schluessel: 'D', bezeichnung: 'Divers' },
];
const body = () => ({ stammdaten: { name1: 'Müller GmbH', anrede: '__company__', anschrift: { strasse: 'Straße 1', plz: '12345', ort: 'München', land: 'DE' }, steuer: { ustIdNr: 'DE123456789' } }, rechnungsanschrift: { anrede: '__company__', email: 'invoice@example.com' } });
const normalize = (input = body()) => normalizeCreationRequest(input, identity, database, settings, countries, salutations, id, employees);

test('delivery additions survive customer creation without changing frozen pre-upgrade requests', () => {
  const input = body();
  const address = { name1: 'Lager', name2: null, strasse: 'Hafenstraße 1', plz: '20457', ort: 'Hamburg', land: 'DE', region: null };
  input.lieferanschriften = [address];
  assert.deepEqual(normalize(input).payload.lieferanschriften, [address]);
  Object.assign(address, { matchcode: 'Lager Nord', ansprechpartner: 'Tor 2', abholzeiten: 'Mo-Fr 08:00-16:00' });
  assert.deepEqual(normalize(input).payload.lieferanschriften, [address]);
});

test('creation is restricted to the active personal main tenant, without full-access exceptions', () => {
  assert.equal(canCreateCustomer(identity, database, settings), true);
  assert.equal(canCreateCustomer(identity, { firmaId: 8, shortName: 'POL' }, settings), false);
  assert.equal(canCreateCustomer({ ...identity, active: false }, database, settings), false);
  assert.equal(canCreateCustomer({ ...identity, mainCompanyId: null }, database, settings), false);
  assert.equal(canCreateCustomer({ ...identity, mainCompanyId: 0 }, { firmaId: 0, shortName: 'TES' }, settings), false);
  assert.equal(canCreateCustomer(identity, database, { ...settings, enabled: false }), false);
});
test('rollback is restricted to the exact active AKI, MFR and NSC identities', () => {
  assert.equal(isCustomerRollbackDeveloper({ active: true, shortCode: 'MFR', personNumber: 130, userId: 'm.frank' }), true);
  assert.equal(isCustomerRollbackDeveloper({ active: true, shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder' }), true);
  assert.equal(isCustomerRollbackDeveloper({ active: true, shortCode: 'AKI', personNumber: 1, userId: 'kimaz' }), true);
  assert.equal(isCustomerRollbackDeveloper({ active: true, shortCode: 'AKI', personNumber: 130, userId: 'kimaz' }), false);
  assert.equal(isCustomerRollbackDeveloper({ active: true, shortCode: 'NSC', personNumber: 130, userId: 'n.schroeder' }), false);
  assert.equal(isCustomerRollbackDeveloper({ active: false, shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder' }), false);
  assert.equal(isCustomerRollbackDeveloper({ active: false, shortCode: 'AKI', personNumber: 1, userId: 'kimaz' }), false);
});
test('rollback requires an explicit executable flag in the ERP preview', () => {
  assert.equal(isCustomerRollbackPreviewExecutable({ ausfuehrbar: true }), true);
  assert.equal(isCustomerRollbackPreviewExecutable({ ausfuehrbar: false }), false);
  assert.equal(isCustomerRollbackPreviewExecutable({ status: 'ausfuehrbar' }), false);
  assert.equal(isCustomerRollbackPreviewExecutable(null), false);
});
test('creator, copy destination and removed optional fields cannot be supplied by the browser', () => {
  const input = {
    ...body(), quelle: { angelegtVon: 'OTHER' }, kopierenNach: ['POL'], vertrieb: { aussendienst: 'TST' },
    kennzeichen: { keinSerienbrief: true, interCompany: true, distribution: false },
    branchen: [3], kategorien: ['Lieferant'], wunschnummer: '99999', notiz: 'hidden field',
  };
  const result = normalize(input).payload;
  assert.equal(result.quelle.angelegtVon, 'TST');
  assert.equal(result.vertrieb.aussendienst, 'TST');
  assert.equal(result.vertrieb.innendienst, 'TST');
  assert.deepEqual(result.kopierenNach, ['FRU']);
  assert.deepEqual(result.kennzeichen, { keinSerienbrief: null });
  assert.deepEqual(result.branchen, []);
  assert.deepEqual(result.kategorien, []);
  assert.equal(result.wunschnummer, null);
  assert.equal(result.notiz, null);
  assert.equal(result.stammdaten.name1, 'Müller GmbH');
});
test('selected outside representative must come from the ERP employee list', () => {
  const input = { ...body(), vertrieb: { aussendienst: 'XYZ' } };
  assert.equal(normalize(input).payload.vertrieb.aussendienst, 'XYZ');
  input.vertrieb.aussendienst = 'OTHER';
  assert.throws(() => normalize(input), (error) => error.details.fehler.some((entry) => entry.feld === 'vertrieb.aussendienst'));
});
test('Euro flag is derived from the country currency and ignores the browser value', () => {
  const input = { ...body(), zahlung: { euro: false, bankeinzug: false } };
  assert.equal(normalize(input).payload.zahlung.euro, true);
  input.stammdaten.anschrift.land = 'US';
  input.zahlung.euro = true;
  assert.equal(normalize(input).payload.zahlung.euro, false);
  input.stammdaten.anschrift.land = 'BG';
  assert.equal(normalize(input).payload.zahlung.euro, true);
  input.stammdaten.anschrift.land = 'PL';
  assert.equal(normalize(input).payload.zahlung.euro, false);
  delete input.zahlung;
  assert.equal(normalize(input).payload.zahlung.euro, false);
});
test('an explicitly selected inside representative is retained', () => {
  assert.equal(normalize({ ...body(), vertrieb: { innendienst: 'XYZ' } }).payload.vertrieb.innendienst, 'XYZ');
});
test('EU companies cannot use VAT omission reasons to bypass app requirements', () => {
  const input = body(); input.stammdaten.steuer = { ustIdNrFehltGrund: 'KLEINUNTERNEHMER' }; input.privatePerson = true;
  assert.throws(() => normalize(input), (error) => error.details.fehler.some((entry) => entry.feld === 'stammdaten.steuer.ustIdNr'));
});
test('Herr and Frau salutations identify private individuals for VAT and app history', () => {
  const input = body(); input.stammdaten.anrede = 'H'; input.stammdaten.steuer.ustIdNr = '';
  const result = normalize(input);
  assert.equal(result.privatePerson, true);
  assert.equal(result.payload.stammdaten.steuer.ustIdNrFehltGrund, 'PRIVATPERSON');
  assert.equal(result.payload.privatePerson, undefined);
  assert.equal(result.payload.stammdaten.anrede, 'H');
  input.stammdaten.anrede = 'F';
  assert.equal(normalize(input).privatePerson, true);
});
test('a pre-change uncertain request can still retry using its frozen checkbox value', () => {
  const input = body(); input.privatePerson = true; input.stammdaten.anrede = ''; input.stammdaten.steuer.ustIdNr = '';
  const result = normalize(input);
  assert.equal(result.privatePerson, true);
  assert.equal(result.payload.stammdaten.steuer.ustIdNrFehltGrund, 'PRIVATPERSON');
  const priorCompany = body(); priorCompany.stammdaten.anrede = 'H'; priorCompany.privatePerson = false;
  assert.equal(normalize(priorCompany).privatePerson, false);
});
test('explicit Firma is sent to ERP as null and missing or unsupported salutations are rejected', () => {
  const company = normalize();
  assert.equal(company.privatePerson, false);
  assert.equal(company.payload.stammdaten.anrede, null);
  assert.equal(company.payload.rechnungsanschrift.anrede, null);
  const separateInvoice = body(); separateInvoice.rechnungsanschrift.anrede = 'F';
  assert.equal(normalize(separateInvoice).payload.rechnungsanschrift.anrede, 'F');
  const input = body(); input.stammdaten.anrede = 'D';
  assert.throws(() => normalize(input), (error) => error.details.fehler.some((entry) => entry.feld === 'stammdaten.anrede'));
  const missing = body(); missing.stammdaten.anrede = '';
  assert.throws(() => normalize(missing), (error) => error.details.fehler.some((entry) => entry.feld === 'stammdaten.anrede'));
});
test('frozen requests with an ERP-provided company salutation preserve the original payload', () => {
  const input = body();
  input.stammdaten.anrede = 'FI'; input.rechnungsanschrift.anrede = 'FI';
  const oldSalutations = [...salutations, { schluessel: 'FI', bezeichnung: 'Firma' }];
  const result = normalizeCreationRequest(input, identity, database, settings, countries, oldSalutations, id, employees);
  assert.equal(result.privatePerson, false);
  assert.equal(result.payload.stammdaten.anrede, 'FI');
  assert.equal(result.payload.rechnungsanschrift.anrede, 'FI');
});
test('non-EU customers may omit VAT and use DRITTLAND', () => {
  const input = body(); input.stammdaten.anschrift.land = 'US'; input.stammdaten.steuer.ustIdNr = '';
  assert.equal(normalize(input).payload.stammdaten.steuer.ustIdNrFehltGrund, 'DRITTLAND');
});
test('unknown countries and missing invoice email remain blocking', () => {
  const input = body(); input.stammdaten.anschrift.land = 'ZZ'; input.rechnungsanschrift = null;
  assert.throws(() => normalize(input), (error) => error.details.fehler.length === 2);
});
test('a central-main-tenant creation does not copy to itself', () => {
  const result = normalizeCreationRequest(body(), { ...identity, mainCompanyId: 2 }, { firmaId: 2, shortName: 'PLA' }, settings, countries, salutations, id, employees);
  assert.deepEqual(result.payload.kopierenNach, []);
});
test('operation UUID and classification are covered by request identity', () => {
  assert.throws(() => normalizeCreationRequest(body(), identity, database, settings, countries, salutations, 'not-uuid', employees));
  assert.notEqual(normalize().hash, normalize({ ...body(), stammdaten: { ...body().stammdaten, anrede: 'H' } }).hash);
});
test('API client sends exact idempotency header and rejects redirects', async () => {
  let call;
  const client = createCustomerApiClient(settings, async (url, options) => { call = { url, options }; return { status: 201, headers: { get: () => 'true' }, text: async () => '{"kundennummer":"12345"}' }; });
  const result = await client.request('', { method: 'POST', body: { name: 'Müller' }, idempotencyKey: id, write: true });
  assert.equal(call.options.headers['Idempotency-Key'], id);
  assert.equal(call.options.headers['X-Api-Key'], 'test-secret');
  assert.equal(call.options.redirect, 'error');
  assert.equal(JSON.parse(call.options.body).name, 'Müller');
  assert.equal(result.replay, true);
});
test('disabled writes never reach the network; errors never expose credentials', async () => {
  let calls = 0;
  const client = createCustomerApiClient({ ...settings, writeEnabled: false }, async () => { calls++; });
  await assert.rejects(client.request('', { write: true }), (error) => error.details.code === 'CUSTOMER_CREATION_WRITE_DISABLED');
  await assert.rejects(client.request('/vorgaenge/erp-op/rueckbau', {
    method: 'POST', body: { begruendung: 'Testbegründung', quelle: { angelegtVon: 'MFR' } }, write: true,
  }), (error) => error.details.code === 'CUSTOMER_CREATION_WRITE_DISABLED');
  assert.equal(calls, 0);
  const broken = createCustomerApiClient(settings, async () => { throw new Error(settings.apiKey); });
  await assert.rejects(broken.request('/pruefung'), (error) => !error.message.includes(settings.apiKey) && !JSON.stringify(error).includes(settings.apiKey));
});
const success = () => ({ status: 201, data: { kundennummer: '12345', mandant: 'PLA', vorgangId: id, uebernommen: { name1: 'Müller GmbH' }, kopien: [{ mandant: 'FRU', status: 'angelegt' }] } });
const context = () => ({ operationId: id, identity, database, normalized: normalize(), settings });
function dependencies(response = success()) {
  const calls = [];
  return { calls, history: { reserveCreation: async () => ({ replay: false }), finishCreation: async (...args) => { calls.push(args); } }, client: { request: async (...args) => { calls.push(args); if (response instanceof Error) throw response; return response; } } };
}
test('disabled creation does not reserve history or call ERP', async () => {
  const deps = dependencies(); deps.history.reserveCreation = () => { throw new Error('must not run'); };
  await assert.rejects(executeCustomerCreation({ ...context(), settings: { ...settings, writeEnabled: false } }, deps));
  assert.equal(deps.calls.length, 0);
});
test('completed history replay returns the original response without another ERP call', async () => {
  const deps = dependencies(); deps.history.reserveCreation = async () => ({ replay: true, ...success(), state: 'created' });
  assert.equal((await executeCustomerCreation(context(), deps)).replay, true);
  assert.equal(deps.calls.length, 0);
});
test('failed copies preserve the created customer and are recorded as partial', async () => {
  const response = success(); response.data.kopien[0].status = 'fehlgeschlagen';
  const deps = dependencies(response);
  const result = await executeCustomerCreation(context(), deps);
  assert.equal(result.state, 'partial'); assert.equal(result.data.kundennummer, '12345');
  assert.equal(deps.calls[1][2], 'partial');
});
test('an incomplete copy response preserves confirmed central creation as partial', async () => {
  const response = success(); response.data.kopien = null;
  const result = await executeCustomerCreation(context(), dependencies(response));
  assert.equal(result.state, 'partial');
  assert.equal(result.data.kundennummer, '12345');
});
test('timeouts and running ERP operations stay uncertain and retain the same key', async () => {
  for (const response of [new Error('timeout'), { status: 409, data: { code: 'IDEMPOTENZ.VORGANG_LAEUFT' } }]) {
    const deps = dependencies(response);
    const result = await executeCustomerCreation(context(), deps);
    assert.equal(result.state, 'unknown');
    assert.equal(deps.calls[0][1].idempotencyKey, id);
  }
});
test('definitive validation failures are recorded as failed', async () => {
  const deps = dependencies({ status: 422, data: { code: 'VALIDIERUNG.FEHLGESCHLAGEN' } });
  assert.equal((await executeCustomerCreation(context(), deps)).state, 'failed');
});
test('a response from another root tenant never counts as a confirmed success', async () => {
  const response = success(); response.data.mandant = 'FRU';
  const result = await executeCustomerCreation(context(), dependencies(response));
  assert.equal(result.state, 'unknown'); assert.equal(result.status, 502);
});
test('failed post-write history persistence must not invite a new customer creation', async () => {
  const deps = dependencies(); deps.history.finishCreation = async () => { throw new Error('DB down'); };
  await assert.rejects(executeCustomerCreation(context(), deps), (error) => error.details.code === 'CUSTOMER_CREATION_HISTORY_UNCERTAIN');
});
