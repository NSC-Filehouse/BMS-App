const { MailServiceClient } = require('@filehouse/mailservice-client');
const config = require('../config');
const { mailForTransport } = require('../local-test-policy');
const logger = require('../logger');
const { runSQLQuerySqlServer } = require('./access');
const { sendDirectPushNotificationToUser } = require('./push');
const { classifyServiceStatus } = require('./option-offer-outbox');

const run = (sql, params = []) => runSQLQuerySqlServer(config.sql.database, sql, params);
const labels = { accepted: 'Angebot angenommen', declined: 'Kunde hat kein Interesse', counter: 'Gegenangebot erhalten' };

async function claim() {
  const [job] = await run(`
    ;WITH candidate AS (
      SELECT TOP (1) n.ReplyId, n.Channel FROM BMSApp.OfferReplyNotification n WITH (UPDLOCK,READPAST,READCOMMITTEDLOCK)
      WHERE n.CompletedAt IS NULL ${config.localTest ? `AND n.Channel='push' AND EXISTS (SELECT 1 FROM BMSApp.OfferCustomerReply r JOIN BMSApp.OptionOfferMailOutbox o ON o.TempOfferId=r.TempOfferId JOIN BMSApp.LocalTestRecord scope ON scope.Kind='offerMail' AND scope.RecordId=o.Id WHERE r.Id=n.ReplyId)` : ''} AND n.AvailableAt<=SYSUTCDATETIME() ORDER BY n.AvailableAt,n.ReplyId,n.Channel
    )
    UPDATE n SET Lease=NEWID(), AvailableAt=DATEADD(MINUTE,5,SYSUTCDATETIME()), Attempts=Attempts+1
    OUTPUT inserted.ReplyId AS replyId,inserted.Channel AS channel,CONVERT(varchar(36),inserted.Lease) AS lease,
      inserted.ServiceId AS serviceId,inserted.Recipient AS recipient,inserted.Attempts AS attempts,
      r.TempOfferId AS offerId,r.CompanyId AS company,r.Kind AS kind,h.tag_customer_name AS customer,
      COALESCE(NULLIF(TRIM(h.BMS_Angebotsnummer),''),h.tag_bms_offer_number) AS number
    FROM BMSApp.OfferReplyNotification n JOIN candidate c ON c.ReplyId=n.ReplyId AND c.Channel=n.Channel
    JOIN BMSApp.OfferCustomerReply r ON r.Id=n.ReplyId LEFT JOIN BMSApp.tbl_Temp_Angebot h ON h.tag_id=r.TempOfferId
  `);
  return job;
}

async function finish(job, done, reason = null, serviceId = null, delay = 1) {
  await run(`UPDATE BMSApp.OfferReplyNotification SET CompletedAt=CASE WHEN ?=1 THEN SYSUTCDATETIME() END,
    Lease=NULL,ServiceId=COALESCE(?,ServiceId),LastError=?,AvailableAt=DATEADD(MINUTE,?,SYSUTCDATETIME())
    WHERE ReplyId=? AND Channel=? AND Lease=CONVERT(uniqueidentifier,?)`,
  [done ? 1 : 0, serviceId, reason, delay, job.replyId, job.channel, job.lease]);
}

async function deliver(job, client) {
  if (!job.offerId) return finish(job, true, 'Angebot zurückgebaut');
  const path = `offer-replies/${job.company}/${job.offerId}`;
  const title = job.company === 0 ? `[TEST] ${labels[job.kind]}` : labels[job.kind];
  const subject = `${title} · ${job.number} · ${job.customer}`;
  const detail = job.kind === 'accepted' ? 'Sie können das Angebot in einen Auftrag umwandeln.' : '';
  if (job.channel === 'push') {
    const result = await sendDirectPushNotificationToUser({ email: job.recipient, title, body: [job.customer, job.number, detail].filter(Boolean).join(' · '),
      data: { path }, tag: `offer-reply-${job.replyId}` });
    if (result.delivered > 0) return finish(job, true);
    throw Error(result.reason || 'Kein Push zugestellt');
  }
  if (!client) throw Error('MailService deaktiviert');
  const base = config.optionOfferMail.appUrl || 'https://bmsapp.mlholding.org/bms-app';
  const url = new URL(path, base.replace(/\/?$/, '/')).href;
  const response = job.serviceId ? await client.getMail(job.serviceId) : await client.submitMail(mailForTransport({
    clientMessageId: `bms-app:offer-reply:${job.replyId}`, to: [{ address: job.recipient }], subject,
    isBodyHtml: false, body: [subject, detail, url].filter(Boolean).join('\n\n'),
  }));
  const id = job.serviceId || response?.id || response?.Id;
  if (!id) throw Error('Versand-ID fehlt');
  const status = classifyServiceStatus(response);
  if (status === 'sent') return finish(job, true, null, String(id));
  if (['unknown','failed'].includes(status)) return finish(job, true, 'MailService meldet ' + status, String(id));
  return finish(job, false, null, String(id));
}

function startOfferReplyNotifications() {
  let busy = false;
  const client = config.mailService.enabled && config.mailService.baseAddress && config.mailService.apiKey
    ? new MailServiceClient(config.mailService) : null;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (let i=0; i<20; i++) {
        const job = await claim();
        if (!job) break;
        try { await deliver(job, client); }
        catch (error) {
          const reason = String(error.message).slice(0,500);
          await finish(job, false, reason, null, Math.min(360, 2 ** Math.min(job.attempts, 9)));
          logger.warn('Angebotsantwort ' + job.replyId + ' (' + job.channel + '): ' + reason);
        }
      }
    } catch (error) { logger.error('Angebotsantwort-Benachrichtigung fehlgeschlagen', error); }
    finally { busy = false; }
  };
  setInterval(() => void tick(), 30000).unref();
  void tick();
}

module.exports = { startOfferReplyNotifications, deliver };
