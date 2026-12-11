const { randomUUID } = require('node:crypto');
const config = require('../config');
const logger = require('../logger');
const { runSQLQuerySqlServer, withSqlTransaction } = require('../db/access');
const { createHttpError } = require('../utils');
const { H, P, bmsOfferNumberSql, read } = require('./storage');
const { incotermCode } = require('../incoterm');
const { TEST_MANDANT_ID, TEST_MANDANT_CODE } = require('../executive-access');
const { createSampleOfferPdf } = require('../options/offer-documents');
const {
  assertBmsOfferAvailable, canSubmitBmsOffer, usesBmsOfferApi, offerApiConfigured, createBmsOfferClient, offerRequest,
} = require('./bms-offer-api');

const submissions = '[BMSApp].[OfferErpSubmission]';
const apiPendingStatus = 6;
const schemaSql = `SELECT CASE WHEN OBJECT_ID(N'BMSApp.OfferErpSubmission',N'U') IS NULL THEN 0 ELSE 1 END AS ready`;
const run = async (sql, params = []) => ({ rows: await runSQLQuerySqlServer(config.sql.database, sql, params) });
const workerDatabase = { run, transaction: work => withSqlTransaction(config.sql.database, ({ query }) => work(query)) };

async function offerErpSchemaReady(query = run) {
  return Number((await query(schemaSql)).rows[0]?.ready) === 1;
}

async function offerErpSendEnabled(database) {
  return !usesBmsOfferApi(database?.shortName) || canSubmitBmsOffer(database.shortName) && await offerErpSchemaReady();
}

async function resolveErpDeliveryTerms(query, database, header) {
  const selected = String(header.deliveryTerms ?? '').trim();
  if (!selected) return undefined;
  const db = config.catalogs.databaseSql(database.databaseName);
  const { rows } = await query(`
    SELECT customerLanguage.code AS language, term.lib_Lieferbedingung AS text
    FROM ${db}.dbo.tblKunden k
    CROSS APPLY (VALUES (COALESCE(NULLIF(LOWER(LTRIM(RTRIM(k.kd_SprachID))),N''),N'de'))) AS customerLanguage(code)
    LEFT JOIN ${db}.dbo.tblLieferbedingungen term
      ON LOWER(LTRIM(RTRIM(term.lib_SprachID)))=customerLanguage.code
    WHERE k.kd_KdNR=?
  `, [header.customerId]);
  const texts = new Set(rows.map(({ text }) => String(text ?? '').trim()).filter(Boolean));
  if (texts.has(selected)) return selected;

  const code = incotermCode(selected);
  const matches = code ? [...texts].filter(text => incotermCode(text) === code) : [];
  if (matches.length === 1) return matches[0];

  const language = rows[0]?.language;
  const message = language
    ? `Für „${selected}“ gibt es keine eindeutige Lieferbedingung in der Kundensprache (${language}).`
    : 'Die Kundensprache für die BMS-Lieferbedingung konnte nicht ermittelt werden.';
  throw createHttpError(422, message, { code: 'OFFER_API_DELIVERY_TERMS_UNAVAILABLE' });
}

async function queueErpSubmission(query, database, id, offer, header, positions) {
  if (!offer.erpApi) return;
  const mandant = String(database.shortName || '').toUpperCase();
  assertBmsOfferAvailable(mandant);
  if (!await offerErpSchemaReady(query)) {
    throw createHttpError(503, 'Das Datenbankschema für die BMS-Angebots-API fehlt.', { code: 'OFFER_API_SCHEMA_MISSING' });
  }
  const deliveryTerms = await resolveErpDeliveryTerms(query, database, header);
  const body = JSON.stringify(offerRequest(offer, { ...header, deliveryTerms }, positions, id));
  const { baseAddress, environment } = config.offerApi;
  const values = [mandant, baseAddress, environment, randomUUID(), randomUUID(), body];
  const [existing] = (await query(`SELECT State AS state FROM ${submissions} WITH (UPDLOCK,HOLDLOCK) WHERE TempOfferId=?`, [id])).rows;
  if (existing?.state === 'rejected') {
    await query(`UPDATE ${submissions} SET Mandant=?,ApiBaseAddress=?,Environment=?,CreateKey=?,DocumentKey=?,RequestBody=?,
     State=N'pending',ResponseBody=NULL,AttemptCount=0,RetryAt=SYSUTCDATETIME(),LeaseId=NULL,LastError=NULL
     WHERE TempOfferId=?`, [...values, id]);
  } else if (existing) {
    throw createHttpError(409, 'Für das Angebot läuft bereits eine BMS-Übertragung.', { code: 'OFFER_API_ALREADY_QUEUED' });
  } else {
    await query(`INSERT INTO ${submissions}
      (Mandant,ApiBaseAddress,Environment,CreateKey,DocumentKey,RequestBody,TempOfferId) VALUES (?,?,?,?,?,?,?)`,
    [...values, id]);
  }
}

