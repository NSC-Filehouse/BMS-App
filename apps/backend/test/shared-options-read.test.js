const test = require('node:test');
const assert = require('node:assert/strict');
let calls = [];
let positions;
let sourceContactsJson;
require.cache[require.resolve('../src/db/access')] = { exports: {
  runSQLQueryAccess:async()=>{throw new Error('Unexpected ERP query');},
  runSQLQuerySqlServer: async (database, sql, params) => {
    calls.push({ sql, params });
    assert.equal((sql.match(/\?/g) || []).length, params.length);
    if (sql.includes('tblSprachenTexte')) return [{id:78,de:'Sackware',en:'Bags'},{id:79,de:'Siloware',en:'Silo/bulk'}];
    if (sql.includes('AS sourceMandantId')) return [
      { id: 1, sourceMandantId: 3, supplierName: 'Total Petrochemicals & Refining SA/NV', packagingText:'Bags and / or Bulk',sourceContactsJson },
      { id: 2, sourceMandantId: 19, supplierName: 'TotalEnergies' },
    ];
    return positions;
  },
} };
const { loadOffers } = require('../src/options/read');
test.beforeEach(() => { calls = [];sourceContactsJson=null;positions=[{ id: 10, optionId: 1 }, { id: 20, optionId: 2 }]; });

test('detail contacts expose only one named source person and optional phone, without raw source evidence',async()=>{
 for(const source of [null,'invalid',JSON.stringify({candidates:[]}),JSON.stringify({candidates:[{email:'sales@example.test'}]}),
  JSON.stringify({candidates:[{name:'Stuart Forsyth'},{name:'Other Person'}]})]) {
  sourceContactsJson=source;
  assert.equal((await loadOffers(null))[0].contact,null);
 }
 sourceContactsJson=JSON.stringify({candidates:[{name:'Stuart Forsyth',telefon:'+44 123 456',evidence:'private source'}]});
 let offer=(await loadOffers(null))[0];
 assert.deepEqual(offer.contact,{name:'Stuart Forsyth',email:'',phone:'+44 123 456'});
 assert.equal('sourceContactsJson' in offer,false);
 sourceContactsJson=JSON.stringify({candidates:[{name:'Stuart Forsyth',email:'STUART@example.test',telefon:' ',mobil:'+44 987 654'}]});
 assert.deepEqual((await loadOffers(null))[0].contact,{name:'Stuart Forsyth',email:'stuart@example.test',phone:'+44 987 654'});
 sourceContactsJson=JSON.stringify({candidates:[{name:'Stuart Forsyth'}]});
 assert.deepEqual((await loadOffers(null))[0].contact,{name:'Stuart Forsyth',email:'',phone:''});
});
test('shared pool returns different sources with canonical suppliers and applies status/date filters to both reads', async () => {
  const offers = await loadOffers(null, { optionId: 1 });
  assert.deepEqual(offers.map(offer => offer.sourceMandantId), [3, 19]);
  assert.ok(offers.every(offer => offer.supplierKey === 'totalenergies'));
  for (const { sql } of calls.filter(call=>!call.sql.includes('tblSprachenTexte'))) {
    assert.doesNotMatch(sql, /WHERE o\.op_MandantID IN/);
    assert.match(sql, /o\.op_GeloeschtAm IS NULL/);
    assert.match(sql, /o\.op_GueltigAb<=\?/);
    assert.match(sql, /o\.op_id=\?/);
    assert.match(sql, /o\.op_Geschaeftsstatus=N'open'/);
    assert.doesNotMatch(sql, /tb_status|optionPosition\.opp_op_id/);
  }
  assert.match(calls[1].sql, /COALESCE\(p\.opp_GueltigBis,o\.op_GueltigBis\)>=\?/);
});

