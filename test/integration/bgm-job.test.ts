import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { JobManager } from "../../src/server/jobs.js";
import { silentLogger } from "../../src/logger.js";
import { probeMedia, runFfmpeg } from "../../src/media/ffmpeg.js";
import { saveBgm } from "../../src/bgm.js";
import { makeTempDir, makeTestConfig } from "../helpers.js";

test("任务背景音乐：混入、更新音量并恢复原成片", { timeout: 180_000 }, async () => {
  const dir = await makeTempDir();
  const config = makeTestConfig(dir, {
    videoGen: { channel: "none", provider: "none" },
  });
  const jobs = new JobManager(config, silentLogger);
  try {
    const record = jobs.create("test-user", config, "背景音乐测试", {
      targetDurationSec: 5,
      maxSegments: 1,
      ttsProvider: "silent",
    });
    for (let i = 0; i < 240 && record.state !== "succeeded" && record.state !== "failed"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(record.state, "succeeded", record.error);
    const original = await probeMedia(record.result!.videoPath);
    const audioFile = path.join(dir, "bgm-source.mp3");
    await runFfmpeg([
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=660:duration=1",
      "-c:a",
      "libmp3lame",
      audioFile,
    ]);
    const saved = await saveBgm(config.libraryDir, audioFile, "测试音乐.mp3");

    await jobs.applyBackgroundMusic(record.id, saved.id, 0.2, "测试音乐");
    assert.equal(record.result!.bgm?.id, saved.id);
    assert.equal(record.result!.bgm?.volume, 0.2);
    assert.ok(record.result!.mediaUpdatedAt);
    const mixed = await probeMedia(record.result!.videoPath);
    assert.equal(mixed.hasAudio, true);
    assert.ok(Math.abs((mixed.durationSec ?? 0) - (original.durationSec ?? 0)) < 0.5);
    assert.ok(await fs.stat(path.join(path.dirname(record.result!.videoPath), "video-nobgm.mp4")));

    // 再次更新音量时从无 BGM 备份重新混音，避免叠音；备份仍是原成片。
    await jobs.applyBackgroundMusic(record.id, saved.id, 0.35, "测试音乐");
    assert.equal(record.result!.bgm?.volume, 0.35);

    await jobs.removeBackgroundMusic(record.id);
    assert.equal(record.result!.bgm, undefined);
    const restored = await probeMedia(record.result!.videoPath);
    assert.ok(Math.abs((restored.durationSec ?? 0) - (original.durationSec ?? 0)) < 0.5);
    await assert.rejects(
      fs.stat(path.join(path.dirname(record.result!.videoPath), "video-nobgm.mp4")),
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
