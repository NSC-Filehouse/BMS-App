const express = require('express');
const config = require('../config');
const { asyncHandler, createHttpError, sendEnvelope } = require('../utils');
const { requireMandant } = require('../middlewares/mandant.middleware');
const {
  requirePilotFeature,
} = require('../middlewares/pilot-feature.middleware');
const {
  runSQLQueryAccess,
  runSQLQuerySqlServer,
  withSqlTransaction,
} = require('../db/access');
const {
  getCustomerAccessScope,
  loadVisibleCustomer,
} = require('../db/customer-access');
const { productAvailabilitySource } = require('../db/product-availability');
const {
  loadTempOrderPlanning,
  getTempOrderPlanningEntry,
} = require('../db/temp-order-planning');
const { normalize, text, uuid, totals, setOfferAmounts, offerDate } = require('../offers/values');
const {
  catalogWhere,
  catalogSelect,
  groupArticles,
} = require('../offers/catalog');
const { loadOfferOptions } = require('../offers/terms');
const { offerDurationOptions, resolveOfferDuration } = require('../offers/duration');
const { loadCustomerDeliveryAddresses } = require('../db/delivery-addresses');
const {
  H,
  P,
  bmsOfferNumberSql,
  headerFields,
  positionFields,
  headerSelect,
  insert,
  read,
} = require('../offers/storage');
const { canViewAllOffers, canEditAllOffers, canRollbackOwnOffer } = require('../offers/read-access');
const { offerRollbackControl, rollbackOffer } = require('../offers/erp-rollback');
const { synchronizeReservations } = require('../offers/reservations');
const { pilotFeaturesForIdentity, canReadProcurement } = require('../pilot-features');
const { procurementSchemaReady, loadOrderProcurement } = require('../db/linked-procurement');
const { includeOrderConfirmation } = require('../offers/confirmed-orders');
const { foreignStockReference, loadForeignStock, assertForeignStockQuantity } = require('../db/foreign-stock-purchase');
const { offerKilogramsPerUnit, canConvertSentOffer, readOfferForOrder, prepareOfferOrder, assertOfferPositionsEditable, loadOfferOrderIds, hasOfferOrderSchema } = require('../offers/order-conversion');
const { hasDelegatedAkiReadAccess } = require('../aki-read-access');
const { isFcaIncoterm } = require('../incoterm');
const { manualOfferMail } = require('../offers/erp-mail');
const { offerMailPreview, customOfferText } = require('../options/offer-documents');
const { queueManualOffer, discardUnsentOfferMail, offerMailSchemaReady, storedPdfSql } = require('../db/option-offer-outbox');
const { usesBmsOfferApi } = require('../offers/bms-offer-api');
const {
  apiPendingStatus, offerErpSchemaReady, queueErpSubmission, loadErpSubmission, retryErpSubmission, recoverErpPdf,
} = require('../offers/erp-submission');
const offerDownloadPdfSql = `h.tag_status IN (2,4,5) AND ${storedPdfSql}`;
const notInterestedSourceStatuses = [2, 3, 4];

const { articleTextPreview, articleTextFields } = require('../db/article-text');
const router = express.Router();
const gate = [requireMandant, requirePilotFeature('offers')];
router.post('/temp-offers/article-texts', ...gate, articleTextPreview('offer'));
const query = async (sql, params = []) => ({
  rows: await runSQLQuerySqlServer(config.sql.database, sql, params),
});
const owner = (req) => req.userIdentity.shortCode || '';
const offerOwnerFilter = (req) => canEditAllOffers(req) ? null : owner(req);
const offerReadOwnerFilter = (req) => canViewAllOffers(req) ? null : owner(req);
const isOwnRejectedOffer = (req, row) => row.status === 3 && !row.bmsOfferNumber
  && canRollbackOwnOffer(req.userIdentity) && text(row.createdBy).toUpperCase() === owner(req).toUpperCase();
function notFound() {
  throw createHttpError(404, 'Angebot nicht gefunden.', {
    code: 'OFFER_NOT_FOUND',
  });
}
function offerId(req) {
  if (
    !/^[1-9]\d*$/.test(String(req.params.id || '')) ||
    Number(req.params.id) > 2147483647
  )
    notFound();
  return Number(req.params.id);
}
function requireVersion(row, version) {
  if (
    !/^0x[0-9a-f]{16}$/i.test(String(version || '')) ||
    row.version.toLowerCase() !== version.toLowerCase()
  ) {
    throw createHttpError(
      409,
      'Das Angebot wurde inzwischen geändert. Bitte neu laden.',
      { code: 'OFFER_VERSION_CONFLICT' },
    );
  }
}
function editable(row) {
  if (![0, 3].includes(row.status))
    throw createHttpError(
      409,
      'Das freigegebene Angebot kann nicht bearbeitet werden. Bitte eine Kopie erstellen.',
      { code: 'OFFER_NOT_EDITABLE' },
    );
}
function pageParams(req) {
  return {
    page: Math.max(
      1,
      Math.min(100000, Math.trunc(Number(req.query.page) || 1)),
    ),
    pageSize: Math.max(
      1,
      Math.min(50, Math.trunc(Number(req.query.pageSize) || 12)),
    ),
  };
}
async function customer(req, id) {
  const scope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: req.method === 'GET' || req.method === 'HEAD' });
  const row = await loadVisibleCustomer(req.database, id, scope);
  if (!row)
    throw createHttpError(404, 'Kunde nicht gefunden oder nicht berechtigt.', {
      code: 'CUSTOMER_NOT_FOUND',
    });
  return row;
}
const language = (req) =>
  String(req.header('x-lang') || 'de').toLowerCase() === 'en' ? 'en' : 'de';
