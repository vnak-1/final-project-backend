// Checks the email settings in .env by sending one test email (through Brevo when BREVO_API_KEY is
// set, otherwise by logging in to the SMTP server first).
// Run: npm run email:test -- someone@aupp.edu.kh   (without an address it sends to the sender itself)
import { config } from "../src/config.js";
import { emailProvider, isEmailConfigured, parseSender, sendEmail, transporter } from "../src/utils/email.js";

if (!isEmailConfigured) {
  console.error("Email is not configured: set BREVO_API_KEY and EMAIL_FROM, or SMTP_HOST, SMTP_USER and SMTP_PASS, in backend/.env.");
  process.exit(1);
}

const to = process.argv[2] ?? (emailProvider === "brevo" ? parseSender(config.smtp.from).email : config.smtp.user);
try {
  if (transporter) {
    await transporter.verify(); // connects and logs in, without sending anything
    console.log(`Logged in to ${config.smtp.host}:${config.smtp.port} as ${config.smtp.user}.`);
  } else {
    console.log(`Sending through Brevo's web API, from ${parseSender(config.smtp.from).email}.`);
  }
  const info = await sendEmail({
    to,
    subject: "UniSwap test email",
    text: "If you can read this, the UniSwap API can send email.",
  });
  console.log(`Sent to ${to} (message id ${info.messageId}). Check the inbox and the Junk folder.`);
} catch (error) {
  // `response` is the mail server's own explanation, e.g. why a login was refused.
  console.error(`Failed: ${error.response ?? error.message}`);
  process.exitCode = 1;
}
