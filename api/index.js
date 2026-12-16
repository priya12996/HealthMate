"use strict";
// Vercel serverless entry: the whole Express API as one function.
// vercel.json rewrites /api/* here; the app itself defines /api/* routes.
module.exports = require("../server/app");
