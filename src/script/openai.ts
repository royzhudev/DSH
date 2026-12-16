import { AppError } from "../errors.js";
import type { Logger } from "../logger.js";
import type { Script, ScriptProvider, ScriptRequest, ScriptSettings } from "../types.js";
import { truncate } from "../util/text.js";
import { VIDEO_STYLE_OPTIONS } from "../video-style.js";
import { normalizeScript, parseScriptJson } from "./parse.js";

const SYSTEM_PROMPT = `你是一名资深短剧编导，擅长把主题或剧本拆成竖屏短剧分镜。
你要保证同一人物、同一道具在后续镜头里外观和设定一致，不能前后矛盾。
你的输出必须是严格合法的 JSON，不要包含 Markdown 代码围栏、注释或任何额外说明。`;

function castSection(request: ScriptRequest): string {
  const cast = request.cast ?? [];
  if (cast.length === 0) return "";
  const lines = cast.map(
    (item) =>
      `- ${item.kind === "character" ? "人物" : "道具"}「${item.name}」：${item.description || "（未填写外观设定，请保持名称与身份一致）"}`,
  );
  return `

角色/道具设定（必须原样使用这些名称，不得改名或替换外观）：
${lines.join("\n")}
要求：每个分镜用 cast 列出该镜头出场的名称（只能来自上面的清单，没有出场就给空数组）；
同一人物/道具的服装、发型、年龄、外形在整条片子里保持不变。`;
}

function styleSection(request: ScriptRequest): string {
  if (!request.visualStyle) return "";
  const style = VIDEO_STYLE_OPTIONS.find((option) => option.id === request.visualStyle);
  if (!style) return "";
  return `

全片画面风格（所有分镜必须统一为「${style.label}」）：
${style.prompt}
写 scene 和 shot 时必须延续这一画风；不要在场景里写与画风冲突的实拍、动画或渲染方式，也不要让不同分镜切换风格。`;
}

function storySection(request: ScriptRequest): string {
  const story = request.story?.trim();
  if (!story) return "";
  return `

用户提供的剧本/大纲（必须严格按此改编，不得改变人物关系、关键情节与结局）：
"""
${story.slice(0, 6000)}
"""`;
}

function buildUserPrompt(request: ScriptRequest): string {
  const tags =
    request.availableTags.length > 0
      ? request.availableTags.slice(0, 40).join("、")
      : "（素材库暂无可选标签，请给出通用画面关键词）";
  const dialogue = request.dialogue === true;
  const format = dialogue
    ? `7. 只输出如下结构的 JSON（对话模式：每个分镜用 lines 给出 2 到 4 句人物台词，speaker 必须是上面清单里的角色名；narration 用“角色：台词”按顺序拼接，供字幕兜底）：
{
  "title": "短剧标题，20 字以内",
  "summary": "一句话概括",
  "segments": [
    {
      "narration": "林小满：我没拿你的东西。 客人：那它是怎么消失的？",
      "lines": [
        { "speaker": "林小满", "text": "我没拿你的东西。" },
        { "speaker": "客人", "text": "那它是怎么消失的？" }
      ],
      "keywords": ["画面关键词1", "画面关键词2"],
      "durationHintSec": 7,
      "scene": "老城区咖啡馆，傍晚，暖色台灯",
      "shot": "中景，两人对峙，镜头缓慢推进",
      "cast": ["林小满", "客人"]
    }
  ]
}`
    : `7. 只输出如下结构的 JSON：
{
  "title": "视频标题，20 字以内",
  "summary": "一句话概括",
  "segments": [
    {
      "narration": "这一段的口播文案",
      "keywords": ["画面关键词1", "画面关键词2"],
      "durationHintSec": 7,
      "scene": "老城区咖啡馆，傍晚，暖色台灯",
      "shot": "中景，女主推门进来，镜头缓慢跟随",
      "cast": ["林小满", "旧怀表"]
    }
  ]
}`;
  const speech = dialogue
    ? "这是人物对话短剧：每个分镜写 2 到 4 句台词，用 lines 按说话顺序输出（speaker 用角色名）；台词要口语化、有冲突和反转，每句不超过 30 个汉字；不要写第三人称旁白，不要用“他说”“她问”这类转述。"
    : "每个分镜的口播文案 20 到 60 个汉字，口语化、有节奏，开头 2 秒内抓住注意力，结尾有总结或互动引导。";
  const durationRule = request.durationAuto
    ? "1. 不预设总时长：按内容和正常口播语速自然展开，不要为了凑时长重复、拖沓或硬加内容。"
    : `1. 目标总时长约 ${request.targetDurationSec} 秒。`;
  const segmentRule = request.segmentsAuto
    ? request.maxSegments <= 1
      ? "2. 分镜数量固定 1 个：一镜到底，全程不切镜，画面在同一个场景里连续推进。"
      : request.maxSegments <= 2
        ? "2. 分镜数量按剧情自然决定：通常 1 到 2 个，最多不超过 2 个；剧情适合一镜到底时不要硬拆。"
        : request.maxSegments <= 8
          ? `2. 分镜数量按剧情自然决定：根据场景变化、动作和情绪转折拆镜，通常 3 到 ${request.maxSegments} 个；剧情确实适合一镜到底时可以只写 1 个，但最多不超过 ${request.maxSegments} 个。不要为凑数拆镜头，也不要把多个关键转折压进一个镜头。`
          : `2. 分镜数量按剧情自然决定：根据场景变化、动作和情绪转折拆镜，通常 3 到 8 个；剧情确实适合一镜到底时可以只写 1 个，只有内容确实需要时才增加，最多不超过 ${request.maxSegments} 个。不要为凑数拆镜头，也不要把多个关键转折压进一个镜头。`
    : request.maxSegments <= 1
      ? "2. 只写 1 个分镜：一镜到底，全程不切镜，画面在同一个场景里连续推进。"
      : request.maxSegments === 2
        ? "2. 拆成 2 个分镜。"
        : `2. 拆成 3 到 ${request.maxSegments} 个分镜。`;
  return `请围绕主题「${request.topic}」写一条竖屏短剧脚本。${styleSection(request)}${storySection(request)}${castSection(request)}

硬性要求：
${durationRule}
${segmentRule}
3. ${speech}
4. 每个分镜给出 2 到 4 个画面检索关键词，优先从以下素材标签中选择：${tags}
5. 每个分镜补全 scene（场景：地点/时间/光线）和 shot（镜头：景别、人物动作、构图），用于画面生成。
${
    request.maxSegments <= 1
      ? "6. 一镜到底：画面只用一个连续镜头，不切换机位或场景；用人物动作、走位和光线变化推进剧情。"
      : "6. 每个分镜必须推进剧情：不要重复前面分镜的台词、场景或镜头描述，相邻分镜的景别/机位要有变化，避免成片看起来是同一个镜头反复播放。"
  }
7. 不要出现 Markdown、序号、括号说明、表情符号或英文标签。
${format}`;
}
export interface OpenAiScriptOptions {
  config: ScriptSettings;
  logger: Logger;
  fetchImpl?: typeof fetch;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
  error?: { message?: string };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class OpenAiScriptProvider implements ScriptProvider {
  readonly name = "openai";
  private readonly config: ScriptSettings;
  private readonly logger: Logger;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiScriptOptions) {
    this.config = options.config;
    this.logger = options.logger;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generate(request: ScriptRequest, signal?: AbortSignal): Promise<Script> {
    const apiKey = this.config.apiKey;
    if (!apiKey) {
      throw new AppError("未配置脚本接口密钥 SCRIPT_API_KEY", { code: "CONFIG_MISSING_API_KEY" });
    }

    const body = {
      model: this.config.model,
      temperature: this.config.temperature,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: buildUserPrompt(request) },
      ],
    };

