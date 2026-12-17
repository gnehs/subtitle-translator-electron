import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  getAnalysis,
  getSubtitlePreview,
  listModels,
  requestTranslationCancel,
  translateBatch,
} from "../../backend/api";
import { hostPlatform, readTextFile } from "../../backend/platform/host";
import { setClientVersion } from "../../backend/utils/ai-provider";
import type { BatchProgress, DesktopAPI, FileDragDropEvent } from "@/types/desktop-api";
import { installApplicationMenu } from "./app-menu";
import { legacySettingsImportedKey } from "./localSettings";

const allowedExternalHosts = new Set([
  "github.com",
  "www.github.com",
  "www.buymeacoffee.com",
]);

const progressListeners = new Set<(progress: BatchProgress) => void>();

function isAllowedExternalUrl(target: string): boolean {
  try {
    const url = new URL(target);
    return url.protocol === "https:" && allowedExternalHosts.has(url.hostname);
  } catch {
    return false;
  }
}

async function openExternal(url: string): Promise<void> {
  if (!isAllowedExternalUrl(url)) throw new Error("External URL is not allowed");
  await openUrl(url);
}

function isMainWindow(): boolean {
  return getCurrentWebviewWindow().label === "main";
}

/**
 * The webview must never navigate away from the app. Links to the project
 * pages open in the system browser; every other external link is ignored.
 */
function interceptExternalLinks(): void {
  document.addEventListener(
    "click",
    (event) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const url = new URL(anchor.href, location.href);
      if (url.origin === location.origin) return;
      event.preventDefault();
      if (isAllowedExternalUrl(url.href)) void openUrl(url.href);
    },
    true
  );
}

/**
 * Copies settings from the Electron releases once, before the UI reads
 * localStorage. Settings already present in this build are left alone.
 */
async function importLegacySettings(): Promise<void> {
  if (localStorage.getItem(legacySettingsImportedKey) !== null) return;
  try {
    const settings = await invoke<Record<string, string>>("read_legacy_settings");
    for (const [key, value] of Object.entries(settings)) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    }
  } catch (error) {
    console.warn("Could not import settings from the Electron version:", error);
  }
  localStorage.setItem(legacySettingsImportedKey, "1");
}

export async function initializeDesktop(): Promise<void> {
  setClientVersion(__APP_VERSION__);
  interceptExternalLinks();
  await importLegacySettings();
}

export const desktop: DesktopAPI = {
  platform: hostPlatform,

  async chooseSubtitleFiles(extensions) {
    const selected = await open({
      multiple: true,
      directory: false,
      filters: [
        {
          name: "Subtitles",
          extensions: extensions.map((extension) => extension.replace(/^\./, "")),
        },
      ],
    });
    return selected ?? [];
  },

  onFileDragDrop(listener) {
    if (!isMainWindow()) return () => undefined;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        const event: FileDragDropEvent =
          payload.type === "drop"
            ? { type: "drop", paths: payload.paths }
            : payload.type === "leave"
              ? { type: "leave" }
              : { type: "over" };
        listener(event);
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },

  readTextFile,

  async selectDirectory(defaultPath) {
    const selected = await open({ directory: true, defaultPath });
    return typeof selected === "string" ? selected : null;
  },

  listModels,

  translateBatch(request) {
    return translateBatch(request, (progress) => {
      for (const listener of progressListeners) listener(progress);
    });
  },

  cancelTranslation(filePath, jobId) {
    requestTranslationCancel({ filePath, jobId });
  },

  getSubtitlePreview,
  getAnalysis,

  listSystemFontFamilies() {
    return invoke<string[]>("list_system_font_families");
  },

  openExternal,

  async setMenuLocale(locale) {
    if (isMainWindow()) await installApplicationMenu(locale, hostPlatform);
  },

  onBatchProgress(listener) {
    progressListeners.add(listener);
    return () => {
      progressListeners.delete(listener);
    };
  },
};
