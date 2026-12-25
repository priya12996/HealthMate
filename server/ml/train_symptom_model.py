#!/usr/bin/env python3
"""Train HealthMate's symptom -> condition classifier (pure NumPy, CPU-light).

Dataset
-------
Public "Disease Symptom Prediction" dataset (Kaggle: itachi9604/disease-symptom-
description-dataset), Training.csv: 4,920 rows, 132 binary symptom columns,
41 conditions (120 rows each). Downloaded from the free no-account GitHub
mirror below; the CSV itself is NOT committed to this repo (licence unclear),
only this script, the exported weights and metrics.json are.

    https://raw.githubusercontent.com/itachi9604/healthcare-chatbot/master/Data/Training.csv

Honest limitations of that dataset: it is synthetic/template-like (each
condition has a fixed symptom set and rows are near-copies with a symptom or
two dropped), so the 4,920 rows contain only 304 unique symptom patterns.
Training/testing on raw rows would leak duplicates across the split and
report inflated accuracy. We therefore deduplicate to unique patterns FIRST
and split those, grouped by pattern and stratified by condition.

Scope chosen for a checkbox UI (documented, not cherry-picked for accuracy):
* 28 user-friendly symptoms (see SYMPTOMS), including the previous 8 mapped
  as fever->high_fever, diarrhea->diarrhoea, body_pain->muscle_pain, and
  cough/headache/fatigue/nausea/vomiting unchanged.
* 20 common, symptom-presenting conditions (see CONDITIONS). Excluded:
  emergencies and conditions that need lab tests or whose defining signs are
  not in the 28-symptom set (e.g. Heart attack, Paralysis, AIDS, Hepatitis
  B/C/D/E, Arthritis) -- a checkbox tool must not pretend to screen those.
After this subsetting: 2,400 rows -> 106 unique (pattern, label) pairs,
no pattern carries two labels.

Models compared on the same held-out split (seed 42, 60/20/20 of unique
patterns, grouped by pattern, stratified by condition):
  (a) Bernoulli Naive Bayes (the previous production algorithm, alpha=1)
  (b) MLP neural network 28 -> 64 ReLU (dropout 0.3) -> 32 ReLU (dropout
      0.2) -> 20 softmax; Adam lr=0.005, weight decay 1e-4, batch 32,
      label smoothing 0.05, early stopping on validation loss (patience 40,
      max 400 epochs). Mild symptom-dropout augmentation (each present
      symptom kept with p=0.85 per batch) because real users tick a subset
      of their symptoms; this was chosen on validation loss + partial-input
      robustness, not on the test set.
  (c) 50/50 probability-average ensemble of (a) and (b).
The shipped model is the validation winner; the ensemble ships only if it
measurably wins. After evaluation, the shipped model is refit on ALL 106
unique patterns (MLP for the early-stopped epoch count), so held-out metrics
describe the procedure, and the deployed weights see slightly more data.

Outputs: server/symptomModelWeights.json (MLP + NB parameters, plain JSON so
server/symptomModel.js can run inference with no ML runtime) and
server/ml/metrics.json.

Usage:  python3 server/ml/train_symptom_model.py [--csv path/to/Training.csv]
Requires only NumPy.
"""
import argparse
import csv
import json
import os
import sys
import urllib.request
from collections import Counter, defaultdict

import numpy as np

SOURCE_URL = ("https://raw.githubusercontent.com/itachi9604/healthcare-chatbot/"
              "master/Data/Training.csv")
SEED = 42

SYMPTOMS = [
    "high_fever", "mild_fever", "cough", "headache", "fatigue", "nausea",
    "vomiting", "diarrhoea", "muscle_pain", "joint_pain", "chills",
    "sweating", "breathlessness", "chest_pain", "abdominal_pain", "acidity",
    "loss_of_appetite", "weight_loss", "weight_gain", "skin_rash", "itching",
    "runny_nose", "continuous_sneezing", "dizziness", "burning_micturition",
    "continuous_feel_of_urine", "polyuria", "yellowish_skin",
]
# Previous 8 UI symptoms -> dataset columns (kept as API aliases in JS).
LEGACY_ALIASES = {"fever": "high_fever", "diarrhea": "diarrhoea",
                  "body_pain": "muscle_pain"}
