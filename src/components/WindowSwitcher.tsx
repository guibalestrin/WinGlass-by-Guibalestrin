import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppIcon } from "./AppIcon";
import { ipc, subscribe, type SwitcherState } from "../lib/ipc";
import { useI18n } from "../i18n";

const EMPTY: SwitcherState = { active: false, selected: 0, windows: [] };

const GAP = 10;
/** Card chrome around the preview: paddings, border and the title row. */
const CARD_EXTRA = 60;

/** A grid where every window stays put and only the highlight moves: the largest card that shows
 *  them all at once, else the smallest one with vertical scrolling. */
function gridFor(count: number, width: number, height: number) {
  const room = width - 64;
  const tall = height - 120;
  let fit = { card: 132, preview: 74, columns: 1 };
  for (const [card, preview] of [[212, 126], [180, 104], [156, 88], [132, 74]]) {
    const max = Math.max(1, Math.floor((room + GAP) / (card + GAP)));
    fit = { card, preview, columns: Math.max(1, Math.min(count, max)) };
    if (Math.ceil(count / max) * (preview + CARD_EXTRA + GAP) <= tall) break;
  }
  return fit;
}

export function WindowSwitcher() {
  const [state, setState] = useState<SwitcherState>(EMPTY);
  const root = useRef<HTMLDivElement | null>(null);
  const previews = useRef(new Map<number, HTMLDivElement>());
  const { t } = useI18n();
  /** The window list the native thumbnails were last placed for ("" = none on screen). */
  const placed = useRef("");
  const scrollTop = useRef(0);
  const listed = state.windows.map((w) => w.hwnd).join();
  const grid = gridFor(state.windows.length, window.innerWidth, window.innerHeight);
  useEffect(() => {
    if (state.active) void ipc.switcherColumns(grid.columns).catch(() => undefined);
  }, [state.active, grid.columns]);
  useEffect(() => {
    const off = subscribe("switcher:state", setState);
    void ipc.switcherState().then(setState).catch(() => undefined);
    return off;
  }, []);
  useLayoutEffect(() => {
    if (!state.active) return;
    return () => {
      placed.current = "";
      void ipc.setLiveThumbnails([]).catch(() => undefined);
    };
  }, [state.active, listed]);
  useLayoutEffect(() => {
    if (!state.active) return;
    const selected = root.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    selected?.scrollIntoView({ block: "nearest", behavior: "instant" });
    const render = () => {
      const items: [number, [number, number, number, number]][] = [];
      const view = root.current?.getBoundingClientRect();
      for (const [hwnd, node] of previews.current) {
        const rect = node.getBoundingClientRect();
        if (!view || rect.top < view.top || rect.bottom > view.bottom) continue;
        items.push([hwnd, [rect.left, rect.top, rect.width, rect.height]]);
      }
      placed.current = listed;
      void ipc.setLiveThumbnails(items).catch(() => undefined);
    };
    // The panel animates as one surface. Wait until it lands to place native thumbnails; after that a
    // step only moves them (at once) when the grid scrolled.
    const settled = placed.current === listed;
    if (settled && root.current && root.current.scrollTop !== scrollTop.current) render();
    scrollTop.current = root.current?.scrollTop ?? 0;
    const timer = settled ? undefined : window.setTimeout(render, 160);
    window.addEventListener("resize", render);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", render);
    };
  }, [state]);
  useEffect(() => {
    if (!state.active) return;
    const cancel = () => void ipc.switcherFinish(true);
    const confirm = (event: KeyboardEvent) => {
      if (event.key === "Enter") { event.preventDefault(); void ipc.switcherFinish(false); }
      if (event.key === "Escape") { event.preventDefault(); cancel(); }
    };
    // The native hook owns Alt release. WebView focus/keyup events can lag
    // behind the next session and must not cancel or commit that newer session.
    window.addEventListener("keydown", confirm);
    return () => {
      window.removeEventListener("keydown", confirm);
    };
  }, [state.active]);
  if (!state.active) return null;
  return (
    <div className="flex h-screen items-center justify-center">
    <div className="wg-switcher" role="dialog" aria-label="Alt + Tab" style={{ width: Math.max(420, grid.columns * (grid.card + GAP) - GAP + 54) }}>
      <div className="flex items-center justify-between px-3 pb-3 text-xs lb-muted">
        <span className="font-semibold tracking-wider">WinGlass</span>
        <span className="wg-keys"><kbd>Tab</kbd><kbd>← ↑ ↓ →</kbd><kbd>Enter</kbd><kbd>Esc</kbd></span>
      </div>
      <div ref={root} role="listbox" className="flex flex-wrap content-start justify-center overflow-y-auto" style={{ scrollbarWidth: "none", gap: GAP, maxHeight: "calc(100vh - 120px)" }}>
        {state.windows.map((item, index) => (
          <button key={item.hwnd} role="option" aria-selected={index === state.selected}
            className="wg-switcher-item shrink-0 text-start" style={{ width: grid.card }}
            onClick={() => void ipc.switcherFinish(false, item.hwnd)} title={item.title}>
            <div ref={(node) => { if (node) previews.current.set(item.hwnd, node); else previews.current.delete(item.hwnd); }}
              className="flex items-center justify-center rounded-xl" style={{ height: grid.preview, background: "rgba(0,0,0,.18)" }}>
              <AppIcon iconKey={item.iconKey} size={48} />
            </div>
            <div className="mt-2 flex items-center gap-2 px-1">
              <AppIcon iconKey={item.iconKey} size={22} />
              <span className="truncate text-xs font-medium">{item.title}</span>
            </div>
          </button>
        ))}
        {!state.windows.length && <span className="p-5 lb-muted">{t("search.noResults")}</span>}
      </div>
      <div className="truncate px-3 pt-3 text-center text-sm font-medium">
        {state.windows[state.selected]?.title}
      </div>
    </div>
    </div>
  );
}
