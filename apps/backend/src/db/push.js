const webpush = require('web-push');
const config = require('../config');
const { nsc } = require('../local-test-policy');
const logger = require('../logger');
const { runSQLQuerySqlServer } = require('./access');
const { appTableName, appTableSql } = require('./app-tables');
const { getMandantsForUser, getMandantsForIdentity } = require('./databases');
const { getUserIdentityByEmail } = require('./users');

const PUSH_SUBSCRIPTION_TABLE = appTableSql('pushSubscription');
const PUSH_MANDANT_SETTING_TABLE = appTableSql('pushMandantSetting');
const PUSH_TABLE_NAMES = [
  appTableName('pushSubscription').toLowerCase(),
  appTableName('pushMandantSetting').toLowerCase(),
  'tblbmsapp_pushsubscription',
  'tblbmsapp_pushmandantsetting',
];

function asText(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function asBoolBit(value) {
  return value ? 1 : 0;
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function asCompanyId(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function isFilehouseEmail(email) {
  const value = normalizeEmail(email);
  return value.endsWith('filehouse') || value.endsWith('@filehouse') || value.includes('@filehouse.');
}

function isFrupackMandant(mandant) {
  const name = asText(mandant?.name).toLowerCase();
  const shortName = asText(mandant?.shortName).toLowerCase();
  return name.includes('frupack') || shortName.includes('frupack');
}

async function getPushEligibleMandantsForUser(identityOrEmail) {
  const isIdentity = identityOrEmail && typeof identityOrEmail === 'object';
  const normalizedEmail = normalizeEmail(isIdentity
    ? identityOrEmail.email || identityOrEmail.userId
    : identityOrEmail);
  const identity = isIdentity
    ? identityOrEmail
    : await getUserIdentityByEmail(normalizedEmail).catch(() => null);
  const mandants = isIdentity
    ? await getMandantsForIdentity(identity)
    : await getMandantsForUser(normalizedEmail);

  const mainCompanyId = asCompanyId(identity?.mainCompanyId);
  const isFilehouseUser = isFilehouseEmail(identity?.email || normalizedEmail);

  if (!mainCompanyId) {
    if (!isFilehouseUser) return mandants;
    const frupackMandants = mandants.filter((item) => isFrupackMandant(item));
    return frupackMandants.length ? frupackMandants : mandants;
  }

  if (!isFilehouseUser) {
    const primaryMandants = mandants.filter((item) => asCompanyId(item.firmaId) === mainCompanyId);
    return primaryMandants.length ? primaryMandants : mandants;
  }

  const allowedCompanyIds = new Set([mainCompanyId]);
  mandants.forEach((item) => {
    if (isFrupackMandant(item)) {
      const companyId = asCompanyId(item.firmaId);
      if (companyId) allowedCompanyIds.add(companyId);
    }
  });

  const eligibleMandants = mandants.filter((item) => allowedCompanyIds.has(asCompanyId(item.firmaId)));
  return eligibleMandants.length ? eligibleMandants : mandants;
}

async function canUserReceivePushForCompany(email, companyId) {
  const normalizedEmail = normalizeEmail(email);
  const targetCompanyId = asCompanyId(companyId);
  if (!normalizedEmail || !targetCompanyId) return false;

  const eligibleMandants = await getPushEligibleMandantsForUser(normalizedEmail);
  return eligibleMandants.some((item) => asCompanyId(item.firmaId) === targetCompanyId);
}

function ensureVapidConfigured() {
  if (!config.push.vapidPublicKey || !config.push.vapidPrivateKey || !config.push.vapidSubject) {
    throw new Error('Web Push VAPID configuration is missing.');
  }

  webpush.setVapidDetails(
    config.push.vapidSubject,
    config.push.vapidPublicKey,
    config.push.vapidPrivateKey,
  );
}

function isMissingPushTableError(error) {
  const msg = String(error?.message || '').toLowerCase();
  return PUSH_TABLE_NAMES.some((tableName) => msg.includes(tableName)) && (
    msg.includes('invalid object name')
    || msg.includes('ungÃ¼ltiger objektname')
    || msg.includes('ungueltiger objektname')
  );
}

const timelineDateTime = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin',
  day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit',
});

function buildPushBody(entry, lang) {
  const safeLang = String(lang || 'de').toLowerCase() === 'en' ? 'en' : 'de';
  const locale = safeLang === 'en' ? 'en-GB' : 'de-DE';
  const user = asText(entry.userShortCode) || '-';
  const product = asText(entry.product) || asText(entry.beNumber) || '-';
  const amount = Number(entry.amountKg);
  const amountText = Number.isFinite(amount)
    ? amount.toLocaleString(locale, { minimumFractionDigits: 0, maximumFractionDigits: 3 })
    : '-';

  if (asText(entry.type) === 'reservation') {
    return safeLang === 'en'
      ? `${user} reserved article ${product}.`
      : `${user} hat Artikel ${product} reserviert.`;
  }

  if (asText(entry.type) === 'purchase_order') {
    const supplier = asText(entry.supplierName) || asText(entry.payloadJson?.supplierName) || '-';
    return safeLang === 'en'
      ? `${user} ordered ${amountText} ${asText(entry.unit) || 'KG'} from supplier ${supplier}.`
      : `${user} hat ${amountText} ${asText(entry.unit) || 'KG'} bei Lieferant ${supplier} bestellt.`;
  }

  if (asText(entry.type) === 'order') {
    const orderIndex = asText(entry.payloadJson?.erpOrderIndex);
    const date = new Date(entry.createdAt);
    const dateTime = Number.isFinite(date.getTime()) ? timelineDateTime.format(date).replace(',', '') : '-';
    const price = Number(entry.salePrice);
    const priceText = asText(entry.salePrice) && Number.isFinite(price)
      ? `${price.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`
      : '-';
    const unit = (asText(entry.unit) || 'kg').toUpperCase();
    return [
      [user, orderIndex, dateTime].filter(Boolean).join(' · '),
      `${amountText} ${unit} · ${product} · VK ${priceText}`,
      `BE ${asText(entry.beNumber) || '-'}`,
    ].join('\n');
  }

  return safeLang === 'en'
    ? `${user} ordered ${amountText} KG of article ${product}.`
    : `${user} hat ${amountText} KG von Artikel ${product} beauftragt.`;
}

async function upsertPushSubscription({ email, subscription, userAgent, language }) {
  const normalizedEmail = normalizeEmail(email);
  if (config.localTest && normalizedEmail !== nsc.email) throw Error('Test-Push ist nur für NSC freigegeben.');
  const endpoint = asText(subscription?.endpoint);
  const p256dh = asText(subscription?.keys?.p256dh);
  const auth = asText(subscription?.keys?.auth);
  const lang = asText(language || 'de').slice(0, 10) || 'de';

  if (!normalizedEmail || !endpoint || !p256dh || !auth) {
    throw new Error('Invalid push subscription payload.');
  }

  const existingRows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT TOP 1 [ps_ID] AS id
    FROM ${PUSH_SUBSCRIPTION_TABLE}
    WHERE [ps_Endpoint] = ?
  `, [endpoint]);
  const existing = Array.isArray(existingRows) && existingRows.length ? existingRows[0] : null;
  const nowIso = new Date().toISOString();

  if (existing?.id) {
    await runSQLQuerySqlServer(config.sql.database, `
      UPDATE ${PUSH_SUBSCRIPTION_TABLE}
      SET [ps_UserEmail] = ?,
          [ps_P256DH] = ?,
          [ps_Auth] = ?,
          [ps_UserAgent] = ?,
          [ps_Language] = ?,
          [ps_IsActive] = 1,
          [ps_LastSeenAt] = ?,
          [ps_UpdatedAt] = ?
      WHERE [ps_ID] = ?
    `, [normalizedEmail, p256dh, auth, asText(userAgent) || null, lang, nowIso, nowIso, Number(existing.id)]);
    return;
  }

  await runSQLQuerySqlServer(config.sql.database, `
    INSERT INTO ${PUSH_SUBSCRIPTION_TABLE} (
      [ps_UserEmail],
      [ps_Endpoint],
      [ps_P256DH],
      [ps_Auth],
      [ps_UserAgent],
      [ps_Language],
      [ps_IsActive],
      [ps_CreatedAt],
      [ps_UpdatedAt],
      [ps_LastSeenAt]
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    normalizedEmail,
    endpoint,
    p256dh,
    auth,
    asText(userAgent) || null,
    lang,
    1,
    nowIso,
    nowIso,
    nowIso,
  ]);
}

