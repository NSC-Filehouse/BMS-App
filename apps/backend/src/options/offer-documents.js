const config = require('../config');
const { nsc } = require('../local-test-policy');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { normalizeCountryCode } = require('../delivery-calendar');
const { offerXml } = require('../offers/quotation-xml');
const { date } = require('../offers/values');
const { createHttpError } = require('../utils');

const escapeMarkup = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const fileLabel = value => String(value).replace(/[^a-z0-9_.-]/gi, '_').slice(0, 100);

// Positions of the reserved seller name line in the matching PDF templates, in PDF points.
const termsTemplates = Object.fromEntries(Object.entries({
  de: { fileName: 'AGB Deutsch Rechtsstand 09-07-2026.pdf', x: 73.704, y: 676.18 },
  en: { fileName: 'AGB English Rechtsstand 09-07-2026.pdf', x: 72.024, y: 691.78 },
}).map(([language, { fileName, x, y }]) => [language, {
  fileName,
  x, y,
  bytes: readFileSync(join(__dirname, '../../assets/offer-terms', fileName)),
}]));

async function offerTermsAttachment(offer) {
  // Offers queued before the country was included store the ERP country on the final address line.
  const country = offer.customerCountry ?? String(offer.header?.customerAddress ?? '').trim().split(/\r\n|\n|\r/).at(-1);
  const { fileName, bytes, x, y } = termsTemplates[normalizeCountryCode(country) === 'DE' ? 'de' : 'en'];
  const sellerName = String(offer.seller?.name ?? '').trim();
  if (!sellerName) throw new Error('Der Firmenname für die AGB fehlt.');
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const [page] = pdf.getPages();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const maxSize = 11.04;
  const width = page.getWidth() - 2 * x;
  const size = Math.min(maxSize, maxSize * width / font.widthOfTextAtSize(sellerName, maxSize));
  page.drawText(sellerName, { x, y, font, size });
  return { fileName, contentType: 'application/pdf', content: Buffer.from(await pdf.save()) };
}

