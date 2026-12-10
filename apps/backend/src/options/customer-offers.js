const config = require('../config');
const { runSQLQueryAccess, runSQLQuerySqlServer } = require('../db/access');
const { buildCustomerScopeFilter, getCustomerAccessScope } = require('../db/customer-access');
const { loadOwnMandantNames } = require('../db/own-sales-mandants');
const { createHttpError } = require('../utils');
const { articleByIndex, storedCandidate } = require('./matching-service');
const { exactNameCandidates, validateOptionArticle } = require('./purchase-source');
const { articleHash } = require('./matching-contract');
const { resolveArticleNameRule } = require('./article-name-rules');
const { checkMaterial } = require('./material-facts');
const { checkMfi } = require('./mfi-compatibility');
const { hasDelegatedAkiReadAccess } = require('../aki-read-access');
const { confirmedOfferOrders } = require('../offers/confirmed-orders');
const { H } = require('../offers/storage');
const { canViewAllOffers } = require('../offers/read-access');
const { pilotFeaturesForIdentity } = require('../pilot-features');

const text = value => String(value ?? '').trim();
const nameKey = value => text(value).normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]+/gu, '');
const hasRecordedOffer = customer => customer.offerId || customer.offerStatus || customer.sent || customer.queued || customer.failed;

function articlePurchaseExists(articleMatch) {
  return `EXISTS (
      SELECT 1 FROM dbo.tblRechnung r
      JOIN dbo.tblRech_Position p ON p.reP_RGnummer = r.re_RgNummer
      WHERE r.re_KdNr = k.kd_KdNR AND r.re_Auftragsstatus = N'Rechnung'
        AND COALESCE(r.re_Preisgutschrift, 0) = 0 AND ${articleMatch}
        AND p.reP_Anzahl > 0 AND COALESCE(p.reP_Preisgutschrift, 0) = 0
    )`;
}

function externalCustomerRows(rows, mandants) {
  const legalNames = new Set(mandants.map(row => nameKey(row.legalName)).filter(Boolean));
  const displayNames = new Set(mandants.map(row => nameKey(row.name)).filter(Boolean));
  return rows.flatMap(row => {
    const name = [text(row.name), text(row.name2)].filter(Boolean).join(' ');
    const fullNameKey = nameKey(name);
    if (legalNames.has(nameKey(row.name)) || legalNames.has(fullNameKey) || displayNames.has(fullNameKey)) return [];
    return [{ row, name, fullNameKey }];
  });
}

async function resolveOfferArticle(database, offer, position) {
  const local = Number(database.firmaId) === Number(offer.sourceMandantId);
  const assignedIndex = local ? text(position.articleIndex) : '';
  if (assignedIndex) {
    const article = await articleByIndex(database, assignedIndex);
    if (article && !checkMfi(position, article).blocked && !checkMaterial(position, article).blocked) return article;
  }
  const rule = await resolveArticleNameRule(database, offer.sourceMandantId, position, offer);
  if (rule) return rule.article;

  if (!local) {
    const names = [position.articleName, position.internalArticleName].map(text).filter(Boolean);
    if (!names.length) return null;
    const candidates = (await exactNameCandidates(database, position, names, { all: true }))
      .filter(candidate => !candidate.mfiCheck.blocked);
    return candidates.length === 1 ? candidates[0] : null;
  }

  if (assignedIndex || position.matchProcessingStatus !== 'ready') return null;
  const index = text(position.suggestedArticleIndex) || text(position.singleCandidateIndex);
  if (!index) return null;

  const article = await articleByIndex(database, index);
  if (!article || checkMfi(position, article).blocked || checkMaterial(position, article).blocked) return null;

  const candidate = await storedCandidate(database, position, index);
  // The last reader snapshot may still reference a name rule that was removed.
  if (candidate?.reason === 'Artikelname manuell bestätigt') return null;
  if (!candidate || candidate.conflicts?.length || (candidate.articleHash && candidate.articleHash !== articleHash(article))) return null;
  return article;
}

