import fs from "node:fs/promises";
import path from "node:path";

export type HostPlatform = "darwin" | "win32" | "linux";

export interface FileInfo {
  size: number;
  mtimeMs: number;
  isFile: boolean;
  isDirectory: boolean;
}

export const hostPlatform = process.platform as HostPlatform;

/** Network access for model APIs. The webview build swaps in Tauri's HTTP client. */
export const httpFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

export function readTextFile(filePath: string): Promise<string> {
  return fs.readFile(filePath, "utf8");
}

export async function readTextFileIfExists(
  filePath: string
): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) return undefined;
    throw error;
  }
}

/**
 * Replace a file through a sibling temporary file so readers never observe a
 * partial write. A failed rename keeps the previous file instead of truncating it.
 */
export async function writeTextFileAtomic(
  filePath: string,
  content: string
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporaryPath, content, "utf8");
    await fs.rename(temporaryPath, filePath);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function getFileInfo(
  filePath: string
): Promise<FileInfo | undefined> {
  try {
    const info = await fs.stat(filePath);
    return {
      size: info.size,
      mtimeMs: info.mtimeMs,
      isFile: info.isFile(),
      isDirectory: info.isDirectory(),
    };
  } catch (error) {
    if (isMissingFileError(error)) return undefined;
    throw error;
  }
}

export function renamePath(from: string, to: string): Promise<void> {
  return fs.rename(from, to);
}

export async function removeFileIfExists(filePath: string): Promise<void> {
  await fs.rm(filePath, { force: true });
}

export function resolveRealPath(filePath: string): Promise<string> {
  return fs.realpath(filePath);
}
