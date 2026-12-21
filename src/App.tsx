// Window router: ?window=dock | toast | picker | settings | setup
// `dock` lives for the whole session; `toast` (first toast .. last fade), `picker`, `settings` and `setup` are created on demand
// by the backend and destroyed when closed (see window_manager::open_modal).

import { desktopCards, placeCard, readCard } from "./lib/desktopCards";
import { useHub } from "./engine/DataHub";
import { isExtraDock } from "./lib/ipc";
import { lazy, useRef, Suspense, useEffect } from "react";
import { AutomationEngine } from "./engine/AutomationEngine";
import { startHub } from "./engine/DataHub";
import { applyTheme } from "./engine/ThemeEngine";
import { I18nProvider, normalizeLang } from "./i18n";
import { setClockFormat } from "./lib/format";
import { isMiniPlayerDetached, MiniPlayer } from "./widgets/MediaController";
import { useSettings } from "./lib/hooks";
import { broadcast, ipc, subscribe } from "./lib/ipc";

// One chunk per window: each WebView2 renderer parses and keeps only the code it shows (the toast
// window no longer carries Settings, the widget registry or the motion studio).
const DesktopCardWindow = lazy(() => import("./components/DesktopWidgets").then(m => ({default:m.DesktopCardWindow})));
const WindowZones=lazy(()=>import("./components/WindowZones").then(m=>({default:m.WindowZones})));
const FileLook=lazy(()=>import("./components/FileLook").then(m=>({default:m.FileLook})));
const MusicIsland = lazy(() => import("./components/MusicIsland").then(m => ({ default: m.MusicIsland })));
const DockContainer = lazy(() => import("./components/DockContainer").then((m) => ({ default: m.DockContainer })));
const ClipboardHistory = lazy(() => import("./components/ClipboardHistory").then((m) => ({ default: m.ClipboardHistory })));
const NotificationCenter = lazy(() => import("./components/NotificationCenter").then((m) => ({ default: m.NotificationCenter })));
const MotionVideoStudio = lazy(() => import("./components/MotionVideoStudio").then((m) => ({ default: m.MotionVideoStudio })));
const SettingsModal = lazy(() => import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal })));
const SetupWizard = lazy(() => import("./components/SetupWizard").then((m) => ({ default: m.SetupWizard })));
const ToastOverlay = lazy(() => import("./components/ToastOverlay").then((m) => ({ default: m.ToastOverlay })));
const WidgetPickerModal = lazy(() => import("./components/WidgetPickerModal").then((m) => ({ default: m.WidgetPickerModal })));
const WindowSwitcher = lazy(() => import("./components/WindowSwitcher").then((m) => ({ default: m.WindowSwitcher })));

export type WindowKind = "dock" | "toast" | "picker" | "settings" | "setup" | "mini-player" | "music-island" | "desktop-card" | "file-look" | "window-zones" | "motion" | "switcher" | "center" | "clipboard";

export function currentWindow(): WindowKind {
  const w = new URLSearchParams(window.location.search).get("window");
  if (w === "window-zones") return w;
  if (w === "file-look") return w;
  if (w === "desktop-card") return w;
  if (w === "music-island") return w;
  if (w === "switcher") return "switcher";
  if (w === "clipboard") return "clipboard";
  if (w === "center") return "center";
  if (w?.startsWith("motio")) return "motion";
  if (w === "toast" || w === "picker" || w === "settings" || w === "setup" || w === "mini-player" || w === "motion") return w;
  const isTauri = typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
  if (!isTauri && w !== "dock") return "motion";
  return "dock";
}

function useThemeSync(): void {
  const settings = useSettings();
  useEffect(() => {
    if (settings) applyTheme(settings.theme, settings.size, settings.accent);
    // « Mode économie »: CSS holds looping decorations still (index.css `html[data-eco]`).
    // « Mode performance » reuses the eco CSS (no looping decorations) and adds the glass pause.
    if (settings) document.documentElement.dataset.eco = String(settings.ecoMode || settings.performanceMode);
  }, [settings]);
}

