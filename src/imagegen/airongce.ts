import fsp from "node:fs/promises";
import path from "node:path";
import { AppError, toErrorMessage } from "../errors.js";
import type { Logger } from "../logger.js";
import type { ImageGenSettings } from "../types.js";
import { probeMedia } from "../media/ffmpeg.js";
import { ensureDir } from "../util/fs.js";
import {
  AIRONGCE_IMAGE_BASE_URL,
  AIRONGCE_IMAGE_GENERATION_PATH,
  DEFAULT_IMAGE_GEN_MODEL,
} from "./models.js";

const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

export interface ImageGenResult {
  file: string;
  width: number;
  height: number;
  provider: string;
  model: string;
}

export interface ImageGenDeps {
  fetchImpl?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickString(source: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!source) return undefined;
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

/** 拼接 AIRONGCE 地址，兼容用户填 /v1 结尾和根地址两种写法。 */
export function airongceImageUrl(baseUrl: string, apiPath: string): string {
  const base = (baseUrl.trim() || AIRONGCE_IMAGE_BASE_URL).replace(/\/+$/, "");
  const normalizedBase = base.endsWith("/v1") ? base.slice(0, -3) : base;
  return `${normalizedBase}${apiPath}`;
}

/**
 * AIRONGCE 兼容 OpenAI 的图片生成：POST /v1/images/generations，返回 data[].url 或 b64_json。
 * 网页设置只保留这一家；Bailian 的旧接口仍由 DashScopeImageProvider 支持环境变量/CLI。
 */
export class AirongceImageProvider {
  readonly name = "airongce";
  private readonly settings: ImageGenSettings;
  private readonly logger: Logger;
  private readonly fetchImpl: typeof fetch;

