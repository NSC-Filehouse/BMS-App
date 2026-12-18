const express = require('express');
const multer = require('multer');
const { attachmentStorage } = require('../attachment-storage');
const { createHash } = require('node:crypto');
const config = require('../config');
const { markLocalRecord } = require('../db/local-test-records');
const { loadPackagingTypes } = require('../db/packaging-types');
const { asyncHandler, createHttpError, sendEnvelope, parseListParams } = require('../utils');
const { requireMandant, requireMandantRead } = require('../middlewares/mandant.middleware');
const { runSQLQueryAccess, runSQLQuerySqlServer, withSqlTransaction } = require('../db/access');
const { getDatabaseConnectionForIdentityById } = require('../db/databases');
const { getUserIdentityByShortCode } = require('../db/users');
const { appSchemaName, appTableDisplayName, appTableName, appTableSql } = require('../db/app-tables');
const { getCustomerAccessScope, loadVisibleCustomer } = require('../db/customer-access');
const { loadCustomerOrderRequirements } = require('../db/customer-order-requirements');
const { processOrderMailOutboxById } = require('../db/order-mail-outbox');
const {
  processCreditLimitMailOutboxById,
  queueCreditLimitMails,
} = require('../db/credit-limit-request-outbox');
const {
  calculateTempOrderValue,
  calculateCreditExposure,
  hasBankDetails,
  isEmailAddress,
  isCreditLimitRequestRequired,
  loadCustomerCreditContext,
} = require('../credit-limit');
const { getEmailsForUserCodes, getGfsForMandant } = require('../config/geschaeftsfuehrer');
const {
  ORDER_MAIL_SUBJECT,
  formatOrderMailBody,
  resolveOrderMailRecipient,
  validateOrderMailConfig,
} = require('../mail/order-mail');
const logger = require('../logger');
const { rememberFirstContact } = require('../db/customer-contact-ranking');
const {
  loadProductContext,
  calculateTempOrderAvailableAmount,
  assertTempOrderPositionsAvailable,
  loadCurrentOrderPositions,
  lockTempOrderAvailability,
  withTempOrderAvailabilityLock,
} = require('../db/temp-order-availability');
const { preparePurchaseDraft, savePurchaseDraft, finalizePurchase } = require('./temp-purchase-orders.routes');
const { assertProcurementAccess, procurementSchemaReady, loadOrderProcurement,
  loadOrderProcurementLines, loadOrderProcurementStatuses } = require('../db/linked-procurement');
const { PURCHASE_RESERVATION_STATUS, removePurchaseReservation } = require('../db/purchase-order-reservation');
const { canReadProcurement } = require('../pilot-features');
const { hasDelegatedAkiReadAccess } = require('../aki-read-access');
const { articleTextPreview, articleTextFields } = require('../db/article-text');
const PROCUREMENT_PURCHASE_POSITIONS = appTableSql('tempPurchaseOrderPosition');
const PROCUREMENT_PURCHASES = appTableSql('tempPurchaseOrder');
const { sameForeignStock, foreignStockReference } = require('../db/foreign-stock-purchase');
const { orderConversionInput, assertOrderConversion, linkOfferPosition, markOfferConverted, unlinkOfferPositions, prepareOfferOrder } = require('../offers/order-conversion');
const { loadCustomerDeliveryAddresses } = require('../db/delivery-addresses');
const { isFcaIncoterm } = require('../incoterm');
const { loadPickupAddresses, assertSinglePickupAddress, normalizePickupAddressInput } = require('../db/pickup-addresses');
const { parseMandantIdFromBeNumber } = require('../mandant-prefix');
const {
  getConfiguredBaseFilePath,
  resolveLatestOrderPdf,
  resolveLatestPurchaseOrderPdf,
} = require('../order-pdf');

const router = express.Router();
const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENT_BATCH_SIZE_BYTES = 100 * 1024 * 1024;
const MAX_CUSTOMER_ORDER_NUMBER_LENGTH = 20;
const ALLOWED_ATTACHMENT_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);
const ALLOWED_ATTACHMENT_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.heic', '.heif'];
const MULTIPART_MOJIBAKE_PATTERN = /(?:Ã.|Â.|â.|ð|Ð|Ñ)/;

const upload = multer({
  storage: attachmentStorage(MAX_ATTACHMENT_BATCH_SIZE_BYTES, 'Combined attachment upload is too large.'),
  limits: {
    fileSize: MAX_ATTACHMENT_SIZE_BYTES,
  },
  fileFilter: (req, file, cb) => {
    const originalName = String(file?.originalname || '').trim().toLowerCase();
    const hasAllowedMimeType = ALLOWED_ATTACHMENT_MIME_TYPES.has(String(file?.mimetype || '').trim().toLowerCase());
    const hasAllowedExtension = ALLOWED_ATTACHMENT_EXTENSIONS.some((ext) => originalName.endsWith(ext));
    if (hasAllowedMimeType || hasAllowedExtension) {
      cb(null, true);
      return;
    }
    cb(createHttpError(400, 'Invalid attachment type.', { code: 'ATTACHMENT_INVALID_TYPE' }));
  },
});

function attachmentUploadMiddleware(req, res, next) {
  const contentLength = Number(req.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > MAX_ATTACHMENT_BATCH_SIZE_BYTES + (2 * 1024 * 1024)) {
    next(createHttpError(413, 'Combined attachment upload is too large.', { code: 'ATTACHMENT_BATCH_TOO_LARGE' }));
    return;
  }

  upload.array('attachment')(req, res, (err) => {
    if (!err) {
      const files = Array.isArray(req.files) ? req.files : [];
      const totalSize = files.reduce((sum, file) => sum + Number(file?.size || 0), 0);
      if (totalSize > MAX_ATTACHMENT_BATCH_SIZE_BYTES) {
        next(createHttpError(413, 'Combined attachment upload is too large.', { code: 'ATTACHMENT_BATCH_TOO_LARGE' }));
        return;
      }
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      next(createHttpError(400, 'Attachment file is too large.', { code: 'ATTACHMENT_TOO_LARGE' }));
      return;
    }
    next(err);
  });
}
const TEMP_ORDER_TABLE = appTableSql('tempOrder');
const TEMP_ORDER_ATTACHMENT_TABLE = appTableSql('tempOrderAttachment');
const TEMP_ORDER_POSITION_TABLE = appTableSql('tempOrderPosition');
const TEMP_ORDER_TABLE_NAME = appTableName('tempOrder');
const TEMP_ORDER_POSITION_TABLE_NAME = appTableName('tempOrderPosition');
const ORDER_MAIL_OUTBOX_TABLE = appTableSql('orderMailOutbox');
const TIMELINE_TABLE = appTableSql('timeline');
const APP_SCHEMA_NAME = appSchemaName();
const PACKAGING_TEXT_TABLE = '[dbo].[tblSprachenTexte]';

const TEMP_ORDER_STATUS = Object.freeze({
  DRAFT: 0,
  APP_FINALIZED: 1,
  CS_ACCEPTED: 2,
  NEEDS_REWORK: 3,
});

function normalizeDir(dir) {
  return String(dir || '').toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
}

