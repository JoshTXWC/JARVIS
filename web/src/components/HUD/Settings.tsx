/**
 * BareHands Desktop settings — tracking + overlay dictation.
 */
import DesktopControlSettings from "./DesktopControlSettings";

export default function Settings() {
  return (
    <div className="space-y-6">
      <p className="text-[13px] leading-relaxed text-jarvis-ice/70">
        Point with your index finger to move the cursor on any window. The orb listens in the
        background and wakes when you say Hey JARVIS, then types what you say into the focused field.
      </p>

      <Section title="BareHands">
        <DesktopControlSettings />
      </Section>

      <Section title="Voice">
        <p className="text-xs leading-relaxed text-jarvis-ice/70">
          The orb is always listening. It stays still until you say Hey JARVIS, then it animates
          and types the rest of the sentence into whatever text field is focused. It goes quiet
          again after a short pause.
        </p>
      </Section>

      <Section title="Shortcuts">
        <ul className="space-y-1.5 text-xs text-jarvis-ice/70">
          <li><kbd className="text-jarvis-ice/90">Ctrl+Shift+Space</kbd> — show / hide settings</li>
          <li><kbd className="text-jarvis-ice/90">Ctrl+Shift+Alt+M</kbd> — toggle BareHands desktop</li>
          <li><kbd className="text-jarvis-ice/90">Ctrl+Shift+Alt+P</kbd> — pause / resume</li>
          <li><kbd className="text-jarvis-ice/90">Ctrl+Shift+Alt+Esc</kbd> — emergency stop</li>
        </ul>
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium text-jarvis-ice">{title}</h3>
      {children}
    </section>
  );
}
