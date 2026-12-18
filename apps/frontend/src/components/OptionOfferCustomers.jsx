import React from 'react';
import ArticleText, { useArticleTexts } from './ArticleText.jsx';
import {
  Alert, Box, Button, Card, CardContent, Checkbox, CircularProgress, Dialog,
  DialogActions, DialogContent, DialogTitle, Divider, IconButton, InputAdornment,
  MenuItem, Stack, Tab, Tabs, TextField, Tooltip, Typography,
} from '@mui/material';
import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutline';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import HourglassEmptyIcon from '@mui/icons-material/HourglassEmpty';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import MailOutlineIcon from '@mui/icons-material/MailOutline';
import SearchIcon from '@mui/icons-material/Search';
import { Link } from 'react-router-dom';
import { apiRequest } from '../api/client.js';
import { SEARCH_MIN } from '../config.js';
import { useI18n } from '../utils/i18n.jsx';
import { findDefaultIncoterm, findOptionOfferIncoterm, isFcaIncoterm } from '../utils/incoterm.js';
import { loadingLocationParts } from '../utils/loadingLocationDisplay.js';
import { isValidSalePrice } from '../utils/salePrice.js';
import { defaultOfferQuantityKg } from '../utils/offers.js';
import { hasRecordedOffer } from '../utils/optionDisplay.js';
import CompactAddressOption from './CompactAddressOption.jsx';
import LoadingLocationDialog from './LoadingLocationDialog.jsx';
import SaleMarginHint from './SaleMarginHint.jsx';
import OfferDurationField from './OfferDurationField.jsx';
import OfferMailEditor from './OfferMailEditor.jsx';
import { useTempOfferPreview } from './useTempOfferPreview.jsx';

const emptyDraft = Object.freeze({});

function selectedContact(draft) {
  const contacts = draft.contacts || [];
  if (draft.contactId != null) return contacts.find(contact => contact.id === draft.contactId);
  return [1, 2, 3].map(rank => contacts.find(contact => contact.ranking === rank)).find(Boolean)
    ?? (contacts.length === 1 ? contacts[0] : undefined);
}

function offerValues(customerId, draft, defaultTerm, incoterms, loadingLocation, duration) {
  const term = draft.incotermId == null ? defaultTerm : incoterms.find(option => option.id === draft.incotermId);
  const contact = selectedContact(draft);
  return {
    ...(duration && {
      durationWorkdays: draft.durationWorkdays, durationUntil: draft.durationUntil,
    }),
    customerId, contactId: contact?.id, hasEmail: Boolean(contact?.hasEmail),
    mailText: draft.mailText,
    salePrice: draft.salePrice ?? '', quantityKg: draft.quantityKg ?? defaultOfferQuantityKg,
    incotermId: term?.id, isFca: isFcaIncoterm(term?.text),
    pickup: isFcaIncoterm(term?.text) ? (draft.pickup ?? loadingLocation ?? '') : '',
  };
}

function validQuantity(value, maxQuantity) {
  const quantity = Number(value);
  return Number.isFinite(quantity) && quantity > 0 && (maxQuantity == null || quantity <= maxQuantity)
    && Math.abs(quantity * 1000 - Math.round(quantity * 1000)) < 0.00001;
}

function isValidOffer(values, maxQuantity) {
  return values.contactId && values.hasEmail && isValidSalePrice(values.salePrice) && validQuantity(values.quantityKg, maxQuantity)
    && values.incotermId && (!values.isFca || Boolean(values.pickup.trim()));
}