function asText(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function normalizeTempOrderValutaDate(value, deliveryDate, fallbackValue = null) {
  const candidate = asText(value) ? value : (fallbackValue || deliveryDate);
  const parsed = candidate instanceof Date ? candidate : new Date(candidate);
  if (!candidate || Number.isNaN(parsed.getTime())) {
    return { valid: false, storedDate: null };
  }
  const dateOnly = parsed.toISOString().slice(0, 10);
  const deliveryDateOnly = deliveryDate.toISOString().slice(0, 10);
  const effectiveDate = `${dateOnly}T00:00:00.000Z`;
  return {
    valid: true,
    storedDate: dateOnly === deliveryDateOnly ? null : effectiveDate,
  };
}

function normalizeCustomerOrderNumber(value) {
  const text = asText(value);
  if (text.length > MAX_CUSTOMER_ORDER_NUMBER_LENGTH) {
    throw createHttpError(400, 'Customer order number must not exceed 20 characters.', {
      code: 'INVALID_TEMP_ORDER_PAYLOAD',
      field: 'customerOrderNumber',
      maxLength: MAX_CUSTOMER_ORDER_NUMBER_LENGTH,
    });
  }
  return text || null;
}

const PACKAGING_TYPE_CANONICAL = new Map([
  ['sackware', 'sackware'],
  ['bags', 'sackware'],
  ['siloware', 'siloware'],
  ['silo/bulk', 'siloware'],
  ['big bags', 'big bags'],
  ['octa', 'octa'],
  ['octabins', 'octa'],
  ['andere', 'andere'],
  ['others', 'andere'],
  ['neutrale sackware', 'neutrale sackware'],
  ['neutral bags', 'neutrale sackware'],
  ['neutrale oktabins', 'neutrale oktabins'],
  ['neutral octas', 'neutrale oktabins'],
]);

function normalizePackagingType(value) {
  const key = asText(value).toLocaleLowerCase('de-DE').replace(/\s+/g, ' ');
  return PACKAGING_TYPE_CANONICAL.get(key) || key;
}

function packagingTypesEqual(left, right) {
  return normalizePackagingType(left) === normalizePackagingType(right);
}

function packagingTypesChanged(selectedType, selectedTypeId, originalType, originalTypeId) {
  const selectedId = asInt(selectedTypeId, 0);
  const originalId = asInt(originalTypeId, 0);
  // The order selection applies even when the original packaging is unknown.
  if (!asText(originalType) && originalId <= 0) return false;
  if (selectedId > 0 && originalId > 0) return selectedId !== originalId;
  return !packagingTypesEqual(selectedType, originalType);
}

function mapRepresentativeName(row) {
  return [asText(row?.salutation), asText(row?.firstName), asText(row?.lastName)]
    .filter(Boolean)
    .join(' ')
    .trim();
}

function normalizePackagingText(value) {
  return asText(value).toLocaleLowerCase('de-DE').replace(/\s+/g, ' ');
}

async function loadPackagingTypeById(packagingTypeId, lang) {
  const id = asInt(packagingTypeId, 0);
  if (!id) return null;
  const safeLang = String(lang || 'de').toLowerCase() === 'en' ? 'en' : 'de';
  const sql = `
    SELECT TOP 1
      [spT_ID] AS id,
      CASE
        WHEN ? = 'en' AND NULLIF(LTRIM(RTRIM([spT_en])), N'') IS NOT NULL
          THEN LTRIM(RTRIM([spT_en]))
        ELSE LTRIM(RTRIM([spT_de]))
      END AS text
    FROM ${PACKAGING_TEXT_TABLE}
    WHERE [spT_ID] = ?
      AND [spT_GruppenID] = 1
      AND LTRIM(RTRIM(COALESCE([spT_Ort], N''))) = N'BE, AB'
  `;
  const rows = await runSQLQuerySqlServer(config.sql.database, sql, [safeLang, id]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!row || !asText(row.text)) return null;
  return { id: Number(row.id), text: asText(row.text) };
}

async function loadPackagingTypeIdByText(value) {
  const text = asText(value);
  if (!text) return null;
  const normalized = normalizePackagingText(text);
  const sql = `
    SELECT TOP 1 [spT_ID] AS id
    FROM ${PACKAGING_TEXT_TABLE}
    WHERE [spT_GruppenID] = 1
      AND LTRIM(RTRIM(COALESCE([spT_Ort], N''))) = N'BE, AB'
      AND (
        LOWER(LTRIM(RTRIM(COALESCE([spT_de], N'')))) = ?
        OR LOWER(LTRIM(RTRIM(COALESCE([spT_en], N'')))) = ?
        OR LOWER(LTRIM(RTRIM(COALESCE([spT_fr], N'')))) = ?
        OR LOWER(LTRIM(RTRIM(COALESCE([spT_ni], N'')))) = ?
        OR LOWER(LTRIM(RTRIM(COALESCE([spT_sp], N'')))) = ?
      )
    ORDER BY [spT_SortKey] ASC, [spT_ID] ASC
  `;
  const rows = await runSQLQuerySqlServer(config.sql.database, sql, [normalized, normalized, normalized, normalized, normalized]);
  const id = Number(rows?.[0]?.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function loadPackagingTypeInfo(database, beNumber) {
  const sql = `
    SELECT TOP 1 b.[be_Verpackung] AS packagingType
    FROM [dbo].[tblBest_Position] p
    INNER JOIN [dbo].[tblBestellung] b ON b.[be_Bestellindex] = p.[beP_BestellIndex]
    WHERE COALESCE(p.[beP_BEposID], '') = ?
  `;
  const rows = await runSQLQueryAccess(database, sql, [beNumber]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  const packagingType = asText(row?.packagingType || '');
  return {
    packagingType,
    packagingTypeId: await loadPackagingTypeIdByText(packagingType),
  };
}

async function loadOptionalOriginalPackagingTypeInfo(database, beNumber) {
  try {
    return await loadPackagingTypeInfo(database, beNumber);
  } catch (error) {
    logger.warn(`Ursprüngliche Verpackungsart für ${beNumber} nicht verfügbar: ${error.message}`);
    return { packagingType: '', packagingTypeId: null };
  }
}

async function loadRepresentativeById(database, customerId, representativeId) {
  const id = asInt(representativeId, 0);
  if (!id) return null;
  const rows = await runSQLQueryAccess(database, `
    SELECT TOP 1
      [kdA_lfdNR] AS id,
      [kdA_Vorname] AS firstName,
      [kdA_Name] AS lastName,
      [kdA_Anrede] AS salutation
    FROM [dbo].[tblKun_Ansprech]
    WHERE [kdA_KdNR] = ? AND [kdA_lfdNR] = ?
  `, [customerId, id]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  const name = mapRepresentativeName(row);
  if (!row || !name) return null;
  return { id: Number(row.id), name };
}

async function normalizeRepresentativeInput(database, customerId, body, { allowLegacyText = false } = {}) {
  const rawId = body?.clientRepresentativeId ?? body?.contactId;
  const text = asText(body?.clientRepresentative);
  if (rawId !== undefined && rawId !== null && asText(rawId) !== '') {
    const id = asInt(rawId, 0);
    const representative = await loadRepresentativeById(database, customerId, id);
    if (!representative) {
      throw createHttpError(400, 'Invalid customer representative.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
    return representative;
  }
  if (!text) return { id: null, name: '' };
  if (allowLegacyText) return { id: null, name: text };
  throw createHttpError(400, 'Customer representative id is required.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
}

function resolveArticleName({ requestedArticle, canonicalArticle, storedArticle = '', storedOriginalArticle = '' }) {
  const article = asText(requestedArticle) || asText(storedArticle) || asText(canonicalArticle);
  const originalArticle = asText(storedOriginalArticle) || asText(storedArticle) || asText(canonicalArticle);
  const changed = Boolean(article && originalArticle && article !== originalArticle);
  return {
    article,
    articleOriginal: changed ? originalArticle : null,
    articleChanged: changed,
  };
}

function assertArticleNameSchema(positionCols) {
  const hasOriginal = hasColumn(positionCols, 'tap_Artikelname_Original');
  const hasChanged = hasColumn(positionCols, 'tap_Artikelname_Gewechselt');
  const hasArticleIndex = hasColumn(positionCols, 'tap_Artikelindex');
  if (!hasOriginal || !hasChanged || !hasArticleIndex) {
    throw createHttpError(503, 'Temp order position table is missing article name or article index support. Apply the migration first.', {
      code: 'TEMP_ORDER_ARTICLE_NAME_OR_INDEX_SCHEMA_MISSING',
    });
  }
}

async function resolvePositionDatabase(req, beNumber) {
  const sourceMandantId = parseMandantIdFromBeNumber(beNumber);
  if (sourceMandantId === null || Number(req.database?.firmaId) === sourceMandantId) {
    return req.database;
  }
  return getDatabaseConnectionForIdentityById(req.userIdentity, sourceMandantId);
}

function assertPositionsBelongToActiveMandant(req, positions) {
  for (const position of Array.isArray(positions) ? positions : []) {
    const beNumber = asText(position?.beNumber);
    const sourceMandantId = parseMandantIdFromBeNumber(beNumber);
    if (sourceMandantId !== null && Number(req.database?.firmaId) !== sourceMandantId) {
      throw createHttpError(403, 'Fremde VL-Mandanten sind im Auftrag nicht zulaessig.', {
        code: 'FOREIGN_VL_READ_ONLY',
        beNumber,
        sourceMandantId,
      });
    }
  }
}

async function loadTempOrderPickupAddresses(req, positions) {
  assertPositionsBelongToActiveMandant(req, positions);
  return loadPickupAddresses({
    positions,
    resolveDatabase: (beNumber) => resolvePositionDatabase(req, beNumber),
  });
}

async function applyFcaPickupAddress(req, body, orderLevel, positions) {
  if (!isFcaIncoterm(orderLevel.incotermText)) return;
  const stocked = positions.filter((position) => position.beNumber);
  const summary = await loadTempOrderPickupAddresses(req, stocked);
  if (stocked.length < positions.length) summary.unresolved.push(...positions.filter((position) => !position.beNumber));
  Object.assign(orderLevel, normalizePickupAddressInput(body, summary));
}

function normalizeTempOrderCompanyId(value) {
  const text = asText(value);
  if (!text) return null;

  const companyId = Number(text);
  return Number.isSafeInteger(companyId) && companyId >= 0 ? companyId : null;
}

async function requireVisibleCustomer(req, customerId) {
  const id = asText(customerId);
  if (!id) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }

  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database);
  const customer = await loadVisibleCustomer(req.database, id, accessScope);
  if (!customer) {
    throw createHttpError(404, `customers not found: ${id}`, { code: 'CUSTOMER_NOT_FOUND', id });
  }
  return customer;
}

function normalizeTempOrderOwnerScope(scope) {
  return asText(scope).toLowerCase() === 'mine' ? 'mine' : 'all';
}

function normalizeTempOrderStatus(status) {
  const value = asText(status).toLowerCase();
  return value === 'draft' || value === 'sent' || value === 'rework' ? value : 'all';
}

function normalizeTempOrderCreatedPeriod(period) {
  const value = asText(period).toLowerCase();
  return value === 'today' || value === 'week' ? value : 'all';
}

function normalizeStoredTempOrderStatus(value, legacyCompleted = false) {
  const text = asText(value);
  if (text) {
    const numeric = Number(text);
    if (Number.isInteger(numeric) && (numeric >= 0 || numeric === PURCHASE_RESERVATION_STATUS)) return numeric;
  }
  return legacyCompleted ? TEMP_ORDER_STATUS.APP_FINALIZED : TEMP_ORDER_STATUS.DRAFT;
}

function isTempOrderEditableStatus(value, legacyCompleted = false) {
  const status = normalizeStoredTempOrderStatus(value, legacyCompleted);
  return status === TEMP_ORDER_STATUS.DRAFT || status === TEMP_ORDER_STATUS.NEEDS_REWORK;
}

function isTempOrderFinalizedStatus(value, legacyCompleted = false) {
  const status = normalizeStoredTempOrderStatus(value, legacyCompleted);
  return status === TEMP_ORDER_STATUS.APP_FINALIZED || status === TEMP_ORDER_STATUS.CS_ACCEPTED;
}

function shouldRetryExistingOrderMail(existingOutbox) {
  return Boolean(existingOutbox)
    && asText(existingOutbox.status).toLowerCase() !== 'sent';
}

function buildTempOrderOwnerFilter(userShortCode, isFullAccess, column = '[ta_CreatedBy]', requestedScope = 'all') {
  const scope = isFullAccess ? normalizeTempOrderOwnerScope(requestedScope) : 'mine';
  if (scope === 'all') {
    return { whereSql: '', params: [], scope };
  }
  return {
    whereSql: ` AND LOWER(COALESCE(${column}, '')) = ?`,
    params: [String(userShortCode || '').toLowerCase()],
    scope,
  };
}

function buildTempOrderStatusFilter(status, column = '[o].[ta_Status]') {
  const normalizedStatus = normalizeTempOrderStatus(status);
  if (normalizedStatus === 'sent') {
    return { whereSql: ` AND COALESCE(${column}, 0) IN (1, 2)`, status: normalizedStatus };
  }
  if (normalizedStatus === 'draft') {
    return { whereSql: ` AND COALESCE(${column}, 0) = 0`, status: normalizedStatus };
  }
  if (normalizedStatus === 'rework') {
    return { whereSql: ` AND COALESCE(${column}, 0) = 3`, status: normalizedStatus };
  }
  return { whereSql: '', status: normalizedStatus };
}

function buildTempOrderCreatedPeriodFilter(period, column = '[o].[ta_CreateDate]') {
  const normalizedPeriod = normalizeTempOrderCreatedPeriod(period);
  if (normalizedPeriod === 'today') {
    return {
      whereSql: ` AND ${column} >= CONVERT(date, GETDATE()) AND ${column} < DATEADD(DAY, 1, CONVERT(date, GETDATE()))`,
      period: normalizedPeriod,
    };
  }
  if (normalizedPeriod === 'week') {
    const mondayOffset = "(DATEDIFF(DAY, CONVERT(date, '19000101', 112), CONVERT(date, GETDATE())) % 7)";
    const weekStart = `DATEADD(DAY, -${mondayOffset}, CONVERT(date, GETDATE()))`;
    const nextWeekStart = `DATEADD(DAY, 7 - ${mondayOffset}, CONVERT(date, GETDATE()))`;
    return {
      whereSql: ` AND ${column} >= ${weekStart} AND ${column} < ${nextWeekStart}`,
      period: normalizedPeriod,
    };
  }
  return { whereSql: '', period: normalizedPeriod };
}

function normalizeAttachmentFileName(value) {
  const text = asText(value);
  if (!text) return '';
  if (!MULTIPART_MOJIBAKE_PATTERN.test(text)) {
    return text;
  }

  try {
    const decoded = Buffer.from(text, 'latin1').toString('utf8').replace(/\0/g, '').trim();
    if (!decoded || decoded.includes('\uFFFD')) {
      return text;
    }
    return decoded;
  } catch {
    return text;
  }
}

function buildContentDisposition(fileName, fallbackName) {
  const resolved = normalizeAttachmentFileName(fileName) || fallbackName;
  const asciiFallback = resolved
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\r\n]/g, '')
    || fallbackName;
  const encoded = encodeURIComponent(resolved)
    .replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function asBit(value, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === true || value === 1 || value === '1' || String(value).toLowerCase() === 'true') return 1;
  return 0;
}

function asInt(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(n);
}

function asSalePrice(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (String(value).trim() === '') return null;
  const price = Number(value);
  // Validate before rounding to the existing integer price storage.
  if (!Number.isFinite(price) || price < 0) return null;
  return Math.round(price);
}

function parseDeliveryAddressId(value) {
  if (value === undefined || value === null || asText(value) === '') {
    return { provided: false, id: null };
  }
  const text = asText(value);
  const id = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(id) || id > 2147483647) {
    throw createHttpError(400, 'Invalid delivery address id.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
  }
  return { provided: true, id };
}

function parseJsonField(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function getRequestBody(req) {
  const body = req && req.body && typeof req.body === 'object' ? req.body : {};
  const positions = Array.isArray(body.positions) ? body.positions : parseJsonField(body.positions, undefined);
  return positions === undefined ? body : { ...body, positions };
}

function normalizeAttachmentInput(req) {
  const body = getRequestBody(req);
  const rawRemovalIds = parseJsonField(body?.removeAttachmentIds, []);
  const requestedRemovalIds = Array.isArray(rawRemovalIds) ? rawRemovalIds : [];
  const removeAttachmentIds = [...new Set(requestedRemovalIds.map(Number))];
  if (removeAttachmentIds.some((attachmentId) => !Number.isSafeInteger(attachmentId) || attachmentId <= 0)) {
    throw createHttpError(400, 'Invalid attachment id.', { code: 'INVALID_ATTACHMENT_ID' });
  }
  const files = (Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []))
    .map((file) => ({
      buffer: file.buffer,
      fileName: normalizeAttachmentFileName(file.originalname) || 'attachment',
      mimeType: asText(file.mimetype) || 'application/octet-stream',
      sizeBytes: Number(file.size || file.buffer?.length || 0),
    }));
  return {
    files,
    removeAttachmentIds,
    removeLegacySingle: asBit(body?.removeAttachment, 0) === 1,
  };
}

function mapTempOrderAttachment(row) {
  return {
    id: Number(row.id),
    fileName: normalizeAttachmentFileName(row.fileName) || 'attachment',
    mimeType: asText(row.mimeType) || 'application/octet-stream',
    sizeBytes: Number(row.sizeBytes || 0),
    createdAt: row.createdAt || null,
  };
}

async function loadTempOrderAttachments(orderId) {
  const rows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT
      [tfa_ID] AS id,
      [tfa_FileName] AS fileName,
      [tfa_MimeType] AS mimeType,
      [tfa_SizeBytes] AS sizeBytes,
      [tfa_CreatedAt] AS createdAt
    FROM ${TEMP_ORDER_ATTACHMENT_TABLE}
    WHERE [tfa_ta_id] = ?
      AND [tfa_DeletedAt] IS NULL
    ORDER BY [tfa_ID] ASC
  `, [orderId]);
  return (Array.isArray(rows) ? rows : []).map(mapTempOrderAttachment);
}

async function mapTempOrderWithAttachments(order, orderId) {
  const attachments = await loadTempOrderAttachments(orderId);
  return {
    ...order,
    attachments,
    hasAttachment: attachments.length > 0,
    attachmentFileName: attachments.map((attachment) => attachment.fileName).join(', '),
    attachmentMimeType: attachments.length === 1 ? attachments[0].mimeType : null,
  };
}

async function insertTempOrderAttachments(query, { orderId, files, userShortCode, createdAt }) {
  const attachmentFiles = Array.isArray(files) ? files : [];
  const insertBatchSize = 100;
  for (let offset = 0; offset < attachmentFiles.length; offset += insertBatchSize) {
    const batch = attachmentFiles.slice(offset, offset + insertBatchSize);
    const valueSql = batch
      .map(() => '(?, ?, ?, CAST(? AS VARBINARY(MAX)), ?, 0, ?, ?)')
      .join(', ');
    const params = batch.flatMap((file) => [
      orderId,
      file.fileName,
      file.mimeType,
      file.buffer,
      file.sizeBytes,
      userShortCode,
      createdAt,
    ]);
    await query(`
      INSERT INTO ${TEMP_ORDER_ATTACHMENT_TABLE} (
        [tfa_ta_id], [tfa_FileName], [tfa_MimeType], [tfa_Content], [tfa_SizeBytes],
        [tfa_IsLegacy], [tfa_CreatedBy], [tfa_CreatedAt]
      )
      VALUES ${valueSql}
    `, params);
  }
}

function resolveLang(req) {
  const raw = String(req?.header?.('x-lang') || '').trim().toLowerCase();
  return raw === 'en' ? 'en' : 'de';
}

function normalizeTotal(rows) {
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row || typeof row !== 'object') return null;
  return row.total ?? row.TOTAL ?? row.Total ?? Object.values(row)[0] ?? null;
}

function mapTempOrderRow(row) {
  const orderStatus = normalizeStoredTempOrderStatus(row.ta_Status, row.ta_completed);
  return {
    id: row.ta_id,
    companyId: row.ta_company_id,
    isIntercompany: Boolean(row.ta_is_intercompany),
    orderIndex: asText(row.ta_Auftragsindex) || null,
    clientReferenceId: row.ta_ClientReferenceId,
    customerOrderNumber: asText(row.ta_KundenAuftragsnummer) || null,
    distributor: row.ta_distributor,
    distributorLogo: row.ta_distributorLogo,
    clientName: row.ta_client_name,
    clientAddress: row.ta_client_address,
    clientRepresentative: row.ta_client_representative,
    clientRepresentativeId: row.ta_client_representative_id === null || row.ta_client_representative_id === undefined
      ? null
      : Number(row.ta_client_representative_id),
    comment: row.ta_comment,
    returnComment: asText(row.ta_return_comment),
    specialPaymentCondition: Boolean(row.ta_special_payment_condition),
    specialPaymentText: asText(row.ta_special_payment_text),
    specialPaymentId: row.ta_special_payment_id === null || row.ta_special_payment_id === undefined ? null : Number(row.ta_special_payment_id),
    deliveryTypeId: row.ta_delivery_type_id === null || row.ta_delivery_type_id === undefined ? null : Number(row.ta_delivery_type_id),
    deliveryType: asText(row.ta_delivery_type),
    packagingTypeId: row.ta_packaging_type_id === null || row.ta_packaging_type_id === undefined
      ? null
      : Number(row.ta_packaging_type_id),
    packagingType: asText(row.ta_packaging_type),
    deliveryDate: row.ta_delivery_date || null,
    deliveryAddress: asText(row.ta_delivery_address),
    deliveryAddressId: row.ta_delivery_address_id === null || row.ta_delivery_address_id === undefined || row.ta_delivery_address_id === ''
      ? null
      : Number(row.ta_delivery_address_id),
    deliveryAddressChanged: Boolean(row.ta_delivery_address_changed),
    completed: Boolean(row.ta_completed),
    finalized: isTempOrderFinalizedStatus(orderStatus),
    orderStatus,
    editable: isTempOrderEditableStatus(orderStatus),
    closingDate: row.ta_closing_date,
    completedBy: row.ta_CompletedBy,
    createdBy: row.ta_CreatedBy,
    createdAt: row.ta_CreateDate,
    lastModifiedBy: row.ta_LastModifiedBy,
    lastModifiedDate: row.ta_LastModifiedDate,
    passedTo: row.ta_PassedTo,
    receivedFrom: row.ta_ReceivedFrom,
    passedToUserId: row.ta_PassedToUserId,
    receivedFromUserId: row.ta_ReceivedFromUserId,
    isConfirmed: Boolean(row.ta_IsConfirmed),
    hasAttachment: row.ta_Attachment !== null && row.ta_Attachment !== undefined,
    attachmentFileName: normalizeAttachmentFileName(row.ta_AttachmentFileName),
    attachmentMimeType: asText(row.ta_AttachmentMimeType),
  };
}

async function loadOrderMailState(orderId) {
  let rows;
  try {
    rows = await runSQLQuerySqlServer(config.sql.database, `
      SELECT TOP 1
        [om_Status] AS status,
        [om_Recipient] AS recipient,
        [om_RecipientSource] AS recipientSource,
        [om_AttemptCount] AS attemptCount,
        [om_SentAt] AS sentAt,
        [om_LastError] AS lastError
      FROM ${ORDER_MAIL_OUTBOX_TABLE}
      WHERE [om_OrderID] = ?
    `, [orderId]);
  } catch (error) {
    const message = String(error?.message || '').toLowerCase();
    if (message.includes('invalid object name') && message.includes('ordermailoutbox')) return null;
    throw error;
  }
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!row) return null;
  return {
    status: asText(row.status),
    recipient: asText(row.recipient),
    recipientSource: asText(row.recipientSource),
    attemptCount: Number(row.attemptCount || 0),
    sentAt: row.sentAt || null,
    lastError: asText(row.lastError) || null,
  };
}

function validateFinalOrder(order, positions) {
  if (!order?.clientReferenceId || !order?.clientName || !order?.clientAddress
    || !order?.deliveryType || !order?.packagingType || !order?.deliveryAddress
    || !order?.specialPaymentText) {
    throw createHttpError(400, 'Final order is incomplete.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
  }
  if (!Array.isArray(positions) || positions.length === 0) {
    throw createHttpError(400, 'At least one position is required.', { code: 'TEMP_ORDER_MISSING_POSITIONS' });
  }
  const invalidPosition = positions.find((position) => (
    (!position?.pendingPurchaseId && (!asText(position?.beNumber) || !asText(position?.warehouse)))
    || !position?.deliveryDate
    || Number(position?.amountInKg) <= 0
    || asSalePrice(position?.price) === null
    || (!position?.pendingPurchaseId && Number(position?.costPrice) <= 0)
  ));
  if (invalidPosition) {
    throw createHttpError(400, 'Final order contains an incomplete position.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
  }
}

function mapTempOrderWithPositions(row, positions) {
  const base = mapTempOrderRow(row);
  const list = (Array.isArray(positions) ? positions : []).map((p) => ({
    ...p,
    isIntercompany: Boolean(p.isIntercompany),
    articleIndex: asText(p.articleIndex) || null,
    wpzId: p.wpzId === null || p.wpzId === undefined ? null : Number(p.wpzId),
    wpzOriginal: p.wpzOriginal === null || p.wpzOriginal === undefined ? null : Boolean(p.wpzOriginal),
    wpzComment: asText(p.wpzComment),
    articleOriginal: asText(p.articleOriginal) || null,
    articleChanged: Boolean(p.articleChanged),
    originalPackagingType: asText(p.originalPackagingType),
    originalPackagingTypeId: p.originalPackagingTypeId === null || p.originalPackagingTypeId === undefined
      ? null
      : Number(p.originalPackagingTypeId),
    packagingTypeChanged: Boolean(p.packagingTypeChanged),
  }));
  return {
    ...base,
    positions: list,
  };
}

function normalizePositionsInput(body) {
  const positionsValue = Array.isArray(body?.positions) ? body.positions : parseJsonField(body?.positions, []);
  const positions = Array.isArray(positionsValue) ? positionsValue : [];
  if (positions.length > 0) return positions;
  return [{
    beNumber: body?.beNumber,
    warehouseId: body?.warehouseId,
    article: body?.article,
    ...articleTextFields(body),
    deliveryDate: body?.deliveryDate,
    amountInKg: body?.amountInKg,
    pricePerKg: body?.pricePerKg,
    salePricePerKg: body?.salePricePerKg,
    costPricePerKg: body?.costPricePerKg,
    reservationInKg: body?.reservationInKg,
    reservationDate: body?.reservationDate,
    wpzId: body?.wpzId,
    wpzOriginal: body?.wpzOriginal,
    wpzComment: body?.wpzComment,
  }];
}

function toId(name) {
  return `[${String(name || '').replace(/]/g, ']]')}]`;
}

function hasColumn(columns, name) {
  const target = String(name || '').trim().toLowerCase();
  return Boolean(target) && (columns || []).some((col) => String(col || '').trim().toLowerCase() === target);
}

async function getTableColumns(database, tableName, schemaName = APP_SCHEMA_NAME) {
  const sql = `
    SELECT [COLUMN_NAME] AS col
    FROM [INFORMATION_SCHEMA].[COLUMNS]
    WHERE [TABLE_SCHEMA] = ? AND [TABLE_NAME] = ?
  `;
  const rows = await runSQLQuerySqlServer(database, sql, [schemaName, tableName]);
  return (Array.isArray(rows) ? rows : [])
    .map((r) => asText(r.col))
    .filter(Boolean);
}

async function getTempOrderHeaderSelectSql() {
  const excluded = new Set(['ta_attachment', 'ta_attachmentfilename', 'ta_attachmentmimetype']);
  const columns = await getTableColumns(config.sql.database, TEMP_ORDER_TABLE_NAME);
  const selected = columns.filter((column) => !excluded.has(column.toLowerCase()));
  if (!selected.length) {
    throw createHttpError(503, 'Temp order table columns could not be read.', { code: 'TEMP_ORDER_SCHEMA_MISSING' });
  }
  return selected.map(toId).join(', ');
}

function resolveColumn(columns, candidates) {
  const byLower = new Map((columns || []).map((c) => [String(c).toLowerCase(), c]));
  for (const c of candidates) {
    const hit = byLower.get(String(c).toLowerCase());
    if (hit) return hit;
  }
  return null;
}

async function loadReservationForOrder(database, beNumber, warehouseId, userShortCode, isFullAccess = false) {
  const ownerSql = isFullAccess
    ? ''
    : "      AND LOWER(COALESCE([bePR_reserviertVon], '')) = ?";
  const rows = await runSQLQueryAccess(database, `
    SELECT TOP 1
      [bePR_Anzahl] AS amount,
      [bePR_gueltigBis] AS reservationDate
    FROM [dbo].[tblBest_Pos_Reserviert]
    WHERE [bePR_BEposID] = ?
      AND [bePR_LagerID] = ?
${ownerSql}
  `, [
    beNumber,
    warehouseId,
    ...(isFullAccess ? [] : [asText(userShortCode).toLowerCase()]),
  ]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  const amount = Number(row?.amount);
  if (!row || !Number.isFinite(amount) || amount <= 0) {
    throw createHttpError(409, 'Reservation is no longer available for this employee.', {
      code: 'RESERVATION_NOT_FOUND',
      beNumber,
      warehouseId,
    });
  }
  return {
    amount,
    reservationDate: row.reservationDate || null,
  };
}

async function resolveReservationInput({ database, beNumber, warehouseId, raw, userShortCode, isFullAccess = false }) {
  const hasReservationAmount = raw?.reservationInKg !== undefined
    && raw?.reservationInKg !== null
    && raw?.reservationInKg !== '';
  const requestedReservationAmount = hasReservationAmount
    ? asInt(raw.reservationInKg, 0)
    : null;
  let reservationDate = raw?.reservationDate ? new Date(raw.reservationDate) : null;
  if (raw?.reservationDate && Number.isNaN(reservationDate.getTime())) {
    throw createHttpError(400, 'Invalid reservation end date.', { code: 'INVALID_RESERVATION_END_DATE' });
  }
  if (!(requestedReservationAmount > 0)) {
    return {
      reservationInKg: requestedReservationAmount,
      reservationDate: reservationDate ? reservationDate.toISOString() : null,
    };
  }

  const reservation = await loadReservationForOrder(database, beNumber, warehouseId, userShortCode, isFullAccess);
  reservationDate = reservation.reservationDate ? new Date(reservation.reservationDate) : reservationDate;
  return {
    reservationInKg: reservation.amount,
    reservationDate: reservationDate && !Number.isNaN(reservationDate.getTime())
      ? reservationDate.toISOString()
      : null,
  };
}

async function loadDeliveryType(database, beNumber) {
  const sql = `
    SELECT TOP 1 b.[be_Lieferbedingung] AS deliveryType
    FROM [dbo].[tblBest_Position] p
    INNER JOIN [dbo].[tblBestellung] b ON b.[be_Bestellindex] = p.[beP_BestellIndex]
    WHERE COALESCE(p.[beP_BEposID], '') = ?
  `;
  const rows = await runSQLQueryAccess(database, sql, [beNumber]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  return asText(row?.deliveryType || '');
}

async function loadLatestWpzId(database, beNumber) {
  const sql = `
    SELECT TOP 1 [bePZ_ID] AS wpzId
    FROM [dbo].[tblBest_Pos_WPZ]
    WHERE COALESCE([bePZ_BEposID], '') = ?
    ORDER BY [bePZ_ID] DESC
  `;
  const rows = await runSQLQueryAccess(database, sql, [beNumber]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  const id = Number(row?.wpzId);
  return Number.isFinite(id) && id > 0 ? id : null;
}

async function loadIncoterms(database, lang) {
  const safeLang = String(lang || 'de').toLowerCase() === 'en' ? 'en' : 'de';
  const sql = `
    SELECT [lib_ID] AS id, [lib_Lieferbedingung] AS text
    FROM [dbo].[tblLieferbedingungen]
    WHERE LOWER(COALESCE([lib_SprachID], '')) = ?
      AND COALESCE([lib_Lieferbedingung], '') <> ''
    ORDER BY [lib_Lieferbedingung] ASC
  `;
  const rows = await runSQLQueryAccess(database, sql, [safeLang]);
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    id: Number(r.id),
    text: asText(r.text),
  })).filter((x) => Number.isFinite(x.id) && x.id > 0 && x.text);
}

async function loadIncotermById(database, incotermId, lang) {
  const safeLang = String(lang || 'de').toLowerCase() === 'en' ? 'en' : 'de';
  const id = asInt(incotermId, 0);
  if (!id) return null;
  const sql = `
    SELECT TOP 1 [lib_ID] AS id, [lib_Lieferbedingung] AS text
    FROM [dbo].[tblLieferbedingungen]
    WHERE [lib_ID] = ?
      AND LOWER(COALESCE([lib_SprachID], '')) = ?
  `;
  const rows = await runSQLQueryAccess(database, sql, [id, safeLang]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!row) return null;
  return {
    id: Number(row.id),
    text: asText(row.text),
  };
}

async function loadPaymentTexts(lang) {
  const safeLang = String(lang || 'de').toLowerCase() === 'en' ? 'en' : 'de';
  const sql = `
    SELECT [zaS_ID] AS id, [zaS_Zahl_Text] AS text
    FROM [dbo].[tblZahltext_Sprachen]
    WHERE LOWER(COALESCE([zaS_SprachID], '')) = ?
      AND COALESCE([zaS_Zahl_Text], '') <> ''
    ORDER BY [zaS_Zahl_Text] ASC
  `;
  const rows = await runSQLQuerySqlServer(config.sql.database, sql, [safeLang]);
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    id: Number(r.id),
    text: asText(r.text),
  })).filter((x) => Number.isFinite(x.id) && x.id > 0 && x.text);
}

async function loadPaymentTextById(paymentId, lang) {
  const safeLang = String(lang || 'de').toLowerCase() === 'en' ? 'en' : 'de';
  const id = asInt(paymentId, 0);
  if (!id) return null;
  const sql = `
    SELECT TOP 1 [zaS_ID] AS id, [zaS_Zahl_Text] AS text
    FROM [dbo].[tblZahltext_Sprachen]
    WHERE [zaS_ID] = ?
      AND LOWER(COALESCE([zaS_SprachID], '')) = ?
  `;
  const rows = await runSQLQuerySqlServer(config.sql.database, sql, [id, safeLang]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!row) return null;
  return {
    id: Number(row.id),
    text: asText(row.text),
  };
}

async function loadCustomerPaymentDefaultId(database, clientReferenceId) {
  const id = asText(clientReferenceId);
  if (!id) return null;
  const rows = await runSQLQueryAccess(database, `
    SELECT TOP 1 [kd_Zahltext] AS paymentTextId
    FROM [dbo].[tblKunden]
    WHERE [kd_KdNR] = ?
  `, [id]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  const paymentTextId = Number(row?.paymentTextId);
  return Number.isFinite(paymentTextId) && paymentTextId > 0 ? paymentTextId : null;
}

async function normalizeOrderLevelInput(
  req,
  body,
  clientAddress,
  lang,
  { allowLegacyText = false } = {},
) {
  const specialPaymentCondition = asBit(body?.specialPaymentCondition, 0);
  const customerPaymentDefaultId = await loadCustomerPaymentDefaultId(req.database, body?.clientReferenceId);
  const requestedPaymentId = asInt(body?.specialPaymentId, 0) || null;
  const effectivePaymentId = specialPaymentCondition
    ? (requestedPaymentId || customerPaymentDefaultId)
    : (customerPaymentDefaultId || requestedPaymentId);
  const specialPayment = await loadPaymentTextById(effectivePaymentId, lang);
  if (!specialPayment) {
    throw createHttpError(400, 'Invalid special payment text.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
  }

  const incotermIdInput = body?.incotermId ?? body?.deliveryTypeId;
  let incoterm = null;
  if (incotermIdInput !== undefined && incotermIdInput !== null && incotermIdInput !== '') {
    incoterm = await loadIncotermById(req.database, incotermIdInput, lang);
    if (!incoterm) {
      throw createHttpError(400, 'Invalid incoterm.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
  }
  if (!incoterm) {
    throw createHttpError(400, 'Invalid incoterm.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
  }

  const packagingTypeIdInput = body?.packagingTypeId;
  let packagingType = null;
  let packagingTypeId = null;
  if (packagingTypeIdInput !== undefined && packagingTypeIdInput !== null && asText(packagingTypeIdInput) !== '') {
    const packaging = await loadPackagingTypeById(packagingTypeIdInput, lang);
    if (!packaging) {
      throw createHttpError(400, 'Invalid packaging type id.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
    packagingType = packaging.text;
    packagingTypeId = packaging.id;
  } else if (allowLegacyText) {
    packagingType = asText(body?.packagingType);
    if (packagingType) {
      packagingTypeId = await loadPackagingTypeIdByText(packagingType);
    }
  }
  if (!packagingType) {
    throw createHttpError(400, 'Packaging type id is required.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
  }

  if (isFcaIncoterm(incoterm.text)) {
    // Resolve from the source positions after they have been validated. Never
    // fall back to the sales customer's address in pickup mode.
    return {
      specialPaymentCondition,
      specialPaymentText: specialPayment?.text || null,
      specialPaymentId: specialPayment?.id || null,
      incotermText: incoterm.text,
      incotermId: incoterm.id,
      packagingType,
      packagingTypeId,
      deliveryAddress: null,
      deliveryAddressId: null,
      deliveryAddressChanged: 1,
    };
  }

  const deliveryAddressChanged = asBit(body?.deliveryAddressChanged ?? body?.deliveryAddressManual, 0);
  const requestedDeliveryAddressId = parseDeliveryAddressId(body?.deliveryAddressId);
  const submittedDeliveryAddress = asText(body?.deliveryAddress);
  let deliveryAddressId = null;
  let deliveryAddress = submittedDeliveryAddress || clientAddress;
  if (!deliveryAddressChanged || requestedDeliveryAddressId.provided) {
    const deliveryAddresses = await loadCustomerDeliveryAddresses(req.database, body?.clientReferenceId);
    const selectedAddress = requestedDeliveryAddressId.provided
      ? deliveryAddresses.find((address) => Number(address.id) === requestedDeliveryAddressId.id)
      : deliveryAddresses.find((address) => address.text === submittedDeliveryAddress);
    if (requestedDeliveryAddressId.provided && !selectedAddress) {
      throw createHttpError(400, 'Delivery address does not belong to the selected customer.', {
        code: 'INVALID_TEMP_ORDER_PAYLOAD',
      });
    }
    if (selectedAddress) {
      deliveryAddressId = Number(selectedAddress.id);
      deliveryAddress = selectedAddress.text || submittedDeliveryAddress || clientAddress;
    }
  }
  if (!deliveryAddress) {
    throw createHttpError(400, 'Invalid delivery address.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
  }

  return {
    specialPaymentCondition,
    specialPaymentText: specialPayment?.text || null,
    specialPaymentId: specialPayment?.id || null,
    incotermText: incoterm?.text || null,
    incotermId: incoterm?.id || null,
    packagingType,
    packagingTypeId,
    deliveryAddress,
    deliveryAddressId,
    deliveryAddressChanged,
  };
}

async function loadOrderPositions(orderId) {
  try {
    const cols = await getTableColumns(config.sql.database, TEMP_ORDER_POSITION_TABLE_NAME);
    if (!cols.length) return [];

    const cOrderId = resolveColumn(cols, ['tap_ta_id', 'taP_ta_id', 'ta_id']);
    if (!cOrderId) return [];

    const cLineNo = resolveColumn(cols, ['tap_line_no', 'taP_line_no', 'line_no']);
    const cId = resolveColumn(cols, ['tap_id', 'taP_id', 'id']);
    const cBeNumber = resolveColumn(cols, ['tap_be_number', 'taP_be_number', 'be_number']);
    const cArticleIndex = resolveColumn(cols, ['tap_Artikelindex', 'tap_article_index', 'taP_article_index', 'article_index']);
    const cArticle = resolveColumn(cols, ['tap_article', 'taP_article', 'article']);
    const cArticleOriginal = resolveColumn(cols, ['tap_Artikelname_Original']);
    const cArticleChanged = resolveColumn(cols, ['tap_Artikelname_Gewechselt']);
    const cAmount = resolveColumn(cols, ['tap_amount_in_kg', 'taP_amount_in_kg', 'amount_in_kg']);
    const cWarehouse = resolveColumn(cols, ['tap_warehouse', 'taP_warehouse', 'warehouse']);
    const cPrice = resolveColumn(cols, ['tap_price', 'taP_price', 'price']);
    const cEp = resolveColumn(cols, ['tap_ep', 'taP_ep', 'ep']);
    const cDeliveryDate = resolveColumn(cols, ['tap_delivery_date']);
    const cValutaDate = resolveColumn(cols, ['tap_ValutaDatum']);
    const cReservationInKg = resolveColumn(cols, ['tap_reservation_in_kg', 'taP_reservation_in_kg', 'reservation_in_kg']);
    const cReservationDate = resolveColumn(cols, ['tap_reservation_date', 'taP_reservation_date', 'reservation_date']);
    const cAbout = resolveColumn(cols, ['tap_about', 'taP_about', 'about']);
    const cMfi = resolveColumn(cols, ['tap_mfi', 'taP_mfi', 'mfi']);
    const cWpzId = resolveColumn(cols, ['tap_wpz_id']);
    const cWpzOriginal = resolveColumn(cols, ['tap_wpz_original']);
    const cWpzComment = resolveColumn(cols, ['tap_wpz_comment']);
    const cOriginalPackagingType = resolveColumn(cols, ['tap_Verpackungsart']);
    const cOriginalPackagingTypeId = resolveColumn(cols, ['tap_Verpackungsart_id']);
    const cPackagingTypeChanged = resolveColumn(cols, ['tap_Verpackungsart_Gewechselt']);
    const cOfferPositionId = resolveColumn(cols, ['tap_offer_position_id']);
    const cPurchasePositionId = resolveColumn(cols, ['tap_purchase_position_id']);
    const cOptionPositionId = resolveColumn(cols, ['tap_option_position_id']);

    const pick = (col, alias) => (col ? `${toId(col)} AS ${toId(alias)}` : `NULL AS ${toId(alias)}`);
    const effectiveValutaDate = cValutaDate && cDeliveryDate
      ? `COALESCE(${toId(cValutaDate)}, ${toId(cDeliveryDate)}) AS [valutaDate]`
      : pick(cValutaDate, 'valutaDate');
    const sql = `
      SELECT
        ${pick(cId, 'id')},
        ${pick(cOrderId, 'orderId')},
        ${pick(cLineNo, 'lineNo')},
        ${pick(cBeNumber, 'beNumber')},
        ${pick(cArticleIndex, 'articleIndex')},
        ${pick(cArticle, 'article')},
        [tap_Zusatztext] AS articleText, [tap_Zusatztext_Original] AS articleTextOriginal,
        ${pick(cArticleOriginal, 'articleOriginal')},
        ${pick(cArticleChanged, 'articleChanged')},
        ${pick(cAmount, 'amountInKg')},
        ${pick(cWarehouse, 'warehouse')},
        ${pick(cPrice, 'price')},
        ${pick(cEp, 'costPrice')},
        ${pick(cDeliveryDate, 'deliveryDate')},
        ${effectiveValutaDate},
        ${pick(cReservationInKg, 'reservationInKg')},
        ${pick(cReservationDate, 'reservationDate')},
        ${pick(cAbout, 'about')},
        ${pick(cMfi, 'mfi')},
        ${pick(cOriginalPackagingType, 'originalPackagingType')},
        ${pick(cOriginalPackagingTypeId, 'originalPackagingTypeId')},
        ${pick(cWpzId, 'wpzId')},
        ${pick(cWpzOriginal, 'wpzOriginal')},
        ${pick(cWpzComment, 'wpzComment')},
        ${pick(cPackagingTypeChanged, 'packagingTypeChanged')},
        ${pick(cOfferPositionId, 'offerPositionId')},
        ${pick(cPurchasePositionId, 'purchasePositionId')},
        ${pick(resolveColumn(cols, ['tap_is_intercompany']), 'isIntercompany')},
        ${pick(cOptionPositionId, 'optionPositionId')}
      FROM ${TEMP_ORDER_POSITION_TABLE}
      WHERE ${toId(cOrderId)} = ?
      ORDER BY ${cLineNo ? `${toId(cLineNo)} ASC` : '(SELECT 1)'}
    `;
    const rows = await runSQLQuerySqlServer(config.sql.database, sql, [orderId]);
    return Array.isArray(rows) ? rows : [];
  } catch (error) {
    logger.error(`Positionen fuer Temp-Auftrag ${orderId} konnten nicht geladen werden`, error);
    throw error;
  }
}

async function loadPositionSummariesForOrders(orderIds) {
  const ids = Array.isArray(orderIds)
    ? orderIds.map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)
    : [];
  if (!ids.length) return new Map();

  const cols = await getTableColumns(config.sql.database, TEMP_ORDER_POSITION_TABLE_NAME);
  if (!cols.length) return new Map();

  const cOrderId = resolveColumn(cols, ['tap_ta_id', 'taP_ta_id', 'ta_id']);
  if (!cOrderId) return new Map();

  const cArticle = resolveColumn(cols, ['tap_article', 'taP_article', 'article']);
  const cBeNumber = resolveColumn(cols, ['tap_be_number', 'taP_be_number', 'be_number']);
  const cArticleIndex = resolveColumn(cols, ['tap_Artikelindex', 'tap_article_index', 'taP_article_index', 'article_index']);
  const cAmount = resolveColumn(cols, ['tap_amount_in_kg', 'taP_amount_in_kg', 'amount_in_kg']);
  const cPrice = resolveColumn(cols, ['tap_price', 'taP_price', 'price']);
  const cDeliveryDate = resolveColumn(cols, ['tap_delivery_date']);
  const cValutaDate = resolveColumn(cols, ['tap_ValutaDatum']);
  const cLineNo = resolveColumn(cols, ['tap_line_no', 'taP_line_no', 'line_no']);
  const pick = (col, alias) => (col ? `${toId(col)} AS ${toId(alias)}` : `NULL AS ${toId(alias)}`);
  const effectiveValutaDate = cValutaDate && cDeliveryDate
    ? `COALESCE(${toId(cValutaDate)}, ${toId(cDeliveryDate)}) AS [valutaDate]`
    : pick(cValutaDate, 'valutaDate');
  const placeholders = ids.map(() => '?').join(', ');
  const sql = `
    SELECT
      ${pick(cOrderId, 'orderId')},
      ${pick(cArticle, 'article')},
      ${pick(cBeNumber, 'beNumber')},
      ${pick(cArticleIndex, 'articleIndex')},
      ${pick(cAmount, 'amountInKg')},
      ${pick(cPrice, 'price')},
      ${pick(resolveColumn(cols, ['tap_is_intercompany']), 'isIntercompany')},
      ${pick(cDeliveryDate, 'deliveryDate')},
      ${effectiveValutaDate}
    FROM ${TEMP_ORDER_POSITION_TABLE}
    WHERE ${toId(cOrderId)} IN (${placeholders})
    ORDER BY ${toId(cOrderId)} ASC${cLineNo ? `, ${toId(cLineNo)} ASC` : ''}
  `;
  const rows = await runSQLQuerySqlServer(config.sql.database, sql, ids);
  const map = new Map();
  for (const row of (Array.isArray(rows) ? rows : [])) {
    const orderId = Number(row.orderId);
    if (!Number.isFinite(orderId) || orderId <= 0) continue;
    if (!map.has(orderId)) map.set(orderId, []);
    map.get(orderId).push({
      isIntercompany: Boolean(row.isIntercompany),
      article: asText(row.article),
      beNumber: asText(row.beNumber),
      articleIndex: asText(row.articleIndex) || null,
      amountInKg: row.amountInKg,
      price: row.price,
      deliveryDate: row.deliveryDate || null,
      valutaDate: row.valutaDate || row.deliveryDate || null,
    });
  }
  return map;
}

router.get('/temp-orders/procurement/stock', requireMandant, asyncHandler(async (req, res) => {
  assertProcurementAccess(req.userIdentity, req.database);
  const articleIndex = asText(req.query.articleIndex).slice(0, 50);
  if (!articleIndex) throw createHttpError(400, 'Artikel fehlt.');
  const draft = await prepareOfferOrder(req, { positions: [{ articleIndex, quantity: 1, unit: 'kg' }] });
  const candidates = draft.positions[0].candidates;
  if (req.query.checkPurchaseLink === '1' && !candidates.some((lot) => Number(lot.available) > 0)
    && !await procurementSchemaReady()) {
    throw createHttpError(503, 'Die Datenbank muss für die Auftragsbeschaffung aktualisiert werden.', { code: 'PROCUREMENT_SCHEMA_MISSING' });
  }
  sendEnvelope(res, { data: candidates });
}));

router.post('/temp-orders/article-texts', requireMandant, articleTextPreview('order'));

router.post('/temp-orders/pickup-addresses', requireMandantRead, asyncHandler(async (req, res) => {
  const positions = req.body?.positions;
  if (!Array.isArray(positions) || !positions.length || positions.length > 500) {
    throw createHttpError(400, 'Bitte 1 bis 500 Positionen für den Ladeort angeben.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
  }
  const data = await loadTempOrderPickupAddresses(req, positions);
  sendEnvelope(res, { data, meta: { mandant: req.mandant } });
}));

router.get('/temp-orders/meta/by-be-number/:beNumber', requireMandant, asyncHandler(async (req, res) => {
  const beNumber = asText(req.params?.beNumber);
  if (!beNumber) {
    throw createHttpError(400, 'Missing beNumber.', { code: 'MISSING_BE_NUMBER' });
  }

  const sourceDatabase = await resolvePositionDatabase(req, beNumber);
  const packagingTypeInfo = await loadPackagingTypeInfo(sourceDatabase, beNumber);
  const deliveryType = await loadDeliveryType(sourceDatabase, beNumber);
  sendEnvelope(res, {
    status: 200,
    data: {
      beNumber,
      packagingType: packagingTypeInfo.packagingType,
      packagingTypeId: packagingTypeInfo.packagingTypeId,
      deliveryType,
    },
    meta: {
      mandant: req.mandant,
      sourceMandant: sourceDatabase?.name || req.mandant,
      sourceMandantId: sourceDatabase?.firmaId ?? null,
    },
    error: null,
  });
}));

router.get('/temp-orders/payment-texts', requireMandant, asyncHandler(async (req, res) => {
  const lang = resolveLang(req);
  const data = await loadPaymentTexts(lang);
  sendEnvelope(res, {
    status: 200,
    data,
    meta: { mandant: req.mandant, count: data.length, lang },
    error: null,
  });
}));

router.get(['/packaging-types', '/temp-orders/packaging-types'], requireMandant, asyncHandler(async (req, res) => {
  const lang = resolveLang(req);
  const data = await loadPackagingTypes(lang);
  sendEnvelope(res, {
    status: 200,
    data,
    meta: { mandant: req.mandant, count: data.length, lang },
    error: null,
  });
}));

router.get('/temp-orders/incoterms', requireMandant, asyncHandler(async (req, res) => {
  const lang = resolveLang(req);
  const data = await loadIncoterms(req.database, lang);
  sendEnvelope(res, {
    status: 200,
    data,
    meta: { mandant: req.mandant, count: data.length, lang },
    error: null,
  });
}));

router.get('/temp-orders', requireMandant, asyncHandler(async (req, res) => {
  const userIdentity = req.userIdentity;
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: true });
  const userShortCode = asText(userIdentity.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }

  const companyId = Number(req.database?.firmaId || 0);
  const { page, pageSize, q, sort, dir } = parseListParams(req.query, {
    page: 1,
    pageSize: 25,
    sort: 'ta_CreateDate',
    dir: 'DESC',
  });

  const sortMap = {
    id: '[o].[ta_id]',
    createdAt: '[o].[ta_CreateDate]',
    article: '[fp].[article]',
    clientName: '[o].[ta_client_name]',
    beNumber: '[fp].[beNumber]',
  };
  const safeSort = sortMap[String(sort || '').trim()] || '[ta_CreateDate]';
  const safeDir = normalizeDir(dir);
  const offset = (page - 1) * pageSize;

  const text = asText(q);
  const like = `%${text}%`;
  const whereText = text
    ? ` AND (
        [o].[ta_client_name] LIKE ? OR [o].[ta_comment] LIKE ?
        OR [o].[ta_Auftragsindex] LIKE ?
        OR EXISTS (
          SELECT 1
          FROM ${TEMP_ORDER_POSITION_TABLE} p
          WHERE p.[tap_ta_id] = [o].[ta_id]
            AND (p.[tap_article] LIKE ? OR p.[tap_be_number] LIKE ?)
        )
      )`
    : '';
  const whereParams = text ? [like, like, like, like, like] : [];
  const statusFilter = buildTempOrderStatusFilter(req.query?.status);
  const createdPeriodFilter = buildTempOrderCreatedPeriodFilter(req.query?.createdPeriod);
  const requestedOwnerScope = normalizeTempOrderOwnerScope(req.query?.ownerScope);
  const ownerFilter = buildTempOrderOwnerFilter(
    userShortCode,
    accessScope.isFullAccess,
    '[o].[ta_CreatedBy]',
    requestedOwnerScope,
  );

  const countSql = `
    SELECT COUNT(*) AS total
    FROM ${TEMP_ORDER_TABLE} o
    WHERE [o].[ta_company_id] = ?
    AND COALESCE([o].[ta_Status],0) <> ${PURCHASE_RESERVATION_STATUS}
    ${ownerFilter.whereSql}
    ${statusFilter.whereSql}
    ${createdPeriodFilter.whereSql}
    ${whereText}
  `;
  const totalRows = await runSQLQuerySqlServer(config.sql.database, countSql, [companyId, ...ownerFilter.params, ...whereParams]);
  const total = normalizeTotal(totalRows);

  const listSql = `
    SELECT
      [o].[ta_id] AS id,
      [o].[ta_Auftragsindex] AS orderIndex,
      [fp].[beNumber] AS beNumber,
      [fp].[article] AS article,
      [fp].[price] AS price,
      [fp].[amountInKg] AS amountInKg,
      [o].[ta_client_name] AS clientName,
      [o].[ta_CreateDate] AS createdAt,
      [o].[ta_CreatedBy] AS createdBy,
      [o].[ta_completed] AS completed,
      [o].[ta_IsConfirmed] AS isConfirmed,
      [o].[ta_is_intercompany] AS isIntercompany,
      [o].[ta_Status] AS orderStatus
    FROM ${TEMP_ORDER_TABLE} o
    OUTER APPLY (
      SELECT TOP 1
        [tap_be_number] AS beNumber,
        [tap_article] AS article,
        [tap_price] AS price,
        [tap_amount_in_kg] AS amountInKg
      FROM ${TEMP_ORDER_POSITION_TABLE} p
      WHERE p.[tap_ta_id] = o.[ta_id]
      ORDER BY p.[tap_line_no] ASC
    ) fp
    WHERE [o].[ta_company_id] = ?
    AND COALESCE([o].[ta_Status],0) <> ${PURCHASE_RESERVATION_STATUS}
    ${ownerFilter.whereSql}
    ${statusFilter.whereSql}
    ${createdPeriodFilter.whereSql}
    ${whereText}
    ORDER BY ${safeSort} ${safeDir}
    OFFSET ? ROWS FETCH NEXT ? ROWS ONLY
  `;
  const rows = await runSQLQuerySqlServer(config.sql.database, listSql, [
    companyId,
    ...ownerFilter.params,
    ...whereParams,
    offset,
    pageSize,
  ]);
  const orderIds = (rows || []).map((row) => row.id);
  const [summariesByOrderId, procurementByOrderId] = await Promise.all([
    loadPositionSummariesForOrders(orderIds),
    orderIds.length && canReadProcurement(req.userIdentity, req.database) && await procurementSchemaReady()
      ? loadOrderProcurementStatuses(orderIds, companyId) : new Map(),
  ]);

  const data = (rows || []).map((row) => ({
    id: row.id,
    orderIndex: asText(row.orderIndex) || null,
    beNumber: row.beNumber,
    article: row.article,
    clientName: row.clientName,
    price: row.price,
    amountInKg: row.amountInKg,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    completed: Boolean(row.completed),
    finalized: isTempOrderFinalizedStatus(row.orderStatus, row.completed),
    orderStatus: normalizeStoredTempOrderStatus(row.orderStatus, row.completed),
    editable: isTempOrderEditableStatus(row.orderStatus, row.completed),
    isConfirmed: Boolean(row.isConfirmed),
    isIntercompany: Boolean(row.isIntercompany),
    procurementStatus: procurementByOrderId.get(Number(row.id)) || null,
    positions: summariesByOrderId.get(Number(row.id)) || [],
  }));

  sendEnvelope(res, {
    status: 200,
    data,
    meta: {
      mandant: req.mandant,
      page,
      pageSize,
      count: data.length,
      total,
      q,
      sort,
      dir: safeDir,
      status: statusFilter.status,
      createdPeriod: createdPeriodFilter.period,
      ownerScope: ownerFilter.scope,
      canViewAll: Boolean(accessScope.isFullAccess),
    },
    error: null,
  });
}));

router.get('/temp-orders/:id', requireMandant, asyncHandler(async (req, res) => {
  const userIdentity = req.userIdentity;
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: true });
  const userShortCode = asText(userIdentity.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }

  const companyId = Number(req.database?.firmaId || 0);
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    throw createHttpError(400, `Invalid temp order id: ${req.params.id}`, { code: 'RESOURCE_NOT_FOUND' });
  }

  const ownerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess);
  const headerSelectSql = await getTempOrderHeaderSelectSql();

  const sql = `
    SELECT TOP 1 ${headerSelectSql}
    FROM ${TEMP_ORDER_TABLE}
    WHERE [ta_id] = ? AND [ta_company_id] = ?
      AND COALESCE([ta_Status],0) <> ${PURCHASE_RESERVATION_STATUS}
      ${ownerFilter.whereSql}
  `;
  const rows = await runSQLQuerySqlServer(config.sql.database, sql, [id, companyId, ...ownerFilter.params]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!row) {
    throw createHttpError(404, `temp order not found: ${id}`, { code: 'RESOURCE_NOT_FOUND', id });
  }

  let customerRequirements = { available: false, customerFound: false, missingFields: [] };
  try {
    customerRequirements = await loadCustomerOrderRequirements(req.database, row.ta_ClientReferenceId);
  } catch (error) {
    logger.warn(`Kundendaten-Pruefung fuer Temp-Auftrag ${id} konnte nicht geladen werden: ${error?.message || error}`);
  }

  sendEnvelope(res, {
    status: 200,
    data: {
      ...await mapTempOrderWithAttachments(
        mapTempOrderWithPositions(row, await loadOrderPositions(row.ta_id)),
        row.ta_id,
      ),
      ...(req.database.readOnly || (hasDelegatedAkiReadAccess(userIdentity)
        && asText(row.ta_CreatedBy).toUpperCase() !== userShortCode.toUpperCase()
        && !(await getCustomerAccessScope(userIdentity, req.database)).isFullAccess) ? { readOnly: true } : {}),
      mail: await loadOrderMailState(row.ta_id),
      customerRequirements,
      ...(canReadProcurement(userIdentity, req.database) && await procurementSchemaReady()
        ? { procurement: await loadOrderProcurement(id, companyId) } : {}),
    },
    meta: { mandant: req.mandant, id },
    error: null,
  });
}));

router.get('/temp-orders/:id/order-pdf', requireMandant, asyncHandler(async (req, res, next) => {
  const userIdentity = req.userIdentity;
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: true });
  const userShortCode = asText(userIdentity.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }

  const companyId = Number(req.database?.firmaId || 0);
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    throw createHttpError(400, `Invalid temp order id: ${req.params.id}`, { code: 'RESOURCE_NOT_FOUND' });
  }

  const ownerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess);
  const rows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT TOP 1
      [ta_Auftragsindex] AS orderIndex,
      [ta_ClientReferenceId] AS customerId
    FROM ${TEMP_ORDER_TABLE}
    WHERE [ta_id] = ? AND [ta_company_id] = ?
      ${ownerFilter.whereSql}
  `, [id, companyId, ...ownerFilter.params]);
  const tempOrder = Array.isArray(rows) && rows.length ? rows[0] : null;
  const orderIndex = asText(tempOrder?.orderIndex);
  if (!tempOrder || !orderIndex) {
    throw createHttpError(404, 'ERP order number is not available yet.', {
      code: 'TEMP_ORDER_ORDER_INDEX_NOT_AVAILABLE',
      id,
    });
  }

  const customerId = asText(tempOrder.customerId);
  const customerFilter = customerId ? 'AND COALESCE([au_KdNr], \'\') = ?' : '';
  const orderRows = await runSQLQueryAccess(req.database, `
    SELECT TOP 1
      [au_Auftragsindex] AS orderIndex,
      [au_Auftragsnummer] AS orderNumber
    FROM [dbo].[tblAuftrag]
    WHERE COALESCE([au_Auftragsindex], '') = ?
      ${customerFilter}
  `, customerId ? [orderIndex, customerId] : [orderIndex]);
  const order = Array.isArray(orderRows) && orderRows.length ? orderRows[0] : null;
  if (!order) {
    throw createHttpError(404, `Order not found: ${orderIndex}`, {
      code: 'ORDER_NOT_FOUND',
      id: orderIndex,
    });
  }

  if (!getConfiguredBaseFilePath()) {
    throw createHttpError(503, 'Order PDF storage is not configured.', {
      code: 'ORDER_PDF_STORAGE_NOT_CONFIGURED',
    });
  }
  const orderNumber = asText(order.orderNumber) || asText(order.orderIndex) || orderIndex;
  const pdf = await resolveLatestOrderPdf({
    companyName: req.database?.name,
    orderNumber,
  });
  if (!pdf) {
    throw createHttpError(404, `Order PDF not found: ${orderNumber}`, {
      code: 'ORDER_PDF_NOT_FOUND',
      orderNumber,
    });
  }

  const safeFileName = pdf.fileName.replace(/["\\\r\n]/g, '_');
  res.sendFile(pdf.filePath, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${safeFileName}"`,
      'X-Content-Type-Options': 'nosniff',
    },
  }, (error) => {
    if (error && !res.headersSent) next(error);
  });
}));

