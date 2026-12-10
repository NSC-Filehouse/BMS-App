const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const express = require('express');
const { origin, nsc, verifyRecipient } = require('./local-test-policy');
const config = require('./config');
const { getUserIdentityByUserId } = require('./db/users');
const { runSQLQuerySqlServer } = require('./db/access');

const base = '/bms-app';
const loginPath = base + '/local-login';
const cookie = 'bms_local_session';

function localSession(app, account, token, session) {
  app.use((req, res, next) => {
    const appLink = req.method === 'GET' && req.path === base + '/' && req.headers['sec-fetch-mode'] === 'navigate';
    if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== new URL(origin).host ||
        (req.headers.origin && req.headers.origin !== origin) || (req.headers['sec-fetch-site'] === 'cross-site' && !appLink)) {
      return res.sendStatus(403);
    }
    res.set({ 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
    if (req.path === loginPath && req.method === 'GET') {
      res.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
      return res.type('html').send('<meta charset="utf-8"><title>BMS-Testanmeldung</title><p>Lokale Anmeldung …</p><script src="./local-login.js"></script>');
    }
    if (req.path === loginPath + '.js' && req.method === 'GET') {
      return res.type('js').send(`const key = location.hash.slice(1);
        history.replaceState(null, '', location.pathname);
        fetch(location.pathname, {method: 'POST', headers: {'x-bms-local-key': key}})
          .then(r => { if (!r.ok) throw Error(); location.replace('/bms-app/'); })
          .catch(() => { document.querySelector('p').textContent = 'Bitte den aktuellen Testlink aus dem Windows-Benutzerprofil öffnen.'; });`);
    }
    if (req.method === 'POST' && req.path === loginPath) {
      const key = req.headers['x-bms-local-key'];
      if (req.headers.origin !== origin || typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) ||
          !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(token))) return res.sendStatus(403);
      res.cookie(cookie, session, { httpOnly: true, sameSite: 'lax', path: base, maxAge: 12 * 60 * 60 * 1000 });
      return res.sendStatus(204);
    }
    if (!String(req.headers.cookie || '').split(';').some(value => value.trim() === cookie + '=' + session)) {
      return res.status(401).type('text').send('Bitte „BMS-App Test öffnen“ im lokalen Windows-Benutzerprofil starten.');
    }
    for (const name of Object.keys(req.headers)) {
      if (name.startsWith('x-ms-client-') || name === 'x-forwarded-user') delete req.headers[name];
    }
    req.headers['x-ms-client-samaccountname'] = account;
    next();
  });
}

async function prepareLocalServer() {
  if (process.platform !== 'win32') throw Error('Lokaler Test erfordert Windows.');
  const windowsLogin = execFileSync('whoami.exe', { encoding: 'utf8' }).trim().toLowerCase();
  const [domain, account] = windowsLogin.split('\\');
  if (domain !== 'domkimaz' || !account) throw Error('Windows-Domänenkonto erforderlich.');
  const identity = await getUserIdentityByUserId(account);
  if (!identity?.active) throw Error('Windows-Konto ist in FX inaktiv.');
  verifyRecipient(await getUserIdentityByUserId(nsc.userId));
  const [schema] = await runSQLQuerySqlServer(config.sql.database, `
    SELECT DB_NAME() AS catalog, (
      SELECT COUNT(*) FROM sys.columns c JOIN sys.tables t ON t.object_id=c.object_id
      WHERE t.schema_id=SCHEMA_ID('BMSApp') AND (
        (t.name='tbl_Temp_Angebot' AND c.name IN ('tag_duration_until','tag_duration_workdays')) OR
        (t.name='tbl_Temp_Ang_Position' AND c.name='tagp_foreign_stock') OR
        (t.name='tbl_Temp_Auftrag' AND c.name='ta_is_intercompany') OR
        (t.name='tbl_Temp_Auf_Position' AND c.name='tap_is_intercompany') OR
        (t.name='tbl_Temp_Bestellung' AND c.name='tb_is_intercompany') OR
        (t.name='tbl_Temp_Best_Position' AND c.name IN ('tbp_foreign_stock','tbp_is_intercompany'))
      )) AS requiredColumns,
      OBJECT_ID('BMSApp.LocalTestRecord','U') AS scopeId, OBJECT_ID('BMSApp.LocalTestPushSubscription','U') AS deviceId
  `);
  if (schema?.catalog !== 'BMS.Entwicklung' || schema.requiredColumns !== 8 || !schema.scopeId || !schema.deviceId) {
    throw Error('Entwicklungsspiegel benötigt die lokalen Testmigrationen.');
  }
  const dist = path.resolve(__dirname, '../../frontend/dist-local-test');
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw Error('Test-Build fehlt.');
  const token = crypto.randomBytes(32).toString('hex');
  const session = crypto.randomBytes(32).toString('hex');
  return {
    authentication: app => localSession(app, account, token, session),
    frontend(app) {
      app.use(base, express.static(dist));
      app.get(base + '/*', (req, res) => res.sendFile(path.join(dist, 'index.html')));
    },
    open() {
      const dir = path.join(os.homedir(), 'AppData/Local/BMS-App-Test');
      fs.mkdirSync(dir, { recursive: true });
      const shortcut = path.join(dir, 'BMS-App Test öffnen.url');
      fs.writeFileSync(shortcut, '[InternetShortcut]\r\nURL=' + origin + loginPath + '#' + token + '\r\n');
      console.log('Lokaler Test für ' + windowsLogin + ': ' + origin + base + '/');
      const opener = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:BMS_TEST_SHORTCUT'], {
        env: { ...process.env, BMS_TEST_SHORTCUT: shortcut }, windowsHide: true, stdio: 'ignore',
      });
      opener.unref();
    },
  };
}

module.exports = { prepareLocalServer, localSession };
