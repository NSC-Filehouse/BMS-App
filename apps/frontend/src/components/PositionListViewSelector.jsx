import React from 'react';
import { FormControlLabel, Radio, RadioGroup } from '@mui/material';

export default function PositionListViewSelector({ value, onChange, t, showOptions = false }) {
  return (
    <RadioGroup className="filter-radio-group"
      row aria-label={t('options_list_view')} value={value}
      onChange={(_, nextView) => onChange(nextView)}
      sx={{ mb: 0.5, columnGap: showOptions ? { xs: 0.5, sm: 1.5 } : 1.5, '& .MuiFormControlLabel-root': { m: 0 },
        '& .MuiRadio-root': { p: 0.5 } }}
    >
      <FormControlLabel value="grouped" control={<Radio size="small" />} label={t('options_list_grouped')} />
      <FormControlLabel value="received" control={<Radio size="small" />} label={t('options_list_received')} />
      {showOptions && <FormControlLabel value="options" control={<Radio size="small" />} label={t('options_title')} />}
    </RadioGroup>
  );
}
