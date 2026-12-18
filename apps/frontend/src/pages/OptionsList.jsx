import { useFeatureAccess } from '../components/FeatureAccess.jsx';
import React from 'react';
import { Alert, Box, ButtonBase, CircularProgress, InputAdornment, TextField, Typography } from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiRequest } from '../api/client.js';
import { useI18n } from '../utils/i18n.jsx';
import { createReturnTo } from '../utils/navigation.js';
import OptionPositionListCard from '../components/OptionPositionListCard.jsx';
import PositionListViewSelector from '../components/PositionListViewSelector.jsx';
import { optionDate, optionCategory, optionPositionPath } from '../utils/optionDisplay.js';
import { useOptionValidityRefresh } from '../utils/useOptionValidityRefresh.js';

export default function OptionsList() {
  const { features } = useFeatureAccess();
  const [pending,setPending] = React.useState([]);
  const [reviewError,setReviewError] = React.useState('');
  const [offers, setOffers] = React.useState([]);
  const [query, setQuery] = React.useState('');
  const [listView, setListView] = React.useState('received');
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const navigate = useNavigate();
  const location = useLocation();
  const { t, lang } = useI18n();
  const validityRefresh=useOptionValidityRefresh();

  React.useEffect(() => {
    let active = true;
    setLoading(true);
    setOffers([]);setError('');
    apiRequest('/options')
      .then((response) => { if (active) setOffers(Array.isArray(response?.data) ? response.data : []); })
      .catch((cause) => { if (active) setError(cause?.message || t('loading_error')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [t,validityRefresh]);

  React.useEffect(() => {
    if (!features.optionReview) return;
    const controller=new AbortController();
    const refresh=()=>apiRequest('/option-reviews',{signal:controller.signal})
      .then(({data})=>{ if(!controller.signal.aborted){ setPending(data); setReviewError(''); } })
      .catch(e=>{ if(!controller.signal.aborted)setReviewError(e.message); });
    refresh();
    window.addEventListener('focus',refresh);
    const timer=setInterval(refresh,60000);
    return ()=>{ controller.abort(); clearInterval(timer); window.removeEventListener('focus',refresh); };
  },[features.optionReview]);
  const reviews=features.optionReview ? pending.filter(o=>
    (o.supplierName+' '+o.products).toLowerCase().includes(query.trim().toLowerCase())) : [];

  const groups = React.useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    const grouped = new Map();
    offers.forEach((offer) => {
      offer.positions?.forEach((position) => {
        const haystack = [offer.supplierName, position.articleName, position.internalArticleName,
          position.materialCategory, position.quality, position.batchNo, offer.loadingLocation]
          .filter(Boolean).join(' ').toLocaleLowerCase();
        if (search && !haystack.includes(search)) return;
        const key = listView === 'received' ? (offer.receivedDate || '') : (optionCategory(position) || t('option_other_category'));
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push({ offer, position });
      });
    });
    return [...grouped.entries()].sort(([a], [b]) =>
      listView === 'received' ? b.localeCompare(a) : a.localeCompare(b, 'de'));
  }, [offers, query, listView, t]);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, width: '100%', minWidth: 0 }}>
      <Typography variant="h5" sx={{ mb: 1.5 }}>{t('options_title')}</Typography>
      <TextField
        fullWidth size="small" value={query} onChange={(event) => setQuery(event.target.value)}
        placeholder={t('options_search')} sx={{ mb: 0.25 }}
        InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> }}
      />
      <PositionListViewSelector value={listView} onChange={setListView} t={t} />
      {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
      {loading && <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}><CircularProgress size={24} /></Box>}
      {!loading && !error && !reviews.length && groups.length === 0 && <Typography color="text.secondary">{t('options_empty')}</Typography>}
      <Box sx={{ overflowY: 'auto', minHeight: 0, display: 'grid', alignContent: 'start', gap: 0.4 }}>
        {features.optionReview && reviewError && <Alert severity="error">{reviewError}</Alert>}
        {reviews.length>0 && <Box sx={{mb:1}}>
          <Typography variant="subtitle2" sx={{mt:1,mb:0.35,fontWeight:700}}>{lang==='en'?'To review':'Zu prüfen'} ({reviews.length})</Typography>
          {reviews.map(o=><ButtonBase key={o.id} onClick={()=>navigate('/options/'+o.id+'?review=1',{state:{returnTo:createReturnTo(location)}})}
            sx={{display:'block',width:'100%',textAlign:'left',border:'1px solid',borderColor:'divider',borderRadius:1,px:1.25,py:0.75,mb:0.5}}>
            <Typography variant="body2" fontWeight={600}>{o.supplierName}</Typography>
            <Typography variant="body2" noWrap>{o.products}</Typography>
          </ButtonBase>)}
        </Box>}
        {groups.map(([key, entries]) => (
          <Box key={key} sx={{ minWidth: 0 }}>
            <Typography variant="subtitle2" sx={{ mt: 1, mb: 0.35, fontWeight: 700 }}>
              {listView === 'received' ? (optionDate(key) || t('options_list_received_unknown')) : key}
            </Typography>
            {entries.map(({ offer, position }) => (
              <OptionPositionListCard
                key={`${offer.id}-${position.id}`}
                offer={offer}
                position={position}
                onOpen={() => navigate(optionPositionPath(offer.id, position.id), { state: { returnTo: createReturnTo(location) } })}
                t={t}
                lang={lang}
              />
            ))}
          </Box>
        ))}
      </Box>
    </Box>
  );
}
