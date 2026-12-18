import React from 'react';
import { Box, Typography } from '@mui/material';
import PositionListCard from './PositionListCard.jsx';
import { optionDate, optionPrice, optionQuantitySummary, optionPositionTitle, optionPackaging, optionDeliveryTerm } from '../utils/optionDisplay.js';

export default function OptionPositionListCard({ offer, position, onOpen, source, highlighted, showChevron, t, lang }) {
  const validity = optionDate(position.validUntil || offer.validUntil);
  const method = lang === 'en' ? 'Test method' : 'Messmethode';
  return <PositionListCard
    highlighted={highlighted}
    showChevron={showChevron}
    onOpen={onOpen}
    title={<>
      {optionPositionTitle(position)}
      {offer.isDemo && <Box component="span" sx={{ color: 'warning.dark' }}> · {t('option_demo')}</Box>}
    </>}
    details={<>
      {highlighted && <Typography component="span" variant="caption" sx={{ display: 'block', color: '#23752A', fontWeight: 700 }}>
        {t('option_detail_title')}
      </Typography>}
      {position.singleCandidateName && <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
        {position.singleCandidateName}
      </Typography>}
      <Typography component="span" variant="body2" sx={{ display: 'block', fontWeight: 600 }}>{t('option_from')}: {offer.supplierName}</Typography>
      <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        {[optionQuantitySummary(position, t, lang), optionPrice(position, t), optionPackaging(position, lang),
          position.mfiTestCondition ? `${method}: ${position.mfiTestCondition}` : null,
          position.deliveryTermDisplay ?? optionDeliveryTerm(offer.incoterm, offer.loadingLocation),
          validity ? `${t('option_valid_until')} ${validity}` : null].filter(Boolean).join(' · ')}
      </Typography>
      {highlighted && ['pending', 'updating'].includes(position.matchProcessingStatus) &&
        <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
          {lang === 'en' ? 'Article suggestions are being prepared' : 'Artikelvorschläge werden vorbereitet'}
        </Typography>}
      {highlighted && position.matchProcessingStatus === 'stale' &&
        <Typography component="span" variant="caption" sx={{ display: 'block', color: 'warning.dark' }}>
          {lang === 'en' ? 'Saved suggestions – background update overdue' : 'Gespeicherte Vorschläge – Aktualisierung ausstehend'}
        </Typography>}
      {source && <Typography component="span" variant="caption" color="primary.main" sx={{ display: 'block' }}>{source}</Typography>}
    </>}
  />;
}
