import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const frontendDir = fileURLToPath(new URL('.', import.meta.url));

function ensureNoTrailingSlash(p) {
  if (!p) return '';
  return p.endsWith('/') ? p.slice(0, -1) : p;
}

export default defineConfig(({ mode, command }) => {
  if (command === 'serve' && process.platform === 'win32' && !process.env.BMS_CONSOLE_TITLE) {
    process.title = 'BMS-App';
  }
  // Vite würde bei --mode prod die lokale Serverkopie .env.prod einlesen.
  if (mode.toLowerCase() === 'prod') {
    throw new Error('Für den Produktionsbuild bitte npm run build ohne --mode prod verwenden.');
  }
  const env = loadEnv(mode, frontendDir, '');

  const basePath = ensureNoTrailingSlash(env.VITE_APP_BASE_PATH || '/bms-app');
  const apiBase = env.VITE_API_BASE_URL || `${basePath}/api`;

  // Vite braucht base mit trailing slash, sonst werden Assets manchmal falsch aufgelöst
  const viteBase = `${basePath}/`;

  const port = parseInt(env.FRONTEND_PORT || '3090', 10);

  return {
    root: frontendDir,
    envDir: frontendDir,
    base: viteBase,
    plugins: [react()],
    server: {
      host: true,
      port,
      allowedHosts: ['db03.domkimaz.de.local', 'bmsapp.mlholding.org'],
      proxy: {
        // Browser ruft /bms-app/api/... auf -> Vite proxy't auf Backend /api/...
        [`${basePath}/api`]: {
          target: env.BACKEND_PROXY_TARGET || 'http://127.0.0.1:3091',
          changeOrigin: true,
          rewrite: (p) => p.replace(`${basePath}/api`, env.BACKEND_API_BASE_PATH || '/api'),
        },
      },
    },
    define: {
      __APP_BASE_PATH__: JSON.stringify(basePath),
      __API_BASE_URL__: JSON.stringify(apiBase),
    },
  };
});
