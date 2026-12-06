// « Central » (Win+A): WinGlass' glass take on the Windows action center, a panel on the right edge with
// quick toggles, volume / brightness, the playing track and Windows' own notification history.
// The history is read-only: dismissing hides a notification here, not in Windows.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { Bell, Bluetooth, Gamepad2, Leaf, Moon, Pause, Play, Settings, SkipBack, SkipForward, SlidersHorizontal, Sun, Volume2, VolumeX, Wifi, WifiOff, X, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { THEMES } from "../engine/ThemeEngine";
import { localeOf, useI18n } from "../i18n";
import { patchSettings, useMedia, useSettings } from "../lib/hooks";
import { ipc, subscribe } from "../lib/ipc";
import type { AudioState, BrightnessDisplay, CenterNotification } from "../types/winglass";
import { useRadios } from "../widgets/SystemWidgets";
import { AppIcon } from "./AppIcon";
import { PanelBackdrop, type BackdropState } from "./PanelBackdrop";
import { openSettings } from "./ui";

const REFRESH_MS = 2000;
const DISMISSED_KEY = "winglass.center.dismissed";
const CARD = { background: "rgb(255 255 255 / 0.07)", boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.08)" };

/** Everything up to `before` (Unix ms) is cleared, plus single ids dismissed since. */
interface Dismissed {
  before: number;
  ids: string[];
}

function loadDismissed(): Dismissed {
  try {
    const d = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "") as Dismissed;
    if (typeof d.before === "number" && Array.isArray(d.ids)) return d;
  } catch {
    // First run.
  }
  return { before: 0, ids: [] };
}

const close = () => void ipc.closeWindow("center").catch(() => undefined);

function Tile({ icon: Icon, label, on, disabled, onClick }: { icon: LucideIcon; label: string; on: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      aria-pressed={on}
      disabled={disabled}
      title={label}
      className="lb-focus flex min-w-0 flex-col items-center gap-1.5 border-none bg-transparent p-0 disabled:opacity-40"
      style={{ color: "var(--lb-text)" }}
      onClick={onClick}
    >
      <span className="flex h-12 w-full items-center justify-center rounded-[16px] transition-colors" style={on ? { background: "var(--lb-accent)", color: "#fff" } : CARD}>
        <Icon size={19} strokeWidth={1.9} />
      </span>
      <span className="line-clamp-2 w-full text-center text-[10.5px] leading-tight lb-muted">{label}</span>
    </button>
  );
}

function Slider({ icon, label, value, onChange }: { icon: ReactNode; label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-2.5">
      {icon}
      <input type="range" min={0} max={100} value={value} aria-label={label} className="lb-focus min-w-0 flex-1" style={{ accentColor: "var(--lb-accent)" }} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="w-8 shrink-0 text-end text-[11px] tabular-nums lb-muted">{value}</span>
    </div>
  );
}

