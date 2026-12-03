const { hasExecutiveAccess } = require('../executive-access');
const { AKI, matchesActiveIdentity, hasDelegatedAkiReadAccess } = require('../aki-read-access');

const offerReadAccess = [
  AKI,
  { shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder' },
];

function canViewAllOffers({ userIdentity }) {
  return hasExecutiveAccess(userIdentity) || hasDelegatedAkiReadAccess(userIdentity)
    || canRollbackOwnOffer(userIdentity);
}

function canRollbackOwnOffer(identity) {
  return offerReadAccess.some(account => matchesActiveIdentity(identity, account));
}

module.exports = { canViewAllOffers, canRollbackOwnOffer };
