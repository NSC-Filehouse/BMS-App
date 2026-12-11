const { spawn } = require('node:child_process');
const config = require('../config');
const { createHttpError } = require('../utils');
const { date, offerExpiryDate } = require('./values');

const maxPdfBytes = 20 * 1024 * 1024;
const metadataMarker = '\nBMS_OFFER_HTTP\n';
const metadataFormat = '%{stderr}\\nBMS_OFFER_HTTP\\n%{http_code}\\n%{content_type}\\n%header{maja-umgebung}\\n%header{retry-after}';
const curlValue = value => '"' + String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';

function requestWithCurl(url, { method, headers, body, timeoutSec, negotiate }) {
  const command = process.platform === 'win32' ? 'curl.exe' : 'curl';
  return new Promise((resolve, reject) => {
    // Curl uses SSPI under the account running the backend. The API key and
    // request body travel through stdin, never through the process arguments.
    const child = spawn(command, ['-q', '--config', '-'], { windowsHide: true });
    const lines = [
      'silent', 'show-error', 'proto = "=https"', 'globoff',
      `url = ${curlValue(url)}`, `request = ${curlValue(method)}`,
      `max-time = ${timeoutSec}`, `max-filesize = ${maxPdfBytes}`,
      `write-out = ${curlValue(metadataFormat)}`,
      ...Object.entries(headers).map(([name, value]) => `header = ${curlValue(`${name}: ${value}`)}`),
    ];
    if (negotiate) lines.push('negotiate', 'user = ":"');
    if (body !== undefined) lines.push(`data-binary = ${curlValue(body)}`);
    const chunks = [];
    let length = 0;
    let metadata = '';
    child.stdout.on('data', chunk => {
      length += chunk.length;
      if (length <= maxPdfBytes) chunks.push(chunk);
      else child.kill();
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { metadata = (metadata + chunk).slice(-4096); });
    child.stdin.on('error', () => { /* The exit handler reports a failed request. */ });
    child.on('error', () => reject(new Error('MAJA-Transport konnte nicht gestartet werden.')));
    child.on('close', code => {
      metadata = metadata.replaceAll('\r\n', '\n');
      const marker = metadata.lastIndexOf(metadataMarker);
      if (code !== 0 || marker === -1) return reject(new Error('MAJA-Transport fehlgeschlagen.'));
      const [status, contentType, environment, retryAfter] = metadata.slice(marker + metadataMarker.length).split('\n');
      resolve({ status: Number(status), contentType, environment, retryAfter, body: Buffer.concat(chunks) });
    });
    child.stdin.end(lines.join('\n') + '\n');
  });
}

function usesBmsOfferApi(mandant, settings = config.offerApi) {
  return settings.enabled && (settings.mandants.includes('*')
    || settings.mandants.includes(String(mandant ?? '').toUpperCase()));
}

function offerApiConfigured(settings = config.offerApi) {
  const root = URL.canParse(settings.baseAddress) ? new URL(settings.baseAddress) : null;
  return Boolean(settings.enabled && settings.mandants.some(value => value === '*' || /^[A-Z0-9]{2,12}$/.test(value))
    && root?.protocol === 'https:' && root.pathname === '/' && !root.username && !root.password
    && !root.search && !root.hash && settings.baseAddress.length <= 300 && settings.apiKey && !/[\r\n]/.test(settings.apiKey)
    && ['test', 'produktiv'].includes(settings.environment));
}

function canSubmitBmsOffer(mandant, settings = config.offerApi) {
  const shortName = String(mandant ?? '').toUpperCase();
  return usesBmsOfferApi(shortName, settings) && /^[A-Z0-9]{2,12}$/.test(shortName) && offerApiConfigured(settings);
}

function assertBmsOfferAvailable(mandant, settings = config.offerApi) {
  if (!canSubmitBmsOffer(mandant, settings)) {
    throw createHttpError(503, 'Der neue BMS-Angebotsversand ist für diesen Mandanten nicht eingerichtet.', {
      code: 'OFFER_API_UNAVAILABLE',
    });
  }
}

function createBmsOfferClient(settings = config.offerApi, transport = requestWithCurl) {
  const verified = new Map();
  function endpoint(mandant, path) {
    assertBmsOfferAvailable(mandant, settings);
    return `${new URL(settings.baseAddress).origin}/api/v1/mandanten/${encodeURIComponent(mandant)}${path}`;
  }
  async function request(mandant, path, { method = 'GET', body, key, pdf = false } = {}) {
    const result = await transport(endpoint(mandant, path), {
      method, body, timeoutSec: settings.timeoutSec, negotiate: settings.negotiate,
      headers: {
        Accept: pdf ? 'application/pdf, application/problem+json' : 'application/json, application/problem+json',
        'X-Api-Key': settings.apiKey,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
    });
    let data;
    if (/json/i.test(result.contentType)) {
      try { data = JSON.parse(result.body.toString('utf8')); } catch { /* Invalid responses are handled by the workflow. */ }
    }
    const environment = result.environment?.trim().toLowerCase();
    if (environment !== settings.environment && (environment || result.status >= 200 && result.status < 300)) {
      const error = new Error('Die MAJA-Betriebsart stimmt nicht mit der App-Konfiguration überein.');
      error.code = 'OFFER_API_ENVIRONMENT';
      throw error;
    }
    return { ...result, data, environment };
  }
  async function verifyTestEnvironment(mandant, probe, isValid) {
    if (settings.environment !== 'test' || (verified.get(mandant) || 0) > Date.now()) return null;
    const response = await probe();
    if (response.environment !== 'test' || !isValid(response.status)) return response;
    verified.set(mandant, Date.now() + 60_000);
    return null;
  }
  const offerPath = number => `/angebote/${encodeURIComponent(number)}`;
  const verifyExistingOffer = (mandant, path) => verifyTestEnvironment(mandant,
    () => request(mandant, path), status => status === 200 || status === 404);
  const fetchPdf = (mandant, number) => request(mandant, `/dokumente/angebot/${encodeURIComponent(number)}?modus=vorhanden`, { pdf: true });
  return {
    async create(mandant, body, key) {
      const preflight = await verifyTestEnvironment(mandant,
        () => request(mandant, '/angebote/pruefung', { method: 'POST', body }), status => status === 200);
      return preflight ?? request(mandant, '/angebote', { method: 'POST', body, key });
    },
    documentStatus: (mandant, number) => request(mandant, `${offerPath(number)}/dokument`),
    async createDocument(mandant, number, key) {
      const path = offerPath(number);
      return await verifyExistingOffer(mandant, path) ?? request(mandant, `${path}/dokument`, { method: 'POST', key });
    },
    async rollback(mandant, number, key) {
      const path = offerPath(number);
      const preflight = await verifyExistingOffer(mandant, path);
      return preflight ? { ...preflight, preflight: true } : request(mandant, path, { method: 'DELETE', key });
    },
    pdf: fetchPdf,
  };
}

function offerRequest(offer, header, positions, id) {
  if (positions.length < 1 || positions.length > 99) {
    throw createHttpError(422, 'BMS akzeptiert höchstens 99 Positionen je Angebot.', { code: 'OFFER_API_POSITION_LIMIT' });
  }
  return {
    angelegtVon: offer.senderCode,
    externeReferenz: `BMS-App-${offer.companyId}-Angebot-${id}`,
    kunde: header.customerId,
    gueltigkeit: header.durationUntil != null ? { bis: offerExpiryDate(header.durationUntil) }
      : header.durationWorkdays != null ? { werktage: header.durationWorkdays } : undefined,
    waehrung: header.currency || 'EUR',
    zahlungsbedingungId: header.paymentId ?? undefined,
    lieferbedingung: header.deliveryTerms || undefined,
    verpackung: header.packaging || undefined,
    kontaktperson: offer.contactName || header.contact || undefined,
    abteilung: offer.contactDepartment || header.department || undefined,
    kundenreferenz: header.customerReference || undefined,
    bemerkung: header.internalNote || undefined,
    positionen: positions.map(position => ({
      artikel: position.articleIndex,
      menge: position.quantity,
      preis: position.price * 1000 / position.priceBasis,
      artikeltext: position.article || undefined,
      einheit: position.unit || undefined,
      zusatztext: position.description || undefined,
      lieferdatum: date(position.deliveryDate) ?? undefined,
    })),
  };
}

module.exports = { assertBmsOfferAvailable, canSubmitBmsOffer, usesBmsOfferApi, offerApiConfigured, createBmsOfferClient, offerRequest };