function singleEmail(value) {
  const email = String(value || '').trim();
  return email.length <= 320 && /^[\w.!#$%&'*+/=^_\x60{|}~-]+@[a-z\d.-]+\.[a-z\d]+$/i.test(email) ? email : '';
}

function responseLinks(offer, number, sender) {
  const en = offer.language === 'en';
  const replyAddress = config.localTest ? nsc.email : singleEmail(offer.testReply?.address || offer.replyAddress);
  const marker = offer.testReply?.marker;
  const address = encodeURIComponent(replyAddress || sender).replace('%40', '@');
  const cc = replyAddress && !config.localTest ? `cc=${encodeURIComponent(sender)}&` : '';
  const mailto = (subject, body) =>
    `mailto:${address}?${cc}subject=${encodeURIComponent(marker ? `${marker} ${subject}` : subject)}&body=${encodeURIComponent(body)}`;
  const decline = en ? 'Offer not of interest' : 'Angebot nicht interessant';
  return {
    request: en ? 'We would appreciate a prompt reply.' : 'Wir bitten um kurzfristige Rückantwort.',
    fallback: marker ? (en
      ? `For a manual test reply, write to ${replyAddress} and keep ${marker} and ${number} in the subject.`
      : `Für eine manuelle Testantwort schreiben Sie an ${replyAddress}. Lassen Sie ${marker} und ${number} im Betreff.`) : replyAddress ? (en
      ? `You can also write to ${replyAddress} and quote ${number}.`
      : `Sie können auch an ${replyAddress} schreiben. Bitte nennen Sie ${number}.`) : en
      ? `If an action does not open a draft, please reply to this email and quote ${number}.`
      : `Falls sich kein Entwurf öffnet, antworten Sie bitte direkt auf diese E-Mail und nennen Sie ${number}.`,
    actions: [
      { label: en ? 'Accept offer' : 'Angebot annehmen', url: mailto(`${number} - ${en ? 'Offer accepted' : 'Angebot angenommen'}`, en
        ? `Thank you for your offer ${number}. We accept this offer.`
        : `Vielen Dank für Ihr Angebot ${number}. Wir nehmen das Angebot an.`) },
      { label: decline, url: mailto(`${number} - ${decline}`, en
        ? `Thank you for offer ${number}. It is not of interest to us at this time.`
        : `Vielen Dank für Ihr Angebot ${number}. Das Angebot ist für uns derzeit nicht interessant.`) },
    ],
  };
}

const offerWeekday = new Intl.DateTimeFormat('de-DE', { weekday: 'long', timeZone: 'Europe/Berlin' });
const englishNonBindingNotice = 'This offer is made without engagement.';
const weekdayGreetings = {
  Montag: 'ich hoffe, Sie haben einen guten Start in die Woche.',
  Mittwoch: 'ich hoffe, Ihre Woche ist bisher gut verlaufen.',
  Freitag: 'ich hoffe, Sie haben schon ein paar schöne Pläne fürs Wochenende.',
};

function germanOfferSalutation(offer) {
  // Older queued offers only contain the combined display name.
  const legacy = /^(Herrn?|Frau)\s+(.+)$/i.exec(String(offer.contactName ?? '').trim());
  const salutation = String(offer.contactSalutation ?? legacy?.[1] ?? '').trim().toLowerCase();
  const name = String(offer.contactLastName ?? legacy?.[2] ?? '').trim();
  if (name && salutation === 'frau') return `Sehr geehrte Frau ${name},`;
  if (name && (salutation === 'herr' || salutation === 'herrn')) return `Sehr geehrter Herr ${name},`;
  return 'Sehr geehrte Damen und Herren,';
}

function offerValidityNotice(offer) {
  const { confirmedValidityText, durationWorkdays, durationUntil } = offer.header ?? {};
  if (offer.erpApi) return String(confirmedValidityText ?? '').trim();
  const en = offer.language === 'en';
  if (durationUntil) {
    const formatted = new Intl.DateTimeFormat(en ? 'en-GB' : 'de-DE', {
      timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric',
    }).format(new Date(`${date(durationUntil)}T00:00:00Z`));
    return en ? `This offer is valid up to and including ${formatted}.`
      : `Dieses Angebot ist bis einschließlich ${formatted} gültig.`;
  }
  if (!Number.isInteger(durationWorkdays) || durationWorkdays < 1) return '';
  return en
    ? `This offer is valid for ${durationWorkdays} working ${durationWorkdays === 1 ? 'day' : 'days'} from the offer date.`
    : `Dieses Angebot ist ${durationWorkdays} ${durationWorkdays === 1 ? 'Werktag' : 'Werktage'} ab Angebotsdatum gültig.`;
}

function defaultOfferBody(offer, number, now, validity) {
  if (offer.language === 'en') return [
    'Dear Sir or Madam,',
    `Please find our offer ${number} attached. ${englishNonBindingNotice} Our general terms and conditions of sale and delivery apply.`,
    validity,
    `We hope our offer is meeting your interest and looking forward to receive your order. When placing your order, please quote our offer reference ${number}. If you have any questions, we will be happy to help.`,
    `Kind regards\n${offer.senderName}`,
  ].filter(Boolean).join('\n\n');
  const greeting = weekdayGreetings[offerWeekday.format(now)];
  return [
    germanOfferSalutation(offer),
    ...(greeting ? [greeting] : []),
    `${greeting ? 'Anbei' : 'anbei'} senden wir Ihnen unser freibleibendes Angebot ${number} zu unseren allgemeinen Geschäfts- und Lieferbedingungen.`,
    validity,
    `Wir hoffen, unser Angebot sagt Ihnen zu und dürfen mit Ihrem Auftrag rechnen. Bei Ihrer Bestellung bitten wir Sie, unsere Angebotsreferenz ${number} anzugeben. Für Rückfragen stehen wir Ihnen gerne zur Verfügung.`,
    `Mit freundlichen Grüßen\n${offer.senderName}`,
  ].filter(Boolean).join('\n\n');
}

const numberToken = '{Angebotsnummer}';
const validityToken = '{Gültigkeit}';
const subjectFor = (offer, number) => offer.language === 'en' ? `Your offer ${number}` : `Ihr Angebot ${number}`;

function offerMailPreview(offer, now = new Date()) {
  return {
    customerId: offer.customerId, customerName: offer.customerName,
    contactName: offer.contactName, recipientEmail: offer.recipientEmail,
    subject: subjectFor(offer, numberToken),
    body: defaultOfferBody(offer, numberToken, now, validityToken),
  };
}

function customOfferText(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > 10000 || value.includes('\0')) {
    throw createHttpError(422, 'Bitte einen Mailtext mit maximal 10.000 Zeichen eingeben.', { code: 'INVALID_OFFER_MAIL_TEXT' });
  }
  return value.replace(/\r\n?/g, '\n');
}

