import { AnimatePresence, motion } from "framer-motion";
import { useEffect } from "react";
import { useStore } from "../../lib/store";
import JarvisLogo from "../Brand/JarvisLogo";

export default function BootSequence() {
  const booted = useStore((s) => s.booted);
  const setBooted = useStore((s) => s.setBooted);

  useEffect(() => {
    if (booted) return;
    const t = setTimeout(() => setBooted(true), 700);
    return () => clearTimeout(t);
  }, [booted, setBooted]);

  return (
    <AnimatePresence>
      {!booted && (
        <motion.div
          initial={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.35 }}
          className="fixed inset-0 z-[1000] flex items-center justify-center bg-background"
        >
          <div className="text-center space-y-5">
            <motion.div
              initial={{ opacity: 0.7, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.45 }}
              className="mx-auto grid place-items-center"
            >
              <JarvisLogo size={72} />
            </motion.div>
            <div className="text-[15px] font-medium tracking-wide text-foreground">
              J.A.R.V.I.S.
            </div>
            <div className="text-[12px] text-muted-foreground">Starting…</div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
