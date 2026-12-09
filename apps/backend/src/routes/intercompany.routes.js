const express = require('express');
const { asyncHandler, createHttpError, sendEnvelope } = require('../utils');
const { requireMandant } = require('../middlewares/mandant.middleware');
const { canUseIntercompanyPilot } = require('../pilot-features');
const { getCustomerAccessScope, loadVisibleCustomer } = require('../db/customer-access');
const {
  createSampleOfferPdf,
  offerXml,
  assembleOfferMail,
  sampleMailContent,
} = require('../options/offer-documents');
const pilot = require('../db/intercompany');

const router = express.Router();
router.use(requireMandant, (req, res, next) => {
  if (!canUseIntercompanyPilot(req.userIdentity, req.database) || req.database.databaseName !== 'BMS.TES')
    throw createHttpError(403, 'Intercompany ist für diesen Benutzer und Mandanten nicht freigegeben.');
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.param('id', (req, res, next, value) => {
  if (!/^[1-9]\d{0,9}$/.test(value) || Number(value) > 2147483647)
    return next(createHttpError(400, 'Ungültige Belegnummer.'));
  next();
});

router.get(
  '/stock',
  asyncHandler(async (req, res) => {
    sendEnvelope(res, { data: await pilot.availableStock(pilot.wrapRead) });
  }),
);
router.get(
  '/documents',
  asyncHandler(async (req, res) => {
    const data = await pilot.read(`SELECT Id,Kind,ParentId,CustomerName,CreatedBy,CreatedAt,Status,CancelledAt
    FROM BMSApp.IntercompanyDocument WHERE CompanyId=0 ORDER BY Id DESC`);
    sendEnvelope(res, { data });
  }),
);
router.get(
  '/documents/:id',
  asyncHandler(async (req, res) => {
    sendEnvelope(res, { data: await pilot.document(pilot.wrapRead, Number(req.params.id)) });
  }),
);
router.post(
  '/documents',
  asyncHandler(async (req, res) => {
    const scope = await getCustomerAccessScope(req.userIdentity, req.database);
    const c = await loadVisibleCustomer(req.database, req.body.customerId, scope);
    if (!c) throw createHttpError(404, 'Kunde im Testmandanten nicht gefunden.');
    const customer = { id: c.kd_KdNR, name: c.kd_Name1 || c.kd_Name2 || c.kd_KdNR };
    const id = await pilot.transaction((query) =>
      pilot.create(query, customer, req.userIdentity.shortCode, req.body),
    );
    sendEnvelope(res, { data: { id } });
  }),
);
router.post(
  '/documents/:id/actions',
  asyncHandler(async (req, res) => {
    const id = await pilot.transaction((query) =>
      pilot.act(query, Number(req.params.id), req.body.action, req.userIdentity.shortCode),
    );
    sendEnvelope(res, { data: { id } });
  }),
);
router.put(
  '/documents/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    await pilot.transaction((query) => pilot.editOffer(query, id, req.body));
    sendEnvelope(res, { data: { id } });
  }),
);

