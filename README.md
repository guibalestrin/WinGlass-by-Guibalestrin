# WinGlass

Floating widget dock that replaces the Windows 10/11 taskbar (x64).

**Win + V** abre o histórico de cópias do WinGlass em um painel de vidro, com busca, filtros de textos/imagens e itens fixados separados dos recentes. Clique em um item para colar no aplicativo anterior; Escape ou um clique fora fecha o painel. O histórico é capturado enquanto o WinGlass estiver aberto, mesmo sem o widget no dock. Limpar preserva os fixados; somente itens fixados são salvos após fechar o app. O painel mantém um cache de 10 segundos para reaberturas rápidas e depois destrói sua janela para liberar memória. Enquanto oculto, ele não acompanha mudanças da lista nem atualiza a captura do vidro; o serviço de histórico continua registrando as cópias. A animação respeita a preferência de redução de movimento do Windows.

**Edition by [Guilherme Balestrin](https://guibalestrin.vercel.app)** · [LinkedIn](https://www.linkedin.com/in/guibalestrin/) · Instagram [@guibalestrin](https://www.instagram.com/guibalestrin/). Based on [WinGlass](https://github.com/Ayoub-Yone/WinGlass) by Ayoub-Yone (MIT).

Press **Ctrl + Alt + Shift + R** at any time to get the Windows taskbar back. Intro video and installer art: `cd promo && npm i && npm run render`.

![WinGlass](public/intro-poster.jpg)

Pinned and open apps, built-in search, music, calendar, AI usage, system stats, volume and clock in a single bar.

## Vídeos

| Apresentação (30 s) | Como instalar (18 s) |
| --- | --- |
| [![Apresentação do WinGlass](videos/winglass-apresentacao-poster.jpg)](videos/winglass-apresentacao.mp4) | [![Como instalar](videos/winglass-instalacao-poster.jpg)](videos/winglass-instalacao.mp4) |
| [▶ Assistir](videos/winglass-apresentacao.mp4) | [▶ Assistir](videos/winglass-instalacao.mp4) |

Os vídeos foram feitos com [HyperFrames](https://hyperframes.heygen.com). Os arquivos-fonte HTML estão em `videos/fontes/`.

## Download e instalação

1. Vá em **[Releases](https://github.com/guibalestrin/WinGlass-by-Guibalestrin/releases/latest)** e baixe **`WinGlass_1.3.5_x64-setup.exe`** (ou o MSI, se preferir).
2. Execute o arquivo e siga o instalador. O NSIS oferece português ou inglês e cria um atalho **WinGlass** no Menu Iniciar.
3. Depois de instalar, pesquise por **WinGlass** no Iniciar para abrir o aplicativo.
4. Se o Windows mostrar **"O Windows protegeu o computador"**, clique em *Mais informações › Executar assim mesmo*. Isso acontece porque o instalador não tem assinatura digital. Só faça isso se você baixou o arquivo daqui.
5. Para voltar a barra do Windows a qualquer momento: **Ctrl + Alt + Shift + R**.

Quer conferir se o arquivo não foi alterado? Veja a seção [Verify the download](#verify-the-download) abaixo.

## Supported systems (x64)

- **Windows 11** and **Windows 10**: every feature. Live liquid glass needs Windows 10 version 2004 or later; on older builds the dock keeps a frosted surface.
- **Windows 8.1**: experimental, not yet tested on a real PC. The dock starts with the frosted surface. It needs the WebView2 runtime (version 109, the last one for Windows 8.1) and the Universal C Runtime update (KB2999226).

## Verify the download

The installers are shared with their SHA-256 hashes (`SHA256SUMS.txt`). To compare:

```powershell
Get-FileHash .\WinGlass_*_x64-setup.exe -Algorithm SHA256
```

## Good to know

- **Ctrl + Alt + Shift + R** restores the Windows taskbar at any time (also: right-click the dock › "Restore and quit").
- **Hide the dock automatically** (Settings › Dock): the bar hides when the cursor moves away and comes back at the bottom edge of any screen.
- This modified build does not automatically install upstream releases, which would overwrite local fixes. The original signed updater requires explicit compilation with the `upstream-updater` Cargo feature.
- No telemetry. Your data stays in `%APPDATA%\winglass`.
- The app's interface is in English, French and 10 other languages (Settings › General).

## Build from source

Requirements: Windows 10/11 x64, Node 24+, Rust stable (MSVC), Visual Studio Build Tools with the Desktop development with C++ workload and Windows SDK, and WebView2.

```bash
npm ci
npm test                           # frontend checks, including input capture and search races
npm run build                       # TypeScript check + bundle
cd src-tauri && cargo test --lib    # backend tests
cd .. && npm run tauri build        # NSIS + MSI installers in <target>/release/bundle/
npm run tauri dev                   # run in development
npm run dev:isolated                # development with a separate test profile
```

Para repetir os testes no desktop, feche o WinGlass, execute `npm run build:diagnostic` e depois `npm run test:startup` e `npm run test:desktop`. O teste de inicialização verifica três aberturas consecutivas a partir da pasta do Windows, proteção contra instâncias duplicadas e recuperação da barra nativa após encerramentos forçados. Também pode testar o executável de produção: `node scripts/check-startup-live.mjs src-tauri/target/release/winglass.exe`. O teste de desktop usa um perfil temporário, movimenta o mouse, abre janelas de teste e verifica os ícones, tela cheia, pesquisa pela tecla Windows, Alt+Tab e recuperação da barra de tarefas. O serviço Bluetooth indisponível deve retornar um erro em até três segundos. Configurações e dados do perfil de teste são descartados ao terminar. A compilação de diagnóstico abre a porta local 9333; use `npm run tauri build` para gerar a versão de uso normal sem essa porta. O script antigo `verify-e2e.mjs` mantém expectativas de uma versão anterior; use a bateria `test:desktop` para esta versão.

Validação local em 07/12/2026: 203 testes Rust aprovados (7 ignorados), 11 verificações de frontend e 20 verificações de desktop aprovadas; TypeScript e compilação de produção aprovados, e `npm audit` sem vulnerabilidades conhecidas. Os testes de desktop incluíram oito ciclos de minimizar/restaurar com e sem animação, seis ciclos da tecla Windows em tela cheia, cinco sessões de Alt+Tab, 43 widgets no catálogo e abertura pelo ícone fixado. O menu do navegador com a opção Print é bloqueado também nos painéis flutuantes; Ctrl+P não abre impressão no WinGlass, e os campos de texto mantêm os menus de edição. Neste PC, o serviço Bluetooth não respondeu; foi validado o retorno de erro com prazo limitado. A análise Clippy com `-D warnings` ainda reprova por avisos existentes no projeto. Essas verificações não cobrem todas as combinações de hardware, jogos, aplicativos elevados e serviços externos.

Bloqueio de segurança observado em 07/12/2026: o Microsoft Defender registrou `Trojan:Win32/Bearfoos.A!ml` no executável instalado e no build release, com ação de quarentena. A atualização instalada ficou bloqueada, a barra nativa foi restaurada e a proteção foi mantida. Os testes funcionais acima não descartam essa detecção; é necessária uma análise separada antes de reinstalar ou distribuir o executável.

Em nova tentativa solicitada pelo usuário no mesmo dia, a proteção em tempo real já estava desativada. Duas verificações manuais do Defender, no build e na cópia instalada, terminaram sem nova detecção; o WinGlass foi iniciado novamente. O agente não alterou a configuração de proteção. Esse resultado não descarta a detecção anterior nem garante que uma verificação futura não volte a bloqueá-lo.

Validação da versão 1.3.3 em 10/12/2026: 12 verificações de frontend aprovadas, build TypeScript/Vite aprovado, 207 testes Rust aprovados (7 ignorados) e `npm audit` sem vulnerabilidades conhecidas. Os testes interativos de desktop/inicialização não foram repetidos nesta publicação porque o aplicativo instalado estava em uso.

Build output stays inside `src-tauri/target/`; this copy does not require the original author's `C:/BuildCache` directory or private update-signing key. Signed updater artifacts are disabled. To re-enable upstream distribution, enable `createUpdaterArtifacts`, configure a signing key and use `--features upstream-updater` explicitly.

Local review (2026-12-03): Microsoft Defender reported no threats in this directory; `npm audit` reported zero known JavaScript dependency vulnerabilities. These checks do not certify the code or future downloads as malware-free. The native build tools were unavailable during the initial review; Rust/Cargo and the C++ Build Tools have since been installed and the native checks now run successfully. The API counter now requires a direct endpoint (no redirects), exact loopback for plain HTTP, and a response of at most 1 MiB. CLI account files are read only when local credential access is enabled. Browser security protections and a content security policy are enabled; widget polling waits for each request to finish before scheduling the next.

Window-effects fixes: the actual application restores before its visual effect, and a restore interrupts an earlier minimize effect. All runtime effects use layered click-through windows; the non-layered DWM fallback is excluded from application builds. Snapshot capture and previews no longer call synchronous PrintWindow on another application. Oversized effects fall back without allocating an unbounded bitmap. Input capture is released after interrupted drags, lost focus, or unmount; native hit regions expire after three seconds without a renderer heartbeat. Composition timing skips stale refresh intervals in constant time.

Validation: eight frontend checks and 186 native tests passed. Five explicitly ignored tests and three hardware/desktop probes (two WASAPI checks and tray enumeration during app restarts) were not run. A hidden-window benchmark of the 1920×1080 genie renderer averaged 6.60 ms per frame on the build machine; this does not measure end-to-end desktop latency. The reported browser/monitor scenario still needs a visual test on the affected machine. Screen snapshots reflect visible content; live DWM previews remain responsible for unobscured window previews. The click-through fix follows [Microsoft's layered-window hit-testing rules](https://learn.microsoft.com/en-us/windows/win32/winmsg/window-features).

If a terminal opened before Rust installation reports that Cargo is missing, use `npm run dev:isolated`: it adds the user's Rust tool directory to the child process environment and keeps test settings in `.dev-data/`.

Popovers follow the dock's transform while it reveals from auto-hide, then stop tracking frames when the animation settles. The desktop regression check measures the search popup's separation from the dock after a Windows-key reveal across all four dock positions and three sizes.

Runtime-oriented release profile (`opt-level = 2`, thin LTO, stripped symbols), no packer and no unusual linker options. The executable embeds a Windows manifest: `asInvoker` (never admin rights) and the supported Windows versions.

Stack: Tauri v2 (Rust, `windows` crate), React 19, TypeScript, Tailwind CSS v4, WebGL2.

While WinGlass runs, both Windows keys and their native shortcuts are consumed from key-down through key-up. A lone press opens WinGlass Search when enabled; Win+A opens its center when enabled. Disabling or removing those widgets keeps native panels blocked. Ctrl+Esc, Ctrl+Shift+Esc, Alt+Esc and Alt+Space are also blocked; exiting WinGlass restores normal shortcuts without changing Windows policies. Ctrl+Alt+Del remains reserved to Windows. The hook does no process-token queries or UI work and is renewed on its own thread to recover from silent removal. Alt+Tab and Ctrl+Alt+Tab use the WinGlass picker with live thumbnails; hold Alt and press Tab / Shift+Tab to choose, release Alt to activate, or press Escape to cancel. The effects renderer is optimized in development builds as well as release builds.

App icons now use a consistent transparent canvas with excess padding removed, a refreshed on-disk cache, and a lower magnification bound. Media controls have their own native worker so album-art loading cannot queue a play/pause request; visual feedback is immediate and rolls back when a player rejects a command.

Settings now labels its calendar section **Google Calendar**. Paste the account's private iCal address there: [Google's synchronization instructions](https://support.google.com/calendar/answer/37648/?hl=en). This connection reads events; local quick-add events do not write to Google. Feeds remain encrypted with Windows DPAPI, refresh when the calendar opens, and also follow the regular provider refresh schedule. No Google account was connected as part of this code change.

**Explorer · WinGlass** in General settings matches supported Explorer frame/title colours and restores their original values on normal app exit or when disabled. Explorer's interior remains controlled by Windows, especially on Windows 10. The UAC permission dialog also remains unchanged on the protected desktop; the app does not disable or imitate it. See [Microsoft's UAC documentation](https://learn.microsoft.com/windows/security/identity-protection/user-account-control/how-user-account-control-works).

## Antivirus transparency

Antivirus heuristics can flag the unsigned NSIS installer. The Defender detections documented above remain unresolved. These are the sensitive system APIs WinGlass uses, and why:

| API | Why | When |
|---|---|---|
| DXGI desktop duplication + `WDA_EXCLUDEFROMCAPTURE` | The liquid glass shows what is behind the dock. Frames stay in memory, never saved or sent. | Liquid glass theme or Settings open, Windows 10 2004+ |
| `SetWinEventHook` (out of process) | Know which window comes to the foreground, to hide the dock in front of a fullscreen game. | Always |
| `SetWindowsHookEx(WH_MOUSE_LL)`, read-only | Spot a click on a window's Minimize button for the window animation. | Only when window animations are on |
| `SendInput` | Ctrl+V to paste a clipboard item back, media keys, Windows key. | On a user click |
| `AddClipboardFormatListener` | Clipboard history. Copies from password managers are ignored. | While WinGlass is running |
| Registry `NotifyIconSettings` / `TrayNotify\IconStreams` | List the hidden notification-area icons. | When the ^ chevron opens |
| SetupAPI, `DeviceIoControl` (disk number), `CM_Request_Device_EjectW` | List USB sticks and drives, "Safely remove hardware". Nothing is forced: a drive in use is refused. | Only with the Eject USB widget |

WinGlass never reads or writes another process's memory, injects no code and creates no remote threads. Network: only the services you configure (Open-Meteo weather by default). No telemetry.

## Releases

This edition publishes unsigned Windows installers with their SHA-256 hashes on GitHub Releases. It does not update itself. WinGlass collects no personal data.
