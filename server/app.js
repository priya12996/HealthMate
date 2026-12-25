"use strict";
/**
 * HealthMate — the ONE backend.
 *
 * Consolidates the three former backends into a single Express app:
 *   1. server/server.js  (Express + Mongoose: appointments, hospitals,
 *      chat, medicine-info)                        -> kept, cleaned up
 *   2. server/app.py     (Flask ML: POST /predict) -> replaced by a neural
 *      network in JS (see symptomModel.js: MLP 28->64->32->20 trained on the
 *      public Disease Symptom Prediction dataset; server/ml/ has training)
 *   3. functions/ + myfunction/ (dead Firebase experiments) -> retired,
 *      replaced with pointer stubs
 *
 * Runs in two places from the same code:
 *   - Vercel serverless:  api/index.js re-exports this app
 *   - Local / Render:     server/server.js calls app.listen()
 *
 * Demo mode: when MONGODB_URI is not set (or Mongo is unreachable),
 * appointments are stored in memory with clearly-labelled demo seed data,
 * so the whole app works with zero provisioning. Data resets on restart /
 * serverless cold start. Set MONGODB_URI (e.g. MongoDB Atlas) for real
 * persistence — no code change needed.
 *
 * ⚠️ Educational demo only. Nothing here is medical advice or diagnosis.
 */
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const { SYMPTOMS, ACCEPTED_KEYS, predictSymptoms, MODEL_INFO } = require("./symptomModel");

const DISCLAIMER =
  "Educational demo only — not medical advice or diagnosis. Please consult a qualified doctor.";

const app = express();

// ---------------------------------------------------------------- CORS
// Same-origin calls (the production default: frontend + /api/* on one
// Vercel origin) need no CORS at all. Cross-origin access is limited to
// local dev, this project's own Vercel domains, and CORS_ORIGINS env.
const extraOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((s) => s.trim().replace(/\/+$/, ""))
  .filter(Boolean);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true); // curl / same-origin
      const allowed =
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ||
        /^https:\/\/health-mate[a-z0-9-]*\.vercel\.app$/.test(origin) ||
        extraOrigins.includes(origin);
      return callback(null, allowed); // disallowed origins simply get no CORS headers
    },
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type"],
  })
);
app.use(express.json({ limit: "256kb" }));
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
  next();
});

// ------------------------------------------------------------ rate limit
// Simple in-memory limiter for POST endpoints. On Vercel this is per
// serverless instance (best-effort abuse protection, not a hard quota);
// it resets on cold start, which is fine for a demo API.
const rateBuckets = new Map(); // key -> { count, resetAt }
function rateLimit(limitPerMinute) {
  return (req, res, next) => {
    const now = Date.now();
    const key = `${req.ip || req.socket?.remoteAddress || "unknown"}:${req.path}`;
    let bucket = rateBuckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + 60000 };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets) if (now >= v.resetAt) rateBuckets.delete(k);
    }
    if (bucket.count > limitPerMinute) {
      res.set("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
      return res.status(429).json({ error: "Too many requests — please wait a minute and try again" });
    }
    return next();
  };
}

// ------------------------------------------------------------- validation
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function cleanString(value, maxLen) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v.length > maxLen) return null;
  return v;
}
function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// ---------------------------------------------------------------- storage
const demoAppointments = [
  {
    id: "demo-1",
    city: "Bijnor (demo)",
    hospital: "Demo General Hospital",
    department: "General Medicine",
    name: "Demo Patient",
    email: "demo@example.com",
    problem: "Demo booking — seed data, not a real appointment",
    date: new Date(Date.now() + 86400000).toISOString(),
    createdAt: new Date().toISOString(),
    demo: true,
  },
];
let demoSeq = 1;

let mongoose = null;
let Appointment = null;
let mongoPromise = null;
let mongoState = process.env.MONGODB_URI ? "connecting" : "demo";

