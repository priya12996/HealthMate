"""
RETIRED — do not run.

This was the Flask ML service (POST /predict, RandomForest + LogisticRegression
over dataset.csv). It has been consolidated into the single Express backend:
the same dataset now powers a Bernoulli Naive Bayes model in
server/symptomModel.js, served at POST /api/predict (and legacy /predict).

Kept as a stub only so old links/bookmarks explain themselves. dataset.csv
remains the source data for the JS model.
"""
raise SystemExit(
    "server/app.py is retired: symptom prediction now runs in the Express "
    "backend (server/symptomModel.js). Start it with: npm run server"
)
