import { createCustomerOperationId } from './customerCreation.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function deliveryAddressStorageKey(userId, mandant, customerId) {
  return `bms.deliveryAddress.pending.${[userId, mandant, customerId].map((value) => encodeURIComponent(String(value))).join('.')}`;
}
export function readDeliveryAddressPending(storage, key) {
  try {
    const value = JSON.parse(storage.getItem(key) || 'null');
    return UUID.test(value?.id || '') && value?.body && typeof value.body === 'object' && !Array.isArray(value.body) ? value : null;
  } catch { return null; }
}
export function buildDeliveryAddressDraft(input) {
  return Object.fromEntries(['street', 'postalCode', 'city', 'countryId', 'contact', 'pickupTimes']
    .map((field) => [field, String(input?.[field] || '').trim()]));
}
export function deliveryAddressContextMatches(scope, current) {
  return Boolean(scope && current && scope.customerId === current.customerId && scope.mandant === current.mandant);
}
export function keepDeliveryAddressPending(failure) {
  // Only a terminal result from the operation history proves no address was
  // created. Permission/network/refresh failures cannot resolve an earlier send.
  return failure?.payload?.error?.details?.state !== 'failed';
}
export function findExistingDeliveryAddress(addresses, candidate, mandant) {
  const number = String(candidate.lieferanschriftNr ?? '').trim();
  if (candidate.mandant !== mandant || !number) return null;
  const matches = addresses.filter((address) => String(address.addressNo ?? '').trim() === number);
  return matches.length === 1 ? matches[0] : null;
}

export async function submitDeliveryAddress({ base, pending, body, checkOnly, writeEnabled, storage, storageKey }, {
  request, isCurrent, onPreflight, onPending, onAddress, t,
}) {
  if (!isCurrent()) return;
  let operation = pending;
  if (operation) {
    try {
      const { data: status } = await request(`${base}/operations/${encodeURIComponent(operation.id)}`, { cache: 'no-store' });
      if (!isCurrent()) return;
      if (status.state === 'created' && status.address) { onAddress(status.address); return; }
      if (status.state === 'failed') {
        const failure = new Error(status.problem?.detail || status.problem?.title || t('delivery_address_create_failed'));
        failure.payload = { error: { details: { state: 'failed', problem: status.problem } } };
        throw failure;
      }
    } catch (failure) {
      if (!isCurrent()) return;
      // The browser may have saved the operation before it reached the server.
      if (failure.code !== 'DELIVERY_ADDRESS_OPERATION_NOT_FOUND') throw failure;
    }
    if (!writeEnabled) throw new Error(t('delivery_address_write_disabled'));
  } else {
    const { data: checked } = await request(`${base}/check`, { method: 'POST', body: JSON.stringify(body) });
    if (!isCurrent()) return;
    onPreflight(checked);
    if (checked?.ergebnis !== 'anlegbar' || checkOnly || !writeEnabled || (checked.warnungen?.length && !body.warningsAccepted)) return;
    operation = { id: createCustomerOperationId(), body };
    try { storage.setItem(storageKey, JSON.stringify(operation)); }
    catch { throw new Error(t('delivery_address_storage_failed')); }
    onPending(operation);
  }
  const { data: address } = await request(base, {
    method: 'POST', headers: { 'Idempotency-Key': operation.id }, body: JSON.stringify(operation.body),
  });
  if (!address?.id || !address.text) throw new Error(t('delivery_address_create_failed'));
  if (isCurrent()) onAddress(address);
}

export function resolveDeliveryAddressSelection(addresses, id, text) {
  const selectedId = String(id ?? '').trim();
  if (selectedId) return addresses.find((address) => String(address.id) === selectedId) || null;
  const matches = addresses.filter((address) => String(address.text || '').trim() === String(text || '').trim());
  return matches.length === 1 ? matches[0] : null;
}