    const content = await this.requestCompletion(body, apiKey, signal);
    const script = normalizeScript(parseScriptJson(content), {
      provider: this.name,
      topic: request.topic,
      maxSegments: request.maxSegments,
    });
    this.logger.info(`脚本生成完成：${script.segments.length} 个分镜（${this.config.model}）`);
    return script;
  }

  /** 用同一套脚本模型做多轮对话/分镜优化；仍然走脚本接口的鉴权、超时和重试。 */
  async complete(
    system: string,
    messages: Array<{ role: "user" | "assistant"; content: string }>,
    signal?: AbortSignal,
  ): Promise<string> {
    const apiKey = this.config.apiKey;
    if (!apiKey) {
      throw new AppError("未配置脚本接口密钥 SCRIPT_API_KEY", { code: "CONFIG_MISSING_API_KEY" });
    }
    return this.requestCompletion(
      {
        model: this.config.model,
        temperature: this.config.temperature,
        response_format: { type: "json_object" },
        messages: [{ role: "system", content: system }, ...messages],
      },
      apiKey,
      signal,
    );
  }

  private async requestCompletion(
    body: unknown,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const url = `${this.config.baseUrl}/chat/completions`;
    const maxAttempts = 3;
    let lastError: unknown;
    let requestBody = body as Record<string, unknown>;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const response = await this.fetchImpl(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });

        if (!response.ok) {
          const text = await response.text().catch(() => "");
          if (
            (response.status === 400 || response.status === 422) &&
            "response_format" in requestBody
          ) {
            this.logger.warn("脚本接口不支持 response_format，去掉后重试");
            const { response_format: _responseFormat, ...rest } = requestBody;
            requestBody = rest;
            continue;
          }
          const retryable = response.status === 429 || response.status >= 500;
          if (retryable && attempt < maxAttempts) {
            this.logger.warn(`脚本接口返回 ${response.status}，第 ${attempt} 次重试`);
            await sleep(800 * attempt);
            continue;
          }
          throw new AppError(`脚本接口返回 ${response.status}：${truncate(text, 300)}`, {
            code: "SCRIPT_API_FAILED",
            status: 502,
          });
        }

        const json = (await response.json()) as ChatCompletionResponse;
        const content = json.choices?.[0]?.message?.content;
        if (!content || !content.trim()) {
          throw new AppError("脚本接口返回了空内容", { code: "SCRIPT_API_EMPTY", status: 502 });
        }
        return content;
      } catch (error) {
        lastError = error;
        if (signal?.aborted) throw error;
        if (error instanceof AppError) throw error;
        if (attempt < maxAttempts) {
          this.logger.warn(`脚本接口请求失败，第 ${attempt} 次重试：${String(error)}`);
          await sleep(800 * attempt);
          continue;
        }
        throw new AppError(`脚本接口请求失败：${String(error)}`, {
          code: "SCRIPT_API_FAILED",
          status: 502,
          cause: error,
        });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    }

    throw new AppError(`脚本接口请求失败：${String(lastError)}`, {
      code: "SCRIPT_API_FAILED",
      status: 502,
      cause: lastError,
    });
  }
}