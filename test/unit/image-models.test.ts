import assert from "node:assert/strict";
import test from "node:test";
import { fetchImageModels } from "../../src/imagegen/models.js";

const BASE_URL = "https://one.airongce.com/v1";

test("fetchImageModels 只保留声明支持 image-generation 的模型，并排除当前网关不兼容的 Qwen 3.0 Pro", async () => {
  let requested = "";
  const fetchImpl: typeof fetch = async (input, init) => {
    requested = String(input);
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer sk-image");
    return new Response(
      JSON.stringify({
        data: [
          { id: "deepseek-v4.1-flash", supported_endpoint_types: ["openai"] },
          { id: "qwen-image-3.0-pro", supported_endpoint_types: ["image-generation"] },
          { id: "wan2.7-image-pro", supported_endpoint_types: ["image-generation"] },
          { id: "wan2.7-image", supported_endpoint_types: ["image-generation"] },
          { id: "seedance2.5", supported_endpoint_types: ["video-generation"] },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const result = await fetchImageModels({ baseUrl: BASE_URL, apiKey: "sk-image", fetchImpl });
  assert.equal(requested, `${BASE_URL}/models`);
  assert.deepEqual(result.models, ["wan2.7-image", "wan2.7-image-pro"]);
  assert.equal(result.total, 5);
});

test("fetchImageModels 在缺少 endpoint 声明时按模型名兜底，并过滤不兼容模型", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        data: [
          { id: "some-image-model" },
          { id: "chat-model" },
          { id: "wan2.7-image" },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const result = await fetchImageModels({ baseUrl: BASE_URL, apiKey: "sk-image", fetchImpl });
  assert.deepEqual(result.models, ["some-image-model", "wan2.7-image"]);
  assert.equal(result.total, 3);
});

test("fetchImageModels 没有 Key 时不发请求", async () => {
  let called = false;
  await assert.rejects(
    () =>
      fetchImageModels({
        baseUrl: BASE_URL,
        apiKey: "  ",
        fetchImpl: async () => {
          called = true;
          return new Response("{}");
        },
      }),
    /API Key/,
  );
  assert.equal(called, false);
});
