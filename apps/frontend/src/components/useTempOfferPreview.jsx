import React from 'react';
import { CircularProgress } from '@mui/material';
import { useNavigate } from 'react-router-dom';
import { apiRequestBlob } from '../api/client.js';
import { useI18n } from '../utils/i18n.jsx';

const OptionPdfDialog = React.lazy(() => import('./OptionPdfDialog.jsx'));

export function useTempOfferPreview(returnTo, onRecovered) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [offerPdf, setOfferPdf] = React.useState(null);
  const [error, setError] = React.useState('');
  const [loadingOfferId, setLoadingOfferId] = React.useState(null);
  const pdfRequest = React.useRef(null);
  React.useEffect(() => () => pdfRequest.current?.controller.abort(), []);

  async function openOffer(event, offerId, { retryMissingPdf = false } = {}) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (pdfRequest.current?.offerId === offerId) return;
    pdfRequest.current?.controller.abort();
    const controller = new AbortController();
    const request = { offerId, controller };
    pdfRequest.current = request;
    setError('');
    setLoadingOfferId(offerId);
    try {
      const path = `/temp-offers/${offerId}/pdf`;
      const { signal } = controller;
      const blob = await apiRequestBlob(path, { signal }).catch(cause => {
        if (!retryMissingPdf || signal.aborted || cause.code !== 'OFFER_PDF_NOT_READY') throw cause;
        return apiRequestBlob(`${path}/retry`, { method: 'POST', signal });
      });
      if (!signal.aborted) {
        setOfferPdf({ id: offerId, blob });
        if (retryMissingPdf) onRecovered?.();
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause.code === 'OFFER_PDF_NOT_READY' || (retryMissingPdf && cause.code !== 'AUTH_REQUIRED')) {
        navigate(`/temp-offers/${offerId}`, { state: { returnTo } });
      } else setError(cause.message || t('loading_error'));
    } finally {
      if (pdfRequest.current === request) {
        pdfRequest.current = null;
        setLoadingOfferId(null);
      }
    }
  }

  const dialog = offerPdf && (
    <React.Suspense fallback={<CircularProgress size={20} />}>
      <OptionPdfDialog key={offerPdf.id} offer={offerPdf} pdfBlob={offerPdf.blob} onClose={() => setOfferPdf(null)} />
    </React.Suspense>
  );
  return { openOffer, error, dialog, loadingOfferId };
}
