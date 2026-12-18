const path = require('path');
const { normalizeDailyVlSenderName } = require('./daily-vl-sender');

function toBool(value, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue;
  return String(value).toLowerCase() === 'true';
}

function toInt(value, defaultValue) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : defaultValue;
}

function toPositiveIntOrNull(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseIntegerList(value, fallback = '') {
  const source = String(value || fallback || '');
  const parsed = source
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map(Number)
    .filter((item) => Number.isSafeInteger(item));
  return [...new Set(parsed)];
}

const ROOT_DIR = path.resolve(__dirname, '..');

const catalogs = require('./db/catalogs').createCatalogs(process.env);
const config = {
  catalogs,
  localTest: catalogs.localTest,
  env: process.env.NODE_ENV || 'development',

  host: process.env.HOST || '0.0.0.0',
  port: toInt(process.env.PORT, 3091),

  apiBasePath: process.env.API_BASE_PATH || '/api',

  documents: {
    // Prefer the UNC path for server processes; the mapped drive remains a
    // workstation fallback when the server path is not configured.
    baseFilePathServer: String(process.env.BMS_BASE_FILE_PATH_SERVER || '').trim(),
    baseFilePath: String(process.env.BMS_BASE_FILE_PATH || '').trim(),
  },

  push: {
    vapidSubject: String(process.env.PUSH_VAPID_SUBJECT || 'mailto:bmsapp@mlholding.de').trim(),
    vapidPublicKey: String(process.env.PUSH_VAPID_PUBLIC_KEY || '').trim(),
    vapidPrivateKey: String(process.env.PUSH_VAPID_PRIVATE_KEY || '').trim(),
  },

  customerApi: {
    enabled: toBool(process.env.BMS_CUSTOMER_API_ENABLED, false),
    writeEnabled: toBool(process.env.BMS_CUSTOMER_API_WRITE_ENABLED, false),
    baseAddress: String(process.env.BMS_CUSTOMER_API_BASE_ADDRESS || '').trim(),
    apiKey: String(process.env.BMS_CUSTOMER_API_KEY || '').trim(),
    apiKeyHeaderName: String(process.env.BMS_CUSTOMER_API_KEY_HEADER_NAME || 'X-Api-Key').trim(),
    caFile: String(process.env.BMS_CUSTOMER_API_CA_FILE || '').trim(),
    timeoutMs: toInt(process.env.BMS_CUSTOMER_API_TIMEOUT_MS, 30000),
    stammMandant: String(process.env.BMS_CUSTOMER_API_STAMM_MANDANT || 'PLA').trim().toUpperCase(),
  },

  mailService: {
    enabled: toBool(process.env.FILEHOUSE_MAIL_SERVICE_ENABLED, true),
    baseAddress: String(process.env.FILEHOUSE_MAIL_SERVICE_BASE_ADDRESS || '').trim(),
    apiKey: String(process.env.FILEHOUSE_MAIL_SERVICE_API_KEY || '').trim(),
    apiKeyHeaderName: String(process.env.FILEHOUSE_MAIL_SERVICE_API_KEY_HEADER_NAME || 'X-Api-Key').trim(),
    timeoutMs: toInt(process.env.FILEHOUSE_MAIL_SERVICE_TIMEOUT_MS, 100000),
  },

  optionOfferMail: {
    enabled: toBool(process.env.BMS_OPTION_OFFER_MAIL_ENABLED, true),
    customerDeliveryEnabled: toBool(process.env.BMS_OFFER_CUSTOMER_MAIL_ENABLED, true),
    customerDeliveryMandantIds: String(process.env.BMS_OFFER_CUSTOMER_MAIL_MANDANT_IDS ?? '3,5')
      .split(',').map(value => Number(value.trim())).filter(value => Number.isSafeInteger(value) && value > 0),
    replyAddresses: String(process.env.BMS_OFFER_REPLY_ADDRESSES ?? 'angebot@mlplastics.de|2,angebot@frupack.de|3,angebot@nordpoly.de|4,angebot@mlpolymer.de|5,angebot@mlconnect.de|6,angebot@chg-thermoplast.de|7,angebot@filehouse.net|8,angebot@westpoly.de|9,angebot@mlanalytics.de|15,angebot@mlcompound.de|16'),
    appUrl: String(process.env.BMS_OFFER_APP_URL || '').trim(),
    stockEnabled: toBool(process.env.BMS_STOCK_OFFER_MAIL_ENABLED, true),
  },
  offerApi: {
    enabled: toBool(process.env.BMS_OFFER_API_ENABLED, false),
    baseAddress: String(process.env.BMS_OFFER_API_BASE_ADDRESS || '').trim(),
    apiKey: String(process.env.BMS_OFFER_API_KEY || '').trim(),
    environment: String(process.env.BMS_OFFER_API_ENVIRONMENT || 'test').trim().toLowerCase(),
    mandants: String(process.env.BMS_OFFER_API_MANDANTS || '*').toUpperCase().split(',').map(value => value.trim()).filter(Boolean),
    negotiate: toBool(process.env.BMS_OFFER_API_WINDOWS_AUTH, process.platform === 'win32'),
    timeoutSec: Math.min(120, Math.max(5, toInt(process.env.BMS_OFFER_API_TIMEOUT_SEC, 30))),
  },

  orderMail: {
    enabled: toBool(process.env.BMS_ORDER_MAIL_ENABLED, true),
    ewsFallback: toBool(process.env.BMS_ORDER_MAIL_EWS_FALLBACK, true),
    testRecipient: String(process.env.BMS_ORDER_MAIL_TEST_RECIPIENT || '').trim().toLowerCase(),
    distributorAddressMap: String(process.env.BMS_MANDANT_MAIL_DISTRIBUTORS || '').trim(),
    customerServiceAddressMap: String(process.env.INVOICE_ROUTER_ADDRESS_MAP || '').trim(),
    accountingMailboxMap: String(process.env.EWS_SHARED_MAILBOXES || '').trim(),
    retryIntervalSeconds: toInt(process.env.BMS_ORDER_MAIL_RETRY_INTERVAL_SECONDS, 60),
    maxAttempts: toInt(process.env.BMS_ORDER_MAIL_MAX_ATTEMPTS, 10),
    ews: {
      username: String(process.env.EWS_USERNAME || '').trim(),
      password: String(process.env.EWS_PASSWORD || ''),
      exchangeVersion: toInt(process.env.EWS_EXCHANGE_VERSION, 7),
      url: String(process.env.EWS_URL_EXTERN || '').trim(),
    },
  },

  purchaseOrderMail: {
    enabled: toBool(process.env.BMS_PURCHASE_ORDER_MAIL_ENABLED, true),
    intervalSeconds: toInt(process.env.BMS_PURCHASE_ORDER_MAIL_INTERVAL_SECONDS, 60),
  },

  creditLimitMail: {
    enabled: toBool(process.env.BMS_CREDIT_LIMIT_MAIL_ENABLED, true),
    // The separate bank-data reminder is suppressed for this period.
    // Six months is the default; the value is deliberately configurable because
    // the business rule may differ by rollout phase.
    cooldownMonths: Math.max(1, toInt(process.env.BMS_CREDIT_LIMIT_MAIL_COOLDOWN_MONTHS, 6)),
    retryIntervalSeconds: toInt(process.env.BMS_CREDIT_LIMIT_MAIL_RETRY_INTERVAL_SECONDS, 60),
    maxAttempts: toInt(process.env.BMS_CREDIT_LIMIT_MAIL_MAX_ATTEMPTS, 10),
    bankDetailsSubject: '@BMS-App Bankdaten beim Kunden nachpflegen',
    to: ['Kimaz@mlplastics.de', 'Petschler@mlplastics.de'],
    cc: ['Meyer@mlplastics.de'],
  },

  vlCompletionMail: {
    enabled: toBool(process.env.BMS_VL_COMPLETION_MAIL_ENABLED, true),
    intervalSeconds: toInt(process.env.BMS_VL_COMPLETION_MAIL_INTERVAL_SECONDS, 60),
  },

  dailyVlMail: {
    enabled: toBool(process.env.BMS_DAILY_VL_MAIL_ENABLED, false),
    fromAddress: String(process.env.BMS_DAILY_VL_MAIL_FROM_ADDRESS || '').trim().toLowerCase(),
    fromDisplayName: normalizeDailyVlSenderName(process.env.BMS_DAILY_VL_MAIL_FROM_DISPLAY_NAME),
    recipient: String(
      process.env.BMS_DAILY_VL_MAIL_RECIPIENT || 'verfuegbarkeitsliste@mlplastics.de',
    ).trim().toLowerCase(),
    westpolyCompanyId: toInt(process.env.BMS_DAILY_VL_MAIL_WESTPOLY_COMPANY_ID, 9),
    westpolyRecipients: String(
      process.env.BMS_DAILY_VL_MAIL_WESTPOLY_RECIPIENTS
        || 'kimaz@mlplastics.de,m.winkler@mlholding.org,altendorf@westpoly.de,goede@mlholding.org',
    ).split(',').map((item) => item.trim().toLowerCase()).filter(Boolean),
    intervalSeconds: toInt(process.env.BMS_DAILY_VL_MAIL_INTERVAL_SECONDS, 30),
    // Keep the other tenant exclusions aligned with VITE_MANDANT_EXCLUDE_IDS.
    // MLCompound (ID 16) is explicitly included by daily-vl-mail.js.
    excludedMandantIds: parseIntegerList(
      process.env.BMS_DAILY_VL_MAIL_EXCLUDED_MANDANT_IDS || process.env.VITE_MANDANT_EXCLUDE_IDS,
      '1,6,8,13,14,15,17,18',
    ),
  },

  unfinalizedOrderReminder: {
    intervalMinutes: toPositiveIntOrNull(process.env.BMS_UNFINALIZED_ORDER_REMINDER_INTERVAL_MINUTES),
    userEmail: String(process.env.BMS_UNFINALIZED_ORDER_REMINDER_USER_EMAIL || '').trim().toLowerCase(),
  },

  tempOrderReworkPush: {
    intervalSeconds: toPositiveIntOrNull(process.env.BMS_TEMP_ORDER_REWORK_PUSH_INTERVAL_SECONDS) || 60,
  },

  sql: {
    server: (process.env.BMS_SQL_SERVER || '').trim(),
    host: (process.env.BMS_SQL_HOST || '').trim(),
    port: toInt(process.env.BMS_SQL_PORT, 1433),
    instanceName: (process.env.BMS_SQL_INSTANCE_NAME || '').trim(),
    instance: (process.env.BMS_SQL_INSTANCE || '').trim(),
    database: catalogs.central,
    user: (process.env.BMS_SQL_USER || '').trim(),
    password: String(process.env.BMS_SQL_PASSWORD || '').trim(),
    encrypt: toBool(process.env.BMS_SQL_ENCRYPT, false),
    trustServerCertificate: toBool(process.env.BMS_SQL_TRUST_SERVER_CERT, true),
    connectionTimeoutSec: toInt(process.env.BMS_SQL_CONNECTION_TIMEOUT_SEC, 15),
    tables: {
      mitarbeiter: (process.env.BMS_SQL_TABLE_MITARBEITER || 'tblMitarbeiter').trim(),
      mitarbeiterMandant: (process.env.BMS_SQL_TABLE_MITARBEITER_MANDANT || 'tblMitarbeiterMandant').trim(),
      mandant: (process.env.BMS_SQL_TABLE_MANDANT || 'tblMandant').trim(),
    },
    appSchema: (process.env.BMS_SQL_APP_SCHEMA || 'BMSApp').trim(),
    appTables: {
      tempOffer: 'tbl_Temp_Angebot',
      tempOfferPosition: 'tbl_Temp_Ang_Position',
      timeline: (process.env.BMS_SQL_APP_TABLE_TIMELINE || 'Timeline').trim(),
      pushSubscription: (process.env.BMS_SQL_APP_TABLE_PUSH_SUBSCRIPTION || 'PushSubscription').trim(),
      pushMandantSetting: (process.env.BMS_SQL_APP_TABLE_PUSH_MANDANT_SETTING || 'PushMandantSetting').trim(),
      tempOrder: (process.env.BMS_SQL_APP_TABLE_TEMP_ORDER || 'tbl_Temp_Auftrag').trim(),
      tempOrderAttachment: (process.env.BMS_SQL_APP_TABLE_TEMP_ORDER_ATTACHMENT || 'tbl_Temp_Auftrag_Anhang').trim(),
      tempOrderPosition: (process.env.BMS_SQL_APP_TABLE_TEMP_ORDER_POSITION || 'tbl_Temp_Auf_Position').trim(),
      orderMailOutbox: (process.env.BMS_SQL_APP_TABLE_ORDER_MAIL_OUTBOX || 'OrderMailOutbox').trim(),
      tempPurchaseOrder: (process.env.BMS_SQL_APP_TABLE_TEMP_PURCHASE_ORDER || 'tbl_Temp_Bestellung').trim(),
      tempPurchaseOrderAttachment: (process.env.BMS_SQL_APP_TABLE_TEMP_PURCHASE_ORDER_ATTACHMENT || 'tbl_Temp_Bestellung_Anhang').trim(),
      tempPurchaseOrderPosition: (process.env.BMS_SQL_APP_TABLE_TEMP_PURCHASE_ORDER_POSITION || 'tbl_Temp_Best_Position').trim(),
      options: (process.env.BMS_SQL_APP_TABLE_OPTIONS || 'tblOptionen').trim(),
      optionPositions: (process.env.BMS_SQL_APP_TABLE_OPTION_POSITIONS || 'tblOptionenPositionen').trim(),
      purchaseOrderMailOutbox: (process.env.BMS_SQL_APP_TABLE_PURCHASE_ORDER_MAIL_OUTBOX || 'PurchaseOrderMailOutbox').trim(),
      purchaseOrderCsMailOutbox: (process.env.BMS_SQL_APP_TABLE_PURCHASE_ORDER_CS_MAIL_OUTBOX || 'PurchaseOrderCsMailOutbox').trim(),
      creditLimitRequestState: (process.env.BMS_SQL_APP_TABLE_CREDIT_LIMIT_REQUEST_STATE || 'CreditLimitRequestState').trim(),
      creditLimitMailOutbox: (process.env.BMS_SQL_APP_TABLE_CREDIT_LIMIT_MAIL_OUTBOX || 'CreditLimitMailOutbox').trim(),
      orderReminderState: (process.env.BMS_SQL_APP_TABLE_ORDER_REMINDER_STATE || 'OrderReminderState').trim(),
      tempOrderReworkPushState: (process.env.BMS_SQL_APP_TABLE_TEMP_ORDER_REWORK_PUSH_STATE || 'TempOrderReworkPushState').trim(),
      vlMailUserSetting: (process.env.BMS_SQL_APP_TABLE_VL_MAIL_USER_SETTING || 'VlMailUserSetting').trim(),
      vlMailOutbox: (process.env.BMS_SQL_APP_TABLE_VL_MAIL_OUTBOX || 'VlMailOutbox').trim(),
      vlMailOrderState: (process.env.BMS_SQL_APP_TABLE_VL_MAIL_ORDER_STATE || 'VlMailOrderState').trim(),
      vlMailWorkerState: (process.env.BMS_SQL_APP_TABLE_VL_MAIL_WORKER_STATE || 'VlMailWorkerState').trim(),
      dailyVlMailOutbox: (process.env.BMS_SQL_APP_TABLE_DAILY_VL_MAIL_OUTBOX || 'DailyVlMailOutbox').trim(),
      vlSalePushState: (process.env.BMS_SQL_APP_TABLE_VL_SALE_PUSH_STATE || 'VlSalePushState').trim(),
    },
    columns: {
      persNr: (process.env.BMS_SQL_COL_PERSNR || 'ma_PersNR').trim(),
      email: (process.env.BMS_SQL_COL_EMAIL || 'ma_eMail').trim(),
      mapPersNr: (process.env.BMS_SQL_COL_MAP_PERSNR || 'mamd_PersNR').trim(),
      mapFirmaId: (process.env.BMS_SQL_COL_MAP_FIRMAID || 'mamd_FirmaID').trim(),
      firmaId: (process.env.BMS_SQL_COL_FIRMAID || 'md_FirmaID').trim(),
      firma: (process.env.BMS_SQL_COL_FIRMA || 'md_Firma').trim(),
      firmaKurz: (process.env.BMS_SQL_COL_FIRMAKURZ || 'md_FirmaKurz').trim(),
    },
  },

  fxSql: {
    server: (process.env.FX_SQL_SERVER || '').trim(),
    host: (process.env.FX_SQL_HOST || '').trim(),
    port: toInt(process.env.FX_SQL_PORT, 1433),
    instanceName: (process.env.FX_SQL_INSTANCE_NAME || '').trim(),
    instance: (process.env.FX_SQL_INSTANCE || '').trim(),
    user: (process.env.FX_SQL_USER_NAME || '').trim(),
    password: String(process.env.FX_SQL_USER_PASSWORD || '').trim(),
    encrypt: toBool(process.env.FX_SQL_ENCRYPT, false),
    trustServerCertificate: toBool(process.env.FX_SQL_TRUST_SERVER_CERTIFICATE, true),
    connectionTimeoutSec: toInt(process.env.FX_SQL_CONNECTION_TIMEOUT_SEC, 15),
    databases: catalogs.fx,
    views: {
      mitarbeiter: (process.env.FX_SQL_VIEW_MITARBEITER || 'vwtblMitarbeiter').trim(),
      mitarbeiterMandant: (process.env.FX_SQL_VIEW_MITARBEITER_MANDANT || 'vwtblMitarbeiterMandant').trim(),
      mitarbeiterExcelAd: (process.env.FX_SQL_VIEW_MITARBEITER_EXCEL_AD || 'vwtblMitarbeiter_ExcelAD').trim(),
    },
  },

  cache: {
    mandantsTtlMs: toInt(process.env.MANDANTS_CACHE_TTL_MS, 10 * 60 * 1000),
    dbAvailabilityTtlMs: toInt(process.env.DB_AVAILABILITY_CACHE_TTL_MS, 10 * 60 * 1000),
  },

  featureFlags: {
    filterUnavailableMandants: toBool(process.env.MANDANTS_FILTER_UNAVAILABLE, false),
    documentMandants: String(process.env.BMS_DOCUMENT_MANDANTS ?? 'FRU,POL').toUpperCase().split(',').map(value => value.trim()).filter(Boolean),
    linkedProcurementMandants: String(process.env.BMS_LINKED_PROCUREMENT_MANDANTS ?? 'FRU,POL').toUpperCase().split(',').map(value => value.trim()).filter(Boolean),
  },

  // DB config file (databases.json)
  dbConfigPath: path.resolve(ROOT_DIR, process.env.DB_CONFIG_PATH || './config/databases.json'),

  cors: {
    enabled: toBool(process.env.CORS_ENABLED, false),
    origin: process.env.CORS_ORIGIN || 'http://localhost:3090',
  },

  // Resource definitions (tables + PKs + default sort)
  resources: {
    customers: {
      key: 'customers',
      table: 'tblKunden',
      pk: 'kd_KdNR',
      defaultSort: 'kd_Name1',
      searchableFields: ['kd_KdNR', 'kd_Name1', 'kd_Name2'],
    },
    products: {
      key: 'products',
      table: 'tblArt_Artikel',
      pk: 'agA_Artikelindex',
      defaultSort: 'agA_Artikelindex',
      searchableFields: ['agA_Artikelindex'],
    },
    orders: {
      key: 'orders',
      table: 'tblAuftrag',
      pk: 'au_Auftragsindex',
      defaultSort: 'au_Auftragsindex',
      searchableFields: ['au_Auftragsindex'],
    },
  },
};

if (config.localTest) {
  config.host = '127.0.0.1';
  config.port = 15173;
  config.apiBasePath = '/bms-app/api';
  config.cors.enabled = false;
  config.customerApi.enabled = false;
  config.customerApi.writeEnabled = false;
  config.customerApi.baseAddress = '';
  config.offerApi.enabled = false;
  config.offerApi.baseAddress = '';
  config.mailService.enabled = false;
  config.mailService.baseAddress = '';
  config.mailService.apiKey = '';
  config.orderMail.enabled = false;
  config.orderMail.ewsFallback = false;
  config.purchaseOrderMail.enabled = false;
  config.creditLimitMail.enabled = false;
  config.dailyVlMail.enabled = false;
  config.documents.baseFilePath = '';
  config.documents.baseFilePathServer = '';
  config.optionOfferMail.appUrl = `http://${config.host}:${config.port}/bms-app`;
  config.sql.appTables.pushSubscription = 'LocalTestPushSubscription';
  if (config.sql.appSchema !== 'BMSApp') throw Error('Local test requires the BMSApp schema');
}

module.exports = config;
