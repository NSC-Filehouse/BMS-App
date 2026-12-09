import React from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  FormControlLabel,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useLocation } from 'react-router-dom';
import { apiRequest, apiRequestBlob } from '../api/client.js';
import { getSelectedCustomer } from '../utils/customerSelection.js';
import { createCustomerOperationId } from '../utils/customerCreation.js';
import OfferCustomerPicker from '../components/OfferCustomerPicker.jsx';

const root = '/intercompany/documents';
const names = {
  offer: 'Angebot',
  sale: 'Kundenauftrag',
  purchase: 'Interne Bestellung',
  counterSale: 'Interner Gegenauftrag',
};
const value = (row, name) => row[name] ?? '';
const draftLine = (p, internal = true) => ({
  key: createCustomerOperationId(),
  sourceBe: p.beNumber,
  warehouse: p.warehouseId,
  article: p.article,
  quantity: p.quantityKg || '',
  cost: p.acquisitionPrice ?? p.cost ?? '',
  price: p.salePrice || '',
  internal,
  until: '',
});
const fromSaved = (p) => ({
  key: createCustomerOperationId(),
  sourceBe: p.SourceBe,
  warehouse: p.WarehouseId,
  article: p.Article,
  quantity: p.QuantityKg,
  cost: p.PurchasePrice,
  price: p.SalePrice,
  internal: p.InternalPurchase,
  until: '',
});
function status(doc) {
  if (doc.CancelledAt) return 'Storniert';
  if (doc.Status === 2)
    return doc.Kind === 'offer'
      ? 'Übernommen'
      : doc.Kind === 'sale'
        ? 'Auftragsbestätigung'
        : 'Im Pilot bestätigt';
  if (doc.Kind === 'sale' && doc.Status === 1) return 'Eingangsbestätigung';
  if (doc.Kind === 'purchase' && doc.Status === 1) return 'Wartet auf ERP-Rückmeldung';
  return doc.Kind === 'offer' ? 'Angeboten' : doc.Kind === 'sale' ? 'Vorbereitet' : 'Wartet auf Bestätigung';
}