CONDITIONS = [
    "Allergy", "Bronchial Asthma", "Chicken pox", "Common Cold", "Dengue",
    "Diabetes", "Fungal infection", "GERD", "Gastroenteritis",
    "Hyperthyroidism", "Hypertension", "Hypothyroidism", "Jaundice",
    "Malaria", "Migraine", "Peptic ulcer diseae", "Pneumonia", "Typhoid",
    "Tuberculosis", "Urinary tract infection",
]
# Dataset label -> display name (fixes the dataset's own typo/trailing spaces).
DISPLAY_NAMES = {"Peptic ulcer diseae": "Peptic ulcer disease"}

MLP_HYPER = dict(hidden=[64, 32], dropout=[0.3, 0.2], lr=0.005,
                 weight_decay=1e-4, batch_size=32, label_smoothing=0.05,
                 symptom_keep_prob=0.85, max_epochs=400, patience=40,
                 optimizer="Adam(beta1=0.9,beta2=0.999,eps=1e-8)")


def load_pairs(csv_path):
    with open(csv_path, newline="", encoding="utf-8") as fh:
        rows = list(csv.reader(fh))
    header = rows[0]
    data = [r for r in rows[1:] if len(r) == len(header)]
    assert header[-1] == "prognosis", header[-1]
    missing = [s for s in SYMPTOMS if s not in header]
    assert not missing, f"symptom columns missing from dataset: {missing}"
    idx = {s: header.index(s) for s in SYMPTOMS}
    pairs, subset_rows = set(), 0
    for row in data:
        label = row[-1].strip()
        if label not in CONDITIONS:
            continue
        subset_rows += 1
        pairs.add((tuple(int(row[idx[s]]) for s in SYMPTOMS), label))
    stats = dict(source_rows=len(data), source_symptom_columns=len(header) - 1,
                 source_conditions=len({r[-1].strip() for r in data}),
                 source_unique_patterns=len({tuple(r[:-1]) for r in data}),
                 subset_rows=subset_rows, unique_pairs=len(pairs))
    return sorted(pairs), stats


def grouped_stratified_split(pairs, seed=SEED):
    """Split unique patterns 60/20/20, grouped by pattern (a pattern with
    conflicting labels can never straddle splits), stratified by condition."""
    rng = np.random.default_rng(seed)
    pattern_rows = defaultdict(list)
    for i, (pattern, _label) in enumerate(pairs):
        pattern_rows[pattern].append(i)
    by_label = defaultdict(list)
    for pattern, idxs in pattern_rows.items():
        by_label[pairs[idxs[0]][1]].append(pattern)
    train, val, test = [], [], []
    for _label, patterns in sorted(by_label.items()):
        patterns = list(patterns)
        rng.shuffle(patterns)
        n_test = max(1, round(len(patterns) * 0.2))
        n_val = max(1, round(len(patterns) * 0.2))
        for p in patterns[:n_test]:
            test += pattern_rows[p]
        for p in patterns[n_test:n_test + n_val]:
            val += pattern_rows[p]
        for p in patterns[n_test + n_val:]:
            train += pattern_rows[p]
    return np.array(train), np.array(val), np.array(test)


# ---------------------------------------------------------- Naive Bayes
def nb_fit(X, y, n_classes, alpha=1.0):
    log_prior = np.zeros(n_classes)
    log_p = np.zeros((n_classes, X.shape[1]))
    log_1mp = np.zeros_like(log_p)
    for c in range(n_classes):
        Xc = X[y == c]
        log_prior[c] = np.log(len(Xc) / len(X))
        p = (Xc.sum(0) + alpha) / (len(Xc) + 2 * alpha)
        log_p[c], log_1mp[c] = np.log(p), np.log(1 - p)
    return log_prior, log_p, log_1mp


def nb_predict(model, X):
    log_prior, log_p, log_1mp = model
    scores = log_prior + X @ log_p.T + (1 - X) @ log_1mp.T
    scores -= scores.max(1, keepdims=True)
    exp = np.exp(scores)
    return exp / exp.sum(1, keepdims=True)


