import React from 'react';
import { FormControlLabel, Radio, RadioGroup } from '@mui/material';

export default function PositionListViewSelector({ value, onChange, t }) {
  return (
    <RadioGroup className="filter-radio-group"
      row aria-label={t('options_list_view')} value={value}
      onChange={(_, nextView) => onChange(nextView)}
      sx={{ mb: 0.5, columnGap: 1.5, '& .MuiFormControlLabel-root': { m: 0 },
        '& .MuiRadio-root': { p: 0.5 } }}
    >
      <FormControlLabel value="grouped" control={<Radio size="small" />} label={t('options_list_grouped')} />
      <FormControlLabel value="received" control={<Radio size="small" />} label={t('options_list_received')} />
    </RadioGroup>
  );
}
