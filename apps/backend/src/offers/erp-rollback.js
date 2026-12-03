const { randomUUID } = require('node:crypto');
const config = require('../config');
const logger = require('../logger');
const { withSqlTransaction } = require('../db/access');
const { assertOfferMailIdle, discardOfferMailAfterRollback, offerMailSchemaReady } = require('../db/option-offer-outbox');
const { createHttpError } = require('../utils');
const { canSubmitBmsOffer, createBmsOfferClient } = require('./bms-offer-api');
const { apiPendingStatus } = require('./erp-submission');
const { assertOfferPositionsEditable } = require('./order-conversion');
const { canRollbackOwnOffer } = require('./read-access');
const { synchronizeReservations } = require('./reservations');
const { H, P, read } = require('./storage');

const operations = '[BMSApp].[OfferErpRollback]';
const submissions = '[BMSApp].[OfferErpSubmission]';
const rollbackStatuses = [2, 5, apiPendingStatus];
const rollbackSubmissionStates = ['done', 'document', 'blocked'];
const blockedByErp = new Set(['ANGEBOT.AUFTRAG_VORHANDEN', 'AKTIVITAET.GEAENDERT', 'RUECKBAU.GEAENDERT', 'RUECKBAU.GESPERRT']);
const transact = work => withSqlTransaction(config.sql.database, ({ query }) => work(query));

async function rollbackSchemaReady(query) {
  const { rows } = await query("SELECT CASE WHEN OBJECT_ID(N'BMSApp.OfferErpRollback',N'U') IS NULL THEN 0 ELSE 1 END AS ready");
  return Number(rows[0]?.ready) === 1;
}

async function readOperation(query, id, lock = false) {
  const { rows } = await query(`SELECT TempOfferId AS id,CompanyId AS companyId,RequestedBy AS actor,Mandant AS mandant,
      ApiBaseAddress AS baseAddress,Environment AS environment,OfferNumber AS number,OperationKey AS operationKey,
      OriginalOfferStatus AS originalStatus,OriginalSubmissionState AS originalSubmissionState,State AS state,
      LeaseId AS lease,Uncertain AS uncertain,LastError AS error,
      CASE WHEN LeaseId IS NOT NULL AND LeaseUntil>SYSUTCDATETIME() THEN 1 ELSE 0 END AS busy
    FROM ${operations} ${lock ? 'WITH (UPDLOCK,HOLDLOCK)' : ''} WHERE TempOfferId=?`, [id]);
  return rows[0];
}

async function offerRollbackControl(query, req, offer) {
  const erpState = offer.erpSubmission?.state;
  if (offer.readOnly || !canRollbackOwnOffer(req.userIdentity)
    || String(offer.createdBy).trim().toUpperCase() !== req.userIdentity.shortCode
    || !offer.bmsOfferNumber || !rollbackStatuses.includes(offer.status) || offer.orders?.length
    || (!rollbackSubmissionStates.includes(erpState) && erpState !== 'rollback') || !await rollbackSchemaReady(query)) return null;
  const operation = await readOperation(query, offer.id);
  return {
    state: operation?.state ?? null,
    error: operation?.error ?? null,
    canDelete: (operation?.state === 'erp_deleted' || canSubmitBmsOffer(req.database.shortName)) && !operation?.busy,
  };
}

function failure(status, message, code) {
  return createHttpError(status, message, { code });
}

function assertSameTarget(database, operation) {
  if (!canSubmitBmsOffer(database.shortName) || operation.mandant !== database.shortName.toUpperCase()
    || operation.baseAddress !== config.offerApi.baseAddress || operation.environment !== config.offerApi.environment) {
    throw failure(409, 'Die aktuelle MAJA-Konfiguration passt nicht zur ursprünglichen Anlage.', 'OFFER_ROLLBACK_TARGET_MISMATCH');
  }
}

