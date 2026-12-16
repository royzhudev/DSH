import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CONFIG } from "../../src/config.js";
import { silentLogger } from "../../src/logger.js";
import { refineScriptWithModel } from "../../src/script/refine.js";
import type { ScriptSettings } from "../../src/types.js";

const SCRIPT = {
  title: "雨夜怀表",
  summary: "外卖员捡到一块旧怀表。",
  provider: "edited",
  segments: [
    { id: 1, narration: "雨夜，外卖员在路边捡到一块旧怀表。", keywords: ["雨夜"] },
    { id: 2, narration: "他翻开表盖，里面刻着一个名字。", keywords: ["特写"] },
  ],
};

function config(): ScriptSettings {
  return { ...DEFAULT_CONFIG.script, provider: "openai", apiKey: "sk-test", baseUrl: "https://example.test/v1" };
}

test("分镜对话：把当前脚本、品控和对话交给模型，并接收完整优化脚本", async () => {
  let system = "";
  let messages: Array<{ role: string; content: string }> = [];
  const result = await refineScriptWithModel({
    config: config(),
    logger: silentLogger,
    context: {
      topic: "雨夜街头",
      story: "外卖员捡到一块旧怀表。",
      script: SCRIPT,
      review: { score: 50, items: [{ id: "hook", level: "warn", title: "结尾缺少钩子", detail: "加一个反转。" }] },
      settings: { durationMode: "auto", segmentsMode: "auto", maxSegments: 10, visualStyle: "live-action" },
    },
    messages: [
      { role: "user", content: "品控分太低了，按建议优化。" },
    ],
    complete: async (prompt, chat) => {
      system = prompt;
      messages = chat;
      return JSON.stringify({
        reply: "加强了结尾反转，并调整了第二镜的景别。",
        script: {
          title: "雨夜怀表（优化版）",
          summary: "外卖员捡到怀表后发现表盖里的名字。",
          segments: [
            { narration: "雨夜，外卖员在路边捡到一块旧怀表。", keywords: ["雨夜"], scene: "街道，夜", shot: "中景" },
            { narration: "表盖里竟然刻着他自己的名字！", keywords: ["特写"], scene: "街角，夜", shot: "特写" },
          ],
        },
      });
    },
  });
  assert.match(system, /当前创作上下文/);
  assert.match(system, /品控/);
  assert.match(system, /雨夜街头/);
  assert.match(system, /结尾缺少钩子/);
  assert.deepEqual(messages, [{ role: "user", content: "品控分太低了，按建议优化。" }]);
  assert.equal(result.reply, "加强了结尾反转，并调整了第二镜的景别。");
  assert.equal(result.script?.title, "雨夜怀表（优化版）");
  assert.equal(result.script?.segments.length, 2);
  assert.ok((result.script?.estimatedDurationSec ?? 0) > 0);
  assert.equal(result.script?.provider, "assistant");
});

test("分镜对话：模型只回答不改脚本时，不返回 script", async () => {
  const result = await refineScriptWithModel({
    config: config(),
    logger: silentLogger,
    context: {
      topic: "雨夜街头",
      script: SCRIPT,
      settings: { maxSegments: 5 },
    },
    messages: [{ role: "user", content: "现在这样有什么风险？" }],
    complete: async () => JSON.stringify({ reply: "主要风险是结尾钩子偏弱。" }),
  });
  assert.equal(result.reply, "主要风险是结尾钩子偏弱。");
  assert.equal(result.script, undefined);
});

test("分镜对话：没有脚本大模型密钥或返回非 JSON 时明确报错", async () => {
  const noKey = { ...config(), apiKey: "" };
  await assert.rejects(
    refineScriptWithModel({
      config: noKey,
      logger: silentLogger,
      context: { topic: "测试", script: SCRIPT, settings: { maxSegments: 5 } },
      messages: [{ role: "user", content: "优化一下" }],
    }),
    /SCRIPT_API_KEY/,
  );
  await assert.rejects(
    refineScriptWithModel({
      config: config(),
      logger: silentLogger,
      context: { topic: "测试", script: SCRIPT, settings: { maxSegments: 5 } },
      messages: [{ role: "user", content: "优化一下" }],
      complete: async () => "不是 JSON",
    }),
    /不是有效 JSON/,
  );
});
