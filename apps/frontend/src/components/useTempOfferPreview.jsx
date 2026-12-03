import React from 'react';
import { CircularProgress } from '@mui/material';
import { useNavigate } from 'react-router-dom';
import { apiRequestBlob } from '../api/client.js';
import { useI18n } from '../utils/i18n.jsx';

const OptionPdfDialog = React.lazy(() => import('./OptionPdfDialog.jsx'));

export function useTempOfferPreview(returnTo) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [offerPdf, setOfferPdf] = React.useState(null);
  const [error, setError] = React.useState('');
  const pdfRequest = React.useRef(null);
  React.useEffect(() => () => pdfRequest.current?.abort(), []);

  async function openOffer(event, offerId) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    pdfRequest.current?.abort();
    const controller = new AbortController();
    pdfRequest.current = controller;
    setError('');
    try {
      const blob = await apiRequestBlob(`/temp-offers/${offerId}/pdf`, { signal: controller.signal });
      if (!controller.signal.aborted) setOfferPdf({ id: offerId, blob });
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause.code === 'OFFER_PDF_NOT_READY') navigate(`/temp-offers/${offerId}`, { state: { returnTo } });
      else setError(cause.message || t('loading_error'));
    } finally {
      if (pdfRequest.current === controller) pdfRequest.current = null;
    }
  }

  const dialog = offerPdf && (
    <React.Suspense fallback={<CircularProgress size={20} />}>
      <OptionPdfDialog key={offerPdf.id} offer={offerPdf} pdfBlob={offerPdf.blob} onClose={() => setOfferPdf(null)} />
    </React.Suspense>
  );
  return { openOffer, error, dialog };
}
