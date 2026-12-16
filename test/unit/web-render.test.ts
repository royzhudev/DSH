import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

/** 截取一个顶层 async function 的函数体，防止跨页面的事件绑定混进来。 */
function functionBody(source: string, name: string): string {
  let start = source.indexOf(`async function ${name}(`);
  if (start === -1) start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `找不到函数 ${name}`);
  const brace = source.indexOf("{", start);
  let depth = 0;
  for (let i = brace; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(brace + 1, i);
    }
  }
  throw new Error(`函数 ${name} 没有闭合`);
}

test("网页渲染：素材库和发布页不混入其他页面的事件绑定", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  const materials = functionBody(source, "renderMaterials");
  assert.doesNotMatch(materials, /voicePreview|previewCastVoice|cast-edit-voice/);
  assert.match(materials, /upload-btn/);

  const publish = functionBody(source, "renderPublish");
  assert.doesNotMatch(publish, /openSegmentEdit|submitSegmentEdit|startEditPolling|segment-edit-form/);
  assert.match(publish, /connect-douyin/);
});

test("创作页分镜数量包含 7–10 个分镜选项和自动", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  const create = functionBody(source, "renderCreate");
  assert.match(create, /\[1, 3, 4, 5, 6, 7, 8, 9, 10, Number\(settings\.script\.maxSegments\) \|\| 6\]/);
  assert.match(create, /<option value="auto">自动（按剧情决定，最多 \$\{AUTO_SEGMENTS_MAX\} 个）<\/option>/);
  assert.match(source, /segmentsAuto: document\.getElementById\("segments"\)\?\.value === "auto"/);
  assert.match(source, /segmentsMode: "auto"/);
});

test("创作页目标时长：15 秒默认选中，包含自动和 5/90/120 秒", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  const create = functionBody(source, "renderCreate");
  assert.match(create, /const target = 15;/);
  assert.match(create, /data-value="auto"/);
  assert.match(create, /\[5, 15, 30, 45, 60, 90, 120\]/);
  assert.match(create, /value === target \? "active" : ""/);
  assert.match(source, /durationAuto: activeDuration\?\.dataset\.value === "auto"/);
  assert.match(source, /targetDurationSec: activeDuration\?\.dataset\.value === "auto" \? undefined/);
  assert.match(source, /durationMode: "auto"/);

  const styles = await fs.readFile(path.join(process.cwd(), "web/styles.css"), "utf8");
  assert.match(styles, /\.segmented button\.active\s*\{[^}]*background:\s*var\(--brand\)/s);
  assert.match(styles, /\.seg-duration\s*\{/);
});

test("创作页品控下方有 AI 对话优化框，并带上当前脚本与品控", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  const preview = functionBody(source, "renderPreview");
  assert.match(preview, /renderCreationReview\(data\.review\)[\s\S]*renderScriptChat\(script\)/);
  const chat = functionBody(source, "renderScriptChat");
  assert.match(chat, /AI 优化分镜/);
  assert.match(chat, /当前主题、剧本、分镜和品控/);
  assert.match(chat, /data-chat-apply/);
  const send = functionBody(source, "sendScriptChat");
  assert.match(send, /\/api\/scripts\/refine/);
  assert.match(send, /script: preview\.script/);
  assert.match(send, /messages: chat\.messages/);
  const apply = functionBody(source, "applyScriptChat");
  assert.match(apply, /preview\.script = message\.script/);
  assert.match(apply, /renderPreview\(preview\)/);
});

test("创作页画面风格覆盖真人、2D、3D、定格并显示内置数量", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  assert.match(source, /const styleGroups = \["真人", "2D", "3D", "定格"\]/);
  assert.match(source, /内置 \$\{videoStyles\.length\} 种/);
  assert.match(source, /覆盖真人 \/ 2D \/ 3D \/ 定格/);

});
