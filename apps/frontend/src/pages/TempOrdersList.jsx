import React from 'react';
import {
  Alert,
  Box,
  Card,
  CardContent,
  CircularProgress,
  FormControlLabel,
  IconButton,
  InputAdornment,
  Radio,
  RadioGroup,
  Switch,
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
import { apiRequest, apiRequestBlob } from '../api/client.js';
import { useListRequest } from '../utils/useListRequest.js';
import { SEARCH_MIN } from '../config.js';
import { getOrderPdfErrorMessage } from '../utils/orderPdf.js';
import { useI18n } from '../utils/i18n.jsx';
import { createReturnTo } from '../utils/navigation.js';
import {
  getTempOrderStatusColor,
  getTempOrderStatusLabel,
} from '../utils/tempOrderStatus.js';

const PAGE_SIZE = 12;

function formatDateOnly(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('de-DE');
}

function formatNumber(value) {
  if (value === null || value === undefined || value === '') return '-';
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString('de-DE') : String(value);
}

function formatPrice(value) {
  if (value === null || value === undefined || value === '') return '-';
  const number = Number(value);
  return Number.isFinite(number)
    ? `${number.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR/t`
    : String(value);
}

export default function TempOrdersList() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();
  const [items, setItems] = React.useState([]);
  const [meta, setMeta] = React.useState({ page: 1, pageSize: PAGE_SIZE, total: null });
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [q, setQ] = React.useState('');
  const [status, setStatus] = React.useState('all');
  const [ownerScope, setOwnerScope] = React.useState('all');
  const [createdPeriod, setCreatedPeriod] = React.useState('all');
  const [canViewAll, setCanViewAll] = React.useState(false);
  const [orderPdfLoadingId, setOrderPdfLoadingId] = React.useState('');
  const [orderPdfErrors, setOrderPdfErrors] = React.useState({});

  const metaRef = React.useRef(meta);
  const qRef = React.useRef(q);
  const statusRef = React.useRef(status);
  const ownerScopeRef = React.useRef(ownerScope);
  const createdPeriodRef = React.useRef(createdPeriod);
  const hydratedFromStateRef = React.useRef(false);
  const { begin, schedule, cancel } = useListRequest();

  React.useEffect(() => { metaRef.current = meta; }, [meta]);
  React.useEffect(() => { qRef.current = q; }, [q]);
  React.useEffect(() => { statusRef.current = status; }, [status]);
  React.useEffect(() => { ownerScopeRef.current = ownerScope; }, [ownerScope]);
  React.useEffect(() => { createdPeriodRef.current = createdPeriod; }, [createdPeriod]);

  const totalPages = meta.total !== null && meta.total !== undefined
    ? Math.max(1, Math.ceil(Number(meta.total) / (meta.pageSize || PAGE_SIZE)))
    : null;

  const load = React.useCallback(async (opts = {}) => {
    const signal = begin();
    const currentMeta = metaRef.current || {};
    const page = opts.page ?? currentMeta.page ?? 1;
    const pageSize = PAGE_SIZE;
    const qVal = opts.q ?? qRef.current ?? '';
    const statusVal = opts.status ?? statusRef.current ?? 'all';
    const ownerScopeVal = opts.ownerScope ?? ownerScopeRef.current ?? 'all';
    const createdPeriodVal = opts.createdPeriod ?? createdPeriodRef.current ?? 'all';
    try {
      setLoading(true);
      setError('');
      const res = await apiRequest(`/temp-orders?page=${page}&pageSize=${pageSize}&q=${encodeURIComponent(qVal)}&status=${encodeURIComponent(statusVal)}&ownerScope=${encodeURIComponent(ownerScopeVal)}&createdPeriod=${encodeURIComponent(createdPeriodVal)}&sort=createdAt&dir=DESC`, { signal });
      if (signal.aborted) return;
      setItems(res?.data || []);
      const nextMeta = res?.meta || { page, pageSize, total: null };
      setMeta(nextMeta);
      if (nextMeta.status) setStatus(nextMeta.status);
      if (nextMeta.ownerScope) setOwnerScope(nextMeta.ownerScope);
      if (nextMeta.createdPeriod) setCreatedPeriod(nextMeta.createdPeriod);
      if (nextMeta.canViewAll !== undefined) setCanViewAll(Boolean(nextMeta.canViewAll));
    } catch (e) {
      if (!signal.aborted) setError(e?.message || t('loading_orders_error'));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [begin, t]);

  React.useEffect(() => {
    if (hydratedFromStateRef.current) return;
    const initialLoad = setTimeout(() => {
      hydratedFromStateRef.current = true;

      const listState = location.state?.listState;
      if (listState && (listState.page || listState.q !== undefined || listState.status !== undefined || listState.ownerScope !== undefined || listState.createdPeriod !== undefined)) {
        const restoredQ = String(listState.q || '');
        const restoredPage = Number(listState.page) > 0 ? Number(listState.page) : 1;
        const restoredStatus = ['all', 'draft', 'sent', 'rework'].includes(String(listState.status || ''))
          ? String(listState.status)
          : 'all';
        const restoredOwnerScope = String(listState.ownerScope || '') === 'mine' ? 'mine' : 'all';
        const restoredCreatedPeriod = ['today', 'week', 'all'].includes(String(listState.createdPeriod || ''))
          ? String(listState.createdPeriod)
          : 'all';
        setQ(restoredQ);
        setStatus(restoredStatus);
        setOwnerScope(restoredOwnerScope);
        setCreatedPeriod(restoredCreatedPeriod);
        load({ page: restoredPage, q: restoredQ, status: restoredStatus, ownerScope: restoredOwnerScope, createdPeriod: restoredCreatedPeriod });
        navigate(location.pathname, { replace: true, state: null });
        return;
      }

      load({ page: 1, q: '', status: 'all', ownerScope: 'all', createdPeriod: 'all' });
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

  const openOrderPdf = React.useCallback(async (event, row) => {
    event.preventDefault();
    event.stopPropagation();
    const orderId = String(row?.id || '').trim();
    if (!orderId) return;

    const popup = window.open('', '_blank');
    if (!popup) {
      setOrderPdfErrors((previous) => ({
        ...previous,
        [orderId]: t('order_pdf_popup_blocked'),
      }));
      return;
    }

    setOrderPdfLoadingId(orderId);
    setOrderPdfErrors((previous) => {
      const next = { ...previous };
      delete next[orderId];
      return next;
    });
    try {
      const blob = await apiRequestBlob(`/temp-orders/${encodeURIComponent(orderId)}/order-pdf`);
      const objectUrl = URL.createObjectURL(blob);
      popup.location.href = objectUrl;
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (e) {
      popup.close();
      setOrderPdfErrors((previous) => ({
        ...previous,
        [orderId]: getOrderPdfErrorMessage(e, t),
      }));
    } finally {
      setOrderPdfLoadingId('');
    }
  }, [t]);

  return (
    <Box sx={{ maxWidth: 900, width: '100%', minWidth: 0, mx: 'auto', height: 'calc(100vh - 96px)', display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 2, minWidth: 0 }}>
        <Typography variant="h5" sx={{ mr: 1, minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
          {t('temp_orders_title')}
        </Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, ml: 'auto' }}>
          <IconButton
            aria-label="zurueck"
            onClick={() => load({ page: Math.max((meta.page || 1) - 1, 1), q, status, ownerScope, createdPeriod })}
            disabled={(meta.page || 1) <= 1}
          >
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="body2" sx={{ minWidth: 80, textAlign: 'center' }}>
            {t('page_label')} {meta.page || 1}/{totalPages || '?'}
          </Typography>
          <IconButton
            aria-label="weiter"
            onClick={() => load({ page: (meta.page || 1) + 1, q, status, ownerScope, createdPeriod })}
            disabled={meta.total !== null && meta.total !== undefined
              ? (meta.page || 1) * (meta.pageSize || PAGE_SIZE) >= meta.total
              : false}
          >
            <ArrowForwardIcon />
          </IconButton>
          <IconButton
            aria-label="new-temp-order"
            color="primary"
            onClick={() => navigate('/temp-orders/new', {
              state: {
                returnTo: createReturnTo(location, {
                  listState: { page: meta.page || 1, q, status, ownerScope, createdPeriod },
                }),
              },
            })}
          >
            <AddIcon />
          </IconButton>
        </Box>
      </Box>

      <Card sx={{ mb: 2 }}>
        <CardContent sx={{ display: 'grid', gap: 0.5, minWidth: 0 }}>
          <Box sx={{ display: { xs: 'grid', md: 'flex' }, alignItems: 'center', gap: 1, minWidth: 0 }}>
            <TextField
              fullWidth
              size="small"
              sx={{ minWidth: 0 }}
              placeholder={t('temp_orders_search')}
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
              value={status}
              aria-label={t('temp_order_status')}
              onChange={(e, value) => {
                if (!value) return;
                setStatus(value);
                load({ page: 1, q, status: value, ownerScope, createdPeriod });
              }}
              sx={{ ml: { xs: 0, md: 1 }, justifySelf: 'start', maxWidth: '100%', flexWrap: 'wrap' }}
            >
              <ToggleButton value="all">{t('temp_orders_status_all')}</ToggleButton>
              <ToggleButton value="draft">{t('temp_orders_status_draft')}</ToggleButton>
              <ToggleButton value="rework">{t('temp_orders_status_rework')}</ToggleButton>
              <ToggleButton value="sent">{t('temp_orders_status_sent')}</ToggleButton>
            </ToggleButtonGroup>

            {canViewAll && (
              <FormControlLabel
                control={(
                  <Switch
                    checked={ownerScope === 'mine'}
                    onChange={(event) => {
                      const nextOwnerScope = event.target.checked ? 'mine' : 'all';
                      setOwnerScope(nextOwnerScope);
                      load({ page: 1, q, status, ownerScope: nextOwnerScope, createdPeriod });
                    }}
                    size="small"
                  />
                )}
                label={t('temp_orders_scope_mine')}
                sx={{ ml: { xs: 0, md: 1 }, mr: 0, whiteSpace: 'nowrap' }}
              />
            )}
          </Box>

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            <Typography variant="caption" color="text.secondary">{t('temp_orders_period_label')}</Typography>
            <RadioGroup className="filter-radio-group"
              row
              value={createdPeriod}
              aria-label={t('temp_orders_period_label')}
              onChange={(event) => {
                const value = event.target.value;
                if (!['today', 'week', 'all'].includes(value)) return;
                setCreatedPeriod(value);
                load({ page: 1, q, status, ownerScope, createdPeriod: value });
              }}
            >
              <FormControlLabel value="today" control={<Radio size="small" />} label={t('temp_orders_period_today')} sx={{ mr: 1 }} />
              <FormControlLabel value="week" control={<Radio size="small" />} label={t('temp_orders_period_week')} sx={{ mr: 1 }} />
              <FormControlLabel value="all" control={<Radio size="small" />} label={t('temp_orders_period_all')} sx={{ mr: 0 }} />
            </RadioGroup>
          </Box>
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
          <Typography sx={{ opacity: 0.7 }}>{t('temp_orders_empty')}</Typography>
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
                onClick={() => navigate(`/temp-orders/${encodeURIComponent(row.id)}`, {
                  state: {
                    fromTempOrders: { page: meta.page || 1, q, status, ownerScope, createdPeriod },
                    returnTo: createReturnTo(location, {
                      listState: { page: meta.page || 1, q, status, ownerScope, createdPeriod },
                    }),
                  },
                })}
              >
                <CardContent sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', p: 1.5, minWidth: 0 }}>
                  <Box sx={{ flex: 1, minWidth: 0, pr: 2 }}>
                    <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1, minWidth: 0 }}>
                      <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                        {row.createdBy || '-'}
                      </Typography>
                      <Typography variant="subtitle1" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                        {row.clientName || row.id}
                      </Typography>
                      {row.orderIndex && (
                        <Typography variant="subtitle1" sx={{ whiteSpace: 'nowrap' }}>
                          AB:{' '}
                          <Box
                            component="button"
                            type="button"
                            onClick={(event) => openOrderPdf(event, row)}
                            disabled={orderPdfLoadingId === String(row.id || '')}
                            aria-label={t('open_order_pdf')}
                            sx={{
                              p: 0,
                              border: 0,
                              bgcolor: 'transparent',
                              color: 'primary.main',
                              textDecoration: 'underline',
                              cursor: orderPdfLoadingId === String(row.id || '') ? 'wait' : 'pointer',
                              font: 'inherit',
                              fontWeight: 700,
                            }}
                          >
                            {row.orderIndex}
                          </Box>
                        </Typography>
                      )}
                    </Box>
                    {orderPdfErrors[String(row.id || '')] && (
                      <Typography variant="caption" sx={{ color: 'error.main' }}>
                        {orderPdfErrors[String(row.id || '')]}
                      </Typography>
                    )}
                    {!row.orderIndex && (
                      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1 }}>
                        <Typography
                          variant="caption"
                          sx={{ color: getTempOrderStatusColor(row.orderStatus, row.completed), fontWeight: 600 }}
                        >
                          {getTempOrderStatusLabel(t, row.orderStatus, row.completed)}
                        </Typography>
                        {row.procurementStatus === 'purchase' && (
                          <Typography variant="caption" sx={{ color: 'success.main', fontWeight: 700 }}>
                            {t('procurement_status_purchase')}
                          </Typography>
                        )}
                      </Box>
                    )}
                    {(Array.isArray(row.positions) && row.positions.length > 0
                      ? row.positions
                      : [{ article: row.article, amountInKg: row.amountInKg, price: row.price }]
                    ).map((pos, idx) => (
                      <Box key={`${row.id}-${idx}`} sx={{ mt: 0.75, minWidth: 0 }}>
                        <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                          {`${idx + 1}. ${formatNumber(pos?.amountInKg)} kg · ${pos?.article || '-'} · VK: ${formatPrice(pos?.price)}`}
                        </Typography>
                        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                          {t('delivery_date')}: {formatDateOnly(pos?.deliveryDate) || '-'}
                        </Typography>
                        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                          {t('valuta_date')}: {formatDateOnly(pos?.valutaDate || pos?.deliveryDate) || '-'}
                        </Typography>
                      </Box>
                    ))}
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
