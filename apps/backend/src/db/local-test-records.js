const config = require('../config');

// Only rows explicitly created by the local app may enter its background jobs.
// A fresh ERP mirror has no markers. Creation and marking share one transaction.
async function markLocalRecord(query, kind, id) {
  if (!config.localTest) return;
  await query(`IF NOT EXISTS (SELECT 1 FROM BMSApp.LocalTestRecord WITH (UPDLOCK,HOLDLOCK)
      WHERE Kind=? AND RecordId=?)
    INSERT INTO BMSApp.LocalTestRecord (Kind,RecordId) VALUES (?,?)`, [kind, id, kind, id]);
}
function localRecordFilter(kind, column) {
  if (!config.localTest) return '';
  if (!['order','purchase','offerMail'].includes(kind) || !/^[\w.\[\]]+$/.test(column)) throw Error('Invalid test record filter');
  return ` AND EXISTS (SELECT 1 FROM BMSApp.LocalTestRecord scope WHERE scope.Kind=N'${kind}' AND scope.RecordId=${column})`;
}
module.exports = { localRecordFilter, markLocalRecord };