// Postgres (preferred): set DATABASE_URL (e.g. a free Neon database —
// use a SEPARATE database/schema for HealthMate, never share another
// app's tables). Table + unique index are created on first use, so the
// only provisioning step is pasting the connection string into the
// host's env vars. The unique index enforces the duplicate guard in
// the database itself, not just in app code.
let pgPool = null;
let pgPromise = null;
let pgState = process.env.DATABASE_URL ? "connecting" : "off";
function connectPg() {
  if (!process.env.DATABASE_URL) return Promise.resolve(false);
  if (!pgPromise) {
    pgPromise = (async () => {
      try {
        const { Pool } = require("pg"); // lazy: demo mode needs no pg
        pgPool = new Pool({
          connectionString: process.env.DATABASE_URL,
          ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL)
            ? false
            : { rejectUnauthorized: false },
          max: 3,
          connectionTimeoutMillis: 8000,
        });
        await pgPool.query(`
          CREATE TABLE IF NOT EXISTS healthmate_appointments (
            id BIGSERIAL PRIMARY KEY,
            city TEXT NOT NULL,
            hospital TEXT NOT NULL,
            department TEXT NOT NULL,
            name TEXT NOT NULL,
            email TEXT NOT NULL,
            problem TEXT NOT NULL DEFAULT '',
            date TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          CREATE UNIQUE INDEX IF NOT EXISTS healthmate_appt_unique
            ON healthmate_appointments (lower(email), hospital, department, date);
          CREATE INDEX IF NOT EXISTS healthmate_appt_email
            ON healthmate_appointments (lower(email), date);
          ALTER TABLE healthmate_appointments
            ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT false;
          CREATE TABLE IF NOT EXISTS healthmate_email_otps (
            id BIGSERIAL PRIMARY KEY,
            email TEXT NOT NULL,
            otp_hash TEXT NOT NULL,
            salt TEXT NOT NULL,
            attempts INT NOT NULL DEFAULT 0,
            expires_at TIMESTAMPTZ NOT NULL,
            consumed_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          CREATE INDEX IF NOT EXISTS healthmate_otp_email
            ON healthmate_email_otps (lower(email), created_at DESC);`);
        pgState = "postgres";
        return true;
      } catch (err) {
        console.error("Postgres unavailable, falling back:", err.message);
        pgState = "off";
        pgPromise = null; // allow a later retry
        return false;
      }
    })();
  }
  return pgPromise;
}
const pgRow = (r) => ({
  id: String(r.id), city: r.city, hospital: r.hospital,
  department: r.department, name: r.name, email: r.email,
  problem: r.problem, date: new Date(r.date).toISOString(),
  createdAt: new Date(r.created_at).toISOString(),
  emailVerified: Boolean(r.email_verified),
});

function connectMongo() {
  if (!process.env.MONGODB_URI) return Promise.resolve(false);
  if (!mongoPromise) {
    mongoPromise = (async () => {
      try {
        mongoose = require("mongoose"); // lazy: demo mode needs no mongoose
        await mongoose.connect(process.env.MONGODB_URI, {
          serverSelectionTimeoutMS: 5000,
        });
        const schema = new mongoose.Schema({
          city: String,
          hospital: String,
          department: String,
          name: String,
          email: String,
          problem: String,
          date: Date,
          createdAt: { type: Date, default: Date.now },
        });
        Appointment =
          mongoose.models.Appointment || mongoose.model("Appointment", schema);
        mongoState = "mongodb";
        return true;
      } catch (err) {
        console.error("MongoDB unavailable, falling back to demo mode:", err.message);
        mongoState = "demo";
        mongoPromise = null; // allow a later retry
        return false;
      }
    })();
  }
  return mongoPromise;
}

const isDemo = () => pgState !== "postgres" && mongoState !== "mongodb";
const dbName = () =>
  pgState === "postgres" ? "postgres" :
  mongoState === "mongodb" ? "mongodb" :
  "in-memory-demo (set DATABASE_URL for Neon Postgres or MONGODB_URI for Atlas)";


// ------------------------------------------------------- email OTP verify
// Real email verification for appointment booking, GramVerse-style:
// a 6-digit OTP is emailed via the Brevo HTTPS API and the booking is
// confirmed only after the OTP is verified. OTPs are stored hashed
// (salted SHA-256) with a 10-minute expiry and a 5-attempt cap, in
// Postgres when DATABASE_URL is set, else in memory (single instance).
//
// Configuration (host env vars — never commit real values):
//   BREVO_API_KEY  Brevo API key (Transactional email permission)
//   EMAIL_FROM     verified Brevo sender address
// Without BOTH, verification is honestly reported as not configured:
// send-otp returns 503 and bookings are saved labelled unverified.
// No fake/on-screen OTP is ever shown.
const emailVerificationConfigured = () =>
  Boolean(process.env.BREVO_API_KEY && process.env.EMAIL_FROM);
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS_PER_10MIN = 3;
const memoryOtps = []; // {email, otpHash, salt, attempts, expiresAt, consumedAt, createdAt}

const hashOtp = (otp, salt) =>
  crypto.createHash("sha256").update(`${salt}:${otp}`).digest("hex");

async function storeOtp(email, otp) {
  const salt = crypto.randomBytes(16).toString("hex");
  const otpHash = hashOtp(otp, salt);
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);
  if (await connectPg()) {
    await pgPool.query(
      `INSERT INTO healthmate_email_otps (email, otp_hash, salt, expires_at)
       VALUES ($1,$2,$3,$4)`,
      [email, otpHash, salt, expiresAt]
    );
  } else {
    memoryOtps.push({
      email, otpHash, salt, attempts: 0,
      expiresAt: expiresAt.getTime(), consumedAt: null, createdAt: Date.now(),
    });
    if (memoryOtps.length > 1000) memoryOtps.splice(0, memoryOtps.length - 1000);
  }
}

