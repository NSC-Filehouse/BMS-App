import React from 'react';
import { DisclosureBackButton } from '../components/DisclosureBack.jsx';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  IconButton,
  TextField,
  Typography,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutline';
import EditIcon from '@mui/icons-material/Edit';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiRequest } from '../api/client.js';
import { useI18n } from '../utils/i18n.jsx';
import { createReturnTo, navigateToReturn } from '../utils/navigation.js';
import { getMandant } from '../utils/mandant.js';
import { findForeignMandantName } from '../utils/mandantPrefix.js';
import {
  getOrderCartItems,
  getSourceKey,
  getOrderCartSplitRemainder,
  addOrderCartRemainder,
  removeOrderCartItem,
  updateOrderCartQuantity,
  updateOrderCartDeliveryDate,
  updateOrderCartSalePrice,
  updateOrderCartArticle,
  updateOrderCartItem,
} from '../utils/orderCart.js';
import { getSelectedCustomer } from '../utils/customerSelection.js';
import { useFeatureAccess } from '../components/FeatureAccess.jsx';
import OfferArticlePicker from '../components/OfferArticlePicker.jsx';
import CustomerRequiredDialog from '../components/CustomerRequiredDialog.jsx';
import WpzCommentField from '../components/WpzCommentField.jsx';
import SaleMarginHint from '../components/SaleMarginHint.jsx';
import { isValidSalePrice } from '../utils/salePrice.js';
import DeliveryDateHint from '../components/DeliveryDateHint.jsx';
import { normalizeWpzFields } from '../utils/wpz.js';
import { getWeekendStatus } from '../utils/deliveryDate.js';
import { refreshOrderCartAvailability } from '../utils/orderCartAvailability.js';

function formatPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;
}

function formatQuantity(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString('de-DE', { maximumFractionDigits: 2 });
}

function formatDateOnly(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString('de-DE');
}

function getCartLineId(item) {
  return String(item?.lineId || item?.id || '');
}

