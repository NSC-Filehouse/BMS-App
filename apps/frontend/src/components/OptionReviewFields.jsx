import React from 'react';
import { Alert, Autocomplete, Box, Button, Checkbox, CircularProgress, FormControlLabel, MenuItem, TextField } from '@mui/material';
import { useLocation, useNavigate } from 'react-router-dom';
import { PositionDetailHeader } from './PositionDetail.jsx';
import OptionSourceDocuments from './OptionSourceDocuments.jsx';
import { useI18n } from '../utils/i18n.jsx';
import { apiRequest } from '../api/client.js';
import { navigateToReturn } from '../utils/navigation.js';

const grid={display:'grid',gridTemplateColumns:{xs:'minmax(0,1fr)',sm:'repeat(2,minmax(0,1fr))'},gap:1.5};
const materialFields=['articleName','supplierArticleNo','materialCategory','quality','mfi','mfiTo','mfiTestCondition','density','densityUnit','propertiesText'];
function ArticleChoice({path,line,onChange,disabled}){
  const {t}=useI18n();
  const [query,setQuery]=React.useState('');
  const [items,setItems]=React.useState([]);
  const [error,setError]=React.useState('');
  const [loading,setLoading]=React.useState(false);
  React.useEffect(()=>{
    const controller=new AbortController();
    setItems([]);
    setError('');
    if(disabled || query.trim().length===1){setLoading(false);return;}
    setLoading(true);
    const timer=setTimeout(()=>apiRequest(path+'&q='+encodeURIComponent(query.trim()),{signal:controller.signal})
      .then(({data})=>{if(!controller.signal.aborted)setItems(data);})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);}),query?250:0);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[path,query,disabled]);
  return <Box sx={{gridColumn:'1/-1'}}>
    <Autocomplete size="small" disabled={disabled} options={items} loading={loading}
      getOptionKey={row=>row.articleIndex} filterOptions={rows=>rows}
      isOptionEqualToValue={(a,b)=>a.articleIndex===b.articleIndex}
      getOptionLabel={a=>a.articleName} value={line.article || null}
      onChange={(_,article)=>onChange({...line,article,articleIndex:article?.articleIndex,confirmed:false})}
      onInputChange={(_,text,reason)=>{
        if(reason==='input' && line.confirmed)onChange({...line,confirmed:false});
        setQuery(reason==='input'?text:'');
      }}
      noOptionsText={t(query.length<2?'purchase_article_search_minimum':'purchase_article_search_empty')}
      renderInput={params=><TextField {...params} label={t('product_article')} placeholder={t('purchase_select_article')} required />} />
    {error && <Alert severity="error">{error}</Alert>}
    <FormControlLabel labelPlacement="start" label={t('option_commit_article')}
      sx={{m:0,mt:0.75,pl:1,bgcolor:'#e4effa',borderRadius:1,'& .MuiFormControlLabel-label':{color:'#000',typography:'body2'}}}
      control={<Checkbox size="small" required disabled={disabled || !line.articleIndex} checked={Boolean(line.confirmed)}
        onChange={(_,confirmed)=>onChange({...line,confirmed})}/>} />
  </Box>;
}

