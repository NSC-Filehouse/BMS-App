import React from 'react';
import { Box, CircularProgress } from '@mui/material';
import { Navigate } from 'react-router-dom';
import { apiRequest, RETRY_API_READ } from '../api/client.js';
import { getMandant, subscribeMandant } from '../utils/mandant.js';

const noFeatures = { offers: false, offerToOrder: false, linkedProcurement: false, purchaseOrders: false, options: false, forecast: false };
const pendingAccess = { loading: true, features: noFeatures };
const FeatureContext = React.createContext(pendingAccess);

export function FeatureProvider({ children }) {
  const mandant = React.useSyncExternalStore(subscribeMandant, getMandant);
  const [attempt, setAttempt] = React.useState(0);
  const [state, setState] = React.useState(pendingAccess);

  React.useEffect(() => {
    if (!state.unavailable) return;
    const retry = () => setAttempt((previous) => previous + 1);
    window.addEventListener(RETRY_API_READ, retry);
    return () => window.removeEventListener(RETRY_API_READ, retry);
  }, [state.unavailable]);

  React.useEffect(() => {
    const controller = new AbortController();
    apiRequest('/me', { signal: controller.signal })
      .then((me) => {
        if (!controller.signal.aborted) setState({ mandant, loading: false, userId: me?.identityResolved ? me.userId : null, features: {
          offers: Boolean(me?.identityResolved && me?.features?.offers),
          offerToOrder: Boolean(me?.identityResolved && me?.features?.offerToOrder),
          foreignStockPurchase: Boolean(me?.identityResolved && me?.features?.foreignStockPurchase),
          linkedProcurement: Boolean(me?.identityResolved && me?.features?.linkedProcurement),
          purchaseOrders: Boolean(me?.identityResolved && me?.features?.purchaseOrders),
          optionReview: Boolean(me?.identityResolved && me?.features?.optionReview),
          options: Boolean(me?.identityResolved && me?.features?.options),
          forecast: Boolean(me?.identityResolved && me?.features?.forecast),
        } });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setState({
          mandant, loading: false, features: noFeatures, unavailable: !error.status || error.status >= 500 || error.status === 200 || error.code === 'AUTH_REQUIRED',
        });
      });
    return () => controller.abort();
  }, [mandant, attempt]);

  return <FeatureContext.Provider value={state.mandant === mandant ? state : pendingAccess}>{children}</FeatureContext.Provider>;
}

export function useFeatureAccess() {
  return React.useContext(FeatureContext);
}

export function FeatureGuard({ feature, children }) {
  const { loading, features, unavailable } = useFeatureAccess();
  if (unavailable) return null;
  if (loading) return <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress /></Box>;
  if (!features[feature]) return <Navigate to="/customers" replace />;
  return children;
}
