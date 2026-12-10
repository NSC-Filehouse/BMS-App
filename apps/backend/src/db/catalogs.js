// Central catalog policy for SQL connections and cross-database joins.
function createCatalogs(env) {
  const mode = env.BMS_APP_MODE ?? 'live';
  if (!['live', 'test'].includes(mode)) throw new Error('Invalid BMS_APP_MODE');
  const localTest = mode === 'test';
  const base = (env.BMS_SQL_DATABASE || 'BMS').trim();
  if (!/^[\w.]+$/.test(base) || (localTest && !['BMS', 'BMS.Entwicklung'].includes(base))) {
    throw new Error('Invalid central BMS catalog');
  }
  const suffix = localTest ? '.Entwicklung' : '';
  const central = localTest ? 'BMS.Entwicklung' : base;
  const fx = {
    mandantManager: (env.FX_SQL_DATABASE_MANDANT_MANAGER || 'BMSFX_MandantManager_Entwicklung').trim(),
    mlPlastics: (env.FX_SQL_DATABASE_ML_PLASTICS || 'BMSFX_MLPlastics_Entwicklung').trim(),
  };
  if (localTest && Object.values(fx).some(name => !/^BMSFX_\w+_Entwicklung$/.test(name))) {
    throw new Error('Test mode requires FX development catalogs');
  }
  function tenant(shortName) {
    const code = String(shortName || '').trim().toUpperCase();
    if (!/^[A-Z0-9_]+$/.test(code)) throw new Error('Invalid tenant code');
    return 'BMS.' + code + suffix;
  }
  function assertTarget(name, target) {
    if (!localTest) return;
    if (target === 'fx' ? Object.values(fx).includes(name)
      : target === 'bms' && (name === central || /^BMS\.[A-Z0-9_]+\.Entwicklung$/.test(name))) return;
    throw new Error('Database outside test environment: ' + name);
  }
  function databaseSql(name) {
    if (!/^[\w.]+$/.test(name || '')) throw Error('Invalid database identifier');
    assertTarget(name, 'bms');
    return '[' + name + ']';
  }
  return { localTest, central, centralSql: databaseSql(central), fx, tenant, databaseSql, assertTarget };
}
module.exports = { createCatalogs };
