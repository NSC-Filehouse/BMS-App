const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const sqlDirectory=path.resolve(__dirname,'../sql');
const sql=fs.readFileSync(path.join(sqlDirectory,'install_BMSApp.sql'),'utf8');
const tables=[...sql.matchAll(/CREATE TABLE \[BMSApp\]\.\[([^\]]+)\]/g)].map(m=>m[1]);
const requiredTables=[
 'ContactCreationOperation','CreditLimitMailOutbox','CreditLimitRequestState','CustomerCreation','CustomerCreationMandant','CustomerCreationRollback','CustomerCreationSnapshot','DailyVlMailOutbox','DeliveryAddressOperation',
 'OfferCustomerReply','OfferReplyNotification','OfferErpRollback','OfferErpSubmission','OptionArticleNameRule','OptionArticleNameRuleMandant','OptionOfferDocument','OptionOfferMailOutbox','OrderMailOutbox','OrderReminderState','PurchaseOrderCsMailOutbox','PurchaseOrderMailOutbox','PushMandantSetting','PushSubscription',
 'tbl_Temp_Aktivitaet','tbl_Temp_Ang_Position','tbl_Temp_Angebot','tbl_Temp_Auf_Position','tbl_Temp_Auftrag','tbl_Temp_Auftrag_Anhang','tbl_Temp_Best_Position','tbl_Temp_Bestellung','tbl_Temp_Bestellung_Anhang',
 'tblOptionen','tblOptionenAbgleich','tblOptionenAbgleichAuftrag','tblOptionenArtikelKandidaten','tblOptionenArtikelMapping','tblOptionenLieferantenKonto','tblOptionenLieferantenRegel',
 'tblOptionenMailEreignis','tblOptionenMailVerarbeitung','tblOptionenPositionen','tblOptionenReaderLaufzeit','tblOptionenReaderSteuerung',
 'TempOrderReworkPushState','Timeline','VlMailOrderState','VlMailOutbox','VlMailUserSetting','VlMailWorkerState','VlSalePushState'
];
test('one self-contained installer covers every operational table, including base orders and the Reader',()=>{
 assert.deepEqual(fs.readdirSync(sqlDirectory).filter(name=>name.endsWith('.sql')),['install_BMSApp.sql']);
 assert.deepEqual([...tables].sort(),requiredTables.sort());
 assert.equal(new Set(tables).size,tables.length);
 assert.doesNotMatch(sql,/^\s*(?:USE\s|:r\s)/im,'database is selected by the caller; no include dependencies');
 assert.doesNotMatch(sql,/OptionenReplay_|OptionenTestReplayBackup_|\b(?:DROP\s+TABLE|DELETE\s+FROM|INSERT\s+INTO)\b/i,'installer contains no test fixtures or business-data changes');
});
test('the operator table list covers every installed table exactly once',()=>{
 const documentation=fs.readFileSync(path.resolve(__dirname,'../../../docs/DATENBANKTABELLEN.md'),'utf8');
 const listed=[...documentation.matchAll(/^\| `([^`]+)` \|/gm)].map(m=>m[1]);
 assert.deepEqual(listed.sort(),[...tables].sort());
});
test('current identity keys, order/option relationships and source storage are present',()=>{
 assert.match(sql,/\[ta_id\] \[int\] IDENTITY\(1,1\)/);
 assert.match(sql,/\[tap_id\] \[int\] IDENTITY\(1,1\)/);
 assert.match(sql,/FOREIGN KEY \(\[opp_AktuellerAbgleichID\], \[opp_id\]\) REFERENCES \[BMSApp\]\.\[tblOptionenAbgleich\] \(\[oab_id\], \[oab_opp_id\]\)/);
 for(const column of ['op_AnbieterKontaktJson','op_QuelleMailbilderJson','OptionID','OptionPositionID','ta_delivery_address_id'])assert.ok(sql.includes(`[${column}]`));
});
test('position references are nullable, upgradeable and checked against the target position keys',()=>{
 const relationships=[
  ['tbl_Temp_Ang_Position','tagp_order_position_id','tbl_Temp_Auf_Position','tap_id'],
  ['tbl_Temp_Ang_Position','tagp_option_position_id','tblOptionenPositionen','opp_id'],
  ['tbl_Temp_Auf_Position','tap_purchase_position_id','tbl_Temp_Best_Position','tbp_id'],
  ['tbl_Temp_Auf_Position','tap_offer_position_id','tbl_Temp_Ang_Position','tagp_id'],
  ['tbl_Temp_Auf_Position','tap_option_position_id','tblOptionenPositionen','opp_id'],
  ['tbl_Temp_Best_Position','tbp_order_position_id','tbl_Temp_Auf_Position','tap_id'],
 ];
 for(const [table,column,target,key] of relationships){
  const definition=sql.split(`CREATE TABLE [BMSApp].[${table}] (`)[1].split(");');")[0];
  assert.ok(definition.includes(`[${column}] [int] NULL`),column);
  const upgrade=sql.indexOf(`ALTER TABLE [BMSApp].[${table}] ADD [${column}] [int] NULL;`);
  assert.ok(upgrade>=0 && upgrade<sql.indexOf('DECLARE @expectedColumns'),column);
  assert.ok(sql.includes(`WITH CHECK ADD CONSTRAINT [FK_${table}_${column}] FOREIGN KEY ([${column}]) REFERENCES [BMSApp].[${target}] ([${key}]);`),column);
 }
});
test('incompatible installations abort atomically instead of altering or deleting existing columns',()=>{
 assert.match(sql,/SET XACT_ABORT ON/);assert.match(sql,/BEGIN TRANSACTION/);assert.match(sql,/IF @@TRANCOUNT>0 ROLLBACK TRANSACTION/);
 assert.match(sql,/THROW 51001/);
 const supportedOfferUpgrade='ALTER TABLE [BMSApp].[OptionOfferMailOutbox] ALTER COLUMN [OptionPositionId] INT NULL;';
 assert.doesNotMatch(sql.replace(supportedOfferUpgrade,''),/ALTER TABLE[^\n]*(?:DROP COLUMN|ALTER COLUMN)/i);
 const manifest=JSON.parse(sql.match(/DECLARE @expectedColumns NVARCHAR\(MAX\)=N'((?:''|[^'])*)';/s)[1].replaceAll("''","'"));
 assert.equal(manifest.length,950);
 const articleTexts = manifest.filter(c => /^(?:t[ab]p_Zusatztext(?:_Original)?|tagp_description_original)$/.test(c.column));
 assert.equal(articleTexts.length,5);
 for (const c of articleTexts) {
  assert.deepEqual([c.type,c.length,c.nullable],['nvarchar',-1,true]);
  assert.ok(sql.includes('ALTER TABLE [BMSApp].[' + c.table + '] ADD [' + c.column + '] nvarchar(max)'));
 }
 const intercompanyColumns = manifest.filter(c => c.column.endsWith('_is_intercompany'));
 assert.deepEqual(Object.fromEntries(intercompanyColumns.map(c => [c.table, [c.type, c.nullable]])), {
  tbl_Temp_Auftrag: ['bit', false], tbl_Temp_Auf_Position: ['bit', false],
  tbl_Temp_Bestellung: ['bit', false], tbl_Temp_Best_Position: ['bit', false],
 });
 const flagsUpgrade = fs.readFileSync(path.join(sqlDirectory,'upgrades/intercompany-flags.sql'),'utf8').replaceAll('\r\n','\n');
 const flagsBlock = flagsUpgrade.match(/-- BEGIN INTERCOMPANY FLAGS[\s\S]+-- END INTERCOMPANY FLAGS/)[0];
 assert.ok(sql.replaceAll('\r\n','\n').includes(flagsBlock));
 const durationColumns = manifest.filter(c => c.table === 'tbl_Temp_Angebot' && c.column.startsWith('tag_duration_'));
 assert.deepEqual(durationColumns.map(c => [c.column, c.type, c.nullable]), [
  ['tag_duration_workdays', 'tinyint', true], ['tag_duration_until', 'date', true],
 ]);
 assert.equal(manifest.find(c=>c.table==='tbl_Temp_Auftrag' && c.column==='ta_client_request_id').type,'uniqueidentifier');
 assert.equal(manifest.find(c=>c.table==='tbl_Temp_Auftrag' && c.column==='ta_client_request_hash').length,64);
 assert.match(sql,/CREATE UNIQUE INDEX \[UX_Temp_Auftrag_ClientRequest\].*WHERE \[ta_client_request_id\] IS NOT NULL/);
 assert.equal(new Set(manifest.map(c=>c.table)).size,51);
 assert.equal(manifest.find(c=>c.table==='tbl_Temp_Auftrag' && c.column==='ta_delivery_address_id').type,'int');
 const purchaseOrderColumns = manifest.filter(c => ['tb_supplier_contact_id','tb_warehouse_id','tb_address_customer_id',
  'tb_address_id','tb_reference','tb_currency','tbp_place_at_supplier','tbp_pickup_reference','tbp_availability_note'].includes(c.column));
 assert.deepEqual(Object.fromEntries(purchaseOrderColumns.map(c => [c.column, c.type === 'nvarchar' ? c.length / 2 : c.type])), {
  tb_supplier_contact_id: 'int', tb_warehouse_id: 6, tb_address_customer_id: 10, tb_address_id: 'int',
  tb_reference: 100, tb_currency: 3, tbp_place_at_supplier: 25, tbp_pickup_reference: 25, tbp_availability_note: 255,
 });
 assert.equal(manifest.find(c => c.column === 'tbp_article').length,150);
 assert.match(sql,/CHECK \(tbp_article_index IS NOT NULL AND LEN\(LTRIM\(RTRIM\(tbp_article_index\)\)\)>0\)/);
 const pdf=manifest.find(c=>c.table==='tbl_Temp_Angebot' && c.column==='tag_offer_pdf');
 assert.deepEqual([pdf.type,pdf.length,pdf.nullable],['varbinary',-1,true]);
 const bmsOfferNumber=manifest.find(c=>c.table==='tbl_Temp_Angebot' && c.column==='BMS_Angebotsnummer');
 assert.deepEqual([bmsOfferNumber.type,bmsOfferNumber.length,bmsOfferNumber.nullable],['nvarchar',44,true]);
 const bmsOfferDefinition='[BMS_Angebotsnummer] [nvarchar](22) COLLATE Latin1_General_CI_AS NULL';
 assert.equal(sql.split(bmsOfferDefinition).length-1,2);
 assert.ok(fs.readFileSync(path.join(sqlDirectory,'upgrades/temp-offer-bms-number.sql'),'utf8').includes(bmsOfferDefinition));
 const snapshot=manifest.find(c=>c.table==='tbl_Temp_Bestellung_Anhang' && c.column==='tba_OptionSnapshot');
 assert.deepEqual([snapshot.type,snapshot.length,snapshot.nullable],['nvarchar',-1,true]);
 for (const [table, column, type, length] of [
  ['tblOptionen', 'op_QuellangebotHash', 'char', 64],
  ['tblOptionenPositionen', 'opp_LieferdatenJson', 'nvarchar', -1],
 ]) {
  const entry = manifest.find(c => c.table === table && c.column === column);
  assert.deepEqual([entry.type, entry.length, entry.nullable], [type, length, true]);
  assert.match(sql, new RegExp(`ALTER TABLE \\[BMSApp\\]\\.\\[${table}\\] ADD \\[${column}\\]`));
 }
 const upgrade=fs.readFileSync(path.join(sqlDirectory,'upgrades/purchase-option-pdf.sql'),'utf8');
 const definition='[tba_OptionSnapshot] [nvarchar](MAX) COLLATE Latin1_General_CI_AS NULL';
 assert.equal(sql.split(definition).length-1,2,'new and existing databases get the same nullable column');
 assert.ok(upgrade.includes(definition));
 assert.match(upgrade,/IF COL_LENGTH\(N'BMSApp\.tbl_Temp_Bestellung_Anhang', N'tba_OptionSnapshot'\) IS NULL/);
 assert.match(sql,/FOREIGN KEY \(\[TempOfferId\]\) REFERENCES \[BMSApp\]\.\[tbl_Temp_Angebot\] \(\[tag_id\]\)/);
});

test('the MAJA queue upgrade is in the installer and isolates new submissions from the legacy importer',()=>{
 const submission=require('../scripts/offer-erp-submission-schema.cjs');
 assert.ok(sql.replaceAll('\r\n','\n').includes(submission.sql));
 assert.match(sql,/CHECK \(\[tag_status\] IN \(0,1,2,3,4,5,6\)\)/);
 const manifest=JSON.parse(sql.match(/DECLARE @expectedColumns NVARCHAR\(MAX\)=N'((?:''|[^'])*)';/s)[1].replaceAll("''","'"));
 assert.deepEqual(manifest.filter(c=>c.table===submission.table),submission.columns);
});

test('new and existing installations have the same MAJA rollback schema',()=>{
 const upgrade=fs.readFileSync(path.join(sqlDirectory,'upgrades/offer-erp-rollback.sql'),'utf8').replaceAll('\r\n','\n');
 const block=upgrade.match(/-- BEGIN OFFER ROLLBACK SCHEMA[\s\S]+-- END OFFER ROLLBACK SCHEMA/)[0];
 assert.ok(sql.replaceAll('\r\n','\n').includes(block));
 assert.match(block,/CK_OfferErpSubmission_State.*\n\s*CHECK[^\n]+N'rollback'/);
 assert.match(block,/\[OperationKey\] uniqueidentifier NOT NULL/);
 assert.doesNotMatch(block,/FOREIGN KEY/);
});

test('new and existing databases expose the same typed BMS offer columns',()=>{
 const native=require('../scripts/temp-offer-erp-schema.cjs');
 const upgrade=fs.readFileSync(path.join(sqlDirectory,'upgrades/temp-offer-erp-schema.sql'),'utf8');
 const expected = native.installColumns().replaceAll('\r\n', '\n');
 assert.ok(sql.replaceAll('\r\n', '\n').includes(expected));
 assert.ok(upgrade.replaceAll('\r\n', '\n').includes(expected));
 const manifest=JSON.parse(sql.match(/DECLARE @expectedColumns NVARCHAR\(MAX\)=N'((?:''|[^'])*)';/s)[1].replaceAll("''","'"));
 const headers=manifest.filter(c=>c.table==='tbl_Temp_Angebot');
 const positions=manifest.filter(c=>c.table==='tbl_Temp_Ang_Position');
 assert.equal(headers.filter(c=>c.column.startsWith('an_') || c.column==='zz_rowver').length,39);
 assert.equal(positions.filter(c=>c.column.startsWith('anP_') || c.column.startsWith('zz_')).length,24);
 for(const {manifest: column} of native.columns) {
  assert.deepEqual(manifest.filter(c=>c.table===column.table && c.column===column.column),[column]);
 }
});
