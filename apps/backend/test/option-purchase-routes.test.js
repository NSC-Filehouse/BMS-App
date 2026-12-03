const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const express=require('express');
const {createHttpError}=require('../src/utils');
let identity={shortCode:'NSC',personNumber:227,userId:'n.schroeder',active:true};
let price=987,expired=false,remainingKg=10000,quantityRequests=[],truckOffer=false, articleConfirmations=[];
const contactRows=[{id:41,name:'Herr Source Contact',firstName:'Source',lastName:'Contact',email:'source@borealisgroup.com',ranking:2},{id:42,name:'Other Contact',email:'other@borealisgroup.com',ranking:1}];
const source={opp_id:10,opp_op_id:1,opp_Artikelname_Lieferant:'Supplier grade',opp_Verpackung:'Sackware',opp_Verpackungsart_id:78,packagingSource:'original',packagingEvidence:'25kg bags',sourceMandantId:3,incoterm:'FCA',loadingLocation:'Werk',supplierName:'Borealis'};
const incoterms = {
  de: [
    { id: 25, text: 'CPT / Frachtfrei' },
    { id: 24, text: 'DAP / Geliefert Benannter Ort' },
    { id: 26, text: 'DDP / Geliefert Verzollt' },
    { id: 29, text: 'FCA / Frei Frachtführer' },
  ],
  en: [{ id: 35, text: 'DAP / Delivered At Place' }, { id: 40, text: 'FCA / Free Carrier' }],
};
const mod={exports:{}};
const deps={
  express,'../utils':require('../src/utils'),
  '../incoterm':require('../src/incoterm'),
  '../middlewares/mandant.middleware':{requireMandant:(req,res,next)=>{req.database={firmaId:10};req.userIdentity=identity;next();}},
  '../middlewares/pilot-feature.middleware':require('../src/middlewares/pilot-feature.middleware'),
  '../pilot-features':require('../src/pilot-features'),
  '../options/purchase-source':{
    confirmOptionQuantity:async(id,positionId,body,actor)=>{quantityRequests.push({id,positionId,body,actor});return {offeredKg:25000,orderedKg:0,remainingKg:25000,confirmedQuantityKg:25000};},
    loadOptionPosition:async()=>{if(expired)throw createHttpError(422,'Expired',{code:'OPTION_NOT_AVAILABLE'});return {...source,opp_PreisProTonne:price,...(truckOffer?{opp_Mengenart:'truckloads',truckMax:2,confirmedPackagingTypeId:79}: {})};},
    loadOptionAvailability:async()=>({offeredKg:truckOffer?50000:25000,orderedKg:(truckOffer?50000:25000)-remainingKg,remainingKg}),
    supplierCandidates:async(database)=>{assert.equal(database.firmaId,10);return [{id:'LF0124',name:'Borealis Polymers N.V.',plausible:true}];},
    validateOptionSupplier:async(database,_source,id)=>{
      assert.equal(database.firmaId,10);
      if(id!=='LF0124')throw createHttpError(422,'Supplier mismatch',{code:'OPTION_SUPPLIER_MISMATCH'});
      return {id,name:'Borealis Polymers N.V.'};
    },
    purchaseCandidates:async(_db,_source,options)=>{assert.equal(options.all,true);return {data:[{articleIndex:'TARGET',articleName:'Target article'}],total:1};},
    validateOptionArticle:async(database,_source,line)=>{assert.equal(database.firmaId,10);assert.equal(line.articleIndex,'TARGET');return {articleIndex:'TARGET',articleName:'Target article'};},
  },
  '../db/purchase-order-values': {
    loadPurchaseOptions: async (database, lang) => {
      assert.equal(database.firmaId, 10);
      return { packagingTypes: [{ id: 78, text: 'Sackware', aliases: ['Sackware', 'Bags'] },
        { id: 79, text: 'Siloware', aliases: ['Siloware', 'Silo/bulk'] }], incoterms: incoterms[lang] };
    },
    loadPurchasePackagingOptions: async () => [{ id: 78, text: 'Sackware', aliases: ['Sackware', 'Bags'] }, { id: 79, text: 'Siloware', aliases: ['Siloware', 'Silo/bulk'] }],
    purchaseTruckLoadKg: require('../src/db/purchase-order-values').purchaseTruckLoadKg,
    loadSupplierTerms: async () => ({ supplierContact: 'Other Contact', contacts: contactRows }),
  },
  '../options/price-plausibility':require('../src/options/price-plausibility'),
  '../options/packaging-display':require('../src/options/packaging-display'),
  '../options/purchase-quantity':require('../src/options/purchase-quantity'),
  '../options/supplier-contacts':require('../src/options/supplier-contacts'),
  '../options/manual-purchase-location':require('../src/options/manual-purchase-location'),
  '../options/article-name-rules': {
    confirmArticleNameRule: async (database, id, positionId, selection, _identity, actor) => {
      articleConfirmations.push({ mandant: database.firmaId, id, positionId, selection, actor });
      return { articleIndex: selection.articleIndex, articleName: 'Target article' };
    },
    revokeArticleNameConfirmation: async (database, id, positionId, selection) => {
      articleConfirmations.push({ revoked: true, mandant: database.firmaId, id, positionId, selection });
      return null;
    },
  },
};
new Function('require','module',fs.readFileSync(path.join(__dirname,'../src/routes/option-purchases.routes.js'),'utf8'))(name=>{assert.ok(name in deps,name);return deps[name];},mod);
const app=express();app.use(express.json());app.use(mod.exports);app.use((e,req,res,next)=>res.status(e.status||500).json({error:{message:e.message,code:e.details?.code}}));
let server,base;
test.before(async()=>{server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});base=`http://127.0.0.1:${server.address().port}/options/1/positions/10/purchase`;});
test.after(()=>new Promise(resolve=>server.close(resolve)));
test.beforeEach(()=>{identity={shortCode:'NSC',personNumber:227,userId:'n.schroeder',active:true};expired=false;price=987;remainingKg=10000;quantityRequests=[];truckOffer=false;});
const select=(body,lang='de')=>fetch(`${base}/selection`,{method:'POST',headers:{'Content-Type':'application/json','x-lang':lang},body:JSON.stringify(body)});
const choice=()=>({supplierId:'LF0124',articleIndex:'TARGET',supplierConfirmed:true,articleConfirmed:true,packagingTypeId:78});

