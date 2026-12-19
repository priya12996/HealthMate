"use strict";
/** Chatbot/medicine English-UI tests (node server/chat.test.js).
 *  No database/email env needed: chat + medicine-info are stateless. */
const assert = require("assert");
delete process.env.DATABASE_URL;
const app = require("./app");
async function main() {
  const server = app.listen(0);
  await new Promise((r) => server.on("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => {
    const res = await fetch(base + path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  // Emergency red flag wins over general rules, in English + Hinglish input.
  let r = await post("/api/chat", { message: "I have chest pain and fever" });
  assert.ok(/112|emergency/i.test(r.data.reply), r.data.reply);
  r = await post("/api/chat", { message: "seene me dard hai" });
  assert.ok(/112|emergency/i.test(r.data.reply), r.data.reply);
  // Hinglish keyword understood, reply in English.
  r = await post("/api/chat", { message: "bukhar hai, kya karu" });
  assert.ok(/fever/i.test(r.data.reply) && !/piyo|dikhao/.test(r.data.reply), r.data.reply);
  r = await post("/api/chat", { message: "dawai ki photo kaise bheju" });
  assert.ok(/upload a photo/i.test(r.data.reply), r.data.reply);
  // Unknown + empty handling stays English.
  r = await post("/api/chat", { message: "xyzzy" });
  assert.ok(/did not understand/i.test(r.data.reply), r.data.reply);
  r = await post("/api/chat", { message: "  " });
  assert.strictEqual(r.status, 400);
  // Medicine info in English, disclaimer attached.
  r = await post("/api/medicine-info", { text: "DOLO 650 tablet" });
  assert.strictEqual(r.data.detected, "dolo650");
  assert.ok(/Typical dose/.test(r.data.reply) && !/baar|mat lo/.test(r.data.reply), r.data.reply);
  r = await post("/api/medicine-info", { text: "unreadable scribble" });
  assert.strictEqual(r.data.detected, null);
  assert.ok(/Could not identify/.test(r.data.reply), r.data.reply);
  server.close();
  console.log("chat.test.js: all assertions passed");
}
main().catch((e) => { console.error(e); process.exit(1); });
