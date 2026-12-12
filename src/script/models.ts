import { AppError } from "../errors.js";
import { truncate } from "../util/text.js";

export interface FetchScriptModelsOptions {
  /** OpenAI 兼容的接口根地址，例如 https://one.airongce.com/v1。 */
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface ScriptModelList {
  /** 过滤掉绘画/视频/向量/语音模型后，可供脚本生成选择的模型。 */
  models: string[];
  /** 平台返回的模型总数（过滤前），用于提示与排查。 */
  total: number;
}

/**
 * AIRONGCE 的 /v1/models 会把账号可用模型全部列出来，其中含绘图、视频、向量与语音模型。
 * 脚本模型只能走 chat/completions，这里按模型名过滤掉明显非文本的条目；命名规则没命中时
 * 保留全部，避免平台改命名后设置页反而拿不到模型。
 */
const NON_CHAT_MODEL_PATTERN =
  /(?:^|[^a-z])(?:embedding|tts|audio|image|video|seedance|h3|wan\d)(?:[^a-z]|$)/i;

export function isChatScriptModel(id: string): boolean {
  const value = id.trim();
  if (!value) return false;
  return !NON_CHAT_MODEL_PATTERN.test(value);
}

interface ModelListResponse {
  data?: Array<{ id?: unknown }>;
}

/** 用 AIRONGCE 令牌在线读取可用模型列表（与视频渠道共用 Bearer 鉴权）。 */
export async function fetchScriptModels(options: FetchScriptModelsOptions): Promise<ScriptModelList> {
  const baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
  const apiKey = options.apiKey.trim();
  if (!baseUrl) {
    throw new AppError("脚本接口地址为空，无法获取 AIRONGCE 模型列表", {
      code: "SCRIPT_MODELS_INVALID_BASE_URL",
      status: 400,
    });
  }
  if (!apiKey) {
    throw new AppError("请先填写 AIRONGCE API Key，再获取模型列表", {
      code: "SCRIPT_MODELS_MISSING_API_KEY",
      status: 400,
    });
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/models`, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw new AppError("获取模型列表超时，请检查网络后重试", {
        code: "SCRIPT_MODELS_TIMEOUT",
        status: 504,
        cause: error,
      });
    }
    throw new AppError(`获取模型列表失败：${String(error)}`, {
      code: "SCRIPT_MODELS_FAILED",
      status: 502,
      cause: error,
    });
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    if (response.status === 401 || response.status === 403) {
      throw new AppError("AIRONGCE API Key 无效或没有模型权限，请检查令牌后重试", {
        code: "SCRIPT_MODELS_UNAUTHORIZED",
        status: 400,
      });
    }
    throw new AppError(`获取模型列表失败（${response.status}）：${truncate(text, 200)}`, {
      code: "SCRIPT_MODELS_FAILED",
      status: 502,
    });
  }

  let payload: ModelListResponse;
  try {
    payload = (await response.json()) as ModelListResponse;
  } catch (error) {
    throw new AppError("AIRONGCE 返回的模型列表不是合法 JSON", {
      code: "SCRIPT_MODELS_INVALID_RESPONSE",
      status: 502,
      cause: error,
    });
  }

  const entries = Array.isArray(payload.data) ? payload.data : [];
  const ids = Array.from(
    new Set(
      entries
        .map((item) => (typeof item?.id === "string" ? item.id.trim() : ""))
        .filter(Boolean),
    ),
  ).sort((a, b) => a.localeCompare(b, "en"));

  if (ids.length === 0) {
    throw new AppError("AIRONGCE 没有返回可用模型，请确认令牌已开通文本模型", {
      code: "SCRIPT_MODELS_EMPTY",
      status: 502,
    });
  }

  const chatModels = ids.filter(isChatScriptModel);
  return { models: chatModels.length > 0 ? chatModels : ids, total: ids.length };
}
