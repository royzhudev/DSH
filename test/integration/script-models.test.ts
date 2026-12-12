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

test("POST /api/settings/script/models 用已保存的 Key 在线返回 AIRONGCE 文本模型", async (t) => {
  const dir = await makeTempDir();
  const calls: Array<{ url: string; authorization: string; method: string }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization") ?? "",
      method: init?.method ?? "GET",
    });
    return jsonResponse({
      object: "list",
      data: [
        { id: "deepseek-v4.1-flash" },
        { id: "qwen3.7-plus" },
        { id: "seedance2.5" },
        { id: "qwen-image-3.0-pro" },
        { id: "text-embedding-v4" },
      ],
    });
  };
  const config = makeTestConfig(dir, {
    server: { port: 0 },
    script: { baseUrl: "https://mock.airongce.test/v1", apiKey: "sk-saved-123" },
  });
  const app = await startServer(config, silentLogger, { cwd: dir, env: {}, fetchImpl });
  t.after(() => app.close());
  const session = await setupTestAdmin(app.url);
  const request = withCookie(session.cookie);

  const response = await jsonRequest(request, `${app.url}/api/settings/script/models`, {});
  assert.equal(response.status, 200, await response.clone().text());
  const data = (await response.json()) as { ok: boolean; models: string[]; total: number };
  assert.equal(data.ok, true);
  assert.equal(data.total, 5);
  assert.deepEqual(data.models, ["deepseek-v4.1-flash", "qwen3.7-plus"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://mock.airongce.test/v1/models");
  assert.equal(calls[0]!.authorization, "Bearer sk-saved-123");
  assert.equal(calls[0]!.method, "GET");
});

test("POST /api/settings/script/models 优先使用刚填入、尚未保存的 Key", async (t) => {
  const dir = await makeTempDir();
  let authorization = "";
  const fetchImpl: typeof fetch = async (_input, init) => {
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    return jsonResponse({ data: [{ id: "deepseek-v4.1-flash" }] });
  };
  const config = makeTestConfig(dir, {
    server: { port: 0 },
    script: { baseUrl: "https://mock.airongce.test/v1", apiKey: "sk-saved-123" },
  });
  const app = await startServer(config, silentLogger, { cwd: dir, env: {}, fetchImpl });
  t.after(() => app.close());
  const session = await setupTestAdmin(app.url);
  const request = withCookie(session.cookie);

  const response = await jsonRequest(request, `${app.url}/api/settings/script/models`, {
    apiKey: "sk-typed-456",
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(authorization, "Bearer sk-typed-456");
});

test("POST /api/settings/script/models 没有 Key 时返回可执行的提示", async (t) => {
  const dir = await makeTempDir();
  let called = 0;
  const fetchImpl: typeof fetch = async () => {
    called += 1;
    return jsonResponse({ data: [] });
  };
  const config = makeTestConfig(dir, {
    server: { port: 0 },
    script: { baseUrl: "https://mock.airongce.test/v1" },
  });
  const app = await startServer(config, silentLogger, { cwd: dir, env: {}, fetchImpl });
  t.after(() => app.close());
  const session = await setupTestAdmin(app.url);
  const request = withCookie(session.cookie);

  const response = await jsonRequest(request, `${app.url}/api/settings/script/models`, {});
  assert.equal(response.status, 400);
  const data = (await response.json()) as { error: { code: string; message: string } };
  assert.equal(data.error.code, "SCRIPT_MODELS_MISSING_API_KEY");
  assert.match(data.error.message, /API Key/);
  assert.equal(called, 0);
});

test("POST /api/settings/script/models 透传 AIRONGCE 的无效令牌提示", async (t) => {
  const dir = await makeTempDir();
  const fetchImpl: typeof fetch = async () =>
    jsonResponse({ error: { message: "Invalid token" } }, 401);
  const config = makeTestConfig(dir, {
    server: { port: 0 },
    script: { baseUrl: "https://mock.airongce.test/v1", apiKey: "sk-bad" },
  });
  const app = await startServer(config, silentLogger, { cwd: dir, env: {}, fetchImpl });
  t.after(() => app.close());
  const session = await setupTestAdmin(app.url);
  const request = withCookie(session.cookie);

  const response = await jsonRequest(request, `${app.url}/api/settings/script/models`, {});
  assert.equal(response.status, 400);
  const data = (await response.json()) as { error: { code: string; message: string } };
  assert.equal(data.error.code, "SCRIPT_MODELS_UNAUTHORIZED");
  assert.match(data.error.message, /API Key/);
});

test("POST /api/settings/script/models 需要登录与设置权限", async (t) => {
  const dir = await makeTempDir();
  const fetchImpl: typeof fetch = async () => jsonResponse({ data: [{ id: "model-a" }] });
  const config = makeTestConfig(dir, {
    server: { port: 0 },
    script: { baseUrl: "https://mock.airongce.test/v1", apiKey: "sk-1" },
  });
  const app = await startServer(config, silentLogger, { cwd: dir, env: {}, fetchImpl });
  t.after(() => app.close());

  const anonymous = await jsonRequest(fetch, `${app.url}/api/settings/script/models`, {});
  assert.equal(anonymous.status, 401);
});
