const test = require('node:test');
const assert = require('node:assert/strict');
const planningModule = require('../src/db/temp-order-planning');

const databases = [{ firmaId: 3, name: 'Frupack' }, { firmaId: 10, name: 'FrupackNordic' },
  { firmaId: 11, name: 'FrupackBeNeLux' }, { firmaId: 12, name: 'FrupackFrance' }, { firmaId: 19, name: 'FrupackSweden' }];
let queries;
let failedTenant;
let permitted;
const row = (id, mfi) => ({ Artikel: 'Shared PP', Lagerort: 'Warehouse', 'Bestell-Pos': `${id}-01-26-001-01`,
  Kunststoff: 'PP', Kunststoff_Untergruppe: 'Copo', beP_Artikelindex: '100', masterArticleName: 'Shared PP',
  beP_MFI: mfi, Menge: 30, bePR_Anzahl: 2, bePL_LagerID: 'L1' });
const rows = { 3: [row(3, 10)], 10: [row(10, 2)], 11: [], 12: [], 19: [] };

require.cache[require.resolve('../src/db/access')] = { exports: {
  runSQLQueryAccess: async (database, sql, params) => {
    queries.push({ id: database.firmaId, sql, params });
    if (failedTenant === database.firmaId) throw new Error('Unavailable');
    if (sql.includes('tblBest_Pos_WPZ')) return [{ bePZ_ID: 79, bePZ_BEposID: `${database.firmaId}-01-26-001-01` }];
    if (sql.includes('COUNT(*)')) return [{ total: rows[database.firmaId].length }];
    return rows[database.firmaId];
  },
} };
require.cache[require.resolve('../src/db/databases')] = { exports: {
  getMandantsForIdentity: async () => permitted,
  getDatabaseConnectionForCompanyId: async (id) => databases.find((database) => database.firmaId === Number(id)),
  getDatabaseConnectionForIdentityById: async (identity, id) => {
    const match = permitted.find((database) => database.firmaId === Number(id));
    if (!match) throw Object.assign(new Error('Forbidden tenant'), { status: 403 });
    return match;
  },
} };
require.cache[require.resolve('../src/db/temp-order-planning')] = { exports: {
  ...planningModule,
  loadTempOrderPlanning: async ({ companyId, keys }) => planningModule.mapTempOrderPlanningRows(keys.map((key) => ({
    ...key, amountInKg: companyId === 3 ? 5 : 8, ownerShortCode: 'NSC',
  })), 'NSC'),
} };
require.cache[require.resolve('../src/options/read')] = { exports: {
  loadOffers: async () => [{ id: 1, sourceMandantId: 3, receivedDate: '2026-12-02',
    positions: [{ id: 2, plastic: 'PP', plasticSubCategory: 'Copo', mfi: 6, articleName: 'Shared PP option' }] }],
} };
const router = require('../src/routes/products.routes');
const pilot = { shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder', active: true };
const employee = { shortCode: 'DRE', userId: 'employee', mainCompanyId: 3, active: true };

function reset() { queries = []; failedTenant = null; permitted = databases; }
function request(path, query = {}, identity = pilot, method = 'get', body = {}) {
  const route = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]).route;
  return new Promise((resolve, reject) => {
    const req = { query, params: { id: 'Shared PP||Warehouse||10-01-26-001-01||PP||Copo' }, body, userIdentity: identity, mandant: 'Frupack', database: databases[0] };
    const res = { status: () => res, json: resolve };
    const runHandler = () => route.stack.at(-1).handle(req, res, reject);
    if (path === '/vl/entries') {
      route.stack.at(-2).handle(req, res, (error) => error ? reject(error) : runHandler());
    } else runHandler();
  });
}

