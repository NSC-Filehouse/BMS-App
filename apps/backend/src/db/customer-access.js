const config = require('../config');
const { runSQLQueryFx, runSQLQueryAccess } = require('./access');
const { getUserIdentityByEmail } = require('./users');
const { hasExecutiveAccess } = require('../executive-access');
const { hasDelegatedAkiReadAccess } = require('../aki-read-access');

const FILEHOUSE_TEST_MAIN_COMPANY_ID = 3;
const CUSTOMER_ACCESS_SCOPE_TTL_MS = 5 * 60 * 1000;
const customerAccessScopeCache = new Map();

// App-owned exception: these identities receive unrestricted access without
// changing any BMS/dbo user or mandant tables. Mark is currently exposed by
// the employee view as MAW; MWI remains supported only when it belongs to
// Mark Winkler, so another employee with MWI cannot receive this exception.
const APP_FULL_ACCESS_RULES = [
  { shortCodes: ['NSC'], names: ['NICOLE SCHRODER'] },
  { shortCodes: ['MWI', 'MAW'], names: ['MARK WINKLER'] },
  { shortCodes: ['SGÖ'], names: ['STEFAN GODE'] },
  { shortCodes: ['AKI'], names: ['ALEXANDER KIMAZ'] },
  { shortCodes: ['DME'], names: ['DIETMAR MEYER'] },
];

