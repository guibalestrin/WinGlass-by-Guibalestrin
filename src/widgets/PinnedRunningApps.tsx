// Pinned taskbar shortcuts + live top-level windows, with running / focused indicator dots.
// Click: launch (not running) · focus / minimize (one window) · window list (several windows).
// Middle-click: open the app if it is not running, close its windows (WM_CLOSE, never a kill) if it is.
// Wheel over a running app: that app's mixer volume (`appVolumeStep` per notch) with a "45 %" chip.
// Hover a running app: live window previews (WindowPreviewCard).
// Drop files from Explorer on an icon: open them with that app (`open_files_with`).
// Right-click: Open / close windows · Pin to / Unpin from WinGlass. Order is stable: pins first (their saved
// order), then unpinned apps in launch order (backend `LAUNCH_ORDER`); focus only moves the indicator.
// Drag an icon sideways to move it (`appOrder` in settings, RTL-aware); `appsMax` caps how many are shown.

import { useDockIcon } from "../lib/useDockIcon";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppWindow as AppWindowIcon, Clock, FolderOpen, Pin, PinOff, ShieldCheck, VolumeX, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ContextMenu, type MenuItem } from "../components/ContextMenu";
import { Popover } from "../components/ui";
import { WindowPreviewCard } from "../components/WindowPreviewCard";
import { getHub, useHub } from "../engine/DataHub";
import { useI18n } from "../i18n";
import { errorMessage, ipc, isExtraDock, subscribe } from "../lib/ipc";
import { patchSettings, usePreview, useSettings } from "../lib/hooks";
import { exeKey, moveId, orderApps, stepVolume } from "../lib/dockApps";
import { pushCapture } from "../lib/hitRegions";
import { isRtl } from "../lib/rtl";
import type { AppAudio, AppEntry, RecentItem, WidgetProps } from "../types/winglass";

/** Successful icons only; misses are retried (the backend may be busy or the file still loading). */
const iconCache = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();
/** Mirrors the backend LRU bound so a long session cannot accumulate icon data URLs. */
const ICON_CACHE_LIMIT = 64;

function rememberIcon(key: string, url: string): void {
  iconCache.delete(key);
  iconCache.set(key, url);
  while (iconCache.size > ICON_CACHE_LIMIT) {
    const oldest = iconCache.keys().next().value;
    if (oldest === undefined) break;
    iconCache.delete(oldest);
  }
}

function fetchIcon(key: string): Promise<string | null> {
  let p = inflight.get(key);
  if (!p) {
    p = ipc
      .getAppIcon(key)
      .catch(() => null)
      .then((url) => {
        inflight.delete(key);
        if (url) rememberIcon(key, url);
        return url;
      });
    inflight.set(key, p);
  }
  return p;
}

