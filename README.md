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
- **Symptom checker** — pick from 28 grouped symptoms, get top-3 possible conditions with model confidence + general advice from a neural-network screening model (see ML/DL section below; screening estimate, not a diagnosis).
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
| `server/app.py` — Flask ML (`POST /predict`, RandomForest + LogisticRegression on a 30-row `server/dataset.csv`) | Replaced by a neural network in JS: MLP in `server/symptomModel.js` + `server/symptomModelWeights.json`, trained offline by `server/ml/train_symptom_model.py` on the public Disease Symptom Prediction dataset, same request/response contract (legacy symptom keys still accepted). `app.py` is a retirement stub. |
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
| `POST /api/predict` (legacy `POST /predict`) | `{high_fever:1,cough:1,…}` (28 symptoms; legacy `fever`/`diarrhea`/`body_pain` aliases accepted) → top-3 `{disease, confidence}` + `modelInfo` + disclaimer |
| `GET /api/symptoms` | Model info: symptoms, conditions, dataset size |
| `POST /api/chat` (legacy `POST /chat`) | English rule-based chatbot reply (Hindi/Hinglish keywords understood; emergency red flags first) |
| `POST /api/medicine-info` (legacy `POST /medicine-info`) | OCR text → detected medicine + general info |

### Symptom model (ML/DL), honestly

The symptom checker is a genuine **neural network (MLP)** — no longer the old
30-row Naive Bayes demo:

- **Architecture:** 28 symptom inputs → 64 units (ReLU, dropout 0.3) →
  32 units (ReLU, dropout 0.2) → 20-condition softmax. Trained offline in
  pure NumPy (`server/ml/train_symptom_model.py`: Adam lr 0.005, weight decay
  1e-4, batch 32, label smoothing 0.05, mild symptom-dropout augmentation
  keep-p 0.85 because users tick a subset of symptoms, early stopping on
  validation loss). Weights ship as plain JSON
  (`server/symptomModelWeights.json`); `server/symptomModel.js` runs the
  forward pass in plain JS — no Python/ML runtime in production.
- **Dataset:** public Disease Symptom Prediction dataset (Kaggle
  `itachi9604/disease-symptom-description-dataset`, `Training.csv`:
  **4,920 rows, 132 binary symptoms, 41 conditions**), fetched from the
  GitHub mirror `itachi9604/healthcare-chatbot` (`Data/Training.csv`). The
  CSV is not committed (licence unclear); the training script downloads it.
- **Honest limitation:** that dataset is synthetic/template-like with heavy
  duplication — 4,920 rows contain only **304 unique symptom patterns**.
  Training on raw rows would leak duplicates across train/test and inflate
  accuracy, so we deduplicate first. For a checkbox UI we use **28
  user-friendly symptoms** (old 8 mapped: `fever→high_fever`,
  `diarrhea→diarrhoea`, `body_pain→muscle_pain`) and **20 common,
  symptom-presenting conditions** (emergencies/lab-test conditions such as
  Heart attack, Paralysis, AIDS, Hepatitis B–E are deliberately excluded —
  a checkbox tool must not pretend to screen those). Subset: 2,400 rows →
  **106 unique patterns**, split 60/20/20 grouped by pattern, stratified by
  condition, seed 42 (train 56 / validation 25 / test 25 patterns).
- **Held-out results** (test = 25 unseen unique patterns; full table in
  `server/ml/metrics.json`):

  | Model | Val top-1 | Val top-3 | Test top-1 | Test top-3 |
  |---|---|---|---|---|
  | Bernoulli Naive Bayes (previous algorithm, retrained) | 76% | 76% | 76% | 80% |
  | **MLP neural network (shipped)** | **92%** | **96%** | **96%** | **100%** |
  | 50/50 NB + MLP ensemble | 88% | 96% | 92% | 100% |

  The MLP won on validation, so it ships alone (NB parameters are still
  exported/computed for comparison). After evaluation the shipped weights
  were refit on all 106 unique patterns. Small held-out n (25) means these
  percentages are noisy (±1 pattern = 4 points) — treat them as indicative,
  not clinical performance. With only half of a pattern's symptoms ticked,
  validation top-1 is 73% (MLP) vs 47% (NB).
- **Workflow:** user ticks symptoms in `src/components/SymptomChecker.js` →
  `POST /api/predict {high_fever:1, cough:1, …}` → `server/app.js` validates
  keys (legacy aliases accepted) → `predictSymptoms()` in
  `server/symptomModel.js` runs the MLP forward pass → top-3
  `{disease, confidence}` + `modelInfo` + disclaimer. Chest pain /
  breathlessness selections show an emergency call-112 banner in the UI, and
  the chatbot's emergency rule is unchanged.
- **Safety:** output is a **screening estimate, not a diagnosis**. Confidence
  means symptom-pattern match, not severity. No prescription medicines are
  recommended for the new conditions — only generic "consult a doctor"
  advice (a few common conditions keep curated general advice).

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
