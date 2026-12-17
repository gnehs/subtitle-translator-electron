import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { platform } from "@tauri-apps/plugin-os";
import type * as NodeHost from "./host.ts";
import type { FileInfo, HostPlatform } from "./host.ts";

export type { FileInfo, HostPlatform } from "./host.ts";

function toHostPlatform(name: string): HostPlatform {
  if (name === "macos") return "darwin";
  if (name === "windows") return "win32";
  return "linux";
}

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  }
}

export const hostPlatform = toHostPlatform(platform());

export const httpFetch: typeof fetch = (input, init) => tauriFetch(input, init);

export function readTextFile(path: string): Promise<string> {
  return call("read_text_file", { path });
}

export async function readTextFileIfExists(path: string): Promise<string | undefined> {
  return (await call<string | null>("read_text_file_if_exists", { path })) ?? undefined;
}

export function writeTextFileAtomic(path: string, content: string): Promise<void> {
  return call("write_text_file_atomic", { path, content });
}

export async function getFileInfo(path: string): Promise<FileInfo | undefined> {
  return (await call<FileInfo | null>("get_file_info", { path })) ?? undefined;
}

export function renamePath(from: string, to: string): Promise<void> {
  return call("rename_path", { from, to });
}

export function removeFileIfExists(path: string): Promise<void> {
  return call("remove_file_if_exists", { path });
}

export function resolveRealPath(path: string): Promise<string> {
  return call("resolve_real_path", { path });
}

// Compile-time check that this module offers everything the Node host does.
({
  hostPlatform,
  httpFetch,
  readTextFile,
  readTextFileIfExists,
  writeTextFileAtomic,
  getFileInfo,
  renamePath,
  removeFileIfExists,
  resolveRealPath,
}) satisfies typeof NodeHost;
