import React from 'react';
import ArticleText from '../components/ArticleText.jsx';
import { DisclosureBackButton } from '../components/DisclosureBack.jsx';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Divider,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  TextField,
  Typography,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import CloseIcon from '@mui/icons-material/Close';
import DownloadIcon from '@mui/icons-material/Download';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { apiRequest, apiRequestBlob } from '../api/client.js';
import { getBePdfErrorMessage, getOrderPdfErrorMessage } from '../utils/orderPdf.js';
import { useI18n } from '../utils/i18n.jsx';
import { isFcaIncoterm } from '../utils/incoterm.js';
import { createReturnTo, navigateToReturn } from '../utils/navigation.js';
import { getMandant } from '../utils/mandant.js';
import { findForeignMandantName } from '../utils/mandantPrefix.js';
import { CUSTOMER_ORDER_REQUIREMENTS } from '../utils/customerOrderRequirements.js';
import {
  TEMP_ORDER_STATUS,
  getTempOrderStatusColor,
  getTempOrderStatusLabel,
  isTempOrderEditableStatus,
  isTempOrderFinalizedStatus,
  normalizeTempOrderStatus,
} from '../utils/tempOrderStatus.js';

function formatDateOnly(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('de-DE');
}

function formatDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatPrice(value) {
  if (value === null || value === undefined || value === '') return '';
  const num = Number(value);
  if (Number.isFinite(num)) {
    return `${num.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;
  }
  return String(value);
}

function isValidCreditLimitRequestAmount(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(text)) return false;
  const amount = Number(text.replace(',', '.'));
  return Number.isFinite(amount) && amount > 0;
}

function InfoRow({ label, value }) {
  return (
    <Box
      sx={{
        display: { xs: 'grid', md: 'flex' },
        gridTemplateColumns: 'minmax(0, 1fr)',
        alignItems: { xs: 'start', md: 'center' },
        justifyContent: 'space-between',
        gap: { xs: 0.25, md: 2 },
        py: 0.75,
        minWidth: 0,
      }}
    >
      <Typography variant="body2" color="text.secondary" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
        {label}
      </Typography>
      <Typography
        variant="body2"
        sx={{
          width: { xs: '100%', md: '60%' },
          maxWidth: { xs: '100%', md: '60%' },
          minWidth: 0,
          textAlign: { xs: 'left', md: 'right' },
          overflowWrap: 'anywhere',
          wordBreak: 'break-word',
        }}
      >
        {value || ''}
      </Typography>
    </Box>
  );
}

export default function TempOrderDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();
  const activeMandant = getMandant();

  const [item, setItem] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [creditMailWarning, setCreditMailWarning] = React.useState(false);
  const [finalizeOpen, setFinalizeOpen] = React.useState(false);
  const [finalizing, setFinalizing] = React.useState(false);
  const [checkingCreditLimit, setCheckingCreditLimit] = React.useState(false);
  const [creditLimitPreview, setCreditLimitPreview] = React.useState(null);
  const [creditLimitRequestAmount, setCreditLimitRequestAmount] = React.useState('');
  const [creditLimitAnnotation, setCreditLimitAnnotation] = React.useState('');
  const [creditLimitCheckError, setCreditLimitCheckError] = React.useState('');
  const [mandants, setMandants] = React.useState([]);
  const [orderPdfLoading, setOrderPdfLoading] = React.useState(false);
  const [orderPdfError, setOrderPdfError] = React.useState('');
  const [bePdfLoading, setBePdfLoading] = React.useState('');
  const [bePdfError, setBePdfError] = React.useState('');
  const [attachmentDownloading, setAttachmentDownloading] = React.useState('');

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

  const orderStatus = normalizeTempOrderStatus(item?.orderStatus, item?.completed);
  const orderHasEditableStatus = isTempOrderEditableStatus(orderStatus);
  const orderIsEditable = item && !item.readOnly && orderHasEditableStatus;
  const orderIsFinalized = item ? isTempOrderFinalizedStatus(orderStatus, item.completed) : false;
  const procurement = item?.procurement;
  const awaitingProcurement = procurement && procurement.status !== 'ready';

  const load = React.useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      setCreditMailWarning(false);
      const res = await apiRequest(`/temp-orders/${encodeURIComponent(id)}`);
      setItem(res?.data || null);
    } catch (e) {
      setError(e?.message || t('loading_error'));
    } finally {
      setLoading(false);
    }
  }, [id, t]);

  const customerRequirements = item?.customerRequirements || null;
  const customerRequirementsAvailable = Boolean(customerRequirements?.available);
  const customerFound = Boolean(customerRequirements?.customerFound);
  const missingCustomerRequirements = Array.isArray(customerRequirements?.missingFields)
    ? customerRequirements.missingFields
    : [];
  const customerRequirementsComplete = customerRequirementsAvailable
    && customerFound
    && missingCustomerRequirements.length === 0;
  const missingCustomerRequirementLabels = missingCustomerRequirements
    .map((field) => t(CUSTOMER_ORDER_REQUIREMENTS[field]?.labelKey || ''))
    .filter(Boolean)
    .join(', ');

  React.useEffect(() => {
    load();
  }, [load]);

  const handleBack = React.useCallback(() => {
    if (location.state?.returnTo?.pathname) {
      navigateToReturn(navigate, location.state.returnTo, '/temp-orders');
      return;
    }
    const fromTempOrders = location.state?.fromTempOrders;
    if (fromTempOrders) {
      navigate('/temp-orders', { replace: true, state: { listState: fromTempOrders } });
      return;
    }
    navigate('/temp-orders', { replace: true });
  }, [location.state, navigate]);

  const openOrderPdf = React.useCallback(async (event) => {
    event.preventDefault();
    const orderId = String(id || '').trim();
    if (!orderId || !item?.orderIndex) return;

    const popup = window.open('', '_blank');
    if (!popup) {
      setOrderPdfError(t('order_pdf_popup_blocked'));
      return;
    }

    setOrderPdfLoading(true);
    setOrderPdfError('');
    try {
      const blob = await apiRequestBlob(`/temp-orders/${encodeURIComponent(orderId)}/order-pdf`);
      const objectUrl = URL.createObjectURL(blob);
      popup.location.href = objectUrl;
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (e) {
      popup.close();
      setOrderPdfError(getOrderPdfErrorMessage(e, t));
    } finally {
      setOrderPdfLoading(false);
    }
  }, [id, item?.orderIndex, t]);

  const openBePdf = React.useCallback(async (event, position) => {
    event.preventDefault();
    const orderId = String(id || '').trim();
    const beNumber = String(position?.beNumber || '').trim();
    if (!orderId || !beNumber) return;

    const popup = window.open('', '_blank');
    if (!popup) {
      setBePdfError(t('order_pdf_popup_blocked'));
      return;
    }

    setBePdfLoading(beNumber);
    setBePdfError('');
    try {
      const blob = await apiRequestBlob(
        `/temp-orders/${encodeURIComponent(orderId)}/be-pdf/${encodeURIComponent(beNumber)}`,
      );
      const objectUrl = URL.createObjectURL(blob);
      popup.location.href = objectUrl;
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (e) {
      popup.close();
      setBePdfError(getBePdfErrorMessage(e, t));
    } finally {
      setBePdfLoading('');
    }
  }, [id, t]);

  const downloadAttachment = React.useCallback(async (attachment) => {
    const orderId = String(id || '').trim();
    const attachmentId = String(attachment?.id || '').trim();
    if (!orderId || !attachmentId) return;

    setAttachmentDownloading(attachmentId);
    setError('');
    try {
      const blob = await apiRequestBlob(
        `/temp-orders/${encodeURIComponent(orderId)}/attachments/${encodeURIComponent(attachmentId)}`,
      );
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = String(attachment.fileName || `temp-order-${orderId}-attachment`).replace(/[\\/\r\n]/g, '_');
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (e) {
      setError(e?.message || t('loading_error'));
    } finally {
      setAttachmentDownloading('');
    }
  }, [id, t]);

  const deleteOrder = async () => {
    try {
      setError('');
      await apiRequest(`/temp-orders/${encodeURIComponent(id)}`, { method: 'DELETE' });
      navigateToReturn(navigate, location.state?.returnTo, '/temp-orders');
    } catch (e) {
      setError(e?.message || t('loading_error'));
    }
  };

  const openFinalizeDialog = async () => {
    setCheckingCreditLimit(true);
    setCreditLimitPreview(null);
    setCreditLimitRequestAmount('');
    setCreditLimitAnnotation('');
    setCreditLimitCheckError('');
    try {
      const preview = await apiRequest(`/temp-orders/${encodeURIComponent(id)}/credit-limit-preview`);
      setCreditLimitPreview(preview?.data?.shouldPrompt ? preview.data : null);
    } catch (e) {
      setCreditLimitCheckError(e?.message || t('credit_limit_check_failed'));
    } finally {
      setCheckingCreditLimit(false);
      setFinalizeOpen(true);
    }
  };

  const finalizeOrder = async (sendCreditLimitRequest = false) => {
    const shouldSendCreditLimitRequest = Boolean(sendCreditLimitRequest && creditLimitPreview?.shouldPrompt);
    if (shouldSendCreditLimitRequest && !isValidCreditLimitRequestAmount(creditLimitRequestAmount)) return;
    try {
      setFinalizing(true);
      setError('');
      setCreditMailWarning(false);
      const res = await apiRequest(`/temp-orders/${encodeURIComponent(id)}/finalize`, {
        method: 'POST',
        body: JSON.stringify({
          sendCreditLimitRequest: shouldSendCreditLimitRequest,
          creditLimitAmount: shouldSendCreditLimitRequest
            ? Number(String(creditLimitRequestAmount).replace(',', '.'))
            : null,
          creditLimitAnnotation: sendCreditLimitRequest ? creditLimitAnnotation.trim() : '',
        }),
      });
      setItem(res?.data || null);
      setCreditMailWarning(res?.meta?.creditLimitMail?.status === 'failed'
        || res?.meta?.creditLimitMailStatuses?.includes('failed') === true);
      setFinalizeOpen(false);
    } catch (e) {
      setFinalizeOpen(false);
      setError(e?.message || t('loading_error'));
    } finally {
      setFinalizing(false);
    }
  };

  return (
    <Box sx={{ maxWidth: 900, width: '100%', minWidth: 0, mx: 'auto', overflowX: 'hidden' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, minWidth: 0 }}>
        <DisclosureBackButton aria-label="back" onClick={handleBack}><ArrowBackIcon /></DisclosureBackButton>
        <Box sx={{ minWidth: 0 }}>
          {item?.orderIndex && (
            <Typography variant="h6" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              <Box
                component="button"
                type="button"
                onClick={openOrderPdf}
                disabled={orderPdfLoading}
                aria-label={t('open_order_pdf')}
                sx={{
                  p: 0,
                  border: 0,
                  bgcolor: 'transparent',
                  color: 'primary.main',
                  textDecoration: 'underline',
                  cursor: orderPdfLoading ? 'wait' : 'pointer',
                  font: 'inherit',
                  fontWeight: 700,
                }}
              >
                {item.orderIndex}
              </Box>
            </Typography>
          )}
          <Typography variant="h5" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
            {item?.clientName || id}
          </Typography>
          {orderPdfError && (
            <Typography variant="caption" sx={{ color: 'error.main', display: 'block' }}>
              {orderPdfError}
            </Typography>
          )}
          {bePdfError && (
            <Typography variant="caption" sx={{ color: 'error.main', display: 'block' }}>
              {bePdfError}
            </Typography>
          )}
        </Box>
      </Box>

      {loading && <Box sx={{ display: 'flex', justifyContent: 'center', my: 4 }}><CircularProgress /></Box>}
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {location.state?.procurementHandoffError && Boolean(item?.procurement?.draftPurchaseIds?.length)
        && <Alert severity="warning" sx={{ mb: 2 }}>{location.state.procurementHandoffError}</Alert>}
      {creditMailWarning && <Alert severity="warning" sx={{ mb: 2 }}>{t('credit_limit_optional_mail_failed')}</Alert>}

      {!loading && !error && item && (
        <Card sx={{ width: '100%', minWidth: 0 }}>
          <CardContent sx={{ pt: 2 }}>
            {procurement && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, mb: 1 }}>
              {(orderIsEditable || awaitingProcurement) && (
                <Typography variant="body2" sx={procurement.status === 'purchase' ? { color: 'success.main', fontWeight: 700 } : undefined}>
                  {t('procurement_status_' + procurement.status)}
                </Typography>
              )}
              {procurement.purchaseIds.map((purchaseId) => <Button key={purchaseId} size="small"
                onClick={() => navigate('/temp-purchase-orders/' + purchaseId, { state: { returnTo: createReturnTo(location) } })}>
                {t('procurement_purchase_link', { id: purchaseId })}
              </Button>)}
            </Box>}
            {orderIsEditable && !customerRequirementsComplete && (
              <Alert
                severity={customerRequirementsAvailable && customerFound && missingCustomerRequirements.length ? 'warning' : 'info'}
                sx={{ mb: 1.5 }}
                action={(
                  <Button color="inherit" size="small" onClick={() => { void load(); }} disabled={loading}>
                    {t('temp_order_customer_requirements_retry')}
                  </Button>
                )}
              >
                {!customerRequirementsAvailable
                  ? t('temp_order_customer_requirements_check_error')
                  : !customerFound
                    ? t('temp_order_customer_not_found')
                    : t('temp_order_customer_requirements_missing', { fields: missingCustomerRequirementLabels })}
              </Alert>
            )}
            <InfoRow label={t('order_customer')} value={item.clientName} />
            <InfoRow label={t('customer_order_number_label')} value={item.customerOrderNumber} />
            <InfoRow label={t('address_label')} value={item.clientAddress} />
            <InfoRow label={t('contact_label')} value={item.clientRepresentative} />
            <InfoRow label={t('order_passed_to')} value={item.passedTo} />
            <InfoRow label={t('order_received_from')} value={item.receivedFrom} />
            <InfoRow label={t('order_completed')} value={orderIsFinalized ? t('yes_label') : t('no_label')} />
            <Box sx={{ py: 0.75 }}>
              <InfoRow
                label={t('temp_order_status')}
                value={getTempOrderStatusLabel(t, orderStatus, item.completed)}
              />
              {orderHasEditableStatus && item.readOnly && (
                <Alert severity="info" sx={{ mt: 0.75 }}>
                  {t('temp_order_read_only_hint')}
                </Alert>
              )}
              {orderStatus === TEMP_ORDER_STATUS.NEEDS_REWORK && orderIsEditable && (
                <Typography variant="caption" sx={{ color: getTempOrderStatusColor(orderStatus), display: 'block', mt: -0.25 }}>
                  {t('temp_order_status_rework_hint')}
                </Typography>
              )}
            </Box>
            {orderIsFinalized && <InfoRow label={t('temp_order_sent_at')} value={formatDateTime(item.closingDate)} />}
            {orderIsFinalized && <InfoRow label={t('temp_order_sent_by')} value={item.completedBy} />}
            {item.mail && <InfoRow label={t('temp_order_mail_status')} value={t(`temp_order_mail_${item.mail.status || 'pending'}`)} />}
            {item.mail?.recipient && <InfoRow label={t('temp_order_mail_recipient')} value={item.mail.recipient} />}
            <InfoRow label={t('order_confirmed')} value={item.isConfirmed ? t('yes_label') : t('no_label')} />
            <InfoRow label={t('order_created')} value={formatDateOnly(item.createdAt)} />
            <InfoRow label={t('order_comment')} value={item.comment} />
            {item.returnComment && <InfoRow label={t('temp_order_return_comment')} value={item.returnComment} />}
            <Divider sx={{ my: 1 }} />
            <Typography variant="subtitle2" sx={{ mb: 0.25 }}>
              {t('temp_order_attachment_label')} ({Array.isArray(item.attachments) ? item.attachments.length : 0})
            </Typography>
            {Array.isArray(item.attachments) && item.attachments.length ? (
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mb: 1 }}>
                {item.attachments.map((attachment) => (
                  <Box
                    key={attachment.id}
                    sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, minWidth: 0 }}
                  >
                    <Typography variant="body2" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, overflowWrap: 'anywhere' }}>
                      <AttachFileIcon fontSize="small" />
                      {attachment.fileName}
                    </Typography>
                    <Button
                      size="small"
                      startIcon={<DownloadIcon />}
                      disabled={attachmentDownloading === String(attachment.id)}
                      onClick={() => downloadAttachment(attachment)}
                    >
                      {t('temp_order_attachment_download')}
                    </Button>
                  </Box>
                ))}
              </Box>
            ) : (
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                {t('temp_order_attachment_none')}
              </Typography>
            )}
            <InfoRow label={t('incoterm_label')} value={item.deliveryType || '-'} />
            <InfoRow label={t('packaging_type_label')} value={item.packagingType || '-'} />
            <InfoRow label={t(isFcaIncoterm(item.deliveryType) ? 'pickup_address_label' : 'delivery_address_label')} value={item.deliveryAddress || '-'} />
            {!isFcaIncoterm(item.deliveryType) && item.deliveryAddressId !== null && item.deliveryAddressId !== undefined && (
              <InfoRow label={t('delivery_address_id_label')} value={item.deliveryAddressId} />
            )}
            <InfoRow label={t('special_payment_condition')} value={item.specialPaymentCondition ? t('yes_label') : t('no_label')} />
            <InfoRow
              label={t('special_payment_text_label')}
              value={item.specialPaymentText ? `${item.specialPaymentText}${item.specialPaymentId ? ` (#${item.specialPaymentId})` : ''}` : '-'}
            />
            <Divider sx={{ my: 2 }} />

            <Typography variant="subtitle2" sx={{ mb: 1.25 }}>
              {t('order_positions_count')}: {Array.isArray(item.positions) ? item.positions.length : 0}
            </Typography>

            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {(Array.isArray(item.positions) ? item.positions : []).map((pos, idx) => (
                <Box
                  key={`${pos.id || pos.beNumber || idx}-${idx}`}
                  sx={{
                    border: '1px solid rgba(0,0,0,0.12)',
                    borderRadius: 1.5,
                    p: 1.25,
                    display: 'grid',
                    gap: 0.35,
                    minWidth: 0,
                  }}
                >
                  <Typography variant="body2" sx={{ minWidth: 0, fontWeight: 700, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {pos.article || '-'}
                  </Typography>
                  <ArticleText articleText={pos.articleText} articleTextOriginal={pos.articleTextOriginal} />
                  {pos.offerPositionId && (
                    <Typography variant="caption" color="text.secondary">{t('offer_order_position_copied')}</Typography>
                  )}
                  <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {t('product_article_index')}: {pos.articleIndex || '-'}
                  </Typography>
                  <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {t('product_be_number')}:{' '}
                    {pos.beNumber ? (
                      <Box
                        component="button"
                        type="button"
                        onClick={(event) => openBePdf(event, pos)}
                        disabled={bePdfLoading === String(pos.beNumber)}
                        aria-label={t('open_be_pdf')}
                        sx={{
                          p: 0,
                          border: 0,
                          bgcolor: 'transparent',
                          color: 'primary.main',
                          textDecoration: 'underline',
                          cursor: bePdfLoading === String(pos.beNumber) ? 'wait' : 'pointer',
                          font: 'inherit',
                        }}
                      >
                        {pos.beNumber}
                      </Box>
                    ) : '-'}
                    {' | '}{t('product_warehouse')}: {pos.warehouse || '-'}
                  </Typography>
                  {findForeignMandantName(pos.beNumber, mandants, activeMandant) && (
                    <Typography variant="caption" sx={{ color: '#C56A00', overflowWrap: 'anywhere' }}>
                      {t('article_from_mandant', { name: findForeignMandantName(pos.beNumber, mandants, activeMandant) })}
                    </Typography>
                  )}
                  <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {t('delivery_date')}: {formatDateOnly(pos.deliveryDate) || '-'}
                  </Typography>
                  <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {t('valuta_date')}: {formatDateOnly(pos.valutaDate || pos.deliveryDate) || '-'}
                  </Typography>
                  <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {t('product_amount')}: {pos.amountInKg ?? '-'} kg | {t('order_sale_price')}: {formatPrice(pos.price)} | {t('product_price')}: {formatPrice(pos.costPrice)}
                  </Typography>
                  <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {t('original_packaging_type_label')}: {pos.originalPackagingType || '-'} | {t('packaging_type_changed_label')}: {pos.packagingTypeChanged ? t('yes_label') : t('no_label')}
                  </Typography>
                  <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {t('order_reserve_amount')}: {pos.reservationInKg ?? '-'} kg | {t('order_reserved_until')}: {formatDateOnly(pos.reservationDate)}
                  </Typography>
                  {(pos.wpzId || pos.wpzComment) && (
                    <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                      {t('wpz_label')}: {pos.wpzId ? `#${pos.wpzId}` : t('wpz_not_available')}
                      {pos.wpzId ? ` | ${t('wpz_original_use')}: ${pos.wpzOriginal ? t('yes_label') : t('no_label')}` : ''}
                      {` | ${t('wpz_comment_label')}: ${pos.wpzComment || '-'}`}
                    </Typography>
                  )}
                </Box>
              ))}
            </Box>

            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, max-content)' },
                gap: 1,
                mt: 2,
                minWidth: 0,
              }}
            >
              {orderIsEditable && (
                <Button
                  variant="contained"
                  sx={{ minWidth: 0, width: '100%', whiteSpace: 'nowrap' }}
                  onClick={openFinalizeDialog}
                  disabled={!customerRequirementsComplete || checkingCreditLimit || finalizing}
                >
                  {checkingCreditLimit ? t('credit_limit_checking') : t('temp_order_send_to_bms')}
                </Button>
              )}
              {orderIsEditable && (
                <Button
                  variant="outlined"
                  sx={{ minWidth: 0, width: '100%', whiteSpace: 'nowrap' }}
                  onClick={() => navigate(`/temp-orders/${encodeURIComponent(id)}/edit`, {
                    state: {
                      returnTo: createReturnTo(location),
                      afterSaveReturnTo: location.state?.returnTo || null,
                    },
                  })}
                >
                  {t('edit_label')}
                </Button>
              )}
              <Button
                variant="outlined"
                disabled={Boolean(awaitingProcurement)}
                sx={{ minWidth: 0, width: '100%', whiteSpace: 'nowrap' }}
                onClick={() => navigate('/temp-orders/new', {
                  state: {
                    returnTo: createReturnTo(location),
                    copyOrder: {
                      clientReferenceId: item.clientReferenceId || '',
                      clientName: item.clientName || '',
                      clientAddress: item.clientAddress || '',
                      clientRepresentative: item.clientRepresentative || '',
                      clientRepresentativeId: item.clientRepresentativeId ?? '',
                      comment: item.comment || '',
                      specialPaymentCondition: Boolean(item.specialPaymentCondition),
                      specialPaymentText: item.specialPaymentText || '',
                      specialPaymentId: item.specialPaymentId ?? '',
                      deliveryTypeId: item.deliveryTypeId ?? '',
                      deliveryType: item.deliveryType || '',
                      packagingType: item.packagingType || '',
                      packagingTypeId: item.packagingTypeId ?? '',
                      deliveryDate: item.deliveryDate || '',
                      deliveryAddress: item.deliveryAddress || '',
                      deliveryAddressId: item.deliveryAddressId ?? '',
                      deliveryAddressChanged: Boolean(item.deliveryAddressChanged),
                      positions: Array.isArray(item.positions) ? item.positions : [],
                    },
                  },
                })}
              >
                {t('copy_label')}
              </Button>
              {orderIsEditable && (
                <Button variant="outlined" color="error" sx={{ minWidth: 0, width: '100%', whiteSpace: 'nowrap' }} onClick={deleteOrder}>
                  {t('delete_label')}
                </Button>
              )}
            </Box>
          </CardContent>
        </Card>
      )}

      <Dialog open={finalizeOpen} onClose={() => (!finalizing ? setFinalizeOpen(false) : undefined)} fullWidth maxWidth="sm">
        <DialogTitle sx={creditLimitPreview ? { position: 'relative', pr: 8 } : undefined}>
          {creditLimitPreview ? t('credit_limit_prompt_title') : t('temp_order_send_bms')}
          {creditLimitPreview && (
            <IconButton
              aria-label={t('close_label')}
              onClick={() => setFinalizeOpen(false)}
              disabled={finalizing}
              sx={{ position: 'absolute', top: 8, right: 12 }}
            >
              <CloseIcon />
            </IconButton>
          )}
        </DialogTitle>
        <DialogContent>
          {creditLimitCheckError && <Alert severity="warning" sx={{ mb: 1.5 }}>{t('credit_limit_check_failed')}: {creditLimitCheckError}</Alert>}
          {creditLimitPreview ? (
            <Box sx={{ display: 'grid', gap: 1.5 }}>
              <Alert severity="warning">
                {t('credit_limit_exceeded_prompt', {
                  limit: creditLimitPreview.currentCreditLimit == null
                    ? t('credit_limit_missing_value')
                    : formatPrice(creditLimitPreview.currentCreditLimit),
                })}
              </Alert>
              <Typography variant="body2">
                {t('credit_limit_open_invoices', { amount: formatPrice(creditLimitPreview.unpaidInvoicesAmount) })}
              </Typography>
              <Typography variant="body2">
                {t('credit_limit_current_order_amount', { amount: formatPrice(creditLimitPreview.currentOrderAmount) })}
              </Typography>
              <Typography variant="body2" fontWeight={600}>
                {t('credit_limit_projected_exposure', { amount: formatPrice(creditLimitPreview.projectedExposure) })}
              </Typography>
              <Typography variant="body2">{t('credit_limit_prompt_order_still_sends')}</Typography>
              <TextField
                type="number"
                label={t('credit_limit_request_amount')}
                value={creditLimitRequestAmount}
                onChange={(event) => setCreditLimitRequestAmount(event.target.value)}
                inputProps={{ min: 0.01, step: 0.01 }}
                required
                fullWidth
                helperText={t('credit_limit_request_amount_hint')}
              />
              <TextField
                label={t('credit_limit_annotation')}
                value={creditLimitAnnotation}
                onChange={(event) => setCreditLimitAnnotation(event.target.value)}
                multiline
                minRows={3}
                maxRows={8}
                fullWidth
                helperText={t('credit_limit_annotation_dictation_hint')}
                inputProps={{ maxLength: 5000, enterKeyHint: 'enter' }}
              />
            </Box>
          ) : (
            <Typography variant="body2">{t('temp_order_send_bms_confirm')}</Typography>
          )}
        </DialogContent>
        <DialogActions
          disableSpacing={Boolean(creditLimitPreview)}
          sx={creditLimitPreview ? {
            display: 'grid',
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            alignItems: 'stretch',
            gap: 1.5,
            px: 3,
            pb: 2,
            '& .MuiButton-root': { minWidth: 0, textTransform: 'none', lineHeight: 1.3, overflowWrap: 'anywhere' },
          } : undefined}
        >
          {creditLimitPreview ? (
            <>
              <Button
                variant="outlined"
                onClick={() => finalizeOrder(false)}
                disabled={finalizing}
                sx={{ whiteSpace: 'pre-line' }}
              >
                {finalizing ? t('temp_order_sending_bms') : t('credit_limit_no_send')}
              </Button>
              <Button
                variant="contained"
                onClick={() => finalizeOrder(true)}
                disabled={finalizing || !isValidCreditLimitRequestAmount(creditLimitRequestAmount)}
              >
                {finalizing ? t('temp_order_sending_bms') : t('credit_limit_yes_send')}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={() => setFinalizeOpen(false)} disabled={finalizing}>{t('back_label')}</Button>
              <Button variant="contained" onClick={() => finalizeOrder(false)} disabled={finalizing}>
                {finalizing ? t('temp_order_sending_bms') : t('temp_order_send_bms')}
              </Button>
            </>
          )}
        </DialogActions>
      </Dialog>
    </Box>
  );
}