async function recentOtpSends(email) {
  const since = new Date(Date.now() - OTP_TTL_MS);
  if (await connectPg()) {
    const { rows } = await pgPool.query(
      `SELECT count(*)::int AS n FROM healthmate_email_otps
        WHERE lower(email) = $1 AND created_at > $2`,
      [email, since]
    );
    return rows[0].n;
  }
  return memoryOtps.filter(
    (o) => o.email === email && o.createdAt > since.getTime()
  ).length;
}

// Returns { ok:true } or { ok:false, error } — consumes the OTP on success.
async function verifyOtp(email, otp) {
  if (!/^\d{6}$/.test(String(otp || ""))) {
    return { ok: false, error: "6-digit OTP is required to confirm the booking" };
  }
  if (await connectPg()) {
    const { rows } = await pgPool.query(
      `SELECT * FROM healthmate_email_otps
        WHERE lower(email) = $1 AND consumed_at IS NULL
        ORDER BY created_at DESC LIMIT 1`,
      [email]
    );
    const row = rows[0];
    if (!row || new Date(row.expires_at).getTime() < Date.now()) {
      return { ok: false, error: "OTP expired or not sent — please request a new OTP" };
    }
    if (row.attempts >= OTP_MAX_ATTEMPTS) {
      return { ok: false, error: "Too many wrong OTP attempts — please request a new OTP" };
    }
    const match = crypto.timingSafeEqual(
      Buffer.from(hashOtp(String(otp), row.salt)),
      Buffer.from(row.otp_hash)
    );
    if (!match) {
      await pgPool.query(
        "UPDATE healthmate_email_otps SET attempts = attempts + 1 WHERE id = $1",
        [row.id]
      );
      return { ok: false, error: "Wrong OTP — please check your email and try again" };
    }
    await pgPool.query(
      "UPDATE healthmate_email_otps SET consumed_at = now() WHERE id = $1",
      [row.id]
    );
    return { ok: true };
  }
  const entry = [...memoryOtps].reverse().find(
    (o) => o.email === email && !o.consumedAt
  );
  if (!entry || entry.expiresAt < Date.now()) {
    return { ok: false, error: "OTP expired or not sent — please request a new OTP" };
  }
  if (entry.attempts >= OTP_MAX_ATTEMPTS) {
    return { ok: false, error: "Too many wrong OTP attempts — please request a new OTP" };
  }
  const match = crypto.timingSafeEqual(
    Buffer.from(hashOtp(String(otp), entry.salt)),
    Buffer.from(entry.otpHash)
  );
  if (!match) {
    entry.attempts += 1;
    return { ok: false, error: "Wrong OTP — please check your email and try again" };
  }
  entry.consumedAt = Date.now();
  return { ok: true };
}

async function sendOtpEmail(email, otp) {
  const apiUrl = process.env.BREVO_API_URL || "https://api.brevo.com/v3/smtp/email";
  const response = await fetch(apiUrl, {
    method: "POST",
    headers: {
      "api-key": process.env.BREVO_API_KEY,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      sender: { name: "HealthMate", email: process.env.EMAIL_FROM },
      to: [{ email }],
      subject: "HealthMate - Email Verification OTP",
      textContent:
        `Hello,\n\nYour HealthMate appointment verification OTP is: ${otp}\n` +
        "This OTP is valid for 10 minutes. Please do not share it with anyone.\n\n" +
        "Regards,\nHealthMate Team",
    }),
  });
  if (!response.ok) {
    // Never log the OTP or the API key; status only.
    throw new Error(`Brevo send failed with HTTP ${response.status}`);
  }
}

app.post("/api/appointments/send-otp", rateLimit(10), async (req, res) => {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ error: "JSON body is required" });
  }
  const emailRaw = cleanString(req.body.email, 254);
  const email = emailRaw ? emailRaw.toLowerCase() : null;
  if (!email || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: "Valid email is required" });
  }
  if (!emailVerificationConfigured()) {
    return res.status(503).json({
      error:
        "Email verification is not configured yet (BREVO_API_KEY / EMAIL_FROM missing on the server). " +
        "No OTP was sent.",
      emailVerificationConfigured: false,
    });
  }
  try {
    if ((await recentOtpSends(email)) >= OTP_MAX_SENDS_PER_10MIN) {
      return res.status(429).json({
        error: "Too many OTP requests for this email — please wait 10 minutes",
      });
    }
    const otp = String(crypto.randomInt(100000, 1000000));
    await sendOtpEmail(email, otp); // send first: never store an unsent OTP
    await storeOtp(email, otp);
    return res.json({
      message: "OTP sent to your email. It is valid for 10 minutes.",
      emailVerificationConfigured: true,
      expiresInMinutes: 10,
    });
  } catch (err) {
    console.error("OTP send error:", err.message);
    return res.status(502).json({
      error: "Could not send the OTP email — please try again in a minute",
    });
  }
});