test('selection lists retain only remaining or unconfirmed positions, independent of sibling purchases', async () => {
  positions = [
    { id: 10, optionId: 1, quantityMaxKg: 25000, orderedKg: 10000 },
    { id: 11, optionId: 1, quantityMaxKg: 20000, orderedKg: 20000 },
    { id: 12, optionId: 1, quantityMaxKg: 50000, orderedKg: 0 },
    { id: 20, optionId: 2, quantityMaxKg: 1000, orderedKg: 1001 },
  ];
  const listed = async () => (await loadOffers(null)).map(o => [o.id, o.positions.map(p => [p.id, p.remainingKg])]);
  assert.deepEqual(await listed(), [[1, [[10, 15000], [12, 50000]]]]);
  assert.match(calls[1].sql, /bp\.OptionPositionID=p\.opp_id AND b\.tb_company_id<>0/);
  positions[0].orderedKg += 7500;
  positions[2].orderedKg = 50000;
  assert.deepEqual(await listed(), [[1, [[10, 7500]]]]);
  positions[0].orderedKg += 7500;
  assert.deepEqual(await listed(), []);
  const [detail] = await loadOffers(null, { optionId: 1, includeAllocated: true });
  assert.deepEqual(detail.positions.map(p => p.remainingKg), [0, 0, 0]);
  positions[0].orderedKg -= 1000;
  positions.push({ id: 13, optionId: 1, quantityKind: 'minimum-and-stock', minimumOrderKg: 2000 });
  assert.deepEqual(await listed(), [[1, [[10, 1000], [13, null]]]]);
});

test('shared option reads add dictionary labels without replacing original packaging values',async()=>{
  positions=[{id:10,optionId:1,positionPackaging:'BAGS'}];
  const offer=(await loadOffers(null))[0], position=offer.positions[0];
  assert.equal(offer.packagingText,'Bags and / or Bulk');
  assert.deepEqual(offer.packagingDisplay,{de:'Sackware und/oder Siloware',en:'Bags and/or Silo/bulk'});
  assert.equal(position.positionPackaging,'BAGS');
  assert.deepEqual(position.packagingDisplay,{de:'Sackware',en:'Bags'});
  assert.equal(calls.filter(call=>call.sql.includes('tblSprachenTexte')).length,1);
});

test('a single candidate name is exposed only while its current material and MFI still fit',async()=>{
  const source={id:10,optionId:1,articleName:'PPH 3000 OG',quality:'Offgrade',mfi:1,candidateCount:1};
  positions=[{...source,singleCandidateJson:JSON.stringify({articleName:'PP Homo NT MFI 1 - 1,9 natur'})}];
  assert.equal((await loadOffers(null))[0].positions[0].singleCandidateName,'PP Homo NT MFI 1 - 1,9 natur');
  positions=[{...source,singleCandidateJson:JSON.stringify({articleName:'HDPE prime MFI 1 natur'})}];
  assert.equal((await loadOffers(null))[0].positions[0].singleCandidateName,null);
  positions=[{...source,candidateCount:2}];
  assert.equal((await loadOffers(null))[0].positions[0].singleCandidateName,null);
});
test('an explicit source scope still binds IDs; empty scopes never become global', async () => {
  await loadOffers([3, 19], { includeExpired: true });
  assert.deepEqual(calls[0].params.slice(0, 2), [3, 19]);
  assert.match(calls[0].sql, /WHERE o\.op_MandantID IN \(\?,\?\)/);
  assert.match(calls[1].sql, /COALESCE\(p\.opp_GueltigBis,o\.op_GueltigBis\)>=\?/);
  assert.match(calls[1].sql, /o\.op_IstDemo=0/);
  calls = [];
  assert.deepEqual(await loadOffers([]), []);
  assert.deepEqual(await loadOffers(), []);
  assert.equal(calls.length, 0);
});

test('list and detail availability follow recognized truck packaging and subtract already allocated kg',async()=>{
  for(const [packaging,weight,count,expected]of [['Sackware',24750,1,23750],['Octabins',24750,2,48500],['Siloware',25000,1,24000]]){
    positions=[{id:10,optionId:1,quantityKind:'truckloads',truckMin:count,truckMax:count,positionPackaging:packaging,
      normalizationJson:JSON.stringify({packaging,maxTruckLoadKg:weight,provenance:{packaging:{source:'original'}}}),orderedKg:1000}];
    const position=(await loadOffers(null,{optionId:1}))[0].positions[0];
    assert.equal(position.remainingKg,expected);assert.equal(position.truckLoadKg,weight);
  }
  positions=[{id:10,optionId:1,quantityKind:'truckloads',truckMax:1,positionPackaging:'Sackware / Big Bags / Octabins'}];
  assert.equal((await loadOffers(null))[0].positions[0].remainingKg,24750);
  positions=[{id:10,optionId:1,quantityKind:'truckloads',truckMax:1}];
  assert.equal((await loadOffers(null))[0].positions[0].remainingKg,24750);
  positions=[{id:10,optionId:1,quantityKind:'truckloads',truckMax:1,positionPackaging:'Octa',packagingTypeId:81,normalizationJson:JSON.stringify({provenance:{packaging:{source:'original'}}})}];
  assert.equal((await loadOffers(null))[0].positions[0].remainingKg,24750);
});
