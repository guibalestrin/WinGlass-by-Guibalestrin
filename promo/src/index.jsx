import { AbsoluteFill, Composition, Img, Sequence, interpolate, registerRoot, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";

const font = "'Segoe UI Variable Display', 'Segoe UI', sans-serif";
const glass = { background: "rgba(255,255,255,.14)", boxShadow: "inset 0 0 0 1.5px rgba(255,255,255,.32), 0 18px 40px rgba(0,0,0,.35)" };
const TILES = ["#ffffff", "#2dd4bf", "#9fb3c8", "#5b6b7d", "#99f6e4", "#dfe6ee"];

// Every motion is periodic in the composition length, so the wizard's video loops without a jump.
function Aurora() {
  const f = useCurrentFrame();
  const { durationInFrames, width, height } = useVideoConfig();
  const a = (f / durationInFrames) * Math.PI * 2;
  const r = Math.max(width, height) * 0.75;
  return (
    <AbsoluteFill style={{ background: "linear-gradient(135deg,#12161c,#05070a)", overflow: "hidden" }}>
      {[[0.85, 0.15, 0, "99"], [0.12, 0.95, 3, "40"]].map(([x, y, p, alpha]) => (
        <div key={p} style={{ position: "absolute", width: r, height: r, left: x * width - r / 2 + Math.cos(a + p) * width * 0.08, top: y * height - r / 2 + Math.sin(a + p) * height * 0.08, background: `radial-gradient(circle, #2dd4bf${alpha}, #2dd4bf00 68%)` }} />
      ))}
    </AbsoluteFill>
  );
}

// A dock capsule whose tiles magnify as a "cursor" sweeps across it.
function Dock({ size }) {
  const f = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const cursor = 2.5 + Math.sin((f / durationInFrames) * Math.PI * 4) * 3;
  return (
    <div style={{ ...glass, display: "flex", alignItems: "flex-end", gap: size * 0.24, padding: size * 0.24, borderRadius: size, height: size * 1.48, boxSizing: "border-box" }}>
      {TILES.map((c, i) => {
        const s = size * (1 + 0.5 * Math.exp(-((i - cursor) ** 2)));
        return <div key={c} style={{ width: s, height: s, borderRadius: s * 0.28, background: `linear-gradient(160deg,#fff,${c})`, boxShadow: "0 6px 14px rgba(0,0,0,.3)" }} />;
      })}
    </div>
  );
}

function Intro() {
  return (
    <AbsoluteFill style={{ fontFamily: font, color: "#fff" }}>
      <Aurora />
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", gap: 44 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 28 }}>
          <Img src={staticFile("logo.svg")} style={{ width: 112, height: 112 }} />
          <div>
            <div style={{ fontSize: 66, fontWeight: 700, letterSpacing: -2 }}>WinGlass</div>
            <div style={{ fontSize: 26, opacity: 0.78 }}>Seu dock de vidro para o Windows</div>
          </div>
        </div>
        <Dock size={62} />
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

function Rise({ children, delay = 0 }) {
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: f - delay, fps, config: { damping: 16 } });
  return <div style={{ opacity: Math.min(1, p), transform: `translateY(${(1 - p) * 70}px)` }}>{children}</div>;
}

function Scene({ length, children }) {
  const f = useCurrentFrame();
  const out = interpolate(f, [length - 12, length], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", textAlign: "center", padding: 80, gap: 40, opacity: out }}>{children}</AbsoluteFill>;
}

const big = { fontSize: 100, fontWeight: 700, letterSpacing: -3, lineHeight: 1.08 };
const FEATURES = ["Apps fixados e abertos", "Busca integrada", "Música e calendário", "CPU, volume e relógio", "Animações de janela"];

function Promo() {
  return (
    <AbsoluteFill style={{ fontFamily: font, color: "#fff" }}>
      <Aurora />
      <Sequence durationInFrames={105}>
        <Scene length={105}>
          <Rise><Img src={staticFile("logo.svg")} style={{ width: 360, height: 360 }} /></Rise>
          <Rise delay={10}><div style={{ ...big, fontSize: 150 }}>WinGlass</div></Rise>
          <Rise delay={20}><div style={{ fontSize: 46, opacity: 0.8 }}>Seu dock de vidro para o Windows</div></Rise>
        </Scene>
      </Sequence>
      <Sequence from={105} durationInFrames={135}>
        <Scene length={135}>
          <Rise><div style={big}>Troque a barra de tarefas</div></Rise>
          <Rise delay={12}><Dock size={104} /></Rise>
        </Scene>
      </Sequence>
      <Sequence from={240} durationInFrames={120}>
        <Scene length={120}>
          {FEATURES.map((t, i) => (
            <Rise key={t} delay={i * 8}><div style={{ ...glass, width: 860, padding: "38px 0", borderRadius: 60, fontSize: 52, fontWeight: 600 }}>{t}</div></Rise>
          ))}
        </Scene>
      </Sequence>
      <Sequence from={360}>
        <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", textAlign: "center", gap: 40 }}>
          <Rise><Img src={staticFile("logo.svg")} style={{ width: 260, height: 260 }} /></Rise>
          <Rise delay={8}><div style={big}>Grátis para<br />Windows 10 e 11</div></Rise>
          <Rise delay={18}><div style={{ fontSize: 44, opacity: 0.8 }}>por Guilherme Balestrin</div></Rise>
          <Rise delay={24}><div style={{ ...glass, padding: "26px 60px", borderRadius: 60, fontSize: 52, fontWeight: 700 }}>@guibalestrin</div></Rise>
        </AbsoluteFill>
      </Sequence>
    </AbsoluteFill>
  );
}

// Installer art (NSIS: sidebar 164x314, header 150x57), rendered larger and scaled down.
function Sidebar() {
  return (
    <AbsoluteFill style={{ fontFamily: font, color: "#fff" }}>
      <Aurora />
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "space-between", padding: "130px 0 60px" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 36 }}>
          <Img src={staticFile("logo.svg")} style={{ width: 340, height: 340 }} />
          <div style={{ fontSize: 112, fontWeight: 700, letterSpacing: -3 }}>WinGlass</div>
        </div>
        <div style={{ textAlign: "center", fontSize: 50, lineHeight: 1.4 }}>
          <div style={{ opacity: 0.75 }}>por Guilherme Balestrin</div>
          <b>@guibalestrin</b>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

// The header art uses the same ink background as the app icon.
function Header() {
  return (
    <AbsoluteFill style={{ fontFamily: font, background: "linear-gradient(135deg,#12161c,#05070a)", color: "#fff", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 24 }}>
      <Img src={staticFile("logo.svg")} style={{ width: 160, height: 160 }} />
      <div style={{ fontSize: 90, fontWeight: 700, letterSpacing: -3 }}>WinGlass</div>
    </AbsoluteFill>
  );
}

registerRoot(() => (
  <>
    <Composition id="Intro" component={Intro} width={1344} height={400} fps={30} durationInFrames={180} />
    <Composition id="Promo" component={Promo} width={1080} height={1920} fps={30} durationInFrames={450} />
    <Composition id="Sidebar" component={Sidebar} width={656} height={1256} fps={30} durationInFrames={1} />
    <Composition id="Header" component={Header} width={600} height={228} fps={30} durationInFrames={1} />
  </>
));