function DockWindow() {
  const island = useHub(s => !!s.settings?.musicIsland && !s.fullscreenApp);
  const monitor = useSettings()?.monitor;
  useEffect(() => {
    if (isExtraDock || monitor === undefined) return;
    let active = true;
    async function restore() {
      for (const card of desktopCards()) {
        if (!active) break;
        const current=readCard(card.id);
        if(!current)continue;
        await placeCard(current).catch(e => console.warn("[WinGlass] desktop widget", e));
      }
    }
    void restore();
    const off=subscribe("desktop:restore",()=>void restore());
    return () => { active = false; off(); };
  }, [monitor]);
  const islandQueue = useRef(Promise.resolve());
  useEffect(() => {
    if (isExtraDock) return;
    let current = true;
    islandQueue.current = islandQueue.current.then(async () => {
      if (!current) return;
      if (island) await ipc.openWindow("music-island");
      else await ipc.closeWindow("music-island");
    }).catch(e => console.warn("[WinGlass] music island", e));
    return () => { current = false; };
  }, [island, monitor]);
  // First launch: the Setup Wizard opens once settings say it was never finished.
  const needsSetup = useSettings()?.hasCompletedSetup === false;
  useEffect(() => {
    if (needsSetup) void ipc.openWindow("setup").catch(() => undefined);
  }, [needsSetup]);
  // The music player was left detached last session: bring its floating window back.
  useEffect(() => {
    if (isMiniPlayerDetached()) void ipc.openWindow("mini-player").catch(() => undefined);
  }, []);
  useEffect(() => {
    const stopHub = startHub({ calendarTicks: true });
    // Keep recording even when the Clipboard tile is absent from the layout.
    void ipc.clipboardList().catch((error) => console.warn("[winglass] clipboard listener", error));
    const stopEngine = AutomationEngine.start();
    const offTest = subscribe("automation:test", ({ rule }) => {
      const result = AutomationEngine.test(rule);
      void broadcast("automation:test-result", { rule, ...result });
    });
    const offReset = subscribe("automation:reset", () => AutomationEngine.resetHistory());
    return () => {
      offTest();
      offReset();
      stopEngine();
      stopHub();
    };
  }, []);
  return <DockContainer />;
}

function PlainWindow(props: { children: React.ReactNode }) {
  useEffect(() => startHub(), []);
  return <>{props.children}</>;
}

function WindowContent({ kind }: { kind: WindowKind }) {
  switch (kind) {
    case "switcher": return <PlainWindow><WindowSwitcher /></PlainWindow>;
    case "clipboard": return <ClipboardHistory />;
    case "center": return <PlainWindow><NotificationCenter /></PlainWindow>;
    case "toast":
      return (
        <PlainWindow>
          <ToastOverlay />
        </PlainWindow>
      );
    case "picker":
      return (
        <PlainWindow>
          <WidgetPickerModal />
        </PlainWindow>
      );
    case "settings":
      return (
        <PlainWindow>
          <SettingsModal />
        </PlainWindow>
      );
    case "setup":
      return (
        <PlainWindow>
          <SetupWizard />
        </PlainWindow>
      );
    case "desktop-card": return <PlainWindow><DesktopCardWindow /></PlainWindow>;
    case "window-zones": return <WindowZones/>;
    case "file-look": return <FileLook/>;
    case "music-island": return <PlainWindow><MusicIsland /></PlainWindow>;
    case "mini-player":
      return (
        <PlainWindow>
          <MiniPlayer />
        </PlainWindow>
      );
    case "motion":
      return <MotionVideoStudio />;
    default:
      return <DockWindow />;
  }
}

export default function App() {
  useThemeSync();
  const settings = useSettings();
  const kind = currentWindow();
  useEffect(() => {
    document.documentElement.dataset.window = kind;
    // The backend keeps dock/toast hidden until the page is up (a cold WebView2 at boot would show
    // opaque rectangles). Not rAF: a hidden webview never draws a frame.
    if (kind === "dock" || kind === "toast") void ipc.overlayReady().catch(() => {});
    // Native context menu would look foreign in every winglass window.
    const block = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("input, textarea")) e.preventDefault();
    };
    const blockPrint = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") e.preventDefault();
    };
    // Capture before portaled popovers stop propagation and leak WebView2's Print menu.
    window.addEventListener("contextmenu", block, true);
    window.addEventListener("keydown", blockPrint, true);
    return () => {
      window.removeEventListener("contextmenu", block, true);
      window.removeEventListener("keydown", blockPrint, true);
    };
  }, [kind]);

  // Portuguese until settings arrive (it is the first-launch default); switches live afterwards.
  setClockFormat(settings?.clockFormat);
  return (
    <I18nProvider lang={normalizeLang(settings?.language)} clockFormat={settings?.clockFormat}>
      <Suspense fallback={null}>
        <WindowContent kind={kind} />
      </Suspense>
    </I18nProvider>
  );
}
