"use strict";
/**
 * Email OTP verification tests (node server/otp.test.js).
 * Uses a local stub for the Brevo HTTPS API — no real email is sent and
 * no real API key is needed. DATABASE_URL is left unset, so OTPs use
 * the in-memory store (same code path as demo mode).
 */
const http = require("http");
const assert = require("assert");

let capturedOtp = null;
const brevoStub = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    assert.strictEqual(req.headers["api-key"], "test-key-not-real");
    const parsed = JSON.parse(body);
    const m = /OTP is: (\d{6})/.exec(parsed.textContent);
    capturedOtp = m && m[1];
    res.writeHead(201, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ messageId: "stub" }));
  });
});

async function main() {
  await new Promise((r) => brevoStub.listen(0, r));
  const stubPort = brevoStub.address().port;

  // Phase 1: NOT configured -> honest 503, booking labelled unverified.
  delete process.env.BREVO_API_KEY;
  delete process.env.EMAIL_FROM;
  delete process.env.DATABASE_URL;
  let app = require("./app");
  let server = app.listen(0);
  await new Promise((r) => server.on("listening", r));
  let base = `http://127.0.0.1:${server.address().port}`;
  const booking = {
    city: "Bijnor", hospital: "Test Hospital", department: "General",
    name: "Test User", email: "otp-test@example.com",
    problem: "[TEST]", date: new Date(Date.now() + 86400000).toISOString(),
  };
  let res = await fetch(`${base}/api/appointments/send-otp`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: booking.email }),
  });
  assert.strictEqual(res.status, 503, "send-otp without key must be 503");
  let data = await res.json();
  assert.strictEqual(data.emailVerificationConfigured, false);
  assert.ok(!/\b\d{6}\b/.test(JSON.stringify(data)), "no fake OTP in response");

  res = await fetch(`${base}/api/health`);
  data = await res.json();
  assert.strictEqual(data.emailVerificationConfigured, false);

  res = await fetch(`${base}/api/appointments`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(booking),
  });
  assert.strictEqual(res.status, 201);
  data = await res.json();
  assert.strictEqual(data.emailVerified, false);
  assert.ok(data.warning.includes("not configured"));
  server.close();
  delete require.cache[require.resolve("./app")];

  // Phase 2: configured (stub Brevo) -> OTP gate enforced.
  process.env.BREVO_API_KEY = "test-key-not-real";
  process.env.EMAIL_FROM = "sender@example.com";
  process.env.BREVO_API_URL = `http://127.0.0.1:${stubPort}/v3/smtp/email`;
  app = require("./app");
  server = app.listen(0);
  await new Promise((r) => server.on("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;

  // Booking without OTP is rejected.
  res = await fetch(`${base}/api/appointments`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...booking, hospital: "OTP Hospital" }),
  });
  assert.strictEqual(res.status, 400, "booking without OTP must be rejected");

  // Send OTP (captured from the stub email body).
  res = await fetch(`${base}/api/appointments/send-otp`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: booking.email }),
  });
  assert.strictEqual(res.status, 200);
  assert.ok(/^\d{6}$/.test(capturedOtp), "stub email must carry a 6-digit OTP");

  // Wrong OTP rejected.
  const wrong = capturedOtp === "000000" ? "111111" : "000000";
  res = await fetch(`${base}/api/appointments`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...booking, hospital: "OTP Hospital", otp: wrong }),
  });
  assert.strictEqual(res.status, 400, "wrong OTP must be rejected");

  // Correct OTP confirms, emailVerified true.
  res = await fetch(`${base}/api/appointments`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...booking, hospital: "OTP Hospital", otp: capturedOtp }),
  });
  assert.strictEqual(res.status, 201);
  data = await res.json();
  assert.strictEqual(data.emailVerified, true);

  // OTP is single-use: replaying it fails.
  res = await fetch(`${base}/api/appointments`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...booking, hospital: "Other Hospital", otp: capturedOtp,
    }),
  });
  assert.strictEqual(res.status, 400, "consumed OTP must not work again");

  server.close();
  brevoStub.close();
  console.log("OTP tests: all passed ✅");
}

main().catch((err) => {
  console.error("OTP tests FAILED:", err.message);
  process.exit(1);
});