test('the standard VL preserves stock and options for users with the VL options preview', async () => {
  reset();
  const aki = { shortCode: 'AKI', personNumber: 1, userId: 'kimaz', active: true };
  const otherPilot = { shortCode: 'MFR', personNumber: 130, userId: 'm.frank', active: true };
  const delegate = { shortCode: 'KMU', personNumber: 126, userId: 'musah', active: true };
  const query = { vlScope: 'frupack-group', pageSize: 10 };
  await assert.rejects(request('/vl-new/entries', query, { ...aki, active: false }), { status: 403 });
  await assert.rejects(request('/vl-new/entries', query, { ...pilot, active: false }), { status: 403 });
  assert.equal(queries.length, 0);
  const classic = await request('/vl/entries', query, otherPilot);
  const redesigned = await request('/vl-new/entries', query, pilot);
  assert.deepEqual(redesigned, classic);
  assert.deepEqual(await request('/vl-new/entries', query, aki), classic);
  assert.deepEqual(await request('/vl-new/entries', query, otherPilot), classic);
  assert.deepEqual(await request('/vl-new/entries', query, delegate), classic);
  assert.equal(redesigned.meta.optionPositions, 1);
  assert.equal(redesigned.data.filter((item) => item.kind === 'stock').length, 2);
});

test('ordinary VL users can load stock with their existing mandant and group rights', async () => {
  reset();
  const outsideFrupack = { mainCompanyId: 2, active: true };
  const ownList = await request('/vl-new/entries', { vlMandantId: '3', sort: 'received' }, outsideFrupack);
  assert.deepEqual(ownList.data.map(item => item.kind), ['stock']);
  assert.equal(ownList.meta.sort, 'received');
  assert.equal(ownList.meta.optionsPreview, false);
  assert.equal(ownList.meta.optionPositions, 0);
  await assert.rejects(request('/vl-new/entries', { vlScope: 'frupack-group' }, outsideFrupack), { status: 403 });
  const group = await request('/vl-new/entries', { vlScope: 'frupack-group' }, employee);
  assert.deepEqual(group.data.map(item => item.sourceMandantId), [10, 3]);
  permitted = [databases[0]];
  await assert.rejects(request('/vl-new/entries', { vlMandantId: '10' }, employee), { status: 403 });
});

test('options-only VL respects permissions and search without querying stock', async () => {
  reset();
  const query = { optionsOnly: '1', vlScope: 'frupack-group', pageSize: 1 };
  await assert.rejects(request('/vl-new/entries', query, employee), { status: 403 });
  const first = await request('/vl-new/entries', { ...query, q: 'Shared' });
  assert.deepEqual(first.data.map(item => item.kind), ['option']);
  assert.equal(first.meta.total, 1);
  assert.equal(first.meta.optionPositions, 1);
  assert.equal(first.meta.includeExpired, false);
  assert.equal((await request('/vl-new/entries', { ...query, page: 2 })).data.length, 0);
  assert.equal((await request('/vl-new/entries', { ...query, q: 'unmatched' })).meta.total, 0);
  assert.equal(queries.length, 0);
});

test('stock age uses receipt then delivery in each tenant before sorting and paging', async () => {
  reset();
  for (const ageMonths of ['3', '6', '12', '24']) {
    const result = await request('/vl-new/entries', {
      vlScope: 'frupack-group', ageMonths, sort: 'received', plastic: 'PP', q: 'Shared', pageSize: 1,
    });
    assert.equal(result.meta.total, 2);
    assert.equal(result.meta.optionPositions, 0);
    assert.deepEqual(result.data.map(item => item.kind), ['stock']);
    assert.equal(queries.length, databases.length);
    for (const { sql, params } of queries) {
      assert.ok(sql.includes('COALESCE([best].[beP_WareEingang], [best].[beP_Lieferdatum]) < DATEADD(month, -?, CONVERT(date, GETDATE()))'));
      assert.ok(sql.includes('[purchase].[be_Bestelldatum]'));
      assert.deepEqual(params, [Number(ageMonths), 'PP']);
    }
    queries = [];
  }
  await request('/vl-new/entries', { ageMonths: '6' }, employee);
  assert.equal(queries.length, 1);
  assert.ok(!queries[0].sql.includes('[purchase].[be_Bestelldatum]'));
  await request('/vl-new/entries', {}, employee);
  assert.ok(!queries[1].sql.includes('beP_WareEingang'));
});

test('VL rejects conflicting or invalid filters before any stock query', async () => {
  reset();
  for (const query of [{ ageMonths: '0' }, { ageMonths: '9' }, { ageMonths: ['3', '6'] },
    { optionsOnly: '1', ageMonths: '12' }, { optionsOnly: 'true' }]) {
    await assert.rejects(request('/vl-new/entries', query), { status: 400 });
  }
  assert.equal(queries.length, 0);
});

