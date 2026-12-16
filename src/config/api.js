// Central API configuration.
//
// The app used to have ONE variable (REACT_APP_BACKEND_URL) that had to serve
// two different servers on port 5000 (Express + Flask ML) — impossible.
// Now the backend is consolidated into one Express app, and the URLs are
// split so each can still be hosted separately if ever needed:
//
//   REACT_APP_API_URL  appointments / hospitals / chat / medicine-info
//   REACT_APP_ML_URL   symptom prediction (defaults to REACT_APP_API_URL)
//
// Defaults:
//   production build, nothing set -> "" (same origin: Vercel serves the
//                                    frontend and /api/* function together)
//   local dev, nothing set        -> http://localhost:5000 (npm run server)
// REACT_APP_BACKEND_URL is still honoured as a legacy fallback for API_URL.
const stripSlash = (url) => (url || "").replace(/\/+$/, "");

export const API_URL = stripSlash(
  process.env.REACT_APP_API_URL ||
    process.env.REACT_APP_BACKEND_URL ||
    (process.env.NODE_ENV === "production" ? "" : "http://localhost:5000")
);

export const ML_URL = stripSlash(process.env.REACT_APP_ML_URL || API_URL);
