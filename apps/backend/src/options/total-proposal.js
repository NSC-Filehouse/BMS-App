const { createHash } = require('node:crypto');
const { MailServiceClient } = require('@filehouse/mailservice-client');
const config = require('../config');
const { createHttpError } = require('../utils');
const { singleEmail } = require('./offer-documents');
const { optionPriceNeedsReview } = require('./price-plausibility');
const { openTotalForm } = require('./total-form');

const invalid = message => createHttpError(422, message);
const stale = () => createHttpError(409, 'Die Option oder der Benutzer hat sich geändert. Bitte die Gegenoption erneut öffnen.');
const mailEnabled = () => !config.localTest && config.mailService.enabled && Boolean(config.mailService.baseAddress && config.mailService.apiKey);
// The shared option pool does not identify which company owns a Total account.
const FRU = 3;
const FRU_TOTAL_ACCOUNT = '80102169';

function eligibleTotalOffer(offer, database) {
  return offer?.supplierKey === 'totalenergies' && Boolean(offer.externalOfferNo && offer.hasSourceFile)
    && !offer.isDemo && !database.readOnly && Number(database.firmaId) === FRU && Number(offer.sourceMandantId) === FRU;
}

function creatorAddress(identity) {
  const address = singleEmail(identity?.email).toLowerCase();
  if (!identity?.active || !identity.shortCode || !address || /@(?:[\w.-]+\.)?totalenergies\.com$/.test(address)) {
    throw invalid('Für Ihren Außendienst-Zugang fehlt eine eindeutige eigene Mailadresse.');
  }
  return address;
}

async function prepareTotalProposal(offer, source, database, identity, today) {
  if (!eligibleTotalOffer(offer, database) || source.supplierKey !== 'totalenergies' || source.reviewStatus !== 'approved') {
    throw invalid('Für diese Option ist kein Total-Gegenangebot verfügbar.');
  }
  const recipient = creatorAddress(identity);
  const form = await openTotalForm(source.content);
  const { terms } = form;
  if (form.buyerNumber !== FRU_TOTAL_ACCOUNT || form.buyerNumber !== source.buyerNumber) {
    throw invalid('Das Käuferkonto im Total-Formular passt nicht zum Mandanten.');
  }
  if (terms.deadline < today) throw invalid('Die Angebotsfrist im Total-Formular ist abgelaufen.');
  if (terms.reference !== source.reference || terms.reference !== offer.externalOfferNo
      || terms.lines.length !== offer.positions.length) throw stale();
  // Never rely on the current UI position or on the order in which the reader imported rows.
  const positions = new Map(offer.positions.map(p => [p.batchNo, p]));
  const lines = terms.lines.map(line => {
    const position = positions.get(line.batch);
    if (!position || !line.batch || position.articleName !== line.material || position.currency !== 'EUR'
        || position.pricePerTonne !== line.price || position.offeredKg !== line.kg || position.remainingKg == null) throw stale();
    positions.delete(line.batch);
    return { ...line, remainingKg: Math.floor(position.remainingKg) };
  });
  const lastDay = new Date(Date.parse(terms.month + '-01T00:00:00Z'));
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  const maxDate = lastDay.toISOString().slice(0, 10);
  if (maxDate < today) throw invalid('Der Angebotsmonat ist bereits abgelaufen.');
  if (!lines.some(line => line.remainingKg > 0)) throw invalid('Für diese Total-Referenz ist keine Restmenge mehr verfügbar.');
  const data = { ...terms, lines, recipient, today, maxDate, mailEnabled: mailEnabled() };
  const version = createHash('sha256').update(JSON.stringify([offer.id, identity.shortCode, form.sourceHash, data])).digest('hex');
  return { form, data: { ...data, version } };
}

