const { createHash } = require('node:crypto');
const config = require('../config');
const { runSQLQueryAccess, runSQLQuerySqlServer, withSqlTransaction } = require('../db/access');
const { getDatabaseConnectionForCompanyId } = require('../db/databases');
const { isHiddenMandant, isTestMandant } = require('../executive-access');
const { loadPurchaseOptions, loadPurchaseLocations } = require('../db/purchase-order-values');
const { resolveMandantMailDistributor } = require('../mail/order-mail');
const { createHttpError } = require('../utils');
const { supplierKey } = require('./supplier-identity');
const { validateOptionArticle, purchaseCandidates, supplierCandidates } = require('./purchase-source');
const { persistNameRule, resolveArticleNameRule } = require('./article-name-rules');
const { queueSql } = require('./matching-contract');
const { headFields,lineFields,contactFields,fieldValues,prepareReview,commercial,viewLine,invalid } = require('./review-fields');

const pending = "o.op_Pruefstatus=N'pending' AND o.op_Geschaeftsstatus=N'review' AND o.op_IstDemo=0 AND o.op_GeloeschtAm IS NULL";
const run = (sql, params=[])=>runSQLQuerySqlServer(config.sql.database,sql,params);
const conflict=()=>createHttpError(409,'Diese Option wurde bereits freigegeben oder geändert. Bitte neu laden.');
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
async function pendingList(){
  return run(`SELECT o.op_id AS id,o.op_Lieferantenname AS supplierName,
    COUNT(*) AS positions, STRING_AGG(CONVERT(nvarchar(max),p.opp_Artikelname_Lieferant),N', ')
    WITHIN GROUP (ORDER BY p.opp_Positionsnummer) AS products
    FROM BMSApp.tblOptionen o JOIN BMSApp.tblOptionenPositionen p ON p.opp_op_id=o.op_id
    WHERE ${pending} AND p.opp_GeloeschtAm IS NULL GROUP BY o.op_id,o.op_Lieferantenname ORDER BY o.op_id DESC`);
}
async function loadReview(id,query=null){
  const read=query?async(sql)=> (await query(sql,[id])).rows:sql=>run(sql,[id]);
  const lock=query?'WITH(UPDLOCK,HOLDLOCK)':'';
  const [row]=await read(`SELECT LOWER(CONVERT(varchar(64),HASHBYTES('SHA2_256',o.op_QuelleDatei),2)) AS sourceHash,
    o.op_id,o.op_MandantID,o.op_AnbieterKontaktJson,o.op_QuelleDateiname,o.op_QuelleDateiMime,
    CASE WHEN DATALENGTH(o.op_QuelleMailtext)>0 THEN 1 ELSE 0 END hasSourceMail,
    CASE WHEN DATALENGTH(o.op_QuelleDatei)>0 THEN 1 ELSE 0 END hasSourceFile,
    ${Object.values(headFields).map(([col])=>'o.'+col).join(',')}
    FROM BMSApp.tblOptionen o ${lock} WHERE o.op_id=? AND ${pending}`);
  if(!row)throw conflict();
  const lines=await read(`SELECT p.* FROM BMSApp.tblOptionenPositionen p ${lock}
    JOIN BMSApp.tblOptionen o ON o.op_id=p.opp_op_id WHERE o.op_id=? AND ${pending}
    AND p.opp_GeloeschtAm IS NULL ORDER BY p.opp_Positionsnummer,p.opp_id`);
  if(!lines.length)throw conflict();
  const contacts=JSON.parse(row.op_AnbieterKontaktJson || 'null')?.candidates || [];
  const original={id,target:row.op_MandantID,head:fieldValues(headFields,row),
    hasSourceMail:row.hasSourceMail,hasSourceFile:row.hasSourceFile,sourceFileName:row.op_QuelleDateiname,
    sourceFileMime:row.op_QuelleDateiMime,contact:fieldValues(contactFields,contacts.length===1?contacts[0]:{}),
    positions:lines.map(viewLine)};
  original.version=digest([original,row.sourceHash,row.op_AnbieterKontaktJson,lines.map(p=>[p.opp_LieferdatenJson,p.opp_QuellaufbereitungJson,p.opp_NormalisierungJson])]);
  return {original,lines,row};
}

