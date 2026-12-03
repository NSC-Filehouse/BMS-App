import React from 'react';
import {
  Alert,
  Box,
  Card,
  CardContent,
  CircularProgress,
  IconButton,
  InputAdornment,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import AddIcon from '@mui/icons-material/Add';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiRequest } from '../api/client.js';
import { useListRequest } from '../utils/useListRequest.js';
import { SEARCH_MIN } from '../config.js';
import { useI18n } from '../utils/i18n.jsx';
import { createReturnTo } from '../utils/navigation.js';

const PAGE_SIZE = 12;

export default function OrdersList() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();
  const [items, setItems] = React.useState([]);
  const [meta, setMeta] = React.useState({ page: 1, pageSize: PAGE_SIZE, total: null });
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [q, setQ] = React.useState('');
  const [scope, setScope] = React.useState('mine');
  const [sourceMandantId, setSourceMandantId] = React.useState(() => String(location.state?.sourceMandantId || ''));

  const metaRef = React.useRef(meta);
  const qRef = React.useRef(q);
  const scopeRef = React.useRef(scope);
  const hydratedFromStateRef = React.useRef(false);
  const { begin, schedule, cancel } = useListRequest();
  React.useEffect(() => {
    metaRef.current = meta;
  }, [meta]);
  React.useEffect(() => {
    qRef.current = q;
  }, [q]);
  React.useEffect(() => {
    scopeRef.current = scope;
  }, [scope]);

  const totalPages = meta.total !== null && meta.total !== undefined
    ? Math.max(1, Math.ceil(Number(meta.total) / (meta.pageSize || PAGE_SIZE)))
    : null;

  const load = React.useCallback(async (opts = {}) => {
    const signal = begin();
    const currentMeta = metaRef.current || {};
    const page = opts.page ?? currentMeta.page ?? 1;
    const pageSize = PAGE_SIZE;
    const qVal = opts.q ?? qRef.current ?? '';
    const scopeVal = opts.scope ?? scopeRef.current ?? 'mine';
    const sourceId = String(opts.sourceMandantId ?? sourceMandantId ?? '').trim();
    try {
      setLoading(true);
      setError('');
      const sourceQuery = sourceId ? `&sourceMandantId=${encodeURIComponent(sourceId)}` : '';
      const res = await apiRequest(`/orders?page=${page}&pageSize=${pageSize}&q=${encodeURIComponent(qVal)}&scope=${encodeURIComponent(scopeVal)}&sort=au_Auftragsdatum&dir=DESC${sourceQuery}`, { signal });
      if (signal.aborted) return;
      const rows = res?.data || [];
      setItems(rows.slice(0, PAGE_SIZE));
      setMeta(res?.meta || { page, pageSize, total: null });
    } catch (e) {
      if (!signal.aborted) setError(e?.message || t('loading_orders_error'));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [begin, sourceMandantId, t]);

  React.useEffect(() => {
    if (hydratedFromStateRef.current) return;
    const initialLoad = setTimeout(() => {
      hydratedFromStateRef.current = true;

      const listState = location.state?.listState;
      if (listState && (listState.page || listState.q !== undefined || listState.sourceMandantId)) {
        const restoredQ = String(listState.q || '');
        const restoredPage = Number(listState.page) > 0 ? Number(listState.page) : 1;
        const restoredScope = String(listState.scope || 'mine') === 'all' ? 'all' : 'mine';
        setQ(restoredQ);
        setScope(restoredScope);
        const restoredSourceMandantId = String(listState.sourceMandantId || '').trim();
        setSourceMandantId(restoredSourceMandantId);
        load({ page: restoredPage, q: restoredQ, scope: restoredScope, sourceMandantId: restoredSourceMandantId });
        navigate(location.pathname, { replace: true, state: null });
        return;
      }

      load({ page: 1, q: '', scope: 'mine' });
    }, 0);
    return () => clearTimeout(initialLoad);
  }, [load, location.pathname, location.state, navigate]);

  function changeSearch(value) {
    setQ(value);
    const query = value.trim();
    if (query.length > 0 && query.length < SEARCH_MIN) {
      cancel();
      setLoading(false);
      return;
    }
    schedule(() => load({ page: 1, q: query }));
  }

  return (
    <Box sx={{ maxWidth: 900, width: '100%', minWidth: 0, mx: 'auto', height: 'calc(100vh - 96px)', display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 2, minWidth: 0 }}>
        <Typography variant="h5" sx={{ mr: 1, minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
          {t('orders_title')}
        </Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, ml: 'auto' }}>
          <IconButton
            aria-label="zurueck"
            onClick={() => load({ page: Math.max((meta.page || 1) - 1, 1), q })}
            disabled={(meta.page || 1) <= 1}
          >
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="body2" sx={{ minWidth: 64, textAlign: 'center' }}>
            {t('page_label')} {meta.page || 1}/{totalPages || '?'}
          </Typography>
          <IconButton
            aria-label="weiter"
            onClick={() => load({ page: (meta.page || 1) + 1, q })}
            disabled={meta.total !== null && meta.total !== undefined
              ? (meta.page || 1) * (meta.pageSize || PAGE_SIZE) >= meta.total
              : false}
          >
            <ArrowForwardIcon />
          </IconButton>
          <IconButton
            aria-label={t('order_add')}
            color="primary"
            onClick={() => navigate('/orders/new', {
              state: {
                returnTo: createReturnTo(location, {
                  listState: { page: meta.page || 1, q, scope, sourceMandantId },
                }),
              },
            })}
          >
            <AddIcon />
          </IconButton>
        </Box>
      </Box>

      <Card sx={{ mb: 2 }}>
        <CardContent sx={{ display: { xs: 'grid', md: 'flex' }, alignItems: 'center', gap: 1, minWidth: 0 }}>
          <TextField
            fullWidth
            size="small"
            sx={{ minWidth: 0 }}
            placeholder={t('orders_search')}
            value={q}
            onChange={(e) => changeSearch(e.target.value)}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon sx={{ opacity: 0.6 }} />
                </InputAdornment>
              ),
            }}
          />

          <ToggleButtonGroup
            size="small"
            exclusive
            value={scope}
            onChange={(e, value) => {
              if (!value) return;
              setScope(value);
              load({ page: 1, q, scope: value });
            }}
            sx={{ ml: { xs: 0, md: 1 }, justifySelf: 'start', maxWidth: '100%' }}
          >
            <ToggleButton value="mine">{t('orders_scope_mine')}</ToggleButton>
            <ToggleButton value="all">{t('orders_scope_all')}</ToggleButton>
          </ToggleButtonGroup>
        </CardContent>
      </Card>

      <Box sx={{ flex: 1, minWidth: 0, overflowY: 'auto' }}>
      {loading && (
        <Box sx={{ display: 'flex', justifyContent: 'center', my: 4 }}>
          <CircularProgress />
        </Box>
      )}

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {!loading && !error && items.length === 0 && (
        <Typography sx={{ opacity: 0.7 }}>{t('orders_empty')}</Typography>
      )}

      {!loading && !error && items.length > 0 && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {items.map((row) => (
            <Card
              key={row.id}
              sx={{
                borderRadius: 2,
                border: '1px solid rgba(0,0,0,0.08)',
                boxShadow: '0 4px 10px rgba(0,0,0,0.05)',
                cursor: 'pointer',
                width: '100%',
                minWidth: 0,
              }}
              onClick={() => navigate(`/orders/${encodeURIComponent(row.id)}`, {
                state: {
                  fromOrders: { page: meta.page || 1, q, scope, sourceMandantId: sourceMandantId || row.sourceMandantId || '' },
                  sourceMandantId: sourceMandantId || row.sourceMandantId || '',
                  returnTo: createReturnTo(location, {
                    listState: { page: meta.page || 1, q, scope, sourceMandantId: sourceMandantId || row.sourceMandantId || '' },
                  }),
                },
              })}
            >
              <CardContent sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', p: 1.5, minWidth: 0 }}>
                <Box sx={{ pr: 2, flexGrow: 1, minWidth: 0 }}>
                  <Typography variant="subtitle1" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {row.orderNumber || row.id}
                  </Typography>
                  <Box sx={{ display: 'grid', gridTemplateColumns: '1fr auto', columnGap: 1, alignItems: 'center' }}>
                    <Typography variant="body2" sx={{ opacity: 0.7, minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                      {row.clientName || '-'}
                    </Typography>
                    {scope === 'all' ? (
                      <Typography variant="caption" sx={{ opacity: 0.7, whiteSpace: 'nowrap', textAlign: 'right', minWidth: 56 }}>
                        {row.reservedBy || '-'}
                      </Typography>
                    ) : (
                      <Box />
                    )}
                  </Box>
                </Box>
                <Box sx={{ width: 38, minWidth: 38, flex: '0 0 38px', display: 'flex', justifyContent: 'center' }}>
                  <ChevronRightIcon />
                </Box>
              </CardContent>
            </Card>
          ))}

        </Box>
      )}
      </Box>
    </Box>
  );
}