// ---------------------------------------------------------------- health
function healthPayload() {
  return {
    status: "ok",
    service: "healthmate-api",
    demoMode: isDemo(),
    database: dbName(),
    emailVerificationConfigured: emailVerificationConfigured(),
    ml: MODEL_INFO.model,
    endpoints: [
      "GET /api/health",
      "POST /api/predict",
      "GET /api/symptoms",
      "POST /api/appointments/send-otp",
      "POST /api/appointments",
      "GET /api/appointments?email=",
      "DELETE /api/appointments/:id",
      "GET /api/hospitals?lat=&lng=",
      "POST /api/chat",
      "POST /api/medicine-info",
    ],
    timestamp: new Date().toISOString(),
    disclaimer: DISCLAIMER,
  };
}
app.get(["/", "/health", "/api/health"], async (req, res) => {
  // Never let a slow Mongo connect stall the health check / banner.
  await Promise.race([
    Promise.all([connectPg(), connectMongo()]),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);
  res.json(healthPayload());
});

// ---------------------------------------------------------------- appointments
app.post("/api/appointments", rateLimit(20), async (req, res) => {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ error: "JSON body is required" });
  }
  const city = cleanString(req.body.city, 120);
  const hospital = cleanString(req.body.hospital, 200);
  const department = cleanString(req.body.department, 120);
  const name = cleanString(req.body.name, 120);
  const emailRaw = cleanString(req.body.email, 254);
  const email = emailRaw ? emailRaw.toLowerCase() : null;
  const problem =
    req.body.problem === undefined || req.body.problem === ""
      ? ""
      : cleanString(req.body.problem, 1000);
  const date = req.body.date;
  if (!city || !hospital || !department || !name || !email || !date || problem === null) {
    return res.status(400).json({
      error: "city, hospital, department, name, email and date are required (problem max 1000 chars)",
    });
  }
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: "Valid email is required" });
  }
  const when = new Date(date);
  if (Number.isNaN(when.getTime())) {
    return res.status(400).json({ error: "Valid date is required" });
  }
  if (when.getTime() > Date.now() + 366 * 86400000) {
    return res.status(400).json({ error: "Appointment date is too far in the future" });
  }
  // 1-hour grace: the form defaults to "now", so a booking submitted a few
  // minutes after opening the page must not be rejected as "in the past".
  if (when.getTime() < Date.now() - 3600000) {
    return res.status(400).json({
      error: "Appointment date is in the past — please pick a future date and time",
    });
  }
  // Email OTP gate: when Brevo is configured the booking is confirmed
  // only after the OTP emailed to this address is verified. When it is
  // not configured, the booking is saved honestly labelled unverified.
  let emailVerified = false;
  if (emailVerificationConfigured()) {
    const check = await verifyOtp(email, req.body.otp);
    if (!check.ok) {
      return res.status(400).json({
        error: check.error,
        emailVerificationConfigured: true,
        otpRequired: true,
      });
    }
    emailVerified = true;
  }
  const record = {
    city, hospital, department, name, email,
    problem, date: when,
  };
  const verificationNote = emailVerified
    ? undefined
    : "Email verification is not configured on the server yet, so this booking is saved without email verification.";
  if (await connectPg()) {
    try {
      const { rows } = await pgPool.query(
        `INSERT INTO healthmate_appointments
           (city, hospital, department, name, email, problem, date, email_verified)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [city, hospital, department, name, email, problem, when, emailVerified]
      );
      return res.status(201).json({
        message: "Appointment saved successfully!",
        data: pgRow(rows[0]),
        demoMode: false,
        emailVerified,
        ...(verificationNote ? { warning: verificationNote } : {}),
      });
    } catch (err) {
      if (err.code === "23505") { // unique index: duplicate guard in DB
        return res.status(409).json({
          error: "You already have this appointment booked (same hospital, department and time)",
        });
      }
      console.error("Appointment save error:", err.message);
      return res.status(500).json({ error: "Failed to save appointment" });
    }
  }
  if (await connectMongo()) {
    try {
      const duplicate = await Appointment.findOne({
        email, hospital, department, date: when,
      }).lean();
      if (duplicate) {
        return res.status(409).json({
          error: "You already have this appointment booked (same hospital, department and time)",
        });
      }
      const saved = await new Appointment(record).save();
      return res.status(201).json({
        message: "Appointment saved successfully!",
        data: saved,
        demoMode: false,
        emailVerified,
        ...(verificationNote ? { warning: verificationNote } : {}),
      });
    } catch (err) {
      console.error("Appointment save error:", err.message);
      return res.status(500).json({ error: "Failed to save appointment" });
    }
  }
  const isDuplicate = demoAppointments.some(
    (a) => a.email.toLowerCase() === email && a.hospital === hospital &&
      a.department === department &&
      new Date(a.date).getTime() === when.getTime()
  );
  if (isDuplicate) {
    return res.status(409).json({
      error: "You already have this appointment booked (same hospital, department and time)",
    });
  }
  demoSeq += 1;
  const demoRecord = {
    ...record,
    id: `demo-${demoSeq}`,
    date: when.toISOString(),
    createdAt: new Date().toISOString(),
    demo: true,
    emailVerified,
  };
  demoAppointments.push(demoRecord);
  return res.status(201).json({
    message: "Appointment saved (demo mode — in memory only, resets on restart)",
    data: demoRecord,
    demoMode: true,
    emailVerified,
    ...(verificationNote ? { warning: verificationNote } : {}),
  });
});

// "My bookings": email filter is required so the full list is never dumped.
app.get("/api/appointments", async (req, res) => {
  const email = String(req.query.email || "").trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: "Valid query ?email= is required" });
  }
  if (await connectPg()) {
    try {
      const { rows } = await pgPool.query(
        `SELECT * FROM healthmate_appointments
          WHERE lower(email) = $1 ORDER BY date ASC LIMIT 200`,
        [email]
      );
      return res.json({ appointments: rows.map(pgRow), demoMode: false });
    } catch (err) {
      console.error("Appointment list error:", err.message);
      return res.status(500).json({ error: "Failed to load appointments" });
    }
  }
  if (await connectMongo()) {
    try {
      const rows = await Appointment.find({ email: new RegExp(`^${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") })
        .sort({ date: 1 })
        .lean();
      return res.json({ appointments: rows, demoMode: false });
    } catch (err) {
      console.error("Appointment list error:", err.message);
      return res.status(500).json({ error: "Failed to load appointments" });
    }
  }
  return res.json({
    appointments: demoAppointments.filter(
      (a) => a.email.toLowerCase() === email
    ),
    demoMode: true,
  });
});