router.get(
  '/temp-offers/meta',
  ...gate,
  asyncHandler(async (req, res) =>
    sendEnvelope(res, {
      data: { ...await loadOfferOptions(req.database, language(req)), duration: offerDurationOptions(req.database) },
    }),
  ),
);
router.get(
  '/temp-offers/customer-defaults/:customerId',
  ...gate,
  asyncHandler(async (req, res) => {
    const c = await customer(req, text(req.params.customerId, 10));
    const contacts = await runSQLQueryAccess(
      req.database,
      `SELECT kdA_lfdNR AS id,LTRIM(RTRIM(CONCAT(kdA_Anrede,N' ',kdA_Vorname,N' ',kdA_Name))) AS name,kdA_Position AS position,kdA_eMail AS email,kdA_Ranking AS ranking FROM dbo.tblKun_Ansprech WHERE kdA_KdNR=? ORDER BY ISNULL(kdA_Ranking,9),kdA_Name,kdA_Vorname`,
      [c.kd_KdNR],
    );
    const options = await loadOfferOptions(req.database, language(req));
    const addresses = await loadCustomerDeliveryAddresses(
      req.database,
      c.kd_KdNR,
    );
    const defaultContact = [1, 2, 3]
      .map((rank) =>
        contacts.find(
          (c) =>
            Number(c.ranking) === rank && c.id && String(c.name || '').trim(),
        ),
      )
      .find(Boolean);
    sendEnvelope(res, {
      data: {
        customerId: c.kd_KdNR,
        customerName: c.kd_Name1 || c.kd_Name2 || '',
        customerAddress: [
          c.kd_Strasse,
          [c.kd_PLZ, c.kd_Ort].filter(Boolean).join(' '),
          c.kd_LK,
        ]
          .filter(Boolean)
          .join('\n'),
        contacts,
        defaultContactId: defaultContact?.id || null,
        defaultContact: defaultContact?.name || '',
        deliveryAddresses: addresses,
        paymentId: c.kd_Zahltext || null,
        paymentText:
          options.payments.find((p) => Number(p.id) === Number(c.kd_Zahltext))
            ?.text || '',
      },
    });
  }),
);
router.get(
  '/temp-offers/article-groups',
  ...gate,
  asyncHandler(async (req, res) => {
    const where = catalogWhere(req.query);
    const { page, pageSize } = pageParams(req);
    const rows = await runSQLQueryAccess(
      req.database,
      catalogSelect + ' WHERE ' + where.sql,
      where.params,
    );
    const groups = groupArticles(rows);
    sendEnvelope(res, {
      data: groups.slice((page - 1) * pageSize, page * pageSize),
      meta: {
        page,
        pageSize,
        total: groups.length,
        totalArticles: rows.length,
      },
    });
  }),
);
router.get(
  '/temp-offers/articles',
  ...gate,
  asyncHandler(async (req, res) => {
    const where = catalogWhere(req.query);
    const { page, pageSize } = pageParams(req);
    const count = await runSQLQueryAccess(
      req.database,
      'SELECT COUNT(*) AS total FROM dbo.tblArt_Artikel a WHERE ' + where.sql,
      where.params,
    );
    const rows = await runSQLQueryAccess(
      req.database,
      catalogSelect +
        ' WHERE ' +
        where.sql +
        ' ORDER BY a.agA_Artikelname,a.agA_Artikelindex OFFSET ? ROWS FETCH NEXT ? ROWS ONLY',
      [...where.params, (page - 1) * pageSize, pageSize],
    );
    sendEnvelope(res, {
      data: rows,
      meta: { page, pageSize, total: count[0].total },
    });
  }),
);
router.get(
  '/temp-offers/articles/:articleIndex/stock',
  ...gate,
  asyncHandler(async (req, res) => {
    const rows = await runSQLQueryAccess(
      req.database,
      `SELECT [Bestell-Pos] AS beNumber,[bePL_LagerID] AS warehouseId,[Lagerort] AS warehouse,
    [Menge] AS amount,[bePR_Anzahl] AS reserved,[bePR_reserviertVon] AS reservedBy,[Einheit] AS unit FROM ${productAvailabilitySource('v')} WHERE beP_Artikelindex=?`,
      [text(req.params.articleIndex, 50)],
    );
    const planning = await loadTempOrderPlanning({
      companyId: req.database.firmaId,
      keys: rows,
    });
    sendEnvelope(res, {
      data: rows.map((p) => ({
        ...p,
        available: Math.max(
          Number(p.amount) -
            Number(p.reserved || 0) -
            getTempOrderPlanningEntry(planning, p.beNumber, p.warehouseId)
              .totalAmountKg,
          0,
        ),
      })),
    });
  }),
);

