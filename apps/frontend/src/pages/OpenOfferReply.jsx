import React from 'react';
import { Alert, CircularProgress } from '@mui/material';
import { useNavigate, useParams } from 'react-router-dom';
import { apiRequest } from '../api/client.js';
import { setMandant } from '../utils/mandant.js';
import { getSelectableMandants } from '../utils/mandantOptions.js';

export default function OpenOfferReply() {
  const { company, id } = useParams();
  const navigate = useNavigate();
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    Promise.all([apiRequest('/mandants', options), apiRequest('/me', options)])
      .then(([response, me]) => {
        if (controller.signal.aborted) return;
        const mandant = getSelectableMandants(response.data, me).find(row => String(row.id) === company);
        if (!mandant || !/^[1-9]\d*$/.test(id)) throw Error('Angebot nicht verfügbar.');
        setMandant(mandant.name);
        navigate('/temp-offers/' + id, { replace: true });
      }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [company, id, navigate]);
  return error ? <Alert severity="error">{error}</Alert> : <CircularProgress size={20} />;
}
