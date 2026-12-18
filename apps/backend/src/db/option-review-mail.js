const config = require('../config');
const logger = require('../logger');
const { runSQLQuerySqlServer } = require('./access');
const { getUserIdentityByShortCode } = require('./users');
const { matchesActiveIdentity } = require('../aki-read-access');
const { REVIEW_MAIL_USERS } = require('../pilot-features');
const { sendOrderMail } = require('../mail/order-mail');

const run=(sql,params=[])=>runSQLQuerySqlServer(config.sql.database,sql,params);
const date=value=>String(value || '').slice(0,10).split('-').reverse().join('.');
function message(job){
  const review=job.code!=='Verteiler';
  const data=JSON.parse(job.data);
  const base=config.optionOfferMail.appUrl || 'https://bmsapp.mlholding.org/bms-app';
  const url=new URL('options/'+job.id+(review?'?review=1':''),base.replace(/\/?$/,'/')).href;
  const subject=(review?'Neue Option zur Prüfung – ':'Neue Option verfügbar – ')+String(data.supplier).replace(/[\r\n]/g,' ');
  const details=review?['Positionen: '+data.count,
    'Bitte die Option in der BMS-App prüfen, bei Bedarf korrigieren, Änderungen begründen und freigeben.']:
    [ [data.incoterm,data.place].filter(Boolean).join(' '), ...data.lines.map(p=>{
      const qty=[...new Set([p.quantityMin,p.quantityMax].filter(v=>v!=null))].join('–');
      const price=p.price==null?'':[p.price,p.priceUnit,p.priceUnit?.includes(p.currency)?'':p.currency].filter(v=>v!=null && v!=='').join(' ');
      return [p.articleName,qty && (qty+' '+(p.quantityUnit || '')),price,p.validUntil && 'bis '+date(p.validUntil)].filter(Boolean).join(' · ');
    })];
  return {subject,body:[subject,job.mandant,'Gültig bis '+date(data.validUntil),...details,'Option öffnen',url].filter(Boolean).join('\n\n'),
    clientMessageId:'bms-app:option:'+job.id+':'+job.code};
}
async function claim(){
  const [job]=await run(`;WITH nextMail AS (
      SELECT TOP (1) * FROM BMSApp.tblOptionenMailOutbox WITH (UPDLOCK,READPAST,READCOMMITTEDLOCK)
      WHERE Gesendet IS NULL AND Faellig<=SYSUTCDATETIME() AND Versuche<?
      ORDER BY Faellig,OptionID,Empfaenger
    )
    UPDATE m SET Lease=NEWID(),Faellig=DATEADD(MINUTE,10,SYSUTCDATETIME()),Versuche=Versuche+1
    OUTPUT inserted.OptionID AS id,inserted.Empfaenger AS code,inserted.Adresse AS address,
      inserted.Daten AS data,CONVERT(varchar(36),inserted.Lease) AS lease,d.md_Firma AS mandant
    FROM nextMail m LEFT JOIN dbo.tblMandant d ON d.md_FirmaID=m.MandantID`,[config.orderMail.maxAttempts]);
  return job;
}
async function deliver(job){
  let recipient=job.address;
  if(job.code!=='Verteiler'){
    const account=REVIEW_MAIL_USERS.find(a=>a.shortCode===job.code);
    const identity=await getUserIdentityByShortCode(job.code);
    if(!account || !matchesActiveIdentity(identity,account))throw Error('Empfänger nicht aktiv oder nicht eindeutig.');
    recipient=identity.email;
  }
  if(!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(recipient || ''))throw Error('E-Mail-Adresse fehlt.');
  const result=await sendOrderMail({...message(job),recipient,orderMailConfig:config.orderMail,mailServiceConfig:config.mailService});
  if(!result.accepted || ['failed','cancelled','rejected'].includes(String(result.response?.status || result.response?.Status).toLowerCase()))
    throw Error('Mail wurde nicht angenommen.');
  return recipient;
}
async function processBatch(){
  if(config.localTest || !config.orderMail.enabled)return;
  for(let i=0;i<30;i++){
    const job=await claim();
    if(!job)return;
    const key=[job.id,job.code,job.lease];
    let recipient;
    try{recipient=await deliver(job);}
    catch(e){
      logger.warn('Optionsmail '+job.id+' '+job.code+': '+e.message);
      await run(`UPDATE BMSApp.tblOptionenMailOutbox SET Fehler=?,Lease=NULL,Faellig=DATEADD(MINUTE,5,SYSUTCDATETIME())
        WHERE OptionID=? AND Empfaenger=? AND Lease=?`,[String(e.message).slice(0,500),...key]);
      continue;
    }
    await run(`UPDATE BMSApp.tblOptionenMailOutbox SET Gesendet=SYSUTCDATETIME(),Adresse=?,Lease=NULL,Fehler=NULL
      WHERE OptionID=? AND Empfaenger=? AND Lease=?`,[recipient,...key]);
  }
}
function startReviewMailWorker(){
  if(config.localTest || !config.orderMail.enabled)return;
  const tick=async()=>{
    try{await processBatch();}
    catch(error){logger.error('Optionsmail konnte nicht verarbeitet werden.',error);}
    finally{setTimeout(tick,30000).unref();}
  };
  void tick();
}
module.exports={startReviewMailWorker,message,claim,deliver};