function PickupFields({ draft, loadingLocation, pickupLocations, pickup, update }) {
  const { t } = useI18n();
  const [adding, setAdding] = React.useState(false);
  const locations = [...new Set([loadingLocation, ...pickupLocations, draft.newLocation].filter(Boolean))];
  const address = locations.includes(pickup) && !draft.manualPickup ? pickup : '';
  return <Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center">
      <TextField select size="small" fullWidth label={t('pickup_address_label')} value={address}
        InputLabelProps={{ shrink: true }}
        SelectProps={{ displayEmpty: true, classes: { select: 'address-select' },
          MenuProps: { MenuListProps: { className: 'address-select-list' } },
          renderValue: value => value
          ? <CompactAddressOption {...loadingLocationParts(value)} /> : t('option_offer_enter_pickup') }}
        onChange={event => update({ pickup: event.target.value, manualPickup: !event.target.value })}
      >
        <MenuItem value="">{t('option_offer_enter_pickup')}</MenuItem>
        {locations.map(location => <MenuItem key={location} value={location}>
          <CompactAddressOption {...loadingLocationParts(location)} />
        </MenuItem>)}
      </TextField>
      <Tooltip title={t('purchase_add_loading_location')}>
        <IconButton color="primary" onClick={() => setAdding(true)} aria-label={t('purchase_add_loading_location')}>
          <AddCircleOutlineIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Stack>
    {!address && <TextField size="small" required label={t('option_offer_pickup_place')} value={pickup}
      onChange={event => update({ pickup: event.target.value, manualPickup: true })} inputProps={{ maxLength: 1000 }} />}
    {adding && <LoadingLocationDialog onClose={() => setAdding(false)} onConfirm={location => {
      update({ pickup: location, newLocation: location, manualPickup: false });
      setAdding(false);
    }} />}
  </Stack>;
}

function OfferCustomerFields({ customer, draft, values, textProps, duration, incoterms, loadingLocation, pickupLocations, updateDraft, costPrice, maxQuantity, previousPrice, contactsEndpoint }) {
  const { t, lang } = useI18n();
  const [contactError, setContactError] = React.useState('');
  const update = patch => updateDraft(customer.id, patch);

  React.useEffect(() => {
    const controller = new AbortController();
    apiRequest(contactsEndpoint || `/customers/${encodeURIComponent(customer.id)}/order-contacts`, { signal: controller.signal })
      .then(response => {
        if (!controller.signal.aborted) updateDraft(customer.id, { contacts: response.data });
      })
      .catch(error => {
        if (!controller.signal.aborted) setContactError(error.message || t('loading_error'));
      });
    return () => controller.abort();
  }, [customer.id, t, updateDraft, contactsEndpoint]);

  const quantityInvalid = !validQuantity(values.quantityKg, maxQuantity);
  const priceInvalid = values.salePrice !== '' && !isValidSalePrice(values.salePrice);
  const locale = lang === 'en' ? 'en-GB' : 'de-DE';
  const costHint = costPrice == null ? '' : new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(costPrice);

  return <Stack spacing={1.25}>
    <Typography component="h3" variant="subtitle2">{customer.name}</Typography>
    {textProps && <ArticleText {...textProps} onChange={update} />}
    {contactError && <Alert severity="error">{contactError}</Alert>}
    <TextField
      select size="small" fullWidth label={t('contact_label')} value={values.contactId ?? ''}
      InputLabelProps={{ shrink: true }} disabled={!draft.contacts?.length}
      onChange={event => update({ contactId: event.target.value, mailText: undefined })}
      helperText={values.contactId && !values.hasEmail ? t('option_offer_no_email')
        : draft.contacts?.length === 0 ? t('option_offer_no_contacts') : undefined}
      FormHelperTextProps={values.contactId && !values.hasEmail ? { sx: { color: 'error.main' } } : undefined}
    >
      <MenuItem value="">{t('contact_select')}</MenuItem>
      {draft.contacts?.map(contact => (
        <MenuItem key={contact.id} value={contact.id}>
          <Box>
            <Typography variant="body2">{contact.name}</Typography>
            {(contact.ranking || contact.position) && (
              <Typography variant="caption" color="text.secondary">
                {[contact.ranking && t('contact_rank_value', { rank: contact.ranking }), contact.position].filter(Boolean).join(' · ')}
              </Typography>
            )}
          </Box>
        </MenuItem>
      ))}
    </TextField>
    {duration && <OfferDurationField options={duration} value={values} size="small" onChange={update} />}
    <Stack direction="row" spacing={1}>
      <TextField fullWidth required size="small" type="number" label={t('order_sale_price_per_tonne')} value={values.salePrice}
        InputLabelProps={{ shrink: true }} placeholder={costHint}
        onChange={event => update({ salePrice: event.target.value })} inputProps={{ min: 0, step: '0.0001' }}
        sx={{ '& input::placeholder': { opacity: 1, color: 'text.disabled' } }}
        InputProps={{ endAdornment: previousPrice !== undefined && (
          <InputAdornment position="end"><Tooltip title={t('option_offer_copy_price')}>
            <span><IconButton size="small" aria-label={t('option_offer_copy_price')} disabled={!isValidSalePrice(previousPrice)}
              onClick={() => update({ salePrice: previousPrice })}>
              <ContentCopyIcon fontSize="small" />
            </IconButton></span>
          </Tooltip></InputAdornment>
        ) }}
        error={priceInvalid} helperText={priceInvalid ? t('validation_sale_price_nonnegative') : undefined}
      />
      <TextField fullWidth required size="small" type="number" label={t('option_offer_quantity_kg')} value={values.quantityKg}
        InputLabelProps={{ shrink: true }} inputProps={{ min: 0.001, max: maxQuantity ?? undefined, step: '0.001' }}
        onChange={event => update({ quantityKg: event.target.value })} error={quantityInvalid}
        helperText={quantityInvalid && maxQuantity != null
          ? t('option_offer_available_kg', { amount: maxQuantity.toLocaleString(locale) }) : undefined}
      />
    </Stack>
    <SaleMarginHint amountInKg={values.quantityKg} salePrice={values.salePrice} costPrice={costPrice} />
    <TextField select size="small" fullWidth label={t('incoterm_label')} value={values.incotermId ?? ''}
      InputLabelProps={{ shrink: true }}
      disabled={!incoterms.length} onChange={event => update({ incotermId: event.target.value })}
    >
      {!values.incotermId && <MenuItem value="" disabled>{t('incoterm_label')}</MenuItem>}
      {incoterms.map(term => <MenuItem key={term.id} value={term.id}>{term.text}</MenuItem>)}
    </TextField>
    {values.isFca && <PickupFields draft={draft} loadingLocation={loadingLocation} pickupLocations={pickupLocations}
      pickup={values.pickup} update={update} />}
  </Stack>;
}

