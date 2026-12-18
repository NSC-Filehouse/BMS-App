const config = require('../config');
const { asyncHandler, createHttpError, sendEnvelope } = require('../utils');
const { runSQLQueryAccess, runSQLQuerySqlServer } = require('./access');
const { appTableSql } = require('./app-tables');

const clean = value => String(value ?? '').trim();
const invalid = message => createHttpError(400, message, { code: 'INVALID_ARTICLE_TEXT' });

// Only null/absence means "let the ERP supply its default". Even whitespace is intentional.
function articleTextFields(input, previous = {}) {
  const articleText = input?.articleText ?? previous.articleText ?? null;
  const articleTextOriginal = previous.articleTextOriginal ?? input?.articleTextOriginal ?? previous.articleText ?? null;
  for (const value of [articleText, articleTextOriginal]) {
    if (value !== null && typeof value !== 'string') throw invalid('Ungültiger Artikeltext.');
  }
  return { articleText, articleTextOriginal };
}

function fromPurchase(text) {
  // A missing closing delimiter must never expose purchase-only information.
  const parts = String(text ?? '').split('##');
  if (parts.length === 1) return { text: parts[0], incomplete: false };
  return {
    text: parts.filter((_, i) => i % 2 === 0).join('').trim(),
    incomplete: parts.length % 2 === 0,
  };
}

function compose(kind, companyId, row, labels) {
  if (kind === 'order' && row.fromPurchase) return fromPurchase(row.purchaseText);
  const description = clean(row.translation) || clean(row.description);
  const lines = [description];
  const includeNumber = kind === 'purchase' ? ![6, 8].includes(Number(companyId))
    : kind === 'order' && Number(row.articleGroup) !== 999;
  if (includeNumber) {
    const label = clean(labels[row.language]) || labels.de;
    lines.push((label + ': ' + clean(row.statNr)).trimEnd());
  }
  if (kind === 'purchase') lines.push(clean(row.purchaseExtra));
  return { text: lines.filter(Boolean).join('\r\n'), incomplete: false };
}

async function loadArticleTexts(req, kind) {
  const { customerId, contactId, positions } = req.body || {};
  if (!Array.isArray(positions) || !positions.length || positions.length > 500) {
    throw invalid('Bitte 1 bis 500 Positionen angeben.');
  }
  const sources = positions.map((p, idx) => {
    const article = clean(p?.articleIndex);
    const be = kind === 'order' ? clean(p?.beNumber) : '';
    const saved = kind === 'order' && p?.savedPurchasePositionId ? Number(p.savedPurchasePositionId) : null;
    if ((!article && !be) || article.length > 50 || be.length > 50 ||
        (saved !== null && (!Number.isSafeInteger(saved) || saved < 1))) throw invalid('Ungültige Artikelquelle.');
    return {
      idx, article, be: be || null, saved, requestId: saved ? clean(p.purchaseRequestId) : null,
      customer: clean(customerId ?? p.customerId), contact: Number(contactId ?? p.contactId) || null,
    };
  });
  const companyId = req.database.firmaId;
  const [labels, rows, purchases] = await Promise.all([
    kind === 'offer' ? [{}] : runSQLQuerySqlServer(config.sql.database, `
      SELECT spT_de AS de,spT_en AS en,spT_fr AS fr,spT_ni AS ni,spT_sp AS sp
      FROM dbo.tblSprachenTexte WHERE spT_ID=67`),
    runSQLQueryAccess(req.database, `
      SELECT i.idx, lang.code AS language, a.agA_Beschreibung AS description,
        s.agAS_Beschreibung AS translation,a.agA_Artikelgruppe AS articleGroup,
        a.agA_statNR AS statNr,a.agA_TextBestellung AS purchaseExtra,
        b.beP_BEposID AS fromPurchase,b.beP_Zusatztext AS purchaseText
      FROM OPENJSON(?) WITH (idx int, article nvarchar(50), be nvarchar(50), customer nvarchar(50), contact int) i
      LEFT JOIN dbo.tblKunden k ON k.kd_KdNR=i.customer
      LEFT JOIN dbo.tblKun_Ansprech c ON c.kdA_KdNR=k.kd_KdNR AND c.kdA_lfdNR=i.contact
      CROSS APPLY (VALUES (LOWER(COALESCE(NULLIF(TRIM(c.kdA_SprachID),N''),
        NULLIF(TRIM(k.kd_SprachID),N''),N'de')))) lang(code)
      LEFT JOIN dbo.tblBest_Position b ON b.beP_BEposID=i.be
      LEFT JOIN dbo.tblArt_Artikel a ON a.agA_Artikelindex=i.article
      LEFT JOIN dbo.tblArt_Artikel_Sprache s ON s.agAS_Artikelindex=a.agA_Artikelindex
        AND lang.code<>N'de' AND s.agAS_SprachID=lang.code
      ORDER BY i.idx`, [JSON.stringify(sources)]),
    sources.some(s => s.saved) ? runSQLQuerySqlServer(config.sql.database, `
      SELECT i.idx,p.tbp_Zusatztext AS purchaseText
      FROM OPENJSON(?) WITH (idx int, saved int, article nvarchar(50), requestId nvarchar(50)) i
      JOIN ${appTableSql('tempPurchaseOrderPosition')} p ON p.tbp_id=i.saved AND p.tbp_article_index=i.article
      JOIN ${appTableSql('tempPurchaseOrder')} b ON b.tb_id=p.tbp_tb_id
      WHERE b.tb_company_id=? AND b.tb_created_by=? AND b.tb_client_request_id=TRY_CONVERT(uniqueidentifier,i.requestId)`,
    [JSON.stringify(sources), companyId, req.userIdentity.shortCode]) : [],
  ]);
  if (rows.length !== sources.length || (kind !== 'offer' && !labels[0]?.de)) {
    throw invalid('Artikeltexte konnten nicht eindeutig ermittelt werden.');
  }
  return rows.map((row, i) => {
    const source = sources[i];
    if (source.saved) {
      const match = purchases.find(p => p.idx === i);
      if (!match) throw invalid('Die zugehörige Bestellposition ist nicht verfügbar.');
      if (match.purchaseText != null) return fromPurchase(match.purchaseText);
    }
    if (source.be && !row.fromPurchase) throw invalid('Die Bestellposition für den Artikeltext fehlt.');
    return compose(kind, companyId, row, labels[0]);
  });
}

function articleTextPreview(kind) {
  return asyncHandler(async (req, res) => sendEnvelope(res, { data: await loadArticleTexts(req, kind) }));
}

module.exports = { articleTextPreview, articleTextFields, compose, fromPurchase, loadArticleTexts };
