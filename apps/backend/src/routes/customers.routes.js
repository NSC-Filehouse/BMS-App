const express = require('express');
const config = require('../config');
const { asyncHandler, createHttpError, sendEnvelope, parseListParams } = require('../utils');
const { requireMandant } = require('../middlewares/mandant.middleware');
const { runSQLQueryAccess, runSQLQuerySqlServer } = require('../db/access');
const {
  getCustomerAccessScope,
  loadVisibleCustomer,
  loadVisibleSupplierCustomer,
} = require('../db/customer-access');
const { productAvailabilitySource } = require('../db/product-availability');
const { calculateAvailableCredit } = require('../credit-limit');
const { isAdvanceOrImmediatePaymentTextId } = require('../payment-term-classification');
const { resolveProductGroup: resolvePurchasedArticleGroup } = require('../product-grouping');
const {
  getUserIdentityByShortCode,
} = require('../db/users');
const {
  getTempOrderPlanningEntry,
  loadTempOrderPlanning,
} = require('../db/temp-order-planning');
const {
  loadCustomerDeliveryAddresses,
} = require('../db/delivery-addresses');
const { loadDeliveryAddressCountryTypes, getDeliveryAddressCountryType } = require('../db/delivery-address-country-types');
const { createCustomerApiClient } = require('../bms-customer-api');
const { assertDeliveryAddressApi, normalizeDeliveryAddressRequest, executeDeliveryAddressCreation, throwDeliveryAddressProblem, resolveCreatedDeliveryAddress } = require('../delivery-address-api');
const deliveryAddressHistory = require('../db/delivery-address-operations');
const {
  isHiddenCustomerDetailEmployee,
  loadCustomerSalesRepresentatives,
} = require('../db/customer-sales-representatives');
const { setCustomerContactRanking } = require('../db/customer-contact-ranking');
const { resolveCustomerOrderRequirements } = require('../db/customer-order-requirements');
const customerCreationHistory = require('../db/customer-creation-history');
const { canViewAppCreatedCustomers, UUID: DELIVERY_ADDRESS_UUID } = require('../customer-creation-policy');
const {
  getConfiguredBaseFilePath,
  resolveLatestOrderPdf,
  resolveLatestPurchaseOrderPdf,
} = require('../order-pdf');
const { loadCustomerInvoiceTimeline } = require('../db/customer-invoices');

const { supplierArticleDisplay, isNtSupplierArticle } = require('../supplier-article-display');
const { loadSupplierInvoiceLinks } = require('../db/supplier-invoice-links');

const router = express.Router();
require('./contact-creation.routes').registerContactCreationRoutes(router, { requireVisibleCustomer:requireContactCompany, mapRepresentatives });
const PRODUCTS_VIEW_SQL = productAvailabilitySource('availability');
const PRODUCT_ID_SEPARATOR = '||';
const ACTIVE_CUSTOMERS_TTL_MS = 5 * 60 * 1000;
const RECENT_CUSTOMER_LIMIT = 25;
const activeCustomersCache = new Map();

function normalizeTotal(countResult) {
  if (!countResult) return null;
  const row = Array.isArray(countResult) ? countResult[0] : countResult;
  if (!row || typeof row !== 'object') return null;
  return row.total ?? row.TOTAL ?? row.Total ?? Object.values(row)[0] ?? null;
}

function normalizeDir(dir) {
  return String(dir || '').toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
}

function resolveSortField(sort, fallback = 'kd_Name1') {
  const map = {
    kd_KdNR: { key: 'kd_KdNR', sql: '[k].[kd_KdNR]' },
    kd_Name1: { key: 'kd_Name1', sql: '[k].[kd_Name1]' },
    kd_Name2: { key: 'kd_Name2', sql: '[k].[kd_Name2]' },
    kd_PLZ: { key: 'kd_PLZ', sql: '[k].[kd_PLZ]' },
    kd_Aussendienst: { key: 'kd_Aussendienst', sql: '[k].[kd_Aussendienst]' },
    kd_Region: { key: 'kd_Region', sql: '[k].[kd_Region]' },
    kd_Ort: { key: 'kd_Ort', sql: '[k].[kd_Ort]' },
    kd_LK: { key: 'kd_LK', sql: '[k].[kd_LK]' },
    kd_eMail: { key: 'kd_eMail', sql: '[k].[kd_eMail]' },
    kd_Telefon: { key: 'kd_Telefon', sql: '[k].[kd_Telefon]' },
    orderCountLast2Years: {
      key: 'orderCountLast2Years',
      sql: 'COALESCE([oc].[orderCountLast2Years], 0)',
    },
  };
  return map[String(sort || '').trim()] || map[fallback] || map.kd_Name1;
}

function buildCustomerOrderBy(sortField, dir) {
  const clauses = [`${sortField.sql} ${dir}`];
  if (sortField.key !== 'kd_Name1') clauses.push('[k].[kd_Name1] ASC');
  if (sortField.key !== 'kd_KdNR') clauses.push('[k].[kd_KdNR] ASC');
  return clauses.join(', ');
}

function resolveSearchField(searchField) {
  const key = String(searchField || '').trim().toLowerCase();
  if (key === 'plz') return 'plz';
  if (key === 'region') return 'region';
  if (key === 'sales') return 'sales';
  if (key === 'article') return 'article';
  return 'name';
}

function resolveInvoiceScope(scope) {
  const value = String(scope || '').trim().toLowerCase();
  if (value === '3m' || value === '6m' || value === 'year' || value === 'all') return value;
  return 'open';
}

function resolveOfferScope(scope) {
  const value = String(scope || '').trim().toLowerCase();
  if (value === '90d' || value === '3m') return '3m';
  if (value === '6m' || value === 'year') return value;
  return '3m';
}

function resolveActivityScope(scope) {
  const value = String(scope || '').trim().toLowerCase();
  if (value === '3m' || value === '6m' || value === 'year') return value;
  return '3m';
}

function resolveOrderScope(scope) {
  const value = String(scope || '').trim().toLowerCase();
  if (value === '3m' || value === '6m' || value === 'year' || value === 'all') return value;
  return 'open';
}

function resolveCalendarYear(value) {
  const parsed = Number.parseInt(String(value || ''), 10);
  if (Number.isInteger(parsed) && parsed >= 1900 && parsed <= 2100) return parsed;
  return new Date().getFullYear();
}

function buildDocumentDateFilter(column, scope, year) {
  if (scope === '3m') {
    return {
      sql: `AND ${column} >= DATEADD(MONTH, -3, CONVERT(date, GETDATE()))`,
      params: [],
      year: null,
    };
  }
  if (scope === '6m') {
    return {
      sql: `AND ${column} >= DATEADD(MONTH, -6, CONVERT(date, GETDATE()))`,
      params: [],
      year: null,
    };
  }
  if (scope === 'year') {
    const selectedYear = resolveCalendarYear(year);
    return {
      sql: `AND ${column} >= DATEFROMPARTS(?, 1, 1)
        AND ${column} < DATEFROMPARTS(?, 1, 1)`,
      params: [selectedYear, selectedYear + 1],
      year: selectedYear,
    };
  }
  return { sql: '', params: [], year: null };
}

function pickReminderStageValue(reminderTextId, reminderTextIdNew) {
  const current = Number(reminderTextId);
  const next = Number(reminderTextIdNew);
  const currentStage = Number.isFinite(current) && current > 0 ? current : 0;
  const nextStage = Number.isFinite(next) && next > 0 ? next : 0;
  return nextStage > currentStage ? nextStage : currentStage;
}

function buildWhereClause(q, searchField, options = {}) {
  const text = String(q || '').trim();
  const params = [];
  const customerAlias = toText(options.customerAlias);
  const col = (name) => customerAlias ? `[${customerAlias}].${name}` : name;
  const clauses = [`${col('[kd_geloescht]')} = 0`];

  // The supplier-only list is a tenant-wide supplier directory. Personal
  // customer assignment rules still apply to the normal customer list.
  const customerAccess = options.supplierOnly ? null : (options.customerAccess || null);
  if (customerAccess?.whereSql) {
    clauses.push(`(${customerAccess.whereSql})`);
    params.push(...(Array.isArray(customerAccess.params) ? customerAccess.params : []));
  }

  if (options.supplierOnly) {
    clauses.push(`(EXISTS (
      SELECT 1
      FROM [dbo].[tblKun_Lieferanten] [supplier_mapping]
      WHERE LTRIM(RTRIM(COALESCE([supplier_mapping].[kdLi_Lieferanten_Nr], ''))) = LTRIM(RTRIM(COALESCE(${col('[kd_KdNR]')}, '')))
    ) OR EXISTS (SELECT 1 FROM [dbo].[tblBestellung] [supplier_history]
      WHERE [supplier_history].[be_KdNr] = ${col('[kd_KdNR]')}))`);
  }

  if (options.reminderOnly) {
    clauses.push(`COALESCE([rc].[reminderInvoicesCount], 0) > 0`);
  }

  if (Array.isArray(options.appCreatedCustomerNumbers)) {
    clauses.push(`EXISTS (
      SELECT 1 FROM OPENJSON(?) [app_created]
      WHERE [app_created].[value] = CONVERT(NVARCHAR(100), ${col('[kd_KdNR]')})
    )`);
    params.push(JSON.stringify(options.appCreatedCustomerNumbers));
  }

  if (!text) {
    return {
      whereSql: `WHERE ${clauses.join(' AND ')}`,
      params,
    };
  }

  const like = `%${text}%`;
  const mode = resolveSearchField(searchField);
  if (mode === 'article') {
    const articleSql = options.supplierOnly
      ? `EXISTS (
          SELECT 1
          FROM [dbo].[tblBest_Position] [bp]
          INNER JOIN [dbo].[tblBestellung] [b]
            ON COALESCE([b].[be_Bestellindex], '') = COALESCE([bp].[beP_Bestellindex], '')
          WHERE COALESCE([b].[be_KdNr], '') = COALESCE(${col('[kd_KdNR]')}, '')
            AND COALESCE([bp].[beP_Artikel], '') <> ''
            AND [bp].[beP_Artikel] LIKE ?
            AND COALESCE([bp].[beP_Storno], 0) <> 1
        )`
      : `EXISTS (
          SELECT 1
          FROM [dbo].[tblRech_Position] [rp]
          INNER JOIN [dbo].[tblRechnung] [r]
            ON COALESCE([r].[re_RgNummer], '') = COALESCE([rp].[reP_Rgnummer], '')
          WHERE COALESCE([r].[re_KdNr], '') = COALESCE(${col('[kd_KdNR]')}, '')
            AND COALESCE([rp].[reP_Artikel], '') <> ''
            AND [rp].[reP_Artikel] LIKE ?
        )`;
    clauses.push(articleSql);
    return {
      whereSql: `WHERE ${clauses.join(' AND ')}`,
      params: [...params, like],
    };
  }
  const fields = mode === 'plz'
    ? [col('[kd_PLZ]')]
    : mode === 'region'
      ? [col('[kd_Region]')]
      : mode === 'sales'
        ? [col('[kd_Aussendienst]')]
        : [col('[kd_Kurz]'), col('[kd_Name1]'), col('[kd_Name2]')];
  const searchClauses = fields.map((f) => `${f} LIKE ?`);
  clauses.push(`(${searchClauses.join(' OR ')})`);
  return {
    whereSql: `WHERE ${clauses.join(' AND ')}`,
    params: [...params, ...fields.map(() => like)],
  };
}

async function requireVisibleCustomer(req, customerId, accessScope = null) {
  const id = toText(customerId);
  if (!id) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }

  const scope = accessScope || await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: req.method === 'GET' || req.method === 'HEAD' });
  const customer = await loadVisibleCustomer(req.database, id, scope);
  if (!customer) {
    throw createHttpError(404, `customers not found: ${id}`, { code: 'CUSTOMER_NOT_FOUND', id });
  }
  return customer;
}

