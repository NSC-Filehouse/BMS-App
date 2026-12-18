if (process.platform === 'win32' && !process.env.BMS_CONSOLE_TITLE) {
  process.title = 'BMS-App';
}

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const config = require('./config');
const logger = require('./logger');

const mandantsRouter = require('./routes/mandants.routes');
const customersRouter = require('./routes/customers.routes');
const customerCreationRouter = require('./routes/customer-creation.routes');
const productsRouter = require('./routes/products.routes');
const ordersRouter = require('./routes/orders.routes');
const tempOrdersRouter = require('./routes/temp-orders.routes');
const tempOffersRouter = require('./routes/temp-offers.routes');
const tempPurchaseOrdersRouter = require('./routes/temp-purchase-orders.routes');
const optionsRouter = require('./routes/options.routes');
const optionPurchasesRouter = require('./routes/option-purchases.routes');
const deliveryCalendarRouter = require('./routes/delivery-calendar.routes');
const timelineRouter = require('./routes/timeline.routes');
const pushRouter = require('./routes/push.routes');
const vlMailRouter = require('./routes/vl-mail.routes');
const { getUserContextFromRequest } = require('./user-context');
const { runSQLQuerySqlServer } = require('./db/access');
const { getUserIdentityFromRequestContext } = require('./db/users');
const { getMandantsForIdentity } = require('./db/databases');
const { pilotFeaturesForIdentity } = require('./pilot-features');
const { hasExecutiveAccess } = require('./executive-access');
const { hasDelegatedAkiReadAccess } = require('./aki-read-access');
const { startOrderMailOutboxWorker } = require('./db/order-mail-outbox');
const { startCreditLimitMailOutboxWorker } = require('./db/credit-limit-request-outbox');
const { startLinkedProcurementWorker } = require('./db/linked-procurement');
const { startUnfinalizedOrderReminderWorker } = require('./db/unfinalized-order-reminder');
const { startTempOrderReworkPushWorker } = require('./db/temp-order-rework-push');
const { startVlCompletionMailWorker } = require('./db/vl-completion-mail');
const { startDailyVlMailWorker } = require('./db/daily-vl-mail');
const { startPurchaseOrderMailWorker } = require('./db/purchase-order-mail-outbox');
const { startOfferReplyNotifications } = require('./db/offer-reply-notifications');
const { startOptionOfferMailWorker } = require('./db/option-offer-outbox');
const { startOfferErpWorker } = require('./offers/erp-submission');

const { notFound } = require('./middlewares/notFound.middleware');
const { errorHandler } = require('./middlewares/error.middleware');

const app = express();

// Basic hardening
app.use(helmet());

// JSON parsing (for future POST/PUT)
app.use(express.json({ limit: '1mb' }));

// Optional CORS (only needed if browser calls backend directly)
if (config.cors.enabled) {
  app.use(cors({ origin: config.cors.origin }));
  logger.info('CORS enabled for origin:', config.cors.origin);
}

// Keep query strings (including search terms and tokens) out of the log.
app.use((req, res, next) => {
  const start = Date.now();
  res.once('finish', () => {
    logger.request(req.method, req.originalUrl, res.statusCode, Date.now() - start);
  });
  next();
});

// Health
app.get('/health', (req, res) => res.json({ ok: true, service: 'bms-backend' }));

// Current user info (from reverse proxy headers)
app.get(`${config.apiBasePath}/me`, async (req, res) => {
  const base = getUserContextFromRequest(req);
  const publicBase = { ...base };
  delete publicBase.principalHeader;
  delete publicBase.forwardedUser;
  const hasIdentityHeader = Boolean(base?.samAccountName);
  if (!hasIdentityHeader) {
    res.json({ ...publicBase, identityResolved: false });
    return;
  }

  try {
    const identity = await getUserIdentityFromRequestContext(base);
    const selected = String(req.header('x-mandant') || '').trim().toLowerCase();
    const mandants = selected ? await getMandantsForIdentity(identity).catch(() => []) : [];
    const mandant = mandants.find(item => item.name.toLowerCase() === selected);
    res.json({
      ...publicBase,
      email: identity?.email || publicBase.email || null,
      shortCode: identity?.shortCode || null,
      personNumber: identity?.personNumber ?? null,
      mainCompanyId: identity?.mainCompanyId ?? null,
      userId: identity?.userId || null,
      identityResolved: true,
      executiveAccess: hasExecutiveAccess(identity),
      akiReadAccess: hasDelegatedAkiReadAccess(identity),
      features: pilotFeaturesForIdentity(identity, { mandant }),
    });
  } catch {
    res.json({ ...publicBase, identityResolved: false });
  }
});

