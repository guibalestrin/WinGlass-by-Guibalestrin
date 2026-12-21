import { getCurrentWindow } from "@tauri-apps/api/window";
import { ClipboardList, Image, Pin, Search, Trash2, Type, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { setHub } from "../engine/DataHub";
import { clipboardMotion } from "../lib/clipboardMotion";
import { THEMES } from "../engine/ThemeEngine";
import { useI18n } from "../i18n";
import { filterClips, type ClipFilter } from "../lib/clipboardHistory";
import { useSettings } from "../lib/hooks";
import { errorMessage, ipc, on, subscribe } from "../lib/ipc";
import type { ClipItem } from "../types/winglass";
import { ClipRow, useClipboard } from "../widgets/ClipboardWidget";
import { PanelBackdrop, type BackdropState } from "./PanelBackdrop";



export function ClipboardHistory() {
  const { t } = useI18n();
  const settings = useSettings();
  const [active, setActive] = useState(true);
  const [animating, setAnimating] = useState(true);
  const [items, setItems, loadError] = useClipboard(active);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const motion = useRef<ReturnType<typeof clipboardMotion> | null>(null);
  const visible = useRef(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ClipFilter>("all");
  const [error, setError] = useState<string | null>(null);
  const [backdrop, setBackdrop] = useState<BackdropState>("pending");
  const pasting = useRef(false);
  const [busy, setBusy] = useState(false);
  const filtered = filterClips(items, query, filter);
  const pinned = filtered.filter((item) => item.pinned);
  const recent = filtered.filter((item) => !item.pinned);
  const glass = settings ? THEMES[settings.theme]?.usesGlassShader : false;

  const close = () => {
    visible.current = false;
    setActive(false);
    setAnimating(true);
    void motion.current?.close().catch((e) => setError(errorMessage(e)));
  };

  useEffect(() => {
    let disposed = false;
    let focused = false;
    motion.current = clipboardMotion(panel.current!, () => ipc.closeWindow("clipboard"), () => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    const show = () => {
      // Native activation can briefly report blur while the HWND is being shown.
      visible.current = false;
      pasting.current = false;
      setBusy(false);
      setError(null);
      setQuery("");
      setFilter("all");
      setActive(true);
      setAnimating(true);
      void motion.current!.show().then((current) => {
        if (!current || disposed) return;
        visible.current = true;
        setAnimating(false);
        search.current?.focus({ preventScroll: true });
      });
    };
    const key = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("keydown", key);
    const off = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) focused = true;
      else {
        if (focused && visible.current && !pasting.current) close();
        focused = false;
      }
    });
    const listeners = [on("clipboard:show", show), on("clipboard:hide", close)];
    // Register listeners and apply the theme before showing the native window.
    void Promise.all([...listeners, ipc.getSettings().then((settings) => setHub({ settings }))]).then(() => {
      if (!disposed) return ipc.overlayReady();
    }).catch((e) => setError(errorMessage(e)));
    return () => {
      disposed = true;
      motion.current?.dispose();
      window.removeEventListener("keydown", key);
      void off.then((unlisten) => unlisten()).catch(() => undefined);
      listeners.forEach((listener) => void listener.then((unlisten) => unlisten()).catch(() => undefined));
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    void ipc.getSettings().then((settings) => setHub({ settings })).catch(() => undefined);
    return subscribe("settings:changed", (settings) => setHub({ settings }));
  }, [active]);

  const act = (action: Promise<ClipItem[]>) => {
    setError(null);
    void action.then(setItems).catch((e) => setError(errorMessage(e)));
  };
  const paste = async (id: number) => {
    if (pasting.current) return;
    pasting.current = true;
    setBusy(true);
    setError(null);
    try {
      await ipc.clipboardPaste(id);
      close();
    } catch (e) {
      setError(errorMessage(e));
      pasting.current = false;
      setBusy(false);
      void getCurrentWindow().setFocus().catch(() => undefined);
    }
  };
  const section = (label: string, clips: ClipItem[]) => clips.length > 0 && (
    <section aria-label={label} className="mb-4">
      <h2 className="mb-2 flex items-center justify-between px-1 text-[10px] font-semibold uppercase tracking-[0.14em] lb-muted">
        {label}<span className="tabular-nums">{clips.length}</span>
      </h2>
      <div className="flex flex-col gap-2">
        {clips.map((item) => (
          <div key={item.id} className="rounded-[16px] border p-1.5" style={{ borderColor: "var(--lb-border)", background: "var(--lb-track)" }}>
            <div className="flex items-center gap-1.5 px-2 pt-1 text-[10px] lb-faint">
              {item.kind === "image" ? <Image size={11} /> : <Type size={11} />}
              {t(item.kind === "image" ? "clipboard.images" : "clipboard.texts")}
              {item.pinned && <Pin size={10} className="ms-auto" style={{ color: "var(--lb-accent)" }} />}
            </div>
            <ClipRow item={item} onPaste={() => void paste(item.id)} onPin={() => act(ipc.clipboardPin(item.id, !item.pinned))} onDelete={() => act(ipc.clipboardDelete(item.id))} />
          </div>
        ))}
      </div>
    </section>
  );

  return (
    <div ref={panel} role="dialog" aria-label={t("clipboard.title")} className="relative h-full w-full overflow-hidden rounded-[26px] border" style={{ color: "var(--lb-text)", background: "var(--lb-menu)", borderColor: "var(--lb-border)" }}>
      {glass && <div aria-hidden className="lb-menu-glass pointer-events-none absolute inset-0 overflow-hidden" data-state={backdrop}><PanelBackdrop enabled={active && !animating} onState={setBackdrop} /><div className="lb-menu-glass-veil absolute inset-0" /></div>}
      <div className="relative flex h-full flex-col gap-4 p-4">
        <header className="flex items-center gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[15px]" style={{ background: "var(--lb-track)", color: "var(--lb-accent)" }}><ClipboardList size={22} /></span>
          <div className="min-w-0 flex-1"><div className="mb-0.5 text-[9px] font-semibold uppercase tracking-[0.2em] lb-faint">WinGlass <kbd className="ms-2 tracking-normal">Win + V</kbd></div><h1 className="text-[18px] font-semibold leading-tight">{t("clipboard.title")}</h1></div>
          <button className="lb-icon-btn lb-focus h-8 w-8 shrink-0 rounded-full" aria-label={t("common.close")} onClick={close}><X size={16} /></button>
        </header>
        <label className="flex items-center gap-2 rounded-xl border px-3 py-2.5" style={{ background: "var(--lb-track)", borderColor: "var(--lb-border)" }}>
          <Search size={15} className="shrink-0 lb-muted" />
          <input ref={search} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("clipboard.search")} aria-label={t("clipboard.search")} className="lb-focus min-w-0 flex-1 border-none bg-transparent text-[12px] outline-none" />
          {query && <button className="lb-icon-btn lb-focus" aria-label={t("clipboard.clearSearch")} onClick={() => setQuery("")}><X size={13} /></button>}
        </label>
        <div role="group" aria-label={t("clipboard.filter")} className="flex gap-1 rounded-xl p-1" style={{ background: "var(--lb-track)" }}>
          {(["all", "text", "image", "pinned"] as const).map((value) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)} className="lb-focus flex-1 rounded-lg border-none px-1 py-2 text-[11px] font-medium" style={{ background: filter === value ? "var(--lb-accent)" : "transparent", color: filter === value ? "#fff" : "var(--lb-text)" }}>{t(value === "all" ? "clipboard.all" : value === "text" ? "clipboard.texts" : value === "image" ? "clipboard.images" : "clipboard.pinned")}</button>)}
        </div>
        {(error ?? loadError) && <div role="alert" className="text-[12px]" style={{ color: "var(--lb-red)" }}>{error ?? loadError}</div>}
        <div aria-busy={busy} className={`lb-thin-scroll min-h-0 flex-1 overflow-y-auto pe-1 ${busy ? "pointer-events-none opacity-60" : ""}`}>
          {section(t("clipboard.pinned"), pinned)}
          {section(t("clipboard.recent"), recent)}
          {filtered.length === 0 && <div className="flex h-full min-h-36 flex-col items-center justify-center gap-3 px-5 text-center"><ClipboardList size={34} strokeWidth={1.2} className="lb-faint" /><span className="text-[13px] font-medium">{t(items.length ? "clipboard.noResults" : "clipboard.empty")}</span><span className="text-[11px] leading-relaxed lb-muted">{t(items.length ? "clipboard.trySearch" : "clipboard.emptyHint")}</span></div>}
        </div>
        <footer className="border-t pt-3" style={{ borderColor: "var(--lb-border)" }}>
          <div className="mb-2 flex items-center justify-between gap-2 text-[11px] lb-muted"><span>{t("clipboard.count", { n: items.length })}</span><button disabled={!items.some((item) => !item.pinned)} className="lb-icon-btn lb-focus flex items-center gap-1.5 rounded-lg px-2 py-1.5 disabled:opacity-40" onClick={() => act(ipc.clipboardClear())}><Trash2 size={12} />{t("clipboard.clear")}</button></div>
          <p className="text-[10px] leading-relaxed lb-faint">{t("clipboard.privacy")}</p>
        </footer>
      </div>
    </div>
  );
}
