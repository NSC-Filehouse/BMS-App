const test = require('node:test');
const { DOMParser } = require('@xmldom/xmldom');
const assert = require('node:assert/strict');
const { assembleOfferMail, offerMailPreview, customOfferText, offerXml, readBmsOfferDocument, sampleOfferEml } = require('../src/options/offer-documents');
const { classifyServiceStatus } = require('../src/db/option-offer-outbox');

const offer = {
  messageKey: 'unique-offer', senderEmail: 'ad@example.invalid', senderName: 'A. Vertrieb',
  recipientEmail: 'einkauf@example.invalid', contactName: 'Einkauf', language: 'de', customerId: 'K123',
  customerName: 'Musterkunde', articleIndex: '0417', article: 'PPC <7600> & Co.', batch: 'M-001', quantityKg: 24750,
  availableQuantityKg: 49500, salePrice: 1320, incotermCode: 'FCA', incotermText: 'FCA / Frei Frachtführer',
  pickup: 'Hamburg', validUntil: '2099-12-31',
  seller: { id: 'POL', name: 'Verkäufer GmbH', street: 'Hauptstraße 1', city: 'Hamburg', postalCode: '20095', country: 'DE' },
  header: {
    issueDate: '2026-11-24', currency: 'EUR', customerAddress: 'Musterweg 1\n20095 Hamburg\nDE',
    paymentText: '30 Tage netto', customerReference: 'ANFR-1', deliveryTerms: 'FCA / Frei Frachtführer',
    packaging: 'Sackware', vatPercent: 19, discountPercent: 10,
  },
  positions: [{
    articleIndex: '0417', article: 'PPC <7600> & Co.', unit: 'KG', quantity: 24750, price: 1320, priceBasis: 1000,
    deliveryDate: '2026-12-01', valutaDate: '2026-12-02', deliveryText: 'Vormittags',
  }],
};
const pdf = Buffer.from('%PDF-1.7\nDummy for attachment test');
const original = {
  source: 'bms', messageKey: offer.messageKey, number: 'AN-123', subject: 'Das freibleibende Angebot',
  body: '<html><body>Originaltext aus BMS.</body></html>', isBodyHtml: true, pdfBase64: pdf.toString('base64'),
};

test('the editable template resolves to the same German or English mail as the default', async () => {
  const monday = new Date('2026-12-14T09:00:00Z');
  const document = { number: 'AN-123', pdf, subject: 'Angebot' };
  for (const language of ['de', 'en']) {
    const input = { ...offer, language, contactSalutation: 'Frau', contactLastName: 'Müller' };
    const preview = offerMailPreview(input, monday);
    assert.equal(preview.recipientEmail, offer.recipientEmail);
    assert.equal(preview.subject, language === 'en' ? 'Your offer {Angebotsnummer}' : 'Ihr Angebot {Angebotsnummer}');
    assert.match(preview.body, language === 'en' ? /Dear Sir or Madam/ : /Sehr geehrte Frau Müller,[\s\S]+Start in die Woche/);
    assert.match(preview.body, /\{Gültigkeit\}/);
    for (const durationWorkdays of [null, 3]) {
      const source = { ...input, header: { ...offer.header, durationWorkdays } };
      const standard = await assembleOfferMail(source, document, null, monday);
      const edited = await assembleOfferMail({ ...source, mailText: preview.body }, document);
      assert.equal(edited.body, standard.body);
    }
  }
});