function Controls() {
  const { t } = useI18n();
  const settings = useSettings();
  const { state, toggle, busy } = useRadios();
  const wifi = state("wifi");
  const bluetooth = state("bluetooth");
  const [audio, setAudio] = useState<AudioState | null>(null);
  const [display, setDisplay] = useState<BrightnessDisplay | null>(null);
  // DDC/CI monitors are slow: one brightness write in flight, the newest value next.
  const write = useRef<{ busy: boolean; next: number | null }>({ busy: false, next: null });

  useEffect(() => {
    void ipc.audioState().then(setAudio).catch(() => undefined);
    void ipc
      .getBrightness()
      .then((list) => setDisplay(list[0] ?? null))
      .catch(() => undefined);
    return subscribe("audio:state", setAudio);
  }, []);

  const setBrightness = (id: string, percent: number) => {
    setDisplay((d) => d && { ...d, percent });
    const w = write.current;
    if (w.busy) {
      w.next = percent;
      return;
    }
    w.busy = true;
    void ipc
      .setBrightness(id, percent)
      .catch(() => undefined)
      .finally(() => {
        w.busy = false;
        const next = w.next;
        w.next = null;
        if (next !== null) setBrightness(id, next);
      });
  };

  return (
    <>
      <div className="grid grid-cols-5 gap-2">
        <Tile icon={wifi === false ? WifiOff : Wifi} label={t("sysmenu.wifi")} on={wifi === true} disabled={wifi === null || busy === "wifi"} onClick={() => void toggle("wifi")} />
        <Tile icon={Bluetooth} label={t("sysmenu.bluetooth")} on={bluetooth === true} disabled={bluetooth === null || busy === "bluetooth"} onClick={() => void toggle("bluetooth")} />
        <Tile icon={Moon} label={t("sysmenu.dnd")} on={settings?.doNotDisturb ?? false} onClick={() => void patchSettings((x) => ({ ...x, doNotDisturb: !x.doNotDisturb }))} />
        <Tile icon={Gamepad2} label={t("settings.gameMode")} on={settings?.gameMode ?? false} onClick={() => void patchSettings((x) => ({ ...x, gameMode: !x.gameMode }))} />
        <Tile icon={Leaf} label={t("center.eco")} on={settings?.ecoMode ?? false} onClick={() => void patchSettings((x) => ({ ...x, ecoMode: !x.ecoMode }))} />
      </div>
      {(audio?.available || display) && (
        <div className="flex flex-col gap-2 rounded-[18px] px-3.5 py-3" style={CARD}>
          {audio?.available && (
            <Slider
              label={t("center.volume")}
              value={audio.volume}
              icon={
                <button className="lb-icon-btn lb-focus h-7 w-7 shrink-0 rounded-full" aria-label={t("center.mute")} aria-pressed={audio.muted} onClick={() => void ipc.audioSetMute(!audio.muted).then(setAudio)}>
                  {audio.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                </button>
              }
              onChange={(v) => {
                setAudio({ ...audio, volume: v });
                void ipc.audioSetVolume(v).catch(() => undefined);
              }}
            />
          )}
          {display && (
            <Slider
              label={t("center.brightness")}
              value={display.percent}
              icon={
                <span className="flex h-7 w-7 shrink-0 items-center justify-center">
                  <Sun size={16} />
                </span>
              }
              onChange={(v) => setBrightness(display.id, v)}
            />
          )}
        </div>
      )}
    </>
  );
}

function NowPlaying() {
  const { t } = useI18n();
  const media = useMedia();
  if (!media.available || !media.title) return null;
  const playing = media.status === "Playing";
  const button = (icon: ReactNode, label: string, action: "toggle" | "next" | "previous", disabled = false) => (
    <button className="lb-icon-btn lb-focus h-8 w-8 shrink-0 rounded-full disabled:opacity-40" aria-label={label} disabled={disabled} onClick={() => void ipc.mediaCommand(action).catch(() => undefined)}>
      {icon}
    </button>
  );
  return (
    <div className="flex items-center gap-2.5 rounded-[18px] p-2.5" style={CARD}>
      {media.thumbnail && <img src={media.thumbnail} alt="" className="h-11 w-11 shrink-0 rounded-[10px] object-cover" />}
      <div className="min-w-0 flex-1 leading-snug">
        <div className="truncate text-[12.5px] font-semibold">{media.title}</div>
        <div className="truncate text-[11.5px] lb-muted">{media.artist}</div>
      </div>
      {button(<SkipBack size={15} />, t("center.previous"), "previous", !media.canPrevious)}
      {button(playing ? <Pause size={17} /> : <Play size={17} />, t("center.playPause"), "toggle")}
      {button(<SkipForward size={15} />, t("center.next"), "next", !media.canNext)}
    </div>
  );
}

function Notifications() {
  const { t, lang } = useI18n();
  const locale = localeOf(lang);
  const [items, setItems] = useState<CenterNotification[] | null>(null);
  const [dismissed, setDismissed] = useState(loadDismissed);

  const load = useCallback(() => {
    void ipc
      .notificationHistory()
      .then(setItems)
      .catch(() => setItems((x) => x ?? []));
  }, []);
  useEffect(() => {
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const save = (next: Dismissed) => {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    setDismissed(next);
  };
  const visible = (items ?? []).filter((n) => n.time > dismissed.before && !dismissed.ids.includes(n.id));

  const open = (n: CenterNotification) => {
    if (n.action?.kind !== "open") return;
    void ipc.openTarget(n.action.target).catch(() => undefined);
    close();
  };

  const when = (time: number) => {
    const date = new Date(time);
    const today = date.toDateString() === new Date().toDateString();
    return date.toLocaleString(locale, today ? { hour: "2-digit", minute: "2-digit" } : { day: "2-digit", month: "2-digit" });
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2" aria-label={t("center.notifications")}>
      <div className="flex items-center px-1">
        <span className="flex-1 text-[13px] font-semibold">{t("center.notifications")}</span>
        {visible.length > 0 && (
          <button className="lb-focus rounded-full border-none px-3 py-1 text-[11.5px] font-semibold" style={{ ...CARD, color: "var(--lb-text)" }} onClick={() => save({ before: Math.max(...visible.map((n) => n.time)), ids: [] })}>
            {t("center.clear")}
          </button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto" role="list">
        {items && visible.length === 0 && (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-[12px] lb-muted">
            <Bell size={26} strokeWidth={1.5} />
            {t("center.empty")}
          </div>
        )}
        {visible.map((n) => (
          <div key={n.id} role="listitem" className="lb-row group relative flex shrink-0 gap-3 rounded-[18px] p-3 pe-9" style={CARD} onClick={() => open(n)}>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full" style={{ background: "rgb(255 255 255 / 0.1)" }}>
              {n.appIcon ? <AppIcon iconKey={n.appIcon} size={22} /> : <Bell size={17} style={{ color: "var(--lb-accent)" }} />}
            </div>
            <button className="lb-focus min-w-0 flex-1 border-none bg-transparent p-0 text-start leading-snug" style={{ color: "var(--lb-text)" }}>
              <span className="flex gap-2 text-[11px] font-medium lb-muted">
                {n.appName && <span className="truncate">{n.appName}</span>}
                <span className="shrink-0">{n.appName ? "· " : ""}{when(n.time)}</span>
              </span>
              <span className="block truncate text-[13px] font-semibold">{n.title}</span>
              {n.subtitle && <span className="line-clamp-2 break-words text-[12px] lb-muted">{n.subtitle}</span>}
            </button>
            <button
              className="lb-icon-btn lb-focus absolute end-2.5 top-2.5 h-5 w-5 rounded-full opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              aria-label={t("common.dismiss")}
              onClick={(e) => {
                e.stopPropagation();
                save({ before: dismissed.before, ids: [...dismissed.ids.slice(-200), n.id] });
              }}
            >
              <X size={12} />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function NotificationCenter() {
  const { t, lang } = useI18n();
  const locale = localeOf(lang);
  const settings = useSettings();
  const [backdrop, setBackdrop] = useState<BackdropState>("pending");
  const [now, setNow] = useState(() => new Date());
  const glass = settings ? (THEMES[settings.theme]?.usesGlassShader ?? false) : false;

  useEffect(() => {
    const clock = window.setInterval(() => setNow(new Date()), 5000);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", key);
    // Clicking anywhere else closes it, once it actually had the focus.
    let focused = document.hasFocus();
    const off = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) focused = true;
      else if (focused) close();
    });
    return () => {
      window.clearInterval(clock);
      window.removeEventListener("keydown", key);
      void off.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, []);

  return (
    <div
      role="dialog"
      aria-label={t("center.title")}
      className="relative h-full w-full overflow-hidden rounded-[26px]"
      style={{ color: "var(--lb-text)", background: "var(--lb-menu)", border: "1px solid rgb(255 255 255 / 0.14)" }}
    >
      {glass && (
        <div aria-hidden className="lb-menu-glass pointer-events-none absolute inset-0 overflow-hidden" data-state={backdrop}>
          <PanelBackdrop onState={setBackdrop} />
          <div className="lb-menu-glass-veil absolute inset-0" />
        </div>
      )}
      <div className="relative flex h-full flex-col gap-3 p-3.5">
        <header className="flex items-center gap-1 px-1">
          <div className="min-w-0 flex-1 leading-tight">
            <div className="text-[22px] font-semibold tabular-nums">{now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: settings?.clockFormat === "12" ? true : settings?.clockFormat === "24" ? false : undefined })}</div>
            <div className="truncate text-[11.5px] first-letter:uppercase lb-muted">{now.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" })}</div>
          </div>
          <button className="lb-icon-btn lb-focus h-8 w-8 rounded-full" aria-label={t("sysmenu.winglassSettings")} title={t("sysmenu.winglassSettings")} onClick={() => { openSettings("general"); close(); }}>
            <SlidersHorizontal size={16} />
          </button>
          <button className="lb-icon-btn lb-focus h-8 w-8 rounded-full" aria-label={t("sysmenu.windowsSettings")} title={t("sysmenu.windowsSettings")} onClick={() => { void ipc.openTarget("ms-settings:").catch(() => undefined); close(); }}>
            <Settings size={16} />
          </button>
        </header>
        <Notifications />
        <NowPlaying />
        <Controls />
      </div>
    </div>
  );
}
