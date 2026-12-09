import React from 'react';
import { useFeatureAccess } from '../components/FeatureAccess.jsx';
import { BackAwareAccordion as Accordion } from '../components/DisclosureBack.jsx';
import {
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  IconButton,
  InputAdornment,
  TextField,
  Typography,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ShoppingCartIcon from '@mui/icons-material/ShoppingCart';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiRequest } from '../api/client.js';
import { SEARCH_MIN } from '../config.js';
import { useI18n } from '../utils/i18n.jsx';
import { createReturnTo } from '../utils/navigation.js';
import { addProductsToOrderCart } from '../utils/orderCartProducts.js';
import { getSelectedCustomer } from '../utils/customerSelection.js';
import CustomerRequiredDialog from '../components/CustomerRequiredDialog.jsx';
import ExpandCollapseIndicator from '../components/ExpandCollapseIndicator.jsx';

function formatPrice(value) {
  if (value === null || value === undefined || value === '') return '';
  const num = Number(value);
  if (Number.isFinite(num)) {
    return `${num.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;
  }
  return `${value} EUR`;
}

function getAvailableAmount(item) {
  const backendAvailable = Number(item?.availableAmount);
  if (Number.isFinite(backendAvailable)) return Math.max(backendAvailable, 0);
  return Math.max(Number(item?.amount || 0) - Number(item?.reserved || 0), 0);
}

function ProductCard({ item, onClick, onAddToCart, t }) {
  return (
    <Card
      sx={{
        borderRadius: 2,
        border: '1px solid rgba(0,0,0,0.08)',
        boxShadow: '0 4px 10px rgba(0,0,0,0.06)',
        cursor: 'pointer',
        width: '100%',
        minWidth: 0,
      }}
      onClick={onClick}
    >
      <CardContent sx={{ display: 'flex', gap: 1.5, p: 1.25, minWidth: 0 }}>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography variant="body2" sx={{ mb: 0.35, minWidth: 0, fontWeight: 700, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
            {item.article || '-'}
          </Typography>

          <Box sx={{ display: { xs: 'grid', md: 'flex' }, gridTemplateColumns: 'minmax(0, 1fr)', justifyContent: 'space-between', gap: { xs: 0.25, md: 2 }, minWidth: 0 }}>
            <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.7, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              {item.category || '-'}
            </Typography>
            <Typography variant="caption" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              {item.amount || ''} {item.unit || ''}
            </Typography>
          </Box>

          {Number(item?.reserved) > 0 && (
            <Box sx={{ display: { xs: 'grid', md: 'flex' }, gridTemplateColumns: 'minmax(0, 1fr)', justifyContent: 'space-between', gap: { xs: 0.25, md: 2 }, minWidth: 0 }}>
              <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.7, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                {t('product_reserved')}
              </Typography>
              <Typography variant="caption" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                {item.reserved}
              </Typography>
            </Box>
          )}

          <Box sx={{ display: { xs: 'grid', md: 'flex' }, gridTemplateColumns: 'minmax(0, 1fr)', justifyContent: 'space-between', gap: { xs: 0.25, md: 2 }, minWidth: 0 }}>
            <Box sx={{ width: { xs: '100%', md: '70%' }, minWidth: 0 }}>
              {item.about && (
                <>
                  <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', overflowWrap: 'anywhere' }}>
                    {t('product_vl_remark')}
                  </Typography>
                  <Typography variant="caption" sx={{ display: 'block', minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {item.about}
                  </Typography>
                </>
              )}
            </Box>
            <Typography
              variant="caption"
              sx={{ fontWeight: 700, whiteSpace: 'nowrap', textAlign: { xs: 'left', md: 'right' }, minWidth: { xs: 0, md: 92 }, overflowWrap: 'anywhere' }}
            >
              {formatPrice(item.acquisitionPrice)}
            </Typography>
          </Box>

          <Box sx={{ display: { xs: 'grid', md: 'flex' }, gridTemplateColumns: 'minmax(0, 1fr)', justifyContent: 'space-between', gap: { xs: 0.25, md: 2 }, minWidth: 0 }}>
            <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.7, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              {t('product_warehouse')}
            </Typography>
            <Typography variant="caption" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              {item.warehouse || ''}
            </Typography>
          </Box>

          <Box sx={{ display: { xs: 'grid', md: 'flex' }, gridTemplateColumns: 'minmax(0, 1fr)', justifyContent: 'space-between', gap: { xs: 0.25, md: 2 }, minWidth: 0 }}>
            <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.7, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              {t('product_description')}
            </Typography>
            <Typography variant="caption" sx={{ width: { xs: '100%', md: '60%' }, maxWidth: { xs: '100%', md: '60%' }, minWidth: 0, textAlign: { xs: 'left', md: 'right' }, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              {item.description || ''}
            </Typography>
          </Box>

          <Box sx={{ display: { xs: 'grid', md: 'flex' }, gridTemplateColumns: 'minmax(0, 1fr)', justifyContent: 'space-between', gap: { xs: 0.25, md: 2 }, minWidth: 0 }}>
            <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.7, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              {t('product_be_number')}
            </Typography>
            <Typography variant="caption" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              {item.beNumber || ''}
            </Typography>
          </Box>
        </Box>
        <Box
          sx={{
            width: 40,
            minWidth: 40,
            flex: '0 0 40px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            py: 0.25,
          }}
        >
          <IconButton
            size="small"
            aria-label={t('cart_add')}
            color="primary"
            onClick={(e) => {
              e.stopPropagation();
              onAddToCart(item);
            }}
          >
            <ShoppingCartIcon fontSize="small" />
          </IconButton>
          <ChevronRightIcon />
        </Box>
      </CardContent>
    </Card>
  );
}

function subKey(plastic, sub) {
  return `${plastic}||${sub}`;
}

export default function ProductsList() {
  const { features } = useFeatureAccess();
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();

  const [q, setQ] = React.useState(() => String(location.state?.listState?.q || ''));
  const [categories, setCategories] = React.useState([]);
  const [expandedPlastics, setExpandedPlastics] = React.useState({});
  const [expandedSubs, setExpandedSubs] = React.useState({});
  const [productsBySub, setProductsBySub] = React.useState({});
  const [searchResults, setSearchResults] = React.useState([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [addError, setAddError] = React.useState('');
  const [addSuccess, setAddSuccess] = React.useState('');
  const [customerRequiredOpen, setCustomerRequiredOpen] = React.useState(false);
  const [pendingCustomerAction, setPendingCustomerAction] = React.useState(null);

  const listRequest = React.useRef(null);
  const initialQuery = React.useRef(true);

  const addProductToCart = React.useCallback(async (product) => {
    if (getAvailableAmount(product) <= 0) {
      setAddError(t('validation_cart_quantity_positive'));
      return;
    }
    try {
      setAddError('');
      await addProductsToOrderCart([product]);
      setAddSuccess(t('cart_added'));
    } catch (e) {
      setAddError(e?.message || t('loading_error'));
    }
  }, [t]);

  const requestAddToCart = React.useCallback((product) => {
    if (!getSelectedCustomer()?.id) {
      setPendingCustomerAction({ type: 'cart', product });
      setCustomerRequiredOpen(true);
      return;
    }
    void addProductToCart(product);
  }, [addProductToCart]);

  const chooseCustomer = React.useCallback(() => {
    if (!pendingCustomerAction) return;
    setCustomerRequiredOpen(false);
    navigate('/customers', {
      replace: true,
      state: {
        afterSelect: {
          to: '/products',
          state: { pendingCustomerAction },
        },
      },
    });
  }, [navigate, pendingCustomerAction]);

  React.useEffect(() => {
    const pending = location.state?.pendingCustomerAction;
    if (!pending?.product || pending.type !== 'cart' || !getSelectedCustomer()?.id) return;

    const nextState = { ...(location.state || {}) };
    delete nextState.pendingCustomerAction;
    navigate(location.pathname, {
      replace: true,
      state: Object.keys(nextState).length ? nextState : null,
    });
    void addProductToCart(pending.product);
  }, [addProductToCart, location.pathname, location.state, navigate]);

  React.useEffect(() => {
    if (location.state?.listState?.q !== undefined) {
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.pathname, location.state, navigate]);

  React.useEffect(() => {
    const query = q.trim();
    const controller = new AbortController();
    listRequest.current = controller;
    const search = query.length >= SEARCH_MIN;
    const first = initialQuery.current;
    const load = async () => {
      initialQuery.current = false;
      if (query && !search && !first) {
        setLoading(false);
        return;
      }
      try {
        setLoading(true);
        setError('');
        const endpoint = search
          ? `/products?page=1&pageSize=300&q=${encodeURIComponent(query)}&sort=article&dir=ASC`
          : `/product-categories?q=${encodeURIComponent(query)}`;
        const res = await apiRequest(endpoint, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setCategories(search ? [] : res?.data || []);
        setSearchResults(search ? res?.data || [] : []);
        setExpandedPlastics({});
        setExpandedSubs({});
        setProductsBySub({});
      } catch (e) {
        if (controller.signal.aborted) return;
        setError(e?.message || t('loading_products_error'));
        if (!search) setCategories([]);
        setSearchResults([]);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    const timer = setTimeout(load, first ? 0 : 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [q, t]);

  const loadProductsForSub = React.useCallback(async (plastic, sub) => {
    const signal = listRequest.current?.signal;
    const key = subKey(plastic, sub);
    setProductsBySub((prev) => ({ ...prev, [key]: { ...(prev[key] || {}), loading: true, error: '' } }));
    try {
      const params = new URLSearchParams({
        page: '1',
        pageSize: '200',
        q,
        sort: 'article',
        dir: 'ASC',
        plastic,
      });
      if (sub) params.set('sub', sub);
      else params.set('subEmpty', '1');

      const res = await apiRequest(`/products?${params.toString()}`, { signal });
      if (signal?.aborted) return;
      setProductsBySub((prev) => ({
        ...prev,
        [key]: { loading: false, error: '', items: res?.data || [] },
      }));
    } catch (e) {
      if (signal?.aborted) return;
      setProductsBySub((prev) => ({
        ...prev,
        [key]: { loading: false, error: e?.message || t('loading_products_error'), items: [] },
      }));
    }
  }, [q, t]);

  return (
    <Box sx={{ maxWidth: 900, width: '100%', minWidth: 0, mx: 'auto', height: 'calc(100vh - 96px)', display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2, minWidth: 0 }}>
        <Typography variant="h5" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{t('products_title')}</Typography>
        {features.intercompanyPilot && <Button onClick={()=>navigate('/intercompany')}>Intercompany · TES</Button>}
      </Box>

      <Card sx={{ mb: 2 }}>
        <CardContent sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
          <TextField
            fullWidth
            size="small"
            placeholder={t('products_search')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon sx={{ opacity: 0.6 }} />
                </InputAdornment>
              ),
            }}
          />
        </CardContent>
      </Card>

      <Box sx={{ flex: 1, minWidth: 0, overflowY: 'auto' }}>
        {loading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', my: 4 }}>
            <CircularProgress />
          </Box>
        )}

        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {addError && <Alert severity="error" sx={{ mb: 2 }}>{addError}</Alert>}
        {addSuccess && <Alert severity="success" sx={{ mb: 2 }}>{addSuccess}</Alert>}

        {!loading && !error && q.trim().length === 0 && categories.length === 0 && (
          <Typography sx={{ opacity: 0.7 }}>{t('products_empty')}</Typography>
        )}

        {!loading && !error && q.trim().length >= SEARCH_MIN && searchResults.length === 0 && (
          <Typography sx={{ opacity: 0.7 }}>{t('products_empty')}</Typography>
        )}

        {!loading && !error && q.trim().length >= SEARCH_MIN && searchResults.length > 0 && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {searchResults.map((item) => (
              <ProductCard
                key={item.id}
                item={item}
                t={t}
                onAddToCart={requestAddToCart}
                onClick={() => navigate(`/products/${encodeURIComponent(item.id)}`, {
                  state: {
                    backgroundLocation: location,
                    fromProducts: { q },
                    returnTo: createReturnTo(location, { listState: { q } }),
                  },
                })}
              />
            ))}
          </Box>
        )}

        {!loading && !error && q.trim().length === 0 && categories.length > 0 && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {categories.map((cat) => {
              const plastic = String(cat?.plastic || '');
              const catExpanded = Boolean(expandedPlastics[plastic]);
              const subCategories = Array.isArray(cat?.subCategories) ? cat.subCategories : [];
              return (
                <Accordion
                  key={plastic || '__empty_plastic__'}
                  expanded={catExpanded}
                  onChange={(e, expanded) => setExpandedPlastics((prev) => ({ ...prev, [plastic]: expanded }))}
                >
                  <AccordionSummary
                    expandIcon={<ExpandCollapseIndicator accordion />}
                    sx={{ minHeight: 44, minWidth: 0, '& .MuiAccordionSummary-content': { my: 0.5, minWidth: 0 } }}
                  >
                    <Typography variant="subtitle1" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                      {plastic || t('product_group_empty')}
                    </Typography>
                    <Typography variant="body2" sx={{ ml: 1, opacity: 0.7 }}>
                      ({cat.total || 0})
                    </Typography>
                  </AccordionSummary>
                  <AccordionDetails sx={{ pt: 0.5, pb: 1, pl: 1, pr: 1 }}>
                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                      {subCategories.map((subEntry) => {
                        const sub = String(subEntry?.sub || '');
                        const key = subKey(plastic, sub);
                        const subExpanded = Boolean(expandedSubs[key]);
                        const bucket = productsBySub[key] || {};
                        return (
                          <Accordion
                            key={key || '__empty_sub__'}
                            expanded={subExpanded}
                            onChange={async (e, expanded) => {
                              setExpandedSubs((prev) => ({ ...prev, [key]: expanded }));
                              if (expanded && !bucket.items && !bucket.loading) {
                                await loadProductsForSub(plastic, sub);
                              }
                            }}
                          >
                            <AccordionSummary
                              expandIcon={<ExpandCollapseIndicator accordion />}
                              sx={{ minHeight: 40, minWidth: 0, '& .MuiAccordionSummary-content': { my: 0.5, minWidth: 0 } }}
                            >
                              <Typography variant="body2" sx={{ minWidth: 0, fontWeight: 600, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                                {sub || t('product_subgroup_empty')}
                              </Typography>
                              <Typography variant="caption" sx={{ ml: 1, opacity: 0.7 }}>
                                ({subEntry.total || 0})
                              </Typography>
                            </AccordionSummary>
                            <AccordionDetails sx={{ pt: 0.5, pb: 0.75, pl: 0.5, pr: 0.5 }}>
                              {bucket.loading && (
                                <Box sx={{ display: 'flex', justifyContent: 'center', my: 2 }}>
                                  <CircularProgress size={22} />
                                </Box>
                              )}
                              {bucket.error && <Alert severity="error" sx={{ mb: 1 }}>{bucket.error}</Alert>}
                              {!bucket.loading && !bucket.error && Array.isArray(bucket.items) && bucket.items.length === 0 && (
                                <Typography sx={{ opacity: 0.7 }}>{t('products_empty')}</Typography>
                              )}
                              {!bucket.loading && !bucket.error && Array.isArray(bucket.items) && bucket.items.length > 0 && (
                                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                  {bucket.items.map((item) => (
                                    <ProductCard
                                      key={item.id}
                                      item={item}
                                      t={t}
                                      onAddToCart={requestAddToCart}
                                      onClick={() => navigate(`/products/${encodeURIComponent(item.id)}`, {
                                        state: {
                                          backgroundLocation: location,
                                          fromProducts: { q },
                                          returnTo: createReturnTo(location, { listState: { q } }),
                                        },
                                      })}
                                    />
                                  ))}
                                </Box>
                              )}
                            </AccordionDetails>
                          </Accordion>
                        );
                      })}
                    </Box>
                  </AccordionDetails>
                </Accordion>
              );
            })}
          </Box>
        )}
      </Box>

      <CustomerRequiredDialog
        open={customerRequiredOpen}
        onClose={() => {
          setCustomerRequiredOpen(false);
          setPendingCustomerAction(null);
        }}
        onChoose={chooseCustomer}
      />
    </Box>
  );
}