async function requireVisibleCustomerOrSupplier(req, customerId, accessScope = null) {
  const id = toText(customerId);
  if (!id) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }

  const scope = accessScope || await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: req.method === 'GET' || req.method === 'HEAD' });
  const customer = await loadVisibleCustomer(req.database, id, scope);
  if (customer) return { customer, canManageSupplier: true };

  const supplierCustomer = await loadVisibleSupplierCustomer(req.database, id);
  if (supplierCustomer) return { customer: supplierCustomer, canManageSupplier: false };

  throw createHttpError(404, `customers not found: ${id}`, { code: 'CUSTOMER_NOT_FOUND', id });
}

// Existing customer contact permissions remain; supplier contacts additionally
// use the same pilot entitlement as the options/purchase-order workflow.
async function requireContactCompany(req,customerId){
  return require('../db/contact-company-access').requireContactCompany(req,customerId,requireVisibleCustomerOrSupplier);
}

function getReminderCountsCte() {
  return `
    WITH [reminder_counts] AS (
      SELECT
        COALESCE([re_KdNr], '') AS customerId,
        COUNT(*) AS reminderInvoicesCount
      FROM [dbo].[tblRechnung]
      WHERE [re_Bezahlt] = 0
        AND (
          COALESCE([re_MahnTextID], 0) > 0
          OR COALESCE([re_MahnTextIDneu], 0) > 0
        )
      GROUP BY COALESCE([re_KdNr], '')
    )
  `;
}

function getOrderCountsCte(supplierOnly = false) {
  return supplierOnly ? `
    , [order_counts] AS (
      SELECT
        [supplier_order].[be_KdNr] AS customerId,
        COUNT(*) AS orderCountLast2Years
      FROM [dbo].[tblBestellung] [supplier_order]
      WHERE [supplier_order].[be_Bestelldatum] >= DATEADD(YEAR, -2, CONVERT(date, GETDATE()))
        AND COALESCE([supplier_order].[be_KdNr], '') <> ''
      GROUP BY [supplier_order].[be_KdNr]
    )
  ` : `
    , [order_counts] AS (
      SELECT
        [customer_order].[au_KdNr] AS customerId,
        COUNT(*) AS orderCountLast2Years
      FROM [dbo].[tblAuftrag] [customer_order]
      WHERE [customer_order].[au_Auftragsdatum] >= DATEADD(YEAR, -2, CONVERT(date, GETDATE()))
        AND COALESCE([customer_order].[au_KdNr], '') <> ''
      GROUP BY [customer_order].[au_KdNr]
    )
  `;
}

async function loadActiveCustomerIds(database, supplierOnly = false) {
  const databaseName = toText(database?.databaseName || database?.name || database?.database);
  const cacheKey = `${databaseName}:${supplierOnly ? 'suppliers' : 'customers'}`;
  const cached = activeCustomersCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.promise;
  }

  const promise = runSQLQueryAccess(database, supplierOnly ? `
    SELECT DISTINCT [purchase].[be_KdNr] AS customerId
    FROM [dbo].[tblBestellung] [purchase]
    WHERE [purchase].[be_Bestelldatum] >= DATEADD(YEAR, -2, CONVERT(date, GETDATE()))
      AND COALESCE([purchase].[be_KdNr], '') <> ''
  ` : `
    SELECT [activity].[kdH_KdNR] AS customerId
    FROM [dbo].[tblKun_Historie] [activity]
    WHERE [activity].[kdH_Datum] >= DATEADD(YEAR, -2, CONVERT(date, GETDATE()))
      AND COALESCE([activity].[kdH_KdNR], '') <> ''
    UNION
    SELECT [invoice].[re_KdNr]
    FROM [dbo].[tblRechnung] [invoice]
    WHERE [invoice].[re_RgDatum] >= DATEADD(YEAR, -2, CONVERT(date, GETDATE()))
      AND COALESCE([invoice].[re_KdNr], '') <> ''
    UNION
    SELECT [customer_order].[au_KdNr]
    FROM [dbo].[tblAuftrag] [customer_order]
    WHERE [customer_order].[au_Auftragsdatum] >= DATEADD(YEAR, -2, CONVERT(date, GETDATE()))
      AND COALESCE([customer_order].[au_KdNr], '') <> ''
    UNION
    SELECT [offer].[an_KdNR]
    FROM [dbo].[tblAngebot] [offer]
    WHERE [offer].[an_Angebotsdatum] >= DATEADD(YEAR, -2, CONVERT(date, GETDATE()))
      AND COALESCE([offer].[an_KdNR], '') <> ''
  `).then((rows) => (Array.isArray(rows) ? rows : [])
    .map((row) => toText(row.customerId))
    .filter(Boolean));

  activeCustomersCache.set(cacheKey, {
    expiresAt: Date.now() + ACTIVE_CUSTOMERS_TTL_MS,
    promise,
  });

  try {
    return await promise;
  } catch (error) {
    activeCustomersCache.delete(cacheKey);
    throw error;
  }
}

