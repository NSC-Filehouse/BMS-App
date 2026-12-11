const { FRUPACK_MANDANT_IDS } = require('../frupack-membership');
const { isTestMandant } = require('../executive-access');
const { createHttpError } = require('../utils');
const { date, offerDate, offerExpiryRange, offerExpiryDate } = require('./values');
const { canSubmitBmsOffer } = require('./bms-offer-api');

const workdays = Object.freeze([1, 3, 5, 10, 14, 30]);

function defaultOfferDuration(companyId, issueDate) {
  const id = Number(companyId);
  if (id === 2) {
    const until = new Date(`${issueDate}T00:00:00Z`);
    until.setUTCDate(until.getUTCDate() + 30);
    return { durationWorkdays: null, durationUntil: until.toISOString().slice(0, 10) };
  }
  const days = FRUPACK_MANDANT_IDS.includes(id) ? 5 : [4, 5, 7, 9].includes(id) ? 10 : null;
  return { durationWorkdays: days, durationUntil: null };
}

function canSelectOfferDuration(database) {
  return isTestMandant(database) || canSubmitBmsOffer(database.shortName);
}

function offerDurationOptions(database) {
  if (!canSelectOfferDuration(database)) return null;
  const today = offerDate();
  return { workdays, initial: defaultOfferDuration(database.firmaId, today), ...offerExpiryRange(today) };
}

function normalizeOfferDuration(input, from) {
  const { durationWorkdays: days, durationUntil: until } = input;
  if (workdays.includes(days) && until == null) return { durationWorkdays: days, durationUntil: null };
  if (days == null && typeof until === 'string' && !until.startsWith('0000')) {
    return { durationWorkdays: null, durationUntil: offerExpiryDate(until, from) };
  }
  throw createHttpError(400, 'Bitte Werktage oder ein festes Datum auswählen.', { code: 'INVALID_OFFER' });
}

function selectedOfferDuration(database, input) {
  if (canSelectOfferDuration(database) && (input?.durationWorkdays != null || input?.durationUntil != null)) {
    return normalizeOfferDuration(input);
  }
  return null;
}

function resolveOfferDuration(database, issueDate, input, previous) {
  const selected = selectedOfferDuration(database, input);
  if (selected) return selected;
  if (previous) return { durationWorkdays: previous.durationWorkdays, durationUntil: date(previous.durationUntil) };
  return defaultOfferDuration(database.firmaId, issueDate);
}

module.exports = { offerDurationOptions, normalizeOfferDuration, selectedOfferDuration, resolveOfferDuration };