export default function OptionReviewFields({id}){
  const {t,lang}=useI18n();
  const label=(de,en)=>lang==='en'?en:de;
  const navigate=useNavigate(),location=useLocation();
  const base='/option-reviews/'+id;
  const [original,setOriginal]=React.useState(null);
  const [draft,setDraft]=React.useState(null);
  const [index,setIndex]=React.useState(0);
  const [choices,setChoices]=React.useState(null);
  const [error,setError]=React.useState('');
  const positionRef=React.useRef(null);
  const [saving,setSaving]=React.useState(false);
  const back=()=>navigateToReturn(navigate,location.state?.returnTo,'/options');
  React.useEffect(()=>{
    const controller=new AbortController();
    apiRequest(base,{signal:controller.signal}).then(({data})=>{
      if(!controller.signal.aborted){setOriginal(data);setDraft(data);}
    }).catch(e=>{
      if(controller.signal.aborted)return;
      if(e.status===409)navigate('/options/'+id,{replace:true});
      else setError(e.message);
    });
    return ()=>controller.abort();
  },[base,id,navigate]);
  const target=draft?.target;
  const available=draft?.targets.some(m=>m.id===target);
  React.useEffect(()=>{
    if(!available)return;
    const controller=new AbortController();
    apiRequest(base+'/choices?target='+target,{signal:controller.signal})
      .then(({data})=>{if(!controller.signal.aborted)setChoices(data);})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[base,target,available]);
  const header=<PositionDetailHeader title={t('option_detail_title')} onBack={back} backDisabled={saving}
    actions={draft && <OptionSourceDocuments offer={draft}/>} sx={{mb:2}}/>;
  if(!draft)return <>{header}{error?<Alert severity="error">{error}</Alert>:<CircularProgress/>}</>;
  const line=draft.positions[index];
  const replaceLine=(next)=>setDraft(prev=>({...prev,positions:prev.positions.map((p,i)=>i===index?next:p)}));
  const selectTarget=value=>{
    setError('');setChoices(null);
    setDraft({...draft,target:value,positions:draft.positions.map(p=>({...p,article:null,articleIndex:null,confirmed:false}))});
  };
  function update(group,key,value){
    setDraft(prev=>{
      if(group==='position')return {...prev,positions:prev.positions.map((p,i)=>i!==index?p:
        {...p,[key]:value,
          ...(key==='currency' && value!=='EUR' && p.priceUnit?.startsWith('EUR/')?{priceUnit:p.priceUnit.slice(4)}:{}),
          ...(key==='priceUnit' && value?.startsWith('EUR/')?{currency:'EUR'}:{}),
          ...(materialFields.includes(key)?{confirmed:false}:{})})};
      const next={...prev,[group]:{...prev[group],[key]:value}};
      if(group==='head' && ['supplierName','supplierReplyTo'].includes(key))
        next.positions=prev.positions.map(p=>({...p,confirmed:false}));
      if(group==='head' && ['validUntil','loadingLocation','packagingText'].includes(key)){
        const field=key==='loadingLocation'?'namedPlace':key;
        next.positions=prev.positions.map(p=>{
          const updated={...p};
          for(const k of key==='loadingLocation'?['namedPlace','stockLocation','pickupLocation']:[field])
            if(p[k] && p[k]===prev.head[key])updated[k]=value;
          return updated;
        });
      }
      return next;
    });
  }
  function field(group,key,title,options,kind){
    const value=(group==='position'?line:draft[group])[key] ?? '';
    const set=v=>update(group,key,v);
    const props={label:title,fullWidth:true,size:'small',disabled:saving};
    if(kind==='auto')return <Autocomplete freeSolo disabled={saving} options={[...new Set(options || [])]}
      inputValue={String(value)} onInputChange={(_,v,reason)=>{if(reason==='input'||reason==='clear')set(v);}}
      onChange={(_,v)=>set(v || '')} renderInput={params=><TextField {...params} {...props}/>}/>;
    if(options){
      const pairs=options.map(item=>typeof item==='string'?[item,item]:item);
      if(value && !pairs.some(([v])=>v===value))pairs.unshift([value,value]);
      return <TextField {...props} select value={value} onChange={e=>set(e.target.value)}>
        <MenuItem value="">–</MenuItem>
        {pairs.map(([v,name])=><MenuItem key={v} value={v}>{name}</MenuItem>)}
      </TextField>;
    }
    return <TextField {...props} value={value} onChange={e=>set(e.target.value)}
      type={kind==='date'?'date':'text'} InputLabelProps={kind==='date'?{shrink:true}:undefined}
      inputProps={kind==='number'?{inputMode:'decimal'}:undefined}
      multiline={kind==='multi'} maxRows={kind==='multi'?5:undefined}/>;
  }
  const h=(...args)=>field('head',...args),p=(...args)=>field('position',...args);
  const num=(key,name)=>p(key,name,null,'number');
  const differs=(a,b)=>Object.keys(a).some(k=>String(a[k]??'').trim()!==String(b[k]??'').trim());
  const changed=target!==original.target || differs(original.head,draft.head) || differs(original.contact,draft.contact)
    || original.positions.some((pos,i)=>differs(pos,draft.positions[i]));
  const unconfirmed=draft.positions.findIndex(p=>!p.confirmed);
  async function approve(){
    if(unconfirmed>=0){
      setIndex(unconfirmed);
      setError(label('Bitte den Artikel bestätigen.','Please confirm the article.'));
      positionRef.current?.scrollIntoView({block:'start'});
      return;
    }
    setSaving(true);setError('');
    try{
      await apiRequest(base+'/approve',{method:'POST',body:JSON.stringify(draft)});
      navigate('/options',{replace:true});
    }catch(e){setError(e.message);setSaving(false);}
  }
  const incoterms=[...new Map(choices?.incoterms.map(text=>[text.split(' ')[0],text]) || [])];
  const packaging=choices?.packaging || [];
  return <Box sx={{width:'100%',maxWidth:900,minWidth:0,mx:'auto',pb:2}}>
    {header}
    <Box sx={grid}>
      <TextField label={label('Mandant','Company')} select size="small" required disabled={saving}
        value={available?target:''} onChange={e=>selectTarget(e.target.value)}>
        {draft.targets.map(m=><MenuItem key={m.id} value={m.id}>{m.name}</MenuItem>)}
      </TextField>
      {h('supplierName',label('Anbieter','Supplier'),choices?.suppliers,'auto')}
      {!available && <Alert sx={{gridColumn:'1/-1'}} severity="warning">{label('Kein Verteiler eingerichtet. Bitte den Zielmandanten prüfen.','No distributor configured. Please check the company.')}</Alert>}
      {h('validUntil',label('Gültig bis','Valid until'),null,'date')}
      {h('incoterm','Incoterm',incoterms)}
      {h('loadingLocation',label('Ladeort','Loading location'),choices?.locations,'auto')}
      {h('packagingText',label('Verpackung','Packaging'),packaging)}
      <Box component="details" sx={{gridColumn:'1/-1'}}>
      <Box component="summary" sx={{cursor:'pointer',typography:'body2'}}>{label('Kontakt und Konditionen','Contact and terms')}</Box>
      <Box sx={{...grid,mt:1.5}}>
      {field('contact','name',label('Ansprechpartner','Contact'))}
      {field('contact','email','E-Mail')}
      {field('contact','telefon',label('Telefon','Phone'))}
      {field('contact','mobil',label('Mobil','Mobile'))}
      {h('supplierReplyTo',label('Antwortadresse','Reply to'))}
      {h('externalCustomerNo',label('Kundennummer','Customer number'))}
      {h('externalOfferNo',label('Angebotsnummer','Offer number'))}
      {h('documentDate',label('Angebotsdatum','Offer date'),null,'date')}
      {h('validFrom',label('Gültig ab','Valid from'),null,'date')}
      {h('negotiable',label('Nachverhandelbar','Negotiable'),[['yes',label('Ja','Yes')],['no',label('Nein','No')],['unknown',label('Unbekannt','Unknown')]])}
      {h('termsText',label('Konditionen','Terms'),null,'multi')}
      {h('comment',label('Bemerkung','Comment'),null,'multi')}
      </Box></Box>
    </Box>
    <Box ref={positionRef} sx={{...grid,mt:2.5,scrollMarginTop:80}}>
      <TextField size="small" select disabled={saving} sx={{gridColumn:'1/-1'}} label={'Position '+(index+1)+' / '+draft.positions.length}
        value={index} onChange={e=>setIndex(e.target.value)}>
        {draft.positions.map((pos,i)=><MenuItem key={pos.id} value={i}>{i+1}. {pos.articleName} {pos.confirmed?'✓':''}</MenuItem>)}
      </TextField>
      {p('articleName',label('Produkt','Product'))}
      {p('supplierArticleNo',label('Artikelnummer Anbieter','Supplier article no.'))}
      <ArticleChoice key={line.id+'-'+target} line={line} onChange={replaceLine} disabled={saving || !available}
        path={base+'/positions/'+line.id+'/articles?target='+target}/>
      {num('price',label('Preis','Price'))}
      {p('priceUnit',label('Preiseinheit','Price unit'),['kg','t','EUR/kg','EUR/t'])}
      {p('currency',label('Währung','Currency'),['EUR','USD','GBP','CHF','DKK','SEK','PLN'])}
      {p('validUntil',label('Gültig bis (Position)','Valid until (position)'),null,'date')}
      {num('quantityMin',label('Menge von','Quantity from'))}
      {num('quantityMax',label('Menge bis','Quantity to'))}
      {p('quantityUnit',label('Mengeneinheit','Unit'),['kg','t',['truckload',label('LKW','Truck')]])}
      {p('packagingText',label('Verpackung (Position)','Packaging (position)'),packaging)}
      {p('batchNo',label('Charge','Batch'))}
      {num('mfi','MFI')}
      {p('mfiTestCondition',label('Prüfmethode','Test method'),choices?.methods,'auto')}
      <Box component="details" sx={{gridColumn:'1/-1'}}>
      <Box component="summary" sx={{cursor:'pointer',typography:'body2'}}>{label('Weitere Positionsangaben','Further details')}</Box>
      <Box sx={{...grid,mt:1.5}}>
      {p('quantityText',label('Mengenangabe','Quantity details'))}
      {num('minimumQuantity',label('Mindestabnahme','Minimum order'))}
      {num('stockQuantity',label('Chargenbestand','Batch stock'))}
      {num('bagWeightKg',label('Gebindegewicht (kg)','Package weight (kg)'))}
      {num('palletWeightKg',label('Palettengewicht (kg)','Pallet weight (kg)'))}
      {p('materialCategory',label('Kunststofftyp','Material'),choices?.materials,'auto')}
      {p('quality',label('Qualität','Quality'),['1A','NT','Prime','Off Grade'],'auto')}
      {num('mfiTo',label('MFI bis','MFI to'))}
      {num('c2','C2')}
      {num('density',label('Dichte','Density'))}
      {p('densityUnit',label('Dichteeinheit','Density unit'),['g/cm³','kg/m³'])}
      {p('namedPlace',label('Benannter Ort','Named place'),choices?.locations,'auto')}
      {p('pickupLocation',label('Abholort','Pickup location'),choices?.locations,'auto')}
      {p('stockLocation',label('Lagerort','Stock location'),choices?.locations,'auto')}
      {p('loadingText',label('Ladehinweis','Loading note'),null,'multi')}
      {p('propertiesText',label('Eigenschaften','Properties'),null,'multi')}
      {p('comment',label('Bemerkung (Position)','Comment (position)'),null,'multi')}
      </Box></Box>
    </Box>
    <TextField fullWidth multiline minRows={2} size="small" label={label('Begründung','Reason')} sx={{mt:2}}
      required={changed} disabled={saving} inputProps={{maxLength:2000}} value={draft.reason || ''}
      onChange={e=>setDraft({...draft,reason:e.target.value})}/>
    {error && <Alert severity="error" sx={{mt:1}}>{error}</Alert>}
    <Box sx={{display:'flex',justifyContent:'flex-end',gap:1,mt:1.5}}>
      {index>0 && <Button disabled={saving} onClick={()=>{setIndex(index-1);positionRef.current?.scrollIntoView();}}>{label('Zurück','Back')}</Button>}
      {index+1<draft.positions.length && <Button disabled={saving} onClick={()=>{setIndex(index+1);positionRef.current?.scrollIntoView();}}>{label('Weiter','Next')}</Button>}
      <Button variant="contained" disabled={saving || !available || !choices || (changed && !draft.reason?.trim())} onClick={approve}>
        {label('Freigeben','Approve')}
      </Button>
    </Box>
  </Box>;
}