async function loadErpSubmission(id, { query = run, lock = false } = {}) {
  const [row] = (await query(`SELECT State AS state, LastError AS error, ResponseBody AS response, LeaseId AS lease
      FROM ${submissions} ${lock ? 'WITH (UPDLOCK,HOLDLOCK)' : ''} WHERE TempOfferId=?`, [id])).rows;
  if (!row) return null;
  const warnings = row.response ? JSON.parse(row.response).warnungen : [];
  return {
    state: row.state, error: row.error,
    rejectedBeforeCreation: row.state === 'rejected' && row.response == null && row.lease == null,
    warnings: warningMessages(Array.isArray(warnings) && warnings.filter(warning =>
      row.state !== 'done' || warning?.code !== 'DOKUMENT.NICHT_ABGELEGT')),
  };
}

async function retryErpSubmission(query, database, id) {
  assertBmsOfferAvailable(database.shortName);
  if (!await offerErpSchemaReady(query)) return false;
  const [row] = (await query(`UPDATE s SET State=CASE WHEN ResponseBody IS NULL THEN N'pending' ELSE N'document' END,
      AttemptCount=0,RetryAt=SYSUTCDATETIME(),LeaseId=NULL,LastError=NULL OUTPUT inserted.TempOfferId AS id
      FROM ${submissions} s JOIN ${H} h ON h.tag_id=s.TempOfferId
      WHERE s.TempOfferId=? AND h.tag_company_id=? AND h.tag_status=${apiPendingStatus}
       AND s.Mandant=? AND s.ApiBaseAddress=? AND s.Environment=? AND s.State=N'blocked'`,
  [id, database.firmaId, database.shortName.toUpperCase(), config.offerApi.baseAddress, config.offerApi.environment])).rows;
  return Boolean(row);
}

async function claimSubmission() {
  const { baseAddress, environment, mandants } = config.offerApi;
  const [row] = (await run(`
    ;WITH candidate AS (
      SELECT TOP (1) s.TempOfferId,h.tag_company_id AS companyId
      FROM ${submissions} s WITH (UPDLOCK,READPAST,READCOMMITTEDLOCK)
      JOIN ${H} h ON h.tag_id=s.TempOfferId
      WHERE s.State IN (N'pending',N'document') AND s.RetryAt<=SYSUTCDATETIME()
       AND h.tag_status=${apiPendingStatus} AND s.ApiBaseAddress=? AND s.Environment=?
       AND EXISTS (SELECT 1 FROM OPENJSON(?) WHERE [value] IN (N'*',s.Mandant))
      ORDER BY s.RetryAt,s.TempOfferId
    )
    UPDATE s SET LeaseId=?,AttemptCount=AttemptCount+1,RetryAt=DATEADD(MINUTE,12,SYSUTCDATETIME())
    OUTPUT inserted.TempOfferId AS id,inserted.Mandant AS mandant,inserted.State AS state,c.companyId,
      inserted.LeaseId AS lease,inserted.CreateKey AS createKey,inserted.DocumentKey AS documentKey,
      inserted.RequestBody AS request,inserted.ResponseBody AS response,inserted.AttemptCount AS attempt
    FROM ${submissions} s JOIN candidate c ON c.TempOfferId=s.TempOfferId
  `, [baseAddress, environment, JSON.stringify(mandants), randomUUID()])).rows;
  return row;
}

function warningMessages(warnings) {
  return (Array.isArray(warnings) ? warnings : []).slice(0, 20).flatMap(warning =>
    typeof warning?.nachricht === 'string' ? [warning.nachricht.slice(0, 350)] : []);
}