// This narrow catalog lookup is only reachable by the six reviewers, independent
// of their purchasing rights. Never accept a database name from the browser.
async function targets(){
  const rows=await run('SELECT md_FirmaID AS firmaId,md_Firma AS name,md_FirmaKurz AS shortName FROM dbo.tblMandant ORDER BY md_Firma');
  return rows.filter(m=>!isTestMandant(m) && !isHiddenMandant(m) && resolveMandantMailDistributor(m.firmaId,config.orderMail).ok)
    .map(m=>({id:m.firmaId,name:m.name.trim()}));
}
async function targetDatabase(target){
  if(!(await targets()).some(m=>m.id===target))throw invalid('Für diesen Mandanten ist kein Verteiler eingerichtet.');
  return getDatabaseConnectionForCompanyId(target);
}
async function choices(target, supplierName){
  const db=await targetDatabase(target);
  const [options,suppliers,materials,methods]=await Promise.all([
    loadPurchaseOptions(db),supplierCandidates(db,{supplierName}),
    runSQLQueryAccess(db,"SELECT DISTINCT art4_Bezeichnung AS label FROM dbo.tblArt4_Kunststoff WHERE NULLIF(TRIM(art4_Bezeichnung),'') IS NOT NULL ORDER BY label"),
    runSQLQueryAccess(db,`SELECT agA_MFI_Pruefmethode AS label FROM dbo.tblArt_Artikel WHERE COALESCE(agA_Deaktiv,0)=0
      AND NULLIF(TRIM(agA_MFI_Pruefmethode),'') IS NOT NULL GROUP BY agA_MFI_Pruefmethode ORDER BY COUNT(*) DESC`),
  ]);
  const supplier=suppliers.find(s=>s.preferred) || (suppliers.length===1?suppliers[0]:null);
  const locations=supplier?await loadPurchaseLocations(db,supplier.id,[],{supplierWide:true}):[];
  return {materials:materials.map(m=>m.label.trim()),methods:methods.map(m=>m.label.trim()),
    incoterms:options.incoterms.map(i=>i.text),packaging:options.packagingTypes.map(p=>p.text),
    locations:locations.map(l=>l.text),suppliers:suppliers.map(s=>s.name)};
}
async function articles(id,positionId,target,q){
  const [p]=await run(`SELECT p.*,o.op_MandantID,o.op_Lieferantenname,o.op_Antwortadresse
    FROM BMSApp.tblOptionenPositionen p JOIN BMSApp.tblOptionen o ON o.op_id=p.opp_op_id
    WHERE o.op_id=? AND p.opp_id=? AND p.opp_GeloeschtAm IS NULL AND ${pending}`,[id,positionId]);
  if(!p)throw conflict();
  const db=await targetDatabase(target);
  const line=viewLine(p);
  const result=await purchaseCandidates(db,{...line,opp_id:p.opp_id,opp_Artikelname_Lieferant:line.articleName,
    sourceMandantId:p.op_MandantID,opp_AktuellerAbgleichID:p.opp_AktuellerAbgleichID},{q,pageSize:60});
  if(!q){
    const rule=await resolveArticleNameRule(db,p.op_MandantID,line,{supplierName:p.op_Lieferantenname,supplierReplyTo:p.op_Antwortadresse});
    if(rule?.article)result.data.unshift(rule.article);
  }
  return [...new Map(result.data.map(a=>[String(a.articleIndex),{articleIndex:String(a.articleIndex),articleName:a.articleName}])).values()];
}
function values(fields,data){
  return Object.fromEntries(Object.entries(fields).map(([key,[col]])=>[col,data[key]]));
}
function updateColumns(data){
  return Object.keys(data).map(key=>key+'=?').join(',');
}
async function savePosition(query,original,review,line,row,article,actor,options,sourceHash){
  const n=commercial(line,review.head,options,JSON.parse(row.opp_NormalisierungJson || 'null') || {},review.changes);
  const term=review.head.incoterm,place=review.head.loadingLocation;
  const delivery={...JSON.parse(row.opp_LieferdatenJson || '{}'),incotermText:term,
    incotermCode:term?.match(/^[A-Z]{3}\b/)?.[0] || null,locationText:place,
    namedPlace:line.namedPlace,pickupLocation:line.pickupLocation,stockLocation:line.stockLocation,
    loadingNote:line.loadingText,displayText:[term,place].filter(Boolean).join(' ')};
  const source=JSON.parse(row.opp_QuellaufbereitungJson || 'null') || {};
  // Retain original evidence separately so it cannot override reviewed measurements.
  const evidence={reviewed:true,sha256:sourceHash,original:source,imported:fieldValues(lineFields,row),
    normalization:JSON.parse(row.opp_NormalisierungJson || 'null')};
  if(!review.changes.some(c=>c.positionId===line.id && ['quality','propertiesText','articleName','materialCategory'].includes(c.field)))
    evidence.materialFacts=source.materialFacts;
  const data={...values(lineFields,line),opp_ZustandNorm:line.qualityNorm,opp_Artikelindex:String(article.articleIndex),
    opp_Artikelname:article.articleName,opp_BestaetigtKunststoff:article.polymerCategory || 'Optionen',
    opp_BestaetigtUntergruppe:/\bmLLDPE\b/i.test(article.articleName)?'mLLDPE':article.polymerSubCategory || '',
    opp_MengeVonKg:n.quantityMinKg,opp_MengeBisKg:n.quantityMaxKg,opp_PreisProTonne:n.pricePerTonne,
    opp_MindestabnahmeKg:n.minimumOrderKg,opp_ChargenbestandKg:n.stockKg,opp_Mengenart:n.quantityKind,
    opp_LKWAnzahlVon:n.truckMin,opp_LKWAnzahlBis:n.truckMax,opp_Verpackung:n.packaging,
    opp_Verpackungsart_id:n.packagingTypeId,opp_GebindegewichtKg:n.bagWeightKg,opp_PalettengewichtKg:n.palletWeightKg,
    opp_MaxLadegewichtKg:n.maxTruckLoadKg,opp_MengeneinheitNorm:n.quantityUnit,opp_PreiseinheitNorm:n.priceUnit,
    opp_NormalisierungJson:JSON.stringify(n),opp_NormalisierungVersion:n.version,
    opp_LieferdatenJson:JSON.stringify(delivery),opp_QuellaufbereitungJson:JSON.stringify(evidence)};
  const updated=await query(`UPDATE BMSApp.tblOptionenPositionen SET ${updateColumns(data)},
    opp_MatchStatus=N'confirmed',opp_MatchGrund=N'Bei Freigabe bestätigt',opp_GeaendertVon=?,opp_GeaendertAm=SYSUTCDATETIME(),
    opp_AktuellerAbgleichID=NULL,opp_ArtikelindexVorschlag=NULL,opp_ArtikelnameVorschlag=NULL,
    opp_ZuordnungRevision=opp_ZuordnungRevision+1,opp_NormalisiertAm=SYSUTCDATETIME()
    WHERE opp_id=? AND opp_op_id=? AND opp_GeloeschtAm IS NULL`,[...Object.values(data),actor,line.id,original.id]);
  if(!updated.rowsAffected[0])throw conflict();
}
async function approve(id,body,identity){
  const {original,lines}=await loadReview(id);
  if(original.version!==body.version)throw conflict();
  const review=prepareReview(original,body);
  const {target,head,contact,changes,reason,positions}=review;
  const db=await targetDatabase(target);
  const options=await loadPurchaseOptions(db);
  const distributor=resolveMandantMailDistributor(target,config.orderMail);
  const actor=identity.shortCode;
  if (head.incoterm && head.incoterm!==original.head.incoterm &&
      !options.incoterms.some(i=>i.text.split(' ')[0]===head.incoterm))
    throw invalid('Bitte eine Lieferbedingung aus der Liste auswählen.');
  if (head.packagingText && head.packagingText!==original.head.packagingText &&
      !options.packagingTypes.some(p=>p.text===head.packagingText))
    throw invalid('Bitte eine Verpackungsart aus der Liste auswählen.');
  const assignments=[];
  for(const [i,line] of positions.entries()){
    if(line.packagingText && line.packagingText!==original.positions[i].packagingText &&
       !options.packagingTypes.some(p=>p.text===line.packagingText))
      throw invalid('Bitte die Verpackungsart in Position '+(i+1)+' prüfen.');
    if(!changes.some(c=>c.positionId===line.id && ['quality','propertiesText','articleName','materialCategory'].includes(c.field)))
      line.materialFacts=JSON.parse(lines[i].opp_QuellaufbereitungJson || 'null')?.materialFacts;
    try{assignments.push(await validateOptionArticle(db,line,line));}
    catch(e){if(e.status===422)throw invalid('Position '+(i+1)+' – '+e.message);throw e;}
  }
  await withSqlTransaction(config.sql.database,async({query})=>{
    const current=await loadReview(id,query);
    if(original.version!==current.original.version)throw conflict();
    const data={...values(headFields,head),op_MandantID:target,op_LieferantID:null,
      op_Lieferantenkennung:supplierKey(head.supplierName,head.supplierReplyTo)};
    if(changes.some(c=>Object.hasOwn(contactFields,c.field))){
      data.op_AnbieterKontaktJson=JSON.stringify({version:1,candidates:[{...contact,source:'review'}],
        original:JSON.parse(current.row.op_AnbieterKontaktJson || 'null')});
    }
    const result=await query(`UPDATE o SET ${updateColumns(data)},op_EingangsMandantID=COALESCE(op_EingangsMandantID,op_MandantID),
      op_Pruefstatus=N'approved',op_Geschaeftsstatus=N'open',op_FreigegebenVon=?,op_FreigegebenAm=SYSUTCDATETIME(),
      op_GeaendertVon=?,op_GeaendertAm=SYSUTCDATETIME() FROM BMSApp.tblOptionen o WHERE o.op_id=? AND ${pending}`,
      [...Object.values(data),actor,actor,id]);
    if(!result.rowsAffected[0])throw conflict();
    for(const [i,line] of positions.entries()){
      await persistNameRule(query,db,{...head,...line,opp_id:line.id},assignments[i],actor);
      await savePosition(query,original,review,line,current.lines[i],assignments[i],actor,options,current.row.sourceHash);
    }
    const confirmed=assignments.map((a,i)=>({positionId:positions[i].id,articleIndex:String(a.articleIndex),name:a.articleName}));
    await query(`INSERT BMSApp.tblOptionenAenderungen(OptionID,Bearbeiter,Begruendung,Aenderungen,Zuordnungen)
      VALUES (?,?,?,?,?)`,[id,actor,reason,JSON.stringify(changes),JSON.stringify(confirmed)]);
    const mail={supplier:head.supplierName,validUntil:head.validUntil,incoterm:head.incoterm,place:head.loadingLocation,
      lines:positions.map(({articleName,quantityMin,quantityMax,quantityUnit,price,priceUnit,currency,validUntil})=>
        ({articleName,quantityMin,quantityMax,quantityUnit,price,priceUnit,currency,validUntil}))};
    await query(`INSERT BMSApp.tblOptionenMailOutbox(OptionID,Empfaenger,MandantID,Adresse,Daten)
      VALUES (?,N'Verteiler',?,?,?)`,[id,target,distributor.address,JSON.stringify(mail)]);
    await query(`DECLARE @company int=?, @reason nvarchar(200)=?; ${queueSql()}`,[target,'Option freigegeben']);
  });
}
module.exports={pendingList,loadReview,targets,choices,articles,approve};