  constructor(settings: ImageGenSettings, logger: Logger, deps: ImageGenDeps = {}) {
    this.settings = settings;
    this.logger = logger;
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  private get model(): string {
    return this.settings.model.trim() || DEFAULT_IMAGE_GEN_MODEL;
  }

  private get baseUrl(): string {
    return this.settings.baseUrl.trim() || AIRONGCE_IMAGE_BASE_URL;
  }

  private async withTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(10_000, this.settings.timeoutMs));
    try {
      return await run(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        throw new AppError("生成角色参考图超时，请稍后重试", {
          code: "IMAGE_GEN_TIMEOUT",
          status: 504,
          cause: error,
        });
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async fail(response: Response, action: string): Promise<never> {
    const text = await response.text().catch(() => "");
    throw new AppError(`${action}失败（HTTP ${response.status}）：${text.slice(0, 300)}`, {
      code: "IMAGE_GEN_FAILED",
      status: 502,
    });
  }

  /** 提示 Key 与地址/模型权限不匹配，避免用户反复重试。 */
  private async failAuth(response: Response, url: URL): Promise<never> {
    const text = await response.text().catch(() => "");
    throw new AppError(
      `生成角色参考图鉴权失败（HTTP ${response.status}）：${text.slice(0, 300)}。` +
        `请求发往 ${url.origin}；请确认填的是 AIRONGCE 令牌，且该令牌已开通「${this.model}」图像模型。`,
      { code: "IMAGE_GEN_AUTH_FAILED", status: 502 },
    );
  }

  async generate(prompt: string, outputFile: string): Promise<ImageGenResult> {
    if (!this.settings.apiKey) {
      throw new AppError("还没有填写图像生成 API Key，请到「设置 → AI 角色图生成」填写", {
        code: "IMAGE_GEN_DISABLED",
        status: 400,
      });
    }
    const text = prompt.trim();
    if (!text) {
      throw new AppError("外观设定不能为空，先写清楚人物或道具长什么样", {
        code: "IMAGE_GEN_PROMPT_EMPTY",
        status: 400,
      });
    }
    const url = new URL(airongceImageUrl(this.baseUrl, AIRONGCE_IMAGE_GENERATION_PATH));
    const negative = this.settings.negativePrompt.trim();
    // OpenAI 图片接口没有独立的负向提示词字段；角色图默认的负向约束作为补充说明拼进提示词。
    const fullPrompt = (negative ? `${text}\n\n避免出现：${negative}` : text).slice(0, 6000);
    // 不传 response_format：DALL-E 默认返回 url，gpt-image 默认返回 b64_json，两种都能解析；
    // 部分模型不接受该参数，显式传 url 反而会 400。
    const body = {
      model: this.model,
      prompt: fullPrompt,
      n: 1,
      size: this.settings.size.trim().replace("*", "x") || "1024x1536",
    };
    this.logger.info(`生成角色参考图：${this.model}，${body.size}，接口 ${url.origin}`);
    const response = await this.withTimeout((signal) =>
      this.fetchImpl(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.settings.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal,
      }),
    );
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) await this.failAuth(response, url);
      await this.fail(response, "生成角色参考图");
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (error) {
      throw new AppError("AIRONGCE 返回的图像结果不是合法 JSON", {
        code: "IMAGE_GEN_INVALID_RESPONSE",
        status: 502,
        cause: error,
      });
    }
    const record = isRecord(json) ? json : {};
    const errorCode = pickString(record, ["code"]);
    if (errorCode) {
      throw new AppError(`图像生成失败：${pickString(record, ["message"]) ?? errorCode}`, {
        code: "IMAGE_GEN_FAILED",
        status: 502,
      });
    }

    const items = Array.isArray(record.data) ? record.data : record.data ? [record.data] : [];
    // 有的网关会在第一条放空对象；取第一条真正带图片载荷的结果。
    const first = items
      .filter(isRecord)
      .find((item) => pickString(item, ["url", "image_url"]) || pickString(item, ["b64_json"]));
    const imageUrl = pickString(first, ["url", "image_url"]);
    const b64 = pickString(first, ["b64_json"]);
    let buffer: Buffer;
    if (imageUrl?.startsWith("data:")) {
      const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(imageUrl);
      if (!match || !match[2]) {
        throw new AppError("AIRONGCE 返回的 data URL 不是 base64 图片", {
          code: "IMAGE_GEN_INVALID_RESPONSE",
          status: 502,
        });
      }
      buffer = Buffer.from(match[3] ?? "", "base64");
    } else if (b64) {
      buffer = Buffer.from(b64, "base64");
    } else if (imageUrl) {
      const downloadUrl = new URL(imageUrl, url);
      // 外部签名直链不能带 Bearer；只有同源 content 地址才需要网关鉴权。
      const sameOrigin = downloadUrl.origin === url.origin;
      const download = await this.withTimeout((signal) =>
        this.fetchImpl(downloadUrl, {
          headers: sameOrigin ? { authorization: `Bearer ${this.settings.apiKey}` } : undefined,
          signal,
        }),
      );
      if (!download.ok) await this.fail(download, "下载生成的参考图");
      const contentLength = Number(download.headers.get("content-length") ?? "0");
      if (contentLength > MAX_IMAGE_BYTES) {
        throw new AppError("生成的参考图超过 30MB，无法保存", {
          code: "IMAGE_GEN_TOO_LARGE",
          status: 502,
        });
      }
      buffer = Buffer.from(await download.arrayBuffer());
    } else {
      throw new AppError(`图像生成响应里没有图片地址：${JSON.stringify(json).slice(0, 300)}`, {
        code: "IMAGE_GEN_INVALID_RESPONSE",
        status: 502,
      });
    }
    if (buffer.byteLength === 0) {
      throw new AppError("AIRONGCE 返回的图片为空", { code: "IMAGE_GEN_EMPTY", status: 502 });
    }
    if (buffer.byteLength > MAX_IMAGE_BYTES) {
      throw new AppError("生成的参考图超过 30MB，无法保存", {
        code: "IMAGE_GEN_TOO_LARGE",
        status: 502,
      });
    }
    await ensureDir(path.dirname(outputFile));
    await fsp.writeFile(outputFile, buffer);
    const probe = await probeMedia(outputFile).catch((error: unknown) => {
      throw new AppError(`生成的参考图无法读取：${toErrorMessage(error)}`, {
        code: "IMAGE_GEN_INVALID_IMAGE",
        status: 502,
        cause: error,
      });
    });
    if (!probe.width || !probe.height) {
      throw new AppError("生成的参考图尺寸无效", { code: "IMAGE_GEN_INVALID_IMAGE", status: 502 });
    }
    this.logger.info(`参考图已生成：${probe.width}×${probe.height}`);
    return {
      file: outputFile,
      width: probe.width,
      height: probe.height,
      provider: this.name,
      model: this.model,
    };
  }
}
