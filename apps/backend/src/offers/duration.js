const { FRUPACK_MANDANT_IDS } = require('../frupack-membership');
const { createHttpError } = require('../utils');
const { date, offerDate } = require('./values');

const workdays = Object.freeze([1, 3, 5, 10, 14, 30]);
// Enable selection only once the MAJA request and PDF support the customer deadline.
const selectionEnabled = false;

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

function offerDurationOptions(companyId) {
  return selectionEnabled ? { workdays, initial: defaultOfferDuration(companyId, offerDate()) } : null;
}

function normalizeOfferDuration(input) {
  const { durationWorkdays: days, durationUntil: until } = input;
  if (workdays.includes(days) && until == null) return { durationWorkdays: days, durationUntil: null };
  if (days == null && typeof until === 'string' && !until.startsWith('0000')) {
    return { durationWorkdays: null, durationUntil: date(until, true) };
  }
  throw createHttpError(400, 'Bitte Werktage oder ein festes Datum auswählen.', { code: 'INVALID_OFFER' });
}

function selectedOfferDuration(input) {
  if (selectionEnabled && (input?.durationWorkdays != null || input?.durationUntil != null)) {
    return normalizeOfferDuration(input);
  }
  return null;
}

function resolveOfferDuration(companyId, issueDate, input, previous) {
  const selected = selectedOfferDuration(input);
  if (selected) return selected;
  if (previous) return { durationWorkdays: previous.durationWorkdays, durationUntil: date(previous.durationUntil) };
  return defaultOfferDuration(companyId, issueDate);
}

module.exports = { offerDurationOptions, normalizeOfferDuration, selectedOfferDuration, resolveOfferDuration };