router.get('/temp-orders/:id/be-pdf/:beNumber', requireMandant, asyncHandler(async (req, res, next) => {
  const userIdentity = req.userIdentity;
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: true });
  const userShortCode = asText(userIdentity.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }

  const companyId = Number(req.database?.firmaId || 0);
  const id = Number(req.params.id);
  const beNumber = asText(req.params.beNumber);
  if (!Number.isFinite(id) || !beNumber) {
    throw createHttpError(400, `Invalid temp order or BE number: ${req.params.id}`, { code: 'RESOURCE_NOT_FOUND' });
  }

  const ownerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess, '[o].[ta_CreatedBy]');
  const rows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT TOP 1
      [p].[tap_be_number] AS beNumber
    FROM ${TEMP_ORDER_TABLE} AS [o]
    INNER JOIN ${TEMP_ORDER_POSITION_TABLE} AS [p]
      ON [p].[tap_ta_id] = [o].[ta_id]
    WHERE [o].[ta_id] = ?
      AND [o].[ta_company_id] = ?
      AND COALESCE([p].[tap_be_number], '') = ?
      ${ownerFilter.whereSql}
  `, [id, companyId, beNumber, ...ownerFilter.params]);
  const position = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!position) {
    throw createHttpError(404, `BE not found: ${beNumber}`, {
      code: 'TEMP_ORDER_BE_NOT_FOUND',
      id,
      beNumber,
    });
  }

  const sourceDatabase = await resolvePositionDatabase(req, beNumber);
  if (!getConfiguredBaseFilePath()) {
    throw createHttpError(503, 'Purchase order PDF storage is not configured.', {
      code: 'PURCHASE_ORDER_PDF_STORAGE_NOT_CONFIGURED',
    });
  }
  const pdf = await resolveLatestPurchaseOrderPdf({
    companyName: sourceDatabase.name,
    orderNumber: beNumber,
  });
  if (!pdf) {
    throw createHttpError(404, `BE PDF not found: ${beNumber}`, {
      code: 'BE_PDF_NOT_FOUND',
      orderNumber: beNumber,
    });
  }

  const safeFileName = pdf.fileName.replace(/["\\\r\n]/g, '_');
  res.sendFile(pdf.filePath, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${safeFileName}"`,
      'X-Content-Type-Options': 'nosniff',
    },
  }, (error) => {
    if (error && !res.headersSent) next(error);
  });
}));

