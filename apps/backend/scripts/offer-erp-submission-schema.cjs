const fs = require('node:fs');
const path = require('node:path');

const table = 'OfferErpSubmission';
const upgrade = fs.readFileSync(path.resolve(__dirname, '../sql/upgrades/offer-erp-submission.sql'), 'utf8').replace(/\r\n/g, '\n');
const sql = upgrade.split(' -- BEGIN OFFER SUBMISSION SCHEMA\n')[1].split(' -- END OFFER SUBMISSION SCHEMA')[0];

const columns = [
  ['TempOfferId', 'int', 4, 10],
  ['Mandant', 'nvarchar', 24],
  ['ApiBaseAddress', 'nvarchar', 600],
  ['Environment', 'nvarchar', 24],
  ['CreateKey', 'uniqueidentifier', 16],
  ['DocumentKey', 'uniqueidentifier', 16],
  ['RequestBody', 'nvarchar', -1],
  ['ResponseBody', 'nvarchar', -1, 0, 0, true],
  ['State', 'nvarchar', 32],
  ['AttemptCount', 'int', 4, 10],
  ['RetryAt', 'datetime2', 8, 27, 7],
  ['LeaseId', 'uniqueidentifier', 16, 0, 0, true],
  ['LastError', 'nvarchar', 3000, 0, 0, true],
].map(([column, type, length, precision = 0, scale = 0, nullable = false]) => ({
  table, column, type, length, precision, scale, nullable, identity: false, computed: false,
  collation: type === 'nvarchar' ? 'Latin1_General_CI_AS' : null,
}));

module.exports = { table, sql, columns };
