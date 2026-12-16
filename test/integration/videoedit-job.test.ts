import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { JobManager } from "../../src/server/jobs.js";
import { silentLogger } from "../../src/logger.js";
import { probeMedia, runFfmpeg } from "../../src/media/ffmpeg.js";
import { saveBgm } from "../../src/bgm.js";
import { makeTempDir, makeTestConfig } from "../helpers.js";

test("任务局部修改：替换指定分镜并自动重新拼接成片", { timeout: 180_000 }, async () => {
  const dir = await makeTempDir();
  const config = makeTestConfig(dir, {
    video: { fps: 24, width: 360, height: 640 },
    // 局部修改只支持百炼视频编辑模型；这里显式选择百炼，避免受默认渠道变化影响。
    videoGen: {
      channel: "bailian-wan3",
      provider: "none",
      protocol: "dashscope",
      baseUrl: "https://dashscope.aliyuncs.com",
    },
  });
  const jobs = new JobManager(config, silentLogger, () => ({
    edit: async (request) => {
      await fs.mkdir(path.dirname(request.outputFile), { recursive: true });
      await runFfmpeg([
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=c=0x884422:s=${config.video.width}x${config.video.height}:d=${request.durationSec}:r=${config.video.fps}`,
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=440:duration=${request.durationSec}`,
        "-shortest",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        request.outputFile,
      ]);
      return {
        file: request.outputFile,
        durationSec: request.durationSec,
        provider: "fake",
        model: "fake-edit",
      };
    },
  }));
  try {
    const record = jobs.create("test-user", config, "局部修改测试", {
      targetDurationSec: 10,
      maxSegments: 2,
      ttsProvider: "silent",
    });
    for (let i = 0; i < 240 && record.state !== "succeeded" && record.state !== "failed"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(record.state, "succeeded", record.error);
    const before = await probeMedia(record.result!.videoPath);
    const segmentBefore = record.result!.segments[0]!;
    assert.equal(segmentBefore.edited, undefined);

    jobs.startVideoEdit(record.id, 1, "把背景改成黄昏的街道");
    for (let i = 0; i < 240 && record.edit?.status === "running"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(record.edit?.status, "succeeded", record.edit?.error);
    assert.equal(record.result!.segments[0]!.edited, true);
    assert.equal(record.result!.segments[0]!.editPrompt, "把背景改成黄昏的街道");
    assert.match(record.result!.segments[0]!.renderedFile ?? "", /^edits\//);
    const after = await probeMedia(record.result!.videoPath);
    assert.equal(after.hasVideo, true);
    assert.equal(after.hasAudio, true);
    assert.ok(Math.abs((after.durationSec ?? 0) - (before.durationSec ?? 0)) < 1.5);
    const savedJson = JSON.parse(await fs.readFile(record.result!.resultPath, "utf8")) as {
      segments: Array<{ edited?: boolean; renderedFile?: string }>;
    };
    assert.equal(savedJson.segments[0]?.edited, true);
    assert.match(savedJson.segments[0]?.renderedFile ?? "", /^edits\//);
    assert.ok(record.result!.segments[1]!.renderedFile);

    // 编辑分镜后仍应保留背景音乐；再次编辑时带上的提示词/景别也要写回结果。
    const audioFile = path.join(dir, "bgm.mp3");
    await runFfmpeg([
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "sine=frequency=660:duration=1",
      "-c:a", "libmp3lame", audioFile,
    ]);
    const savedBgm = await saveBgm(config.libraryDir, audioFile, "编辑后音乐.mp3");
    await jobs.applyBackgroundMusic(record.id, savedBgm.id, 0.2, "编辑后音乐");
    jobs.startVideoEdit(record.id, 2, "把第二个镜头改成夜景", "第二个镜头：夜景街头，霓虹灯，近景", "近景，缓慢推镜");
    const secondEditRunning = (): boolean => record.edit?.status === "running";
    for (let i = 0; i < 240 && secondEditRunning(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(record.edit?.status, "succeeded", record.edit?.error);
    assert.equal(record.result!.bgm?.id, savedBgm.id);
    assert.equal(record.result!.segments[1]!.shot, "近景，缓慢推镜");
    assert.match(record.result!.segments[1]!.shotPrompt ?? "", /夜景街头/);
    const editedWithBgm = await probeMedia(record.result!.videoPath);
    assert.equal(editedWithBgm.hasAudio, true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
