const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config');
const { canBuyForeignStock, canReadProcurement, optionSourceMandant, pilotFeaturesForIdentity } = require('../src/pilot-features');
const { canViewAllOffers, canEditAllOffers, canRollbackOwnOffer } = require('../src/offers/read-access');

test('pilot features belong to the three verified employee identities', () => {
  for (const [shortCode, personNumber, userId] of [
    ['AKI', 1, 'Kimaz'], ['MFR', 130, 'M.Frank'], ['NSC', 227, 'n.schroeder'],
  ]) {
    assert.deepEqual(pilotFeaturesForIdentity({ shortCode, personNumber, userId, active: true }), {
      offers: true, offerToOrder: true, linkedProcurement: true, purchaseOrders: true, options: true, optionReview: true, optionsVlPreview: true,
      vlRedesign: shortCode === 'NSC' || shortCode === 'AKI', forecast: true, frupackGroupVl: true,
    });
  }
});

test('foreign-stock purchasing is restricted to the local test mode', () => {
  const identity = { shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder', active: true };
  const frupack = { firmaId: 3, shortName: 'FRU' };
  const tes = { firmaId: 0, shortName: 'TES' };
  const previous = config.localTest;
  try {
    config.localTest = false;
    assert.equal(canBuyForeignStock(identity, tes), false);
    assert.equal(pilotFeaturesForIdentity(identity, { mandant: tes }).foreignStockPurchase, undefined);
    config.localTest = true;
    assert.equal(pilotFeaturesForIdentity(identity, { mandant: frupack }).foreignStockPurchase, true);
    assert.equal(canBuyForeignStock({ shortCode: 'PBO', personNumber: 81, userId: 'bohmbach', active: true }, frupack), false);
    assert.equal(canBuyForeignStock(identity, { ...frupack, readOnly: true }), false);
    assert.equal(canBuyForeignStock({ ...identity, active: false }, frupack), false);
  } finally {
    if (previous === undefined) delete config.localTest;
    else config.localTest = previous;
  }
});

test('PBO and KMU can convert offers and link purchases without joining the VL redesign pilot', () => {
  const aki = { shortCode: 'AKI', personNumber: 1, userId: 'kimaz', active: true };
  const pbo = { shortCode: 'PBO', personNumber: 81, userId: 'bohmbach', active: true, mainCompanyId: 3 };
  const kmu = { shortCode: 'KMU', personNumber: 126, userId: 'musah', active: true, mainCompanyId: 3 };
  const expected = { ...pilotFeaturesForIdentity(aki), vlRedesign: false };
  for (const identity of [pbo, kmu]) {
    assert.deepEqual(pilotFeaturesForIdentity(identity), expected);
    assert.deepEqual(pilotFeaturesForIdentity(identity, { readOnly: false }), {
      ...expected, optionsVlPreview: false, forecast: false,
    });
  }
});

test('a matching short code alone never opens pilot features', () => {
  for (const identity of [
    { shortCode: 'AKI', personNumber: 999, userId: 'other', active: true },
    { shortCode: 'AKI', personNumber: 1, userId: 'other', active: true },
    { shortCode: 'AKI', personNumber: 999, userId: 'kimaz', active: true },
    { shortCode: 'AKI', personNumber: 1, userId: 'kimaz', active: false },
    { shortCode: 'MFR', personNumber: 130, userId: 'other', active: true },
    { shortCode: 'NSC', personNumber: 228, userId: 'n.schroeder', active: true },
    { shortCode: 'NSC', personNumber: 227, userId: 'other', active: true },
    { shortCode: 'NSC', personNumber: 227, userId: 'n.schroeder', active: false },
    { shortCode: 'OTHER', personNumber: 227, userId: 'n.schroeder', active: true },
    { shortCode: 'PBO', personNumber: 81, userId: 'other', active: true },
    { shortCode: 'PBO', personNumber: 82, userId: 'bohmbach', active: true },
    { shortCode: 'PBO', personNumber: 81, userId: 'bohmbach', active: false },
    { shortCode: 'KMU', personNumber: 127, userId: 'musah', active: true },
    { shortCode: 'KMU', personNumber: 126, userId: 'other', active: true },
    { shortCode: 'KMU', personNumber: 126, userId: 'musah', active: false },
    null,
  ]) {
    assert.deepEqual(pilotFeaturesForIdentity(identity), {
      offers: false, offerToOrder: false, linkedProcurement: false, purchaseOrders: false, options: false, optionsVlPreview: false,
      vlRedesign: false, forecast: false, frupackGroupVl: false,
    });
  }
});

test('active employees of every Frupack company receive group VL without other pilot features', () => {
  for (const mainCompanyId of [3, 10, 11, 12, 19]) {
    assert.deepEqual(pilotFeaturesForIdentity({ mainCompanyId, shortCode: 'TST', active: true }), {
      offers: false, offerToOrder: false, linkedProcurement: false, purchaseOrders: false, options: false, optionsVlPreview: false,
      vlRedesign: false, forecast: false, frupackGroupVl: true,
    });
    assert.equal(pilotFeaturesForIdentity({ mainCompanyId, active: false }).frupackGroupVl, false);
  }
  for (const mainCompanyId of [null, undefined, '', 0, 2, 9, 99]) {
    assert.equal(pilotFeaturesForIdentity({ mainCompanyId, active: true }).frupackGroupVl, false);
  }
});

test('ordinary FRU and POL employees can work with documents only in their own active mandant', () => {
  const identity = { active: true, mainCompanyId: 3, shortCode: 'TEST' };
  const polymer = { ...identity, mainCompanyId: 5 };
  const pol = { firmaId: 5, shortName: 'POL' };
  const fru = { firmaId: 3, shortName: 'FRU' };
  const pla = { firmaId: 2, shortName: 'PLA' };
  for (const [user, mandant, allowed] of [
    [identity, fru, true],
    [polymer, pol, true],
    [polymer, fru, false],
    [identity, pol, false],
    [{ ...polymer, active: false }, pol, false],
    [identity, pla, false],
    [identity, undefined, false],
    [{ ...identity, active: false }, fru, false],
    [{ ...identity, mainCompanyId: 19 }, fru, false],
    [{ ...identity, mainCompanyId: 2 }, pla, false],
  ]) {
    const features = pilotFeaturesForIdentity(user, { mandant, readOnly: false });
    assert.equal(features.offers, allowed);
    assert.equal(features.purchaseOrders, allowed);
    assert.equal(features.options, allowed);
    assert.equal(features.offerToOrder, allowed);
    assert.equal(features.linkedProcurement, allowed);
    assert.equal(canReadProcurement(user, mandant), allowed);
    assert.equal(features.optionReview, undefined);
    assert.equal(features.foreignStockPurchase, undefined);
    assert.equal(canViewAllOffers({ userIdentity: user, database: mandant }), allowed);
    assert.equal(canEditAllOffers({ userIdentity: user, database: mandant }), allowed);
    assert.equal(canRollbackOwnOffer(user), false);
  }
  for (const [user, mandant] of [[identity, fru], [polymer, pol]]) {
    const readOnly = { ...mandant, readOnly: true };
    assert.equal(pilotFeaturesForIdentity(user, { mandant: readOnly }).linkedProcurement, false);
    assert.equal(pilotFeaturesForIdentity(user, { mandant: readOnly }).offerToOrder, false);
    assert.equal(pilotFeaturesForIdentity({ ...user, shortCode: ' ' }, { mandant }).linkedProcurement, false);
    assert.equal(optionSourceMandant(user, mandant), mandant.firmaId);
    assert.equal(pilotFeaturesForIdentity(user, { mandant: readOnly }).offers, true);
    assert.equal(pilotFeaturesForIdentity(user, { mandant: readOnly, readOnly: false }).offers, false);
    assert.equal(canEditAllOffers({ userIdentity: user, database: readOnly }), false);
    assert.equal(pilotFeaturesForIdentity({ ...user, shortCode: null }, { mandant, readOnly: false }).offers, false);
  }
});

test('POL procurement includes the required documents on a legacy FRU installation and can be disabled separately', t => {
  const { featureFlags } = config;
  t.after(() => { config.featureFlags = featureFlags; });
  config.featureFlags = { ...featureFlags, documentMandants: ['FRU'] };
  const user = { active: true, mainCompanyId: 5, shortCode: 'AD' };
  const mandant = { firmaId: 5, shortName: 'POL' };
  for (const readOnly of [true, false]) {
    const features = pilotFeaturesForIdentity(user, { mandant, readOnly });
    for (const name of ['offers', 'purchaseOrders', 'options', 'offerToOrder', 'linkedProcurement']) {
      assert.equal(features[name], true, name);
    }
  }
  assert.equal(pilotFeaturesForIdentity(user, { mandant: { ...mandant, shortName: 'FRU' } }).linkedProcurement, false);
  config.featureFlags.linkedProcurementMandants = ['FRU'];
  assert.equal(pilotFeaturesForIdentity(user, { mandant }).linkedProcurement, false);
  assert.equal(pilotFeaturesForIdentity(user, { mandant }).offers, false);
  config.featureFlags.documentMandants = ['FRU', 'POL'];
  assert.equal(pilotFeaturesForIdentity(user, { mandant }).offers, true);
  assert.equal(pilotFeaturesForIdentity(user, { mandant }).offerToOrder, false);
});
