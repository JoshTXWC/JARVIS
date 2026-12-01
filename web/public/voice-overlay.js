(function () {
  const chip = document.getElementById("chip");
  const label = document.getElementById("label");
  const text = document.getElementById("text");
  const orb = document.getElementById("orb");
  const stopBtn = document.getElementById("stop");
  const expandBtn = document.getElementById("expand");

  const api = window.jarvisVoiceOverlay;
  if (!api) return;

  api.onState((state) => {
    const active = !!(state && state.active);
    chip.classList.toggle("hidden", !active);
    if (!active) return;

    const mode = state.orbState || "listening";
    label.textContent =
      mode === "speaking"
        ? "Speaking"
        : mode === "thinking" || mode === "executing"
          ? "Working"
          : mode === "listening"
            ? "Listening"
            : "Voice";

    text.textContent = (state.transcript || "").trim() || "Hey JARVIS is active…";
    orb.classList.toggle("speaking", mode === "speaking");
    orb.classList.toggle("thinking", mode === "thinking" || mode === "executing");
  });

  stopBtn.addEventListener("click", () => api.send("stop"));
  expandBtn.addEventListener("click", () => api.send("expand"));
})();