async function beginRollback(req, id, requireVersion) {
  const actor = req.userIdentity.shortCode;
  const database = req.database;
  return transact(async query => {
    if (!await rollbackSchemaReady(query) || !await offerMailSchemaReady(query)) {
      throw failure(503, 'Das Datenbankschema für den Angebotsrückbau muss aktualisiert werden.', 'OFFER_ROLLBACK_SCHEMA_MISSING');
    }
    const existing = await readOperation(query, id, true);
    if (existing && (existing.actor !== actor || existing.companyId !== database.firmaId
      || existing.mandant !== database.shortName?.toUpperCase())) {
      throw failure(404, 'Angebot nicht gefunden.', 'OFFER_NOT_FOUND');
    }
    if (existing?.state === 'done') return existing;
    if (existing?.busy) throw failure(409, 'Der Angebotsrückbau läuft bereits.', 'OFFER_ROLLBACK_BUSY');

    const [submission] = (await query(`SELECT State AS state,Mandant AS mandant,ApiBaseAddress AS baseAddress,
        Environment AS environment,JSON_VALUE(ResponseBody,N'$.nummer') AS number,
        CASE WHEN LeaseId IS NOT NULL AND RetryAt>SYSUTCDATETIME() THEN 1 ELSE 0 END AS busy
      FROM ${submissions} WITH (UPDLOCK,HOLDLOCK) WHERE TempOfferId=?`, [id])).rows;
    const offer = await read(query, id, database.firmaId, actor, true);
    if (!offer) throw failure(404, 'Angebot nicht gefunden.', 'OFFER_NOT_FOUND');
    if (!submission?.number || submission.number !== offer.bmsOfferNumber || !rollbackStatuses.includes(offer.status)) {
      throw failure(409, 'Für dieses Angebot liegt keine passende MAJA-Anlage vor.', 'OFFER_ROLLBACK_UNAVAILABLE');
    }
    if (existing && (existing.number !== submission.number || existing.mandant !== submission.mandant
      || existing.baseAddress !== submission.baseAddress || existing.environment !== submission.environment)) {
      throw failure(409, 'Der gespeicherte Rückbau passt nicht mehr zum Angebot.', 'OFFER_ROLLBACK_UNAVAILABLE');
    }

    const lease = randomUUID();
    if (existing?.state === 'pending' || existing?.state === 'erp_deleted') {
      if (existing.state === 'pending') assertSameTarget(database, existing);
      if (submission.state !== 'rollback' || offer.status !== apiPendingStatus) {
        throw failure(409, 'Der gespeicherte Rückbau passt nicht mehr zum Angebot.', 'OFFER_ROLLBACK_UNAVAILABLE');
      }
      await query(`UPDATE ${operations} SET LeaseId=?,LeaseUntil=DATEADD(MINUTE,6,SYSUTCDATETIME()),
        Uncertain=CASE WHEN State=N'pending' THEN 1 ELSE Uncertain END,UpdatedAt=SYSUTCDATETIME() WHERE TempOfferId=?`, [lease, id]);
      return { ...existing, lease };
    }

    requireVersion(offer);
    assertSameTarget(database, submission);
    if (!rollbackSubmissionStates.includes(submission.state) || submission.busy) {
      throw failure(409, 'Die MAJA-Verarbeitung läuft gerade. Bitte erneut versuchen.', 'OFFER_ROLLBACK_BUSY');
    }
    await assertOfferPositionsEditable(query, id);
    await assertOfferMailIdle(query, id);
    const operationKey = existing?.operationKey ?? randomUUID();
    if (existing) {
      await query(`UPDATE ${operations} SET OriginalOfferStatus=?,OriginalSubmissionState=?,State=N'pending',
        LeaseId=?,LeaseUntil=DATEADD(MINUTE,6,SYSUTCDATETIME()),Uncertain=1,LastError=NULL,UpdatedAt=SYSUTCDATETIME()
        WHERE TempOfferId=?`, [offer.status, submission.state, lease, id]);
    } else {
      await query(`INSERT INTO ${operations} (TempOfferId,CompanyId,RequestedBy,Mandant,ApiBaseAddress,Environment,OfferNumber,
        OperationKey,OriginalOfferStatus,OriginalSubmissionState,State,LeaseId,LeaseUntil,Uncertain)
        VALUES (?,?,?,?,?,?,?,?,?,?,N'pending',?,DATEADD(MINUTE,6,SYSUTCDATETIME()),1)`,
      [id, database.firmaId, actor, submission.mandant, submission.baseAddress, submission.environment, submission.number,
        operationKey, offer.status, submission.state, lease]);
    }
    await query(`UPDATE ${submissions} SET State=N'rollback',LeaseId=NULL WHERE TempOfferId=?`, [id]);
    await query(`UPDATE ${H} SET tag_status=${apiPendingStatus},tag_modified_at=SYSUTCDATETIME() WHERE tag_id=?`, [id]);
    return { ...submission, id, actor, operationKey, lease, state: 'pending', uncertain: false,
      originalStatus: offer.status, originalSubmissionState: submission.state };
  });
}

function describeFailure(result) {
  const { status, data } = result;
  const code = typeof data?.code === 'string' && /^[A-Z0-9._]+$/.test(data.code) ? data.code : `HTTP ${status}`;
  const barriers = Array.isArray(data?.hindernisse) ? data.hindernisse.slice(0, 6).map(item =>
    typeof item === 'string' ? item : item?.nachricht ?? item?.grund ?? item?.detail ?? item?.code) : [];
  return [code, data?.detail, ...barriers].filter(part => typeof part === 'string' && part.trim()).join(' · ').slice(0, 1500);
}

