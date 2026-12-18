import { AudioLines, ChevronDown, Music2, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../i18n";
import { formatClock, formatTime } from "../lib/format";
import { useMedia, useNow } from "../lib/hooks";
import { errorMessage, ipc } from "../lib/ipc";
import { useTransport } from "../lib/useTransport";

export function MusicIsland() {
  const { t, locale } = useI18n();
  const media = useMedia();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [seek, setSeek] = useState<number | null>(null);
  const { playing, run } = useTransport(media, setError);
  const now = useNow(expanded && playing ? 250 : 1000);
  const date = new Date(now);
  const elapsed = media.status === "Playing" && media.positionAt > 0 ? Math.max(0, now - media.positionAt) : 0;
  const position = seek ?? Math.min(media.durationMs, media.positionMs + elapsed);
  const title = media.title || t("media.notPlaying");
  async function toggle() {
    if (busy) return;
    setBusy(true);
    try {
      await ipc.sizeIsland(!expanded);
      setExpanded(!expanded);
      setError("");
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return (
    <section className="wg-island" data-expanded={expanded} onKeyDown={e => {
      if (expanded && e.key === "Escape") void toggle();
    }}>
      <button className="wg-island-header" aria-expanded={expanded} onClick={() => void toggle()}
        aria-label={expanded ? t("island.collapse") : t("island.expand")} title={error || title}>
        {media.thumbnail ? <img src={media.thumbnail} alt="" draggable={false} /> : <Music2 size={18} />}
        <span className="min-w-0 flex-1 text-start">
          {expanded && <span className="block truncate text-[10px] text-white/65">
            {date.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" })} · {formatTime(date)}
          </span>}
          <strong className="block truncate">{title}</strong>
          {expanded && <span className="block truncate text-[11px] text-white/65">{media.artist}</span>}
        </span>
        {expanded ? <ChevronDown size={15} /> : <AudioLines size={15} opacity={playing ? 1 : 0.4} />}
      </button>
      {expanded && <>
        <div className="wg-island-progress" dir="ltr">
          <span>{formatClock(position / 1000)}</span>
          <input type="range" min={0} max={media.durationMs || 1} step={1} value={position}
            disabled={!media.canSeek || !media.durationMs} aria-label={t("media.seek")}
            onChange={e => setSeek(Number(e.currentTarget.value))}
            onBlur={() => setSeek(null)} onPointerCancel={() => setSeek(null)}
            onPointerUp={e => { if (seek !== null) void ipc.mediaSeek(Number(e.currentTarget.value)).catch(err => setError(errorMessage(err))); setSeek(null); }}
            onKeyUp={e => { if (seek !== null) { void ipc.mediaSeek(Number(e.currentTarget.value)).catch(err => setError(errorMessage(err))); setSeek(null); } }} />
          <span>−{formatClock((media.durationMs - position) / 1000)}</span>
        </div>
        <div className="wg-island-controls" dir="ltr">
          <button disabled={!media.canPrevious} onClick={() => run("previous")} aria-label={t("common.previous")}><SkipBack /></button>
          <button disabled={!media.available} onClick={() => run("toggle")} aria-label={t(playing ? "common.pause" : "common.play")}>{playing ? <Pause /> : <Play />}</button>
          <button disabled={!media.canNext} onClick={() => run("next")} aria-label={t("common.next")}><SkipForward /></button>
        </div>
        {error && <small role="status" className="block truncate text-center text-white/75" title={error}>{error}</small>}
      </>}
    </section>
  );
}
