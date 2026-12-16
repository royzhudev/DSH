import type { Script, ScriptSegment } from "../types.js";

/**
 * 正常口播语速：中文短视频/短剧的旁白大约每秒 4.2 个有效字。
 * 这里只用于创作页的“自动时长”估算；成片仍以 TTS/画面模型的实际时长为准。
 */
export const NORMAL_SPEECH_CHARS_PER_SEC = 4.2;

const PUNCTUATION = /[\s，。！？、；：,.!?;:"'“”‘’（）()【】《》〈〉…—~\-]/g;
const SENTENCE_BREAK = /[。！？!?；;]/g;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 只统计真正念出来的字符，标点和空白不计入语速。 */
export function spokenCharCount(text: string): number {
  return text.replace(PUNCTUATION, "").length;
}

/** 一段文案在正常语速下的朗读时长；包含少量句间呼吸和收尾余量。 */
export function estimateSpeechDurationSec(text: string, rate = 1): number {
  const chars = spokenCharCount(text);
  if (chars === 0) return 1.5;
  const safeRate = Number.isFinite(rate) && rate > 0 ? Math.min(2, Math.max(0.5, rate)) : 1;
  const sentences = (text.match(SENTENCE_BREAK) ?? []).length;
  // 句间停顿 + 每镜收尾留一点气口，避免估算比实际配音短太多。
  const pauseSec = Math.min(3, Math.max(0, sentences - 1) * 0.18) + 0.2;
  return round1(Math.max(1.5, chars / (NORMAL_SPEECH_CHARS_PER_SEC * safeRate) + pauseSec));
}

/** 分镜要念的内容：对话模式按台词；否则按旁白。 */
export function segmentSpokenText(segment: ScriptSegment): string {
  if (segment.lines?.length) return segment.lines.map((line) => line.text).join(" ");
  return segment.narration;
}

/** 单个分镜的预计时长；对话换人时补一点自然停顿。 */
export function estimateSegmentDurationSec(segment: ScriptSegment, rate = 1): number {
  const speech = estimateSpeechDurationSec(segmentSpokenText(segment), rate);
  const turns = segment.lines?.length ? Math.max(0, segment.lines.length - 1) : 0;
  return round1(speech + turns * 0.14);
}

/**
 * 给脚本补上按正常语速估算的每镜时长和总时长。
 * 模型/用户编辑后的脚本都会走这里，预览页据此标出“预计 x 秒”。
 */
export function withEstimatedDurations(script: Script, rate = 1): Script {
  let total = 0;
  const segments = script.segments.map((segment) => {
    const estimatedDurationSec = estimateSegmentDurationSec(segment, rate);
    total += estimatedDurationSec;
    return { ...segment, estimatedDurationSec };
  });
  return { ...script, segments, estimatedDurationSec: round1(total) };
}
