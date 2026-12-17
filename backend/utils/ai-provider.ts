import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { httpFetch } from "../platform/host.ts";

let clientVersion = "dev";

export function setClientVersion(version: string): void {
  clientVersion = version;
}

export function getClientUserAgent(): string {
  return `subtitle-translator/${clientVersion}`;
}

function isOpenCodeHost(apiHost: string): boolean {
  try {
    const { hostname } = new URL(apiHost);
    return hostname === "opencode.ai" || hostname.endsWith(".opencode.ai");
  } catch {
    return false;
  }
}

export function getProviderHeaders({
  apiHost,
  sessionId,
}: {
  apiHost: string;
  sessionId?: string;
}): Record<string, string> {
  return {
    // OpenRouter app attribution
    "HTTP-Referer": "https://github.com/gnehs/subtitle-translator-electron",
    "X-Title": "Subtitle Translator",
    // OpenCode Go routes and caches prompts per session
    ...(sessionId && isOpenCodeHost(apiHost)
      ? { "x-opencode-session": sessionId }
      : {}),
  };
}

export function createChatProvider({
  apiKey,
  apiHost,
  sessionId,
}: {
  apiKey: string;
  apiHost: string;
  sessionId?: string;
}) {
  return createOpenAICompatible({
    name: "openai",
    apiKey,
    baseURL: apiHost,
    headers: getProviderHeaders({ apiHost, sessionId }),
    fetch: fetchWithClientUserAgent,
  });
}

// The AI SDK sets its own user-agent per call, overriding provider headers,
// so the app identity is prepended at the transport instead.
const fetchWithClientUserAgent: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set(
    "user-agent",
    [getClientUserAgent(), headers.get("user-agent")].filter(Boolean).join(" ")
  );
  return httpFetch(input, { ...init, headers });
};