async function loadArticleCustomers(database, userIdentity, articleIndex, group, customerIds, includeCompanyIdentity = false, readOnly = false) {
  const withIdentity = group || includeCompanyIdentity;
  const scope = group ? { isFullAccess: true, userGroup: 'BMS_APP_FULL_ACCESS' } : await getCustomerAccessScope(userIdentity, database, { readOnly });
  const { whereSql, params } = buildCustomerScopeFilter(scope, 'k');
  const canFilterSales = ['BMS_APP_FULL_ACCESS', 'AD01', 'GR04'].includes(scope.userGroup);
  const salesCode = text(scope.shortCode).toUpperCase();
  const salesFilter = { enabled: canFilterSales, defaultCode: salesCode };
  if (!canFilterSales && !salesCode) return { customers: [], salesFilter };
  const [rows, mandants] = await Promise.all([runSQLQueryAccess(database, `
    SELECT k.kd_KdNR AS id, k.kd_Name1 AS name, k.kd_Name2 AS name2, k.kd_Aussendienst AS salesCode
      ${withIdentity ? ', k.kd_UST_Ident_Nr AS vat' : ''}
    FROM dbo.tblKunden k
    WHERE k.kd_geloescht = 0 AND COALESCE(k.kd_InterCompany, 0) = 0 AND ${customerIds ? `EXISTS (
      SELECT 1 FROM OPENJSON(?) j WHERE j.[value]=k.kd_KdNR
    )` : articlePurchaseExists(group?.articleName ? `p.reP_Artikelindex IN (
          SELECT a.agA_Artikelindex FROM dbo.tblArt_Artikel a WHERE LTRIM(RTRIM(a.agA_Artikelname)) = ?
        )` : 'p.reP_Artikelindex = ?')}
    ${whereSql ? `AND (${whereSql})` : ''}
    ${canFilterSales ? '' : "AND UPPER(LTRIM(RTRIM(k.kd_Aussendienst))) = ?"}
    ORDER BY k.kd_Name1, k.kd_Name2, k.kd_KdNR
  `, [customerIds ? JSON.stringify(customerIds) : group?.articleName || articleIndex, ...params, ...(canFilterSales ? [] : [salesCode])]), group?.mandants || loadOwnMandantNames()]);
  const customers = externalCustomerRows(rows, mandants).map(({ row, name, fullNameKey }) => {
    const id = text(row.id);
    const vat = withIdentity ? nameKey(row.vat) : '';
    return { id, name: name || id, salesCode: text(row.salesCode).toUpperCase(),
      ...(withIdentity && { vat: /^[A-Z]{2}(?=[A-Z0-9]*\d)[A-Z0-9]{6,15}$/.test(vat) ? vat : '',
        companyName: fullNameKey, companyName1: nameKey(row.name) }) };
  });
  return { customers, salesFilter };
}

async function loadNewArticleCustomers(database, userIdentity, articleIndex, { newCustomerSearch, newCustomerIds }) {
  const query = typeof newCustomerSearch === 'string' ? newCustomerSearch.trim() : '';
  if (!articleIndex || (!newCustomerIds && (query.length < 2 || query.length > 160))) return [];
  const scope = await getCustomerAccessScope(userIdentity, database);
  const { whereSql, params } = buildCustomerScopeFilter(scope, 'k');
  const like = `%${query.replace(/[~%_\[]/g, '~$&')}%`;
  const [rows, mandants] = await Promise.all([runSQLQueryAccess(database, `
    SELECT ${newCustomerIds ? '' : 'TOP (30)'} k.kd_KdNR AS id, k.kd_Name1 AS name, k.kd_Name2 AS name2,
      k.kd_PLZ AS postalCode, k.kd_Ort AS city,
      CAST(CASE WHEN ${articlePurchaseExists('p.reP_Artikelindex = ?')} THEN 1 ELSE 0 END AS bit) AS hasPurchasedArticle
    FROM dbo.tblKunden k
    WHERE k.kd_geloescht = 0 AND COALESCE(k.kd_InterCompany, 0) = 0
      ${whereSql ? `AND (${whereSql})` : ''}
      AND ${newCustomerIds ? `EXISTS (
        SELECT 1 FROM OPENJSON(?) j WHERE j.[value]=k.kd_KdNR
      )` : `(k.kd_Kurz LIKE ? ESCAPE N'~'
        OR CONCAT(LTRIM(RTRIM(k.kd_Name1)), N' ', LTRIM(RTRIM(k.kd_Name2))) LIKE ? ESCAPE N'~')`}
    ORDER BY k.kd_Name1, k.kd_Name2, k.kd_KdNR
  `, [articleIndex, ...params, ...(newCustomerIds ? [JSON.stringify(newCustomerIds)] : [like, like])]), loadOwnMandantNames()]);
  return externalCustomerRows(rows, mandants).map(({ row, name }) => ({
    id: text(row.id), name: name || text(row.id),
    location: [text(row.postalCode), text(row.city)].filter(Boolean).join(' '),
    hasPurchasedArticle: Boolean(row.hasPurchasedArticle),
  }));
}

