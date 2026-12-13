import assert from "node:assert/strict";
import test from "node:test";
import {
  isAllowedApiHost,
  parseAllowedApiHost,
} from "../electron/main/utils/api-host.ts";

test("allows HTTPS and HTTP servers, local or remote", () => {
  assert.equal(isAllowedApiHost("https://api.openai.com/v1"), true);
  assert.equal(isAllowedApiHost("http://localhost:11434/v1"), true);
  assert.equal(isAllowedApiHost("http://[::1]:1234/v1"), true);
  assert.equal(isAllowedApiHost("http://192.168.1.20:8080/v1"), true);
  assert.equal(isAllowedApiHost("http://llm.example.com/v1"), true);
});

test("rejects other protocols, credentials, and invalid URLs", () => {
  assert.equal(isAllowedApiHost("ftp://example.com/v1"), false);
  assert.equal(isAllowedApiHost("file:///etc/passwd"), false);
  assert.equal(isAllowedApiHost("https://user:secret@example.com/v1"), false);
  assert.equal(isAllowedApiHost("not a URL"), false);
});

test("returns a parsed URL for callers that need to append paths", () => {
  assert.equal(
    parseAllowedApiHost("https://example.com/api/v1/").pathname,
    "/api/v1/"
  );
});
