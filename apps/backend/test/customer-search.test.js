const test = require('node:test');
const assert = require('node:assert/strict');

const queries = [];
const unexpectedQuery = async () => { throw new Error('Unexpected query outside the customer search'); };
require.cache[require.resolve('../src/db/access')] = { exports: {
  runSQLQueryAccess: async (_database, sql, params) => {
    queries.push({ sql, params });
    return sql.includes('COUNT(*) AS total') ? [{ total: 0 }] : [];
  },
  runSQLQuerySqlServer: unexpectedQuery,
  canConnectToDatabase: unexpectedQuery,
  runSQLQueryFx: unexpectedQuery,
  withSqlTransaction: unexpectedQuery,
} };
require.cache[require.resolve('../src/db/customer-access')] = { exports: {
  getCustomerAccessScope: async () => ({ customerAccess: {
    whereSql: '[k].[kd_Aussendienst] = ?', params: ['TST'],
  } }),
  loadVisibleCustomer: unexpectedQuery,
  loadVisibleSupplierCustomer: unexpectedQuery,
} };

const router = require('../src/routes/customers.routes');
const handler = router.stack.find((layer) => layer.route?.path === '/customers').route.stack.at(-1).handle;

test('default customer search uses all three fields for counting and paging', async () => {
  await new Promise((resolve, reject) => {
    const req = { method: 'GET', query: { q: 's.t.', includeInactive: '1' }, database: {} };
    const res = { status() { return this; }, json: resolve };
    handler(req, res, reject);
  });

  assert.equal(queries.length, 2);
  for (const { sql, params } of queries) {
    assert.ok(sql.includes('([k].[kd_Kurz] LIKE ? OR [k].[kd_Name1] LIKE ? OR [k].[kd_Name2] LIKE ?)'));
    assert.ok(sql.includes('([k].[kd_Aussendienst] = ?)'));
    assert.deepEqual(params.slice(0, 4), ['TST', '%s.t.%', '%s.t.%', '%s.t.%']);
  }
});
