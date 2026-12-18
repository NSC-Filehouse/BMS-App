const { createHttpError } = require('../utils');
const { qualityNorm, normalizePosition } = require('./normalization');
const { dateOnly } = require('./read');
const { purchaseTruckLoadKg, findPackaging } = require('../db/purchase-order-values');
const { resolvedMeasurements } = require('./mfi-compatibility');
const { personName, emailOf } = require('./supplier-contacts');

// Only these columns may be supplied by the editor. IDs, state and computed values stay server-owned.
const headFields = {
  supplierName:['op_Lieferantenname',255], supplierReplyTo:['op_Antwortadresse',255],
  externalOfferNo:['op_Angebotsnummer',100], externalCustomerNo:['op_KundennummerLieferant',100],
  documentDate:['op_Angebotsdatum','date'], validFrom:['op_GueltigAb','date'], validUntil:['op_GueltigBis','date'],
  incoterm:['op_Incoterm',50], loadingLocation:['op_Ladeort',500], packagingText:['op_Verpackung',500],
  negotiable:['op_Nachverhandelbar',12], termsText:['op_Konditionen',16000], comment:['op_Kommentar',16000],
};
const contactFields = { name:[null,255], email:[null,320], telefon:[null,80], mobil:[null,80] };
const lineFields = {
  articleName:['opp_Artikelname_Lieferant',500], supplierArticleNo:['opp_Artikelnummer_Lieferant',100],
  materialCategory:['opp_Kunststofftyp',100], quality:['opp_Zustand',100], batchNo:['opp_Charge',100],
  quantityMin:['opp_MengeVon','number'], quantityMax:['opp_MengeBis','number'], quantityUnit:['opp_Mengeneinheit',30],
  quantityText:['opp_MengeRohtext',500], packagingText:['opp_VerpackungRoh',500],
  minimumQuantity:['opp_MindestabnahmeRoh','number'], stockQuantity:['opp_ChargenbestandRoh','number'],
  bagWeightKg:['opp_GebindegewichtRohKg','number'], palletWeightKg:['opp_PalettengewichtRohKg','number'],
  price:['opp_PreisRoh','price'], priceUnit:['opp_PreiseinheitRoh',30], currency:['opp_Waehrung',6],
  mfi:['opp_MFI','number'], mfiTo:['opp_MFI_bis','number'], mfiTestCondition:['opp_MFI_Pruefmethode',100],
  density:['opp_Dichte','number'], densityUnit:['opp_DichteEinheit',30], c2:['opp_C2','number'],
  propertiesText:['opp_Eigenschaften',16000], loadingText:['opp_Ladehinweis',1000],
  comment:['opp_Kommentar',1000], validUntil:['opp_GueltigBis','date'],
};
const invalid = message => createHttpError(422,message,{code:'OPTION_REVIEW_INVALID'});
function fieldValues(fields, row) {
  return Object.fromEntries(Object.entries(fields).map(([name,[col,type]])=>{
    const value=row[col || name];
    return [name,type==='date'?dateOnly(value):typeof value==='string'?value.trim() || null:value ?? null];
  }));
}
function parse(value,type) {
  const raw=String(value ?? '').trim();
  if(!raw) return null;
  if(type==='date'){
    if(!/^\d{4}-\d\d-\d\d$/.test(raw) || !Number.isFinite(Date.parse(raw)) || dateOnly(new Date(raw))!==raw)
      throw invalid('Bitte das Datum prüfen.');
  } else if(type==='number'||type==='price'){
    if(!/^\d{1,12}([.,]\d{1,4})?$/.test(raw) || (type==='number' && /[.,]\d{4}$/.test(raw)))
      throw invalid('Bitte die Zahlen und Nachkommastellen prüfen.');
    return Number(raw.replace(',','.'));
  } else if(typeof value!=='string' || raw.length>type) throw invalid('Bitte die Länge der Eingaben prüfen.');
  return raw;
}
function applyFields(fields, original, body, changes, positionId=null) {
  const result={...original};
  for(const [key,[,type]] of Object.entries(fields)){
    if(!Object.hasOwn(body,key) || body[key]===original[key]) continue;
    const value=parse(body[key],type);
    if(value!==original[key]){
      changes.push({positionId,field:key,before:original[key],after:value});
      result[key]=value;
    }
  }
  return result;
}
function viewLine(row){
  const raw=fieldValues(lineFields,row);
  const norm=JSON.parse(row.opp_NormalisierungJson || '{}') || {};
  const measured=resolvedMeasurements({...raw,sourceMeasurementsJson:row.opp_QuellaufbereitungJson});
  const delivery=JSON.parse(row.opp_LieferdatenJson || '{}') || {};
  const unit=norm.quantityUnit || raw.quantityUnit;
  const factor=unit==='t'?1000:unit==='kg'?1:null;
  const amount=(kg,value,trucks)=>factor && kg!=null?kg/factor:trucks ?? value;
  const priceUnit=norm.priceUnit || raw.priceUnit || (raw.currency==='EUR' && raw.price>=100?'EUR/t':null);
  return {...raw,id:row.opp_id,quantityUnit:unit,
    quantityMin:amount(norm.quantityMinKg,raw.quantityMin,norm.truckMin),
    quantityMax:amount(norm.quantityMaxKg,raw.quantityMax,norm.truckMax),
    minimumQuantity:amount(norm.minimumOrderKg,raw.minimumQuantity),stockQuantity:amount(norm.stockKg,raw.stockQuantity),
    bagWeightKg:norm.bagWeightKg ?? raw.bagWeightKg,palletWeightKg:norm.palletWeightKg ?? raw.palletWeightKg,
    price:norm.pricePerTonne==null?raw.price:Number((norm.pricePerTonne/(priceUnit==='EUR/kg'?1000:1)).toFixed(4)),
    priceUnit, packagingText:raw.packagingText || norm.packaging || null,
    mfi:measured.mfi,mfiTo:measured.mfiTo,mfiTestCondition:measured.mfiTestCondition,
    density:measured.density,densityUnit:measured.densityUnit,
    pickupLocation:delivery.pickupLocation || null,stockLocation:delivery.stockLocation || null,
    namedPlace:delivery.namedPlace || null};
}
const deliveryFields={pickupLocation:[null,500],stockLocation:[null,500],namedPlace:[null,500]};
function commercial(line,head,options,previous,changes) {
  const changed=keys=>changes.some(c=>c.positionId===line.id && keys.includes(c.field));
  const quantityChanged=changed(['quantityMin','quantityMax','quantityUnit','minimumQuantity','stockQuantity']);
  const norm=normalizePosition({...line,productName:line.articleName});
  const unit=line.quantityUnit?.toLowerCase();
  const truck=['lkw','truckload','truckloads'].includes(unit);
  const factor=unit==='kg'?1:['t','to','mt','tonne','tonnes'].includes(unit)?1000:null;
  if(quantityChanged && !truck && !factor && [line.quantityMin,line.quantityMax,line.minimumQuantity,line.stockQuantity].some(v=>v!=null))
    throw invalid('Bitte die Mengeneinheit auswählen.');
  const pack=findPackaging(options.packagingTypes,line.packagingText || head.packagingText);
  const packaging=pack?.aliases[0] || line.packagingText || head.packagingText;
  const priceChanged=changed(['price','priceUnit','currency']);
  const pricePerTonne=line.currency && !['EUR','€'].includes(line.currency) ? null :
    !priceChanged && previous.pricePerTonne!=null ? previous.pricePerTonne : norm.pricePerTonne;
  if(priceChanged && line.price!=null && line.currency==='EUR' && pricePerTonne==null)
    throw invalid('Bitte Preis und Preiseinheit prüfen.');
  const kg=v=>v==null || !factor?null:v*factor;
  const derived={
    quantityKind:line.minimumQuantity!=null||line.stockQuantity!=null?'minimum-and-stock':truck?'truckloads':'quantity',
    quantityMinKg:norm.quantityMinKg,quantityMaxKg:norm.quantityMaxKg,
    minimumOrderKg:kg(line.minimumQuantity),stockKg:kg(line.stockQuantity),
    truckMin:truck?line.quantityMin:null,truckMax:truck?line.quantityMax:null,
  };
  if(!quantityChanged) for(const key of Object.keys(derived)) derived[key]=previous[key]??derived[key];
  return {version:'review-1',...derived,quantityUnit:line.quantityUnit,priceUnit:line.priceUnit,
    pricePerTonne,priceNeedsReview:norm.priceNeedsReview && pricePerTonne==null,
    packaging:packaging?.slice(0,100) || null,packagingTypeId:pack?.id || null,
    bagWeightKg:line.bagWeightKg,palletWeightKg:line.palletWeightKg,maxTruckLoadKg:pack?purchaseTruckLoadKg(packaging):null,
    provenance:{packaging:{source:pack?'original':'unknown',evidence:packaging}}};
}
function prepareReview(original, body) {
  const changes=[];
  const head=applyFields(headFields,original.head,body.head || {},changes);
  const target=Number(body.target);
  if(!Number.isSafeInteger(target)||target<1)throw invalid('Bitte einen Mandanten auswählen.');
  if(target!==original.target)changes.push({field:'mandant',before:original.target,after:target});
  if(!head.supplierName || !head.validFrom || !head.validUntil || head.validUntil<head.validFrom ||
     !['unknown','yes','no'].includes(head.negotiable)) throw invalid('Bitte Anbieter und Gültigkeit prüfen.');
  const contact=applyFields(contactFields,original.contact,body.contact || {},changes);
  if(contact.name && !personName(contact.name) && contact.name!==original.contact.name) throw invalid('Bitte Vor- und Nachnamen angeben.');
  if(contact.email && !emailOf(contact.email) && contact.email!==original.contact.email) throw invalid('Bitte die E-Mail-Adresse prüfen.');
  if(!Array.isArray(body.positions)||!original.positions.length||body.positions.length!==original.positions.length)
    throw invalid('Bitte alle Positionen prüfen.');
  const positions=original.positions.map((source,i)=>{
    const data=body.positions[i];
    if(data?.id!==source.id || !String(data.articleIndex || '').trim() || data.confirmed!==true)
      throw invalid('Bitte den Artikel für Position '+(i+1)+' bestätigen.');
    const line=applyFields({...lineFields,...deliveryFields},source,data,changes,source.id);
    if(!line.articleName || (line.validUntil && line.validUntil<head.validFrom) ||
       [[line.quantityMin,line.quantityMax],[line.mfi,line.mfiTo],[line.minimumQuantity,line.stockQuantity]]
       .some(([a,b])=>a!=null && b!=null && a>b))throw invalid('Bitte die Angaben in Position '+(i+1)+' prüfen.');
    if(changes.some(c=>c.positionId===line.id && ['priceUnit','currency'].includes(c.field)) &&
        /^EUR\//.test(line.priceUnit) && line.currency!=='EUR')
      throw invalid('Bitte Währung und Preiseinheit in Position '+(i+1)+' prüfen.');
    return {...line,articleIndex:String(data.articleIndex).trim(),qualityNorm:qualityNorm(line.quality)};
  });
  const reason=parse(body.reason,2000);
  if(changes.length && !reason) throw invalid('Bitte begründen Sie die Änderungen.');
  return {head,contact,positions,target,reason,changes};
}
module.exports={headFields,lineFields,contactFields,fieldValues,prepareReview,commercial,viewLine,invalid};
