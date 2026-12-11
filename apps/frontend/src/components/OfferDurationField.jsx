import React from 'react';
import { Box, MenuItem, Stack, TextField } from '@mui/material';
import CalendarTodayIcon from '@mui/icons-material/CalendarToday';
import { useI18n } from '../utils/i18n.jsx';

export default function OfferDurationField({ options, value, onChange, size }) {
  const { lang } = useI18n();
  const en = lang === 'en';
  const until = value.durationUntil?.slice(0, 10);
  const calendarLabel = en ? 'Choose a fixed expiry date' : 'Festes Gültigkeitsdatum wählen';
  const label = en ? 'Offer validity' : 'Angebotsdauer';
  return <Stack direction="row" spacing={1} alignItems="center">
    <TextField select fullWidth size={size} label={label} value={until || value.durationWorkdays || ''}
      InputLabelProps={{ shrink: true }}
      onChange={event => onChange({ durationWorkdays: Number(event.target.value), durationUntil: null })}>
      {until && <MenuItem value={until} disabled>
        {en ? 'Valid until' : 'Gültig bis'} {new Intl.DateTimeFormat(en ? 'en-GB' : 'de-DE', {
          timeZone: 'UTC', dateStyle: 'medium',
        }).format(new Date(`${until}T00:00:00Z`))}
      </MenuItem>}
      {options.workdays.map(days => <MenuItem key={days} value={days}>
        {days} {en ? (days === 1 ? 'working day' : 'working days') : (days === 1 ? 'Werktag' : 'Werktage')}
      </MenuItem>)}
    </TextField>
    <Box component="label" title={calendarLabel} sx={{ position: 'relative', display: 'grid', placeItems: 'center',
      width: 40, height: 40, flexShrink: 0, borderRadius: 1, color: 'primary.main',
      '&:focus-within': { outline: '2px solid currentColor' } }}>
      <CalendarTodayIcon fontSize="small" />
      <Box component="input" type="date" aria-label={calendarLabel} value={until || ''} min={options.min} max={options.max}
        sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer' }}
        onClick={event => event.currentTarget.showPicker?.()}
        onChange={event => {
          if (event.target.value && event.target.validity.valid) {
            onChange({ durationWorkdays: null, durationUntil: event.target.value });
          }
        }} />
    </Box>
  </Stack>;
}
