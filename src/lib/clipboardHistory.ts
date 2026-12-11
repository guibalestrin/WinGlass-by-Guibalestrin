import type { ClipItem } from "../types/winglass";

export type ClipFilter = "all" | "text" | "image" | "pinned";

export function filterClips(items: ClipItem[], query: string, filter: ClipFilter): ClipItem[] {
  const needle = query.trim().toLocaleLowerCase();
  return items.filter((item) =>
    (filter === "all" || (filter === "pinned" ? item.pinned : item.kind === filter)) &&
    (!needle || item.text.toLocaleLowerCase().includes(needle)),
  ).sort((a, b) => b.at - a.at);
}
