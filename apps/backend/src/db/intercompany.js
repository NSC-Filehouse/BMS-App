const config = require('../config');
const { withSqlTransaction, runSQLQuerySqlServer } = require('./access');
const { lockTempOrderAvailability } = require('./temp-order-availability');
const { productAvailabilitySource } = require('./product-availability');
const { loadTempOrderPlanning, getTempOrderPlanningEntry } = require('./temp-order-planning');
const { createHttpError } = require('../utils');

const documents = 'BMSApp.IntercompanyDocument';
const lines = 'BMSApp.IntercompanyLine';
const testStock = productAvailabilitySource('v').replaceAll('[dbo].', '[BMS.TES].[dbo].');
const kinds = ['offer', 'sale'];
const text = (value) => String(value ?? '').trim();
const fail = (status, message) => {
  throw createHttpError(status, message);
};
const key = (be, warehouse) => JSON.stringify([be, warehouse]);
const read = (sql, params = []) => runSQLQuerySqlServer(config.sql.database, sql, params);

function parseLines(input, kind) {
  if (!kinds.includes(kind) || !Array.isArray(input) || !input.length || input.length > 100)
    fail(400, 'Bitte 1 bis 100 VL-Positionen auswählen.');
  return input.map((item) => {
    if (!item || typeof item !== 'object') fail(400, 'Ungültige VL-Position.');
    const sourceBe = text(item.sourceBe);
    const warehouse = text(item.warehouse);
    const quantity = Number(item.quantity);
    const cost = Number(item.cost);
    const price = Number(item.price);
    const until = text(item.until) || null;
    if (
      !sourceBe ||
      sourceBe.length > 17 ||
      !warehouse ||
      warehouse.length > 6 ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      quantity > 2147483647 ||
      ![cost, price].every((n) => Number.isFinite(n) && n > 0 && n < 1e10 && Number(n.toFixed(4)) === n) ||
      typeof item.internal !== 'boolean'
    )
      fail(400, 'VL-Position, kg, EK oder VK ungültig.');
    if (
      until &&
      (kind !== 'offer' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(until) ||
        !Number.isFinite(Date.parse(until)) ||
        new Date(until).toISOString().slice(0, 10) !== until)
    )
      fail(400, 'Reservierungsdatum ungültig.');
    return { sourceBe, warehouse, quantity, cost, price, internal: item.internal, until };
  });
}

// Orders and explicit offer reservations share the physical TES pool across both roles.
// The buyer-facing purchase and the counter-sale describe the same goods and add no extra claim.
async function availableStock(query, excludeDocument = 0) {
  const { rows } = await query(`SELECT v.[Bestell-Pos] AS beNumber,v.bePL_LagerID AS warehouseId,
    v.Artikel AS article,v.beP_Artikelindex AS articleIndex,v.Lagerort AS location,v.EP AS cost,
    v.Menge-COALESCE(v.bePR_Anzahl,0) AS remaining
    FROM ${testStock} WHERE UPPER(RTRIM(v.Einheit))='KG' ORDER BY v.Artikel,v.[Bestell-Pos],v.bePL_LagerID`);
  const planning = await loadTempOrderPlanning({ companyId: 0, keys: rows, query });
  const held = await query(
    `SELECT allocation.be AS SourceBe,allocation.wh AS WarehouseId,SUM(CONVERT(bigint,l.QuantityKg)) AS kg
    FROM ${lines} l JOIN ${documents} d ON d.Id=l.DocumentId
    LEFT JOIN ${lines} bought ON bought.ParentLineId=l.Id AND d.Kind='sale' AND bought.ErpSalesPositionId IS NOT NULL
    CROSS APPLY (SELECT CASE WHEN bought.Id IS NULL THEN l.SourceBe ELSE bought.ErpPurchasePositionId END AS be,
      CASE WHEN bought.Id IS NULL THEN l.WarehouseId ELSE bought.ErpWarehouseId END AS wh) allocation
    WHERE d.CompanyId=0 AND d.CancelledAt IS NULL AND d.Id<>? AND
      (d.Kind='sale' OR (d.Kind='offer' AND d.Status=0 AND l.ReserveUntil>=CONVERT(date,GETDATE())))
    GROUP BY allocation.be,allocation.wh`,
    [excludeDocument],
  );
  const claims = new Map(held.rows.map((row) => [key(row.SourceBe, row.WarehouseId), Number(row.kg)]));
  return rows.map((row) => ({
    ...row,
    available: Math.max(
      0,
      Number(row.remaining) -
        getTempOrderPlanningEntry(planning, row.beNumber, row.warehouseId).totalAmountKg -
        (claims.get(key(row.beNumber, row.warehouseId)) || 0),
    ),
  }));
}

