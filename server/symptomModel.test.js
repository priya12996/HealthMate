"use strict";
/** Symptom neural-network model tests (node server/symptomModel.test.js).
 *  No database/email env needed: prediction + chat emergency rule are
 *  stateless. */
const assert = require("assert");
delete process.env.DATABASE_URL;
const {
  SYMPTOMS, CONDITIONS, predictSymptoms, predictProbabilities, MODEL_INFO,
} = require("./symptomModel");
const app = require("./app");

async function main() {
  // Model shape: 28 symptoms, 20 conditions, honest metadata.
  assert.strictEqual(SYMPTOMS.length, 28);
  assert.strictEqual(CONDITIONS.length, 20);
  assert.strictEqual(MODEL_INFO.datasetRows, 4920);
  assert.strictEqual(MODEL_INFO.uniquePatterns, 106);
  assert.ok(/MLP neural network/.test(MODEL_INFO.model), MODEL_INFO.model);

  // Known symptom patterns -> plausible top-1.
  let top = predictSymptoms({
    high_fever: 1, headache: 1, muscle_pain: 1, joint_pain: 1,
    skin_rash: 1, nausea: 1, chills: 1,
  });
  assert.strictEqual(top.length, 3);
  assert.strictEqual(top[0].disease, "Dengue", JSON.stringify(top));

  top = predictSymptoms({ burning_micturition: 1, continuous_feel_of_urine: 1 });
  assert.strictEqual(top[0].disease, "Urinary tract infection", JSON.stringify(top));

  top = predictSymptoms({
    runny_nose: 1, continuous_sneezing: 1, cough: 1, mild_fever: 1,
  });
  assert.strictEqual(top[0].disease, "Common Cold", JSON.stringify(top));

  // Full distribution sums to ~1 (100%).
  const all = predictProbabilities({ high_fever: 1, cough: 1, fatigue: 1 });
  assert.strictEqual(all.length, 20);
  const sum = all.reduce((acc, p) => acc + p.probability, 0);
  assert.ok(Math.abs(sum - 1) < 1e-6, `probabilities sum to ${sum}`);
  assert.ok(all.every((p) => p.probability >= 0 && p.probability <= 1));

  // Legacy keys from the old 8-symptom UI still work (aliases).
  top = predictSymptoms({ fever: 1, diarrhea: 1, vomiting: 1, body_pain: 1 });
  assert.strictEqual(top.length, 3);
  assert.ok(top[0].confidence > 0, JSON.stringify(top));

  // HTTP contract + emergency rule untouched.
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
  try {
    let r = await post("/api/predict", {
      high_fever: 1, headache: 1, muscle_pain: 1, joint_pain: 1, skin_rash: 1,
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.predictions[0].disease, "Dengue");
    assert.strictEqual(r.data.datasetRows, 4920);
    assert.ok(r.data.modelInfo && r.data.modelInfo.heldOutTest, "modelInfo present");
    assert.ok(/not medical advice|not a diagnosis|consult/i.test(r.data.disclaimer));

    // Legacy alias keys accepted over HTTP too; unknown keys still rejected.
    r = await post("/api/predict", { fever: 1, cough: 1 });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    r = await post("/api/predict", { not_a_symptom: 1 });
    assert.strictEqual(r.status, 400, JSON.stringify(r.data));
    r = await post("/api/predict", {});
    assert.strictEqual(r.status, 400, JSON.stringify(r.data));

    // Emergency red flag still wins in the chatbot.
    r = await post("/api/chat", { message: "I have chest pain and fever" });
    assert.ok(/112|emergency/i.test(r.data.reply), r.data.reply);
  } finally {
    server.close();
  }
  console.log("symptomModel.test.js: all assertions passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