test('PBO can confirm a selection for the purchase cart', async () => {
  identity = { shortCode: 'PBO', personNumber: 81, userId: 'bohmbach', active: true };
  const response = await select(choice());
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data.position.articleIndex, 'TARGET');
});

test('one supplier or article never replaces explicit selection',async()=>{
  assert.equal((await fetch(`${base}/suppliers`)).status,200);
  assert.equal((await fetch(`${base}/articles`)).status,200);
  assert.equal((await select({...choice(),supplierConfirmed:false})).status,422);
  assert.equal((await select({...choice(),articleConfirmed:false})).status,422);
  articleConfirmations = [];
  assert.equal((await select(choice())).status, 200);
  assert.deepEqual(articleConfirmations, []);
});

test('only an explicit article confirmation saves the active mandant ID used for purchasing', async () => {
  articleConfirmations = [];
  const confirm = body => fetch(`${base}/article-confirmation`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const selection = { articleIndex: 'TARGET', optionArticleName: 'Supplier grade' };
  assert.equal((await confirm(selection)).status, 422);
  assert.deepEqual(articleConfirmations, []);
  const response = await confirm({ ...selection, confirmed: true });
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.deepEqual(articleConfirmations, [{ mandant: 10, id: '1', positionId: '10', selection, actor: 'NSC' }]);
  const purchase = await select({ ...choice(), articleIndex: data.articleIndex });
  assert.equal((await purchase.json()).data.position.articleIndex, 'TARGET');
  const revoke = await confirm({ ...selection, confirmed: false });
  assert.equal(revoke.status, 200);
  assert.equal((await revoke.json()).data, null);
  assert.deepEqual(articleConfirmations.at(-1), { revoked: true, mandant: 10, id: '1', positionId: '10', selection });
});

test('a manually entered option loading location is passed through as the selected pickup', async () => {
  const text = 'Neues Lager\nHafenstraße 2\n2030 Antwerpen\nBE — Belgien';
  const response = await select({ ...choice(), manualLoadingLocation: text, loadingLocationCity: 'Antwerpen' });
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data.header.loadingLocationText, text);
  assert.equal(data.header.loadingLocationCity, 'Antwerpen');
  assert.equal(data.header.loadingLocationChanged, true);
});