async function deactivatePushSubscription(endpoint) {
  const value = asText(endpoint);
  if (!value) return;

  await runSQLQuerySqlServer(config.sql.database, `
    UPDATE ${PUSH_SUBSCRIPTION_TABLE}
    SET [ps_IsActive] = 0,
        [ps_UpdatedAt] = ?
    WHERE [ps_Endpoint] = ?
  `, [new Date().toISOString(), value]);
}

async function getPushSettingsForUser(identityOrEmail) {
  const normalizedEmail = normalizeEmail(identityOrEmail && typeof identityOrEmail === 'object'
    ? identityOrEmail.email || identityOrEmail.userId
    : identityOrEmail);
  const mandants = await getPushEligibleMandantsForUser(identityOrEmail);
  const companyIds = mandants
    .map((item) => asCompanyId(item.firmaId))
    .filter(Boolean);

  const rows = companyIds.length
    ? await runSQLQuerySqlServer(config.sql.database, `
      SELECT [pms_CompanyId] AS companyId, [pms_Enabled] AS enabled
      FROM ${PUSH_MANDANT_SETTING_TABLE}
      WHERE LOWER(COALESCE([pms_UserEmail], '')) = ?
        AND [pms_CompanyId] IN (${companyIds.map(() => '?').join(', ')})
    `, [normalizedEmail, ...companyIds])
    : [];

  const settingsMap = new Map();
  for (const row of (Array.isArray(rows) ? rows : [])) {
    const companyId = Number(row.companyId);
    if (Number.isFinite(companyId)) settingsMap.set(companyId, Boolean(row.enabled));
  }

  const subscriptionRows = await runSQLQuerySqlServer(config.sql.database, `
    SELECT COUNT(*) AS total
    FROM ${PUSH_SUBSCRIPTION_TABLE}
    WHERE LOWER(COALESCE([ps_UserEmail], '')) = ?
      AND [ps_IsActive] = 1
  `, [normalizedEmail]);
  const subscriptionCount = Number(subscriptionRows?.[0]?.total || 0);

  return {
    vapidPublicKey: config.push.vapidPublicKey,
    subscribed: subscriptionCount > 0,
    mandants: mandants.map((item) => ({
      companyId: Number(item.firmaId),
      name: asText(item.name),
      shortName: asText(item.shortName),
      enabled: settingsMap.get(Number(item.firmaId)) || false,
    })),
  };
}

