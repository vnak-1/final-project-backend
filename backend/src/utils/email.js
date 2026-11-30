import nodemailer from "nodemailer";
import { config } from "../config.js";
import { CODE_MINUTES } from "./verificationCode.js";

// Sends email in one of two ways:
// - Brevo's web API (HTTPS), when BREVO_API_KEY is set. The hosted API needs this: Render's free plan
//   blocks the email ports 25, 465 and 587 (since September 2025), so SMTP cannot work there.
// - SMTP (Gmail, or school Outlook), when SMTP_HOST, SMTP_USER and SMTP_PASS are set. The laptop uses this.
const { host, port, user, pass, from } = config.smtp;

/**
 * Brevo's "API Keys & MCP" page can give an MCP key: base64 of {"api_key":"xkeysib-..."}. It holds a
 * normal API key, so both forms are accepted. Anything else is returned unchanged.
 */
export function unwrapBrevoKey(value) {
  if (!value || value.startsWith("xkeysib-")) return value;
  try {
    const inner = JSON.parse(Buffer.from(value, "base64").toString("utf8"))?.api_key;
    if (typeof inner === "string" && inner.startsWith("xkeysib-")) return inner;
  } catch {
    // not a wrapped key
  }
  return value;
}
const brevoApiKey = unwrapBrevoKey(config.brevo.apiKey);
// The SMTP key (xsmtpsib-...) sits on the same Brevo page, but the web API refuses it ("Key not found").
if (brevoApiKey?.startsWith("xsmtpsib-")) {
  throw new Error("BREVO_API_KEY is Brevo's SMTP key (xsmtpsib-...). Use an API key (xkeysib-...) "
    + "from Brevo -> Settings -> SMTP & API -> API Keys.");
}

/** "brevo", "smtp", or null while email is switched off. Brevo wins when both are set. */
export const emailProvider = brevoApiKey ? "brevo" : host && user && pass ? "smtp" : null;
export const isEmailConfigured = emailProvider !== null;

/** Reads EMAIL_FROM ("UniSwap <a@b.com>" or just "a@b.com") into the { name, email } Brevo wants, or null. */
export function parseSender(value) {
  const match = /^(?:"?([^"<>]*?)"?\s*<([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>|([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+))$/
    .exec(String(value ?? "").trim());
  if (!match) return null;
  return { name: match[1]?.trim() || "UniSwap", email: match[2] ?? match[3] };
}

// Brevo only sends from an address that was confirmed on its Senders page. Without SMTP_USER the
// default EMAIL_FROM is "UniSwap <undefined>", so say what is missing now, not on the first sign-up.
const brevoSender = emailProvider === "brevo" ? parseSender(from) : null;
if (emailProvider === "brevo" && !brevoSender) {
  throw new Error("BREVO_API_KEY is set, so EMAIL_FROM must name the sender confirmed in Brevo, "
    + "e.g. EMAIL_FROM=UniSwap <you@gmail.com>.");
}

// Port 465 uses TLS from the first byte. Other ports (587) start plain and upgrade with STARTTLS;
// requireTLS refuses to send the password at all if that upgrade fails.
export const transporter = emailProvider === "smtp"
  ? nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user, pass },
  })
  : null;

export async function sendEmail({ to, subject, text, html }) {
  if (emailProvider === "brevo") return sendWithBrevo({ to, subject, text, html });
  if (!transporter) {
    throw new Error("Email is not configured. Set BREVO_API_KEY, or SMTP_HOST, SMTP_USER and SMTP_PASS, in .env.");
  }
  return transporter.sendMail({ from, to, subject, text, html });
}

const BREVO_SEND_URL = "https://api.brevo.com/v3/smtp/email";

// Brevo's transactional email API: one HTTPS request per email, plain fetch, no extra package.
async function sendWithBrevo({ to, subject, text, html }) {
  const response = await fetch(BREVO_SEND_URL, {
    method: "POST",
    headers: { "api-key": brevoApiKey, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: brevoSender,
      to: [{ email: to }],
      subject,
      textContent: text,
      // Brevo wants an HTML body, so a text-only email gets its text as HTML.
      htmlContent: html ?? `<p>${escapeHtml(text ?? "").replace(/\n/g, "<br>")}</p>`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Brevo says why in `message`, e.g. a wrong key or a sender that was never confirmed.
    // `response` is where the callers look for the mail server's own explanation (as with SMTP).
    const error = new Error(`Brevo refused the email (${response.status}): ${body.message ?? response.statusText}`);
    error.response = error.message;
    throw error;
  }
  return { messageId: body.messageId };
}

// Names are typed by users, so they are escaped before going into HTML.
export function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

// The sign-up email has no link and no web address anywhere, not even as plain text: a link to a
// free tunnel domain sent it to school Outlook's Junk folder, and Outlook turns plain-text addresses
// into links too. The code is typed on the page that asked for it.
export function sendVerificationEmail({ to, name, code }) {
  const intro = "Your UniSwap verification code is:";
  const outro = `Type it on the UniSwap page that asked for it. It works for ${CODE_MINUTES} minutes.`;
  const ignore = "If you did not sign up for UniSwap, you can ignore this email.";
  return sendEmail({
    to,
    subject: `${code} is your UniSwap code`,
    // Plain-text version for mail apps that do not show HTML.
    text: `Hi ${name},\n\n${intro} ${code}\n\n${outro}\n\n${ignore}`,
    html: `<p>Hi ${escapeHtml(name)},</p>
<p>${intro}</p>
<p style="font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 32px; font-weight: bold; letter-spacing: 6px; margin: 16px 0;">${code}</p>
<p>${outro}</p>
<p>${ignore}</p>`,
  });
}

export function sendPasswordResetEmail({ to, name, link }) {
  return sendEmail({
    to,
    subject: "Reset your UniSwap password",
    text: `Hi ${name},\n\nSomeone asked to reset the password of your UniSwap account. `
      + `Choose a new one (the link works for 1 hour):\n${link}\n\n`
      + "If you did not ask for this, ignore this email: your password stays the same.",
    html: `<p>Hi ${escapeHtml(name)},</p>
<p>Someone asked to reset the password of your UniSwap account. Choose a new one (the link works for 1 hour):</p>
<p><a href="${link}">Choose a new password</a></p>
<p>If you did not ask for this, ignore this email: your password stays the same.</p>`,
  });
}
