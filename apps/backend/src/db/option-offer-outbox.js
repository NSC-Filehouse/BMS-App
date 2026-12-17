const { MailServiceClient } = require('@filehouse/mailservice-client');
const config = require('../config');
const { localRecordFilter, markLocalRecord } = require('./local-test-records');
const { mailForTransport } = require('../local-test-policy');
const logger = require('../logger');
const { runSQLQuerySqlServer, withSqlTransaction } = require('./access');
const { berlinDate } = require('../options/read');
const { readTempOfferDocument, assembleOfferMail, singleEmail } = require('../options/offer-documents');
const { loadGeneratedOfferHeaders, createGeneratedTempOffer } = require('../offers/erp-mail');
const { H, P, bmsOfferNumberSql, dbIdentifier } = require('../offers/storage');
const { getUserIdentityByShortCode } = require('./users');
const { parseMandantAddressMap } = require('../mail/order-mail');
const { createHttpError } = require('../utils');
const { apiPendingStatus, offerErpSendEnabled } = require('../offers/erp-submission');
const { usesBmsOfferApi } = require('../offers/bms-offer-api');

const FRUPACK_GERMANY_COMPANY_ID = 3;
const ML_POLYMER_COMPANY_ID = 5;
const CUSTOMER_MAIL_COMPANY_IDS = [FRUPACK_GERMANY_COMPANY_ID, ML_POLYMER_COMPANY_ID];
const outbox = 'BMSApp.OptionOfferMailOutbox';
const documents = 'BMSApp.OptionOfferDocument';
const mandant = dbIdentifier(config.sql.tables.mandant);
const mandantId = dbIdentifier(config.sql.columns.firmaId);
const run = (query, params) => runSQLQuerySqlServer(config.sql.database, query, params);

function optionOfferMailEnabled() {
  return Boolean(config.optionOfferMail.enabled && config.mailService.enabled && config.mailService.baseAddress && config.mailService.apiKey);
}

function offerCustomerReplyAddress(offer) {
  const companyId = Number(offer.companyId);
  if (!CUSTOMER_MAIL_COMPANY_IDS.includes(companyId) || !config.optionOfferMail.customerDeliveryEnabled
    || !config.optionOfferMail.customerDeliveryMandantIds.includes(companyId)
    || Number(offer.senderCompanyId) !== companyId
    || offer.erpApi !== true
    || config.offerApi.environment !== 'produktiv') return null;
  const addresses = parseMandantAddressMap(config.optionOfferMail.replyAddresses);
  return singleEmail(addresses.get(companyId)) || null;
}

const readySql = `
  SELECT CASE WHEN COL_LENGTH(N'BMSApp.OptionOfferMailOutbox', N'TempOfferId') IS NOT NULL
    AND COL_LENGTH(N'BMSApp.OptionOfferMailOutbox', N'StockPositionKey') IS NOT NULL
    AND COL_LENGTH(?, N'tag_offer_pdf') IS NOT NULL
    AND COL_LENGTH(?, N'BMS_Angebotsnummer') IS NOT NULL
    AND OBJECT_ID(N'BMSApp.OptionOfferDocument', N'U') IS NOT NULL THEN 1 ELSE 0 END AS ready
`;
const readyParams = [H, H];

async function offerMailSchemaReady(query) {
  const [row] = query ? (await query(readySql, readyParams)).rows : await run(readySql, readyParams);
  return Number(row?.ready) === 1;
}

async function requireOfferMailSchema(query) {
  if (Number((await query(readySql, readyParams)).rows[0]?.ready) !== 1) {
    throw createHttpError(503, 'Das Datenbankschema für den Angebotsversand muss aktualisiert werden.', { code: 'OFFER_MAIL_SCHEMA_MISSING' });
  }
}

async function offerMailSendEnabled(database) {
  return optionOfferMailEnabled() && await offerErpSendEnabled(database) && await offerMailSchemaReady();
}

async function stockOfferMailEnabled(database) {
  return config.optionOfferMail.stockEnabled && await offerMailSendEnabled(database);
}

