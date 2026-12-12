import { AppError } from "../errors.js";
import { truncate } from "../util/text.js";

/** 阿里百炼图像生成默认地址；角色参考图不沿用视频/聚合平台的地址。 */
export const DASHSCOPE_IMAGE_BASE_URL = "https://dashscope.aliyuncs.com";
/** 千问图像系列同步接口；3.0 / 2.1 / 2.0 都使用这个 path。 */
export const DASHSCOPE_IMAGE_GENERATION_PATH =
  "/api/v1/services/aigc/multimodal-generation/generation";
export const DEFAULT_IMAGE_GEN_MODEL = "qwen-image-2.0-pro";

/** AIRONGCE 的 OpenAI 兼容根地址；图片走 /images/generations。 */
export const AIRONGCE_IMAGE_BASE_URL = "https://one.airongce.com/v1";
/** AIRONGCE 图像接口只接受 1K/2K 档，默认 2K 保证角色定妆照细节。 */
export const AIRONGCE_IMAGE_DEFAULT_SIZE = "2K";
/** 默认选均衡档，既能生成定妆照，单张价格也比 Pro 低。 */
export const DEFAULT_AIRONGCE_IMAGE_MODEL = "wan2.7-image";

export interface ImageGenModelOption {
  /** 模型 ID。 */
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
 * 设置页只展示 AIRONGCE 的图片模型。
 * 当前网关把 qwen-image-3.0-pro 的尺寸计费声明成 1K/2K，但图片接口又要求 width*height，
 * 两者无法同时满足；先只暴露实测可用的 Wan 2.7，避免用户选中后才失败。
 */
export const AIRONGCE_IMAGE_MODEL_OPTIONS: readonly ImageGenModelOption[] = [
  {
    id: "wan2.7-image-pro",
    label: "Wan 2.7 图像 Pro（旗舰）",
    hint: "旗舰画质，主体一致性和复杂指令更强；按张计费，适合正式角色定妆照。",
    supportsNegativePrompt: false,
    supportsPromptExtend: false,
  },
  {
    id: "wan2.7-image",
    label: "Wan 2.7 图像（均衡）",
    hint: "质量与价格均衡，支持文生图和图生图；默认 2K，适合日常角色/道具参考图。",
    supportsNegativePrompt: false,
    supportsPromptExtend: false,
  },
];

/** 当前 AIRONGCE 网关的 Qwen-Image 3.0 Pro 计费与图片尺寸参数互斥，暂不作为可选项。 */
const AIRONGCE_UNSUPPORTED_IMAGE_MODELS = new Set(["qwen-image-3.0-pro"]);

export interface FetchImageModelsOptions {
  /** OpenAI 兼容根地址，例如 https://one.airongce.com/v1。 */
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface ImageModelList {
  /** 可供角色图生成选择的模型 ID。 */
  models: string[];
  /** 平台返回的全部模型数（过滤前），用于提示与排查。 */
  total: number;
}

interface ModelListResponse {
  data?: Array<{ id?: unknown; supported_endpoint_types?: unknown }>;
}

/** 用 AIRONGCE 令牌读取 /v1/models，只保留声明支持 image-generation 的模型。 */
export async function fetchImageModels(options: FetchImageModelsOptions): Promise<ImageModelList> {
  const baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
  const apiKey = options.apiKey.trim();
  if (!baseUrl) {
    throw new AppError("图像生成接口地址为空，无法获取 AIRONGCE 模型列表", {
      code: "IMAGE_MODELS_INVALID_BASE_URL",
      status: 400,
    });
  }
  if (!apiKey) {
    throw new AppError("请先填写 AIRONGCE API Key，再获取模型列表", {
      code: "IMAGE_MODELS_MISSING_API_KEY",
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
        code: "IMAGE_MODELS_TIMEOUT",
        status: 504,
        cause: error,
      });
    }
    throw new AppError(`获取模型列表失败：${String(error)}`, {
      code: "IMAGE_MODELS_FAILED",
      status: 502,
      cause: error,
    });
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    if (response.status === 401 || response.status === 403) {
      throw new AppError("AIRONGCE API Key 无效或没有模型权限，请检查令牌后重试", {
        code: "IMAGE_MODELS_UNAUTHORIZED",
        status: 400,
      });
    }
    throw new AppError(`获取模型列表失败（${response.status}）：${truncate(text, 200)}`, {
      code: "IMAGE_MODELS_FAILED",
      status: 502,
    });
  }

  let payload: ModelListResponse;
  try {
    payload = (await response.json()) as ModelListResponse;
  } catch (error) {
    throw new AppError("AIRONGCE 返回的模型列表不是合法 JSON", {
      code: "IMAGE_MODELS_INVALID_RESPONSE",
      status: 502,
      cause: error,
    });
  }

  const entries = Array.isArray(payload.data) ? payload.data : [];
  const all = Array.from(
    new Set(
      entries
        .map((item) => (typeof item?.id === "string" ? item.id.trim() : ""))
        .filter(Boolean),
    ),
  ).sort((a, b) => a.localeCompare(b, "en"));
  if (all.length === 0) {
    throw new AppError("AIRONGCE 没有返回可用模型，请确认令牌已开通图片模型", {
      code: "IMAGE_MODELS_EMPTY",
      status: 502,
    });
  }

  const declared = entries
    .filter((item) => {
      const types = item?.supported_endpoint_types;
      return Array.isArray(types) && types.includes("image-generation");
    })
    .map((item) => (typeof item.id === "string" ? item.id.trim() : ""))
    .filter(Boolean);
  const imageIds = declared.length > 0 ? declared : all.filter((id) => /image/i.test(id));
  const models = Array.from(new Set(imageIds))
    .filter((id) => !AIRONGCE_UNSUPPORTED_IMAGE_MODELS.has(id))
    .sort((a, b) => a.localeCompare(b, "en"));
  if (models.length === 0) {
    throw new AppError("AIRONGCE 返回的图片模型当前都不可用，请确认令牌已开通 Wan 2.7 图像模型", {
      code: "IMAGE_MODELS_EMPTY",
      status: 502,
    });
  }
  return { models, total: all.length };
}