# ------------------------------------------------------------------ MLP
class MLP:
    def __init__(self, n_in, n_classes, seed=SEED):
        rng = np.random.default_rng(seed)
        h1, h2 = MLP_HYPER["hidden"]
        self.W1 = rng.normal(0, np.sqrt(2 / n_in), (n_in, h1))
        self.b1 = np.zeros(h1)
        self.W2 = rng.normal(0, np.sqrt(2 / h1), (h1, h2))
        self.b2 = np.zeros(h2)
        self.W3 = rng.normal(0, np.sqrt(2 / h2), (h2, n_classes))
        self.b3 = np.zeros(n_classes)

    def params(self):
        return [self.W1, self.b1, self.W2, self.b2, self.W3, self.b3]

    def forward(self, X, train=False, rng=None):
        d1, d2 = MLP_HYPER["dropout"]
        z1 = X @ self.W1 + self.b1
        a1 = np.maximum(0, z1)
        m1 = None
        if train:
            m1 = (rng.random(a1.shape) >= d1) / (1 - d1)
            a1 = a1 * m1
        z2 = a1 @ self.W2 + self.b2
        a2 = np.maximum(0, z2)
        m2 = None
        if train:
            m2 = (rng.random(a2.shape) >= d2) / (1 - d2)
            a2 = a2 * m2
        z3 = a2 @ self.W3 + self.b3
        z3 = z3 - z3.max(1, keepdims=True)
        exp = np.exp(z3)
        return exp / exp.sum(1, keepdims=True), (X, z1, a1, m1, z2, a2, m2)

    def predict(self, X):
        return self.forward(X)[0]


def train_mlp(X_train, y_train, X_val=None, y_val=None, fixed_epochs=None,
              seed=SEED):
    """Adam + cross-entropy (label-smoothed). With a validation set, early
    stops on val loss and restores the best weights; otherwise trains for
    fixed_epochs (used for the final refit on all unique patterns)."""
    rng = np.random.default_rng(seed)
    net = MLP(X_train.shape[1], int(y_train.max()) + 1, seed=seed)
    params = net.params()
    m = [np.zeros_like(p) for p in params]
    v = [np.zeros_like(p) for p in params]
    n_classes = params[-1].shape[0]
    lr, wd = MLP_HYPER["lr"], MLP_HYPER["weight_decay"]
    bs, smooth = MLP_HYPER["batch_size"], MLP_HYPER["label_smoothing"]
    keep = MLP_HYPER["symptom_keep_prob"]
    max_epochs = fixed_epochs or MLP_HYPER["max_epochs"]
    best = (np.inf, None, -1)
    bad_epochs = 0
    step = 0
    for epoch in range(max_epochs):
        perm = rng.permutation(len(X_train))
        for start in range(0, len(X_train), bs):
            idx = perm[start:start + bs]
            Xb, yb = X_train[idx].copy(), y_train[idx]
            if keep < 1.0:  # symptom-dropout augmentation, never empty
                Xb = Xb * (rng.random(Xb.shape) < keep)
                for i in np.where(Xb.sum(1) == 0)[0]:
                    present = np.where(X_train[idx[i]] > 0)[0]
                    if len(present):
                        Xb[i, rng.choice(present)] = 1
            P, (X0, z1, a1, m1, z2, a2, m2) = net.forward(Xb, train=True, rng=rng)
            Y = np.full_like(P, smooth / (n_classes - 1))
            Y[np.arange(len(yb)), yb] = 1 - smooth
            dz3 = (P - Y) / len(yb)
            grads = [None] * 6
            grads[4] = a2.T @ dz3 + wd * net.W3
            grads[5] = dz3.sum(0)
            da2 = dz3 @ net.W3.T
            if m2 is not None:
                da2 = da2 * m2
            dz2 = da2 * (z2 > 0)
            grads[2] = a1.T @ dz2 + wd * net.W2
            grads[3] = dz2.sum(0)
            da1 = dz2 @ net.W2.T
            if m1 is not None:
                da1 = da1 * m1
            dz1 = da1 * (z1 > 0)
            grads[0] = X0.T @ dz1 + wd * net.W1
            grads[1] = dz1.sum(0)
            step += 1
            for i in range(6):
                m[i] = 0.9 * m[i] + 0.1 * grads[i]
                v[i] = 0.999 * v[i] + 0.001 * grads[i] ** 2
                m_hat = m[i] / (1 - 0.9 ** step)
                v_hat = v[i] / (1 - 0.999 ** step)
                params[i] -= lr * m_hat / (np.sqrt(v_hat) + 1e-8)
        if X_val is not None:
            Pv = net.predict(X_val)
            val_loss = -np.mean(np.log(np.clip(
                Pv[np.arange(len(y_val)), y_val], 1e-12, 1)))
            if val_loss < best[0] - 1e-4:
                best = (val_loss, [p.copy() for p in params], epoch)
                bad_epochs = 0
            else:
                bad_epochs += 1
                if bad_epochs >= MLP_HYPER["patience"]:
                    break
    if X_val is not None and best[1] is not None:
        for p, bp in zip(params, best[1]):
            p[...] = bp
        return net, best[2] + 1, float(best[0])
    return net, max_epochs, None