export default function IntercompanyPilot() {
  const { state } = useLocation();
  const [stock, setStock] = React.useState([]);
  const [list, setList] = React.useState([]);
  const [doc, setDoc] = React.useState(null);
  const [ready, setReady] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const lock = React.useRef(false);
  const [error, setError] = React.useState('');
  const [customer, setCustomer] = React.useState(getSelectedCustomer);
  const [picker, setPicker] = React.useState(false);
  const [kind, setKind] = React.useState('sale');
  const [internal, setInternal] = React.useState(true);
  const [editing, setEditing] = React.useState(null);
  const [items, setItems] = React.useState([]);
  const [filter, setFilter] = React.useState('');
  const [erpIds, setErpIds] = React.useState({});
  const [buyerId, setBuyerId] = React.useState('');
  const requestId = React.useRef(null);
  if (!requestId.current) requestId.current = createCustomerOperationId();
  const refresh = async () => {
    const [positions, documents] = await Promise.all([apiRequest('/intercompany/stock'), apiRequest(root)]);
    setStock(positions.data);
    setList(documents.data);
  };
  React.useEffect(() => {
    let active = true;
    Promise.all([apiRequest('/intercompany/stock'), apiRequest(root)])
      .then(([s, d]) => {
        if (!active) return;
        setStock(s.data);
        setList(d.data);
        setReady(true);
        const initial = (state?.positions || []).filter((p) =>
          s.data.some(
            (row) => row.beNumber === p.beNumber && row.warehouseId === (p.warehouseId || p.storageId),
          ),
        );
        setItems(initial.map((p) => draftLine({ ...p, warehouseId: p.warehouseId || p.storageId })));
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [state]);
  const run = async (work) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(e.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const open = async (id) => {
    setDoc((await apiRequest(root + '/' + id)).data);
    setErpIds({});
  };
  const action = (action) =>
    run(async () => {
      const { data } = await apiRequest(root + '/' + doc.Id + '/actions', {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await open(data.id);
      await refresh();
    });
  const reset = () => {
    setDoc(null);
    setItems([]);
    setEditing(null);
    setKind('sale');
    requestId.current = createCustomerOperationId();
  };
  const reuse = (edit) => {
    setItems(doc.lines.map((p) => ({ ...fromSaved(p), until: edit ? p.UntilDate || '' : '' })));
    setCustomer({ id: doc.CustomerId, name: doc.CustomerName });
    setKind(doc.Kind);
    setEditing(edit ? { id: doc.Id, version: doc.lines.map((p) => p.Id).join(',') } : null);
    requestId.current = createCustomerOperationId();
    setDoc(null);
  };
  const save = () =>
    run(async () => {
      const data = {
        kind,
        customerId: customer?.id,
        requestId: requestId.current,
        lines: items,
        version: editing?.version,
      };
      const result = await apiRequest(editing ? root + '/' + editing.id : root, {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify(data),
      });
      reset();
      await open(result.data.id);
      await refresh();
    });
  const patch = (key, values) =>
    setItems((prev) => prev.map((p) => (p.key === key ? { ...p, ...values } : p)));
  const download = (format) =>
    run(async () => {
      const blob = await apiRequestBlob(
        root + '/' + doc.Id + '/' + (doc.Kind === 'offer' ? 'offer/' : 'confirmation/') + format,
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'TES-' + names[doc.Kind] + '-' + doc.Id + '.' + format;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    });
  const bind = (p) =>
    run(async () => {
      await apiRequest(root + '/' + doc.Id + '/erp-link', {
        method: 'POST',
        body: JSON.stringify({ lineId: p.Id, purchasePositionId: Number(erpIds[p.Id]) }),
      });
      await open(doc.Id);
    });
  const unfinished = doc && !doc.CancelledAt && doc.Status !== 2;
  const field = (p, name, label) => (
    <TextField
      key={name}
      type="number"
      label={label}
      size="small"
      inputProps={{ min: name === 'quantity' ? 1 : 0.0001, step: name === 'quantity' ? 1 : 'any' }}
      value={value(p, name)}
      onChange={(e) => patch(p.key, { [name]: e.target.value })}
    />
  );
  return (
    <Stack spacing={2} sx={{ mx: 'auto', maxWidth: 960, width: '100%' }}>
      <Typography variant="h5">Intercompany · Testmandant</Typography>
      {error && <Alert severity="error">{error}</Alert>}
      {ready && (
        <>
          <Stack direction="row" gap={1} flexWrap="wrap">
            <Button onClick={reset} disabled={busy}>
              Neuer Vorgang
            </Button>
            <TextField
              select
              size="small"
              label="Testbelege"
              sx={{ minWidth: 245 }}
              value={doc?.Id || ''}
              onChange={(e) => run(() => open(e.target.value))}
            >
              {list.map((d) => (
                <MenuItem key={d.Id} value={d.Id}>
                  {names[d.Kind]} #{d.Id} · {d.CustomerName} · {status(d)}
                </MenuItem>
              ))}
            </TextField>
            <Button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  if (doc) await open(doc.Id);
                  await refresh();
                })
              }
            >
              Aktualisieren
            </Button>
          </Stack>
          {doc ? (
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Stack spacing={1.5}>
                <Typography variant="h6">
                  {names[doc.Kind]} #{doc.Id} · {doc.CustomerName}
                </Typography>
                <Box>
                  <Chip label={status(doc)} />
                </Box>
                <Stack direction="row" flexWrap="wrap" gap={1}>
                  {doc.ParentId && (
                    <Button onClick={() => run(() => open(doc.ParentId))}>
                      Ursprungsbeleg #{doc.ParentId}
                    </Button>
                  )}
                  {doc.children.map((d) => (
                    <Button key={d.Id} onClick={() => run(() => open(d.Id))}>
                      {names[d.Kind]} #{d.Id}
                    </Button>
                  ))}
                </Stack>
                {doc.lines.map((p) => (
                  <Box key={p.Id} sx={{ borderTop: 1, borderColor: 'divider', pt: 1 }}>
                    <Typography>
                      {p.Article} · {p.QuantityKg} kg ·{' '}
                      {doc.Kind === 'counterSale' || doc.Kind === 'purchase' ? 'Interner Preis' : 'VK'}{' '}
                      {p.SalePrice} €/t
                    </Typography>
                    <Typography variant="body2">
                      {p.InternalPurchase ? 'TES-Lieferseite' : 'Eigene VL'} · {p.SourceBe} · {p.WarehouseId}
                    </Typography>
                    {p.UntilDate && <Typography variant="body2">Reservierung bis {p.UntilDate}</Typography>}
                    {doc.Kind === 'sale' && p.InternalPurchase && (
                      <Typography variant="body2">
                        {p.MatchedPurchaseLineId
                          ? 'Zugeordnet: Test-Bestellposition #' +
                            p.MatchedPurchaseLineId +
                            ' · Test-Gegenauftragsposition #' +
                            p.MatchedSaleLineId
                          : 'Interne Beschaffung offen'}
                      </Typography>
                    )}
                    {doc.Kind === 'purchase' && p.TempPurchasePositionId && (
                      <Typography variant="body2">
                        App-Bestellposition #{p.TempPurchasePositionId} ·{' '}
                        {p.ErpSalesPositionId
                          ? 'ERP-BE ' +
                            p.ErpPurchasePositionId +
                            ' · ERP-Auftragsposition ' +
                            p.ErpSalesPositionId
                          : 'ERP-Zuordnung offen'}
                      </Typography>
                    )}
                    {p.BuyerBe && (
                      <Typography variant="body2">
                        Eigene BE {p.BuyerBe} · {p.BuyerWarehouse} · Gegenauftragsposition {p.SupplierSale}
                      </Typography>
                    )}
                    {p.charges?.map((c, i) => (
                      <Typography variant="body2" key={i}>
                        Charge {c.batch} · {c.quantity} kg
                      </Typography>
                    ))}
                    {doc.Kind === 'purchase' && doc.ErpBuyerId && (
                      <Typography variant="body2">
                        Bestellreferenz TES-IC-{doc.Id} · Positionshinweis TES-IC-POS-{p.Id}
                        {p.ErpWarehouseId && ' · Eingangslager ' + p.ErpWarehouseId}
                      </Typography>
                    )}
                    {doc.Kind === 'purchase' && doc.Status === 1 && unfinished && (
                      <Stack direction="row" gap={1} mt={1}>
                        <TextField
                          size="small"
                          type="number"
                          label="Vorhandene TES-App-Bestellposition (optional)"
                          sx={{ minWidth: 260 }}
                          value={erpIds[p.Id] || ''}
                          onChange={(e) => setErpIds({ ...erpIds, [p.Id]: e.target.value })}
                        />
                        <Button disabled={!erpIds[p.Id] || busy} onClick={() => bind(p)}>
                          Zuordnen
                        </Button>
                      </Stack>
                    )}
                  </Box>
                ))}
                <Stack direction="row" gap={1} flexWrap="wrap">
                  {doc.Kind === 'offer' &&
                    ['pdf', 'xml', 'eml'].map((ext) => (
                      <Button key={ext} disabled={busy} onClick={() => download(ext)}>
                        {ext.toUpperCase()}
                      </Button>
                    ))}
                  {doc.Kind === 'sale' && !doc.CancelledAt && [1, 2].includes(doc.Status) && (
                    <Button onClick={() => download('pdf')}>{doc.Status === 1 ? 'EB' : 'AB'} als PDF</Button>
                  )}
                  {doc.Kind === 'offer' && unfinished && (
                    <>
                      <Button disabled={busy} onClick={() => reuse(true)}>
                        Angebot bearbeiten
                      </Button>
                      <Button variant="contained" disabled={busy} onClick={() => action('accept')}>
                        In Auftrag übernehmen
                      </Button>
                    </>
                  )}
                  {doc.Kind === 'sale' && unfinished && doc.Status === 0 && (
                    <Button onClick={() => action('receipt')}>Eingangsbestätigung erstellen</Button>
                  )}
                  {unfinished && doc.Kind !== 'offer' && !doc.ErpBuyerId && (
                    <Button variant="contained" disabled={busy} onClick={() => action('confirm')}>
                      {doc.Kind === 'sale' ? 'Auftragsbestätigung erstellen' : 'Im Test bestätigen'}
                    </Button>
                  )}
                  {['offer', 'sale'].includes(doc.Kind) && (
                    <Button disabled={busy} onClick={() => reuse(false)}>
                      Als neuen Entwurf kopieren
                    </Button>
                  )}
                  {unfinished && ['offer', 'sale'].includes(doc.Kind) && (
                    <Button color="error" disabled={busy} onClick={() => action('cancel')}>
                      Stornieren
                    </Button>
                  )}
                </Stack>
                {doc.Kind === 'purchase' && unfinished && !doc.ErpBuyerId && (
                  <Stack direction="row" gap={1} flexWrap="wrap">
                    <TextField
                      size="small"
                      label="Internes TES-Kundenkonto"
                      value={buyerId}
                      onChange={(e) => setBuyerId(e.target.value)}
                    />
                    <Button
                      disabled={busy || !buyerId.trim()}
                      onClick={() =>
                        run(async () => {
                          await apiRequest(root + '/' + doc.Id + '/erp-receipt', {
                            method: 'POST',
                            body: JSON.stringify({ buyerId }),
                          });
                          await open(doc.Id);
                          await refresh();
                        })
                      }
                    >
                      Bestehende TES-ERP-Belege abgleichen
                    </Button>
                  </Stack>
                )}
              </Stack>
            </Paper>
          ) : (
            <Stack spacing={2}>
              <Stack direction="row" gap={1} flexWrap="wrap">
                <TextField
                  select
                  size="small"
                  label="Beleg"
                  disabled={!!editing}
                  value={kind}
                  onChange={(e) => {
                    setKind(e.target.value);
                    if (e.target.value === 'sale') setItems((prev) => prev.map((p) => ({ ...p, until: '' })));
                  }}
                >
                  <MenuItem value="sale">Kundenauftrag</MenuItem>
                  <MenuItem value="offer">Angebot</MenuItem>
                </TextField>
                <Button disabled={!!editing} onClick={() => setPicker(true)}>
                  {customer?.name || 'Kunde auswählen'}
                </Button>
              </Stack>
              <OfferCustomerPicker
                open={picker}
                onClose={() => setPicker(false)}
                onSelect={(id) => {
                  setPicker(false);
                  run(async () => {
                    const { data } = await apiRequest('/customers/' + encodeURIComponent(id));
                    setCustomer({ id, name: data?.kd_Name1 || data?.name || id });
                  });
                }}
              />
              <TextField
                select
                label="Quelle der nächsten Position"
                size="small"
                value={internal ? 'supplier' : 'own'}
                onChange={(e) => setInternal(e.target.value === 'supplier')}
              >
                <MenuItem value="supplier">VL der TES-Lieferseite</MenuItem>
                <MenuItem value="own">Eigene TES-VL</MenuItem>
              </TextField>
              <Autocomplete
                options={stock.filter((r) => r.available > 0)}
                value={null}
                inputValue={filter}
                onInputChange={(_, v) => setFilter(v)}
                onChange={(_, v) => {
                  if (v) setItems((a) => [...a, draftLine(v, internal)]);
                  setFilter('');
                }}
                getOptionLabel={(s) =>
                  s.article + ' · ' + s.beNumber + ' · ' + s.warehouseId + ' · ' + s.available + ' kg'
                }
                renderInput={(params) => (
                  <TextField {...params} size="small" label="VL-Position zum Warenkorb hinzufügen" />
                )}
              />
              {items.map((p) => (
                <Paper variant="outlined" key={p.key} sx={{ p: 1.5 }}>
                  <Stack spacing={1}>
                    <Typography>
                      {p.article} · {p.sourceBe} · {p.warehouse}
                    </Typography>
                    <Stack direction="row" gap={1} flexWrap="wrap">
                      {field(p, 'quantity', 'Menge (kg)')}
                      {field(p, 'cost', 'EK (€/t)')}
                      {field(p, 'price', 'VK (€/t)')}
                    </Stack>
                    <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
                      <FormControlLabel
                        control={
                          <Checkbox
                            checked={p.internal}
                            onChange={(e) => patch(p.key, { internal: e.target.checked })}
                          />
                        }
                        label="Interner Einkauf"
                      />
                      {kind === 'offer' && (
                        <TextField
                          label="Reservieren bis (optional)"
                          size="small"
                          type="date"
                          InputLabelProps={{ shrink: true }}
                          value={p.until}
                          onChange={(e) => patch(p.key, { until: e.target.value })}
                        />
                      )}
                      <Button onClick={() => setItems((prev) => prev.filter((x) => x.key !== p.key))}>
                        Entfernen
                      </Button>
                    </Stack>
                  </Stack>
                </Paper>
              ))}
              <Button variant="contained" disabled={busy || !customer?.id || !items.length} onClick={save}>
                {editing ? 'Änderungen speichern' : names[kind] + ' anlegen'}
              </Button>
            </Stack>
          )}
        </>
      )}
    </Stack>
  );
}
