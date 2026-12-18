const config = require('./config');
const { isFrupackEmployee } = require('./frupack-membership');
const { hasExecutiveAccess } = require('./executive-access');
const { AKI, PBO, KMU, matchesActiveIdentity, hasDelegatedAkiReadAccess } = require('./aki-read-access');

// These identities are resolved from the active FX employee record using the
// SSO SAM account. Matching all fields avoids granting access to a reused code.
const OFFER_ORDER_USER = { shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder' };
const MFR = { shortCode: 'MFR', personNumber: 130, userId: 'm.frank' };
const PILOT_USERS = [AKI, MFR, OFFER_ORDER_USER];

const REVIEW_MAIL_USERS = [PBO, KMU, { shortCode: 'TBR', personNumber: 213, userId: 'techen' }];
function canReviewOptions(identity) {
  return [AKI, MFR, OFFER_ORDER_USER, ...REVIEW_MAIL_USERS].some(account => matchesActiveIdentity(identity, account));
}

function isOwnMandant(identity, mandant) {
  return identity?.active === true
    && Number(mandant?.firmaId) > 0
    && Number(identity.mainCompanyId) === Number(mandant.firmaId);
}

function hasOwnProcurementAccess(identity, mandant) {
  return isOwnMandant(identity, mandant) && !mandant.readOnly && Boolean(identity.shortCode?.trim())
    && ((Number(mandant.firmaId) === 3 && mandant.shortName === 'FRU')
      || (Number(mandant.firmaId) === 5 && mandant.shortName === 'POL'))
    && config.featureFlags.linkedProcurementMandants.includes(mandant.shortName);
}

function hasDocumentAccess(identity, mandant) {
  // The linked workflow also needs offers, options and purchases on older FRU-only installations.
  return isOwnMandant(identity, mandant) && (config.featureFlags.documentMandants.includes(mandant.shortName)
    || hasOwnProcurementAccess(identity, mandant));
}

function canBuyForeignStock(identity, mandant) {
  return config.localTest === true && mandant?.firmaId != null && !mandant.readOnly
    && PILOT_USERS.some(account => matchesActiveIdentity(identity, account));
}

function pilotFeaturesForIdentity(identity, { readOnly = true, mandant } = {}) {
  const matches = account => matchesActiveIdentity(identity, account);
  const pilot = PILOT_USERS.some(matches);
  const review = canReviewOptions(identity);
  const enabled = hasExecutiveAccess(identity) || pilot;
  const akiReadAccess = readOnly && hasDelegatedAkiReadAccess(identity);
  const visibleFeatures = enabled || akiReadAccess;
  const orderPurchasingEnabled = pilot || matches(KMU) || matches(PBO) || hasOwnProcurementAccess(identity, mandant);
  const purchasingEnabled = enabled || orderPurchasingEnabled;
  const documentAccess = hasDocumentAccess(identity, mandant) && (readOnly || !mandant.readOnly);
  return {
    ...(canBuyForeignStock(identity, mandant) && { foreignStockPurchase: true }),
    offers: visibleFeatures || orderPurchasingEnabled || (documentAccess && (readOnly || Boolean(identity.shortCode))),
    offerToOrder: orderPurchasingEnabled,
    linkedProcurement: orderPurchasingEnabled,
    purchaseOrders: purchasingEnabled || akiReadAccess || documentAccess,
    ...(review && { optionReview: true }),
    options: (readOnly && review) || purchasingEnabled || akiReadAccess || documentAccess,
    optionsVlPreview: visibleFeatures,
    vlRedesign: matches(AKI) || matches(OFFER_ORDER_USER),
    forecast: visibleFeatures,
    frupackGroupVl: visibleFeatures || isFrupackEmployee(identity),
  };
}

function canReadProcurement(identity, mandant) {
  return pilotFeaturesForIdentity(identity, { mandant }).linkedProcurement || hasDelegatedAkiReadAccess(identity);
}

function optionSourceMandant(identity, mandant) {
  // The existing purchasing pilot can maintain shared sources across mandants.
  return pilotFeaturesForIdentity(identity, { readOnly: false }).options ? null : Number(mandant.firmaId);
}

module.exports = { canReviewOptions, REVIEW_MAIL_USERS, pilotFeaturesForIdentity, canReadProcurement, canBuyForeignStock, hasDocumentAccess, optionSourceMandant };
