import React from 'react';
import { Box, Typography } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { DisclosureBackButton } from './DisclosureBack.jsx';
import { useI18n } from '../utils/i18n.jsx';

export function PositionDetailHeader({ title, onBack, backDisabled, actions, sx }) {
  const { t } = useI18n();
  return <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, ...sx }}>
    <DisclosureBackButton onClick={onBack} disabled={backDisabled} aria-label={t('back_label')}><ArrowBackIcon /></DisclosureBackButton>
    <Typography variant="h5" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{title}</Typography>
    {actions}
  </Box>;
}

export function PositionDetailRow({ label, value }) {
  if (value === null || value === undefined || value === '') return null;
  return <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.5fr)', alignItems: 'start', columnGap: 1.5, py: 0.7, minWidth: 0 }}>
    <Typography variant="body2" color="text.secondary">{label}</Typography>
    <Typography component="div" variant="body2" sx={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{value}</Typography>
  </Box>;
}
