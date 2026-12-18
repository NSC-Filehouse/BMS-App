import React from 'react';
import ArticleText from '../components/ArticleText.jsx';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Typography,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { apiRequest, apiRequestBlob } from '../api/client.js';
import { useI18n } from '../utils/i18n.jsx';
import { money, offerStatus, OFFER_API_PENDING_STATUS } from '../utils/offers.js';
import { createReturnTo, navigateToReturn } from '../utils/navigation.js';
import { DisclosureBackButton } from '../components/DisclosureBack.jsx';
import { useFeatureAccess } from '../components/FeatureAccess.jsx';
import OfferMailEditor from '../components/OfferMailEditor.jsx';
function InfoRow({ label, value }) {
  return (
    <Box
      sx={{
        display: { xs: 'grid', md: 'flex' },
        alignItems: 'start',
        justifyContent: 'space-between',
        gap: 0.5,
        minWidth: 0,
        mb: 0.5,
      }}
    >
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography
        variant="body2"
        sx={{
          whiteSpace: 'pre-line',
          overflowWrap: 'anywhere',
          textAlign: { xs: 'left', md: 'right' },
          maxWidth: { xs: '100%', md: '60%' },
        }}
      >
        {value || '-'}
      </Typography>
    </Box>
  );
}
export default function TempOfferDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { t, lang } = useI18n();
  const { features } = useFeatureAccess();
  const en = lang === 'en';
  const [offer, setOffer] = React.useState(null);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [pdfLoading, setPdfLoading] = React.useState(false);
  const [action, setAction] = React.useState('');
  const [mailDraft, setMailDraft] = React.useState(null);
  const mailText = mailDraft?.id === id && mailDraft.version === offer?.version ? mailDraft.mailText : undefined;
  const erp = offer?.erpSubmission;
  const rollback = offer?.erpRollback;
  const waiting = erp?.state !== 'blocked' && (
    [1, OFFER_API_PENDING_STATUS].includes(offer?.status) || ['pending', 'sending', 'submitted'].includes(offer?.mailStatus)
  );
  React.useEffect(() => {
    if (busy || action === 'release') return;
    let active = true;
    const refresh = () => apiRequest(`/temp-offers/${id}`)
      .then((r) => {
        if (active) { setOffer(r.data); setError(''); }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, waiting ? 10000 : 30000);
    return () => {
      active = false;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [id, waiting, busy, action]);
  const state = { returnTo: location.state?.returnTo };
  const editable = offer && !offer.readOnly && [0, 3].includes(offer.status);
  const date = (v) => (v ? new Date(v).toLocaleDateString('de-DE') : '-');
  async function downloadPdf() {
    setPdfLoading(true);
    setError('');
    try {
      const pdf = await apiRequestBlob(`/temp-offers/${encodeURIComponent(id)}/pdf`);
      const url = URL.createObjectURL(pdf);
      const link = document.createElement('a');
      link.href = url;
      link.download = `Angebot-${String(offer.bmsOfferNumber || id).replace(/[^a-z0-9._-]/gi, '_')}.pdf`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (e) {
      setError(e.message);
    } finally {
      setPdfLoading(false);
    }
  }
  async function execute() {
    setBusy(true);
    setError('');
    try {
      const suffix = action === 'delete' ? '' : `/${action}`;
      const deleting = action === 'delete' || action === 'erp-rollback';
      const result = await apiRequest(
        `/temp-offers/${id}${suffix}`,
        {
          method: deleting ? 'DELETE' : 'POST',
          body: JSON.stringify({ version: offer.version, mailText: action === 'release' ? mailText : undefined }),
        },
      );
      setAction('');
      setMailDraft(null);
      if (deleting)
        navigateToReturn(navigate, state.returnTo, '/temp-offers');
      else if (action === 'not-interested')
        setOffer((current) => ({ ...current, ...result.data, canMarkNotInterested: false }));
      else setOffer(result.data);
    } catch (e) {
      setError(e.message);
      setAction('');
    } finally {
      setBusy(false);
    }
  }
  async function retryBms() {
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/temp-offers/${id}/erp-retry`, {
        method: 'POST', body: JSON.stringify({ version: offer.version }),
      });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Box
      sx={{
        maxWidth: 900,
        width: '100%',
        minWidth: 0,
        mx: 'auto',
        overflowX: 'hidden',
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          mb: 2,
          minWidth: 0,
        }}
      >
        <DisclosureBackButton
          aria-label="back"
          onClick={() =>
            navigateToReturn(navigate, state.returnTo, '/temp-offers')
          }
        >
          <ArrowBackIcon />
        </DisclosureBackButton>
        <Typography variant="h5" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          {en ? 'Offer' : 'Angebot'} {offer?.bmsOfferNumber || `AN-${id}`}
        </Typography>
      </Box>
      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}
      {!offer && !error && (
        <Box sx={{ display: 'flex', justifyContent: 'center', my: 4 }}>
          <CircularProgress />
        </Box>
      )}
      {offer && (
        <Card sx={{ width: '100%', minWidth: 0 }}>
          <CardContent>
            {offer.pdfReady ? (
              <Box sx={{ mb: 0.5, minWidth: 0 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'end', gap: 1, mt: -1.75, mr: -1.75, mb: 0.5 }}>
                  <Typography variant="body2" color="text.secondary">{t('order_customer')}</Typography>
                  <Button variant="outlined" sx={{ flexShrink: 0 }} disabled={pdfLoading} onClick={downloadPdf}>
                    {t('offer_download_pdf')}
                  </Button>
                </Box>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{offer.customerName || '-'}</Typography>
              </Box>
            ) : (
              <InfoRow label={t('order_customer')} value={offer.customerName} />
            )}
            <InfoRow
              label={en ? 'Customer reference' : 'Kundenreferenz'}
              value={offer.customerReference}
            />
            <InfoRow label={t('address_label')} value={offer.customerAddress} />
            <InfoRow label={t('contact_label')} value={offer.contact} />
            <InfoRow
              label={en ? 'Created' : 'Erstellt am'}
              value={date(offer.createdAt)}
            />
            <InfoRow
              label={t('temp_order_status')}
              value={offerStatus(offer.status, t, { ...offer, erpState: erp?.state })}
            />
            {erp?.state === 'document' && <Alert severity="info" sx={{ my: 1 }}>{t('offer_erp_pdf_pending')}</Alert>}
            {(erp?.state === 'rollback' || rollback?.error) && rollback?.error !== error && (
              <Alert severity={rollback?.error ? 'warning' : 'info'} sx={{ my: 1 }}>
                {rollback?.error || t('offer_erp_rollback_pending')}
              </Alert>
            )}
            {erp?.state === 'blocked' && (
              <Alert severity="error" sx={{ my: 1 }} action={!offer.readOnly && (
                <Button color="inherit" disabled={busy} onClick={retryBms}>{t('offer_erp_retry')}</Button>
              )}>
                {t('offer_erp_blocked')}{erp.error && <div>{erp.error}</div>}
              </Alert>
            )}
            {erp?.warnings?.length > 0 && (
              <Alert severity="warning" sx={{ my: 1 }}>{erp.warnings.join(' · ')}</Alert>
            )}
            {offer.mailStatus && (
              <InfoRow label={t('offer_mail_status')} value={t(
                ['sent', 'failed', 'unknown'].includes(offer.mailStatus)
                  ? `offer_mail_${offer.mailStatus}`
                  : offer.pdfReady || offer.mailStatus === 'submitted' ? 'offer_mail_sending' : 'offer_mail_waiting_pdf',
              )} />
            )}
            {offer.returnComment && (
              <InfoRow
                label={t('temp_order_return_comment')}
                value={offer.returnComment}
              />
            )}
            <Divider sx={{ my: 1 }} />
            <InfoRow label={t('incoterm_label')} value={offer.deliveryTerms} />
            <InfoRow
              label={t('packaging_type_label')}
              value={offer.packaging}
            />
            <InfoRow
              label={t(
                /^FCA\b/i.test(offer.deliveryTerms)
                  ? 'pickup_address_label'
                  : 'delivery_address_label',
              )}
              value={offer.deliveryAddress}
            />
            <InfoRow
              label={t('special_payment_condition')}
              value={t(
                offer.specialPaymentCondition ? 'yes_label' : 'no_label',
              )}
            />
            <InfoRow
              label={t('special_payment_text_label')}
              value={offer.paymentText}
            />
            <InfoRow
              label={en ? 'Internal note' : 'Interne Bemerkungen'}
              value={offer.internalNote}
            />
            <Divider sx={{ my: 2 }} />
            <Typography variant="subtitle2" sx={{ mb: 1.25 }}>
              {t('order_positions_count')}: {offer.positions.length}
            </Typography>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {offer.positions.map((p, i) => (
                <Box
                  key={p.id || i}
                  sx={{
                    border: '1px solid rgba(0,0,0,.12)',
                    borderRadius: 1.5,
                    p: 1.25,
                    display: 'grid',
                    gap: 0.35,
                    minWidth: 0,
                  }}
                >
                  <Typography
                    variant="body2"
                    sx={{
                      minWidth: 0,
                      fontWeight: 700,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {p.article}
                  </Typography>
                  <ArticleText articleText={p.description} articleTextOriginal={p.articleTextOriginal} />
                  <Typography variant="caption" sx={{ opacity: 0.75 }}>
                    {t('product_article_index')}: {p.articleIndex}
                  </Typography>
                  <Typography variant="caption" sx={{ opacity: 0.75 }}>
                    {t('delivery_date')}: {date(p.deliveryDate)}
                  </Typography>
                  <Typography variant="caption" sx={{ opacity: 0.75 }}>
                    {t('valuta_date')}: {date(p.valutaDate || p.deliveryDate)}
                  </Typography>
                  <Typography variant="caption" sx={{ opacity: 0.75 }}>
                    {t('product_amount')}: {p.quantity} {p.unit} |{' '}
                    {t('order_sale_price')}: {money(p.price)} |{' '}
                    {t('product_price')}: {money(p.costPrice)}
                  </Typography>
                  {p.reserve && (
                    <Typography variant="caption" sx={{ opacity: 0.75 }}>
                      {t('order_reserve_amount')}: {p.reserveQuantity} kg |{' '}
                      {t('order_reserved_until')}: {date(p.reserveUntil)} |{' '}
                      {p.beNumber} · {p.warehouseId}
                    </Typography>
                  )}
                  <Typography variant="caption" sx={{ opacity: 0.75 }}>
                    {t('wpz_comment_label')}: {p.wpzComment || '-'}
                  </Typography>
                </Box>
              ))}
            </Box>
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gridAutoRows: '1fr',
                gap: 1,
                mt: 2,
                minWidth: 0,
                '& > .MuiButton-root': { minWidth: 0, overflowWrap: 'anywhere' },
              }}
            >
              {editable && !offer.generated && (
                <Button
                  variant="contained"
                  disabled={busy}
                  onClick={() => setAction('release')}
                >
                  {t('temp_order_send_to_bms')}
                </Button>
              )}
              {rollback?.canDelete && (
                <Button variant="outlined" color="error" disabled={busy} onClick={() => setAction('erp-rollback')}>
                  {['pending', 'erp_deleted'].includes(rollback.state) ? t('offer_erp_rollback_retry') : t('delete_label')}
                </Button>
              )}
              {editable && !offer.generated && (
                <Button
                  variant="outlined"
                  onClick={() => navigate(`/temp-offers/${id}/edit`, { state })}
                >
                  {t('edit_label')}
                </Button>
              )}
              {!offer.readOnly && <Button
                variant="outlined"
                onClick={() =>
                  navigate('/temp-offers/new', {
                    state: { ...state, copyFrom: offer.id },
                  })
                }
              >
                {t('copy_label')}
              </Button>}
              {editable && (!offer.generated || offer.canDeleteRejectedOffer) && (
                <Button
                  variant="outlined"
                  color="error"
                  disabled={busy}
                  onClick={() => setAction('delete')}
                >
                  {t('delete_label')}
                </Button>
              )}
              {offer.canMarkNotInterested && (
                <Button variant="outlined" disabled={busy} onClick={() => setAction('not-interested')}>
                  {t('offer_not_interested')}
                </Button>
              )}
              {(features.offerToOrder || offer.canConvertSentOffer) && !offer.readOnly && ![4, 5].includes(offer.status) && (
                <Button
                  variant="contained"
                  color="primary"
                  disabled={busy || [1, OFFER_API_PENDING_STATUS].includes(offer.status)}
                  onClick={() => navigate(`/temp-offers/${encodeURIComponent(offer.id)}/order/new`, {
                    state: { returnTo: createReturnTo(location, state) },
                  })}
                >
                  {t('offer_convert_to_order')}
                </Button>
              )}
            </Box>
            {offer.orders?.length > 0 && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 1 }}>
              {offer.orders.map((order) => <Box key={order.id} sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Button size="small" onClick={() => navigate('/temp-orders/' + order.id, { state: { returnTo: createReturnTo(location, state) } })}>
                  {t('procurement_order_link', { id: order.id })}
                </Button>
                {order.procurementStatus && <Typography variant="caption">{t('procurement_status_' + order.procurementStatus)}</Typography>}
              </Box>)}
            </Box>}
            {offer.customerReply === 'counter' && offer.status !== 5 && offer.counterOffer && <Box sx={{ mt: 1 }}>
              {offer.counterOffer.price != null && <Typography variant="body2">{en ? 'Requested price' : 'Wunschpreis'}: {Number(offer.counterOffer.price).toLocaleString(lang, { maximumFractionDigits: 4 })} EUR/t</Typography>}
              {offer.counterOffer.quantity != null && <Typography variant="body2">{en ? 'Quantity' : 'Menge'}: {Number(offer.counterOffer.quantity).toLocaleString(lang)} kg</Typography>}
              {offer.counterOffer.comment && <Typography variant="body2" sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{en ? 'Comment' : 'Bemerkung'}: {offer.counterOffer.comment}</Typography>}
            </Box>}
          </CardContent>
        </Card>
      )}
      <Dialog open={Boolean(action)} onClose={() => !busy && setAction('')}>
        <DialogTitle>
          {action === 'release'
            ? en
              ? 'Send offer to BMS?'
              : 'Angebot an BMS senden?'
            : action === 'not-interested'
              ? t('offer_confirm_not_interested')
              : en
              ? 'Delete offer?'
              : 'Angebot löschen?'}
        </DialogTitle>
        {action === 'delete' && <DialogContent>
          {offer?.canDeleteRejectedOffer ? t('offer_rejected_delete_confirm')
            : en ? 'The draft and its own reservations will be deleted.' : 'Der Entwurf und seine eigenen Reservierungen werden gelöscht.'}
        </DialogContent>}
        {action === 'erp-rollback' && <DialogContent>{t('offer_erp_rollback_confirm', { number: offer.bmsOfferNumber })}</DialogContent>}
        {action === 'release' && <OfferMailEditor path={`/temp-offers/${id}/mail-preview`}
          payload={{ version: offer.version, mailText }} disabled={busy}
          onApply={([draft]) => setMailDraft({ id, version: offer.version, mailText: draft.mailText })} />}
        <DialogActions>
          <Button disabled={busy} onClick={() => setAction('')}>
            {t('back_label')}
          </Button>
          <Button disabled={busy} variant="contained" onClick={execute}>
            {action === 'release' ? (en ? 'Send' : 'Senden') : (en ? 'Confirm' : 'Bestätigen')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
