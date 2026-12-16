"use strict";
/**
 * Symptom -> condition model, ported from the old Flask service
 * (server/app.py: RandomForest + LogisticRegression over server/dataset.csv).
 *
 * The training set is tiny (30 rows, 8 binary symptoms, 10 conditions), so a
 * Bernoulli Naive Bayes classifier in plain JS reproduces the same
 * input/output contract ({ fever: 0|1, ... } -> top-3 {disease, confidence})
 * with no Python/scikit-learn service to deploy. Rows below are copied
 * verbatim from server/dataset.csv (kept in the repo as the source data).
 *
 * This is an educational demo model, NOT a medical diagnosis tool.
 */
const SYMPTOMS = [
  "fever", "cough", "headache", "fatigue",
  "nausea", "vomiting", "diarrhea", "body_pain",
];

// [fever, cough, headache, fatigue, nausea, vomiting, diarrhea, body_pain, disease]
const TRAINING_ROWS = [
  [1, 1, 1, 1, 0, 0, 0, 1, "Flu"],
  [1, 1, 0, 1, 0, 0, 0, 0, "Common Cold"],
  [0, 0, 1, 0, 0, 0, 0, 0, "Migraine"],
  [1, 0, 1, 1, 1, 0, 0, 1, "Dengue"],
  [1, 1, 1, 1, 1, 1, 1, 1, "Food Poisoning"],
  [1, 0, 1, 1, 1, 1, 0, 1, "Typhoid"],
  [1, 1, 0, 1, 0, 0, 0, 1, "Pneumonia"],
  [1, 1, 1, 1, 1, 0, 0, 1, "COVID-19"],
  [1, 0, 1, 1, 1, 1, 1, 1, "Gastroenteritis"],
  [0, 1, 0, 1, 0, 0, 0, 0, "Allergy"],
  [1, 1, 1, 0, 0, 0, 0, 1, "Flu"],
  [1, 1, 0, 0, 0, 0, 0, 0, "Common Cold"],
  [0, 0, 1, 1, 0, 0, 0, 0, "Migraine"],
  [1, 0, 1, 0, 1, 0, 0, 1, "Dengue"],
  [1, 1, 1, 1, 1, 0, 1, 1, "Food Poisoning"],
  [1, 0, 1, 1, 1, 0, 0, 1, "Typhoid"],
  [1, 1, 0, 1, 0, 0, 0, 0, "Pneumonia"],
  [1, 1, 1, 1, 0, 0, 0, 1, "COVID-19"],
  [1, 0, 1, 1, 1, 1, 0, 1, "Gastroenteritis"],
  [0, 1, 0, 0, 0, 0, 0, 0, "Allergy"],
  [1, 0, 0, 1, 0, 0, 0, 0, "Flu"],
  [0, 1, 0, 1, 0, 0, 0, 0, "Common Cold"],
  [0, 0, 1, 0, 0, 0, 0, 1, "Migraine"],
  [1, 0, 1, 0, 0, 0, 0, 1, "Dengue"],
  [0, 0, 0, 1, 1, 0, 1, 0, "Food Poisoning"],
  [1, 0, 1, 0, 1, 0, 0, 0, "Typhoid"],
  [1, 1, 0, 0, 0, 0, 0, 0, "Pneumonia"],
  [1, 1, 1, 0, 0, 0, 0, 0, "COVID-19"],
  [0, 0, 1, 1, 1, 1, 0, 1, "Gastroenteritis"],
  [0, 1, 0, 0, 0, 0, 0, 1, "Allergy"],
];

function trainBernoulliNaiveBayes(rows) {
  const classes = new Map();
  for (const row of rows) {
    const label = row[row.length - 1];
    if (!classes.has(label)) {
      classes.set(label, { count: 0, present: new Array(SYMPTOMS.length).fill(0) });
    }
    const c = classes.get(label);
    c.count += 1;
    for (let i = 0; i < SYMPTOMS.length; i += 1) {
      if (row[i]) c.present[i] += 1;
    }
  }
  return { classes, total: rows.length };
}

const MODEL = trainBernoulliNaiveBayes(TRAINING_ROWS);

/**
 * @param {Object<string, number|boolean>} input symptom flags (0/1)
 * @returns {{disease: string, confidence: number}[]} top-3, confidence = %
 */
function predictSymptoms(input) {
  const x = SYMPTOMS.map((s) => (input && Number(input[s]) ? 1 : 0));
  const logScores = [];
  for (const [label, c] of MODEL.classes) {
    // Laplace smoothing (alpha = 1) so unseen symptom/class pairs stay finite.
    let logP = Math.log(c.count / MODEL.total);
    for (let i = 0; i < SYMPTOMS.length; i += 1) {
      const pPresent = (c.present[i] + 1) / (c.count + 2);
      logP += x[i] ? Math.log(pPresent) : Math.log(1 - pPresent);
    }
    logScores.push({ disease: label, logP });
  }
  const max = Math.max(...logScores.map((s) => s.logP));
  const weights = logScores.map((s) => ({ disease: s.disease, w: Math.exp(s.logP - max) }));
  const sum = weights.reduce((acc, s) => acc + s.w, 0);
  return weights
    .map((s) => ({ disease: s.disease, confidence: Math.round((s.w / sum) * 10000) / 100 }))
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 3);
}

module.exports = {
  SYMPTOMS,
  TRAINING_ROWS,
  predictSymptoms,
  MODEL_INFO: {
    model: "Bernoulli Naive Bayes (JS port of the former Flask RF+LogReg service)",
    datasetRows: TRAINING_ROWS.length,
    symptoms: SYMPTOMS,
    conditions: [...MODEL.classes.keys()],
  },
};