async function writeOfferMail(query, offer, tempOfferId, existing, createdBy) {
  const fields = [offer.articleIndex || '', offer.contactId, offer.contactName, offer.recipientEmail,
    offer.senderCode, offer.senderName, offer.senderEmail, offer.salePrice ?? 0, offer.incotermId, offer.incotermText];
  if (existing) {
    await query(`
      UPDATE ${outbox} SET ArticleIndex=?, ContactId=?, ContactName=?, RecipientEmail=?,
        SenderCode=?, SenderName=?, SenderEmail=?, SalePricePerTonne=CAST(? AS decimal(19,4)),
        Currency=N'EUR', IncotermId=?, IncotermText=?, TempOfferId=?, Status=N'pending', MailServiceId=NULL,
        SentAt=NULL, AttemptCount=0, NextAttemptAt=NULL, LockedAt=NULL, LastError=NULL,
        UpdatedAt=SYSUTCDATETIME() WHERE Id=?
    `, [...fields, tempOfferId, existing.id]);
    await query(`DELETE FROM ${documents} WHERE OptionOfferMailId=?`, [existing.id]);
  }
  const id = existing?.id ?? (await query(`
    INSERT INTO ${outbox}
      (CompanyId, OptionPositionId, StockPositionKey, TempOfferId, CustomerNumber, ArticleIndex,
       ContactId, ContactName, RecipientEmail, SenderCode, SenderName, SenderEmail, SalePricePerTonne, Currency, IncotermId, IncotermText)
    OUTPUT inserted.Id AS id
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CAST(? AS decimal(19,4)), N'EUR', ?, ?)
  `, [offer.companyId, offer.positionId ?? null, offer.stockPositionKey ?? null, tempOfferId, offer.customerId, ...fields])).rows[0].id;
  await markLocalRecord(query, 'offerMail', id);
  const replyAddress = offerCustomerReplyAddress(offer);
  const sender = String(offer.senderCode ?? '').trim().toUpperCase();
  const ownTestOffer = offer.companyId === 0 && sender && sender === String(createdBy ?? '').trim().toUpperCase();
  const testReplyAddress = ownTestOffer
    ? singleEmail(parseMandantAddressMap(config.optionOfferMail.replyAddresses).get(FRUPACK_GERMANY_COMPANY_ID)) || null
    : null;
  await query(`INSERT INTO ${documents} (OptionOfferMailId, OfferJson) VALUES (?, ?)`, [id, JSON.stringify({ ...offer, replyAddress, testReplyAddress })]);
}

function assertOfferMailReplaceable(existing, offer) {
  if (existing && existing.status !== 'failed'
    && !(offer.kind === 'app' && existing.status === 'pending' && Number(existing.attempt) === 0)) {
    throw createHttpError(409, `Für ${offer.customerName} besteht bereits ein Versandvorgang.`, { code: 'OPTION_OFFER_ALREADY_QUEUED' });
  }
}

async function queueManualOffer(query, offer, id, createdBy) {
  await requireOfferMailSchema(query);
  const existing = (await query(`
    SELECT Id AS id, Status AS status, AttemptCount AS attempt, OptionPositionId AS optionId, StockPositionKey AS stockKey
    FROM ${outbox} WITH (UPDLOCK,HOLDLOCK) WHERE TempOfferId=?
  `, [id])).rows[0];
  if (existing?.optionId || existing?.stockKey) {
    throw createHttpError(409, 'Bitte das Angebot erneut aus der Option oder der VL einreichen.', { code: 'OFFER_RETRY_AT_SOURCE' });
  }
  assertOfferMailReplaceable(existing, offer);
  await writeOfferMail(query, offer, id, existing, createdBy);
}

