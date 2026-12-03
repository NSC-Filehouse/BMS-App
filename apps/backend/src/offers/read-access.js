const { hasExecutiveAccess } = require('../executive-access');
const { AKI, matchesActiveIdentity, hasDelegatedAkiReadAccess } = require('../aki-read-access');
const { hasDocumentAccess } = require('../pilot-features');

const offerReadAccess = [
  AKI,
  { shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder' },
];

function canViewAllOffers({ userIdentity, database }) {
  return hasExecutiveAccess(userIdentity) || hasDelegatedAkiReadAccess(userIdentity)
    || canRollbackOwnOffer(userIdentity) || hasDocumentAccess(userIdentity, database);
}

function canEditAllOffers({ userIdentity, database }) {
  return hasExecutiveAccess(userIdentity) || (!database?.readOnly && hasDocumentAccess(userIdentity, database));
}

function canRollbackOwnOffer(identity) {
  return offerReadAccess.some(account => matchesActiveIdentity(identity, account));
}

module.exports = { canViewAllOffers, canEditAllOffers, canRollbackOwnOffer };
