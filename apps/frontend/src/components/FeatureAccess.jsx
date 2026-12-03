import React from 'react';
import { Box, CircularProgress } from '@mui/material';
import { Navigate } from 'react-router-dom';
import { apiRequest } from '../api/client.js';
import { getMandant, subscribeMandant } from '../utils/mandant.js';

const noFeatures = { offers: false, offerToOrder: false, linkedProcurement: false, purchaseOrders: false, options: false, forecast: false, vlRedesign: false };
const pendingAccess = { loading: true, features: noFeatures };
const FeatureContext = React.createContext(pendingAccess);

export function FeatureProvider({ children }) {
  const mandant = React.useSyncExternalStore(subscribeMandant, getMandant);
  const [state, setState] = React.useState(pendingAccess);

  React.useEffect(() => {
    const controller = new AbortController();
    apiRequest('/me', { signal: controller.signal })
      .then((me) => {
        if (!controller.signal.aborted) setState({ mandant, loading: false, userId: me?.identityResolved ? me.userId : null, features: {
          offers: Boolean(me?.identityResolved && me?.features?.offers),
          offerToOrder: Boolean(me?.identityResolved && me?.features?.offerToOrder),
          linkedProcurement: Boolean(me?.identityResolved && me?.features?.linkedProcurement),
          purchaseOrders: Boolean(me?.identityResolved && me?.features?.purchaseOrders),
          options: Boolean(me?.identityResolved && me?.features?.options),
          forecast: Boolean(me?.identityResolved && me?.features?.forecast),
          vlRedesign: Boolean(me?.identityResolved && me?.features?.vlRedesign),
        } });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ mandant, loading: false, features: noFeatures });
      });
    return () => controller.abort();
  }, [mandant]);

  return <FeatureContext.Provider value={state.mandant === mandant ? state : pendingAccess}>{children}</FeatureContext.Provider>;
}

export function useFeatureAccess() {
  return React.useContext(FeatureContext);
}

export function FeatureGuard({ feature, children }) {
  const { loading, features } = useFeatureAccess();
  if (loading) return <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress /></Box>;
  if (!features[feature]) return <Navigate to="/customers" replace />;
  return children;
}