async function discardUnsentOfferMail(query, id, { allowRejectedSource = false } = {}) {
  if (Number((await query(readySql, readyParams)).rows[0]?.ready) !== 1) return;
  const existing = (await query(`
    SELECT Id AS id, Status AS status, AttemptCount AS attempt, OptionPositionId AS optionId, StockPositionKey AS stockKey,
      MailServiceId AS mailServiceId, SentAt AS sentAt
    FROM ${outbox} WITH (UPDLOCK,HOLDLOCK)
    WHERE TempOfferId=?
  `, [id])).rows[0];
  if (!existing) return;
  const rejectedBeforeMail = allowRejectedSource && existing.status === 'failed' && !existing.mailServiceId && !existing.sentAt;
  if ((existing.optionId || existing.stockKey) && !rejectedBeforeMail) {
    throw createHttpError(409, 'Das Angebot ist mit einem Versandvorgang aus der Option oder der VL verknüpft.', { code: 'OFFER_RETRY_AT_SOURCE' });
  }
  assertOfferMailReplaceable(existing, { kind: 'app', customerName: 'den Kunden' });
  await query(`DELETE FROM ${documents} WHERE OptionOfferMailId=?`, [existing.id]);
  await query(`DELETE FROM ${outbox} WHERE Id=?`, [existing.id]);
}

async function assertOfferMailIdle(query, id) {
  if (!await offerMailSchemaReady(query)) return;
  const { rows } = await query(`SELECT Status AS status FROM ${outbox} WITH (UPDLOCK,HOLDLOCK) WHERE TempOfferId=?`, [id]);
  if (rows.some(row => row.status === 'sending')) {
    throw createHttpError(409, 'Die Angebotsmail wird gerade verarbeitet. Bitte erneut versuchen.', { code: 'OFFER_MAIL_SENDING' });
  }
}

async function discardOfferMailAfterRollback(query, id) {
  if (!await offerMailSchemaReady(query)) return;
  await query(`DELETE FROM ${documents} WHERE OptionOfferMailId IN (SELECT Id FROM ${outbox} WHERE TempOfferId=?)`, [id]);
  await query(`DELETE FROM ${outbox} WHERE TempOfferId=?`, [id]);
}

async function queueOptionOffers(database, offers) {
  const headers = await loadGeneratedOfferHeaders(database, offers);
  return withSqlTransaction(config.sql.database, async ({ query }) => {
    await requireOfferMailSchema(query);
    for (const offer of [...offers].sort((left, right) => left.customerId.localeCompare(right.customerId))) {
      const sourceColumn = offer.stockPositionKey ? 'StockPositionKey' : 'OptionPositionId';
      const sourceId = offer.stockPositionKey ?? offer.positionId;
      const idQuery = await query(`
        SELECT o.Id AS id,o.Status AS status,h.tag_status AS offerStatus,${bmsOfferNumberSql} AS offerNumber
        FROM ${outbox} o WITH (UPDLOCK, HOLDLOCK)
        LEFT JOIN ${H} h ON h.tag_id=o.TempOfferId AND h.tag_company_id=o.CompanyId
        WHERE o.CompanyId=? AND o.${sourceColumn}=? AND o.CustomerNumber=?
          ${offer.stockPositionKey ? 'AND o.OptionPositionId IS NULL' : ''}
      `, [offer.companyId, sourceId, offer.customerId]);
      const existing = idQuery.rows[0];
      if (existing?.offerNumber || [2, 4, 5, apiPendingStatus].includes(Number(existing?.offerStatus))) {
        throw createHttpError(409, 'Für diesen Kunden ist das Angebot bereits in BMS angelegt oder in Bearbeitung.', {
          code: 'OPTION_OFFER_ALREADY_QUEUED',
        });
      }
      assertOfferMailReplaceable(existing, offer);
      const header = headers.get(offer.customerId);
      const submission = { ...offer, customerCountry: header.customerCountry, erpApi: usesBmsOfferApi(database.shortName) };
      const id = await createGeneratedTempOffer(query, submission, header, database);
      await writeOfferMail(query, submission, id, existing, submission.senderCode);
    }
  });
}

