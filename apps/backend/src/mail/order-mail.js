const config = require('../config');
const { mailForTransport, nsc } = require('../local-test-policy');
const EWS = require('ews-javascript-api');
const { XhrApi } = require('@ewsjs/xhr');
const {
  MailServiceClient,
  MailServiceClientError,
} = require('@filehouse/mailservice-client');
const logger = require('../logger');
const { isFcaIncoterm } = require('../incoterm');

const ORDER_MAIL_SUBJECT = 'BMS-App es liegt ein neuer Auftrag vor';
const TEST_MANDANT_ID = 0;
const TEST_MANDANT_ORDER_MAIL_RECIPIENT = 'm.frank@filehouse.net';
const UNFINALIZED_ORDER_REMINDER_SUBJECT = 'BMS-App: offene Aufträge noch nicht an BMS übertragen';

function asText(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function normalizeMailAttachments(attachments, attachment) {
  const candidates = Array.isArray(attachments)
    ? attachments
    : (attachment ? [attachment] : []);
  return candidates.filter((item) => item?.buffer && item?.fileName);
}

function stripOuterQuotes(value) {
  const text = asText(value);
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    return text.slice(1, -1).trim();
  }
  return text;
}

function parseMandantAddressMap(value) {
  const map = new Map();
  stripOuterQuotes(value)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .forEach((entry) => {
      const [addressRaw, mandantIdRaw] = entry.split('|');
      const address = asText(addressRaw).toLowerCase();
      const mandantId = Number(mandantIdRaw);
      if (address && Number.isInteger(mandantId) && !map.has(mandantId)) {
        map.set(mandantId, address);
      }
    });
  return map;
}

function isEmailAddress(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(asText(value));
}

function resolveMandantMailDistributor(companyId, orderMailConfig) {
  const mandantId = Number(companyId);
  const address = parseMandantAddressMap(orderMailConfig?.distributorAddressMap).get(mandantId);
  if (address && isEmailAddress(address)) {
    return {
      ok: true,
      address,
      source: 'mandant_distributor',
    };
  }

  return { ok: false, reason: 'missing_distributor' };
}

function resolveOrderMailRecipient(companyId, orderMailConfig) {
  if (config.localTest) return { ok: true, address: nsc.email, source: 'local_test' };
  const mandantId = Number(companyId);
  if (mandantId === TEST_MANDANT_ID) {
    return {
      ok: true,
      address: TEST_MANDANT_ORDER_MAIL_RECIPIENT,
      source: 'test_mandant_override',
    };
  }

  const testRecipient = asText(orderMailConfig?.testRecipient).toLowerCase();
  if (testRecipient) {
    if (!isEmailAddress(testRecipient)) {
      return { ok: false, reason: 'invalid_test_recipient' };
    }
    return { ok: true, address: testRecipient, source: 'test_override' };
  }

  const customerService = parseMandantAddressMap(orderMailConfig?.customerServiceAddressMap).get(mandantId);
  if (customerService && isEmailAddress(customerService)) {
    return { ok: true, address: customerService, source: 'customer_service' };
  }

  const accounting = parseMandantAddressMap(orderMailConfig?.accountingMailboxMap).get(mandantId);
  if (accounting && isEmailAddress(accounting)) {
    return { ok: true, address: accounting, source: 'accounting' };
  }

  return { ok: false, reason: 'missing_recipient' };
}

function formatDate(value, withTime = false) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return asText(value) || '-';
  return new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(date);
}

