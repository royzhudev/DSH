import assert from "node:assert/strict";
import test from "node:test";
import { AppError } from "../../src/errors.js";
import { fetchScriptModels, isChatScriptModel } from "../../src/script/models.js";

const BASE_URL = "https://one.airongce.com/v1";

function jwtResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("fetchScriptModels 用 Bearer 令牌读取 /v1/models，过滤非文本模型并去重排序", async () => {
  let calledUrl = "";
  let calledAuth = "";
  const fetchImpl: typeof fetch = async (input, init) => {
    calledUrl = String(input);
    calledAuth = new Headers(init?.headers).get("authorization") ?? "";
    return jwtResponse({
      object: "list",
      data: [
        { id: "deepseek-v4.1-flash" },
        { id: "qwen3.7-plus" },
        { id: "deepseek-v4.1-flash" },
        { id: "Seedance 2.0" },
        { id: "seedance2.5" },
        { id: "MiniMax-H3" },
        { id: "wan2.7-image-pro" },
        { id: "qwen-image-3.0-pro" },
        { id: "qwen-audio-3.0-tts-plus" },
        { id: "text-embedding-v4" },
        { id: "  " },
        { id: 42 },
      ],
    });
  };

  const result = await fetchScriptModels({
    baseUrl: `${BASE_URL}/`,
    apiKey: " sk-airongce ",
    fetchImpl,
  });

  assert.equal(calledUrl, `${BASE_URL}/models`);
  assert.equal(calledAuth, "Bearer sk-airongce");
  assert.equal(result.total, 9);
  assert.deepEqual(result.models, ["deepseek-v4.1-flash", "qwen3.7-plus"]);
});

test("fetchScriptModels 在命名规则全部不命中时保留完整列表", async () => {
  const fetchImpl: typeof fetch = async () =>
    jwtResponse({ data: [{ id: "model-a" }, { id: "model-b" }] });
  const result = await fetchScriptModels({ baseUrl: BASE_URL, apiKey: "sk-1", fetchImpl });
  assert.deepEqual(result.models, ["model-a", "model-b"]);
});

test("fetchScriptModels 遇到 401 给出可执行的令牌提示", async () => {
  const fetchImpl: typeof fetch = async () =>
    jwtResponse({ error: { message: "Invalid token" } }, 401);
  await assert.rejects(
    fetchScriptModels({ baseUrl: BASE_URL, apiKey: "sk-bad", fetchImpl }),
    (error: unknown) =>
      error instanceof AppError &&
      error.status === 400 &&
      error.code === "SCRIPT_MODELS_UNAUTHORIZED" &&
      /API Key/.test(error.message),
  );
});

test("fetchScriptModels 在上游错误里带上状态码与原文", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response("upstream exploded", { status: 502 });
  await assert.rejects(
    fetchScriptModels({ baseUrl: BASE_URL, apiKey: "sk-1", fetchImpl }),
    (error: unknown) =>
      error instanceof AppError &&
      error.status === 502 &&
      error.code === "SCRIPT_MODELS_FAILED" &&
      error.message.includes("502") &&
      error.message.includes("upstream exploded"),
  );
});

test("fetchScriptModels 没有 Key 时直接报错且不发起请求", async () => {
  let called = 0;
  const fetchImpl: typeof fetch = async () => {
    called += 1;
    return jwtResponse({ data: [] });
  };
  await assert.rejects(
    fetchScriptModels({ baseUrl: BASE_URL, apiKey: "  ", fetchImpl }),
    (error: unknown) =>
      error instanceof AppError && error.code === "SCRIPT_MODELS_MISSING_API_KEY",
  );
  assert.equal(called, 0);
});

test("fetchScriptModels 超时给出网络重试提示", async () => {
  const controller = new AbortController();
  const fetchImpl: typeof fetch = async () => {
    controller.abort();
    throw new DOMException("aborted", "AbortError");
  };
  await assert.rejects(
    fetchScriptModels({
      baseUrl: BASE_URL,
      apiKey: "sk-1",
      fetchImpl,
      signal: controller.signal,
    }),
    (error: unknown) =>
      error instanceof AppError && error.status === 504 && error.code === "SCRIPT_MODELS_TIMEOUT",
  );
});

test("fetchScriptModels 响应不是 JSON 时给出明确错误", async () => {
  const fetchImpl: typeof fetch = async () => new Response("<html>bad</html>", { status: 200 });
  await assert.rejects(
    fetchScriptModels({ baseUrl: BASE_URL, apiKey: "sk-1", fetchImpl }),
    (error: unknown) =>
      error instanceof AppError && error.code === "SCRIPT_MODELS_INVALID_RESPONSE",
  );
});

test("isChatScriptModel 只放行文本模型", () => {
  assert.equal(isChatScriptModel("deepseek-v4.1-flash"), true);
  assert.equal(isChatScriptModel("qwen3-vl-plus"), true);
  assert.equal(isChatScriptModel("MiniMax/MiniMax-M3"), true);
  assert.equal(isChatScriptModel("qwen-image-3.0-pro"), false);
  assert.equal(isChatScriptModel("qwen-audio-3.0-tts-plus"), false);
  assert.equal(isChatScriptModel("text-embedding-v4"), false);
  assert.equal(isChatScriptModel("seedance2.5"), false);
  assert.equal(isChatScriptModel("MiniMax-H3"), false);
  assert.equal(isChatScriptModel("   "), false);
});

test("fetchScriptModels 把非数组的 data 当作空列表并给出明确错误", async () => {
  const fetchImpl: typeof fetch = async () => jwtResponse({ data: { id: "not-a-list" } });
  await assert.rejects(
    fetchScriptModels({ baseUrl: BASE_URL, apiKey: "sk-1", fetchImpl }),
    (error: unknown) => error instanceof AppError && error.code === "SCRIPT_MODELS_EMPTY",
  );
});