test('custom plain text cannot inject markup and omitted notices are supplied once', async () => {
  const mailText = customOfferText('Hello <b> & Co.\r\n{Angebotsnummer}');
  const document = readBmsOfferDocument(JSON.stringify(original), offer.messageKey);
  const { body } = await assembleOfferMail({ ...offer, language: 'en', mailText,
    header: { ...offer.header, durationWorkdays: 3 } }, document);
  assert.match(body, /Hello &lt;b&gt; &amp; Co\.<br>AN-123/);
  assert.doesNotMatch(body, /Originaltext|<b>/);
  assert.equal(body.match(/without engagement/g).length, 1);
  assert.equal(body.match(/3 working days/g).length, 1);
  assert.equal(body.match(/href="mailto:/g).length, 2);
  assert.equal(customOfferText(undefined), undefined);
  for (const bad of [true, null, {}, ' ', 'a\0b', 'a'.repeat(10001)]) {
    assert.throws(() => customOfferText(bad), { status: 422 });
  }
});

test('ERP wording gets a non-binding notice and separate drafts to accept or decline', async () => {
  const request = await assembleOfferMail(offer, readBmsOfferDocument(JSON.stringify(original), offer.messageKey));
  assert.equal(request.fromAddress, 'ad@example.invalid');
  assert.deepEqual(request.to, [{ address: 'einkauf@example.invalid', displayName: 'Einkauf' }]);
  assert.equal(request.cc, undefined);
  assert.equal(request.bcc, undefined);
  assert.equal(request.subject, original.subject);
  assert.match(request.body, /^<html><body>Originaltext aus BMS\./);
  assert.match(request.body, /Dieses Angebot ist freibleibend\./);
  assert.doesNotMatch(request.body, /Werktage|gültig bis/i);
  const actions = [...request.body.matchAll(/<a href="(mailto:[^"]+)"[^>]*><span[^>]*>([^<]+)<\/span><\/a>/g)];
  assert.deepEqual(actions.map(action => action[2]), ['Angebot annehmen', 'Angebot nicht interessant']);
  const drafts = actions.map(action => new URL(action[1].replaceAll('&amp;', '&')));
  assert.ok(drafts.every(draft => draft.pathname === 'ad@example.invalid' && draft.searchParams.get('subject').startsWith('AN-123')));
  assert.match(drafts[0].searchParams.get('body'), /Wir nehmen das Angebot an\./);
  assert.match(drafts[1].searchParams.get('body'), /nicht interessant/);
  assert.equal((request.body.match(/<tr aria-hidden="true"><td height="12"/g) || []).length, 1);
  assert.equal((request.body.match(/<td align="center" bgcolor=/g) || []).length, 2);
  assert.match(request.body, /bgcolor="#245078"[^>]*><a[^>]*><span[^>]*mso-style-textfill-fill-color:#FFFFFF">Angebot annehmen<\/span>/);
  assert.match(request.body, /antworten Sie bitte direkt auf diese E-Mail und nennen Sie AN-123/);
  assert.match(request.body, /kurzfristige Rückantwort/);
  assert.deepEqual(request.attachments[0].content, pdf);
  assert.match(request.attachments[1].content.toString(), /<cac:DeliveryTerms>\s*<cbc:ID>FCA<\/cbc:ID>/);
  assert.equal(request.clientMessageId, 'bms-app:option-offer:unique-offer');
});

test('standard offer mail uses the template and existing non-binding wording is kept once', async () => {
  const document = { number: 'AN-123', pdf, subject: 'Ihr Angebot' };
  const withDuration = { ...offer, header: { ...offer.header, durationWorkdays: 10 } };
  const { body: de } = await assembleOfferMail(withDuration, document);
  assert.match(de, /Sehr geehrte Damen und Herren,[\s\S]*freibleibendes Angebot AN-123[\s\S]*Angebotsreferenz AN-123[\s\S]*Für Rückfragen[\s\S]*Mit freundlichen Grüßen<br>A\. Vertrieb/);
  assert.doesNotMatch(de, /Dieses Angebot ist freibleibend/);
  assert.match(de, /Dieses Angebot ist 10 Werktage ab Angebotsdatum gültig\.[\s\S]*Mit freundlichen Grüßen/);
  assert.equal((de.match(/10 Werktage/g) ?? []).length, 1);
  const { body: en } = await assembleOfferMail({ ...withDuration, language: 'en' }, document);
  assert.match(en, /Dear Sir or Madam,[\s\S]*offer AN-123 attached\. This offer is made without engagement\.[\s\S]*This offer is valid for 10 working days from the offer date\.[\s\S]*Kind regards/);
  assert.equal((en.match(/without engagement/g) ?? []).length, 1);
  assert.equal((en.match(/valid for 10 working days/g) ?? []).length, 1);
  assert.match(en, />Accept offer<.*>Offer not of interest</s);
  assert.doesNotMatch(en, /counteroffer/i);
  const { body: erp } = await assembleOfferMail(offer, { ...document, isBodyHtml: true, body: '<body>Unser <b>freibleibendes</b> Angebot.</body>' });
  assert.doesNotMatch(erp, /Dieses Angebot ist freibleibend/);
});

test('one AGB PDF is added according to the customer country, independently of mail language', async () => {
  const extra = { fileName: 'Datenblatt.pdf', contentType: 'application/pdf', content: pdf };
  const document = { number: 'AN-123', pdf, subject: 'Ihr Angebot', attachments: [extra] };
  for (const [customerCountry, language, customerAddress, termsLanguage] of [
    [' d ', 'en', 'Musterweg 1\n20095 Hamburg\nDE', 'Deutsch'],
    ['AT', 'de', 'Älterer Adressstand\nDE', 'English'],
    [undefined, 'en', 'Musterweg 1\r\n20095 Hamburg\r\nDeutschland\r\n', 'Deutsch'],
    [undefined, 'de', 'via Roma 1\n35010 Padova\nI', 'English'],
    [undefined, 'de', 'Musterweg 1\n20095 Hamburg', 'English'],
  ]) {
    const header = { ...offer.header, customerAddress, deliveryAddress: 'Deutsches Lager\nDE' };
    const { attachments } = await assembleOfferMail({ ...offer, language, customerCountry, header }, document, {
      to: [{ address: 'test-creator@example.invalid' }],
    });
    const fileName = `AGB ${termsLanguage} Rechtsstand 09-07-2026.pdf`;
    assert.deepEqual(attachments.map(item => item.fileName), ['Angebot-AN-123.pdf', 'Angebot-AN-123.xml', fileName, extra.fileName]);
    assert.equal(attachments[2].contentType, 'application/pdf');
    assert.equal(attachments[2].content.subarray(0, 5).toString(), '%PDF-');
  }
});

test('AGB output differs by seller and keeps identical bytes on retry', async () => {
  const document = { number: 'AN-123', pdf, subject: 'Ihr Angebot' };
  const terms = async seller => (await assembleOfferMail({ ...offer, seller }, document)).attachments[2].content;
  const fru = { ...offer.seller, id: 'FRU', name: 'Frupack Plastic GmbH' };
  const pla = { ...offer.seller, id: 'PLA', name: 'MLPlastics GmbH' };
  const fruTerms = await terms(fru);
  assert.notDeepEqual(fruTerms, await terms(pla));
  assert.deepEqual(fruTerms, await terms(fru));
});

test('English ERP mail uses the confirmed expiry and keeps existing validity wording once', async () => {
  const validity = 'This offer is valid up to and including 31 January 2027.';
  const english = { ...offer, erpApi: true, language: 'en',
    header: { ...offer.header, durationWorkdays: 5, confirmedValidityText: validity } };
  const document = readBmsOfferDocument(JSON.stringify(original), offer.messageKey);
  const { body: plain } = await assembleOfferMail(english, { ...document, body: 'Please see the attached offer.', isBodyHtml: false });
  assert.match(plain, /This offer is made without engagement\./);
  assert.ok(plain.includes(validity));
  assert.doesNotMatch(plain, /5 working days/);

  const { body: html } = await assembleOfferMail(english, { ...document,
    body: `<body>This offer is made <b>without engagement</b>. <b>${validity}</b></body>` });
  assert.equal((html.match(/without engagement/g) ?? []).length, 1);
  assert.equal(html.split(validity).length, 2);
});

test('legacy mail uses the stored fixed date and older MAJA requests without validity omit the notice', async () => {
  const document = { number: 'AN-123', pdf, subject: 'Ihr Angebot' };
  const datedOffer = { ...offer, header: { ...offer.header, durationUntil: new Date('2027-01-08') } };
  const { body: legacy } = await assembleOfferMail(datedOffer, document);
  assert.match(legacy, /Dieses Angebot ist bis einschließlich 08\.01\.2027 gültig\./);
  const { body: english } = await assembleOfferMail({ ...datedOffer, language: 'en' }, document);
  assert.match(english, /This offer is valid up to and including 08\/01\/2027\./);
  const { body: maja } = await assembleOfferMail({ ...datedOffer, erpApi: true }, document);
  assert.doesNotMatch(maja, /Werktage|gültig/i);
});

test('German offer mail uses the selected contact and the weekday in Berlin', async () => {
  const document = { number: 'AN-123', pdf, subject: 'Ihr Angebot' };
  const contact = { contactSalutation: 'Frau', contactLastName: 'von Berg', contactName: 'Frau Eva von Berg' };
  const bodyAt = async (date, fields = contact) => (await assembleOfferMail({ ...offer, ...fields }, document, undefined, new Date(date))).body;

  assert.match(await bodyAt('2026-11-22T23:05:00Z'), /Sehr geehrte Frau von Berg,<br><br>ich hoffe, Sie haben einen guten Start in die Woche\.<br><br>Anbei/);
  assert.match(await bodyAt('2026-11-25T12:00:00Z', { contactSalutation: 'Herr', contactLastName: 'Koch' }),
    /Sehr geehrter Herr Koch,<br><br>ich hoffe, Ihre Woche ist bisher gut verlaufen\./);
  assert.match(await bodyAt('2026-11-27T12:00:00Z', { contactName: 'Herrn Max Koch' }),
    /Sehr geehrter Herr Max Koch,<br><br>ich hoffe, Sie haben schon ein paar schöne Pläne fürs Wochenende\./);
  for (const day of [24, 26, 28, 29]) {
    assert.match(await bodyAt(`2026-11-${day}T12:00:00Z`), /Sehr geehrte Frau von Berg,<br><br>anbei/);
  }
});

test('UBL quotation uses standard roles, terms, amounts and price units', () => {
  const xml = offerXml(offer, 'AN-123');
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const root = document.documentElement;
  assert.equal(root.localName, 'Quotation');
  assert.equal(root.namespaceURI, 'urn:oasis:names:specification:ubl:schema:xsd:Quotation-2');
  assert.match(xml, /<cac:SellerSupplierParty>[\s\S]*Verkäufer GmbH[\s\S]*Hauptstraße 1/);
  assert.match(xml, /<cac:BuyerCustomerParty>[\s\S]*K123[\s\S]*Musterkunde[\s\S]*Musterweg 1/);
  assert.match(xml, /<cac:DeliveryLocation>[\s\S]*Hamburg/);
  assert.doesNotMatch(xml, /<cac:DeliveryAddress>/);
  assert.match(xml, /30 Tage netto/);
  assert.match(xml, /<cbc:BaseQuantity unitCode="KGM">1000<\/cbc:BaseQuantity>/);
  assert.match(xml, /<cbc:PayableAmount currencyID="EUR">34989\.57<\/cbc:PayableAmount>/);
  assert.match(xml, /<cbc:LotNumberID>M-001<\/cbc:LotNumberID>/);
  assert.match(xml, /PPC &lt;7600&gt; &amp; Co\./);
  assert.match(xml, /<cbc:EndDate>2026-12-01<\/cbc:EndDate>/);
  assert.match(xml, /<cbc:Note>Valutadatum: 2026-12-02<\/cbc:Note>/);
  assert.doesNotMatch(xml, /49500/);

  const delivered = offerXml({ ...offer, batch: '', header: {
    ...offer.header, deliveryTerms: 'DAP', deliveryAddress: 'Werk 2\nHafenstraße 1', vatPercent: null,
  } }, 'AN-124');
  assert.match(delivered, /<cac:DeliveryAddress>[\s\S]*Hafenstraße 1/);
  assert.doesNotMatch(delivered, /<cac:DeliveryLocation>|<cac:TaxTotal>|<cbc:LotNumberID>/);
});

test('dummy output and stale BMS output cannot be passed to the production sender', async () => {
  assert.throws(() => readBmsOfferDocument(JSON.stringify({ ...original, source: 'sample' }), offer.messageKey));
  assert.throws(() => readBmsOfferDocument(JSON.stringify(original), 'old-request'));
  await assert.rejects(assembleOfferMail({ ...offer, recipientEmail: 'first@example.invalid,second@example.invalid' }, original));
  const fixture = await sampleOfferEml({ ...offer, senderEmail: 'real@company.example', recipientEmail: 'real@customer.example' });
  assert.match(fixture, /To: kunde@example\.invalid/);
  assert.match(fixture, /filename="Angebot-MUSTER-001\.pdf"/);
  assert.match(fixture, /filename="Angebot-MUSTER-001\.xml"/);
  assert.doesNotMatch(fixture, /real@customer\.example/);
});

test('MailService acceptance is not a confirmed dispatch', () => {
  assert.equal(classifyServiceStatus({ Status: 'Pending' }), 'submitted');
  assert.equal(classifyServiceStatus({ status: 'Sent' }), 'sent');
  assert.equal(classifyServiceStatus({ status: 'Failed' }), 'unknown');
  assert.equal(classifyServiceStatus({ status: 'Rejected' }), 'failed');
});
