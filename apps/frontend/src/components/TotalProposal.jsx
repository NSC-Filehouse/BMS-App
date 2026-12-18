import React from 'react';
import { Alert, Box, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { apiRequest } from '../api/client.js';
import { useI18n } from '../utils/i18n.jsx';
import { createCustomerOperationId } from '../utils/customerCreation.js';

const decimal = text => /^\d+([.,]\d+)?$/.test(text.trim()) ? Number(text.trim().replace(',', '.')) : null;

export default function TotalProposal({ offer, position }) {
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  return <>
    <Button variant="outlined" onClick={() => setOpen(true)}>{t('total_proposal')}</Button>
    {open && <ProposalDialog offer={offer} position={position} close={() => setOpen(false)} />}
  </>;
}

function ProposalDialog({ offer, position, close }) {
  const { t, lang } = useI18n();
  const endpoint = '/options/' + offer.id + '/total-proposal';
  const [data, setData] = React.useState(null);
  const [draft, setDraft] = React.useState(null);
  const [review, setReview] = React.useState(null);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [submitted, setSubmitted] = React.useState(false);
  const [requestId] = React.useState(() => createCustomerOperationId());
  const locale = lang === 'en' ? 'en-GB' : 'de-DE';
  const number = value => value.toLocaleString(locale);
  const money = value => value.toLocaleString(locale, { style: 'currency', currency: 'EUR' });
  const update = patch => { setError(''); setDraft(current => ({ ...current, ...patch })); };
  const updateLine = (index, patch) => update({ lines: draft.lines.map((line, i) => i === index ? { ...line, ...patch } : line) });

  React.useEffect(() => {
    const controller = new AbortController();
    apiRequest(endpoint, { signal: controller.signal }).then(({ data: source }) => {
      if (controller.signal.aborted) return;
      setDraft({
        version: source.version, incoterm: source.incoterm, destination: source.destination, date: '', comment: '',
        lines: source.lines.map(line => ({
          item: line.item, selected: line.batch === position.batchNo && line.remainingKg > 0,
          kg: String(line.remainingKg), price: String(line.price),
        })),
      });
      setData(source);
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message || t('loading_error')); });
    return () => controller.abort();
  }, [endpoint, position.batchNo, t]);

  async function proceed() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (review) {
        await apiRequest(endpoint + '/send-test', { method: 'POST',
          body: JSON.stringify({ ...review.input, requestId, confirmed: true }) });
        setSubmitted(true);
      } else {
        const input = { ...draft, lines: draft.lines.map(line => ({ ...line, kg: decimal(line.kg), price: decimal(line.price) })) };
        const { data: proposal } = await apiRequest(endpoint + '/preview', { method: 'POST', body: JSON.stringify(input) });
        setReview({ input, proposal });
      }
    } catch (cause) {
      setError(cause.message || t('loading_error'));
    } finally { setBusy(false); }
  }

  return <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : close} aria-labelledby="total-title">
    <DialogTitle id="total-title">{t('total_proposal')} · {t('total_reference')} {offer.externalOfferNo}</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={2} sx={{ overflowWrap: 'anywhere' }}>
        {!data && !error && <CircularProgress size={24} />}
        {data && <Alert severity={submitted ? 'success' : 'info'}>
          {submitted ? t('total_submitted', { email: data.recipient }) : <>{t('total_test_only')}<br /><strong>{data.recipient}</strong></>}
        </Alert>}
        {data && !data.mailEnabled && <Alert severity="warning">{t('total_test_disabled')}</Alert>}
        {data && !review && <>
          {draft.lines.map((line, i) => {
            const original = data.lines[i];
            return <Box key={line.item} sx={{ borderBottom: 1, borderColor: 'divider', pb: 1.5 }}>
              <FormControlLabel control={<Checkbox checked={line.selected} disabled={!original.remainingKg}
                onChange={event => updateLine(i, { selected: event.target.checked })} />}
                label={original.material + ' · ' + t('total_batch') + ' ' + original.batch} />
              <Typography variant="body2" color="text.secondary">
                {number(original.kg)} kg · {money(original.price)}/t · {t('total_available')} {number(original.remainingKg)} kg
              </Typography>
              {line.selected && <Stack direction="row" spacing={1} mt={1.5}>
                <TextField fullWidth size="small" label={t('total_requested_kg')} value={line.kg} inputProps={{ inputMode: 'numeric' }}
                  onChange={event => updateLine(i, { kg: event.target.value })} />
                <TextField fullWidth size="small" label={t('total_requested_price')} value={line.price} inputProps={{ inputMode: 'decimal' }}
                  onChange={event => updateLine(i, { price: event.target.value })} />
              </Stack>}
            </Box>;
          })}
          <TextField select size="small" label="Incoterm" value={draft.incoterm} onChange={e => update({ incoterm: e.target.value })}>
            {data.incoterms.map(code => <MenuItem key={code} value={code}>{code}</MenuItem>)}
          </TextField>
          <TextField select size="small" label={t('total_destination')} value={draft.destination} onChange={e => update({ destination: e.target.value })}>
            {draft.incoterm === 'FCA' && <MenuItem value="">–</MenuItem>}
            {data.destinations.map(name => <MenuItem key={name} value={name}>{name}</MenuItem>)}
          </TextField>
          <TextField type="date" size="small" label={t('total_date')} InputLabelProps={{ shrink: true }}
            inputProps={{ min: data.today, max: data.maxDate }} value={draft.date} onChange={e => update({ date: e.target.value })} />
          <TextField multiline size="small" label={t('total_comment')} value={draft.comment}
            inputProps={{ maxLength: 250 }} onChange={e => update({ comment: e.target.value })} />
        </>}
        {review && <Summary data={data} proposal={review.proposal} number={number} money={money} />}
        {review && !submitted && <Typography fontWeight={600}>{t('total_confirm')}</Typography>}
        {error && <Alert severity="error">{error}</Alert>}
      </Stack>
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap' }}>
      <Button disabled={busy} onClick={close}>{t('close_label')}</Button>
      {review && !submitted && <Button disabled={busy} onClick={() => { setError(''); setReview(null); }}>{t('total_edit')}</Button>}
      {data && !submitted && <Button variant="contained" disabled={busy || (Boolean(review) && !data.mailEnabled)}
        onClick={proceed}>{t(review ? 'total_send_test' : 'total_review')}</Button>}
    </DialogActions>
  </Dialog>;
}

function Summary({ data, proposal, money, number }) {
  const { t } = useI18n();
  const total = proposal.lines.reduce((sum, line) => sum + line.kg * line.price / 1000, 0);
  return <>
    {proposal.lines.map(({ kg, price }, i) => kg > 0 && <Box key={data.lines[i].item}>
      <Typography fontWeight={600}>{data.lines[i].material} · {t('total_batch')} {data.lines[i].batch}</Typography>
      <Typography>{number(kg)} kg · {money(price)}/t</Typography>
    </Box>)}
    <Typography fontWeight={600}>{t('total_sum')} {money(total)}</Typography>
    <Typography>{[proposal.incoterm, proposal.destination, proposal.date.split('-').reverse().join('.')].filter(Boolean).join(' · ')}</Typography>
    {proposal.comment && <Typography sx={{ whiteSpace: 'pre-wrap' }}>{proposal.comment}</Typography>}
  </>;
}
