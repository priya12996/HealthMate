import React, { useState } from "react";
import { PREDICT_URL } from "../config/api";

// 28 symptoms understood by the neural-network screening model
// (server/symptomModel.js; trained by server/ml/train_symptom_model.py on the
// public Disease Symptom Prediction dataset). Grouped for scanning.
const SYMPTOM_GROUPS = [
  {
    title: "General",
    symptoms: [
      ["high_fever", "High fever"],
      ["mild_fever", "Mild fever"],
      ["fatigue", "Fatigue / tiredness"],
      ["chills", "Chills / shivering"],
      ["sweating", "Sweating"],
      ["loss_of_appetite", "Loss of appetite"],
      ["weight_loss", "Weight loss"],
      ["weight_gain", "Weight gain"],
    ],
  },
  {
    title: "Head, nose & eyes",
    symptoms: [
      ["headache", "Headache"],
      ["dizziness", "Dizziness"],
      ["runny_nose", "Runny nose"],
      ["continuous_sneezing", "Continuous sneezing"],
    ],
  },
  {
    title: "Chest & breathing",
    symptoms: [
      ["cough", "Cough"],
      ["breathlessness", "Breathlessness"],
      ["chest_pain", "Chest pain"],
    ],
  },
  {
    title: "Stomach & digestion",
    symptoms: [
      ["nausea", "Nausea"],
      ["vomiting", "Vomiting"],
      ["diarrhoea", "Diarrhoea"],
      ["abdominal_pain", "Abdominal (stomach) pain"],
      ["acidity", "Acidity / heartburn"],
    ],
  },
  {
    title: "Body & skin",
    symptoms: [
      ["muscle_pain", "Muscle / body pain"],
      ["joint_pain", "Joint pain"],
      ["skin_rash", "Skin rash"],
      ["itching", "Itching"],
      ["yellowish_skin", "Yellowish skin / eyes"],
    ],
  },
  {
    title: "Urinary",
    symptoms: [
      ["burning_micturition", "Burning while urinating"],
      ["continuous_feel_of_urine", "Constant urge to urinate"],
      ["polyuria", "Frequent / excessive urination"],
    ],
  },
];

const ALL_SYMPTOMS = SYMPTOM_GROUPS.flatMap((g) => g.symptoms.map(([key]) => key));

// Curated general advice for a few common conditions only. No specific
// prescription medicines are recommended here; everything else gets generic
// "consult a doctor" advice.
const CONDITION_ADVICE = {
  "Common Cold": "Rest, drink warm fluids, and see a doctor if fever lasts more than 2–3 days.",
  "Allergy": "Avoid the likely allergen (dust, pollen, a new food/medicine) and consult a doctor if it keeps recurring.",
  "Migraine": "Rest in a dark, quiet room. Consult a doctor if headaches are frequent or severe.",
  "Dengue": "Stay well hydrated and get a blood test / see a doctor promptly — dengue needs medical monitoring. Avoid self-medicating.",
  "Gastroenteritis": "Sip ORS frequently to avoid dehydration and eat light food. See a doctor if you cannot keep fluids down.",
  "Typhoid": "Please consult a doctor — typhoid needs a confirmed test and prescribed treatment.",
  "Pneumonia": "See a doctor promptly — pneumonia needs medical examination and prescribed treatment.",
};

