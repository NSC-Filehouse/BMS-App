const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

function fixture(rows = Array.from({length:42},(_,i)=>({articleIndex:String(i),articleName:`Artikel ${i}` }))){
  const calls=[];
  const execute=async(_db,sql,params)=>{
    calls.push({sql,params});assert.equal((sql.match(/\?/g)||[]).length,params.length);
    if(sql.includes('COUNT(*)'))return [{total:42}];
    const result=sql.includes('OFFSET')?rows.slice(0,30):rows;
    return sql.includes('tblOptionenArtikelKandidaten')?result.map(row=>({oak_DatenJson:JSON.stringify(row),oak_oab_id:7})):result;
  };
  const dependencies={
    '../db/access':{runSQLQueryAccess:execute,runSQLQuerySqlServer:execute},
    '../config':{sql:{database:'central'}},'./article-catalog':{articleSelect:()=> 'SELECT articleIndex FROM articles WHERE active=1'},
    './matching-contract':{queueSql:()=>''},'./mfi-compatibility':require('../src/options/mfi-compatibility'),
    './material-facts':require('../src/options/material-facts'),
  };
  const mod={exports:{}};
  new Function('require','module',fs.readFileSync(path.join(__dirname,'../src/options/matching-service.js'),'utf8'))(name=>{
    assert.ok(name in dependencies,name);return dependencies[name];
  },mod);
  return {calls,candidatesFor:mod.exports.candidatesFor};
}
const position={id:10,snapshotId:7,candidateCount:42};

test('option purchase receives all 42 stored suggestions in one query without paging',async()=>{
  const f=fixture(),result=await f.candidatesFor({firmaId:3},position,{all:true});
  assert.equal(result.data.length,42);assert.equal(result.total,42);assert.equal(f.calls.length,1);
  assert.doesNotMatch(f.calls[0].sql,/OFFSET|FETCH NEXT/);assert.deepEqual(f.calls[0].params,['7',10,3]);
});
test('manual purchase search also receives all results while other candidate consumers retain paging',async()=>{
  const f=fixture(),result=await f.candidatesFor({firmaId:3},position,{q:'LDPE',all:true});
  assert.equal(result.data.length,42);assert.equal(result.total,42);assert.equal(f.calls.length,1);
  assert.doesNotMatch(f.calls[0].sql,/OFFSET|FETCH NEXT/);
  const ordinary=await f.candidatesFor({firmaId:3},position);
  assert.equal(ordinary.data.length,30);assert.equal(ordinary.total,42);assert.match(f.calls[1].sql,/OFFSET/);
});

test('manual MFI search matches exact values and inclusive ranges before paging', async () => {
  const f = fixture([
    {articleName: 'PP 3,5', mfi: 35},
    {articleName: 'PP A', mfi: 3.5},
    {articleName: 'PP B', mfi: 2, mfiTo: 3.5},
    {articleName: 'PP MFR 3,5–4', mfi: 4},
    {articleName: 'PP MFI 4–5', mfi: 3.5},
    {articleName: 'PP MFI 3,51'},
    {articleName: 'PP 3,5'},
  ]);
  const all = await f.candidatesFor({}, position, {q:'MFI 3,5', all:true});
  assert.deepEqual(all.data.map(row => row.articleName), ['PP A', 'PP B', 'PP MFR 3,5–4']);
  assert.deepEqual(f.calls[0].params, [3.5]);
  const page = await f.candidatesFor({}, position, {q:'PP MFI 3.5', page:2, pageSize:1});
  assert.equal(page.total, 3);
  assert.equal(page.data[0].articleName, 'PP B');
  assert.deepEqual(f.calls[1].params, ['%PP%', 3.5]);
  assert.doesNotMatch(f.calls[1].sql, /OFFSET/);
});
