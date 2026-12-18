const test=require('node:test');
const assert=require('node:assert/strict');
const { canReviewOptions, REVIEW_MAIL_USERS, pilotFeaturesForIdentity }=require('../src/pilot-features');
const { prepareReview,viewLine,commercial }=require('../src/options/review-fields');
const { message }=require('../src/db/option-review-mail');

const tbr={shortCode:'TBR',personNumber:213,userId:'Techen',active:true};
test('only the exact active reviewer accounts can review, TBR receives no purchasing rights',()=>{
  assert.deepEqual(REVIEW_MAIL_USERS.map(u=>u.shortCode).sort(),['KMU','PBO','TBR']);
  for(const account of [...REVIEW_MAIL_USERS,{shortCode:'AKI',userId:'kimaz',personNumber:1},
    {shortCode:'NSC',userId:'n.schroeder',personNumber:227},{shortCode:'MFR',userId:'m.frank',personNumber:130}]){
    assert.ok(canReviewOptions({...account,active:true}));
    assert.ok(!canReviewOptions({...account,active:false}));
    assert.ok(!canReviewOptions({...account,active:true,userId:'other'}));
  }
  assert.equal(pilotFeaturesForIdentity(tbr).options,true);
  assert.equal(pilotFeaturesForIdentity(tbr).purchaseOrders,false);
  assert.equal(pilotFeaturesForIdentity(tbr,{readOnly:false}).options,false);
});
const original={target:3,head:{supplierName:'Test',validFrom:'2026-01-01',validUntil:'2026-02-01',negotiable:'unknown',incoterm:'EXW'},
  contact:{name:null},positions:[1,2].map(id=>({id,articleName:'Produkt '+id,price:950,priceUnit:'EUR/t',currency:'EUR',
    quantityMin:10,quantityMax:20,quantityUnit:'t'}))};
const body=()=>({...original,positions:original.positions.map(p=>({...p,confirmed:true,articleIndex:'123'}))});
test('all positions must be explicitly confirmed, even if an article has been suggested',()=>{
  assert.deepEqual(prepareReview(original,body()).changes,[]);
  for(const change of [{confirmed:false},{confirmed:'true'},{articleIndex:''},{id:1}]){
    const request=body();
    Object.assign(request.positions[1],change);
    assert.throws(()=>prepareReview(original,request),/Position 2/);
  }
  assert.throws(()=>prepareReview(original,{...body(),positions:[]}),/alle Positionen/);
});
test('reason required for target, contact, header and individual line edits, actual before and after values only',()=>{
  for(const data of [{target:2},{contact:{name:'Anna Meyer'}},{head:{incoterm:'CIF'}}]){
    assert.throws(()=>prepareReview(original,{...body(),...data,reason:'  '}),/begründen/);
  }
  const input=body();
  Object.assign(input.positions[1],{price:'1,25',priceUnit:'EUR/kg',quantityMin:'12,5',supplierKey:'bad'});
  assert.throws(()=>prepareReview(original,input),/begründen/);
  const review=prepareReview(original,{...input,reason:' Korrektur '});
  assert.equal(review.reason,'Korrektur');
  assert.equal(review.changes.length,3);
  assert.deepEqual(review.changes.find(c=>c.field==='price'),{positionId:2,field:'price',before:950,after:1.25});
  assert.equal(review.positions[1].supplierKey,undefined);
  const n=commercial(review.positions[1],review.head,{packagingTypes:[]},{pricePerTonne:950,quantityMinKg:10000},review.changes);
  assert.equal(n.quantityMinKg,12500);
  assert.equal(n.pricePerTonne,1250);
});
test('rejects invalid dates, reversed ranges and inconsistent price units',()=>{
  const request=body();
  request.reason='Test';
  assert.throws(()=>prepareReview(original,{...request,head:{validUntil:'2026-02-31'}}),/Datum/);
  request.positions[1].quantityMin=25;
  assert.throws(()=>prepareReview(original,request),/Position 2/);
  request.positions[1].quantityMin=10;
  request.positions[1].currency='USD';
  assert.throws(()=>prepareReview(original,request),/Währung/);
});
test('editor uses effective quantity, price and PDF measurements',()=>{
  const p=viewLine({opp_id:5,opp_MengeVon:999,opp_NormalisierungJson:JSON.stringify({quantityMinKg:25000,quantityUnit:'t',
    priceUnit:'EUR/kg',pricePerTonne:980}),opp_MFI:2,opp_QuellaufbereitungJson:JSON.stringify({mfiMeasurements:[{min:5,condition:'190°C'}]})});
  assert.equal(p.price,0.98);
  assert.equal(p.quantityMin,25);
  assert.equal(p.mfi,5);
});
test('routing links differ, reviewer notes never enter distributor copy',()=>{
  const job={id:17,mandant:'Frupack',code:'TBR',data:JSON.stringify({supplier:'Test',count:2,
    lines:original.positions,reason:'Interner Text',validUntil:'2026-02-01'})};
  assert.match(message(job).body,/options\/17\?review=1/);
  const approved=message({...job,code:'Verteiler'});
  assert.match(approved.body,/Produkt 2/);
  assert.match(approved.body,/options\/17$/);
  assert.doesNotMatch(approved.body,/Interner Text|review=1/);
  assert.notEqual(approved.clientMessageId,message(job).clientMessageId);
});
