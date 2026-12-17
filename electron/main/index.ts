import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  shell,
  type MenuItemConstructorOptions,
  type Session,
  type WebFrameMain,
  type WebContents,
} from "electron";
import { release } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { BatchProgress } from "../../src/types/electron-api";
import { setClientVersion } from "./utils/ai-provider";
import {
  getAnalysis,
  getSubtitlePreview,
  listModels,
  requestTranslationCancel,
  translateBatch,
} from "./api";

// The built directory structure
//
// ├─┬ dist-electron
// │ ├─┬ main
// │ │ └── index.js    > Electron-Main
// │ └─┬ preload
// │   └── index.js    > Preload-Scripts
// ├─┬ dist
// │ └── index.html    > Electron-Renderer
//
process.env.DIST_ELECTRON = join(__dirname, "../");
process.env.DIST = join(process.env.DIST_ELECTRON, "../dist");
process.env.PUBLIC = process.env.VITE_DEV_SERVER_URL
  ? join(process.env.DIST_ELECTRON, "../public")
  : process.env.DIST;

// Disable GPU Acceleration for Windows 7
if (release().startsWith("6.1")) app.disableHardwareAcceleration();

// Set application name for Windows 10+ notifications
if (process.platform === "win32") app.setAppUserModelId(app.getName());

setClientVersion(app.getVersion());

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// Remove electron security warnings
// This warning only shows in development mode
// Read more on https://www.electronjs.org/docs/latest/tutorial/security
// process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true'

let win: BrowserWindow | null = null;
let aboutWindow: BrowserWindow | null = null;
// Here, you can also use other preload
const preload = join(__dirname, "../preload/index.js");
const url = process.env.VITE_DEV_SERVER_URL;
const indexHtml = join(process.env.DIST, "index.html");
const packagedIndexUrl = pathToFileURL(indexHtml).href;

const allowedExternalHosts = new Set([
  "github.com",
  "www.github.com",
  "www.buymeacoffee.com",
]);

const applicationLocaleSchema = z.enum(["en-US", "zh-TW", "zh-CN"]);
type ApplicationLocale = z.infer<typeof applicationLocaleSchema>;
let applicationLocale: ApplicationLocale | undefined;

function isTrustedApplicationUrl(frameUrl: string): boolean {
  try {
    if (url) {
      return new URL(frameUrl).origin === new URL(url).origin;
    }

    const actualUrl = new URL(frameUrl);
    const expectedUrl = new URL(packagedIndexUrl);
    return (
      actualUrl.protocol === expectedUrl.protocol &&
      actualUrl.pathname === expectedUrl.pathname
    );
  } catch {
    return false;
  }
}

function isTrustedSender(frame: WebFrameMain | null): boolean {
  return frame !== null && isTrustedApplicationUrl(frame.url);
}

function assertTrustedSender(event: { senderFrame: WebFrameMain | null }): void {
  if (!isTrustedSender(event.senderFrame)) {
    throw new Error("Untrusted IPC sender");
  }
}


function isAllowedExternalUrl(target: string): boolean {
  try {
    const parsed = new URL(target);
    return parsed.protocol === "https:" && allowedExternalHosts.has(parsed.hostname);
  } catch {
    return false;
  }
}


function sendProgress(sender: WebContents, progress: BatchProgress): void {
  if (sender.isDestroyed()) return;
  try {
    void Promise.resolve(sender.send("batch-progress", progress)).catch(
      () => undefined
    );
  } catch {
    // Closing or reloading the renderer must not turn a translation into a
    // failed job. The checkpoint remains the source of truth for resuming.
  }
}

function getApplicationLocale(): ApplicationLocale {
  if (applicationLocale) return applicationLocale;

  const parsedLocale = applicationLocaleSchema.safeParse(app.getLocale());
  applicationLocale = parsedLocale.success ? parsedLocale.data : "en-US";
  return applicationLocale;
}

function getAboutLabel(): string {
  switch (getApplicationLocale()) {
    case "zh-TW":
      return "關於 Subtitle Translator";
    case "zh-CN":
      return "关于 Subtitle Translator";
    default:
      return "About Subtitle Translator";
  }
}

function getHelpLabel(): string {
  switch (getApplicationLocale()) {
    case "zh-TW":
      return "說明";
    case "zh-CN":
      return "帮助";
    default:
      return "Help";
  }
}

function setApplicationLocale(locale: unknown): void {
  const nextLocale = applicationLocaleSchema.parse(locale);
  if (applicationLocale === nextLocale) return;

  applicationLocale = nextLocale;
  createApplicationMenu();
}

function loadRenderer(browserWindow: BrowserWindow, hash?: string): void {
  if (url) {
    void browserWindow.loadURL(hash ? `${url}#${hash}` : url);
  } else if (hash) {
    void browserWindow.loadFile(indexHtml, { hash });
  } else {
    void browserWindow.loadFile(indexHtml);
  }
}

function configureWindowNavigation(browserWindow: BrowserWindow): void {
  browserWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (isAllowedExternalUrl(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
    return { action: "deny" };
  });

  browserWindow.webContents.on("will-navigate", (event, navigationUrl) => {
    let isAllowed = false;
    try {
      if (url) {
        isAllowed =
          new URL(navigationUrl).origin === new URL(url).origin;
      } else {
        const actualUrl = new URL(navigationUrl);
        const expectedUrl = new URL(packagedIndexUrl);
        isAllowed =
          actualUrl.protocol === expectedUrl.protocol &&
          actualUrl.pathname === expectedUrl.pathname;
      }
    } catch {
      isAllowed = false;
    }

    if (!isAllowed) event.preventDefault();
  });
}