def topk_metrics(P, y):
    order = np.argsort(-P, axis=1)
    return {
        "top1": round(float(np.mean(order[:, 0] == y)), 4),
        "top3": round(float(np.mean(
            [y[i] in order[i, :3] for i in range(len(y))])), 4),
        "n": int(len(y)),
    }


def partial_input_metrics(predict_fn, X, y, keep=0.5, trials=20, seed=7):
    """Robustness check: users tick only some symptoms. Randomly keep half
    of each validation pattern's symptoms and re-score (fixed seed)."""
    rng = np.random.default_rng(seed)
    top1, top3 = [], []
    for _ in range(trials):
        Xp = X * (rng.random(X.shape) < keep)
        for i in np.where(Xp.sum(1) == 0)[0]:
            present = np.where(X[i] > 0)[0]
            if len(present):
                Xp[i, rng.choice(present)] = 1
        met = topk_metrics(predict_fn(Xp), y)
        top1.append(met["top1"])
        top3.append(met["top3"])
    return {"keep_prob": keep, "trials": trials,
            "top1": round(float(np.mean(top1)), 4),
            "top3": round(float(np.mean(top3)), 4)}


def rounded(array):
    return [[round(float(v), 6) for v in row] for row in np.atleast_2d(array)] \
        if np.ndim(array) > 1 else [round(float(v), 6) for v in array]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--csv", default=None,
                        help="path to Training.csv (downloaded if omitted)")
    args = parser.parse_args()
    csv_path = args.csv
    if not csv_path:
        csv_path = "/tmp/healthmate-symptom-Training.csv"
        print(f"downloading {SOURCE_URL} -> {csv_path}")
        urllib.request.urlretrieve(SOURCE_URL, csv_path)

    pairs, stats = load_pairs(csv_path)
    labels = sorted(CONDITIONS)
    label_index = {label: i for i, label in enumerate(labels)}
    X = np.array([p for p, _ in pairs], dtype=np.float64)
    y = np.array([label_index[label] for _, label in pairs])
    pattern_labels = defaultdict(set)
    for pattern, label in pairs:
        pattern_labels[pattern].add(label)
    stats["unique_patterns"] = len(pattern_labels)
    stats["conflicting_patterns"] = sum(
        1 for v in pattern_labels.values() if len(v) > 1)
    stats["patterns_per_condition"] = dict(sorted(Counter(
        label for _, label in pairs).items()))
    print("dataset:", json.dumps(stats, indent=2))

    train_idx, val_idx, test_idx = grouped_stratified_split(pairs)
    print(f"split (unique patterns): train={len(train_idx)} "
          f"val={len(val_idx)} test={len(test_idx)}")

    nb = nb_fit(X[train_idx], y[train_idx], len(labels))
    mlp, best_epochs, best_val_loss = train_mlp(
        X[train_idx], y[train_idx], X[val_idx], y[val_idx])
    print(f"MLP early stopping: best epoch {best_epochs}, "
          f"val loss {best_val_loss:.4f}")

    predictors = {
        "bernoulli_naive_bayes": lambda q: nb_predict(nb, q),
        "mlp": mlp.predict,
        "ensemble_nb_mlp_50_50": lambda q: (
            nb_predict(nb, q) + mlp.predict(q)) / 2,
    }
    results = {}
    for name, predict in predictors.items():
        results[name] = {
            "validation": topk_metrics(predict(X[val_idx]), y[val_idx]),
            "test": topk_metrics(predict(X[test_idx]), y[test_idx]),
            "validation_partial_input": partial_input_metrics(
                predict, X[val_idx], y[val_idx]),
        }
        print(name, json.dumps(results[name]))

    # Ship the validation winner (top-1, then top-3); ensemble only if it wins.
    def val_key(name):
        v = results[name]["validation"]
        return (v["top1"], v["top3"])
    shipped = max(results, key=val_key)
    print("shipped model (validation winner):", shipped)

    # Refit on ALL unique patterns for deployment.
    nb_all = nb_fit(X, y, len(labels))
    mlp_all, _, _ = train_mlp(X, y, fixed_epochs=best_epochs)
    weights_nb, weights_mlp = (
        (0.5, 0.5) if shipped == "ensemble_nb_mlp_50_50"
        else (1.0, 0.0) if shipped == "bernoulli_naive_bayes"
        else (0.0, 1.0))

    here = os.path.dirname(os.path.abspath(__file__))
    display_labels = [DISPLAY_NAMES.get(label, label) for label in labels]
    model_info = {
        "name": ("MLP neural network (28 inputs -> 64 ReLU -> 32 ReLU -> "
                 "20 softmax), selected over Bernoulli Naive Bayes and a "
                 "50/50 NB+MLP ensemble on validation accuracy"
                 if shipped == "mlp" else shipped),
        "shipped": shipped,
        "architecture": "28 -> 64 (ReLU, dropout 0.3) -> 32 (ReLU, dropout 0.2) -> 20 (softmax)",
        "dataset": "Disease Symptom Prediction (Kaggle itachi9604), Training.csv",
        "dataset_source_url": SOURCE_URL,
        "dataset_rows": stats["source_rows"],
        "subset_rows": stats["subset_rows"],
        "unique_patterns": stats["unique_patterns"],
        "symptoms": SYMPTOMS,
        "conditions": display_labels,
        "held_out_test": results[shipped]["test"],
        "note": ("Screening estimate only, not a diagnosis. Dataset is "
                 "synthetic/template-like with heavy duplication "
                 f"({stats['source_rows']} rows, "
                 f"{stats['source_unique_patterns']} unique patterns); "
                 "metrics are on deduplicated held-out patterns."),
    }
    weights = {
        "model_info": model_info,
        "symptoms": SYMPTOMS,
        "legacy_aliases": LEGACY_ALIASES,
        "conditions": display_labels,
        "ensemble_weights": {"naive_bayes": weights_nb, "mlp": weights_mlp},
        "naive_bayes": {
            "log_prior": rounded(nb_all[0]),
            "log_p_present": rounded(nb_all[1]),
            "log_p_absent": rounded(nb_all[2]),
        },
        "mlp": {
            "W1": rounded(mlp_all.W1), "b1": rounded(mlp_all.b1),
            "W2": rounded(mlp_all.W2), "b2": rounded(mlp_all.b2),
            "W3": rounded(mlp_all.W3), "b3": rounded(mlp_all.b3),
        },
    }
    weights_path = os.path.join(here, "..", "symptomModelWeights.json")
    with open(weights_path, "w", encoding="utf-8") as fh:
        json.dump(weights, fh)
    print("wrote", weights_path, os.path.getsize(weights_path), "bytes")

    metrics = {
        "dataset": stats,
        "dataset_source_url": SOURCE_URL,
        "symptoms": SYMPTOMS,
        "legacy_aliases": LEGACY_ALIASES,
        "conditions": display_labels,
        "excluded_conditions_reason": (
            "Emergencies / lab-test conditions / defining signs outside the "
            "28-symptom checkbox set (Heart attack, Paralysis, AIDS, "
            "Hepatitis B/C/D/E, Arthritis, etc.)"),
        "split": {"seed": SEED, "method": "grouped by unique pattern, "
                  "stratified by condition, 60/20/20",
                  "train": int(len(train_idx)), "validation": int(len(val_idx)),
                  "test": int(len(test_idx))},
        "mlp_hyperparameters": MLP_HYPER,
        "mlp_best_epoch": best_epochs,
        "mlp_best_validation_loss": round(best_val_loss, 4),
        "results": results,
        "shipped_model": shipped,
        "shipped_refit": "refit on all unique patterns "
                         f"({stats['unique_patterns']}) for "
                         f"{best_epochs} epochs (MLP) after evaluation",
    }
    metrics_path = os.path.join(here, "metrics.json")
    with open(metrics_path, "w", encoding="utf-8") as fh:
        json.dump(metrics, fh, indent=2)
    print("wrote", metrics_path)


if __name__ == "__main__":
    sys.exit(main())
