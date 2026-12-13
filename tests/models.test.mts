import assert from "node:assert/strict";
import test from "node:test";
import { fetchAvailableModels } from "../electron/main/utils/models.ts";

function mockModelList(t: test.TestContext, data: unknown[]) {
  t.mock.method(globalThis, "fetch", async () =>
    new Response(JSON.stringify({ object: "list", data }), {
      headers: { "Content-Type": "application/json" },
    })
  );
}

const list = () =>
  fetchAvailableModels({
    apiKey: "test-key",
    apiHost: "https://opencode.ai/inference/go/openai/v1",
  });

test("drops embedding and decision models from typed lists", async (t) => {
  mockModelList(t, [
    { id: "glm-5.3", type: "chat", owned_by: "opencode" },
    { id: "text-embedding-3-small", type: "embedding" },
    { id: "jev-1.14", type: "decision" },
  ]);
  assert.deepEqual(await list(), [{ id: "glm-5.3", ownedBy: "opencode" }]);
});

test("keeps models whose type is missing or not a known non-chat kind", async (t) => {
  mockModelList(t, [
    { id: "gpt-6" },
    { id: "claude-haiku-5-5", type: "model" },
    { id: "llama-5", type: "language" },
  ]);
  assert.deepEqual(
    (await list()).map(({ id }) => id),
    ["gpt-6", "claude-haiku-5-5", "llama-5"]
  );
});
