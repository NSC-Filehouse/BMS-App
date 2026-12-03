import React from 'react';
import { Box, ButtonBase, Typography } from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';

export default function PositionListCard({
  title, details, onOpen, leading, actions, footer, highlighted = false, inCart = false, showChevron = true,
}) {
  return (
    <Box sx={{
      px: 1, mb: 0.4,
      minWidth: 0, border: '1px solid', borderRadius: 1,
      borderColor: highlighted ? '#A5D6A7' : inCart ? 'primary.main' : 'divider',
      bgcolor: highlighted ? '#E8F5E9' : 'background.paper',
      '&:hover': { bgcolor: highlighted ? '#DCEDC8' : 'action.hover' },
    }}>
      <Box sx={{ display: 'flex', alignItems: 'center' }}>
        {leading}
        <ButtonBase onClick={onOpen} sx={{
          display: 'flex', justifyContent: 'space-between', gap: 1, flex: 1, minWidth: 0,
          py: 0.8, textAlign: 'left', overflowWrap: 'anywhere',
          '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'primary.main', borderRadius: 1 },
        }}>
          <Box component="span" sx={{ display: 'block', flex: 1, minWidth: 0 }}>
            <Typography component="span" variant="body2" sx={{ display: 'block', fontWeight: 600 }}>{title}</Typography>
            {details}
          </Box>
          {showChevron && <ChevronRightIcon sx={{ color: 'text.secondary', flexShrink: 0 }} />}
        </ButtonBase>
        {actions}
      </Box>
      {footer && <Box sx={{ pb: 0.65 }}>{footer}</Box>}
    </Box>
  );
}
