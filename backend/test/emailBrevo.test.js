import assert from "node:assert/strict";
import { test } from "node:test";

// With BREVO_API_KEY set, email goes to Brevo's web API (the hosted API cannot use SMTP).
// fetch is replaced below, so nothing is ever sent. config.js requires the first two.
process.env.DATABASE_URL ??= "postgres://unused";
process.env.JWT_SECRET = "unit-test-secret";
process.env.BREVO_API_KEY = "xkeysib-unit-test";
process.env.EMAIL_FROM = "UniSwap <sender@example.invalid>";
for (const name of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"]) delete process.env[name];

let calls = [];
let answer = { status: 201, body: { messageId: "<unit-test@smtp-relay.brevo.invalid>" } };
globalThis.fetch = async (url, init) => {
  calls.push({ url, init });
  return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
};

const email = await import("../src/utils/email.js");

test("with BREVO_API_KEY, email is sent through Brevo's web API and SMTP is not used", async () => {
  calls = [];
  assert.equal(email.emailProvider, "brevo");
  assert.equal(email.isEmailConfigured, true);
  assert.equal(email.transporter, null);

  const result = await email.sendVerificationEmail({ to: "dara@aupp.edu.kh", name: "Dara", code: "042917" });
  assert.equal(result.messageId, "<unit-test@smtp-relay.brevo.invalid>");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["api-key"], "xkeysib-unit-test");

  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.sender, { name: "UniSwap", email: "sender@example.invalid" });
  assert.deepEqual(body.to, [{ email: "dara@aupp.edu.kh" }]);
  assert.equal(body.subject, "042917 is your UniSwap code");
  assert.match(body.textContent, /Your UniSwap verification code is: 042917/);
  assert.match(body.htmlContent, />042917</);
});

test("a text-only email still gets an HTML body, with the text escaped", async () => {
  calls = [];
  await email.sendEmail({ to: "dara@aupp.edu.kh", subject: "Test", text: "Line 1 <b>\nLine 2" });
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.htmlContent, "<p>Line 1 &#60;b&#62;<br>Line 2</p>");
});

test("when Brevo refuses, the error says why", async () => {
  answer = { status: 400, body: { code: "invalid_parameter", message: "Sender is not valid" } };
  try {
    await assert.rejects(
      email.sendEmail({ to: "dara@aupp.edu.kh", subject: "Test", text: "Hi" }),
      (error) => /Brevo refused the email \(400\): Sender is not valid/.test(error.response),
    );
  } finally {
    answer = { status: 201, body: { messageId: "<unit-test@smtp-relay.brevo.invalid>" } };
  }
});

test("EMAIL_FROM is read with or without a name", () => {
  assert.deepEqual(email.parseSender("UniSwap <team@gmail.com>"), { name: "UniSwap", email: "team@gmail.com" });
  assert.deepEqual(email.parseSender('"Uni Swap" <team@gmail.com>'), { name: "Uni Swap", email: "team@gmail.com" });
  assert.deepEqual(email.parseSender("team@gmail.com"), { name: "UniSwap", email: "team@gmail.com" });
  // What the default turns into when SMTP_USER is missing: refused, so the API stops with a clear message.
  assert.equal(email.parseSender("UniSwap <undefined>"), null);
  assert.equal(email.parseSender(""), null);
});

test("Brevo's MCP key (base64 of {\"api_key\": ...}) is unwrapped to the API key inside it", () => {
  const apiKey = "xkeysib-0123456789abcdef";
  const mcpKey = Buffer.from(JSON.stringify({ api_key: apiKey })).toString("base64");
  assert.equal(email.unwrapBrevoKey(mcpKey), apiKey);
  assert.equal(email.unwrapBrevoKey(apiKey), apiKey);
  assert.equal(email.unwrapBrevoKey("not-a-brevo-key"), "not-a-brevo-key");
  assert.equal(email.unwrapBrevoKey(undefined), undefined);
});
