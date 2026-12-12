import assert from "node:assert/strict";
import test from "node:test";
import { startServer } from "../../src/server/server.js";
import { silentLogger } from "../../src/logger.js";
import { makeTempDir, makeTestConfig, setupTestAdmin, withCookie } from "../helpers.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function jsonRequest(
  request: typeof fetch,
  url: string,
  body: unknown,
  method = "POST",
): Promise<Response> {
  return request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("POST /api/settings/imagegen/models 优先用刚填入的 Key 返回 AIRONGCE 图片模型", async (t) => {
  const dir = await makeTempDir();
  const calls: Array<{ url: string; authorization: string }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization") ?? "",
    });
    return jsonResponse({
      data: [
        { id: "deepseek-v4.1-flash", supported_endpoint_types: ["openai"] },
        { id: "qwen-image-3.0-pro", supported_endpoint_types: ["image-generation"] },
        { id: "wan2.7-image-pro", supported_endpoint_types: ["image-generation"] },
        { id: "wan2.7-image", supported_endpoint_types: ["image-generation"] },
      ],
    });
  };
  const config = makeTestConfig(dir, {
    server: { port: 0 },
    imageGen: { baseUrl: "https://one.airongce.com/v1", apiKey: "sk-saved-image" },
  });
  const app = await startServer(config, silentLogger, { cwd: dir, env: {}, fetchImpl });
  t.after(() => app.close());
  const session = await setupTestAdmin(app.url);
  const request = withCookie(session.cookie);

  const response = await jsonRequest(request, `${app.url}/api/settings/imagegen/models`, {
    apiKey: "sk-typed-image",
  });
  assert.equal(response.status, 200, await response.clone().text());
  const data = (await response.json()) as { ok: boolean; models: string[]; total: number };
  assert.equal(data.ok, true);
  assert.equal(data.total, 4);
  assert.deepEqual(data.models, ["wan2.7-image", "wan2.7-image-pro"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://one.airongce.com/v1/models");
  assert.equal(calls[0]!.authorization, "Bearer sk-typed-image");
});

test("POST /api/settings/imagegen/models 需要登录", async (t) => {
  const dir = await makeTempDir();
  const config = makeTestConfig(dir, {
    server: { port: 0 },
    imageGen: { baseUrl: "https://one.airongce.com/v1", apiKey: "sk-image" },
  });
  const app = await startServer(config, silentLogger, {
    cwd: dir,
    env: {},
    fetchImpl: async () => jsonResponse({ data: [] }),
  });
  t.after(() => app.close());

  const response = await jsonRequest(fetch, `${app.url}/api/settings/imagegen/models`, {});
  assert.equal(response.status, 401);
});
