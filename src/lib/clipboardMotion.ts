/** Cancelled closes must never hide a panel that was reopened during its exit. */
export function clipboardMotion(panel: HTMLElement, hide: () => Promise<void>, reduced: () => boolean) {
  let animation: Animation | undefined;
  let generation = 0;
  let closing = false;
  const play = (frames: Keyframe[], duration: number) => {
    animation?.cancel();
    animation = panel.animate(frames, { duration: reduced() ? 0 : duration, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "both" });
    return animation.finished.catch(() => undefined);
  };
  return {
    async show() {
      const current = ++generation;
      closing = false;
      await play([{ opacity: 0, transform: "translate3d(12px,0,0)" }, { opacity: 1, transform: "translate3d(0,0,0)" }], 180);
      return current === generation;
    },
    async close() {
      if (closing) return;
      closing = true;
      const current = ++generation;
      await play([{ opacity: 1 }, { opacity: 0 }], 100);
      if (current === generation) await hide();
    },
    dispose() { ++generation; animation?.cancel(); },
  };
}
