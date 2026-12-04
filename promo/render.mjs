import { execSync } from "node:child_process";
const run = (c) => execSync(c, { stdio: "inherit" });
const r = "npx remotion";
run(`${r} render src/index.jsx Intro ../public/intro.mp4 --crf=24 --muted`);
run(`${r} still src/index.jsx Intro ../public/intro-poster.jpg --image-format=jpeg --frame=30`);
run(`${r} render src/index.jsx Promo out/winglass-promo.mp4 --muted`);
for (const [id, w, h] of [["Sidebar", 164, 314], ["Header", 150, 57]]) {
  const name = id.toLowerCase();
  run(`${r} still src/index.jsx ${id} out/${name}.png`);
  run(`ffmpeg -y -loglevel error -i out/${name}.png -vf scale=${w}:${h}:flags=lanczos -pix_fmt bgr24 ../src-tauri/installer/${name}.bmp`);
}
