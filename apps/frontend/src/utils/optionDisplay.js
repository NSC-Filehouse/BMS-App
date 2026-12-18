export function optionNumber(value, maxFractionDigits = 3) {
  if (value === null || value === undefined || value === '') return '';
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  return number.toLocaleString('de-DE', { maximumFractionDigits: maxFractionDigits });
}

export function optionDate(value) {
  if (!value) return '';
  const date = new Date(`${String(value).slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('de-DE');
}

export function optionDeliveryTerm(incoterm, location = '') {
  const term = String(incoterm || '').replace(/\s*\(?\bIncoterms\s*®?(?:\s*20\d{2})?\)?/gi, '').trim();
  return [term, location].filter(Boolean).join(' ');
}

export function optionMfi(position) {
  if(position?.mfi==null)return '';
  return `${optionNumber(position.mfi)}${position.mfiTo!=null && position.mfiTo!==position.mfi ? `–${optionNumber(position.mfiTo)}`:''}${position.mfiTestCondition ? ` (${position.mfiTestCondition})`:''}`;
}

export function optionPositionTitle(position) {
  const name=String(position?.articleName || '').trim();
  if(position?.mfi==null)return name;
  // The displayed measurement comes from the prepared source, never a grade number.
  const withoutMfi=name.replace(/\b(?:MFI|MFR)\s*[:=]?\s*\d+(?:[.,]\d+)?(?:\s*[-–]\s*\d+(?:[.,]\d+)?)?/gi,'').replace(/\s+/g,' ').trim();
  return `${withoutMfi} MFI ${optionMfi(position)}`.trim();
}

export function optionCategory(position) {
  const raw=String(position?.materialCategory || '').trim();
  const sub=String(position?.plasticSubCategory || '').toLowerCase();
  if(/\bPPCP?\b|PP[ _-]*copo/i.test(raw) || position?.plastic==='PP' && sub==='copo')return 'PP Copo';
  if(/\bPPH(?:P)?\b|PP[ _-]*homo/i.test(raw) || position?.plastic==='PP' && sub==='homo')return 'PP Homo';
  if(/PP[ _-]*(?:random|raco)/i.test(raw) || position?.plastic==='PP' && sub==='random')return 'PP Random';
  return raw;
}

export const optionPositionPath=(offerId,positionId)=>`/options/${encodeURIComponent(offerId)}/positions/${encodeURIComponent(positionId)}`;

export function optionPurchaseHint({ orderedKg, remainingKg }, t, locale) {
  if (remainingKg == null) return '';
  const amount = Number(remainingKg).toLocaleString(locale);
  return orderedKg > 0 && remainingKg > 0
    ? `${t('option_remaining_quantity')}: ${amount} kg`
    : t('purchase_max_available', { amount });
}

export function optionQuantitySummary(position, t, lang) {
  const quantity = optionQuantity(position, t);
  if (!(position.orderedKg > 0 && position.remainingKg > 0)) return quantity;
  return [quantity, optionPurchaseHint(position, t, lang)].filter(Boolean).join(' · ');
}

export function optionQuantity(position, t) {
  if(position?.quantityKind==='minimum-and-stock' && (position.minimumOrderKg!=null || position.stockKg!=null)) {
    return [position.minimumOrderKg!=null ? `Mindestabnahme ${optionNumber(position.minimumOrderKg)} kg` : null,
      position.stockKg!=null ? `Chargenbestand ${optionNumber(position.stockKg)} kg` : null].filter(Boolean).join(' · ');
  }
  if (position?.quantityKind!=='minimum-and-stock' && /\b(?:trucks?|truckloads?|loads?|lkw|ladungen?)\b/i.test(`${position?.quantityKind || ''} ${position?.quantityUnit || ''}`)) {
    const min=Number(position.truckMin ?? position.quantityMin) || null;
    const max=Number(position.truckMax ?? position.quantityMax) || min;
    const loadKg=Number(position.truckLoadKg) || 24750;
    if(max>0) {
      const count=min && min!==max?`${optionNumber(min)}–${optionNumber(max)}`:optionNumber(max);
      const mass=min && min!==max?`${optionNumber(min*loadKg)}–${optionNumber(max*loadKg)}`:optionNumber(max*loadKg);
      return `${count} LKW (${mass} kg)`;
    }
    if(position.stockKg!=null)return `${optionNumber(position.stockKg)} kg`;
    if(position.quantityMinKg==null && position.quantityMaxKg==null)
      return position.confirmedQuantityKg!=null?`${optionNumber(position.confirmedQuantityKg)} kg`:`1 LKW (${optionNumber(loadKg)} kg)`;
  }
  if (position?.quantityMinKg !== null && position?.quantityMinKg !== undefined) {
    const minKg = optionNumber(position.quantityMinKg);
    const maxKg = optionNumber(position.quantityMaxKg);
    return `${minKg}${maxKg && maxKg !== minKg ? `–${maxKg}` : ''} kg`;
  }
  if(position?.quantityMaxKg!=null)return `${optionNumber(position.quantityMaxKg)} kg`;
  const min = optionNumber(position?.quantityMin);
  const max = optionNumber(position?.quantityMax);
  if (position?.quantityUnit) {
    const amount = min && max && min !== max ? `${min}–${max}` : (min || max);
    const unit = position.quantityUnit === 'truckload'
      ? t(min === '1' && max === '1' ? 'option_truckload' : 'option_truckloads')
      : position.quantityUnit;
    return `${amount} ${unit}`.trim();
  }
  if (min || max) return `${min || max} (${t('option_unit_unconfirmed')})`;
  return position?.quantityText || '';
}

export function optionPackagingText(source, lang = 'de') {
  const provenance=source?.normalization?.provenance?.packaging?.source;
  if(provenance && provenance!=='original' && source?.positionPackaging!=='Mehrere Verpackungsarten')return lang==='en'?'Unresolved':'ungeklärt';
  const value=source?.packagingDisplay?.[lang === 'en' ? 'en' : 'de'] || source?.positionPackaging || source?.packagingText || '';
  return /^(?:Verpackungsart klären|Clarify packaging)$/i.test(value)?(lang==='en'?'Unresolved':'ungeklärt'):value;
}

export function optionPackaging(position, lang = 'de') {
  return [optionPackagingText(position, lang),
    position?.bagWeightKg!=null ? `${optionNumber(position.bagWeightKg)}-kg-Gebinde` : null,
    position?.palletWeightKg!=null ? `${optionNumber(position.palletWeightKg)}-kg-Paletten` : null,
    position?.normalization?.provenance?.packaging?.source==='history' ? '(aus Einkaufshistorie abgeleitet)' : null].filter(Boolean).join(' · ');
}

export function optionPackagingLayout(offer,lang='de') {
  const common=optionPackagingText(offer,lang);
  const positions=(offer.positions || []).map(position=>({id:position.id,text:
    /Mehrere Verpackungsarten/i.test(position.positionPackaging || '') && common?common:optionPackaging(position,lang) || common}));
  const unique=[...new Set(positions.map(position=>position.text))];
  return {common:unique.length===1?unique[0]:'',positions:unique.length===1?{}:Object.fromEntries(positions.map(position=>[position.id,position.text]))};
}

export const optionArticleBlocked=article=>Boolean(article?.mfiCheck?.blocked || article?.materialCheck?.blocked);

export const hasRecordedOffer = customer => Boolean(customer.offerId || customer.offerStatus || customer.queued || customer.sent || customer.failed);
export const optionArticleUnverified=article=>Boolean(article && (!article.mfiCheck?.complete || article.materialCheck && !article.materialCheck.complete));

export function optionPrice(position, t) {
  if (position?.priceNeedsReview) {
    const raw = optionNumber(position.price, 2);
    return `${raw} ${position.currency === 'EUR' ? '€' : (position.currency || '')} (${t('option_price_needs_review')})`.trim();
  }
  if (position?.pricePerTonne !== null && position?.pricePerTonne !== undefined) {
    return `${optionNumber(position.pricePerTonne, 2)} €/t`;
  }
  const value = optionNumber(position?.price, 2);
  if (!value) return '';
  const currency = position?.currency === 'EUR' ? '€' : (position?.currency || '');
  return position?.priceUnit
    ? `${value} ${currency} / ${position.priceUnit}`.trim()
    : `${value} ${currency} (${t('option_price_unit_unconfirmed')})`.trim();
}