async function loadOfferCustomerStatuses(companyId, positionId) {
  if (positionId == null) return new Map();
  // The UI can be deployed ahead of the separately installed schema.
  const stock = typeof positionId === 'string';
  const schemaCheck = stock ? "COL_LENGTH(N'BMSApp.OptionOfferMailOutbox', N'StockPositionKey')" : "OBJECT_ID(N'BMSApp.OptionOfferMailOutbox', N'U')";
  const source = stock ? 'm.OptionPositionId IS NULL AND m.StockPositionKey=@source' : 'm.OptionPositionId=@source';
  const rows = await runSQLQuerySqlServer(config.sql.database, `
    IF ${schemaCheck} IS NOT NULL
    BEGIN
      DECLARE @withOffer bit = CASE WHEN COL_LENGTH(N'BMSApp.OptionOfferMailOutbox', N'TempOfferId') IS NOT NULL
        AND COL_LENGTH(N'${H}', N'tag_status') IS NOT NULL THEN 1 ELSE 0 END;
      DECLARE @sql nvarchar(max) = N'SELECT m.CustomerNumber, m.Status'
        + CASE WHEN @withOffer=1 THEN N', h.tag_status AS OfferStatus, h.tag_id AS OfferId, h.tag_created_by AS OfferOwner, (SELECT r.Kind FROM BMSApp.OfferCustomerReply r WHERE r.Id=h.tag_customer_reply_id AND r.TempOfferId=h.tag_id) AS CustomerReply' ELSE N'' END
        + N' FROM BMSApp.OptionOfferMailOutbox m'
        + CASE WHEN @withOffer=1 THEN N' LEFT JOIN ${H} h ON h.tag_id=m.TempOfferId AND h.tag_company_id=m.CompanyId' ELSE N'' END
        + N' WHERE m.CompanyId=@company AND ${source}';
      EXEC sys.sp_executesql @sql, N'@company INT, @source ${stock ? 'NVARCHAR(64)' : 'INT'}', @company=?, @source=?;
    END
  `, [companyId, positionId]);
  return new Map(rows.map(row => [text(row.CustomerNumber).toUpperCase(), row]));
}

async function loadOptionOfferCustomers(database, userIdentity, offer, position, selectedArticleIndex, options) {
  if (selectedArticleIndex !== undefined && (typeof selectedArticleIndex !== 'string' || !selectedArticleIndex.trim())) {
    throw createHttpError(400, 'Ungültiger Artikelindex.', { code: 'OPTION_ARTICLE_INVALID' });
  }
  const matchedArticle = await resolveOfferArticle(database, offer, position);
  if (selectedArticleIndex === undefined) {
    return loadCustomerOfferAudience(database, userIdentity, matchedArticle, position.id, options);
  }

  const articleIndex = selectedArticleIndex.trim();
  const article = matchedArticle && text(matchedArticle.articleIndex) === articleIndex
    ? matchedArticle
    : await validateOptionArticle(database, position, { articleIndex });
  const audience = await loadCustomerOfferAudience(database, userIdentity, article, position.id, options);
  return { ...audience, matched: Boolean(matchedArticle && text(matchedArticle.articleIndex) === audience.article?.index) };
}