test('VL Neu orders filtered stock and options across mandants by date before pagination', async () => {
  reset();
  const original = { ...rows };
  rows[3] = [
    { ...row(3, 10), orderDate: '2026-12-02' },
    { ...row(3, 1), 'Bestell-Pos': '3-undated', orderDate: null },
  ];
  rows[10] = [{ ...row(10, 2), orderDate: '2026-12-02' }];
  rows[11] = [
    { ...row(11, 20), orderDate: '2026-12-03' },
    { ...row(11, 0), Artikel: 'Excluded PE', masterArticleName: 'Excluded PE', orderDate: '2026-12-04' },
  ];
  try {
    const query = { vlScope: 'frupack-group', sort: 'received', q: 'Shared', pageSize: 2 };
    const first = await request('/vl-new/entries', query);
    const second = await request('/vl-new/entries', { ...query, page: 2 });
    const last = await request('/vl-new/entries', { ...query, page: 3 });
    assert.equal(first.meta.total, 5);
    assert.equal(first.meta.sort, 'received');
    assert.equal(first.meta.dir, 'DESC');
    assert.deepEqual([...first.data, ...second.data, ...last.data].map(item => [
      item.kind, item.sourceMandantId, item.mfi, item.receivedDate,
    ]), [
      ['stock', 11, 20, '2026-12-03'],
      ['stock', 10, 2, '2026-12-02'],
      ['option', 3, 6, '2026-12-02'],
      ['stock', 3, 10, '2026-12-02'],
      ['stock', 3, 1, null],
    ]);
    assert.ok(queries.every(({ sql }) => sql.includes('[purchase].[be_Bestellindex] = [best].[beP_Bestellindex]')));
    const classic = await request('/vl/entries', query);
    assert.equal(classic.meta.sort, 'vl');
    assert.equal(classic.data[0].mfi, 1);
  } finally {
    Object.assign(rows, original);
  }
});

test('both list routes reject other companies and inactive Frupack employees before any tenant query', async () => {
  reset();
  for (const path of ['/products', '/products/grouped']) {
    for (const identity of [{ mainCompanyId: 2, active: true }, { mainCompanyId: 3, active: false }]) {
      await assert.rejects(request(path, { vlScope: 'frupack-group' }, identity), { status: 403 });
    }
  }
  assert.equal(queries.length, 0);
});

test('classic group pagination spans tenants and planning is charged to each source', async () => {
  reset();
  const page1 = await request('/products', { vlScope: 'frupack-group', pageSize: 1, page: 1 });
  const page2 = await request('/products', { vlScope: 'frupack-group', pageSize: 1, page: 2 });
  assert.equal(page1.meta.total, 2);
  assert.equal(page1.data[0].sourceMandantId, 10);
  assert.equal(page1.data[0].availableAmount, 20);
  assert.equal(page2.data[0].sourceMandantId, 3);
  assert.equal(page2.data[0].availableAmount, 23);
  assert.notEqual(page1.data[0].positionKey, page2.data[0].positionKey);
  assert.deepEqual(page1.meta.viewMandants.map((mandant) => mandant.id), [3, 10, 11, 12, 19]);
});

test('grouped lists preserve both tenants and share the parsed search', async () => {
  reset();
  const response = await request('/products/grouped', { vlScope: 'frupack-group', q: 'Shared' });
  assert.equal(response.meta.totalGroups, 2);
  assert.equal(response.meta.totalPositions, 2);
  assert.deepEqual(response.data.map((group) => group.positions[0].availableAmount), [23, 20]);
  assert.deepEqual(queries.map((query) => query.id), [3, 10, 11, 12, 19]);
  assert.equal(response.meta.search.conditions[0].value, 'Shared');
  const filtered = await request('/products/grouped', { vlScope: 'frupack-group', q: 'shared mfi 1 to 3' });
  assert.equal(filtered.meta.totalGroups, 1);
  assert.equal(filtered.meta.totalPositions, 1);
  assert.equal(filtered.data[0].positions[0].sourceMandantId, 10);
  assert.equal(filtered.data[0].positions[0].searchMatch.matches[0].min, 2);
});

