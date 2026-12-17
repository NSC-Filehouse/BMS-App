import React from 'react';
import { Box, ButtonBase, Collapse, FormControlLabel, IconButton, Radio, RadioGroup } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import CloseIcon from '@mui/icons-material/Close';

const months = ['3', '6', '12', '24'];

export default function VlAgeFilter({ value, onChange, expanded, onToggle, disabled, t }) {
  const id = React.useId();
  return (
    <Box sx={{ borderRadius: 1, bgcolor: 'action.hover' }}>
      <Box sx={{ display: 'flex', alignItems: 'center' }}>
        <ButtonBase disabled={disabled} onClick={onToggle} aria-expanded={expanded} aria-controls={id}
          sx={{ flex: 1, justifyContent: 'flex-start', gap: 0.75, px: 1, minHeight: 32, typography: 'body2',
            '&.Mui-disabled': { color: 'text.disabled' }, '&.Mui-focusVisible': { bgcolor: 'action.focus' } }}>
          <ExpandMoreIcon fontSize="small" sx={{ transform: expanded ? 'rotate(180deg)' : 'none' }} />
          {t('vl_age')}
          {value && <Box component="span" sx={{ color: 'primary.main', fontWeight: 600 }}>
            · {t('vl_older_than', { months: value })}
          </Box>}
        </ButtonBase>
        {value && <IconButton size="small" aria-label={t('vl_clear_age')} onClick={() => onChange('')}>
          <CloseIcon fontSize="small" />
        </IconButton>}
      </Box>
      <Collapse in={expanded} id={id}>
        <RadioGroup className="filter-radio-group" row aria-label={t('vl_age')} value={value}
          onChange={(_, next) => onChange(next)}
          sx={{ px: 1, pb: 0.5, columnGap: { xs: 0, sm: 1.5 },
            '& .MuiFormControlLabel-root': { m: 0, width: { xs: '50%', sm: 'auto' } },
            '& .MuiRadio-root': { p: 0.5 } }}>
          {months.map(count => <FormControlLabel key={count} value={count} control={<Radio size="small" />}
            label={t('vl_age_months', { months: count })} disabled={disabled} />)}
        </RadioGroup>
      </Collapse>
    </Box>
  );
}