function OptionOfferDialog({ customers, position, duration, loadingLocation, endpoint, query, stock, sendEnabled, onQueued, onClose }) {
  const { t } = useI18n();
  const titleId = React.useId();
  const [incoterms, setIncoterms] = React.useState([]);
  const [packagingTypes, setPackagingTypes] = React.useState([]);
  const [selectedPackagingId, setSelectedPackagingId] = React.useState(null);
  const [pickupLocations, setPickupLocations] = React.useState(null);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [drafts, setDrafts] = React.useState({});
  const costPrice = !position.priceNeedsReview && Number.isFinite(position.pricePerTonne) ? position.pricePerTonne : null;
  const maxQuantity = stock && Number.isFinite(position.remainingKg) ? position.remainingKg : null;
  const defaultTerm = findOptionOfferIncoterm(incoterms) || findDefaultIncoterm(incoterms);
  const sourcePackaging = String(position.positionPackaging || '').trim().toLowerCase();
  const defaultPackaging = packagingTypes.find(type => type.id === Number(position.packagingTypeId))
    || packagingTypes.find(type => type.aliases.some(alias => alias.toLowerCase() === sourcePackaging));
  const packagingId = selectedPackagingId ?? defaultPackaging?.id ?? '';
  const values = customers.map(customer => offerValues(customer.id, {
    quantityKg: stock && maxQuantity > 0 ? String(Math.min(Number(defaultOfferQuantityKg), maxQuantity)) : undefined,
    ...duration?.initial,
    ...drafts[customer.id],
  }, defaultTerm, incoterms, loadingLocation, duration));
  const needsPickup = values.some(row => row.isFca);
  const batch = String(position.batchNo ?? '').trim();
  const lines = position.articleIndex ? values.map(row => {
    const draft = drafts[row.customerId];
    return {
      articleIndex: position.articleIndex, textCustomerId: row.customerId, textContactId: row.contactId,
      articleText: draft?.articleText ?? (batch ? 'Charge ' + batch : undefined),
      articleTextOriginal: draft?.articleTextOriginal,
    };
  }) : [];
  const texts = useArticleTexts('temp-offers', lines);
  const canSend = sendEnabled && !busy && !texts.pending && packagingId && values.every(row => isValidOffer(row, maxQuantity));
  const payload = { packagingId, customers: values.map((value, i) =>
    lines[i] ? { ...value, ...texts.fields(lines[i]) } : value) };

  const updateDraft = React.useCallback((id, patch) => setDrafts(previous => ({
    ...previous, [id]: { ...previous[id], ...patch },
  })), []);

  React.useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      apiRequest('/temp-orders/incoterms', { signal: controller.signal }),
      apiRequest('/temp-orders/packaging-types', { signal: controller.signal }),
    ])
      .then(([terms, packaging]) => {
        if (controller.signal.aborted) return;
        setIncoterms(terms.data);
        setPackagingTypes(packaging.data);
      })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message || t('loading_error')); });
    return () => controller.abort();
  }, [t]);

  React.useEffect(() => {
    if (!needsPickup || pickupLocations !== null) return undefined;
    const controller = new AbortController();
    apiRequest(`${endpoint}/pickup-locations${query}`, { signal: controller.signal })
      .then(response => { if (!controller.signal.aborted) setPickupLocations(response.data); })
      .catch(cause => {
        if (controller.signal.aborted) return;
        setPickupLocations([]);
        setError(cause.message || t('loading_error'));
      });
    return () => controller.abort();
  }, [endpoint, query, needsPickup, pickupLocations, t]);

  async function send() {
    setBusy(true);
    setError('');
    try {
      const response = await apiRequest(`${endpoint}/send${query}`, {
        method: 'POST', body: JSON.stringify(payload),
      });
      onQueued(response.data.customers);
      onClose();
    } catch (cause) {
      setError(cause.message);
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby={titleId}>
    <DialogTitle id={titleId}>{t('option_offer_dialog')}</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={2} divider={<Divider />}>
        {error && <Alert severity="error">{error}</Alert>}
        <TextField select size="small" fullWidth required label={t('packaging_type_label')} value={packagingId}
          InputLabelProps={{ shrink: true }} disabled={!packagingTypes.length || busy}
          onChange={event => setSelectedPackagingId(event.target.value)}>
          <MenuItem value="" disabled>{t('packaging_type_select')}</MenuItem>
          {packagingTypes.map(type => <MenuItem key={type.id} value={type.id}>{type.text}</MenuItem>)}
        </TextField>
        {texts.status}
        {customers.map((customer, index) => (
          <OfferCustomerFields key={customer.id} customer={customer} draft={drafts[customer.id] ?? emptyDraft}
            values={values[index]} duration={duration} incoterms={incoterms} loadingLocation={loadingLocation} updateDraft={updateDraft}
            pickupLocations={pickupLocations ?? []} costPrice={costPrice} maxQuantity={maxQuantity}
            textProps={lines[index] && { ...texts.props(lines[index]), disabled: busy }}
            previousPrice={values[index - 1]?.salePrice}
            contactsEndpoint={stock ? `${endpoint}/contacts/${encodeURIComponent(customer.id)}${query}` : undefined} />
        ))}
      </Stack>
    </DialogContent>
    <OfferMailEditor path={`${endpoint}/mail-preview${query}`} payload={payload} disabled={!canSend}
      onApply={mails => mails.forEach(({ customerId, mailText }) => updateDraft(customerId, { mailText }))} />
    <DialogActions>
      <Button onClick={onClose} disabled={busy}>{t('back_label')}</Button>
      <Button variant="contained" onClick={send} disabled={!canSend}>
        {t('option_offer_send')}
      </Button>
    </DialogActions>
  </Dialog>;
}

export default function OptionOfferCustomers({ customers, salesFilter, position, duration, loadingLocation, loading, error, endpoint, query = '', stock = false, readOnly = false, newCustomersEnabled = false, returnTo, sendEnabled, onQueued }) {
  const { t, lang } = useI18n();
  const titleId = React.useId();
  const [tab, setTab] = React.useState('buyers');
  const [selection, setSelection] = React.useState([]);
  const [salesCode, setSalesCode] = React.useState('');
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [newCustomerInput, setNewCustomerInput] = React.useState('');
  const [newRecipients, setNewRecipients] = React.useState([]);
  const newCustomerField = React.useRef(null);
  const [searchResult, setSearchResult] = React.useState(null);
  const [searchRevision, setSearchRevision] = React.useState(0);
  const { openOffer, error: offerOpenError, dialog: offerPreview } = useTempOfferPreview(returnTo);

  const showTabs = newCustomersEnabled && !readOnly;
  const searching = showTabs && tab === 'new';
  const searchTerm = newCustomerInput.trim();
  const searchParams = new URLSearchParams(query);
  searchParams.set('q', searchTerm);
  const searchPath = searching && searchTerm.length >= SEARCH_MIN ? `${endpoint}/new-customers?${searchParams}` : null;
  const currentSearch = searchPath && searchResult?.path === searchPath ? searchResult : null;
  const searchLoading = Boolean(searchPath && !currentSearch);
  const isLoading = searching ? searchLoading : loading;
  const currentError = searching ? currentSearch?.error : error;
  const dialogParams = new URLSearchParams(query);
  dialogParams.set('newCustomers', '1');

  React.useEffect(() => {
    if (!searchPath) return undefined;
    const controller = new AbortController();
    apiRequest(searchPath, { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setSearchResult({ path: searchPath, customers: data });
      })
      .catch(cause => {
        if (!controller.signal.aborted) setSearchResult({ path: searchPath, error: cause.message || t('loading_error') });
      });
    return () => controller.abort();
  }, [searchPath, searchRevision, t]);

  React.useEffect(() => {
    if (!currentSearch?.customers?.some(customer => customer.queued || customer.sent)) return undefined;
    const timer = window.setTimeout(() => setSearchRevision(value => value + 1), 15000);
    return () => window.clearTimeout(timer);
  }, [currentSearch]);

  const customerSalesCodes = customer => customer.assignments?.map(assignment => assignment.salesCode) ?? [customer.salesCode];
  const salesCodes = [...new Set(customers.flatMap(customerSalesCodes).filter(Boolean))].sort();
  const filter = salesFilter?.enabled && salesCodes.includes(salesCode) ? salesCode : '';
  const visible = searching ? currentSearch?.customers ?? [] : customers.filter(customer =>
    (!loading && !error || !stock && hasRecordedOffer(customer))
    && (!filter || customerSalesCodes(customer).includes(filter) || !stock && hasRecordedOffer(customer)));
  if (!searching && !stock) visible.sort((a, b) => a.name.localeCompare(b.name, lang));
  const isOfferable = customer => !customer.readOnly && !customer.sent && !customer.queued && !customer.offerStatus && !customer.offerCreated;
  const canSelect = customer => !isLoading && !currentError && isOfferable(customer);
  const recipientIds = new Set(newRecipients.map(customer => customer.id));
  const chosen = searching ? newRecipients : visible.filter(customer => canSelect(customer) && selection.includes(customer.id));

  function changeNewCustomerInput(value) {
    setNewCustomerInput(value);
    if (value.trim() !== searchTerm) setSearchResult(null);
  }

  function toggleNewRecipient(customer, checked) {
    setNewRecipients(previous => {
      if (!checked) return previous.filter(row => row.id !== customer.id);
      return previous.some(row => row.id === customer.id) ? previous : [...previous, customer];
    });
    if (checked) {
      changeNewCustomerInput('');
      newCustomerField.current?.focus();
    }
  }

  function renderCustomerLabel(customer) {
    return <>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{customer.name}</Typography>
      {customer.hasPurchasedArticle && <Typography color="text.secondary" sx={{ fontSize: '0.65rem', lineHeight: 1.2 }}>
        {t('option_offer_has_purchased_article')}
      </Typography>}
      {customer.location && <Typography variant="caption" color="text.secondary">{customer.location}</Typography>}
    </>;
  }

  function offersQueued(ids) {
    if (searching) {
      setSearchResult(previous => previous?.path === searchPath && previous.customers ? {
        ...previous, customers: previous.customers.map(customer => ids.includes(customer.id)
          ? { ...customer, queued: true, failed: false } : customer),
      } : previous);
      setNewRecipients(previous => previous.filter(customer => !ids.includes(customer.id)));
    }
    onQueued(ids);
  }

  return <Card component="section" aria-labelledby={titleId} sx={{ mb: 1.5 }}>
    <CardContent sx={{ '&:last-child': { pb: 1.5 } }}>
      <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center" sx={{ mb: 0.5 }}>
        <Typography id={titleId} variant="subtitle1" component="h2">{t(searching ? 'option_offer_new_customers' : 'option_offer_customers')}</Typography>
        {!readOnly && <IconButton color="primary" aria-label={t('option_offer_open')} disabled={!chosen.length} onClick={() => setDialogOpen(true)}>
          <MailOutlineIcon sx={{ fontSize: 26 }} />
        </IconButton>}
      </Stack>
      {showTabs && <Tabs value={tab} variant="fullWidth" sx={{ mb: 1.5 }} aria-label={t('option_offer_recipient_tabs')}
        onChange={(_, value) => { setTab(value); setDialogOpen(false); }}>
        <Tab value="buyers" id={`${titleId}-buyers`} aria-controls={`${titleId}-panel`} label={t('option_offer_existing_customers')} sx={{ textTransform: 'none' }} />
        <Tab value="new" id={`${titleId}-new`} aria-controls={`${titleId}-panel`} label={t('option_offer_new_customers')} sx={{ textTransform: 'none' }} />
      </Tabs>}
      <Box id={showTabs ? `${titleId}-panel` : undefined} role={showTabs ? 'tabpanel' : undefined}
        aria-labelledby={showTabs ? `${titleId}-${tab}` : undefined}>
      {searching && <TextField size="small" fullWidth inputRef={newCustomerField} label={t('customers_search')} value={newCustomerInput}
        helperText={searchTerm.length < SEARCH_MIN ? t('option_offer_new_search_minimum') : undefined}
        inputProps={{ maxLength: 160 }}
        InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon sx={{ opacity: 0.6 }} /></InputAdornment> }}
        onChange={event => changeNewCustomerInput(event.target.value)} sx={{ mb: 1 }} />}
      {!searching && salesFilter?.enabled && <TextField select size="small" label={t('option_offer_sales_filter')} value={filter}
        InputLabelProps={{ shrink: true }}
        SelectProps={{ displayEmpty: true }}
        onChange={event => { setSalesCode(event.target.value); setSelection([]); }}
        sx={{ mb: 1, minWidth: 130 }}>
        <MenuItem value="">{t('option_offer_all_sales')}</MenuItem>
        {salesCodes.map(code => <MenuItem key={code} value={code}>{code}</MenuItem>)}
      </TextField>}
      {isLoading && <CircularProgress size={20} />}
      {currentError && <Alert severity="error">{currentError}</Alert>}
      {offerOpenError && <Alert severity="error">{offerOpenError}</Alert>}
      {visible.length ? (
        <Stack component="ul" divider={<Divider component="li" />} sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {visible.map(customer => {
            const status = customer.customerAccepted ? { Icon: CheckIcon, color: 'success', label: 'offer_reply_accepted' }
              : customer.orderConfirmed ? { Icon: CheckIcon, color: 'success', label: 'temp_offer_status_converted' }
              : customer.offerStatus === 5 ? { Icon: CloseIcon, color: 'error', label: 'temp_offer_status_not_interested' }
              : customer.sent || customer.queued || customer.offerStatus === 4 ? { Icon: HourglassEmptyIcon, color: 'primary', label: customer.queued ? 'option_offer_queued' : 'option_offer_sent' }
              : null;
            const statusIcon = status && <Tooltip title={t(status.label)}>
              <Box sx={{ width: 40, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
                <status.Icon color={status.color} fontSize="small" titleAccess={t(status.label)} />
              </Box>
            </Tooltip>;
            return <Box component="li" key={customer.id}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 40 }}>
                {statusIcon}
                {!readOnly && !status && <Checkbox size="small" disabled={!canSelect(customer)}
                  checked={searching ? recipientIds.has(customer.id) : canSelect(customer) && selection.includes(customer.id)}
                  inputProps={{ 'aria-label': t('option_offer_select_customer', { name: customer.name }) }}
                  onChange={event => {
                    const checked = event.target.checked;
                    if (searching) toggleNewRecipient(customer, checked);
                    else setSelection(previous => checked ? [...previous, customer.id] : previous.filter(id => id !== customer.id));
                  }}
                />}
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  {renderCustomerLabel(customer)}
                  {((!stock && customer.offerId) || customer.assignments?.length || customer.salesCode) ? (
                    <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 0.75 }}>
                      {!stock && customer.offerId && <Typography component={Link} variant="caption" color="primary.main"
                        to={`/temp-offers/${customer.offerId}`} state={{ returnTo }} onClick={event => openOffer(event, customer.offerId)}>
                        {t('option_offer_id_link', { id: customer.offerId })}
                      </Typography>}
                      {(customer.assignments?.length || customer.salesCode) ? <Typography sx={{ fontSize: '0.65rem', color: 'text.secondary', lineHeight: 1.2 }}>
                        {customer.assignments?.map(({ salesCode, mandant }) => `${salesCode}(${mandant})`).join(' ') ?? customer.salesCode}
                      </Typography> : null}
                    </Box>
                  ) : null}
                  {!stock && !status && customer.failed && <Typography variant="caption" color="error.main">{t('option_offer_failed')}</Typography>}
                </Box>
                {stock && !status && customer.failed && <Typography variant="caption" color="error.main">{t('option_offer_failed')}</Typography>}
              </Box>
            </Box>;
          })}
        </Stack>
      ) : !isLoading && !currentError && (!searching || currentSearch) && <Typography variant="body2" color="text.secondary">
        {t(searching ? 'customers_search_empty' : 'option_offer_no_customers')}
      </Typography>}
      {searching && newRecipients.length > 0 && <Box sx={{ mt: 1.5 }}>
        <Typography variant="subtitle2" component="h3" id={`${titleId}-recipients`}>{t('option_offer_recipients')}</Typography>
        <Stack component="ul" aria-labelledby={`${titleId}-recipients`} divider={<Divider component="li" />} sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {newRecipients.map(customer => <Stack key={customer.id} component="li" direction="row" alignItems="center"
            justifyContent="space-between" spacing={1} sx={{ minHeight: 40 }}>
            <Box sx={{ minWidth: 0, py: 0.5 }}>
              {renderCustomerLabel(customer)}
            </Box>
            <IconButton size="small" aria-label={t('option_offer_remove_recipient', { name: customer.name })}
              onClick={() => toggleNewRecipient(customer, false)}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Stack>)}
        </Stack>
      </Box>}
      </Box>
      {!readOnly && dialogOpen && chosen.length > 0 && <OptionOfferDialog
        customers={chosen} position={position} duration={duration} loadingLocation={loadingLocation} endpoint={endpoint}
        query={searching ? `?${dialogParams}` : query} stock={stock}
        sendEnabled={sendEnabled} onQueued={offersQueued} onClose={() => setDialogOpen(false)}
      />}
      {offerPreview}
    </CardContent>
  </Card>;
}
