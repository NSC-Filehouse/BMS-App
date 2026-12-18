import React from 'react';
import { Alert, Autocomplete, Box, Button, Checkbox, FormControlLabel, IconButton, TextField, Typography } from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import { apiRequest } from '../api/client.js';
import { useI18n } from '../utils/i18n.jsx';
import { optionArticleBlocked } from '../utils/optionDisplay.js';
import OptionPurchaseDialog from './OptionPurchaseDialog.jsx';
import TotalProposal from './TotalProposal.jsx';

const listboxProps = { sx: { '& .MuiAutocomplete-option': { overflowWrap: 'anywhere' } } };

export default function OptionPurchaseControls({ enabled, offer, position, preferredSupplierId, returnTo, renderDetails, onCustomerOrder, checkingStock, onArticleConfirmed }) {
  const { t } = useI18n();
  const base = `/options/${offer.id}/positions/${position.id}/purchase`;
  const [suppliers, setSuppliers] = React.useState(null);
  const [selectedSupplier, setSelectedSupplier] = React.useState(null);
  const automaticSupplier = suppliers?.find(row => row.preferred) || (suppliers?.length === 1 ? suppliers[0] : null);
  const supplier = automaticSupplier || selectedSupplier;
  const [supplierError, setSupplierError] = React.useState('');
  const [supplierSearchOpen, setSupplierSearchOpen] = React.useState(false);
  const supplierSearchId = React.useId();
  const [supplierInput, setSupplierInput] = React.useState('');
  const supplierQuery = supplierInput.trim();
  const [supplierResults, setSupplierResults] = React.useState(null);
  const [supplierSearchError, setSupplierSearchError] = React.useState('');
  const [articles, setArticles] = React.useState(null);
  const [selectedArticle, setSelectedArticle] = React.useState(null);
  const matchedArticle = position.matchedArticle;
  const article = matchedArticle ?? selectedArticle;
  const confirmationIndex = position.articleConfirmationIndex;
  const [confirmingArticle, setConfirmingArticle] = React.useState(false);
  const [articleConfirmationError, setArticleConfirmationError] = React.useState('');
  const confirmationRequest = React.useRef(null);
  const [articleError, setArticleError] = React.useState('');
  const [searchOpen, setSearchOpen] = React.useState(false);
  const searchId = React.useId();
  const [articleQuery, setArticleQuery] = React.useState('');
  const [searchResults, setSearchResults] = React.useState(null);
  const [searchError, setSearchError] = React.useState('');
  const query = articleQuery.trim();
  const [purchaseOpen, setPurchaseOpen] = React.useState(false);

  React.useEffect(() => () => confirmationRequest.current?.abort(), []);

  React.useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ q: '', supplierId: preferredSupplierId || '' });
    apiRequest(`${base}/suppliers?${query}`, { signal: controller.signal }).then(({ data = [] }) => {
      if (controller.signal.aborted) return;
      setSuppliers(data);
    }).catch(cause => {
      if (!controller.signal.aborted) setSupplierError(cause.message);
    });
    return () => controller.abort();
  }, [base, enabled, preferredSupplierId]);

  React.useEffect(() => {
    if (!enabled || !supplierSearchOpen || supplierQuery.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      apiRequest(`${base}/suppliers?${new URLSearchParams({ q: supplierQuery })}`, { signal: controller.signal })
        .then(({ data = [] }) => {
          if (!controller.signal.aborted) setSupplierResults(data.filter(row => row.selectable));
        }).catch(cause => {
          if (!controller.signal.aborted) setSupplierSearchError(cause.message);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [base, enabled, supplierQuery, supplierSearchOpen]);

  React.useEffect(() => {
    if (!enabled || matchedArticle) return;
    const controller = new AbortController();
    apiRequest(`${base}/articles?q=`, { signal: controller.signal }).then(({ data = [] }) => {
      if (controller.signal.aborted) return;
      setArticles(rows => rows ? [...data, ...rows.filter(row => !data.some(match => match.articleIndex === row.articleIndex))] : data);
      setSelectedArticle(current => current ?? data.find(row => !optionArticleBlocked(row)) ?? null);
    }).catch(cause => {
      if (!controller.signal.aborted) setArticleError(cause.message);
    });
    return () => controller.abort();
  }, [base, enabled, matchedArticle]);

  React.useEffect(() => {
    if (!enabled || matchedArticle || !searchOpen || query.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      apiRequest(`${base}/articles?${new URLSearchParams({ q: query })}`, { signal: controller.signal })
        .then(({ data = [] }) => {
          if (!controller.signal.aborted) setSearchResults(data);
        }).catch(cause => {
          if (!controller.signal.aborted) setSearchError(cause.message);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [base, enabled, matchedArticle, query, searchOpen]);

  function chooseArticle(value) {
    setSelectedArticle(value);
    setArticleConfirmationError('');
  }

  async function changeArticleConfirmation(confirmed) {
    if (confirmationRequest.current) return;
    const controller = new AbortController();
    confirmationRequest.current = controller;
    setConfirmingArticle(true);
    setArticleConfirmationError('');
    try {
      const { data } = await apiRequest(`${base}/article-confirmation`, {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ confirmed, articleIndex: confirmed ? article.articleIndex : confirmationIndex, optionArticleName: position.articleName }),
      });
      if (!controller.signal.aborted) onArticleConfirmed(data, confirmed ? data.articleIndex : null);
    } catch (cause) {
      if (!controller.signal.aborted) setArticleConfirmationError(cause.message);
    } finally {
      confirmationRequest.current = null;
      if (!controller.signal.aborted) setConfirmingArticle(false);
    }
  }

  function closeSearch() {
    setSearchOpen(false);
    setArticleQuery('');
    setSearchResults(null);
    setSearchError('');
  }

  function closeSupplierSearch() {
    setSupplierSearchOpen(false);
    setSupplierInput('');
    setSupplierResults(null);
    setSupplierSearchError('');
  }

  const supplierOptions = {
    isOptionEqualToValue: (a, b) => a.id === b.id,
    getOptionKey: row => row.id,
    getOptionLabel: row => `${row.name}${row.city ? ` · ${row.city}` : ''}`,
    ListboxProps: listboxProps,
  };

  const articleOptions = {
    isOptionEqualToValue: (a, b) => a.articleIndex === b.articleIndex,
    getOptionKey: row => row.articleIndex,
    getOptionLabel: row => row.articleName,
    getOptionDisabled: optionArticleBlocked,
    loadingText: t('purchase_articles_loading'),
    renderOption: ({ key, ...props }, row) => <Box key={key} component="li" {...props} sx={{ display: 'block !important', overflowWrap: 'anywhere' }}>
      {row.articleName}
      {optionArticleBlocked(row) && <Typography display="block" variant="caption" color="error">
        {[...(row.mfiCheck?.reasons || []), ...(row.materialCheck?.reasons || [])].join('; ') || t('purchase_article_mismatch')}
      </Typography>}
    </Box>,
  };

  const supplierField = enabled && !automaticSupplier && (suppliers || supplierError) ?
    <Box sx={{ display: 'grid', gap: 0.5, my: 0.75, minWidth: 0, whiteSpace: 'normal' }}>
      {supplierError && <Alert severity="error">{supplierError}</Alert>}
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
        <Autocomplete {...supplierOptions} options={supplier && !suppliers?.some(row => row.id === supplier.id)
          ? [...(suppliers ?? []), supplier] : suppliers ?? []}
          value={supplier} sx={{ flex: 1, minWidth: 0 }}
          noOptionsText={t('purchase_no_supplier_search')}
          onChange={(_event, value) => setSelectedSupplier(value)}
          renderInput={params => <TextField {...params}
            inputProps={{ ...params.inputProps, title: supplier ? params.inputProps.value : undefined }}
            label={t('supplier_label')} required size="small" />} />
        <IconButton aria-label={t('suppliers_search')} title={t('suppliers_search')}
          aria-expanded={supplierSearchOpen} aria-controls={supplierSearchOpen ? supplierSearchId : undefined}
          onClick={() => supplierSearchOpen ? closeSupplierSearch() : setSupplierSearchOpen(true)}><SearchIcon /></IconButton>
      </Box>
      {!supplier && !supplierSearchOpen && suppliers?.length === 0 &&
        <Typography variant="body2" color="text.secondary">{t('purchase_no_supplier_search')}</Typography>}
      {supplierSearchOpen && <Box id={supplierSearchId}>
        {supplierSearchError && <Alert severity="error">{supplierSearchError}</Alert>}
        <Autocomplete {...supplierOptions} options={supplierResults ?? []} value={null} inputValue={supplierInput}
          openOnFocus filterOptions={rows => rows}
          getOptionLabel={row => [row.name, row.name2, row.city, row.id].filter(Boolean).join(' · ')}
          loading={supplierQuery.length >= 2 && !supplierResults && !supplierSearchError}
          noOptionsText={t(supplierQuery.length < 2 ? 'purchase_article_search_minimum' : 'suppliers_search_empty')}
          onInputChange={(_event, value, reason) => {
            if (reason !== 'input' && reason !== 'clear') return;
            if (value.trim() !== supplierQuery) {
              setSupplierResults(null);
              setSupplierSearchError('');
            }
            setSupplierInput(value);
          }}
          onChange={(_event, value) => {
            if (!value) return;
            setSelectedSupplier(value);
            closeSupplierSearch();
          }}
          renderInput={params => <TextField {...params} autoFocus size="small"
            label={t('suppliers_search')} placeholder={t('purchase_supplier_query')} />} />
      </Box>}
    </Box> : null;

  const purchaseControls = <>
    {enabled && !matchedArticle && <Box sx={{ display: 'grid', gap: 1.5, mt: 2 }}>
      {articleError && <Alert severity="error">{articleError}</Alert>}
      {(position.assignmentMfiCheck?.blocked || position.assignmentMaterialCheck?.blocked) && !article &&
        <Alert severity="warning">{t('purchase_review_article_assignment')}</Alert>}
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
        <Autocomplete {...articleOptions} options={articles ?? []} value={article} sx={{ flex: 1, minWidth: 0 }} disabled={confirmingArticle}
          ListboxProps={listboxProps}
          loading={!articles && !articleError}
          noOptionsText={t('purchase_no_article_search')}
          onChange={(_event, value) => chooseArticle(value)}
          renderInput={params => <TextField {...params}
            inputProps={{ ...params.inputProps, title: article?.articleName }}
            label={t('product_article')} placeholder={t('purchase_select_article')} required size="small" />} />
        <IconButton aria-label={t('purchase_search_article')} title={t('purchase_search_article')} disabled={confirmingArticle}
          aria-expanded={searchOpen} aria-controls={searchOpen ? searchId : undefined}
          onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}><SearchIcon /></IconButton>
      </Box>
      {!searchOpen && articles?.length === 0 && <Typography variant="body2" color="text.secondary">{t('purchase_no_article')}</Typography>}
      {searchOpen && <Box id={searchId}>
        {searchError && <Alert severity="error">{searchError}</Alert>}
        <Autocomplete {...articleOptions} options={searchResults ?? []} value={null} inputValue={articleQuery} disabled={confirmingArticle}
          openOnFocus filterOptions={rows => rows} ListboxProps={listboxProps}
          loading={query.length >= 2 && !searchResults && !searchError}
          noOptionsText={t(query.length < 2 ? 'purchase_article_search_minimum' : 'purchase_article_search_empty')}
          onInputChange={(_event, value, reason) => {
            if (reason !== 'input' && reason !== 'clear') return;
            if (value.trim() !== query) {
              setSearchResults(null);
              setSearchError('');
            }
            setArticleQuery(value);
          }}
          onChange={(_event, value) => {
            if (!value) return;
            setArticles(rows => rows?.some(row => row.articleIndex === value.articleIndex) ? rows : [...(rows ?? []), value]);
            chooseArticle(value);
            closeSearch();
          }}
          renderInput={params => <TextField {...params} autoFocus size="small"
            label={t('purchase_article_search')} placeholder={t('purchase_article_query')} />} />
      </Box>}
    </Box>}
    {enabled && (confirmationIndex || (!matchedArticle && article)) && <Box sx={{ display: 'grid', gap: 0.5, mt: 0.75 }}>
      <FormControlLabel labelPlacement="start" label={t('option_commit_article')}
        sx={{ m: 0, pl: 1, justifySelf: 'start', bgcolor: '#e4effa', borderRadius: 1,
          '& .MuiFormControlLabel-label': { color: '#000', typography: 'body2' } }}
        control={<Checkbox size="small" checked={Boolean(confirmationIndex)}
          disabled={confirmingArticle || position.expired || (!confirmationIndex && optionArticleBlocked(article))}
          onChange={(_event, checked) => changeArticleConfirmation(checked)} />} />
      {articleConfirmationError && <Alert severity="error">{articleConfirmationError}</Alert>}
    </Box>}
    <Box sx={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 1, mt: 2 }}>
      {enabled && offer.canProposeToTotal && <TotalProposal offer={offer} position={position} />}
      {enabled && onCustomerOrder && <Button variant="outlined" onClick={() => onCustomerOrder(article, supplier)}
        disabled={Boolean(checkingStock || confirmingArticle || position.expired || position.remainingKg === 0
          || !article || optionArticleBlocked(article))}>{t('procurement_customer_order')}</Button>}
      <Button variant="contained" onClick={() => setPurchaseOpen(true)}
        disabled={!enabled || confirmingArticle || !supplier || !article || optionArticleBlocked(article) || position.remainingKg === 0}>{t('purchase_order_action')}</Button>
    </Box>
    {enabled && purchaseOpen && <OptionPurchaseDialog offer={offer} position={position} preferredSupplierId={preferredSupplierId}
      supplier={supplier} supplierEditable={Boolean(automaticSupplier)} article={article} returnTo={returnTo} onClose={() => setPurchaseOpen(false)} />}
  </>;

  return renderDetails({
    supplierField, purchaseControls, article: enabled ? article : null,
    articlePending: enabled && !article && !articles && !articleError,
  });
}