function useIcon(key: string): string | null {
  const [src, setSrc] = useState<string | null>(() => iconCache.get(key) ?? null);
  useEffect(() => {
    const cached = iconCache.get(key);
    if (cached) {
      setSrc(cached);
      return;
    }
    let alive = true;
    let attempts = 0;
    let timer = 0;
    const attempt = () => {
      attempts += 1;
      void fetchIcon(key).then((url) => {
        if (!alive) return;
        if (url) setSrc(url);
        else if (attempts < 4) timer = window.setTimeout(attempt, 2500 * attempts);
      });
    };
    attempt();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [key]);
  return src;
}

type ScreenRect = [number, number, number, number];
/** A dock element's rect in physical screen px, given the dock window's inner position. */
/** The dock's client origin (physical px) and its real CSS -> physical scale: the client width over
 *  `innerWidth`, never `devicePixelRatio` alone (stale or zoomed on mixed-DPI setups). Bounding rects are
 *  viewport coordinates, so this holds in RTL too. */
async function screenOrigin(): Promise<{ x: number; y: number; scale: number }> {
  const win = getCurrentWindow();
  const [o, s] = await Promise.all([win.innerPosition(), win.innerSize()]);
  return { x: o.x, y: o.y, scale: window.innerWidth > 0 ? s.width / window.innerWidth : devicePixelRatio };
}

function toScreen(r: DOMRect, origin: { x: number; y: number; scale: number }): ScreenRect {
  const d = origin.scale;
  return [origin.x + r.left * d, origin.y + r.top * d, origin.x + r.right * d, origin.y + r.bottom * d].map(Math.round) as ScreenRect;
}

/** Mixer sessions, re-read at most every 2 s while the wheel turns (shared by every icon). */
let audioSessions: { list: AppAudio[]; at: number } = { list: [], at: 0 };

const APP_DRAG_DISTANCE = 12;

type AppDrag = { from: number; to: number; dx: number; rects: DOMRect[]; ids: string[]; rtl: boolean };

function appDropIndex(drag: AppDrag, dx: number): number {
  const source = drag.rects[drag.from];
  const center = source.left + source.width / 2 + dx;
  return drag.rects.reduce((n, rect, i) => {
    const middle = rect.left + rect.width / 2;
    return n + (i !== drag.from && (drag.rtl ? middle > center : middle < center) ? 1 : 0);
  }, 0);
}

/** First hover waits this long; moving to an adjacent running app while a card is open is instant. */
const PREVIEW_DELAY_MS = 200;
/** Grace period to reach the card from the icon (or slide to a neighbour) before it closes. */
const PREVIEW_GRACE_MS = 250;

function AppButton(props: {
  app: AppEntry;
  onError: (msg: string) => void;
  onHoverStart: (app: AppEntry, el: HTMLElement) => void;
  onHoverEnd: () => void;
  onDismissPreview: () => void;
  onChanged: () => void;
  dropTarget: boolean;
  /** Bumped each time files are dropped on this icon. */
  dropCount: number;
  onPress: (e: ReactPointerEvent<HTMLButtonElement>, id: string) => void;
  consumeDragClick: (id: string) => boolean;
  /** `translate` while an icon is dragged (this one follows the pointer, neighbours make room). */
  dragStyle?: React.CSSProperties;
}) {
  const { app, onError, onHoverStart, onHoverEnd, onDismissPreview, onChanged, dropTarget, dropCount, onPress, consumeDragClick, dragStyle } = props;
  const { t } = useI18n();
  const nativeIcon = useIcon(app.iconKey);
  const custom = useDockIcon("app." + (app.exePath || app.id).toLowerCase());
  const icon = custom.url ?? nativeIcon;
  const picker = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState(false);
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const ref = useRef<HTMLButtonElement | null>(null);
  const running = app.windows.length > 0;
  const allMinimized = running && app.windows.every((w) => w.isMinimized);

  // macOS dock motion: the icon bounces while its app opens (click or file drop), nothing else.
  const [bouncing, setBouncing] = useState(false);
  const bounceSince = useRef(0);
  const bounce = () => {
    bounceSince.current = Date.now();
    setBouncing(true);
  };
  useEffect(() => {
    if (dropCount > 0) bounce();
  }, [dropCount]);

  const launching = useRef(false);
  const launch = () => {
    const target = app.pinnedPath ?? app.exePath;
    // One launch in flight per icon: repeated clicks on a slow app no longer stack launch threads.
    if (!target || launching.current) return;
    launching.current = true;
    bounce();
    ipc
      .launchApp(target)
      .catch((e) => {
        setBouncing(false);
        onError(errorMessage(e));
      })
      .finally(() => (launching.current = false));
  };
  const imgClass = `lb-dock-img ${dropTarget ? "lb-drop-target" : ""} ${bouncing ? "lb-dock-launch" : ""}`;
  const away = getHub().position === "top" ? 1 : -1;

  /** The icon on screen (physical px): where the genie minimizes to and restores from. */
  const iconRect = async (): Promise<ScreenRect | undefined> => {
    const el = ref.current?.querySelector("[data-mag-icon]");
    const origin = await screenOrigin().catch(() => null);
    return el && origin ? toScreen(el.getBoundingClientRect(), origin) : undefined;
  };
  const activate = (hwnd: number) => {
    const rect = getHub().settings?.macosWindowAnimation === false ? Promise.resolve(undefined) : iconRect();
    void rect.then((target) => ipc.activateWindow(hwnd, target)).catch((e) => onError(errorMessage(e)));
  };

  // The click minimizes when this window is in front: its genie snapshot starts on the press.
  const press = () => {
    if (app.windows.length === 1 && !app.windows[0].isMinimized && getHub().settings?.macosWindowAnimation !== false) {
      void ipc.geniePrepare(app.windows[0].hwnd).catch(() => undefined);
    }
  };

  // Wheel: this app's own mixer volume. A stopped app keeps the dock's horizontal scroll.
  const [chip, setChip] = useState<number | "none" | null>(null);
  const chipTimer = useRef(0);
  const lastWheel = useRef(0);
  useEffect(() => () => window.clearTimeout(chipTimer.current), []);
  const showChip = (v: number | "none") => {
    setChip(v);
    window.clearTimeout(chipTimer.current);
    chipTimer.current = window.setTimeout(() => setChip(null), 1200);
  };
  const inPreview = usePreview();
  const onWheel = async (e: React.WheelEvent) => {
    if (inPreview || !running || e.deltaY === 0) return;
    e.stopPropagation();
    const now = performance.now();
    if (now - lastWheel.current < 25) return; // one step per notch, not per trackpad sample
    lastWheel.current = now;
    if (Date.now() - audioSessions.at > 2000) audioSessions = { list: await ipc.getAudioSessions().catch(() => []), at: Date.now() };
    const key = app.exePath ? exeKey(app.exePath) : "";
    const session = key ? audioSessions.list.find((a) => !a.isSystem && exeKey(a.exe) === key) : undefined;
    if (!session) return showChip("none");
    session.volume = stepVolume(session.volume, e.deltaY, getHub().settings?.appVolumeStep ?? 5);
    showChip(session.volume);
    ipc.setAppVolume(session.pid, session.volume).catch((err) => onError(errorMessage(err)));
  };
  const closeAll = () => app.windows.forEach((w) => ipc.closeAppWindow(w.hwnd).catch((e) => onError(errorMessage(e))));

  const click = (event: React.MouseEvent) => {
    if (event.detail > 0 && consumeDragClick(app.id)) return;
    onDismissPreview();
    if (!running) return launch();
    if (app.windows.length === 1) return activate(app.windows[0].hwnd);
    setMenu((m) => !m);
  };

  const pinned = app.pinnedPath !== null;
  const target = app.pinnedPath ?? app.exePath;
  // Packaged apps (shell:AppsFolder AUMIDs) and internet shortcuts cannot be elevated.
  const elevatable = !!target && !/^shell:|\.url$/i.test(target);
  const ctxItems: MenuItem[] = [
    { id: "open", label: running ? t("apps.newWindow") : t("apps.open"), icon: AppWindowIcon, disabled: !target, onSelect: launch },
    { id: "admin", label: t("apps.runAsAdmin"), icon: ShieldCheck, disabled: !elevatable, onSelect: () => target && ipc.launchAppAdmin(target).catch((e) => onError(errorMessage(e))) },
    ...(running ? [{ id:"snap", label:t("tools.snap"), submenu:app.windows.map(w=>({
      id:String(w.hwnd), label:w.title, submenu:undefined,
      onSelect:()=>{ localStorage.setItem("winglass.snap.target",String(w.hwnd)); void ipc.openWindow("window-zones").catch(e=>onError(errorMessage(e))); },
    })) }] : []),
    { id: "icon", label: t("icon.choose"), onSelect: () => picker.current?.click() },
    ...(custom.url ? [{ id: "reset-icon", label: t("icon.reset"), onSelect: () => void custom.change(null).catch(e => onError(errorMessage(e))) }] : []),
    { id: "location", label: t("apps.openLocation"), icon: FolderOpen, disabled: !app.exePath, onSelect: () => app.exePath && ipc.openPath(app.exePath).catch((e) => onError(errorMessage(e))) },
    ...(recent.length
      ? [{
          id: "recent",
          label: t("apps.recentFiles"),
          icon: Clock,
          submenu: recent.map((r) => ({ id: `recent-${r.path}`, label: r.name, onSelect: () => void ipc.openRecent(r.path).catch((e) => onError(errorMessage(e))) })),
        }]
      : []),
    ...(running
      ? [{
          id: "close",
          label: app.windows.length === 1 ? t("apps.closeWindow") : t("apps.closeWindows"),
          icon: X,
          onSelect: closeAll,
        }]
      : []),
    pinned
      ? { id: "unpin", label: t("apps.unpin"), icon: PinOff, separatorBefore: true, onSelect: () => ipc.unpinApp(app.pinnedPath!).then(onChanged, (e) => onError(errorMessage(e))) }
      : {
          id: "pin",
          label: t("apps.pin"),
          icon: Pin,
          separatorBefore: true,
          disabled: !app.exePath,
          onSelect: () => app.exePath && ipc.pinApp(app.exePath, app.name, app.iconKey).then(onChanged, (e) => onError(errorMessage(e))),
        },
  ];

  return (
    <>
      <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif" onChange={e => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = "";
        if (file) void custom.change(file).catch(err => onError(errorMessage(err)));
      }} />
      <button
        ref={ref}
        data-mag=""
        data-mag-label={app.name}
        data-app-id={app.id}
        className="lb-icon-btn lb-focus relative flex h-full shrink-0 flex-col items-center justify-center rounded-[12px]"
        style={{ width: "calc(var(--lb-icon) + 12px)", ...dragStyle }}
        title={app.windows.length === 1 ? app.windows[0].title : app.name}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          press();
          onPress(e, app.id);
        }}
        onWheel={(e) => void onWheel(e)}
        // No autoscroll cursor on the middle button.
        onMouseDown={(e) => e.button === 1 && e.preventDefault()}
        onClick={click}
        onPointerEnter={(e) => onHoverStart(app, e.currentTarget)}
        onPointerLeave={onHoverEnd}
        onContextMenu={(e) => {
          // Our own menu, not the dock's layout menu.
          e.preventDefault();
          e.stopPropagation();
          onDismissPreview();
          setCtx({ x: e.clientX, y: e.clientY });
          setRecent([]);
          if (app.exePath) void ipc.appRecentFiles(app.exePath).then(setRecent).catch(() => undefined);
        }}
        onAuxClick={(e) => {
          if (e.button !== 1) return;
          onDismissPreview();
          if (running) closeAll();
          else launch();
        }}
      >
        <span
          data-mag-icon=""
          className="flex items-center justify-center"
          style={{ width: "max(24px, var(--lb-icon))", height: "max(24px, var(--lb-icon))", flexShrink: 0, ["--lb-away" as string]: away }}
          // The bounce runs until the app has a window (checked once per hop, so it always lands), 10 s at most.
          onAnimationIteration={() => (running || Date.now() - bounceSince.current > 10_000) && setBouncing(false)}
        >
          {icon ? (
            <img
              src={icon}
              alt=""
              draggable={false}
              className={imgClass}
              style={{ width: "100%", height: "100%", minWidth: "100%", flexShrink: 0, objectFit: "contain", opacity: allMinimized ? 0.72 : 1, imageRendering: "auto" }}
            />
          ) : (
            <AppWindowIcon style={{ width: "var(--lb-icon)", height: "var(--lb-icon)" }} className={`lb-muted ${imgClass}`} />
          )}
        </span>
        <span
          className="absolute bottom-[2px] left-1/2 h-[3px] -translate-x-1/2 rounded-full"
          style={{
            width: app.isActive ? 14 : running ? 4 : 0,
            background: app.isActive ? "var(--lb-accent)" : "var(--lb-muted)",
            opacity: running ? 1 : 0,
            transition: "width 220ms cubic-bezier(0.2, 0.9, 0.3, 1.2), opacity 160ms ease",
          }}
        />
        {chip !== null && (
          <span aria-live="polite" className="lb-media-volume pointer-events-none" style={{ inset: 2, padding: 0, borderRadius: 10 }}>
            {chip === "none" ? <VolumeX size={15} strokeWidth={2.4} aria-label={t("apps.noAudio", { name: app.name })} /> : <span className="tabular-nums">{chip}%</span>}
          </span>
        )}
      </button>
      <Popover anchor={ref} open={menu} onClose={() => setMenu(false)} width={260}>
        <div className="mb-1 truncate px-1 font-semibold">{app.name}</div>
        {app.windows.map((w) => (
          <button
            key={w.hwnd}
            className="lb-card flex w-full items-center gap-2 rounded-lg border-none px-2 py-1.5 text-start"
            onClick={() => {
              setMenu(false);
              activate(w.hwnd);
            }}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: w.isActive ? "var(--lb-accent)" : "var(--lb-muted)" }} />
            <span className={`truncate ${w.isMinimized ? "lb-muted" : ""}`}>{w.title}</span>
          </button>
        ))}
        <button className="lb-card mt-1 w-full rounded-lg border-none px-2 py-1.5 text-start lb-muted" onClick={() => { setMenu(false); launch(); }}>
          {t("apps.newWindow")}
        </button>
      </Popover>
      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={ctxItems} preferUp={getHub().position === "bottom"} onClose={() => setCtx(null)} />}
    </>
  );
}