app.delete("/api/appointments/:id", async (req, res) => {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(req.params.id)) {
    return res.status(400).json({ error: "Invalid appointment id" });
  }
  // Ownership check: cancelling a real booking requires the booking
  // email (?email=), so knowing/guessing an id is not enough.
  const ownerEmail = String(req.query.email || "").trim().toLowerCase();
  if (await connectPg()) {
    if (!EMAIL_RE.test(ownerEmail)) {
      return res.status(400).json({ error: "Valid query ?email= (booking email) is required to cancel" });
    }
    try {
      const { rowCount } = await pgPool.query(
        `DELETE FROM healthmate_appointments
          WHERE id = $1 AND lower(email) = $2`,
        [req.params.id, ownerEmail]
      );
      if (!rowCount) return res.status(404).json({ error: "Appointment not found" });
      return res.json({ message: "Appointment cancelled", demoMode: false });
    } catch (err) {
      return res.status(400).json({ error: "Invalid appointment id" });
    }
  }
  if (await connectMongo()) {
    try {
      const gone = await Appointment.findByIdAndDelete(req.params.id);
      if (!gone) return res.status(404).json({ error: "Appointment not found" });
      return res.json({ message: "Appointment cancelled", demoMode: false });
    } catch (err) {
      return res.status(400).json({ error: "Invalid appointment id" });
    }
  }
  const idx = demoAppointments.findIndex((a) => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: "Appointment not found" });
  demoAppointments.splice(idx, 1);
  return res.json({ message: "Appointment cancelled (demo mode)", demoMode: true });
});

// ---------------------------------------------------------------- hospitals
// Real hospital data from OpenStreetMap, with a labelled demo fallback so
// the page still renders if every upstream is down.
//
// Why this used to return demo data in production:
//   1. Overpass rejects requests without a descriptive User-Agent
//      (HTTP 406), and Node's fetch sends a generic one.
//   2. The Overpass mirrors are slow/flaky (kumi intermittently returns
//      HTTP 200 with an HTML runtime error; overpass-api.de can take
//      10-30s), so lookups timed out inside the serverless limit.
// Now: Nominatim (OSM search, ~1s) first, Overpass mirrors as fallback,
// and results cached in memory for an hour per ~1km grid cell (which
// also keeps us well inside the Nominatim/Overpass usage policies).
// A stale cached result is served before demo data.
const hospitalCache = new Map(); // key -> { at, payload }
const HOSPITAL_CACHE_MS = 60 * 60 * 1000;
const OSM_HEADERS = {
  Accept: "application/json",
  // Required by the OSM usage policies; without it Overpass says 406.
  "User-Agent":
    "HealthMate/1.0 (educational demo; github.com/priya12996/HealthMate)",
};

function distanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const a =
    Math.sin(toRad(lat2 - lat1) / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(toRad(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function fetchJson(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
    return await response.json(); // HTML error pages throw here -> fallback
  } finally {
    clearTimeout(timer);
  }
}

function normaliseHospitals(raw, lat, lng) {
  const seen = new Set();
  return raw
    .filter((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon) && h.tags.name)
    .map((h) => ({
      ...h,
      distance_km: Math.round(distanceKm(lat, lng, h.lat, h.lon) * 100) / 100,
    }))
    .filter((h) => {
      const key = `${h.tags.name.toLowerCase()}|${h.lat.toFixed(4)}|${h.lon.toFixed(4)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.distance_km - b.distance_km)
    .slice(0, 50);
}

app.get("/api/hospitals", async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
      Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ error: "Valid lat and lng are required" });
  }
  const radius = Math.min(50000, Math.max(500, Number(req.query.radius) || 10000));
  // ~1km grid: nearby users share one upstream lookup.
  const cacheKey = `${lat.toFixed(2)},${lng.toFixed(2)},${radius}`;
  const cached = hospitalCache.get(cacheKey);
  if (cached && Date.now() - cached.at < HOSPITAL_CACHE_MS) {
    return res.json({ ...cached.payload, cached: true });
  }

  const attempts = [
    async () => {
      // Nominatim structured search inside a bounding box (~radius).
      const dLat = radius / 111000;
      const dLng = radius / (111000 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
      const viewbox = `${lng - dLng},${lat + dLat},${lng + dLng},${lat - dLat}`;
      const url = "https://nominatim.openstreetmap.org/search" +
        `?format=jsonv2&amenity=hospital&viewbox=${viewbox}&bounded=1&limit=50`;
      const data = await fetchJson(url, { headers: OSM_HEADERS }, 6000);
      if (!Array.isArray(data)) throw new Error("Unexpected Nominatim response");
      return {
        source: "openstreetmap-nominatim",
        raw: data.map((h) => ({
          lat: Number(h.lat), lon: Number(h.lon),
          tags: { name: h.name || (h.display_name || "").split(",")[0] },
        })),
      };
    },
    ...[
      "https://overpass.kumi.systems/api/interpreter",
      "https://overpass-api.de/api/interpreter",
    ].map((mirror) => async () => {
      const query = `[out:json][timeout:15];` +
        `nwr["amenity"="hospital"](around:${radius},${lat},${lng});` +
        `out center tags;`;
      const data = await fetchJson(mirror, {
        method: "POST",
        headers: { ...OSM_HEADERS, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ data: query }).toString(),
      }, 8000);
      return {
        source: "openstreetmap-overpass",
        raw: (data.elements || []).map((el) => ({
          lat: el.lat ?? el.center?.lat,
          lon: el.lon ?? el.center?.lon,
          tags: el.tags || {},
        })),
      };
    }),
  ];

  let lastError = null;
  for (const attempt of attempts) {
    try {
      const { source, raw } = await attempt();
      const elements = normaliseHospitals(raw, lat, lng);
      const payload = { count: elements.length, elements, source };
      if (hospitalCache.size > 500) hospitalCache.clear();
      hospitalCache.set(cacheKey, { at: Date.now(), payload });
      return res.json({ ...payload, cached: false });
    } catch (err) {
      lastError = err;
    }
  }
  if (cached) {
    // Real but stale beats demo data.
    return res.json({ ...cached.payload, cached: true, stale: true });
  }
  console.error("OSM hospital lookup unavailable, demo hospitals:",
    lastError && lastError.message);
  const elements = normaliseHospitals([
    { lat: lat + 0.01, lon: lng + 0.01, tags: { name: "Demo General Hospital (demo data)" } },
    { lat: lat - 0.015, lon: lng + 0.008, tags: { name: "Demo City Care Hospital (demo data)" } },
    { lat: lat + 0.02, lon: lng - 0.012, tags: { name: "Demo Sunrise Clinic (demo data)" } },
  ], lat, lng);
  return res.json({ count: elements.length, elements, source: "demo-fallback" });
});

// ---------------------------------------------------------------- symptom ML
// Same contract as the old Flask POST /predict. Both paths are served so a
// separately-hosted ML service (REACT_APP_ML_URL) remains an option.
function handlePredict(req, res) {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ error: "JSON body with symptom flags is required" });
  }
  const body = req.body;
  const unknown = Object.keys(body).filter((k) => !ACCEPTED_KEYS.includes(k));
  if (unknown.length) {
    return res.status(400).json({
      error: `Unknown symptom(s): ${unknown.slice(0, 5).join(", ")}`,
      symptoms: SYMPTOMS,
    });
  }
  for (const key of Object.keys(body)) {
    const v = body[key];
    if (!(v === 0 || v === 1 || v === true || v === false)) {
      return res.status(400).json({ error: `Symptom "${key}" must be 0 or 1` });
    }
  }
  const selected = ACCEPTED_KEYS.filter((sym) => Number(body[sym]));
  if (selected.length === 0) {
    return res.status(400).json({ error: "Select at least one symptom" });
  }
  return res.json({
    predictions: predictSymptoms(body),
    model: MODEL_INFO.model,
    datasetRows: MODEL_INFO.datasetRows,
    // Backward-compatible addition: full model/dataset/accuracy info.
    modelInfo: MODEL_INFO,
    disclaimer: DISCLAIMER,
  });
}
app.post(["/predict", "/api/predict"], rateLimit(60), handlePredict);
app.get("/api/symptoms", (req, res) => {
  res.set("Cache-Control", "public, max-age=3600");
  return res.json({ ...MODEL_INFO, disclaimer: DISCLAIMER });
});

// ---------------------------------------------------------------- chatbot
const CHAT_RULES = [
  // Emergency red flags first: never answer these with general tips.
  [/chest pain|seene me dard|सीने में दर्द|breathing (difficulty|problem)|saans (lene me|nahi)|सांस|unconscious|behosh|बेहोश|severe bleeding|khoon beh|heart attack|stroke|suicid|khudkushi/,
   "🚨 This sounds like it could be an emergency. Please call your local emergency number (112 in India) or go to the nearest hospital emergency department right now. Do not wait for a chatbot reply."],
  [/^(hi|hello|hey|namaste|नमस्ते)\b/, "👋 Hello! I am your Health Assistant. Ask me about diet, hospitals, appointments or symptoms."],
  [/appointment|book|अपॉइंटमेंट/, "📅 To book an appointment, open the 'Appointment' page above, choose a city, hospital and department, and confirm with the email OTP."],
  [/hospital|अस्पताल/, "🏥 For nearby hospitals, allow location on the 'Hospitals' page — we show real hospitals from OpenStreetMap, sorted by distance."],
  [/diet|food|khana|खाना|diet plan/, "🍽️ Balanced diet: half your plate vegetables/salad, a protein source (dal, paneer, egg), and less oil and sugar. The Diet Planner on the Services page can help too."],
  [/fever|bukhar|बुखार/, "🤒 For fever: rest and drink plenty of fluids. If it lasts more than 2–3 days or goes above 102°F, please see a doctor."],
  [/water|pani|पानी|hydration/, "💧 Drink about 2–3 litres of water a day. You can track it with the Water Intake Tracker on the home page."],
  [/bmi|weight|vajan|वज़न/, "⚖️ The BMI Calculator is on the home page — enter your height and weight to get your BMI and category."],
  [/symptom|bimari|बीमारी|disease/, "🩺 Try the Symptom Checker on the Services page — select your symptoms to see the top-3 possible conditions from our neural-network screening model (educational estimate, not a diagnosis)."],
  [/medicine|dawai|दवाई|tablet/, "💊 Upload a photo of the medicine in this chatbot and OCR will read the name for general information. Never take medicine without a doctor's advice."],
  [/health|healthy|sehat|सेहत/, "💪 Staying healthy needs a balanced diet, regular exercise and 7–8 hours of sleep."],
  [/thank|shukriya|धन्यवाद/, "🙏 You're welcome! Take care of your health."],
];
function handleChat(req, res) {
  if (!isPlainObject(req.body) || typeof req.body.message !== "string") {
    return res.status(400).json({ error: "Field \"message\" (string) is required", reply: "⚠️ Please type a message first." });
  }
  if (req.body.message.length > 1000) {
    return res.status(400).json({ error: "Message too long (max 1000 chars)" });
  }
  const msg = req.body.message.toLowerCase().trim();
  if (!msg) return res.status(400).json({ error: "Message is empty", reply: "⚠️ Please type a message first." });
  for (const [pattern, reply] of CHAT_RULES) {
    if (pattern.test(msg)) return res.json({ reply });
  }
  return res.json({
    reply: "⚠️ I did not understand that. You can ask me about diet, hospitals, appointments, fever, BMI or medicines.",
  });
}
app.post(["/chat", "/api/chat"], rateLimit(60), handleChat);

// ---------------------------------------------------------------- medicine info
const MEDICINES = {
  paracetamol: ["paracetamol", "para", "pcm", "calpol"],
  dolo650: ["dolo650", "dolo 650", "dolo"],
  crocin: ["crocin"],
  ibuprofen: ["ibuprofen", "brufen", "ibu"],
  cetirizine: ["cetirizine", "cetzine"],
  azithromycin: ["azithromycin", "azee"],
  pantoprazole: ["pantoprazole", "pantocid"],
  metformin: ["metformin"],
  insulin: ["insulin"],
  ors: ["ors", "oral rehydration"],
  multivitamin: ["multivitamin", "revital"],
  calcium: ["calcium", "shelcal"],
  vitamind: ["vitamin d", "d3"],
  iron: ["iron", "ferrous"],
};
const MEDICINE_INFO = {
  paracetamol: "💊 Paracetamol\n👉 Use: Fever and pain relief\n👉 Typical dose: 500–650 mg, 3–4 times a day (6–8 hour gap)\n👉 Max: Do not exceed 4000 mg/day\n⚠️ Warning: Ask a doctor first if you have liver problems",
  dolo650: "💊 Dolo 650\n👉 Use: High fever\n👉 Typical dose: 650 mg, 2–3 times a day\n⚠️ A doctor's advice is recommended",
  crocin: "💊 Crocin\n👉 Use: Mild fever\n👉 Typical dose: 500 mg, 2–3 times a day",
  ibuprofen: "💊 Ibuprofen\n👉 Use: Pain and swelling\n👉 Typical dose: 200–400 mg, 2–3 times a day\n⚠️ Do not take on an empty stomach",
  cetirizine: "💊 Cetirizine\n👉 Use: Allergy and cold\n👉 Typical dose: 1 tablet daily (best taken at night)\n⚠️ May cause drowsiness",
  azithromycin: "💊 Azithromycin\n👉 Use: Bacterial infection (antibiotic)\n👉 Typical dose: Usually 1 daily for 3–5 days\n⚠️ Do not take without a doctor's prescription",
  pantoprazole: "💊 Pantoprazole\n👉 Use: Acidity\n👉 Typical dose: 1 tablet daily (morning, on an empty stomach)",
  metformin: "💊 Metformin\n👉 Use: Diabetes control\n👉 Typical dose: 1–2 times daily (after meals)\n⚠️ Doctor's prescription required",
  insulin: "💊 Insulin\n👉 Use: Blood sugar control\n👉 Dose: Decided by your doctor only\n⚠️ Self-medication can be dangerous",
  ors: "💊 ORS\n👉 Use: Dehydration\n👉 How: Mix in water and sip slowly",
  multivitamin: "💊 Multivitamin\n👉 Use: Nutrition support\n👉 Typical dose: 1 tablet daily",
  calcium: "💊 Calcium\n👉 Use: Bone strength\n👉 Typical dose: 1 tablet daily (after a meal)",
  vitamind: "💊 Vitamin D\n👉 Use: Vitamin D deficiency\n👉 Typical dose: Weekly or monthly (as advised by a doctor)",
  iron: "💊 Iron\n👉 Use: Iron deficiency / anaemia\n👉 Typical dose: 1 tablet daily\n⚠️ Best on an empty stomach (doctor's advice preferred)",
};
function handleMedicineInfo(req, res) {
  if (!isPlainObject(req.body) || typeof req.body.text !== "string") {
    return res.status(400).json({ error: "Field \"text\" (string) is required" });
  }
  if (req.body.text.length > 10000) {
    return res.status(400).json({ error: "Text too long (max 10000 chars)" });
  }
  const text = req.body.text
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) {
    return res.json({ reply: "⚠️ Could not read any text from the image. Please try a clearer photo." });
  }
  // Longest keyword match wins, so "dolo 650" beats "dolo"/"para" substrings.
  let best = null;
  let bestLen = 0;
  for (const [med, keywords] of Object.entries(MEDICINES)) {
    for (const kw of keywords) {
      if (text.includes(kw) && kw.length > bestLen) {
        best = med;
        bestLen = kw.length;
      }
    }
  }
  if (!best) {
    return res.json({
      reply: "⚠️ Could not identify the medicine. Please try a clearer photo of the strip/box.",
      detected: null,
      disclaimer: DISCLAIMER,
    });
  }
  return res.json({
    reply: `${MEDICINE_INFO[best]}\n\n⚠️ ${DISCLAIMER}`,
    detected: best,
    disclaimer: DISCLAIMER,
  });
}
app.post(["/medicine-info", "/api/medicine-info"], rateLimit(60), handleMedicineInfo);

// ---------------------------------------------------------------- errors
app.use((req, res) =>
  res.status(404).json({ error: "Not found", path: req.path })
);
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // Malformed / oversized JSON bodies get a clean JSON 4xx, not a 500
  // (and never Express's default HTML error page).
  if (err && (err.type === "entity.parse.failed" || err instanceof SyntaxError)) {
    return res.status(400).json({ error: "Invalid JSON body" });
  }
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "Request body too large (max 256kb)" });
  }
  console.error(err && err.message);
  return res.status(500).json({ error: "Server error" });
});

module.exports = app;
module.exports.healthPayload = healthPayload;