router.get(
  '/temp-offers',
  ...gate,
  asyncHandler(async (req, res) => {
    const { page, pageSize } = pageParams(req);
    const params = [req.database.firmaId];
    const clauses = ['h.tag_company_id=?'];
    const canViewAll = canViewAllOffers(req);
    const ownerScope = canViewAll && req.query.ownerScope !== 'mine' ? 'all' : 'mine';
    const requestedOwner = ownerScope === 'mine' ? owner(req) : null;
    if (requestedOwner !== null) {
      clauses.push('h.tag_created_by=?');
      params.push(requestedOwner);
    }
    if (req.query.customerId) {
      clauses.push('h.tag_customer_id=?');
      params.push(text(req.query.customerId, 10));
    }
    if (['3m', '6m'].includes(req.query.scope)) {
      clauses.push(
        'h.tag_created_at >= DATEADD(MONTH,?,CONVERT(date,GETDATE()))',
      );
      params.push(req.query.scope === '3m' ? -3 : -6);
    } else if (req.query.scope === 'year') {
      const year = Number(req.query.year);
      if (!Number.isInteger(year) || year < 1900 || year > 2100)
        throw createHttpError(400, 'Ungültiges Jahr.', {
          code: 'INVALID_OFFER',
        });
      clauses.push(
        'h.tag_created_at>=DATEFROMPARTS(?,1,1) AND h.tag_created_at<DATEFROMPARTS(?,1,1)',
      );
      params.push(year, year + 1);
    }
    const namedStatus = { draft: 0, rework: 3 };
    const replies = { accepted: 'accepted', counter: 'counter', declined: 'declined' };
    if (req.query.status === 'declined') clauses.push('h.tag_status=5');
    else if (Object.hasOwn(replies, req.query.status)) {
      clauses.push('h.tag_status<>5 AND EXISTS (SELECT 1 FROM BMSApp.OfferCustomerReply r WHERE r.Id=h.tag_customer_reply_id AND r.Kind=?)');
      params.push(replies[req.query.status]);
    } else if (req.query.status === 'sent') clauses.push(`h.tag_status IN (1,2,${apiPendingStatus})`);
    else if (Object.hasOwn(namedStatus, req.query.status)) {
      clauses.push('h.tag_status=?');
      params.push(namedStatus[req.query.status]);
    } else if (/^[0-5]$/.test(req.query.status)) {
      clauses.push('h.tag_status=?');
      params.push(Number(req.query.status));
    }
    if (req.query.period === 'today')
      clauses.push(
        "h.tag_created_at >= CONVERT(datetime2,CONVERT(date,SYSDATETIMEOFFSET() AT TIME ZONE 'W. Europe Standard Time')) AT TIME ZONE 'W. Europe Standard Time' AT TIME ZONE 'UTC'",
      );
    if (req.query.period === 'week')
      clauses.push(
        "h.tag_created_at >= DATEADD(DAY,-(DATEDIFF(DAY,CONVERT(date,'19000101',112),CONVERT(date,GETDATE()))%7),CONVERT(date,GETDATE()))",
      );
    const search = text(req.query.q, 200);
    if (search) {
      const like = `%${search.replace(/[\[\]%_]/g, (c) => `[${c}]`)}%`;
      clauses.push(
        `(CONCAT(h.tag_customer_name,N' ',h.tag_customer_reference,N' ',h.tag_internal_note,N' ',CASE WHEN h.tag_status=5 THEN N'Kunde hat kein Interesse Customer is not interested' ELSE (SELECT CASE r.Kind WHEN 'accepted' THEN N'Angebot angenommen Offer accepted' WHEN 'counter' THEN N'Gegenangebot erhalten Counteroffer received' END FROM BMSApp.OfferCustomerReply r WHERE r.Id=h.tag_customer_reply_id) END,N' ',${bmsOfferNumberSql},N' AN-',h.tag_id) LIKE ? OR EXISTS(SELECT 1 FROM ${P} p WHERE p.tagp_offer_id=h.tag_id AND CONCAT(p.tagp_article,N' ',p.tagp_article_index) LIKE ?))`,
      );
      params.push(like, like);
    }
    const where = clauses.join(' AND ');
    const count = (
      await query(`SELECT COUNT(*) AS total FROM ${H} h WHERE ${where}`, params)
    ).rows[0].total;
    const rows = (
      await query(
        `SELECT ${headerSelect} FROM ${H} h WHERE ${where}
          ORDER BY CASE WHEN h.tag_customer_reply_id IS NOT NULL OR h.tag_status=5 THEN COALESCE(h.tag_modified_at,h.tag_created_at) ELSE h.tag_created_at END DESC,
                   h.tag_id DESC OFFSET ? ROWS FETCH NEXT ? ROWS ONLY`,
        [...params, (page - 1) * pageSize, pageSize],
      )
    ).rows;
    if (rows.length) {
      await includeOrderConfirmation(req.database, rows);
      const awaitingPdf = rows.filter((row) => row.status === apiPendingStatus && row.bmsOfferNumber);
      if (awaitingPdf.length && await offerErpSchemaReady(query)) {
        const states = (await query(
          `SELECT TempOfferId AS id, State AS erpState FROM [BMSApp].[OfferErpSubmission]
           WHERE TempOfferId IN (${awaitingPdf.map(() => '?').join(',')})`,
          awaitingPdf.map((row) => row.id),
        )).rows;
        const statesById = new Map(states.map(({ id, erpState }) => [id, erpState]));
        awaitingPdf.forEach((row) => { row.erpState = statesById.get(row.id) ?? null; });
      }
      const lines = (
        await query(
          `SELECT tagp_offer_id AS offerId,tagp_article AS article,tagp_quantity AS quantity,tagp_unit AS unit,tagp_price AS price,tagp_price_basis AS priceBasis FROM ${P} WHERE tagp_offer_id IN (${rows.map(() => '?').join(',')}) ORDER BY tagp_line_no`,
          rows.map((r) => r.id),
        )
      ).rows;
      rows.forEach((r) => {
        r.positions = lines.filter((p) => p.offerId === r.id);
        r.totalAmount = totals(r.positions, 0, 0).netAmount;
        r.currency = 'EUR';
      });
    }
    sendEnvelope(res, { data: rows, meta: { page, pageSize, total: count, canViewAll, ownerScope } });
  }),
);
router.get(
  '/temp-offers/:id/order-draft',
  ...gate,
  asyncHandler(async (req, res) => {
    const offer = await readOfferForOrder(query, req, offerId(req), offerOwnerFilter(req));
    await customer(req, offer.customerId);
    const draft = await prepareOfferOrder(req, offer);
    if (req.query?.preparePurchases === '1' && draft.positions.some((position) => position.requiresPurchase)) {
      if (!pilotFeaturesForIdentity(req.userIdentity, { mandant: req.database, readOnly: false }).linkedProcurement) {
        throw createHttpError(403, 'Für diesen Auftrag fehlt Bestand. Bitte die Beschaffung durch einen berechtigten Mitarbeiter veranlassen.', { code: 'PROCUREMENT_REQUIRED' });
      }
      if (!await procurementSchemaReady()) throw createHttpError(503, 'Die Datenbank muss für die Auftragsbeschaffung aktualisiert werden.', { code: 'PROCUREMENT_SCHEMA_MISSING' });
    }
    sendEnvelope(res, { data: draft });
  }),
);

