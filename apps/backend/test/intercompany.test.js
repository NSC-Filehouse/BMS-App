const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLines, assertAvailable } = require('../src/db/intercompany');
const { customerOffer } = require('../src/routes/intercompany.routes');
const {
  offerXml,
  createSampleOfferPdf,
  assembleOfferMail,
  sampleMailContent,
} = require('../src/options/offer-documents');
const stock = [
  {
    beNumber: '0-02-26-00001-01',
    warehouseId: 'LG0001',
    articleIndex: 'A',
    article: 'Testartikel',
    available: 100,
  },
];
const line = {
  sourceBe: stock[0].beNumber,
  warehouse: 'LG0001',
  internal: true,
  quantity: 55,
  price: 1800,
  cost: 1500,
};

test('both roles draw from one physical source and reject aggregate over-allocation', () => {
  assert.equal(assertAvailable(stock, [line, { ...line, internal: false, quantity: 45 }]).length, 2);
  assert.throws(() => assertAvailable(stock, [line, { ...line, internal: false }]), /verfügbar/);
  assert.throws(() => assertAvailable(stock, [{ ...line, warehouse: 'LG0002' }]), /verfügbar/);
});

test('rejects invalid quantities, source roles, prices and unintended reservations', () => {
  for (const delta of [
    { quantity: 0 },
    { cost: 0 },
    { internal: 'false' },
    { quantity: 0.1 },
    { price: Infinity },
    { until: '2027-02-30' },
  ]) {
    assert.throws(() => parseLines([{ ...line, ...delta }], 'offer'));
  }
  assert.throws(() => parseLines([{ ...line, until: '2027-01-15' }], 'sale'));
  assert.equal(parseLines([line], 'offer')[0].until, null);
});

test('offer PDF, XML and test EML receive only customer-facing fields', async () => {
  const data = customerOffer({
    Id: 17,
    CreatedAt: new Date(),
    CustomerName: 'Kunde',
    CustomerId: '1234',
    CreatedBy: 'NSC',
    lines: [
      {
        Article: 'Polymer',
        ArticleIndex: 'A',
        QuantityKg: 55,
        SalePrice: 1800,
        SourceBe: 'PRIVATE-BE',
        PurchasePrice: 1312.34,
        InternalPurchase: true,
        WarehouseId: 'LG9911',
        ErpSalesPositionId: 'PRIVATE-AB',
      },
    ],
  });
  const xml = offerXml(data, data.bmsOfferNumber);
  assert.doesNotMatch(JSON.stringify(data) + xml, /PRIVATE-|1312\.34|LG9911|Lieferseite/);
  assert.match(xml, /Polymer/);
  const pdf = await createSampleOfferPdf(data);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const mail = await assembleOfferMail(data, { number: data.bmsOfferNumber, subject: 'Testangebot', pdf });
  assert.equal(mail.attachments.length, 3);
  assert.match(sampleMailContent(mail), /message\/|multipart\/mixed/);
});