function SymptomChecker() {
  const [symptoms, setSymptoms] = useState(() =>
    Object.fromEntries(ALL_SYMPTOMS.map((key) => [key, 0]))
  );
  const [result, setResult] = useState([]);
  const [modelInfo, setModelInfo] = useState(null);
  const [loading, setLoading] = useState(false);

  const handleChange = (e) => {
    setSymptoms({ ...symptoms, [e.target.name]: e.target.checked ? 1 : 0 });
  };

  const countSymptoms = () =>
    Object.values(symptoms).filter((val) => val === 1).length;

  const hasEmergencySymptom = symptoms.chest_pain === 1 || symptoms.breathlessness === 1;

  const handleCheck = async () => {
    setLoading(true);
    setResult([]);
    try {
      const response = await fetch(PREDICT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(symptoms),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.error) {
        setResult([{ disease: "Error", confidence: data.error }]);
      } else if (data.predictions) {
        setResult(data.predictions);
        setModelInfo(data.modelInfo || null);
      }
    } catch (error) {
      setResult([{ disease: "Server Error", confidence: "Check backend" }]);
    }
    setLoading(false);
  };

  const handleReset = () => {
    setSymptoms(Object.fromEntries(ALL_SYMPTOMS.map((key) => [key, 0])));
    setResult([]);
    setModelInfo(null);
  };

  return (
    <div style={{
      display: "flex",
      justifyContent: "center",
      alignItems: "center",
      flexDirection: "column",
      margin: "30px auto",
      padding: "20px",
      maxWidth: "900px",
      width: "100%",
      boxSizing: "border-box",
      borderRadius: "15px",
      boxShadow: "0px 8px 20px rgba(0,0,0,0.2)",
      background: "#fff",
    }}>
      <h2 style={{ color: "#d81b60" }}>🩺 Smart Symptom Checker</h2>

      <p style={{ fontSize: "13px", color: "#555", textAlign: "center", margin: "4px 0" }}>
        Neural network (MLP 28→64→32→20) trained on 4,920 symptom records
        (106 unique patterns after deduplication) · held-out top-1 accuracy 96%
        · <strong>screening estimate, not a diagnosis</strong>
      </p>

      <div style={{
        margin: "10px 0",
        padding: "10px",
        background: "#fff3cd",
        borderRadius: "10px",
        fontSize: "14px",
      }}>
        ⚠️ This tool gives an educational screening estimate only — it is not a
        medical diagnosis. Always consult a qualified doctor.
      </div>

      <p style={{ fontSize: "14px", color: "#555" }}>
        Selected Symptoms: {countSymptoms()} / {ALL_SYMPTOMS.length}
      </p>

      {hasEmergencySymptom && (
        <div style={{
          margin: "10px 0",
          padding: "12px",
          background: "#fdecea",
          border: "1px solid #d32f2f",
          borderRadius: "10px",
          color: "#b71c1c",
          fontWeight: "bold",
        }}>
          🚨 Chest pain or breathlessness can be an emergency. Please call 112
          (India) or go to the nearest hospital emergency department right now
          instead of relying on this checker.
        </div>
      )}

      <div style={{ textAlign: "left", width: "100%" }}>
        {SYMPTOM_GROUPS.map((group) => (
          <fieldset key={group.title} style={{
            border: "1px solid #eee",
            borderRadius: "10px",
            margin: "10px 0",
            padding: "10px 14px",
          }}>
            <legend style={{ fontWeight: "bold", color: "#d81b60", padding: "0 6px" }}>
              {group.title}
            </legend>
            <div style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
              gap: "4px 16px",
            }}>
              {group.symptoms.map(([key, label]) => (
                <label key={key} style={{ display: "block", margin: "4px 0" }}>
                  <input
                    type="checkbox"
                    name={key}
                    checked={symptoms[key] === 1}
                    onChange={handleChange}
                  />
                  {" "}{label}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>

      <div style={{ marginTop: "15px" }}>
        <button
          onClick={handleCheck}
          disabled={loading || countSymptoms() === 0}
          style={{
            background: loading || countSymptoms() === 0 ? "gray" : "#d81b60",
            color: "white",
            border: "none",
            padding: "10px 20px",
            borderRadius: "6px",
            cursor: "pointer",
            marginRight: "10px",
          }}
        >
          {loading ? "Checking..." : "Check Symptoms"}
        </button>
        <button
          onClick={handleReset}
          style={{
            background: "#555",
            color: "white",
            border: "none",
            padding: "10px 20px",
            borderRadius: "6px",
            cursor: "pointer",
          }}
        >
          Reset
        </button>
      </div>

      {result.length > 0 && (
        <div style={{ marginTop: "20px", width: "100%" }}>
          <h3>🧠 Most likely conditions (screening estimate):</h3>
          {result.map((item, index) => {
            const confidenceValue = parseFloat(item.confidence);
            const advice = CONDITION_ADVICE[item.disease];
            return (
              <div key={index} style={{
                background: "#fce4ec",
                padding: "10px",
                borderRadius: "10px",
                marginBottom: "10px",
              }}>
                <strong>{index + 1}. {item.disease}</strong>
                <br />
                Model confidence: {item.confidence}%
                {Number.isFinite(confidenceValue) && (
                  <div style={{
                    marginTop: "6px",
                    background: "#ddd",
                    borderRadius: "5px",
                    overflow: "hidden",
                  }}>
                    <div style={{
                      width: `${Math.min(100, Math.max(0, confidenceValue))}%`,
                      background: "#d81b60",
                      color: "white",
                      fontSize: "12px",
                      padding: "2px",
                    }}>
                      {confidenceValue}%
                    </div>
                  </div>
                )}
                <br />
                📝 {advice || "Please consult a doctor for proper examination and advice."}
              </div>
            );
          })}

          <p style={{ fontSize: "13px", color: "#555" }}>
            Confidence is how strongly your selected symptoms match each
            condition in the training data — it is <strong>not</strong> the
            severity of illness. Low or spread-out confidence means the
            symptoms are ambiguous; a doctor's examination matters more.
          </p>

          {modelInfo && (
            <p style={{ fontSize: "12px", color: "#777" }}>
              Model: {modelInfo.model}. Dataset: {modelInfo.dataset} (
              {modelInfo.datasetRows} records, {modelInfo.uniquePatterns}{" "}
              unique patterns used). Held-out test top-1{" "}
              {Math.round(modelInfo.heldOutTest.top1 * 100)}%, top-3{" "}
              {Math.round(modelInfo.heldOutTest.top3 * 100)}% (n=
              {modelInfo.heldOutTest.n} patterns).
            </p>
          )}

          <div style={{
            marginTop: "15px",
            padding: "10px",
            background: "#e3f2fd",
            borderRadius: "10px",
          }}>
            💡 Stay hydrated, take rest, and consult a doctor if symptoms persist
            or worsen.
          </div>
          <div style={{
            marginTop: "10px",
            padding: "10px",
            background: "#fff3cd",
            borderRadius: "10px",
          }}>
            ⚠️ This is not a medical diagnosis. Always consult a doctor.
          </div>
        </div>
      )}
    </div>
  );
}

export default SymptomChecker;