function toText(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function parseRecentCustomerIds(value) {
  let parsed;
  try {
    parsed = JSON.parse(String(value || '[]'));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return Array.from(new Set(parsed.map(toText).filter(Boolean))).slice(0, RECENT_CUSTOMER_LIMIT);
}

function toDateOnly(value) {
  if (!value) return null;

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const pad = (part) => String(part).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }

  const text = toText(value);
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function getTodayDateOnly() {
  return toDateOnly(new Date());
}

async function loadCustomerCreditLimit(database, customerId) {
  const rows = await runSQLQueryAccess(database, `
    SELECT
      (
        SELECT TOP 1 [kdKL_Kredit_Limit]
        FROM [dbo].[tblKun_KreditLimit]
        WHERE [kdKL_KdNR] = ?
        ORDER BY [kdKL_Kredit_Datum] DESC, [kdKL_LfdNr] DESC
      ) AS amount,
      (
        SELECT TOP 1 [kdKL_Kredit_Datum_bis]
        FROM [dbo].[tblKun_KreditLimit]
        WHERE [kdKL_KdNR] = ?
        ORDER BY [kdKL_Kredit_Datum] DESC, [kdKL_LfdNr] DESC
      ) AS validUntil,
      COALESCE((
        SELECT SUM(COALESCE([re_Bruttosumme_EU], [re_Bruttosumme_DM], 0))
        FROM [dbo].[tblRechnung]
        WHERE COALESCE([re_KdNr], '') = ?
          AND [re_Bezahlt] <> 1
      ), 0) AS unpaidInvoicesAmount,
      COALESCE((
        SELECT SUM(COALESCE([au_Bruttosumme_EU], [au_Bruttosumme_DM], 0))
        FROM [dbo].[tblAuftrag]
        WHERE COALESCE([au_KdNr], '') = ?
          AND COALESCE([au_Abgeschlossen], 0) <> 1
      ), 0) AS openOrdersAmount
  `, [customerId, customerId, customerId, customerId]);

  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  const amount = row?.amount === null || row?.amount === undefined || toText(row?.amount) === ''
    ? null
    : Number(row.amount);
  const validUntil = toDateOnly(row?.validUntil);
  const credit = calculateAvailableCredit({
    amount,
    unpaidInvoicesAmount: row?.unpaidInvoicesAmount,
    openOrdersAmount: row?.openOrdersAmount,
  });
  if (credit.amount === null) {
    return { ...credit, validUntil, status: 'missing' };
  }

  const expired = Boolean(validUntil && validUntil < getTodayDateOnly());
  return {
    ...credit,
    validUntil,
    status: expired ? 'expired' : 'active',
  };
}

async function loadSupplierContext(database, customerId) {
  const rows = await runSQLQueryAccess(database, `
    SELECT [kdLi_Lieferanten_Nr] AS supplierNumber
    FROM [dbo].[tblKun_Lieferanten]
    WHERE LTRIM(RTRIM(COALESCE([kdLi_Lieferanten_Nr], ''))) = ?
    UNION SELECT TOP 1 [be_KdNr] AS supplierNumber FROM [dbo].[tblBestellung] WHERE [be_KdNr]=?
  `, [customerId,customerId]);
  const supplierNumbers = [];
  const seen = new Set();
  const addSupplierNumber = (value) => {
    const normalized = toText(value);
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) return;
    seen.add(key);
    supplierNumbers.push(normalized);
  };
  if (Array.isArray(rows) && rows.length) addSupplierNumber(customerId);
  for (const row of (Array.isArray(rows) ? rows : [])) {
    addSupplierNumber(row.supplierNumber);
  }
  return {
    isSupplier: Array.isArray(rows) && rows.length > 0,
    supplierNumbers,
    supplierMappingIncomplete: false,
  };
}

function buildParameterList(values) {
  return values.map(() => '?').join(', ');
}

function buildProductIdFromViewRow(row) {
  return [
    toText(row?.article),
    toText(row?.warehouse),
    toText(row?.beNumber),
    toText(row?.plastic),
    toText(row?.sub ?? row?.plasticSubCategory),
  ].join(PRODUCT_ID_SEPARATOR);
}

function parseMfiFromText(value) {
  const match = toText(value).match(/\bMFI\s*(?:ca\.?\s*)?([0-9]+(?:[.,][0-9]+)?)/i);
  if (!match) return null;
  const parsed = Number(match[1].replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

function mapRepresentatives(rows) {
  return (rows || [])
    .map((row) => {
      const firstName = toText(row.kdA_Vorname);
      const lastName = toText(row.kdA_Name);
      const salutation = toText(row.kdA_Anrede);
      const name = [salutation, firstName, lastName].filter(Boolean).join(' ').trim();
      const phone = toText(row.kdA_Telefon) || toText(row.kdA_PrivatTel) || toText(row.kdA_Handy);
      const email = toText(row.kdA_eMail);
      const position = toText(row.kdA_Position);
      const parsedId = Number(row.kdA_lfdNR);
      const parsedRanking = Number(row.kdA_Ranking);
      const id = Number.isInteger(parsedId) && parsedId > 0 ? parsedId : null;
      const ranking = Number.isInteger(parsedRanking) && parsedRanking >= 1 && parsedRanking <= 3
        ? parsedRanking
        : null;

      return { id, name, phone, email, position, salutation, ranking };
    })
    .filter((rep) => rep.name || rep.phone || rep.email);
}

async function loadCustomerRepresentatives(database, customerId) {
  const rows = await runSQLQueryAccess(database, `
    SELECT [kdA_lfdNR], [kdA_Vorname], [kdA_Name], [kdA_Anrede], [kdA_Position], [kdA_Telefon], [kdA_PrivatTel], [kdA_Handy], [kdA_eMail], [kdA_Ranking]
    FROM [dbo].[tblKun_Ansprech]
    WHERE [kdA_KdNR] = ?
    ORDER BY ISNULL([kdA_Ranking], 9), [kdA_Name] ASC, [kdA_Vorname] ASC
  `, [customerId]);
  return mapRepresentatives(rows);
}

function mapCustomerActivities(rows, customerId) {
  return (Array.isArray(rows) ? rows : [])
    .map((row, index) => ({
      id: `${customerId}-activity-${index + 1}`,
      text: toText(row?.text),
      noteDate: row?.noteDate || null,
    }))
    .filter((row) => row.text);
}

async function loadCustomerActivities(database, customerId, scope, year) {
  const resolvedScope = String(scope || '').trim().toLowerCase() === 'all'
    ? 'all'
    : resolveActivityScope(scope);
  const dateFilter = buildDocumentDateFilter('[kdH_Datum]', resolvedScope, year);
  const rows = await runSQLQueryAccess(database, `
    SELECT [kdH_Beschr] AS text, [kdH_Datum] AS noteDate
    FROM [dbo].[tblKun_Historie]
    WHERE [kdH_KdNR] = ?
      ${dateFilter.sql}
    ORDER BY [kdH_Datum] DESC
  `, [customerId, ...dateFilter.params]);

  return {
    data: mapCustomerActivities(rows, customerId),
    scope: resolvedScope,
    year: dateFilter.year,
  };
}

function resolveLang(req) {
  const raw = String(req?.header?.('x-lang') || '').trim().toLowerCase();
  return raw === 'en' ? 'en' : 'de';
}

async function loadPaymentTextMap(ids, lang) {
  const list = Array.isArray(ids)
    ? ids.map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)
    : [];
  if (!list.length) return new Map();
  const placeholders = list.map(() => '?').join(', ');
  const safeLang = String(lang || 'de').toLowerCase() === 'en' ? 'en' : 'de';
  const sql = `
    SELECT [zaS_ID] AS id, [zaS_Zahl_Text] AS text
    FROM [dbo].[tblZahltext_Sprachen]
    WHERE LOWER(COALESCE([zaS_SprachID], '')) = ?
      AND [zaS_ID] IN (${placeholders})
  `;
  const rows = await runSQLQuerySqlServer(config.sql.database, sql, [safeLang, ...list]);
  const map = new Map();
  for (const row of (Array.isArray(rows) ? rows : [])) {
    const id = Number(row.id);
    if (Number.isFinite(id) && id > 0) map.set(id, toText(row.text));
  }
  return map;
}

async function loadReminderStageTextMap(database, ids, lang) {
  const list = Array.isArray(ids)
    ? ids.map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)
    : [];
  if (!list.length) return new Map();

  const altList = [...new Set(list)];
  const altPlaceholders = altList.map(() => '?').join(', ');
  const safeLang = String(lang || 'de').toLowerCase() === 'en' ? 'en' : 'de';
  const textRows = await runSQLQueryAccess(database, `
    SELECT [ma_AlternativeNR] AS alternativeNo, [ma_TextMahnung_Ueberschrift] AS text
    FROM [dbo].[tblMahnung_Texte]
    WHERE LOWER(COALESCE([ma_SprachID], '')) = ?
      AND [ma_AlternativeNR] IN (${altPlaceholders})
  `, [safeLang, ...altList]);

  const alternativeToText = new Map();
  for (const row of (Array.isArray(textRows) ? textRows : [])) {
    const alternativeNo = Number(row.alternativeNo);
    if (Number.isFinite(alternativeNo) && alternativeNo > 0) {
      alternativeToText.set(alternativeNo, toText(row.text));
    }
  }

  const map = new Map();
  for (const alternativeNo of altList) {
    map.set(alternativeNo, {
      alternativeNo,
      text: alternativeToText.get(alternativeNo) || '',
    });
  }
  return map;
}

// LIST (all columns from dbo.tblKunden)
router.get('/customers', requireMandant, asyncHandler(async (req, res) => {
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: req.method === 'GET' || req.method === 'HEAD' });
  const reminderOnly = String(req.query.reminderOnly || '').trim() === '1';
  const includeInactive = String(req.query.includeInactive || '').trim() === '1';
  const supplierOnly = String(req.query.supplierOnly || '').trim() === '1';
  const appCreatedOnly = String(req.query.appCreated || '').trim() === '1';
  let appCreatedMetadata = [];
  if (appCreatedOnly) {
    if (!canViewAppCreatedCustomers(req.userIdentity, req.database)) {
      throw createHttpError(403, 'Die App-Kundenliste ist nicht freigegeben.', { code: 'CUSTOMER_ROLLBACK_FORBIDDEN' });
    }
    if (supplierOnly) throw createHttpError(400, 'Der App-Anlagenfilter ist nur in der Kundenansicht verfügbar.', { code: 'CUSTOMER_CREATION_FILTER_INVALID' });
    appCreatedMetadata = await customerCreationHistory.loadAppCreatedCustomers(req.database.shortName, req.userIdentity);
  }
  const { page, pageSize, q, sort, dir } = parseListParams(req.query, {
    page: 1,
    pageSize: 25,
    sort: 'kd_Name1',
    dir: 'ASC',
  });

  const safeSort = resolveSortField(sort, 'kd_Name1');
  const safeDir = normalizeDir(dir);
  const searchField = resolveSearchField(req.query.searchField);
  const hasRecentCustomerOrder = !q && req.query.recentCustomerIds !== undefined;
  const recentCustomerIdsJson = hasRecentCustomerOrder
    ? JSON.stringify(parseRecentCustomerIds(req.query.recentCustomerIds))
    : null;
  const recentCustomerJoinSql = hasRecentCustomerOrder
    ? `INNER JOIN OPENJSON(?) [recent_customer]
      ON [recent_customer].[value] = COALESCE([k].[kd_KdNR], '')`
    : '';
  const activeOnly = !reminderOnly && !includeInactive;
  const activeCustomerIds = activeOnly ? await loadActiveCustomerIds(req.database, supplierOnly) : [];
  const activeCustomerIdsJson = activeOnly ? JSON.stringify(activeCustomerIds) : null;
  const activeJoinSql = activeOnly
    ? `INNER JOIN OPENJSON(?) [active_customer] ON [active_customer].[value] = [k].[kd_KdNR]`
    : '';
  const { whereSql, params } = buildWhereClause(q, searchField, {
    customerAccess: accessScope.customerAccess,
    customerAlias: 'k',
    reminderOnly,
    supplierOnly,
    ...(appCreatedOnly ? { appCreatedCustomerNumbers: appCreatedMetadata.map((entry) => String(entry.customerNumber || '').trim()).filter(Boolean) } : {}),
  });
  const queryParams = [
    ...(hasRecentCustomerOrder ? [recentCustomerIdsJson] : []),
    ...(activeOnly ? [activeCustomerIdsJson] : []),
    ...params,
  ];
  const offset = (page - 1) * pageSize;
  const orderBySql = hasRecentCustomerOrder
    ? `TRY_CONVERT(INT, [recent_customer].[key]) ASC, [k].[kd_Name1] ASC, [k].[kd_KdNR] ASC`
    : buildCustomerOrderBy(safeSort, safeDir);

  const cteSql = `${getReminderCountsCte()}${getOrderCountsCte(supplierOnly)}`;
  const countSql = `
    ${cteSql}
    SELECT COUNT(*) AS total
    FROM [dbo].[tblKunden] [k]
    ${recentCustomerJoinSql}
    ${activeJoinSql}
    LEFT JOIN [reminder_counts] [rc]
      ON COALESCE([k].[kd_KdNR], '') = [rc].[customerId]
    ${whereSql}
  `;
  const totalResult = await runSQLQueryAccess(req.database, countSql, queryParams);
  const total = normalizeTotal(totalResult);

  const dataSql = `
    ${cteSql}
    SELECT
      [k].*,
      COALESCE([rc].[reminderInvoicesCount], 0) AS reminderInvoicesCount,
      COALESCE([oc].[orderCountLast2Years], 0) AS orderCountLast2Years
    FROM [dbo].[tblKunden] [k]
    ${recentCustomerJoinSql}
    ${activeJoinSql}
    LEFT JOIN [reminder_counts] [rc]
      ON COALESCE([k].[kd_KdNR], '') = [rc].[customerId]
    LEFT JOIN [order_counts] [oc]
      ON COALESCE([k].[kd_KdNR], '') = [oc].[customerId]
    ${whereSql}
    ORDER BY ${orderBySql}
    OFFSET ? ROWS FETCH NEXT ? ROWS ONLY
  `;
  const rows = await runSQLQueryAccess(req.database, dataSql, [...queryParams, offset, pageSize]);
  let responseRows = rows;
  if (appCreatedOnly) {
    const metadataByCustomerNumber = new Map();
    for (const entry of appCreatedMetadata) {
      const key = String(entry.customerNumber || '').trim();
      if (key && !metadataByCustomerNumber.has(key)) metadataByCustomerNumber.set(key, entry);
    }
    responseRows = (Array.isArray(rows) ? rows : []).map((row) => ({
      ...row,
      appCreation: metadataByCustomerNumber.get(String(row?.kd_KdNR || '').trim()) || null,
    }));
  }

  sendEnvelope(res, {
    status: 200,
    data: responseRows,
    meta: {
      mandant: req.mandant,
      databaseName: req.database?.databaseName || null,
      page,
      pageSize,
      count: Array.isArray(rows) ? rows.length : 0,
      total,
      q,
      searchField,
      reminderOnly,
      includeInactive,
      supplierOnly,
      appCreatedOnly,
      activityWindowYears: 2,
      sort: hasRecentCustomerOrder ? 'recent' : safeSort.key,
      dir: hasRecentCustomerOrder ? 'ASC' : safeDir,
    },
    error: null,
  });
}));

router.get('/customers/reminders-summary', requireMandant, asyncHandler(async (req, res) => {
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: req.method === 'GET' || req.method === 'HEAD' });
  const { whereSql, params } = buildWhereClause('', 'name', {
    customerAccess: accessScope.customerAccess,
    customerAlias: 'k',
    reminderOnly: true,
  });
  const sql = `
    ${getReminderCountsCte()}
    SELECT COUNT(*) AS total
    FROM [dbo].[tblKunden] [k]
    LEFT JOIN [reminder_counts] [rc]
      ON COALESCE([k].[kd_KdNR], '') = [rc].[customerId]
    ${whereSql}
  `;
  const rows = await runSQLQueryAccess(req.database, sql, params);
  const total = Number(normalizeTotal(rows) || 0);

  sendEnvelope(res, {
    status: 200,
    data: { count: total },
    meta: { mandant: req.mandant },
    error: null,
  });
}));

// A selected customer can be outside the current page or search.
router.get('/customers/:id/list-row', requireMandant, asyncHandler(async (req, res) => {
  const scope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: true });
  const { whereSql, params } = buildWhereClause('', 'name', {
    customerAlias: 'k', customerAccess: scope.customerAccess, supplierOnly: req.query.supplierOnly === '1',
  });
  const rows = await runSQLQueryAccess(req.database, `
    SELECT TOP 1 k.kd_KdNR, k.kd_Name1, k.kd_Name2, k.kd_Kurz, k.kd_Strasse,
      k.kd_PLZ, k.kd_Ort, k.kd_LK, k.kd_Aussendienst,
      (SELECT COUNT(*) FROM dbo.tblRechnung r WHERE r.re_KdNr=k.kd_KdNR AND r.re_Bezahlt=0
        AND (r.re_MahnTextID>0 OR r.re_MahnTextIDneu>0)) AS reminderInvoicesCount
    FROM dbo.tblKunden k
    ${whereSql} AND k.kd_KdNR=?
  `, [...params, toText(req.params.id)]);
  sendEnvelope(res, { data: rows[0] || null });
}));

// DETAIL (all columns from dbo.tblKunden)
router.get('/customers/:id', requireMandant, asyncHandler(async (req, res) => {
  const id = toText(req.params.id);
  const accessScope = await getCustomerAccessScope(req.userIdentity, req.database, { readOnly: req.method === 'GET' || req.method === 'HEAD' });
  const visibleCustomer = await requireVisibleCustomerOrSupplier(req, id, accessScope);
  const item = visibleCustomer.customer;
  const supplierContext = await loadSupplierContext(req.database, id);

  const creditLimit = await loadCustomerCreditLimit(req.database, id);

  const representatives = await loadCustomerRepresentatives(req.database, id);
  const salesRepresentatives = await loadCustomerSalesRepresentatives(
    req.database,
    id,
    item.kd_Aussendienst,
    req.userIdentity,
  );

  const reminderRows = await runSQLQueryAccess(req.database, `
    SELECT [re_MahnTextID] AS reminderTextId, [re_MahnTextIDneu] AS reminderTextIdNew
    FROM [dbo].[tblRechnung]
    WHERE COALESCE([re_KdNr], '') = ?
      AND [re_Bezahlt] = 0
  `, [id]);
  const reminderInvoicesCount = (Array.isArray(reminderRows) ? reminderRows : [])
    .filter((row) => pickReminderStageValue(row.reminderTextId, row.reminderTextIdNew) > 0)
    .length;

  const includeActivities = String(req.query.includeActivities || '').trim() !== '0';
  const activities = includeActivities
    ? (await loadCustomerActivities(req.database, id, 'all', req.query.year)).data
    : [];

  const detail = {
    ...item,
    ...supplierContext,
    canManageSupplier: Boolean(supplierContext.isSupplier && visibleCustomer.canManageSupplier),
    creditLimit,
    isPrepaymentCustomer: isAdvanceOrImmediatePaymentTextId(item.kd_Zahltext),
    representatives,
    salesRepresentatives,
    reminderInvoicesCount,
    activities,
    customerRequirements: await resolveCustomerOrderRequirements(req.database, item),
  };

  sendEnvelope(res, {
    status: 200,
    data: detail,
    meta: {
      mandant: req.mandant,
      databaseName: req.database?.databaseName || null,
      idField: 'kd_KdNR',
      id,
    },
    error: null,
  });
}));

