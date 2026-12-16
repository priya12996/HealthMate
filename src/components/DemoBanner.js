import React, { useEffect, useState } from "react";
import { API_URL } from "../config/api";

// Shows a clear banner when the backend is in demo mode (no MongoDB —
// appointments live in memory and reset), or unreachable. Also carries the
// not-medical-advice disclaimer. Follows the NavBar EN/हिंदी toggle.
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

export default function DemoBanner() {
  const [state, setState] = useState(null); // null | "demo" | "offline" | "live"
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
    fetch(`${API_URL}/api/health`)
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) setState(data.demoMode ? "demo" : "live");
      })
      .catch(() => {
        if (!cancelled) setState("offline");
      });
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
