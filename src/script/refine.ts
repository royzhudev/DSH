import type { Logger } from "../logger.js";
import type { Script, ScriptSettings } from "../types.js";
import { AppError } from "../errors.js";
import { truncate } from "../util/text.js";
import { withEstimatedDurations } from "./duration.js";
import { OpenAiScriptProvider } from "./openai.js";
import { extractJsonObject, normalizeScript } from "./parse.js";

export interface RefineChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface RefineSettings {
  durationMode?: "auto" | "fixed";
  targetDurationSec?: number;
  segmentsMode?: "auto" | "fixed";
  maxSegments?: number;
  visualStyle?: string;
  dialogue?: boolean;
}

export interface RefineContext {
  topic: string;
  story?: string;
  script: Script;
  review?: unknown;
  settings: RefineSettings;
}

export interface RefineOptions {
  config: ScriptSettings;
  logger: Logger;
  context: RefineContext;
  messages: RefineChatMessage[];
  ttsRate?: number;
  signal?: AbortSignal;
  /** 测试注入；默认使用当前配置的 OpenAI 兼容脚本接口。 */
  complete?: (
    system: string,
    messages: RefineChatMessage[],
    signal?: AbortSignal,
  ) => Promise<string>;
}

export interface RefineResult {
  reply: string;
  script?: Script;
}

const SYSTEM_PROMPT = `你是短视频分镜编辑助手。用户会给出当前创作设定、完整分镜、品控结果和对话历史。
请根据用户最新要求修改分镜；如果用户只是提问或讨论，可以只回答，不修改分镜。

只返回一个 JSON 对象，不要 Markdown 代码块，不要 JSON 以外的文字：
{"reply":"给用户看的中文说明","script":{完整分镜对象}}

规则：
- 只有确实需要修改分镜时才返回 script；不需要修改就省略 script 字段。
- script 必须是完整分镜，不要只返回差异；保留原有 title 和 summary（可优化），segments 按剧情顺序排列。
- 每个 segment 至少包含 narration 或 lines，并尽量保留 keywords、scene、shot、cast；对话模式必须使用 lines（speaker + text），不要写第三人称转述。
- 按品控结果逐条改进：钩子、镜头节奏、景别变化、人物一致性、结尾互动；不要为了凑时长或凑镜头重复内容。
- 遵守当前设定里的目标时长/自动时长、分镜数量/自动分镜、画面风格和对话模式。
- 不要凭空增加无关角色，不要改变用户已经明确要求的剧情事实。
- reply 用简洁中文说明改了什么；如果没有修改，说明原因和下一步建议。`;

function contextPrompt(context: RefineContext): string {
  const payload = {
    topic: context.topic,
    story: context.story ?? "",
    settings: context.settings,
    review: context.review ?? null,
    currentScript: context.script,
  };
  return `当前创作上下文（JSON）：\n${truncate(JSON.stringify(payload), 24_000)}`;
}

export async function refineScriptWithModel(options: RefineOptions): Promise<RefineResult> {
  if (!options.config.apiKey) {
    throw new AppError("对话优化需要先配置脚本大模型（SCRIPT_API_KEY），当前只能使用离线模板。", {
      code: "CONFIG_MISSING_API_KEY",
      status: 400,
    });
  }
  if (options.messages.length === 0) {
    throw new AppError("请先输入要告诉分镜助手的内容", { code: "INVALID_OPTIONS", status: 400 });
  }

  const provider = new OpenAiScriptProvider({ config: options.config, logger: options.logger });
  const complete =
    options.complete ??
    ((system, messages, signal) => provider.complete(system, messages, signal));
  const system = `${SYSTEM_PROMPT}\n\n${contextPrompt(options.context)}`;
  const content = await complete(system, options.messages, options.signal);

  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(content));
  } catch {
    throw new AppError("分镜优化模型返回的内容不是有效 JSON，请重试。", {
      code: "SCRIPT_REFINE_INVALID",
      status: 502,
    });
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new AppError("分镜优化模型没有返回有效结果，请重试。", {
      code: "SCRIPT_REFINE_INVALID",
      status: 502,
    });
  }
  const result = parsed as { reply?: unknown; script?: unknown };
  const reply =
    typeof result.reply === "string" && result.reply.trim()
      ? truncate(result.reply.trim(), 2_000)
      : "已根据对话更新分镜。";
  if (result.script === undefined || result.script === null) return { reply };

  const script = normalizeScript(result.script, {
    provider: "assistant",
    topic: options.context.topic,
    maxSegments: Math.max(1, Math.min(120, options.context.settings.maxSegments ?? options.context.script.segments.length)),
  });
  return {
    reply,
    script: withEstimatedDurations(script, options.ttsRate ?? 1),
  };
}
