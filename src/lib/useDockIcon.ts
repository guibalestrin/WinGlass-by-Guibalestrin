import { convertFileSrc } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { ipc } from "./ipc";
import { t } from "../i18n";

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener("winglass-icon", listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener("winglass-icon", listener);
  };
}

export function useDockIcon(id: string) {
  const key = "winglass.icon." + id;
  const file = useSyncExternalStore(subscribe, () => localStorage.getItem(key));
  async function change(image: File | null) {
    const types: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
    if (image && !types[image.type]) throw new Error(t("frame.badType"));
    if (image && image.size > 25 * 1024 * 1024) throw new Error(t("icon.tooLarge"));
    const name = image ? await ipc.mediaFrameSave(new Uint8Array(await image.arrayBuffer()), types[image.type], null) : null;
    const previous = localStorage.getItem(key);
    try {
      if (name) localStorage.setItem(key, name);
      else localStorage.removeItem(key);
    } catch (error) {
      if (name) await ipc.mediaFrameDelete(name);
      throw error;
    }
    window.dispatchEvent(new Event("winglass-icon"));
    if (previous && previous !== name) await ipc.mediaFrameDelete(previous);
  }
  return { url: file ? convertFileSrc(file, "wgmedia") : null, change };
}
