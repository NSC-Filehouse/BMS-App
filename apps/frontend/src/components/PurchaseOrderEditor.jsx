import React from 'react';
import ArticleText, { useArticleTexts } from './ArticleText.jsx';
import { Alert, Autocomplete, Box, Button, Card, CardContent, CircularProgress, IconButton, MenuItem, TextField, Typography } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import UndoIcon from '@mui/icons-material/Undo';
import PurchaseOrderSummary from './PurchaseOrderSummary.jsx';
import PurchaseOrderActions from './PurchaseOrderActions.jsx';
import AddIcon from '@mui/icons-material/Add';
import ContactCreateDialog from './ContactCreateDialog.jsx';
import { getSelectableContactRankings } from '../utils/contactRanking.js';
import { getMandant } from '../utils/mandant.js';
import PurchaseOrderDeliveryFields from './PurchaseOrderDeliveryFields.jsx';
import PurchaseDeliverySplitDialog from './PurchaseDeliverySplitDialog.jsx';
import { apiRequest } from '../api/client.js';
import { findDefaultIncoterm, findIncotermByCode } from '../utils/incoterm.js';
import { defaultPurchaseTruckLoad } from '../utils/purchaseDeliveries.js';
import { defaultPurchaseAmount, packagingKey, planPurchaseTruckLoads, purchaseMissingFields, purchaseFieldErrors } from '../utils/purchaseCart.js';
import { useI18n } from '../utils/i18n.jsx';

const formatDate = (value, lang) => value ? new Date(`${String(value).slice(0, 10)}T00:00:00Z`).toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '–';
const priceText = (value, locale) => value === null || value === undefined ? '–' : `${Number(value).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} €/t`;
const same = (a, b) => String(a || '').trim().toLocaleLowerCase('de-DE') === String(b || '').trim().toLocaleLowerCase('de-DE');