async function claimOffer() {
  const [row] = await run(`
    ;WITH nextMail AS (
      SELECT TOP (1) o.Id
      FROM ${outbox} o WITH (UPDLOCK, READPAST, READCOMMITTEDLOCK)
      JOIN ${documents} d ON d.OptionOfferMailId = o.Id
      LEFT JOIN ${H} h ON h.tag_id=o.TempOfferId AND h.tag_company_id=o.CompanyId
      WHERE (o.NextAttemptAt IS NULL OR o.NextAttemptAt <= SYSUTCDATETIME())${localRecordFilter('offerMail', 'o.Id')}
        AND (o.Status = N'submitted' OR (o.Status = N'unknown' AND o.MailServiceId IS NOT NULL)
          OR (o.Status IN (N'pending', N'sending') AND h.tag_id IS NOT NULL AND
            (h.tag_status IN (3,4,5) OR (${readyPdfSql})
             OR (COALESCE(JSON_VALUE(d.OfferJson, '$.erpApi'),N'false')<>N'true' AND JSON_VALUE(d.OfferJson, '$.validUntil') < ?)))
          OR (o.TempOfferId IS NULL AND o.Status=N'pending' AND o.AttemptCount=0 AND o.MailServiceId IS NULL))
      ORDER BY COALESCE(o.NextAttemptAt, o.CreatedAt), o.Id
    )
    UPDATE o SET Status = CASE WHEN o.Status IN (N'submitted', N'unknown') THEN N'submitted' ELSE N'sending' END,
      AttemptCount = o.AttemptCount + 1, LockedAt = SYSUTCDATETIME(),
      NextAttemptAt = DATEADD(MINUTE, 5, SYSUTCDATETIME()), UpdatedAt = SYSUTCDATETIME()
    OUTPUT inserted.Id AS id, inserted.Status AS status, inserted.MailServiceId AS mailServiceId,
      inserted.AttemptCount AS attempt, inserted.TempOfferId AS tempOfferId,
      d.OfferJson AS offerJson,
      h.tag_created_by AS createdBy,
      CASE WHEN h.tag_status IN (4,5) THEN CASE WHEN ${storedPdfSql} THEN 2 ELSE 3 END ELSE h.tag_status END AS erpStatus,
      ${bmsOfferNumberSql} AS offerNumber, h.tag_offer_pdf AS pdf,
      COALESCE(h.tag_offer_date, CONVERT(date, h.tag_created_at)) AS issueDate, h.tag_valid_until AS validUntil,
      h.tag_duration_workdays AS durationWorkdays, h.tag_duration_until AS durationUntil,
      h.tag_currency AS currency, h.tag_customer_id AS customerId, h.tag_customer_name AS customerName,
      h.tag_customer_address AS customerAddress, h.tag_contact AS contact,
      h.tag_department AS department, h.tag_customer_reference AS customerReference,
      h.tag_title AS title, h.tag_intro AS intro, h.tag_closing_text AS closingText,
      h.tag_delivery_address AS deliveryAddress,
      h.tag_delivery_terms AS deliveryTerms, h.tag_packaging AS packaging, h.tag_payment_text AS paymentText,
      h.tag_discount_percent AS discountPercent, h.tag_discount_amount AS discountAmount,
      h.tag_vat_percent AS vatPercent, h.tag_net_amount AS netAmount, h.tag_subtotal AS subtotal,
      h.tag_vat_amount AS vatAmount, h.tag_total_amount AS totalAmount,
      m.md_FirmaKurz AS sellerId, COALESCE(NULLIF(TRIM(m.md_FirmaName), ''), TRIM(m.md_Firma)) AS sellerName,
      m.md_Strasse AS sellerStreet, m.md_PLZ AS sellerPostalCode, m.md_Ort AS sellerCity, m.md_LK_ISO2 AS sellerCountry
    FROM ${outbox} o JOIN nextMail n ON n.Id = o.Id JOIN ${documents} d ON d.OptionOfferMailId = o.Id
    LEFT JOIN ${H} h ON h.tag_id=o.TempOfferId AND h.tag_company_id=o.CompanyId
    LEFT JOIN [dbo].${mandant} m ON m.${mandantId}=h.tag_company_id
  `, [berlinDate()]);
  return row;
}

async function updateOffer(row, status, message = null, mailServiceId = null) {
  await run(`
    UPDATE ${outbox} SET Status = ?, MailServiceId = COALESCE(?, MailServiceId), LastError = ?,
      NextAttemptAt = DATEADD(MINUTE, 2, SYSUTCDATETIME()), LockedAt = NULL, UpdatedAt = SYSUTCDATETIME()
    WHERE Id = ? AND AttemptCount = ? AND Status IN (N'sending', N'submitted')
  `, [status, mailServiceId, message, row.id, row.attempt]);
}

