const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, PDFName, PDFString } = require('pdf-lib');
const { randomUUID } = require('node:crypto');
const config = require('../src/config');
const { xfaXml } = require('../src/options/source-pdf');
const { parseDatasets, appendDatasets, openTotalForm } = require('../src/options/total-form');
const { eligibleTotalOffer, validateProposal, submitTotalTest } = require('../src/options/total-proposal');

const address = 'poloffgrade.rc-supply@mail03.totalenergies.com';
const identity = { active: true, shortCode: 'ABC', email: 'creator@example.test' };
const xml = `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><data><DATA>
  <OFFER_CHAR><ZOFFER>00017</ZOFFER><ZDOC_TYPE>O</ZDOC_TYPE><KUNNR>88</KUNNR><OFF_MONTH>2026-12-01</OFF_MONTH>
  <MESSAGE/><NEW_PROP/><ACCEPT/><DECLINE/></OFFER_CHAR>
  <HEADER><DATA><INCO1>FCA</INCO1><ZDEADLINE>2026-12-08</ZDEADLINE></DATA></HEADER>
  <HEADER2><DATA><LOADDATE/><REQINCO1>FCA</REQINCO1><NAME1>Buyer</NAME1></DATA></HEADER2>
  <ITEM>${[1, 2].map(n => `<DATA><PRGRP>PP</PRGRP><CHARG>B${n}</CHARG><QUANTITY>14.075</QUANTITY>
    <PRICE>1120.00</PRICE><REQ_PRICE>0.00</REQ_PRICE><REQ_QUANTITY>0.000</REQ_QUANTITY><WAERK>EUR</WAERK>
    <ZOFFER_ITEM>00000${n}</ZOFFER_ITEM></DATA>`).join('')}</ITEM><REPLYTO>${address}</REPLYTO>
  <DRP_DWN><DATA><REQINCO1>FCA</REQINCO1></DATA><DATA><REQINCO1>DAP</REQINCO1></DATA></DRP_DWN>
  <DRP_DWN_KUNNR><DATA><NAME1>Buyer</NAME1></DATA></DRP_DWN_KUNNR>
  <STATUS><DATA><NEW_PROP>0</NEW_PROP><ACCEPT>0</ACCEPT><DECLINE>0</DECLINE></DATA></STATUS></DATA>
  <ZSCH_SYSINFO><ZZCOMMENT/></ZSCH_SYSINFO><GV_SUB_NEW>00017 - New proposal by Buyer</GV_SUB_NEW>
  </data></xfa:data></xfa:datasets>`;

function fixture() {
  const { terms, subject, fill } = parseDatasets(xml);
  const data = { ...terms, recipient: identity.email, version: 'v1', today: '2026-12-01', maxDate: '2026-12-31',
    lines: terms.lines.map(line => ({ ...line, remainingKg: line.kg })) };
  const input = {
    version: data.version, confirmed: true, requestId: randomUUID(), incoterm: 'FCA', destination: 'Buyer',
    date: '2026-12-20', comment: 'A & B', lines: data.lines.map(({ item, kg, price }, i) => ({ item, kg, price, selected: !i })),
  };
  return { data, input, form: { subject, render: proposal => Buffer.from(fill(proposal)) } };
}

test('counteroffer applies only to writable FRU Total options with reference and original', () => {
  const offer = { supplierKey: 'totalenergies', externalOfferNo: '00017', sourceMandantId: 3, hasSourceFile: true };
  assert.ok(eligibleTotalOffer(offer, { firmaId: 3 }));
  for (const patch of [{ supplierKey: 'hanwha-totalenergies' }, { supplierKey: 'totalchem' }, { isDemo: true },
    { externalOfferNo: null }, { hasSourceFile: false }, { sourceMandantId: 0 }]) {
    assert.equal(eligibleTotalOffer({ ...offer, ...patch }, { firmaId: 3 }), false);
  }
  for (const db of [{ firmaId: 3, readOnly: true }, { firmaId: 0 }, { firmaId: 5 }]) assert.equal(eligibleTotalOffer(offer, db), false);
});

test('partial selection is a counteroffer, identical full acceptance is never supported', () => {
  const { data, input } = fixture();
  assert.deepEqual(validateProposal(data, input).lines, [{ kg: 14075, price: 1120 }, { kg: 0, price: 0 }]);
  input.lines[1].selected = true;
  assert.throws(() => validateProposal(data, input), /Annahme/);
  assert.throws(() => validateProposal(data, { ...input, comment: 'accept', date: '2026-12-31' }), /Annahme/);
  assert.equal(validateProposal(data, { ...input, incoterm: 'DAP' }).incoterm, 'DAP');
  input.lines[0].price = 1080;
  assert.throws(() => validateProposal(data, input), /Preis übereinstimmen/);
  input.lines[1].price = 1080;
  assert.equal(validateProposal(data, input).lines[1].price, 1080);
});

