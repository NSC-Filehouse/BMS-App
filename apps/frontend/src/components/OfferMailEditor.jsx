import React from 'react';
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  MenuItem, Stack, TextField, Typography,
} from '@mui/material';
import { apiRequest } from '../api/client.js';
import { useI18n } from '../utils/i18n.jsx';

export default function OfferMailEditor({ path, payload, disabled, onApply }) {
  const { lang } = useI18n();
  const en = lang === 'en';
  const label = en ? 'Edit email text' : 'Mailtext bearbeiten';
  const [open, setOpen] = React.useState(false);
  const [error, setError] = React.useState('');
  const [drafts, setDrafts] = React.useState([]);
  const [index, setIndex] = React.useState(0);
  const request = React.useRef(null);
  React.useEffect(() => () => request.current?.abort(), []);

  const recipients = payload.customers ?? [payload];
  const edited = recipients.filter(row => row.mailText).length;
  const current = drafts[index];
  const invalid = draft => !draft.text.trim() || draft.text.length > 10000;
  function close() {
    request.current?.abort();
    setOpen(false);
    setDrafts([]);
    setIndex(0);
    setError('');
  }
  async function edit() {
    const controller = new AbortController();
    request.current = controller;
    setOpen(true);
    try {
      const { data } = await apiRequest(path, {
        method: 'POST', body: JSON.stringify(payload), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const texts = new Map(recipients.map(row => [row.customerId, row.mailText]));
      setDrafts(data.map(mail => ({
        ...mail, text: (payload.customers ? texts.get(mail.customerId) : payload.mailText) ?? mail.body,
      })));
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause.message);
    }
  }
  function change(text) {
    setDrafts(previous => previous.map((draft, i) => i === index ? { ...draft, text } : draft));
  }
  function apply() {
    onApply(drafts.map(({ customerId, text, body }) => ({ customerId, mailText: text === body ? undefined : text })));
    close();
  }
  return <Box sx={{ px: 1, pt: 1 }}>
    <Button fullWidth variant="outlined" disabled={disabled} onClick={edit}>{label}</Button>
    {edited > 0 && <Typography align="center" color="success.main" variant="body2" sx={{ mt: 0.5 }}>
      {en ? 'Email text customized' : 'Mailtext individuell angepasst'}
      {recipients.length > 1 && ` (${edited}/${recipients.length})`}
    </Typography>}
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
      <DialogTitle>{label}</DialogTitle>
      <DialogContent dividers>
        {error ? <Alert severity="error">{error}</Alert> : !current ? <CircularProgress size={24} /> : (
          <Stack spacing={1.5}>
            {drafts.length > 1 && <TextField select size="small" label={en ? 'Customer' : 'Kunde'}
              value={index} onChange={event => setIndex(event.target.value)}>
              {drafts.map((draft, i) => <MenuItem key={draft.customerId} value={i}>
                {draft.customerName}{invalid(draft) ? ' (!)' : draft.text !== draft.body ? ' ✓' : ''}
              </MenuItem>)}
            </TextField>}
            <Box sx={{ overflowWrap: 'anywhere' }}>
              <Typography variant="caption" color="text.secondary">{en ? 'Recipient' : 'Empfänger'}</Typography>
              <Typography variant="body2">{current.contactName} · {current.recipientEmail}</Typography>
              <Typography variant="caption" color="text.secondary">{en ? 'Subject' : 'Betreff'}</Typography>
              <Typography variant="body2">{current.subject}</Typography>
            </Box>
            <TextField key={current.customerId} multiline fullWidth minRows={7} maxRows={15}
              label={en ? 'Message' : 'Nachricht'} value={current.text} error={invalid(current)}
              inputProps={{ maxLength: 10000 }} onChange={event => change(event.target.value)}
              helperText={invalid(current) ? (en ? 'Enter a message.' : 'Bitte einen Mailtext eingeben.')
                : en ? 'BMS fills in {Angebotsnummer} and {Gültigkeit} when sending. Reply buttons are added automatically.'
                  : 'BMS setzt {Angebotsnummer} und {Gültigkeit} beim Versand ein. Die Antwortbuttons werden automatisch ergänzt.'} />
            <Button sx={{ alignSelf: 'start' }} onClick={() => change(current.body)} disabled={current.text === current.body}>
              {en ? 'Restore default text' : 'Standardtext wiederherstellen'}
            </Button>
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>{en ? 'Cancel' : 'Abbrechen'}</Button>
        <Button variant="contained" onClick={apply} disabled={!current || drafts.some(invalid)}>
          {en ? 'Apply' : 'Übernehmen'}
        </Button>
      </DialogActions>
    </Dialog>
  </Box>;
}
