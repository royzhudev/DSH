import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { silentLogger } from "../../src/logger.js";
import { startServer } from "../../src/server/server.js";
import { makeTempDir, makeTestConfig, setupTestAdmin, withCookie } from "../helpers.js";

const WEB_DIR = path.resolve(fileURLToPath(new URL("../../web", import.meta.url)));

function jsonRequest(
  requestImpl: typeof fetch,
  url: string,
  body: unknown,
): Promise<Response> {
  return requestImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("网页 API：在线获取 AIRONGCE 图像模型列表", { timeout: 60_000 }, async (t) => {
  const dir = await makeTempDir();
  const calls: Array<{ url: string; auth: string | null }> = [];
  const config = makeTestConfig(dir, { server: { port: 0 } });
  const app = await startServer(config, silentLogger, {
    cwd: dir,
    env: {},
    webDir: WEB_DIR,
    fetchImpl: async (input, init) => {
      calls.push({
        url: String(input),
        auth: new Headers(init?.headers).get("authorization"),
      });
      return new Response(
        JSON.stringify({
          data: [
            { id: "gpt-4o" },
            { id: "qwen-image-3.0-pro" },
            { id: "seedream-3.0" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const session = await setupTestAdmin(app.url);
  const request = withCookie(session.cookie);
  const response = await jsonRequest(request, `${app.url}/api/settings/image/models`, {
    apiKey: "sk-airongce-test",
  });
  assert.equal(response.status, 200, await response.clone().text());
  const body = (await response.json()) as { ok: boolean; models: string[]; total: number };
  assert.equal(body.ok, true);
  assert.equal(body.total, 3);
  assert.deepEqual(body.models, ["qwen-image-3.0-pro", "seedream-3.0"]);
  assert.equal(calls[0]!.url, "https://one.airongce.com/v1/models");
  assert.equal(calls[0]!.auth, "Bearer sk-airongce-test");

  const missing = await jsonRequest(request, `${app.url}/api/settings/image/models`, {});
  assert.equal(missing.status, 400);
  assert.equal(
    ((await missing.json()) as { error: { code: string } }).error.code,
    "IMAGE_MODELS_MISSING_API_KEY",
  );
});
