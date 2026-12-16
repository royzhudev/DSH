import assert from "node:assert/strict";
import test from "node:test";
import {
  estimateSegmentDurationSec,
  estimateSpeechDurationSec,
  spokenCharCount,
  withEstimatedDurations,
} from "../../src/script/duration.js";
import type { Script } from "../../src/types.js";

test("正常语速估算：标点不计入字数，42 个字约 10 秒", () => {
  assert.equal(spokenCharCount("你好，世界！这是一段测试。"), 10);
  const duration = estimateSpeechDurationSec("一".repeat(42));
  assert.ok(duration > 9 && duration < 12, `42 字正常语速应约 10 秒，实际 ${duration}`);
});

test("自动时长会给每个分镜和整条脚本补上预计秒数", () => {
  const script: Script = {
    title: "自动时长测试",
    summary: "",
    provider: "test",
    segments: [
      { id: 1, narration: "第一镜的旁白稍微长一点，按正常语速来估算。", keywords: ["测试"] },
      {
        id: 2,
        narration: "第二镜使用人物对话。",
        keywords: ["测试"],
        lines: [
          { speaker: "甲", text: "你听说了吗？" },
          { speaker: "乙", text: "当然听说了。" },
        ],
      },
    ],
  };
  const annotated = withEstimatedDurations(script);
  assert.ok(annotated.segments.every((segment) => (segment.estimatedDurationSec ?? 0) > 0));
  const sum = annotated.segments.reduce(
    (total, segment) => total + (segment.estimatedDurationSec ?? 0),
    0,
  );
  assert.equal(annotated.estimatedDurationSec, Math.round(sum * 10) / 10);
  assert.ok(estimateSegmentDurationSec(script.segments[1]!) > 0);
});
