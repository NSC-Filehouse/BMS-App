const config = require('./config');
const { isFrupackEmployee } = require('./frupack-membership');
const { hasExecutiveAccess } = require('./executive-access');
const { AKI, PBO, KMU, matchesActiveIdentity, hasDelegatedAkiReadAccess } = require('./aki-read-access');

// These identities are resolved from the active FX employee record using the
// SSO SAM account. Matching all fields avoids granting access to a reused code.
const OFFER_ORDER_USER = { shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder' };
const PILOT_USERS = [
  AKI,
  { shortCode: 'MFR', personNumber: 130, userId: 'm.frank' },
  OFFER_ORDER_USER,
];

function hasDocumentAccess(identity, mandant) {
  return identity?.active === true
    && Number(mandant?.firmaId) > 0
    && Number(identity.mainCompanyId) === Number(mandant.firmaId)
    && config.featureFlags.documentMandants.includes(mandant.shortName);
}

function canBuyForeignStock(identity, mandant) {
  return mandant?.firmaId != null && !mandant.readOnly
    && (config.localTest || (Number(mandant.firmaId) === 0 && String(mandant.shortName || '').toUpperCase() === 'TES'))
    && PILOT_USERS.some(account => matchesActiveIdentity(identity, account));
}

function pilotFeaturesForIdentity(identity, { readOnly = true, mandant } = {}) {
  const matches = account => matchesActiveIdentity(identity, account);
  const enabled = hasExecutiveAccess(identity) || PILOT_USERS.some(matches);
  const akiReadAccess = readOnly && hasDelegatedAkiReadAccess(identity);
  const visibleFeatures = enabled || akiReadAccess;
  const purchasingEnabled = enabled || matches(KMU) || matches(PBO);
  const orderPurchasingEnabled = PILOT_USERS.some(matches) || matches(KMU);
  const documentAccess = hasDocumentAccess(identity, mandant) && (readOnly || !mandant.readOnly);
  return {
    ...(canBuyForeignStock(identity, mandant) && { foreignStockPurchase: true }),
    offers: visibleFeatures || orderPurchasingEnabled || (documentAccess && (readOnly || Boolean(identity.shortCode))),
    offerToOrder: orderPurchasingEnabled,
    linkedProcurement: orderPurchasingEnabled,
    purchaseOrders: purchasingEnabled || akiReadAccess || documentAccess,
    options: purchasingEnabled || akiReadAccess || documentAccess,
    optionsVlPreview: visibleFeatures,
    vlRedesign: matches(AKI) || matches(OFFER_ORDER_USER),
    forecast: visibleFeatures,
    frupackGroupVl: visibleFeatures || isFrupackEmployee(identity),
  };
}

function canReadProcurement(identity) {
  return pilotFeaturesForIdentity(identity).linkedProcurement || hasDelegatedAkiReadAccess(identity);
}

function optionSourceMandant(identity, mandant) {
  // The existing purchasing pilot can maintain shared sources across mandants.
  return pilotFeaturesForIdentity(identity, { readOnly: false }).options ? null : Number(mandant.firmaId);
}

module.exports = { pilotFeaturesForIdentity, canReadProcurement, canBuyForeignStock, hasDocumentAccess, optionSourceMandant };
