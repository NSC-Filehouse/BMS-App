const { createHash } = require('node:crypto');
const { deflateSync } = require('node:zlib');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const { PDFDocument, PDFRef, PDFName } = require('pdf-lib');
const { xfaPacket, xfaXml } = require('./source-pdf');
const { createHttpError } = require('../utils');

// This address only verifies the source. It is never a transport recipient.
const TOTAL_ADDRESS = 'poloffgrade.rc-supply@mail03.totalenergies.com';
const TEMPLATE_HASH = '9fa269e43cc8902f5597768ae02f4e8cdab2c8c3b981561c39a08371565990fd';
const hash = data => createHash('sha256').update(data).digest('hex');
const invalid = () => createHttpError(422, 'Das Total-Originalformular fehlt, ist bereits beantwortet oder wird nicht unterstützt.');
const children = (node, name) => Array.from(node.childNodes).filter(item => item.nodeType === 1 && item.localName === name);
function child(node, name) {
  const values = children(node, name);
  if (values.length !== 1) throw invalid();
  return values[0];
}
const value = (node, name) => child(node, name).textContent.trim();
const set = (node, name, text) => { child(node, name).textContent = text; };

function parseDatasets(xml) {
  if (!xml || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw invalid();
  const doc = new DOMParser({ onError() { throw invalid(); } }).parseFromString(xml, 'application/xml');
  const record = child(child(doc.documentElement, 'data'), 'data');
  const data = child(record, 'DATA');
  const fields = child(data, 'OFFER_CHAR');
  const info = child(record, 'ZSCH_SYSINFO');
  const header = child(child(data, 'HEADER'), 'DATA');
  const requested = child(child(data, 'HEADER2'), 'DATA');
  const status = child(child(data, 'STATUS'), 'DATA');
  const rows = children(child(data, 'ITEM'), 'DATA');
  const reference = value(fields, 'ZOFFER');
  const subject = value(record, 'GV_SUB_NEW');
  if (value(data, 'REPLYTO').toLowerCase() !== TOTAL_ADDRESS || value(fields, 'ZDOC_TYPE') !== 'O'
    || !/^\d{1,30}$/.test(reference) || !subject.startsWith(reference + ' - New proposal by ')
    || /[\r\n]/.test(subject) || value(info, 'ZZCOMMENT') || !rows.length || rows.length > 200
    || ['NEW_PROP', 'ACCEPT', 'DECLINE'].some(key => Number(value(status, key)) !== 0 || Number(value(fields, key)) !== 0)) throw invalid();
  const lines = rows.map(row => {
    const kg = Math.round(Number(value(row, 'QUANTITY')) * 1000);
    const price = Number(value(row, 'PRICE'));
    if (!/^\d+(\.\d{1,3})?$/.test(value(row, 'QUANTITY')) || !Number.isSafeInteger(kg) || kg <= 0
      || !Number.isFinite(price) || price <= 0 || value(row, 'WAERK') !== 'EUR'
      || Number(value(row, 'REQ_PRICE')) !== 0 || Number(value(row, 'REQ_QUANTITY')) !== 0) throw invalid();
    return { item: value(row, 'ZOFFER_ITEM'), batch: value(row, 'CHARG'), material: value(row, 'PRGRP'), kg, price };
  });
  const incoterms = children(child(data, 'DRP_DWN'), 'DATA').map(row => value(row, 'REQINCO1')).filter(Boolean);
  const destinations = children(child(data, 'DRP_DWN_KUNNR'), 'DATA').map(row => value(row, 'NAME1')).filter(Boolean);
  const terms = {
    reference, lines, incoterms, destinations, incoterm: value(header, 'INCO1'), destination: value(requested, 'NAME1'),
    deadline: value(header, 'ZDEADLINE'), month: value(fields, 'OFF_MONTH').slice(0, 7),
  };
  if (!incoterms.includes(terms.incoterm) || !/^\d{4}-\d\d-\d\d$/.test(terms.deadline)
    || !/^\d{4}-(0[1-9]|1[012])$/.test(terms.month) || new Set(lines.map(line => line.item)).size !== lines.length) throw invalid();
  function fill(proposal) {
    set(status, 'NEW_PROP', '1');
    set(status, 'ACCEPT', '');
    set(status, 'DECLINE', '');
    set(requested, 'REQINCO1', proposal.incoterm);
    set(requested, 'NAME1', proposal.destination);
    set(requested, 'LOADDATE', proposal.date.replaceAll('-', ''));
    set(fields, 'MESSAGE', proposal.comment);
    rows.forEach((row, i) => {
      const { kg, price } = proposal.lines[i];
      set(row, 'REQ_QUANTITY', (kg / 1000).toFixed(kg ? 8 : 3));
      set(row, 'REQ_PRICE', price.toFixed(price ? 8 : 2));
    });
    set(info, 'ZZCOMMENT', 'ARCHIVE');
    return new XMLSerializer().serializeToString(doc);
  }
  return { terms, buyerNumber: value(fields, 'KUNNR'), subject: 'Offer ' + subject, fill };
}

// Append only a new revision of the datasets stream. Rewriting the whole PDF
// would discard the original byte ranges covered by Adobe's usage rights.
function appendDatasets(bytes, pdf, ref, xml) {
  const end = /startxref\s+(\d+)\s+%%EOF[\s\0]*$/.exec(bytes.subarray(-4096).toString('latin1'));
  if (!end || !(ref instanceof PDFRef)) throw invalid();
  const previous = Number(end[1]);
  const header = bytes.subarray(previous, previous + 1024).toString('latin1');
  const size = Number(/\/Size\s+(\d+)/.exec(header)?.[1]);
  const { Root, Info, ID } = pdf.context.trailerInfo;
  if (!Number.isSafeInteger(size) || size <= ref.objectNumber || !(Root instanceof PDFRef) || !ID) throw invalid();
  const data = deflateSync(Buffer.from(xml));
  const prefix = Buffer.from('\n' + ref.objectNumber + ' ' + ref.generationNumber + ' obj\n<< /Filter /FlateDecode /Length ' + data.length + ' >>\nstream\n');
  const suffix = Buffer.from('\nendstream\nendobj\n');
  const offset = bytes.length + prefix.length + data.length + suffix.length;
  const entry = String(bytes.length + 1).padStart(10, '0') + ' ' + String(ref.generationNumber).padStart(5, '0') + ' n \n';
  const trailer = 'xref\n' + ref.objectNumber + ' 1\n' + entry + 'trailer\n<< /Size ' + size + ' /Root ' + Root
    + (Info ? ' /Info ' + Info : '') + ' /ID ' + ID + ' /Prev ' + previous + ' >>\nstartxref\n' + offset + '\n%%EOF\n';
  return Buffer.concat([bytes, prefix, data, suffix, Buffer.from(trailer)]);
}

async function openTotalForm(bytes) {
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    if (hash(xfaPacket(pdf, 'template').decoded) !== TEMPLATE_HASH
      || !pdf.catalog.lookup(PDFName.of('Perms'))?.has(PDFName.of('UR3'))) throw invalid();
    const { reference, decoded } = xfaPacket(pdf);
    const { fill, ...form } = parseDatasets(decoded.toString('utf8'));
    return { ...form, sourceHash: hash(bytes), async render(proposal) {
      const xml = fill(proposal);
      const result = appendDatasets(bytes, pdf, reference, xml);
      if (xfaXml(await PDFDocument.load(result, { updateMetadata: false })) !== xml) throw invalid();
      return result;
    } };
  } catch {
    throw invalid();
  }
}

module.exports = { openTotalForm, parseDatasets, appendDatasets };