export default function PurchaseOrderEditor({ initialOrder, attachmentInputRef, isNew = false, onChange, onSave, onSend, savedForHandoff = false, onContinue, onDelete, saving, locked = false, linkedOrder = false, allowFirstPurchase = false, stockHint, fixedPosition = false, fixedQuantity = false, optionQuantityFields, supplierSelection }) {
  const { lang, t } = useI18n();
  const locale = lang === 'en' ? 'en-GB' : 'de-DE';
  const [order, setOrder] = React.useState(() => ({
    ...initialOrder, currency: initialOrder.currency || 'EUR',
    paymentConditionId: initialOrder.paymentConditionText ? initialOrder.paymentConditionId : null,
  }));
  const [options, setOptions] = React.useState({ packagingTypes: [], incoterms: [], warehouses: [] });
  const texts = useArticleTexts('temp-purchase-orders', order.positions, order.supplierId, order.supplierContactId);
  const [history, setHistory] = React.useState({});
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [splitDialogOpen, setSplitDialogOpen] = React.useState(false);
  const [splitLoadKg, setSplitLoadKg] = React.useState(null);
  const [splitAttempted, setSplitAttempted] = React.useState(false);
  const [paymentTexts, setPaymentTexts] = React.useState([]);
  const [paymentTextsLoading, setPaymentTextsLoading] = React.useState(false);
  const [paymentTextsError, setPaymentTextsError] = React.useState('');
  const isOptionPurchase = order.positions.some((position) => position.optionId != null);
  const [attempted, setAttempted] = React.useState(false);
  const [rejectedDeliveryDate, setRejectedDeliveryDate] = React.useState(null);
  const editorRef = React.useRef(null);
  const locationSignature = JSON.stringify([...new Set(order.positions.map((p) => p.articleIndex).filter(Boolean))].sort());
  const update = React.useCallback((fn) => setOrder((previous) => typeof fn === 'function' ? fn(previous) : { ...previous, ...fn }), []);
  React.useEffect(() => { onChange?.(order); }, [order, onChange]);

  const [contactDialogOpen, setContactDialogOpen] = React.useState(false);
  const foreignStock = initialOrder.positions?.[0]?.foreignStock;
  const sourceParam = foreignStock ? '&foreignStock=' + encodeURIComponent(typeof foreignStock === 'string' ? foreignStock : JSON.stringify(foreignStock)) : '';
  const optionsPath = `/purchase-order-options?supplierId=${encodeURIComponent(initialOrder.supplierId)}${sourceParam}`;

  React.useEffect(() => {
    let alive = true;
    setLoading(true);
    apiRequest(optionsPath).then((response) => {
      if (!alive) return;
      const data = response.data;
      setOptions(data);
      if (locked) return;
      update((previous) => {
        const original = [...new Set(previous.positions.map((p) => packagingKey(p.originalPackagingType)))];
        const sourcePackaging = isNew && sourceParam ? data.foreignStockPackagingType : '';
        const packageValue = previous.packagingType || (original.length === 1 ? original[0] : '') || sourcePackaging;
        const packaging = data.packagingTypes.find((p) => Number(previous.packagingTypeId) === p.id)
          || data.packagingTypes.find((p) => packageValue && p.aliases.some((alias) => packagingKey(alias) === packagingKey(packageValue)));
        const deliveryTermText = previous.deliveryTermText || (isOptionPurchase ? '' : data.defaults.deliveryTermText);
        const incoterm = data.incoterms.find((p) => Number(previous.deliveryTermId) === p.id)
          || data.incoterms.find((p) => same(p.text, deliveryTermText))
          || findIncotermByCode(data.incoterms, deliveryTermText)
          || (!previous.deliveryTermId ? findDefaultIncoterm(data.incoterms) : null);
        const useDefaultPayment = isNew && !previous.paymentConditionChanged;
        return { ...previous, supplierContactId: previous.supplierContactId ?? (isNew ? data.defaults.supplierContactId : null),
          paymentConditionId: useDefaultPayment
            ? (data.defaults.paymentConditionText ? data.defaults.paymentConditionId : null) : previous.paymentConditionId,
          paymentConditionText: useDefaultPayment ? data.defaults.paymentConditionText : previous.paymentConditionText,
          packagingTypeId: packaging?.id || '', packagingType: packaging?.text || '',
          positions: sourcePackaging ? previous.positions.map((position) => ({
            ...position, originalPackagingType: position.originalPackagingType || sourcePackaging,
          })) : previous.positions,
          deliveryTermId: incoterm?.id ?? previous.deliveryTermId ?? '',
          deliveryTermText: incoterm?.text || deliveryTermText || '',
        };
      });
    }).catch((e) => alive && setError(e.message)).finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [isNew, isOptionPurchase, lang, locked, optionsPath, sourceParam, update]);

  React.useEffect(() => {
    if (loading || locked) return;
    const controller = new AbortController();
    setPaymentTextsLoading(true);
    setPaymentTextsError('');
    apiRequest('/temp-orders/payment-texts', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setPaymentTexts(data || []); })
      .catch((cause) => { if (!controller.signal.aborted) setPaymentTextsError(cause.message); })
      .finally(() => { if (!controller.signal.aborted) setPaymentTextsLoading(false); });
    return () => controller.abort();
  }, [lang, loading, locked]);

  React.useEffect(() => {
    let alive = true;
    const ids = JSON.parse(locationSignature);
    const initialHistory = {};
    // The same latest-purchase record supplies both historical hints.
    Promise.all(ids.map(async (id) => {
      if(order.positions.some(p=>p.articleIndex===id && p.optionId!=null))return;
      try {
        const query = sourceParam ? '?' + sourceParam.slice(1) : '';
        const response = await apiRequest(`/customers/${encodeURIComponent(order.supplierId)}/procured-articles/${encodeURIComponent(id)}/purchase-defaults${query}`);
        initialHistory[id] = response.data.defaults;
      } catch (error) {
        if (error.code !== 'PURCHASE_ARTICLE_NOT_FOUND' || (!allowFirstPurchase && !order.positions.some((p) => p.articleIndex === id && p.firstPurchase))) throw error;
      }
    })).then(() => {
      if (!alive) return;
      setHistory(initialHistory);
      if (isNew && !locked) update((previous) => ({ ...previous, positions: previous.positions.map((p) => ({
        ...p, article: p.optionId!=null?p.article:initialHistory[p.articleIndex]?.article || p.article,
        masterArticleName: initialHistory[p.articleIndex]?.masterArticleName || p.masterArticleName,
      })) }));
    }).catch((e) => alive && setError(e.message));
    return () => { alive = false; };
  }, [isNew, locationSignature, order.supplierId, locked, allowFirstPurchase, sourceParam, update]);

  const patchPosition = (lineId, patch) => update((previous) => ({ ...previous, positions: previous.positions.map((p) => p.lineId === lineId ? { ...p, ...patch } : p) }));
  const missing = purchaseMissingFields(order);
  const fieldErrors = purchaseFieldErrors(order);
  const disabled = saving || locked;
  const selectedPackaging = options.packagingTypes.find(item => Number(order.packagingTypeId) === item.id);
  const packaging = selectedPackaging?.key || order.packagingType;
  const showTruckPlanning = !fixedPosition && Boolean(order.packagingTypeId && packaging);
  const loadKg = splitLoadKg?.loadingLocation === (order.loadingLocationText || order.optionLoadingLocationText)
    ? splitLoadKg?.value ?? defaultPurchaseTruckLoad(order, packaging) : defaultPurchaseTruckLoad(order, packaging);
  const truckPlan = showTruckPlanning ? planPurchaseTruckLoads(order.positions, packaging, loadKg) : null;
  const truckPositions = order.positions.filter(position => !position.skipTruckSplit);
  const truckEstimate = truckPositions.length === order.positions.length ? truckPlan?.count
    : truckPositions.length ? planPurchaseTruckLoads(truckPositions, packaging, loadKg)?.count : 0;
  const savedAttachments = order.attachments || [];
  const pendingAttachmentFiles = order.pendingAttachmentFiles || [];
  const removeAttachmentIds = order.removeAttachmentIds || [];
  const restoredFilesMissing = order.hadPendingAttachments && !pendingAttachmentFiles.length;
  const handleAttachmentPick = (event) => {
    const files = Array.from(event.target.files || []);
    if (files.length) update((previous) => ({ ...previous, hadPendingAttachments: false, pendingAttachmentFiles: [...(previous.pendingAttachmentFiles || []), ...files] }));
    event.target.value = '';
  };
  const contacts = options.defaults?.contacts || [];
  const selectContact = async (id) => {
    setContactDialogOpen(false);
    try {
      const { data } = await apiRequest(optionsPath);
      setOptions(data);
      const selected = data.defaults.contacts.find(item => String(item.id) === String(id));
      if (selected) update({ supplierContactId: selected.id, supplierContact: selected.name, supplierContactSelected: true });
    } catch (cause) { setError(cause.message); }
  };
  const removePosition = (lineId) => {
    if (disabled) return;
    if (order.positions.length === 1 && onDelete) { void onDelete(); return; }
    update((previous) => ({ ...previous, positions: previous.positions.filter((p) => p.lineId !== lineId) }));
  };
  const submit = async (action = onSave) => {
    setAttempted(true);
    if (!locked && missing.length) {
      requestAnimationFrame(() => editorRef.current?.querySelector('[aria-invalid="true"]')?.focus());
      return;
    }
    setRejectedDeliveryDate(null);
    const saveFailure = await action({ ...order, positions: order.positions.map(position => ({ ...position, ...texts.fields(position), reservedFor: '', comment: '' })) });
    const date = saveFailure?.payload?.error?.details?.date;
    if (saveFailure?.code === 'PURCHASE_DELIVERY_DATE_NON_WORKING' && date) {
      setRejectedDeliveryDate({ date, loadingLocationText: order.loadingLocationText });
    }
  };
  const canChangePositions = !disabled && !fixedPosition && !linkedOrder;
  const splitMissingFields = Object.entries({
    articleIndex: t('product_article'),
    amount: t('purchase_quantity_kg'),
    purchasePrice: t('purchase_price_input', { currency: order.currency }),
  }).filter(([field]) => fieldErrors.positions.some(errors => errors[field])).map(([, label]) => label);
  const splitFieldsMissing = fieldErrors.articleType || splitMissingFields.length > 0;
  const openSplitDialog = () => {
    if (!canChangePositions || !showTruckPlanning) return;
    if (splitFieldsMissing || !truckPlan) { setSplitAttempted(true); return; }
    setSplitAttempted(false);
    setSplitDialogOpen(true);
  };
  const resetPositions = () => {
    if (!canChangePositions || !order.positions.length) return;
    const first = order.positions[0];
    const optionLines = initialOrder.positions.filter(position => first.optionId != null
      && position.optionId === first.optionId && position.optionPositionId === first.optionPositionId);
    const optionAmount = optionLines.reduce((total, position) => total + Number(position.amount || 0), 0);
    update({ positions: [{ ...first,
      amount: first.optionId == null ? defaultPurchaseAmount(packaging) : first.optionDefaultAmount ?? (optionAmount || first.amount),
      amountTouched: first.optionId != null,
      skipTruckSplit: false,
      purchasePrice: first.optionId == null ? '' : first.optionDefaultPurchasePrice ?? optionLines[0]?.purchasePrice ?? '',
      requestedDeliveryDate: '', reservedFor: '', comment: '', availabilityNote: '',
    }] });
    setSplitAttempted(false);
    setSplitLoadKg(null);
    setAttempted(false);
    setRejectedDeliveryDate(null);
  };

  return <Box ref={editorRef} sx={{ display: 'grid', gap: 1.5, minWidth: 0, width: '100%', '& .MuiFormLabel-asterisk': { color: 'error.main' } }}>
    <input ref={attachmentInputRef} type="file" accept=".pdf,image/*,.heic,.heif" multiple hidden onChange={handleAttachmentPick} disabled={disabled} />
    {restoredFilesMissing && <Alert severity="info">{t('temp_order_draft_attachment_hint')}</Alert>}
    {error && <Alert severity="error">{error}</Alert>}
    <Card sx={{ minWidth: 0 }}><CardContent sx={{ display: 'grid', gap: 1, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0, mt: -0.5 }}>
        <Typography variant="body2" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>{t('temp_order_attachment_label')}</Typography>
        {savedAttachments.length || pendingAttachmentFiles.length ? (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, flex: 1 }}>
            {savedAttachments.map((attachment) => {
              const attachmentId = Number(attachment.id);
              const removed = removeAttachmentIds.includes(attachmentId);
              return <Box key={`saved-${attachment.id}`} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
                <Typography variant="body2" title={attachment.fileName} sx={{ minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: removed ? 'text.disabled' : 'text.primary', textDecoration: removed ? 'line-through' : 'none' }}>
                  {attachment.fileName}{removed ? ` (${t('temp_order_attachment_removed')})` : ''}
                </Typography>
                {!attachment.isOptionPdf && <IconButton size="small" disabled={disabled} color={removed ? 'primary' : 'error'} aria-label={removed ? t('undo_label') : t('delete_label')} onClick={() => update((previous) => ({ ...previous,
                  removeAttachmentIds: removed ? (previous.removeAttachmentIds || []).filter((value) => value !== attachmentId) : [...(previous.removeAttachmentIds || []), attachmentId],
                }))}>{removed ? <UndoIcon fontSize="small" /> : <DeleteOutlineIcon fontSize="small" />}</IconButton>}
              </Box>;
            })}
            {pendingAttachmentFiles.map((file, index) => <Box key={`pending-${index}-${file.name}`} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
              <Typography variant="body2" title={file.name} sx={{ minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</Typography>
              <IconButton size="small" color="error" disabled={disabled} aria-label={t('delete_label')} onClick={() => update((previous) => ({ ...previous, pendingAttachmentFiles: previous.pendingAttachmentFiles.filter((_, fileIndex) => fileIndex !== index) }))}><DeleteOutlineIcon fontSize="small" /></IconButton>
            </Box>)}
          </Box>
        ) : <Typography variant="body2" sx={{ color: 'text.secondary', minWidth: 0 }}>{t('temp_order_attachment_none')}</Typography>}
      </Box>
      <Typography variant="h6" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{order.supplierName || order.supplierId}</Typography>
      {supplierSelection}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
      <Autocomplete sx={{ flex: 1 }} options={contacts} value={contacts.find(item => String(item.id) === String(order.supplierContactId)) || null}
        disabled={disabled || loading} noOptionsText={t('purchase_no_contact')}
        getOptionLabel={item => item.name} isOptionEqualToValue={(a, b) => a.id === b.id}
        renderOption={(props, item) => <li {...props} key={item.id}>
          <Box sx={{ display: 'grid', minWidth: 0 }}>
            <Typography variant="body2">{item.name}</Typography>
            {item.position && <Typography variant="caption" color="text.secondary">{item.position}</Typography>}
          </Box>
        </li>}
        onChange={(_event, value) => update({ supplierContactId: value?.id ?? '', supplierContact: value?.name || '', supplierContactSelected: true })}
        renderInput={params=><TextField {...params} label={t('contact_label')} size="small" />} />
        {foreignStock && <IconButton size="small" color="primary" disabled={disabled || loading}
          aria-label={t('contact_create')} onClick={() => setContactDialogOpen(true)}><AddIcon /></IconButton>}
      </Box>
      {contactDialogOpen && <ContactCreateDialog customerId={order.supplierId} customerName={order.supplierName}
        mandant={getMandant()} rankings={getSelectableContactRankings(contacts)} onClose={() => setContactDialogOpen(false)}
        onCreated={selectContact} onExisting={selectContact} />}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }, gap: 1, minWidth: 0 }}>
        {locked ? <TextField label={t('payment_terms_label')} size="small" value={order.paymentConditionText || ''} InputProps={{ readOnly: true }} />
          : <TextField label={t('payment_terms_label')} select size="small" value={order.paymentConditionId || ''}
          disabled={disabled || loading || paymentTextsLoading || Boolean(paymentTextsError)}
          error={Boolean(paymentTextsError)} helperText={paymentTextsError || (!order.paymentConditionId && order.paymentConditionText)} onChange={(event) => {
            const selected = paymentTexts.find((entry) => entry.id === Number(event.target.value));
            if (selected) update({ paymentConditionId: selected.id, paymentConditionText: selected.text, paymentConditionChanged: true });
          }}>
          <MenuItem value="" disabled>{t('packaging_type_select')}</MenuItem>
          {order.paymentConditionId && !paymentTexts.some((entry) => entry.id === Number(order.paymentConditionId)) &&
            <MenuItem value={order.paymentConditionId} disabled>{order.paymentConditionText}</MenuItem>}
          {paymentTexts.map((entry) => <MenuItem key={entry.id} value={entry.id}>{entry.text}</MenuItem>)}
        </TextField>}
        <TextField label="Incoterm" required select size="small" error={attempted && fieldErrors.deliveryTermId} value={order.deliveryTermId || ''} disabled={disabled || loading} onChange={(e) => {
          const option = options.incoterms.find((p) => p.id === Number(e.target.value));
          update({ deliveryTermId: option?.id || '', deliveryTermText: option?.text || '',
            addressCustomerId: '', addressCustomerName: '', addressId: '', loadingLocationText: '',
            loadingLocationSource: '', loadingLocationChanged: false, loadingLocationCity: '', loadingLocationCountryCode: '' });
        }}><MenuItem value="" disabled>{t('packaging_type_select')}</MenuItem>
          {order.deliveryTermId && !options.incoterms.some(p=>String(p.id)===String(order.deliveryTermId)) &&
            <MenuItem value={order.deliveryTermId} disabled>{order.deliveryTermText || t('purchase_saved_incoterm')}</MenuItem>}
          {options.incoterms.map((p) => <MenuItem key={p.id} value={p.id}>{p.text}</MenuItem>)}</TextField>
        <PurchaseOrderDeliveryFields order={order} warehouses={options.warehouses || []} supplierAddress={options.supplierAddress} update={update}
          disabled={disabled || loading} attempted={attempted} defaultSupplierAddress={isNew && Boolean(foreignStock)} />
        <TextField label={lang === 'en' ? 'Reference' : 'Referenz'} size="small" value={order.reference || ''}
          onChange={event => update({ reference: event.target.value })} disabled={disabled} inputProps={{ maxLength: 100 }} />
        <TextField label={lang === 'en' ? 'Currency' : 'Währung'} size="small" select value={order.currency}
          onChange={event => update(previous => ({ ...previous, currency: event.target.value,
            positions: previous.positions.map(position => ({ ...position, purchasePrice: '' })) }))}
          disabled={disabled || linkedOrder}>
          <MenuItem value="EUR">EUR</MenuItem><MenuItem value="USD">USD</MenuItem>
        </TextField>
        <TextField label={t('packaging_type_label')} required select size="small" error={attempted && fieldErrors.packagingTypeId} value={order.packagingTypeId || ''} disabled={disabled || loading} onChange={(e) => {
          const option = options.packagingTypes.find((p) => p.id === Number(e.target.value));
          update((previous) => ({ ...previous, packagingTypeId: option?.id || '', packagingType: option?.text || '',
            positions: previous.positions.map((p) => isNew && !p.amountTouched && p.optionId==null ? { ...p, amount: defaultPurchaseAmount(option?.key || option?.text) } : p) }));
        }}><MenuItem value="" disabled>{t('packaging_type_select')}</MenuItem>
          {order.packagingTypeId && !options.packagingTypes.some(p=>String(p.id)===String(order.packagingTypeId)) &&
            <MenuItem value={order.packagingTypeId} disabled>{order.packagingType || t('purchase_saved_packaging')}</MenuItem>}
          {options.packagingTypes.map((p) => <MenuItem key={p.id} value={p.id}>{p.text}</MenuItem>)}</TextField>
      </Box>
      <TextField label={t('wpz_option_other')} multiline minRows={2} size="small" value={order.comment || ''} onChange={(e) => update({ comment: e.target.value })} disabled={disabled} />
    </CardContent></Card>
    {optionQuantityFields}
    <PurchaseOrderSummary positions={order.positions} currency={order.currency} truckEstimate={showTruckPlanning ? truckEstimate : undefined}
      actions={!fixedPosition && !linkedOrder && order.positions.length > 0 ? <Box sx={{ display: 'flex', gap: 0.5, ml: 'auto' }}>
        <Button color="error" size="small" disabled={!canChangePositions} onClick={resetPositions}
          sx={{ textTransform: 'none' }}>{t('purchase_reset_positions')}</Button>
        {showTruckPlanning && <Button size="small" disabled={!canChangePositions} onClick={openSplitDialog}>{t('purchase_truck_split')}</Button>}
      </Box> : undefined} />
    {splitAttempted && splitFieldsMissing && <Alert severity="error">{fieldErrors.articleType ? t('purchase_one_article_type')
      : t('purchase_truck_split_required', { fields: new Intl.ListFormat(locale).format(splitMissingFields) })}</Alert>}
    {splitAttempted && !splitFieldsMissing && !truckPlan && <Alert severity="error">{t('purchase_delivery_split_invalid_amount')}</Alert>}
    {texts.status}
    {order.positions.map((p, index) => {
      const last = history[p.articleIndex] || p;
      const priceHint = p.foreignStock ? options.foreignStockPrice : last.lastPurchasePrice;
      const errors = fieldErrors.positions[index];
      const deliveryDate = String(p.requestedDeliveryDate || '').slice(0, 10);
      const isRejectedDate = rejectedDeliveryDate?.date === deliveryDate
        && rejectedDeliveryDate.loadingLocationText === order.loadingLocationText;
      const showPositionErrors = attempted || splitAttempted;
      return <Card key={p.lineId} variant="outlined" sx={{ minWidth: 0, ...(showPositionErrors && (errors.articleIndex || fieldErrors.articleType) ? { borderColor: 'error.main' } : {}) }}><CardContent sx={{ display: 'grid', gap: 1, minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
          <Typography variant="subtitle1" title={p.article} sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{String(p.article || '').slice(0, 75)}</Typography>
          {!fixedPosition && <IconButton size="small" color="error" aria-label={t('purchase_remove_position')} disabled={disabled || linkedOrder} onClick={() => removePosition(p.lineId)}><DeleteOutlineIcon /></IconButton>}
        </Box>
        {p.optionId == null && (p.masterArticleName || last.masterArticleName) && !same(p.article, p.masterArticleName || last.masterArticleName) &&
          <Typography variant="caption" color="text.secondary" sx={{ mt: -0.75, overflowWrap: 'anywhere' }}>{t('purchase_internal_name')}: {p.masterArticleName || last.masterArticleName}</Typography>}
        <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{!isNew?`${t('product_article_index')}: ${p.articleIndex} · `:''}{t('original_packaging_type_label')}: {p.originalPackagingType || '–'}</Typography>
        <ArticleText {...texts.props(p)} disabled={disabled} onChange={patch => patchPosition(p.lineId, patch)} />
        {!isNew && p.optionId!=null && <Typography variant="caption" color="primary">{t('purchase_option_title')}{p.remainingKg!=null?` · ${t('purchase_available_at_selection')}: ${Number(p.remainingKg).toLocaleString(locale)} kg`:''}</Typography>}
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 1, alignItems: 'end' }}>
          <TextField label={t('purchase_quantity_kg')} required type="number" size="small" error={showPositionErrors && errors.amount} value={p.amount} onChange={(e) => patchPosition(p.lineId, { amount: e.target.value, amountTouched: true })} disabled={disabled || linkedOrder} InputProps={{ readOnly: fixedQuantity }} helperText={stockHint} inputProps={{ min: fixedPosition ? 1 : 0.001, step: fixedPosition ? 1 : 0.001 }} />
          <Box><Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
            {t(p.foreignStock ? 'purchase_current_vl_price' : 'purchase_last_price')}: {priceText(priceHint, locale)}
          </Typography>
            <TextField fullWidth label={t('purchase_price_input', { currency: order.currency })} required type="number" size="small" error={showPositionErrors && errors.purchasePrice} value={p.purchasePrice ?? ''} onChange={(e) => patchPosition(p.lineId, { purchasePrice: e.target.value })} disabled={disabled} inputProps={{ min: 0, step: 0.01 }} /></Box>
          <Box><Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>{t('purchase_last_delivery')}: {formatDate(last.lastDeliveryDate, lang)}</Typography>
            <TextField fullWidth label={t('purchase_delivery_date')} required type="date" size="small" error={isRejectedDate || (attempted && errors.requestedDeliveryDate)} value={deliveryDate} onChange={(e) => patchPosition(p.lineId, { requestedDeliveryDate: e.target.value })} disabled={disabled} InputLabelProps={{ shrink: true }} /></Box>
        </Box>
        <TextField label={t('purchase_availability_note')} size="small" value={p.availabilityNote || ''}
          onChange={event => patchPosition(p.lineId, { availabilityNote: event.target.value })} disabled={disabled} inputProps={{ maxLength: 255 }} />
      </CardContent></Card>;
    })}
    {splitDialogOpen && <PurchaseDeliverySplitDialog positions={order.positions} initialLoadKg={loadKg}
      onClose={() => setSplitDialogOpen(false)} onApply={(positions, loadKg) => {
        setSplitLoadKg({ value: loadKg, loadingLocation: order.loadingLocationText || order.optionLoadingLocationText });
        update({ positions });
        setSplitDialogOpen(false);
      }} />}
    {attempted && missing.length > 0 && <Alert severity="error">{fieldErrors.articleType ? t('purchase_one_article_type') : t('purchase_missing_fields')}</Alert>}
    <PurchaseOrderActions>
      {!onSend && <Button variant="outlined" onClick={onContinue} disabled={disabled}>{fixedPosition ? t('back_label') : t('cart_continue_shopping')}</Button>}
      <Button variant={onSend ? 'outlined' : 'contained'} onClick={() => submit()} disabled={saving || texts.pending || (!locked && (loading || Boolean(error)))}>{saving ? <CircularProgress size={20} /> : savedForHandoff ? t('purchase_continue_to_order') : locked ? t('purchase_retry_save') : onSend ? t('save_label') : isNew ? t('purchase_save_draft') : t('save_label')}</Button>
      {onSend && <Button variant="contained" onClick={() => submit(onSend)}
        disabled={saving || texts.pending || (!locked && (loading || Boolean(error)))}>{t('temp_order_send_to_bms')}</Button>}
      {onSend && <Button variant="outlined" onClick={onContinue} disabled={disabled}>{t('back_label')}</Button>}
      {!isNew && onDelete && <Button variant="outlined" color="error" onClick={onDelete} disabled={disabled}>{t('delete_label')}</Button>}
    </PurchaseOrderActions>
  </Box>;
}
