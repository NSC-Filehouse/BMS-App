const config = require('../config');
const { runSQLQueryAccess, runSQLQuerySqlServer } = require('./access');
const { resolveVlDatabase } = require('../vl-source');
const { canBuyForeignStock } = require('../pilot-features');
const { createHttpError } = require('../utils');
const { productAvailabilitySource } = require('./product-availability');
const { loadTempOrderPlanning, getTempOrderPlanningEntry } = require('./temp-order-planning');

const text = value => String(value ?? '').trim();

function foreignStockReference(value) {
  if (!value) return null;
  let source = value;
  if (typeof value === 'string') {
    try { source = JSON.parse(value); } catch { source = null; }
  }
  const mandantId = /^\d+$/.test(String(source?.mandantId ?? '')) ? Number(source.mandantId) : NaN;
  const beNumber = text(source?.beNumber).toUpperCase();
  const warehouseId = text(source?.warehouseId).toUpperCase();
  if (!Number.isSafeInteger(mandantId) || (mandantId === 0 && !config.localTest) || !beNumber || beNumber.length > 17
    || !warehouseId || warehouseId.length > 6) {
    throw createHttpError(400, 'Ungültige VL-Quelle.', { code: 'FOREIGN_STOCK_INVALID' });
  }
  return { mandantId, beNumber, warehouseId, group: source.group === true };
}

function sameForeignStock(left, right) {
  const a = foreignStockReference(left);
  const b = foreignStockReference(right);
  return a && b ? a.mandantId === b.mandantId && a.beNumber === b.beNumber && a.warehouseId === b.warehouseId : a === b;
}

async function loadForeignStock(req, input, { requireSupplier = true } = {}) {
  if (!canBuyForeignStock(req.userIdentity, req.database)) {
    throw createHttpError(403, 'Der Fremd-VL-Einkauf ist hier nicht freigegeben.', { code: 'FOREIGN_VL_READ_ONLY' });
  }
  const source = foreignStockReference(input);
  if (source && Number(req.database.firmaId) === source.mandantId) {
    throw createHttpError(400, 'Bitte einen anderen VL-Mandanten auswählen.', { code: 'FOREIGN_STOCK_INVALID' });
  }
  if (!source) throw createHttpError(400, 'Bitte eine VL-Quelle angeben.', { code: 'FOREIGN_STOCK_INVALID' });
  const database = await resolveVlDatabase({ ...req, query: { vlScope: source.group ? 'frupack-group' : undefined } }, source.mandantId);
  const [accounts, stock, planning] = await Promise.all([
    runSQLQuerySqlServer(config.sql.database, 'SELECT md_KdNR AS id FROM dbo.tblMandant WHERE md_FirmaID=?', [source.mandantId]),
    runSQLQueryAccess(database, `SELECT TOP 1 v.Artikel AS article, v.beP_Artikelindex AS articleIndex, v.Menge AS amount,
      v.bePR_Anzahl AS reserved, v.Lagerort AS warehouse, v.EP AS acquisitionPrice, v.purchasePackaging AS packagingType,
      a.agA_Artikelname AS masterName
      FROM ${productAvailabilitySource('v', { includePurchasePackaging: true })}
      LEFT JOIN dbo.tblArt_Artikel a ON a.agA_Artikelindex=v.beP_Artikelindex
      WHERE v.[Bestell-Pos]=? AND v.bePL_LagerID=? AND UPPER(LTRIM(RTRIM(v.Einheit)))=N'KG'`,
    [source.beNumber, source.warehouseId]),
    loadTempOrderPlanning({ companyId: source.mandantId, keys: [source] }),
  ]);
  const supplierId = text(accounts[0]?.id);
  const [supplier] = supplierId ? await runSQLQueryAccess(req.database, `SELECT kd_KdNR AS id,kd_Name1 AS name,kd_Ort AS city
    FROM dbo.tblKunden WHERE kd_KdNR=? AND kd_geloescht=0`, [supplierId]) : [];
  if (requireSupplier && !supplier) {
    throw createHttpError(422, `Für ${database.name} fehlt das aktive Firmenkonto ${supplierId || 'im Mandantenstamm'} in ${req.database.name}.`,
      { code: 'FOREIGN_STOCK_SUPPLIER_MISSING' });
  }
  const row = stock[0];
  const availableAmount = Math.max(0, (Number(row?.amount) || 0) - (Number(row?.reserved) || 0)
    - getTempOrderPlanningEntry(planning, source.beNumber, source.warehouseId).totalAmountKg);
  return { source, sourceName: database.name, supplier, availableAmount, article: row?.article,
    warehouse: row?.warehouse, acquisitionPrice: row?.acquisitionPrice ?? null, packagingType: text(row?.packagingType),
    masterName: row?.masterName };
}

async function defaultForeignArticle(database, stock) {
  const rows = await runSQLQueryAccess(database, `SELECT TOP 2 agA_Artikelindex AS articleIndex,agA_Artikelname AS article
    FROM dbo.tblArt_Artikel WHERE COALESCE(agA_Deaktiv,0)=0
      AND (agA_Artikelname=? OR agA_Artikelname=?) ORDER BY agA_Artikelindex`,
  [stock.masterName || stock.article || null, stock.article || null]);
  return rows.length === 1 ? rows[0] : null;
}

function assertForeignStockQuantity(stock, amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > stock.availableAmount) {
    throw createHttpError(409, `Die gewünschte Menge ist in der fremden VL nicht verfügbar. Aktuell verfügbar: ${stock.availableAmount.toLocaleString('de-DE')} kg.`,
      { code: 'FOREIGN_STOCK_QUANTITY_INVALID' });
  }
}

module.exports = { foreignStockReference, sameForeignStock, loadForeignStock, defaultForeignArticle, assertForeignStockQuantity };
