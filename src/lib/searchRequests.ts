// Fullscreen/auto-hide unmounts SearchWidget. Keep keyboard requests until it
// subscribes again, rather than losing a one-shot native event during wake-up.
export function createSearchRequests() {
  let pending = 0;
  let consumer: (() => void) | null = null;
  const flush = () => {
    while (pending > 0 && consumer) {
      pending--;
      consumer();
    }
  };
  return {
    request() { pending++; flush(); },
    subscribe(handler: () => void) {
      // Only one real Search widget owns the keyboard, even if the layout has duplicates.
      if (consumer) return () => {};
      consumer = handler;
      flush();
      return () => { if (consumer === handler) consumer = null; };
    },
  };
}

export const searchRequests = createSearchRequests();