async function sendStoredOfferPdf(req, res, id) {
  const ownerFilter = offerReadOwnerFilter(req);
  const [row] = (await query(`
    SELECT h.tag_offer_pdf AS pdf, ${bmsOfferNumberSql} AS number
    FROM ${H} h WHERE h.tag_id=? AND h.tag_company_id=?
      ${ownerFilter === null ? '' : 'AND h.tag_created_by=?'} AND ${offerDownloadPdfSql}
  `, [id, req.database.firmaId, ...(ownerFilter === null ? [] : [ownerFilter])])).rows;
  if (!row) throw createHttpError(404, 'Die Angebots-PDF liegt noch nicht vor.', { code: 'OFFER_PDF_NOT_READY' });
  const name = String(row.number).trim().replace(/[^a-z0-9._-]/gi, '_');
  res.set({
    'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="Angebot-${name}.pdf"`,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
  }).send(row.pdf);
}

router.get('/temp-offers/:id/pdf', ...gate, asyncHandler(async (req, res) => {
  const id = offerId(req);
  if (!await offerMailSchemaReady()) notFound();
  await sendStoredOfferPdf(req, res, id);
}));

router.post('/temp-offers/:id/pdf/retry', ...gate, asyncHandler(async (req, res) => {
  const id = offerId(req);
  if (!await offerMailSchemaReady()) notFound();
  await recoverErpPdf(req.database, id, offerOwnerFilter(req));
  await sendStoredOfferPdf(req, res, id);
}));

