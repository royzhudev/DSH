import fsp from "node:fs/promises";
import path from "node:path";
import { AppError, toErrorMessage } from "../errors.js";
import type { Logger } from "../logger.js";
import type { ImageGenSettings } from "../types.js";
import { probeMedia } from "../media/ffmpeg.js";
import { ensureDir } from "../util/fs.js";
import {
  AIRONGCE_IMAGE_BASE_URL,
  AIRONGCE_IMAGE_DEFAULT_SIZE,
  DEFAULT_AIRONGCE_IMAGE_MODEL,
} from "./models.js";
import type { ImageGenResult } from "./dashscope.js";

const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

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

/**
 * AIRONGCE 的 OpenAI 兼容文生图接口。
 * 只接收模型名、提示词和固定尺寸，其他参数全部由 AIRONGCE 默认值决定；
 * 结果可能是外部 OSS 签名直链，下载时不能带 API Bearer 令牌。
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
    return this.settings.model.trim() || DEFAULT_AIRONGCE_IMAGE_MODEL;
  }

  private get endpoint(): string {
    const base = (this.settings.baseUrl.trim() || AIRONGCE_IMAGE_BASE_URL).replace(/\/+$/, "");
    if (/\/images\/generations$/i.test(base)) return base;
    if (/\/v1$/i.test(base)) return `${base}/images/generations`;
    return `${base}/v1/images/generations`;
  }

  private get size(): string {
    // 网页只提供 1K / 2K；旧配置里的像素尺寸在 AIRONGCE 上不被接受，统一回落默认档。
    const configured = this.settings.size.trim().toUpperCase();
    return configured === "1K" || configured === "2K" ? configured : AIRONGCE_IMAGE_DEFAULT_SIZE;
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
    const body = {
      model: this.model,
      prompt: text.slice(0, 6000),
      n: 1,
      size: this.size,
    };
    this.logger.info(`生成角色参考图：${this.model}，${this.size}，AIRONGCE ${this.endpoint}`);
    const response = await this.withTimeout((signal) =>
      this.fetchImpl(this.endpoint, {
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
      if (response.status === 401 || response.status === 403) {
        const detail = await response.text().catch(() => "");
        throw new AppError(
          `AIRONGCE 图像生成鉴权失败（HTTP ${response.status}）：${detail.slice(0, 200)}。` +
            "请确认填写的是 AIRONGCE 令牌，且令牌分组可以调用所选图片模型。",
          { code: "IMAGE_GEN_AUTH_FAILED", status: 502 },
        );
      }
      await this.fail(response, "生成角色参考图");
    }

    const json = (await response.json()) as Record<string, unknown>;
    const error = isRecord(json.error) ? json.error : undefined;
    if (error) {
      const message = pickString(error, ["message", "code"]) ?? "未知错误";
      throw new AppError(`AIRONGCE 图像生成失败：${message.slice(0, 300)}`, {
        code: "IMAGE_GEN_FAILED",
        status: 502,
      });
    }
    const data = Array.isArray(json.data) ? json.data : [];
    const first = isRecord(data[0]) ? data[0] : undefined;
    const imageUrl = pickString(first, ["url", "image_url"]);
    const base64 = pickString(first, ["b64_json"]);

    if (!imageUrl && !base64) {
      // 兼容部分中转服务把 DashScope 原始响应塞进 metadata.output 的情况。
      const metadata = isRecord(json.metadata) ? json.metadata : {};
      const output = isRecord(metadata.output) ? metadata.output : isRecord(json.output) ? json.output : {};
      const choices = Array.isArray(output.choices) ? output.choices : [];
      for (const choice of choices) {
        if (!isRecord(choice)) continue;
        const message = isRecord(choice.message) ? choice.message : {};
        const content = Array.isArray(message.content) ? message.content : [];
        for (const item of content) {
          if (!isRecord(item)) continue;
          const url = pickString(item, ["image", "url"]);
          if (url) {
            return this.save(await this.download(url), outputFile);
          }
        }
      }
      throw new AppError(`图像生成响应里没有图片地址：${JSON.stringify(json).slice(0, 300)}`, {
        code: "IMAGE_GEN_INVALID_RESPONSE",
        status: 502,
      });
    }

    let buffer: Buffer;
    if (imageUrl) {
      buffer = await this.download(imageUrl);
    } else {
      buffer = Buffer.from(base64 ?? "", "base64");
      if (buffer.byteLength === 0) {
        throw new AppError("图像生成返回了空图片数据", { code: "IMAGE_GEN_EMPTY", status: 502 });
      }
    }
    return this.save(buffer, outputFile);
  }

  private async download(url: string): Promise<Buffer> {
    let response: Response;
    try {
      // 外部 OSS 签名直链不能带 API 鉴权头，否则会被 OSS 以 403 拒绝。
      response = await this.withTimeout((signal) => this.fetchImpl(url, { signal }));
    } catch (error) {
      throw new AppError(`下载生成的参考图失败：${toErrorMessage(error)}`, {
        code: "IMAGE_GEN_DOWNLOAD_FAILED",
        status: 502,
        cause: error,
      });
    }
    if (!response.ok) await this.fail(response, "下载生成的参考图");
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > MAX_IMAGE_BYTES) {
      throw new AppError("生成的参考图超过 30MB，无法保存", {
        code: "IMAGE_GEN_TOO_LARGE",
        status: 502,
      });
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength === 0) {
      throw new AppError("下载到的参考图为空", { code: "IMAGE_GEN_EMPTY", status: 502 });
    }
    if (buffer.byteLength > MAX_IMAGE_BYTES) {
      throw new AppError("生成的参考图超过 30MB，无法保存", {
        code: "IMAGE_GEN_TOO_LARGE",
        status: 502,
      });
    }
    return buffer;
  }

  private async save(buffer: Buffer, outputFile: string): Promise<ImageGenResult> {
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
