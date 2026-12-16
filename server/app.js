"use strict";
/**
 * HealthMate — the ONE backend.
 *
 * Consolidates the three former backends into a single Express app:
 *   1. server/server.js  (Express + Mongoose: appointments, hospitals,
 *      chat, medicine-info)                        -> kept, cleaned up
 *   2. server/app.py     (Flask ML: POST /predict) -> ported to JS
 *      (see symptomModel.js, Bernoulli Naive Bayes on the same dataset)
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
const express = require("express");
const cors = require("cors");
const { SYMPTOMS, predictSymptoms, MODEL_INFO } = require("./symptomModel");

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

const isDemo = () => mongoState !== "mongodb";

// ---------------------------------------------------------------- health
function healthPayload() {
  return {
    status: "ok",
    service: "healthmate-api",
    demoMode: isDemo(),
    database: isDemo() ? "in-memory-demo (set MONGODB_URI for Atlas)" : "mongodb",
    ml: MODEL_INFO.model,
    endpoints: [
      "GET /api/health",
      "POST /api/predict",
      "GET /api/symptoms",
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
    connectMongo(),
    new Promise((resolve) => setTimeout(resolve, 1500)),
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
  const record = {
    city, hospital, department, name, email,
    problem, date: when,
  };
  if (await connectMongo()) {
    try {
      const saved = await new Appointment(record).save();
      return res.status(201).json({
        message: "Appointment saved successfully!",
        data: saved,
        demoMode: false,
      });
    } catch (err) {
      console.error("Appointment save error:", err.message);
      return res.status(500).json({ error: "Failed to save appointment" });
    }
  }
  demoSeq += 1;
  const demoRecord = {
    ...record,
    id: `demo-${demoSeq}`,
    date: when.toISOString(),
    createdAt: new Date().toISOString(),
    demo: true,
  };
  demoAppointments.push(demoRecord);
  return res.status(201).json({
    message: "Appointment saved (demo mode — in memory only, resets on restart)",
    data: demoRecord,
    demoMode: true,
  });
});

// "My bookings": email filter is required so the full list is never dumped.
app.get("/api/appointments", async (req, res) => {
  const email = String(req.query.email || "").trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: "Valid query ?email= is required" });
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
// Real data from OpenStreetMap Overpass; labelled demo fallback if it fails,
// so the page still renders offline / in demo deployments.
app.get("/api/hospitals", async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
      Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ error: "Valid lat and lng are required" });
  }
  const radius = Math.min(50000, Math.max(500, Number(req.query.radius) || 10000));
  const query = `[out:json][timeout:20];(` +
    `node["amenity"="hospital"](around:${radius},${lat},${lng});` +
    `way["amenity"="hospital"](around:${radius},${lat},${lng});` +
    `relation["amenity"="hospital"](around:${radius},${lat},${lng});` +
    `);out center;`;
  const OVERPASS_MIRRORS = [
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
  ];
  let lastError = null;
  for (const mirror of OVERPASS_MIRRORS) {
   try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const response = await fetch(mirror, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: query,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!response.ok) throw new Error(`Overpass HTTP ${response.status}`);
    const data = await response.json();
    const elements = (data.elements || [])
      .map((el) => ({
        lat: el.lat ?? el.center?.lat,
        lon: el.lon ?? el.center?.lon,
        tags: el.tags || {},
      }))
      .filter((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon) && h.tags.name);
    return res.json({ count: elements.length, elements, source: "openstreetmap-overpass" });
   } catch (err) {
    lastError = err;
   }
  }
  {
    console.error("Overpass unavailable, demo hospitals:", lastError && lastError.message);
    const elements = [
      { lat: lat + 0.01, lon: lng + 0.01, tags: { name: "Demo General Hospital (demo data)" } },
      { lat: lat - 0.015, lon: lng + 0.008, tags: { name: "Demo City Care Hospital (demo data)" } },
      { lat: lat + 0.02, lon: lng - 0.012, tags: { name: "Demo Sunrise Clinic (demo data)" } },
    ];
    return res.json({ count: elements.length, elements, source: "demo-fallback" });
  }
});

// ---------------------------------------------------------------- symptom ML
// Same contract as the old Flask POST /predict. Both paths are served so a
// separately-hosted ML service (REACT_APP_ML_URL) remains an option.
function handlePredict(req, res) {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ error: "JSON body with symptom flags is required" });
  }
  const body = req.body;
  const unknown = Object.keys(body).filter((k) => !SYMPTOMS.includes(k));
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
  const selected = SYMPTOMS.filter((sym) => Number(body[sym]));
  if (selected.length === 0) {
    return res.status(400).json({ error: "Select at least one symptom" });
  }
  return res.json({
    predictions: predictSymptoms(body),
    model: MODEL_INFO.model,
    datasetRows: MODEL_INFO.datasetRows,
    disclaimer: DISCLAIMER,
  });
}
app.post(["/predict", "/api/predict"], rateLimit(60), handlePredict);
app.get("/api/symptoms", (req, res) => res.json({ ...MODEL_INFO, disclaimer: DISCLAIMER }));

// ---------------------------------------------------------------- chatbot
const CHAT_RULES = [
  [/^(hi|hello|hey|namaste|नमस्ते)\b/, "👋 Hello! I am your Health Assistant. Ask me about diet, hospitals, appointments or symptoms."],
  [/appointment|book|अपॉइंटमेंट/, "📅 Appointment ke liye upar 'Appointment' page kholo — city, hospital aur department choose karke book kar sakte ho."],
  [/hospital|अस्पताल/, "🏥 Nearby hospitals ke liye 'Hospitals' page par location allow karo, hum OpenStreetMap se real hospitals dikhayenge."],
  [/diet|food|khana|खाना|diet plan/, "🍽️ Balanced diet: plate ka aadha sabzi/salad, protein (dal/paneer/egg), kam tel-cheeni. Services page par Diet Planner bhi hai!"],
  [/fever|bukhar|बुखार/, "🤒 Fever me rest + khoob pani piyo. 2-3 din se zyada rahe ya 102°F+ ho to doctor ko dikhao."],
  [/water|pani|पानी|hydration/, "💧 Roz ~2-3 litre pani piyo. Home page par Water Intake Tracker se track kar sakte ho."],
  [/bmi|weight|vajan|वज़न/, "⚖️ Home page par BMI Calculator hai — height/weight daalo, BMI aur category mil jayegi."],
  [/symptom|bimari|बीमारी|disease/, "🩺 Services page par Symptom Checker try karo — symptoms select karo, top-3 possible conditions milengi (demo model, diagnosis nahi)."],
  [/medicine|dawai|दवाई|tablet/, "💊 Medicine ki photo Chatbot me upload karo (OCR se naam padhkar info denge). Bina doctor ke koi dawai mat lo."],
  [/health|healthy|sehat|सेहत/, "💪 Healthy rehne ke liye diet + exercise + 7-8 ghante sleep zaruri hai!"],
  [/thank|shukriya|धन्यवाद/, "🙏 Welcome! Sehat ka dhyan rakho."],
];
function handleChat(req, res) {
  if (!isPlainObject(req.body) || typeof req.body.message !== "string") {
    return res.status(400).json({ error: "Field \"message\" (string) is required", reply: "⚠️ Kuch likho bhi 😅" });
  }
  if (req.body.message.length > 1000) {
    return res.status(400).json({ error: "Message too long (max 1000 chars)" });
  }
  const msg = req.body.message.toLowerCase().trim();
  if (!msg) return res.status(400).json({ error: "Message is empty", reply: "⚠️ Kuch likho bhi 😅" });
  for (const [pattern, reply] of CHAT_RULES) {
    if (pattern.test(msg)) return res.json({ reply });
  }
  return res.json({
    reply: "⚠️ Thoda clear pucho 😅 — diet, hospital, appointment, fever, BMI ya medicine ke baare me puch sakte ho.",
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
  paracetamol: "💊 Paracetamol\n👉 Use: Fever & pain relief\n👉 Dose: 500–650 mg, din me 3–4 baar (6–8 ghante gap)\n👉 Max: 4000 mg/day se zyada nahi\n⚠️ Warning: Liver problem wale doctor se pucho",
  dolo650: "💊 Dolo 650\n👉 Use: High fever\n👉 Dose: 650 mg, din me 2–3 baar\n⚠️ Doctor advice lena better hai",
  crocin: "💊 Crocin\n👉 Use: Mild fever\n👉 Dose: 500 mg, din me 2–3 baar",
  ibuprofen: "💊 Ibuprofen\n👉 Use: Pain, swelling\n👉 Dose: 200–400 mg, din me 2–3 baar\n⚠️ Empty stomach mat lo",
  cetirizine: "💊 Cetirizine\n👉 Use: Allergy, cold\n👉 Dose: 1 tablet daily (raat me lena best)\n⚠️ Neend aa sakti hai",
  azithromycin: "💊 Azithromycin\n👉 Use: Infection (antibiotic)\n👉 Dose: Usually 1 daily for 3–5 days\n⚠️ Doctor ke bina mat lo",
  pantoprazole: "💊 Pantoprazole\n👉 Use: Acidity\n👉 Dose: 1 tablet daily (empty stomach morning)",
  metformin: "💊 Metformin\n👉 Use: Diabetes control\n👉 Dose: 1–2 baar daily (after meal)\n⚠️ Doctor prescription zaruri",
  insulin: "💊 Insulin\n👉 Use: Blood sugar control\n👉 Dose: Doctor decide karta hai\n⚠️ Self use dangerous ho sakta hai",
  ors: "💊 ORS\n👉 Use: Dehydration\n👉 Dose: Pani me mix karke sip-sip karke piyo",
  multivitamin: "💊 Multivitamin\n👉 Use: Nutrition boost\n👉 Dose: 1 tablet daily",
  calcium: "💊 Calcium\n👉 Use: Bones strong\n👉 Dose: 1 tablet daily (after meal)",
  vitamind: "💊 Vitamin D\n👉 Use: Deficiency\n👉 Dose: Weekly ya monthly (doctor ke according)",
  iron: "💊 Iron\n👉 Use: Khoon badhane ke liye\n👉 Dose: 1 tablet daily\n⚠️ Empty stomach best (doctor advice preferred)",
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
    return res.json({ reply: "⚠️ Image se text read nahi ho paya 😅 (clear image try karo)" });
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
      reply: "⚠️ Medicine detect nahi ho paayi 😅 (clear image try karo)",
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
