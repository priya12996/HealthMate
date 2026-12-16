"use strict";
// Vercel serverless entry: the whole Express API as one Node function.
// vercel.json declares this file explicitly under "functions" (with
// includeFiles server/** so server/app.js + symptomModel.js are bundled)
// and rewrites /api/* here; Vercel preserves the original path, and the
// Express app itself defines the /api/* routes. Exporting the Express app
// directly is the supported Vercel Node pattern (req/res handler).
module.exports = require("../server/app");
