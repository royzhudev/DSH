import assert from "node:assert/strict";
import test from "node:test";
import { buildJobConfig, validateOptions } from "../../src/server/jobs.js";
import { makeTempDir, makeTestConfig } from "../helpers.js";

test("任务选项：百炼与 ElevenLabs 配音供应商都能通过校验", async () => {
  const dir = await makeTempDir();
  const config = makeTestConfig(dir);
  for (const provider of ["bailian", "elevenlabs"] as const) {
    assert.doesNotThrow(
      () => validateOptions({ ttsProvider: provider }, config),
      `供应商 ${provider} 不应被拒绝`,
    );
  }
  assert.throws(
    () => validateOptions({ ttsProvider: "bogus" as never }, config),
    /不支持的配音供应商/,
  );
  assert.doesNotThrow(() => validateOptions({ voice: "x".repeat(120) }, config));
  assert.throws(() => validateOptions({ voice: "x".repeat(121) }, config), /音色名称/);
});

test("任务选项：画面模型、比例和风格应用到本次任务配置", async () => {
  const dir = await makeTempDir();
  const config = makeTestConfig(dir);
  const landscape = buildJobConfig(config, {
    videoModel: "seedance2.5",
    aspectRatio: "16:9",
    visualStyle: "2d-anime",
  });
  assert.equal(landscape.videoGen.model, "seedance2.5");
  assert.equal(landscape.videoGen.ratio, "16:9");
  assert.equal(landscape.video.width, 1920);
  assert.equal(landscape.video.height, 1080);
  const portrait = buildJobConfig(config, { aspectRatio: "9:16" });
  assert.equal(portrait.videoGen.ratio, "9:16");
  assert.equal(portrait.video.width, 1080);
  assert.equal(portrait.video.height, 1920);
  assert.throws(() => validateOptions({ videoModel: "not-a-model" }, config), /不支持模型/);
  assert.throws(() => validateOptions({ aspectRatio: "1:1" as never }, config), /画面比例/);
  assert.throws(() => validateOptions({ visualStyle: "not-a-style" }, config), /画面风格/);
});

test("任务选项：配音模块关闭时，openai/airongce 缺 Key 不再拒绝", async () => {
  const dir = await makeTempDir();
  const disabled = makeTestConfig(dir, { tts: { enabled: false, provider: "openai" } });
  assert.doesNotThrow(() => buildJobConfig(disabled, { ttsProvider: "openai" }));
  const enabled = makeTestConfig(dir, { tts: { enabled: true, provider: "silent" } });
  enabled.tts.provider = "airongce";
  enabled.tts.apiKey = "";
  assert.throws(
    () => buildJobConfig(enabled, { ttsProvider: "airongce" }),
    /AIRONGCE 但未配置 API Key/,
  );
});

test("任务选项：一镜到底允许 1 个分镜，0 个仍拒绝", async () => {
  const dir = await makeTempDir();
  const config = makeTestConfig(dir);
  assert.doesNotThrow(() => validateOptions({ maxSegments: 1 }, config));
  assert.doesNotThrow(() => validateOptions({ maxSegments: 20 }, config));
  assert.throws(() => validateOptions({ maxSegments: 0 }, config), /分镜数量/);
  assert.throws(() => validateOptions({ maxSegments: 121 }, config), /分镜数量/);
});

test("任务选项：自动时长跳过固定秒数校验，不覆盖设置里的目标", async () => {
  const dir = await makeTempDir();
  const config = makeTestConfig(dir);
  assert.doesNotThrow(() => validateOptions({ durationAuto: true, targetDurationSec: 1 }, config));
  const next = buildJobConfig(config, { durationAuto: true, targetDurationSec: 1 });
  assert.equal(next.script.targetDurationSec, config.script.targetDurationSec);
  assert.throws(() => validateOptions({ targetDurationSec: 1 }, config), /目标时长/);
});

test("任务选项：自动分镜跳过固定数量校验，并限制在安全上限", async () => {
  const dir = await makeTempDir();
  const config = makeTestConfig(dir);
  assert.doesNotThrow(() => validateOptions({ segmentsAuto: true, maxSegments: 0 }, config));
  const next = buildJobConfig(config, { segmentsAuto: true, maxSegments: 1 });
  assert.equal(next.script.maxSegments, 10);
  assert.throws(() => validateOptions({ maxSegments: 0 }, config), /分镜数量/);
});
