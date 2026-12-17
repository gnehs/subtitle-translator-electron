import { z } from "zod";
import type { AvailableModel } from "../../../src/types/desktop-api";
import { getClientUserAgent } from "./ai-provider.ts";
import { parseAllowedApiHost } from "./api-host.ts";
import { httpFetch } from "../platform/host.ts";

const modelListSchema = z.object({
  data: z.array(
    z
      .object({
        id: z.string().min(1),
        owned_by: z.string().nullable().optional(),
        type: z.string().nullable().optional(),
      })
      .passthrough()
  ),
});

// Providers that tag models by kind (OpenCode Go, Together, ...) also list
// models that cannot chat. Other providers use the field differently, such as
// Anthropic's `type: "model"`, so only known non-chat kinds are dropped.
const nonChatModelTypes = new Set([
  "embedding",
  "embeddings",
  "decision",
  "rerank",
  "moderation",
  "image",
  "audio",
  "transcription",
  "tts",
]);

function isChatModel(type: string | null | undefined): boolean {
  return !type || !nonChatModelTypes.has(type.toLowerCase());
}

function getModelsUrl(apiHost: string): string {
  const baseUrl = parseAllowedApiHost(apiHost);

  baseUrl.pathname = `${baseUrl.pathname.replace(/\/+$/, "")}/models`;
  baseUrl.search = "";
  baseUrl.hash = "";
  return baseUrl.toString();
}

export async function fetchAvailableModels({
  apiKey,
  apiHost,
}: {
  apiKey: string;
  apiHost: string;
}): Promise<AvailableModel[]> {
  const modelsUrl = getModelsUrl(apiHost);
  const response = await httpFetch(modelsUrl, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
      "User-Agent": getClientUserAgent(),
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Unable to load models (HTTP ${response.status})`);
  }

  let responseBody: unknown;
  try {
    responseBody = await response.json();
  } catch {
    throw new Error("Model list response was not valid JSON");
  }

  const parsed = modelListSchema.safeParse(responseBody);
  if (!parsed.success) {
    throw new Error("Model list response had an unexpected format");
  }

  return parsed.data.data
    .filter(({ type }) => isChatModel(type))
    .map(({ id, owned_by: ownedBy }) => ({
      id,
      ...(ownedBy ? { ownedBy } : {}),
    }));
}
