import { useEffect, useRef, useState } from "react";
import { errorMessage, ipc } from "./ipc";
import type { MediaState } from "../types/winglass";

/** Immediate visual feedback, reconciled with the actual player or rolled back on failure. */
export function useTransport(media: MediaState, onError: (message: string) => void) {
  const [pending, setPending] = useState<boolean | null>(null);
  const desired = useRef<boolean | null>(null);
  const sequence = useRef(0);
  const queue = useRef(Promise.resolve());
  const timer = useRef(0);
  const actual = media.status === "Playing";
  useEffect(() => {
    if (pending === actual) {
      desired.current = null;
      setPending(null);
      window.clearTimeout(timer.current);
    }
  }, [actual, pending]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => { desired.current = null; setPending(null); }, [media.sourceApp, media.title]);
  const run = (action: "toggle" | "next" | "previous") => {
    const id = ++sequence.current;
    let command: "play" | "pause" | "next" | "previous" = action === "toggle" ? "play" : action;
    if (action === "toggle") {
      const next = !(desired.current ?? actual);
      desired.current = next;
      setPending(next);
      command = next ? "play" : "pause";
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => { desired.current = null; setPending(null); }, 2000);
    }
    queue.current = queue.current.then(() => ipc.mediaCommand(command)).catch((error) => {
      if (sequence.current === id) { desired.current = null; setPending(null); onError(errorMessage(error)); }
    });
  };
  return { playing: pending ?? actual, run };
}