router.get(
  '/temp-offers/:id',
  ...gate,
  asyncHandler(async (req, res) => {
    const row = await read(
      query,
      offerId(req),
      req.database.firmaId,
      offerReadOwnerFilter(req),
    );
    if (!row) notFound();
    const ownOffer = text(row.createdBy).toUpperCase() === owner(req).toUpperCase();
    if (req.database.readOnly || (offerOwnerFilter(req) !== null && !ownOffer)
      || !pilotFeaturesForIdentity(req.userIdentity, { readOnly: false, mandant: req.database }).offers) row.readOnly = true;
    let failedBeforeMail = false;
    if (Number(row.status) !== 0 && await offerMailSchemaReady()) {
      const [state] = (await query(`
        SELECT CASE WHEN ${offerDownloadPdfSql} THEN 1 ELSE 0 END AS pdfReady,
          q.Status AS mailStatus, CASE WHEN q.OptionPositionId IS NOT NULL OR q.StockPositionKey IS NOT NULL THEN 1 ELSE 0 END AS generated,
          CASE WHEN q.MailServiceId IS NULL AND q.SentAt IS NULL THEN 1 ELSE 0 END AS noMailSubmission
        FROM ${H} h LEFT JOIN BMSApp.OptionOfferMailOutbox q ON q.TempOfferId=h.tag_id AND q.CompanyId=h.tag_company_id
        WHERE h.tag_id=? AND h.tag_company_id=?
      `, [row.id, req.database.firmaId])).rows;
      row.pdfReady = Number(state?.pdfReady) === 1;
      row.mailStatus = state?.mailStatus ?? null;
      row.generated = Number(state?.generated) === 1;
      failedBeforeMail = row.mailStatus === 'failed' && Number(state?.noMailSubmission) === 1;
    }
    if ((config.offerApi.enabled || row.status === apiPendingStatus || (row.generated && isOwnRejectedOffer(req, row)))
      && row.status !== 0 && await offerErpSchemaReady(query)) {
      row.erpSubmission = await loadErpSubmission(row.id);
    }
    if (canReadProcurement(req.userIdentity, req.database) && (!row.readOnly || hasDelegatedAkiReadAccess(req.userIdentity))
      && await hasOfferOrderSchema(query)) {
      const ids = await loadOfferOrderIds(query, row.id, req.database.firmaId);
      const linkedSchema = ids.length > 0 && await procurementSchemaReady();
      row.orders = await Promise.all(ids.map(async (id) => {
        const procurement = linkedSchema ? await loadOrderProcurement(id, req.database.firmaId) : null;
        return { id, procurementStatus: procurement?.status ?? null };
      }));
    }
    await includeOrderConfirmation(req.database, [row]);
    if (row.customerReply === 'counter' && row.status !== 5) {
      [row.counterOffer] = (await query(`SELECT r.PricePerTonne AS price, r.QuantityKg AS quantity, r.Comment AS comment
        FROM BMSApp.OfferCustomerReply r JOIN ${H} h ON h.tag_customer_reply_id=r.Id AND h.tag_id=r.TempOfferId
        WHERE h.tag_id=? AND h.tag_company_id=?`, [row.id, req.database.firmaId])).rows;
    }
    row.canConvertSentOffer = !row.readOnly && canConvertSentOffer(req, row);
    row.canMarkNotInterested = !row.readOnly && (ownOffer || row.canConvertSentOffer) && !row.orders?.length && notInterestedSourceStatuses.includes(row.status);
    row.canDeleteRejectedOffer = !row.readOnly && row.generated === true && failedBeforeMail
      && !row.orders?.length && isOwnRejectedOffer(req, row) && row.erpSubmission?.rejectedBeforeCreation === true;
    row.erpRollback = await offerRollbackControl(query, req, row);
    sendEnvelope(res, { data: row });
  }),
);

router.post(
  '/temp-offers/:id/not-interested',
  ...gate,
  asyncHandler(async (req, res) => {
    const id = offerId(req);
    const companyId = req.database.firmaId;
    const createdBy = owner(req);
    const row = await withSqlTransaction(config.sql.database, async ({ query: tx }) => {
      const current = await read(tx, id, companyId, offerOwnerFilter(req), true);
      if (!current || (text(current.createdBy).toUpperCase() !== createdBy.toUpperCase() && !canConvertSentOffer(req, current))) notFound();
      requireVersion(current, req.body?.version);
      await assertOfferPositionsEditable(tx, id);
      if (!notInterestedSourceStatuses.includes(current.status)) {
        throw createHttpError(409, 'Der Angebotsstatus kann nicht auf „Kunde hat kein Interesse“ geändert werden.', {
          code: 'OFFER_NOT_ELIGIBLE',
        });
      }
      const [updated] = (await tx(`
        UPDATE ${H} SET tag_status=5,tag_customer_reply_id=NULL,tag_modified_at=SYSUTCDATETIME(),tag_modified_by=?
        OUTPUT inserted.tag_status AS status, CONVERT(varchar(18),inserted.tag_version,1) AS version
        WHERE tag_id=? AND tag_company_id=?
      `, [createdBy, id, companyId])).rows;
      return updated;
    });
    sendEnvelope(res, { data: row });
  }),
);