router.put('/customers/:id/contacts/:contactId/ranking', requireMandant, asyncHandler(async (req, res) => {
  const customerId = toText(req.params.id);
  const contactId = Number(req.params.contactId);
  const rawRanking = req.body?.ranking;
  const ranking = rawRanking === null ? null : Number(rawRanking);

  if (!customerId) {
    throw createHttpError(400, 'Invalid customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  if (!Number.isInteger(contactId) || contactId <= 0) {
    throw createHttpError(400, 'Invalid contact id.', { code: 'INVALID_CONTACT_ID' });
  }
  if (rawRanking !== null && (!Number.isInteger(ranking) || ranking < 1 || ranking > 3)) {
    throw createHttpError(400, 'Ranking must be 1, 2, 3 or null.', { code: 'INVALID_CONTACT_RANKING' });
  }

  await requireVisibleCustomer(req, customerId);
  const result = await setCustomerContactRanking(req.database, customerId, contactId, ranking);
  if (result.message) {
    throw createHttpError(409, result.message, { code: 'CONTACT_RANKING_REJECTED' });
  }

  sendEnvelope(res, {
    status: 200,
    data: { customerId, contactId, ranking },
    meta: { mandant: req.mandant },
    error: null,
  });
}));

router.get('/customers/:id/representatives/:shortCode', requireMandant, asyncHandler(async (req, res) => {
  const id = toText(req.params.id);
  const shortCode = toText(req.params.shortCode);
  const { customer } = await requireVisibleCustomerOrSupplier(req, id);
  const normalizedCode = shortCode.toLowerCase();
  if (isHiddenCustomerDetailEmployee(shortCode)) {
    throw createHttpError(404, `Representative not assigned to customer: ${shortCode}`, {
      code: 'REPRESENTATIVE_NOT_ASSIGNED',
      id,
      shortCode,
    });
  }

  const salesRepresentatives = await loadCustomerSalesRepresentatives(
    req.database,
    id,
    customer.kd_Aussendienst,
    req.userIdentity,
  );
  const roles = [];
  const assignedSalesRepresentative = salesRepresentatives.find((representative) => (
    representative.shortCode.toLowerCase() === normalizedCode
  ));

  if (assignedSalesRepresentative) {
    roles.push('aussendienst');
  }
  if (toText(customer.kd_Innendienst).toLowerCase() === normalizedCode) {
    roles.push('innendienst');
  }
  if (!roles.length) {
    throw createHttpError(404, `Representative not assigned to customer: ${shortCode}`, {
      code: 'REPRESENTATIVE_NOT_ASSIGNED',
      id,
      shortCode,
    });
  }

  const identity = await getUserIdentityByShortCode(shortCode, req.database?.firmaId);
  if (!identity) {
    throw createHttpError(404, `Employee not found: ${shortCode}`, {
      code: 'EMPLOYEE_NOT_FOUND',
      shortCode,
    });
  }

  sendEnvelope(res, {
    status: 200,
    data: {
      shortCode: identity.shortCode || shortCode,
      roles,
      givenName: identity.givenName || null,
      surname: identity.surname || null,
      email: identity.email || null,
      phone: identity.phone || null,
      mandants: assignedSalesRepresentative?.mandants || [],
    },
    meta: { mandant: req.mandant, customerId: id, shortCode },
    error: null,
  });
}));

router.get('/employees/:shortCode', requireMandant, asyncHandler(async (req, res) => {
  const shortCode = toText(req.params.shortCode);
  const identity = await getUserIdentityByShortCode(shortCode, req.database?.firmaId);
  if (!identity) {
    throw createHttpError(404, `Employee not found: ${shortCode}`, {
      code: 'EMPLOYEE_NOT_FOUND',
      shortCode,
    });
  }

  sendEnvelope(res, {
    status: 200,
    data: {
      shortCode: identity.shortCode || shortCode,
      roles: [],
      givenName: identity.givenName || null,
      surname: identity.surname || null,
      email: identity.email || null,
      phone: identity.phone || null,
      mandants: [],
    },
    meta: { mandant: req.mandant, shortCode },
    error: null,
  });
}));

router.get('/customers/:id/order-contacts', requireMandant, asyncHandler(async (req, res) => {
  const customer = await requireVisibleCustomer(req, req.params.id);
  const contacts = await loadCustomerRepresentatives(req.database, customer.kd_KdNR);
  res.set('Cache-Control', 'private, no-store');
  sendEnvelope(res, {
    data: contacts.filter(contact => contact.id && contact.name).map(({ id, name, position, ranking, email }) => ({
      id, name, position, ranking, hasEmail: Boolean(email),
    })),
    meta: { mandant: req.mandant },
  });
}));

router.get('/customers/:id/activities', requireMandant, asyncHandler(async (req, res) => {
  const customerId = toText(req.params.id);
  if (!customerId) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  await requireVisibleCustomerOrSupplier(req, customerId);

  const result = await loadCustomerActivities(
    req.database,
    customerId,
    req.query.scope,
    req.query.year,
  );

  sendEnvelope(res, {
    status: 200,
    data: result.data,
    meta: {
      mandant: req.mandant,
      count: result.data.length,
      id: customerId,
      scope: result.scope,
      year: result.year,
    },
    error: null,
  });
}));

router.get('/delivery-address-country-types', requireMandant, asyncHandler(async (req, res) => {
  const data = await loadDeliveryAddressCountryTypes();

  sendEnvelope(res, {
    status: 200,
    data,
    meta: {
      mandant: req.mandant,
      count: data.length,
      idField: 'la_LandISO',
      displayField: 'la_ISOalpha2',
      databaseName: config.sql.database,
    },
    error: null,
  });
}));

router.get('/customers/:id/delivery-addresses', requireMandant, asyncHandler(async (req, res) => {
  const id = toText(req.params.id);
  if (!id) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  await requireVisibleCustomer(req, id);

  const data = (await loadCustomerDeliveryAddresses(req.database, id))
    .filter((x) => x.text);

  sendEnvelope(res, {
    status: 200,
    data,
    meta: {
      mandant: req.mandant,
      databaseName: req.database?.databaseName || null,
      idField: 'kdL_ID',
      id,
      count: data.length,
    },
    error: null,
  });
}));

async function deliveryAddressRequest(req, operationId) {
  const id = toText(req.params.id);
  if (!id) throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  const customer = await requireVisibleCustomer(req, id);
  const country = await getDeliveryAddressCountryType(req.body?.countryId);
  return { id, normalized: normalizeDeliveryAddressRequest(req.body, customer, id, req.database, req.userIdentity, country, operationId) };
}

router.get('/customers/:id/delivery-addresses/context', requireMandant, asyncHandler(async (req, res) => {
  const id = toText(req.params.id);
  await requireVisibleCustomer(req, id);
  const apiAvailable = Boolean(config.customerApi.enabled && config.customerApi.baseAddress && config.customerApi.apiKey);
  const pending = await deliveryAddressHistory.loadPending(req.userIdentity.userId, req.database.shortName, id);
  sendEnvelope(res, { data: { apiAvailable, writeEnabled: apiAvailable && config.customerApi.writeEnabled, mandant: req.database.shortName, userId: req.userIdentity.userId, pending } });
}));

router.post('/customers/:id/delivery-addresses/check', requireMandant, asyncHandler(async (req, res) => {
  assertDeliveryAddressApi(config.customerApi);
  const request = await deliveryAddressRequest(req);
  const response = await createCustomerApiClient().request('/' + encodeURIComponent(request.id) + '/lieferanschriften/pruefung', { method: 'POST', body: request.normalized.payload });
  if (response.status !== 200) throwDeliveryAddressProblem(response);
  sendEnvelope(res, { data: response.data });
}));

router.get('/customers/:id/delivery-addresses/operations/:operationId', requireMandant, asyncHandler(async (req, res) => {
  const id = toText(req.params.id);
  if (!DELIVERY_ADDRESS_UUID.test(req.params.operationId)) throw createHttpError(400, 'Ungültige Vorgangs-ID.', { code: 'DELIVERY_ADDRESS_KEY_INVALID' });
  await requireVisibleCustomer(req, id);
  const operation = await deliveryAddressHistory.load(req.params.operationId, req.userIdentity.userId, req.database.shortName, id);
  if (!operation) throw createHttpError(404, 'Vorgang nicht gefunden.', { code: 'DELIVERY_ADDRESS_OPERATION_NOT_FOUND' });
  const address = operation.state === 'created'
    ? await resolveCreatedDeliveryAddress(operation, req.database, id, req.params.operationId, loadCustomerDeliveryAddresses) : null;
  sendEnvelope(res, { data: { state: operation.state, address, problem: operation.state === 'failed' ? operation.response : null } });
}));

router.post('/customers/:id/delivery-addresses', requireMandant, asyncHandler(async (req, res) => {
  assertDeliveryAddressApi(config.customerApi, true);
  const operationId = req.header('Idempotency-Key');
  const request = await deliveryAddressRequest(req, operationId);
  const response = await executeDeliveryAddressCreation({
    operationId, customerId: request.id, database: req.database, identity: req.userIdentity,
    normalized: request.normalized, settings: config.customerApi,
  }, { client: createCustomerApiClient(), history: deliveryAddressHistory });
  if (response.state !== 'created') throwDeliveryAddressProblem(response, operationId);
  const data = await resolveCreatedDeliveryAddress(response, req.database, request.id, operationId, loadCustomerDeliveryAddresses);
  sendEnvelope(res, { status: 201, data, meta: {
    mandant: req.mandant, databaseName: req.database.databaseName, idField: 'kdL_ID', id: request.id,
    operationId, state: 'created', replay: Boolean(response.replay),
  } });
}));

router.get('/customers/:id/orders', requireMandant, asyncHandler(async (req, res) => {
  const customerId = toText(req.params.id);
  const lang = resolveLang(req);
  const scope = resolveOrderScope(req.query.scope);
  if (!customerId) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  await requireVisibleCustomer(req, customerId);

  const scopeFilterSql = scope === 'open'
    ? 'AND COALESCE([au_Abgeschlossen], 0) <> 1'
    : '';
  const dateFilter = buildDocumentDateFilter('[au_Auftragsdatum]', scope, req.query.year);

  const sql = `
    SELECT
      [au_Auftragsindex] AS orderIndex,
      [au_Auftragsnummer] AS orderNumber,
      [au_KontaktpersonAU] AS contact,
      [au_Zahltext] AS paymentTextId,
      [au_RGfaellig] AS dueDate,
      [au_Auftragsdatum] AS orderDate
    FROM [dbo].[tblAuftrag]
    WHERE COALESCE([au_KdNr], '') = ?
      ${scopeFilterSql}
      ${dateFilter.sql}
    ORDER BY [au_Auftragsdatum] DESC
  `;
  const rows = await runSQLQueryAccess(req.database, sql, [customerId, ...dateFilter.params]);
  const orders = Array.isArray(rows) ? rows : [];
  const indices = orders.map((x) => toText(x.orderIndex)).filter(Boolean);
  const paymentMap = await loadPaymentTextMap(orders.map((x) => x.paymentTextId), lang);

  let posMap = new Map();
  if (indices.length) {
    const placeholders = indices.map(() => '?').join(', ');
    const posSql = `
      SELECT
        [auP_Auftragsindex] AS orderIndex,
        [auP_Artikel] AS article,
        [auP_Anzahl] AS amount,
        [auP_Einheit] AS unit,
        [auP_Lieferdatum] AS deliveryDate,
        [auP_VK_EU] AS salePricePerTonneEu,
        [auP_VK_DM] AS salePricePerTonneDm
      FROM [dbo].[tblAuf_Position]
      WHERE [auP_Auftragsindex] IN (${placeholders})
      ORDER BY [auP_Auftragsindex] ASC
    `;
    const posRows = await runSQLQueryAccess(req.database, posSql, indices);
    posMap = new Map();
    for (const row of (Array.isArray(posRows) ? posRows : [])) {
      const key = toText(row.orderIndex);
      if (!key) continue;
      if (!posMap.has(key)) posMap.set(key, []);
      const salePricePerTonneEu = Number(row.salePricePerTonneEu);
      const salePricePerTonneDm = Number(row.salePricePerTonneDm);
      posMap.get(key).push({
        article: toText(row.article),
        amount: row.amount,
        unit: toText(row.unit),
        deliveryDate: row.deliveryDate || null,
        salePricePerTonne: Number.isFinite(salePricePerTonneEu)
          ? salePricePerTonneEu
          : (Number.isFinite(salePricePerTonneDm) ? salePricePerTonneDm : null),
      });
    }
  }

  const data = orders.map((row) => {
    const idx = toText(row.orderIndex);
    const orderNumber = toText(row.orderNumber) || idx;
    const paymentId = Number(row.paymentTextId);
    return {
      id: idx || null,
      orderNumber: orderNumber || null,
      contact: toText(row.contact),
      orderDate: row.orderDate || null,
      dueDate: row.dueDate || null,
      paymentTextId: Number.isFinite(paymentId) ? paymentId : null,
      paymentText: Number.isFinite(paymentId) ? (paymentMap.get(paymentId) || '') : '',
      positions: posMap.get(idx) || [],
    };
  });

  sendEnvelope(res, {
    status: 200,
    data,
    meta: {
      mandant: req.mandant,
      count: data.length,
      id: customerId,
      scope,
      year: dateFilter.year,
    },
    error: null,
  });
}));

// Supplier options are shared across all import mandants.
router.get('/customers/:id/options', requireMandant, require('../middlewares/pilot-feature.middleware').requirePilotFeature('options'), asyncHandler(async (req, res) => {
  const { customer } = await requireVisibleCustomerOrSupplier(req, req.params.id);
  const { offers, supplierIdentified } = await require('../options/supplier-offers').loadSupplierOffers(req.database, customer, req.userIdentity);
  sendEnvelope(res, { data: offers, meta: { mandant: req.mandant, sharedOptions: true, supplierIdentified } });
}));

router.get('/customers/:id/purchase-orders', requireMandant, asyncHandler(async (req, res) => {
  const customerId = toText(req.params.id);
  const lang = resolveLang(req);
  const scope = resolveOrderScope(req.query.scope);
  if (!customerId) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  await requireVisibleCustomerOrSupplier(req, customerId);
  const supplierContext = await loadSupplierContext(req.database, customerId);
  if (!supplierContext.supplierNumbers.length) {
    sendEnvelope(res, {
      status: 200,
      data: [],
      meta: {
        mandant: req.mandant,
        count: 0,
        id: customerId,
        scope,
        year: null,
        supplierMappingIncomplete: supplierContext.supplierMappingIncomplete,
      },
      error: null,
    });
    return;
  }

  const supplierPlaceholders = buildParameterList(supplierContext.supplierNumbers);
  const scopeFilterSql = scope === 'open'
    ? 'AND COALESCE([b].[be_Abgeschlossen], 0) <> 1'
    : '';
  const dateFilter = buildDocumentDateFilter('[b].[be_Bestelldatum]', scope, req.query.year);
  const rows = await runSQLQueryAccess(req.database, `
    SELECT
      [b].[be_Bestellindex] AS orderIndex,
      [b].[be_Bestellindex] AS orderNumber,
      [b].[be_KontaktpersonBE] AS contact,
      [b].[be_ZahlText] AS paymentTextId,
      [b].[be_Bestelldatum] AS orderDate,
      [b].[be_KdNr] AS supplierNumber
    FROM [dbo].[tblBestellung] [b]
    WHERE COALESCE([b].[be_KdNr], '') IN (${supplierPlaceholders})
      ${scopeFilterSql}
      ${dateFilter.sql}
    ORDER BY [b].[be_Bestelldatum] DESC, [b].[be_Bestellindex] DESC
  `, [...supplierContext.supplierNumbers, ...dateFilter.params]);
  const orders = Array.isArray(rows) ? rows : [];
  const indices = orders.map((row) => toText(row.orderIndex)).filter(Boolean);
  const paymentMap = await loadPaymentTextMap(orders.map((row) => row.paymentTextId), lang);
  const posMap = new Map();
  if (indices.length) {
    const positionPlaceholders = buildParameterList(indices);
    const positionRows = await runSQLQueryAccess(req.database, `
      SELECT
        [p].[beP_Bestellindex] AS orderIndex,
        [p].[beP_Artikel] AS article,
        [a].[agA_Artikelname] AS masterArticleName,[a].[agA_Artikelname_Lieferant] AS supplierArticleName,
        [p].[beP_Anzahl] AS amount,
        [p].[beP_Einheit] AS unit,
        [p].[beP_Lieferdatum] AS deliveryDate,
        [p].[beP_EK_EU] AS purchasePricePerTonneEu,
        [p].[beP_EK_DM] AS purchasePricePerTonneDm
      FROM [dbo].[tblBest_Position] [p]
      LEFT JOIN [dbo].[tblArt_Artikel] [a] ON [a].[agA_Artikelindex]=[p].[beP_Artikelindex]
      WHERE [p].[beP_Bestellindex] IN (${positionPlaceholders})
      ORDER BY [p].[beP_Bestellindex] ASC, [p].[beP_PosNr] ASC
    `, indices);
    for (const row of (Array.isArray(positionRows) ? positionRows : [])) {
      const key = toText(row.orderIndex);
      if (!key) continue;
      if (!posMap.has(key)) posMap.set(key, []);
      const eu = Number(row.purchasePricePerTonneEu);
      const dm = Number(row.purchasePricePerTonneDm);
      posMap.get(key).push({
        article: supplierArticleDisplay(row),
        masterArticleName: toText(row.masterArticleName),
        amount: row.amount,
        unit: toText(row.unit),
        deliveryDate: row.deliveryDate || null,
        purchasePricePerTonne: Number.isFinite(eu) ? eu : (Number.isFinite(dm) ? dm : null),
      });
    }
  }

  const data = orders.map((row) => {
    const index = toText(row.orderIndex);
    const paymentId = Number(row.paymentTextId);
    return {
      id: index || null,
      orderNumber: toText(row.orderNumber) || index || null,
      supplierNumber: toText(row.supplierNumber),
      contact: toText(row.contact),
      orderDate: row.orderDate || null,
      paymentTextId: Number.isFinite(paymentId) ? paymentId : null,
      paymentText: Number.isFinite(paymentId) ? (paymentMap.get(paymentId) || '') : '',
      positions: posMap.get(index) || [],
    };
  });

  sendEnvelope(res, {
    status: 200,
    data,
    meta: {
      mandant: req.mandant,
      count: data.length,
      id: customerId,
      scope,
      year: dateFilter.year,
      supplierNumbers: supplierContext.supplierNumbers,
    },
    error: null,
  });
}));

router.get('/customers/:id/orders/:orderIndex/pdf', requireMandant, asyncHandler(async (req, res, next) => {
  const customerId = toText(req.params.id);
  const orderIndex = toText(req.params.orderIndex);
  if (!customerId) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  if (!orderIndex) {
    throw createHttpError(400, 'Missing order id.', { code: 'INVALID_ORDER_ID' });
  }

  await requireVisibleCustomer(req, customerId);
  const rows = await runSQLQueryAccess(req.database, `
    SELECT TOP 1
      [au_Auftragsindex] AS orderIndex,
      [au_Auftragsnummer] AS orderNumber
    FROM [dbo].[tblAuftrag]
    WHERE COALESCE([au_KdNr], '') = ?
      AND COALESCE([au_Auftragsindex], '') = ?
  `, [customerId, orderIndex]);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!row) {
    throw createHttpError(404, `Order not found: ${orderIndex}`, {
      code: 'ORDER_NOT_FOUND',
      id: orderIndex,
    });
  }

  const orderNumber = toText(row.orderNumber) || toText(row.orderIndex) || orderIndex;
  if (!getConfiguredBaseFilePath()) {
    throw createHttpError(503, 'Order PDF storage is not configured.', {
      code: 'ORDER_PDF_STORAGE_NOT_CONFIGURED',
    });
  }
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

router.get('/customers/:id/purchase-orders/:orderIndex/pdf', requireMandant, asyncHandler(async (req, res, next) => {
  const customerId = toText(req.params.id);
  const orderIndex = toText(req.params.orderIndex);
  if (!customerId) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  if (!orderIndex) {
    throw createHttpError(400, 'Missing purchase order id.', { code: 'INVALID_PURCHASE_ORDER_ID' });
  }

  await requireVisibleCustomerOrSupplier(req, customerId);
  const supplierContext = await loadSupplierContext(req.database, customerId);
  if (!supplierContext.supplierNumbers.length) {
    throw createHttpError(404, `Supplier not found: ${customerId}`, {
      code: 'SUPPLIER_NOT_FOUND',
      id: customerId,
    });
  }
  const placeholders = buildParameterList(supplierContext.supplierNumbers);
  const rows = await runSQLQueryAccess(req.database, `
    SELECT TOP 1 [be_Bestellindex] AS orderIndex
    FROM [dbo].[tblBestellung]
    WHERE COALESCE([be_KdNr], '') IN (${placeholders})
      AND COALESCE([be_Bestellindex], '') = ?
  `, [...supplierContext.supplierNumbers, orderIndex]);
  if (!Array.isArray(rows) || !rows.length) {
    throw createHttpError(404, `Purchase order not found: ${orderIndex}`, {
      code: 'PURCHASE_ORDER_NOT_FOUND',
      id: orderIndex,
    });
  }

  if (!getConfiguredBaseFilePath()) {
    throw createHttpError(503, 'Purchase order PDF storage is not configured.', {
      code: 'PURCHASE_ORDER_PDF_STORAGE_NOT_CONFIGURED',
    });
  }
  const pdf = await resolveLatestPurchaseOrderPdf({
    companyName: req.database?.name,
    orderNumber: orderIndex,
  });
  if (!pdf) {
    throw createHttpError(404, `Purchase order PDF not found: ${orderIndex}`, {
      code: 'PURCHASE_ORDER_PDF_NOT_FOUND',
      orderNumber: orderIndex,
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

router.get('/customers/:id/offers', requireMandant, asyncHandler(async (req, res) => {
  const customerId = toText(req.params.id);
  const lang = resolveLang(req);
  const scope = resolveOfferScope(req.query.scope);
  if (!customerId) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  await requireVisibleCustomer(req, customerId);
  const dateFilter = buildDocumentDateFilter('[an_Angebotsdatum]', scope, req.query.year);

  const sql = `
    SELECT
      [an_Angebotsnummer] AS offerNo,
      [an_Kontaktperson] AS contact,
      [an_Zahltext] AS paymentTextId,
      [an_Angebotsdatum] AS offerDate
    FROM [dbo].[tblAngebot]
    WHERE COALESCE([an_KdNr], '') = ?
      ${dateFilter.sql}
    ORDER BY [an_Angebotsdatum] DESC
  `;
  const rows = await runSQLQueryAccess(req.database, sql, [customerId, ...dateFilter.params]);
  const offers = Array.isArray(rows) ? rows : [];
  const offerNos = offers.map((x) => toText(x.offerNo)).filter(Boolean);
  const paymentMap = await loadPaymentTextMap(offers.map((x) => x.paymentTextId), lang);

  let posMap = new Map();
  if (offerNos.length) {
    const placeholders = offerNos.map(() => '?').join(', ');
    const posSql = `
      SELECT
        [anP_AngebotsNr] AS offerNo,
        [anP_Artikel] AS article,
        [anP_Anzahl] AS amount,
        [anP_Einheit] AS unit,
        [anP_VK_EU] AS priceEu,
        [anP_VK_DM] AS priceDm
      FROM [dbo].[tblAng_Position]
      WHERE COALESCE([anP_AngebotsNr], '') IN (${placeholders})
      ORDER BY [anP_AngebotsNr] ASC
    `;
    const posRows = await runSQLQueryAccess(req.database, posSql, offerNos);
    posMap = new Map();
    for (const row of (Array.isArray(posRows) ? posRows : [])) {
      const key = toText(row.offerNo);
      if (!key) continue;
      if (!posMap.has(key)) posMap.set(key, []);
      const eu = Number(row.priceEu);
      const dm = Number(row.priceDm);
      posMap.get(key).push({
        article: toText(row.article),
        amount: row.amount,
        unit: toText(row.unit),
        offeredPrice: Number.isFinite(eu) ? eu : (Number.isFinite(dm) ? dm : null),
      });
    }
  }

  const data = offers.map((row) => {
    const offerNo = toText(row.offerNo);
    const paymentId = Number(row.paymentTextId);
    return {
      id: offerNo,
      contact: toText(row.contact),
      offerDate: row.offerDate || null,
      paymentTextId: Number.isFinite(paymentId) ? paymentId : null,
      paymentText: Number.isFinite(paymentId) ? (paymentMap.get(paymentId) || '') : '',
      positions: posMap.get(offerNo) || [],
    };
  });

  sendEnvelope(res, {
    status: 200,
    data,
    meta: {
      mandant: req.mandant,
      count: data.length,
      id: customerId,
      scope,
      year: dateFilter.year,
    },
    error: null,
  });
}));

router.get('/customers/:id/supplier-invoices', requireMandant, asyncHandler(async (req, res) => {
  const customerId = toText(req.params.id);
  const scope = resolveInvoiceScope(req.query.scope);
  if (!customerId) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  await requireVisibleCustomerOrSupplier(req, customerId);
  const supplierContext = await loadSupplierContext(req.database, customerId);
  if (!supplierContext.supplierNumbers.length) {
    sendEnvelope(res, {
      status: 200,
      data: [],
      meta: {
        mandant: req.mandant,
        count: 0,
        id: customerId,
        scope,
        year: null,
        supplierMappingIncomplete: supplierContext.supplierMappingIncomplete,
      },
      error: null,
    });
    return;
  }

  const supplierPlaceholders = buildParameterList(supplierContext.supplierNumbers);
  const scopeFilterSql = scope === 'open' ? 'AND [x].[be_Zahlung] IS NULL' : '';
  const dateFilter = buildDocumentDateFilter('[x].[be_Datum]', scope, req.query.year);
  const rows = await runSQLQueryAccess(req.database, `
    SELECT
      [x].[be_LfdNR] AS receiptId,
      [x].[be_EinAus] AS direction,
      [x].[be_InvoiceType] AS invoiceType,
      [x].[be_Firma_KdNR] AS supplierNumber,
      [x].[be_RgNR] AS invoiceNumber,
      [x].[be_Datum] AS invoiceDate,
      [x].[be_FälligBis] AS dueDate,
      [x].[be_Zahlung] AS paymentDate,
      [x].[be_Brutto_EU] AS grossEu,
      [x].[be_Brutto_DM] AS grossDm,
      [x].[be_RGBrutto_EU] AS rgGrossEu,
      [x].[be_RGBrutto_DM] AS rgGrossDm
    FROM [dbo].[tblBelege] [x]
    WHERE [x].[be_EinAus] = 2
      AND COALESCE([x].[be_Firma_KdNR], '') IN (${supplierPlaceholders})
      ${scopeFilterSql}
      ${dateFilter.sql}
    ORDER BY [x].[be_Datum] DESC, [x].[be_LfdNR] DESC
  `, [...supplierContext.supplierNumbers, ...dateFilter.params]);

  const links = rows.length ? await loadSupplierInvoiceLinks(req.database, supplierContext.supplierNumbers, {
    scopeSql: scopeFilterSql, dateSql: dateFilter.sql, dateParams: dateFilter.params,
  }) : new Map();

  const data = (Array.isArray(rows) ? rows : []).map((row, index) => {
    const rgGrossEu = Number(row.rgGrossEu);
    const grossEu = Number(row.grossEu);
    const rgGrossDm = Number(row.rgGrossDm);
    const grossDm = Number(row.grossDm);
    return {
      id: toText(row.receiptId) || `${toText(row.invoiceNumber) || 'supplier-invoice'}-${index + 1}`,
      invoiceNumber: toText(row.invoiceNumber),
      ...(links.get(toText(row.receiptId)) || { orderNumbers: [], positionNumbers: [], materials: [] }),
      invoiceDate: row.invoiceDate || null,
      dueDate: row.dueDate || null,
      paymentDate: row.paymentDate || null,
      isPaid: Boolean(row.paymentDate),
      invoiceType: Number.isFinite(Number(row.invoiceType)) ? Number(row.invoiceType) : null,
      supplierNumber: toText(row.supplierNumber),
      amount: Number.isFinite(rgGrossEu) && rgGrossEu !== 0
        ? rgGrossEu
        : (Number.isFinite(grossEu) && grossEu !== 0
          ? grossEu
          : (Number.isFinite(rgGrossDm) && rgGrossDm !== 0 ? rgGrossDm : (Number.isFinite(grossDm) ? grossDm : null))),
    };
  });

  sendEnvelope(res, {
    status: 200,
    data,
    meta: {
      mandant: req.mandant,
      count: data.length,
      id: customerId,
      scope,
      year: dateFilter.year,
      supplierNumbers: supplierContext.supplierNumbers,
    },
    error: null,
  });
}));

router.get('/customers/:id/invoices', requireMandant, asyncHandler(async (req, res) => {
  const customerId = toText(req.params.id);
  const lang = resolveLang(req);
  const scope = resolveInvoiceScope(req.query.scope);
  if (!customerId) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  await requireVisibleCustomer(req, customerId);

  const dateFilter = buildDocumentDateFilter('[re_rgDatum]', scope, req.query.year);
  const invoices = await loadCustomerInvoiceTimeline(req.database, customerId, { scope, dateFilter });
  const paymentMap = await loadPaymentTextMap(invoices.map((x) => x.paymentTextId), lang);
  const reminderMap = await loadReminderStageTextMap(
    req.database,
    invoices.flatMap((x) => [x.reminderTextId, x.reminderTextIdNew]),
    lang,
  );

  const data = invoices.map((row, idx) => {
    const paymentId = Number(row.paymentTextId);
    const reminderId = Number(row.reminderTextId);
    const reminderIdNew = Number(row.reminderTextIdNew);
    const reminderCurrent = Number.isFinite(reminderId) ? (reminderMap.get(reminderId) || null) : null;
    const reminderNew = Number.isFinite(reminderIdNew) ? (reminderMap.get(reminderIdNew) || null) : null;
    const reminderStageValue = pickReminderStageValue(reminderId, reminderIdNew);
    const reminderStage = reminderStageValue > 0 ? (reminderMap.get(reminderStageValue) || null) : null;
    const eu = Number(row.grossEu);
    const dm = Number(row.grossDm);
    const invoiceDate = row.invoiceDate || null;
    const invoiceNumber = toText(row.invoiceNumber);
    const isCreditNote = row.documentType === 'creditNote';
    return {
      id: `${isCreditNote ? 'credit' : 'invoice'}-${invoiceNumber || 'document'}-${invoiceDate || 'unknown'}-${idx + 1}`,
      documentType: row.documentType,
      isCreditNote,
      isAttachedCredit: Boolean(row.isAttachedCredit),
      relatedInvoiceNumber: row.relatedInvoiceNumber || null,
      invoiceAssignment: row.invoiceAssignment || null,
      creditKind: row.creditKind || null,
      isFullyCredited: Boolean(row.isFullyCredited),
      invoiceNumber,
      invoiceDate,
      dueDate: row.dueDate || null,
      isPaid: row.paymentStatus === 'paid',
      paymentStatus: row.paymentStatus,
      amount: Number.isFinite(eu) ? eu : (Number.isFinite(dm) ? dm : null),
      paymentTextId: Number.isFinite(paymentId) ? paymentId : null,
      paymentText: Number.isFinite(paymentId) ? (paymentMap.get(paymentId) || '') : '',
      reminderStage: reminderStage?.alternativeNo || null,
      reminderStageText: reminderStage?.text || '',
    };
  });

  sendEnvelope(res, {
    status: 200,
    data,
    meta: {
      mandant: req.mandant,
      count: data.length,
      id: customerId,
      scope,
      year: dateFilter.year,
    },
    error: null,
  });
}));

router.get('/customers/:id/procured-articles', requireMandant, asyncHandler(async (req, res) => {
  const customerId = toText(req.params.id);
  if (!customerId) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  await requireVisibleCustomerOrSupplier(req, customerId);
  const supplierContext = await loadSupplierContext(req.database, customerId);
  if (!supplierContext.supplierNumbers.length) {
    sendEnvelope(res, {
      status: 200,
      data: [],
      meta: {
        mandant: req.mandant,
        count: 0,
        groupCount: 0,
        id: customerId,
        supplierMappingIncomplete: supplierContext.supplierMappingIncomplete,
      },
      error: null,
    });
    return;
  }

  const supplierPlaceholders = buildParameterList(supplierContext.supplierNumbers);
  const rows = await runSQLQueryAccess(req.database, `
    SELECT
      [p].[beP_Artikelindex] AS articleIndex,
      [p].[beP_Artikel] AS article,
      [p].[beP_Anzahl] AS amount,
      [p].[beP_Einheit] AS unit,
      [p].[beP_EK_EU] AS purchasePricePerTonneEu,
      [p].[beP_EK_DM] AS purchasePricePerTonneDm,
      [p].[beP_Lieferdatum] AS deliveryDate,
      [b].[be_Bestelldatum] AS orderDate,
      [b].[be_Bestellindex] AS orderIndex,
      [b].[be_KdNr] AS sourceSupplierId
    FROM [dbo].[tblBest_Position] [p]
    INNER JOIN [dbo].[tblBestellung] [b]
      ON [b].[be_Bestellindex] = [p].[beP_Bestellindex]
    WHERE COALESCE([b].[be_KdNr], '') IN (${supplierPlaceholders})
      AND COALESCE([p].[beP_Artikel], '') <> ''
      AND COALESCE([p].[beP_Storno], 0) <> 1
    ORDER BY [b].[be_Bestelldatum] DESC, [b].[be_Bestellindex] DESC, [p].[beP_BEposID] DESC
  `, supplierContext.supplierNumbers);
  // Pick the newest historical spelling BEFORE grouping, so one article ID
  // cannot create separate groups through old article names.
  const newestNames = new Map();
  const purchasedRows = (Array.isArray(rows) ? rows : []).map((row) => {
    const id = toText(row.articleIndex).toLocaleLowerCase('de-DE');
    if (id && !newestNames.has(id)) newestNames.set(id, toText(row.article));
    return { ...row, article: newestNames.get(id) || toText(row.article) };
  });
  const articleIndexes = [...new Set(purchasedRows.map((row) => toText(row.articleIndex)).filter(Boolean))];
  const articleMetaMap = new Map();
  if (articleIndexes.length) {
    const placeholders = buildParameterList(articleIndexes);
    const metaRows = await runSQLQueryAccess(req.database, `
      SELECT
        [a].[agA_Artikelindex] AS articleIndex,
        [a].[agA_Artikelname] AS masterArticleName,
        [a].[agA_Artikelname_Lieferant] AS supplierArticleName,
        [a].[agA_Artikelgruppe] AS articleGroupId,
        [g].[ag_Gruppenname] AS articleGroupName,
        [a].[agA_MFI] AS mfi,
        [plastic].[art4_Bezeichnung] AS plastic,
        [plasticSub].[art5_Bezeichnung] AS plasticSubCategory
      FROM [dbo].[tblArt_Artikel] [a]
      LEFT JOIN [dbo].[tblArtikelgruppe] [g]
        ON [g].[ag_Gruppenindex] = [a].[agA_Artikelgruppe]
      LEFT JOIN [dbo].[tblArt4_Kunststoff] [plastic]
        ON [plastic].[art4_ID_Kunststoff] = [a].[agA_ID_Kunststoff]
      LEFT JOIN [dbo].[tblArt5_KunststoffUnter] [plasticSub]
        ON [plasticSub].[art5_ID_Kunststoff] = [a].[agA_ID_Kunststoff]
       AND [plasticSub].[art5_ID_KunststoffUnter] = [a].[agA_ID_KunststoffUnter]
      WHERE [a].[agA_Artikelindex] IN (${placeholders})
    `, articleIndexes);
    for (const row of (Array.isArray(metaRows) ? metaRows : [])) {
      const articleIndex = toText(row.articleIndex);
      if (articleIndex) articleMetaMap.set(articleIndex, row);
    }
  }

  const viewRows = await runSQLQueryAccess(req.database, `
    SELECT
      [availability].[beP_Artikelindex] AS articleIndex,
      [availability].[Artikel] AS article,
      [availability].[beP_MFI] AS mfi,
      [availability].[beP_MFIgemessen] AS mfiMeasured,
      [availability].[beP_MFI_Pruefmethode] AS mfiTestMethod,
      [availability].[Menge] AS amount,
      [availability].[Einheit] AS unit,
      [availability].[bePR_Anzahl] AS reserved,
      [availability].[EP] AS acquisitionPrice,
      [availability].[Lagerort] AS warehouse,
      [availability].[bePL_LagerID] AS warehouseId,
      [availability].[Bestell-Pos] AS beNumber,
      [availability].[Kunststoff] AS plastic,
      [availability].[Kunststoff_Untergruppe] AS plasticSubCategory,
      [availability].[beP_Additive] AS packaging,
      [availability].[beP_VLbemerkung] AS about,
      [availability].[beP_LagerBeiStrecke] AS warehouseSection,
      [availability].[txtLagerInfo] AS description,
      [article].[agA_Artikelname] AS masterArticleName,
      [article].[agA_Artikelgruppe] AS articleGroupId,
      [articleGroup].[ag_Gruppenname] AS articleGroupName
    FROM ${PRODUCTS_VIEW_SQL}
    INNER JOIN [dbo].[tblBest_Position] AS [supplierPosition]
      ON [supplierPosition].[beP_BEposID] = [availability].[Bestell-Pos]
    INNER JOIN [dbo].[tblBestellung] AS [supplierOrder]
      ON [supplierOrder].[be_Bestellindex] = [supplierPosition].[beP_Bestellindex]
    LEFT JOIN [dbo].[tblArt_Artikel] AS [article]
      ON [article].[agA_Artikelindex] = [availability].[beP_Artikelindex]
    LEFT JOIN [dbo].[tblArtikelgruppe] AS [articleGroup]
      ON [articleGroup].[ag_Gruppenindex] = [article].[agA_Artikelgruppe]
    WHERE [supplierOrder].[be_KdNr] IN (${supplierPlaceholders})
    ORDER BY [availability].[Artikel], [availability].[Bestell-Pos], [availability].[Lagerort]
  `, supplierContext.supplierNumbers);
  const currentViewRows = Array.isArray(viewRows) ? viewRows : [];
  const tempPlanning = await loadTempOrderPlanning({
    companyId: req.database?.firmaId,
    currentOwnerShortCode: req.userIdentity?.shortCode || '',
    keys: currentViewRows,
  });

  const groups = new Map();
  const groupByArticleKey = new Map();
  const groupByArticleIndex = new Map();
  const groupByArticle = new Map();
  for (const row of purchasedRows) {
    const article = toText(row.article);
    if (!article) continue;
    const articleIndex = toText(row.articleIndex);
    const meta = articleMetaMap.get(articleIndex) || {};
    if (isNtSupplierArticle({ ...meta, article, lastPurchaseArticle: article })) continue;
    const group = resolvePurchasedArticleGroup({
      article,
      articleIndex,
      masterArticleName: meta.masterArticleName,
      articleGroupId: meta.articleGroupId,
      articleGroupName: meta.articleGroupName,
      plastic: meta.plastic,
      plasticSubCategory: meta.plasticSubCategory,
    });
    if (!groups.has(group.key)) {
      groups.set(group.key, {
        ...group,
        articles: [],
        articleMap: new Map(),
        availablePositions: [],
        availablePositionMap: new Map(),
      });
    }
    const groupEntry = groups.get(group.key);
    const childKey = articleIndex ? `id:${articleIndex.toLocaleLowerCase('de-DE')}` : `name:${article.toLocaleLowerCase('de-DE').replace(/\s+/g, ' ')}`;
    const eu = Number(row.purchasePricePerTonneEu);
    const dm = Number(row.purchasePricePerTonneDm);
    const purchasePricePerTonne = Number.isFinite(eu) ? eu : (Number.isFinite(dm) ? dm : null);
    const amount = Number(row.amount);
    const orderDate = row.orderDate || null;
    const existing = groupEntry.articleMap.get(childKey);
    if (existing) {
      if (Number.isFinite(amount)) existing.amount = (Number(existing.amount) || 0) + amount;
      if (orderDate && (!existing.lastOrderDate || new Date(orderDate) > new Date(existing.lastOrderDate))) {
        existing.lastOrderDate = orderDate;
        existing.purchasePricePerTonne = purchasePricePerTonne;
        existing.orderIndex = toText(row.orderIndex);
        existing.sourceSupplierId = toText(row.sourceSupplierId);
      }
      groupByArticleKey.set(childKey, groupEntry);
      if (articleIndex && !groupByArticleIndex.has(articleIndex)) groupByArticleIndex.set(articleIndex, groupEntry);
      if (!groupByArticle.has(article)) groupByArticle.set(article, groupEntry);
      continue;
    }
    const textMfi = parseMfiFromText(article);
    const masterMfi = Number(meta.mfi);
    const mfi = textMfi !== null ? textMfi : (Number.isFinite(masterMfi) ? masterMfi : null);
    const child = {
      id: `${customerId}-procured-article-${group.key}-${groupEntry.articles.length + 1}`,
      article: supplierArticleDisplay({ ...meta, lastPurchaseArticle: article }),
      masterArticleName: toText(meta.masterArticleName),
      supplierArticleName: toText(meta.supplierArticleName),
      lastPurchaseArticle: article,
      articleIndex: articleIndex || null,
      mfi,
      amount: Number.isFinite(amount) ? amount : null,
      unit: toText(row.unit),
      lastOrderDate: orderDate,
      deliveryDate: row.deliveryDate || null,
      purchasePricePerTonne,
      orderIndex: toText(row.orderIndex),
      sourceSupplierId: toText(row.sourceSupplierId),
      availablePositions: [],
    };
    groupEntry.articleMap.set(childKey, child);
    groupEntry.articles.push(child);
    groupByArticleKey.set(childKey, groupEntry);
    if (articleIndex && !groupByArticleIndex.has(articleIndex)) groupByArticleIndex.set(articleIndex, groupEntry);
    if (!groupByArticle.has(article)) groupByArticle.set(article, groupEntry);
  }

  function addAvailablePositionToGroup(group, positionData) {
    const articleIndex = toText(positionData.articleIndex);
    const article = toText(positionData.article);
    const beNumber = toText(positionData.beNumber);
    const warehouseId = toText(positionData.warehouseId);
    if (!article || !beNumber || !warehouseId) return;

    const productId = buildProductIdFromViewRow({
      article,
      warehouse: positionData.warehouse,
      beNumber,
      plastic: positionData.plastic,
      sub: positionData.plasticSubCategory,
    });
    if (!productId || group.availablePositionMap.has(productId)) return;

    const planning = getTempOrderPlanningEntry(tempPlanning, beNumber, warehouseId);
    const availableAmount = Math.max(
      (Number(positionData.amount) || 0)
        - (Number(positionData.reserved) || 0)
        - (Number(planning.totalAmountKg) || 0),
      0,
    );
    const position = {
      id: productId,
      productId,
      article,
      articleIndex: articleIndex || null,
      beNumber,
      warehouseId,
      warehouse: toText(positionData.warehouse),
      amount: positionData.amount ?? null,
      reserved: positionData.reserved ?? null,
      availableAmount,
      tempPlannedAmount: planning.totalAmountKg,
      tempPlannedOtherAmount: planning.otherAmountKg,
      tempPlannedBy: planning.byOwner.map((owner) => ({
        shortCode: owner.shortCode,
        amountInKg: owner.amountInKg,
      })),
      unit: toText(positionData.unit),
      acquisitionPrice: positionData.acquisitionPrice ?? null,
      mfi: positionData.mfiMeasured !== null
        && positionData.mfiMeasured !== undefined
        && positionData.mfiMeasured !== ''
        ? positionData.mfiMeasured
        : positionData.mfi,
      mfiMeasured: positionData.mfiMeasured ?? null,
      mfiTestMethod: toText(positionData.mfiTestMethod),
      plastic: toText(positionData.plastic),
      plasticSubCategory: toText(positionData.plasticSubCategory),
      packaging: toText(positionData.packaging),
      about: toText(positionData.about),
      warehouseSection: toText(positionData.warehouseSection),
      description: toText(positionData.description),
    };
    group.availablePositionMap.set(productId, position);
    group.availablePositions.push(position);

    const childKey = articleIndex ? `id:${articleIndex.toLocaleLowerCase('de-DE')}` : `name:${article.toLocaleLowerCase('de-DE').replace(/\s+/g, ' ')}`;
    const child = group.articleMap.get(childKey)
      || (articleIndex
        ? group.articles.find((candidate) => candidate.articleIndex === articleIndex)
        : null)
      || group.articles.find((candidate) => candidate.article === article);
    if (child) child.availablePositions.push(position);
  }

  for (const viewRow of currentViewRows) {
    const articleIndex = toText(viewRow.articleIndex);
    const article = toText(viewRow.article);
    if (!articleIndex || !article) continue;
    const group = groupByArticleKey.get(`${articleIndex}\u0000${article}`)
      || groupByArticleIndex.get(articleIndex)
      || groupByArticle.get(article);
    if (!group) continue;
    addAvailablePositionToGroup(group, viewRow);
  }

  const data = Array.from(groups.values()).map(({ articleMap, availablePositionMap, ...group }) => ({
    ...group,
    articles: group.articles.sort((left, right) => {
      if (left.mfi === null && right.mfi !== null) return 1;
      if (left.mfi !== null && right.mfi === null) return -1;
      if (left.mfi !== null && right.mfi !== null && left.mfi !== right.mfi) return left.mfi - right.mfi;
      return left.article.localeCompare(right.article, 'de');
    }),
    availablePositions: group.availablePositions.sort((left, right) => {
      const articleCompare = left.article.localeCompare(right.article, 'de');
      if (articleCompare !== 0) return articleCompare;
      const warehouseCompare = left.warehouse.localeCompare(right.warehouse, 'de');
      if (warehouseCompare !== 0) return warehouseCompare;
      return left.beNumber.localeCompare(right.beNumber, 'de');
    }),
    availableCount: group.availablePositions.length,
  })).sort((left, right) => left.name.localeCompare(right.name, 'de'));

  sendEnvelope(res, {
    status: 200,
    data,
    meta: {
      mandant: req.mandant,
      count: data.reduce((total, group) => total + group.articles.length, 0),
      groupCount: data.length,
      id: customerId,
      supplierNumbers: supplierContext.supplierNumbers,
    },
    error: null,
  });
}));

router.get('/customers/:id/purchased-articles', requireMandant, asyncHandler(async (req, res) => {
  const customerId = toText(req.params.id);
  if (!customerId) {
    throw createHttpError(400, 'Missing customer id.', { code: 'INVALID_CUSTOMER_ID' });
  }
  await requireVisibleCustomer(req, customerId);

  const sql = `
    SELECT DISTINCT
      [p].[reP_Artikelindex] AS articleIndex,
      [p].[reP_Artikel] AS article
    FROM [dbo].[tblRech_Position] p
    INNER JOIN [dbo].[tblRechnung] r
      ON COALESCE([r].[re_RgNummer], '') = COALESCE([p].[reP_Rgnummer], '')
    WHERE COALESCE([r].[re_KdNr], '') = ?
      AND COALESCE([p].[reP_Artikel], '') <> ''
    ORDER BY [p].[reP_Artikel] ASC
  `;
  const rows = await runSQLQueryAccess(req.database, sql, [customerId]);
  const purchasedRows = Array.isArray(rows) ? rows : [];

  const articleIndexes = [...new Set(purchasedRows
    .map((row) => toText(row.articleIndex))
    .filter(Boolean))];
  const articleMetaMap = new Map();
  if (articleIndexes.length) {
    const placeholders = articleIndexes.map(() => '?').join(', ');
    const metaRows = await runSQLQueryAccess(req.database, `
      SELECT
        [a].[agA_Artikelindex] AS articleIndex,
        [a].[agA_Artikelname] AS masterArticleName,
        [a].[agA_Artikelgruppe] AS articleGroupId,
        [g].[ag_Gruppenname] AS articleGroupName,
        [a].[agA_MFI] AS mfi,
        [plastic].[art4_Bezeichnung] AS plastic,
        [plasticSub].[art5_Bezeichnung] AS plasticSubCategory
      FROM [dbo].[tblArt_Artikel] [a]
      LEFT JOIN [dbo].[tblArtikelgruppe] [g]
        ON [g].[ag_Gruppenindex] = [a].[agA_Artikelgruppe]
      LEFT JOIN [dbo].[tblArt4_Kunststoff] [plastic]
        ON [plastic].[art4_ID_Kunststoff] = [a].[agA_ID_Kunststoff]
      LEFT JOIN [dbo].[tblArt5_KunststoffUnter] [plasticSub]
        ON [plasticSub].[art5_ID_Kunststoff] = [a].[agA_ID_Kunststoff]
       AND [plasticSub].[art5_ID_KunststoffUnter] = [a].[agA_ID_KunststoffUnter]
      WHERE [a].[agA_Artikelindex] IN (${placeholders})
    `, articleIndexes);
    for (const row of (Array.isArray(metaRows) ? metaRows : [])) {
      const articleIndex = toText(row.articleIndex);
      if (articleIndex) articleMetaMap.set(articleIndex, row);
    }
  }

  const viewRows = [];
  const viewProductMap = new Map();
  const viewProductMapByArticle = new Map();
  if (purchasedRows.length) {
    const currentViewRows = await runSQLQueryAccess(req.database, `
      SELECT
        [availability].[beP_Artikelindex] AS articleIndex,
        [availability].[Artikel] AS article,
        [availability].[beP_MFI] AS mfi,
        [availability].[beP_MFIgemessen] AS mfiMeasured,
        [availability].[beP_MFI_Pruefmethode] AS mfiTestMethod,
        [availability].[Menge] AS amount,
        [availability].[Einheit] AS unit,
        [availability].[bePR_Anzahl] AS reserved,
        [availability].[EP] AS acquisitionPrice,
        [availability].[Lagerort] AS warehouse,
        [availability].[bePL_LagerID] AS warehouseId,
        [availability].[Bestell-Pos] AS beNumber,
        [availability].[Kunststoff] AS plastic,
        [availability].[Kunststoff_Untergruppe] AS plasticSubCategory,
        [availability].[beP_Additive] AS packaging,
        [availability].[beP_VLbemerkung] AS about,
        [availability].[beP_LagerBeiStrecke] AS warehouseSection,
        [availability].[txtLagerInfo] AS description,
        [article].[agA_Artikelname] AS masterArticleName,
        [article].[agA_Artikelgruppe] AS articleGroupId,
        [articleGroup].[ag_Gruppenname] AS articleGroupName
      FROM ${PRODUCTS_VIEW_SQL}
      LEFT JOIN [dbo].[tblArt_Artikel] AS [article]
        ON [article].[agA_Artikelindex] = [availability].[beP_Artikelindex]
      LEFT JOIN [dbo].[tblArtikelgruppe] AS [articleGroup]
        ON [articleGroup].[ag_Gruppenindex] = [article].[agA_Artikelgruppe]
      ORDER BY [availability].[Artikel], [availability].[Bestell-Pos], [availability].[Lagerort]
    `, []);
    viewRows.push(...(Array.isArray(currentViewRows) ? currentViewRows : []));

    for (const viewRow of viewRows) {
      const articleIndex = toText(viewRow.articleIndex);
      const article = toText(viewRow.article);
      if (!articleIndex || !article) continue;
      const mapKey = `${articleIndex}\u0000${article}`;
      if (!viewProductMap.has(mapKey)) {
        viewProductMap.set(mapKey, buildProductIdFromViewRow(viewRow));
      }
      if (!viewProductMapByArticle.has(article)) {
        viewProductMapByArticle.set(article, buildProductIdFromViewRow(viewRow));
      }
    }
  }

  const currentUserIdentity = req.userIdentity || null;
  const tempPlanning = await loadTempOrderPlanning({
    companyId: req.database?.firmaId,
    currentOwnerShortCode: currentUserIdentity?.shortCode || '',
    keys: viewRows,
  });

  const groups = new Map();

  function ensureGroup(group) {
    if (!groups.has(group.key)) {
      groups.set(group.key, {
        ...group,
        articles: [],
        articleMap: new Map(),
        availablePositions: [],
        availablePositionMap: new Map(),
      });
    }
    return groups.get(group.key);
  }

  function addArticleToGroup(group, articleData) {
    const articleIndex = toText(articleData.articleIndex);
    const article = toText(articleData.article);
    if (!article) return;
    const childKey = `${articleIndex}\u0000${article}`;
    const existing = group.articleMap.get(childKey);
    if (existing) {
      if (!existing.productId && articleData.productId) existing.productId = articleData.productId;
      if (existing.mfi === null && articleData.mfi !== null) existing.mfi = articleData.mfi;
      return;
    }

    const child = {
      id: `${customerId}-purchased-article-${group.key}-${group.articles.length + 1}`,
      article,
      articleIndex: articleIndex || null,
      mfi: articleData.mfi,
      productId: articleData.productId || null,
    };
    group.articleMap.set(childKey, child);
    group.articles.push(child);
  }

  function addAvailablePositionToGroup(group, positionData) {
    const articleIndex = toText(positionData.articleIndex);
    const article = toText(positionData.article);
    const beNumber = toText(positionData.beNumber);
    const warehouseId = toText(positionData.warehouseId);
    if (!article || !beNumber || !warehouseId) return;

    const productId = buildProductIdFromViewRow({
      article,
      warehouse: positionData.warehouse,
      beNumber,
      plastic: positionData.plastic,
      sub: positionData.plasticSubCategory,
    });
    if (!productId || group.availablePositionMap.has(productId)) return;

    const planning = getTempOrderPlanningEntry(
      tempPlanning,
      beNumber,
      warehouseId,
    );
    const availableAmount = Math.max(
      (Number(positionData.amount) || 0)
        - (Number(positionData.reserved) || 0)
        - (Number(planning.totalAmountKg) || 0),
      0,
    );

    const position = {
      id: productId,
      productId,
      article,
      articleIndex: articleIndex || null,
      beNumber,
      warehouseId,
      warehouse: toText(positionData.warehouse),
      amount: positionData.amount ?? null,
      reserved: positionData.reserved ?? null,
      availableAmount,
      tempPlannedAmount: planning.totalAmountKg,
      tempPlannedOtherAmount: planning.otherAmountKg,
      tempPlannedBy: planning.byOwner.map((owner) => ({
        shortCode: owner.shortCode,
        amountInKg: owner.amountInKg,
      })),
      unit: toText(positionData.unit),
      acquisitionPrice: positionData.acquisitionPrice ?? null,
      mfi: positionData.mfiMeasured !== null
        && positionData.mfiMeasured !== undefined
        && positionData.mfiMeasured !== ''
        ? positionData.mfiMeasured
        : positionData.mfi,
      mfiMeasured: positionData.mfiMeasured ?? null,
      mfiTestMethod: toText(positionData.mfiTestMethod),
      plastic: toText(positionData.plastic),
      plasticSubCategory: toText(positionData.plasticSubCategory),
      packaging: toText(positionData.packaging),
      about: toText(positionData.about),
      warehouseSection: toText(positionData.warehouseSection),
      description: toText(positionData.description),
    };
    group.availablePositionMap.set(productId, position);
    group.availablePositions.push(position);
  }

  for (const row of purchasedRows) {
    const article = toText(row.article);
    if (!article) continue;
    const articleIndex = toText(row.articleIndex);
    const meta = articleMetaMap.get(articleIndex) || {};
    const group = resolvePurchasedArticleGroup({
      article,
      articleIndex,
      masterArticleName: meta.masterArticleName,
      articleGroupId: meta.articleGroupId,
      articleGroupName: meta.articleGroupName,
      plastic: meta.plastic,
      plasticSubCategory: meta.plasticSubCategory,
    });
    const groupEntry = ensureGroup(group);

    const textMfi = parseMfiFromText(article);
    const masterMfi = meta.mfi === null || meta.mfi === undefined || meta.mfi === ''
      ? null
      : Number(meta.mfi);
    const mfi = textMfi !== null
      ? textMfi
      : (Number.isFinite(masterMfi) ? masterMfi : null);
    const mapKey = `${articleIndex}\u0000${article}`;
    addArticleToGroup(groupEntry, {
      article,
      mfi,
      articleIndex,
      productId: viewProductMap.get(mapKey) || viewProductMapByArticle.get(article) || null,
    });
  }

  for (const viewRow of viewRows) {
    const articleIndex = toText(viewRow.articleIndex);
    const article = toText(viewRow.article);
    if (!articleIndex || !article) continue;
    const meta = articleMetaMap.get(articleIndex) || {};
    const group = resolvePurchasedArticleGroup({
      article,
      articleIndex,
      masterArticleName: viewRow.masterArticleName || meta.masterArticleName,
      articleGroupId: viewRow.articleGroupId ?? meta.articleGroupId,
      articleGroupName: viewRow.articleGroupName || meta.articleGroupName,
      plastic: viewRow.plastic || meta.plastic,
      plasticSubCategory: viewRow.plasticSubCategory || meta.plasticSubCategory,
    });
    const groupEntry = groups.get(group.key);
    if (!groupEntry) continue;
    const textMfi = parseMfiFromText(article);
    const viewMfiValue = viewRow.mfiMeasured !== null && viewRow.mfiMeasured !== undefined && viewRow.mfiMeasured !== ''
      ? viewRow.mfiMeasured
      : viewRow.mfi;
    const viewMfi = viewMfiValue === null || viewMfiValue === undefined || viewMfiValue === ''
      ? null
      : Number(viewMfiValue);
    const mfi = textMfi !== null
      ? textMfi
      : (Number.isFinite(viewMfi) ? viewMfi : null);
    addAvailablePositionToGroup(groupEntry, {
      ...viewRow,
      mfi,
      articleIndex,
      article,
    });
  }

  const data = Array.from(groups.values())
    .map(({ articleMap, availablePositionMap, ...group }) => ({
      ...group,
      articles: group.articles.sort((left, right) => {
        if (left.mfi === null && right.mfi !== null) return 1;
        if (left.mfi !== null && right.mfi === null) return -1;
        if (left.mfi !== null && right.mfi !== null && left.mfi !== right.mfi) {
          return left.mfi - right.mfi;
        }
        return left.article.localeCompare(right.article, 'de');
      }),
      availablePositions: group.availablePositions.sort((left, right) => {
        const articleCompare = left.article.localeCompare(right.article, 'de');
        if (articleCompare !== 0) return articleCompare;
        const warehouseCompare = left.warehouse.localeCompare(right.warehouse, 'de');
        if (warehouseCompare !== 0) return warehouseCompare;
        return left.beNumber.localeCompare(right.beNumber, 'de');
      }),
      availableCount: group.availablePositions.length,
    }))
    .sort((left, right) => left.name.localeCompare(right.name, 'de'));

  sendEnvelope(res, {
    status: 200,
    data,
    meta: {
      mandant: req.mandant,
      count: data.reduce((total, group) => total + group.articles.length, 0),
      groupCount: data.length,
      id: customerId,
    },
    error: null,
  });
}));

module.exports = router;
