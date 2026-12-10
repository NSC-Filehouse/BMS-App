const config = require('./config');
const nsc = Object.freeze({ userId: 'n.schroeder', personNumber: 227, shortCode: 'NSC', email: 'n.schroeder@filehouse.net' });
const origin = `http://${config.host}:${config.port}`;
function verifyRecipient(identity) {
  if (!identity?.active || identity.userId !== nsc.userId || identity.shortCode !== nsc.shortCode
    || Number(identity.personNumber) !== nsc.personNumber || identity.email?.toLowerCase() !== nsc.email) {
    throw Error('NSC-Testpostfach konnte nicht eindeutig bestätigt werden.');
  }
}
function mailForTransport(mail) {
  if (!config.localTest) return mail;
  // Build an envelope from allowed fields; omit CC, BCC and delegated senders.
  return {
    clientMessageId: 'local-test:' + mail.clientMessageId,
    to: [{ address: nsc.email }], fromAddress: nsc.email, subject: '[Lokaler Test] ' + mail.subject,
    isBodyHtml: mail.isBodyHtml, body: mail.body, attachments: mail.attachments,
  };
}
module.exports = { nsc, origin, verifyRecipient, mailForTransport };
