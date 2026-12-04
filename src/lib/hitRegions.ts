// Interactive-region bookkeeping for click-through overlay windows (dock + toast).
// Every registered element's bounding box (physical px) is sent to the backend, which toggles
// set_ignore_cursor_events as the cursor enters/leaves them. "Capture" mode makes the entire
// window interactive (drags, open context menus). "Hold" tells the auto-hide engine to keep the dock
// shown: a flyout / preview / menu is open or a text field has focus.

import { useEffect, type RefObject } from "react";
import { ipc, type HitRect } from "./ipc";

const elements = new Set<HTMLElement>();
const holdElements = new Set<HTMLElement>();
const captures = new Set<symbol>();
let lastSent = "";
let lastSentAt = 0;
let sending = false;
let queued = false;
let frame = 0;
let started = false;

function flush(): void {
  frame = 0;
  if (sending) {
    queued = true;
    return;
  }
  // CSS px: the backend maps them with the window's real client width, so a stale or zoomed
  // devicePixelRatio (dock moved to a screen with another scale) can no longer shift the right side.
  const rects: HitRect[] = [];
  for (const el of elements) {
    if (!el.isConnected) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    rects.push([r.left, r.top, r.width, r.height]);
  }
  const capture = captures.size > 0;
  const active = document.activeElement;
  // Only fields you type in hold the dock: a file / checkbox / colour input keeps focus after use (the image
  // frame's file picker did) and would keep an auto-hiding dock shown forever.
  const textInput = active instanceof HTMLInputElement && !["file", "checkbox", "radio", "button", "submit", "range", "color"].includes(active.type);
  const typing = document.hasFocus() && (textInput || active instanceof HTMLTextAreaElement);
  const hold = capture || typing || [...holdElements].some((el) => el.isConnected);
  const cssWidth = window.innerWidth;
  const key = JSON.stringify([rects, capture, hold, cssWidth]);
  if (key === lastSent && performance.now() - lastSentAt < 750) return;
  sending = true;
  void ipc.setHitRegions(rects, capture, hold, cssWidth).then(() => {
    lastSent = key;
    lastSentAt = performance.now();
  }).catch(() => {
    lastSent = "";
  }).finally(() => {
    sending = false;
    if (queued) {
      queued = false;
      scheduleHitFlush();
    }
  });
}

export function scheduleHitFlush(): void {
  if (!frame) frame = requestAnimationFrame(flush);
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  // Catch CSS transitions / layout shifts that no observer reports.
  // Not while the dock is slid away (DataHub sets data-hidden): nothing is interactive then.
  window.setInterval(() => document.documentElement.dataset.hidden !== "true" && scheduleHitFlush(), 250);
  window.addEventListener("resize", scheduleHitFlush);
  window.addEventListener("focusin", scheduleHitFlush);
  window.addEventListener("focusout", scheduleHitFlush);
  const releaseCaptures = () => {
    captures.clear();
    scheduleHitFlush();
  };
  window.addEventListener("blur", releaseCaptures);
  window.addEventListener("pagehide", releaseCaptures);
}

/** `hold`: while registered, the element keeps an auto-hiding dock shown (flyouts, previews). */
export function registerHitElement(el: HTMLElement, hold = false): () => void {
  ensureStarted();
  elements.add(el);
  if (hold) holdElements.add(el);
  const ro = new ResizeObserver(scheduleHitFlush);
  ro.observe(el);
  scheduleHitFlush();
  return () => {
    ro.disconnect();
    elements.delete(el);
    holdElements.delete(el);
    scheduleHitFlush();
  };
}

/** Make the whole window interactive until the returned release function is called. */
export function pushCapture(): () => void {
  ensureStarted();
  const token = Symbol("capture");
  captures.add(token);
  scheduleHitFlush();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    captures.delete(token);
    scheduleHitFlush();
  };
}

export function useHitRegion(ref: RefObject<HTMLElement | null>, enabled = true, hold = false): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    return registerHitElement(el, hold);
  }, [ref, enabled, hold]);
}

export function useCapture(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return pushCapture();
  }, [active]);
}