async function loadGroupBuyers(database, userIdentity, article, localCustomers, recorded) {
  const mandants = await loadOwnMandantNames();
  const localId = Number(database.firmaId);
  const allowed = new Map(localCustomers.map(customer => [customer.id.toUpperCase(), customer]));
  const localMandant = mandants.find(row => Number(row.firmaId) === localId);
  const sources = [localMandant ?? database, ...mandants.filter(row => Number(row.firmaId) !== localId && text(row.shortName))];
  const batches = await Promise.all(sources.map(async mandant => {
    const local = Number(mandant.firmaId) === localId;
    const shortName = text(mandant.shortName || database.shortName || mandant.firmaId).toUpperCase();
    if (!local && !article.name) return [];
    const target = local ? database : { firmaId: Number(mandant.firmaId), databaseName: config.catalogs.tenant(shortName) };
    const { customers } = await loadArticleCustomers(target, userIdentity, article.index,
      { mandants, articleName: local ? '' : article.name });
    const entries = local ? [...customers, ...recorded] : customers;
    return entries.map(({ vat, companyName, companyName1, ...customer }) => {
      const key = customer.id.toUpperCase();
      const localCustomer = local ? allowed.get(key) : null;
      return { vat, companyName,
        accountKey: companyName1 ? JSON.stringify([key, companyName1]) : '',
        customer: { ...customer, ...localCustomer,
          id: local ? customer.id : `${shortName}:${customer.id}`,
          readOnly: !localCustomer || localCustomer.readOnly === true },
        assignment: { salesCode: customer.salesCode, mandant: shortName },
      };
    });
  }));
  const groups = [];
  const byVat = new Map(), byName = new Map(), byAccount = new Map();
  for (const { vat, companyName, accountKey, customer, assignment } of batches.flat()) {
    const names = companyName ? byName.get(companyName) || [] : [];
    const accounts = accountKey ? byAccount.get(accountKey) || [] : [];
    const compatible = groups => groups.length === 1 && (!vat || !groups[0].vat || vat === groups[0].vat) && groups[0];
    let group = (vat && byVat.get(vat)) || compatible(accounts) || compatible(names);
    if (!group) {
      group = { vat, customer, assignments: new Map() };
      groups.push(group);
    } else if (!hasRecordedOffer(group.customer) && (hasRecordedOffer(customer) || group.customer.readOnly && !customer.readOnly)) {
      group.customer = customer;
    }
    if (vat) { group.vat = vat; byVat.set(vat, group); }
    if (companyName && !names.includes(group)) byName.set(companyName, [...names, group]);
    if (accountKey && !accounts.includes(group)) byAccount.set(accountKey, [...accounts, group]);
    group.assignments.set(JSON.stringify(assignment), assignment);
  }
  const combined = groups.map(({ customer, assignments }) => ({ ...customer, assignments: [...assignments.values()] }));
  const displayed = new Set(combined.map(customer => customer.id.toUpperCase()));
  // A company can have more than one local account with its own offer.
  for (const { vat, companyName, companyName1, ...customer } of [...localCustomers.filter(hasRecordedOffer), ...recorded]) {
    if (displayed.has(customer.id.toUpperCase())) continue;
    displayed.add(customer.id.toUpperCase());
    combined.push(customer);
  }
  return combined.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

async function loadCustomerOfferAudience(database, userIdentity, article, sourceId, options = {}) {
  const { group = false, readOnly = group, newCustomerSearch, newCustomerIds } = options;
  const newCustomers = newCustomerSearch !== undefined || newCustomerIds !== undefined;
  const articleIndex = text(article?.articleIndex);
  const delegated = readOnly && hasDelegatedAkiReadAccess(userIdentity);
  const matchedArticle = articleIndex ? { index: articleIndex, name: text(article.articleName) } : null;
  const [{ customers, salesFilter }, statuses] = await Promise.all([
    newCustomers ? loadNewArticleCustomers(database, userIdentity, articleIndex, options).then(customers => ({ customers }))
      : articleIndex ? loadArticleCustomers(database, userIdentity, articleIndex, null, null, false, readOnly) : { customers: [] },
    loadOfferCustomerStatuses(Number(database.firmaId), sourceId),
  ]);
  const offersEnabled = pilotFeaturesForIdentity(userIdentity, { mandant: database }).offers;
  const viewAll = offersEnabled && canViewAllOffers({ userIdentity, database });
  const shortCode = text(userIdentity?.shortCode).toUpperCase();
  const confirmed = await confirmedOfferOrders(database, [...statuses.values()].filter(r => Number(r.OfferStatus) === 4).map(r => r.OfferId));
  const withStatus = customer => {
    const record = statuses.get(customer.id.toUpperCase());
    const status = text(record?.Status);
    const offerStatus = Number(record?.OfferStatus);
    const offerId = Number(record?.OfferId);
    const canOpenOffer = offersEnabled && offerId > 0 && (viewAll || (shortCode && shortCode === text(record?.OfferOwner).toUpperCase()));
    return { ...customer, sent: status === 'sent', queued: Boolean(status && !['sent', 'failed'].includes(status)),
      failed: status === 'failed', ...(record?.CustomerReply === 'accepted' && offerStatus !== 5 && { customerAccepted: true }),
      ...(confirmed.has(offerId) && { orderConfirmed: true }), ...([4, 5].includes(offerStatus) ? { offerStatus } : {}),
      ...(offerStatus === 2 ? { offerCreated: true } : {}),
      ...(canOpenOffer ? { offerId } : {}) };
  };
  if (newCustomers) return { article: matchedArticle, customers: customers.map(withStatus) };
  let actionableIds;
  if (delegated && articleIndex) {
    if (database.readOnly) {
      actionableIds = new Set();
    } else if (!(await getCustomerAccessScope(userIdentity, database)).isFullAccess) {
      const actionable = await loadArticleCustomers(database, userIdentity, articleIndex);
      actionableIds = new Set(actionable.customers.map(customer => customer.id));
    }
  }
  const localCustomers = customers.map(customer => ({
    ...withStatus(customer),
    ...(actionableIds && !actionableIds.has(customer.id) ? { readOnly: true } : {}),
  }));
  const known = new Set(customers.map(customer => customer.id.toUpperCase()));
  const missing = typeof sourceId === 'number' ? [...statuses.keys()].filter(id => !known.has(id)) : [];
  const groupBuyers = Boolean(matchedArticle && group);
  const history = missing.length ? await loadArticleCustomers(database, userIdentity, '', null, missing, groupBuyers, readOnly) : null;
  const recorded = (history?.customers || []).map(customer => ({ ...withStatus(customer), readOnly: true }));
  if (!matchedArticle) {
    return recorded.length ? { article: null, customers: recorded, salesFilter: history.salesFilter } : { article: null, customers: [] };
  }
  if (groupBuyers) {
    return { article: matchedArticle, salesFilter: { ...salesFilter, enabled: true },
      customers: await loadGroupBuyers(database, userIdentity, matchedArticle, localCustomers, recorded) };
  }
  return { article: matchedArticle, salesFilter, customers: [...localCustomers, ...recorded] };
}

async function loadOfferContacts(database, customerIds) {
  const rows = await runSQLQueryAccess(database, `
    SELECT kdA_KdNR AS customerId, kdA_lfdNR AS id,
      LTRIM(RTRIM(CONCAT(kdA_Anrede,N' ',kdA_Vorname,N' ',kdA_Name))) AS name,
      kdA_Anrede AS salutation, kdA_Name AS lastName,
      kdA_Abt AS department, kdA_Position AS position, kdA_Ranking AS ranking, kdA_eMail AS email, kdA_SprachID AS language
    FROM dbo.tblKun_Ansprech
    WHERE kdA_KdNR IN (SELECT [value] FROM OPENJSON(?))
    ORDER BY ISNULL(kdA_Ranking, 9), kdA_Name, kdA_Vorname, kdA_lfdNR
  `, [JSON.stringify(customerIds)]);
  return rows.filter(row => Number(row.id) > 0 && text(row.name)).map(row => ({
    customerId: text(row.customerId), id: Number(row.id), name: text(row.name), position: text(row.position),
    salutation: text(row.salutation), lastName: text(row.lastName), department: text(row.department),
    ranking: Number(row.ranking) || null, email: text(row.email), language: text(row.language).toLowerCase(),
  }));
}

module.exports = { resolveOfferArticle, loadOptionOfferCustomers, loadCustomerOfferAudience, loadOfferContacts };