test('selection adopts a complete pickup from the option with its location details', async () => {
  const original = source.loadingLocation;
  try {
    source.loadingLocation = 'Werk\nRue 1\n59000 Lille\nFR';
    const { data } = await (await select(choice())).json();
    assert.equal(data.header.loadingLocationText, source.loadingLocation);
    assert.equal(data.header.loadingLocationCity, 'Lille');
    assert.equal(data.header.loadingLocationCountryCode, 'FR');
    assert.equal(data.header.loadingLocationChanged, true);
  } finally {
    source.loadingLocation = original;
  }
});

test('purchase preview translates offered packaging alternatives while retaining the source',async()=>{
  const original=source.opp_Verpackung;
  try {
    source.opp_Verpackung='Bags and / or Bulk';
    const {meta}=await(await fetch(`${base}/suppliers`)).json();
    assert.equal(meta.sourcePackaging,'Bags and / or Bulk');
    assert.deepEqual(meta.sourcePackagingDisplay,{de:'Sackware und/oder Siloware',en:'Bags and/or Silo/bulk'});
  } finally {source.opp_Verpackung=original;}
});
test('selection returns confirmed target data and preserves offer price and manual source location',async()=>{
  const response=await select(choice());assert.equal(response.status,200);const {data}=await response.json();
  assert.equal(data.position.optionId,1);assert.equal(data.position.optionPositionId,10);assert.equal(data.position.articleIndex,'TARGET');
  assert.equal(data.position.purchasePrice,987);assert.equal(data.position.amount,10000);
  assert.equal(data.header.loadingLocationSource,'manual');assert.equal(data.header.deliveryTermId,29);
  assert.equal(data.header.deliveryTermText,'FCA / Frei Frachtführer');
  assert.equal('windowsUser' in data.position,false);
});

test('selection maps the option code to its ERP ID and label in the requested language', async () => {
  const original = source.incoterm;
  try {
    for (const [value, lang, id, text] of [
      [' fca / Free Carrier ', 'de', 29, 'FCA / Frei Frachtführer'],
      ['FCA / Frei Frachtführer', 'en', 40, 'FCA / Free Carrier'],
      ['DAP Incoterms 2020', 'de', 24, 'DAP / Geliefert Benannter Ort'],
      ['FCA / DDP (Incoterms 2020)', 'de', 25, 'CPT / Frachtfrei'],
      ['FCAfoo', 'de', 25, 'CPT / Frachtfrei'],
      ['EXW / Ex Works', 'de', 25, 'CPT / Frachtfrei'],
      ['', 'de', 25, 'CPT / Frachtfrei'],
    ]) {
      source.incoterm = value;
      const response = await select(choice(), lang);
      assert.equal(response.status, 200);
      const { data } = await response.json();
      assert.equal(data.header.deliveryTermId, id, value);
      assert.equal(data.header.deliveryTermText, text, value);
    }
  } finally {
    source.incoterm = original;
  }
});

test('selection falls back to CPT when an ambiguous ERP code has no exact label', async () => {
  const original = source.incoterm;
  incoterms.de.push({ id: 101, text: 'FCA / Abholstelle' });
  try {
    source.incoterm = 'FCA / Free Carrier';
    const noMatch = await (await select(choice())).json();
    assert.equal(noMatch.data.header.deliveryTermId, 25);
    assert.equal(noMatch.data.header.deliveryTermFromOption, false);
    source.incoterm = 'FCA / Frei Frachtführer';
    const exact = await (await select(choice())).json();
    assert.equal(exact.data.header.deliveryTermId, 29);
  } finally {
    source.incoterm = original;
    incoterms.de.pop();
  }
});

