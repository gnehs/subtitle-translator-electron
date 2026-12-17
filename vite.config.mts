import { execFileSync } from "node:child_process";
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { lingui, linguiTransformerBabelPreset } from "@lingui/vite-plugin";
import pkg from "./package.json" with { type: "json" };

const UNKNOWN_COMMIT_SHA = "unknown";

function getCommitSha(): string {
  const configuredSha = process.env.VITE_COMMIT_SHA ?? process.env.GITHUB_SHA;
  if (configuredSha && /^[0-9a-f]{7,40}$/i.test(configuredSha)) {
    return configuredSha.slice(0, 7);
  }

  try {
    return (
      execFileSync("git", ["rev-parse", "--short=7", "HEAD"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || UNKNOWN_COMMIT_SHA
    );
  } catch {
    return UNKNOWN_COMMIT_SHA;
  }
}

const root = import.meta.dirname;
const nodeStreamShim = path.join(root, "src/shims/node-stream.ts");

export default defineConfig(({ mode }) => ({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_COMMIT_SHA__: JSON.stringify(getCommitSha()),
    global: "globalThis",
  },
  resolve: {
    alias: [
      // Browser e2e runs the UI without Tauri, against an in-memory adapter.
      ...(mode === "test"
        ? [{ find: "@/lib/desktop", replacement: path.join(root, "e2e/desktop.mock.ts") }]
        : []),
      { find: "@", replacement: path.join(root, "src") },
      // The backend reaches files and the network through the host port;
      // Node's implementation serves tests, Tauri's serves the app.
      {
        find: /^(.*\/platform\/host)(\.ts)?$/,
        replacement: path.join(root, "electron/main/platform/host.tauri.ts"),
      },
      { find: /^(stream|multipipe|split2)$/, replacement: nodeStreamShim },
    ],
  },
  plugins: [
    tailwindcss(),
    react(),
    lingui(),
    babel({
      presets: [linguiTransformerBabelPreset()],
    }),
  ],
  server: {
    host: "127.0.0.1",
    port: 7777,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: "safari16",
  },
  clearScreen: false,
}));
