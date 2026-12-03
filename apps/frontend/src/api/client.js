import { API_BASE_URL, APP_BASE_PATH } from '../config.js';
import { isAuthenticationResponse } from '../utils/resumeSession.js';
import { getMandant } from '../utils/mandant.js';
import { getStoredLanguage } from '../utils/i18n.jsx';

async function parseJsonSafe(res) {
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

export const API_CONNECTION_PROBLEM = 'bms:api-connection-problem';
export const RETRY_API_READ = 'bms:retry-api-read';

const authMarker = 'bms.authRedirect.v1';
let navigating = false;

export function redirectForAuthentication(path = '/me') {
  if (typeof window === 'undefined' || navigating) return;
  try {
    if (window.sessionStorage.getItem(authMarker)) return;
    window.sessionStorage.setItem(authMarker, path);
  } catch {
    // Without a tab-scoped marker only the existing manual sign-in action can safely navigate.
    return;
  }
  navigating = true;
  window.location.assign(`${APP_BASE_PATH}/`);
}

async function fetchApi(url, options) {
  try {
    return await fetch(url, options);
  } catch (error) {
    if (!options.signal?.aborted && typeof window !== 'undefined') {
      window.dispatchEvent(new Event(API_CONNECTION_PROBLEM));
    }
    throw error;
  }
}

function checkResponse(res, path) {
  const html = (res.headers.get('content-type') || '').toLowerCase().includes('text/html');
  if (typeof window !== 'undefined' && (html || res.status === 401 || res.status >= 500)) {
    window.dispatchEvent(new Event(API_CONNECTION_PROBLEM));
  }
  if (isAuthenticationResponse(res)) {
    redirectForAuthentication(path);
    const err = new Error('Authentication required. Please sign in again.');
    err.status = res.status;
    err.code = 'AUTH_REQUIRED';
    throw err;
  }
  if (html) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
}

function confirmSession(path) {
  try {
    if (!navigating && window.sessionStorage.getItem(authMarker) === path) {
      window.sessionStorage.removeItem(authMarker);
    }
  } catch { /* Session storage is optional. */ }
}

export async function apiRequest(path, options = {}) {
  const mandant = getMandant();
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;

  const headers = new Headers(options.headers || {});
  // Mandant wird vom Backend nur für Resource-Endpunkte erwartet; beim Startscreen ist er leer -> okay
  if (mandant) headers.set('x-mandant', mandant);
  const lang = getStoredLanguage();
  if (lang) headers.set('x-lang', lang);

  // Content-Type nur setzen, wenn Body existiert (für GET nicht nötig, aber okay)
  if (options.body && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const url = `${API_BASE_URL}${path}`;
  const res = await fetchApi(url, { ...options, headers });

  checkResponse(res, path);

  const json = await parseJsonSafe(res);

  if (!res.ok) {
    const code = json?.error?.code || null;
    if (code === 'DB_NOT_AVAILABLE') {
      if (typeof window !== 'undefined' && window.location.pathname !== `${APP_BASE_PATH}/mandants/select`) {
        window.location.assign(`${APP_BASE_PATH}/mandants/select`);
      }
    }

    const msg = json?.error?.message || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = code;
    err.payload = json;
    throw err;
  }

  if (json !== null) confirmSession(path);
  return json;
}

export async function apiRequestBlob(path, options = {}) {
  const mandant = getMandant();
  const headers = new Headers(options.headers || {});
  if (mandant) headers.set('x-mandant', mandant);
  const lang = getStoredLanguage();
  if (lang) headers.set('x-lang', lang);

  const url = `${API_BASE_URL}${path}`;
  const res = await fetchApi(url, { ...options, headers });

  checkResponse(res, path);

  if (!res.ok) {
    const json = await parseJsonSafe(res);
    const code = json?.error?.code || null;
    const msg = json?.error?.message || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = code;
    err.payload = json;
    throw err;
  }

  const blob = await res.blob();
  confirmSession(path);
  return blob;
}