router.get('/temp-orders/:id/attachments/:attachmentId', requireMandant, asyncHandler(async (req, res) => {
  const userIdentity = req.userIdentity;
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: true });
  const userShortCode = asText(userIdentity.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }

  const companyId = Number(req.database?.firmaId || 0);
  const id = Number(req.params.id);
  const attachmentId = Number(req.params.attachmentId);
  if (!Number.isSafeInteger(id) || !Number.isSafeInteger(attachmentId) || attachmentId <= 0) {
    throw createHttpError(400, 'Invalid temp order or attachment id.', { code: 'RESOURCE_NOT_FOUND' });
  }

  const ownerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess, '[o].[ta_CreatedBy]');
  const rows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT TOP 1
      [a].[tfa_Content] AS attachment,
      [a].[tfa_FileName] AS fileName,
      [a].[tfa_MimeType] AS mimeType
    FROM ${TEMP_ORDER_ATTACHMENT_TABLE} AS [a]
    INNER JOIN ${TEMP_ORDER_TABLE} AS [o]
      ON [o].[ta_id] = [a].[tfa_ta_id]
    WHERE [o].[ta_id] = ?
      AND [o].[ta_company_id] = ?
      AND [a].[tfa_ID] = ?
      AND [a].[tfa_DeletedAt] IS NULL
      ${ownerFilter.whereSql}
  `, [id, companyId, attachmentId, ...ownerFilter.params]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!row || row.attachment === null || row.attachment === undefined) {
    throw createHttpError(404, 'temp order attachment not found.', { code: 'RESOURCE_NOT_FOUND', id, attachmentId });
  }

  res.setHeader('Content-Type', asText(row.mimeType) || 'application/octet-stream');
  res.setHeader('Content-Disposition', buildContentDisposition(row.fileName, `temp-order-${id}-attachment-${attachmentId}`));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(row.attachment);
}));

// Preserve the former single-attachment URL for clients that still use it.
router.get('/temp-orders/:id/attachment', requireMandant, asyncHandler(async (req, res) => {
  const userIdentity = req.userIdentity;
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: true });
  const userShortCode = asText(userIdentity.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }

  const companyId = Number(req.database?.firmaId || 0);
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) {
    throw createHttpError(400, `Invalid temp order id: ${req.params.id}`, { code: 'RESOURCE_NOT_FOUND' });
  }

  const ownerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess, '[o].[ta_CreatedBy]');
  const rows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT TOP 1
      [a].[tfa_Content] AS attachment,
      [a].[tfa_FileName] AS fileName,
      [a].[tfa_MimeType] AS mimeType
    FROM ${TEMP_ORDER_ATTACHMENT_TABLE} AS [a]
    INNER JOIN ${TEMP_ORDER_TABLE} AS [o]
      ON [o].[ta_id] = [a].[tfa_ta_id]
    WHERE [o].[ta_id] = ?
      AND [o].[ta_company_id] = ?
      AND [a].[tfa_DeletedAt] IS NULL
      ${ownerFilter.whereSql}
    ORDER BY [a].[tfa_ID] ASC
  `, [id, companyId, ...ownerFilter.params]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!row || row.attachment === null || row.attachment === undefined) {
    throw createHttpError(404, `temp order attachment not found: ${id}`, { code: 'RESOURCE_NOT_FOUND', id });
  }

  res.setHeader('Content-Type', asText(row.mimeType) || 'application/octet-stream');
  res.setHeader('Content-Disposition', buildContentDisposition(row.fileName, `temp-order-${id}-attachment`));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(row.attachment);
}));

async function completeLinkedProcurement(req, order, companyId, { handoff = true } = {}) {
  const procurement = await loadOrderProcurement(order.ta_id, companyId);
  const handoffs = await Promise.allSettled((handoff ? procurement?.draftPurchaseIds || [] : [])
    .map((id) => finalizePurchase(req, id, { draftOnly: true, linkedOnly: true })));
  for (const handoff of handoffs) {
    if (handoff.status === 'rejected') logger.warn('Bestellübergabe für Auftrag ' + order.ta_id + ': ' + handoff.reason?.message);
  }
  const mapped = mapTempOrderWithPositions(order, await loadOrderPositions(order.ta_id));
  return mapTempOrderWithAttachments({
    ...mapped, procurement,
    procurementHandoffOpen: handoffs.some((handoff) => handoff.status === 'rejected'),
  }, order.ta_id);
}

async function lockSavedPurchase(query, position, companyId, user) {
  const [purchase] = (await query(`
    SELECT pp.tbp_id AS id, pp.tbp_order_position_id AS linkedOrderPositionId,
      pp.tbp_article_index AS articleIndex, pp.tbp_amount AS amount, pp.tbp_unit AS unit, pp.tbp_purchase_price AS purchasePrice,
      pp.tbp_foreign_stock AS foreignStock,pp.OptionPositionID AS optionPositionId, b.tb_packaging_type AS packagingType, b.tb_packaging_type_id AS packagingTypeId,
      COALESCE(b.tb_currency,pp.tbp_currency,N'EUR') AS currency, reserved.ta_id AS reservedOrderId
    FROM ${PROCUREMENT_PURCHASES} b WITH (UPDLOCK,HOLDLOCK)
    JOIN ${PROCUREMENT_PURCHASE_POSITIONS} pp WITH (UPDLOCK,HOLDLOCK) ON pp.tbp_tb_id=b.tb_id
    LEFT JOIN ${TEMP_ORDER_POSITION_TABLE} reservedPosition ON reservedPosition.tap_id=pp.tbp_order_position_id
    LEFT JOIN ${TEMP_ORDER_TABLE} reserved ON reserved.ta_id=reservedPosition.tap_ta_id
      AND reserved.ta_Status=${PURCHASE_RESERVATION_STATUS} AND reserved.ta_company_id=b.tb_company_id
      AND reserved.ta_CreatedBy=b.tb_created_by
    WHERE pp.tbp_id=? AND b.tb_company_id=? AND b.tb_created_by=? AND b.tb_client_request_id=?
      AND NOT EXISTS (SELECT 1 FROM ${PROCUREMENT_PURCHASE_POSITIONS} other WHERE other.tbp_tb_id=b.tb_id AND other.tbp_id<>pp.tbp_id)
  `, [position.savedPurchasePositionId, companyId, user, position.purchaseRequestId])).rows;
  if (!purchase || (purchase.linkedOrderPositionId != null && !purchase.reservedOrderId)
    || (!purchase.reservedOrderId && !position.offerPositionId && !purchase.optionPositionId)
    || !sameForeignStock(purchase.foreignStock, position.foreignStock)
    || asText(purchase.articleIndex).toLowerCase() !== position.articleIndex.toLowerCase()
    || asText(purchase.unit).toLowerCase() !== 'kg' || Number(purchase.amount) !== position.amountInKg
    || asInt(purchase.purchasePrice, 0) <= 0) {
    throw createHttpError(409, 'Die gespeicherte Bestellposition ist nicht mehr verfügbar oder Artikel und Menge wurden geändert.', {
      code: 'PROCUREMENT_SAVED_PURCHASE_CHANGED',
    });
  }
  return purchase;
}

function expandProcurementPositions(positions) {
  return positions.flatMap((position) => {
    const inline = position?.procurement;
    const saved = position?.savedPurchasePositionId != null && position.savedPurchaseAmount != null;
    if (!inline && !saved) return [position];
    const total = Number(position.amountInKg);
    const purchased = Number(inline ? inline.position?.amount : position.savedPurchaseAmount);
    const stock = inline ? inline.stock : position.savedPurchaseStock;
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(purchased) || purchased <= 0 || purchased > total
      || (purchased < total && (!asText(stock?.beNumber) || !asText(stock?.warehouseId)))) {
      throw createHttpError(400, 'Die Bestellmenge und der gewählte VL-Bestand müssen den Auftrag decken.', { code: 'PROCUREMENT_QUANTITY_INVALID' });
    }
    const pending = { ...position, beNumber: '', warehouseId: '', amountInKg: purchased };
    if (purchased === total) return [pending];
    return [pending, {
      ...position, amountInKg: total - purchased, procurement: null, offerPositionId: null, savedPurchasePositionId: null,
      beNumber: stock.beNumber, warehouseId: stock.warehouseId,
      reservationInKg: stock.reservationInKg, reservationDate: stock.reservationDate,
      costPricePerKg: stock.costPrice ?? position.costPricePerKg,
      expectedProcurementArticle: asText(position.articleIndex).toLowerCase(),
    }];
  });
}

const orderRequestUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function orderRequestLookup(lock = false) {
  return `SELECT ta_id, ta_client_request_hash FROM ${TEMP_ORDER_TABLE} ${lock ? 'WITH (UPDLOCK, HOLDLOCK)' : ''}
    WHERE ta_company_id=? AND ta_CreatedBy=? AND ta_client_request_id=?`;
}

function orderRequestHash(body, files) {
  const values = Object.keys(body).sort().map((key) => [key, body[key]]);
  const attachments = files.map(({ fileName, mimeType, buffer }) =>
    [fileName, mimeType, createHash('sha256').update(buffer).digest('hex')]);
  return createHash('sha256').update(JSON.stringify([values, attachments])).digest('hex');
}

function confirmedOrderId(row, hash) {
  if (!row) return null;
  if (row.ta_client_request_hash !== hash) {
    throw createHttpError(409, 'HTTP 409', { code: 'ORDER_REQUEST_CHANGED' });
  }
  return row.ta_id;
}

router.get('/temp-orders/creation-status/:requestId', requireMandant, asyncHandler(async (req, res) => {
  const companyId = normalizeTempOrderCompanyId(req.database?.firmaId);
  const owner = asText(req.userIdentity.shortCode);
  if (!owner || companyId === null || !orderRequestUuid.test(req.params.requestId)) {
    throw createHttpError(400, 'HTTP 400', { code: 'INVALID_ORDER_REQUEST' });
  }
  const [row] = await runSQLQuerySqlServer(config.sql.database, orderRequestLookup(), [companyId, owner, req.params.requestId]);
  res.setHeader('Cache-Control', 'no-store');
  sendEnvelope(res, { data: row ? { id: row.ta_id } : null });
}));

