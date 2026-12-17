import { Menu, MenuItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu";
import type { HostPlatform } from "../../backend/platform/host";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";

const menuLabels = {
  "en-US": { about: "About Subtitle Translator", help: "Help", file: "File", edit: "Edit", view: "View", window: "Window" },
  "zh-TW": { about: "關於 Subtitle Translator", help: "說明", file: "檔案", edit: "編輯", view: "顯示方式", window: "視窗" },
  "zh-CN": { about: "关于 Subtitle Translator", help: "帮助", file: "文件", edit: "编辑", view: "显示", window: "窗口" },
} as const;

type MenuLocale = keyof typeof menuLabels;

function isMenuLocale(locale: string): locale is MenuLocale {
  return locale in menuLabels;
}

async function openAboutWindow(title: string): Promise<void> {
  const existing = await WebviewWindow.getByLabel("about");
  if (existing) {
    await existing.unminimize();
    await existing.setFocus();
    return;
  }
  new WebviewWindow("about", {
    url: "index.html#/about",
    title,
    width: 600,
    height: 720,
    resizable: false,
    focus: true,
  });
}

const separator = () => PredefinedMenuItem.new({ item: "Separator" });

/**
 * macOS gets the standard application, file, edit, view and window menus.
 * Windows and Linux keep only Help, because a window menu bar there cannot be
 * auto-hidden and the full menu would only add clutter.
 */
export async function installApplicationMenu(locale: string, platform: HostPlatform): Promise<void> {
  const labels = menuLabels[isMenuLocale(locale) ? locale : "en-US"];
  const about = await MenuItem.new({
    text: labels.about,
    action: () => void openAboutWindow(labels.about),
  });

  if (platform !== "darwin") {
    const menu = await Menu.new({
      items: [await Submenu.new({ text: labels.help, items: [about] })],
    });
    await menu.setAsAppMenu();
    return;
  }

  const menu = await Menu.new({
    items: [
      await Submenu.new({
        text: "Subtitle Translator",
        items: [
          about,
          await separator(),
          await PredefinedMenuItem.new({ item: "Services" }),
          await separator(),
          await PredefinedMenuItem.new({ item: "Hide" }),
          await PredefinedMenuItem.new({ item: "HideOthers" }),
          await PredefinedMenuItem.new({ item: "ShowAll" }),
          await separator(),
          await PredefinedMenuItem.new({ item: "Quit" }),
        ],
      }),
      await Submenu.new({
        text: labels.file,
        items: [await PredefinedMenuItem.new({ item: "CloseWindow" })],
      }),
      await Submenu.new({
        text: labels.edit,
        items: [
          await PredefinedMenuItem.new({ item: "Undo" }),
          await PredefinedMenuItem.new({ item: "Redo" }),
          await separator(),
          await PredefinedMenuItem.new({ item: "Cut" }),
          await PredefinedMenuItem.new({ item: "Copy" }),
          await PredefinedMenuItem.new({ item: "Paste" }),
          await PredefinedMenuItem.new({ item: "SelectAll" }),
        ],
      }),
      await Submenu.new({
        text: labels.view,
        items: [await PredefinedMenuItem.new({ item: "Fullscreen" })],
      }),
      await Submenu.new({
        text: labels.window,
        items: [
          await PredefinedMenuItem.new({ item: "Minimize" }),
          await PredefinedMenuItem.new({ item: "Maximize" }),
          await separator(),
          await PredefinedMenuItem.new({ item: "BringAllToFront" }),
        ],
      }),
    ],
  });
  await menu.setAsAppMenu();
}