async function savePushSettingsForUser(identityOrEmail, settings) {
  const normalizedEmail = normalizeEmail(identityOrEmail && typeof identityOrEmail === 'object'
    ? identityOrEmail.email || identityOrEmail.userId
    : identityOrEmail);
  const mandants = await getPushEligibleMandantsForUser(identityOrEmail);
  const allowedByCompanyId = new Map(
    mandants
      .map((item) => ({
        companyId: asCompanyId(item.firmaId),
        name: asText(item.name),
      }))
      .filter((item) => item.companyId)
      .map((item) => [item.companyId, item]),
  );

  const list = Array.isArray(settings) ? settings : [];
  const nowIso = new Date().toISOString();

  for (const row of list) {
    const companyId = Number(row?.companyId);
    if (!Number.isFinite(companyId) || !allowedByCompanyId.has(companyId)) continue;
    const mandant = allowedByCompanyId.get(companyId);
    const enabled = Boolean(row?.enabled);

    const existingRows = await runSQLQuerySqlServer(config.sql.database, `
      SELECT TOP 1 [pms_ID] AS id
      FROM ${PUSH_MANDANT_SETTING_TABLE}
      WHERE LOWER(COALESCE([pms_UserEmail], '')) = ?
        AND [pms_CompanyId] = ?
    `, [normalizedEmail, companyId]);
    const existing = Array.isArray(existingRows) && existingRows.length ? existingRows[0] : null;

    if (existing?.id) {
      await runSQLQuerySqlServer(config.sql.database, `
        UPDATE ${PUSH_MANDANT_SETTING_TABLE}
        SET [pms_Mandant] = ?,
            [pms_Enabled] = ?,
            [pms_UpdatedAt] = ?
        WHERE [pms_ID] = ?
      `, [mandant.name, asBoolBit(enabled), nowIso, Number(existing.id)]);
      continue;
    }

    await runSQLQuerySqlServer(config.sql.database, `
      INSERT INTO ${PUSH_MANDANT_SETTING_TABLE} (
        [pms_UserEmail],
        [pms_CompanyId],
        [pms_Mandant],
        [pms_Enabled],
        [pms_CreatedAt],
        [pms_UpdatedAt]
      )
      VALUES (?, ?, ?, ?, ?, ?)
    `, [normalizedEmail, companyId, mandant.name, asBoolBit(enabled), nowIso, nowIso]);
  }

  return getPushSettingsForUser(identityOrEmail);
}

