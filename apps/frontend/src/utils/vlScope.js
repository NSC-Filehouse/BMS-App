export const FRUPACK_GROUP_SCOPE = 'frupack-group';

export function buildProductSourceQuery(vlMandantId, vlScope = '') {
  const params = new URLSearchParams();
  if (vlMandantId !== null && vlMandantId !== undefined && String(vlMandantId).trim()) params.set('vlMandantId', vlMandantId);
  if (vlScope === FRUPACK_GROUP_SCOPE) params.set('vlScope', FRUPACK_GROUP_SCOPE);
  return params.size ? `?${params.toString()}` : '';
}

export function isVlReturnStateForMandant(returnState, activeMandantName) {
  const activeName = String(activeMandantName || '').trim().toLowerCase();
  return Boolean(activeName && String(returnState?.activeMandantName || '').trim().toLowerCase() === activeName);
}

export function resolveInitialVlSelection({ mandants, activeMandantName, frupackMandantIds, canViewGroup, returnState }) {
  const active = mandants.find((mandant) => mandant.name.trim().toLowerCase() === activeMandantName.trim().toLowerCase());
  const requestedId = String(returnState?.vlMandantId ?? '');
  if (isVlReturnStateForMandant(returnState, activeMandantName)
    && ((requestedId === FRUPACK_GROUP_SCOPE && canViewGroup)
      || mandants.some((mandant) => String(mandant.id) === requestedId))) {
    return { id: requestedId, restore: true };
  }
  const activeIsFrupack = active && frupackMandantIds.some((id) => String(id) === String(active.id));
  return { id: canViewGroup && activeIsFrupack ? FRUPACK_GROUP_SCOPE : String(active?.id ?? ''), restore: false };
}

export function buildVlDropdownOptions(mandants, { frupackMandantIds, canViewGroup, groupLabel }) {
  const memberIds = new Set(frupackMandantIds.map(String));
  const otherMandants = mandants.filter((mandant) => !memberIds.has(String(mandant.id)));
  const frupackMandants = mandants.filter((mandant) => memberIds.has(String(mandant.id)));
  if (canViewGroup) otherMandants.push({ id: FRUPACK_GROUP_SCOPE, name: groupLabel });
  const byName = (left, right) => left.name.localeCompare(right.name, 'de');
  return [...otherMandants.sort(byName), ...frupackMandants.sort(byName)];
}

export function getVlPositionKey(item) {
  if (item?.positionKey) return String(item.positionKey);
  const id = String(item?.id || '').trim();
  return item?.sourceMandantId === null || item?.sourceMandantId === undefined
    ? id : `${item.sourceMandantId}::${id}`;
}

export function isVlPositionReadOnly(item, activeMandantId, foreignList = false) {
  if (item?.kind === 'option') return true;
  if (foreignList) return true;
  const source = item?.sourceMandantId;
  if (source === null || source === undefined || activeMandantId === null || activeMandantId === undefined) return true;
  return Number(source) !== Number(activeMandantId);
}

export function getForeignVlSourceName(item, activeMandantId) {
  const source = item?.sourceMandantId;
  if (source == null || activeMandantId == null || Number(source) === Number(activeMandantId)) return '';
  return item.sourceMandantName || '';
}

export function getProductSourceMandantId(item, selectedVlMandantId) {
  return String(item?.sourceMandantId ?? (selectedVlMandantId === FRUPACK_GROUP_SCOPE ? '' : selectedVlMandantId) ?? '');
}

export function getForeignStockPurchaseSource(item, group) {
  if (!item || item.kind === 'option') return null;
  const rawMandantId = String(item.sourceMandantId ?? '');
  const mandantId = Number(rawMandantId);
  const warehouseId = item.storageId || item.warehouseId;
  if (!/^\d+$/.test(rawMandantId) || !Number.isSafeInteger(mandantId)
    || (mandantId === 0 && import.meta.env?.VITE_LOCAL_TEST !== 'true')
    || !item.beNumber || !warehouseId || !/^kg$/i.test(item.unit)) return null;
  return { mandantId, beNumber: item.beNumber, warehouseId, group };
}

export function getVlCartProductId(id, source) {
  return source ? `foreign:${source.mandantId}:${id}:${source.warehouseId}` : id;
}
