if (process.platform === 'win32' && !process.env.BMS_CONSOLE_TITLE) {
  process.title = 'BMS-App';
}

const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const net = require('node:net');

async function start() {
  if (process.platform !== 'win32') throw Error('Bitte unter dem eigenen Windows-Konto starten.');
  const probe = net.createServer();
  await new Promise((resolve, reject) => probe.once('error', reject).listen(15173, '127.0.0.1', resolve));
  await new Promise(resolve => probe.close(resolve));

  const frontend = path.resolve(__dirname, '../apps/frontend');
  const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js');
  const env = { ...process.env, VITE_API_BASE_URL: '/bms-app/api', VITE_APP_BASE_PATH: '/bms-app', VITE_LOCAL_TEST: 'true' };
  for (const args of [[path.join(frontend, 'scripts/copy-pdf-assets.mjs')], [vite, 'build', '--outDir', 'dist-local-test']]) {
    const build = spawnSync(process.execPath, args, { cwd: frontend, env, stdio: 'inherit' });
    if (build.error || build.status !== 0) throw build.error || Error('Test-Frontend konnte nicht gebaut werden.');
  }
  process.chdir(path.resolve(__dirname, '../apps/backend'));
  const directory = path.join(require('node:os').homedir(), 'AppData/Local/BMS-App-Test');
  fs.mkdirSync(directory, { recursive: true });
  Object.assign(process.env, { BMS_APP_MODE: 'test', LOG_FILE_PATH: path.join(directory, 'backend.log') });
  require('../apps/backend/src/index');
}
start().catch(error => { console.error(error.message); process.exitCode = 1; });