function createAboutWindow(): void {
  const nextAboutWindow = new BrowserWindow({
    title: getAboutLabel(),
    icon: join(process.env.PUBLIC, "favicon.ico"),
    width: 600,
    height: 720,
    resizable: false,
    show: false,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "default",
        }
      : {
          titleBarOverlay: true,
          autoHideMenuBar: true,
          backgroundMaterial: "mica",
        }),
  });

  aboutWindow = nextAboutWindow;
  nextAboutWindow.on("closed", () => {
    if (aboutWindow === nextAboutWindow) aboutWindow = null;
  });

  configureWindowNavigation(nextAboutWindow);
  loadRenderer(nextAboutWindow, "/about");
  nextAboutWindow.once("ready-to-show", () => nextAboutWindow.show());
}

function openAboutWindow(): void {
  if (aboutWindow && !aboutWindow.isDestroyed()) {
    if (aboutWindow.isMinimized()) aboutWindow.restore();
    aboutWindow.focus();
    return;
  }

  createAboutWindow();
}

function createApplicationMenu(): void {
  const aboutLabel = getAboutLabel();
  const helpLabel = getHelpLabel();
  const template: MenuItemConstructorOptions[] = [];

  if (process.platform === "darwin") {
    template.push({
      label: app.getName(),
      submenu: [
        { label: aboutLabel, click: openAboutWindow },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  }

  template.push(
    { role: "fileMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" }
  );

  if (process.platform !== "darwin") {
    template.push({
      label: helpLabel,
      submenu: [{ label: aboutLabel, click: openAboutWindow }],
    });
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function configureSessionPermissions(applicationSession: Session): void {
  const isTrustedLocalFontsRequest = (
    permission: string,
    requestingUrl: string | undefined
  ) =>
    permission === "local-fonts" &&
    typeof requestingUrl === "string" &&
    isTrustedApplicationUrl(requestingUrl);

  applicationSession.setPermissionCheckHandler(
    (webContents, permission, requestingOrigin, details) =>
      isTrustedLocalFontsRequest(
        permission,
        details.requestingUrl || webContents?.getURL() || requestingOrigin
      )
  );
  applicationSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      callback(
        isTrustedLocalFontsRequest(
          permission,
          details.requestingUrl || webContents.getURL()
        )
      );
    }
  );
}

function createWindow() {
  win = new BrowserWindow({
    title: "Main window",
    icon: join(process.env.PUBLIC, "favicon.ico"),
    minWidth: 800,
    minHeight: 640,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    ...(process.platform === "darwin"
      ? {
          vibrancy: "fullscreen-ui",
          titleBarStyle: "hiddenInset",
          trafficLightPosition: { x: 10, y: 20 },
        }
      : {
          titleBarOverlay: true,
          autoHideMenuBar: true, // on Windows 11
          backgroundMaterial: "mica", // on Windows 11
        }),
  });

  configureSessionPermissions(win.webContents.session);

  loadRenderer(win);
  // Open devTool if the app is not packaged
  // win.webContents.openDevTools()
  configureWindowNavigation(win);
}

app.whenReady()
  .then(() => {
    createApplicationMenu();
    createWindow();
  })
  .catch((error: unknown) => {
    console.error("Failed to create application window:", error);
  });

app.on("window-all-closed", () => {
  win = null;
  if (process.platform !== "darwin") app.quit();
});

app.on("second-instance", () => {
  if (win) {
    // Focus on the main window if the user tried to open another
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.on("activate", () => {
  const allWindows = BrowserWindow.getAllWindows();
  if (allWindows.length) {
    allWindows[0].focus();
  } else {
    createWindow();
  }
});


ipcMain.handle("set-menu-locale", (event, locale: unknown) => {
  assertTrustedSender(event);
  setApplicationLocale(locale);
});

ipcMain.handle("open-external", (event, target: unknown) => {
  assertTrustedSender(event);

  if (typeof target !== "string" || !isAllowedExternalUrl(target)) {
    throw new Error("External URL is not allowed");
  }

  return shell.openExternal(target);
});

ipcMain.handle("select-directory", async (event, defaultPath: unknown) => {
  assertTrustedSender(event);

  const validatedDefaultPath = z.string().min(1).optional().parse(defaultPath);
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ["openDirectory", "createDirectory"],
    ...(validatedDefaultPath ? { defaultPath: validatedDefaultPath } : {}),
  });

  return canceled ? null : filePaths[0] ?? null;
});


ipcMain.handle("list-models", (event, request: unknown) => {
  assertTrustedSender(event);
  return listModels(request);
});

ipcMain.on("cancel-translation", (event, request: unknown) => {
  if (!isTrustedSender(event.senderFrame)) return;
  requestTranslationCancel(request);
});

ipcMain.handle("batch-translate", (event, request: unknown) => {
  assertTrustedSender(event);
  return translateBatch(request, (progress: BatchProgress) =>
    sendProgress(event.sender, progress)
  );
});

ipcMain.handle("get-analysis", (event, filePath: unknown) => {
  assertTrustedSender(event);
  return getAnalysis(filePath);
});

ipcMain.handle("get-subtitle-preview", (event, request: unknown) => {
  assertTrustedSender(event);
  return getSubtitlePreview(request);
});