async function confirmSent(row, mailServiceId, sentAt) {
  const sentDate = new Date(sentAt);
  const date = typeof sentAt === 'string' && Number.isFinite(sentDate.getTime()) ? sentDate.toISOString().slice(0, -1) : null;
  await run(`
      UPDATE ${outbox} SET Status = N'sent', MailServiceId = ?, SentAt = COALESCE(CAST(? AS datetime2(7)), SYSUTCDATETIME()),
        LastError = NULL, LockedAt = NULL, NextAttemptAt = NULL, UpdatedAt = SYSUTCDATETIME()
      WHERE Id = ? AND AttemptCount = ? AND Status IN (N'sending', N'submitted')
  `, [mailServiceId, date, row.id, row.attempt]);
}

function classifyServiceStatus(result) {
  const value = String(result?.status ?? result?.Status ?? '').trim().toLowerCase();
  if (value === 'sent' || value === '2') return 'sent';
  if (['rejected', 'cancelled', 'canceled'].includes(value)) return 'failed';
  if (value === 'failed') return 'unknown';
  return 'submitted';
}

async function deliverOffer(client, row) {
  let request;
  try {
    const offer = JSON.parse(row.offerJson);
    if (row.status === 'sending' && !offer.erpApi && offer.validUntil && offer.validUntil < berlinDate()) {
      await updateOffer(row, row.attempt === 1 ? 'failed' : 'unknown', 'Die Option ist abgelaufen.');
      return;
    }
    if (row.status === 'sending' && (!row.tempOfferId || Number(row.erpStatus) === 3)) {
      const reason = row.tempOfferId ? 'BMS hat das Angebot zur Nacharbeit zurückgegeben.' : 'Das Angebot muss erneut an BMS übergeben werden.';
      await updateOffer(row, row.attempt === 1 ? 'failed' : 'unknown', reason);
      return;
    }
    if (row.status !== 'submitted') {
      if (offer.replyAddress && !offerCustomerReplyAddress(offer)) {
        // An older queued customer mail may already have reached the provider under its original key.
        await updateOffer(row, row.attempt === 1 ? 'failed' : 'unknown', 'Der Kundenversand für Angebote ist deaktiviert.');
        return;
      }
      const document = readTempOfferDocument(row, offer);
      if (offer.erpApi) {
        const [confirmation] = await run(`
          SELECT JSON_VALUE(ResponseBody, '$.gueltigkeit.bis') AS confirmedValidUntil,
            JSON_VALUE(ResponseBody, '$.gueltigkeit.text') AS confirmedValidityText
          FROM BMSApp.OfferErpSubmission WHERE TempOfferId=? AND State=N'done'
        `, [row.tempOfferId]);
        Object.assign(row, confirmation);
      }
      const positions = await run(`
        SELECT p.tagp_line_no AS [lineNo], p.tagp_article_index AS articleIndex, p.tagp_article AS article,
          p.tagp_quantity AS quantity, p.tagp_unit AS unit, p.tagp_price AS price, p.tagp_price_basis AS priceBasis,
          p.tagp_total AS total, p.tagp_description AS description, p.tagp_alternative_text AS alternativeText,
          p.tagp_delivery_date AS deliveryDate, p.tagp_delivery_text AS deliveryText, p.tagp_valuta_date AS valutaDate
        FROM ${P} p JOIN ${H} h ON h.tag_id=p.tagp_offer_id
        WHERE h.tag_id=? AND h.tag_company_id=? AND (${readyPdfSql} OR (h.tag_status IN (4,5) AND ${storedPdfSql}))
        ORDER BY p.tagp_line_no
      `, [row.tempOfferId, offer.companyId]);
      const seller = {
        id: row.sellerId, name: row.sellerName, street: row.sellerStreet,
        postalCode: row.sellerPostalCode, city: row.sellerCity, country: row.sellerCountry,
      };
      let recipient;
      const creatorCode = String(row.createdBy ?? '').trim().toUpperCase();
      const senderCode = String(offer.senderCode ?? '').trim().toUpperCase();
      const testReplyAddress = offer.companyId === 0 && creatorCode && creatorCode === senderCode
        && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(offer.messageKey)
        ? singleEmail(offer.testReplyAddress) : '';
      if (offer.replyAddress) recipient = singleEmail(offer.recipientEmail);
      else if (creatorCode) {
        recipient = creatorCode === senderCode
          ? singleEmail(offer.senderEmail)
          : singleEmail((await getUserIdentityByShortCode(creatorCode, offer.companyId))?.email);
      }
      if (!recipient) {
        await updateOffer(row, row.attempt === 1 ? 'failed' : 'unknown', offer.replyAddress
          ? 'Für den Kunden fehlt eine gültige Mailadresse.' : 'Für den Angebotsersteller fehlt eine gültige Mailadresse.');
        return;
      }
      request = await assembleOfferMail({
        ...offer, header: row, seller, positions,
        ...(testReplyAddress && { testReply: { address: testReplyAddress, marker: `[BMS-TES:${offer.messageKey}]` } }),
      }, document, {
        clientMessageId: `bms-app:${offer.replyAddress ? 'customer-offer' : 'offer-preview'}:${offer.messageKey}`,
        to: [{ address: recipient }],
        ...(offer.replyAddress && { cc: [{ address: singleEmail(offer.senderEmail) }] }),
      });
    }
  } catch {
    // A local problem cannot turn a previously accepted or uncertain mail into a retryable send.
    await updateOffer(row, row.status === 'submitted' || row.attempt > 1 ? 'unknown' : 'failed', 'BMS-Angebotsausgabe fehlt oder ist ungültig.');
    return;
  }

  let response;
  try {
    response = row.status === 'submitted' ? await client.getMail(row.mailServiceId) : await client.submitMail(mailForTransport(request));
  } catch (error) {
    const rejected = row.status === 'sending' && row.attempt === 1 && [400, 401, 403, 422].includes(error.statusCode);
    const state = row.status === 'submitted' ? 'submitted' : rejected ? 'failed' : row.attempt >= 5 ? 'unknown' : 'sending';
    await updateOffer(row, state, rejected ? 'MailService hat das Angebot abgelehnt.' : 'MailService-Status konnte nicht bestätigt werden.');
    return;
  }
  const id = String(row.mailServiceId || response?.id || response?.Id || '').trim();
  const status = classifyServiceStatus(response);
  if (!id || id.length > 100) {
    await updateOffer(row, 'unknown', 'MailService hat keine gültige Versand-ID geliefert.');
    return;
  }
  if (status === 'sent') await confirmSent(row, id, response.sentAt ?? response.SentAt);
  else await updateOffer(row, status, ['failed', 'unknown'].includes(status) ? 'MailService meldet einen Versandfehler.' : null, id);
}

