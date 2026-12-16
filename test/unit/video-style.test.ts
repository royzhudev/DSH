import assert from "node:assert/strict";
import test from "node:test";
import { VIDEO_STYLE_OPTIONS, isVideoStyleId, videoStyleSuffix } from "../../src/video-style.js";

test("画面风格：真人、2D、3D、定格分组齐全，默认是真人写实", () => {
  const groups = new Set(VIDEO_STYLE_OPTIONS.map((option) => option.group));
  assert.deepEqual([...groups], ["真人", "2D", "3D", "定格"]);
  assert.ok(VIDEO_STYLE_OPTIONS.some((option) => option.id === "live-action"));
  assert.ok(VIDEO_STYLE_OPTIONS.some((option) => option.label === "真人民国怀旧"));
  assert.ok(VIDEO_STYLE_OPTIONS.some((option) => option.label === "真人都市爱情"));
  assert.ok(VIDEO_STYLE_OPTIONS.some((option) => option.label === "2D 吉卜力动画"));
  assert.ok(VIDEO_STYLE_OPTIONS.some((option) => option.label === "2D 像素"));
  assert.ok(VIDEO_STYLE_OPTIONS.some((option) => option.label === "3D 方块世界"));
  assert.ok(VIDEO_STYLE_OPTIONS.some((option) => option.label === "粘土定格动画"));
  assert.ok(VIDEO_STYLE_OPTIONS.length >= 70);
  assert.equal(isVideoStyleId("2d-anime"), true);
  assert.equal(isVideoStyleId("2d-ghibli"), true);
  assert.equal(isVideoStyleId("stop-motion-clay"), true);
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
