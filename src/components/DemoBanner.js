import React, { useEffect, useState } from "react";
import { API_URL } from "../config/api";

// Shows a clear banner when the backend is in demo mode (no MongoDB —
// appointments live in memory and reset), or genuinely unreachable. Also
// carries the not-medical-advice disclaimer. Follows the NavBar EN/हिंदी
// toggle.
//
// "Backend not reachable" is shown ONLY after the health check actually
// fails (non-200, non-JSON, or network error) on a retry too — a single
// cold-start hiccup must not flash a scary banner. While checking, and when
// the backend is live with a database, nothing is rendered.
const TEXT = {
  en: {
    demo: "🧪 Demo mode: no database connected — appointments are stored in memory only and reset on restart. Symptom checker is an educational demo model.",
    offline: "⚠️ Backend not reachable right now — appointments, hospitals, chat and symptom checker may not work.",
    disclaimer: "Not medical advice — please consult a qualified doctor.",
  },
  hi: {
    demo: "🧪 डेमो मोड: डेटाबेस जुड़ा नहीं है — अपॉइंटमेंट केवल मेमोरी में रहते हैं और रीस्टार्ट पर रीसेट हो जाते हैं। सिम्पटम चेकर एक शैक्षणिक डेमो मॉडल है।",
    offline: "⚠️ बैकएंड अभी उपलब्ध नहीं है — अपॉइंटमेंट, अस्पताल, चैट और सिम्पटम चेकर काम नहीं कर सकते।",
    disclaimer: "यह चिकित्सा सलाह नहीं है — कृपया योग्य डॉक्टर से परामर्श करें।",
  },
};

async function fetchHealth() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const r = await fetch(`${API_URL}/api/health`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!r.ok) throw new Error(`health HTTP ${r.status}`);
    const data = await r.json(); // throws if SPA HTML came back instead
    if (!data || data.status !== "ok") throw new Error("unexpected health payload");
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export default function DemoBanner() {
  const [state, setState] = useState(null); // null=checking | "demo" | "offline" | "live"
  const [lang, setLang] = useState(
    () => localStorage.getItem("healthmate-lang") || "en"
  );

  useEffect(() => {
    const onLang = (e) => setLang(e.detail || "en");
    window.addEventListener("healthmate-lang", onLang);
    return () => window.removeEventListener("healthmate-lang", onLang);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const data = await fetchHealth();
          if (!cancelled) setState(data.demoMode ? "demo" : "live");
          return;
        } catch (_) {
          if (attempt === 0) {
            // One retry after a short pause (serverless cold start).
            await new Promise((resolve) => setTimeout(resolve, 2000));
          }
        }
      }
      if (!cancelled) setState("offline");
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!state || state === "live") return null;
  const t = TEXT[lang] || TEXT.en;
  return (
    <div
      role="status"
      style={{
        background: state === "demo" ? "#fff3cd" : "#f8d7da",
        color: "#664d03",
        padding: "8px 16px",
        textAlign: "center",
        fontSize: "14px",
        borderBottom: "1px solid #e6dbb9",
      }}
    >
      {state === "demo" ? t.demo : t.offline} <strong>{t.disclaimer}</strong>
    </div>
  );
}