async function transaction(work) {
  return withSqlTransaction(config.sql.database, async ({ query }) => {
    await lockTempOrderAvailability(query, 0);
    return work(query);
  });
}

async function document(query, id) {
  const {
    rows: [row],
  } = await query(`SELECT * FROM ${documents} WHERE Id=? AND CompanyId=0`, [id]);
  if (!row) fail(404, 'Testbeleg nicht gefunden.');
  row.lines = (
    await query(
      `SELECT l.*,CONVERT(char(10),l.ReserveUntil,23) AS UntilDate,
       b.ErpPurchasePositionId AS BuyerBe,b.ErpWarehouseId AS BuyerWarehouse,b.ErpSalesPositionId AS SupplierSale
       FROM ${lines} l LEFT JOIN ${lines} b ON b.Id=l.MatchedPurchaseLineId
       WHERE l.DocumentId=? ORDER BY l.Id`,
      [id],
    )
  ).rows;
  row.children = (
    await query(`SELECT Id,Kind,Status,CancelledAt FROM ${documents} WHERE ParentId=? ORDER BY Id`, [id])
  ).rows;
  for (const line of row.lines.filter((p) => p.ErpSalesPositionId || p.SupplierSale)) {
    line.charges = (
      await query(
        `SELECT pc.bePC_Charge AS batch,c.auPC_Menge AS quantity
      FROM [BMS.TES].dbo.tblAuf_Pos_Charge c JOIN [BMS.TES].dbo.tblBest_Pos_Charge pc
      ON pc.bePC_ID=c.auPC_chargeID AND pc.bePC_BEposID=?
      WHERE c.auPC_ABposID=? AND c.auPC_Menge>0 AND NULLIF(RTRIM(pc.bePC_Charge),'') IS NOT NULL`,
        [line.SourceBe, line.ErpSalesPositionId || line.SupplierSale],
      )
    ).rows;
  }
  return row;
}

async function insertDocument(query, kind, customer, user, parent = null, requestId = null) {
  const result = await query(
    `INSERT INTO ${documents} (CompanyId,Kind,CustomerId,CustomerName,CreatedBy,ParentId,RequestId)
    OUTPUT INSERTED.Id AS id VALUES (0,?,?,?,?,?,?)`,
    [kind, customer.id, customer.name, user, parent, requestId],
  );
  return result.rows[0].id;
}

async function copyLines(query, from, to, { internalOnly = false, internalPrice = false } = {}) {
  await query(
    `INSERT INTO ${lines} (DocumentId,ParentLineId,InternalPurchase,SourceBe,WarehouseId,
    ArticleIndex,Article,QuantityKg,PurchasePrice,SalePrice)
    SELECT ?,Id,InternalPurchase,SourceBe,WarehouseId,ArticleIndex,Article,QuantityKg,PurchasePrice,
    ${internalPrice ? 'PurchasePrice' : 'SalePrice'} FROM ${lines} WHERE DocumentId=? ${internalOnly ? 'AND InternalPurchase=1' : ''}`,
    [to, from],
  );
}

