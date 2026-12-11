import React from 'react';
import DeliveryAddressDialog from './DeliveryAddressDialog.jsx';
import { apiRequest } from '../api/client.js';
import {
  buildDeliveryAddressDraft, deliveryAddressStorageKey, findExistingDeliveryAddress,
  keepDeliveryAddressPending, readDeliveryAddressPending, submitDeliveryAddress,
} from '../utils/deliveryAddressOperation.js';
import { useI18n } from '../utils/i18n.jsx';
import { getMandant } from '../utils/mandant.js';

export default function SupplierLoadingLocationDialog({ supplierId, supplierName, mandant, initialAddress, onClose, onAddress }) {
  const { t } = useI18n();
  const base = `/customers/${encodeURIComponent(supplierId)}/delivery-addresses`;
  const [context, setContext] = React.useState(null);
  const [countries, setCountries] = React.useState([]);
  const [draft, setDraft] = React.useState(() => buildDeliveryAddressDraft(initialAddress));
  const [pending, setPending] = React.useState(null);
  const [preview, setPreview] = React.useState(null);
  const [error, setError] = React.useState('');
  const [confirmed, setConfirmed] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [warningsAccepted, setWarningsAccepted] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const active = React.useRef(false);
  const busy = React.useRef(false);
  const countryCode = String(initialAddress?.countryCode || '').trim().toUpperCase();
  const storageKey = context ? deliveryAddressStorageKey(context.userId, mandant, supplierId) : '';
  const isCurrent = () => active.current && getMandant() === mandant;

  React.useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && getMandant() === mandant;
    Promise.all([
      apiRequest(`${base}/context`, { cache: 'no-store', signal: controller.signal }),
      apiRequest('/delivery-address-country-types', { signal: controller.signal }),
    ]).then(([{ data }, { data: entries }]) => {
      if (!current()) return;
      if (!Array.isArray(entries) || !entries.length) throw new Error(t('delivery_address_country_load_error'));
      const key = deliveryAddressStorageKey(data.userId, mandant, supplierId);
      const operation = data.pending || readDeliveryAddressPending(sessionStorage, key);
      setContext(data);
      setCountries(entries);
      if (operation) {
        setPending(operation);
        setDraft(buildDeliveryAddressDraft(operation.body));
        setConfirmed(operation.body.confirmed === true);
        setReason(operation.body.reason || '');
        setWarningsAccepted(operation.body.warningsAccepted === true);
        return;
      }
      const country = entries.find((entry) => countryCode === entry.id || countryCode === entry.isoAlpha2);
      if (country) setDraft((previous) => previous.countryId ? previous : { ...previous, countryId: String(country.id) });
    }).catch((failure) => { if (current()) setError(failure.message || t('delivery_address_load_error')); })
      .finally(() => { if (current()) setLoading(false); });
    return () => { active.current = false; controller.abort(); };
  }, [base, countryCode, mandant, supplierId, t]);

  const clearPending = () => {
    try { sessionStorage.removeItem(storageKey); } catch { /* Completed operations remain safe to replay. */ }
    setPending(null);
  };
  const selectAddress = (address) => {
    if (!isCurrent()) return;
    clearPending();
    onAddress(address);
  };
  const update = (field, value) => {
    setDraft((previous) => ({ ...previous, [field]: value }));
    setPreview(null); setError(''); setConfirmed(false); setReason(''); setWarningsAccepted(false);
  };
  const useExisting = async (candidate) => {
    if (busy.current || pending || !isCurrent()) return;
    busy.current = true; setSaving(true); setError('');
    try {
      const { data } = await apiRequest(base, { cache: 'no-store' });
      const address = findExistingDeliveryAddress(data, candidate, context.mandant);
      if (!address?.id || !address.text) throw new Error(t('delivery_address_load_error'));
      selectAddress(address);
    } catch (failure) { if (isCurrent()) setError(failure.message); }
    finally { busy.current = false; if (isCurrent()) setSaving(false); }
  };
  const submit = async (checkOnly = false) => {
    if (busy.current || !context || (!context.apiAvailable && !pending) || !isCurrent()) return;
    const body = { ...buildDeliveryAddressDraft(draft), confirmed, reason: reason.trim(), warningsAccepted };
    if (!pending) {
      if ([body.street, body.postalCode, body.city, body.countryId].some((value) => !value)) {
        setError(t('delivery_address_required_fields')); return;
      }
      if (!countries.some((country) => String(country.id) === body.countryId)) {
        setError(t('delivery_address_country_invalid')); return;
      }
    }
    busy.current = true; setSaving(true); setError('');
    try {
      await submitDeliveryAddress({ base, pending, body, checkOnly, writeEnabled: context.writeEnabled, storage: sessionStorage, storageKey }, {
        request: apiRequest, isCurrent, t, onPending: setPending, onAddress: selectAddress,
        onPreflight: (checked) => {
          setPreview(checked);
          if (checked?.ergebnis === 'ungueltig') {
            setError(checked.fehler?.map((entry) => entry.abhilfe || entry.nachricht || entry.code).join(' ') || t('delivery_address_create_failed'));
          }
        },
      });
    } catch (failure) {
      if (!isCurrent()) return;
      const problem = failure.payload?.error?.details?.problem;
      if (problem?.ergebnis || problem?.vorhanden || problem?.warnungen) {
        setPreview({ ...problem, ergebnis: problem.ergebnis || (problem.vorhanden ? 'dubletten' : 'ungueltig') });
      }
      if (!keepDeliveryAddressPending(failure)) {
        clearPending(); setConfirmed(false); setWarningsAccepted(false);
      }
      setError(failure.message || t('delivery_address_create_failed'));
    } finally { busy.current = false; if (isCurrent()) setSaving(false); }
  };

  return <DeliveryAddressDialog open title={t('purchase_new_loading_location')} ownerLabel={t('supplier_label')}
    ownerName={supplierName} context={context} pending={pending} preview={preview} error={error} saving={saving || loading}
    draft={draft} countries={countries} confirmed={confirmed} reason={reason} warningsAccepted={warningsAccepted}
    onClose={() => { if (!busy.current) onClose(); }} onChange={update} onExisting={useExisting}
    onConfirmDuplicate={setConfirmed} onReasonChange={setReason} onAcceptWarnings={setWarningsAccepted} onSubmit={submit} />;
}
