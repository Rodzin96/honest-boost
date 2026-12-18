'use strict';
/* Envio de e-mail transacional.
 *
 * Caminho principal em producao: API HTTPS do Brevo (BREVO_API_KEY).
 * Motivo: o Render free bloqueia SMTP de saida (portas 25/465/587); sem
 * timeout, o nodemailer pendurava a request de cadastro. HTTPS (443)
 * nao e bloqueado.
 *
 * Fallback: SMTP via nodemailer (dev local), sempre com timeouts curtos
 * para nunca travar uma request.
 *
 * sendEmail nunca lanca por falha de envio: retorna true/false.
 */
const nodemailer = require('nodemailer');

const BREVO_TIMEOUT_MS = 8000;

function senderEmail() {
  const raw = (process.env.SMTP_FROM || process.env.SMTP_USER || '').trim();
  const match = raw.match(/<([^>]+)>/); // aceita "Nome <email@dominio>"
  return match ? match[1].trim() : raw;
}

function emailConfigured() {
  if ((process.env.BREVO_API_KEY || '').trim() && senderEmail()) return true;
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

async function sendViaBrevoApi({ to, subject, text }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BREVO_TIMEOUT_MS);
  try {
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY.trim(),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: 'Honest Boost', email: senderEmail() },
        to: [{ email: to }],
        subject,
        textContent: text,
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      throw new Error(`brevo_api_${resp.status}: ${detail.slice(0, 200)}`);
    }
    return true;
  } finally {
    clearTimeout(timer);
  }
}

function smtpTransport() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
  });
}

async function sendEmail({ to, subject, text }) {
  try {
    if ((process.env.BREVO_API_KEY || '').trim() && senderEmail()) {
      return await sendViaBrevoApi({ to, subject, text });
    }
    const transport = smtpTransport();
    if (!transport) return false;
    await transport.sendMail({ from: senderEmail(), to, subject, text });
    return true;
  } catch (err) {
    console.error('Falha ao enviar e-mail', { to, subject, erro: err && err.message ? err.message : String(err) });
    return false;
  }
}

module.exports = { sendEmail, emailConfigured, senderEmail };