async function prepareInternalDocuments(query, sale, user) {
  const internal = (
    await query(`SELECT TOP 1 Id FROM ${lines} WHERE DocumentId=? AND InternalPurchase=1`, [sale])
  ).rows;
  if (!internal.length) return;
  const purchase = await insertDocument(
    query,
    'purchase',
    { id: 'TES-SUPPLIER', name: 'TES · Lieferseite' },
    user,
    sale,
  );
  await copyLines(query, sale, purchase, { internalOnly: true, internalPrice: true });
  const counter = await insertDocument(
    query,
    'counterSale',
    { id: 'TES-BUYER', name: 'TES · Einkaufsseite' },
    user,
    purchase,
  );
  await copyLines(query, purchase, counter, { internalPrice: true });
}

function assertAvailable(stock, requested) {
  const byKey = new Map(stock.map((row) => [key(row.beNumber, row.warehouseId), row]));
  const totals = new Map();
  return requested.map((item) => {
    const k = key(item.sourceBe, item.warehouse);
    const row = byKey.get(k);
    const total = (totals.get(k) || 0) + item.quantity;
    if (!row || row.available < total)
      fail(409, 'Die gewählte TES-VL-Menge ist inzwischen nicht mehr verfügbar: ' + item.sourceBe);
    totals.set(k, total);
    return { ...item, article: row.article, articleIndex: row.articleIndex };
  });
}

async function create(query, customer, user, body) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(text(body.requestId)))
    fail(400, 'Anfragekennung fehlt.');
  const prior = (
    await query(`SELECT Id FROM ${documents} WHERE CreatedBy=? AND RequestId=?`, [user, body.requestId])
  ).rows[0];
  const requested = parseLines(body.lines, body.kind);
  if (prior) {
    const stored = await document(query, prior.Id);
    const sameLines =
      stored.lines.length === requested.length &&
      stored.lines.every((p, index) => {
        const item = requested[index];
        return (
          p.SourceBe === item.sourceBe &&
          p.WarehouseId === item.warehouse &&
          p.QuantityKg === item.quantity &&
          p.InternalPurchase === item.internal &&
          Number(p.PurchasePrice) === item.cost &&
          Number(p.SalePrice) === item.price &&
          p.UntilDate === item.until
        );
      });
    if (stored.CustomerId !== customer.id || stored.Kind !== body.kind || !sameLines)
      fail(
        409,
        'Diese Anfragekennung wurde für einen anderen Beleg verwendet. Bitte die Testbelege neu laden.',
      );
    return prior.Id;
  }
  const items = assertAvailable(await availableStock(query), requested);
  const id = await insertDocument(query, body.kind, customer, user, null, body.requestId);
  await writeLines(query, id, items);
  if (body.kind === 'sale') await prepareInternalDocuments(query, id, user);
  return id;
}

