import React from 'react';
import CompactAddressOption from '../components/CompactAddressOption.jsx';
import { BackAwareAccordion as Accordion, DisclosureBackButton } from '../components/DisclosureBack.jsx';
import {
  AccordionDetails,
  AccordionSummary,
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import UndoIcon from '@mui/icons-material/Undo';
import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutline';
import EditIcon from '@mui/icons-material/Edit';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { apiRequest, RETRY_API_READ } from '../api/client.js';
import { API_BASE_URL, APP_BASE_PATH } from '../config.js';
import { getStoredLanguage, useI18n } from '../utils/i18n.jsx';
import { navigateToReturn } from '../utils/navigation.js';
import { getDefaultContactName, normalizeContactRanking } from '../utils/contactRanking.js';
import { getMandant } from '../utils/mandant.js';
import { createCustomerOperationId } from '../utils/customerCreation.js';
import { buildDeliveryAddressDraft, deliveryAddressContextMatches, deliveryAddressStorageKey, keepDeliveryAddressPending, readDeliveryAddressPending, resolveDeliveryAddressSelection } from '../utils/deliveryAddressOperation.js';
import { findForeignMandantName } from '../utils/mandantPrefix.js';
import { clearOrderCart, getOrderCartItems } from '../utils/orderCart.js';
import { recoverOrderPositionSource } from '../utils/orderPositionSource.js';
import { clearTempOrderDraft, loadTempOrderDraft, saveTempOrderDraft } from '../utils/tempOrderDraft.js';
import { saveTempOrder } from '../utils/saveTempOrder.js';
import { checkResumeSession } from '../utils/resumeSession.js';
import WpzCommentField from '../components/WpzCommentField.jsx';
import SaleMarginHint from '../components/SaleMarginHint.jsx';
import { isValidSalePrice } from '../utils/salePrice.js';
import ExpandCollapseIndicator from '../components/ExpandCollapseIndicator.jsx';
import DeliveryDateHint from '../components/DeliveryDateHint.jsx';
import PickupAddressField from '../components/PickupAddressField.jsx';
import { findDefaultIncoterm, findIncotermByCode, isFcaIncoterm, normalizePickupFormAddress, applyPickupSuggestion, switchOrderIncoterm } from '../utils/incoterm.js';
import { normalizeWpzFields } from '../utils/wpz.js';
import { getWeekendStatus, nextWeekday } from '../utils/deliveryDate.js';
import { useFeatureAccess } from '../components/FeatureAccess.jsx';
import { PurchaseForOrder } from './OptionOrderPurchase.jsx';
import { isTempOrderEditableStatus, normalizeTempOrderStatus } from '../utils/tempOrderStatus.js';
import {
  CUSTOMER_ORDER_REQUIREMENTS,
  getMissingCustomerOrderRequirements,
} from '../utils/customerOrderRequirements.js';
import {
  getSelectedCustomer as getStoredSelectedCustomer,
  setSelectedCustomer as storeSelectedCustomer,
  clearSelectedCustomer as clearStoredSelectedCustomer,
} from '../utils/customerSelection.js';

function buildAddress(row) {
  const street = row?.kd_Strasse ? String(row.kd_Strasse).trim() : '';
  const plz = row?.kd_PLZ ? String(row.kd_PLZ).trim() : '';
  const ort = row?.kd_Ort ? String(row.kd_Ort).trim() : '';
  const lk = row?.kd_LK ? String(row.kd_LK).trim() : '';
  return [street, [plz, ort].filter(Boolean).join(' '), lk].filter(Boolean).join(', ');
}

function normalizeRepresentativeOptions(representatives, preferredName = '', preferredId = '') {
  const options = (Array.isArray(representatives) ? representatives : [])
    .map((representative) => ({
      id: representative?.id ?? null,
      name: String(representative?.name || '').trim(),
      position: String(representative?.position || '').trim(),
      email: String(representative?.email || '').trim(),
      ranking: normalizeContactRanking(representative?.ranking),
    }))
    .filter((representative) => representative.name);
  const preferred = String(preferredName || '').trim();
  if (preferred && !options.some((representative) => representative.name === preferred
    || (preferredId && String(representative.id) === String(preferredId)))) {
    options.unshift({ id: preferredId || null, name: preferred, position: '', email: '', ranking: null });
  }
  return options;
}

function parsePaymentTextId(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : '';
}

function tomorrow() {
  return nextWeekday();
}

function formatPrice(value) {
  if (value === null || value === undefined || value === '') return '-';
  const num = Number(value);
  if (Number.isFinite(num)) {
    return `${num.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;
  }
  return `${value} EUR`;
}

function inSevenDays() {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  return d.toISOString().slice(0, 10);
}

function createPositionDefaults(overrides = {}) {
  const deliveryDate = String(overrides.deliveryDate || tomorrow()).slice(0, 10);
  return {
    deliveryDate,
    deliveryDateAuto: true,
    valutaDate: String(overrides.valutaDate || deliveryDate).slice(0, 10),
    valutaDateManual: false,
    wpzId: null,
    wpzOriginal: true,
    wpzComment: 'Original verwenden',
    ...overrides,
  };
}

function getValutaDateState(valutaDate, deliveryDate) {
  const normalizedDeliveryDate = String(deliveryDate || '').slice(0, 10);
  const normalizedValutaDate = String(valutaDate || normalizedDeliveryDate).slice(0, 10);
  return {
    valutaDate: normalizedValutaDate,
    valutaDateManual: Boolean(normalizedValutaDate && normalizedDeliveryDate && normalizedValutaDate !== normalizedDeliveryDate),
  };
}

let clientPositionSequence = 0;

function createClientPositionKey(seed = 'position') {
  clientPositionSequence += 1;
  return `${String(seed || 'position')}-${Date.now()}-${clientPositionSequence}`;
}

function getPositionWpzPayload(position) {
  if (!position?.wpzId) {
    return { wpzId: null, wpzOriginal: null, wpzComment: normalizeWpzFields(position).wpzComment || null };
  }
  return { wpzId: position.wpzId, ...normalizeWpzFields(position) };
}

function getPositionKey(position, index) {
  return String(position?.clientKey || position?.id || `${position?.beNumber || 'position'}-${index}`);
}

function formatDeliveryAddressParts(addr) {
  const text = String(addr?.text || '').trim();
  const primary = [String(addr?.name1 || '').trim(), String(addr?.name2 || '').trim()]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!text) {
    return { primary: primary || '-', secondary: '' };
  }
  const parts = text.split(',').map((x) => x.trim()).filter(Boolean);
  if (!primary) {
    return {
      primary: parts[0] || text,
      secondary: parts.slice(1).join(', '),
    };
  }
  const lowerPrimary = primary.toLowerCase();
  const secondaryFromText = text.toLowerCase().startsWith(`${lowerPrimary},`)
    ? text.slice(primary.length + 1).trim()
    : parts.slice(1).join(', ');
  return { primary, secondary: secondaryFromText };
}

function renderDeliveryAddressOption(addr) {
  const { primary, secondary } = formatDeliveryAddressParts(addr);
  return <CompactAddressOption primary={primary} secondary={secondary} />;
}

const PACKAGING_TYPE_LABELS = {
  sackware: { de: 'Sackware', en: 'Bags' },
  'siloware': { de: 'Siloware', en: 'Silo/bulk' },
  'big bags': { de: 'Big Bags', en: 'Big Bags' },
  octa: { de: 'Octa', en: 'Octabins' },
  octabins: { de: 'Octa', en: 'Octabins' },
  andere: { de: 'Andere', en: 'Others' },
  others: { de: 'Andere', en: 'Others' },
  'neutrale sackware': { de: 'NEUTRALE Sackware', en: 'NEUTRAL Bags' },
  'neutral bags': { de: 'NEUTRALE Sackware', en: 'NEUTRAL Bags' },
  'neutrale oktabins': { de: 'NEUTRALE Oktabins', en: 'NEUTRAL Octas' },
  'neutral octas': { de: 'NEUTRALE Oktabins', en: 'NEUTRAL Octas' },
};

function resolvePackagingOption(value, options, lang) {
  const text = String(value || '').trim();
  if (!text) return '';
  const direct = (Array.isArray(options) ? options : [])
    .find((option) => String(option?.text || '').trim().toLowerCase() === text.toLowerCase());
  if (direct) return String(direct.text || '').trim();
  const canonical = normalizePackagingType(text);
  const byCanonical = (Array.isArray(options) ? options : [])
    .find((option) => normalizePackagingType(option?.text) === canonical);
  if (byCanonical) return String(byCanonical.text || '').trim();
  return PACKAGING_TYPE_LABELS[text.toLowerCase()]?.[lang] || text;
}

function findPackagingOption(value, options) {
  const text = String(value || '').trim();
  if (!text) return null;
  const direct = (Array.isArray(options) ? options : [])
    .find((option) => String(option?.text || '').trim().toLowerCase() === text.toLowerCase());
  if (direct) return direct;
  const canonical = normalizePackagingType(text);
  return (Array.isArray(options) ? options : [])
    .find((option) => normalizePackagingType(option?.text) === canonical) || null;
}

function normalizePackagingType(value) {
  const key = String(value || '').trim().toLocaleLowerCase('de-DE').replace(/\s+/g, ' ');
  const canonical = {
    sackware: 'sackware',
    bags: 'sackware',
    siloware: 'siloware',
    'silo/bulk': 'siloware',
    'big bags': 'big bags',
    octa: 'octa',
    octabins: 'octa',
    andere: 'andere',
    others: 'andere',
    'neutrale sackware': 'neutrale sackware',
    'neutral bags': 'neutrale sackware',
    'neutrale oktabins': 'neutrale oktabins',
    'neutral octas': 'neutrale oktabins',
  };
  return canonical[key] || key;
}

export default function TempOrderForm({ preparedOfferOrder } = {}) {
  const { id, offerSourceId } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const location = useLocation();
  const { t, lang } = useI18n();
  const activeMandant = getMandant();
  const { features } = useFeatureAccess();

  const source = location.state?.source || null;
  const procurementOption = features.linkedProcurement ? location.state?.procurementOption : null;
  const savedPurchaseId = procurementOption?.savedPurchaseId;
  const sourceItems = React.useMemo(() => procurementOption ? [procurementOption]
    : Array.isArray(location.state?.sourceItems) ? location.state.sourceItems : null,
  [location.state?.sourceItems, procurementOption]);
  const copyOrder = location.state?.copyOrder || null;
  const copyPositions = Array.isArray(copyOrder?.positions) ? copyOrder.positions : null;
  const isCartCreate = !isEdit && Array.isArray(sourceItems) && sourceItems.length > 0;
  const isCopyCreate = !isEdit && (Boolean(offerSourceId) || copyPositions?.length > 0);
  const isManualCreate = !isEdit && !isCartCreate && !isCopyCreate;
  const isPositionsMode = isEdit || isCartCreate || isCopyCreate || isManualCreate;

  const [loading, setLoading] = React.useState(false);
  const [offerSourceVersion, setOfferSourceVersion] = React.useState('');
  const [offerStockByPosition, setOfferStockByPosition] = React.useState({});
  const [procurementStock, setProcurementStock] = React.useState({});
  const [procurementKey, setProcurementKey] = React.useState(null);
  const procurementRequest = React.useRef(null);
  const createRequest = React.useRef(null);
  const saveInFlight = React.useRef(false);
  const loadedOfferRef = React.useRef('');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [success, setSuccess] = React.useState('');
  const [validationOpen, setValidationOpen] = React.useState(false);
  const [validationMessages, setValidationMessages] = React.useState([]);
  const [deleteLastConfirmOpen, setDeleteLastConfirmOpen] = React.useState(false);
  const [deletingOrder, setDeletingOrder] = React.useState(false);
  const [savedAttachments, setSavedAttachments] = React.useState([]);
  const [pendingAttachmentFiles, setPendingAttachmentFiles] = React.useState([]);
  const [removeAttachmentIds, setRemoveAttachmentIds] = React.useState([]);
  const attachmentInputRef = React.useRef(null);
  const deliveryAddressRequestRef = React.useRef(0);
  const deliveryDateCheckRequestRef = React.useRef(0);
  const customerContextRequestRef = React.useRef(0);
  const paymentEditVersionRef = React.useRef(0);

  const [customerQuery, setCustomerQuery] = React.useState('');
  const [customerOptions, setCustomerOptions] = React.useState([]);
  const [selectedCustomer, setSelectedCustomer] = React.useState(null);
  const [customerOrderRequirements, setCustomerOrderRequirements] = React.useState({
    customerId: '',
    status: 'idle',
    missingFields: [],
  });
  const [representativeOptions, setRepresentativeOptions] = React.useState([]);
  const [customerPaymentDefaultId, setCustomerPaymentDefaultId] = React.useState('');
  const [customerPaymentFallbackText, setCustomerPaymentFallbackText] = React.useState('');
  const [customerReminderInvoicesCount, setCustomerReminderInvoicesCount] = React.useState(0);
  const [positions, setPositions] = React.useState([]);
  const linkedOrder = isEdit && positions.some((position) => position.purchasePositionId);
  const needsPurchase = !isEdit && positions.some((position) => position.procurement);
  const hasSavedPurchase = !isEdit && positions.some((position) => position.savedPurchasePositionId);
  const canSelectProcurementArticle = features.linkedProcurement && !isEdit && !hasSavedPurchase;
  const procurementLine = procurementKey ? positions.find((position) => position.clientKey === procurementKey) : null;
  const nextPurchase = !isEdit && features.linkedProcurement && positions.find((position) => {
    if ((!position.procurementArticle && !position.procurement) || position.savedPurchasePositionId) return false;
    if (position.procurement || position.foreignStock) return true;
    const amount = Number(position.amountInKg);
    const lots = procurementStock[activeMandant + ':' + position.articleIndex];
    return Number.isSafeInteger(amount) && amount > 0 && Array.isArray(lots)
      && !lots.some((lot) => lot.available >= amount);
  });
  const openPurchase = (position) => {
    setPositions(previous => previous.map(item => item.clientKey === position.clientKey && !item.purchaseRequestId
      ? { ...item, purchaseRequestId: createCustomerOperationId() } : item));
    setProcurementKey(position.clientKey);
  };
  const directArticleKeys = [...new Set(positions.filter((position) => position.procurementArticle && !position.foreignStock).map((position) => position.articleIndex))].join('\u001f');
  React.useEffect(() => {
    if (!features.linkedProcurement || !directArticleKeys) return;
    const controller = new AbortController();
    for (const articleIndex of directArticleKeys.split('\u001f')) {
      apiRequest('/temp-orders/procurement/stock?articleIndex=' + encodeURIComponent(articleIndex), { signal: controller.signal })
        .then(({ data }) => {
          if (!controller.signal.aborted) setProcurementStock((previous) => ({ ...previous, [activeMandant + ':' + articleIndex]: data || [] }));
        }).catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    }
    return () => controller.abort();
  }, [activeMandant, directArticleKeys, features.linkedProcurement]);
  const [editingArticleKey, setEditingArticleKey] = React.useState('');
  const [editingArticleValue, setEditingArticleValue] = React.useState('');
  const [mandants, setMandants] = React.useState([]);
  const [deliveryAddressOptions, setDeliveryAddressOptions] = React.useState([]);
  const [deliveryAddressCountryOptions, setDeliveryAddressCountryOptions] = React.useState([]);
  const [newDeliveryAddressOpen, setNewDeliveryAddressOpen] = React.useState(false);
  const [newDeliveryAddressSaving, setNewDeliveryAddressSaving] = React.useState(false);
  const [newDeliveryAddressError, setNewDeliveryAddressError] = React.useState('');
  const [newDeliveryAddressContext, setNewDeliveryAddressContext] = React.useState(null);
  const [newDeliveryAddressPending, setNewDeliveryAddressPending] = React.useState(null);
  const [newDeliveryAddressPreview, setNewDeliveryAddressPreview] = React.useState(null);
  const [newDeliveryAddressConfirmed, setNewDeliveryAddressConfirmed] = React.useState(false);
  const [newDeliveryAddressReason, setNewDeliveryAddressReason] = React.useState('');
  const [newDeliveryAddressWarningsAccepted, setNewDeliveryAddressWarningsAccepted] = React.useState(false);
  const newDeliveryAddressBusyRef = React.useRef(false);
  const newDeliveryAddressScopeRef = React.useRef(null);
  const [newDeliveryAddressCustomer, setNewDeliveryAddressCustomer] = React.useState(null);
  const [newDeliveryAddressDraft, setNewDeliveryAddressDraft] = React.useState({
    street: '',
    postalCode: '',
    city: '',
    countryId: '',
    pickupTimes: '',
    contact: '',
  });
  const [deliveryDateStatuses, setDeliveryDateStatuses] = React.useState({});
  const [paymentTextOptions, setPaymentTextOptions] = React.useState([]);
  const [incotermOptions, setIncotermOptions] = React.useState([]);
  const [addPosOpen, setAddPosOpen] = React.useState(false);
  const [addPosQuery, setAddPosQuery] = React.useState('');
  const [addPosOptions, setAddPosOptions] = React.useState([]);
  const [addPosProduct, setAddPosProduct] = React.useState(null);
  const [addPosQty, setAddPosQty] = React.useState('');
  const [addPosSalePrice, setAddPosSalePrice] = React.useState('');
  const [addPosDeliveryDate, setAddPosDeliveryDate] = React.useState(tomorrow());
  const [addPosDeliveryDateAuto, setAddPosDeliveryDateAuto] = React.useState(true);
  const [addPosValutaDate, setAddPosValutaDate] = React.useState(tomorrow());
  const [addPosValutaDateManual, setAddPosValutaDateManual] = React.useState(false);
  const [addPosError, setAddPosError] = React.useState('');
  const [addPosWpzId, setAddPosWpzId] = React.useState(null);
  const [addPosWpzOriginal, setAddPosWpzOriginal] = React.useState(true);
  const [addPosWpzComment, setAddPosWpzComment] = React.useState('Original verwenden');
  const [addPosOriginalPackagingType, setAddPosOriginalPackagingType] = React.useState('');
  const [addPosOriginalPackagingTypeId, setAddPosOriginalPackagingTypeId] = React.useState(null);
  const addPosOptionsWithSelection = React.useMemo(() => {
    if (!addPosProduct) return addPosOptions;
    const exists = addPosOptions.some((x) => String(x?.id || '') === String(addPosProduct?.id || ''));
    return exists ? addPosOptions : [addPosProduct, ...addPosOptions];
  }, [addPosOptions, addPosProduct]);
  const addPosAvailableAmount = React.useMemo(() => {
    if (addPosProduct?.procurementArticle) return null;
    const backendAvailable = Number(addPosProduct?.availableAmount);
    if (Number.isFinite(backendAvailable)) return Math.max(backendAvailable, 0);
    const total = Number(addPosProduct?.amount);
    const reserved = Number(addPosProduct?.reserved);
    if (!Number.isFinite(total)) return null;
    if (!Number.isFinite(reserved)) return total;
    return Math.max(total - reserved, 0);
  }, [addPosProduct]);

  const deliveryDateSignature = React.useMemo(() => (
    [
      ...(Array.isArray(positions) ? positions.map((position) => String(position?.deliveryDate || '').trim()) : []),
      addPosOpen ? String(addPosDeliveryDate || '').trim() : '',
    ].filter(Boolean).filter((date, index, values) => values.indexOf(date) === index).join('|')
  ), [addPosDeliveryDate, addPosOpen, positions]);

  const [form, setForm] = React.useState({
    clientReferenceId: '',
    customerOrderNumber: '',
    clientName: '',
    clientAddress: '',
    clientRepresentative: '',
    clientRepresentativeId: '',
    comment: '',
    supplier: '',
    specialPaymentCondition: false,
    specialPaymentText: '',
    specialPaymentId: '',
    incotermText: '',
    incotermId: '',
    packagingType: '',
    packagingTypeId: '',
    deliveryAddress: '',
    deliveryAddressId: '',
    deliveryAddressManual: false,
    deliveryAddressNewlyCreated: false,
  });
  const isFca = isFcaIncoterm(form.incotermText);
  const addressModeCacheRef = React.useRef({});
  const [pickupAddressStatus, setPickupAddressStatus] = React.useState({ loading: false, conflict: false, error: '' });
  const pickupPositionSignature = React.useMemo(() => JSON.stringify(positions.filter((position) => position.beNumber && !position.procurement).map((position) => ({
    beNumber: String(position.beNumber || '').trim(), warehouseId: String(position.warehouseId || position.warehouse || '').trim(),
  }))), [positions]);
  const pickupContextKey = `${activeMandant}|${form.clientReferenceId}|${pickupPositionSignature}`;
  const updatePickupAddress = React.useCallback((value) => {
    setForm((previous) => isFcaIncoterm(previous.incotermText)
      ? { ...normalizePickupFormAddress(previous), deliveryAddress: value } : previous);
  }, []);
  const suggestPickupAddress = React.useCallback((value, previousSuggestion) => {
    setForm((previous) => applyPickupSuggestion(previous, value, previousSuggestion));
  }, []);
  React.useEffect(() => {
    if (!isFca || (form.deliveryAddressManual && String(form.deliveryAddressId ?? '') === '' && !form.deliveryAddressNewlyCreated)) return;
    setForm((previous) => isFcaIncoterm(previous.incotermText) ? normalizePickupFormAddress(previous) : previous);
  }, [isFca, form.deliveryAddressManual, form.deliveryAddressId, form.deliveryAddressNewlyCreated]);
  newDeliveryAddressScopeRef.current = { customerId: String(form.clientReferenceId || '').trim(), mandant: activeMandant };
  React.useEffect(() => {
    if (newDeliveryAddressContext && !deliveryAddressContextMatches(newDeliveryAddressContext, newDeliveryAddressScopeRef.current)) {
      setNewDeliveryAddressOpen(false);
      setNewDeliveryAddressContext(null);
      setNewDeliveryAddressPending(null);
    }
  }, [activeMandant, form.clientReferenceId, newDeliveryAddressContext]);
  const [draftUserId, setDraftUserId] = React.useState('');
  const [serverModifiedAt, setServerModifiedAt] = React.useState('');
  const [draftOriginalModifiedAt, setDraftOriginalModifiedAt] = React.useState('');
  const draftUserIdRef = React.useRef('');
  const [initialDataReady, setInitialDataReady] = React.useState(false);
  const [draftDecisionReady, setDraftDecisionReady] = React.useState(false);
  const [pendingDraft, setPendingDraft] = React.useState(null);
  const [restoredFilesMissing, setRestoredFilesMissing] = React.useState(false);
  const [restoredServerChanged, setRestoredServerChanged] = React.useState(false);
  const draftDecisionKeyRef = React.useRef('');
  const draftReadyKeyRef = React.useRef('');
  const draftTouchedRef = React.useRef(false);
  const draftBaselineRef = React.useRef('');
  const draftSavedRef = React.useRef(false);
  const draftSnapshotRef = React.useRef(null);
  const draftContext = React.useMemo(() => ({
    userId: draftUserId,
    mandant: activeMandant,
    orderId: isEdit ? `edit:${id}` : (offerSourceId ? `offer:${offerSourceId}:${offerSourceVersion}`
      : (savedPurchaseId ? `purchase:${savedPurchaseId}` : procurementOption ? `option:${procurementOption.optionPositionId}` : 'new')),
  }), [activeMandant, draftUserId, id, isEdit, offerSourceId, offerSourceVersion, procurementOption, savedPurchaseId]);
  const draftScopeKey = `${draftUserId}\u001f${activeMandant}\u001f${draftContext.orderId}`;
  const [packagingOptions, setPackagingOptions] = React.useState([]);
  const packagingTouchedRef = React.useRef(false);
  const packagingCacheRef = React.useRef(new Map());
  const packagingRequestsRef = React.useRef(new Map());
  const addPosPackagingBeNumberRef = React.useRef('');
  const draftData = {
    form,
    positions,
    removeAttachmentIds,
    hadPendingAttachments: restoredFilesMissing || pendingAttachmentFiles.length > 0,
    ...(createRequest.current ? { clientRequestId: createRequest.current } : {}),
    ...(procurementRequest.current ? { procurementRequestId: procurementRequest.current } : {}),
    serverModifiedAt: draftOriginalModifiedAt,
    ui: {
      customerQuery,
      selectedCustomer,
      editingArticleKey,
      editingArticleValue,
      newDeliveryAddressOpen,
      newDeliveryAddressDraft,
      newDeliveryAddressCustomer,
      addPosOpen,
      addPosQuery,
      addPosProduct,
      addPosQty,
      addPosSalePrice,
      addPosDeliveryDate,
      addPosDeliveryDateAuto,
      addPosValutaDate,
      addPosValutaDateManual,
      addPosWpzId,
      addPosWpzOriginal,
      addPosWpzComment,
      addPosOriginalPackagingType,
      addPosOriginalPackagingTypeId,
    },
  };
  const draftSerialized = JSON.stringify(draftData);

  React.useEffect(() => {
    draftSavedRef.current = false;
    createRequest.current = null;
    procurementRequest.current = null;
    draftSnapshotRef.current = null;
    setPendingDraft(null);
    setDraftDecisionReady(false);
    setRestoredFilesMissing(false);
    setRestoredServerChanged(false);
  }, [draftScopeKey]);

  React.useEffect(() => {
    let alive = true;
    const identify = async () => {
      const headers = new Headers();
      const language = getStoredLanguage();
      if (language) headers.set('x-lang', language);
      const result = await checkResumeSession(() => {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 8000);
        return fetch(`${API_BASE_URL}/me`, { headers, cache: 'no-store', signal: controller.signal })
          .finally(() => window.clearTimeout(timeout));
      });
      if (alive && result.status === 'authenticated') {
        const nextUserId = result.userId;
        if (draftUserIdRef.current && draftUserIdRef.current.toLowerCase() !== nextUserId.toLowerCase()) {
          window.location.assign(`${APP_BASE_PATH}/`);
          return;
        }
        draftUserIdRef.current = nextUserId;
        setDraftUserId(nextUserId);
      }
    };
    void identify();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void identify();
    };
    window.addEventListener(RETRY_API_READ, identify);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      window.removeEventListener(RETRY_API_READ, identify);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  React.useEffect(() => {
    let alive = true;
    apiRequest('/mandants')
      .then((response) => {
        if (alive) setMandants(Array.isArray(response?.data) ? response.data : []);
      })
      .catch(() => {
        if (alive) setMandants([]);
      });
    return () => { alive = false; };
  }, []);

  React.useEffect(() => {
    let alive = true;
    apiRequest('/temp-orders/packaging-types')
      .then((response) => {
        if (alive) setPackagingOptions(Array.isArray(response?.data) ? response.data : []);
      })
      .catch(() => {
        if (alive) setPackagingOptions([]);
      });
    return () => { alive = false; };
  }, [lang]);

  const loadOriginalPackagingInfo = React.useCallback(async (beNumber) => {
    const key = String(beNumber || '').trim();
    if (!key) return { text: '', id: null };
    const cacheKey = `${lang}:${key}`;

    if (packagingCacheRef.current.has(cacheKey)) {
      return packagingCacheRef.current.get(cacheKey) || { text: '', id: null };
    }

    const existingRequest = packagingRequestsRef.current.get(cacheKey);
    if (existingRequest) return existingRequest;

    const request = apiRequest(`/temp-orders/meta/by-be-number/${encodeURIComponent(key)}`)
      .then((res) => {
        const raw = String(res?.data?.packagingType || '').trim();
        const resolved = resolvePackagingOption(raw, packagingOptions, lang);
        const result = {
          text: resolved,
          id: Number(res?.data?.packagingTypeId) > 0 ? Number(res.data.packagingTypeId) : null,
        };
        packagingCacheRef.current.set(cacheKey, result);
        return result;
      })
      .catch(() => {
        const result = { text: '', id: null };
        packagingCacheRef.current.set(cacheKey, result);
        return result;
      })
      .finally(() => {
        packagingRequestsRef.current.delete(cacheKey);
      });
    packagingRequestsRef.current.set(cacheKey, request);
    return request;
  }, [lang, packagingOptions]);

  const resolvePaymentTextById = React.useCallback((id) => {
    const idNum = Number(id);
    if (!Number.isFinite(idNum) || idNum <= 0) return null;
    const hit = paymentTextOptions.find((x) => Number(x.id) === idNum);
    return hit ? { id: idNum, text: String(hit.text || '') } : null;
  }, [paymentTextOptions]);
  const customerPaymentDefaultText = resolvePaymentTextById(customerPaymentDefaultId)?.text || customerPaymentFallbackText;
  const loadDeliveryAddresses = React.useCallback(async (clientReferenceId, options = {}) => {
    const requestId = deliveryAddressRequestRef.current + 1;
    deliveryAddressRequestRef.current = requestId;
    const id = String(clientReferenceId || '').trim();
    if (!id) {
      setDeliveryAddressOptions([]);
      return [];
    }
    try {
      const res = await apiRequest(`/customers/${encodeURIComponent(id)}/delivery-addresses`);
      const list = Array.isArray(res?.data) ? res.data : [];
      if (deliveryAddressRequestRef.current === requestId) setDeliveryAddressOptions(list);
      return list;
    } catch (error) {
      if (deliveryAddressRequestRef.current === requestId) setDeliveryAddressOptions([]);
      if (options.throwOnError) throw error;
      return [];
    }
  }, []);

  const deliveryAddressScopeIsCurrent = (scope) => deliveryAddressContextMatches(scope, newDeliveryAddressScopeRef.current) && getMandant() === scope.mandant;

  const openNewDeliveryAddressDialog = React.useCallback(async () => {
    if (newDeliveryAddressBusyRef.current) return;
    const customerId = String(form.clientReferenceId || '').trim();
    const scope = { customerId, mandant: activeMandant };
    if (!customerId) { setError(t('validation_customer_required')); return; }
    newDeliveryAddressBusyRef.current = true;
    setNewDeliveryAddressError('');
    setNewDeliveryAddressContext(null);
    setNewDeliveryAddressPending(null);
    setNewDeliveryAddressPreview(null);
    setNewDeliveryAddressConfirmed(false);
    setNewDeliveryAddressReason('');
    setNewDeliveryAddressWarningsAccepted(false);
    try {
      const customerPromise = selectedCustomer && String(selectedCustomer?.kd_KdNR || '').trim() === customerId
        ? Promise.resolve(selectedCustomer)
        : apiRequest('/customers/' + encodeURIComponent(customerId)).then((response) => response?.data || null);
      const [addresses, customer, countryResponse, contextResponse] = await Promise.all([
        loadDeliveryAddresses(customerId, { throwOnError: true }), customerPromise,
        apiRequest('/delivery-address-country-types'),
        apiRequest('/customers/' + encodeURIComponent(customerId) + '/delivery-addresses/context', { cache: 'no-store' }),
      ]);
      if (!deliveryAddressScopeIsCurrent(scope)) return;
      const ctx = contextResponse.data;
      const countries = Array.isArray(countryResponse?.data) ? countryResponse.data : [];
      if (!countries.length) throw new Error(t('delivery_address_country_load_error'));
      const storageKey = deliveryAddressStorageKey(ctx.userId, scope.mandant, customerId);
      const stored = readDeliveryAddressPending(sessionStorage, storageKey);
      const pending = ctx.pending || stored;
      setNewDeliveryAddressContext({ ...scope, ...ctx, apiMandant: ctx.mandant, mandant: scope.mandant, storageKey });
      setDeliveryAddressCountryOptions(countries);
      const resolvedCustomer = customer || {};
      const defaultCountry = countries.find((country) => String(country.id).toUpperCase() === String(resolvedCustomer.kd_LK || '').trim().toUpperCase());
      setNewDeliveryAddressCustomer(resolvedCustomer);
      setNewDeliveryAddressDraft(pending ? buildDeliveryAddressDraft(pending.body) : {
        street: addresses.length ? '' : String(resolvedCustomer.kd_Strasse || ''),
        postalCode: addresses.length ? '' : String(resolvedCustomer.kd_PLZ || ''),
        city: addresses.length ? '' : String(resolvedCustomer.kd_Ort || ''),
        countryId: addresses.length ? '' : String(defaultCountry?.id || ''), pickupTimes: '', contact: '',
      });
      if (pending) {
        setNewDeliveryAddressPending(pending);
        try { sessionStorage.setItem(storageKey, JSON.stringify(pending)); } catch { /* Server history still retains the pending request. */ }
        setNewDeliveryAddressConfirmed(pending.body.confirmed === true);
        setNewDeliveryAddressReason(pending.body.reason || '');
        setNewDeliveryAddressWarningsAccepted(pending.body.warningsAccepted === true);
      }
      setNewDeliveryAddressOpen(true);
    } catch (failure) {
      if (deliveryAddressScopeIsCurrent(scope)) {
        setNewDeliveryAddressOpen(true);
        setNewDeliveryAddressError(failure?.message || t('delivery_address_load_error'));
      }
    } finally { newDeliveryAddressBusyRef.current = false; }
  }, [activeMandant, form.clientReferenceId, loadDeliveryAddresses, selectedCustomer, t]);

  const closeNewDeliveryAddressDialog = React.useCallback(() => {
    if (newDeliveryAddressBusyRef.current) return;
    setNewDeliveryAddressOpen(false);
    setNewDeliveryAddressError('');
  }, []);

  const updateNewDeliveryAddress = (field, value) => {
    setNewDeliveryAddressDraft((previous) => ({ ...previous, [field]: value }));
    setNewDeliveryAddressPreview(null);
    setNewDeliveryAddressConfirmed(false);
    setNewDeliveryAddressReason('');
    setNewDeliveryAddressWarningsAccepted(false);
    setNewDeliveryAddressError('');
  };

  const selectDeliveryAddressResult = (address, scope, newlyCreated) => {
    if (!deliveryAddressScopeIsCurrent(scope)) return;
    setDeliveryAddressOptions((previous) => previous.some((entry) => String(entry.id) === String(address.id))
      ? previous.map((entry) => String(entry.id) === String(address.id) ? address : entry) : [...previous, address]);
    setForm((previous) => ({ ...previous, deliveryAddress: address.text, deliveryAddressId: String(address.id),
      deliveryAddressManual: false, deliveryAddressNewlyCreated: newlyCreated }));
    setNewDeliveryAddressOpen(false);
    setNewDeliveryAddressPending(null);
    try { sessionStorage.removeItem(scope.storageKey); } catch { /* A retained completed key only replays the same result. */ }
  };

  const useExistingDeliveryAddress = async (candidate) => {
    const scope = newDeliveryAddressContext;
    if (newDeliveryAddressBusyRef.current || newDeliveryAddressPending || !deliveryAddressScopeIsCurrent(scope)) return;
    newDeliveryAddressBusyRef.current = true; setNewDeliveryAddressSaving(true);
    try {
      const addresses = await loadDeliveryAddresses(scope.customerId, { throwOnError: true });
      const address = candidate.mandant === scope.apiMandant
        ? addresses.find((entry) => Number(entry.addressNo) === Number(candidate.lieferanschriftNr)) : null;
      if (!address) throw new Error(t('delivery_address_load_error'));
      selectDeliveryAddressResult(address, scope, false);
    } catch (failure) { if (deliveryAddressScopeIsCurrent(scope)) setNewDeliveryAddressError(failure.message); }
    finally { newDeliveryAddressBusyRef.current = false; setNewDeliveryAddressSaving(false); }
  };

  const saveNewDeliveryAddress = async (checkOnly = false) => {
    const scope = newDeliveryAddressContext;
    if (newDeliveryAddressBusyRef.current || !scope || (!scope.apiAvailable && !newDeliveryAddressPending) || !deliveryAddressScopeIsCurrent(scope)) return;
    let pending = newDeliveryAddressPending;
    const draft = buildDeliveryAddressDraft(newDeliveryAddressDraft);
    if (!pending) {
      if ([draft.street, draft.postalCode, draft.city, draft.countryId].some((value) => !value)) {
        setNewDeliveryAddressError(t('delivery_address_required_fields')); return;
      }
      if (!deliveryAddressCountryOptions.some((country) => String(country.id).toUpperCase() === draft.countryId.toUpperCase())) {
        setNewDeliveryAddressError(t('delivery_address_country_invalid')); return;
      }
    }
    newDeliveryAddressBusyRef.current = true;
    setNewDeliveryAddressSaving(true); setNewDeliveryAddressError('');
    try {
      if (pending) {
        try {
          const status = (await apiRequest('/customers/' + encodeURIComponent(scope.customerId) + '/delivery-addresses/operations/' + encodeURIComponent(pending.id), { cache: 'no-store' })).data;
          if (!deliveryAddressScopeIsCurrent(scope)) return;
          if (status.state === 'created' && status.address) { selectDeliveryAddressResult(status.address, scope, true); return; }
          if (status.state === 'failed') {
            const failure = new Error(status.problem?.detail || status.problem?.title || t('delivery_address_create_failed'));
            failure.payload = { error: { details: { state: 'failed', problem: status.problem } } };
            throw failure;
          }
        } catch (failure) {
          // A locally persisted key may not have reached the history yet.
          if (failure.code !== 'DELIVERY_ADDRESS_OPERATION_NOT_FOUND') throw failure;
        }
        if (!scope.writeEnabled) throw new Error(t('delivery_address_write_disabled'));
      }
      if (!pending) {
        const body = { ...draft, confirmed: newDeliveryAddressConfirmed, reason: newDeliveryAddressReason.trim(), warningsAccepted: newDeliveryAddressWarningsAccepted };
        const checked = (await apiRequest('/customers/' + encodeURIComponent(scope.customerId) + '/delivery-addresses/check', { method: 'POST', body: JSON.stringify(body) })).data;
        if (!deliveryAddressScopeIsCurrent(scope)) return;
        setNewDeliveryAddressPreview(checked);
        if (checked?.ergebnis !== 'anlegbar') {
          if (checked?.fehler?.length) setNewDeliveryAddressError(checked.fehler.map((entry) => entry.abhilfe || entry.nachricht || entry.code).join(' '));
          return;
        }
        if (checkOnly || !scope.writeEnabled || (checked.warnungen?.length && !newDeliveryAddressWarningsAccepted)) return;
        const operation = { id: createCustomerOperationId(), body };
        try { sessionStorage.setItem(scope.storageKey, JSON.stringify(operation)); }
        catch { throw new Error(t('delivery_address_storage_failed')); }
        pending = operation;
        setNewDeliveryAddressPending(pending);
      }
      const response = await apiRequest('/customers/' + encodeURIComponent(scope.customerId) + '/delivery-addresses', {
        method: 'POST', headers: { 'Idempotency-Key': pending.id }, body: JSON.stringify(pending.body),
      });
      if (!response?.data?.id || !response.data.text) throw new Error(t('delivery_address_create_failed'));
      if (!deliveryAddressScopeIsCurrent(scope)) return;
      selectDeliveryAddressResult(response.data, scope, true);
    } catch (failure) {
      if (!deliveryAddressScopeIsCurrent(scope)) return;
      const problem = failure.payload?.error?.details?.problem;
      if (problem?.ergebnis || problem?.vorhanden || problem?.warnungen) {
        setNewDeliveryAddressPreview({ ...problem, ergebnis: problem.ergebnis || (problem.vorhanden ? 'dubletten' : 'ungueltig') });
        if (!pending || !keepDeliveryAddressPending(failure)) { setNewDeliveryAddressConfirmed(false); setNewDeliveryAddressWarningsAccepted(false); }
      }
      if (pending && !keepDeliveryAddressPending(failure)) {
        try { sessionStorage.removeItem(scope.storageKey); } catch { /* The stored key only replays this failed result. */ }
        setNewDeliveryAddressPending(null);
      }
      setNewDeliveryAddressError(failure?.message || t('delivery_address_create_failed'));
    } finally { newDeliveryAddressBusyRef.current = false; setNewDeliveryAddressSaving(false); }
  };

  React.useEffect(() => {
    if (isFca || form.deliveryAddressManual || !String(form.deliveryAddress || '').trim()) {
      return;
    }
    const matchingAddress = resolveDeliveryAddressSelection(deliveryAddressOptions, form.deliveryAddressId, form.deliveryAddress);
    if (!matchingAddress || String(form.deliveryAddressId || '') === String(matchingAddress.id || '')) return;
    setForm((prev) => {
      if (prev.deliveryAddressManual || prev.deliveryAddressId !== form.deliveryAddressId || prev.deliveryAddress !== form.deliveryAddress
        || String(prev.deliveryAddressId || '') === String(matchingAddress.id || '')) return prev;
      return { ...prev, deliveryAddressId: matchingAddress.id };
    });
  }, [isFca, deliveryAddressOptions, form.deliveryAddress, form.deliveryAddressId, form.deliveryAddressManual]);

  React.useEffect(() => {
    if (isFca || form.deliveryAddressManual || String(form.deliveryAddress || '').trim() || deliveryAddressOptions.length !== 1) {
      return;
    }
    const onlyAddress = deliveryAddressOptions[0];
    if (!String(onlyAddress?.text || '').trim()) return;
    setForm((prev) => {
      if (prev.deliveryAddressManual || String(prev.deliveryAddress || '').trim()) return prev;
      return {
        ...prev,
        deliveryAddress: onlyAddress.text,
        deliveryAddressId: onlyAddress.id || '',
      };
    });
  }, [isFca, deliveryAddressOptions, form.deliveryAddress, form.deliveryAddressManual]);

  React.useEffect(() => {
    const dates = deliveryDateSignature ? deliveryDateSignature.split('|') : [];
    const requestId = deliveryDateCheckRequestRef.current + 1;
    deliveryDateCheckRequestRef.current = requestId;
    const fallback = Object.fromEntries(dates.map((date) => [date, getWeekendStatus(date, { showHint: false })]));
    if (!dates.length) {
      setDeliveryDateStatuses({});
      return undefined;
    }

    const customerId = String(form.clientReferenceId || '').trim();
    const deliveryAddressId = String(form.deliveryAddressId || '').trim();
    if (isFca || !customerId || form.deliveryAddressManual || !deliveryAddressId) {
      setDeliveryDateStatuses(fallback);
      return undefined;
    }

    let alive = true;
    apiRequest('/delivery-calendar/check', {
      method: 'POST',
      body: JSON.stringify({
        customerId,
        deliveryAddressId,
        dates,
      }),
    }).then((response) => {
      if (!alive || deliveryDateCheckRequestRef.current !== requestId) return;
      const statuses = Array.isArray(response?.data) ? response.data : [];
      const statusByDate = new Map(statuses.map((status) => [String(status?.date || '').slice(0, 10), status]));
      const merged = Object.fromEntries(dates.map((date) => [date, statusByDate.get(date) || getWeekendStatus(date, { showHint: false })]));
      setDeliveryDateStatuses(merged);

      setPositions((previous) => {
        let changed = false;
        const next = previous.map((position) => {
          const currentDate = String(position?.deliveryDate || '').slice(0, 10);
          const status = statusByDate.get(currentDate);
          if (!position?.deliveryDateAuto || !status?.suggestedDate || (!status.isWeekend && !status.isHoliday)) {
            return position;
          }
          changed = true;
          return {
            ...position,
            deliveryDate: status.suggestedDate,
            ...(position.valutaDateManual ? {} : { valutaDate: status.suggestedDate }),
          };
        });
        return changed ? next : previous;
      });

      if (addPosOpen && addPosDeliveryDateAuto) {
        const addStatus = statusByDate.get(String(addPosDeliveryDate || '').slice(0, 10));
        if (addStatus?.suggestedDate && (addStatus.isWeekend || addStatus.isHoliday)) {
          setAddPosDeliveryDate(addStatus.suggestedDate);
          if (!addPosValutaDateManual) setAddPosValutaDate(addStatus.suggestedDate);
        }
      }
    }).catch(() => {
      if (!alive || deliveryDateCheckRequestRef.current !== requestId) return;
      // A calendar lookup must never block the order flow. If the scope or
      // central calendar cannot be confirmed, keep the warning suppressed.
      setDeliveryDateStatuses(fallback);
    });

    return () => { alive = false; };
  }, [isFca, addPosDeliveryDate, addPosDeliveryDateAuto, addPosOpen, addPosValutaDateManual, deliveryDateSignature, form.clientReferenceId, form.deliveryAddressId, form.deliveryAddressManual]);

  const loadCustomerContext = React.useCallback(async (id, {
    detail, preferredName = '', preferredId = '', fallbackPayment, selectedCustomerPaymentId,
    applyPayment = false,
  } = {}) => {
    const customerId = String(id || '').trim();
    const requestId = ++customerContextRequestRef.current;
    const paymentVersion = paymentEditVersionRef.current;
    setCustomerOrderRequirements({ customerId, status: customerId ? 'checking' : 'idle', missingFields: [] });
    let customer = detail;
    if (customerId && customer === undefined) {
      try {
        const response = await apiRequest(`/customers/${encodeURIComponent(customerId)}?includeActivities=0`);
        customer = response?.data;
      } catch {
        customer = null;
      }
    }
    if (requestId !== customerContextRequestRef.current) return;
    if (customerId) {
      const missingFields = customer ? getMissingCustomerOrderRequirements(customer) : [];
      const status = customer ? (missingFields.length ? 'missing' : 'complete') : 'error';
      setCustomerOrderRequirements({ customerId, status, missingFields });
    }
    const preferred = String(preferredName || '').trim();
    const options = normalizeRepresentativeOptions(customer?.representatives, preferred, preferredId);
    const contactName = preferred || getDefaultContactName(options);
    const contact = options.find((option) => Number(preferredId) > 0 && Number(option.id) === Number(preferredId))
      || options.find((option) => option.name === contactName);
    setRepresentativeOptions(options);
    setCustomerReminderInvoicesCount(Number(customer?.reminderInvoicesCount) || 0);

    const fallbackId = parsePaymentTextId(fallbackPayment?.id);
    const paymentId = parsePaymentTextId(customer?.kd_Zahltext) || parsePaymentTextId(selectedCustomerPaymentId) || fallbackId;
    const paymentText = paymentId && paymentId === fallbackId ? String(fallbackPayment?.text || '') : '';
    setCustomerPaymentDefaultId(paymentId);
    setCustomerPaymentFallbackText(paymentText);
    setForm((prev) => ({
      ...prev,
      clientRepresentative: contact?.name || preferred,
      clientRepresentativeId: contact?.id ?? preferredId ?? '',
      ...(applyPayment && paymentEditVersionRef.current === paymentVersion
        && (!prev.specialPaymentCondition || !prev.specialPaymentId || !paymentId)
        ? { specialPaymentId: paymentId, specialPaymentText: paymentText }
        : {}),
    }));
  }, []);

  React.useEffect(() => {
    const offerScope = offerSourceId ? `${activeMandant}:${offerSourceId}` : '';
    if (offerScope && loadedOfferRef.current === offerScope) return undefined;
    let alive = true;
    let loadFailed = false;
    setInitialDataReady(false);
    if (!isEdit) setDraftOriginalModifiedAt('');
    const run = async () => {
      if (isEdit) {
        try {
          setLoading(true);
          const res = await apiRequest(`/temp-orders/${encodeURIComponent(id)}`);
          if (!alive) return;
          const d = res?.data || {};
          setServerModifiedAt(String(d.lastModifiedDate || ''));
          setDraftOriginalModifiedAt(String(d.lastModifiedDate || ''));
          const loadedStatus = normalizeTempOrderStatus(d.orderStatus, d.completed);
          if (d.readOnly || !isTempOrderEditableStatus(loadedStatus, d.completed)) {
            navigate(`/temp-orders/${encodeURIComponent(id)}`, {
              replace: true,
              state: location.state?.afterSaveReturnTo
                ? { returnTo: location.state.afterSaveReturnTo }
                : location.state?.returnTo
                  ? { returnTo: location.state.returnTo }
                  : null,
            });
            return;
          }
          setPendingAttachmentFiles([]);
          setRemoveAttachmentIds([]);
          setSavedAttachments(Array.isArray(d.attachments) ? d.attachments : []);
          setForm({
            clientReferenceId: d.clientReferenceId || '',
            customerOrderNumber: d.customerOrderNumber || '',
            clientName: d.clientName || '',
            clientAddress: d.clientAddress || '',
            clientRepresentative: d.clientRepresentative || '',
            clientRepresentativeId: d.clientRepresentativeId ?? '',
            comment: d.comment || '',
            supplier: d.distributor || '',
            specialPaymentCondition: Boolean(d.specialPaymentCondition),
            specialPaymentText: d.specialPaymentText || '',
            specialPaymentId: d.specialPaymentId ?? '',
            incotermText: d.deliveryType || '',
            incotermId: d.deliveryTypeId ?? '',
            packagingType: d.packagingType || '',
            packagingTypeId: d.packagingTypeId ?? '',
            deliveryAddress: d.deliveryAddress || '',
            deliveryAddressId: d.deliveryAddressId === null || d.deliveryAddressId === undefined ? '' : String(d.deliveryAddressId),
            deliveryAddressManual: Boolean(d.deliveryAddressChanged && (d.deliveryAddressId === null || d.deliveryAddressId === undefined || String(d.deliveryAddressId) === '')),
            deliveryAddressNewlyCreated: Boolean(d.deliveryAddressChanged && d.deliveryAddressId !== null && d.deliveryAddressId !== undefined && String(d.deliveryAddressId) !== ''),
          });
          await Promise.all([
            loadDeliveryAddresses(d.clientReferenceId),
            loadCustomerContext(d.clientReferenceId, {
              preferredName: d.clientRepresentative,
              preferredId: d.clientRepresentativeId,
              fallbackPayment: d.specialPaymentCondition ? null : { id: d.specialPaymentId, text: d.specialPaymentText },
            }),
          ]);
          if (!alive) return;
          const loadedPositions = Array.isArray(d.positions) ? d.positions : [];
          setPositions(loadedPositions.map((p) => ({
            id: p.id,
            offerPositionId: p.offerPositionId,
            purchasePositionId: p.purchasePositionId,
            clientKey: `stored-${p.id}`,
            beNumber: p.beNumber,
            warehouseId: p.warehouse || p.warehouseId,
            articleIndex: p.articleIndex || '',
            article: p.article,
            articleOriginal: p.articleOriginal || '',
            articleChanged: Boolean(p.articleChanged),
            amountInKg: p.amountInKg,
            price: p.price,
            costPrice: p.costPrice ?? null,
            originalPackagingType: p.originalPackagingType || '',
            originalPackagingTypeId: p.originalPackagingTypeId ?? null,
            packagingTypeChanged: Boolean(p.packagingTypeChanged),
            reservationInKg: p.reservationInKg,
            reservationDate: p.reservationDate,
            ...createPositionDefaults({
              deliveryDate: p.deliveryDate ? String(p.deliveryDate).slice(0, 10) : (d.deliveryDate ? String(d.deliveryDate).slice(0, 10) : tomorrow()),
              ...getValutaDateState(p.valutaDate, p.deliveryDate || d.deliveryDate || tomorrow()),
              deliveryDateAuto: !(p.deliveryDate || d.deliveryDate),
              wpzId: p.wpzId ?? null,
              wpzOriginal: p.wpzOriginal ?? true,
              wpzComment: p.wpzComment || 'Original verwenden',
            }),
          })));
        } catch (e) {
          loadFailed = true;
          if (alive) setError(e?.message || t('loading_error'));
        } finally {
          if (alive) setLoading(false);
        }
        return;
      }

      if (isCopyCreate) {
        let sourceOrder = copyOrder;
        if (offerSourceId) {
          setLoading(true);
          setError('');
          setOfferSourceVersion('');
          sourceOrder = preparedOfferOrder;
          setOfferSourceVersion(sourceOrder.version);
          setOfferStockByPosition(Object.fromEntries(sourceOrder.positions.map((p) => [p.offerPositionId, p.candidates])));
        }
        setForm((prev) => ({
          ...prev,
          clientReferenceId: sourceOrder.clientReferenceId || '',
          customerOrderNumber: offerSourceId ? sourceOrder.customerOrderNumber || '' : '',
          clientName: sourceOrder.clientName || '',
          clientAddress: sourceOrder.clientAddress || '',
          clientRepresentative: sourceOrder.clientRepresentative || '',
          clientRepresentativeId: sourceOrder.clientRepresentativeId ?? '',
          comment: sourceOrder.comment || '',
          specialPaymentCondition: Boolean(sourceOrder.specialPaymentCondition),
          specialPaymentText: sourceOrder.specialPaymentText || '',
          specialPaymentId: sourceOrder.specialPaymentId ?? '',
          incotermText: sourceOrder.deliveryType || '',
          incotermId: sourceOrder.deliveryTypeId ?? '',
          packagingType: sourceOrder.packagingType || '',
          packagingTypeId: sourceOrder.packagingTypeId ?? '',
          deliveryAddress: sourceOrder.deliveryAddress || '',
          deliveryAddressId: String(sourceOrder.deliveryAddressId ?? ''),
          deliveryAddressManual: Boolean(sourceOrder.deliveryAddressChanged && !String(sourceOrder.deliveryAddressId ?? '')),
          deliveryAddressNewlyCreated: Boolean(sourceOrder.deliveryAddressChanged && String(sourceOrder.deliveryAddressId ?? '')),
        }));
        await Promise.all([
          loadDeliveryAddresses(sourceOrder.clientReferenceId),
          loadCustomerContext(sourceOrder.clientReferenceId, {
            preferredName: sourceOrder.clientRepresentative,
            preferredId: sourceOrder.clientRepresentativeId,
            fallbackPayment: sourceOrder.specialPaymentCondition ? null : { id: sourceOrder.specialPaymentId, text: sourceOrder.specialPaymentText },
          }),
        ]);
        if (!alive) return;
        setPositions(sourceOrder.positions.map((x, idx) => ({
          id: null,
          clientKey: createClientPositionKey(x.beNumber || `copy-${idx}`),
          ...(offerSourceId ? {
            offerPositionId: x.offerPositionId,
            foreignStock: x.foreignStock,
            optionId: x.optionId, optionPositionId: x.optionPositionId,
            offerQuantity: x.offerQuantity,
            offerUnit: x.offerUnit,
            selectedStockKey: x.selectedStockKey,
            hasOfferCostPrice: x.hasOfferCostPrice,
            ...(x.savedPurchase && {
              savedPurchaseId: x.savedPurchase.savedPurchaseId,
              savedPurchasePositionId: x.savedPurchase.savedPurchasePositionId,
              purchaseRequestId: x.savedPurchase.purchaseRequestId,
              purchaseCurrency: x.savedPurchase.purchaseCurrency,
              selectedStockKey: '',
            }),
          } : {}),
          productId: x.productId || null,
          beNumber: x.savedPurchase ? '' : x.beNumber,
          warehouseId: x.savedPurchase ? '' : x.warehouseId || x.warehouse,
          articleIndex: x.articleIndex || '',
          article: x.article,
          articleOriginal: x.articleOriginal || '',
          articleChanged: Boolean(x.articleChanged),
          amountInKg: x.amountInKg,
          price: x.salePrice ?? x.price ?? '',
          costPrice: x.savedPurchase?.purchaseCurrency === 'USD' ? null : x.savedPurchase?.costPrice ?? x.costPrice ?? x.ep ?? null,
          originalPackagingType: x.savedPurchase?.originalPackagingType || '',
          originalPackagingTypeId: x.savedPurchase?.originalPackagingTypeId ?? x.originalPackagingTypeId ?? null,
          packagingTypeChanged: false,
          reservationInKg: x.savedPurchase ? null : x.reservationInKg ?? null,
          reservationDate: x.savedPurchase ? null : x.reservationDate ?? null,
          ...createPositionDefaults({
            deliveryDate: x.deliveryDate ? String(x.deliveryDate).slice(0, 10) : (sourceOrder.deliveryDate ? String(sourceOrder.deliveryDate).slice(0, 10) : tomorrow()),
            ...getValutaDateState(x.valutaDate, x.deliveryDate || sourceOrder.deliveryDate || tomorrow()),
            deliveryDateAuto: x.deliveryDateAuto !== undefined
              ? Boolean(x.deliveryDateAuto)
              : !(x.deliveryDate || sourceOrder.deliveryDate),
            wpzId: x.savedPurchase ? null : x.wpzId ?? null,
            wpzOriginal: x.wpzOriginal ?? true,
            wpzComment: x.wpzComment || 'Original verwenden',
          }),
        })));
        setPendingAttachmentFiles([]);
        setRemoveAttachmentIds([]);
        setSavedAttachments([]);
        return;
      }

      if (!source?.beNumber || !source?.warehouseId) {
        if (Array.isArray(sourceItems) && sourceItems.length > 0) {
          setPositions(sourceItems.map((x, idx) => recoverOrderPositionSource({
            id: null,
            clientKey: x.clientKey || createClientPositionKey(x.beNumber || `cart-${idx}`),
            productId: x.productId || x.id || null,
            optionId: x.optionId, optionPositionId: x.optionPositionId,
            foreignStock: x.foreignStock,
            procurementArticle: Boolean((x.optionPositionId || x.foreignStock) && !x.savedPurchasePositionId),
            savedPurchaseId: x.savedPurchaseId,
            savedPurchasePositionId: x.savedPurchasePositionId,
            purchaseRequestId: x.purchaseRequestId,
            purchaseCurrency: x.purchaseCurrency,
            optionSupplier: x.optionSupplier,
            beNumber: x.beNumber,
            warehouseId: x.warehouseId,
            articleIndex: x.articleIndex || '',
            article: x.article,
            articleOriginal: x.articleOriginal || '',
            articleChanged: Boolean(x.articleChanged),
            amountInKg: x.amountInKg,
            price: x.salePrice ?? x.price,
            costPrice: x.costPrice ?? null,
            originalPackagingType: x.originalPackagingType || '',
            originalPackagingTypeId: x.originalPackagingTypeId ?? null,
            packagingTypeChanged: false,
            reservationInKg: x.reservationInKg ?? null,
            reservationDate: x.reservationDate ?? null,
            ...createPositionDefaults({
              deliveryDate: x.deliveryDate ? String(x.deliveryDate).slice(0, 10) : tomorrow(),
              ...getValutaDateState(x.valutaDate, x.deliveryDate || tomorrow()),
              deliveryDateAuto: x.deliveryDateAuto !== undefined ? Boolean(x.deliveryDateAuto) : !x.deliveryDate,
              wpzId: x.wpzId ?? null,
              wpzOriginal: x.wpzOriginal ?? true,
              wpzComment: x.wpzComment || 'Original verwenden',
            }),
          })));
        }
        setPendingAttachmentFiles([]);
        setRemoveAttachmentIds([]);
        setSavedAttachments([]);
        return;
      }

      setPendingAttachmentFiles([]);
      setRemoveAttachmentIds([]);
      setSavedAttachments([]);
      setForm((prev) => ({
        ...prev,
        comment: source.comment || '',
      }));
    };
    void Promise.resolve().then(() => alive && run()).catch((e) => {
      loadFailed = true;
      if (alive) setError(e?.message || t('loading_error'));
    }).finally(() => {
      if (alive && offerSourceId) setLoading(false);
      if (alive && !loadFailed) {
        loadedOfferRef.current = offerScope;
        setInitialDataReady(true);
      }
    });
    return () => {
      alive = false;
      customerContextRequestRef.current += 1;
      deliveryAddressRequestRef.current += 1;
    };
  }, [activeMandant, id, isEdit, source, sourceItems, t, navigate, loadCustomerContext, loadDeliveryAddresses, isCopyCreate, copyOrder, offerSourceId, preparedOfferOrder]);

  React.useEffect(() => {
    if (!initialDataReady || !draftUserId) return;
    if (draftDecisionKeyRef.current === draftScopeKey) return;
    draftDecisionKeyRef.current = draftScopeKey;
    draftReadyKeyRef.current = '';
    setDraftDecisionReady(false);
    const savedDraft = loadTempOrderDraft(draftContext);
    if (savedDraft) {
      setPendingDraft(savedDraft);
    } else {
      const needsSourceRecovery = !isEdit && (isCartCreate || isCopyCreate || Boolean(source?.beNumber));
      draftBaselineRef.current = needsSourceRecovery ? '' : draftSerialized;
      draftTouchedRef.current = needsSourceRecovery;
      draftReadyKeyRef.current = draftScopeKey;
      setDraftDecisionReady(true);
    }
  }, [draftContext, draftScopeKey, draftSerialized, draftUserId, initialDataReady, isCartCreate, isCopyCreate, isEdit, source?.beNumber]);

  const restoreDraft = React.useCallback(() => {
    if (!pendingDraft) return;
    const sources = [...positions, ...getOrderCartItems()];
    const restoredPositions = pendingDraft.positions
      .filter((position) => !offerSourceId || !position.offerPositionId || Object.hasOwn(offerStockByPosition, position.offerPositionId))
      .map((position) => {
        const original = positions.find((line) => line.offerPositionId && line.offerPositionId === position.offerPositionId);
        if (original?.savedPurchasePositionId) {
          const { savedPurchaseId, savedPurchasePositionId, purchaseRequestId, purchaseCurrency, amountInKg, costPrice, originalPackagingType, originalPackagingTypeId } = original;
          return { ...position, savedPurchaseId, savedPurchasePositionId, purchaseRequestId, purchaseCurrency, amountInKg, costPrice,
            originalPackagingType, originalPackagingTypeId, procurement: null, beNumber: '', warehouseId: '', selectedStockKey: '',
            reservationInKg: null, reservationDate: null, wpzId: null };
        }
        return recoverOrderPositionSource(position.offerPositionId ? { ...position, procurement: null } : position, sources);
      });
    for (const position of positions) {
      if (position.offerPositionId && position.savedPurchasePositionId
        && !restoredPositions.some((restored) => restored.offerPositionId === position.offerPositionId)) restoredPositions.push(position);
    }
    packagingTouchedRef.current = true;
    setForm((previous) => ({ ...previous, ...pendingDraft.form }));
    setPositions(restoredPositions);
    createRequest.current = pendingDraft.clientRequestId || null;
    procurementRequest.current = pendingDraft.procurementRequestId || null;
    setRemoveAttachmentIds(Array.isArray(pendingDraft.removeAttachmentIds) ? pendingDraft.removeAttachmentIds : []);
    setRestoredFilesMissing(Boolean(pendingDraft.hadPendingAttachments));
    setDraftOriginalModifiedAt(String(pendingDraft.serverModifiedAt || ''));
    setRestoredServerChanged(Boolean(isEdit && pendingDraft.serverModifiedAt && serverModifiedAt
      && pendingDraft.serverModifiedAt !== serverModifiedAt));
    const restoredUi = pendingDraft.ui || {};
    setCustomerQuery(String(restoredUi.customerQuery || pendingDraft.form.clientName || ''));
    if (restoredUi.selectedCustomer) setSelectedCustomer(restoredUi.selectedCustomer);
    setEditingArticleKey(String(restoredUi.editingArticleKey || ''));
    setEditingArticleValue(String(restoredUi.editingArticleValue || ''));
    if (restoredUi.newDeliveryAddressDraft) setNewDeliveryAddressDraft(restoredUi.newDeliveryAddressDraft);
    if (restoredUi.newDeliveryAddressCustomer) setNewDeliveryAddressCustomer(restoredUi.newDeliveryAddressCustomer);
    setNewDeliveryAddressOpen(Boolean(restoredUi.newDeliveryAddressOpen));
    if (restoredUi.newDeliveryAddressOpen) {
      void apiRequest('/delivery-address-country-types')
        .then((response) => setDeliveryAddressCountryOptions(Array.isArray(response?.data) ? response.data : []))
        .catch(() => setNewDeliveryAddressError(t('delivery_address_load_error')));
    }
    setAddPosOpen(Boolean(restoredUi.addPosOpen));
    setAddPosQuery(String(restoredUi.addPosQuery || ''));
    setAddPosProduct(restoredUi.addPosProduct || null);
    setAddPosQty(restoredUi.addPosQty ?? '');
    setAddPosSalePrice(restoredUi.addPosSalePrice ?? '');
    setAddPosDeliveryDate(restoredUi.addPosDeliveryDate || tomorrow());
    setAddPosDeliveryDateAuto(restoredUi.addPosDeliveryDateAuto !== false);
    setAddPosValutaDate(restoredUi.addPosValutaDate || restoredUi.addPosDeliveryDate || tomorrow());
    setAddPosValutaDateManual(Boolean(restoredUi.addPosValutaDateManual));
    setAddPosWpzId(restoredUi.addPosWpzId ?? null);
    setAddPosWpzOriginal(restoredUi.addPosWpzOriginal !== false);
    setAddPosWpzComment(restoredUi.addPosWpzComment || 'Original verwenden');
    setAddPosOriginalPackagingType(restoredUi.addPosOriginalPackagingType || '');
    setAddPosOriginalPackagingTypeId(restoredUi.addPosOriginalPackagingTypeId ?? null);
    const customerId = String(pendingDraft.form.clientReferenceId || '').trim();
    if (customerId && !isEdit) {
      storeSelectedCustomer({
        id: customerId,
        name: pendingDraft.form.clientName || '',
        address: pendingDraft.form.clientAddress || '',
        representative: pendingDraft.form.clientRepresentative || '',
      });
    }
    void loadDeliveryAddresses(customerId);
    void loadCustomerContext(customerId, {
      preferredName: pendingDraft.form.clientRepresentative,
      preferredId: pendingDraft.form.clientRepresentativeId,
      fallbackPayment: { id: pendingDraft.form.specialPaymentId, text: pendingDraft.form.specialPaymentText },
    });
    draftBaselineRef.current = JSON.stringify({
      form: pendingDraft.form,
      positions: restoredPositions,
      removeAttachmentIds: Array.isArray(pendingDraft.removeAttachmentIds) ? pendingDraft.removeAttachmentIds : [],
      hadPendingAttachments: Boolean(pendingDraft.hadPendingAttachments),
      serverModifiedAt: String(pendingDraft.serverModifiedAt || ''),
      ui: restoredUi,
    });
    setPendingDraft(null);
    draftTouchedRef.current = true;
    draftReadyKeyRef.current = draftScopeKey;
    setDraftDecisionReady(true);
  }, [draftScopeKey, isEdit, loadCustomerContext, loadDeliveryAddresses, offerSourceId, offerStockByPosition, pendingDraft, positions, serverModifiedAt, t]);

  const discardDraft = React.useCallback(() => {
    clearTempOrderDraft(draftContext);
    draftBaselineRef.current = draftSerialized;
    setPendingDraft(null);
    draftTouchedRef.current = false;
    draftReadyKeyRef.current = draftScopeKey;
    setDraftDecisionReady(true);
  }, [draftContext, draftScopeKey, draftSerialized]);

  React.useEffect(() => {
    const shouldSave = draftDecisionReady && draftReadyKeyRef.current === draftScopeKey
      && draftTouchedRef.current
      && !pendingDraft && !draftSavedRef.current
      && draftSerialized !== draftBaselineRef.current;
    draftSnapshotRef.current = shouldSave ? { context: draftContext, data: draftData } : null;
    if (!shouldSave) return undefined;
    const timer = window.setTimeout(() => {
      if (!draftSavedRef.current) saveTempOrderDraft(draftContext, draftData);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [draftContext, draftDecisionReady, draftScopeKey, draftSerialized, pendingDraft]);

  React.useEffect(() => {
    const flushDraft = () => {
      if (document.visibilityState !== 'hidden' && document.visibilityState !== 'prerender') return;
      const snapshot = draftSnapshotRef.current;
      if (snapshot) saveTempOrderDraft(snapshot.context, snapshot.data);
    };
    const onPageHide = () => {
      const snapshot = draftSnapshotRef.current;
      if (snapshot) saveTempOrderDraft(snapshot.context, snapshot.data);
    };
    document.addEventListener('visibilitychange', flushDraft);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', flushDraft);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, []);

  React.useEffect(() => {
    const missingPositions = (Array.isArray(positions) ? positions : [])
      .filter((position) => String(position?.beNumber || '').trim() && !String(position?.originalPackagingType || '').trim());
    if (!missingPositions.length) return undefined;

    let cancelled = false;
    void Promise.all(missingPositions.map(async (position) => ({
      id: position.id,
      beNumber: position.beNumber,
      originalPackagingInfo: await loadOriginalPackagingInfo(position.beNumber),
    }))).then((loaded) => {
      if (cancelled) return;
      const byKey = new Map(loaded.map((entry) => [`${String(entry.id || '')}\u001f${String(entry.beNumber || '')}`, entry.originalPackagingInfo]));
      setPositions((previous) => {
        let changed = false;
        const next = previous.map((position) => {
          if (String(position.originalPackagingType || '').trim()) return position;
          const key = `${String(position.id || '')}\u001f${String(position.beNumber || '')}`;
          const originalPackagingInfo = byKey.get(key);
          if (!originalPackagingInfo?.text) return position;
          changed = true;
          return {
            ...position,
            originalPackagingType: originalPackagingInfo.text,
            originalPackagingTypeId: originalPackagingInfo.id,
          };
        });
        return changed ? next : previous;
      });
    });
    return () => { cancelled = true; };
  }, [loadOriginalPackagingInfo, positions]);

  const packagingSelectionState = React.useMemo(() => {
    const list = Array.isArray(positions) ? positions : [];
    const originals = list.map((position) => String(position?.originalPackagingType || '').trim());
    const complete = list.length > 0 && originals.every(Boolean);
    const canonicalTypes = new Set(originals.filter(Boolean).map(normalizePackagingType));
    return {
      complete,
      mixed: complete && canonicalTypes.size > 1,
      singleType: complete && canonicalTypes.size === 1 ? originals[0] : '',
    };
  }, [positions]);

  React.useEffect(() => {
    if (isEdit || isCopyCreate || packagingTouchedRef.current || !packagingSelectionState.complete) return;
    const defaultPackagingType = packagingSelectionState.mixed
      ? ''
      : resolvePackagingOption(packagingSelectionState.singleType, packagingOptions, lang);
    const defaultPackagingOption = findPackagingOption(defaultPackagingType, packagingOptions);
    setForm((previous) => (
      String(previous.packagingType || '') === defaultPackagingType
        && Number(previous.packagingTypeId || 0) === Number(defaultPackagingOption?.id || 0)
        ? previous
        : {
          ...previous,
          packagingType: defaultPackagingType,
          packagingTypeId: defaultPackagingOption?.id ?? '',
        }
    ));
  }, [isCopyCreate, isEdit, lang, packagingOptions, packagingSelectionState]);

  React.useEffect(() => {
    if (packagingTouchedRef.current || !String(form.packagingType || '').trim() || form.packagingTypeId || !packagingOptions.length) return;
    const selected = findPackagingOption(form.packagingType, packagingOptions);
    if (!selected) return;
    setForm((previous) => ({
      ...previous,
      packagingType: selected.text,
      packagingTypeId: selected.id,
    }));
  }, [form.packagingType, form.packagingTypeId, packagingOptions]);

  React.useEffect(() => {
    const targetId = Number(form.specialPaymentId || customerPaymentDefaultId);
    if (!Number.isFinite(targetId) || targetId <= 0) return;
    if (!paymentTextOptions.length) return;
    const resolved = resolvePaymentTextById(targetId);
    if (!resolved) return;
    const paymentTextChanged = String(form.specialPaymentText || '') !== resolved.text;
    const paymentIdChanged = Number(form.specialPaymentId) !== resolved.id;
    if (!paymentIdChanged && !paymentTextChanged) return;
    setForm((prev) => ({
      ...prev,
      specialPaymentId: resolved.id,
      specialPaymentText: resolved.text,
    }));
  }, [
    form.specialPaymentId,
    form.specialPaymentText,
    customerPaymentDefaultId,
    paymentTextOptions,
    resolvePaymentTextById,
  ]);

  const paymentTextOptionsWithSelection = React.useMemo(() => {
    const options = Array.isArray(paymentTextOptions) ? paymentTextOptions : [];
    const selectedId = parsePaymentTextId(form.specialPaymentId);
    const selectedText = String(form.specialPaymentText || '').trim();
    if (!selectedId || options.some((option) => Number(option?.id) === selectedId)) {
      return options;
    }
    return [{ id: selectedId, text: selectedText }, ...options];
  }, [form.specialPaymentId, form.specialPaymentText, paymentTextOptions]);

  React.useEffect(() => {
    let alive = true;
    let retryTimer = null;
    const retryDelays = [0, 400, 1200, 2500];

    const run = async (attempt = 0) => {
      try {
        const res = await apiRequest('/temp-orders/payment-texts');
        if (!alive) return;
        const data = Array.isArray(res?.data) ? res.data : [];
        if (data.length > 0 || attempt >= retryDelays.length - 1) {
          setPaymentTextOptions(data);
          return;
        }
      } catch {
        if (!alive) return;
      }

      if (!alive) return;
      const nextAttempt = attempt + 1;
      if (nextAttempt >= retryDelays.length) {
        setPaymentTextOptions([]);
        return;
      }
      retryTimer = window.setTimeout(() => { void run(nextAttempt); }, retryDelays[nextAttempt]);
    };

    void run();
    return () => {
      alive = false;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [activeMandant, lang]);

  React.useEffect(() => {
    let alive = true;
    const run = async () => {
      try {
        const res = await apiRequest('/temp-orders/incoterms');
        if (!alive) return;
        setIncotermOptions(Array.isArray(res?.data) ? res.data : []);
      } catch {
        if (!alive) return;
        setIncotermOptions([]);
      }
    };
    run();
    return () => { alive = false; };
  }, [activeMandant, lang]);

  React.useEffect(() => {
    if (form.incotermId || !incotermOptions.length) return;
    const defaultIncoterm = findIncotermByCode(incotermOptions, form.incotermText) || findDefaultIncoterm(incotermOptions);
    if (!defaultIncoterm) return;
    setForm((previous) => {
      if (previous.incotermId) return previous;
      return {
        ...previous,
        incotermId: Number(defaultIncoterm.id),
        incotermText: defaultIncoterm.text,
      };
    });
  }, [incotermOptions, form.incotermId, form.incotermText]);

  React.useEffect(() => {
    if (!addPosOpen) return undefined;
    const controller = new AbortController();
    const h = setTimeout(async () => {
      const q = addPosQuery.trim();
      if (!q) {
        setAddPosOptions([]);
        return;
      }
      try {
        const requests = [apiRequest(`/products?page=1&pageSize=20&q=${encodeURIComponent(q)}&sort=article&dir=ASC`,
          { signal: controller.signal })];
        if (canSelectProcurementArticle) {
          requests.push(apiRequest('/temp-offers/article-groups?' + new URLSearchParams({ q, page: '1', pageSize: '40' }),
            { signal: controller.signal }));
        }
        const [stock, catalog] = await Promise.all(requests);
        if (controller.signal.aborted) return;
        const catalogArticles = (catalog?.data || []).flatMap(group => group.positions || []).map(article => ({
          ...article, id: 'catalog:' + article.articleIndex, procurementArticle: true,
        }));
        setAddPosOptions([...(stock?.data || []), ...catalogArticles]);
        setAddPosError('');
      } catch {
        if (!controller.signal.aborted) {
          setAddPosOptions([]);
          setAddPosError(t('loading_error'));
        }
      }
    }, 300);
    return () => { clearTimeout(h); controller.abort(); };
  }, [addPosOpen, addPosQuery, canSelectProcurementArticle, t]);

  React.useEffect(() => {
    setCustomerOptions([]);
    const q = customerQuery.trim();
    if (!q) return;
    const controller = new AbortController();
    const h = setTimeout(async () => {
      try {
        const res = await apiRequest(`/customers?page=1&pageSize=20&q=${encodeURIComponent(q)}&sort=kd_Name1&dir=ASC`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setCustomerOptions(res?.data || []);
      } catch {
        if (!controller.signal.aborted) setCustomerOptions([]);
      }
    }, 300);
    return () => { clearTimeout(h); controller.abort(); };
  }, [activeMandant, customerQuery]);

  const onChooseCustomer = React.useCallback(async (customer, opts = {}) => {
    setRepresentativeOptions([]);
    setCustomerPaymentDefaultId('');
    setCustomerPaymentFallbackText('');
    setCustomerReminderInvoicesCount(0);
    setSelectedCustomer(customer);
    if (!customer) {
      customerContextRequestRef.current += 1;
      deliveryAddressRequestRef.current += 1;
      setCustomerOrderRequirements({ customerId: '', status: 'idle', missingFields: [] });
      clearStoredSelectedCustomer();
      setDeliveryAddressOptions([]);
      setCustomerQuery('');
      setForm((prev) => ({
        ...prev,
        clientRepresentative: '',
        clientRepresentativeId: '',
        clientRepresentativeSelected: false,
        clientReferenceId: '', clientName: '', clientAddress: '',
        deliveryAddress: '', deliveryAddressId: '', deliveryAddressManual: false,
        ...(prev.specialPaymentCondition ? {} : { specialPaymentId: '', specialPaymentText: '' }),
        customerOrderNumber: '',
        deliveryAddressNewlyCreated: false,
      }));
      return;
    }

    const clientReferenceId = String(customer.kd_KdNR || '').trim();
    const clientName = String(customer.kd_Name1 || customer.kd_Name2 || '').trim();
    const clientAddress = buildAddress(customer);

    if (!opts.skipStore) {
      storeSelectedCustomer({
        id: clientReferenceId,
        name: clientName,
        address: clientAddress,
        representative: customer.kd_Aussendienst || '',
      });
    }

    setDeliveryAddressOptions([]);
    setForm((prev) => ({
      ...prev,
      clientReferenceId,
      customerOrderNumber: prev.clientReferenceId === clientReferenceId
        ? prev.customerOrderNumber
        : '',
      clientName,
      clientAddress,
      ...(prev.specialPaymentCondition ? {} : { specialPaymentId: '', specialPaymentText: '' }),
      clientRepresentative: '',
      clientRepresentativeId: '',
      clientRepresentativeSelected: false,
      deliveryAddress: '',
      deliveryAddressId: '',
      deliveryAddressManual: false,
      deliveryAddressNewlyCreated: false,
    }));

    await Promise.all([
      loadDeliveryAddresses(clientReferenceId),
      loadCustomerContext(clientReferenceId, {
        detail: opts.detail, selectedCustomerPaymentId: customer.kd_Zahltext, applyPayment: true,
      }),
    ]);
  }, [loadCustomerContext, loadDeliveryAddresses]);

  React.useEffect(() => {
    if (isEdit || isCopyCreate || !draftDecisionReady || form.clientReferenceId) return;
    let alive = true;
    (async () => {
      const storedCustomer = getStoredSelectedCustomer();
      if (!storedCustomer?.id) return;
      const requestId = customerContextRequestRef.current;
      const response = await apiRequest(`/customers/${encodeURIComponent(storedCustomer.id)}?includeActivities=0`).catch(() => null);
      if (!alive || requestId !== customerContextRequestRef.current || !response?.data) return;
      setCustomerQuery(storedCustomer.name || storedCustomer.id);
      await onChooseCustomer(response.data, { skipStore: true, detail: response.data });
    })();
    return () => { alive = false; };
  }, [draftDecisionReady, form.clientReferenceId, isCopyCreate, isEdit, onChooseCustomer]);

  const deleteOrder = React.useCallback(async () => {
    if (!isEdit || !id) return;
    try {
      setDeletingOrder(true);
      setError('');
      setSuccess('');
      await apiRequest(`/temp-orders/${encodeURIComponent(id)}`, { method: 'DELETE' });
      draftSavedRef.current = true;
      draftSnapshotRef.current = null;
      clearTempOrderDraft(draftContext);
      setSuccess(t('temp_order_deleted'));
      navigateToReturn(navigate, location.state?.returnTo, '/temp-orders');
    } catch (e) {
      setError(e?.message || t('loading_error'));
    } finally {
      setDeletingOrder(false);
      setDeleteLastConfirmOpen(false);
    }
  }, [draftContext, id, isEdit, location.state, navigate, t]);

  const onRemovePosition = React.useCallback((idx) => {
    if (!Array.isArray(positions) || idx < 0 || idx >= positions.length) return;
    const isLastPosition = positions.length === 1;
    if (isLastPosition && isEdit) {
      setDeleteLastConfirmOpen(true);
      return;
    }
    setPositions((prev) => prev.filter((_, i) => i !== idx));
  }, [isEdit, positions]);

  const beginArticleEdit = React.useCallback((position, idx, event) => {
    event?.stopPropagation();
    setEditingArticleKey(getPositionKey(position, idx));
    setEditingArticleValue(String(position?.article || '').trim());
  }, []);

  const cancelArticleEdit = React.useCallback((event) => {
    event?.stopPropagation();
    setEditingArticleKey('');
    setEditingArticleValue('');
  }, []);

  const saveArticleEdit = React.useCallback((position, idx, event) => {
    event?.stopPropagation();
    const nextArticle = String(editingArticleValue || '').trim();
    if (!nextArticle) {
      setValidationMessages([t('validation_article_name_required')]);
      setValidationOpen(true);
      return;
    }
    const key = getPositionKey(position, idx);
    setPositions((previous) => previous.map((item, itemIndex) => (
      getPositionKey(item, itemIndex) === key
        ? { ...item, article: nextArticle }
        : item
    )));
    setEditingArticleKey('');
    setEditingArticleValue('');
  }, [editingArticleValue, t]);

  const handleAttachmentPick = React.useCallback((event) => {
    const files = Array.from(event?.target?.files || []);
    if (files.length) {
      setPendingAttachmentFiles((previous) => [...previous, ...files]);
    }
    if (event?.target) {
      event.target.value = '';
    }
  }, []);

  const submit = async () => {
    if (saveInFlight.current) return;
    if (nextPurchase) {
      openPurchase(nextPurchase);
      return;
    }

    const effectivePackagingType = String(form.packagingType || '').trim();
    const messages = [];
    if (!form.clientReferenceId) messages.push(t('validation_customer_required'));
    if (isPositionsMode && (!Array.isArray(positions) || positions.length === 0)) {
      messages.push('Mindestens eine Position muss vorhanden sein.');
    }
    if (!String(form.clientName || '').trim()) messages.push(t('validation_customer_name_required'));
    if (!String(form.clientAddress || '').trim()) messages.push(t('validation_customer_address_required'));
    if (representativeOptions.length > 1 && !String(form.clientRepresentative || '').trim()) {
      messages.push(t('validation_contact_required'));
    }
    if (!isEdit && String(form.clientRepresentative || '').trim() && !form.clientRepresentativeId) {
      messages.push(t('validation_contact_required'));
    }
    if (!form.incotermId) messages.push(t('validation_incoterm_required'));
    if (!effectivePackagingType) messages.push(t('validation_packaging_required'));
    if (!isEdit && !form.packagingTypeId) messages.push(t('validation_packaging_required'));
    if (!String(form.deliveryAddress || '').trim()) messages.push(t(isFca ? 'validation_pickup_address_required' : 'validation_delivery_address_required'));
    if (isFca && pickupAddressStatus.loading) messages.push(t('pickup_address_loading'));
    if (isFca && pickupAddressStatus.error) messages.push(t('pickup_address_load_error'));
    if (isFca && pickupAddressStatus.conflict) messages.push(t('pickup_address_conflict'));
    if (isFca && String(form.deliveryAddress || '').trim().length > 500) messages.push(t('pickup_address_too_long'));
    if (!form.specialPaymentId) messages.push(t('validation_special_payment_text_required'));

    for (const pos of (Array.isArray(positions) ? positions : [])) {
      const onPurchase = pos.procurement || pos.purchasePositionId || pos.savedPurchasePositionId;
      const fromProcurement = !isEdit && features.linkedProcurement && Boolean(pos.procurementArticle);
      const amount = Number(pos.amountInKg);
      if (fromProcurement && !pos.foreignStock && !onPurchase && Number.isSafeInteger(amount) && amount > 0) {
        const lots = procurementStock[activeMandant + ':' + pos.articleIndex];
        if (!lots) {
          messages.push(`${pos.article}: ${t('procurement_option_stock_pending')}`);
        } else if (lots.some((lot) => lot.available >= amount)
          && !lots.some((lot) => lot.key === pos.selectedStockKey && lot.available >= amount)) {
          messages.push(`${pos.article}: ${t('offer_order_select_stock')}`);
        }
      }
      if (!fromProcurement && !onPurchase && (!String(pos.beNumber || '').trim() || !String(pos.warehouseId || '').trim())) {
        const message = pos.offerPositionId
          ? t(offerStockByPosition[pos.offerPositionId]?.some((lot) => lot.available >= Number(pos.amountInKg)) ? 'offer_order_select_stock' : 'offer_order_position_stock_required')
          : t('validation_position_source_required');
        messages.push(`${pos.article || '-'}: ${message}`);
        if (pos.offerPositionId) continue;
      }
      const foreignMandant = findForeignMandantName(pos.beNumber, mandants, activeMandant);
      if (foreignMandant) {
        messages.push(`${pos.article || pos.beNumber}: ${t('article_from_mandant_readonly', { name: foreignMandant })}`);
      }
      if (!String(pos.article || '').trim()) {
        messages.push(`${pos.beNumber}: ${t('validation_article_name_required')}`);
      }
      if ((fromProcurement || pos.offerPositionId || onPurchase) && amount > 0 && !Number.isSafeInteger(amount)) {
        messages.push(`${pos.article}: ${t('offer_order_whole_kg')}`);
      }
      const costPrice = Number(pos.costPrice);
      if (!String(pos.deliveryDate || '').trim()) {
        messages.push(`${pos.article || pos.beNumber}: ${t('validation_delivery_date_required')}`);
      }
      if (!Number.isFinite(amount) || amount <= 0) {
        messages.push(`${pos.article || pos.beNumber}: ${t('validation_amount_positive')}`);
      }
      if (!isValidSalePrice(pos.price)) {
        messages.push(`${pos.article || pos.beNumber}: ${t('validation_sale_price_nonnegative')}`);
      }
      const awaitingEuroCost = !pos.beNumber && (pos.purchasePositionId
        || pos.procurement?.header.currency === 'USD' || pos.purchaseCurrency === 'USD');
      if (!awaitingEuroCost && (!fromProcurement || onPurchase || pos.selectedStockKey) && (!Number.isFinite(costPrice) || costPrice <= 0)) {
        messages.push(`${pos.article || pos.beNumber}: ${t(fromProcurement || pos.savedPurchasePositionId ? 'procurement_option_cost_required' : 'validation_price_positive')}`);
      }
      const wpz = getPositionWpzPayload(pos);
      if (wpz.wpzId && !String(wpz.wpzComment || '').trim()) {
        messages.push(`${pos.article || pos.beNumber}: ${t('validation_wpz_individual_required')}`);
      }
    }

    if (messages.length) {
      setValidationMessages(messages);
      setValidationOpen(true);
      return;
    }

    try {
      saveInFlight.current = true;
      setSaving(true);
      setError('');
      setSuccess('');
      const payload = {
        ...(offerSourceId ? { offerSourceId, offerSourceVersion } : {}),
        clientReferenceId: form.clientReferenceId,
        customerOrderNumber: String(form.customerOrderNumber || '').trim() || null,
        clientName: form.clientName,
        clientAddress: form.clientAddress,
        clientRepresentative: form.clientRepresentative || null,
        clientRepresentativeId: form.clientRepresentativeId === '' || form.clientRepresentativeId === null || form.clientRepresentativeId === undefined
          ? null
          : Number(form.clientRepresentativeId),
        clientRepresentativeSelected: form.clientRepresentativeSelected === true,
        comment: form.comment || null,
        supplier: form.supplier || null,
        specialPaymentCondition: Boolean(form.specialPaymentCondition),
        specialPaymentText: form.specialPaymentText || null,
        specialPaymentId: form.specialPaymentId === '' ? null : Number(form.specialPaymentId),
        incotermText: form.incotermText || null,
        incotermId: form.incotermId === '' ? null : Number(form.incotermId),
        packagingType: effectivePackagingType,
        packagingTypeId: form.packagingTypeId === '' || form.packagingTypeId === null || form.packagingTypeId === undefined
          ? null
          : Number(form.packagingTypeId),
        deliveryAddress: form.deliveryAddress || null,
        deliveryAddressId: isFca || form.deliveryAddressId === '' || form.deliveryAddressId === null || form.deliveryAddressId === undefined
          ? null
          : Number(form.deliveryAddressId),
        deliveryAddressChanged: Boolean(isFca || form.deliveryAddressManual || form.deliveryAddressNewlyCreated),
      };
      if (isPositionsMode && Array.isArray(positions) && positions.length > 0) {
        payload.positions = positions.map((x) => ({
          id: x.id,
          ...(offerSourceId && x.offerPositionId ? { offerPositionId: x.offerPositionId } : {}),
          ...(!isEdit && x.procurement ? { procurement: x.procurement } : {}),
          ...(!isEdit && x.savedPurchasePositionId ? {
            foreignStock: x.foreignStock,
            savedPurchasePositionId: x.savedPurchasePositionId, purchaseRequestId: x.purchaseRequestId,
            savedPurchaseAmount: x.savedPurchaseAmount, savedPurchaseStock: x.savedPurchaseStock,
          } : {}),
          beNumber: x.beNumber,
          warehouseId: x.warehouseId,
          articleIndex: x.articleIndex || null,
          article: String(x.article || '').trim(),
          amountInKg: Number(x.amountInKg),
          salePricePerKg: Number(x.price),
          costPricePerKg: Number(x.costPrice),
          deliveryDate: x.deliveryDate || null,
          valutaDate: x.valutaDate || x.deliveryDate || null,
          reservationInKg: x.reservationInKg === null || x.reservationInKg === undefined ? null : Number(x.reservationInKg),
          reservationDate: x.reservationDate || null,
          originalPackagingType: x.originalPackagingType || null,
          originalPackagingTypeId: x.originalPackagingTypeId === null || x.originalPackagingTypeId === undefined
            ? null
            : Number(x.originalPackagingTypeId),
          ...getPositionWpzPayload(x),
        }));
      }

      if (needsPurchase || hasSavedPurchase) {
        if (hasSavedPurchase) procurementRequest.current = positions.find((position) => position.savedPurchasePositionId).purchaseRequestId
          || procurementOption?.purchaseRequestId;
        else procurementRequest.current ||= createCustomerOperationId();
        payload.procurementRequestId = procurementRequest.current;
      }
      const firstAttempt = !createRequest.current;
      if (!isEdit) {
        createRequest.current ||= createCustomerOperationId();
        payload.clientRequestId = createRequest.current;
      }
      const submittedDraft = { ...draftData, clientRequestId: createRequest.current, procurementRequestId: procurementRequest.current };
      draftSnapshotRef.current = { context: draftContext, data: submittedDraft };
      const persisted = saveTempOrderDraft(draftContext, submittedDraft);
      if (!isEdit && !persisted) throw new Error(t('delivery_address_storage_failed'));
      const requestBody = new FormData();
      Object.entries(payload).forEach(([key, value]) => {
        if (key === 'positions') {
          requestBody.append(key, JSON.stringify(value));
          return;
        }
        if (value === null || value === undefined) {
          requestBody.append(key, '');
          return;
        }
        requestBody.append(key, typeof value === 'boolean' ? String(value) : String(value));
      });
      requestBody.append('removeAttachmentIds', JSON.stringify(removeAttachmentIds));
      pendingAttachmentFiles.forEach((file) => requestBody.append('attachment', file));

      const saved = await saveTempOrder(apiRequest, {
        id: isEdit ? id : null, requestId: createRequest.current, body: requestBody,
        firstAttempt, procurement: needsPurchase || hasSavedPurchase,
      });

      draftSavedRef.current = true;
      draftSnapshotRef.current = null;
      clearTempOrderDraft(draftContext);
      setSuccess(t('temp_order_saved'));
      if (!isCopyCreate && !procurementOption && Array.isArray(sourceItems) && sourceItems.length > 0) clearOrderCart();
      navigate(`/temp-orders/${encodeURIComponent(saved.id)}`, {
        replace: true,
        state: {
          returnTo: location.state?.afterSaveReturnTo || location.state?.returnTo,
          ...(saved.procurementHandoffOpen ? { procurementHandoffError: t('procurement_handoff_open') } : {}),
        },
      });
    } catch (e) {
      setError(e?.code === 'ORDER_REQUEST_CHANGED' ? t('temp_order_draft_server_changed') : e?.message || t('loading_error'));
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  if (procurementLine) {
    const priorHeader = procurementLine.procurement?.header;
    return <PurchaseForOrder key={procurementLine.purchaseRequestId}
      state={{
        clientRequestId: procurementLine.purchaseRequestId,
        procurementOption: {
          ...procurementLine,
          optionSupplier: priorHeader?.supplierId
            ? { id: priorHeader.supplierId, name: priorHeader.supplierName } : procurementLine.optionSupplier,
        },
      }}
      directPosition={procurementLine}
      stockLots={procurementLine.foreignStock ? [] : procurementStock[activeMandant + ':' + procurementLine.articleIndex]}
      onBack={() => setProcurementKey(null)}
      onPurchaseSaved={(purchase) => {
        setPositions(previous => previous.map(position => position.clientKey === procurementKey ? {
          ...position, procurement: null, beNumber: '', warehouseId: '', selectedStockKey: '',
          savedPurchaseId: purchase.savedPurchaseId, savedPurchasePositionId: purchase.savedPurchasePositionId,
          savedPurchaseAmount: purchase.savedPurchaseAmount, savedPurchaseStock: purchase.savedPurchaseStock,
          purchaseCurrency: purchase.purchaseCurrency, purchaseRequestId: purchase.purchaseRequestId,
          originalPackagingType: purchase.originalPackagingType, originalPackagingTypeId: purchase.originalPackagingTypeId,
          costPrice: purchase.costPrice,
        } : position));
        setProcurementKey(null);
      }}
    />;
  }

  return (
    <Box
      sx={{ maxWidth: 900, width: '100%', minWidth: 0, mx: 'auto', overflowX: 'hidden' }}
      onChangeCapture={() => { draftTouchedRef.current = true; }}
      onClickCapture={() => { if (initialDataReady && draftDecisionReady) draftTouchedRef.current = true; }}
    >
      <Dialog open={Boolean(pendingDraft)} disableEscapeKeyDown>
        <DialogTitle>{t('temp_order_draft_restore_title')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            {t('temp_order_draft_restore_text', {
              date: pendingDraft ? new Date(pendingDraft.savedAt).toLocaleString(lang === 'en' ? 'en-GB' : 'de-DE') : '',
            })}
          </Typography>
          {pendingDraft?.form?.clientName && (
            <Typography variant="body2" sx={{ mt: 1 }}>
              {t('order_customer')}: {pendingDraft.form.clientName}
            </Typography>
          )}
          {pendingDraft?.hadPendingAttachments && (
            <Typography variant="body2" sx={{ mt: 1 }}>{t('temp_order_draft_attachment_hint')}</Typography>
          )}
          {isEdit && pendingDraft?.serverModifiedAt && serverModifiedAt
            && pendingDraft.serverModifiedAt !== serverModifiedAt && (
              <Typography variant="body2" sx={{ mt: 1, color: 'warning.main' }}>
                {t('temp_order_draft_server_changed')}
              </Typography>
            )}
        </DialogContent>
        <DialogActions>
          <Button onClick={discardDraft}>{t('temp_order_draft_discard')}</Button>
          <Button variant="contained" onClick={restoreDraft}>{t('temp_order_draft_restore')}</Button>
        </DialogActions>
      </Dialog>
      <input
        ref={attachmentInputRef}
        type="file"
        accept=".pdf,image/*,.heic,.heif"
        multiple
        hidden
        onChange={handleAttachmentPick}
      />

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, minWidth: 0 }}>
        <DisclosureBackButton
          aria-label="back"
          onClick={() => navigateToReturn(
            navigate,
            location.state?.returnTo,
            isEdit ? `/temp-orders/${encodeURIComponent(id)}` : (offerSourceId ? `/temp-offers/${encodeURIComponent(offerSourceId)}` : '/temp-orders'),
          )}
        >
          <ArrowBackIcon />
        </DisclosureBackButton>
        <Typography variant="h5" sx={{ flex: 1, minWidth: 0 }}>
          {t(isEdit ? 'temp_order_edit_title' : (offerSourceId ? 'offer_create_order' : 'temp_order_create_title'))}
        </Typography>
        <IconButton
          aria-label={t('temp_order_attachment_add')}
          title={t('temp_order_attachment_add')}
          onClick={() => attachmentInputRef.current?.click()}
        >
          <AttachFileIcon />
        </IconButton>
      </Box>

      {loading && <Box sx={{ display: 'flex', justifyContent: 'center', my: 4 }}><CircularProgress /></Box>}
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {success && <Alert severity="success" sx={{ mb: 2 }}>{success}</Alert>}
      {restoredFilesMissing && <Alert severity="info" sx={{ mb: 2 }}>{t('temp_order_draft_attachment_hint')}</Alert>}
      {restoredServerChanged && <Alert severity="warning" sx={{ mb: 2 }}>{t('temp_order_draft_server_changed')}</Alert>}

      {!loading && (!offerSourceId || initialDataReady) && (
        <Card sx={{ width: '100%', minWidth: 0 }}>
          <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0, mt: -0.5 }}>
              <Typography variant="body2" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>
                {t('temp_order_attachment_label')}
              </Typography>
              {savedAttachments.length || pendingAttachmentFiles.length ? (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, flex: 1 }}>
                  {savedAttachments.map((attachment) => {
                    const attachmentId = Number(attachment.id);
                    const removed = removeAttachmentIds.includes(attachmentId);
                    return (
                      <Box key={`saved-${attachment.id}`} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
                        <Typography
                          variant="body2"
                          sx={{
                            minWidth: 0,
                            flex: 1,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            color: removed ? 'text.disabled' : 'text.primary',
                            textDecoration: removed ? 'line-through' : 'none',
                          }}
                          title={attachment.fileName}
                        >
                          {attachment.fileName}{removed ? ` (${t('temp_order_attachment_removed')})` : ''}
                        </Typography>
                        <IconButton
                          size="small"
                          color={removed ? 'primary' : 'error'}
                          aria-label={removed ? t('undo_label') : t('delete_label')}
                          onClick={() => setRemoveAttachmentIds((previous) => (
                            removed
                              ? previous.filter((value) => value !== attachmentId)
                              : [...previous, attachmentId]
                          ))}
                        >
                          {removed ? <UndoIcon fontSize="small" /> : <DeleteOutlineIcon fontSize="small" />}
                        </IconButton>
                      </Box>
                    );
                  })}
                  {pendingAttachmentFiles.map((file, index) => (
                    <Box key={`pending-${index}-${file.name}`} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
                      <Typography
                        variant="body2"
                        sx={{ minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                        title={file.name}
                      >
                        {file.name}
                      </Typography>
                      <IconButton
                        size="small"
                        color="error"
                        aria-label={t('delete_label')}
                        onClick={() => setPendingAttachmentFiles((previous) => previous.filter((_, fileIndex) => fileIndex !== index))}
                      >
                        <DeleteOutlineIcon fontSize="small" />
                      </IconButton>
                    </Box>
                  ))}
                </Box>
              ) : (
                <Typography variant="body2" sx={{ color: 'text.secondary', minWidth: 0 }}>
                  {t('temp_order_attachment_none')}
                </Typography>
              )}
            </Box>

            {!offerSourceId && (
              <Autocomplete
                disabled={linkedOrder || positions.some((position) => position.offerPositionId)}
                options={selectedCustomer && !customerOptions.some((option) => String(option.kd_KdNR) === String(selectedCustomer.kd_KdNR))
                  ? [selectedCustomer, ...customerOptions] : customerOptions}
                filterOptions={() => customerOptions}
                isOptionEqualToValue={(option, value) => String(option.kd_KdNR) === String(value.kd_KdNR)}
                value={selectedCustomer}
                getOptionLabel={(opt) => String(opt?.kd_Name1 || opt?.kd_Name2 || opt?.kd_KdNR || '')}
                onChange={(e, value) => onChooseCustomer(value)}
                inputValue={customerQuery}
                onInputChange={(e, value) => setCustomerQuery(value)}
                renderInput={(params) => <TextField {...params} label={t('customer_select')} fullWidth />}
              />
            )}

            {customerOrderRequirements.customerId === String(form.clientReferenceId || '').trim()
              && customerOrderRequirements.status === 'checking' && (
                <Alert severity="info">{t('temp_order_customer_requirements_checking')}</Alert>
            )}
            {customerOrderRequirements.customerId === String(form.clientReferenceId || '').trim()
              && customerOrderRequirements.status === 'missing' && (
                <Alert severity="warning">
                  {t('temp_order_customer_requirements_missing', {
                    fields: customerOrderRequirements.missingFields
                      .map((field) => t(CUSTOMER_ORDER_REQUIREMENTS[field]?.labelKey || ''))
                      .filter(Boolean)
                      .join(', '),
                  })}
                </Alert>
            )}
            {customerOrderRequirements.customerId === String(form.clientReferenceId || '').trim()
              && customerOrderRequirements.status === 'error' && (
                <Alert severity="info">{t('temp_order_customer_requirements_check_error')}</Alert>
            )}

            <TextField label={t('order_customer')} value={form.clientName} onChange={(e) => setForm((p) => ({ ...p, clientName: e.target.value }))} fullWidth />
            {customerReminderInvoicesCount > 0 && (
              <Typography sx={{ color: 'error.main', fontWeight: 700, whiteSpace: 'pre-line' }}>
                {t('customer_reminder_warning', { count: customerReminderInvoicesCount })}
              </Typography>
            )}
            <TextField label={t('address_label')} value={form.clientAddress} fullWidth disabled />
            <TextField
              select
              label={t('contact_label')}
              value={form.clientRepresentativeId || ''}
              onChange={(e) => {
                const selectedId = Number(e.target.value);
                const selected = representativeOptions.find((representative) => Number(representative.id) === selectedId);
                setForm((prev) => ({
                  ...prev,
                  clientRepresentativeId: Number.isFinite(selectedId) && selectedId > 0 ? selectedId : '',
                  clientRepresentative: selected?.name || '',
                  clientRepresentativeSelected: Boolean(selected?.id),
                }));
              }}
              disabled={!form.clientReferenceId || representativeOptions.length === 0}
              fullWidth
            >
              {Boolean(form.clientRepresentativeId) && !representativeOptions.some((option) => String(option.id) === String(form.clientRepresentativeId)) && (
                <MenuItem disabled value={form.clientRepresentativeId}>{form.clientRepresentative}</MenuItem>
              )}
              {representativeOptions.length > 1 && (
                <MenuItem value="">{t('contact_select')}</MenuItem>
              )}
              {representativeOptions.map((representative, index) => (
                <MenuItem
                  key={representative.id ?? `${representative.name}-${representative.email}-${index}`}
                  value={representative.id ?? ''}
                >
                  <Box sx={{ display: 'grid' }}>
                    <Typography variant="body2">{representative.name}</Typography>
                    {(representative.ranking || representative.position || representative.email) && (
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                        {[
                          representative.ranking ? t('contact_rank_value', { rank: representative.ranking }) : '',
                          representative.position,
                          representative.email,
                        ].filter(Boolean).join(' · ')}
                      </Typography>
                    )}
                  </Box>
                </MenuItem>
              ))}
            </TextField>

            <TextField
              label={t('customer_order_number_label')}
              value={form.customerOrderNumber}
              onChange={(e) => setForm((p) => ({ ...p, customerOrderNumber: e.target.value }))}
              inputProps={{ maxLength: 20 }}
              fullWidth
            />

            <TextField multiline minRows={3} label={t('order_comment')} value={form.comment} onChange={(e) => setForm((p) => ({ ...p, comment: e.target.value }))} fullWidth />

            <TextField
              select
              label={t('incoterm_label')}
              value={form.incotermId ?? ''}
              onChange={(e) => {
                const selectedId = Number(e.target.value);
                const selected = incotermOptions.find((z) => Number(z.id) === selectedId);
                const next = switchOrderIncoterm(form, selected, addressModeCacheRef.current, pickupContextKey);
                addressModeCacheRef.current = next.cache;
                setForm(next.form);
              }}
              fullWidth
            >
              {Boolean(form.incotermId) && !incotermOptions.some((option) => String(option.id) === String(form.incotermId)) && (
                <MenuItem disabled value={form.incotermId}>{form.incotermText}</MenuItem>
              )}
              {incotermOptions.map((z) => (
                <MenuItem key={z.id} value={z.id}>{z.text}</MenuItem>
              ))}
            </TextField>
            <TextField
              select
              label={t('packaging_type_label')}
              value={form.packagingTypeId || (findPackagingOption(form.packagingType, packagingOptions)?.id ?? (isEdit && form.packagingType ? '__legacy__' : ''))}
              onChange={(e) => {
                packagingTouchedRef.current = true;
                const selectedId = e.target.value;
                const selected = packagingOptions.find((option) => String(option.id) === String(selectedId));
                setForm((p) => ({
                  ...p,
                  packagingTypeId: selected?.id ?? '',
                  packagingType: selected?.text || (selectedId === '__legacy__' ? p.packagingType : ''),
                }));
              }}
              fullWidth
            >
              <MenuItem value="" disabled>{t('packaging_type_select')}</MenuItem>
              {Boolean(form.packagingTypeId) && !packagingOptions.some((option) => String(option.id) === String(form.packagingTypeId)) && (
                <MenuItem disabled value={form.packagingTypeId}>{form.packagingType}</MenuItem>
              )}
              {isEdit && !form.packagingTypeId && form.packagingType
                && !findPackagingOption(form.packagingType, packagingOptions)
                && <MenuItem value="__legacy__">{form.packagingType}</MenuItem>}
              {packagingOptions.map((z) => (
                <MenuItem key={z.id} value={z.id}>{z.text}</MenuItem>
              ))}
            </TextField>
            {packagingSelectionState.mixed && (
              <Typography variant="caption" sx={{ color: 'text.secondary', mt: -0.5 }}>
                {t('packaging_types_mixed_hint')}
              </Typography>
            )}
            {isFca ? <PickupAddressField
              positionSignature={pickupPositionSignature} contextKey={pickupContextKey}
              ready={initialDataReady && draftDecisionReady} value={form.deliveryAddress}
              onChange={updatePickupAddress} onSuggest={suggestPickupAddress} onStatusChange={setPickupAddressStatus}
            /> : <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
              {form.deliveryAddressManual ? (
                <TextField
                  label={t('delivery_address_label')}
                  value={form.deliveryAddress || ''}
                  onChange={(e) => setForm((p) => ({
                    ...p,
                    deliveryAddress: e.target.value,
                    deliveryAddressId: '',
                    deliveryAddressNewlyCreated: false,
                  }))}
                  fullWidth
                  sx={{ flex: 1, minWidth: 0 }}
                />
              ) : (
                <TextField
                  select
                  label={t('delivery_address_label')}
                  value={form.deliveryAddressId || ''}
                  onChange={(e) => {
                    const selectedId = String(e.target.value || '');
                    const selected = deliveryAddressOptions.find((address) => String(address?.id || '') === selectedId);
                    setForm((p) => ({
                      ...p,
                      deliveryAddress: selected?.text || '',
                      deliveryAddressId: selected?.id || '',
                      deliveryAddressNewlyCreated: false,
                    }));
                  }}
                  fullWidth
                  sx={{
                    flex: 1,
                    minWidth: 0,
                    '& .MuiSelect-select': {
                      minWidth: 0,
                      overflow: 'hidden',
                    },
                  }}
                  SelectProps={{
                    classes: { select: 'address-select' },
                    MenuProps: { MenuListProps: { className: 'address-select-list' } },
                    renderValue: (selected) => {
                      if (!String(selected || '').trim()) {
                        return String(form.deliveryAddress || '').trim()
                          || (deliveryAddressOptions.length > 1 ? t('delivery_address_select') : '-');
                      }
                      const hit = deliveryAddressOptions.find((addr) => String(addr.id || '') === String(selected || ''));
                      return hit ? renderDeliveryAddressOption(hit) : String(form.deliveryAddress || '');
                    },
                  }}
                >
                  <MenuItem value="" disabled={deliveryAddressOptions.length > 1}>
                    {deliveryAddressOptions.length > 1 ? t('delivery_address_select') : '-'}
                  </MenuItem>
                  {Boolean(form.deliveryAddressId) && !deliveryAddressOptions.some((option) => String(option.id) === String(form.deliveryAddressId)) && (
                    <MenuItem disabled value={form.deliveryAddressId}>{form.deliveryAddress}</MenuItem>
                  )}
                  {deliveryAddressOptions.map((addr) => (
                    <MenuItem key={`${addr.id}-${addr.text}`} value={addr.id}>
                      {renderDeliveryAddressOption(addr)}
                    </MenuItem>
                  ))}
                </TextField>
              )}
              <IconButton
                size="small"
                color="primary"
                aria-label={t('delivery_address_add')}
                title={t('delivery_address_add')}
                onClick={() => { void openNewDeliveryAddressDialog(); }}
              >
                <AddCircleOutlineIcon fontSize="small" />
              </IconButton>
            </Box>}
            <Typography variant="caption" sx={{ color: 'text.secondary', pl: 0.5, mt: -0.35, overflowWrap: 'anywhere' }}>
              {t('current_payment_condition')}: {customerPaymentDefaultText || t('payment_select_placeholder')}
            </Typography>
            <FormControlLabel
              sx={{ m: 0, minWidth: 0, '& .MuiFormControlLabel-label': { overflowWrap: 'anywhere' } }}
              control={(
                <Checkbox
                  checked={Boolean(form.specialPaymentCondition)}
                  onChange={(e) => {
                    paymentEditVersionRef.current += 1;
                    const checked = e.target.checked;
                    setForm((p) => {
                      if (!checked) {
                        return {
                          ...p,
                          specialPaymentCondition: false,
                          specialPaymentId: customerPaymentDefaultId || p.specialPaymentId || '',
                          specialPaymentText: customerPaymentDefaultId
                            ? (resolvePaymentTextById(customerPaymentDefaultId)?.text || customerPaymentDefaultText || '')
                            : (p.specialPaymentText || ''),
                        };
                      }
                      if (customerPaymentDefaultId) {
                        const resolvedDefault = resolvePaymentTextById(customerPaymentDefaultId);
                        return {
                          ...p,
                          specialPaymentCondition: true,
                          specialPaymentId: customerPaymentDefaultId,
                          specialPaymentText: resolvedDefault?.text || customerPaymentDefaultText || '',
                        };
                      }
                      return {
                        ...p,
                        specialPaymentCondition: true,
                      };
                    });
                  }}
                />
              )}
              label={t('special_payment_condition')}
            />
            {(Boolean(form.specialPaymentCondition) || !customerPaymentDefaultId) && (
              <TextField
                select
                label={t('special_payment_text_label')}
                value={form.specialPaymentId ?? ''}
                onChange={(e) => {
                  const selectedId = Number(e.target.value);
                  paymentEditVersionRef.current += 1;
                  const selected = paymentTextOptionsWithSelection.find((z) => Number(z.id) === selectedId);
                  setForm((p) => ({
                    ...p,
                    specialPaymentId: Number.isFinite(selectedId) ? selectedId : '',
                    specialPaymentText: selected?.text || '',
                  }));
                }}
                fullWidth
                SelectProps={{
                  onOpen: () => {
                    if (paymentTextOptions.length > 0) return;
                    void apiRequest('/temp-orders/payment-texts')
                      .then((res) => {
                        const options = Array.isArray(res?.data) ? res.data : [];
                        if (options.length > 0) setPaymentTextOptions(options);
                      })
                      .catch(() => {});
                  },
                }}
              >
                <MenuItem value="" disabled>{t('payment_select_placeholder')}</MenuItem>
                {paymentTextOptionsWithSelection.map((z) => (
                  <MenuItem key={z.id} value={z.id}>{z.text}</MenuItem>
                ))}
              </TextField>
            )}

            {isPositionsMode && (
              <Box sx={{ mt: 1 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1.25, minWidth: 0 }}>
                  <Typography variant="subtitle2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                    {t('order_positions_count')}: {positions.length}
                  </Typography>
                  {isPositionsMode && !linkedOrder && (
                    <IconButton
                      size="small"
                      color="primary"
                      aria-label="add-position"
                      onClick={() => {
                        setAddPosOpen(true);
                        setAddPosError('');
                        setAddPosQuery('');
                        setAddPosOptions([]);
                        setAddPosProduct(null);
                        setAddPosQty('');
                        setAddPosSalePrice('');
                        setAddPosDeliveryDate(tomorrow());
                        setAddPosDeliveryDateAuto(true);
                        setAddPosWpzId(null);
                        setAddPosWpzOriginal(true);
                        setAddPosWpzComment('Original verwenden');
                        setAddPosOriginalPackagingType('');
                        setAddPosOriginalPackagingTypeId(null);
                        addPosPackagingBeNumberRef.current = '';
                      }}
                    >
                      <AddCircleOutlineIcon fontSize="small" />
                    </IconButton>
                  )}
                </Box>
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  {positions.map((x, idx) => {
                    const foreignMandant = findForeignMandantName(x.beNumber, mandants, activeMandant);
                    const positionKey = getPositionKey(x, idx);
                    const isEditingArticle = editingArticleKey === positionKey;
                    const fromOption = !isEdit && features.linkedProcurement && Boolean(x.procurementArticle && x.optionPositionId);
                    const offerStock = x.offerPositionId ? offerStockByPosition[x.offerPositionId] : procurementStock[activeMandant + ':' + x.articleIndex];
                    const stockCoversPosition = offerStock?.some((lot) => lot.available >= Number(x.amountInKg));
                    const showProcurement = features.linkedProcurement && !isEdit && x.procurementArticle
                      && Number.isSafeInteger(Number(x.amountInKg)) && Number(x.amountInKg) > 0
                      && !x.savedPurchasePositionId
                      && (Boolean(x.procurement) || (!fromOption && Array.isArray(offerStock) && !stockCoversPosition));
                    return (
                      <Accordion key={positionKey} disableGutters defaultExpanded={fromOption || Boolean(x.savedPurchasePositionId)}>
                      <AccordionSummary
                        expandIcon={<ExpandCollapseIndicator accordion />}
                        sx={{ minWidth: 0, '& .MuiAccordionSummary-content': { minWidth: 0 } }}
                      >
                          <Box sx={{ display: 'grid', width: '100%', minWidth: 0, gap: 0.35 }}>
                            {isEditingArticle ? (
                              <Box
                                sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}
                                onClick={(event) => event.stopPropagation()}
                              >
                                <TextField
                                  autoFocus
                                  size="small"
                                  value={editingArticleValue}
                                  onChange={(event) => setEditingArticleValue(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                      event.preventDefault();
                                      saveArticleEdit(x, idx, event);
                                    }
                                    if (event.key === 'Escape') cancelArticleEdit(event);
                                  }}
                                  onBlur={(event) => saveArticleEdit(x, idx, event)}
                                  inputProps={{ 'aria-label': t('article_name_edit') }}
                                  sx={{
                                    flex: 1,
                                    minWidth: 0,
                                    '& .MuiInputBase-input': {
                                      fontWeight: 700,
                                    },
                                  }}
                                />
                                <IconButton
                                  size="small"
                                  color="primary"
                                  aria-label={t('article_name_save')}
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={(event) => saveArticleEdit(x, idx, event)}
                                >
                                  <CheckIcon fontSize="small" />
                                </IconButton>
                                <IconButton
                                  size="small"
                                  aria-label={t('article_name_cancel')}
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={cancelArticleEdit}
                                >
                                  <CloseIcon fontSize="small" />
                                </IconButton>
                              </Box>
                            ) : (
                              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, minWidth: 0 }}>
                                <Typography variant="body2" sx={{ minWidth: 0, flex: 1, fontWeight: 700, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                                  {x.article || '-'}
                                </Typography>
                                <IconButton
                                  size="small"
                                  color="primary"
                                  aria-label={t('article_name_edit')}
                                  title={t('article_name_edit')}
                                  disabled={Boolean(foreignMandant)}
                                  onClick={(event) => beginArticleEdit(x, idx, event)}
                                >
                                  <EditIcon fontSize="small" />
                                </IconButton>
                              </Box>
                            )}
                            <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                              {t('product_article_index')}: {x.articleIndex || '-'}
                            </Typography>
                            {x.savedPurchasePositionId && <Typography variant="caption" color="text.secondary">
                              {t('procurement_option_linked_purchase', { id: x.savedPurchaseId })}
                            </Typography>}
                            {((!fromOption && !x.savedPurchasePositionId) || x.beNumber) && <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                              {t('product_be_number')}: {x.beNumber || '-'} | {t('product_storage_id')}: {x.warehouseId || '-'}
                            </Typography>}
                            <Typography variant="caption" sx={{ minWidth: 0, opacity: 0.75, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                              {t('original_packaging_type_label')}: {x.originalPackagingType || '-'}
                            </Typography>
                            {x.offerPositionId && !x.savedPurchasePositionId && !x.procurement && !showProcurement && (
                              <Typography variant="caption" color={x.beNumber ? 'text.secondary' : 'warning.main'}>
                                {t(x.beNumber ? 'offer_order_position_copied' : (offerStock?.length ? 'offer_order_select_stock' : 'offer_order_position_stock_required'))}
                              </Typography>
                            )}
                            {foreignMandant && (
                              <Typography variant="caption" sx={{ color: '#C56A00', overflowWrap: 'anywhere' }}>
                                {t('article_from_mandant', { name: foreignMandant })}
                              </Typography>
                            )}
                          </Box>
                        </AccordionSummary>
                        <AccordionDetails sx={{ display: 'grid', gap: 1.1, minWidth: 0 }}>
                          {showProcurement && <Button size="small" sx={{ justifySelf: 'start' }} onClick={() => openPurchase(x)}>
                            {t(x.procurement ? 'procurement_edit' : 'procurement_action')}
                          </Button>}
                          {offerStock?.some((lot) => lot.available >= Number(x.amountInKg)) && !x.procurement && !x.savedPurchasePositionId && (
                            <TextField
                              select
                              fullWidth
                              label={t('offer_order_select_stock')}
                              value={offerStock.some((lot) => lot.key === x.selectedStockKey && lot.available >= Number(x.amountInKg)) ? x.selectedStockKey : ''}
                              onChange={(event) => {
                                const lot = offerStock.find((option) => option.key === event.target.value);
                                if (!lot) return;
                                setPositions((previous) => previous.map((position, index) => index === idx ? {
                                  ...position,
                                  selectedStockKey: lot.key,
                                  beNumber: lot.beNumber,
                                  warehouseId: lot.warehouseId,
                                  reservationInKg: lot.reservationInKg,
                                  reservationDate: lot.reservationDate,
                                  costPrice: position.hasOfferCostPrice ? position.costPrice : lot.costPrice,
                                  wpzId: lot.wpzId,
                                  originalPackagingType: '',
                                  originalPackagingTypeId: null,
                                } : position));
                              }}
                            >
                              {offerStock.filter((lot) => lot.available >= Number(x.amountInKg)).map((lot) => (
                                <MenuItem key={lot.key} value={lot.key}>
                                  {lot.beNumber} · {lot.warehouse || lot.warehouseId} · {Number(lot.available).toLocaleString(lang)} kg
                                </MenuItem>
                              ))}
                            </TextField>
                          )}
                          {!fromOption && offerStock?.length === 0 && !showProcurement && !x.procurement && !x.savedPurchasePositionId && (
                            <Alert severity="warning">
                              {x.amountInKg === null
                                ? t('offer_order_unsupported_unit', { unit: x.offerUnit, quantity: x.offerQuantity })
                                : t('offer_order_no_stock')}
                            </Alert>
                          )}
                          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}>
                            <Box sx={{ display: 'grid', gap: 0.25, minWidth: 0 }}>
                              <TextField
                                type="date"
                                label={t('delivery_date')}
                                value={x.deliveryDate || ''}
                                onChange={(e) => {
                                  const deliveryDate = e.target.value;
                                  setPositions((prev) => prev.map((p, i) => (i === idx ? {
                                    ...p,
                                    deliveryDate,
                                    ...(p.valutaDateManual ? {} : { valutaDate: deliveryDate }),
                                    deliveryDateAuto: false,
                                  } : p)));
                                }}
                                InputLabelProps={{ shrink: true }}
                                size="small"
                              />
                              <DeliveryDateHint status={deliveryDateStatuses[String(x.deliveryDate || '').slice(0, 10)]} t={t} />
                              <TextField
                                type="date"
                                label={t('valuta_date')}
                                value={x.valutaDate || x.deliveryDate || ''}
                                onChange={(e) => setPositions((prev) => prev.map((p, i) => (i === idx ? {
                                  ...p,
                                  valutaDate: e.target.value,
                                  valutaDateManual: true,
                                } : p)))}
                                InputLabelProps={{ shrink: true }}
                                size="small"
                              />
                            </Box>
                            <TextField
                              type="number"
                              label={t('product_amount')}
                              value={x.amountInKg ?? ''}
                              disabled={linkedOrder || Boolean(x.procurement || x.savedPurchasePositionId)}
                              onChange={(e) => setPositions((prev) => prev.map((p, i) => (i === idx ? { ...p, amountInKg: e.target.value } : p)))}
                              inputProps={{ min: 1, step: fromOption ? 1 : 'any' }}
                              size="small"
                            />
                            <Box sx={{ display: 'grid', gap: 0.25 }}>
                              <TextField
                                type="number"
                                label={t('order_sale_price')}
                                value={x.price ?? ''}
                                onChange={(e) => setPositions((prev) => prev.map((p, i) => (i === idx ? { ...p, price: e.target.value } : p)))}
                                inputProps={{ min: 0, step: 'any' }}
                                size="small"
                              />
                              <SaleMarginHint amountInKg={x.amountInKg} salePrice={x.price} costPrice={x.costPrice} />
                            </Box>
                            <TextField
                              type="number"
                              label={t('product_price')}
                              value={x.costPrice ?? ''}
                              onChange={(e) => setPositions((prev) => prev.map((p, i) => (i === idx ? { ...p, costPrice: e.target.value } : p)))}
                              inputProps={{ min: 0.01, step: 'any', readOnly: Boolean(x.procurement || x.savedPurchasePositionId || x.purchasePositionId) }}
                              size="small"
                            />
                          </Box>
                          <WpzCommentField
                            wpzId={x.wpzId}
                            wpzOriginal={x.wpzOriginal}
                            wpzComment={x.wpzComment}
                            onChange={(patch) => setPositions((prev) => prev.map((p, i) => (i === idx ? { ...p, ...patch } : p)))}
                            helperText={t('validation_wpz_individual_required')}
                          />
                          <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <IconButton size="small" color="error" aria-label={t('delete_label')} disabled={linkedOrder || Boolean(x.savedPurchasePositionId)} onClick={() => onRemovePosition(idx)}>
                              <DeleteOutlineIcon fontSize="small" />
                            </IconButton>
                          </Box>
                        </AccordionDetails>
                      </Accordion>
                    );
                  })}
                </Box>
              </Box>
            )}

            <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="contained" onClick={submit} disabled={saving || deletingOrder || !draftDecisionReady}>
                {t(nextPurchase ? 'procurement_continue_to_purchase' : 'save_label')}
              </Button>
            </Box>
          </CardContent>
        </Card>
      )}

      <Dialog open={validationOpen} onClose={() => setValidationOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{t('validation_dialog_title')}</DialogTitle>
        <DialogContent>
          <Box component="ul" sx={{ my: 0, pl: 3 }}>
            {validationMessages.map((msg, idx) => (
              <li key={`${msg}-${idx}`}>
                <Typography variant="body2">{msg}</Typography>
              </li>
            ))}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setValidationOpen(false)}>{t('back_label')}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={deleteLastConfirmOpen} onClose={() => (!deletingOrder ? setDeleteLastConfirmOpen(false) : undefined)} fullWidth maxWidth="sm">
        <DialogTitle>{t('temp_order_delete_last_position_title')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            {t('temp_order_delete_last_position_text')}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteLastConfirmOpen(false)} disabled={deletingOrder}>{t('back_label')}</Button>
          <Button color="error" variant="contained" onClick={deleteOrder} disabled={deletingOrder}>
            {t('delete_label')}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={newDeliveryAddressOpen} onClose={closeNewDeliveryAddressDialog} fullWidth maxWidth="sm">
        <DialogTitle>{t('delivery_address_new_title')}</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 1.25, pt: 3.5 }}>
          {newDeliveryAddressContext && !newDeliveryAddressContext.apiAvailable && <Alert severity="warning">{t('delivery_address_api_unavailable')}</Alert>}
          {newDeliveryAddressContext?.apiAvailable && !newDeliveryAddressContext.writeEnabled && <Alert severity="info">{t('delivery_address_write_disabled')}</Alert>}
          {newDeliveryAddressPending && <Alert severity="warning">{t('delivery_address_pending')}</Alert>}
          {newDeliveryAddressPreview?.ergebnis === 'anlegbar' && !newDeliveryAddressPending && <Alert severity="success">{t('delivery_address_check_ok')}</Alert>}
          {newDeliveryAddressError && <Alert severity="error">{newDeliveryAddressError}</Alert>}
          <TextField
            label={t('order_customer')}
            value={String(newDeliveryAddressCustomer?.kd_Name1 || form.clientName || '')}
            InputProps={{ readOnly: true }}
            fullWidth
            sx={{ mt: 1 }}
          />
          <TextField
            label={t('delivery_address_street')}
            value={newDeliveryAddressDraft.street}
            inputProps={{ maxLength: 50 }}
            onChange={(event) => updateNewDeliveryAddress('street', event.target.value)}
            disabled={newDeliveryAddressSaving || Boolean(newDeliveryAddressPending)}
            required
            fullWidth
          />
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'minmax(120px, 0.7fr) minmax(0, 1.3fr)' }, gap: 1 }}>
            <TextField
              label={t('delivery_address_postal_code')}
              value={newDeliveryAddressDraft.postalCode}
              inputProps={{ maxLength: 10 }}
              onChange={(event) => updateNewDeliveryAddress('postalCode', event.target.value)}
              disabled={newDeliveryAddressSaving || Boolean(newDeliveryAddressPending)}
              required
              fullWidth
            />
            <TextField
              label={t('delivery_address_city')}
              value={newDeliveryAddressDraft.city}
              inputProps={{ maxLength: 50 }}
              onChange={(event) => updateNewDeliveryAddress('city', event.target.value)}
              disabled={newDeliveryAddressSaving || Boolean(newDeliveryAddressPending)}
              required
              fullWidth
            />
          </Box>
          <TextField
            label={t('delivery_address_country_code')}
            select
            value={newDeliveryAddressDraft.countryId}
            onChange={(event) => updateNewDeliveryAddress('countryId', event.target.value)}
            helperText={t('delivery_address_country_code_hint')}
            disabled={newDeliveryAddressSaving || Boolean(newDeliveryAddressPending)}
            required
            fullWidth
          >
            <MenuItem value="" disabled>{t('select_label')}</MenuItem>
            {deliveryAddressCountryOptions.map((country) => {
              const name = lang === 'en' ? country.nameEnglish || country.name : country.name || country.nameEnglish;
              return (
                <MenuItem key={country.id} value={country.id}>
                  {country.isoAlpha2}{name ? ` — ${name}` : ''}
                </MenuItem>
              );
            })}
          </TextField>
          <TextField
            label={t('delivery_address_pickup_times')}
            value={newDeliveryAddressDraft.pickupTimes}
            inputProps={{ maxLength: 250 }}
            onChange={(event) => updateNewDeliveryAddress('pickupTimes', event.target.value)}
            disabled={newDeliveryAddressSaving || Boolean(newDeliveryAddressPending)}
            multiline
            minRows={2}
            fullWidth
          />
          <TextField
            label={t('delivery_address_contact')}
            value={newDeliveryAddressDraft.contact}
            inputProps={{ maxLength: 150 }}
            onChange={(event) => updateNewDeliveryAddress('contact', event.target.value)}
            disabled={newDeliveryAddressSaving || Boolean(newDeliveryAddressPending)}
            fullWidth
          />
          {newDeliveryAddressPreview?.vorhanden?.length > 0 && <Box>
            <Typography fontWeight={600}>{t('delivery_address_duplicates')}</Typography>
            {newDeliveryAddressPreview.vorhanden.map((candidate, index) => <Box key={index} sx={{ mt: 1 }}>
              <Typography variant="body2">{[candidate.name1, candidate.strasse, candidate.plz, candidate.ort, candidate.land].filter(Boolean).join(', ')}</Typography>
              <Button disabled={newDeliveryAddressSaving || Boolean(newDeliveryAddressPending)} onClick={() => { void useExistingDeliveryAddress(candidate); }}>{t('delivery_address_use_existing')}</Button>
            </Box>)}
            {newDeliveryAddressPreview.uebersteuerbar && <>
              <FormControlLabel control={<Checkbox checked={newDeliveryAddressConfirmed} disabled={newDeliveryAddressSaving || Boolean(newDeliveryAddressPending)} onChange={(event) => setNewDeliveryAddressConfirmed(event.target.checked)} />} label={t('delivery_address_distinct')} />
              {newDeliveryAddressConfirmed && <TextField label={t('delivery_address_reason')} value={newDeliveryAddressReason} onChange={(event) => setNewDeliveryAddressReason(event.target.value)} inputProps={{ maxLength: 500 }} disabled={newDeliveryAddressSaving || Boolean(newDeliveryAddressPending)} fullWidth />}
            </>}
          </Box>}
          {newDeliveryAddressPreview?.warnungen?.length > 0 && <Box>
            {newDeliveryAddressPreview.warnungen.map((warning, index) => <Alert key={index} severity="warning" sx={{ mb: 1 }}>{warning.nachricht || warning.code}{warning.abhilfe ? ' ' + warning.abhilfe : ''}</Alert>)}
            <FormControlLabel control={<Checkbox checked={newDeliveryAddressWarningsAccepted} disabled={newDeliveryAddressSaving || Boolean(newDeliveryAddressPending)} onChange={(event) => setNewDeliveryAddressWarningsAccepted(event.target.checked)} />} label={t('delivery_address_warnings_accept')} />
          </Box>}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeNewDeliveryAddressDialog} disabled={newDeliveryAddressSaving}>{t('back_label')}</Button>
          {!newDeliveryAddressPending && <Button onClick={() => { void saveNewDeliveryAddress(true); }} disabled={newDeliveryAddressSaving || !newDeliveryAddressContext?.apiAvailable}>{t('delivery_address_check')}</Button>}
          <Button variant="contained" onClick={() => { void saveNewDeliveryAddress(); }} disabled={newDeliveryAddressSaving || !deliveryAddressCountryOptions.length || (!newDeliveryAddressContext?.writeEnabled && !newDeliveryAddressPending)}>
            {newDeliveryAddressSaving ? <CircularProgress size={18} color="inherit" /> : t(newDeliveryAddressPending ? 'delivery_address_retry' : 'save_label')}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={addPosOpen} onClose={() => setAddPosOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{t('product_select')}</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 1.25 }}>
          {addPosError && <Alert severity="error">{addPosError}</Alert>}
          <Autocomplete
            options={addPosOptionsWithSelection}
            value={addPosProduct}
            filterOptions={options => options}
            isOptionEqualToValue={(option, value) => String(option?.id || '') === String(value?.id || '')}
            getOptionLabel={(opt) => String(opt?.article || '')}
            getOptionDisabled={(option) => {
              if (option.procurementArticle) return false;
              const available = Number(option?.availableAmount);
              if (Number.isFinite(available)) return available <= 0;
              return Math.max(Number(option?.amount || 0) - Number(option?.reserved || 0), 0) <= 0;
            }}
            onChange={(e, value) => {
              setAddPosProduct(value);
              const backendAvailable = Number(value?.availableAmount);
              const available = Number.isFinite(backendAvailable)
                ? Math.max(backendAvailable, 0)
                : Math.max(Number(value?.amount || 0) - Number(value?.reserved || 0), 0);
              setAddPosQty(value && !value.procurementArticle && Number.isFinite(available) ? String(available) : '');
              setAddPosSalePrice('');
              setAddPosWpzId(null);
              setAddPosWpzOriginal(true);
              setAddPosWpzComment('Original verwenden');
              setAddPosOriginalPackagingType('');
              setAddPosOriginalPackagingTypeId(null);
              addPosPackagingBeNumberRef.current = String(value?.beNumber || '').trim();
              if (value?.id && !value.procurementArticle) {
                void loadOriginalPackagingInfo(value.beNumber).then((originalPackagingInfo) => {
                  if (addPosPackagingBeNumberRef.current === String(value.beNumber || '').trim()) {
                    setAddPosOriginalPackagingType(originalPackagingInfo.text);
                    setAddPosOriginalPackagingTypeId(originalPackagingInfo.id);
                  }
                });
                (async () => {
                  try {
                    const wpzRes = await apiRequest(`/products/${encodeURIComponent(value.id)}/wpz`);
                    const idNum = Number(wpzRes?.data?.wpzId);
                    setAddPosWpzId(Number.isFinite(idNum) && idNum > 0 ? idNum : null);
                  } catch {
                    setAddPosWpzId(null);
                  }
                })();
              }
            }}
            inputValue={addPosQuery}
            onInputChange={(e, value) => setAddPosQuery(value)}
            renderOption={(props, option) => (
              <Box
                component="li"
                {...props}
                sx={{
                  display: 'flex !important',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  justifyContent: 'flex-start',
                  gap: 0.1,
                  width: '100%',
                  textAlign: 'left',
                }}
              >
                <Typography variant="body2" sx={{ width: '100%', textAlign: 'left' }}>
                  {String(option?.article || '')}
                </Typography>
                <Typography variant="caption" sx={{ color: 'text.secondary', width: '100%', textAlign: 'left' }}>
                  {option.procurementArticle ? t('procurement_article_catalog') : `${String(option?.warehouse || '-')}; ${Number.isFinite(Number(option?.availableAmount))
                    ? Number(option.availableAmount)
                    : (option?.amount ?? '-')} ${String(option?.unit || 'kg')}; ${t('product_price')}: ${formatPrice(option?.acquisitionPrice)}`}
                </Typography>
              </Box>
            )}
            renderInput={(params) => <TextField {...params} label={t('product_select')} fullWidth />}
          />
          <TextField
            type="number"
            label={t('product_amount')}
            value={addPosQty}
            onChange={(e) => setAddPosQty(e.target.value)}
            inputProps={{ min: 1, step: addPosProduct?.procurementArticle ? 1 : 'any' }}
            fullWidth
          />
          {!addPosProduct?.procurementArticle && <Typography variant="caption" sx={{ color: 'text.secondary', mt: -0.5 }}>
            {addPosAvailableAmount === null
              ? `${t('product_available_now')}: -`
              : `${t('product_available_now')}: ${addPosAvailableAmount} ${String(addPosProduct?.unit || 'kg')}`}
          </Typography>}
          {addPosProduct && !addPosProduct.procurementArticle && (
            <Typography variant="caption" sx={{ color: 'text.secondary', mt: -0.5 }}>
              {t('product_price')}: {formatPrice(addPosProduct.acquisitionPrice)}
            </Typography>
          )}
          <TextField
            type="number"
            label={t('order_sale_price')}
            value={addPosSalePrice}
            onChange={(e) => setAddPosSalePrice(e.target.value)}
            inputProps={{ min: 0, step: 'any' }}
            fullWidth
          />
          <SaleMarginHint amountInKg={addPosQty} salePrice={addPosSalePrice}
            costPrice={addPosProduct?.procurementArticle ? addPosProduct.costPrice : addPosProduct?.acquisitionPrice} />
          {addPosProduct && !addPosProduct.procurementArticle && (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              {t('original_packaging_type_label')}: {addPosOriginalPackagingType || '-'}
            </Typography>
          )}
          <Box sx={{ display: 'grid', gap: 0.25, minWidth: 0 }}>
            <TextField
              type="date"
              label={t('delivery_date')}
              value={addPosDeliveryDate || ''}
              onChange={(e) => {
                const deliveryDate = e.target.value;
                setAddPosDeliveryDate(deliveryDate);
                if (!addPosValutaDateManual) setAddPosValutaDate(deliveryDate);
                setAddPosDeliveryDateAuto(false);
              }}
              InputLabelProps={{ shrink: true }}
              fullWidth
            />
            <DeliveryDateHint status={deliveryDateStatuses[String(addPosDeliveryDate || '').slice(0, 10)]} t={t} />
            <TextField
              type="date"
              label={t('valuta_date')}
              value={addPosValutaDate || addPosDeliveryDate || ''}
              onChange={(e) => {
                setAddPosValutaDate(e.target.value);
                setAddPosValutaDateManual(true);
              }}
              InputLabelProps={{ shrink: true }}
              fullWidth
            />
          </Box>
          {addPosProduct && !addPosProduct.procurementArticle && (
            <WpzCommentField
              wpzId={addPosWpzId}
              wpzOriginal={addPosWpzOriginal}
              wpzComment={addPosWpzComment}
              onChange={({ wpzOriginal, wpzComment }) => {
                setAddPosWpzOriginal(wpzOriginal);
                setAddPosWpzComment(wpzComment);
              }}
              helperText={t('validation_wpz_individual_required')}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAddPosOpen(false)}>{t('back_label')}</Button>
          <Button
            variant="contained"
            onClick={() => {
              const qty = Number(addPosQty);
              const salePrice = Number(addPosSalePrice);
              const product = addPosProduct;
              if (!product) {
                setAddPosError(t('validation_product_required'));
                return;
              }
              if (!Number.isFinite(qty) || qty <= 0) {
                setAddPosError(t('validation_amount_positive'));
                return;
              }
              if (product.procurementArticle && !Number.isSafeInteger(qty)) {
                setAddPosError(t('offer_order_whole_kg'));
                return;
              }
              const price = product.procurementArticle ? product.costPrice ?? '' : Number(product.acquisitionPrice);
              if (!product.procurementArticle && (!Number.isFinite(price) || price <= 0)) {
                setAddPosError(t('validation_price_positive'));
                return;
              }
              if (!isValidSalePrice(addPosSalePrice)) {
                setAddPosError(t('validation_sale_price_nonnegative'));
                return;
              }
              if (!String(addPosDeliveryDate || '').trim()) {
                setAddPosError(t('validation_delivery_date_required'));
                return;
              }
              if (addPosWpzId && !String(addPosWpzComment || '').trim()) {
                setAddPosError(t('validation_wpz_individual_required'));
                return;
              }
              setAddPosError('');
              setPositions((prev) => ([
                ...prev,
                {
                  id: null,
                  clientKey: createClientPositionKey(product.beNumber || product.articleIndex),
                  procurementArticle: Boolean(product.procurementArticle),
                  beNumber: String(product.beNumber || '').trim(),
                  warehouseId: String(product.storageId || '').trim(),
                  articleIndex: product.articleIndex || '',
                  article: product.article,
                  amountInKg: qty,
                  price: salePrice,
                  costPrice: price,
                  originalPackagingType: addPosOriginalPackagingType,
                  originalPackagingTypeId: addPosOriginalPackagingTypeId,
                  packagingTypeChanged: false,
                  reservationInKg: null,
                  reservationDate: null,
                  ...createPositionDefaults({
                    deliveryDate: addPosDeliveryDate || tomorrow(),
                    deliveryDateAuto: addPosDeliveryDateAuto,
                    valutaDate: addPosValutaDate || addPosDeliveryDate || tomorrow(),
                    valutaDateManual: addPosValutaDateManual,
                    wpzId: addPosWpzId,
                    wpzOriginal: addPosWpzOriginal,
                    wpzComment: addPosWpzComment || '',
                  }),
                },
              ]));
              setAddPosError('');
              setAddPosOpen(false);
            }}
          >
            {t('save_label')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
