import assert from "node:assert/strict";
import test from "node:test";
import {
  createChatProvider,
  getProviderHeaders,
  setClientVersion,
} from "../electron/main/utils/ai-provider.ts";

const OPENCODE_GO = "https://opencode.ai/inference/go/openai/v1";

test("sends the session ID only to OpenCode", () => {
  assert.equal(
    getProviderHeaders({ apiHost: OPENCODE_GO, sessionId: "s-1" })[
      "x-opencode-session"
    ],
    "s-1"
  );
  assert.equal(
    "x-opencode-session" in
      getProviderHeaders({ apiHost: "https://openrouter.ai/api/v1", sessionId: "s-1" }),
    false
  );
});

test("chat requests carry the user agent and session header", async (t) => {
  setClientVersion("2.0.2");
  let captured: Headers | undefined;
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    captured = new Headers(init?.headers);
    return new Response(
      JSON.stringify({
        id: "c",
        created: 0,
        model: "glm-5.3",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
      }),
      { headers: { "Content-Type": "application/json" } }
    );
  });

  const { generateText } = await import("ai");
  const provider = createChatProvider({
    apiKey: "test-key",
    apiHost: OPENCODE_GO,
    sessionId: "file-session",
  });
  await generateText({ model: provider("glm-5.3"), prompt: "hi" });

  assert.equal(captured?.get("x-opencode-session"), "file-session");
  assert.match(captured?.get("user-agent") ?? "", /^subtitle-translator\/2\.0\.2\b/);
});
