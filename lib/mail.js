'use strict';
/* Minimale mailverzending zonder dependencies.
 *   MAIL_TRANSPORT=console (standaard)  -> schrijft de mail in de serverlog (ontwikkeling)
 *   MAIL_TRANSPORT=smtp                 -> SMTP_HOST, SMTP_PORT, SMTP_SECURE=tls|starttls|none, SMTP_USER, SMTP_PASS, MAIL_FROM
 * Nooit gebruikers-input in headers zonder opschonen (CRLF-injectie). */
const net = require('node:net');
const tls = require('node:tls');
const os = require('node:os');
const crypto = require('node:crypto');

const clean = (s) => String(s).replace(/[\r\n]+/g, ' ').trim();
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

const wrap76 = (buf) => (buf.toString('base64').match(/.{1,76}/g) || []).join('\r\n');
const deel = (type, buf, extra = []) => [`Content-Type: ${type}`, ...extra, 'Content-Transfer-Encoding: base64', '', wrap76(buf)].join('\r\n');
const multipart = (sub, delen) => {
  const g = 'wg_' + crypto.randomBytes(12).toString('hex');
  return [`Content-Type: multipart/${sub}; boundary="${g}"`, '', ...delen.flatMap((d) => [`--${g}`, d]), `--${g}--`].join('\r\n');
};
const bestandsnaam = (n) => clean(n).replace(/[^\w.\- ]/g, '_').slice(0, 80) || 'bijlage';

// Platte tekst, of tekst + HTML (alternative), eventueel met bijlagen (mixed).
function buildMessage({ from, to, subject, text, html, attachments = [], headers = {} }) {
  const kop = [`From: ${clean(from)}`, `To: ${clean(to)}`, `Subject: =?UTF-8?B?${b64(clean(subject))}?=`,
    `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0'];
  for (const [k, v] of Object.entries(headers)) if (/^[A-Za-z][A-Za-z0-9-]*$/.test(k)) kop.push(`${k}: ${clean(v)}`);
  const tekstDeel = deel('text/plain; charset=utf-8', Buffer.from(text, 'utf8'));
  let inhoud = html ? multipart('alternative', [tekstDeel, deel('text/html; charset=utf-8', Buffer.from(html, 'utf8'))]) : tekstDeel;
  if (attachments.length) {
    inhoud = multipart('mixed', [inhoud, ...attachments.map((a) => {
      const n = bestandsnaam(a.filename);
      return deel(`${a.contentType || 'application/octet-stream'}; name="${n}"`, a.content, [`Content-Disposition: attachment; filename="${n}"`]);
    })]);
  }
  return kop.join('\r\n') + '\r\n' + inhoud;
}

// Leest SMTP-antwoorden (ook meerregelige "250-…" blokken).
function replyReader(sock) {
  let buf = '';
  const waiters = [];
  const flush = () => {
    while (waiters.length) {
      const lines = buf.split('\r\n');
      const end = lines.findIndex((l) => /^\d{3} /.test(l) || /^\d{3}$/.test(l));
      if (end < 0) return;
      const got = lines.slice(0, end + 1);
      buf = lines.slice(end + 1).join('\r\n');
      waiters.shift().resolve({ code: Number(got[end].slice(0, 3)), text: got.join('\n') });
    }
  };
  sock.on('data', (d) => { buf += d.toString('utf8'); flush(); });
  const fail = (e) => { while (waiters.length) waiters.shift().reject(e); };
  sock.on('error', fail);
  sock.on('close', () => fail(new Error('SMTP-verbinding gesloten')));
  return () => new Promise((resolve, reject) => { waiters.push({ resolve, reject }); flush(); });
}

async function smtpSend(cfg, mail) {
  const port = Number(cfg.port) || (cfg.secure === 'tls' ? 465 : 587);
  let sock = await new Promise((resolve, reject) => {
    const s = cfg.secure === 'tls'
      ? tls.connect({ host: cfg.host, port, servername: cfg.host }, () => resolve(s))
      : net.connect({ host: cfg.host, port }, () => resolve(s));
    s.setTimeout(20_000, () => s.destroy(new Error('SMTP time-out')));
    s.once('error', reject);
  });
  let read = replyReader(sock);
  const expect = async (code) => {
    const r = await read();
    if (r.code !== code) throw new Error(`SMTP verwachtte ${code}, kreeg: ${r.text.slice(0, 120)}`);
    return r;
  };
  const cmd = (line) => sock.write(line + '\r\n');
  try {
    await expect(220);
    cmd(`EHLO ${os.hostname() || 'localhost'}`); const ehlo = await expect(250);
    if (cfg.secure === 'starttls') {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error('Server ondersteunt geen STARTTLS');
      cmd('STARTTLS'); await expect(220);
      sock.removeAllListeners('data');
      sock = tls.connect({ socket: sock, servername: cfg.host });
      await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); });
      read = replyReader(sock);
      cmd(`EHLO ${os.hostname() || 'localhost'}`); await expect(250);
    }
    if (cfg.user) { cmd('AUTH PLAIN ' + b64(`\0${cfg.user}\0${cfg.pass}`)); await expect(235); }
    const adres = (a) => (clean(a).match(/<([^>]+)>/)?.[1] || clean(a));
    cmd(`MAIL FROM:<${adres(cfg.from)}>`); await expect(250);
    cmd(`RCPT TO:<${adres(mail.to)}>`); await expect(250);
    cmd('DATA'); await expect(354);
    const msg = buildMessage({ ...mail, from: cfg.from }).replace(/^\./gm, '..'); // dot-stuffing
    sock.write(msg + '\r\n.\r\n'); await expect(250);
    cmd('QUIT');
  } finally { sock.destroy(); }
}

function createMailer(env = process.env) {
  if (env.MAIL_TRANSPORT === 'smtp') {
    const cfg = { host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE || 'starttls', user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.MAIL_FROM };
    if (!cfg.host || !cfg.from) throw new Error('MAIL_TRANSPORT=smtp vereist SMTP_HOST en MAIL_FROM');
    return { live: true, send: (mail) => smtpSend(cfg, mail) };
  }
  return { live: false, send: async (mail) => { console.log(`[mail:console] aan ${mail.to} – ${mail.subject}${mail.attachments?.length ? ` (+${mail.attachments.length} bijlage)` : ''}\n${mail.text}\n`); } };
}

module.exports = { createMailer, smtpSend, buildMessage };