function validateProposal(data, input) {
  if (input?.version !== data.version) throw stale();
  const { incoterm, destination, date, comment, lines } = input;
  if (!Array.isArray(lines) || lines.length !== data.lines.length) throw stale();
  if (!data.incoterms.includes(incoterm) || !(data.destinations.includes(destination) || (incoterm === 'FCA' && destination === ''))) {
    throw invalid('Bitte eine gültige Lieferbedingung und einen Warenempfänger auswählen.');
  }
  if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || date < data.today || date > data.maxDate
    || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw invalid('Bitte ein gültiges Lade- oder Lieferdatum bis zum Ende des Angebotsmonats wählen.');
  }
  if (typeof comment !== 'string' || comment.length > 250 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(comment)) throw invalid('Ungültiger Kommentar.');
  const prices = new Map();
  let changed = incoterm !== data.incoterm;
  const requested = data.lines.map((line, index) => {
    const item = lines[index];
    if (item?.item !== line.item || typeof item.selected !== 'boolean') throw stale();
    if (!item.selected) {
      changed = true;
      return { kg: 0, price: 0 };
    }
    const { kg, price } = item;
    if (!Number.isSafeInteger(kg) || kg <= 0 || kg > line.remainingKg || kg > line.kg) {
      throw invalid('Bitte eine verfügbare Menge in ganzen kg pro Charge angeben.');
    }
    if (!Number.isFinite(price) || price <= 0 || optionPriceNeedsReview(price) || Number(price.toFixed(2)) !== price) {
      throw invalid('Bitte einen gültigen Preis in EUR/t mit maximal zwei Nachkommastellen angeben.');
    }
    if (prices.has(line.material) && prices.get(line.material) !== price) throw invalid('Für dasselbe Material muss der Preis übereinstimmen.');
    prices.set(line.material, price);
    if (kg !== line.kg || price !== line.price) changed = true;
    return { kg, price };
  });
  if (!prices.size) throw invalid('Bitte mindestens eine Charge auswählen.');
  if (!changed) throw invalid('Eine unveränderte Annahme ist nicht möglich. Bitte Menge, Preis oder Incoterm ändern.');
  return { incoterm, destination, date, comment: comment.trim(), lines: requested };
}

async function submitTotalTest({ data, form }, input, identity, client = null) {
  if (input?.confirmed !== true) throw invalid('Bitte das Gegenangebot zuerst bestätigen.');
  if (!mailEnabled()) throw createHttpError(503, 'Der Mailversand ist in dieser Umgebung deaktiviert.');
  const recipient = creatorAddress(identity);
  if (recipient !== data.recipient || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input.requestId)) throw stale();
  const proposal = validateProposal(data, input);
  const content = await form.render(proposal);
  const clientMessageId = 'bms-app:total-test:' + createHash('sha256')
    .update(JSON.stringify([data.version, input.requestId, proposal])).digest('hex');
  // No configurable external mode, copy recipients, EWS fallback or deferred supplier delivery.
  const request = {
    clientMessageId, to: [{ address: recipient }], subject: '[TEST] ' + form.subject, isBodyHtml: false,
    body: 'Test der Gegenoption ' + data.reference + '. Nur Sie erhalten diese Mail. Es wurde nichts an TotalEnergies gesendet.\n'
      + 'Bitte das Formular in Adobe Acrobat Reader prüfen und nicht weiterleiten.\n\n'
      + data.lines.flatMap((line, i) => {
        const { kg, price } = proposal.lines[i];
        return kg ? [line.material + ' · ' + line.batch + ' · ' + kg + ' kg · ' + price.toFixed(2) + ' EUR/t'] : [];
      }).join('\n') + '\n' + [proposal.incoterm, proposal.destination, proposal.date].filter(Boolean).join(' · ')
      + (proposal.comment ? '\n' + proposal.comment : ''),
    attachments: [{ fileName: 'Offer ' + data.reference + '.pdf', contentType: 'application/pdf', content }],
  };
  let result;
  try {
    result = await (client || new MailServiceClient(config.mailService)).submitMail(request);
  } catch {
    throw createHttpError(502, 'Versandstatus unklar. Bitte zuerst das eigene Postfach prüfen.');
  }
  if (!result?.id || ['failed', 'rejected', 'cancelled', 'canceled'].includes(String(result.status).toLowerCase())) {
    throw createHttpError(502, 'Der MailService hat die Testmail nicht bestätigt.');
  }
  return { recipient, reference: data.reference };
}

module.exports = { eligibleTotalOffer, prepareTotalProposal, validateProposal, submitTotalTest };
