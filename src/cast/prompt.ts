import type { CastAsset, ScriptSegment } from "../types.js";

export interface ShotPromptInput {
  topic: string;
  index: number;
  total: number;
  segment: ScriptSegment;
  /** 本分镜出场的角色/道具设定。 */
  cast: CastAsset[];
  /** 与上一镜区分用的机位/构图提示；相邻分镜场景镜头相同时由流水线补上。 */
  variation?: string;
  /** 配音关闭时，要求画面模型直接生成台词同期声（模型需支持音频）。 */
  nativeAudio?: boolean;
  /** 创作页选择的画风后缀；未提供时使用横/竖屏真人写实默认值。 */
  styleSuffix?: string;
}

const DEFAULT_STYLE_SUFFIX = "竖屏 9:16，真人实拍，写实电影质感，电影感构图，光线自然，镜头稳定，无文字水印。";
/** 画面模型提示词上限；超出时只截断中间镜头/角色细节，画风头注必须保留。 */
const MAX_PROMPT_CHARS = 1500;

function castLine(asset: CastAsset): string {
  const label = asset.kind === "character" ? "人物" : "道具";
  const description = asset.description ? `${asset.description}。` : "";
  const consistency =
    asset.kind === "character"
      ? "保持参考图的脸型、年龄、发型与人物身份；服装和妆发必须服从本片画面风格，参考图服装只在同一风格下沿用，不要替换人物身份。"
      : "保持参考图的外形、材质、颜色与新旧程度，并按本片画面风格统一呈现。";
  return `${label}「${asset.name}」：${description}${consistency}`;
}

/**
 * 短剧分镜的画面提示词：剧本/镜头信息 + 出场角色与道具的外观设定，
 * 再显式要求跨镜头一致。相同的设定会出现在同一人物/道具的所有分镜里，
 * 配合参考图（图生视频）让后续镜头延续同一形象。
 */
export function buildShotPrompt(input: ShotPromptInput): string {
  const { topic, index, total, segment, cast, variation, nativeAudio, styleSuffix } = input;
  const scene = segment.scene?.trim();
  const shot = segment.shot?.trim();
  // 分镜内容一定要进提示词：相邻分镜的 scene/shot 写得很像时，
  // 只有台词/旁白不同，画面模型才会给出不同的表演与构图。
  const content = [
    ...(segment.lines ?? []).map((line) => `${line.speaker}：${line.text}`),
    ...(segment.lines?.length ? [] : [segment.narration]),
  ]
    .filter(Boolean)
    .join(" ");
  // 画风必须是第一条硬约束。之前把风格放在提示词末尾再整体截断，角色设定一多
  // 就会把画风整段切掉，画面模型只能按场景/台词自由发挥；现在先放画风，再截断
  // 中间细节，保证每个分镜都真正收到用户选择的风格。
  const styleLine = `全片统一画面风格（所有分镜必须一致，不要切换成其他画风）：${
    styleSuffix ?? DEFAULT_STYLE_SUFFIX
  }`;
  const head = [`短剧《${topic}》第 ${index}/${total} 镜。`, styleLine];
  const details = [
    scene ? `场景：${scene}。` : "",
    shot ? `镜头：${shot}。` : "",
    segment.motionOnly ? "只表演指定动作，人物不说话，不添加文字、字幕或旁白。" : content ? `本镜内容：${content}。` : "",
    variation && !segment.presenter ? `本镜构图：${variation}。` : "",
    nativeAudio
      ? "同期声：本镜由画面模型直接生成中文语音，角色按本镜台词自然说话，口型与语音同步，保留环境声；不要添加字幕、文字或旁白配音。"
      : "",
    segment.motionOnly ? (segment.boardId?"保持参考图主体一致，按镜头描述运动。":"保持人物全身可见，镜头稳定，完整呈现动作轨迹。") : segment.presenter
      ? "单人正面口播，锁定机位、构图、服装与环境光，保持嘴部清晰无遮挡。"+(nativeAudio?"只逐字说出本镜内容，保持相同音色和语速，禁止增删台词。":"自然说话，不添加字幕。")
      : "不要重复上一镜的画面与机位；每个分镜必须呈现新的动作或信息。",
    ...cast.map(castLine),
    cast.length > 0
      ? "一致性要求：同一人物/道具在本片不同镜头中外观、服装、光线方向保持一致，延续同一部短剧的影像风格。"
      : "",
  ].filter(Boolean);
  const prompt = [...head, ...details].join("\n");
  if (prompt.length <= MAX_PROMPT_CHARS) return prompt;
  const headText = head.join("\n");
  // 保留画风与片名，只裁剪后面的镜头/角色细节，避免风格被截断。
  return `${headText}\n${details.join("\n").slice(0, Math.max(0, MAX_PROMPT_CHARS - headText.length - 1))}`;
}