async function writeLines(query, id, items) {
  for (const p of items) {
    if (
      p.until &&
      !(await query('SELECT 1 AS ok WHERE CONVERT(date,?)>=CONVERT(date,GETDATE())', [p.until])).rows.length
    )
      fail(400, 'Das Reservierungsende liegt in der Vergangenheit.');
    await query(
      `INSERT INTO ${lines} (DocumentId,InternalPurchase,SourceBe,WarehouseId,ArticleIndex,Article,
      QuantityKg,PurchasePrice,SalePrice,ReserveUntil) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        p.internal,
        p.sourceBe,
        p.warehouse,
        p.articleIndex,
        p.article,
        p.quantity,
        p.cost,
        p.price,
        p.until,
      ],
    );
  }
}

async function editOffer(query, id, body) {
  const offer = await document(query, id);
  if (offer.Kind !== 'offer' || offer.Status !== 0 || offer.CancelledAt)
    fail(409, 'Nur offene Angebote können geändert werden.');
  const previous = offer.lines.map((p) => p.Id).join(',');
  if (body.version !== previous) fail(409, 'Das Angebot wurde inzwischen geändert. Bitte neu laden.');
  const items = assertAvailable(await availableStock(query, id), parseLines(body.lines, 'offer'));
  await query(`DELETE FROM ${lines} WHERE DocumentId=?`, [id]);
  await writeLines(query, id, items);
}

async function acceptOffer(query, offer, user) {
  if (offer.Kind !== 'offer' || offer.CancelledAt) fail(409, 'Dieses Angebot kann nicht übernommen werden.');
  const previous = offer.children.find((child) => child.Kind === 'sale');
  if (previous) return previous.Id;
  assertAvailable(
    await availableStock(query, offer.Id),
    offer.lines.map((p) => ({
      sourceBe: p.SourceBe,
      warehouse: p.WarehouseId,
      quantity: p.QuantityKg,
    })),
  );
  const sale = await insertDocument(
    query,
    'sale',
    { id: offer.CustomerId, name: offer.CustomerName },
    user,
    offer.Id,
  );
  await copyLines(query, offer.Id, sale);
  await prepareInternalDocuments(query, sale, user);
  await query(`UPDATE ${documents} SET Status=2,ConfirmedAt=SYSUTCDATETIME(),ConfirmedBy=? WHERE Id=?`, [
    user,
    offer.Id,
  ]);
  return sale;
}

// A TES receipt identifies a pilot line. It is never stored as an ERP BE or AB.
async function reconcile(query) {
  // CS can carry these two exact references through the normal TES purchase
  // workflow. No guessing by article, price, quantity or creation time.
  await query(`UPDATE l SET TempPurchasePositionId=m.id FROM ${lines} l
    JOIN ${documents} d ON d.Id=l.DocumentId AND d.CompanyId=0 AND d.Kind='purchase'
    CROSS APPLY (SELECT MIN(pp.tbp_id) AS id,COUNT_BIG(*) AS hits FROM BMSApp.tbl_Temp_Bestellung b
      JOIN BMSApp.tbl_Temp_Best_Position pp ON pp.tbp_tb_id=b.tb_id
      JOIN [BMS.TES].dbo.tblKunden k ON k.kd_KdNr=b.tb_supplier_id AND k.kd_InterCompany=1
      WHERE b.tb_company_id=0 AND b.tb_reference=CONCAT('TES-IC-',d.Id)
        AND pp.tbp_comment=CONCAT('TES-IC-POS-',l.Id) AND pp.tbp_article_index=l.ArticleIndex
        AND pp.tbp_amount=l.QuantityKg AND UPPER(pp.tbp_unit)='KG') m
    WHERE l.TempPurchasePositionId IS NULL AND m.hits=1 AND d.CancelledAt IS NULL AND d.ErpBuyerId IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM ${lines} used WHERE used.TempPurchasePositionId=m.id)`);
  // Optional comparison with an existing TES app purchase. CS supplies its app
  // position ID. A header reference alone cannot disambiguate split sales.
  await query(`UPDATE x SET ErpPurchasePositionId=fp.beP_BEposID,ErpSalesPositionId=matched.positionId
    FROM ${lines} x JOIN ${documents} d ON d.Id=x.DocumentId AND d.Kind='purchase' AND d.CompanyId=0
    JOIN BMSApp.tbl_Temp_Best_Position pp ON pp.tbp_id=x.TempPurchasePositionId
    JOIN BMSApp.tbl_Temp_Bestellung b ON b.tb_id=pp.tbp_tb_id AND b.tb_company_id=0 AND b.tb_status=2
    JOIN [BMS.TES].dbo.tblBestellung fb ON fb.be_Bestellindex=b.tb_bestellindex AND fb.be_KdNr=b.tb_supplier_id
    JOIN [BMS.TES].dbo.tblBest_Position fp ON fp.beP_Bestellindex=fb.be_Bestellindex
      AND fp.beP_BEposID=pp.tbp_bms_position_id AND fp.beP_Artikelindex=x.ArticleIndex
      AND fp.beP_Anzahl=x.QuantityKg AND COALESCE(fp.beP_Storno,0)=0
    CROSS APPLY (SELECT MIN(n.auP_ABposID) AS positionId,COUNT_BIG(*) AS matches
      FROM [BMS.TES].dbo.tblAuf_Position n JOIN [BMS.TES].dbo.tblAuftrag h ON h.au_Auftragsindex=n.auP_Auftragsindex
      JOIN [BMS.TES].dbo.tblKunden k ON k.kd_KdNr=h.au_KdNr AND k.kd_InterCompany=1
      WHERE h.au_KdNr=d.ErpBuyerId AND n.auP_BEposID=x.SourceBe AND n.auP_LagerID=x.WarehouseId AND n.auP_Anzahl=x.QuantityKg
        AND fb.be_KdNr<>h.au_KdNr
        AND n.auP_Artikelindex=x.ArticleIndex AND NOT EXISTS (
          SELECT 1 FROM [BMS.TES].dbo.tblRech_Position rp JOIN [BMS.TES].dbo.tblRechnung r ON r.re_RgNummer=rp.reP_RGnummer
          WHERE rp.reP_ABposID=n.auP_ABposID AND r.re_Auftragsstatus=N'Gutschrift' AND COALESCE(r.re_Preisgutschrift,0)=0
        ) AND
        (fp.beP_LiefABnr=n.auP_ABposID OR (h.au_KdReferenz=fb.be_Bestellindex
         AND (NULLIF(LTRIM(RTRIM(fp.beP_LiefABnr)),'') IS NULL OR fp.beP_LiefABnr=h.au_Auftragsindex)))) matched
    WHERE d.CancelledAt IS NULL AND x.ErpSalesPositionId IS NULL AND matched.matches=1`);
  // Only an unambiguous warehouse with sufficient remaining kg can supply the buyer's sale.
  await query(`UPDATE x SET ErpWarehouseId=received.wh FROM ${lines} x
    JOIN ${documents} d ON d.Id=x.DocumentId AND d.CompanyId=0 AND d.Kind='purchase'
    CROSS APPLY (SELECT MIN(v.bePL_LagerID) AS wh,COUNT_BIG(*) AS hits FROM ${testStock}
      WHERE v.[Bestell-Pos]=x.ErpPurchasePositionId AND v.Menge-COALESCE(v.bePR_Anzahl,0)>=x.QuantityKg
        AND UPPER(v.Einheit)='KG') received
    WHERE d.CancelledAt IS NULL AND x.ErpPurchasePositionId IS NOT NULL AND received.hits=1 AND x.ErpWarehouseId IS NULL`);
  await query(`UPDATE d SET Status=2,ConfirmedAt=SYSUTCDATETIME() FROM ${documents} d
    WHERE d.Kind='purchase' AND d.CompanyId=0 AND d.Status=1 AND d.ErpBuyerId IS NOT NULL AND d.CancelledAt IS NULL
      AND NOT EXISTS(SELECT 1 FROM ${lines} x WHERE x.DocumentId=d.Id AND x.ErpWarehouseId IS NULL)`);
  await query(`UPDATE saleLine SET MatchedPurchaseLineId=buyLine.Id,MatchedSaleLineId=counterLine.Id
    FROM ${lines} saleLine JOIN ${documents} sale ON sale.Id=saleLine.DocumentId
    JOIN ${lines} buyLine ON buyLine.ParentLineId=saleLine.Id
    JOIN ${documents} buy ON buy.Id=buyLine.DocumentId AND buy.ParentId=sale.Id AND buy.Kind='purchase'
    JOIN ${lines} counterLine ON counterLine.ParentLineId=buyLine.Id
    JOIN ${documents} cs ON cs.Id=counterLine.DocumentId AND cs.ParentId=buy.Id AND cs.Kind='counterSale'
    WHERE sale.CompanyId=0 AND sale.Kind='sale' AND sale.CancelledAt IS NULL AND buy.Status=2 AND cs.Status=2
      AND saleLine.MatchedSaleLineId IS NULL AND buyLine.SourceBe=counterLine.SourceBe
      AND (buy.ErpBuyerId IS NULL OR buyLine.ErpWarehouseId IS NOT NULL)
      AND buyLine.WarehouseId=counterLine.WarehouseId AND buyLine.QuantityKg=counterLine.QuantityKg`);
}

async function act(query, id, action, user) {
  const doc = await document(query, id);
  if (action === 'accept') return acceptOffer(query, doc, user);
  if (action === 'cancel') {
    if (!kinds.includes(doc.Kind) || doc.Status === 2) fail(409, 'Dieser Beleg ist bereits übernommen.');
    if (
      doc.Kind === 'sale' &&
      (
        await query(
          `SELECT TOP 1 d.Id FROM ${documents} d
      WHERE (d.ParentId=? OR d.ParentId IN (SELECT Id FROM ${documents} WHERE ParentId=?))
        AND (d.Status=2 OR d.ErpBuyerId IS NOT NULL)`,
          [id, id],
        )
      ).rows.length
    )
      fail(409, 'Die interne Beschaffung wurde bereits bestätigt oder zum ERP-Abgleich übergeben.');
    await query(
      `UPDATE ${documents} SET CancelledAt=COALESCE(CancelledAt,SYSUTCDATETIME())
      WHERE Id=? OR ParentId=? OR ParentId IN (SELECT Id FROM ${documents} WHERE ParentId=?)`,
      [id, id, id],
    );
    return id;
  }
  if (doc.CancelledAt) fail(409, 'Dieser Beleg wurde storniert.');
  if (action === 'receipt' && doc.Kind === 'sale') {
    await query(`UPDATE ${documents} SET Status=1 WHERE Id=? AND Status=0`, [id]);
  } else if (action === 'confirm' && ['purchase', 'counterSale', 'sale'].includes(doc.Kind)) {
    if (doc.Kind === 'purchase' && doc.ErpBuyerId && doc.Status !== 2)
      fail(409, 'ERP-Rückmeldung und lokale VL-Zuordnung stehen noch aus.');
    await reconcile(query);
    if (
      doc.Kind === 'sale' &&
      (
        await query(
          `SELECT TOP 1 Id FROM ${lines}
      WHERE DocumentId=? AND InternalPurchase=1 AND MatchedSaleLineId IS NULL`,
          [id],
        )
      ).rows.length
    )
      fail(409, 'Zuerst die interne Bestellung und den zugehörigen Gegenauftrag bestätigen.');
    if (doc.Kind === 'sale' && doc.Status !== 2) {
      const { rows } = await query(
        `SELECT COALESCE(b.ErpPurchasePositionId,l.SourceBe) AS sourceBe,
        COALESCE(b.ErpWarehouseId,l.WarehouseId) AS warehouse,l.QuantityKg AS quantity
        FROM ${lines} l LEFT JOIN ${lines} b ON b.Id=l.MatchedPurchaseLineId WHERE l.DocumentId=?`,
        [id],
      );
      assertAvailable(await availableStock(query, id), rows);
    }
    await query(
      `UPDATE ${documents} SET Status=2,ConfirmedAt=SYSUTCDATETIME(),ConfirmedBy=? WHERE Id=? AND Status<>2`,
      [user, id],
    );
    await reconcile(query);
  } else fail(400, 'Unzulässige Belegaktion.');
  return id;
}

const wrapRead = async (sql, params) => ({ rows: await read(sql, params) });
let running = false;
async function pollReceipts() {
  if (running) return;
  running = true;
  try {
    const pending = await read(`SELECT TOP 1 p.Id FROM ${lines} p JOIN ${documents} b ON b.Id=p.DocumentId
      JOIN ${lines} s ON s.Id=p.ParentLineId
      WHERE b.CompanyId=0 AND b.Kind='purchase' AND b.CancelledAt IS NULL
        AND ((b.Status=1 AND b.ErpBuyerId IS NOT NULL) OR (b.Status=2 AND s.MatchedSaleLineId IS NULL))`);
    if (pending.length) await transaction(reconcile);
  } finally {
    running = false;
  }
}
module.exports = {
  availableStock,
  document,
  transaction,
  create,
  editOffer,
  act,
  reconcile,
  pollReceipts,
  assertAvailable,
  parseLines,
  read,
  wrapRead,
};
