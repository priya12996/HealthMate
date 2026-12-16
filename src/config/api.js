// Central API configuration.
//
// Production (Vercel): the Express backend runs as a serverless function on
// the SAME origin as the frontend (api/index.js, routed by vercel.json), so
// the API base is "" and every call is a relative /api/* request.
//
// ⚠️ Why production ignores REACT_APP_API_URL by default: a stale
// REACT_APP_API_URL / REACT_APP_BACKEND_URL left in the Vercel project env
// (pointing at an old Render backend with no /api/health) was baked into the
// bundle at build time and made the live site show "Backend not reachable"
// even though same-origin /api/health was healthy. Create React App inlines
// REACT_APP_* vars at build time, so a leftover env var silently wins over
// the same-origin default. To use an external backend in production on
// purpose, set BOTH:
//   REACT_APP_USE_EXTERNAL_API=true
//   REACT_APP_API_URL=https://your-backend.example.com
// (and REACT_APP_ML_URL only if symptom ML is hosted separately).
// Best practice is still to delete the stale vars from Vercel entirely.
//
// Local dev (nothing set): http://localhost:5000 (npm run server).
const stripSlash = (url) => (url || "").replace(/\/+$/, "");

const isProduction = process.env.NODE_ENV === "production";
const useExternalApi = process.env.REACT_APP_USE_EXTERNAL_API === "true";

const envApiUrl = stripSlash(
  process.env.REACT_APP_API_URL || process.env.REACT_APP_BACKEND_URL || ""
);
const envMlUrl = stripSlash(process.env.REACT_APP_ML_URL || "");

export const API_URL =
  isProduction && !useExternalApi
    ? "" // same origin: relative /api/* calls
    : envApiUrl || (isProduction ? "" : "http://localhost:5000");

// ML defaults to the consolidated Express backend. A separate ML service is
// only honoured when explicitly configured (and, in production, opted into).
const separateMlUrl =
  envMlUrl && (!isProduction || useExternalApi) && envMlUrl !== API_URL
    ? envMlUrl
    : "";
export const ML_URL = separateMlUrl || API_URL;

// Symptom prediction endpoint. The consolidated backend serves
// POST /api/predict; a separately-hosted legacy Flask ML service serves
// POST /predict at its root. (Calling plain /predict on the Vercel origin
// hits the SPA rewrite and returns index.html, not JSON.)
export const PREDICT_URL = separateMlUrl
  ? `${separateMlUrl}/predict`
  : `${API_URL}/api/predict`;
