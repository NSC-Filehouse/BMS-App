const { createHash } = require('node:crypto');
const { asyncHandler, createHttpError, sendEnvelope } = require('../utils');
const { requireMandant } = require('../middlewares/mandant.middleware');
const { requirePilotFeature } = require('../middlewares/pilot-feature.middleware');
const { resolveVlDatabase } = require('../vl-source');
const { loadCustomerOfferAudience, loadOfferContacts } = require('../options/customer-offers');
const { buildCustomerOfferSubmissions } = require('../options/offer-submission');
const { offerMailPreview } = require('../options/offer-documents');
const { stockOfferMailEnabled, queueOptionOffers } = require('../db/option-offer-outbox');
const { loadStockOfferPackaging } = require('../offers/erp-mail');
const { offerDurationOptions } = require('../offers/duration');
const { pilotFeaturesForIdentity } = require('../pilot-features');

module.exports = function registerProductOffers(router, loadProductDetail) {
  const path = '/products/:id/offer-customers';
  const gate = [requireMandant, requirePilotFeature('offers')];
  async function context(req, res, action = false) {
    const database = await resolveVlDatabase(req, req.query.vlMandantId);
    const foreign = Number(database.firmaId) !== Number(req.database.firmaId);
    if (action && foreign) throw createHttpError(403, 'Fremde VL-Mandanten sind nur lesbar.', { code: 'FOREIGN_VL_READ_ONLY' });
    const readOnly = foreign || Boolean(req.database.readOnly)
      || !pilotFeaturesForIdentity(req.userIdentity, { readOnly: false, mandant: req.database }).offers;
    if (action && typeof req.query.stockStorageId !== 'string') {
      throw createHttpError(400, 'Bitte die Lagerposition der VL angeben.');
    }
    const item = await loadProductDetail(req, database, { includeStockOfferCost: !readOnly });
    const stockPositionKey = item.beNumber
      ? createHash('sha256').update(JSON.stringify([item.beNumber.toUpperCase(), item.storageId.toUpperCase()])).digest('hex')
      : undefined;
    const loadAudience = options => loadCustomerOfferAudience(database, req.userIdentity, item, stockPositionKey, { group: !action, ...options });
    res.set('Cache-Control', 'private, no-store');
    return { database, item, readOnly: readOnly || Boolean(req.database.readOnly) || !stockPositionKey, stockPositionKey, loadAudience };
  }

  router.get(path, ...gate, asyncHandler(async (req, res) => {
    const { database, item, readOnly, loadAudience } = await context(req, res);
    const remainingKg = item.unit.trim().toLowerCase() === 'kg' ? item.availableAmount : 0;
    const [audience, sendEnabled, packaging] = await Promise.all([
      loadAudience(),
      !readOnly && remainingKg > 0 && stockOfferMailEnabled(req.database),
      !readOnly && remainingKg > 0 ? loadStockOfferPackaging(database, item.beNumber) : '',
    ]);
    sendEnvelope(res, { data: {
      ...audience, readOnly, remainingKg, pricePerTonne: item.stockCostPerTonne, packaging, sendEnabled,
      duration: offerDurationOptions(req.database),
    } });
  }));

  router.get(`${path}/new-customers`, ...gate, asyncHandler(async (req, res) => {
    const { readOnly, loadAudience } = await context(req, res, true);
    if (readOnly) throw createHttpError(403, 'Diese Funktion ist nur mit Schreibzugriff verfügbar.');
    const { customers } = await loadAudience({ newCustomerSearch: req.query.q ?? '' });
    sendEnvelope(res, { data: customers });
  }));

  router.get(`${path}/contacts/:customerId`, ...gate, asyncHandler(async (req, res) => {
    const { readOnly, loadAudience } = await context(req, res, true);
    const newCustomers = req.query.newCustomers === '1';
    if (newCustomers && readOnly) throw createHttpError(403, 'Diese Funktion ist nur mit Schreibzugriff verfügbar.');
    const { customers } = await loadAudience(newCustomers ? { newCustomerIds: [req.params.customerId] } : undefined);
    const customer = customers.find(row => row.id === req.params.customerId);
    if (!customer) throw createHttpError(404, 'Kunde nicht gefunden.', { code: 'OPTION_OFFER_CUSTOMER_UNAVAILABLE' });
    const contacts = await loadOfferContacts(req.database, [customer.id]);
    sendEnvelope(res, { data: contacts.map(({ id, name, position, ranking, email }) => ({
      id, name, position, ranking, hasEmail: Boolean(email),
    })) });
  }));

  router.get(`${path}/pickup-locations`, ...gate, asyncHandler(async (req, res) => {
    const { item } = await context(req, res, true);
    sendEnvelope(res, { data: item.warehouse ? [item.warehouse] : [] });
  }));

  async function prepareStockOffers(req, res) {
    if (!await stockOfferMailEnabled(req.database)) {
      throw createHttpError(503, 'Der Versand von Artikelangeboten ist noch nicht freigegeben.', { code: 'OPTION_OFFER_SEND_DISABLED' });
    }
    const { item, stockPositionKey, readOnly, loadAudience } = await context(req, res, true);
    const remainingKg = item.unit.trim().toLowerCase() === 'kg' ? item.availableAmount : 0;
    if (readOnly || !(remainingKg > 0)) throw createHttpError(422, 'Für diese VL-Position steht keine Angebotsmenge zur Verfügung.');
    return buildCustomerOfferSubmissions(req, {
      stockPositionKey, remainingKg, stockOrderPosition: item.beNumber, stockStorageId: item.storageId,
      pricePerTonne: item.stockCostPerTonne,
    }, loadAudience);
  }

  router.post(`${path}/mail-preview`, ...gate, asyncHandler(async (req, res) => {
    const submissions = await prepareStockOffers(req, res);
    sendEnvelope(res, { data: submissions.map(offer => offerMailPreview(offer)) });
  }));

  router.post(`${path}/send`, ...gate, asyncHandler(async (req, res) => {
    const submissions = await prepareStockOffers(req, res);
    await queueOptionOffers(req.database, submissions);
    sendEnvelope(res, { status: 202, data: { customers: submissions.map(item => item.customerId) } });
  }));
};
