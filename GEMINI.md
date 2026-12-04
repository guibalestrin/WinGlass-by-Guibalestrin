# GEMINI.md — WinGlass project instructions and invariants

You are the software engineering agent on **WinGlass** (formerly *winglass*), a native macOS / iOS 26 Liquid Glass style system dock for Windows 10/11 built with **Tauri v2, Rust, React 19, TypeScript and WebGL2**.

---

## 1. Local paths and environment

- **Rust build output (`.cargo/config.toml`):** `src-tauri/target/`
- **Compiled release binary:** `src-tauri/target/release/winglass.exe`
- **NSIS installer:** `src-tauri/target/release/bundle/nsis/`

> **Identity rule:** the display name is **WinGlass**, while the technical name of the binary / crate and of the user folder (`%APPDATA%\winglass`) stays `winglass` unless explicitly asked. Never hardcode machine-specific paths (e.g. user profile folders, cloud-sync folders).

---

## 2. Architecture and tech stack

- **Rust backend (`src-tauri/src/`):**
  - **Win32 windowing and overlays:** direct handling of borderless, transparent, always-on-top `HWND`s (`HWND_TOPMOST`) that never steal focus.
  - **Real-time DXGI screen capture:** `IDXGIOutputDuplication` with `WDA_EXCLUDEFROMCAPTURE`, a staging buffer with no reallocation, updates gated by `DirtyRects` when idle.
  - **Per-app audio:** native **WASAPI** mixer (`IAudioSessionManager2` / `ISimpleAudioVolume`).
  - **System tray:** silent extraction of hidden icons via **Windows UI Automation** (`IUIAutomation`) and a built-in 5-column context menu.
  - **App launcher and search:** Start Menu and Windows Registry indexing + LRU icon cache.
  - **Persistence and security:** local **SQLite** database, secrets / OAuth encrypted with **Windows DPAPI**.
- **React 19 + WebGL2 frontend (`src/`):**
  - **`LiquidGlassCanvas.tsx`:** physical *iOS Liquid Glass* WebGL2 renderer (SDF refraction on an `18px` bevel, edge chromatic dispersion, liquid deformation under the cursor, edges synced with the music / theme colour, automatic adaptation to background luminance).
  - **`DockContainer.tsx`:** cursor physics at 60–120 FPS via `requestAnimationFrame` (zero React re-renders on mouse move), synced icon magnification and screen-edge trigger (`autoHideDock`).

---

## 3. Win32 and Windows 11 invariants (NEVER BREAK)

1. **No `tao` setters after startup:**
   - **NEVER** call `set_ignore_cursor_events`, `set_always_on_top`, `show` or `hide` through `tao` / Tauri methods after the window is initialised.
   - Use **only** the raw Win32 helpers in `src-tauri/src/window_manager.rs`: `prepare_overlay`, `show_no_activate`, `set_click_through`, `hide_overlay`.
2. **Hiding the Windows 11 taskbar (`completely_hidden`):**
   - Always handle `Shell_TrayWnd` (primary screen) and `Shell_SecondaryTrayWnd` (secondary screens) together.
   - Always keep the crash-recovery guardian process, the watchdog and the **`Ctrl+Alt+Shift+R`** emergency shortcut that restores the Windows taskbar.
3. **Fullscreen detection and instant wake:**
   - Use only the foreground hook (`SetWinEventHook` on `EVENT_SYSTEM_FOREGROUND`) to hide the dock in front of fullscreen games / apps and guarantee an instant wake on `Alt+Tab`.
4. **Transparent vertical margin of the overlay:**
   - The dock's transparent `HWND` must always keep a transparent margin of at least **`>= 22px`** above and below the capsule, so liquid bulges, refractive ripples and magnified icons are never clipped by the window edges.
5. **Strict concentric geometry:**
   - Keep `innerRadius = max(8px, outerRadius - dockPadding)` between the dock's outer capsule, the inner tiles (full-bleed album-art music player, widgets) and the floating popups.

---

## 4. Build, check and Git commands

Run commands from the project root:

```powershell
# 1. TypeScript check & frontend build
npm run build

# 2. Rust release build (to src-tauri/target/release)
cargo build --release --manifest-path src-tauri/Cargo.toml

# 3. Automated tests & E2E check
npm test
cargo test --lib --manifest-path src-tauri/Cargo.toml
node scripts/verify-e2e.mjs src-tauri/target/release/winglass.exe

# 4. Final NSIS installer
npm run tauri build
```

### Documentation workflow
- Never commit `dist/`, `node_modules/` or the build folder.