function startOptionOfferMailWorker() {
  if (!optionOfferMailEnabled()) return;
  const client = new MailServiceClient(config.mailService);
  let schemaReadyUntil = 0;
  let busy = false;
  const process = async () => {
    if (busy) return;
    busy = true;
    try {
      if (Date.now() >= schemaReadyUntil) {
        if (!await offerMailSchemaReady()) return;
        schemaReadyUntil = Date.now() + 10 * 60_000;
      }
      for (let count = 0; count < 10; count++) {
        const row = await claimOffer();
        if (!row) break;
        await deliverOffer(client, row);
      }
    } catch (error) {
      schemaReadyUntil = 0;
      logger.error('Optionsangebotsversand konnte nicht verarbeitet werden.', error);
    } finally {
      busy = false;
    }
  };
  setInterval(() => void process(), 30000).unref();
  void process();
}

const storedPdfSql = `${bmsOfferNumberSql} IS NOT NULL
  AND DATALENGTH(h.tag_offer_pdf)>5 AND SUBSTRING(h.tag_offer_pdf,1,5)=0x255044462D`;
const readyPdfSql = `h.tag_status=2 AND ${storedPdfSql}`;

module.exports = {
  offerMailSendEnabled, stockOfferMailEnabled, queueOptionOffers, queueManualOffer, discardUnsentOfferMail,
  assertOfferMailIdle, discardOfferMailAfterRollback,
  startOptionOfferMailWorker, classifyServiceStatus, deliverOffer, claimOffer, storedPdfSql, readyPdfSql, offerMailSchemaReady,
};