async function sendPushNotificationsForTimelineEntries(entries, { includeSender = false } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const summary = {
    delivered: 0,
    subscriptions: 0,
    failed: 0,
    reason: 'no_entries',
  };
  if (!list.length) return summary;

  try {
    ensureVapidConfigured();
  } catch (error) {
    logger.warn(`Push skipped: ${error.message}`);
    return { ...summary, reason: 'push_not_configured' };
  }

  for (const entry of list) {
    try {
      if (config.localTest) {
        const sent = await sendDirectPushNotificationToUser({
          email: nsc.email, bodyByLanguage: lang => buildPushBody(entry, lang),
          tag: 'local-timeline-' + entry.companyId + '-' + entry.referenceId,
        });
        summary.delivered += sent.delivered;
        summary.subscriptions += sent.subscriptions;
        summary.failed += sent.failed;
        continue;
      }
      const companyId = Number(entry.companyId);
      if (!Number.isFinite(companyId)) continue;

      const targetRows = await runSQLQuerySqlServer(config.sql.database, `
        SELECT
          [s].[ps_Endpoint] AS endpoint,
          [s].[ps_P256DH] AS p256dh,
          [s].[ps_Auth] AS auth,
          [s].[ps_Language] AS language,
          [s].[ps_UserEmail] AS userEmail
        FROM ${PUSH_SUBSCRIPTION_TABLE} s
        INNER JOIN ${PUSH_MANDANT_SETTING_TABLE} m
          ON LOWER(COALESCE([m].[pms_UserEmail], '')) = LOWER(COALESCE([s].[ps_UserEmail], ''))
        WHERE [s].[ps_IsActive] = 1
          AND [m].[pms_Enabled] = 1
          AND [m].[pms_CompanyId] = ?
      `, [companyId]);
      for (const row of (Array.isArray(targetRows) ? targetRows : [])) {
        const targetEmail = normalizeEmail(row.userEmail);
        const sourceEmail = normalizeEmail(entry.userEmail);
        if (!(await canUserReceivePushForCompany(targetEmail, companyId))) {
          continue;
        }
        if (!includeSender && targetEmail === sourceEmail && !isFilehouseEmail(sourceEmail)) {
          continue;
        }
        summary.subscriptions += 1;

        const payload = JSON.stringify({
          title: 'BMS App',
          body: buildPushBody(entry, row.language),
          tag: `timeline-${companyId}-${asText(entry.referenceId) || asText(entry.id) || Date.now()}`,
        });

        try {
          await webpush.sendNotification({
            endpoint: asText(row.endpoint),
            keys: {
              p256dh: asText(row.p256dh),
              auth: asText(row.auth),
            },
          }, payload);
          summary.delivered += 1;
        } catch (error) {
          summary.failed += 1;
          const statusCode = Number(error?.statusCode);
          if (statusCode === 404 || statusCode === 410) {
            await deactivatePushSubscription(row.endpoint);
            continue;
          }
          logger.warn(`Push send failed: ${error?.message || error}`);
        }
      }
    } catch (error) {
      if (isMissingPushTableError(error)) {
        logger.warn('Push tables are missing. Push notification skipped.');
        return { ...summary, reason: 'push_tables_missing' };
      }
      logger.warn(`Push dispatch failed: ${error?.message || error}`);
    }
  }

  return {
    ...summary,
    reason: summary.delivered > 0
      ? 'delivered'
      : (summary.subscriptions > 0 ? 'all_failed' : 'no_active_subscription'),
  };
}

