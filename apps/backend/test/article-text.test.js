const test = require('node:test');
const assert = require('node:assert/strict');
const { articleTextFields, compose, fromPurchase } = require('../src/db/article-text');
const { offerRequest } = require('../src/offers/bms-offer-api');

const labels = { de: 'statistische Warennummer', en: 'Commodity Code' };
const row = { language: 'en', description: 'Beschreibung', translation: 'Product',
  articleGroup: 3, statNr: '0123456789', purchaseExtra: '## Sondertext ##' };

test('offers, purchases and direct orders have different defaults and fall back to German', () => {
  const text = (kind, fields = {}, id = 3) => compose(kind, id, { ...row, ...fields }, labels).text;
  assert.equal(text('offer'), 'Product');
  assert.equal(text('offer', { translation: ' ' }), 'Beschreibung');
  assert.equal(text('purchase'), 'Product\r\nCommodity Code: 0123456789\r\n## Sondertext ##');
  for (const id of [6, 8]) assert.equal(text('purchase', {}, id), 'Product\r\n## Sondertext ##');
  assert.equal(text('order'), 'Product\r\nCommodity Code: 0123456789');
  assert.equal(text('order', { articleGroup: '999' }), 'Product');
  assert.equal(text('order', { language: 'de', translation: null, statNr: null }), 'Beschreibung\r\nstatistische Warennummer:');
});

test('stock orders take only the public parts of the BE, even for empty or malformed text', () => {
  const order = purchaseText => compose('order', 3, { ...row, fromPurchase: '3-02-26-01154-01', purchaseText }, labels);
  assert.equal(order('VK\r\n## intern\r\nmehr ##\r\nHinweis ## 2 ##').text, 'VK\r\n\r\nHinweis');
  assert.equal(order('').text, '');
  assert.equal(order(null).text, '');
  assert.deepEqual(fromPurchase('öffentlich ## intern'), { text: 'öffentlich', incomplete: true });
});

test('absence, clearing and multiline edits are distinct across saves and offer API JSON', () => {
  const previous = { articleText: 'Alt', articleTextOriginal: 'Stamm' };
  assert.deepEqual(articleTextFields({}, previous), previous);
  assert.throws(() => articleTextFields({ articleText: false }), /Artikeltext/);
  const values = ['', '  Ä\n\nZweite Zeile  ', '##' + 'x'.repeat(5000)];
  for (const value of values) {
    const saved = articleTextFields({ articleText: value, articleTextOriginal: 'Neu' }, previous);
    assert.deepEqual(saved, { articleText: value, articleTextOriginal: 'Stamm' });
    const data = offerRequest({}, {}, [{ article: 'Name', description: saved.articleText }, {}], 1);
    const [edited, omitted] = JSON.parse(JSON.stringify(data)).positionen;
    assert.equal(edited.artikeltext, 'Name');
    assert.equal(edited.zusatztext, value);
    assert.equal(Object.hasOwn(omitted, 'zusatztext'), false);
  }
});