async function save(req) {
  const { header, positions } = normalize(req.body);
  positions.forEach((position, index) => {
    const fields = articleTextFields(req.body.positions[index]);
    position.description = fields.articleText;
    position.articleTextOriginal = fields.articleTextOriginal;
  });
  const c = await customer(req, header.customerId);
  header.customerId = c.kd_KdNR;
  header.language = language(req);
  header.currency = 'EUR';
  header.customerName = text(
    req.body.customerName || c.kd_Name1 || c.kd_Name2,
    255,
  );
  header.customerAddress = [
    c.kd_Strasse,
    [c.kd_PLZ, c.kd_Ort].filter(Boolean).join(' '),
    c.kd_LK,
  ]
    .filter(Boolean)
    .join('\n');
  if (header.contactId) {
    const contact = (
      await runSQLQueryAccess(
        req.database,
        `SELECT kdA_lfdNR AS id, kdA_Abt AS department, LOWER(kdA_SprachID) AS language,
          LTRIM(RTRIM(CONCAT(kdA_Anrede,N' ',kdA_Vorname,N' ',kdA_Name))) AS name
          FROM dbo.tblKun_Ansprech WHERE kdA_lfdNR=? AND kdA_KdNR=?`,
        [header.contactId, header.customerId],
      )
    )[0];
    if (!contact)
      throw createHttpError(
        400,
        'Ansprechpartner gehört nicht zum gewählten Kunden.',
        { code: 'INVALID_OFFER_CONTACT' },
      );
    header.contact = text(contact.name, 50);
    header.department = text(contact.department, 50) || null;
    if (['de', 'en'].includes(contact.language)) header.language = contact.language;
  } else {
    header.contact = '';
  }
  const options = await loadOfferOptions(req.database, language(req));
  const paymentId = header.specialPaymentCondition
    ? header.paymentId
    : Number(c.kd_Zahltext) || header.paymentId;
  const payment = options.payments.find(
    (p) => Number(p.id) === Number(paymentId),
  );
  if (paymentId && !payment)
    throw createHttpError(
      400,
      'Bitte eine gültige Zahlungsbedingung auswählen.',
      { code: 'INVALID_OFFER' },
    );
  header.paymentId = payment?.id || null;
  header.paymentText = payment?.text || '';
  const packaging = options.packagingTypes.find(
    (p) => Number(p.id) === Number(header.packagingId),
  );
  if (!packaging)
    throw createHttpError(400, 'Bitte eine Verpackungsart auswählen.', {
      code: 'INVALID_OFFER',
    });
  header.packagingId = packaging.id;
  header.packaging = packaging.text;
  const incoterm = options.incoterms.find(
    (p) => Number(p.id) === Number(header.deliveryTermsId),
  );
  if (!incoterm)
    throw createHttpError(400, 'Bitte eine Lieferbedingung auswählen.', {
      code: 'INVALID_OFFER',
    });
  header.deliveryTermsId = incoterm.id;
  header.deliveryTerms = incoterm.text;
  requireFcaLoadingLocation(header);
  if (header.deliveryAddressManual || isFcaIncoterm(header.deliveryTerms))
    header.deliveryAddressId = null;
  else if (header.deliveryAddressId) {
    const addresses = await loadCustomerDeliveryAddresses(
      req.database,
      header.customerId,
    );
    const address = addresses.find(
      (a) => Number(a.id) === Number(header.deliveryAddressId),
    );
    if (!address)
      throw createHttpError(
        400,
        'Lieferadresse gehört nicht zum gewählten Kunden.',
        { code: 'INVALID_OFFER' },
      );
    header.deliveryAddress = address.text;
  } else header.deliveryAddress = '';
  const foreignStocks = new Map();
  for (const position of positions.filter(p => p.foreignStock)) {
    if (position.reserve || position.optionPositionId) throw createHttpError(400, 'Für fremde VL-Ware bitte ein Angebot ohne Reservierung erstellen.');
    const source = foreignStockReference(position.foreignStock);
    const key = JSON.stringify(source);
    if (!foreignStocks.has(key)) foreignStocks.set(key, { stock: await loadForeignStock(req, source), amount: 0 });
    const { stock, amount } = foreignStocks.get(key);
    const kg = offerKilogramsPerUnit(position.unit);
    const requested = amount + Number(position.quantity) * kg;
    assertForeignStockQuantity(stock, kg ? requested : 0);
    foreignStocks.set(key, { stock, amount: requested });
    position.foreignStock = key;
    position.sourceBeNumber = null;
    position.sourceSupplierId = null;
  }
  const indexes = [...new Set(positions.map((p) => p.articleIndex))];
  const masters = await runSQLQueryAccess(
    req.database,
    `SELECT agA_Artikelindex AS articleIndex,COALESCE(NULLIF(agA_Artikelname,N''),agA_Artikelindex) AS article FROM dbo.tblArt_Artikel WHERE COALESCE(agA_Deaktiv,0)=0 AND agA_Artikelindex IN (${indexes.map(() => '?').join(',')})`,
    indexes,
  );
  for (const p of positions) {
    const master = masters.find((m) => m.articleIndex === p.articleIndex);
    if (!master)
      throw createHttpError(400, `Artikel ${p.articleIndex} ist nicht aktiv.`, {
        code: 'OFFER_ARTICLE_INACTIVE',
      });
    p.masterArticle = master.article;
  }
  req.offerCustomerId = header.customerId;
  return withSqlTransaction(config.sql.database, async ({ query: tx }) => {
    let id = req.params.id ? offerId(req) : null;
    let old = null;
    if (id) {
      old = await read(tx, id, req.database.firmaId, offerOwnerFilter(req), true);
      if (!old) notFound();
      editable(old);
      requireVersion(old, req.body.version);
      await assertOfferPositionsEditable(tx, id);
      header.offerDate = old.offerDate ? new Date(old.offerDate).toISOString().slice(0, 10) : null;
      Object.assign(header, resolveOfferDuration(req.database, header.offerDate, req.body, old));
      const oldPositionsByKey = new Map(old.positions.map(position => [position.lineKey.toLowerCase(), position]));
      for (const position of positions) {
        const previous = oldPositionsByKey.get(position.lineKey.toLowerCase());
        if (previous?.articleIndex.toLowerCase() === position.articleIndex.toLowerCase()) {
          position.optionPositionId = previous.optionPositionId;
          position.description ??= previous.description;
          position.articleTextOriginal = previous.articleTextOriginal ?? position.articleTextOriginal;
        }
      }
    } else {
      if (!uuid(req.body.clientRequestId))
        throw createHttpError(400, 'Ungültige Vorgangskennung.', {
          code: 'INVALID_OFFER_REQUEST_ID',
        });
      const replay = (
        await tx(
          `SELECT tag_id AS id FROM ${H} WITH (UPDLOCK,HOLDLOCK) WHERE tag_company_id=? AND tag_created_by=? AND tag_client_request_id=?`,
          [req.database.firmaId, owner(req), req.body.clientRequestId],
        )
      ).rows[0];
      if (replay) return read(tx, replay.id, req.database.firmaId, owner(req));
      const copySourceId = Number(req.body.copySourceId) || null;
      if (
        copySourceId &&
        !(await read(tx, copySourceId, req.database.firmaId, offerOwnerFilter(req)))
      )
        notFound();
      header.offerDate = offerDate();
      Object.assign(header, resolveOfferDuration(req.database, header.offerDate, req.body));
      const result = await insert(tx, H, headerFields, header, {
        tag_company_id: req.database.firmaId,
        tag_created_by: owner(req),
        tag_modified_by: owner(req),
        tag_client_request_id: req.body.clientRequestId,
        tag_copy_source_id: copySourceId,
      });
      id = result.rows[0].tag_id;
    }
    await synchronizeReservations(tx, req, id, old?.positions || [], positions, old?.createdBy);
    if (old) {
      const entries = Object.entries(headerFields);
      await tx(
        `UPDATE ${H} SET ${entries.map(([, col]) => `[${col}]=?`).join(',')},tag_modified_by=?,tag_modified_at=SYSUTCDATETIME(),tag_status=0,tag_return_comment=NULL WHERE tag_id=?`,
        [...entries.map(([key]) => header[key] ?? null), owner(req), id],
      );
      await tx(`DELETE FROM ${P} WHERE tagp_offer_id=?`, [id]);
    }
    for (const p of positions)
      await insert(tx, P, positionFields, p, {
        tagp_offer_id: id,
        tagp_reservation_version: p.reservationVersion
          ? Buffer.from(p.reservationVersion.slice(2), 'hex')
          : null,
      });
    return read(tx, id, req.database.firmaId, offerOwnerFilter(req));
  });
}
router.post(
  '/temp-offers',
  ...gate,
  asyncHandler(async (req, res) =>
    sendEnvelope(res, { status: 201, data: await save(req) }),
  ),
);
router.put(
  '/temp-offers/:id',
  ...gate,
  asyncHandler(async (req, res) =>
    sendEnvelope(res, { data: await save(req) }),
  ),
);
function requireFcaLoadingLocation(offer) {
  if (isFcaIncoterm(offer.deliveryTerms) && !offer.deliveryAddress?.trim()) {
    throw createHttpError(400, 'Bitte die vollständige Adresse des Ladeorts eingeben.', {
      code: 'INVALID_OFFER',
    });
  }
}

