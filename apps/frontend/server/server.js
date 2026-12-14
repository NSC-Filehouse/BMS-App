import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { mountApiProxy } from './apiProxy.js';
import fs from 'fs';

if (process.platform === 'win32' && !process.env.BMS_CONSOLE_TITLE) {
  process.title = 'BMS-App';
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

function ensureNoTrailingSlash(p) {
  if (!p) return '';
  return p.endsWith('/') ? p.slice(0, -1) : p;
}

const HOST = process.env.FRONTEND_HOST || '0.0.0.0';
const PORT = parseInt(process.env.FRONTEND_PORT || '3090', 10);

const APP_BASE_PATH = ensureNoTrailingSlash(process.env.APP_BASE_PATH || '/bms-app');
const BACKEND_TARGET = process.env.BACKEND_PROXY_TARGET || 'http://127.0.0.1:3091';
const BACKEND_API_BASE_PATH = ensureNoTrailingSlash(process.env.BACKEND_API_BASE_PATH || '/api');

const app = express();

// Redirect root -> /bms-app
app.get('/', (req, res) => res.redirect(`${APP_BASE_PATH}/`));

mountApiProxy(app, APP_BASE_PATH, BACKEND_TARGET, BACKEND_API_BASE_PATH);

const distPath = path.resolve(__dirname, '..', 'dist');
const indexFile = path.join(distPath, 'index.html');

if (!fs.existsSync(distPath) || !fs.existsSync(indexFile)) {
  console.warn('[bms-frontend] dist/ nicht gefunden. Bitte zuerst "npm run build" in apps/frontend ausführen.');
}

// Static assets unter /bms-app
app.use(APP_BASE_PATH, express.static(distPath, {
  index: false,
  setHeaders(res, filename) {
    // Only the Vite bundles carry a content hash. HTML and sw.js must revalidate.
    if (path.dirname(filename) === path.join(distPath, 'assets') && /-[\w-]{8,}\.(?:js|css)$/.test(filename)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  },
}));

// SPA fallback (React Router)
app.get(`${APP_BASE_PATH}/*`, (req, res) => {
  res.sendFile(indexFile);
});

app.listen(PORT, HOST, () => {
  console.log(`[bms-frontend] listening on http://${HOST}:${PORT}${APP_BASE_PATH}`);
  console.log(`[bms-frontend] proxying ${APP_BASE_PATH}/api -> ${BACKEND_TARGET}${BACKEND_API_BASE_PATH}`);
});
