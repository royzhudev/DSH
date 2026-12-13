import type { Logger } from "../logger.js";
import type { TtsSettings } from "../types.js";
import { OpenAiTtsProvider } from "./openai.js";

/** AIRONGCE 的 OpenAI 兼容配音入口；地址固定，用户只需填 API Key、模型和音色。 */
export const AIRONGCE_TTS_BASE_URL = "https://one.airongce.com/v1";
export const DEFAULT_AIRONGCE_TTS_MODEL = "qwen-audio-3.1-tts-plus";

export const AIRONGCE_TTS_MODEL_OPTIONS = [
  { id: "qwen-audio-3.1-tts-plus", label: "Qwen Audio 3.1 TTS Plus · 高质量（推荐）" },
  { id: "qwen-audio-3.1-tts-flash", label: "Qwen Audio 3.1 TTS Flash · 低延迟" },
  { id: "qwen-audio-3.0-tts-plus", label: "Qwen Audio 3.0 TTS Plus" },
] as const;

/** 平台语音工作台提供的角色音色；其他模型/复刻音色仍可直接在音色框输入。 */
export const AIRONGCE_TTS_VOICES = [
  { value: "longanlingxin_v3.1", label: "龙安灵心 · v3.1 女声" },
  { value: "xunanchuan_v3.1", label: "许南川 · v3.1 男声" },
  { value: "longanhuan_v3.1", label: "龙安欢 · v3.1 女声" },
  { value: "longanfengyue_v3.1", label: "龙安风悦 · v3.1 女声" },
] as const;

/**
 * AIRONGCE 声音大模型走 OpenAI 兼容的 /audio/speech，但语音工作台额外要求
 * language_type；沿用语音工作台默认的 Auto，让平台自动识别中文/英文。
 */
export class AirongceTtsProvider extends OpenAiTtsProvider {
  constructor(
    settings: TtsSettings,
    cacheDir: string,
    logger: Logger,
    fetchImpl: typeof fetch = fetch,
  ) {
    super(settings, cacheDir, logger, fetchImpl, "airongce");
  }

  protected override requestExtras(): Record<string, unknown> {
    return { language_type: "Auto" };
  }
}