function formatNumber(value, digits = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '-';
  return number.toLocaleString('de-DE', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function yesNo(value) {
  if (value === null || value === undefined || value === '') return '-';
  return value ? 'Ja' : 'Nein';
}

function line(label, value) {
  return `${label}: ${asText(value) || '-'}`;
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatUnfinalizedOrderReminderBody({ count } = {}) {
  const numericCount = Number(count);
  const countText = Number.isFinite(numericCount) ? numericCount.toLocaleString('de-DE') : '-';
  const orderText = numericCount === 1 ? `${countText} eigenen Auftrag` : `${countText} eigene Aufträge`;
  const relativePronoun = numericCount === 1 ? 'der' : 'die';
  return [
    `Du hast aktuell ${orderText}, ${relativePronoun} noch nicht final an BMS übertragen wurde${numericCount === 1 ? '' : 'n'}.`,
    '',
    'Bitte öffne in der BMS-App den Bereich „Aufträge“ und prüfe die Entwürfe.',
  ].join('\r\n');
}

function formatOrderMailBody({
  order,
  positions,
  mandantName,
  mandantShortName,
  finalizedBy,
  finalizedAt,
  insolvent = false,
}) {
  const list = Array.isArray(positions) ? positions : [];
  const lines = [
    'In der BMS-App wurde ein neuer Auftrag finalisiert.',
    '',
    'ALLGEMEIN',
    line('Mandant', [mandantName, mandantShortName ? `(${mandantShortName})` : ''].filter(Boolean).join(' ')),
    line('BMS-App Auftrags-ID', order?.id),
    line('Erstellt von', [order?.createdBy, order?.createdByEmail].filter(Boolean).join(' / ')),
    line('Erstellt am', formatDate(order?.createdAt, true)),
    line('An BMS gesendet von', finalizedBy),
    line('An BMS gesendet am', formatDate(finalizedAt, true)),
    '',
    'KUNDE',
    line('Kundennummer', order?.clientReferenceId),
    line('Kundenname', order?.clientName),
    line('Kundenanschrift', order?.clientAddress),
    line('Ansprechpartner', order?.clientRepresentative),
    '',
    'AUFTRAG',
    line('Kunden-Auftragsnummer', order?.customerOrderNumber),
    line('Bemerkung', order?.comment),
    line('Incoterm', order?.deliveryType),
    line('Verpackungsart', order?.packagingType),
    line(isFcaIncoterm(order?.deliveryType) ? 'Ladeort' : 'Lieferadresse', order?.deliveryAddress),
    ...(!isFcaIncoterm(order?.deliveryType) ? [
      line('Lieferadress-ID', order?.deliveryAddressId),
      line('Abweichende Lieferadresse', yesNo(order?.deliveryAddressChanged)),
    ] : []),
    line('Abweichende Zahlungsbedingung', yesNo(order?.specialPaymentCondition)),
    line('Zahlungsbedingung', order?.specialPaymentText),
    line(
      'Anhang',
      Array.isArray(order?.attachments) && order.attachments.length
        ? order.attachments.map((attachment) => attachment.fileName).filter(Boolean).join(', ')
        : (order?.hasAttachment ? (order?.attachmentFileName || 'vorhanden') : 'Kein Anhang'),
    ),
    '',
    `POSITIONEN (${list.length})`,
  ];

  list.forEach((position, index) => {
    lines.push(
      '',
      `Position ${position?.lineNo || index + 1}`,
      line('Artikel', position?.article),
      ...(position?.articleText != null ? [line('Artikeltext', position.articleText)] : []),
      line('Artikelindex', position?.articleIndex),
      line('BE-Nummer', position?.beNumber),
      line('Lager', position?.warehouse),
      line('Menge', `${formatNumber(position?.amountInKg)} kg`),
      line('VK', `${formatNumber(position?.price, 2)} EUR/t`),
      line('EP', `${formatNumber(position?.costPrice, 2)} EUR/t`),
      line('Lieferdatum', formatDate(position?.deliveryDate)),
      line('Valuta Datum', formatDate(position?.valutaDate || position?.deliveryDate)),
      line('Ursprüngliche Verpackungsart', position?.originalPackagingType),
      line('Verpackungsart gewechselt', yesNo(position?.packagingTypeChanged)),
      line('Reservierungsmenge', position?.reservationInKg === null || position?.reservationInKg === undefined
        ? '-'
        : `${formatNumber(position.reservationInKg)} kg`),
      line('Reserviert bis', formatDate(position?.reservationDate)),
      line('MFI', position?.mfi),
      line('Positionsbemerkung', position?.about),
      line('WPZ-ID', position?.wpzId),
      line('WPZ-Original verwenden', yesNo(position?.wpzOriginal)),
      line('WPZ-Bemerkung', position?.wpzComment),
      ...(position?.pendingPurchaseId ? [
        line('Beschaffung', `BE-/VL-Zuordnung offen, verknüpfte App-Bestellung #${position.pendingPurchaseId}`),
      ] : []),
    );
  });

  const warning = insolvent
    ? '<div style="color:#c00000;font-weight:700;font-size:18px;margin:0 0 14px 0;">Kunde insolvent!</div>'
    : '';
  const content = lines
    .map((value) => value ? escapeHtml(value) : '&nbsp;')
    .join('<br>');
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.4;">${warning}${content}</div>`;
}

function validateEwsConfig(orderMailConfig) {
  if (!orderMailConfig?.enabled) {
    return { ok: false, reason: 'disabled' };
  }
  const missing = [];
  if (!asText(orderMailConfig?.ews?.username)) missing.push('EWS_USERNAME');
  if (!asText(orderMailConfig?.ews?.password)) missing.push('EWS_PASSWORD');
  if (!asText(orderMailConfig?.ews?.url)) missing.push('EWS_URL_EXTERN');
  return missing.length ? { ok: false, reason: 'missing_ews_config', missing } : { ok: true };
}

function validateMailServiceConfig(mailServiceConfig) {
  if (!mailServiceConfig?.enabled) {
    return { ok: false, reason: 'disabled' };
  }
  const missing = [];
  if (!asText(mailServiceConfig?.baseAddress)) missing.push('FILEHOUSE_MAIL_SERVICE_BASE_ADDRESS');
  if (!asText(mailServiceConfig?.apiKey)) missing.push('FILEHOUSE_MAIL_SERVICE_API_KEY');
  return missing.length ? { ok: false, reason: 'missing_mail_service_config', missing } : { ok: true };
}

function validateOrderMailConfig(orderMailConfig, mailServiceConfig) {
  if (!orderMailConfig?.enabled) {
    return { ok: false, reason: 'disabled' };
  }

  const mailService = validateMailServiceConfig(mailServiceConfig);
  const ews = validateEwsConfig(orderMailConfig);
  if (mailService.ok || ews.ok) {
    return { ok: true, mailService, ews };
  }

  return {
    ok: false,
    reason: 'missing_mail_config',
    missing: [...(mailService.missing || []), ...(ews.missing || [])],
  };
}

function cleanEwsText(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    // ews-javascript-api writes text values directly and does not XML-escape them.
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizeRecipients(recipient, recipients) {
  const values = Array.isArray(recipients) ? recipients : [recipient];
  const seen = new Set();
  const result = [];
  for (const value of values) {
    const address = asText(value);
    const key = address.toLowerCase();
    if (!address || seen.has(key)) continue;
    seen.add(key);
    result.push(address);
  }
  return result;
}

function excludeRecipients(recipients, excluded) {
  const excludedKeys = new Set((excluded || []).map((address) => asText(address).toLowerCase()).filter(Boolean));
  return normalizeRecipients(null, (recipients || []).filter((address) => !excludedKeys.has(asText(address).toLowerCase())));
}

async function sendOrderMailViaEws({
  orderMailConfig,
  fromAddress,
  fromDisplayName,
  onBehalfOfAddress,
  onBehalfOfDisplayName,
  recipient,
  recipients,
  ccRecipient,
  ccRecipients,
  bccRecipient,
  bccRecipients,
  subject,
  body,
  attachments,
  attachment,
  isBodyHtml = false,
}) {
  if (config.localTest) throw Error('Exchange-Direktversand ist im lokalen Test deaktiviert.');
  const validation = validateEwsConfig(orderMailConfig);
  if (!validation.ok) {
    throw new Error(validation.missing?.length
      ? `EWS-Konfiguration fehlt: ${validation.missing.join(', ')}`
      : 'Auftragsmail-Versand ist deaktiviert.');
  }

  EWS.EwsLogging.DebugLogEnabled = false;
  EWS.ConfigurationApi.ConfigureXHR(new XhrApi({ proxy: false, timeout: 100000 }).useNtlmAuthentication(
    orderMailConfig.ews.username,
    orderMailConfig.ews.password,
  ));

  const service = new EWS.ExchangeService(orderMailConfig.ews.exchangeVersion || 7);
  service.Credentials = new EWS.WebCredentials(orderMailConfig.ews.username, orderMailConfig.ews.password);
  service.Url = new EWS.Uri(orderMailConfig.ews.url);

  const message = new EWS.EmailMessage(service);
  // MailService uses its configured default technical sender when FromAddress
  // is omitted. Keep the same relationship for the EWS fallback by using the
  // authenticated mailbox as Sender when an on-behalf-of address is present.
  const technicalSender = asText(fromAddress)
    || (asText(onBehalfOfAddress) ? asText(orderMailConfig?.ews?.username) : '');
  const visibleSender = asText(onBehalfOfAddress) || technicalSender;
  const visibleSenderName = asText(onBehalfOfDisplayName) || asText(fromDisplayName);
  if (technicalSender) {
    message.Sender = asText(fromDisplayName)
      ? new EWS.EmailAddress(cleanEwsText(fromDisplayName), cleanEwsText(technicalSender))
      : new EWS.EmailAddress(cleanEwsText(technicalSender));
  }
  if (visibleSender) {
    message.From = visibleSenderName
      ? new EWS.EmailAddress(cleanEwsText(visibleSenderName), cleanEwsText(visibleSender))
      : new EWS.EmailAddress(cleanEwsText(visibleSender));
  }
  message.Subject = cleanEwsText(subject);
  message.Body = new EWS.MessageBody(
    isBodyHtml ? EWS.BodyType.HTML : EWS.BodyType.Text,
    isBodyHtml ? String(body || '') : cleanEwsText(body),
  );
  const targetRecipients = normalizeRecipients(recipient, recipients);
  const targetCcRecipients = excludeRecipients(normalizeRecipients(ccRecipient, ccRecipients), targetRecipients);
  const targetBccRecipients = excludeRecipients(
    normalizeRecipients(bccRecipient, bccRecipients),
    [...targetRecipients, ...targetCcRecipients],
  );
  for (const address of targetRecipients) {
    message.ToRecipients.Add(new EWS.EmailAddress(cleanEwsText(address)));
  }
  for (const address of targetCcRecipients) {
    message.CcRecipients.Add(new EWS.EmailAddress(cleanEwsText(address)));
  }
  for (const address of targetBccRecipients) {
    message.BccRecipients.Add(new EWS.EmailAddress(cleanEwsText(address)));
  }

  for (const attachmentItem of normalizeMailAttachments(attachments, attachment)) {
    const fileAttachment = message.Attachments.AddFileAttachment(
      cleanEwsText(attachmentItem.fileName),
      (Buffer.isBuffer(attachmentItem.buffer) ? attachmentItem.buffer : Buffer.from(attachmentItem.buffer)).toString('base64'),
    );
    if (attachmentItem.mimeType) fileAttachment.ContentType = cleanEwsText(attachmentItem.mimeType);
    fileAttachment.IsInline = false;
  }

  await message.SendAndSaveCopy();
}

function shouldUseEwsFallback(error) {
  if (!(error instanceof MailServiceClientError)) return true;
  const statusCode = Number(error.statusCode);
  if (!Number.isInteger(statusCode)) return true;
  return statusCode >= 500 || statusCode === 408 || statusCode === 429;
}

async function sendOrderMail({
  orderMailConfig,
  mailServiceConfig,
  fromAddress,
  fromDisplayName,
  onBehalfOfAddress,
  onBehalfOfDisplayName,
  recipient,
  recipients,
  ccRecipient,
  ccRecipients,
  bccRecipient,
  bccRecipients,
  subject,
  body,
  attachments,
  attachment,
  clientMessageId,
  isBodyHtml = false,
}) {
  if (!orderMailConfig?.enabled) {
    throw new Error('Auftragsmail-Versand ist deaktiviert.');
  }

  const targetRecipients = normalizeRecipients(recipient, recipients);
  if (!targetRecipients.length) {
    throw new Error('Kein E-Mail-Empfänger angegeben.');
  }
  const targetCcRecipients = excludeRecipients(normalizeRecipients(ccRecipient, ccRecipients), targetRecipients);
  const targetBccRecipients = excludeRecipients(
    normalizeRecipients(bccRecipient, bccRecipients),
    [...targetRecipients, ...targetCcRecipients],
  );
  const mailAttachments = normalizeMailAttachments(attachments, attachment);

  const mailServiceValidation = validateMailServiceConfig(mailServiceConfig);
  const ewsValidation = validateEwsConfig(orderMailConfig);
  let mailServiceError = null;

  if (mailServiceValidation.ok) {
    try {
      const client = new MailServiceClient({
        baseAddress: mailServiceConfig.baseAddress,
        apiKey: mailServiceConfig.apiKey,
        apiKeyHeaderName: mailServiceConfig.apiKeyHeaderName,
        timeoutMs: mailServiceConfig.timeoutMs,
      });
      const response = await client.submitMail(mailForTransport({
        clientMessageId,
        subject,
        body,
        isBodyHtml: Boolean(isBodyHtml),
        ...(asText(fromAddress) ? { fromAddress: asText(fromAddress) } : {}),
        ...(asText(fromDisplayName) ? { fromDisplayName: asText(fromDisplayName) } : {}),
        ...(asText(onBehalfOfAddress) ? { onBehalfOfAddress: asText(onBehalfOfAddress) } : {}),
        ...(asText(onBehalfOfDisplayName)
          ? { onBehalfOfDisplayName: asText(onBehalfOfDisplayName) }
          : {}),
        to: targetRecipients.map((address) => ({ address })),
        ...(targetCcRecipients.length
          ? { cc: targetCcRecipients.map((address) => ({ address })) }
          : {}),
        ...(targetBccRecipients.length
          ? { bcc: targetBccRecipients.map((address) => ({ address })) }
          : {}),
        attachments: mailAttachments.map((attachmentItem) => ({
          fileName: attachmentItem.fileName,
          contentType: attachmentItem.mimeType,
          content: attachmentItem.buffer,
        })),
      }));
      return { transport: 'mailservice', accepted: true, response };
    } catch (error) {
      mailServiceError = error;
      if (!orderMailConfig.ewsFallback || !ewsValidation.ok || !shouldUseEwsFallback(error)) {
        throw error;
      }
      logger.warn(`MailService-Aufruf fehlgeschlagen; EWS-Fallback wird verwendet${
        error?.statusCode ? ` (HTTP ${error.statusCode})` : ''
      }.`);
    }
  }

  if (orderMailConfig.ewsFallback && ewsValidation.ok) {
    await sendOrderMailViaEws({
      orderMailConfig,
      fromAddress,
      fromDisplayName,
      onBehalfOfAddress,
      onBehalfOfDisplayName,
      recipients: targetRecipients,
      ccRecipients: targetCcRecipients,
      bccRecipients: targetBccRecipients,
      subject,
      body,
      attachments: mailAttachments,
      isBodyHtml,
    });
    return {
      transport: 'ews',
      accepted: true,
      fallback: Boolean(mailServiceValidation.ok),
      fallbackError: mailServiceError,
    };
  }

  if (mailServiceError) throw mailServiceError;
  throw new Error(mailServiceValidation.missing?.length
    ? `MailService-Konfiguration fehlt: ${mailServiceValidation.missing.join(', ')}`
    : 'Kein E-Mail-Versand ist konfiguriert.');
}

module.exports = {
  ORDER_MAIL_SUBJECT,
  UNFINALIZED_ORDER_REMINDER_SUBJECT,
  formatOrderMailBody,
  formatUnfinalizedOrderReminderBody,
  parseMandantAddressMap,
  resolveMandantMailDistributor,
  resolveOrderMailRecipient,
  sendOrderMail,
  sendOrderMailViaEws,
  normalizeRecipients,
  shouldUseEwsFallback,
  validateMailServiceConfig,
  validateOrderMailConfig,
  validateEwsConfig,
  cleanEwsText,
};