export default function OrderCart() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();
  const { features } = useFeatureAccess();
  const [articleLineId, setArticleLineId] = React.useState(null);
  const [items, setItems] = React.useState(() => getOrderCartItems());
  const [error, setError] = React.useState('');
  const [fieldErrors, setFieldErrors] = React.useState({});
  const [customerRequiredOpen, setCustomerRequiredOpen] = React.useState(false);
  const [pendingDocument, setPendingDocument] = React.useState(null);
  const [mandants, setMandants] = React.useState([]);
  const [editingArticleId, setEditingArticleId] = React.useState('');
  const [editingArticleValue, setEditingArticleValue] = React.useState('');
  const activeMandant = getMandant();
  const [refreshingAvailability, setRefreshingAvailability] = React.useState(false);
  const availabilityRequestRef = React.useRef(null);

  const refreshAvailability = React.useCallback(() => {
    if (availabilityRequestRef.current) return availabilityRequestRef.current;
    setRefreshingAvailability(true);
    const promise = refreshOrderCartAvailability(apiRequest)
      .then((current) => { setItems(current); return current; })
      .catch((e) => { setError(t('cart_availability_refresh_failed')); throw e; })
      .finally(() => { availabilityRequestRef.current = null; setRefreshingAvailability(false); });
    availabilityRequestRef.current = promise;
    return promise;
  }, [t]);

  React.useEffect(() => {
    void refreshAvailability().catch(() => {});
  }, [refreshAvailability]);

  const handleBack = () => {
    let returnTo = location.state?.returnTo;
    let cameFromVl = Boolean(location.state?.fromVl);
    while (returnTo?.pathname === location.pathname) {
      cameFromVl = cameFromVl || Boolean(returnTo.state?.fromVl);
      returnTo = returnTo.state?.returnTo;
    }
    if (returnTo?.pathname && returnTo.pathname !== '/') {
      navigateToReturn(navigate, returnTo, '/products');
      return;
    }
    navigate(cameFromVl ? '/vl' : '/products', { replace: true });
  };

  const handleContinueShopping = () => {
    if (location.state?.shoppingReturnTo?.pathname) {
      navigateToReturn(navigate, location.state.shoppingReturnTo, '/customers');
      return;
    }
    const returnTo = location.state?.returnTo;
    if (/^\/vl(?:-new)?\/positions\//.test(returnTo?.pathname || '')) {
      navigateToReturn(navigate, returnTo.state?.returnTo, '/vl');
      return;
    }
    if (location.state?.fromVl || ['/vl', '/vl-new'].includes(returnTo?.pathname)) {
      handleBack();
      return;
    }
    navigate('/vl', { replace: true });
  };

  React.useEffect(() => {
    let alive = true;
    apiRequest('/mandants')
      .then((response) => {
        if (alive) setMandants(Array.isArray(response?.data) ? response.data : []);
      })
      .catch(() => {
        if (alive) setMandants([]);
      });
    return () => { alive = false; };
  }, []);

  const chooseCustomer = React.useCallback(() => {
    setCustomerRequiredOpen(false);
    if (pendingDocument) {
      navigate('/customers', {
        replace: true,
        state: {
          afterSelect: pendingDocument,
        },
      });
      return;
    }
    navigate('/customers', {
      replace: true,
      state: {
        afterSelect: {
          to: '/order-cart',
          state: location.state || null,
        },
      },
    });
  }, [location.state, navigate, pendingDocument]);

  const onQtyChange = (id, value) => {
    setItems(updateOrderCartQuantity(id, value));
  };

  const onSalePriceChange = (id, value) => {
    setItems(updateOrderCartSalePrice(id, value));
  };

  const onDeliveryDateChange = (id, value) => {
    setItems(updateOrderCartDeliveryDate(id, value));
  };

  const beginArticleEdit = React.useCallback((row, event) => {
    event?.stopPropagation();
    setEditingArticleId(getCartLineId(row));
    setEditingArticleValue(String(row?.article || '').trim());
  }, []);

  const cancelArticleEdit = React.useCallback((event) => {
    event?.stopPropagation();
    setEditingArticleId('');
    setEditingArticleValue('');
  }, []);

  const saveArticleEdit = React.useCallback((row, event) => {
    event?.stopPropagation();
    const nextArticle = String(editingArticleValue || '').trim();
    if (!nextArticle) {
      setError(t('validation_article_name_required'));
      return;
    }
    setItems(updateOrderCartArticle(getCartLineId(row), nextArticle));
    setError('');
    setEditingArticleId('');
    setEditingArticleValue('');
  }, [editingArticleValue, t]);

  const startDocument = async (offer) => {
    let currentItems;
    try { currentItems = await refreshAvailability(); } catch { return; }
    const { messages, nextFieldErrors, sourceMessages } = validate(currentItems);
    if (messages.length) {
      setFieldErrors(nextFieldErrors);
      setError(sourceMessages.length ? sourceMessages.join(' ') : t('validation_fill_required_fields'));
      return;
    }
    setFieldErrors({});
    setError('');
    const sourceItems = currentItems.map((x) => {
      const wpz = normalizeWpzFields(x);
      return {
        productId: x.productId || x.id,
        clientKey: x.lineId,
        foreignStock: x.foreignStock,
        sourceBeNumber: x.foreignStock ? null : x.beNumber,
        optionSupplier: x.optionSupplier,
        articleIndex: x.articleIndex || null,
        article: x.article,
        beNumber: x.foreignStock ? '' : x.beNumber,
        warehouseId: x.foreignStock ? '' : x.warehouseId,
        amountInKg: Number(x.quantityKg),
        salePrice: Number(x.salePrice),
        costPrice: Number(x.acquisitionPrice),
        deliveryDate: x.deliveryDate || null,
        deliveryDateAuto: x.deliveryDateAuto === true,
        reservationInKg: x.reservationInKg === null || x.reservationInKg === undefined ? null : Number(x.reservationInKg),
        reservationDate: x.reservationDate || null,
        originalPackagingType: x.originalPackagingType || '',
        originalPackagingTypeId: x.originalPackagingTypeId ?? null,
        wpzId: x.wpzId ?? null,
        wpzOriginal: x.wpzId ? wpz.wpzOriginal : null,
        wpzComment: wpz.wpzComment,
      };
    });
    const to = offer ? '/temp-offers/new' : '/temp-orders/new';
    const state = { sourceItems, returnTo: createReturnTo(location) };
    if (!getSelectedCustomer()?.id) {
      setPendingDocument({ to, state });
      setCustomerRequiredOpen(true);
      return;
    }
    navigate(to, { state });
  };

  const validate = (currentItems = items) => {
    const messages = [];
    const sourceMessages = [];
    const nextFieldErrors = {};
    const pushFieldError = (rowId, field, reason = true) => {
      const key = String(rowId || '');
      if (!nextFieldErrors[key]) nextFieldErrors[key] = {};
      nextFieldErrors[key][field] = reason;
    };
    for (const x of currentItems) {
      if (!String(x.beNumber || '').trim() || !String(x.warehouseId || '').trim()) {
        const message = `${x.article || '-'}: ${t('validation_position_source_required')}`;
        messages.push(message);
        sourceMessages.push(message);
      }
      const foreignMandant = findForeignMandantName(x.beNumber, mandants, activeMandant);
      if (x.foreignStock && features.foreignStockPurchase) {
        const message = !x.optionSupplier
          ? t('foreign_stock_supplier_missing', { name: x.sourceMandantName })
          : !x.articleIndex ? t('foreign_stock_article_choose') : '';
        if (message) {
          messages.push(message);
          sourceMessages.push(message);
        }
      } else if (foreignMandant || x.foreignStock) {
        const message = t('article_from_mandant_readonly', { name: foreignMandant || x.sourceMandantName });
        messages.push(message);
        sourceMessages.push(message);
      }
      const qty = Number(x.quantityKg);
      if (x.foreignStock && !Number.isSafeInteger(qty)) {
        messages.push(t('offer_order_whole_kg'));
        sourceMessages.push(t('offer_order_whole_kg'));
        pushFieldError(getCartLineId(x), 'quantityKg');
      }
      if (!Number.isFinite(qty) || qty <= 0) {
        messages.push(t('validation_cart_quantity_positive'));
        pushFieldError(getCartLineId(x), 'quantityKg', 'positive');
        continue;
      }
      const hasAvailable = x.availableAmount !== null && x.availableAmount !== undefined && x.availableAmount !== '';
      const available = hasAvailable ? Number(x.availableAmount) : Number.NaN;
      if (Number.isFinite(available) && qty > available) {
        messages.push(t('validation_cart_quantity_not_above_available'));
        pushFieldError(getCartLineId(x), 'quantityKg', 'above_available');
      }
      if (!isValidSalePrice(x.salePrice)) {
        messages.push(t('validation_sale_price_nonnegative'));
        pushFieldError(getCartLineId(x), 'salePrice');
      }
      if (!String(x.deliveryDate || '').trim()) {
        messages.push(t('validation_delivery_date_required'));
        pushFieldError(getCartLineId(x), 'deliveryDate');
      }
      const wpz = normalizeWpzFields(x);
      if (!String(wpz.wpzComment || '').trim()) {
        messages.push(t('validation_wpz_individual_required'));
        pushFieldError(getCartLineId(x), 'wpzComment');
      }
    }

    const totalsBySource = new Map();
    for (const x of currentItems) {
      const sourceKey = getSourceKey(x);
      const current = totalsBySource.get(sourceKey) || { items: [], total: 0, available: null };
      const quantity = Number(x.quantityKg);
      const hasAvailable = x.availableAmount !== null && x.availableAmount !== undefined && x.availableAmount !== '';
      const available = hasAvailable ? Number(x.availableAmount) : Number.NaN;
      current.items.push(x);
      if (Number.isFinite(quantity)) current.total += quantity;
      if (Number.isFinite(available)) {
        current.available = current.available === null ? available : Math.min(current.available, available);
      }
      totalsBySource.set(sourceKey, current);
    }
    for (const group of totalsBySource.values()) {
      if (group.available !== null && group.total > group.available) {
        messages.push(t('validation_cart_quantity_not_above_available'));
        group.items.forEach((item) => {
          if (nextFieldErrors[getCartLineId(item)]?.quantityKg !== 'positive') {
            pushFieldError(getCartLineId(item), 'quantityKg', 'above_available');
          }
        });
      }
    }
    return { messages, nextFieldErrors, sourceMessages };
  };

  return (
    <Box sx={{ maxWidth: 900, width: '100%', minWidth: 0, mx: 'auto', overflowX: 'hidden' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, minWidth: 0 }}>
        <DisclosureBackButton
          aria-label={t('back_label')}
          onClick={handleBack}
        >
          <ArrowBackIcon />
        </DisclosureBackButton>
        <Typography variant="h5" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{t('cart_title')}</Typography>
      </Box>

      {items.length === 0 && <Typography sx={{ opacity: 0.7 }}>{t('cart_empty')}</Typography>}

      {items.length > 0 && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
          {items.map((row) => {
            const foreignMandant = findForeignMandantName(row.beNumber, mandants, activeMandant);
            const lineId = getCartLineId(row);
            const isEditingArticle = String(editingArticleId) === lineId;
            const splitRemainder = row.splitPending ? getOrderCartSplitRemainder(items, lineId) : null;
            return (
            <Card key={lineId} sx={{ width: '100%', minWidth: 0 }}>
              <CardContent sx={{ display: 'grid', gap: 1, minWidth: 0 }}>
                <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1, minWidth: 0 }}>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    {isEditingArticle ? (
                      <Box
                        sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <TextField
                          autoFocus
                          size="small"
                          value={editingArticleValue}
                          onChange={(event) => setEditingArticleValue(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              saveArticleEdit(row, event);
                            }
                            if (event.key === 'Escape') cancelArticleEdit(event);
                          }}
                          onBlur={(event) => saveArticleEdit(row, event)}
                          inputProps={{ 'aria-label': t('article_name_edit') }}
                          sx={{
                            flex: 1,
                            minWidth: 0,
                          }}
                        />
                        <IconButton
                          size="small"
                          color="primary"
                          aria-label={t('article_name_save')}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={(event) => saveArticleEdit(row, event)}
                        >
                          <CheckIcon fontSize="small" />
                        </IconButton>
                        <IconButton
                          size="small"
                          aria-label={t('article_name_cancel')}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={cancelArticleEdit}
                        >
                          <CloseIcon fontSize="small" />
                        </IconButton>
                      </Box>
                    ) : (
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, minWidth: 0 }}>
                        <Typography variant="subtitle1" sx={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                          {row.article || row.beNumber}
                        </Typography>
                        <IconButton
                          size="small"
                          color="primary"
                          aria-label={t('article_name_edit')}
                          title={t('article_name_edit')}
                          disabled={Boolean(foreignMandant)}
                          onClick={(event) => beginArticleEdit(row, event)}
                        >
                          <EditIcon fontSize="small" />
                        </IconButton>
                      </Box>
                    )}
                    {row.foreignStock && features.foreignStockPurchase && (
                      <Box>
                        <Typography variant="caption" display="block" color="primary.main">
                          {t('foreign_stock_supplier', { name: row.sourceMandantName })}
                        </Typography>
                        {row.optionSupplier && <Button size="small" onClick={() => setArticleLineId(lineId)}>
                          {t(row.articleIndex ? 'foreign_stock_article_change' : 'foreign_stock_article_choose')}
                        </Button>}
                      </Box>
                    )}
                    {foreignMandant && !row.foreignStock && (
                      <Typography variant="caption" sx={{ display: 'block', color: '#C56A00', overflowWrap: 'anywhere' }}>
                        {t('article_from_mandant_readonly', { name: foreignMandant })}
                      </Typography>
                    )}
                  </Box>
                  <IconButton
                    aria-label={t('cart_remove')}
                    color="error"
                    onClick={() => setItems(removeOrderCartItem(lineId))}
                  >
                    <DeleteOutlineIcon />
                  </IconButton>
                </Box>
                <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.7, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                  {t('product_be_number')}: {row.beNumber || '-'} | {t('product_warehouse')}: {row.warehouse || row.warehouseId || '-'}
                </Typography>
                <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.7, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                  {t('product_available_now')}: {row.availableAmount ?? '-'} {row.unit || 'kg'} | {t('product_price')}: {formatPrice(row.acquisitionPrice)}
                </Typography>
                {Number(row.reservationInKg) > 0 && (
                  <Typography variant="caption" sx={{ minWidth: 0, color: 'primary.main', overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {t('order_reserve_amount')}: {row.reservationInKg} {row.unit || 'kg'} | {t('order_reserved_until')}: {formatDateOnly(row.reservationDate)}
                  </Typography>
                )}
            {(() => {
              const rowErr = fieldErrors[lineId] || {};
              return (
                <>
                <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, minWidth: 0 }}>
                  <TextField
                    type="number"
                    label={t('cart_quantity')}
                    value={row.quantityKg}
                    onChange={(e) => onQtyChange(lineId, e.target.value)}
                    inputProps={{ min: 1, max: Number.isFinite(Number(row.availableAmount)) ? Number(row.availableAmount) : undefined, step: 'any' }}
                    size="small"
                    required
                    error={Boolean(rowErr.quantityKg)}
                    helperText={rowErr.quantityKg === 'above_available'
                      ? t('validation_cart_quantity_available', { amount: formatQuantity(row.availableAmount), unit: row.unit || 'kg' })
                      : rowErr.quantityKg ? t('validation_cart_quantity_positive') : ''}
                    sx={{
                      flex: splitRemainder !== null && !foreignMandant && !Number(row.reservationInKg) ? '0 0 50%' : 1,
                      minWidth: 0,
                    }}
                  />
                  {splitRemainder !== null && !foreignMandant && !Number(row.reservationInKg) && (
                    <Box sx={{ display: 'flex', alignItems: 'center', flex: 1, minWidth: 0, gap: 0.25 }}>
                      <Typography
                        variant="body2"
                        sx={{ minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >
                        {t('position_remainder', { amount: formatQuantity(splitRemainder) })}
                      </Typography>
                      <IconButton
                        size="small"
                        color="primary"
                        aria-label={t('position_add_remainder')}
                        title={t('position_add_remainder')}
                        onClick={() => setItems(addOrderCartRemainder(lineId))}
                      >
                        <AddCircleOutlineIcon />
                      </IconButton>
                    </Box>
                  )}
                </Box>
                <TextField
                  type="number"
                  label={t('order_sale_price')}
                  value={row.salePrice ?? ''}
                  onChange={(e) => onSalePriceChange(lineId, e.target.value)}
                  inputProps={{ min: 0, step: 'any' }}
                  size="small"
                  required
                  error={Boolean(rowErr.salePrice)}
                  helperText={rowErr.salePrice ? t('validation_sale_price_nonnegative') : ''}
                />
                <SaleMarginHint amountInKg={row.quantityKg} salePrice={row.salePrice} costPrice={row.acquisitionPrice} />
                <Box sx={{ display: 'grid', gap: 0.25, minWidth: 0 }}>
                  <TextField
                    type="date"
                    label={t('delivery_date')}
                    value={row.deliveryDate || ''}
                    onChange={(e) => onDeliveryDateChange(lineId, e.target.value)}
                    InputLabelProps={{ shrink: true }}
                    size="small"
                    required
                    error={Boolean(rowErr.deliveryDate)}
                    helperText={rowErr.deliveryDate ? t('validation_delivery_date_required') : ''}
                  />
                  <DeliveryDateHint status={getWeekendStatus(row.deliveryDate)} t={t} />
                </Box>
                <WpzCommentField
                  wpzId={row.wpzId}
                  wpzOriginal={row.wpzOriginal}
                  wpzComment={row.wpzComment}
                  onChange={(patch) => setItems(updateOrderCartItem(lineId, patch))}
                  error={Boolean(rowErr.wpzComment)}
                  helperText={t('validation_wpz_individual_required')}
                />
                </>
              );
            })()}
              </CardContent>
            </Card>
            );
          })}

          {error && <Alert severity="error" sx={{ mb: 0.5 }}>{error}</Alert>}
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, flexWrap: 'wrap' }}>
            <Button variant="outlined" onClick={handleContinueShopping}>
              {t('cart_continue_shopping')}
            </Button>
            {features.foreignStockPurchase && items.some(item => item.foreignStock) && (
              <Button variant="outlined" disabled={refreshingAvailability} onClick={() => startDocument(true)}>
                {t('foreign_stock_create_offer')}
              </Button>
            )}
            <Button variant="contained" disabled={refreshingAvailability} onClick={() => startDocument(false)}>

              {t('cart_create_order')}
            </Button>
          </Box>
        </Box>
      )}

      {articleLineId && <OfferArticlePicker open single onClose={() => setArticleLineId(null)} onAdd={([article]) => {
        if (article) setItems(updateOrderCartItem(articleLineId, { articleIndex: article.articleIndex, localArticleSelected: true }));
        setArticleLineId(null);
      }} />}
      <CustomerRequiredDialog
        open={customerRequiredOpen}
        onClose={() => setCustomerRequiredOpen(false)}
        onChoose={chooseCustomer}
      />
    </Box>
  );
}