router.post('/temp-offers/:id/mail-preview', ...gate, asyncHandler(async (req, res) => {
  const current = await read(query, offerId(req), req.database.firmaId, offerOwnerFilter(req));
  if (!current) notFound();
  requireVersion(current, req.body?.version);
  editable(current);
  await customer(req, current.customerId);
  const mail = await manualOfferMail(req, current, language(req));
  res.set('Cache-Control', 'private, no-store');
  sendEnvelope(res, { data: [offerMailPreview(mail)] });
}));
router.post(
  '/temp-offers/:id/release',
  ...gate,
  asyncHandler(async (req, res) => {
    const row = await withSqlTransaction(
      config.sql.database,
      async ({ query: tx }) => {
        const current = await read(
          tx,
          offerId(req),
          req.database.firmaId,
          offerOwnerFilter(req),
          true,
        );
        if (!current) notFound();
        requireVersion(current, req.body?.version);
        editable(current);
        requireFcaLoadingLocation(current);
        const recipientCustomer = await customer(req, current.customerId);
        const indexes = [
          ...new Set(current.positions.map((p) => p.articleIndex)),
        ];
        const active = await runSQLQueryAccess(
          req.database,
          `SELECT agA_Artikelindex FROM dbo.tblArt_Artikel WHERE COALESCE(agA_Deaktiv,0)=0 AND agA_Artikelindex IN (${indexes.map(() => '?').join(',')})`,
          indexes,
        );
        if (active.length !== indexes.length)
          throw createHttpError(
            400,
            'Mindestens ein Artikel ist inzwischen inaktiv. Bitte das Angebot bearbeiten.',
            { code: 'OFFER_ARTICLE_INACTIVE' },
          );
        const mail = await manualOfferMail(req, current, language(req));
        mail.mailText = customOfferText(req.body?.mailText);
        mail.customerCountry = text(recipientCustomer.kd_LK);
        mail.erpApi = usesBmsOfferApi(req.database.shortName);
        setOfferAmounts(current, current.positions);
        await queueErpSubmission(tx, req.database, current.id, mail, current, current.positions);
        await queueManualOffer(tx, mail, current.id, current.createdBy);
        await tx(
          `UPDATE ${H} SET tag_status=${mail.erpApi ? apiPendingStatus : 1},tag_offer_pdf=NULL,[BMS_Angebotsnummer]=NULL,tag_bms_offer_number=NULL,tag_language=?,
            tag_contact_id=?,tag_contact=?,tag_department=?,tag_sales_rep=?,tag_currency=N'EUR',
            tag_net_amount=?,tag_discount_percent=?,tag_discount_amount=?,tag_subtotal=?,
            tag_released_at=SYSUTCDATETIME(),tag_modified_at=SYSUTCDATETIME(),tag_modified_by=? WHERE tag_id=?`,
          [mail.language, mail.contactId, mail.contactName, mail.contactDepartment ?? null, mail.senderCode,
            current.netAmount, current.discountPercent, current.discountAmount, current.subtotal,
            owner(req), current.id],
        );
        return {
          ...await read(tx, current.id, req.database.firmaId, offerOwnerFilter(req)), mailStatus: 'pending', pdfReady: false,
          ...(mail.erpApi ? { erpSubmission: { state: 'pending', warnings: [] } } : {}),
        };
      },
    );
    sendEnvelope(res, { data: row });
  }),
);
router.post(
  '/temp-offers/:id/erp-retry',
  ...gate,
  asyncHandler(async (req, res) => {
    const id = offerId(req);
    await withSqlTransaction(config.sql.database, async ({ query: tx }) => {
      const current = await read(tx, id, req.database.firmaId, offerOwnerFilter(req), true);
      if (!current) notFound();
      requireVersion(current, req.body?.version);
      if (!await retryErpSubmission(tx, req.database, id)) {
        throw createHttpError(409, 'Für dieses Angebot kann der BMS-Vorgang derzeit nicht fortgesetzt werden.', {
          code: 'OFFER_API_RETRY_UNAVAILABLE',
        });
      }
    });
    sendEnvelope(res, { data: { queued: true } });
  }),
);
router.delete(
  '/temp-offers/:id/erp-rollback',
  ...gate,
  asyncHandler(async (req, res) => {
    await rollbackOffer(req, offerId(req), offer => requireVersion(offer, req.body?.version));
    sendEnvelope(res, { data: { deleted: true } });
  }),
);
router.delete(
  '/temp-offers/:id',
  ...gate,
  asyncHandler(async (req, res) => {
    await withSqlTransaction(config.sql.database, async ({ query: tx }) => {
      const row = await read(
        tx,
        offerId(req),
        req.database.firmaId,
        offerOwnerFilter(req),
        true,
      );
      if (!row) notFound();
      editable(row);
      requireVersion(row, req.body?.version);
      await assertOfferPositionsEditable(tx, row.id);
      const allowRejectedSource = isOwnRejectedOffer(req, row) && await offerErpSchemaReady(tx)
        && (await loadErpSubmission(row.id, { query: tx, lock: true }))?.rejectedBeforeCreation === true;
      await discardUnsentOfferMail(tx, row.id, { allowRejectedSource });
      await synchronizeReservations(tx, req, row.id, row.positions, [], row.createdBy);
      await tx(`DELETE FROM ${P} WHERE tagp_offer_id=?`, [row.id]);
      await tx(`DELETE FROM ${H} WHERE tag_id=?`, [row.id]);
    });
    sendEnvelope(res, { data: { deleted: true } });
  }),
);
module.exports = router;