async function assembleOfferMail(offer, document, delivery, now = new Date()) {
  const fromAddress = singleEmail(offer.senderEmail);
  const recipient = singleEmail(offer.recipientEmail);
  if (!fromAddress || !recipient) throw new Error('Ungültiger Absender oder Empfänger.');
  const links = responseLinks(offer, document.number, fromAddress);
  const spacer = '<tr aria-hidden="true"><td height="12" style="font-size:1px;line-height:12px">&nbsp;</td></tr>';
  const actionRows = links.actions.map((action, index) => {
    const background = index === 0 ? '#245078' : '#E9EFF6';
    const foreground = index === 0 ? '#FFFFFF' : '#24405C';
    return `<tr><td align="center" bgcolor="${background}" style="text-align:center;mso-padding-alt:9px 14px">`
      + `<a href="${escapeMarkup(action.url)}" style="display:block;padding:9px 14px;text-align:center;color:${foreground} !important;font-weight:bold;text-decoration:underline">`
      + `<span style="color:${foreground} !important;mso-style-textfill-type:solid;mso-style-textfill-fill-color:${foreground}">${escapeMarkup(action.label)}</span></a>`
      + '</td></tr>';
  }).join(spacer);
  const controls = `<div style="margin-top:20px"><p>${escapeMarkup(links.request)}</p>`
    + `<table role="presentation" cellpadding="0" cellspacing="0" border="0">${actionRows}</table>`
    + `<p>${escapeMarkup(links.fallback)}</p></div>`;
  const en = offer.language === 'en';
  const nonBinding = en ? /\b(?:without\s+engagement|non[\s\u00a0\u2010-\u2011-]+binding)\b/i : /\bfreibleibend\p{L}*\b/iu;
  const validityText = offerValidityNotice(offer);
  // Only trusted ERP documents may contain HTML. User edits always remain plain text.
  const custom = offer.mailText;
  const isHtml = !custom && document.isBodyHtml;
  const mailText = custom
    ? (validityText ? custom : custom.replaceAll(validityToken + '\n\n', ''))
      .replaceAll(numberToken, () => document.number).replaceAll(validityToken, () => validityText)
    : document.body || defaultOfferBody(offer, document.number, now, validityText);
  const visibleText = isHtml
    ? mailText.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '').replace(/&nbsp;/gi, ' ')
    : mailText;
  const notice = nonBinding.test(visibleText) ? '' : en
    ? `<p>${englishNonBindingNotice}</p>`
    : '<p>Dieses Angebot ist freibleibend.</p>';
  const validity = (custom || document.body) && validityText
    && !visibleText.replace(/\s+/g, ' ').includes(validityText.replace(/\s+/g, ' '))
    ? `<p>${escapeMarkup(validityText)}</p>` : '';
  const footer = notice + validity + controls;
  const body = isHtml
    ? (/<\/body\s*>/i.test(mailText) ? mailText.replace(/<\/body\s*>/i, match => footer + match) : mailText + footer)
    : `<div style="white-space:pre-wrap">${escapeMarkup(mailText).replace(/\r\n|\r|\n/g, '<br>')}</div>${footer}`;
  return {
    clientMessageId: delivery?.clientMessageId ?? `bms-app:option-offer:${offer.messageKey}`,
    fromAddress, fromDisplayName: offer.senderName,
    to: delivery?.to ?? [{ address: recipient, displayName: offer.contactName }],
    ...(delivery?.cc?.length && { cc: delivery.cc }),
    subject: offer.testReply ? `${offer.testReply.marker} ${document.subject}` : document.subject, body, isBodyHtml: true,
    attachments: [
      { fileName: `Angebot-${fileLabel(document.number)}.pdf`, contentType: 'application/pdf', content: document.pdf },
      { fileName: `Angebot-${fileLabel(document.number)}.xml`, contentType: 'application/xml', content: Buffer.from(offerXml(offer, document.number)) },
      await offerTermsAttachment(offer),
      ...(document.attachments || []),
    ],
  };
}

