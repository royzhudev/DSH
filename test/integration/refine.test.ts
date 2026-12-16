import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startServer } from "../../src/server/server.js";
import { silentLogger } from "../../src/logger.js";
import { makeTempDir, makeTestConfig, setupTestAdmin, withCookie } from "../helpers.js";

const WEB_DIR = path.resolve(fileURLToPath(new URL("../../web", import.meta.url)));

test("分镜对话接口：提交当前脚本与品控，返回可应用的优化脚本", { timeout: 60_000 }, async () => {
  const dir = await makeTempDir();
  let systemPrompt = "";
  const model = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      messages?: Array<{ role: string; content: string }>;
    };
    systemPrompt = body.messages?.find((message) => message.role === "system")?.content ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: "把结尾改成了名字反转。",
                script: {
                  title: "雨夜怀表（优化版）",
                  summary: "外卖员发现怀表里刻着自己的名字。",
                  segments: [
                    { narration: "雨夜，外卖员捡到一块旧怀表。", keywords: ["雨夜"], scene: "街道，夜", shot: "中景" },
                    { narration: "表盖里竟然刻着他自己的名字！", keywords: ["特写"], scene: "街角，夜", shot: "特写" },
                  ],
                },
              }),
            },
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  const address = model.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const config = makeTestConfig(dir, {
    server: { port: 0 },
    script: { provider: "openai", apiKey: "sk-test", baseUrl: `http://127.0.0.1:${port}/v1` },
  });
  const app = await startServer(config, silentLogger, { cwd: dir, env: {}, webDir: WEB_DIR });
  try {
    const session = await setupTestAdmin(app.url);
    const request = withCookie(session.cookie);
    const response = await request(`${app.url}/api/scripts/refine`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        topic: "雨夜街头",
        story: "外卖员捡到一块旧怀表。",
        script: {
          title: "雨夜怀表",
          summary: "外卖员捡到一块旧怀表。",
          segments: [
            { id: 1, narration: "雨夜，外卖员捡到一块旧怀表。", keywords: ["雨夜"] },
            { id: 2, narration: "他翻开表盖，里面刻着一个名字。", keywords: ["特写"] },
          ],
        },
        settings: { durationMode: "auto", segmentsMode: "auto", maxSegments: 10 },
        cast: [],
        messages: [{ role: "user", content: "品控分太低了，帮我优化结尾。" }],
      }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const data = (await response.json()) as {
      reply: string;
      script: { title: string; segments: Array<{ estimatedDurationSec?: number }>; provider: string };
      review: { score: number; items: Array<{ id: string }> };
    };
    assert.equal(data.reply, "把结尾改成了名字反转。");
    assert.equal(data.script.title, "雨夜怀表（优化版）");
    assert.equal(data.script.provider, "assistant");
    assert.ok((data.script.segments[1]?.estimatedDurationSec ?? 0) > 0);
    assert.equal(typeof data.review.score, "number");
    assert.ok(data.review.items.some((item) => item.id === "hook"));
    assert.match(systemPrompt, /当前创作上下文/);
    assert.match(systemPrompt, /他翻开表盖/);
    assert.match(systemPrompt, /hook/);
  } finally {
    await app.close();
    model.close();
    model.closeAllConnections?.();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
