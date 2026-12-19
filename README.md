# HealthMate 🏥

A health-care web app for finding doctors/hospitals, booking appointments,
checking symptoms, planning diet, and tracking everyday health (BMI, water,
period, mood, quiz, challenges) — with an English health chatbot (it also
understands Hindi/Hinglish keywords) and medicine-photo OCR.

> ⚠️ **Disclaimer:** HealthMate is an educational/student project. The
> symptom checker is a small demo model and the medicine/chatbot replies are
> general information only. **Nothing here is medical advice or diagnosis.**
> Please consult a qualified doctor for any health concern.

**Live demo:** 🟢 [health-mate-roan.vercel.app](https://health-mate-roan.vercel.app)

## Features

- **Doctors & services** — browse doctors/services (sample JSON data), protected routes via Firebase Auth (email + Google).
- **Appointment booking** — city search (OpenStreetMap Nominatim), real nearby hospitals for that city, booking saved via the backend API; "my bookings" lookup + cancel by email.
- **Nearby hospitals** — geolocation → real hospitals from OpenStreetMap (Nominatim first, Overpass mirrors as fallback; 1-hour in-memory cache per ~1km grid, stale-cache before labelled demo fallback), sorted by distance with `distance_km`, Maps/booking links.
- **Symptom checker** — pick from 8 symptoms, get top-3 possible conditions with confidence + general advice (demo ML model, see below).
- **Health chatbot (English replies)** — rule-based replies for diet, fever, hospitals, appointments, BMI, water… Hindi/Hinglish keywords (e.g. *bukhar*, *dawai*, बुखार) are understood and answered in English; emergency red flags (chest pain, breathing difficulty, unconsciousness…) get an urgent call-112 reply instead of general tips. Plus **medicine scan**: upload a medicine photo, OCR (tesseract.js, in-browser) reads the name, backend returns general info in English.
- **Trackers & extras** — BMI calculator, water tracker, period tracker, mood selector, diet plan/suggestions, health quiz, gamification/leaderboard.
- **English / हिंदी toggle** — nav labels + demo banner switch language (persisted in `localStorage`).
- **Demo mode** — with no database configured the whole app still works: appointments are kept in memory, seeded with clearly-labelled demo data, and a banner says so. No fake persistence is claimed.

## Architecture — one backend

HealthMate originally had **three overlapping backends** and a single
`REACT_APP_BACKEND_URL` that was supposed to serve both Express and Flask on
port 5000 (impossible). They are now consolidated into **one Express app**:

| Former piece | Now |
|---|---|
| `server/server.js` — Express + Mongoose (appointments, hospitals, chat, medicine-info) | Cleaned up into `server/app.js` (the one backend) + `server/server.js` (local/Render entry) |
| `server/app.py` — Flask ML (`POST /predict`, RandomForest + LogisticRegression on `server/dataset.csv`) | Ported to JS: Bernoulli Naive Bayes in `server/symptomModel.js`, trained on the same 30-row dataset, same request/response contract. `app.py` is now a retirement stub. |
| `functions/` + `myfunction/` — dead Firebase experiments | Retired (pointer stubs). Hospitals come from OpenStreetMap Overpass, no API key needed. |

The same `server/app.js` runs in both places:

- **Vercel:** `api/index.js` re-exports it as a serverless function; `vercel.json` rewrites `/api/*` to it and everything else to the SPA.
- **Local / Render:** `node server/server.js` (or `npm run server`).

### API

| Endpoint | What it does |
|---|---|
| `GET /api/health` | Status, demo-mode flag, database + ML info |
| `POST /api/appointments/send-otp` | Email a 6-digit booking OTP via Brevo HTTPS API (hashed in DB, 10-min expiry, rate-limited; 503 honestly if `BREVO_API_KEY`/`EMAIL_FROM` unset) |
| `POST /api/appointments` | Book an appointment (Postgres/MongoDB if configured, else in-memory demo; past dates rejected, exact duplicates return 409; when Brevo is configured the emailed OTP must verify before the booking confirms, otherwise the booking is saved labelled `emailVerified:false`) |
| `GET /api/appointments?email=…` | My bookings for an email |
| `DELETE /api/appointments/:id` | Cancel a booking |
| `GET /api/hospitals?lat=…&lng=…&radius=…` | Real nearby hospitals (OSM Nominatim → Overpass mirrors, 1h cache, distance-sorted, labelled demo fallback if OSM is down) |
| `POST /api/predict` (legacy `POST /predict`) | `{fever:1,cough:1,…}` → top-3 `{disease, confidence}` + disclaimer |
| `GET /api/symptoms` | Model info: symptoms, conditions, dataset size |
| `POST /api/chat` (legacy `POST /chat`) | English rule-based chatbot reply (Hindi/Hinglish keywords understood; emergency red flags first) |
| `POST /api/medicine-info` (legacy `POST /medicine-info`) | OCR text → detected medicine + general info |

### Symptom model, honestly

`server/dataset.csv` has **30 rows, 8 binary symptoms, 10 conditions**. A
RandomForest on 30 rows is not meaningfully "smarter" than Naive Bayes, so
the JS port (Bernoulli Naive Bayes, Laplace smoothing) is a faithful,
deployable replacement — but it is still a **toy demo model**, not a
diagnostic tool. Growing the dataset is the real improvement path.

### Frontend API URLs

Defined centrally in `src/config/api.js`:

- **Production default: same-origin `/api/*`** (empty base = relative URLs; the Express backend runs as a Vercel function on the same origin). Symptom prediction calls `POST /api/predict` on that backend.
- ⚠️ A stale `REACT_APP_API_URL` / `REACT_APP_BACKEND_URL` left in the Vercel env once pointed the live site at an old Render backend (no `/api/health`) and caused a false "Backend not reachable" banner, even though same-origin `/api/health` was healthy. Production therefore **ignores** those vars unless `REACT_APP_USE_EXTERNAL_API=true` is also set. Delete stale vars from Vercel anyway.
- External backend on purpose: set `REACT_APP_USE_EXTERNAL_API=true` + `REACT_APP_API_URL=https://…` (and `REACT_APP_ML_URL` only if ML is hosted separately; a separate ML service is called at its legacy `POST /predict`).
- Local dev unset → `http://localhost:5000`.

## Run locally

```bash
# terminal 1 — backend (demo mode, no DB needed)
npm run server            # http://localhost:5000  (uses root node_modules)
# or: cd server && npm install && npm start

# terminal 2 — frontend
npm install
npm start                 # http://localhost:3000
```

For real persistence, copy `.env.example` to `.env` and set `MONGODB_URI`
(e.g. a free MongoDB Atlas cluster). Firebase Auth config lives in
`src/components/Login/Firebase/Firebase.config.js` (web config; add your
Vercel domain under Firebase Console → Authentication → Authorized domains).

## Deploy (Vercel + optional Atlas/Render)

1. **Vercel:** Import this repo (root directory = repo root). Build command `npm run build`, output `build` — already in `vercel.json`, together with the `/api/*` function rewrite and SPA fallback. No env vars needed for demo mode.
2. **Firebase:** add the Vercel domain to Authorized domains, or login will fail in production.
3. **Persistence:** in Neon (free) create a separate database named `healthmate`, copy its pooled connection string, and set it as `DATABASE_URL` in Vercel → Settings → Environment Variables (Production). Redeploy; the table and unique duplicate-guard index are created automatically, the demo banner disappears, and appointments persist across restarts. (`MONGODB_URI` Atlas also still works as an alternative.) Cancelling a real booking requires the booking email: `DELETE /api/appointments/:id?email=`.
4. **Backend on Render instead (optional):** `render.yaml` is included (root `server/`, health check `/api/health`). Then set `REACT_APP_USE_EXTERNAL_API=true` **and** `REACT_APP_API_URL` (Render URL) in Vercel and redeploy the frontend.

## Environment variables

See [`.env.example`](.env.example) — `REACT_APP_API_URL`, `REACT_APP_ML_URL`
(frontend, build-time) and `MONGODB_URI`, `CORS_ORIGINS`, `PORT` (backend).
Same-origin calls need no CORS. Cross-origin CORS allows `localhost`, this
project's `health-mate*.vercel.app` domains, and `CORS_ORIGINS`. The API also
validates request bodies (400 JSON errors), rate-limits POST endpoints
(429 JSON), and `GET /api/health` reports `demoMode`. Never commit secrets.

## Demo mode

When `MONGODB_URI` is unset or MongoDB is unreachable, the API falls back to
in-memory storage seeded with one labelled demo appointment, `GET /api/health`
reports `demoMode: true`, and the UI shows a demo banner (EN/हिंदी). Data
resets on restart / serverless cold start — by design, and labelled as such.

## Known junk files (cleanup pending)

The repo root still contains large accidental uploads from before this
cleanup: `archive.zip` (~34 MB), `big.txt` / `bigfiles.txt` (~13.8 MB each),
`allfiles.txt`, and stray `download*.jpeg` images. They are excluded from
deploys via `.vercelignore` and from future commits via `.gitignore`, but
removing them from git history needs a deliberate history rewrite
(`git filter-repo`) by the repo owner — not done here, to avoid breaking
clones. Doctor/service listings are sample/fake JSON (`public/fakedata/`),
labelled as such in the UI data.

## Tech stack

React 17 (Create React App) · MUI 5 · React Router 6 · Firebase Auth ·
Express · Mongoose/MongoDB Atlas (optional) · OpenStreetMap
Nominatim + Overpass · tesseract.js OCR · Vercel (frontend + serverless API)

## Hindi i18n note

`react-i18next` is in `package.json` but i18next core was never wired up.
Rather than risk the build with a half-setup, the nav + demo banner use a
small built-in EN/हिंदी toggle (`localStorage` + custom event). Full-page
translation via react-i18next is a future step.