test('selection defaults to the remaining maximum and accepts only positive available gram-precise partial amounts',async()=>{
 remainingKg=20000;
 assert.equal((await(await select(choice())).json()).data.position.amount,20000);
 assert.equal((await(await select({...choice(),amount:'12500.001'})).json()).data.position.amount,12500.001);
 for(const amount of [null,'',0,-1,20000.001,0.0001,'bad']) {
  const response=await select({...choice(),amount});
  assert.equal(response.status,422,String(amount));
  assert.equal((await response.json()).error.code,'OPTION_QUANTITY_EXCEEDED');
 }
 truckOffer=true;remainingKg=50000;
 assert.equal((await(await select({...choice(),amount:30000})).json()).data.position.amount,30000);
 assert.equal((await select({...choice(),amount:49500.001})).status,422);
});
test('source contact exact email wins over ranking and is carried to the order header',async()=>{
 source.sourceContactsJson=JSON.stringify({candidates:[{email:'source@borealisgroup.com',name:'Source Contact'}]});
 try{
  const {meta,data}=await(await fetch(`${base}/contacts?supplierId=LF0124`)).json();
  assert.equal(meta.selectedId,41);assert.equal(data.length,2);
  assert.equal((await(await select(choice())).json()).data.header.supplierContact,'Herr Source Contact');
  const { data: selected } = await (await select({ ...choice(), contactId: 42, contactSelected: true })).json();
  assert.equal(selected.header.supplierContact, 'Other Contact');
  assert.equal(selected.header.supplierContactId, 42);
  assert.equal(selected.header.supplierContactSelected, true);
  assert.equal((await(await select({...choice(),contactId:null})).json()).data.header.supplierContact,'');
  assert.equal((await select({...choice(),contactId:9000})).status,422);
  assert.equal((await fetch(`${base}/contacts?supplierId=UNRELATED`)).status,422);
 }finally{delete source.sourceContactsJson;}
});
test('missing source match does not silently substitute a ranking-1 contact',async()=>{
 assert.equal((await(await fetch(`${base}/contacts?supplierId=LF0124`)).json()).meta.selectedId,null);
 assert.equal((await(await select(choice())).json()).data.header.supplierContact,'');
});
test('unknown price never becomes zero and an exhausted or expired option cannot be selected',async()=>{
  price=null;const response=await(await select(choice())).json();assert.equal(response.data.position.purchasePrice,'');
  remainingKg=0;assert.equal((await select(choice())).status,422);
  expired=true;assert.equal((await fetch(`${base}/articles`)).status,422);
});
test('all purchase selection endpoints enforce existing feature access',async()=>{
  identity={shortCode:'OTHER',active:true};
  assert.equal((await fetch(`${base}/suppliers`)).status,403);
  assert.equal((await fetch(`${base}/articles`)).status,403);
  assert.equal((await fetch(`${base}/contacts?supplierId=LF0124`)).status,403);
  assert.equal((await select(choice())).status,403);
  assert.equal((await fetch(`${base}/quantity`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({totalKg:25000,quantityConfirmed:true})})).status,403);
  assert.equal(quantityRequests.length,0);
});
test('quantity confirmation uses the same guarded option context and authenticated actor',async()=>{
  const response=await fetch(`${base}/quantity`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({totalKg:25000,quantityConfirmed:true,actor:'forged'})});
  assert.equal(response.status,200);assert.equal((await response.json()).data.confirmedQuantityKg,25000);
  assert.equal(quantityRequests[0].id,'1');assert.equal(quantityRequests[0].positionId,'10');assert.equal(quantityRequests[0].actor,'NSC');
});
test('truck selection calculates kg from source count and packaging without a manual quantity confirmation',async()=>{
  truckOffer=true;remainingKg=50000;
  const response=await(await fetch(`${base}/suppliers`)).json();
  assert.equal(response.meta.truckOffer,true);assert.equal(response.meta.offeredTrucks,2);assert.equal(response.meta.packagingTypes.length,2);
  assert.equal(response.meta.sourcePackagingTypeId,78);assert.equal(response.meta.sourcePackagingSource,'original');assert.equal(response.meta.sourcePackagingEvidence,'25kg bags');
  assert.equal((await select({...choice(),packagingTypeId:null})).status,422);
  const bags=await(await select({...choice(),packagingTypeId:78})).json();
  assert.equal(bags.data.position.offeredKg,49500);assert.equal(bags.data.position.remainingKg,49500);assert.equal(bags.data.position.amount,49500);
  const chosen=await(await select({...choice(),packagingTypeId:79})).json();
  assert.equal(chosen.data.header.packagingTypeId,79);assert.equal(chosen.data.header.packagingType,'Siloware');
  assert.equal(chosen.data.position.originalPackagingType,'Sackware');assert.equal(chosen.data.position.amount,50000);
  assert.equal(chosen.data.position.optionPackagingTypeId,79);
  assert.equal(chosen.data.position.offeredKg,50000);assert.equal(quantityRequests.length,0);
  remainingKg=250;
  assert.equal((await select({...choice(),packagingTypeId:78})).status,422);
});
