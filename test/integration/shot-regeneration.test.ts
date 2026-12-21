import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { JobManager } from "../../src/server/jobs.js";
import { silentLogger } from "../../src/logger.js";
import { probeMedia } from "../../src/media/ffmpeg.js";
import type { VideoGenProvider } from "../../src/types.js";
import { generateTestClip, makeTempDir, makeTestConfig } from "../helpers.js";

test("AIRONGCE 等非百炼渠道：按新提示词重绘单镜并保留原音轨/字幕", { timeout: 180_000 }, async () => {
  const dir = await makeTempDir();
  const config = makeTestConfig(dir, {
    video: { fps: 15, width: 360, height: 640 },
    videoGen: { channel: "none", provider: "none" },
  });
  const generatedClip = path.join(dir, "generated.mp4");
  await generateTestClip(generatedClip, { durationSec: 1.5, size: "360x640" });
  const requests: string[] = [];
  const provider: VideoGenProvider = {
    name: "fake",
    model: "fake-model",
    generate: async (request, outputDir) => {
      requests.push(request.prompt);
      await fs.mkdir(outputDir, { recursive: true });
      return { file: generatedClip, durationSec: 1.5, provider: "fake", model: "fake-model" };
    },
  };
  const jobs = new JobManager(config, silentLogger, undefined, undefined, {
    skipRestore: true,
    videoGenFactory: () => provider,
  });
  try {
    const record = jobs.create("test-user", config, "重绘测试", {
      targetDurationSec: 5,
      maxSegments: 1,
      ttsProvider: "silent",
    });
    for (let i = 0; i < 240 && record.state !== "succeeded" && record.state !== "failed"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(record.state, "succeeded", record.error);
    assert.ok((record.result!.segments[0]!.cues?.length ?? 0) > 0);

    // 任务创建后模拟用户切到 AIRONGCE；重绘走通用画面生成，而不是百炼视频编辑接口。
    record.config.videoGen = {
      ...record.config.videoGen,
      channel: "airongce-seedance",
      provider: "http",
      apiKey: "test-key",
      model: "seedance2.0-mini",
      clipDurationSec: 2,
    };
    jobs.startVideoEdit(
      record.id,
      1,
      "画面提示词：雨夜街头，红色霓虹灯，女生撑透明伞回头\n景别与运镜：近景，缓慢推镜",
      "雨夜街头，红色霓虹灯，女生撑透明伞回头",
      "近景，缓慢推镜",
    );
    for (let i = 0; i < 240 && record.edit?.status === "running"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(record.edit?.status, "succeeded", record.edit?.error);
    assert.equal(requests.length, 1);
    assert.match(requests[0] ?? "", /雨夜街头/);
    const segment = record.result!.segments[0]!;
    assert.equal(segment.edited, true);
    assert.equal(segment.shot, "近景，缓慢推镜");
    assert.equal(segment.shotPrompt, "雨夜街头，红色霓虹灯，女生撑透明伞回头");
    assert.match(segment.renderedFile ?? "", /^edits\/regen-/);
    const before=segment.renderedFile;
    jobs.startVideoEdit(record.id,1,"白天",undefined,undefined,true);
    for(let i=0;i<240&&String(record.edit?.status)==="running";i++)await new Promise(r=>setTimeout(r,100));
    assert.equal(record.edit?.status,"succeeded",record.edit?.error);
    assert.equal(record.result!.segments[0].renderedFile,before);
    assert.equal(record.result!.takes?.at(-1)?.segment.editPrompt,"白天");
    assert.ok(record.result!.takes?.at(-1)?.segment.cleanFile);
    const video = await probeMedia(record.result!.videoPath);
    assert.equal(video.hasVideo, true);
    assert.equal(video.hasAudio, true);
    assert.ok(Math.abs((video.durationSec ?? 0) - (record.result!.durationSec ?? 0)) < 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