// SQL diagnostics (temporary endpoint for rollout debugging)
app.get(`${config.apiBasePath}/sql-diagnostics`, async (req, res, next) => {
  try {
    const contextRows = await runSQLQuerySqlServer(
      config.sql.database,
      "SELECT DB_NAME() AS dbName, @@SERVERNAME AS serverName, SUSER_SNAME() AS loginName",
      []
    );
    const tablesRows = await runSQLQuerySqlServer(
      config.sql.database,
      `SELECT TABLE_SCHEMA AS [schema], TABLE_NAME AS [name]
       FROM INFORMATION_SCHEMA.TABLES
       WHERE TABLE_NAME LIKE '%Mandant%'
       ORDER BY TABLE_SCHEMA, TABLE_NAME`,
      []
    );
    const objectRows = await runSQLQuerySqlServer(
      config.sql.database,
      `SELECT
         OBJECT_ID(N'dbo.tblMandant') AS dbo_tblMandant,
         OBJECT_ID(N'dbo.tblMandanten') AS dbo_tblMandanten`,
      []
    );

    res.json({
      configured: {
        instance: config.sql.instance,
        database: config.sql.database,
        user: config.sql.user,
      },
      context: Array.isArray(contextRows) ? (contextRows[0] || null) : contextRows,
      objects: Array.isArray(objectRows) ? (objectRows[0] || null) : objectRows,
      mandantTables: tablesRows || [],
    });
  } catch (error) {
    next(error);
  }
});

// Routes
app.use(config.apiBasePath, mandantsRouter);
app.use(config.apiBasePath, customersRouter);
app.use(config.apiBasePath, customerCreationRouter);
app.use(config.apiBasePath, productsRouter);
app.use(config.apiBasePath, ordersRouter);
app.use(config.apiBasePath, tempOrdersRouter);
app.use(config.apiBasePath, tempOffersRouter);
app.use(config.apiBasePath, tempPurchaseOrdersRouter);
app.use(config.apiBasePath, optionsRouter);
app.use(config.apiBasePath, require('./routes/option-review.routes'));
app.use(config.apiBasePath, optionPurchasesRouter);
app.use(config.apiBasePath, deliveryCalendarRouter);
app.use(config.apiBasePath, timelineRouter);
app.use(config.apiBasePath, pushRouter);
app.use(config.apiBasePath, vlMailRouter);

// 404 + error
app.use(notFound);
app.use(errorHandler);

function startWorkers() {
  logger.info(`BMS backend listening on http://${config.host}:${config.port}${config.apiBasePath}`);
  startOrderMailOutboxWorker();
  startCreditLimitMailOutboxWorker();
  if (!config.localTest) startUnfinalizedOrderReminderWorker();
  startLinkedProcurementWorker(tempPurchaseOrdersRouter.finalizePurchase);
  startTempOrderReworkPushWorker();
  startVlCompletionMailWorker();
  if (!config.localTest) startDailyVlMailWorker();
  startPurchaseOrderMailWorker();
  startOptionOfferMailWorker();
  require('./db/option-review-mail').startReviewMailWorker();
  startOfferReplyNotifications();
  if (!config.localTest) startOfferErpWorker();
}

async function start() {
  let server = app;
  let local;
  if (config.localTest) {
    local = await require('./local-test-server').prepareLocalServer();
    server = express();
    local.authentication(server);
    server.use((req, res, next) => req.path.startsWith(config.apiBasePath + '/') ? app(req, res, next) : next());
    local.frontend(server);
  }
  server.listen(config.port, config.host, () => {
    local?.open();
    startWorkers();
  });
}
start().catch(error => { console.error(error.message); process.exit(1); });