function failureMessage(result) {
  const { status, data } = result;
  const code = typeof data?.code === 'string' && /^[A-Z0-9._]+$/.test(data.code) ? data.code : `HTTP ${status}`;
  const errors = Array.isArray(data?.fehler) ? data.fehler.slice(0, 6).map(item =>
    [item.feld, item.nachricht].filter(value => typeof value === 'string').join(' ')).filter(Boolean) : [];
  return [code, ...errors, ...(errors.length || typeof data?.detail !== 'string' ? [] : [data.detail])].join(' · ').slice(0, 1500);
}

function totals(result, request, mandant) {
  if (result?.mandant !== mandant || result.kunde !== request.kunde || result.externeReferenz !== request.externeReferenz
      || typeof result.nummer !== 'string' || !/^[0-9]+-01-[0-9]{2}-[0-9]{5}$/.test(result.nummer) || result.nummer.length > 17
      || !Array.isArray(result.positionen) || result.positionen.length !== request.positionen.length
      || result.positionen.some((line, index) => Number(line.posNr) !== index + 1 || line.artikel !== request.positionen[index].artikel)
      || result.summen?.waehrung !== request.waehrung) {
    return null;
  }
  const sums = ['netto', 'rabattprozent', 'rabatt', 'nachRabatt', 'mwstSatz', 'mwst', 'brutto'].map(field => {
    const raw = result.summen[field];
    return (typeof raw === 'number' || typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
  });
  if (sums.some(amount => !Number.isFinite(amount) || amount < 0 || amount >= 1e15)
    || sums[1] > 1 || sums[4] > 1) return null;
  sums[1] = Math.round(sums[1] * 100_000) / 1000;
  sums[4] = Math.round(sums[4] * 100_000) / 1000;
  return sums;
}

function responseIsTransient(result) {
  return [408, 429].includes(result.status) || result.status >= 500 || result.data?.code === 'IDEMPOTENZ.VORGANG_LAEUFT';
}

function retrySeconds(job, result) {
  const header = result?.retryAfter;
  const seconds = /^\d+$/.test(header || '') ? Number(header) : (Date.parse(header) - Date.now()) / 1000;
  return Math.min(7 * 86400, Math.max(Math.min(1800, 10 * 2 ** (job.attempt - 1)), Math.ceil(seconds) || 0));
}

async function updateFailure(job, message, transient, result, database) {
  const retry = transient && job.attempt < 10;
  await database.run(`UPDATE ${submissions} SET State=?,LastError=?,RetryAt=DATEADD(SECOND,?,SYSUTCDATETIME()),LeaseId=NULL
    WHERE TempOfferId=? AND LeaseId=?`,
  [retry ? job.state : 'blocked', message, retrySeconds(job, result), job.id, job.lease]);
}

async function saveResult(job, result, amounts, database) {
  await database.transaction(async query => {
    const [updated] = (await query(`UPDATE ${submissions} SET State=N'document',ResponseBody=?,AttemptCount=0,
      RetryAt=SYSUTCDATETIME(),LeaseId=NULL,LastError=NULL OUTPUT inserted.TempOfferId AS id WHERE TempOfferId=? AND LeaseId=?`,
    [JSON.stringify(result), job.id, job.lease])).rows;
    if (!updated) return;
    const [offer] = (await query(`UPDATE ${H} SET [BMS_Angebotsnummer]=?,tag_net_amount=?,tag_discount_percent=?,tag_discount_amount=?,
       tag_subtotal=?,tag_vat_percent=?,tag_vat_amount=?,tag_total_amount=?,tag_modified_at=SYSUTCDATETIME()
       OUTPUT inserted.tag_id AS id WHERE tag_id=? AND tag_status=${apiPendingStatus}`, [result.nummer, ...amounts, job.id])).rows;
    if (!offer) throw new Error('Das Temp-Angebot hat sich während der Anlage geändert.');
    await query(`UPDATE ${P} SET anP_AngebotsNr=? WHERE tagp_offer_id=?`, [result.nummer, job.id]);
  });
}

async function rejectOffer(job, message, database) {
  await database.transaction(async query => {
    const [updated] = (await query(`UPDATE ${submissions} SET State=N'rejected',LeaseId=NULL,LastError=?
      OUTPUT inserted.TempOfferId AS id WHERE TempOfferId=? AND LeaseId=?`, [message, job.id, job.lease])).rows;
    if (!updated) return;
    const [offer] = (await query(`UPDATE ${H} SET tag_status=3,tag_return_comment=?,tag_modified_at=SYSUTCDATETIME()
      OUTPUT inserted.tag_id AS id WHERE tag_id=? AND tag_status=${apiPendingStatus}`, [message, job.id])).rows;
    if (!offer) throw new Error('Das Temp-Angebot hat sich während der Prüfung geändert.');
    await query(`UPDATE BMSApp.OptionOfferMailOutbox SET Status=N'failed',LastError=?,UpdatedAt=SYSUTCDATETIME()
      WHERE TempOfferId=? AND Status=N'pending'`, [message, job.id]);
  });
}

async function completeDocument(job, result, pdf, database) {
  await database.transaction(async query => {
    const [updated] = (await query(`UPDATE ${submissions} SET State=N'done',ResponseBody=?,LeaseId=NULL,LastError=NULL
      OUTPUT inserted.TempOfferId AS id WHERE TempOfferId=? AND LeaseId=?`,
    [JSON.stringify(result), job.id, job.lease])).rows;
    if (!updated) return;
    const [offer] = (await query(`UPDATE ${H} SET tag_status=2,tag_offer_pdf=?,tag_modified_at=SYSUTCDATETIME()
      OUTPUT inserted.tag_id AS id WHERE tag_id=? AND tag_status=${apiPendingStatus}`, [pdf, job.id])).rows;
    if (!offer) throw new Error('Das Temp-Angebot hat sich während des PDF-Abrufs geändert.');
  });
}

const validPdf = response => response.status === 200 && /^application\/pdf(?:;|$)/i.test(response.contentType ?? '')
  && response.body.length > 5 && response.body.subarray(0, 5).toString('ascii') === '%PDF-';

async function retrieveDocument(job, client, database) {
  let result = JSON.parse(job.response);
  const number = result.nummer;
  if (job.companyId === TEST_MANDANT_ID && job.mandant === TEST_MANDANT_CODE) {
    const offer = await read(database.run, job.id, TEST_MANDANT_ID, null);
    if (result.mandant !== TEST_MANDANT_CODE || !/^0-01-\d{2}-\d{5}$/.test(number)
      || offer?.status !== apiPendingStatus || offer.bmsOfferNumber !== number || !offer.positions.length) {
      return updateFailure(job, 'Die bestätigte BMS-Nummer passt nicht zum Testangebot.', false, null, database);
    }
    return completeDocument(job, result, await createSampleOfferPdf(offer, result.gueltigkeit?.text), database);
  }
  let pdf = await client.pdf(job.mandant, number);
  if (pdf.status === 404 && pdf.data?.code === 'DOKUMENT.NICHT_VORHANDEN') {
    const status = await client.documentStatus(job.mandant, number);
    if (status.status !== 200 || status.data?.nummer !== number || typeof status.data.abgelegt !== 'boolean') {
      return updateFailure(job, failureMessage(status), responseIsTransient(status), status, database);
    }
    if (!status.data.abgelegt) {
      const restored = await client.createDocument(job.mandant, number, job.documentKey);
      if (restored.status !== 200 || restored.data?.nummer !== number || restored.data?.mandant !== job.mandant) {
        return updateFailure(job, failureMessage(restored), responseIsTransient(restored), restored, database);
      }
      if (!restored.data.ablagepfad) {
        const warnings = warningMessages(restored.data.warnungen);
        return updateFailure(job, warnings.join(' · ').slice(0, 1500) || 'BMS konnte das PDF noch nicht ablegen.', true, restored, database);
      }
      result = { ...result, ...restored.data, gueltigkeit: result.gueltigkeit ?? restored.data.gueltigkeit };
    } else {
      result.ablagepfad = status.data.ablagepfad || result.ablagepfad;
    }
    pdf = await client.pdf(job.mandant, number);
  }
  if (!validPdf(pdf)) {
    const retry = responseIsTransient(pdf) || pdf.data?.code === 'DOKUMENT.NICHT_VORHANDEN';
    const message = pdf.status === 200 ? 'BMS hat kein gültiges Angebots-PDF geliefert.' : failureMessage(pdf);
    return updateFailure(job, message, retry, pdf, database);
  }
  await completeDocument(job, result, pdf.body, database);
}

async function processSubmission(job, client, database) {
  try {
    if (job.state === 'document') return await retrieveDocument(job, client, database);
    const response = await client.create(job.mandant, job.request, job.createKey);
    if (response.status === 201) {
      const amounts = totals(response.data, JSON.parse(job.request), job.mandant);
      if (amounts) return await saveResult(job, response.data, amounts, database);
      return await updateFailure(job, 'Die BMS-Antwort zur Anlage ist unvollständig oder passt nicht zum Angebot.', true, response, database);
    }
    if ((response.status === 422 && response.data?.code === 'VALIDIERUNG.FEHLGESCHLAGEN')
      || (response.status === 409 && response.data?.code === 'NUMMER.KOLLISION')) {
      return await rejectOffer(job, failureMessage(response), database);
    }
    await updateFailure(job, failureMessage(response), responseIsTransient(response), response, database);
  } catch (error) {
    const environment = error.code === 'OFFER_API_ENVIRONMENT';
    await updateFailure(job, environment ? error.message : 'BMS-Übertragung konnte nicht bestätigt werden.', !environment, null, database);
  }
}

async function recoverErpPdf(database, id, ownerFilter) {
  if (!canSubmitBmsOffer(database.shortName) || !await offerErpSchemaReady()) return;
  const { baseAddress, environment } = config.offerApi;
  const [job] = (await run(`
    UPDATE s SET State=N'document', LeaseId=?,
      AttemptCount=CASE WHEN s.State=N'blocked' THEN 1 ELSE s.AttemptCount+1 END,
      RetryAt=DATEADD(MINUTE,12,SYSUTCDATETIME())
    OUTPUT inserted.TempOfferId AS id,inserted.Mandant AS mandant,inserted.State AS state,h.tag_company_id AS companyId,
      inserted.LeaseId AS lease,inserted.DocumentKey AS documentKey,
      inserted.ResponseBody AS response,inserted.AttemptCount AS attempt
    FROM ${submissions} s JOIN ${H} h ON h.tag_id=s.TempOfferId
    WHERE s.TempOfferId=? AND h.tag_company_id=? AND h.tag_status=${apiPendingStatus}
      AND s.Mandant=? AND s.ApiBaseAddress=? AND s.Environment=?
      AND s.State IN (N'document',N'blocked') AND JSON_VALUE(s.ResponseBody,N'$.nummer')=${bmsOfferNumberSql}
      AND (s.LeaseId IS NULL OR s.RetryAt<=SYSUTCDATETIME())
      ${ownerFilter === null ? '' : 'AND h.tag_created_by=?'}
  `, [randomUUID(), id, database.firmaId, database.shortName.toUpperCase(), baseAddress, environment,
    ...(ownerFilter === null ? [] : [ownerFilter])])).rows;
  if (job) await processSubmission(job, createBmsOfferClient(), workerDatabase);
}

function startOfferErpWorker() {
  if (!offerApiConfigured()) return;
  const client = createBmsOfferClient();
  let busy = false;
  let schemaReady = false;
  async function processQueue() {
    if (busy) return;
    busy = true;
    try {
      if (!schemaReady) schemaReady = await offerErpSchemaReady();
      if (!schemaReady) return;
      for (let count = 0; count < 10; count++) {
        const job = await claimSubmission();
        if (!job) break;
        await processSubmission(job, client, workerDatabase);
      }
    } catch (error) {
      logger.error('Die BMS-Angebotswarteschlange konnte nicht verarbeitet werden.', error);
    } finally { busy = false; }
  }
  setInterval(() => void processQueue(), 5_000).unref();
  void processQueue();
}

module.exports = {
  apiPendingStatus, offerErpSchemaReady, offerErpSendEnabled, queueErpSubmission, loadErpSubmission, retryErpSubmission,
  startOfferErpWorker, processSubmission, recoverErpPdf,
};
