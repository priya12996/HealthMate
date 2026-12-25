"use strict";
/**
 * Symptom -> condition screening model (neural network, plain-JS inference).
 *
 * Replaces the old 30-row / 8-symptom / 10-condition Bernoulli Naive Bayes
 * demo. The shipped model is an MLP neural network
 * (28 symptom inputs -> 64 ReLU -> 32 ReLU -> 20-condition softmax) trained
 * offline in pure NumPy by server/ml/train_symptom_model.py on the public
 * Disease Symptom Prediction dataset (Kaggle itachi9604, Training.csv:
 * 4,920 rows / 132 symptoms / 41 conditions). Because that dataset is
 * synthetic with heavy duplication (only 304 unique patterns), training used
 * deduplicated unique patterns only: 28 user-friendly symptoms x 20 common
 * conditions -> 2,400 rows -> 106 unique patterns, split 60/20/20 grouped by
 * pattern and stratified by condition (seed 42). Held-out test (n=25
 * patterns): MLP top-1 96% / top-3 100%, vs Bernoulli Naive Bayes 76% / 80%
 * and a 50/50 NB+MLP ensemble 92% / 100% (full table: server/ml/metrics.json).
 * The MLP won on validation, so it ships alone (ensemble weight for NB is 0;
 * NB parameters are still exported and computed here so the comparison model
 * stays runnable). Deployed weights were refit on all 106 unique patterns.
 *
 * Weights live in symptomModelWeights.json (plain JSON, no ML runtime).
 * Legacy symptom keys from the old UI (fever, diarrhea, body_pain) are
 * accepted as aliases so old clients keep working.
 *
 * This is a screening estimate for education, NOT a medical diagnosis.
 */
const WEIGHTS = require("./symptomModelWeights.json");

const SYMPTOMS = WEIGHTS.symptoms;
const CONDITIONS = WEIGHTS.conditions;
const LEGACY_ALIASES = WEIGHTS.legacy_aliases || {};
// Every key a client may send: current symptoms plus legacy aliases.
const ACCEPTED_KEYS = [...SYMPTOMS, ...Object.keys(LEGACY_ALIASES)];

/** Normalise an input object to a 0/1 vector in SYMPTOMS order. */
function toVector(input) {
  const flags = {};
  for (const [key, value] of Object.entries(input || {})) {
    const canonical = LEGACY_ALIASES[key] || key;
    if (SYMPTOMS.includes(canonical) && Number(value)) flags[canonical] = 1;
  }
  return SYMPTOMS.map((s) => flags[s] || 0);
}

function softmax(scores) {
  const max = Math.max(...scores);
  const exps = scores.map((s) => Math.exp(s - max));
  const sum = exps.reduce((acc, v) => acc + v, 0);
  return exps.map((v) => v / sum);
}

function naiveBayesProbabilities(x) {
  const { log_prior, log_p_present, log_p_absent } = WEIGHTS.naive_bayes;
  const scores = CONDITIONS.map((_, c) => {
    let score = log_prior[c];
    for (let i = 0; i < x.length; i += 1) {
      score += x[i] ? log_p_present[c][i] : log_p_absent[c][i];
    }
    return score;
  });
  return softmax(scores);
}

function denseRelu(x, W, b) {
  const out = new Array(b.length).fill(0);
  for (let j = 0; j < b.length; j += 1) {
    let sum = b[j];
    for (let i = 0; i < x.length; i += 1) sum += x[i] * W[i][j];
    out[j] = sum > 0 ? sum : 0;
  }
  return out;
}

function mlpProbabilities(x) {
  const { W1, b1, W2, b2, W3, b3 } = WEIGHTS.mlp;
  const h1 = denseRelu(x, W1, b1);
  const h2 = denseRelu(h1, W2, b2);
  const logits = b3.map((bias, j) => {
    let sum = bias;
    for (let i = 0; i < h2.length; i += 1) sum += h2[i] * W3[i][j];
    return sum;
  });
  return softmax(logits);
}

/**
 * Full probability distribution over all conditions (sums to 1).
 * Weighted combination of NB and MLP per the exported ensemble weights
 * (currently MLP only, chosen on validation accuracy).
 */
function predictProbabilities(input) {
  const x = toVector(input);
  const wNb = WEIGHTS.ensemble_weights.naive_bayes;
  const wMlp = WEIGHTS.ensemble_weights.mlp;
  const pMlp = wMlp ? mlpProbabilities(x) : null;
  const pNb = wNb ? naiveBayesProbabilities(x) : null;
  return CONDITIONS.map((disease, i) => ({
    disease,
    probability: (wMlp ? wMlp * pMlp[i] : 0) + (wNb ? wNb * pNb[i] : 0),
  })).sort((a, b) => b.probability - a.probability);
}

/**
 * @param {Object<string, number|boolean>} input symptom flags (0/1)
 * @returns {{disease: string, confidence: number}[]} top-3, confidence = %
 */
function predictSymptoms(input) {
  return predictProbabilities(input)
    .slice(0, 3)
    .map(({ disease, probability }) => ({
      disease,
      confidence: Math.round(probability * 10000) / 100,
    }));
}

const MODEL_INFO = {
  model: WEIGHTS.model_info.name,
  architecture: WEIGHTS.model_info.architecture,
  dataset: WEIGHTS.model_info.dataset,
  datasetSourceUrl: WEIGHTS.model_info.dataset_source_url,
  datasetRows: WEIGHTS.model_info.dataset_rows,
  subsetRows: WEIGHTS.model_info.subset_rows,
  uniquePatterns: WEIGHTS.model_info.unique_patterns,
  symptoms: SYMPTOMS,
  legacyAliases: LEGACY_ALIASES,
  conditions: CONDITIONS,
  heldOutTest: WEIGHTS.model_info.held_out_test,
  note: WEIGHTS.model_info.note,
};

module.exports = {
  SYMPTOMS,
  ACCEPTED_KEYS,
  CONDITIONS,
  predictSymptoms,
  predictProbabilities,
  MODEL_INFO,
};