test('classic and grouped searches filter all positions before totals and pagination in every scope', async () => {
  reset();
  for (const scope of [{}, { vlMandantId: '3' }, { vlScope: 'frupack-group' }]) {
    for (const path of ['/products', '/products/grouped']) {
      const result = await request(path, { ...scope, q: 'shared mfi 9-11', pageSize: 1 });
      assert.equal(result.meta.total, 1);
      const item = path.endsWith('grouped') ? result.data[0].positions[0] : result.data[0];
      assert.equal(item.sourceMandantId, 3);
      assert.equal(item.availableAmount, 23);
    }
  }
});

test('a matching position beyond the first unfiltered page remains findable', async () => {
  reset();
  const original = rows[3];
  rows[3] = Array.from({ length: 130 }, (_, index) => ({ ...row(3, index), 'Bestell-Pos': `3-${index}`, beP_Artikelindex: String(index), masterArticleName: `Article ${index}` }));
  try {
    for (const path of ['/products', '/products/grouped']) {
      const response = await request(path, { q: 'mfi 120-125', page: 2, pageSize: 2 });
      assert.equal(response.meta.total, 6);
      assert.equal(response.data.length, 2);
    }
    const response = await request('/products', { q: 'mfi 120-125', sort: 'vl', page: 2, pageSize: 2 });
    assert.deepEqual(response.data.map((item) => item.mfi), [122, 123]);
  } finally { rows[3] = original; }
});

test('a tenant outage fails the group as a whole without the generic tenant-switch error', async () => {
  reset(); failedTenant = 10;
  await assert.rejects(request('/products', { vlScope: 'frupack-group' }), (error) =>
    error.status === 503 && error.details.code === 'FRUPACK_GROUP_UNAVAILABLE');
});

test('Frupack employees see the full group even with only their own ordinary tenant assignment', async () => {
  reset(); permitted = [databases[0]];
  const group = await request('/products', { vlScope: 'frupack-group' }, employee);
  assert.equal(group.meta.total, 2);
  assert.deepEqual(queries.map((query) => query.id), [3, 10, 11, 12, 19]);
  await assert.rejects(request('/products', { vlMandantId: '10' }, employee), { status: 403 });
  const single = await request('/products', { vlMandantId: '3', sort: 'vl' });
  assert.equal(single.meta.viewMandantId, 3);
  assert.equal(single.data[0].sourceMandantId, 3);
});

test('group details require a concrete source and foreign reservations stay blocked', async () => {
  reset();
  await assert.rejects(request('/products/:id', { vlScope: 'frupack-group' }), { status: 400 });
  await assert.rejects(request('/products/reserve', { vlScope: 'frupack-group' }, employee, 'post', {
    beNumber: '10-01-26-001-01', warehouseId: 'L1', amount: 1,
    reservationEndDate: '2026-11-01', sourceMandantId: 10,
  }), (error) => error.status === 403 && error.details.code === 'FOREIGN_VL_READ_ONLY');
  assert.equal(queries.length, 0);
});

test('group detail and WPZ reads include unassigned Frupacks without opening other companies or unscoped reads', async () => {
  reset(); permitted = [databases[0]];
  const source = { vlScope: 'frupack-group', vlMandantId: '10' };
  const detail = await request('/products/:id', source, employee);
  assert.equal(detail.data.sourceMandantId, 10);
  const wpz = await request('/products/:id/wpz', source, employee);
  assert.equal(wpz.data.wpzId, 79);
  assert.equal(wpz.meta.viewMandantId, 10);
  assert.deepEqual(queries.map((query) => query.id), [10, 10]);
  await assert.rejects(request('/products/:id', { vlMandantId: '10' }, employee), { status: 403 });
  await assert.rejects(request('/products/:id', { ...source, vlMandantId: '2' }, employee), { status: 403 });
  await assert.rejects(request('/products/:id/wpz', source, { active: true, mainCompanyId: 2 }), { status: 403 });
  await assert.rejects(request('/products/:id', source, { active: false, mainCompanyId: 3 }), { status: 403 });
  assert.equal(queries.length, 2);
});