async function recordFailure(operation, message, refused) {
  await transact(async query => {
    const { rows } = await query(`UPDATE ${operations} SET State=?,LastError=?,Uncertain=?,LeaseId=NULL,LeaseUntil=NULL,
      UpdatedAt=SYSUTCDATETIME() OUTPUT inserted.TempOfferId AS id WHERE TempOfferId=? AND LeaseId=?`,
    [refused ? 'refused' : operation.state, message, refused || operation.state === 'erp_deleted' ? 0 : 1, operation.id, operation.lease]);
    if (!rows.length || !refused) return;
    await query(`UPDATE ${submissions} SET State=? WHERE TempOfferId=? AND State=N'rollback'`, [operation.originalSubmissionState, operation.id]);
    await query(`UPDATE ${H} SET tag_status=?,tag_modified_at=SYSUTCDATETIME() WHERE tag_id=?`, [operation.originalStatus, operation.id]);
  });
}

async function confirmErpRollback(operation) {
  let result;
  try {
    result = await createBmsOfferClient().rollback(operation.mandant, operation.number, operation.operationKey);
  } catch {
    const message = 'Der ERP-Rückbau konnte nicht bestätigt werden. Bitte erneut versuchen.';
    await recordFailure(operation, message, false);
    throw failure(502, message, 'OFFER_ROLLBACK_UNCONFIRMED');
  }
  const response = result.data;
  const confirmedResponse = result.status === 204 || (result.status === 200 && response && typeof response === 'object'
    && !Array.isArray(response) && (!response.nummer || response.nummer === operation.number)
    && (!response.mandant || response.mandant === operation.mandant) && !/application\/problem\+json/i.test(result.contentType ?? ''));
  if (result.preflight || !confirmedResponse) {
    const refused = (!result.preflight && result.status === 409 && blockedByErp.has(result.data?.code))
      || (!operation.uncertain && (result.preflight || [400, 401, 403, 422, 429].includes(result.status)));
    const message = describeFailure(result);
    await recordFailure(operation, message, refused);
    throw failure(refused ? 409 : 502, message, refused ? 'OFFER_ROLLBACK_REFUSED' : 'OFFER_ROLLBACK_UNCONFIRMED');
  }

  const receipt = JSON.stringify(result.data ?? { status: result.status });
  const confirmed = await transact(async query => (await query(`UPDATE ${operations} SET State=N'erp_deleted',ResponseBody=?,
      LastError=NULL,Uncertain=0,UpdatedAt=SYSUTCDATETIME() OUTPUT inserted.TempOfferId AS id
      WHERE TempOfferId=? AND LeaseId=?`, [receipt, operation.id, operation.lease])).rows[0]);
  if (!confirmed) throw failure(409, 'Der Angebotsrückbau läuft bereits.', 'OFFER_ROLLBACK_BUSY');
  operation.state = 'erp_deleted';
}

async function finishRollback(req, operation) {
  await transact(async query => {
    const current = await readOperation(query, operation.id, true);
    if (current?.state === 'done') return;
    if (current?.state !== 'erp_deleted' || current.lease?.toLowerCase() !== operation.lease.toLowerCase()) {
      throw failure(409, 'Der Angebotsrückbau läuft bereits.', 'OFFER_ROLLBACK_BUSY');
    }
    const offer = await read(query, operation.id, req.database.firmaId, operation.actor, true);
    if (offer) {
      await assertOfferPositionsEditable(query, offer.id);
      await discardOfferMailAfterRollback(query, offer.id);
      await synchronizeReservations(query, req, offer.id, offer.positions, [], offer.createdBy, { keepChangedReservations: true });
      await query(`DELETE FROM ${P} WHERE tagp_offer_id=?`, [offer.id]);
      await query(`DELETE FROM ${H} WHERE tag_id=?`, [offer.id]);
    }
    await query(`UPDATE ${operations} SET State=N'done',LeaseId=NULL,LeaseUntil=NULL,LastError=NULL,
      UpdatedAt=SYSUTCDATETIME() WHERE TempOfferId=? AND LeaseId=?`, [operation.id, operation.lease]);
  });
}

async function rollbackOffer(req, id, requireVersion) {
  if (!canRollbackOwnOffer(req.userIdentity)) throw failure(403, 'Der ERP-Rückbau ist für Ihren Zugang nicht freigegeben.', 'OFFER_ROLLBACK_FORBIDDEN');
  const operation = await beginRollback(req, id, requireVersion);
  if (operation.state === 'done') return;
  if (operation.state === 'pending') await confirmErpRollback(operation);
  try {
    await finishRollback(req, operation);
  } catch (error) {
    logger.error('Angebot nach MAJA-Rückbau konnte nicht aus der App entfernt werden.', error);
    const message = 'Das Angebot wurde in BMS zurückgebaut. Die App-Bereinigung steht noch aus. Bitte erneut versuchen.';
    await recordFailure(operation, message, false);
    throw failure(503, message, 'OFFER_ROLLBACK_CLEANUP_PENDING');
  }
}

module.exports = { offerRollbackControl, rollbackOffer };
