const crypto = require('crypto');
const { createHttpError } = require('../utils');

function invalid(message) {
  throw createHttpError(400, message, { code: 'INVALID_OFFER' });
}
function text(value, max = 20000) {
  const result = String(value ?? '').trim();
  if (result.length > max)
    invalid(`Text ist zu lang (maximal ${max} Zeichen).`);
  return result;
}
function date(value, required = false) {
  if (!value && !required) return null;
  const result =
    value instanceof Date
      ? value.toISOString().slice(0, 10)
      : String(value ?? '');
  const parsed = new Date(`${result}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(result) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== result
  )
    invalid('Ungültiges Datum.');
  return result;
}
function number(value, scale = 3, max = 999999999) {
  const s = String(value ?? '').replace(',', '.');
  const pattern = scale ? `^\\d+(?:\\.\\d{1,${scale}})?$` : '^\\d+$';
  if (
    !new RegExp(pattern).test(s) ||
    !Number.isFinite(Number(s)) ||
    Number(s) > max
  )
    invalid('Ungültige Menge oder ungültiger Preis.');
  return Number(s);
}
function uuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value || ''),
  );
}
function scaled(value, digits) {
  return BigInt(Number(value).toFixed(digits).replace('.', ''));
}
function roundedDivide(n, d) {
  return (n + d / 2n) / d;
}
function totals(positions, discountPercent, vatPercent) {
  const lines = positions.map((p) =>
    roundedDivide(
      scaled(p.quantity, 3) * scaled(p.price, 4),
      BigInt(p.priceBasis) * 100000n,
    ),
  );
  const net = lines.reduce((sum, v) => sum + v, 0n);
  const discount = roundedDivide(net * scaled(discountPercent, 3), 100000n);
  const subtotal = net - discount;
  const vat = roundedDivide(subtotal * scaled(vatPercent, 3), 100000n);
  if (net > 99999999999999n || subtotal + vat > 99999999999999n)
    invalid('Angebotssumme ist zu groß.');
  const amount = (v) => Number(v) / 100;
  return {
    lineTotals: lines.map(amount),
    netAmount: amount(net),
    discountAmount: amount(discount),
    subtotal: amount(subtotal),
    vatAmount: amount(vat),
    totalAmount: amount(subtotal + vat),
  };
}
function setOfferAmounts(header, positions) {
  const { lineTotals, netAmount, discountAmount, subtotal } = totals(positions, 0, 0);
  Object.assign(header, { netAmount, discountPercent: 0, discountAmount, subtotal });
  positions.forEach((position, index) => {
    position.total = lineTotals[index];
  });
}

function offerDate() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format();
}

function offerExpiryRange(from = offerDate()) {
  const end = new Date(`${from}T00:00:00Z`);
  const month = end.getUTCMonth();
  end.setUTCFullYear(end.getUTCFullYear() + 2);
  if (end.getUTCMonth() !== month) end.setUTCDate(0); // 29 February becomes 28 February.
  return { min: from, max: end.toISOString().slice(0, 10) };
}

function offerExpiryDate(value, from) {
  const until = date(value, true);
  const { min, max } = offerExpiryRange(from);
  if (until < min || until > max) invalid(`Bitte ein Gültigkeitsdatum zwischen ${min} und ${max} wählen.`);
  return until;
}

function normalize(body = {}) {
  const header = {
    customerId: text(body.customerId, 10),
    contactId: body.contactId ? number(body.contactId, 0, 2147483647) : null,
    contact: text(body.contact, 50),
    customerReference: text(body.customerReference, 50),
    paymentId: body.paymentId ? number(body.paymentId, 0, 2147483647) : null,
    paymentText: text(body.paymentText, 1000),
    specialPaymentCondition: body.specialPaymentCondition === true,
    deliveryTermsId: body.deliveryTermsId
      ? number(body.deliveryTermsId, 0, 2147483647)
      : null,
    deliveryTerms: text(body.deliveryTerms, 250),
    packagingId: body.packagingId ? number(body.packagingId, 0, 32767) : null,
    packaging: text(body.packaging, 100),
    deliveryAddressId: body.deliveryAddressId
      ? number(body.deliveryAddressId, 0, 2147483647)
      : null,
    deliveryAddress: text(body.deliveryAddress, 1000),
    deliveryAddressManual: body.deliveryAddressManual === true,
    internalNote: text(body.internalNote),
  };
  if (!header.customerId) invalid('Bitte einen Kunden auswählen.');
  if (
    !Array.isArray(body.positions) ||
    !body.positions.length ||
    body.positions.length > 200
  )
    invalid('Bitte 1 bis 200 Positionen erfassen.');
  const keys = new Set();
  const positions = body.positions.map((p, i) => {
    const lineKey = uuid(p.lineKey) ? p.lineKey : crypto.randomUUID();
    if (keys.has(lineKey.toLowerCase())) invalid('Doppelte Positionskennung.');
    keys.add(lineKey.toLowerCase());
    const position = {
      lineNo: i + 1,
      lineKey,
      articleIndex: text(p.articleIndex, 50),
      article: text(p.article, 75),
      quantity: number(p.quantity),
      unit: text(p.unit || 'KG', 50),
      price: number(p.price, 4),
      priceBasis: number(p.priceBasis ?? 1000, 0, 1000000),
      deliveryDate: date(p.deliveryDate),
      valutaDate: date(p.valutaDate || p.deliveryDate),
      costPrice: number(
        p.costPrice === '' || p.costPrice == null ? 0 : p.costPrice,
        4,
      ),
      wpzOriginal: p.wpzOriginal !== false,
      wpzComment:
        p.wpzOriginal !== false
          ? 'Original verwenden'
          : text(p.wpzComment, 1000),
      reserve: p.reserve === true,
      beNumber: p.reserve ? text(p.beNumber, 17) : null,
      warehouseId: p.reserve ? text(p.warehouseId, 6) : null,
      sourceSupplierId: text(p.sourceSupplierId, 50) || null,
      sourceBeNumber: text(p.sourceBeNumber, 17) || null,
      foreignStock: p.foreignStock || null,
      reserveQuantity: p.reserve ? number(p.reserveQuantity) : null,
      reserveUntil: p.reserve ? date(p.reserveUntil, true) : null,
    };
    if (
      !position.articleIndex ||
      !position.article ||
      position.quantity <= 0 ||
      !position.priceBasis
    )
      invalid('Artikel, Menge und Preisbasis sind erforderlich.');
    if (
      position.reserve &&
      (!position.beNumber ||
        !position.warehouseId ||
        position.reserveQuantity <= 0 ||
        position.reserveQuantity > position.quantity ||
        !/^kg$/i.test(position.unit))
    )
      invalid(
        'Für eine Reservierung werden eine Bestandsposition, Lager und eine passende Menge in kg benötigt.',
      );
    if (!position.wpzOriginal && !position.wpzComment)
      invalid('Bitte eine WPZ-Anweisung angeben.');
    return position;
  });
  setOfferAmounts(header, positions);
  return { header, positions };
}
module.exports = { normalize, totals, setOfferAmounts, offerDate, offerExpiryRange, offerExpiryDate, text, date, uuid };
