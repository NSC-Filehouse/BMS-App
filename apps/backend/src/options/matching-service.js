const { runSQLQueryAccess,runSQLQuerySqlServer }=require('../db/access');
const config=require('../config');
const {articleSelect}=require('./article-catalog');
const {queueSql}=require('./matching-contract');
const {checkMfi, mfiRange}=require('./mfi-compatibility');
const {checkMaterial}=require('./material-facts');
async function articleByIndex(database,index){
 return (await runSQLQueryAccess(database,`${articleSelect()} AND a.agA_Artikelindex=?`,[index]))[0] || null;
}
async function requestRecalculation(company,reason){
 await runSQLQuerySqlServer(config.sql.database,`SET XACT_ABORT ON;BEGIN TRANSACTION;
 DECLARE @company INT=?,@reason NVARCHAR(200)=?;${queueSql()} COMMIT;`,[company,reason]);
}
function parseCandidate(row){return {...JSON.parse(row.oak_DatenJson),snapshotId:String(row.oak_oab_id)};}
async function manualArticleRows(database, query, page, pageSize, all) {
 const mfi = /(?:^|\s)(?:mfi|mfr)\s*[:=]?\s*(\d+(?:[.,]\d+)?)(?=\s|$)/i.exec(query);
 const nameQuery = mfi ? query.replace(mfi[0], ' ') : query;
 const terms = nameQuery.trim().split(/\s+/).filter(Boolean).slice(0, 10);
 const params = terms.map(term => `%${term.replace(/[\[\]%_]/g, char => `[${char}]`)}%`);
 const base = `${articleSelect()} ${terms.map(() => "AND CONCAT(a.agA_Artikelindex,N' ',a.agA_Artikelname,N' ',a.agA_Produktnummer) LIKE ?").join(' ')}`;
 const order = ' ORDER BY a.agA_Artikelname,a.agA_Artikelindex';
 const offset = (page - 1) * pageSize;
 if (mfi) {
  const value = Number(mfi[1].replace(',', '.'));
  // Named ranges can be more specific than the stored fields. Resolve them
  // with the same rule as assignment before counting or slicing the results.
  const candidates = await runSQLQueryAccess(database, `${base}
    AND (? BETWEEN a.agA_MFI AND COALESCE(a.agA_MFI_bis,a.agA_MFI)
      OR LOWER(a.agA_Artikelname) LIKE N'%mfi%' OR LOWER(a.agA_Artikelname) LIKE N'%mfr%')${order}`,
   [...params, value]);
  const matches = candidates.filter(article => {
   const range = mfiRange(article.articleName, article.mfi, article.mfiTo);
   return range && range[0] <= value && value <= range[1];
  });
  return { rows: all ? matches : matches.slice(offset, offset + pageSize), total: matches.length };
 }
 const count = all ? null : await runSQLQueryAccess(database, `SELECT COUNT(*) AS total FROM (${base}) searched`, params);
 const rows = await runSQLQueryAccess(database, base + order + (all ? '' : ' OFFSET ? ROWS FETCH NEXT ? ROWS ONLY'),
  all ? params : [...params, offset, pageSize]);
 return { rows, total: all ? rows.length : Number(count[0]?.total || 0) };
}
async function candidatesFor(database,position,{q='',page=1,pageSize=30,all=false}={}){
 if(q){
  const { rows, total } = await manualArticleRows(database, q, page, pageSize, all);
  return {data:rows.map(article=>{
    const mfiCheck=checkMfi(position,article);
    return {...article,score:0,reason:'Manuelle Artikelsuche – technische Eignung ungeprüft',mfiCheck,materialCheck:checkMaterial(position,article),
      confidence:'manual',warnings:mfiCheck.complete?[]:['MFI-Eignung ungeprüft'],conflicts:mfiCheck.reasons,snapshotId:null};
  }),total,version:null};
 }
 if(!position.snapshotId)return {data:[],total:0,processingStatus:'pending',version:null};
 const rows=await runSQLQuerySqlServer(config.sql.database,`SELECT k.* FROM BMSApp.tblOptionenArtikelKandidaten k
 JOIN BMSApp.tblOptionenAbgleich r ON r.oab_id=k.oak_oab_id
 WHERE r.oab_id=? AND r.oab_opp_id=? AND r.oab_MandantID=?
 ORDER BY k.oak_Rang${all?'':' OFFSET ? ROWS FETCH NEXT ? ROWS ONLY'}`,
 [String(position.snapshotId),Number(position.id),Number(database.firmaId),...(all?[]:[(page-1)*pageSize,pageSize])]);
 const data=rows.map(parseCandidate).map(article=>({...article,materialCheck:checkMaterial(position,article)})).filter(article=>!article.materialCheck.blocked);
 return {data,total:all?data.length:Number(position.candidateCount || 0),version:position.matchVersion,
  snapshotId:String(position.snapshotId),computedAt:position.matchCalculatedAt};
}
async function storedCandidate(database,position,index){
 if(!position.snapshotId)return null;
 const rows=await runSQLQuerySqlServer(config.sql.database,`SELECT k.* FROM BMSApp.tblOptionenArtikelKandidaten k
 JOIN BMSApp.tblOptionenAbgleich r ON r.oab_id=k.oak_oab_id
 WHERE r.oab_id=? AND r.oab_opp_id=? AND r.oab_MandantID=? AND k.oak_Artikelindex=?`,
 [String(position.snapshotId),Number(position.id),Number(database.firmaId),index]);
 return rows[0] ? parseCandidate(rows[0]) : null;
}
module.exports={articleByIndex,candidatesFor,storedCandidate,requestRecalculation};