export function PinnedRunningApps({ preview: previewProp }: WidgetProps) {
  const preview = usePreview() || Boolean(previewProp);
  const vertical = useHub((s) => s.position === "left" || s.position === "right");
  const { t } = useI18n();
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<{ id: string; rect: DOMRect } | null>(null);
  const hoverRef = useRef(hover);
  hoverRef.current = hover;
  const openTimer = useRef(0);
  const closeTimer = useRef(0);

  const dismissPreview = useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    setHover(null);
  }, []);
  const scheduleClose = useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setHover(null), PREVIEW_GRACE_MS);
  }, []);
  const keepPreview = useCallback(() => window.clearTimeout(closeTimer.current), []);
  const hoverStart = useCallback(
    (app: AppEntry, el: HTMLElement) => {
      // Window previews open above / below the strip; a side dock goes straight to the window on click.
      if (preview || vertical || app.windows.length === 0) return scheduleClose();
      window.clearTimeout(openTimer.current);
      window.clearTimeout(closeTimer.current);
      const show = () => setHover({ id: app.id, rect: el.getBoundingClientRect() });
      if (hoverRef.current) show();
      else openTimer.current = window.setTimeout(show, PREVIEW_DELAY_MS);
    },
    [preview, vertical, scheduleClose],
  );
  useEffect(() => () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  }, []);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  const hovered = hover ? apps.find((a) => a.id === hover.id && a.windows.length > 0) : undefined;

  const settings = useSettings();
  const ordered = orderApps(apps, settings?.appOrder ?? []);
  const shown = preview ? ordered : orderApps(ordered, [], settings?.appsMax ?? 0);

  // Keep the live gesture in a ref so a move and release in one frame use the same state.
  const [drag, setDrag] = useState<AppDrag | null>(null);
  const gesture = useRef<{
    id: string; screenX: number; screenY: number; pointerId: number; button: HTMLButtonElement;
    active?: { drag: AppDrag; release: () => void };
  } | null>(null);
  const cancelGesture = useCallback(() => {
    const current = gesture.current;
    gesture.current = null;
    if (!current?.active) return;
    current.active.release();
    if (current.button.hasPointerCapture(current.pointerId)) current.button.releasePointerCapture(current.pointerId);
    setDrag(null);
  }, []);
  useEffect(() => {
    window.addEventListener("blur", cancelGesture);
    window.addEventListener("pagehide", cancelGesture);
    return () => {
      window.removeEventListener("blur", cancelGesture);
      window.removeEventListener("pagehide", cancelGesture);
      cancelGesture();
    };
  }, [cancelGesture, vertical, preview]);
  const dragClick = useRef<string | null>(null);
  const shownIds = shown.map((a) => a.id);
  const beginGesture = (e: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    dragClick.current = null;
    if (preview || vertical) return;
    cancelGesture();
    // The native dock can resize or move under a stationary cursor during a press.
    gesture.current = { id, screenX: e.screenX, screenY: e.screenY, pointerId: e.pointerId, button: e.currentTarget };
  };
  const moveGesture = (e: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.pointerId !== e.pointerId) return;
    if (!(e.buttons & 1)) return cancelGesture();
    const dx = e.screenX - current.screenX;
    if (!current.active) {
      if (Math.abs(dx) < APP_DRAG_DISTANCE || Math.abs(dx) <= Math.abs(e.screenY - current.screenY) * 1.2) return;
      const from = shownIds.indexOf(current.id);
      const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(":scope > [data-app-id]")];
      if (buttons.length < 2 || buttons[from] !== current.button) return cancelGesture();
      current.button.setPointerCapture(e.pointerId);
      dragClick.current = current.id;
      current.active = {
        drag: { from, to: from, dx, rects: buttons.map((button) => button.getBoundingClientRect()), ids: shownIds, rtl: isRtl() },
        release: pushCapture(),
      };
      dismissPreview();
    }
    e.stopPropagation();
    const snapshot = current.active.drag;
    setDrag({ ...snapshot, dx, to: appDropIndex(snapshot, dx) });
  };
  const finishGesture = (e: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.pointerId !== e.pointerId) return;
    const snapshot = current.active?.drag;
    cancelGesture();
    if (!snapshot || e.type !== "pointerup" || e.button !== 0) return;
    const to = appDropIndex(snapshot, e.screenX - current.screenX);
    if (snapshot.from === to || !matchesShown(snapshot)) return;
    const appOrder = moveId(ordered.map((app) => app.id), snapshot.from, to);
    void patchSettings((x) => ({ ...x, appOrder })).catch((err) => setError(errorMessage(err)));
  };
  const consumeDragClick = (id: string) => {
    if (dragClick.current !== id) return false;
    dragClick.current = null;
    return true;
  };
  const matchesShown = (d: AppDrag) => d.ids.length === shownIds.length && d.ids.every((id, index) => id === shownIds[index]);
  const displayDrag = drag && matchesShown(drag) ? drag : null;
  useEffect(() => {
    if (drag && !displayDrag) cancelGesture();
  }, [cancelGesture, displayDrag, drag]);
  const dragStyle = (index: number, id: string): React.CSSProperties | undefined => {
    if (!displayDrag) return undefined;
    const { from, to, dx, rects, ids, rtl } = displayDrag;
    if (id === ids[from]) return { translate: `${dx}px 0`, zIndex: 10, transition: "none" };
    const shift = (rects[from].width + 2) * (rtl ? -1 : 1);
    let offset = 0;
    if (from < to && index > from && index <= to) offset = -shift;
    if (from > to && index >= to && index < from) offset = shift;
    return { translate: `${offset}px 0`, transition: "translate 220ms cubic-bezier(0.2, 0.9, 0.3, 1.15)" };
  };

  // Where each listed window's icon sits, so a click on the window's own minimize button can run the
  // genie without a round trip (backend `set_dock_icon_rects`). Sent only when it changed; empty
  // while the dock is hidden behind a fullscreen app.
  const sentIcons = useRef("");
  const genie = useSettings()?.macosWindowAnimation !== false;
  useEffect(() => {
    if (preview) return;
    let alive = true;
    void screenOrigin()
      .then((origin) => {
        if (!alive) return;
        const icons = getHub().fullscreen || !genie
          ? []
          : apps.flatMap((a) => {
              const el = document.querySelector(`[data-app-id="${CSS.escape(a.id)}"] [data-mag-icon]`);
              if (!el) return [];
              const rect = toScreen(el.getBoundingClientRect(), origin);
              return a.windows.map((w): [number, ScreenRect] => [w.hwnd, rect]);
            });
        const key = JSON.stringify(icons);
        if (key === sentIcons.current) return;
        sentIcons.current = key;
        if (!isExtraDock) void ipc.setDockIconRects(icons).catch(() => undefined);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [apps, preview, genie]);

  // Files dragged from Explorer: Tauri's native drop handler gives real paths (HTML5 drop does not).
  const [dropId, setDropId] = useState<string | null>(null);
  const [drops, setDrops] = useState<Record<string, number>>({});
  const appsRef = useRef(apps);
  appsRef.current = apps;
  useEffect(() => {
    if (preview) return;
    const hit = (p: { x: number; y: number }) =>
      document.elementFromPoint(p.x / devicePixelRatio, p.y / devicePixelRatio)?.closest<HTMLElement>("[data-app-id]")?.dataset.appId ?? null;
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "leave") return setDropId(null);
      const id = hit(payload.position);
      if (payload.type !== "drop") return setDropId(id);
      setDropId(null);
      const app = appsRef.current.find((a) => a.id === id);
      const target = app && (app.pinnedPath ?? app.exePath);
      if (!app || !target || payload.paths.length === 0) return;
      setDrops((d) => ({ ...d, [app.id]: (d[app.id] ?? 0) + 1 }));
      ipc.openFilesWith(target, payload.paths).catch((e) => setError(errorMessage(e)));
    });
    return () => void off.then((f) => f());
  }, [preview]);

  useEffect(() => {
    let alive = true;
    let pending = false;
    const load = () => {
      // No 1.5 s window enumeration while hidden behind a fullscreen app.
      if (pending || getHub().fullscreen) return;
      pending = true;
      ipc
        .listApps()
        .then((list) => {
          if (!alive) return;
          const next = preview ? list.slice(0, 5) : list;
          // Same list as last tick: keep the old reference so the strip does not re-render.
          setApps((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
        })
        .catch((e) => alive && setError(errorMessage(e)))
        .finally(() => (pending = false));
    };
    load();
    const timer = window.setInterval(load, 3000);
    const off = subscribe("apps:foreground", () => window.setTimeout(load, 60));
    return () => {
      alive = false;
      window.clearInterval(timer);
      off();
    };
  }, [preview, reloadKey]);

  return (
    <div className={`flex shrink-0 items-center ${vertical ? "w-full flex-col" : "h-full"}`} title={error ?? undefined}>
      <div
        data-mag-group="apps"
        className={`flex items-center gap-[2px] ${vertical ? "w-full flex-col" : "h-full"}`}
        onPointerMove={moveGesture}
        onPointerUp={finishGesture}
        onPointerCancel={finishGesture}
        onLostPointerCapture={finishGesture}
        onPointerLeave={(e) => {
          if (gesture.current?.pointerId === e.pointerId && !gesture.current.active) cancelGesture();
        }}
      >
        {shown.map((app, i) => (
          <AppButton key={app.id} app={app} onError={setError} onHoverStart={hoverStart} onHoverEnd={scheduleClose} onDismissPreview={dismissPreview} onChanged={reload} dropTarget={dropId === app.id} dropCount={drops[app.id] ?? 0} onPress={beginGesture} consumeDragClick={consumeDragClick} dragStyle={dragStyle(i, app.id)} />
        ))}
        {apps.length === 0 && <div className="whitespace-nowrap px-2 lb-muted">{t("apps.none")}</div>}
      </div>
      {hover && hovered && (
        <WindowPreviewCard app={hovered} anchor={hover.rect} onPointerEnter={keepPreview} onPointerLeave={scheduleClose} onDone={dismissPreview} />
      )}
      <div className="lb-apps-sep mx-[calc(var(--lb-gap)+2px)] h-[55%] w-px shrink-0" style={{ background: "var(--lb-track)" }} aria-hidden />
    </div>
  );
}
