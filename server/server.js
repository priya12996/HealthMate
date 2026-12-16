"use strict";
// Local / Render entry point. The app itself lives in ./app.js so the same
// code also runs as a Vercel serverless function (api/index.js).
try { require("dotenv").config(); } catch (_) { /* dotenv optional in demo */ }
const app = require("./app");
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`🚀 HealthMate API on http://localhost:${PORT}`);
  console.log(process.env.MONGODB_URI
    ? "🍃 MONGODB_URI set — using MongoDB"
    : "🧪 Demo mode — in-memory data (set MONGODB_URI for persistence)");
});
