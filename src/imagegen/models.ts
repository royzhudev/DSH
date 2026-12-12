import { AppError } from "../errors.js";

/** 阿里百炼图像生成默认地址；角色参考图不沿用视频/聚合平台的地址。 */
export const DASHSCOPE_IMAGE_BASE_URL = "https://dashscope.aliyuncs.com";
/** AIRONGCE 聚合平台地址；网页设置只使用这一家。 */
export const AIRONGCE_IMAGE_BASE_URL = "https://one.airongce.com";
/** AIRONGCE 兼容 OpenAI 的图片生成接口。 */
export const AIRONGCE_IMAGE_GENERATION_PATH = "/v1/images/generations";
/** AIRONGCE 兼容 OpenAI 的模型列表接口。 */
export const AIRONGCE_IMAGE_MODELS_PATH = "/v1/models";
/** 千问图像系列同步接口；3.0 / 2.1 / 2.0 都使用这个 path。 */
export const DASHSCOPE_IMAGE_GENERATION_PATH =
  "/api/v1/services/aigc/multimodal-generation/generation";
export const DEFAULT_IMAGE_GEN_MODEL = "qwen-image-2.0-pro";

export interface ImageGenModelOption {
  /** 百炼模型 ID。 */
  id: string;
  label: string;
  hint: string;
  /** qwen-image-2.1 系列不支持 negative_prompt，传了会报参数错误。 */
  supportsNegativePrompt: boolean;
  supportsPromptExtend: boolean;
}

/**
 * 可在设置页直接切换的阿里百炼文生图模型。
 * 同一个百炼 API Key 即可切换；模型、endpoint 与 Key 必须属于同一地域。
 */
export const IMAGE_GEN_MODEL_OPTIONS: readonly ImageGenModelOption[] = [
  {
    id: "qwen-image-3.0-pro",
    label: "Qwen-Image 3.0 Pro（旗舰，文字渲染更强）",
    hint: "旗舰效果，擅长中英文文字渲染与真实材质；支持负向提示词，适合正式角色定妆照。",
    supportsNegativePrompt: true,
    supportsPromptExtend: true,
  },
  {
    id: "qwen-image-3.0",
    label: "Qwen-Image 3.0（质量与速度兼顾）",
    hint: "3.0 标准档，质量与速度平衡；支持负向提示词。",
    supportsNegativePrompt: true,
    supportsPromptExtend: true,
  },
  {
    id: "qwen-image-2.1-pro",
    label: "Qwen-Image 2.1 Pro（均衡）",
    hint: "速度、效果、成本最均衡；该系列不支持负向提示词，不希望出现的元素请写进正向描述。",
    supportsNegativePrompt: false,
    supportsPromptExtend: true,
  },
  {
    id: "qwen-image-2.1-turbo",
    label: "Qwen-Image 2.1 Turbo（性价比）",
    hint: "系列中性价比最高、速度更快；该系列不支持负向提示词，不希望出现的元素请写进正向描述。",
    supportsNegativePrompt: false,
    supportsPromptExtend: true,
  },
  {
    id: "qwen-image-2.0-pro",
    label: "Qwen-Image 2.0 Pro（旧版稳定）",
    hint: "旧版稳定模型，兼容已有设置；支持负向提示词。",
    supportsNegativePrompt: true,
    supportsPromptExtend: true,
  },
];

export function imageGenModelOption(model: string): ImageGenModelOption | undefined {
  const id = model.trim();
  return IMAGE_GEN_MODEL_OPTIONS.find((option) => option.id === id);
}

/**
 * AIRONGCE 的 /v1/models 同时返回文本、视频、向量等模型；角色图只能选绘图模型。
 * 命名规则没命中时保留全部，避免平台改名后设置页拿不到模型；用户仍可手动确认。
 */
const IMAGE_MODEL_PATTERN =
  /(?:^|[^a-z])(?:image|imagen|flux|seedream|seededit|dall-?e|dalle|gpt-image|qwen-image|wanx|stable-diffusion|sdxl|midjourney|kolors|hidream|cogview|janus|recraft|ideogram|photo)(?:[^a-z]|$)/i;

export function isImageGenModel(id: string): boolean {
  const value = id.trim();
  if (!value) return false;
  return IMAGE_MODEL_PATTERN.test(value);
}

interface ImageModelListResponse {
  data?: Array<{ id?: unknown }>;
}

export interface ImageModelList {
  models: string[];
  total: number;
}

export interface FetchImageModelsOptions {
  /** AIRONGCE 网关根地址，例如 https://one.airongce.com；也接受带 /v1 的地址。 */
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

/** 用 AIRONGCE 令牌在线读取可用模型列表；与脚本、视频渠道共用 Bearer 鉴权。 */
export async function fetchImageModels(options: FetchImageModelsOptions): Promise<ImageModelList> {
  const baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
  const apiKey = options.apiKey.trim();
  if (!baseUrl) {
    throw new AppError("图像接口地址为空，无法获取 AIRONGCE 模型列表", {
      code: "IMAGE_MODELS_INVALID_BASE_URL",
      status: 400,
    });
  }
  if (!apiKey) {
    throw new AppError("请先填写 AIRONGCE API Key，再获取图像模型列表", {
      code: "IMAGE_MODELS_MISSING_API_KEY",
      status: 400,
    });
  }

  const apiRoot = baseUrl.endsWith("/v1") ? baseUrl.slice(0, -3) : baseUrl;
  const url = new URL(`${apiRoot}${AIRONGCE_IMAGE_MODELS_PATH}`).toString();
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw new AppError("获取图像模型列表超时，请检查网络后重试", {
        code: "IMAGE_MODELS_TIMEOUT",
        status: 504,
        cause: error,
      });
    }
    throw new AppError(`获取图像模型列表失败：${String(error)}`, {
      code: "IMAGE_MODELS_FAILED",
      status: 502,
      cause: error,
    });
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    if (response.status === 401 || response.status === 403) {
      throw new AppError("AIRONGCE API Key 无效或没有图像模型权限，请检查令牌后重试", {
        code: "IMAGE_MODELS_UNAUTHORIZED",
        status: 400,
      });
    }
    throw new AppError(`获取图像模型列表失败（${response.status}）：${text.slice(0, 200)}`, {
      code: "IMAGE_MODELS_FAILED",
      status: 502,
    });
  }

  let payload: ImageModelListResponse;
  try {
    payload = (await response.json()) as ImageModelListResponse;
  } catch (error) {
    throw new AppError("AIRONGCE 返回的模型列表不是合法 JSON", {
      code: "IMAGE_MODELS_INVALID_RESPONSE",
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
    throw new AppError("AIRONGCE 没有返回可用模型，请确认令牌已开通图像模型", {
      code: "IMAGE_MODELS_EMPTY",
      status: 502,
    });
  }

  const imageModels = ids.filter(isImageGenModel);
  return { models: imageModels.length > 0 ? imageModels : ids, total: ids.length };
}
