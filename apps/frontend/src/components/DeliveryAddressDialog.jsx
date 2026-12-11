import React from 'react';
import { Alert, Box, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, TextField, Typography } from '@mui/material';
import { useI18n } from '../utils/i18n.jsx';

export default function DeliveryAddressDialog({
  open, title, ownerLabel, ownerName, context, pending, preview, error, saving, draft, countries, confirmed, reason, warningsAccepted,
  onClose, onChange, onExisting, onConfirmDuplicate, onReasonChange, onAcceptWarnings, onSubmit,
}) {
  const { lang, t } = useI18n();
  return <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
    <DialogTitle>{title}</DialogTitle>
    <DialogContent sx={{ display: 'grid', gap: 1.25, pt: 3.5 }}>
      {context && !context.apiAvailable && <Alert severity="warning">{t('delivery_address_api_unavailable')}</Alert>}
      {context?.apiAvailable && !context.writeEnabled && <Alert severity="info">{t('delivery_address_write_disabled')}</Alert>}
      {pending && <Alert severity="warning">{t('delivery_address_pending')}</Alert>}
      {preview?.ergebnis === 'anlegbar' && !pending && <Alert severity="success">{t('delivery_address_check_ok')}</Alert>}
      {error && <Alert severity="error">{error}</Alert>}
      <TextField
        label={ownerLabel}
        value={ownerName}
        InputProps={{ readOnly: true }}
        fullWidth
        sx={{ mt: 1 }}
      />
      <TextField
        label={t('delivery_address_street')}
        value={draft.street}
        inputProps={{ maxLength: 50 }}
        onChange={(event) => onChange('street', event.target.value)}
        disabled={saving || Boolean(pending)}
        required
        fullWidth
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'minmax(120px, 0.7fr) minmax(0, 1.3fr)' }, gap: 1 }}>
        <TextField
          label={t('delivery_address_postal_code')}
          value={draft.postalCode}
          inputProps={{ maxLength: 10 }}
          onChange={(event) => onChange('postalCode', event.target.value)}
          disabled={saving || Boolean(pending)}
          required
          fullWidth
        />
        <TextField
          label={t('delivery_address_city')}
          value={draft.city}
          inputProps={{ maxLength: 50 }}
          onChange={(event) => onChange('city', event.target.value)}
          disabled={saving || Boolean(pending)}
          required
          fullWidth
        />
      </Box>
      <TextField
        label={t('delivery_address_country_code')}
        select
        value={draft.countryId}
        onChange={(event) => onChange('countryId', event.target.value)}
        helperText={t('delivery_address_country_code_hint')}
        disabled={saving || Boolean(pending)}
        required
        fullWidth
      >
        <MenuItem value="" disabled>{t('select_label')}</MenuItem>
        {countries.map((country) => {
          const name = lang === 'en' ? country.nameEnglish || country.name : country.name || country.nameEnglish;
          return (
            <MenuItem key={country.id} value={country.id}>
              {country.isoAlpha2}{name ? ` — ${name}` : ''}
            </MenuItem>
          );
        })}
      </TextField>
      <TextField
        label={t('delivery_address_pickup_times')}
        value={draft.pickupTimes}
        inputProps={{ maxLength: 250 }}
        onChange={(event) => onChange('pickupTimes', event.target.value)}
        disabled={saving || Boolean(pending)}
        multiline
        minRows={2}
        fullWidth
      />
      <TextField
        label={t('delivery_address_contact')}
        value={draft.contact}
        inputProps={{ maxLength: 150 }}
        onChange={(event) => onChange('contact', event.target.value)}
        disabled={saving || Boolean(pending)}
        fullWidth
      />
      {preview?.vorhanden?.length > 0 && <Box>
        <Typography fontWeight={600}>{t('delivery_address_duplicates')}</Typography>
        {preview.vorhanden.map((candidate, index) => <Box key={index} sx={{ mt: 1 }}>
          <Typography variant="body2">{[candidate.name1, candidate.strasse, candidate.plz, candidate.ort, candidate.land].filter(Boolean).join(', ')}</Typography>
          <Button disabled={saving || Boolean(pending)} onClick={() => { void onExisting(candidate); }}>{t('delivery_address_use_existing')}</Button>
        </Box>)}
        {preview.uebersteuerbar && <>
          <FormControlLabel control={<Checkbox checked={confirmed} disabled={saving || Boolean(pending)} onChange={(event) => onConfirmDuplicate(event.target.checked)} />} label={t('delivery_address_distinct')} />
          {confirmed && <TextField label={t('delivery_address_reason')} value={reason} onChange={(event) => onReasonChange(event.target.value)} inputProps={{ maxLength: 500 }} disabled={saving || Boolean(pending)} fullWidth />}
        </>}
      </Box>}
      {preview?.warnungen?.length > 0 && <Box>
        {preview.warnungen.map((warning, index) => <Alert key={index} severity="warning" sx={{ mb: 1 }}>{warning.nachricht || warning.code}{warning.abhilfe ? ' ' + warning.abhilfe : ''}</Alert>)}
        <FormControlLabel control={<Checkbox checked={warningsAccepted} disabled={saving || Boolean(pending)} onChange={(event) => onAcceptWarnings(event.target.checked)} />} label={t('delivery_address_warnings_accept')} />
      </Box>}
    </DialogContent>
    <DialogActions>
      <Button onClick={onClose} disabled={saving}>{t('back_label')}</Button>
      {!pending && <Button onClick={() => { void onSubmit(true); }} disabled={saving || !context?.apiAvailable}>{t('delivery_address_check')}</Button>}
      <Button variant="contained" onClick={() => { void onSubmit(); }} disabled={saving || !countries.length || (!context?.writeEnabled && !pending)}>
        {saving ? <CircularProgress size={18} color="inherit" /> : t(pending ? 'delivery_address_retry' : 'save_label')}
      </Button>
    </DialogActions>
  </Dialog>;
}
