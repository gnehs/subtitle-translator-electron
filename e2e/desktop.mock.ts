import type { DesktopAPI } from "@/types/desktop-api";

function unavailable(): never {
  throw new Error("Not available in the browser test build");
}

export async function initializeDesktop(): Promise<void> {}

export const desktop: DesktopAPI = {
  platform: "linux",
  chooseSubtitleFiles: async () => [],
  onFileDragDrop: () => () => undefined,
  readTextFile: async () => unavailable(),
  selectDirectory: async () => null,
  listModels: async () => [],
  translateBatch: async () => unavailable(),
  cancelTranslation: () => undefined,
  getSubtitlePreview: async () => unavailable(),
  getAnalysis: async () => null,
  listSystemFontFamilies: async () => [],
  openExternal: async () => undefined,
  setMenuLocale: async () => undefined,
  onBatchProgress: () => () => undefined,
};
