export interface LyricLine { ms: number; text: string }

export function parseLyrics(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const row of lrc.split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d+):([0-5]\d)(?:\.(\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const last = stamps[stamps.length - 1];
    const text = row.slice(last.index! + last[0].length).trim();
    for (const stamp of stamps) {
      const ms = (Number(stamp[1]) * 60 + Number(stamp[2])) * 1000 + Number((stamp[3] ?? "").padEnd(3, "0"));
      lines.push({ ms, text });
    }
  }
  return lines.sort((a, b) => a.ms - b.ms);
}

export function lyricAt(lines: LyricLine[], ms: number): string {
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].ms <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lines[lo - 1]?.text ?? "";
}
