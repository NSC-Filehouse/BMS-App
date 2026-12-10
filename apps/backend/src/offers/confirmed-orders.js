const config = require('../config');
const { runSQLQuerySqlServer } = require('../db/access');
const { appTableSql } = require('../db/app-tables');
const { P } = require('./storage');

// A temp order may still be a draft or in rework. Each linked position must
// belong to a completed order whose returned index exists in this tenant.
async function confirmedOfferOrders(database, ids) {
  const relevant = [...new Set(ids.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!relevant.length) return new Set();
  const erp = config.catalogs.databaseSql(database.databaseName);
  const rows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT p.tagp_offer_id AS id FROM ${P} p
    LEFT JOIN ${appTableSql('tempOrderPosition')} op ON op.tap_id=p.tagp_order_position_id AND op.tap_offer_position_id=p.tagp_id
    LEFT JOIN ${appTableSql('tempOrder')} o ON o.ta_id=op.tap_ta_id AND o.ta_company_id=? AND o.ta_Status=2
    LEFT JOIN ${erp}.dbo.tblAuftrag a ON a.au_Auftragsindex=o.ta_Auftragsindex
    WHERE p.tagp_offer_id IN (SELECT value FROM OPENJSON(?))
    GROUP BY p.tagp_offer_id HAVING COUNT(*)=COUNT(a.au_Auftragsindex)
  `, [database.firmaId, JSON.stringify(relevant)]);
  return new Set(rows.map(row => Number(row.id)));
}

async function includeOrderConfirmation(database, offers) {
  const converted = offers.filter(row => row.status === 4);
  const confirmed = await confirmedOfferOrders(database, converted.map(row => row.id));
  for (const row of converted) row.orderConfirmed = confirmed.has(Number(row.id));
}

module.exports = { confirmedOfferOrders, includeOrderConfirmation };