function toText(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function normalizeEmail(email) {
  return toText(email).toLowerCase();
}

function isFilehouseEmail(email) {
  const value = normalizeEmail(email);
  return value.endsWith('filehouse') || value.endsWith('@filehouse') || value.includes('@filehouse.');
}

function escapeIdentifier(value) {
  const text = toText(value);
  if (!text || /[^A-Za-z0-9_]/.test(text)) {
    throw new Error(`Invalid SQL identifier: ${value}`);
  }
  return `[${text}]`;
}

function normalizeUserGroup(value) {
  return toText(value).toUpperCase();
}

function normalizePersonName(value) {
  return toText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
}

function isAppFullAccessUser(identity) {
  if (hasExecutiveAccess(identity)) return true;
  const shortCode = normalizeUserGroup(identity?.shortCode);
  const fullName = normalizePersonName(identity?.fullName);
  return APP_FULL_ACCESS_RULES.some((rule) => (
    rule.shortCodes.includes(shortCode) && rule.names.includes(fullName)
  ));
}

function getCustomerField(field, alias = 'k') {
  const column = `[${field}]`;
  return alias ? `[${alias}].${column}` : column;
}

function getTrimmedCustomerField(field, alias = 'k') {
  return `LTRIM(RTRIM(COALESCE(${getCustomerField(field, alias)}, '')))`;
}

function resolveCustomerAccessMode(userGroup, hasShortCode = true) {
  const group = normalizeUserGroup(userGroup);
  if (group === 'AD01') return 'full_access';
  if (group === 'GR01') return 'all_assigned_innendienst';
  if (group === 'GR02') return hasShortCode ? 'own_innendienst' : 'no_customer_access';
  if (group === 'GR03') return hasShortCode ? 'own_innendienst_or_aussendienst' : 'no_customer_access';
  if (group === 'GR04') return 'all_assigned_aussendienst';
  if (group === 'GR05') return hasShortCode ? 'own_aussendienst' : 'no_customer_access';
  return hasShortCode ? 'legacy_own_aussendienst' : 'no_customer_access';
}

function buildCustomerScopeFilter(scope, alias = 'k') {
  if (scope?.isMainTenant || scope?.isFullAccess) {
    return {
      whereSql: '',
      params: [],
      mode: scope?.isMainTenant ? 'main_tenant_all' : 'full_access',
    };
  }

  const shortCode = toText(scope?.shortCode);
  const mode = resolveCustomerAccessMode(scope?.userGroup, Boolean(shortCode));
  if (mode === 'full_access') {
    return { whereSql: '', params: [], mode };
  }
  if (mode === 'no_customer_access') {
    return { whereSql: '1 = 0', params: [], mode };
  }

  const inside = getTrimmedCustomerField('kd_Innendienst', alias);
  const outside = getTrimmedCustomerField('kd_Aussendienst', alias);

  switch (mode) {
    case 'all_assigned_innendienst':
      return { whereSql: `${inside} <> ''`, params: [], mode };
    case 'own_innendienst':
      return { whereSql: `${inside} = ?`, params: [shortCode], mode };
    case 'own_innendienst_or_aussendienst':
      return { whereSql: `(${inside} = ? OR ${outside} = ?)`, params: [shortCode, shortCode], mode };
    case 'all_assigned_aussendienst':
      return { whereSql: `${outside} <> ''`, params: [], mode };
    case 'own_aussendienst':
    case 'legacy_own_aussendienst':
    default:
      return { whereSql: `${outside} = ?`, params: [shortCode], mode };
  }
}

async function loadTargetUserGroup(personNumber, companyId) {
  const viewName = escapeIdentifier(config.fxSql.views.mitarbeiterMandant);
  const rows = await runSQLQueryFx(config.fxSql.databases.mandantManager, `
    SELECT DISTINCT [mamd_UserGruppe] AS userGroup
    FROM [dbo].${viewName}
    WHERE [mamd_PersNR] = ?
      AND [mamd_FirmaID] = ?
  `, [personNumber, companyId]);

  const groups = [...new Set((Array.isArray(rows) ? rows : [])
    .map((row) => normalizeUserGroup(row.userGroup))
    .filter(Boolean))];

  return {
    userGroup: groups.length === 1 ? groups[0] : null,
    groups,
    ambiguous: groups.length > 1,
  };
}

function getScopeCacheKey(identity, activeCompanyId, mainCompanyId, personNumber) {
  const personKey = Number.isFinite(Number(personNumber)) ? `person:${personNumber}` : '';
  const userIdKey = toText(identity?.userId).toLowerCase();
  const emailKey = normalizeEmail(identity?.email);
  const identityKey = personKey || (userIdKey ? `user:${userIdKey}` : `email:${emailKey}`);
  return [identityKey, activeCompanyId, mainCompanyId].join('|');
}

function getCachedScope(key) {
  const item = customerAccessScopeCache.get(key);
  if (!item) return null;
  if (item.expiresAt <= Date.now()) {
    customerAccessScopeCache.delete(key);
    return null;
  }
  return item.value;
}

function setCachedScope(key, value) {
  customerAccessScopeCache.set(key, {
    expiresAt: Date.now() + CUSTOMER_ACCESS_SCOPE_TTL_MS,
    value,
  });
}

async function getCustomerAccessScope(identityOrEmail, database, { readOnly = false } = {}) {
  const userIdentity = identityOrEmail && typeof identityOrEmail === 'object'
    ? identityOrEmail
    : await getUserIdentityByEmail(identityOrEmail);
  const activeCompanyId = Number(database?.firmaId);
  const resolvedMainCompanyId = isFilehouseEmail(userIdentity?.email)
    ? FILEHOUSE_TEST_MAIN_COMPANY_ID
    : userIdentity?.mainCompanyId;
  const mainCompanyId = Number(resolvedMainCompanyId);
  const shortCode = toText(userIdentity?.shortCode);
  const personNumber = Number(userIdentity?.personNumber);
  const isMainTenant = Number.isFinite(activeCompanyId)
    && Number.isFinite(mainCompanyId)
    && activeCompanyId === mainCompanyId;
  const isAppFullAccess = isAppFullAccessUser(userIdentity) || (readOnly && hasDelegatedAkiReadAccess(userIdentity));

  if (isMainTenant || isAppFullAccess) {
    return {
      userIdentity,
      activeCompanyId,
      mainCompanyId,
      personNumber,
      shortCode,
      userGroup: isAppFullAccess ? 'BMS_APP_FULL_ACCESS' : null,
      groups: [],
      ambiguousGroup: false,
      isFullAccess: true,
      isMainTenant,
      customerAccess: buildCustomerScopeFilter({ isMainTenant, isFullAccess: true }),
    };
  }

  const cacheKey = getScopeCacheKey(userIdentity, activeCompanyId, mainCompanyId, personNumber);
  const cached = getCachedScope(cacheKey);
  if (cached) return cached;

  const groupResult = Number.isFinite(personNumber) && Number.isFinite(activeCompanyId)
    ? await loadTargetUserGroup(personNumber, activeCompanyId)
    : { userGroup: null, groups: [], ambiguous: false };
  const isFullAccess = groupResult.groups.includes('AD01');
  const scope = {
    userIdentity,
    activeCompanyId,
    mainCompanyId,
    personNumber,
    shortCode,
    userGroup: isFullAccess ? 'AD01' : groupResult.userGroup,
    groups: groupResult.groups,
    ambiguousGroup: groupResult.ambiguous,
    isFullAccess,
    isMainTenant: false,
  };
  scope.customerAccess = buildCustomerScopeFilter(scope);
  setCachedScope(cacheKey, scope);
  return scope;
}

async function loadVisibleCustomer(database, customerId, scope) {
  const id = toText(customerId);
  if (!id) return null;

  const filter = buildCustomerScopeFilter(scope, 'k');
  const scopeSql = filter.whereSql ? ` AND ${filter.whereSql}` : '';
  const rows = await runSQLQueryAccess(database, `
    SELECT TOP 1 [k].*
    FROM [dbo].[tblKunden] [k]
    WHERE [k].[kd_KdNR] = ? AND [k].[kd_geloescht] = 0${scopeSql}
  `, [id, ...filter.params]);
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function loadVisibleSupplierCustomer(database, customerId) {
  const id = toText(customerId);
  if (!id) return null;

  const rows = await runSQLQueryAccess(database, `
    SELECT TOP 1 [k].*
    FROM [dbo].[tblKunden] [k]
    WHERE LTRIM(RTRIM(COALESCE([k].[kd_KdNR], ''))) = ?
      AND [k].[kd_geloescht] = 0
      AND (EXISTS (
        SELECT 1
        FROM [dbo].[tblKun_Lieferanten] [supplier_mapping]
        WHERE LTRIM(RTRIM(COALESCE([supplier_mapping].[kdLi_Lieferanten_Nr], ''))) = LTRIM(RTRIM(COALESCE([k].[kd_KdNR], '')))
      ) OR EXISTS (SELECT 1 FROM dbo.tblBestellung b WHERE b.be_KdNr=k.kd_KdNR))
  `, [id]);
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

module.exports = {
  buildCustomerScopeFilter,
  getCustomerAccessScope,
  isAppFullAccessUser,
  loadVisibleCustomer,
  loadVisibleSupplierCustomer,
  normalizeUserGroup,
  resolveCustomerAccessMode,
};