function readBmsOfferDocument(json, messageKey, erpPdf) {
  const data = JSON.parse(json);
  if (data?.source !== 'bms' || data.messageKey !== messageKey || typeof data.number !== 'string' || !/^[\w./-]{1,80}$/.test(data.number)
    || typeof data.subject !== 'string' || !data.subject.trim() || /[\r\n]/.test(data.subject)
    || typeof data.body !== 'string' || !data.body.trim() || typeof data.isBodyHtml !== 'boolean'
    || (!erpPdf && typeof data.pdfBase64 !== 'string')) throw new Error('Ungültige BMS-Angebotsausgabe.');
  const pdf = erpPdf || Buffer.from(data.pdfBase64, 'base64');
  if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('BMS-Angebots-PDF fehlt.');
  const attachments = (data.attachments || []).map(item => {
    if (!item || typeof item.contentBase64 !== 'string' || !item.contentBase64.length || typeof item.fileName !== 'string'
      || !item.fileName.trim() || /[\x00-\x1F/\\]/.test(item.fileName)
      || !/^[\w.+-]+\/[\w.+-]+$/.test(item.contentType)) throw new Error('Ungültiger BMS-Anhang.');
    return { fileName: item.fileName, contentType: item.contentType, content: Buffer.from(item.contentBase64, 'base64') };
  });
  return { ...data, pdf, attachments };
}

function readTempOfferDocument(row, offer) {
  const number = String(row.offerNumber ?? '').trim();
  const pdf = row.pdf;
  if (Number(row.erpStatus) !== 2 || !/^[\w./-]{1,80}$/.test(number) || !Buffer.isBuffer(pdf)
    || pdf.length <= 5 || pdf.subarray(0, 5).toString() !== '%PDF-') {
    throw new Error('Das BMS-Angebot mit PDF ist nicht fertig.');
  }
  return {
    number, pdf, isBodyHtml: false,
    subject: subjectFor(offer, number),
  };
}

