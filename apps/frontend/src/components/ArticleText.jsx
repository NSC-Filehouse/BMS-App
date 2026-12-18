import React from 'react';
import { Alert, Box, Button, Link, TextField, Typography } from '@mui/material';
import { apiRequest } from '../api/client.js';
import { getMandant } from '../utils/mandant.js';
import { useI18n } from '../utils/i18n.jsx';

function sourceKey(path, position) {
  const { articleIndex, beNumber, savedPurchasePositionId, purchaseRequestId } = position;
  return JSON.stringify(path === 'temp-orders'
    ? { articleIndex, beNumber, savedPurchasePositionId, purchaseRequestId }
    : { articleIndex, customerId: position.textCustomerId, contactId: position.textContactId });
}

// Defaults are shared by equal sources, edits are always held on the individual line.
export function useArticleTexts(path, positions, customerId, contactId) {
  const { lang } = useI18n();
  const en = lang === 'en';
  const scope = JSON.stringify([getMandant(), path, customerId, contactId]);
  const [cache, setCache] = React.useState(null);
  const [failure, setFailure] = React.useState(null);
  const [attempt, setAttempt] = React.useState(0);
  const defaults = cache?.scope === scope ? cache.values : new Map();
  const keys = new Set(positions.filter(p => p.articleText == null).map(p => sourceKey(path, p)));
  const missing = JSON.stringify([...keys].filter(key => !defaults.has(key)));
  const pending = missing !== '[]';
  const error = failure?.scope === scope && failure.missing === missing ? failure.message : '';

  React.useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    const requested = JSON.parse(missing);
    setFailure(null);
    apiRequest('/' + path + '/article-texts', {
      method: 'POST', signal: controller.signal,
      body: JSON.stringify({ customerId, contactId, positions: requested.map(key => JSON.parse(key)) }),
    }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(data) || data.length !== requested.length || data.some(v => typeof v?.text !== 'string')) {
        throw new Error('Artikeltexte konnten nicht geladen werden.');
      }
      setCache(previous => {
        const values = new Map(previous?.scope === scope ? previous.values : []);
        requested.forEach((key, index) => values.set(key, data[index]));
        return { scope, values };
      });
    }).catch(cause => {
      if (!controller.signal.aborted) setFailure({ scope, missing, message: cause.message });
    });
    return () => controller.abort();
  }, [scope, path, customerId, contactId, missing, pending, attempt]);

  const fields = p => {
    const articleText = p.articleText ?? defaults.get(sourceKey(path, p))?.text;
    return { articleText, articleTextOriginal: p.articleTextOriginal ?? articleText };
  };
  return {
    fields, pending,
    props: p => ({ ...fields(p), incomplete: defaults.get(sourceKey(path, p))?.incomplete }),
    status: error ? <Alert severity="error" action={<Button onClick={() => setAttempt(n => n + 1)}>{en ? 'Retry' : 'Erneut versuchen'}</Button>}>{error}</Alert>
      : pending ? <Typography variant="caption" role="status">{en ? 'Loading item texts…' : 'Artikeltexte werden geladen…'}</Typography> : null,
  };
}

export default function ArticleText({ articleText, articleTextOriginal, incomplete, onChange, disabled }) {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  const en = useI18n().lang === 'en';
  const label = en ? 'Item text' : 'Artikeltext';
  if (articleText == null && !onChange) return null;
  const changed = articleTextOriginal != null && articleText !== articleTextOriginal;
  const edit = value => onChange({ articleText: value, articleTextOriginal });
  return <Box sx={{ minWidth: 0 }}>
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
      <Link component="button" type="button" underline="always" variant="body2" aria-expanded={open}
        aria-controls={open ? id : undefined} disabled={articleText == null} onClick={() => setOpen(v => !v)}
        sx={{ textUnderlineOffset: '3px', py: 0.25, color: 'primary.dark' }}>{label}</Link>
      {changed && <Typography variant="caption" color="text.secondary">{en ? 'Changed' : 'Geändert'}</Typography>}
      {open && changed && onChange && <Button size="small" disabled={disabled} onClick={() => edit(articleTextOriginal)}
        sx={{ ml: 'auto', textTransform: 'none' }}>{en ? 'Restore original' : 'Original wiederherstellen'}</Button>}
    </Box>
    {incomplete && <Alert severity="warning">{en ? 'Unclosed ## in purchase text. Check the text before sending.' : 'Nicht geschlossene ##-Markierung in der Bestellung. Bitte Artikeltext prüfen.'}</Alert>}
    {open && (onChange
      ? <TextField id={id} fullWidth multiline minRows={3} size="small" disabled={disabled} value={articleText ?? ''}
          inputProps={{ 'aria-label': label }} onChange={event => edit(event.target.value)} sx={{ mt: 0.75 }} />
      : <Typography id={id} variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {articleText || (en ? 'Empty' : 'Leer')}
        </Typography>)}
  </Box>;
}