router.post(
  '/documents/:id/erp-receipt',
  asyncHandler(async (req, res) => {
    const buyerId = String(req.body.buyerId || '').trim();
    if (!buyerId || buyerId.length > 50)
      throw createHttpError(400, 'Bitte das interne TES-Kundenkonto der Einkaufsseite angeben.');
    await pilot.transaction(async (query) => {
      const doc = await pilot.document(query, Number(req.params.id));
      if (doc.Kind !== 'purchase' || doc.Status !== 0 || doc.CancelledAt)
        throw createHttpError(409, 'Bestellung nicht im Entwurf.');
      const { rows } = await query(
        `SELECT kd_KdNr FROM [BMS.TES].dbo.tblKunden
      WHERE kd_KdNr=? AND kd_InterCompany=1 AND kd_geloescht=0`,
        [buyerId],
      );
      if (rows.length !== 1)
        throw createHttpError(400, 'Kein eindeutiges aktives Intercompany-Kundenkonto in TES.');
      await query('UPDATE BMSApp.IntercompanyDocument SET Status=1,ErpBuyerId=?,ConfirmedBy=? WHERE Id=?', [
        rows[0].kd_KdNr,
        req.userIdentity.shortCode,
        doc.Id,
      ]);
    });
    sendEnvelope(res, { data: { id: Number(req.params.id) } });
  }),
);
router.post(
  '/documents/:id/erp-link',
  asyncHandler(async (req, res) => {
    const { lineId, purchasePositionId } = req.body;
    if (![lineId, purchasePositionId].every((v) => Number.isSafeInteger(v) && v > 0 && v <= 2147483647))
      throw createHttpError(400, 'Ungültige Positionsnummer.');
    await pilot.transaction(async (query) => {
      const doc = await pilot.document(query, Number(req.params.id));
      const line = doc.lines.find((row) => row.Id === lineId);
      if (doc.Kind !== 'purchase' || doc.Status !== 1 || !doc.ErpBuyerId || doc.CancelledAt || !line)
        throw createHttpError(409, 'Die Zuordnung erfordert eine offene Einkaufsposition.');
      if (line.ErpSalesPositionId && line.TempPurchasePositionId !== purchasePositionId)
        throw createHttpError(409, 'Für diese Position wurde bereits ein ERP-Gegenauftrag ermittelt.');
      if (line.TempPurchasePositionId === purchasePositionId) return;
      const { rows } = await query(
        `SELECT pp.tbp_id FROM BMSApp.tbl_Temp_Best_Position pp
      JOIN BMSApp.tbl_Temp_Bestellung b ON b.tb_id=pp.tbp_tb_id AND b.tb_company_id=0
      JOIN [BMS.TES].dbo.tblKunden k ON k.kd_KdNr=b.tb_supplier_id AND k.kd_InterCompany=1
      WHERE pp.tbp_id=? AND pp.tbp_article_index=? AND pp.tbp_amount=? AND UPPER(pp.tbp_unit)='KG'`,
        [purchasePositionId, line.ArticleIndex, line.QuantityKg],
      );
      if (rows.length !== 1)
        throw createHttpError(
          409,
          'Keine passende interne TES-Bestellposition mit diesem Artikel und dieser Menge.',
        );
      const used = await query(
        'SELECT Id FROM BMSApp.IntercompanyLine WHERE TempPurchasePositionId=? AND Id<>?',
        [purchasePositionId, line.Id],
      );
      if (used.rows.length) throw createHttpError(409, 'Diese Einkaufsposition ist bereits zugeordnet.');
      await query(
        'UPDATE BMSApp.IntercompanyLine SET TempPurchasePositionId=?,ErpPurchasePositionId=NULL,ErpSalesPositionId=NULL,ErpWarehouseId=NULL WHERE Id=?',
        [purchasePositionId, line.Id],
      );
    });
    sendEnvelope(res, { data: { id: Number(req.params.id) } });
  }),
);

// Build the customer view from allowed sales fields before invoking any renderer.
function customerOffer(doc) {
  return {
    customerId: doc.CustomerId,
    customerName: doc.CustomerName,
    currency: 'EUR',
    language: 'de',
    header: {
      issueDate: doc.CreatedAt,
      customerId: doc.CustomerId,
      customerName: doc.CustomerName,
      currency: 'EUR',
    },
    seller: { name: 'TES · Verkaufsseite' },
    senderEmail: 'aussendienst@example.invalid',
    senderName: doc.CreatedBy,
    recipientEmail: 'kunde@example.invalid',
    bmsOfferNumber: 'TES-ANG-' + doc.Id,
    positions: doc.lines.map((p) => ({
      articleIndex: p.ArticleIndex,
      article: p.Article,
      quantity: Number(p.QuantityKg),
      unit: 'KG',
      price: Number(p.SalePrice),
      priceBasis: 1000,
    })),
  };
}

router.get(
  '/documents/:id/confirmation/pdf',
  asyncHandler(async (req, res) => {
    const doc = await pilot.document(pilot.wrapRead, Number(req.params.id));
    if (doc.Kind !== 'sale' || doc.CancelledAt || ![1, 2].includes(doc.Status))
      throw createHttpError(409, 'Bestätigung noch nicht verfügbar.');
    const offer = customerOffer(doc);
    const type = doc.Status === 1 ? 'EB' : 'AB';
    offer.bmsOfferNumber = 'TES-' + type + '-' + doc.Id;
    const pdf = await createSampleOfferPdf(
      offer,
      doc.Status === 1 ? 'MUSTER - Eingangsbestätigung' : 'MUSTER - Auftragsbestätigung',
    );
    res
      .attachment(offer.bmsOfferNumber + '.pdf')
      .type('application/pdf')
      .send(pdf);
  }),
);

router.get(
  '/documents/:id/offer/:format',
  asyncHandler(async (req, res) => {
    const doc = await pilot.document(pilot.wrapRead, Number(req.params.id));
    const format = req.params.format;
    if (doc.Kind !== 'offer' || !['pdf', 'xml', 'eml'].includes(format))
      throw createHttpError(404, 'Angebotsdatei nicht gefunden.');
    const offer = customerOffer(doc);
    const number = offer.bmsOfferNumber;
    res.attachment(number + '.' + format);
    if (format === 'xml') return res.type('application/xml').send(offerXml(offer, number));
    const pdf = await createSampleOfferPdf(offer);
    if (format === 'pdf') return res.type('application/pdf').send(pdf);
    const mail = await assembleOfferMail(offer, {
      number,
      subject: 'Ihr Angebot ' + number,
      pdf,
      isBodyHtml: false,
    });
    res.type('message/rfc822').send(sampleMailContent(mail));
  }),
);
module.exports = { router, customerOffer };
