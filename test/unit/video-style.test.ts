import assert from "node:assert/strict";
import test from "node:test";
import { VIDEO_STYLE_OPTIONS, isVideoStyleId, videoStyleSuffix } from "../../src/video-style.js";

test("画面风格：真人、2D、3D 分组齐全，默认是真人写实", () => {
  const groups = new Set(VIDEO_STYLE_OPTIONS.map((option) => option.group));
  assert.deepEqual([...groups], ["真人", "2D", "3D"]);
  assert.ok(VIDEO_STYLE_OPTIONS.some((option) => option.id === "live-action"));
  assert.ok(VIDEO_STYLE_OPTIONS.some((option) => option.label === "真人民国怀旧"));
  assert.equal(isVideoStyleId("2d-anime"), true);
  assert.equal(isVideoStyleId("unknown"), false);
});

test("画面风格后缀：横屏 16:9 与 2D 画风会写进分镜提示词", () => {
  const suffix = videoStyleSuffix("2d-anime", "16:9");
  assert.match(suffix, /横屏 16:9/);
  assert.match(suffix, /2D 动漫/);
  const fallback = videoStyleSuffix(undefined, undefined);
  assert.match(fallback, /竖屏 9:16/);
  assert.match(fallback, /真人/);
});