test('stale offers, invalid amounts, ship-to, dates and unknown XML templates are rejected', async () => {
  const { data, input } = fixture();
  data.lines[0].remainingKg = 12000;
  for (const patch of [{ kg: 0 }, { kg: 12001 }, { kg: 1.5 }, { kg: 2, price: -3 }, { kg: 2, price: 1.001 },
    { selected: false }, { item: 'other' }]) {
    assert.throws(() => validateProposal(data, { ...input, lines: [{ ...input.lines[0], ...patch }, input.lines[1]] }));
  }
  input.lines[0].kg = 10000;
  assert.equal(validateProposal(data, input).lines[0].kg, 10000);
  for (const patch of [{ version: 'old' }, { incoterm: 'FOB' }, { destination: 'Unknown' }, { incoterm: 'DAP', destination: '' },
    { date: '2027-01-01' }, { date: '2026-11-30' }, { date: '' }, { lines: [] }]) {
    assert.throws(() => validateProposal(data, { ...input, ...patch }));
  }
  for (const altered of [xml.replace(address, identity.email), xml.replace('<ACCEPT>0', '<ACCEPT>1'),
    xml.replace('<ZZCOMMENT/>', '<ZZCOMMENT>ARCHIVE</ZZCOMMENT>'), '<!DOCTYPE x>' + xml]) assert.throws(() => parseDatasets(altered));
  await assert.rejects(openTotalForm(Buffer.from('not a PDF')), /Originalformular/);
});

test('incremental PDF update preserves original bytes and reopens with the correct XFA values', async () => {
  const { data, input, form } = fixture();
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const ref = pdf.context.register(pdf.context.flateStream(xml));
  pdf.catalog.set(PDFName.of('AcroForm'), pdf.context.obj({ XFA: [PDFString.of('datasets'), ref] }));
  pdf.context.trailerInfo.ID = pdf.context.obj([PDFString.of('sample'), PDFString.of('sample')]);
  const original = Buffer.from(await pdf.save());
  const loaded = await PDFDocument.load(original);
  const updated = appendDatasets(original, loaded, ref, form.render(validateProposal(data, input)).toString());
  assert.deepEqual(updated.subarray(0, original.length), original);
  const result = xfaXml(await PDFDocument.load(updated));
  assert.match(result, /<NEW_PROP>1<\/NEW_PROP><ACCEPT\/><DECLINE\/>/);
  assert.match(result, /<REQ_QUANTITY>14\.07500000</);
  assert.match(result, /<REQ_QUANTITY>0\.000</);
  assert.match(result, /<REQ_PRICE>0\.00</);
  assert.match(result, /<ZZCOMMENT>ARCHIVE</);
  assert.match(result, /<LOADDATE>20261220</);
  assert.match(result, /A &amp; B/);
});

test('test mail requires confirmation and only uses the authenticated creator, with no external fallback', async t => {
  const { data, input, form } = fixture();
  const before = { mailService: config.mailService, localTest: config.localTest };
  t.after(() => Object.assign(config, before));
  config.mailService = { enabled: true, baseAddress: 'mock', apiKey: 'mock' };
  config.localTest = false;
  const calls = [];
  const send = (patch, user = identity) => submitTotalTest({ data, form }, { ...input, ...patch }, user, {
    async submitMail(mail) { calls.push(mail); return { id: 1 }; },
  });
  await assert.rejects(send({ confirmed: false }), /bestätigen/);
  for (const email of ['', address, 'other@example.test', 'a@example.test,b@example.test']) {
    await assert.rejects(send({}, { ...identity, email }));
  }
  assert.equal(calls.length, 0);
  await send({ to: address, cc: [address], bcc: [address], live: true, recipient: address, attachments: ['anything'] });
  await send({});
  assert.equal(calls[0].clientMessageId, calls[1].clientMessageId);
  assert.deepEqual(calls[0].to, [{ address: identity.email }]);
  assert.equal(calls[0].cc, undefined);
  assert.equal(calls[0].bcc, undefined);
  assert.equal(calls[0].subject, '[TEST] Offer 00017 - New proposal by Buyer');
  assert.equal(calls[0].attachments.length, 1);
  assert.equal(calls[0].attachments[0].fileName, 'Offer 00017.pdf');
  config.localTest = true;
  await assert.rejects(send({}), /deaktiviert/);
  assert.equal(calls.length, 2);
});
