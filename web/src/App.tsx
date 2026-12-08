import { useEffect, useMemo } from "react";
import DesktopShell from "./components/Desktop/DesktopShell";
import FloatShell from "./components/Desktop/FloatShell";

function surfaceFromUrl(): "settings" | "float" {
  try {
    const q = new URLSearchParams(window.location.search);
    return q.get("surface") === "float" ? "float" : "settings";
  } catch {
    return "settings";
  }
}

export default function App() {
  const surface = useMemo(() => surfaceFromUrl(), []);

  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    if (surface === "float") {
      html.classList.add("jarvis-float-surface");
      body.classList.add("jarvis-float-surface");
      body.style.background = "transparent";
      html.style.background = "transparent";
      return () => {
        html.classList.remove("jarvis-float-surface");
        body.classList.remove("jarvis-float-surface");
        body.style.background = "";
        html.style.background = "";
      };
    }
    document.title = "JARVIS BareHands";
  }, [surface]);

  if (surface === "float") {
    return (
      <div className="h-screen w-screen overflow-hidden bg-transparent">
        <FloatShell />
      </div>
    );
  }

  return <DesktopShell />;
}