async function sendDirectPushNotificationToUser({
  email,
  title,
  titleByLanguage,
  body,
  bodyByLanguage,
  tag,
  data = {},
} = {}) {
  const normalizedEmail = config.localTest ? nsc.email : normalizeEmail(email);
  if (!normalizedEmail) {
    return { delivered: 0, subscriptions: 0, failed: 0, reason: 'missing_user_email' };
  }

  try {
    ensureVapidConfigured();
  } catch (error) {
    logger.warn(`Direct push skipped: ${error.message}`);
    return { delivered: 0, subscriptions: 0, failed: 0, reason: 'push_not_configured' };
  }

  let targetRows;
  try {
    targetRows = await runSQLQuerySqlServer(config.sql.database, `
      SELECT
        [ps_Endpoint] AS endpoint,
        [ps_P256DH] AS p256dh,
        [ps_Auth] AS auth,
        [ps_Language] AS language
      FROM ${PUSH_SUBSCRIPTION_TABLE}
      WHERE [ps_IsActive] = 1
        AND LOWER(COALESCE([ps_UserEmail], '')) = ?
    `, [normalizedEmail]);
  } catch (error) {
    if (isMissingPushTableError(error)) {
      logger.warn('Push tables are missing. Direct push notification skipped.');
      return { delivered: 0, subscriptions: 0, failed: 0, reason: 'push_tables_missing' };
    }
    throw error;
  }

  const rows = Array.isArray(targetRows) ? targetRows : [];
  let delivered = 0;
  let failed = 0;

  for (const row of rows) {
    const language = String(row.language || 'de').toLowerCase() === 'en' ? 'en' : 'de';
    const payload = JSON.stringify({
      title: typeof titleByLanguage === 'function' ? titleByLanguage(language) : asText(title) || 'BMS App',
      body: typeof bodyByLanguage === 'function' ? bodyByLanguage(language) : asText(body),
      tag: asText(tag) || `bms-direct-${Date.now()}`,
      data,
    });

    try {
      await webpush.sendNotification({
        endpoint: asText(row.endpoint),
        keys: {
          p256dh: asText(row.p256dh),
          auth: asText(row.auth),
        },
      }, payload);
      delivered += 1;
    } catch (error) {
      failed += 1;
      const statusCode = Number(error?.statusCode);
      if (statusCode === 404 || statusCode === 410) {
        await deactivatePushSubscription(row.endpoint);
        continue;
      }
      logger.warn(`Direct push send failed: ${error?.message || error}`);
    }
  }

  return {
    delivered,
    subscriptions: rows.length,
    failed,
    reason: delivered > 0 ? 'delivered' : (rows.length ? 'all_failed' : 'no_active_subscription'),
  };
}

module.exports = {
  deactivatePushSubscription,
  getPushSettingsForUser,
  savePushSettingsForUser,
  sendDirectPushNotificationToUser,
  sendPushNotificationsForTimelineEntries,
  upsertPushSubscription,
};
