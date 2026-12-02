import React from 'react';
import { DisclosureBackButton } from '../components/DisclosureBack.jsx';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { apiRequest } from '../api/client.js';
import { useI18n } from '../utils/i18n.jsx';
import { navigateToReturn } from '../utils/navigation.js';
import { getSelectedCustomer } from '../utils/customerSelection.js';
import CustomerRequiredDialog from '../components/CustomerRequiredDialog.jsx';
import { PositionDetailHeader, PositionDetailRow } from '../components/PositionDetail.jsx';

function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

function getAvailableAmount(product) {
  const backendAvailable = Number(product?.availableAmount);
  if (Number.isFinite(backendAvailable)) return Math.max(backendAvailable, 0);
  return Math.max(Number(product?.amount || 0) - Number(product?.reserved || 0), 0);
}

export default function OrderCreate({ redesigned = false }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();

  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [success, setSuccess] = React.useState('');

  const [productQuery, setProductQuery] = React.useState('');
  const [productOptions, setProductOptions] = React.useState([]);
  const [selectedProduct, setSelectedProduct] = React.useState(null);

  const [validationOpen, setValidationOpen] = React.useState(false);
  const [validationMessages, setValidationMessages] = React.useState([]);
  const [customerRequiredOpen, setCustomerRequiredOpen] = React.useState(false);

  const [form, setForm] = React.useState({
    beNumber: '',
    warehouseId: '',
    amount: '',
    reservationEndDate: tomorrow(),
    comment: '',
  });

  React.useEffect(() => {
    const source = location.state?.source;
    if (!source) return;
    setSelectedProduct(source);
    setProductQuery(String(source.article || ''));
    setForm((prev) => ({
      ...prev,
      beNumber: String(source.beNumber || '').trim(),
      warehouseId: String(source.storageId || (redesigned ? '' : source.warehouse) || '').trim(),
    }));
  }, [location.state, redesigned]);

  const availableAmount = React.useMemo(() => {
    if (!selectedProduct) return null;
    return getAvailableAmount(selectedProduct);
  }, [selectedProduct]);

  React.useEffect(() => {
    if (redesigned) return;
    const h = setTimeout(async () => {
      const q = productQuery.trim();
      if (!q) {
        setProductOptions([]);
        return;
      }
      try {
        setLoading(true);
        const res = await apiRequest(`/products?page=1&pageSize=20&q=${encodeURIComponent(q)}&sort=article&dir=ASC`);
        setProductOptions(res?.data || []);
      } catch {
        setProductOptions([]);
      } finally {
        setLoading(false);
      }
    }, 300);
    return () => clearTimeout(h);
  }, [productQuery, redesigned]);

  const onChooseProduct = (product) => {
    setSelectedProduct(product);
    if (!product) return;
    setForm((prev) => ({
      ...prev,
      beNumber: String(product.beNumber || '').trim(),
      warehouseId: String(product.storageId || '').trim(),
    }));
  };

  const submit = async () => {
    if (!getSelectedCustomer()?.id) {
      setCustomerRequiredOpen(true);
      return;
    }

    const messages = [];
    const amount = Number(form.amount);
    if (!String(form.beNumber || '').trim() || !String(form.warehouseId || '').trim()) {
      messages.push(t('validation_product_required'));
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      messages.push(t('validation_reservation_positive'));
    }
    if (!form.reservationEndDate) {
      messages.push(t('validation_reservation_date_required'));
    }
    if (availableAmount !== null && Number.isFinite(amount) && amount > availableAmount) {
      messages.push(t('product_reserve_too_much'));
    }

    if (messages.length) {
      setValidationMessages(messages);
      setValidationOpen(true);
      return;
    }

    try {
      setSaving(true);
      setError('');
      setSuccess('');
      await apiRequest('/products/reserve', {
        method: 'POST',
        body: JSON.stringify({
          beNumber: form.beNumber,
          warehouseId: form.warehouseId,
          amount: Number(form.amount),
          reservationEndDate: form.reservationEndDate,
          comment: form.comment || '',
          sourceMandantId: location.state?.vlMandantId || selectedProduct?.sourceMandantId || null,
        }),
      });
      setSuccess(t('product_reserve_confirmed'));
      navigate('/orders', {
        state: {
          sourceMandantId: location.state?.vlMandantId || selectedProduct?.sourceMandantId || null,
        },
      });
    } catch (e) {
      setError(e?.message || t('loading_error'));
    } finally {
      setSaving(false);
    }
  };

  const chooseCustomer = React.useCallback(() => {
    setCustomerRequiredOpen(false);
    navigate('/customers', {
      replace: true,
      state: {
        afterSelect: {
          to: location.pathname,
          state: location.state || null,
        },
      },
    });
  }, [location.pathname, location.state, navigate]);

  const handleBack = React.useCallback(() => {
    if (location.state?.returnTo?.pathname) {
      navigateToReturn(navigate, location.state.returnTo, '/orders');
      return;
    }
    if (redesigned || location.state?.fromVl) {
      navigate(redesigned ? '/vl-new' : '/vl', {
        replace: true,
        state: location.state?.vlReturnState
          ? { vlReturnState: location.state.vlReturnState }
          : null,
      });
      return;
    }
    navigate('/orders', { replace: true });
  }, [location.state, navigate, redesigned]);

  if (redesigned && !location.state?.source) return <Navigate to="/vl-new" replace />;

  return (
    <Box sx={{ maxWidth: 900, width: '100%', minWidth: 0, mx: 'auto', overflowX: 'hidden' }}>
      {redesigned ? <PositionDetailHeader title={t('reservation_create_title')} onBack={handleBack} backDisabled={saving} sx={{ mb: 1.5 }} /> : <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, minWidth: 0 }}>
        <DisclosureBackButton aria-label="back" onClick={handleBack}>
          <ArrowBackIcon />
        </DisclosureBackButton>
        <Typography variant="h5" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{t('reservation_create_title')}</Typography>
      </Box>}

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {success && <Alert severity="success" sx={{ mb: 2 }}>{success}</Alert>}

      {redesigned && selectedProduct && <Card sx={{ mb: 1.5 }}>
        <CardContent>
          <Typography variant="h6" sx={{ overflowWrap: 'anywhere' }}>{selectedProduct.article || form.beNumber}</Typography>
          <PositionDetailRow label={t('product_be_number')} value={form.beNumber} />
          <PositionDetailRow label={t('product_warehouse')} value={selectedProduct.warehouse} />
        </CardContent>
      </Card>}

      <Card sx={{ width: '100%', minWidth: 0 }}>
        <CardContent sx={{ display: redesigned ? 'grid' : 'flex', flexDirection: 'column', gap: redesigned ? 1 : 2, minWidth: 0 }}>
          {!redesigned && <>
            <Autocomplete
              options={productOptions}
              value={selectedProduct}
              loading={loading}
              getOptionLabel={(opt) => String(opt?.article || '')}
              onChange={(e, value) => onChooseProduct(value)}
              inputValue={productQuery}
              onInputChange={(e, value) => setProductQuery(value)}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label={t('product_select')}
                  fullWidth
                />
              )}
            />
            <TextField label={t('product_be_number')} value={form.beNumber} fullWidth disabled />
            <TextField label={t('product_storage_id')} value={form.warehouseId} fullWidth disabled />
          </>}

          <TextField
            type="number"
            label={t('product_reserve_amount')}
            value={form.amount}
            onChange={(e) => setForm((p) => ({ ...p, amount: e.target.value }))}
            fullWidth
            required={redesigned}
            size={redesigned ? 'small' : 'medium'}
            helperText={availableAmount !== null ? `${t('product_available_now')}: ${availableAmount} ${selectedProduct?.unit || ''}` : ''}
          />
          <TextField
            type="date"
            label={t('product_reserve_until')}
            value={form.reservationEndDate}
            onChange={(e) => setForm((p) => ({ ...p, reservationEndDate: e.target.value }))}
            InputLabelProps={{ shrink: true }}
            fullWidth
            required={redesigned}
            size={redesigned ? 'small' : 'medium'}
          />
          <TextField
            multiline
            minRows={2}
            label={t('product_reserve_comment')}
            value={form.comment}
            onChange={(e) => setForm((p) => ({ ...p, comment: e.target.value }))}
            fullWidth
            size={redesigned ? 'small' : 'medium'}
          />

          <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button variant="contained" onClick={submit} disabled={saving}>
              {t('product_reserve_submit')}
            </Button>
          </Box>
        </CardContent>
      </Card>

      <Dialog open={validationOpen} onClose={() => setValidationOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{t('validation_dialog_title')}</DialogTitle>
        <DialogContent>
          <Box component="ul" sx={{ my: 0, pl: 3 }}>
            {validationMessages.map((msg, idx) => (
              <li key={`${msg}-${idx}`}>
                <Typography variant="body2">{msg}</Typography>
              </li>
            ))}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setValidationOpen(false)}>{t('back_label')}</Button>
        </DialogActions>
      </Dialog>

      <CustomerRequiredDialog
        open={customerRequiredOpen}
        onClose={() => setCustomerRequiredOpen(false)}
        onChoose={chooseCustomer}
      />
    </Box>
  );
}
