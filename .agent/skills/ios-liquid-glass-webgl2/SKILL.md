---
name: ios-liquid-glass-webgl2
description: Implements an "iOS Liquid Glass" WebGL2 shader (rounded-box SDF, refraction on an 18 px meniscus, chromatic dispersion, liquid cursor deformation in requestAnimationFrame with no React re-render, adaptive veil, music colours) fed by a DXGI desktop capture with WDA_EXCLUDEFROMCAPTURE. Use for any glass dock, bar or panel under Tauri.
---

# iOS Liquid Glass in WebGL2

Source: WinGlass `src/components/LiquidGlassCanvas.tsx`, `src-tauri/src/graphics/dxgi_capture.rs`. Details: `[[WinGlass - Shader Liquid Glass et capture DXGI]]`.

## Architecture
1. Rust captures the desktop behind the window (DXGI) and serves raw BGRA frames through a `glass://capture` scheme (`X-Inner` header = the pill rect inside the frame).
2. The WebGL2 canvas uploads the frame as a texture, builds a blur pyramid, then draws one composite pass per frame.
3. The cursor and springs live outside React: a `requestAnimationFrame` loop writes uniforms and CSS variables. Zero `setState` per pixel.

## Optics (GLSL)
```glsl
// d = signed rounded-box SDF (negative inside)
float s = clamp(-d / (18.0 * u_dpr), 0.0, 1.0);          // 18 px convex meniscus
float h = sqrt(max(0.0, 1.0 - (1.0 - s) * (1.0 - s)));
float rimF = 1.0 - h;
float bend = pow(rimF, 1.85);
vec2 uv = puv - n * bend * u_refract * (1.0 + 0.35 * prox) / pill_size + scatter; // inward refraction

// chromatic dispersion: R and B pushed apart along the normal, meniscus only
vec2 disp = n * mix(0.0024, 0.0040, prox) * rimF * vec2(1.0, pill_size.x / pill_size.y);
float sharpMix = u_clarity * pow(rimF, 0.8);
col.r = mix(frost(uv + disp).r, clear(uv + disp).r, sharpMix);
col.g = mix(frost(uv).g,        clear(uv).g,        sharpMix);
col.b = mix(frost(uv - disp).b, clear(uv - disp).b, sharpMix);

// luminance-preserving vibrance
float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
col = max(mix(vec3(luma), col, u_vibrancy), 0.0);        // vibrancy ≈ 1.32
```
Add: a 1 px Fresnel edge, a top-lip bevel, a glint under the cursor, a drop shadow derived from the SDF (turn the CSS shadow off while the shader runs).

## Liquid cursor deformation
- Cursor X through a critically damped spring (`springStep`), plus velocity, Y and envelope.
- The deformed SDF drives everything: ≈ +8.5 px swell at the centre (Gaussian), ≈ −1.8 px capillary pinches, lean with the motion, ≤ 2.7 px near the screen edge, ends stretched by 3 px.
- Composite-only redraws; cached blur pyramid; 22 px margin around the pill in the canvas.

## Dynamic veil and colour
- Adaptive veil: mean luminance of the deepest pyramid level (small GPU readback per new frame), eased over 300 ms, exposed as `--lb-glass-lum` / `data-glass-bright` for foreground shadows.
- Highlights and the meniscus glow take the music colour (`ambient` prop, ≈ 0.6 s easing, white when off).
- `Clear ↔ Frosted` slider: `frostPreset(theme, level)`, 0 to 1, default 0.32.

## DXGI capture
```rust
let duplication = output.DuplicateOutput(&device)?;
// exclude your own window to see what is behind it
SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE); // re-check every 500 ms
```
- Region = pill rect + 64 px blur margin. One reused staging texture.
- `GetFrameDirtyRects` gating: publish only when a dirty rect intersects the region, and drop frames identical to the previous one (otherwise it loops at 30 fps because the overlay dirties its own rect). Result: 0 % CPU/GPU when idle.
- Full pause (no device, no duplication) when the theme is not a glass one or the overlay is hidden in fullscreen.
- Consequence: the overlay is invisible to screenshots in this mode. Provide a wallpaper fallback (`PrintWindow(PW_RENDERFULLCONTENT)` on `Progman`, every 2 s).

## Verification
Maths script: `node scripts/check-glass.mjs`. Accessibility: fallback without WebGL (flat translucent fill), and `prefers-reduced-motion` turns the deformation off.