async function createSampleOfferPdf(offer, validityText) {
  const document = await PDFDocument.create();
  const title = offer.bmsOfferNumber ? 'MUSTER - TESTANGEBOT' : 'MUSTER - Kundenangebot';
  document.setTitle([title, offer.bmsOfferNumber].filter(Boolean).join(' '));
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const prices = new Intl.NumberFormat('de-DE', { style: 'currency', currency: offer.currency || 'EUR', maximumFractionDigits: 4 });
  const amounts = new Intl.NumberFormat('de-DE');
  function draw(page, value, y, size = 11, font = regular) {
    const safe = [...String(value ?? '').replace(/\s+/g, ' ')].map(char => {
      try { font.encodeText(char); return char; } catch { return '?'; }
    }).join('');
    let fitted = safe;
    while (font.widthOfTextAtSize(fitted, size) > 495) fitted = fitted.slice(0, -1);
    if (fitted !== safe) fitted = fitted.slice(0, -3) + '...';
    page.drawText(fitted, { x: 50, y, size, font });
  }
  const linesPerPage = 9;
  for (let first = 0; first < offer.positions.length; first += linesPerPage) {
    const page = document.addPage([595, 842]);
    draw(page, title, 766, 22, bold);
    if (offer.bmsOfferNumber) draw(page, offer.bmsOfferNumber, 736, 14, bold);
    draw(page, offer.customerName, 706, 12, bold);
    draw(page, offer.contact ?? offer.contactName, 686);
    draw(page, offer.deliveryTerms ?? offer.incotermText, 655);
    const lines = offer.positions.slice(first, first + linesPerPage);
    lines.forEach((line, index) => {
      const y = 618 - index * 43;
      draw(page, `${first + index + 1}. ${line.article}`, y, 12, bold);
      draw(page, `${amounts.format(line.quantity)} ${line.unit} zu ${prices.format(line.price)} je ${amounts.format(line.priceBasis)} ${line.unit}`, y - 17);
    });
    if (first + linesPerPage >= offer.positions.length) {
      const y = 618 - lines.length * 43;
      const net = offer.subtotal ?? offer.netAmount
        ?? offer.positions.reduce((sum, line) => sum + line.quantity * line.price / line.priceBasis, 0);
      draw(page, `Angebotssumme netto ${prices.format(net)}`, y, 12, bold);
      const notes = [
        validityText,
        offer.batch && `Charge ${offer.batch}`,
        offer.batch && offer.availableQuantityKg > offer.quantityKg && `Verfügbare Menge dieser Charge bis zu ${amounts.format(offer.availableQuantityKg)} kg`,
        ...String(offer.deliveryAddress ?? offer.pickup ?? '').split(/\r?\n/),
      ].filter(Boolean);
      notes.slice(0, 7).forEach((note, index) => draw(page, note, y - 22 - index * 16));
    }
    draw(page, offer.bmsOfferNumber ? 'Musterbeleg für den Mandanten TEST' : 'Musterbeleg zum Abgleich mit der Originalvorlage', 71, 9);
  }
  return Buffer.from(await document.save());
}

async function sampleOfferEml(offer) {
  const sample = {
    ...offer, senderEmail: 'aussendienst@example.invalid', recipientEmail: 'kunde@example.invalid',
    header: { issueDate: new Date(), currency: 'EUR' },
    seller: { name: 'Muster-Verkäufer' },
    positions: [{
      articleIndex: offer.articleIndex, article: offer.article, unit: 'KG',
      quantity: offer.quantityKg, price: offer.salePrice, priceBasis: 1000,
    }],
  };
  const mail = await assembleOfferMail(sample, {
    number: 'MUSTER-001', subject: 'Muster - Ihr Angebot',
    isBodyHtml: false, pdf: await createSampleOfferPdf(sample),
  });
  const boundary = randomUUID();
  const encoded = bytes => Buffer.from(bytes).toString('base64').match(/.{1,76}/g).join('\r\n');
  const parts = ['From: aussendienst@example.invalid', 'To: kunde@example.invalid', `Subject: ${mail.subject}`,
    'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', encoded(mail.body)];
  for (const attachment of mail.attachments) {
    parts.push(`--${boundary}`, `Content-Type: ${attachment.contentType}`,
      `Content-Disposition: attachment; filename="${attachment.fileName}"`, 'Content-Transfer-Encoding: base64', '', encoded(attachment.content));
  }
  return parts.concat(`--${boundary}--`, '').join('\r\n');
}

module.exports = { assembleOfferMail, offerMailPreview, customOfferText, offerXml, readBmsOfferDocument, readTempOfferDocument, createSampleOfferPdf, sampleOfferEml, singleEmail };