router.post('/temp-orders', requireMandant, attachmentUploadMiddleware, asyncHandler(async (req, res) => {
  const userIdentity = req.userIdentity;
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database);
  const userShortCode = asText(userIdentity.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }

  const companyId = normalizeTempOrderCompanyId(req.database?.firmaId);
  if (companyId === null) {
    throw createHttpError(400, 'Invalid company id for selected mandant.', { code: 'INVALID_COMPANY_ID' });
  }

  const body = getRequestBody(req);
  const attachment = normalizeAttachmentInput(req);
  const clientRequestId = asText(body.clientRequestId).toLowerCase();
  if (clientRequestId && !orderRequestUuid.test(clientRequestId)) {
    throw createHttpError(400, 'HTTP 400', { code: 'INVALID_ORDER_REQUEST' });
  }
  const requestScope = [companyId, userShortCode, clientRequestId];
  const requestHash = clientRequestId ? orderRequestHash(body, attachment.files) : null;
  const submittedPositions = normalizePositionsInput(body);
  const hasInlineProcurement = submittedPositions.some((position) => position?.procurement);
  const savedPurchaseLines = submittedPositions.filter((position) => position?.savedPurchasePositionId != null);
  const hasProcurement = hasInlineProcurement || savedPurchaseLines.length > 0;
  const procurementRequestId = hasProcurement ? asText(body.procurementRequestId).toLowerCase() : null;
  if (clientRequestId) {
    const [prior] = await runSQLQuerySqlServer(config.sql.database, orderRequestLookup(), requestScope);
    const priorId = confirmedOrderId(prior, requestHash);
    if (priorId && !hasProcurement) {
      sendEnvelope(res, { data: { id: priorId } });
      return;
    }
  }
  if (hasProcurement) {
    assertProcurementAccess(userIdentity, req.database);
    if (!orderRequestUuid.test(procurementRequestId)) {
      throw createHttpError(400, 'Anfragekennung für die Beschaffung fehlt.', { code: 'PROCUREMENT_REQUEST_ID_INVALID' });
    }
    if (!await procurementSchemaReady()) {
      throw createHttpError(503, 'Die Datenbank muss für die Auftragsbeschaffung aktualisiert werden.', { code: 'PROCUREMENT_SCHEMA_MISSING' });
    }
    const prior = await runSQLQuerySqlServer(config.sql.database, `
      SELECT * FROM ${TEMP_ORDER_TABLE} WHERE ta_company_id=? AND ta_CreatedBy=? AND ta_procurement_request_id=?
    `, [companyId, userShortCode, procurementRequestId]);
    if (prior[0]) {
      await rememberFirstContact(req.database, prior[0].ta_ClientReferenceId, prior[0].ta_client_representative_id, body.clientRepresentativeSelected);
      sendEnvelope(res, { data: await completeLinkedProcurement(req, prior[0], companyId, { handoff: hasInlineProcurement }) });
      return;
    }
  }
  const positionsInput = hasProcurement ? expandProcurementPositions(submittedPositions) : submittedPositions;
  if (!Array.isArray(positionsInput) || !positionsInput.length) {
    throw createHttpError(400, 'At least one position is required.', { code: 'TEMP_ORDER_MISSING_POSITIONS' });
  }
  const conversion = orderConversionInput(req, body, positionsInput);
  // The first purchase request ID also identifies retries of the follow-up sales order.
  const purchaseRequestIds = savedPurchaseLines.map((line) => asText(line.purchaseRequestId || procurementRequestId).toLowerCase());
  if (purchaseRequestIds.length && (purchaseRequestIds[0] !== procurementRequestId
    || purchaseRequestIds.some((requestId) => !orderRequestUuid.test(requestId))
    || new Set(purchaseRequestIds).size !== purchaseRequestIds.length
    || (savedPurchaseLines.length > 1 && conversion && savedPurchaseLines.some((position) => !position.offerPositionId)))) {
    throw createHttpError(400, 'Ungültige Referenz für die Übernahme der gespeicherten Bestellungen.', { code: 'PROCUREMENT_SAVED_PURCHASE_INVALID' });
  }
  assertPositionsBelongToActiveMandant(req, positionsInput);

  const clientReferenceId = asText(body?.clientReferenceId);
  const customerOrderNumber = normalizeCustomerOrderNumber(body?.customerOrderNumber);
  const clientName = asText(body?.clientName);
  const clientAddress = asText(body?.clientAddress);
  const supplier = asText(body?.supplier);
  const lang = resolveLang(req);
  if (!clientReferenceId || !clientName || !clientAddress) {
    throw createHttpError(400, 'Missing required client data for temp order.', { code: 'TEMP_ORDER_MISSING_CLIENT_DATA' });
  }
  await requireVisibleCustomer(req, clientReferenceId);
  const representative = await normalizeRepresentativeInput(req.database, clientReferenceId, body);
  const orderLevel = await normalizeOrderLevelInput(
    req,
    body,
    clientAddress,
    lang,
  );
  const orderCols = await getTableColumns(config.sql.database, TEMP_ORDER_TABLE_NAME);
  const positionCols = await getTableColumns(config.sql.database, TEMP_ORDER_POSITION_TABLE_NAME);
  const hasOrderDeliveryDate = hasColumn(orderCols, 'ta_delivery_date');
  const hasCustomerOrderNumber = hasColumn(orderCols, 'ta_KundenAuftragsnummer');
  const hasOrderDeliveryAddressId = hasColumn(orderCols, 'ta_delivery_address_id');
  const hasRepresentativeId = hasColumn(orderCols, 'ta_client_representative_id');
  const hasPackagingTypeId = hasColumn(orderCols, 'ta_packaging_type_id');
  const hasPositionDeliveryDate = hasColumn(positionCols, 'tap_delivery_date');
  const hasPositionValutaDate = hasColumn(positionCols, 'tap_ValutaDatum');
  const hasOriginalPackagingTypeId = hasColumn(positionCols, 'tap_Verpackungsart_id');
  if (!hasOrderDeliveryAddressId) {
    throw createHttpError(503, 'Temp order table is missing delivery address id support. Apply the migration first.', {
      code: 'TEMP_ORDER_DELIVERY_ADDRESS_ID_SCHEMA_MISSING',
    });
  }
  if (!hasCustomerOrderNumber) {
    throw createHttpError(503, 'Temp order table is missing customer order number support. Apply the schema change first.', {
      code: 'TEMP_ORDER_CUSTOMER_ORDER_NUMBER_SCHEMA_MISSING',
    });
  }
  if (!hasRepresentativeId || !hasPackagingTypeId || !hasOriginalPackagingTypeId) {
    throw createHttpError(503, 'Temp order tables are missing the new representative or packaging id columns. Apply the migration first.', {
      code: 'TEMP_ORDER_REFERENCE_ID_SCHEMA_MISSING',
    });
  }
  const hasOriginalPackagingType = hasColumn(positionCols, 'tap_Verpackungsart');
  const hasPackagingTypeChanged = hasColumn(positionCols, 'tap_Verpackungsart_Gewechselt');
  if (!hasOriginalPackagingType || !hasPackagingTypeChanged) {
    throw createHttpError(503, 'Temp order position table is missing packaging change support. Apply the migration first.', { code: 'TEMP_ORDER_PACKAGING_CHANGE_SCHEMA_MISSING' });
  }
  assertArticleNameSchema(positionCols);
  if (!hasPositionValutaDate) {
    throw createHttpError(503, 'Temp order position table is missing valuta date support. Apply the migration first.', {
      code: 'TEMP_ORDER_POSITION_VALUTA_DATE_MISSING',
    });
  }

  const normalizedPositions = [];
  for (const raw of positionsInput) {
    const beNumber = asText(raw?.beNumber);
    const warehouseId = asText(raw?.warehouseId);
    const deliveryDate = raw?.deliveryDate ? new Date(raw.deliveryDate) : (body?.deliveryDate ? new Date(body.deliveryDate) : null);
    const amountInKg = asInt(raw?.amountInKg, 0);
    const salePricePerKg = asSalePrice(raw?.salePricePerKg ?? raw?.pricePerKg);
    const costPricePerKg = asInt(raw?.costPricePerKg ?? raw?.epPerKg ?? raw?.ep ?? 0, 0);
    const savedPurchasePositionId = raw?.savedPurchasePositionId == null ? null : Number(raw.savedPurchasePositionId);
    if ((!beNumber || !warehouseId) && !raw?.procurement && savedPurchasePositionId === null) {
      throw createHttpError(400, 'Missing position keys: beNumber and warehouseId.', { code: 'MISSING_RESERVATION_KEYS' });
    }
    if (!deliveryDate || Number.isNaN(deliveryDate.getTime())) {
      throw createHttpError(400, 'Invalid delivery date.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
    const valutaDateState = normalizeTempOrderValutaDate(raw?.valutaDate, deliveryDate);
    if (!valutaDateState.valid) {
      throw createHttpError(400, 'Invalid valuta date.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
    if (conversion && raw?.offerPositionId && !Number.isInteger(Number(raw.amountInKg))) {
      throw createHttpError(400, 'Angebotspositionen benötigen eine Menge in ganzen Kilogramm.', { code: 'OFFER_ORDER_WHOLE_KG_REQUIRED' });
    }
    if (amountInKg <= 0 || salePricePerKg === null || (!raw?.procurement && savedPurchasePositionId === null && costPricePerKg <= 0)) {
      throw createHttpError(400, 'Invalid position amount or price.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
    if (savedPurchasePositionId !== null) {
      const articleIndex = asText(raw.articleIndex);
      if (!Number.isSafeInteger(savedPurchasePositionId) || savedPurchasePositionId <= 0 || !articleIndex
        || Number(raw.amountInKg) !== amountInKg || beNumber || warehouseId) {
        throw createHttpError(400, 'Ungültige Übernahme der gespeicherten Bestellposition.', { code: 'PROCUREMENT_SAVED_PURCHASE_INVALID' });
      }
      normalizedPositions.push({
        offerPositionId: conversion ? Number(raw.offerPositionId) || null : null,
        purchaseRequestId: asText(raw.purchaseRequestId || procurementRequestId).toLowerCase(),
        foreignStock: foreignStockReference(raw.foreignStock),
        savedPurchasePositionId, beNumber: '', warehouseId: '', articleIndex,
        deliveryDate: deliveryDate.toISOString(), valutaDate: valutaDateState.storedDate,
        amountInKg, salePricePerKg, costPricePerKg, reservationInKg: null, reservationDate: null,
        ...articleTextFields(raw),
        ...resolveArticleName({ requestedArticle: raw.article, canonicalArticle: raw.article }),
        wpzId: null, wpzOriginal: null, wpzComment: asText(raw.wpzComment) || null, productContext: {},
      });
      continue;
    }
    if (raw?.procurement) {
      const purchaseRequest = Object.assign(Object.create(req), {
        body: { ...raw.procurement.header, positions: [{ ...raw.procurement.position, amount: amountInKg, unit: 'kg' }] },
        files: [],
      });
      const purchaseDraft = await preparePurchaseDraft(purchaseRequest);
      const purchase = purchaseDraft.positions[0];
      if (asInt(purchase.purchasePrice) <= 0) {
        throw createHttpError(400, 'Die verknüpfte Bestellung benötigt einen positiven Einkaufspreis.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
      }
      if (asText(raw.articleIndex).toLowerCase() !== asText(purchase.articleIndex).toLowerCase()) {
        throw createHttpError(409, 'Auftrag und Bestellung müssen denselben Artikel verwenden.', { code: 'PROCUREMENT_ARTICLE_MISMATCH' });
      }
      const originalPackagingType = purchase.originalPackagingType || purchaseDraft.packaging.text;
      const originalPackagingTypeId = purchase.originalPackagingTypeId || purchaseDraft.packaging.id;
      normalizedPositions.push({
        beNumber: '', warehouseId: '', articleIndex: purchase.articleIndex,
        deliveryDate: deliveryDate.toISOString(), valutaDate: valutaDateState.storedDate,
        amountInKg, salePricePerKg, costPricePerKg, reservationInKg: null, reservationDate: null,
        ...articleTextFields(raw),
        ...resolveArticleName({ requestedArticle: raw.article, canonicalArticle: raw.article || purchase.article }),
        wpzId: null, wpzOriginal: null, wpzComment: asText(raw.wpzComment) || null,
        originalPackagingType, originalPackagingTypeId,
        packagingTypeChanged: packagingTypesChanged(orderLevel.packagingType, orderLevel.packagingTypeId, originalPackagingType, originalPackagingTypeId),
        productContext: {}, purchaseDraft, purchaseRequest,
        optionPositionId: purchase.optionPositionId,
      });
      continue;
    }
    const sourceDatabase = await resolvePositionDatabase(req, beNumber);
    const reservation = await resolveReservationInput({
      database: sourceDatabase,
      beNumber,
      warehouseId,
      raw,
      userShortCode,
      isFullAccess: accessScope.isFullAccess,
    });
    const productContext = await loadProductContext(sourceDatabase, beNumber, warehouseId);
    if (raw.expectedProcurementArticle && asText(productContext.articleIndex).toLowerCase() !== raw.expectedProcurementArticle) {
      throw createHttpError(409, 'VL und Bestellung müssen denselben Artikel verwenden.', { code: 'PROCUREMENT_ARTICLE_MISMATCH' });
    }
    const articleName = resolveArticleName({
      requestedArticle: raw?.article,
      canonicalArticle: productContext.article,
    });
    const originalPackagingTypeInfo = await loadOptionalOriginalPackagingTypeInfo(sourceDatabase, beNumber);
    const originalPackagingType = originalPackagingTypeInfo.packagingType || null;
    const packagingTypeChanged = packagingTypesChanged(
      orderLevel.packagingType,
      orderLevel.packagingTypeId,
      originalPackagingType,
      originalPackagingTypeInfo.packagingTypeId,
    );
    const wpzId = await loadLatestWpzId(sourceDatabase, beNumber);
    const wpzOriginal = wpzId ? asBit(raw?.wpzOriginal, 1) : null;
    const wpzCommentText = asText(raw?.wpzComment);
    const wpzComment = wpzCommentText || null;
    if (wpzId && wpzOriginal === 0 && !wpzComment) {
      throw createHttpError(400, 'Invalid WPZ comment.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
    normalizedPositions.push({
      beNumber,
      warehouseId,
      ...articleTextFields(raw),
      articleIndex: asText(productContext.articleIndex) || null,
      deliveryDate: deliveryDate.toISOString(),
      valutaDate: valutaDateState.storedDate,
      amountInKg,
      salePricePerKg,
      costPricePerKg,
      reservationInKg: reservation.reservationInKg,
      reservationDate: reservation.reservationDate,
      ...articleName,
      wpzId,
      wpzOriginal,
      wpzComment,
      originalPackagingType,
      originalPackagingTypeId: originalPackagingTypeInfo.packagingTypeId,
      packagingTypeChanged,
      productContext,
      sourceDatabase,
    });
  }

  const stockedPositions = normalizedPositions.filter((position) => position.beNumber);
  await applyFcaPickupAddress(req, body, orderLevel, normalizedPositions);
  await assertTempOrderPositionsAvailable({
    companyId,
    positions: stockedPositions,
  });

  const deliveryDates = Array.from(new Set(normalizedPositions.map((pos) => String(pos.deliveryDate || '')).filter(Boolean)));
  if (!hasPositionDeliveryDate && deliveryDates.length > 1) {
    throw createHttpError(500, 'Temp order position table is missing delivery date support. Apply the migration first.', { code: 'TEMP_ORDER_POSITION_DELIVERY_DATE_MISSING' });
  }
  if (!hasPositionDeliveryDate && !hasOrderDeliveryDate) {
    throw createHttpError(500, 'Temp order tables are missing delivery date columns. Apply the migration first.', { code: 'TEMP_ORDER_DELIVERY_DATE_SCHEMA_MISSING' });
  }

  const nowIso = new Date().toISOString();
  const fallbackOrderDeliveryDate = deliveryDates[0] || null;
  const orderInsertColumns = [
    '[ta_company_id]', '[ta_ClientReferenceId]', '[ta_KundenAuftragsnummer]', '[ta_client_name]', '[ta_client_address]', '[ta_client_representative]', '[ta_client_representative_id]',
    '[ta_comment]', '[ta_special_payment_condition]', '[ta_special_payment_text]', '[ta_special_payment_id]', '[ta_delivery_type_id]', '[ta_delivery_type]',
    ...(hasOrderDeliveryDate ? ['[ta_delivery_date]'] : []),
    '[ta_packaging_type]', '[ta_packaging_type_id]', '[ta_delivery_address]', '[ta_delivery_address_id]', '[ta_delivery_address_changed]', '[ta_completed]', '[ta_Status]',
    '[ta_Attachment]', '[ta_AttachmentFileName]', '[ta_AttachmentMimeType]',
    '[ta_CreatedBy]', '[ta_CreateDate]', '[ta_LastModifiedBy]', '[ta_LastModifiedDate]',
    '[ta_PassedTo]', '[ta_ReceivedFrom]', '[ta_PassedToUserId]', '[ta_ReceivedFromUserId]', '[ta_IsConfirmed]',
  ];
  const orderInsertValues = [
    '?', '?', '?', '?', '?', '?', '?',
    '?', '?', '?', '?', '?', '?',
    ...(hasOrderDeliveryDate ? ['?'] : []),
    '?', '?', '?', '?', '?', '?', '?',
    'CAST(? AS VARBINARY(MAX))', '?', '?',
    '?', '?', '?', '?',
    '?', '?', '?', '?', '?',
  ];
  const orderInsertParams = [
    companyId,
    clientReferenceId,
    customerOrderNumber,
    clientName,
    clientAddress,
    representative.name || null,
    representative.id,
    asText(body?.comment) || null,
    orderLevel.specialPaymentCondition,
    orderLevel.specialPaymentText,
    orderLevel.specialPaymentId,
    orderLevel.incotermId,
    orderLevel.incotermText,
    ...(hasOrderDeliveryDate ? [fallbackOrderDeliveryDate] : []),
    orderLevel.packagingType,
    orderLevel.packagingTypeId,
    orderLevel.deliveryAddress,
    orderLevel.deliveryAddressId,
    orderLevel.deliveryAddressChanged,
    0,
    TEMP_ORDER_STATUS.DRAFT,
    null,
    null,
    null,
    userShortCode,
    nowIso,
    userShortCode,
    nowIso,
    null,
    null,
    null,
    null,
    0,
  ];
  if (clientRequestId) {
    orderInsertColumns.push('[ta_client_request_id]', '[ta_client_request_hash]');
    orderInsertValues.push('?', '?');
    orderInsertParams.push(clientRequestId, requestHash);
  }
  const sql = `
    INSERT INTO ${TEMP_ORDER_TABLE} (
      ${orderInsertColumns.join(', ')}, [ta_is_intercompany]
    )
    OUTPUT INSERTED.*
    VALUES (${orderInsertValues.join(', ')}, ?)
  `;
  const created = await withSqlTransaction(config.sql.database, async ({ query }) => {
    if (conversion || hasProcurement) await lockTempOrderAvailability(query, companyId);
    if (clientRequestId) {
      const prior = (await query(orderRequestLookup(true), requestScope)).rows[0];
      if (confirmedOrderId(prior, requestHash)) return { replayedId: prior.ta_id };
    }
    if (hasProcurement) {
      const prior = await query(`
        SELECT * FROM ${TEMP_ORDER_TABLE} WHERE ta_company_id=? AND ta_CreatedBy=? AND ta_procurement_request_id=?
      `, [companyId, userShortCode, procurementRequestId]);
      if (prior.rows[0]) return prior.rows[0];
    }
    const savedPurchases = new Map();
    for (const position of normalizedPositions.filter((line) => line.savedPurchasePositionId)
      .sort((left, right) => left.savedPurchasePositionId - right.savedPurchasePositionId)) {
      const saved = await lockSavedPurchase(query, position, companyId, userShortCode);
      savedPurchases.set(position, saved);
      position.optionPositionId = saved.optionPositionId;
    }
    if (conversion) await assertOrderConversion(query, req, conversion, clientReferenceId, normalizedPositions);
    if (conversion || hasProcurement) {
      await assertTempOrderPositionsAvailable({
        companyId,
        positions: await loadCurrentOrderPositions(req.database, stockedPositions, userShortCode, { allowAnyReservation: accessScope.isFullAccess }),
        query,
      });
    }
    const intercompanyPositions = new Set(normalizedPositions.filter(position =>
      savedPurchases.get(position)?.foreignStock || position.purchaseDraft?.positions[0]?.foreignStock,
    ));
    const createdResult = await query(sql, [...orderInsertParams, intercompanyPositions.size > 0]);
    const createdRow = createdResult.rows[0] || null;
    if (!createdRow) {
      throw createHttpError(500, 'Temp order create verification failed.', { code: 'TEMP_ORDER_CREATE_FAILED' });
    }

    await markLocalRecord(query, 'order', createdRow.ta_id);
    if (hasProcurement) await query(`UPDATE ${TEMP_ORDER_TABLE} SET ta_procurement_request_id=? WHERE ta_id=?`,
      [procurementRequestId, createdRow.ta_id]);
    await insertTempOrderAttachments(query, {
      orderId: createdRow.ta_id,
      files: attachment.files,
      userShortCode,
      createdAt: nowIso,
    });

    for (let i = 0; i < normalizedPositions.length; i += 1) {
      const pos = normalizedPositions[i];
      const posCtx = pos.productContext;
      const offerPositionId = conversion?.positionIds[i];
      const purchase = pos.purchaseDraft ? await savePurchaseDraft(query, pos.purchaseRequest, pos.purchaseDraft) : null;
      const savedPurchase = savedPurchases.get(pos);
      const purchasePositionId = savedPurchase?.id ?? purchase?.positions[0]?.id;
      if (savedPurchase) {
        pos.originalPackagingType = savedPurchase.packagingType;
        pos.originalPackagingTypeId = savedPurchase.packagingTypeId;
        pos.packagingTypeChanged = packagingTypesChanged(orderLevel.packagingType, orderLevel.packagingTypeId,
          pos.originalPackagingType, pos.originalPackagingTypeId);
      }
      if (pos.purchaseDraft && !purchasePositionId) throw createHttpError(500, 'Bestellposition konnte nicht angelegt werden.');
      const posInsertColumns = [
        '[tap_ta_id]', '[tap_line_no]', '[tap_be_number]', '[tap_Artikelindex]', '[tap_article]', '[tap_Zusatztext]', '[tap_Zusatztext_Original]', '[tap_Artikelname_Original]', '[tap_Artikelname_Gewechselt]', '[tap_amount_in_kg]', '[tap_warehouse]', '[tap_price]',
        '[tap_ep]', '[tap_reservation_in_kg]', '[tap_reservation_date]',
        ...(hasPositionDeliveryDate ? ['[tap_delivery_date]'] : []),
        '[tap_ValutaDatum]',
        '[tap_about]', '[tap_mfi]',
        '[tap_wpz_original]', '[tap_wpz_comment]', '[tap_wpz_id]', '[tap_Verpackungsart]', '[tap_Verpackungsart_id]', '[tap_Verpackungsart_Gewechselt]',
        '[tap_CreatedBy]', '[tap_CreateDate]', '[tap_LastModifiedBy]', '[tap_LastModifiedDate]',
        ...(offerPositionId ? ['[tap_offer_position_id]'] : []),
        ...(purchasePositionId ? ['[tap_purchase_position_id]', '[tap_option_position_id]'] : []),
        '[tap_is_intercompany]',
      ];
      const posParams = [
        createdRow.ta_id,
        i + 1,
        pos.beNumber,
        pos.articleIndex,
        pos.article, pos.articleText, pos.articleTextOriginal,
        pos.articleOriginal,
        pos.articleChanged,
        pos.amountInKg,
        pos.warehouseId,
        pos.salePricePerKg,
        purchasePositionId
          ? ((savedPurchase?.currency || pos.purchaseDraft?.currency || 'EUR') === 'EUR'
            ? asInt((savedPurchase || purchase.positions[0]).purchasePrice) : 0)
          : pos.costPricePerKg,
        pos.reservationInKg,
        pos.reservationDate,
        ...(hasPositionDeliveryDate ? [pos.deliveryDate] : []),
        pos.valutaDate,
        posCtx.about || null,
        posCtx.mfi || '',
        pos.wpzOriginal,
        pos.wpzComment,
        pos.wpzId,
        pos.originalPackagingType,
        pos.originalPackagingTypeId,
        pos.packagingTypeChanged,
        userShortCode,
        nowIso,
        userShortCode,
        nowIso,
        ...(offerPositionId ? [offerPositionId] : []),
        ...(purchasePositionId ? [purchasePositionId, pos.optionPositionId ?? null] : []),
        intercompanyPositions.has(pos),
      ];
      const inserted = savedPurchase?.reservedOrderId
        ? await query(`
          UPDATE ${TEMP_ORDER_POSITION_TABLE}
          SET ${posInsertColumns.map(column => column + '=?').join(', ')}
          OUTPUT INSERTED.tap_id AS id
          WHERE tap_id=? AND tap_ta_id=?
        `, [...posParams, savedPurchase.linkedOrderPositionId, savedPurchase.reservedOrderId])
        : await query(`
          INSERT INTO ${TEMP_ORDER_POSITION_TABLE} (${posInsertColumns.join(', ')})
          ${offerPositionId || purchasePositionId ? 'OUTPUT INSERTED.tap_id AS id' : ''}
          VALUES (${posInsertColumns.map(() => '?').join(', ')})
        `, posParams);
      if (savedPurchase?.reservedOrderId) {
        if (inserted.rows.length !== 1) {
          throw createHttpError(409, 'Die reservierte Auftragsposition ist nicht mehr verfügbar.', { code: 'PURCHASE_RESERVATION_FAILED' });
        }
        await removePurchaseReservation(query, savedPurchase.reservedOrderId, companyId);
      }
      if (offerPositionId) await linkOfferPosition(query, offerPositionId, inserted.rows[0].id);
      if (purchasePositionId && !savedPurchase?.reservedOrderId) await query(`
        UPDATE ${PROCUREMENT_PURCHASE_POSITIONS} SET tbp_order_position_id=? WHERE tbp_id=?
      `, [inserted.rows[0].id, purchasePositionId]);
    }
    if (conversion?.positionIds.some(Boolean)) {
      await markOfferConverted(query, conversion.offerId, req.database.firmaId, userShortCode);
    }

    return createdRow;
  });

  if (created.replayedId) {
    if (!hasProcurement) {
      sendEnvelope(res, { data: { id: created.replayedId } });
      return;
    }
    const [prior] = await runSQLQuerySqlServer(config.sql.database, `SELECT * FROM ${TEMP_ORDER_TABLE} WHERE ta_id=? AND ta_company_id=? AND ta_CreatedBy=?`,
      [created.replayedId, companyId, userShortCode]);
    sendEnvelope(res, { data: await completeLinkedProcurement(req, prior, companyId, { handoff: hasInlineProcurement }) });
    return;
  }
  await rememberFirstContact(req.database, created.ta_ClientReferenceId, created.ta_client_representative_id, body.clientRepresentativeSelected);
  for (const { purchaseDraft, purchaseRequest } of normalizedPositions) {
    if (purchaseDraft) await rememberFirstContact(req.database, purchaseDraft.supplierId, purchaseDraft.contact?.id, purchaseRequest.body.supplierContactSelected);
  }
  sendEnvelope(res, {
    status: 201,
    data: hasProcurement ? await completeLinkedProcurement(req, created, companyId, { handoff: hasInlineProcurement }) : await mapTempOrderWithAttachments(
      mapTempOrderWithPositions(created, await loadOrderPositions(created.ta_id)), created.ta_id,
    ),
    meta: { mandant: req.mandant },
    error: null,
  });
}));

router.get('/temp-orders/:id/credit-limit-preview', requireMandant, asyncHandler(async (req, res) => {
  const userShortCode = asText(req.userIdentity?.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: true });
  const ownerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess);
  const companyId = Number(req.database?.firmaId || 0);
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw createHttpError(400, `Invalid temp order id: ${req.params.id}`, { code: 'RESOURCE_NOT_FOUND' });
  }

  const orderRows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT TOP 1 ${await getTempOrderHeaderSelectSql()}
    FROM ${TEMP_ORDER_TABLE}
    WHERE [ta_id] = ? AND [ta_company_id] = ?
      ${ownerFilter.whereSql}
  `, [id, companyId, ...ownerFilter.params]);
  const order = Array.isArray(orderRows) ? orderRows[0] : null;
  if (!order) {
    throw createHttpError(404, `temp order not found: ${id}`, { code: 'RESOURCE_NOT_FOUND', id });
  }

  const positions = await loadOrderPositions(id);
  const currentOrderAmount = calculateTempOrderValue(positions);
  const customerId = asText(order.ta_ClientReferenceId);
  const creditContext = customerId ? await loadCustomerCreditContext(req.database, customerId) : null;
  const creditExposure = calculateCreditExposure({
    currentOrderAmount,
    unpaidInvoicesAmount: creditContext?.credit?.unpaidInvoicesAmount,
  });
  const shouldPrompt = Boolean(
    config.creditLimitMail.enabled
    && creditContext
    && !creditContext.customer.insolvent
    && isTempOrderEditableStatus(normalizeStoredTempOrderStatus(order.ta_Status, order.ta_completed))
    && isCreditLimitRequestRequired(creditContext, creditExposure.exposureAmount),
  );

  sendEnvelope(res, {
    status: 200,
    data: {
      shouldPrompt,
      projectedExposure: creditExposure.exposureAmount,
      currentOrderAmount: creditExposure.currentOrderAmount,
      unpaidInvoicesAmount: creditExposure.unpaidInvoicesAmount,
      currentCreditLimit: creditContext?.credit?.amount ?? null,
      availableCreditAmount: creditContext?.credit?.availableAmount ?? null,
    },
    meta: { mandant: req.mandant, id },
    error: null,
  });
}));

router.post('/temp-orders/:id/finalize', requireMandant, asyncHandler(async (req, res) => {
  const userIdentity = req.userIdentity;
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database);
  const userShortCode = asText(userIdentity.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }

  if (!config.localTest) {
    const mailConfigValidation = validateOrderMailConfig(config.orderMail, config.mailService);
    if (!mailConfigValidation.ok) {
      throw createHttpError(503, 'Order mail configuration is incomplete.', {
        code: 'TEMP_ORDER_MAIL_CONFIG_MISSING',
        missing: mailConfigValidation.missing || [],
      });
    }
  }

  const companyId = Number(req.database?.firmaId || 0);
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    throw createHttpError(400, `Invalid temp order id: ${req.params.id}`, { code: 'RESOURCE_NOT_FOUND' });
  }

  const ownerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess);
  const qualifiedOwnerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess, 'o.[ta_CreatedBy]');

  const nowIso = new Date().toISOString();
  let creditLimitContext = null;
  let primaryAdEmail = '';
  let creditSalesRepresentative = null;
  let orderMailSender = {
    fromAddress: null,
    fromDisplayName: null,
    onBehalfOfAddress: null,
    onBehalfOfDisplayName: null,
  };
  let creditLimitLookupStatus = 'not_applicable';
  if (config.creditLimitMail.enabled || config.orderMail.enabled) {
    try {
      const customerRows = await runSQLQuerySqlServer(config.sql.database, `
        SELECT TOP 1
          [ta_ClientReferenceId] AS customerId,
          [ta_CreatedBy] AS createdBy
        FROM ${TEMP_ORDER_TABLE}
        WHERE [ta_id] = ? AND [ta_company_id] = ?
          ${ownerFilter.whereSql}
      `, [id, companyId, ...ownerFilter.params]);
      const customerId = asText(customerRows?.[0]?.customerId);
      const createdBy = asText(customerRows?.[0]?.createdBy);
      if (createdBy) {
        try {
          const orderOwner = await getUserIdentityByShortCode(createdBy, companyId);
          const orderOwnerEmail = asText(orderOwner?.email).toLowerCase();
          const orderOwnerName = asText(orderOwner?.fullName)
            || [orderOwner?.givenName, orderOwner?.surname].filter(Boolean).join(' ');
          if (isEmailAddress(orderOwnerEmail)) {
            orderMailSender = {
              ...orderMailSender,
              onBehalfOfAddress: orderOwnerEmail,
              onBehalfOfDisplayName: orderOwnerName || null,
            };
          } else if (config.orderMail.enabled) {
            logger.warn(`Auftrags-AD ${createdBy} fuer Temp-Auftrag ${id} hat keine gueltige E-Mail-Adresse; Standardabsender wird verwendet.`);
          }
        } catch (error) {
          if (config.orderMail.enabled) {
            logger.warn(`Auftrags-AD fuer Auftragsmail von Temp-Auftrag ${id} konnte nicht aufgeloest werden; Standardabsender wird verwendet.`);
          }
        }
      }
      if (customerId) {
        creditLimitContext = await loadCustomerCreditContext(req.database, customerId);
        if (!creditLimitContext) {
          creditLimitLookupStatus = 'customer_not_found';
        } else if (creditLimitContext.customer.insolvent) {
          creditLimitLookupStatus = 'insolvent';
        } else if (!config.creditLimitMail.enabled) {
          creditLimitLookupStatus = 'not_required';
        } else {
          creditLimitLookupStatus = 'eligible';
          const customerSalesRepCode = asText(creditLimitContext.customer.mainSalesRepresentative);
          if (customerSalesRepCode) {
            try {
              const customerSalesRep = await getUserIdentityByShortCode(customerSalesRepCode, companyId);
              creditSalesRepresentative = {
                shortCode: customerSalesRepCode,
                fullName: asText(customerSalesRep?.fullName)
                  || [customerSalesRep?.givenName, customerSalesRep?.surname].filter(Boolean).join(' '),
              };
            } catch (error) {
              creditSalesRepresentative = { shortCode: customerSalesRepCode };
              logger.warn(`Kunden-AD ${customerSalesRepCode} fuer Kreditlimit-Mail von Temp-Auftrag ${id} konnte nicht aufgeloest werden.`);
            }
          }
          if (creditLimitContext.credit.amount === 0 && !hasBankDetails(creditLimitContext.customer)) {
            try {
              const primaryAd = await getUserIdentityByShortCode(
                creditLimitContext.customer.mainSalesRepresentative,
                companyId,
              );
              primaryAdEmail = asText(primaryAd?.email);
            } catch (error) {
              logger.warn(`Haupt-AD fuer Kreditlimit-Bankdaten-Mail von Temp-Auftrag ${id} konnte nicht ermittelt werden.`);
            }
          }
        }
      } else {
        creditLimitLookupStatus = 'customer_not_assigned';
      }
    } catch (error) {
      creditLimitLookupStatus = 'lookup_failed';
      logger.error(`Kreditlimit-Kontext fuer Temp-Auftrag ${id} konnte nicht geladen werden`, error);
      // The order hand-off remains available if the optional credit-limit
      // enrichment cannot read the customer or FX employee data.
      creditLimitContext = null;
    }
  }

  const missingPackagingRows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT p.[tap_id] AS id, p.[tap_be_number] AS beNumber
    FROM ${TEMP_ORDER_POSITION_TABLE} AS p
    INNER JOIN ${TEMP_ORDER_TABLE} AS o
      ON o.[ta_id] = p.[tap_ta_id]
    WHERE p.[tap_ta_id] = ?
      AND o.[ta_company_id] = ?
      AND o.[ta_Status] IN (0, 3)
      AND NULLIF(LTRIM(RTRIM(COALESCE(p.[tap_Verpackungsart], N''))), N'') IS NULL
      ${qualifiedOwnerFilter.whereSql}
  `, [id, companyId, ...qualifiedOwnerFilter.params]);
  const resolvedMissingPackaging = new Map();
  for (const position of (missingPackagingRows || [])) {
    const beNumber = asText(position.beNumber);
    if (!beNumber) continue;
    const sourceDatabase = await resolvePositionDatabase(req, beNumber);
    const originalPackagingTypeInfo = await loadOptionalOriginalPackagingTypeInfo(sourceDatabase, beNumber);
    if (originalPackagingTypeInfo.packagingType) {
      resolvedMissingPackaging.set(Number(position.id), originalPackagingTypeInfo);
    }
  }
  const checkProcurement = await procurementSchemaReady();
  let finalized;
  const tempOrderHeaderSelectSql = await getTempOrderHeaderSelectSql();
  try {
    finalized = await withTempOrderAvailabilityLock(companyId, async ({ query }) => {
      const orderResult = await query(`
        SELECT TOP 1 ${tempOrderHeaderSelectSql}
        FROM ${TEMP_ORDER_TABLE} WITH (UPDLOCK, HOLDLOCK)
        WHERE [ta_id] = ? AND [ta_company_id] = ?
          ${ownerFilter.whereSql}
      `, [id, companyId, ...ownerFilter.params]);
      const orderRow = orderResult.rows[0] || null;
      if (!orderRow) {
        throw createHttpError(404, `temp order not found: ${id}`, { code: 'RESOURCE_NOT_FOUND', id });
      }

      const orderStatus = normalizeStoredTempOrderStatus(orderRow.ta_Status, orderRow.ta_completed);

      const existingOutboxResult = config.localTest ? null : await query(`
        SELECT TOP 1 [om_ID] AS id, [om_Status] AS status
        FROM ${ORDER_MAIL_OUTBOX_TABLE} WITH (UPDLOCK, HOLDLOCK)
        WHERE [om_OrderID] = ?
      `, [id]);
      const existingOutbox = existingOutboxResult?.rows[0] || null;
      if (isTempOrderFinalizedStatus(orderStatus)) {
        return {
          alreadyFinalized: true,
          outboxId: existingOutbox ? Number(existingOutbox.id) : null,
          timelineEntries: [],
        };
      }
      if (!isTempOrderEditableStatus(orderStatus)) {
        throw createHttpError(409, `Temp order status ${orderStatus} cannot be finalized.`, {
          code: 'TEMP_ORDER_STATUS_LOCKED',
          id,
          orderStatus,
        });
      }

      const customerId = asText(orderRow.ta_ClientReferenceId);
      if (creditLimitContext
        && asText(creditLimitContext.customer.customerId).toUpperCase() !== customerId.toUpperCase()) {
        throw createHttpError(409, 'Der Kunde des Auftrags wurde zwischenzeitlich geaendert. Bitte den Auftrag neu laden.', {
          code: 'TEMP_ORDER_CUSTOMER_CHANGED',
          id,
        });
      }
      const customerRequirements = await loadCustomerOrderRequirements(req.database, customerId);
      if (!customerRequirements.customerFound) {
        throw createHttpError(404, `Customer not found: ${customerId || '(missing customer number)'}.`, {
          code: 'CUSTOMER_NOT_FOUND',
          id: customerId,
        });
      }
      if (customerRequirements.missingFields.length) {
        throw createHttpError(422, 'Customer master data is incomplete for BMS order hand-off.', {
          code: 'TEMP_ORDER_CUSTOMER_REQUIREMENTS_MISSING',
          missingFields: customerRequirements.missingFields,
        });
      }

      const positionsResult = await query(`
        SELECT
          [tap_id] AS id,
          [tap_line_no] AS [lineNo],
          [tap_be_number] AS beNumber,
          [tap_Artikelindex] AS articleIndex,
          [tap_article] AS article, [tap_Zusatztext] AS articleText,
          [tap_amount_in_kg] AS amountInKg,
          [tap_warehouse] AS warehouse,
          [tap_price] AS price,
          [tap_ep] AS costPrice,
          [tap_delivery_date] AS deliveryDate,
          COALESCE([tap_ValutaDatum], [tap_delivery_date]) AS valutaDate,
          [tap_reservation_in_kg] AS reservationInKg,
          [tap_reservation_date] AS reservationDate,
          [tap_about] AS about,
          [tap_mfi] AS mfi,
          [tap_wpz_id] AS wpzId,
          [tap_wpz_original] AS wpzOriginal,
          [tap_wpz_comment] AS wpzComment,
          [tap_Verpackungsart] AS originalPackagingType,
          [tap_Verpackungsart_id] AS originalPackagingTypeId,
          [tap_Verpackungsart_Gewechselt] AS packagingTypeChanged
        FROM ${TEMP_ORDER_POSITION_TABLE} WITH (HOLDLOCK)
        WHERE [tap_ta_id] = ?
        ORDER BY [tap_line_no] ASC
      `, [id]);
      const purchaseLinks = checkProcurement ? await loadOrderProcurementLines(query, id, companyId) : [];
      const purchaseByPositionId = new Map(purchaseLinks.map((link) => [Number(link.id), link]));
      const positions = (positionsResult.rows || []).map((position) => {
        const link = purchaseByPositionId.get(Number(position.id));
        const articleIndex = asText(position.articleIndex).toLowerCase();
        if (!asText(position.beNumber) && !asText(position.warehouse)
          && link?.purchaseId && articleIndex && articleIndex === asText(link.purchaseArticleIndex).toLowerCase()) {
          return { ...position, pendingPurchaseId: Number(link.purchaseId) };
        }
        return position;
      });
      const stockedPositions = positions.filter((position) => !position.pendingPurchaseId);
      const mappedOrder = mapTempOrderRow(orderRow);
      const attachmentResult = await query(`
        SELECT
          [tfa_ID] AS id,
          [tfa_FileName] AS fileName,
          [tfa_MimeType] AS mimeType,
          [tfa_SizeBytes] AS sizeBytes,
          [tfa_CreatedAt] AS createdAt
        FROM ${TEMP_ORDER_ATTACHMENT_TABLE}
        WHERE [tfa_ta_id] = ?
          AND [tfa_DeletedAt] IS NULL
        ORDER BY [tfa_ID] ASC
      `, [id]);
      mappedOrder.attachments = (attachmentResult.rows || []).map(mapTempOrderAttachment);
      mappedOrder.hasAttachment = mappedOrder.attachments.length > 0;
      mappedOrder.attachmentFileName = mappedOrder.attachments.map((attachment) => attachment.fileName).join(', ');
      for (const position of positions) {
        const resolvedPackaging = resolvedMissingPackaging.get(Number(position.id));
        const originalPackagingType = asText(position.originalPackagingType)
          || asText(resolvedPackaging?.packagingType);
        const originalPackagingTypeId = asInt(position.originalPackagingTypeId, 0)
          || asInt(resolvedPackaging?.packagingTypeId, 0)
          || await loadPackagingTypeIdByText(originalPackagingType);
        const packagingTypeChanged = packagingTypesChanged(
          mappedOrder.packagingType,
          mappedOrder.packagingTypeId,
          originalPackagingType,
          originalPackagingTypeId,
        );
        if (asText(position.originalPackagingType) !== originalPackagingType
          || asInt(position.originalPackagingTypeId, 0) !== originalPackagingTypeId
          || Boolean(position.packagingTypeChanged) !== packagingTypeChanged) {
          await query(`
            UPDATE ${TEMP_ORDER_POSITION_TABLE}
            SET [tap_Verpackungsart] = ?,
                [tap_Verpackungsart_id] = ?,
                [tap_Verpackungsart_Gewechselt] = ?,
                [tap_LastModifiedBy] = ?,
                [tap_LastModifiedDate] = ?
            WHERE [tap_id] = ? AND [tap_ta_id] = ?
          `, [originalPackagingType || null, originalPackagingTypeId || null, packagingTypeChanged ? 1 : 0, userShortCode, nowIso, position.id, id]);
          position.originalPackagingType = originalPackagingType;
          position.originalPackagingTypeId = originalPackagingTypeId || null;
          position.packagingTypeChanged = packagingTypeChanged;
        }
      }
      if (isFcaIncoterm(mappedOrder.deliveryType)) {
        const summary = await loadTempOrderPickupAddresses(req, stockedPositions);
        assertSinglePickupAddress(summary);
        if (mappedOrder.deliveryAddressId !== null || !mappedOrder.deliveryAddressChanged) {
          throw createHttpError(409, 'Bitte den FCA-Auftrag bearbeiten und den Ladeort prüfen und speichern.', {
            code: 'TEMP_ORDER_PICKUP_ADDRESS_REVIEW_REQUIRED',
          });
        }
      }
      validateFinalOrder(mappedOrder, positions);
      await assertTempOrderPositionsAvailable({
        companyId,
        excludeOrderId: id,
        positions: await loadCurrentOrderPositions(req.database, stockedPositions, orderRow.ta_CreatedBy, { allowAnyReservation: true }),
        query,
      });

      await query(`
        UPDATE ${TEMP_ORDER_TABLE}
        SET [ta_Status] = 1,
            [ta_return_comment] = NULL,
            [ta_closing_date] = ?,
            [ta_CompletedBy] = ?,
            [ta_LastModifiedBy] = ?,
            [ta_LastModifiedDate] = ?
        WHERE [ta_id] = ? AND [ta_company_id] = ?
          ${ownerFilter.whereSql}
          AND [ta_Status] IN (0, 3)
      `, [nowIso, userShortCode, userShortCode, nowIso, id, companyId, ...ownerFilter.params]);

      let outboxId;
      if (!config.localTest) {
        const recipient = resolveOrderMailRecipient(companyId, config.orderMail);
        if (!recipient.ok) {
          throw createHttpError(422, 'No order mail recipient configured for mandant.', {
            code: 'TEMP_ORDER_MAIL_RECIPIENT_MISSING',
            companyId,
            reason: recipient.reason,
          });
        }

        const finalizedBy = [userIdentity.fullName, userShortCode, req.userEmail].filter(Boolean).join(' / ');
        const mailBody = formatOrderMailBody({
          order: { ...mappedOrder, createdByEmail: req.userEmail },
          positions,
          mandantName: req.mandant,
          mandantShortName: req.database?.shortName || null,
          finalizedBy,
          finalizedAt: nowIso,
          insolvent: Boolean(creditLimitContext?.customer?.insolvent),
        });

        // The normal order mail belongs to the first hand-off of this order only.
        // A later status-3 return must not send it again. Non-sent rows are still
        // requeued so a failed first delivery can be retried.
        if (shouldRetryExistingOrderMail(existingOutbox)) {
          const requeuedOutboxResult = await query(`
            UPDATE ${ORDER_MAIL_OUTBOX_TABLE}
            SET [om_CompanyID] = ?,
                [om_Recipient] = ?,
                [om_RecipientSource] = ?,
                [om_FromAddress] = ?,
                [om_FromDisplayName] = ?,
                [om_OnBehalfOfAddress] = ?,
                [om_OnBehalfOfDisplayName] = ?,
                [om_Subject] = ?,
                [om_Body] = ?,
                [om_Status] = N'pending',
                [om_AttemptCount] = 0,
                [om_NextAttemptAt] = NULL,
                [om_LockedAt] = NULL,
                [om_LastError] = NULL,
                [om_SentAt] = NULL,
                [om_LastModifiedDate] = ?
            OUTPUT INSERTED.[om_ID] AS id
            WHERE [om_ID] = ? AND [om_OrderID] = ?
          `, [
            companyId,
            recipient.address,
            recipient.source,
            orderMailSender.fromAddress,
            orderMailSender.fromDisplayName,
            orderMailSender.onBehalfOfAddress,
            orderMailSender.onBehalfOfDisplayName,
            ORDER_MAIL_SUBJECT,
            mailBody,
            nowIso,
            existingOutbox.id,
            id,
          ]);
          outboxId = Number(requeuedOutboxResult.rows[0]?.id);
        } else if (existingOutbox) {
          outboxId = Number(existingOutbox.id);
        } else {
          const outboxResult = await query(`
            INSERT INTO ${ORDER_MAIL_OUTBOX_TABLE} (
              [om_OrderID], [om_CompanyID], [om_Recipient], [om_RecipientSource],
              [om_FromAddress], [om_FromDisplayName], [om_OnBehalfOfAddress], [om_OnBehalfOfDisplayName],
              [om_Subject], [om_Body], [om_Status], [om_AttemptCount],
              [om_NextAttemptAt], [om_CreateDate], [om_LastModifiedDate]
            )
            OUTPUT INSERTED.[om_ID] AS id
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, N'pending', 0, ?, ?, ?)
          `, [
            id,
            companyId,
            recipient.address,
            recipient.source,
            orderMailSender.fromAddress,
            orderMailSender.fromDisplayName,
            orderMailSender.onBehalfOfAddress,
            orderMailSender.onBehalfOfDisplayName,
            ORDER_MAIL_SUBJECT,
            mailBody,
            nowIso,
            nowIso,
            nowIso,
          ]);
          outboxId = Number(outboxResult.rows[0]?.id);
        }
      }

      const creditNotificationOptions = creditLimitContext && config.creditLimitMail.enabled
        ? {
          companyId,
          customerId: mappedOrder.clientReferenceId,
          orderId: id,
          currentOrderAmount: calculateTempOrderValue(positions),
          creditContext: {
            ...creditLimitContext,
            customer: creditLimitContext.customer,
          },
          primaryAdEmail,
          mandantName: req.mandant,
          mandantShortName: req.database?.shortName || null,
          salesRepresentative: creditSalesRepresentative,
          sendCreditRequest: req.body?.sendCreditLimitRequest === true,
          creditLimitAmount: req.body?.creditLimitAmount,
          annotation: req.body?.creditLimitAnnotation,
          nowIso,
          creditTo: config.creditLimitMail.to,
          creditCc: [
            ...config.creditLimitMail.cc,
            ...getEmailsForUserCodes(getGfsForMandant(companyId)),
          ],
          creditFromAddress: orderMailSender.onBehalfOfAddress,
          creditFromDisplayName: orderMailSender.onBehalfOfDisplayName,
          testRecipient: config.orderMail.testRecipient,
        }
        : null;

      const timelineExistsResult = await query(`
        SELECT TOP 1 1 AS ok
        FROM ${TIMELINE_TABLE}
        WHERE [tl_Type] = N'order' AND [tl_CompanyId] = ? AND [tl_ReferenceId] = ?
      `, [companyId, String(id)]);
      const timelineEntries = [];
      if (!timelineExistsResult.rows.length) {
        for (const position of positions) {
          const entry = {
            createdAt: nowIso,
            mandant: req.mandant,
            mandantShortName: req.database?.shortName || null,
            companyId,
            userEmail: req.userEmail || null,
            userShortCode,
            type: 'order',
            product: asText(position.article) || asText(position.beNumber),
            productId: asText(position.articleIndex) || asText(position.beNumber),
            beNumber: asText(position.beNumber),
            amountKg: Number(position.amountInKg),
            unit: 'kg',
            referenceId: String(id),
            payloadJson: {
              clientReferenceId: mappedOrder.clientReferenceId,
              clientName: mappedOrder.clientName,
              warehouseId: asText(position.warehouse),
            },
          };
          await query(`
            INSERT INTO ${TIMELINE_TABLE} (
              [tl_CreatedAt], [tl_Mandant], [tl_MandantKurz], [tl_CompanyId],
              [tl_UserEmail], [tl_UserShortCode], [tl_Type], [tl_Product],
              [tl_ProductId], [tl_BeNumber], [tl_AmountKg], [tl_Unit],
              [tl_ReferenceId], [tl_PayloadJson]
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `, [
            entry.createdAt,
            entry.mandant,
            entry.mandantShortName,
            entry.companyId,
            entry.userEmail,
            entry.userShortCode,
            entry.type,
            entry.product,
            entry.productId,
            entry.beNumber,
            entry.amountKg,
            entry.unit,
            entry.referenceId,
            JSON.stringify(entry.payloadJson),
          ]);
          timelineEntries.push(entry);
        }
      }

      // Sales pushes are sent by the status-2 ERP reconciliation once the
      // actual au_Aussendienst is available.
      return { alreadyFinalized: false, outboxId, creditNotificationOptions, timelineEntries };
    });
  } catch (error) {
    const message = String(error?.message || '').toLowerCase();
    if (message.includes('invalid column name') && (message.includes('ta_closing_date') || message.includes('ta_completedby') || message.includes('ta_status') || message.includes('ta_return_comment') || message.includes('tap_verpackungsart'))
      || message.includes('invalid object name') && message.includes('ordermailoutbox')) {
      throw createHttpError(503, 'Temp order finalization migration is missing.', { code: 'TEMP_ORDER_FINALIZATION_SCHEMA_MISSING' });
    }
    throw error;
  }

  const mailResult = finalized.outboxId
    ? await processOrderMailOutboxById(finalized.outboxId)
    : { processed: false, status: config.localTest ? 'disabled' : 'not_available' };
  // Optional notifications use their own transaction after the order and its
  // outbox have committed. Even an aborted SQL transaction cannot undo the order.
  let creditNotifications = { outboxIds: [] };
  if (finalized.creditNotificationOptions) {
    try {
      creditNotifications = await withSqlTransaction(config.sql.database, ({ query }) => queueCreditLimitMails({
        ...finalized.creditNotificationOptions,
        query,
      }));
    } catch (error) {
      logger.error(`Optionale Kreditlimit-/Bankdaten-Mails fuer Temp-Auftrag ${id} konnten nicht eingereiht werden. Der Auftrag bleibt gesendet.`, error);
      creditNotifications = { outboxIds: [], status: 'failed', code: 'CREDIT_LIMIT_MAIL_QUEUE_FAILED' };
    }
  }
  const creditMailResults = [];
  for (const outboxId of creditNotifications.outboxIds) {
    try {
      creditMailResults.push(await processCreditLimitMailOutboxById(outboxId));
    } catch (error) {
      logger.error(`Optionale Kreditlimit-/Bankdaten-Mail ${outboxId} fuer Temp-Auftrag ${id} konnte nicht verarbeitet werden. Der Auftrag bleibt gesendet.`, error);
      creditMailResults.push({ status: 'failed' });
    }
  }
  const rows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT TOP 1 ${await getTempOrderHeaderSelectSql()}
    FROM ${TEMP_ORDER_TABLE}
    WHERE [ta_id] = ? AND [ta_company_id] = ?
      ${ownerFilter.whereSql}
  `, [id, companyId, ...ownerFilter.params]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;

  sendEnvelope(res, {
    status: 200,
    data: {
      ...await mapTempOrderWithAttachments(
        mapTempOrderWithPositions(row, await loadOrderPositions(id)),
        id,
      ),
      mail: await loadOrderMailState(id),
    },
    meta: {
      mandant: req.mandant,
      id,
      alreadyFinalized: finalized.alreadyFinalized,
      mailStatus: mailResult.status,
      creditLimitLookupStatus,
      creditLimitMail: creditNotifications,
      creditLimitMailStatuses: creditMailResults.map((result) => result.status),
    },
    error: null,
  });
}));

router.put('/temp-orders/:id', requireMandant, attachmentUploadMiddleware, asyncHandler(async (req, res) => {
  const userIdentity = req.userIdentity;
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database);
  const userShortCode = asText(userIdentity.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }

  const body = getRequestBody(req);
  const attachment = normalizeAttachmentInput(req);
  const companyId = Number(req.database?.firmaId || 0);
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    throw createHttpError(400, `Invalid temp order id: ${req.params.id}`, { code: 'RESOURCE_NOT_FOUND' });
  }

  const ownerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess);

  const clientReferenceId = asText(body?.clientReferenceId);
  const customerOrderNumber = normalizeCustomerOrderNumber(body?.customerOrderNumber);
  const clientName = asText(body?.clientName);
  const clientAddress = asText(body?.clientAddress);
  const supplier = asText(body?.supplier);
  const lang = resolveLang(req);
  const qualifiedOwnerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess, 'o.[ta_CreatedBy]');

  if (!clientReferenceId || !clientName || !clientAddress) {
    throw createHttpError(400, 'Invalid temp order payload.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
  }
  await requireVisibleCustomer(req, clientReferenceId);
  const representative = await normalizeRepresentativeInput(req.database, clientReferenceId, body, { allowLegacyText: true });
  const positionsInput = normalizePositionsInput(body);
  if (!Array.isArray(positionsInput) || !positionsInput.length) {
    throw createHttpError(400, 'At least one position is required.', { code: 'TEMP_ORDER_MISSING_POSITIONS' });
  }
  assertPositionsBelongToActiveMandant(req, positionsInput);
  const orderLevel = await normalizeOrderLevelInput(
    req,
    body,
    clientAddress,
    lang,
    { allowLegacyText: true },
  );
  const orderCols = await getTableColumns(config.sql.database, TEMP_ORDER_TABLE_NAME);
  const positionCols = await getTableColumns(config.sql.database, TEMP_ORDER_POSITION_TABLE_NAME);
  const hasOrderDeliveryDate = hasColumn(orderCols, 'ta_delivery_date');
  const hasCustomerOrderNumber = hasColumn(orderCols, 'ta_KundenAuftragsnummer');
  const hasOrderDeliveryAddressId = hasColumn(orderCols, 'ta_delivery_address_id');
  const hasRepresentativeId = hasColumn(orderCols, 'ta_client_representative_id');
  const hasPackagingTypeId = hasColumn(orderCols, 'ta_packaging_type_id');
  const hasPositionDeliveryDate = hasColumn(positionCols, 'tap_delivery_date');
  const hasPositionValutaDate = hasColumn(positionCols, 'tap_ValutaDatum');
  const hasOriginalPackagingTypeId = hasColumn(positionCols, 'tap_Verpackungsart_id');
  if (!hasOrderDeliveryAddressId) {
    throw createHttpError(503, 'Temp order table is missing delivery address id support. Apply the migration first.', {
      code: 'TEMP_ORDER_DELIVERY_ADDRESS_ID_SCHEMA_MISSING',
    });
  }
  if (!hasCustomerOrderNumber) {
    throw createHttpError(503, 'Temp order table is missing customer order number support. Apply the schema change first.', {
      code: 'TEMP_ORDER_CUSTOMER_ORDER_NUMBER_SCHEMA_MISSING',
    });
  }
  if (!hasRepresentativeId || !hasPackagingTypeId || !hasOriginalPackagingTypeId) {
    throw createHttpError(503, 'Temp order tables are missing the new representative or packaging id columns. Apply the migration first.', {
      code: 'TEMP_ORDER_REFERENCE_ID_SCHEMA_MISSING',
    });
  }
  const hasOriginalPackagingType = hasColumn(positionCols, 'tap_Verpackungsart');
  const hasPackagingTypeChanged = hasColumn(positionCols, 'tap_Verpackungsart_Gewechselt');
  if (!hasOriginalPackagingType || !hasPackagingTypeChanged) {
    throw createHttpError(503, 'Temp order position table is missing packaging change support. Apply the migration first.', { code: 'TEMP_ORDER_PACKAGING_CHANGE_SCHEMA_MISSING' });
  }
  assertArticleNameSchema(positionCols);

  if (!hasPositionValutaDate) {
    throw createHttpError(503, 'Temp order position table is missing valuta date support. Apply the migration first.', {
      code: 'TEMP_ORDER_POSITION_VALUTA_DATE_MISSING',
    });
  }

  const storedPositionRows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT
      p.[tap_id] AS id,
      p.[tap_is_intercompany] AS isIntercompany,
      p.[tap_line_no] AS [lineNo],
      p.[tap_be_number] AS beNumber,
      p.[tap_Artikelindex] AS articleIndex,
      p.[tap_warehouse] AS warehouseId,
      p.[tap_article] AS article,
      p.[tap_Zusatztext] AS articleText, p.[tap_Zusatztext_Original] AS articleTextOriginal,
      p.[tap_Artikelname_Original] AS articleOriginal,
      p.[tap_Artikelname_Gewechselt] AS articleChanged,
      p.[tap_ValutaDatum] AS valutaDate,
      p.[tap_about] AS about,
      p.[tap_mfi] AS mfi,
      p.[tap_Verpackungsart] AS originalPackagingType,
      p.[tap_Verpackungsart_id] AS originalPackagingTypeId,
      p.[tap_CreatedBy] AS createdBy,
      p.[tap_CreateDate] AS createdAt,
      ${hasColumn(positionCols, 'tap_offer_position_id') ? 'p.[tap_offer_position_id]' : 'NULL'} AS offerPositionId,
      ${hasColumn(positionCols, 'tap_purchase_position_id') ? 'p.[tap_purchase_position_id]' : 'NULL'} AS purchasePositionId,
      p.[tap_amount_in_kg] AS amountInKg,
      p.[tap_ep] AS costPrice,
      p.[tap_wpz_id] AS wpzId,
      p.[tap_wpz_original] AS wpzOriginal,
      p.[tap_wpz_comment] AS wpzComment,
      o.[ta_ClientReferenceId] AS orderCustomerId
    FROM ${TEMP_ORDER_POSITION_TABLE} AS p
    INNER JOIN ${TEMP_ORDER_TABLE} AS o
      ON o.[ta_id] = p.[tap_ta_id]
    WHERE p.[tap_ta_id] = ?
      AND o.[ta_company_id] = ?
      ${qualifiedOwnerFilter.whereSql}
  `, [id, companyId, ...qualifiedOwnerFilter.params]);
  const storedPositionsById = new Map((storedPositionRows || []).map((row) => [Number(row.id), row]));
  const linked = [...storedPositionsById.values()].some((position) => position.purchasePositionId);
  if (linked) {
    assertProcurementAccess(userIdentity, req.database);
    const retained = new Set(positionsInput.map((position) => Number(position.id)));
    if (retained.size !== positionsInput.length || retained.size !== storedPositionsById.size
      || positionsInput.some((position) => {
        const saved = storedPositionsById.get(Number(position.id));
        return !saved || Number(position.amountInKg) !== Number(saved.amountInKg)
          || asText(saved.orderCustomerId) !== clientReferenceId
          || asText(saved.beNumber) !== asText(position.beNumber)
          || asText(saved.warehouseId) !== asText(position.warehouseId);
      })) {
      throw createHttpError(409, 'Kunde, Mengen und Quellen bleiben bei verknüpften Aufträgen erhalten.', { code: 'PROCUREMENT_POSITION_LOCKED' });
    }
  }

  const normalizedPositions = [];
  for (const raw of positionsInput) {
    const beNumber = asText(raw?.beNumber);
    const warehouseId = asText(raw?.warehouseId);
    const deliveryDate = raw?.deliveryDate ? new Date(raw.deliveryDate) : (body?.deliveryDate ? new Date(body.deliveryDate) : null);
    const amountInKg = asInt(raw?.amountInKg, 0);
    const salePricePerKg = asSalePrice(raw?.salePricePerKg ?? raw?.pricePerKg);
    const stored = storedPositionsById.get(Number(raw?.id));
    const costPricePerKg = asInt(stored?.purchasePositionId ? stored.costPrice : raw?.costPricePerKg ?? raw?.epPerKg ?? raw?.ep ?? 0, 0);
    const awaitingPurchase = Boolean(stored?.purchasePositionId && !stored.beNumber);
    if ((!beNumber || !warehouseId) && !awaitingPurchase) {
      throw createHttpError(400, 'Missing position keys: beNumber and warehouseId.', { code: 'MISSING_RESERVATION_KEYS' });
    }
    if (!deliveryDate || Number.isNaN(deliveryDate.getTime())) {
      throw createHttpError(400, 'Invalid delivery date.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
    if (amountInKg <= 0 || salePricePerKg === null || (!awaitingPurchase && costPricePerKg <= 0)) {
      throw createHttpError(400, 'Invalid position amount or price.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
    if (awaitingPurchase) {
      const valuta = normalizeTempOrderValutaDate(raw?.valutaDate, deliveryDate, stored.valutaDate);
      if (!valuta.valid) throw createHttpError(400, 'Invalid valuta date.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
      normalizedPositions.push({
        ...stored, ...articleTextFields(raw, stored), deliveryDate: deliveryDate.toISOString(), valutaDate: valuta.storedDate,
        amountInKg, salePricePerKg, costPricePerKg, reservationInKg: null, reservationDate: null,
        ...resolveArticleName({ requestedArticle: raw.article, storedArticle: stored.article, storedOriginalArticle: stored.articleOriginal }),
        packagingTypeChanged: packagingTypesChanged(orderLevel.packagingType, orderLevel.packagingTypeId, stored.originalPackagingType, stored.originalPackagingTypeId),
      });
      continue;
    }
    const sourceDatabase = await resolvePositionDatabase(req, beNumber);
    const reservation = await resolveReservationInput({
      database: sourceDatabase,
      beNumber,
      warehouseId,
      raw,
      userShortCode,
      isFullAccess: accessScope.isFullAccess,
    });
    const productContext = await loadProductContext(sourceDatabase, beNumber, warehouseId);
    const storedPositionCandidate = storedPositionsById.get(Number(raw?.id));
    if (storedPositionCandidate?.offerPositionId && (asText(storedPositionCandidate.orderCustomerId) !== clientReferenceId
      || asText(storedPositionCandidate.articleIndex).toLowerCase() !== asText(productContext.articleIndex).toLowerCase())) {
      throw createHttpError(409, 'Kunde und Artikel einer verknüpften Angebotsposition müssen erhalten bleiben.', {
        code: 'OFFER_ORDER_POSITION_CONFLICT',
      });
    }
    const storedPosition = storedPositionCandidate
      && asText(storedPositionCandidate.beNumber) === beNumber
      && asText(storedPositionCandidate.warehouseId) === warehouseId
      ? storedPositionCandidate
      : null;
    const splitSourceCandidate = !storedPosition
      ? storedPositionsById.get(Number(raw?.splitFromPositionId))
      : null;
    const splitSourcePosition = splitSourceCandidate
      && asText(splitSourceCandidate.beNumber) === beNumber
      && asText(splitSourceCandidate.warehouseId) === warehouseId
      ? splitSourceCandidate
      : null;
    const snapshotPosition = storedPosition || splitSourcePosition;
    const valutaDateState = normalizeTempOrderValutaDate(raw?.valutaDate, deliveryDate, snapshotPosition?.valutaDate);
    if (!valutaDateState.valid) {
      throw createHttpError(400, 'Invalid valuta date.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
    const articleName = resolveArticleName({
      requestedArticle: raw?.article,
      canonicalArticle: productContext.article,
      storedArticle: snapshotPosition?.article,
      storedOriginalArticle: snapshotPosition?.articleOriginal,
    });
    const storedOriginalPackagingType = asText(snapshotPosition?.originalPackagingType);
    const loadedPackagingTypeInfo = storedOriginalPackagingType
      ? {
        packagingType: storedOriginalPackagingType,
        packagingTypeId: asInt(snapshotPosition?.originalPackagingTypeId, 0) || await loadPackagingTypeIdByText(storedOriginalPackagingType),
      }
      : await loadOptionalOriginalPackagingTypeInfo(sourceDatabase, beNumber);
    const originalPackagingType = loadedPackagingTypeInfo.packagingType || null;
    const originalPackagingTypeId = loadedPackagingTypeInfo.packagingTypeId;
    const packagingTypeChanged = packagingTypesChanged(
      orderLevel.packagingType,
      orderLevel.packagingTypeId,
      originalPackagingType,
      originalPackagingTypeId,
    );
    const wpzId = await loadLatestWpzId(sourceDatabase, beNumber);
    const wpzOriginal = wpzId ? asBit(raw?.wpzOriginal, 1) : null;
    const wpzCommentText = asText(raw?.wpzComment);
    const wpzComment = wpzCommentText || null;
    if (wpzId && wpzOriginal === 0 && !wpzComment) {
      throw createHttpError(400, 'Invalid WPZ comment.', { code: 'INVALID_TEMP_ORDER_PAYLOAD' });
    }
    normalizedPositions.push({
      beNumber,
      warehouseId,
      ...articleTextFields(raw, snapshotPosition || {}),
      articleIndex: asText(snapshotPosition?.articleIndex) || asText(productContext.articleIndex) || null,
      deliveryDate: deliveryDate.toISOString(),
      valutaDate: valutaDateState.storedDate,
      amountInKg,
      salePricePerKg,
      costPricePerKg,
      reservationInKg: reservation.reservationInKg,
      reservationDate: reservation.reservationDate,
      id: storedPosition ? Number(storedPosition.id) : null,
      lineNo: storedPosition ? Number(storedPosition.lineNo) : null,
      ...articleName,
      wpzId,
      wpzOriginal,
      wpzComment,
      originalPackagingType,
      originalPackagingTypeId,
      packagingTypeChanged,
      createdBy: asText(storedPosition?.createdBy) || userShortCode,
      createdAt: storedPosition?.createdAt || null,
      about: snapshotPosition ? asText(snapshotPosition.about) : asText(productContext.about),
      mfi: snapshotPosition ? asText(snapshotPosition.mfi) : asText(productContext.mfi),
      productContext,
      sourceDatabase,
    });
  }
  await applyFcaPickupAddress(req, body, orderLevel, normalizedPositions);
  await assertTempOrderPositionsAvailable({
    companyId,
    excludeOrderId: id,
    positions: normalizedPositions.filter((position) => position.beNumber),
  });

  const deliveryDates = Array.from(new Set(normalizedPositions.map((pos) => String(pos.deliveryDate || '')).filter(Boolean)));
  if (!hasPositionDeliveryDate && deliveryDates.length > 1) {
    throw createHttpError(500, 'Temp order position table is missing delivery date support. Apply the migration first.', { code: 'TEMP_ORDER_POSITION_DELIVERY_DATE_MISSING' });
  }
  if (!hasPositionDeliveryDate && !hasOrderDeliveryDate) {
    throw createHttpError(500, 'Temp order tables are missing delivery date columns. Apply the migration first.', { code: 'TEMP_ORDER_DELIVERY_DATE_SCHEMA_MISSING' });
  }

  const existingRows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT TOP 1
      [ta_id] AS id,
      [ta_completed] AS completed,
      [ta_Status] AS orderStatus
    FROM ${TEMP_ORDER_TABLE}
    WHERE [ta_id] = ? AND [ta_company_id] = ?
      ${ownerFilter.whereSql}
  `, [id, companyId, ...ownerFilter.params]);
  const existing = Array.isArray(existingRows) && existingRows.length ? existingRows[0] : null;
  if (!existing) {
    throw createHttpError(404, `temp order not found: ${id}`, { code: 'RESOURCE_NOT_FOUND', id });
  }
  const existingStatus = normalizeStoredTempOrderStatus(existing.orderStatus, existing.completed);
  if (!isTempOrderEditableStatus(existingStatus)) {
    throw createHttpError(409, 'Finalized temp order cannot be edited.', { code: 'TEMP_ORDER_FINALIZED', id });
  }
  const fallbackOrderDeliveryDate = deliveryDates[0] || null;
  const orderAssignments = [
    '[ta_ClientReferenceId] = ?',
    '[ta_KundenAuftragsnummer] = ?',
    '[ta_client_name] = ?',
    '[ta_client_address] = ?',
    '[ta_client_representative] = ?',
    '[ta_client_representative_id] = ?',
    '[ta_comment] = ?',
    '[ta_special_payment_condition] = ?',
    '[ta_special_payment_text] = ?',
    '[ta_special_payment_id] = ?',
    '[ta_delivery_type_id] = ?',
    '[ta_delivery_type] = ?',
    ...(hasOrderDeliveryDate ? ['[ta_delivery_date] = ?'] : []),
    '[ta_packaging_type] = ?',
    '[ta_packaging_type_id] = ?',
    '[ta_delivery_address] = ?',
    '[ta_delivery_address_id] = ?',
    '[ta_delivery_address_changed] = ?',
    '[ta_is_intercompany] = ?',
    '[ta_LastModifiedBy] = ?',
    '[ta_LastModifiedDate] = ?',
  ];
  const updateSql = `
    UPDATE ${TEMP_ORDER_TABLE}
    SET ${orderAssignments.join(',\n        ')}
    WHERE [ta_id] = ? AND [ta_company_id] = ?
      ${ownerFilter.whereSql}
      AND [ta_Status] IN (0, 3)
  `;
  const updateParams = [
    clientReferenceId,
    customerOrderNumber,
    clientName,
    clientAddress,
    representative.name || null,
    representative.id,
    asText(body?.comment) || null,
    orderLevel.specialPaymentCondition,
    orderLevel.specialPaymentText,
    orderLevel.specialPaymentId,
    orderLevel.incotermId,
    orderLevel.incotermText,
    ...(hasOrderDeliveryDate ? [fallbackOrderDeliveryDate] : []),
    orderLevel.packagingType,
    orderLevel.packagingTypeId,
    orderLevel.deliveryAddress,
    orderLevel.deliveryAddressId,
    orderLevel.deliveryAddressChanged,
    normalizedPositions.some(position => storedPositionsById.get(Number(position.id))?.isIntercompany),
    userShortCode,
    new Date().toISOString(),
  ];
  updateParams.push(id, companyId, ...ownerFilter.params);
  const nowIso = new Date().toISOString();
  await withTempOrderAvailabilityLock(companyId, async ({ query }) => {
    const lockedOrderResult = await query(`
      SELECT TOP 1 [ta_completed] AS completed, [ta_Status] AS orderStatus, [ta_CreatedBy] AS createdBy
      FROM ${TEMP_ORDER_TABLE} WITH (UPDLOCK, HOLDLOCK)
      WHERE [ta_id] = ? AND [ta_company_id] = ?
        ${ownerFilter.whereSql}
    `, [id, companyId, ...ownerFilter.params]);
    const lockedOrder = lockedOrderResult.rows[0] || null;
    if (!lockedOrder) {
      throw createHttpError(404, `temp order not found: ${id}`, { code: 'RESOURCE_NOT_FOUND', id });
    }
    if (!isTempOrderEditableStatus(lockedOrder.orderStatus, lockedOrder.completed)) {
      throw createHttpError(409, 'Finalized temp order cannot be edited.', { code: 'TEMP_ORDER_FINALIZED', id });
    }

    if (linked) {
      const current = (await query(`
        SELECT tap_id AS id,tap_be_number AS beNumber,tap_warehouse AS warehouseId
        FROM ${TEMP_ORDER_POSITION_TABLE} WHERE tap_ta_id=?
      `, [id])).rows;
      if (current.length !== normalizedPositions.length || current.some((position) => {
        const saved = storedPositionsById.get(Number(position.id));
        return !saved || position.beNumber !== saved.beNumber || position.warehouseId !== saved.warehouseId;
      })) {
        throw createHttpError(409, 'Die VL-Zuordnung wurde aktualisiert. Bitte den Auftrag neu laden.', { code: 'PROCUREMENT_POSITION_CHANGED' });
      }
    }
    await assertTempOrderPositionsAvailable({
      companyId,
      excludeOrderId: id,
      positions: await loadCurrentOrderPositions(req.database, normalizedPositions.filter((position) => position.beNumber), lockedOrder.createdBy, { allowAnyReservation: true }),
      query,
    });

    const updateResult = await query(updateSql, updateParams);
    if (!Number(updateResult.rowsAffected[0] || 0)) {
      throw createHttpError(409, 'Temp order could not be updated.', { code: 'TEMP_ORDER_STATUS_LOCKED', id });
    }

    if (attachment.removeLegacySingle) {
      await query(`
        UPDATE ${TEMP_ORDER_ATTACHMENT_TABLE}
        SET [tfa_DeletedAt] = SYSUTCDATETIME(),
            [tfa_DeletedBy] = ?
        WHERE [tfa_ID] = (
          SELECT TOP 1 [tfa_ID]
          FROM ${TEMP_ORDER_ATTACHMENT_TABLE}
          WHERE [tfa_ta_id] = ?
            AND [tfa_DeletedAt] IS NULL
          ORDER BY [tfa_ID] ASC
        )
      `, [userShortCode, id]);
    } else if (attachment.removeAttachmentIds.length) {
      const placeholders = attachment.removeAttachmentIds.map(() => '?').join(', ');
      const deletedAttachments = await query(`
        UPDATE ${TEMP_ORDER_ATTACHMENT_TABLE}
        SET [tfa_DeletedAt] = SYSUTCDATETIME(),
            [tfa_DeletedBy] = ?
        OUTPUT INSERTED.[tfa_ID] AS id
        WHERE [tfa_ta_id] = ?
          AND [tfa_DeletedAt] IS NULL
          AND [tfa_ID] IN (${placeholders})
      `, [userShortCode, id, ...attachment.removeAttachmentIds]);
      if ((deletedAttachments.rows || []).length !== attachment.removeAttachmentIds.length) {
        throw createHttpError(404, 'One or more attachments could not be found for this temp order.', {
          code: 'TEMP_ORDER_ATTACHMENT_NOT_FOUND',
          id,
        });
      }
    }

    await insertTempOrderAttachments(query, {
      orderId: id,
      files: attachment.files,
      userShortCode,
      createdAt: nowIso,
    });

    const retainedIds = normalizedPositions
      .map((position) => Number(position.id))
      .filter((positionId) => Number.isFinite(positionId) && positionId > 0);
    if (hasColumn(positionCols, 'tap_offer_position_id')) await unlinkOfferPositions(query, id, retainedIds);
    if (retainedIds.length) {
      const placeholders = retainedIds.map(() => '?').join(', ');
      await query(`
        DELETE FROM ${TEMP_ORDER_POSITION_TABLE}
        WHERE [tap_ta_id] = ?
          AND [tap_id] NOT IN (${placeholders})
      `, [id, ...retainedIds]);
    } else {
      await query(`
        DELETE FROM ${TEMP_ORDER_POSITION_TABLE}
        WHERE [tap_ta_id] = ?
      `, [id]);
    }

    for (let i = 0; i < normalizedPositions.length; i += 1) {
      const pos = normalizedPositions[i];
      const existingPosition = pos.id ? storedPositionsById.get(pos.id) : null;
      if (existingPosition) {
        const positionAssignments = [
          '[tap_line_no] = ?',
          '[tap_be_number] = ?',
          '[tap_Artikelindex] = ?',
          '[tap_article] = ?',
          '[tap_Zusatztext] = ?', '[tap_Zusatztext_Original] = ?',
          '[tap_Artikelname_Original] = ?',
          '[tap_Artikelname_Gewechselt] = ?',
          '[tap_amount_in_kg] = ?',
          '[tap_warehouse] = ?',
          '[tap_price] = ?',
          '[tap_ep] = ?',
          '[tap_reservation_in_kg] = ?',
          '[tap_reservation_date] = ?',
          ...(hasPositionDeliveryDate ? ['[tap_delivery_date] = ?'] : []),
          '[tap_ValutaDatum] = ?',
          '[tap_about] = ?',
          '[tap_mfi] = ?',
          '[tap_wpz_original] = ?',
          '[tap_wpz_comment] = ?',
          '[tap_wpz_id] = ?',
          '[tap_Verpackungsart] = ?',
          '[tap_Verpackungsart_id] = ?',
          '[tap_Verpackungsart_Gewechselt] = ?',
          '[tap_LastModifiedBy] = ?',
          '[tap_LastModifiedDate] = ?',
        ];
        const positionUpdateSql = `
          UPDATE ${TEMP_ORDER_POSITION_TABLE}
          SET ${positionAssignments.join(',\n              ')}
          WHERE [tap_id] = ? AND [tap_ta_id] = ?
        `;
        await query(positionUpdateSql, [
          i + 1,
          pos.beNumber,
          pos.articleIndex,
          pos.article, pos.articleText, pos.articleTextOriginal,
          pos.articleOriginal,
          pos.articleChanged,
          pos.amountInKg,
          pos.warehouseId,
          pos.salePricePerKg,
          pos.costPricePerKg,
          pos.reservationInKg,
          pos.reservationDate,
          ...(hasPositionDeliveryDate ? [pos.deliveryDate] : []),
          pos.valutaDate,
          pos.about || null,
          pos.mfi || '',
          pos.wpzOriginal,
          pos.wpzComment,
          pos.wpzId,
          pos.originalPackagingType,
          pos.originalPackagingTypeId,
          pos.packagingTypeChanged,
          userShortCode,
          nowIso,
          pos.id,
          id,
        ]);
        continue;
      }

      const posInsertColumns = [
        '[tap_ta_id]', '[tap_line_no]', '[tap_be_number]', '[tap_Artikelindex]', '[tap_article]', '[tap_Zusatztext]', '[tap_Zusatztext_Original]', '[tap_Artikelname_Original]', '[tap_Artikelname_Gewechselt]', '[tap_amount_in_kg]', '[tap_warehouse]', '[tap_price]',
        '[tap_ep]', '[tap_reservation_in_kg]', '[tap_reservation_date]',
        ...(hasPositionDeliveryDate ? ['[tap_delivery_date]'] : []),
        '[tap_ValutaDatum]',
        '[tap_about]', '[tap_mfi]',
        '[tap_wpz_original]', '[tap_wpz_comment]', '[tap_wpz_id]', '[tap_Verpackungsart]', '[tap_Verpackungsart_id]', '[tap_Verpackungsart_Gewechselt]',
        '[tap_CreatedBy]', '[tap_CreateDate]', '[tap_LastModifiedBy]', '[tap_LastModifiedDate]',
      ];
      const posSql = `
        INSERT INTO ${TEMP_ORDER_POSITION_TABLE} (
          ${posInsertColumns.join(', ')}
        )
        VALUES (${posInsertColumns.map(() => '?').join(', ')})
      `;
      await query(posSql, [
        id,
        i + 1,
        pos.beNumber,
        pos.articleIndex,
        pos.article, pos.articleText, pos.articleTextOriginal,
        pos.articleOriginal,
        pos.articleChanged,
        pos.amountInKg,
        pos.warehouseId,
        pos.salePricePerKg,
        pos.costPricePerKg,
        pos.reservationInKg,
        pos.reservationDate,
        ...(hasPositionDeliveryDate ? [pos.deliveryDate] : []),
        pos.valutaDate,
        pos.about || null,
        pos.mfi || '',
        pos.wpzOriginal,
        pos.wpzComment,
        pos.wpzId,
        pos.originalPackagingType,
        pos.originalPackagingTypeId,
        pos.packagingTypeChanged,
        pos.createdBy,
        pos.createdAt || nowIso,
        userShortCode,
        nowIso,
      ]);
    }
  });

  const rows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT TOP 1 ${await getTempOrderHeaderSelectSql()}
    FROM ${TEMP_ORDER_TABLE}
    WHERE [ta_id] = ? AND [ta_company_id] = ?
      ${ownerFilter.whereSql}
  `, [id, companyId, ...ownerFilter.params]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!row) {
    throw createHttpError(404, `temp order not found: ${id}`, { code: 'RESOURCE_NOT_FOUND', id });
  }

  await rememberFirstContact(req.database, clientReferenceId, representative.id, body.clientRepresentativeSelected);
  sendEnvelope(res, {
    status: 200,
    data: await mapTempOrderWithAttachments(
      mapTempOrderWithPositions(row, await loadOrderPositions(id)),
      id,
    ),
    meta: { mandant: req.mandant, id },
    error: null,
  });
}));

router.delete('/temp-orders/:id', requireMandant, asyncHandler(async (req, res) => {
  const userIdentity = req.userIdentity;
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database);
  const userShortCode = asText(userIdentity.shortCode);
  if (!userShortCode) {
    throw createHttpError(403, 'Missing Mitarbeiterkuerzel (ma_Kuerzel) for current user.', { code: 'MISSING_USER_SHORT_CODE' });
  }

  const companyId = Number(req.database?.firmaId || 0);
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    throw createHttpError(400, `Invalid temp order id: ${req.params.id}`, { code: 'RESOURCE_NOT_FOUND' });
  }

  const ownerFilter = buildTempOrderOwnerFilter(userShortCode, accessScope.isFullAccess);

  const positionCols = await getTableColumns(config.sql.database, TEMP_ORDER_POSITION_TABLE_NAME);
  await withSqlTransaction(config.sql.database, async ({ query }) => {
    const { rows } = await query(`
      SELECT [ta_completed] AS completed, [ta_Status] AS orderStatus
      FROM ${TEMP_ORDER_TABLE} WITH (UPDLOCK, HOLDLOCK)
      WHERE [ta_id] = ? AND [ta_company_id] = ? ${ownerFilter.whereSql}
    `, [id, companyId, ...ownerFilter.params]);
    if (!rows.length) {
      throw createHttpError(404, `temp order not found: ${id}`, { code: 'RESOURCE_NOT_FOUND', id });
    }
    if (!isTempOrderEditableStatus(normalizeStoredTempOrderStatus(rows[0].orderStatus, rows[0].completed))) {
      throw createHttpError(409, 'Finalized temp order cannot be deleted.', { code: 'TEMP_ORDER_FINALIZED', id });
    }

    if (hasColumn(positionCols, 'tap_purchase_position_id')) {
      const orderColumns = await getTableColumns(config.sql.database, TEMP_ORDER_TABLE_NAME);
      const savedSeparately = hasColumn(orderColumns, 'ta_procurement_request_id')
        ? 'CASE WHEN b.tb_client_request_id=TRY_CONVERT(uniqueidentifier,o.ta_procurement_request_id) THEN 1 ELSE 0 END'
        : '0';
      const purchases = (await query(`
        SELECT DISTINCT b.tb_id AS id,b.tb_status AS status,${savedSeparately} AS savedSeparately
        FROM ${TEMP_ORDER_POSITION_TABLE} p
        JOIN ${TEMP_ORDER_TABLE} o ON o.ta_id=p.tap_ta_id
        JOIN ${PROCUREMENT_PURCHASE_POSITIONS} pp ON pp.tbp_id=p.tap_purchase_position_id
        JOIN ${PROCUREMENT_PURCHASES} b WITH (UPDLOCK,HOLDLOCK) ON b.tb_id=pp.tbp_tb_id
        WHERE p.tap_ta_id=? AND b.tb_company_id=?
      `, [id, companyId])).rows;
      if (purchases.length) {
        assertProcurementAccess(userIdentity, req.database);
        await query(`
          UPDATE pp SET tbp_order_position_id=NULL FROM ${PROCUREMENT_PURCHASE_POSITIONS} pp
          JOIN ${TEMP_ORDER_POSITION_TABLE} p ON p.tap_id=pp.tbp_order_position_id
          WHERE p.tap_ta_id=?
        `, [id]);
        await query(`UPDATE ${TEMP_ORDER_POSITION_TABLE} SET tap_purchase_position_id=NULL WHERE tap_ta_id=?`, [id]);
        const savedSeparately = purchases.some((purchase) => purchase.savedSeparately);
        for (const purchase of purchases) {
          if (Number(purchase.status) === 0 && !savedSeparately) {
            await query(`DELETE FROM ${PROCUREMENT_PURCHASES} WHERE tb_id=? AND tb_status=0
              AND NOT EXISTS (SELECT 1 FROM ${PROCUREMENT_PURCHASE_POSITIONS}
                WHERE tbp_tb_id=? AND tbp_order_position_id IS NOT NULL)`, [purchase.id, purchase.id]);
          }
        }
      }
    }
    if (hasColumn(positionCols, 'tap_offer_position_id')) await unlinkOfferPositions(query, id);
    await query(`DELETE FROM ${TEMP_ORDER_POSITION_TABLE} WHERE [tap_ta_id] = ?`, [id]);
    await query(`DELETE FROM ${ORDER_MAIL_OUTBOX_TABLE} WHERE [om_OrderID] = ?`, [id]);
    await query(`DELETE FROM ${TEMP_ORDER_ATTACHMENT_TABLE} WHERE [tfa_ta_id] = ?`, [id]);
    await query(`DELETE FROM ${TEMP_ORDER_TABLE} WHERE [ta_id] = ?`, [id]);
  });

  sendEnvelope(res, {
    status: 200,
    data: { id, deleted: true },
    meta: { mandant: req.mandant },
    error: null,
  });
}));

module.exports = router;
module.exports.buildTempOrderOwnerFilter = buildTempOrderOwnerFilter;
module.exports.buildTempOrderStatusFilter = buildTempOrderStatusFilter;
module.exports.buildTempOrderCreatedPeriodFilter = buildTempOrderCreatedPeriodFilter;
module.exports.normalizeTempOrderOwnerScope = normalizeTempOrderOwnerScope;
module.exports.normalizeTempOrderStatus = normalizeTempOrderStatus;
module.exports.normalizeTempOrderCreatedPeriod = normalizeTempOrderCreatedPeriod;
module.exports.normalizeStoredTempOrderStatus = normalizeStoredTempOrderStatus;
module.exports.isTempOrderEditableStatus = isTempOrderEditableStatus;
module.exports.isTempOrderFinalizedStatus = isTempOrderFinalizedStatus;
module.exports.shouldRetryExistingOrderMail = shouldRetryExistingOrderMail;
module.exports.normalizeTempOrderCompanyId = normalizeTempOrderCompanyId;
module.exports.normalizeCustomerOrderNumber = normalizeCustomerOrderNumber;
module.exports.parseDeliveryAddressId = parseDeliveryAddressId;
module.exports.normalizePackagingType = normalizePackagingType;
module.exports.packagingTypesEqual = packagingTypesEqual;
module.exports.packagingTypesChanged = packagingTypesChanged;
module.exports.resolveArticleName = resolveArticleName;
module.exports.calculateTempOrderAvailableAmount = calculateTempOrderAvailableAmount;
