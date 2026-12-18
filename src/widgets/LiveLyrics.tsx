import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { useNow } from "../lib/hooks";
import { lyricAt, parseLyrics, type LyricLine } from "../lib/lyrics";
import type { MediaState } from "../types/winglass";

export function LiveLyrics({ media }: { media: MediaState }) {
  const { t } = useI18n();
  const now = useNow(media.status === "Playing" ? 200 : 30_000);
  const [lines, setLines] = useState<LyricLine[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const duration = Math.round(media.durationMs / 1000);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    const params = new URLSearchParams({ track_name: media.title, artist_name: media.artist, album_name: media.album, duration: String(duration) });
    setFailed(false);
    setLines(null);
    async function load() {
      const response = await fetch("https://lrclib.net/api/get?" + params, { signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer" });
      if (!response.ok && response.status !== 404) throw new Error("lyrics request failed");
      const data = response.ok ? await response.json() : null;
      if (active) setLines(parseLyrics(typeof data?.syncedLyrics === "string" ? data.syncedLyrics : ""));
    }
    if (media.artist && media.title && duration > 0) {
      void load().catch(() => active && setFailed(true)).finally(() => clearTimeout(timeout));
    } else setLines([]);
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [media.title, media.artist, media.album, duration, attempt]);
  if (failed) return <button className="lb-focus text-xs text-white underline" onClick={() => setAttempt(n => n + 1)}>{t("lyrics.retry")}</button>;
  const elapsed = media.status === "Playing" && media.positionAt > 0 ? Math.max(0, now - media.positionAt) : 0;
  const line = lines?.length ? lyricAt(lines, media.positionMs + elapsed) : lines ? t("lyrics.missing") : t("common.loading");
  return <div className="line-clamp-2 text-xs text-white" title={line}>{line || "♪"}</div>;
}
