import {checkpointDir} from "../videogen/pause.js";
import {consistency} from "./consistency.js";
import {postAction,postPlan,shotPath} from "./post.js";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {transcribe} from "./transcribe.js";
import {commerce,translateCaptions} from "./commerce.js";
import {advise,mixNotes} from "../creation/assistant.js";
import {checkTrial,trialKey} from "../videogen/trial.js";
import {produce} from "../creation/producer.js";
import {delivery} from "./delivery.js";
import {drafts} from "./drafts.js";
import {AIRONGCE_SCRIPT_BASE_URL as oneBase} from "../config.js";
import {connectOne,readModels,lookupOneCharge} from "./one.js";
import {Operations} from "./operations.js";
import {inspect,readQuality} from "./quality.js";
import {AirongceImageProvider} from "../imagegen/airongce.js";
import {ProjectQueue} from "./projects.js";
import {randomUUID as continuityId} from "node:crypto";
import {reviewSeams} from "../creation/seams.js";
import {direct} from "../creation/director.js";
import {referenceShots,referenceStructure} from "../reference.js";
import {freezeCast,frozen,assetPath,sample,analyze,outline} from "../continuity.js";
import {episodes,exportCut,versionDir} from "./studio.js";
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { pipeline } from "node:stream/promises";
import Busboy from "busboy";
import { TTS_PROVIDER_NAMES } from "../types.js";
import type {
  AppConfig,
  CastAsset,
  DouyinH5Share,
  DouyinToken,
  JobOptions,
  Script,
  ScriptProviderName,
  TtsProviderName,
} from "../types.js";
import type { Logger } from "../logger.js";
import { AppError, toErrorMessage } from "../errors.js";
import { supportsLocalBoard, isAiVideoEnabled, isImageGenEnabled } from "../config.js";
import { isVideoStyleId } from "../video-style.js";
import { MaterialLibrary, materialType } from "../materials/library.js";
import { materialTagPool } from "../materials/match.js";
import { ensureDir, isInside, sanitizeFilename, sha256, shortId } from "../util/fs.js";
import { truncate } from "../util/text.js";
import { bgmContentType, bgmExtension, bgmFilePath, isBgmId, saveBgm } from "../bgm.js";
import { probeMedia } from "../media/ffmpeg.js";
import {
  CastLibrary,
  castImageType,
  parseCastDescription,
  parseCastKind,
  parseCastName,
  parseCastVoice,
  selectCastAssets,
  type UpdateCastOptions,
} from "../cast/library.js";
import { generateCastImage } from "../cast/imagegen.js";
import { STORY_MAX_LENGTH, ensureMediaTools, preflightScript, preflightVideoJob } from "../preflight.js";
import { reviewCreation } from "../creation/review.js";
import { createScriptProvider } from "../script/index.js";
import { normalizeDraftScript } from "../script/draft.js";
import { refineScriptWithModel, type RefineChatMessage, type RefineSettings } from "../script/refine.js";
import { fetchScriptModels } from "../script/models.js";
import { AIRONGCE_IMAGE_BASE_URL, fetchImageModels } from "../imagegen/models.js";
import { createTtsProvider } from "../tts/index.js";
import { voicePitchFor, voiceRateFor, voiceStyleFor } from "../tts/voices.js";
import { isStaleVoiceId, voiceCatalog } from "../tts/voice-catalog.js";
import { HttpVideoGenProvider, VideoGenPendingError } from "../videogen/http.js";
import { withEstimatedDurations } from "../script/duration.js";
import { AUTO_SEGMENTS_MAX } from "../script/auto.js";
import { buildJobConfig, JobManager, type JobRecord } from "./jobs.js";
import { PublicMediaHost, isPublicHost, publicBaseUrlFromRequest, VIDEO_EXTENSIONS } from "./publicMedia.js";
import QRCode from "qrcode";
import {
  PERSONAL_SECTIONS,
  PlatformSettingsStore,
  SettingsStore,
  effectiveRedirectUri,
  serializePlatformSettings,
} from "./settings.js";
import { EmailCodeStore } from "./emailCodes.js";
import { MailSender, type MailTransportFactory } from "./mailer.js";
import { migrateLegacyWorkspace } from "./migrate.js";
import { WorkspaceManager, scopedConfigFor, type UserWorkspace } from "./workspaces.js";
import {
  LoginThrottle,
  SESSION_COOKIE,
  SessionStore,
  assertSameOrigin,
  clearSessionCookie,
  parseCookies,
  sessionCookie,
} from "./auth.js";
import {
  EMAIL_PATTERN,
  MENU_PERMISSIONS,
  UserStore,
  effectivePermissions,
  normalizeEmail,
  toUserView,
  type CreateUserInput,
  type MenuPermission,
  type UpdateUserInput,
  type UserRecord,
  type UserRole,
} from "./users.js";
import { DouyinClient } from "../publish/douyin.js";
import { DouyinH5Client, signCallback } from "../publish/douyin-h5.js";
import { H5ShareStore } from "../publish/h5-store.js";
import { DouyinTokenStore } from "../publish/token-store.js";
import { PublishStore } from "../publish/store.js";

const API_VERSION = "0.2.0";
const JSON_BODY_LIMIT = 1024 * 1024;
const SCRIPT_PROVIDERS: ScriptProviderName[] = ["auto", "openai", "offline"];

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

export interface ServerDeps {
  fetchImpl?: typeof fetch;
  webDir?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** 测试用：替换真实 SMTP 发送后端，避免测试发信。 */
  mailTransportFactory?: MailTransportFactory;
}

export interface VideoServer {
  server: http.Server;
  jobs: JobManager;
  library: MaterialLibrary;
  cast: CastLibrary;
  publicMedia: PublicMediaHost;
  publicVideo: PublicMediaHost;
  settings?: SettingsStore;
  platformSettings: PlatformSettingsStore;
  users: UserStore;
  sessions: SessionStore;
  workspaces: WorkspaceManager;
  mailer: MailSender;
  codes: EmailCodeStore;
  douyin: DouyinClient;
  tokens: DouyinTokenStore;
  publishes: PublishStore;
  douyinH5: DouyinH5Client;
  h5Shares: H5ShareStore;
  close(): Promise<void>;
}

export interface StartedServer extends VideoServer {
  port: number;
  url: string;
}

interface ServerContext {
  projects:ProjectQueue;
  operations:Operations;
  config: AppConfig;
  logger: Logger;
  jobs: JobManager;
  library: MaterialLibrary;
  cast: CastLibrary;
  publicMedia: PublicMediaHost;
  publicVideo: PublicMediaHost;
  /** 当前登录用户的个人设置；未登录的基础上下文里为空。 */
  settings?: SettingsStore;
  platformSettings: PlatformSettingsStore;
  users: UserStore;
  sessions: SessionStore;
  workspaces: WorkspaceManager;
  mailer: MailSender;
  codes: EmailCodeStore;
  loginThrottle: LoginThrottle;
  douyin: DouyinClient;
  tokens: DouyinTokenStore;
  publishes: PublishStore;
  douyinH5: DouyinH5Client;
  h5Shares: H5ShareStore;
  webDir: string;
  /** 抖音 OAuth state → 发起授权的用户，回调时把令牌写进该用户的工作区。 */
  pendingStates: Map<string, { userId: string; expiresAt: number }>;
  /** 启动初始化（平台设置、历史数据迁移）完成前，请求先等它。 */
  ready: Promise<void>;
  currentUser?: UserRecord;
  workspace?: UserWorkspace;
  fetchImpl?: typeof fetch;
}

function requireContext(ctx: ServerContext, label: string): { user: UserRecord; workspace: UserWorkspace; settings: SettingsStore } {
  if (!ctx.currentUser || !ctx.workspace || !ctx.settings) {
    throw new AppError(`请先登录后再${label}`, { code: "UNAUTHORIZED", status: 401 });
  }
  return { user: ctx.currentUser, workspace: ctx.workspace, settings: ctx.settings };
}

/**
 * 把基础上下文换成当前用户的上下文：配置、设置、素材库、角色库、发布记录
 * 全部指向该用户的私有目录，后续路由代码无需关心隔离细节。
 */
export async function scopeContext(ctx: ServerContext, actor: UserRecord): Promise<ServerContext> {
  const workspace = await ctx.workspaces.for(actor);
  const config = await workspace.ensureConfig();
  return {
    ...ctx,
    config,
    currentUser: actor,
    workspace,
    settings: workspace.settings,
    library: workspace.library(),
    cast: workspace.cast(),
    tokens: workspace.tokens(),
    publishes: workspace.publishes(),
    h5Shares: workspace.h5Shares(),
  };
}

function securityHeaders(): Record<string, string> {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  value: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.headersSent) return;
  const body = `${JSON.stringify(value, null, 2)}\n`;
  res.writeHead(status, {
    ...securityHeaders(),
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res: http.ServerResponse, status: number, text: string, contentType: string): void {
  if (res.headersSent) return;
  res.writeHead(status, {
    ...securityHeaders(),
    "content-type": contentType,
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  res.end(text);
}

function contentTypeFor(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

async function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > JSON_BODY_LIMIT) {
      throw new AppError("请求体过大", { code: "BODY_TOO_LARGE", status: 413 });
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readRawBody(req);
  const size = raw.length;
  if (size === 0) return {};
  try {
    const parsed = JSON.parse(raw.toString("utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new AppError("请求体必须是 JSON 对象", { code: "INVALID_JSON", status: 400 });
  }
}

async function serveFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  file: string,
  contentType: string,
): Promise<void> {
  let stat: fs.Stats;
  try {
    stat = await fsp.stat(file);
  } catch {
    throw new AppError("文件不存在", { code: "FILE_NOT_FOUND", status: 404 });
  }
  if (!stat.isFile()) {
    throw new AppError("文件不存在", { code: "FILE_NOT_FOUND", status: 404 });
  }

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { ...securityHeaders(), "content-range": `bytes */${stat.size}` });
      res.end();
      return;
    }
    const startRaw = match[1];
    const endRaw = match[2];
    let start: number;
    let end: number;
    if (startRaw === "" && endRaw) {
      const suffix = Number(endRaw);
      start = Math.max(0, stat.size - suffix);
      end = stat.size - 1;
    } else {
      start = Number(startRaw);
      end = endRaw === "" ? stat.size - 1 : Number(endRaw);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= stat.size) {
      res.writeHead(416, { ...securityHeaders(), "content-range": `bytes */${stat.size}` });
      res.end();
      return;
    }
    end = Math.min(end, stat.size - 1);
    res.writeHead(206, {
      ...securityHeaders(),
      "content-type": contentType,
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${stat.size}`,
      "accept-ranges": "bytes",
      "cache-control": "no-store",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    await pipeline(fs.createReadStream(file, { start, end }), res).catch(() => undefined);
    return;
  }

  res.writeHead(200, {
    ...securityHeaders(),
    "content-type": contentType,
    "content-length": stat.size,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  await pipeline(fs.createReadStream(file), res).catch(() => undefined);
}


/** 内容哈希：前端资源任一变化都会换 URL，避免浏览器或代理继续用旧文件。 */
async function webAssetVersion(webDir: string): Promise<string> {
  const hash = createHash("sha1");
  for (const relative of ["index.html", "styles.css", "js/app.js"]) {
    try {
      hash.update(relative).update(await fsp.readFile(path.join(webDir, relative)));
    } catch {
      // 缺少文件时跳过；版本号仍然稳定。
    }
  }
  return hash.digest("hex").slice(0, 10);
}

async function serveIndexHtml(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  webDir: string,
  contentType: string,
): Promise<void> {
  let html: string;
  try {
    html = await fsp.readFile(path.join(webDir, "index.html"), "utf8");
  } catch {
    throw new AppError("文件不存在", { code: "FILE_NOT_FOUND", status: 404 });
  }
  const version = await webAssetVersion(webDir);
  const body = html.replace(/(href|src)="([^"]*?)\?v=[^"]*"/g, (_match, attr: string, base: string) => `${attr}="${base}?v=${version}"`);
  res.writeHead(200, {
    ...securityHeaders(),
    "content-type": contentType,
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(body);
}

function requireTopic(value: unknown): string {
  const topic = typeof value === "string" ? value.trim() : "";
  if (!topic) throw new AppError("topic 不能为空", { code: "INVALID_TOPIC", status: 400 });
  if (topic.length > 200) {
    throw new AppError("topic 不能超过 200 个字符", { code: "INVALID_TOPIC", status: 400 });
  }
  return topic;
}

function optionalNumber(body: Record<string, unknown>, key: string, label: string): number | undefined {
  const value = body[key];
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new AppError(`${label}必须是数字`, { code: "INVALID_OPTIONS", status: 400 });
  }
  return parsed;
}

/** 目标时长模式：auto 时按脚本语速估算，不再要求固定秒数。 */
function optionalDurationMode(body: Record<string, unknown>): "auto" | "fixed" {
  const mode = body.durationMode;
  if (mode !== undefined && mode !== null && mode !== "" && mode !== "auto" && mode !== "fixed") {
    throw new AppError("目标时长模式只支持 auto 或 fixed", { code: "INVALID_OPTIONS", status: 400 });
  }
  if (body.targetDurationSec === "auto") return "auto";
  return mode === "auto" ? "auto" : "fixed";
}

/** 分镜数量模式：auto 时由模型按剧情决定，不再固定镜头数。 */
function optionalSegmentsMode(body: Record<string, unknown>): "auto" | "fixed" {
  const mode = body.segmentsMode;
  if (mode !== undefined && mode !== null && mode !== "" && mode !== "auto" && mode !== "fixed") {
    throw new AppError("分镜数量模式只支持 auto 或 fixed", { code: "INVALID_OPTIONS", status: 400 });
  }
  if (body.maxSegments === "auto") return "auto";
  return mode === "auto" ? "auto" : "fixed";
}

function optionalBoolean(body: Record<string, unknown>, key: string, label: string): boolean | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") {
    throw new AppError(`${label}必须是布尔值`, { code: "INVALID_OPTIONS", status: 400 });
  }
  return value;
}

function optionalStory(body: Record<string, unknown>): string | undefined {
  const value = body.story;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new AppError("剧本/大纲必须是文本", { code: "INVALID_OPTIONS", status: 400 });
  }
  const story = value.trim();
  if (!story) return undefined;
  if (story.length > STORY_MAX_LENGTH) {
    throw new AppError(`剧本/大纲不能超过 ${STORY_MAX_LENGTH} 个字符`, {
      code: "INVALID_OPTIONS",
      status: 400,
    });
  }
  return story;
}

function optionalCastIds(body: Record<string, unknown>): string[] | undefined {
  const value = body.castIds;
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string")) {
    throw new AppError("castIds 必须是角色/道具 id 数组", { code: "INVALID_OPTIONS", status: 400 });
  }
  const ids = [...new Set(value.map((id) => (id as string).trim()).filter(Boolean))];
  if (ids.length > 30) {
    throw new AppError("单个视频最多选择 30 个角色/道具", { code: "INVALID_OPTIONS", status: 400 });
  }
  return ids;
}

function parseJobOptions(body: Record<string, unknown>): JobOptions {
  const options: JobOptions = {};
  if(body.sourceDraftId!==undefined){
    if(typeof body.sourceDraftId!=="string"||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(body.sourceDraftId))
      throw new AppError("来源草稿编号无效",{status:400});
    options.sourceDraftId=body.sourceDraftId;
  }
  if(body.soundPlan){
    const notes=mixNotes.safeParse(body.soundPlan);
    if(!notes.success)throw new AppError("请重新生成声音方案",{status:400});
    options.soundPlan=notes.data;
  }
  if(body.reviewShots===true)options.reviewShots=true;
  if(body.localCheck===true)options.localCheck=true;
  if(typeof body.plannedCents==="number"&&Number.isSafeInteger(body.plannedCents)&&body.plannedCents>=0&&body.plannedCents<=100000000)
    options.plannedCents=body.plannedCents;
  const durationMode = optionalDurationMode(body);
  if (durationMode === "auto") options.durationAuto = true;
  else {
    const targetDurationSec = optionalNumber(body, "targetDurationSec", "目标时长");
    if (targetDurationSec !== undefined) options.targetDurationSec = targetDurationSec;
  }
  if (optionalSegmentsMode(body) === "auto") options.segmentsAuto = true;
  else {
    const maxSegments = optionalNumber(body, "maxSegments", "分镜数量");
    if (maxSegments !== undefined) options.maxSegments = maxSegments;
  }
  if (body.ttsProvider !== undefined && body.ttsProvider !== null) {
    if (!TTS_PROVIDER_NAMES.includes(body.ttsProvider as TtsProviderName)) {
      throw new AppError(`不支持的配音供应商：${String(body.ttsProvider)}`, {
        code: "INVALID_OPTIONS",
        status: 400,
      });
    }
    options.ttsProvider = body.ttsProvider as TtsProviderName;
  }
  if (typeof body.voice === "string") options.voice = body.voice;
  const subtitlesEnabled = optionalBoolean(body, "subtitlesEnabled", "字幕开关");
  if (subtitlesEnabled !== undefined) options.subtitlesEnabled = subtitlesEnabled;
  const videoGenEnabled = optionalBoolean(body, "videoGenEnabled", "AI 画面开关");
  if (videoGenEnabled !== undefined) options.videoGenEnabled = videoGenEnabled;
  if (body.videoModel !== undefined && body.videoModel !== null) {
    if (typeof body.videoModel !== "string") {
      throw new AppError("画面模型必须是文本", { code: "INVALID_OPTIONS", status: 400 });
    }
    if (body.videoModel.trim()) options.videoModel = body.videoModel.trim();
  }
  if (body.aspectRatio !== undefined && body.aspectRatio !== null) {
    if (body.aspectRatio !== "9:16" && body.aspectRatio !== "16:9") {
      throw new AppError("画面比例只支持 9:16 或 16:9", { code: "INVALID_OPTIONS", status: 400 });
    }
    options.aspectRatio = body.aspectRatio;
  }
  if (body.visualStyle !== undefined && body.visualStyle !== null) {
    if (typeof body.visualStyle !== "string") {
      throw new AppError("画面风格必须是文本", { code: "INVALID_OPTIONS", status: 400 });
    }
    options.visualStyle = body.visualStyle;
  }
  const allowUnmatched = optionalBoolean(body, "allowUnmatched", "素材兜底开关");
  if (allowUnmatched !== undefined) options.allowUnmatched = allowUnmatched;
  const story = optionalStory(body);
  if (story !== undefined) options.story = story;
  const castIds = optionalCastIds(body);
  if (castIds !== undefined) options.castIds = castIds;
  if (body.dialogue === true) options.dialogue = true;
  if (body.script !== undefined && body.script !== null) {
    options.script = normalizeDraftScript(body.script);
    for(const s of options.script.segments)delete s.motionOnly;
  }
  if(body.speechMode!==undefined){
    const mode=body.speechMode;
    if(!options.script||!["native","voice","motion"].includes(String(mode))||typeof mode!=="string")
      throw new AppError("请先确认分镜和声音模式",{status:400});
    if(mode==="motion"){
      for(const shot of options.script.segments){
        if(!shot.shot?.trim()||!(shot.boardCastId||shot.boardId))throw new AppError("动作镜头需要角色照片和动作描述",{status:400});
        shot.motionOnly=true;
        shot.narration=shot.shot;
        delete shot.presenter;
        delete shot.lines;
      }
    }
    options.speechMode=mode as JobOptions["speechMode"];
  }
  return options;
}

interface MultipartUpload {
  fields: Record<string, string>;
  file?: { tempPath: string; filename: string };
  tempDir: string;
}

/**
 * 读取单个 multipart 上传：文件先落到临时目录，调用方负责清理 tempDir。
 * 通过 accept 校验文件类型，让素材与角色参考图各自给出明确提示。
 */
async function readMultipartUpload(
  req: http.IncomingMessage,
  config: AppConfig,
  options: {
    accept: (filename: string) => boolean;
    unsupportedMessage: (filename: string) => string;
    unsupportedCode: string;
    required: boolean;
  },
): Promise<MultipartUpload> {
  const contentType = req.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    throw new AppError("上传需要 multipart/form-data", {
      code: "UNSUPPORTED_MEDIA_TYPE",
      status: 415,
    });
  }

  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "video-agent-upload-"));
  let tempFile: string | undefined;
  let originalName = "";
  let fileError: Error | undefined;
  let truncated = false;
  let filePromise: Promise<void> = Promise.resolve();
  const fields: Record<string, string> = {};

  try {
    const busboy = Busboy({
      headers: req.headers,
      defParamCharset: "utf8",
      limits: {
        fileSize: config.server.maxUploadBytes,
        files: 1,
        fields: 10,
      },
    });

    busboy.on("field", (name, value) => {
      fields[name] = value;
    });

    busboy.on("file", (name, stream, info) => {
      if (name !== "file" || tempFile) {
        stream.resume();
        return;
      }
      const filename = info.filename ?? "upload";
      if (!options.accept(filename)) {
        fileError = new AppError(options.unsupportedMessage(filename), {
          code: options.unsupportedCode,
          status: 415,
        });
        stream.resume();
        return;
      }
      originalName = filename;
      tempFile = path.join(tempDir, sanitizeFilename(filename));
      filePromise = pipeline(stream, fs.createWriteStream(tempFile)).catch((error: unknown) => {
        fileError = error instanceof Error ? error : new Error(String(error));
      });
      stream.on("limit", () => {
        truncated = true;
      });
    });

    busboy.on("error", (error) => {
      fileError = error instanceof Error ? error : new Error(String(error));
    });

    await new Promise<void>((resolve, reject) => {
      busboy.on("close", resolve);
      busboy.on("error", reject);
      req.pipe(busboy);
    });
    await filePromise;

    if (fileError) throw fileError;
    if (truncated) {
      throw new AppError(`文件超过上传上限 ${config.server.maxUploadBytes} 字节`, {
        code: "FILE_TOO_LARGE",
        status: 413,
      });
    }
    if (options.required && !tempFile) {
      throw new AppError("缺少 file 字段", { code: "MISSING_FILE", status: 400 });
    }
    return {
      fields,
      ...(tempFile ? { file: { tempPath: tempFile, filename: originalName } } : {}),
      tempDir,
    };
  } catch (error) {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function handleUpload(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  config: AppConfig,
  library: MaterialLibrary,
): Promise<void> {
  const upload = await readMultipartUpload(req, config, {
    accept: (filename) => Boolean(materialType(filename)),
    unsupportedMessage: (filename) =>
      `不支持的素材格式：${path.extname(filename) || "未知"}（支持 mp4/mov/webm/mkv 与 jpg/png/webp）`,
    unsupportedCode: "MATERIAL_UNSUPPORTED",
    required: true,
  });
  try {
    const tags = (upload.fields.tags ?? "")
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter(Boolean);
    const material = await library.add(upload.file!.tempPath, {
      tags,
      title: upload.fields.title?.trim() || upload.file!.filename.replace(/\.[^.]+$/, ""),
    });
    sendJson(res, 201, { material: { ...material, url: `/api/materials/${material.id}/file` } });
  } finally {
    await fsp.rm(upload.tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 上传背景音乐：只接受常见音频格式，校验确有音轨后落盘，任务里按 id 引用。 */
async function handleBgmUpload(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const upload = await readMultipartUpload(req, ctx.config, {
    accept: (filename) => Boolean(bgmExtension(filename)),
    unsupportedMessage: (filename) =>
      `不支持的音频格式：${path.extname(filename) || "未知"}（支持 mp3/wav/m4a/aac/ogg）`,
    unsupportedCode: "BGM_UNSUPPORTED",
    required: true,
  });
  try {
    let probe;
    try {
      probe = await probeMedia(upload.file!.tempPath);
    } catch (error) {
      throw new AppError("无法解析这个音频文件，请换一个 mp3/wav/m4a/aac/ogg 文件", {
        code: "BGM_INVALID",
        status: 400,
        cause: error,
      });
    }
    if (!probe.hasAudio) {
      throw new AppError("这个文件里没有音频轨道，请换一个音频文件", {
        code: "BGM_NO_AUDIO",
        status: 400,
      });
    }
    const saved = await saveBgm(ctx.config.libraryDir, upload.file!.tempPath, upload.file!.filename);
    sendJson(res, 201, {
      bgm: { id: saved.id, name: saved.name, url: `/api/bgm/${saved.id}` },
    });
  } finally {
    await fsp.rm(upload.tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * 角色库试听：用指定音色与人物设定合成一句示例台词，直接返回音频。
 * 不落任务、不改设置，试听失败也不影响角色保存。
 */
async function handleCastVoicePreview(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const body = await readJsonBody(req);
  const config = structuredClone(ctx.config);
  if (config.tts.provider === "silent") {
    throw new AppError("当前配音是静音占位，无法试听；请先在设置里选择可发声的配音供应商", {
      code: "TTS_PREVIEW_UNAVAILABLE",
      status: 400,
    });
  }
  const requestedVoice = typeof body.voice === "string" ? body.voice.trim().slice(0, 120) : "";
  if (!requestedVoice) {
    throw new AppError("请先选择或填写音色", { code: "TTS_PREVIEW_NO_VOICE", status: 400 });
  }
  let voice = requestedVoice;
  const catalog = await voiceCatalog(config.tts, ctx.logger);
  const known = catalog.voices.some((item) => item.value === voice);
  if (!known && config.tts.provider !== "edge" && /Neural$/i.test(voice) && catalog.voices.length > 0) {
    // 设置里换了供应商，角色库还留着 Edge 音色：直接拿旧音色去合成只会报错或没声。
    voice = catalog.voices[0]!.value;
  } else if (!known && config.tts.provider === "edge" && !/Neural$/i.test(voice)) {
    throw new AppError(`Edge TTS 不支持音色「${voice}」：请选列表里的 Edge 音色，或在设置里切换配音供应商后再试听`, {
      code: "TTS_PREVIEW_VOICE_MISMATCH",
      status: 400,
    });
  } else if (!known && catalog.voices.length > 0 && isStaleVoiceId(config.tts.provider, config.tts.model, voice)) {
    // 页面可能还缓存着别的模型的音色（例如从 MiniMax 换到 qwen-tts）：换成当前模型第一个音色再试，
    // 并通过 x-preview-voice 告知实际使用的音色。
    voice = catalog.voices[0]!.value;
  }
  config.tts.voice = voice;
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 40) : "";
  const description = typeof body.description === "string" ? body.description.slice(0, 500) : "";
  const text = name ? `你好，我是${name}，先听一下我的声音。` : "你好，这是一段角色配音试听。";
  const rate = voiceRateFor(description, config.tts.rate);
  const pitch = voicePitchFor(description);
  const instructions =
    config.tts.provider === "openai" || config.tts.provider === "elevenlabs"
      ? voiceStyleFor(description, text)
      : undefined;
  const provider = createTtsProvider(config, config.cacheDir, ctx.logger);
  const result = await provider.synthesize(
    {
      text,
      cacheKey: sha256(
        ["cast-preview", provider.name, voice, String(rate), pitch, instructions ?? "", text].join("|"),
      ).slice(0, 40),
      rate,
      pitch,
      ...(instructions ? { instructions } : {}),
    },
    AbortSignal.timeout(Math.min(config.tts.timeoutMs, 30_000)),
  );
  const buffer = await fsp.readFile(result.audioPath);
  res.writeHead(200, {
    ...securityHeaders(),
    "content-type": "audio/mpeg",
    "content-length": buffer.length,
    "cache-control": "no-store",
    "x-preview-voice": encodeURIComponent(voice),
    "x-preview-provider": encodeURIComponent(config.tts.provider),
  });
  res.end(buffer);
}

function castView(asset: CastAsset): Record<string, unknown> {
  return {
    ...asset,
    ...(asset.imageFile ? { imageUrl: `/api/cast/${asset.id}/image` } : {}),
  };
}

async function handleCastUpload(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
  replaceId?: string,
): Promise<void> {
  const upload = await readMultipartUpload(req, ctx.config, {
    accept: (filename) => Boolean(castImageType(filename)),
    unsupportedMessage: (filename) =>
      `参考图只支持 jpg/png/webp，当前为 ${path.extname(filename) || "未知格式"}`,
    unsupportedCode: "CAST_UNSUPPORTED",
    required: Boolean(replaceId),
  });
  try {
    if (replaceId) {
      const asset = await ctx.cast.setImage(replaceId, upload.file!.tempPath);
      sendJson(res, 200, { cast: castView(asset) });
      return;
    }
    const kind = parseCastKind(upload.fields.kind);
    const name = parseCastName(upload.fields.name);
    const description = parseCastDescription(upload.fields.description);
    const voice = parseCastVoice(upload.fields.voice);
    const asset = await ctx.cast.add({
      kind,
      name,
      description,
      voice,
      imagePath: upload.file?.tempPath ?? null,
    });
    sendJson(res, 201, { cast: castView(asset) });
  } finally {
    await fsp.rm(upload.tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function handleCastUpdate(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
  id: string,
): Promise<void> {
  const body = await readJsonBody(req);
  const patch: UpdateCastOptions = {};
  if (body.kind !== undefined) patch.kind = parseCastKind(body.kind);
  if (body.name !== undefined) patch.name = parseCastName(body.name);
  if (body.description !== undefined) patch.description = parseCastDescription(body.description);
  if (body.voice !== undefined) patch.voice = parseCastVoice(body.voice);
  const asset = await ctx.cast.update(id, patch);
  sendJson(res, 200, { cast: castView(asset) });
}

function apiIndex(config: AppConfig): Record<string, unknown> {
  return {
    name: "video-agent",
    version: API_VERSION,
    description: "视频创作智能体：主题 → 脚本 → 素材/AI 画面 → 配音 → 剪辑 → 成片",
    web: "/",
    authentication: "HttpOnly 会话 Cookie；除 /api、/api/auth/* 与抖音回调外均需登录",
    endpoints: {
      session: "GET /api/auth/session",
      setup: "POST /api/auth/setup {username, displayName?, password}",
      login: "POST /api/auth/login {username, password}",
      signup: "POST /api/auth/signup {email, password, displayName?}",
      verifyEmail: "POST /api/auth/verify-email {email, code}",
      resendCode: "POST /api/auth/resend-code {email}",
      forgotPassword: "POST /api/auth/forgot-password {email}",
      resetPassword: "POST /api/auth/reset-password {email, code, password}",
      logout: "POST /api/auth/logout",
      settings: "GET/PUT /api/settings（个人模型与 API Key）",
      scriptModels: "POST /api/settings/script/models {apiKey?}（在线获取 AIRONGCE 脚本模型）",
      imageModels: "POST /api/settings/imagegen/models {apiKey?}（在线获取 AIRONGCE 图片模型）",
      platformSettings: "GET/PUT /api/settings/platform（管理员：邮件、注册、抖音、公网地址）",
      mailTest: "POST /api/settings/mail/test {to}（管理员）",
      testSettings: "POST /api/settings/test {kind: script|tts|videogen|douyin}",
      users: "GET/POST /api/users（管理员）",
      updateUser: "PATCH /api/users/:id（管理员，可重置密码）",
      deleteUser: "DELETE /api/users/:id（管理员）",
      changeOwnPassword: "POST /api/me/password {currentPassword, password}",
      createVideo:
        "POST /api/videos {topic, story?, castIds?, targetDurationSec?, durationMode?: \"auto\"|\"fixed\", segmentsMode?: \"auto\"|\"fixed\", maxSegments?, voice?, videoModel?, aspectRatio?: \"9:16\"|\"16:9\", visualStyle?, ...}",
      uploadBgm: "POST /api/bgm (multipart file，mp3/wav/m4a/aac/ogg)",
      jobBgm: "POST/DELETE /api/videos/:id/bgm {bgmId, volume?, name?}",
      listVideos: "GET /api/videos",
      videoStatus: "GET /api/videos/:id",
      videoFile: "GET /api/videos/:id/video",
      videoPoster: "GET /api/videos/:id/poster",
      subtitles: "GET /api/videos/:id/subtitles",
      generateScript: "POST /api/scripts/generate {topic, story?, castIds?, visualStyle?, durationMode?: \"auto\"|\"fixed\", segmentsMode?: \"auto\"|\"fixed\"}",
      refineScript: "POST /api/scripts/refine {topic, story?, script, settings, cast?, messages}",
      listCast: "GET /api/cast",
      createCast: "POST /api/cast (multipart: kind, name, description?, file?)",
      updateCast: "PATCH /api/cast/:id {name?, description?, kind?}",
      castImage: "GET /api/cast/:id/image",
      clearCastImage: "DELETE /api/cast/:id/image",
      castVoicePreview: "POST /api/cast/voice-preview {voice, name?, description?}",
      ttsVoices: "GET /api/tts/voices?provider=&model=",
      replaceCastImage: "POST /api/cast/:id/image (multipart: file)",
      generateCastImage: "POST /api/cast/:id/image/generate（按外观设定调用图像模型生成参考图）",
      deleteCast: "DELETE /api/cast/:id",
      listMaterials: "GET /api/materials",
      uploadMaterial: "POST /api/materials (multipart: file, tags?, title?)",
      materialFile: "GET /api/materials/:id/file",
      deleteMaterial: "DELETE /api/materials/:id",
      douyinStatus: "GET /api/douyin/status",
      douyinH5Share: "POST /api/douyin/h5/share {videoUrl, taskId?, title?, hashtags?, shareToPublish?, callbackUrl?}",
      douyinH5Shares: "GET /api/douyin/h5/shares",
      douyinH5ShareStatus: "GET /api/douyin/h5/shares/:shareId",
      douyinWebhook: "POST /api/douyin/webhook",
      douyinAuthorize: "GET /api/douyin/authorize",
      douyinCallback: "GET /api/douyin/callback",
      editSegment: "POST /api/videos/:id/edit {segmentIndex, prompt}",
      publish: "POST /api/videos/:id/publish {text?, coverTsp?}",
      publishes: "GET /api/publishes",
    },
    config: {
      scriptProvider: config.script.provider,
      ttsProvider: config.tts.provider,
      videoGenProvider: config.videoGen.provider,
      douyinConfigured: Boolean(config.douyin.clientKey && config.douyin.clientSecret),
    },
  };
}

function readSessionToken(req: http.IncomingMessage): string | undefined {
  return parseCookies(req.headers.cookie)[SESSION_COOKIE];
}

async function resolveSessionUser(
  ctx: ServerContext,
  req: http.IncomingMessage,
): Promise<UserRecord | null> {
  const token = readSessionToken(req);
  const session = ctx.sessions.get(token);
  if (!session) return null;
  const user = await ctx.users.findById(session.userId);
  if (!user || user.disabled) {
    ctx.sessions.destroy(token);
    return null;
  }
  return user;
}

async function authPayload(
  ctx: ServerContext,
  user: UserRecord | null,
): Promise<Record<string, unknown>> {
  return {
    authenticated: Boolean(user),
    needsSetup: !(await ctx.users.hasUsers()),
    registration: {
      enabled: ctx.config.registration.enabled,
      mailConfigured: ctx.mailer.configured(),
      allowedEmailDomains: ctx.config.registration.allowedEmailDomains,
    },
    user: user ? toUserView(user) : null,
    menus: user ? effectivePermissions(user) : [],
  };
}

function hasMenuPermission(user: UserRecord, permission: MenuPermission): boolean {
  return user.role === "admin" || user.permissions.includes(permission);
}

/** API 路径所需的菜单权限；admin 表示仅管理员可访问。 */
function requiredPermission(method: string, pathname: string): MenuPermission | "admin" | null {
  if(pathname==="/api/drafts"||pathname.startsWith("/api/drafts/"))return "create";
  if(pathname==="/api/commerce")return "materials";
  if(pathname==="/api/operations")return "admin";
  if(pathname==="/api/storyboards")return "create";
  if (pathname === "/api/users" || pathname.startsWith("/api/users/")) return "admin";
  if (pathname === "/api/settings/platform" || pathname.startsWith("/api/settings/platform/")) return "admin";
  if (pathname === "/api/settings/mail/test") return "admin";
  if (pathname === "/api/settings") return method === "GET" ? null : "settings";
  if (pathname.startsWith("/api/settings/")) return "settings";
  if (pathname === "/api/materials" || pathname.startsWith("/api/materials/")) return "materials";
  if (pathname === "/api/cast" || pathname.startsWith("/api/cast/")) return "cast";
  if(pathname==="/api/projects")return method==="GET"?"jobs":"create";
  if(pathname==="/api/episodes"||pathname==="/api/continuity") return "create";
  if (pathname === "/api/scripts/generate" || pathname === "/api/scripts/refine") return "create";
  if (pathname.startsWith("/api/videos/") && /\/(resume|pause|continue)$/.test(pathname)) return "create";
  if (pathname === "/api/videos/check-trials") return "create";
  if (pathname === "/api/videos") return method === "POST" ? "create" : "jobs";
  if (pathname.startsWith("/api/videos/") && pathname.endsWith("/publish")) return "publish";
  if (pathname.startsWith("/api/videos/") && pathname.endsWith("/douyin/miniapp")) return "publish";
  if (pathname.startsWith("/api/videos/")) return "jobs";
  if (pathname === "/api/publishes") return "publish";
  if (pathname.startsWith("/api/douyin/")) return "publish";
  return null;
}

function isPublicApi(pathname: string): boolean {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/auth/") ||
    pathname.startsWith("/api/public/cast/") ||
    pathname === "/api/douyin/callback" ||
    pathname === "/api/douyin/webhook"
  );
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function permissionInput(value: unknown): MenuPermission[] | undefined {
  return value === undefined ? undefined : (value as MenuPermission[]);
}

async function handleAuthSession(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const user = await resolveSessionUser(ctx, req);
  sendJson(res, 200, await authPayload(ctx, user));
}

async function handleSetup(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  assertSameOrigin(req);
  const body = await readJsonBody(req);
  const user = await ctx.users.setup({
    username: optionalString(body.username) ?? "",
    displayName: optionalString(body.displayName),
    password: optionalString(body.password) ?? "",
  });
  const token = ctx.sessions.create(user.id);
  await ctx.users.markLogin(user.id);
  // 首次初始化管理员后，把多租户之前的数据迁进该管理员的工作区。
  const migration = await migrateLegacyWorkspace({
    dataDir: path.dirname(ctx.users.usersPath),
    usersPath: ctx.users.usersPath,
    config: ctx.config,
    logger: ctx.logger,
  }).catch((error: unknown) => {
    ctx.logger.warn(`初始化后数据迁移失败：${toErrorMessage(error)}`);
    return undefined;
  });
  if (migration?.status === "migrated") {
    ctx.workspaces.invalidate();
    ctx.jobs.reloadPersisted();
  }
  const record = await ctx.users.findById(user.id);
  sendJson(
    res,
    201,
    await authPayload(ctx, record ?? null),
    { "set-cookie": sessionCookie(token) },
  );
}

async function handleLogin(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  assertSameOrigin(req);
  const body = await readJsonBody(req);
  // 登录标识既支持邮箱也支持历史管理员用户名。
  const login = optionalString(body.username)?.trim() ?? "";
  const password = optionalString(body.password) ?? "";
  const throttleKey = `${req.socket.remoteAddress ?? "unknown"}|${login.toLowerCase()}`;
  ctx.loginThrottle.check(throttleKey);
  const result = await ctx.users.authenticate(login, password);
  if (result.status === "unverified") {
    ctx.loginThrottle.fail(throttleKey);
    throw new AppError("邮箱还没有完成验证，请查收验证码或重新发送", {
      code: "EMAIL_NOT_VERIFIED",
      status: 403,
    });
  }
  if (result.status !== "ok") {
    ctx.loginThrottle.fail(throttleKey);
    throw new AppError("账号或密码错误", { code: "INVALID_CREDENTIALS", status: 401 });
  }
  ctx.loginThrottle.reset(throttleKey);
  const token = ctx.sessions.create(result.user.id);
  await ctx.users.markLogin(result.user.id);
  sendJson(res, 200, await authPayload(ctx, result.user), { "set-cookie": sessionCookie(token) });
}

async function handleLogout(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  assertSameOrigin(req);
  ctx.sessions.destroy(readSessionToken(req));
  sendJson(res, 200, { ok: true }, { "set-cookie": clearSessionCookie() });
}

async function handleCreateUser(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  assertSameOrigin(req);
  const body = await readJsonBody(req);
  const input: CreateUserInput = {
    username: optionalString(body.username) ?? "",
    displayName: optionalString(body.displayName),
    password: optionalString(body.password) ?? "",
    role: body.role === undefined ? undefined : (body.role as UserRole),
    permissions: permissionInput(body.permissions),
  };
  const user = await ctx.users.create(input);
  sendJson(res, 201, { user });
}

async function handleUpdateUser(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
  id: string,
  actor: UserRecord,
): Promise<void> {
  assertSameOrigin(req);
  const body = await readJsonBody(req);
  const patch: UpdateUserInput = {};
  if (body.displayName !== undefined) patch.displayName = body.displayName as string;
  if (body.password !== undefined) patch.password = body.password as string;
  if (body.role === "admin" || body.role === "member") patch.role = body.role;
  else if (body.role !== undefined) patch.role = body.role as UserRole;
  if (body.permissions !== undefined) patch.permissions = permissionInput(body.permissions);
  const disabled = optionalBoolean(body, "disabled", "禁用状态");
  if (disabled !== undefined) patch.disabled = disabled;
  const user = await ctx.users.update(id, patch, actor.id);
  if (user.disabled) ctx.sessions.destroyUser(id);
  // 管理员重置他人密码后，旧会话立即失效；修改自己的密码保留当前会话。
  if (body.password !== undefined && id !== actor.id) ctx.sessions.destroyUser(id);
  sendJson(res, 200, { user });
}

async function handleDeleteUser(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
  id: string,
  actor: UserRecord,
): Promise<void> {
  assertSameOrigin(req);
  await ctx.users.remove(id, actor.id);
  ctx.sessions.destroyUser(id);
  sendJson(res, 200, { ok: true });
}


const EMAIL_CODE_INVALID_MESSAGE = "验证码无效或已过期，请重新获取";

function clientIp(req: http.IncomingMessage): string {
  return req.socket.remoteAddress ?? "unknown";
}

function assertRegistrationOpen(ctx: ServerContext): void {
  if (!ctx.config.registration.enabled) {
    throw new AppError("本站暂未开放注册，请联系管理员开通账号", {
      code: "REGISTRATION_DISABLED",
      status: 403,
    });
  }
  if (!ctx.mailer.configured()) {
    throw new AppError("邮件通道尚未配置，暂时无法发送验证码", {
      code: "MAIL_NOT_CONFIGURED",
      status: 503,
    });
  }
}

function assertAllowedEmailDomain(config: AppConfig, email: string): void {
  const domains = config.registration.allowedEmailDomains;
  if (domains.length === 0) return;
  const domain = email.split("@")[1] ?? "";
  if (!domains.includes(domain)) {
    throw new AppError("该邮箱域名暂不支持注册", {
      code: "EMAIL_DOMAIN_NOT_ALLOWED",
      status: 403,
    });
  }
}

/** 邮箱验证码注册：先落账号（未验证），再发送验证码；已注册的邮箱不泄露信息。 */
async function handleSignup(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  assertSameOrigin(req);
  assertRegistrationOpen(ctx);
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  assertAllowedEmailDomain(ctx.config, email);
  const password = optionalString(body.password) ?? "";
  const signup = await ctx.users.signup({
    email,
    password,
    displayName: optionalString(body.displayName),
  });
  if (signup.alreadyVerified) {
    // 邮箱已注册：不重复发验证码，也不向调用方确认账号是否存在。
    await ctx.mailer
      .sendNotice(
        email,
        "【视频创作智能体】邮箱已注册",
        "这个邮箱已经注册过账号。如果忘记密码，请在登录页使用「忘记密码」重置。本邮件不是验证码。",
      )
      .catch(() => undefined);
    sendJson(res, 202, {
      ok: true,
      email,
      ttlMinutes: ctx.codes.ttlMinutes,
      message: "如果该邮箱需要验证，验证码已发送",
    });
    return;
  }
  const { code, expiresAt } = await ctx.codes.issue(email, "signup", clientIp(req));
  await ctx.mailer.sendVerificationCode(email, code, {
    purpose: "signup",
    ttlMinutes: ctx.codes.ttlMinutes,
  });
  sendJson(res, 202, {
    ok: true,
    email,
    expiresAt: new Date(expiresAt).toISOString(),
    ttlMinutes: ctx.codes.ttlMinutes,
  });
}

async function handleVerifyEmail(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  assertSameOrigin(req);
  // 与注册同开关：HTTPS/邮件未就绪时，验证码接口也不接受调用。
  assertRegistrationOpen(ctx);
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  const code = (optionalString(body.code) ?? "").trim();
  const status = await ctx.codes.verify(email, "signup", code);
  if (status !== "ok") throw codeError(status);
  const user = await ctx.users.markEmailVerified(email);
  if (!user) throw new AppError(EMAIL_CODE_INVALID_MESSAGE, { code: "EMAIL_CODE_INVALID", status: 400 });
  const token = ctx.sessions.create(user.id);
  await ctx.users.markLogin(user.id);
  sendJson(res, 200, await authPayload(ctx, user), { "set-cookie": sessionCookie(token) });
}

async function handleResendCode(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  assertSameOrigin(req);
  assertRegistrationOpen(ctx);
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  assertAllowedEmailDomain(ctx.config, email);
  const purpose = body.purpose === "reset" ? "reset" : "signup";
  const user = await ctx.users.findByEmail(email);
  const canSend =
    purpose === "reset"
      ? Boolean(user?.emailVerifiedAt) && !user?.disabled
      : Boolean(user && !user.emailVerifiedAt && !user.disabled);
  if (canSend) {
    const { code } = await ctx.codes.issue(email, purpose, clientIp(req));
    await ctx.mailer.sendVerificationCode(email, code, {
      purpose,
      ttlMinutes: ctx.codes.ttlMinutes,
    });
  }
  // 无论邮箱是否存在都返回同样的结果，避免被用来枚举账号。
  sendJson(res, 202, {
    ok: true,
    email,
    ttlMinutes: ctx.codes.ttlMinutes,
    message: "如果该邮箱可用，验证码已发送",
  });
}

async function handleForgotPassword(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  assertSameOrigin(req);
  if (!ctx.mailer.configured()) {
    throw new AppError("邮件通道尚未配置，暂时无法重置密码", {
      code: "MAIL_NOT_CONFIGURED",
      status: 503,
    });
  }
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  const user = await ctx.users.findByEmail(email);
  if (user?.emailVerifiedAt && !user.disabled) {
    const { code } = await ctx.codes.issue(email, "reset", clientIp(req));
    await ctx.mailer.sendVerificationCode(email, code, {
      purpose: "reset",
      ttlMinutes: ctx.codes.ttlMinutes,
    });
  }
  sendJson(res, 202, {
    ok: true,
    email,
    ttlMinutes: ctx.codes.ttlMinutes,
    message: "如果该邮箱已注册，重置验证码已发送",
  });
}

async function handleResetPassword(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  assertSameOrigin(req);
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  const code = (optionalString(body.code) ?? "").trim();
  const password = optionalString(body.password) ?? "";
  const status = await ctx.codes.verify(email, "reset", code);
  if (status !== "ok") throw codeError(status);
  const user = await ctx.users.resetPasswordByEmail(email, password);
  if (!user) {
    throw new AppError("账号不存在或邮箱未验证，无法重置密码", {
      code: "PASSWORD_RESET_UNAVAILABLE",
      status: 400,
    });
  }
  // 密码变了，所有旧会话立即失效。
  ctx.sessions.destroyUser(user.id);
  sendJson(res, 200, { ok: true });
}

/** 取当前用户的任务；历史上没有归属字段的记录按未声明处理。 */
function requireOwnedJob(ctx: ServerContext, id: string): JobRecord {
  const { user } = requireContext(ctx, "查看任务");
  const record = ctx.jobs.get(id);
  if (!record || (record.userId && record.userId !== user.id)) {
    throw new AppError("任务不存在", { code: "JOB_NOT_FOUND", status: 404 });
  }
  return record;
}

function codeError(status: "invalid" | "expired" | "too_many"): AppError {
  if (status === "too_many") {
    return new AppError("验证码错误次数过多，请重新获取", { code: "EMAIL_CODE_TOO_MANY", status: 429 });
  }
  if (status === "expired") {
    return new AppError("验证码已过期，请重新获取", { code: "EMAIL_CODE_EXPIRED", status: 400 });
  }
  return new AppError(EMAIL_CODE_INVALID_MESSAGE, { code: "EMAIL_CODE_INVALID", status: 400 });
}

const SETTINGS_TEST_VIDEO_KEEP = 20;
const DEFAULT_VIDEOGEN_TEST_PROMPT = "一只橘猫在窗台上看雨，电影感，近景";

const SETTINGS_TEST_PENDING_TTL_MS = 30 * 60_000;

interface PendingVideoTest {
  taskId: string;
  prompt: string;
  durationSec: number;
  model: string;
  at: number;
}

/**
 * 已提交但没在本轮请求内出片的测试任务。
 * 再次点击测试时复用这些任务继续查询，避免对同一段测试视频重复付费。
 */
const pendingVideoTests = new Map<string, PendingVideoTest>();
/**
 * 正在跑的视频测试。同一个“地址+模型+时长+描述”的重复请求（连点、自动续查、
 * 多标签页）共享同一次提交，避免向平台重复提交、重复扣费。
 */
const inflightVideoTests = new Map<string, Promise<Record<string, unknown>>>();

function settingsTestKey(
  config: { videoGen: { baseUrl: string; model: string } },
  prompt: string,
  durationSec: number,
): string {
  return [config.videoGen.baseUrl, config.videoGen.model, durationSec, prompt].join("|");
}

async function runVideoTestOnce(
  key: string,
  run: () => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const existing = inflightVideoTests.get(key);
  if (existing) return existing;
  const task = run().finally(() => {
    inflightVideoTests.delete(key);
  });
  inflightVideoTests.set(key, task);
  return task;
}

function takePendingVideoTest(key: string): PendingVideoTest | undefined {
  const pending = pendingVideoTests.get(key);
  if (!pending) return undefined;
  if (Date.now() - pending.at > SETTINGS_TEST_PENDING_TTL_MS) {
    pendingVideoTests.delete(key);
    return undefined;
  }
  return pending;
}

/** 测试视频只保留最近若干条，避免长期占用缓存目录。 */
async function pruneSettingsTestVideos(dir: string): Promise<void> {
  try {
    const names = (await fsp.readdir(dir)).filter((name) => name.endsWith(".mp4"));
    const files = await Promise.all(
      names.map(async (name) => ({
        name,
        mtimeMs: (await fsp.stat(path.join(dir, name))).mtimeMs,
      })),
    );
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    await Promise.all(
      files
        .slice(SETTINGS_TEST_VIDEO_KEEP)
        .map((file) => fsp.rm(path.join(dir, file.name), { force: true })),
    );
  } catch {
    // 清理失败不影响本次测试
  }
}

/** 用已保存或刚填入的 AIRONGCE Key 在线读取脚本模型列表；只读请求，不产生费用。 */
async function handleScriptModels(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const body = await readJsonBody(req);
  const typedKey = (optionalString(body.apiKey) ?? "").trim();
  const apiKey = typedKey || (ctx.config.script.apiKey ?? "").trim();
  const result = await fetchScriptModels({
    baseUrl: ctx.config.script.baseUrl,
    apiKey,
    fetchImpl: ctx.fetchImpl,
    signal: AbortSignal.timeout(20_000),
  });
  sendJson(res, 200, { ok: true, models: result.models, total: result.total });
}

/** 用已保存或刚填入的 AIRONGCE Key 在线读取图片模型列表；只读请求，不产生费用。 */
async function handleImageGenModels(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const body = await readJsonBody(req);
  const typedKey = (optionalString(body.apiKey) ?? "").trim();
  const apiKey = typedKey || (ctx.config.imageGen.apiKey ?? "").trim();
  const result = await fetchImageModels({
    baseUrl: AIRONGCE_IMAGE_BASE_URL,
    apiKey,
    fetchImpl: ctx.fetchImpl,
    signal: AbortSignal.timeout(20_000),
  });
  sendJson(res, 200, { ok: true, models: result.models, total: result.total });
}

async function handleSettingsTest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const body = await readJsonBody(req);
  const kind = body.kind;
  if (kind === "script") {
    const config = structuredClone(ctx.config);
    const provider = createScriptProvider(config, ctx.logger);
    const materials = await ctx.library.list();
    const script = await provider.generate(
      {
        topic: "连接测试：一杯手冲咖啡",
        targetDurationSec: 10,
        maxSegments: 2,
        availableTags: materialTagPool(materials),
      },
      AbortSignal.timeout(Math.min(config.script.timeoutMs, 60_000)),
    );
    sendJson(res, 200, {
      ok: true,
      kind,
      provider: script.provider,
      title: script.title,
      segments: script.segments.length,
    });
    return;
  }
  if (kind === "tts") {
    const config = structuredClone(ctx.config);
    const provider = createTtsProvider(config, config.cacheDir, ctx.logger);
    const text = "你好，这是一段配音测试。";
    const result = await provider.synthesize(
      { text, cacheKey: `settings-test-${sha256(`${config.tts.provider}|${config.tts.voice}|${text}`).slice(0, 20)}` },
      AbortSignal.timeout(Math.min(config.tts.timeoutMs, 60_000)),
    );
    sendJson(res, 200, {
      ok: true,
      kind,
      provider: result.provider,
      voice: result.voice,
      durationSec: result.durationSec,
      cached: result.cached,
    });
    return;
  }
  if (kind === "imagegen") {
    const config = structuredClone(ctx.config);
    if (!isImageGenEnabled(config.imageGen)) {
      throw new AppError("还没有启用图像生成模型，请先填写 AIRONGCE API Key 并保存", {
        code: "IMAGE_GEN_DISABLED",
        status: 400,
      });
    }
    // 设置页测试只验证连接和所选模型，不写入角色库；用 1K 小图减少等待和费用。
    config.imageGen.size = "1K";
    config.imageGen.timeoutMs = Math.min(config.imageGen.timeoutMs, 120_000);
    const now = new Date().toISOString();
    const testAsset: CastAsset = {
      id: `settings-test-${shortId()}`,
      kind: "character",
      name: "连接测试",
      description: "一位穿浅色衬衫的年轻女性，正面半身，干净纯色背景，写实电影质感，无文字，无水印",
      createdAt: now,
      updatedAt: now,
    };
    const generated = await generateCastImage(config, testAsset, ctx.logger, {
      fetchImpl: ctx.fetchImpl,
    });
    try {
      sendJson(res, 200, {
        ok: true,
        kind,
        provider: generated.result.provider,
        model: generated.result.model,
        width: generated.result.width,
        height: generated.result.height,
      });
    } finally {
      await fsp.rm(generated.tempFile, { force: true }).catch(() => undefined);
    }
    return;
  }
  if (kind === "videogen") {
    const config = structuredClone(ctx.config);
    if (config.videoGen.provider !== "http") {
      throw new AppError("AI 画面生成未启用：请选择「HTTP 文生视频接口」并保存", {
        code: "VIDEOGEN_DISABLED",
        status: 400,
      });
    }
    if (!config.videoGen.apiKey) {
      throw new AppError(
        "AI 画面生成还没有填写 API Key：请在上面填写后保存，再点击测试；测试会真实生成视频并可能产生费用。",
        { code: "VIDEOGEN_MISSING_API_KEY", status: 400 },
      );
    }
    const prompt = (optionalString(body.prompt) ?? "").trim() || DEFAULT_VIDEOGEN_TEST_PROMPT;
    if (prompt.length > 500) {
      throw new AppError("测试描述最多 500 个字符", { code: "INVALID_OPTIONS", status: 400 });
    }
    const durationSec = optionalNumber(body, "durationSec", "测试时长") ?? 5;
    if (durationSec !== 3 && durationSec !== 5) {
      throw new AppError("测试时长只能是 3 秒或 5 秒", { code: "INVALID_OPTIONS", status: 400 });
    }
    const outputDir = path.join(config.cacheDir, "settings-test");
    await ensureDir(outputDir);
    // 生成和取回都要在本机用 ffprobe 校验视频。先检查媒体工具，
    // 避免提交并扣费之后才发现无法取回（这与任务预检使用同一份探测结果）。
    const mediaTools = await ensureMediaTools();
    if (!mediaTools.ok && mediaTools.message) {
      throw new AppError(`${mediaTools.message}。请先修复本机媒体工具再测试，避免生成扣费后无法取回视频`, {
        code: "PREFLIGHT_FAILED",
        status: 400,
      });
    }
    const key = requireContext(ctx,"测试视频").user.id+"|"+settingsTestKey(config, prompt, durationSec);
    // 一次请求内最多等待 3 分钟；超时后任务通常仍在平台侧生成，继续复用而不是重新提交。
    const budgetMs = Math.min(config.videoGen.timeoutMs, 180_000);
    const explicitTaskId = (optionalString(body.resumeTaskId) ?? "").trim();
    const runTest = async (): Promise<Record<string, unknown>> => {
      const provider = new HttpVideoGenProvider(config.videoGen, ctx.logger);
      const pending = explicitTaskId ? undefined : takePendingVideoTest(key);
      const resumeTaskId = explicitTaskId || pending?.taskId;
      if (!resumeTaskId) {
        ctx.logger.info(`设置页测试提交画面生成任务：${config.videoGen.model}（${prompt.slice(0, 20)}…）`);
      }
      try {
        const generated = resumeTaskId
          ? await provider.resume(resumeTaskId, outputDir, AbortSignal.timeout(budgetMs))
          : await provider.generate({ prompt, durationSec }, outputDir, AbortSignal.timeout(budgetMs));
        pendingVideoTests.delete(key);
        await pruneSettingsTestVideos(outputDir);
        return {
          ok: true,
          kind,
          provider: generated.provider,
          model: generated.model,
          prompt,
          durationSec: generated.durationSec,
          reused: Boolean(resumeTaskId),
          submitted: !resumeTaskId,
          videoUrl: `/api/settings/test/video/${encodeURIComponent(path.basename(generated.file))}`,
        };
      } catch (error) {
        if (!(error instanceof VideoGenPendingError)) {
          pendingVideoTests.delete(key);
          throw error;
        }
        // 已提交但还没出片：不算失败，如实告诉用户并记住任务，避免重复扣费。
        if (error.taskId) {
          pendingVideoTests.set(key, {
            taskId: error.taskId,
            prompt,
            durationSec,
            model: config.videoGen.model,
            at: Date.now(),
          });
        } else {
          pendingVideoTests.delete(key);
        }
        return {
          ok: true,
          kind,
          pending: true,
          submitted: error.submitted,
          reused: Boolean(resumeTaskId),
          taskId: error.taskId ?? null,
          provider: provider.name,
          model: config.videoGen.model,
          prompt,
          durationSec,
          lastStatus: error.lastStatus || null,
          message: error.message,
        };
      }
    };
    // 同一个 key 的并发请求（双击、两个标签页、自动续查同时触发）只提交一次：
    // 后来的请求直接等同一个结果，避免重复提交、重复扣费。
    const flightKey = `${key}|${explicitTaskId}`;
    const payload = await runVideoTestOnce(flightKey, runTest);
    sendJson(res, 200, payload);
    return;
  }
  if (kind === "douyin") {
    if (ctx.config.douyin.mode === "miniapp") {
      sendJson(res, 200, {
        ok: true,
        kind,
        mode: "miniapp",
        configured: true,
        publicBaseUrlSet: Boolean(ctx.config.videoGen.publicBaseUrl.trim()),
      });
      return;
    }
    const result = await ctx.douyin.verifyCredentials(AbortSignal.timeout(20_000));
    sendJson(res, 200, {
      ok: true,
      kind,
      clientKey: ctx.config.douyin.clientKey,
      redirectUri: effectiveRedirectUri(ctx.config),
      expiresInSec: result.expiresInSec,
      authorized: Boolean(await ctx.tokens.read()),
    });
    return;
  }
  throw new AppError("kind 只能是 script、tts、imagegen、videogen 或 douyin", {
    code: "INVALID_OPTIONS",
    status: 400,
  });
}

function parseRefineMessages(value: unknown): RefineChatMessage[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AppError("请先输入要告诉分镜助手的内容", { code: "INVALID_OPTIONS", status: 400 });
  }
  const messages: RefineChatMessage[] = [];
  for (const raw of value.slice(-12)) {
    if (typeof raw !== "object" || raw === null) {
      throw new AppError("对话消息格式不正确", { code: "INVALID_OPTIONS", status: 400 });
    }
    const item = raw as Record<string, unknown>;
    if (item.role !== "user" && item.role !== "assistant") {
      throw new AppError("对话消息角色只支持 user 或 assistant", { code: "INVALID_OPTIONS", status: 400 });
    }
    if (typeof item.content !== "string" || !item.content.trim()) {
      throw new AppError("对话消息不能为空", { code: "INVALID_OPTIONS", status: 400 });
    }
    messages.push({
      role: item.role,
      content: truncate(item.content.trim(), 2_000),
    });
  }
  if (!messages.some((message) => message.role === "user")) {
    throw new AppError("请先输入要告诉分镜助手的内容", { code: "INVALID_OPTIONS", status: 400 });
  }
  return messages;
}

function parseRefineSettings(
  value: unknown,
  script: Script,
  config: AppConfig,
): RefineSettings {
  const raw = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const durationMode = raw.durationMode === "auto" ? "auto" : "fixed";
  let targetDurationSec = script.estimatedDurationSec ?? config.script.targetDurationSec;
  if (durationMode === "fixed") {
    const parsed = optionalNumber(raw, "targetDurationSec", "目标时长");
    if (parsed !== undefined) {
      if (parsed < 5 || parsed > 600) {
        throw new AppError("目标时长必须在 5 到 600 秒之间", { code: "INVALID_OPTIONS", status: 400 });
      }
      targetDurationSec = parsed;
    }
  }
  const segmentsMode = raw.segmentsMode === "auto" ? "auto" : "fixed";
  const maxSegments = segmentsMode === "auto"
    ? AUTO_SEGMENTS_MAX
    : (optionalNumber(raw, "maxSegments", "分镜数量") ?? script.segments.length);
  if (maxSegments < 1 || maxSegments > 120) {
    throw new AppError("分镜数量必须在 1 到 120 之间（1 表示一镜到底）", { code: "INVALID_OPTIONS", status: 400 });
  }
  return {
    durationMode,
    targetDurationSec,
    segmentsMode,
    maxSegments,
    ...(typeof raw.visualStyle === "string" ? { visualStyle: raw.visualStyle } : {}),
    ...(raw.dialogue === true ? { dialogue: true } : {}),
  };
}

function parseRefineCast(value: unknown): Array<{ name: string; kind?: string; imageFile?: string | null }> {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => ({
      name: typeof item.name === "string" ? item.name.trim() : "",
      ...(typeof item.kind === "string" ? { kind: item.kind } : {}),
      ...(typeof item.imageFile === "string" || item.imageFile === null ? { imageFile: item.imageFile } : {}),
    }))
    .filter((item) => item.name)
    .slice(0, 30);
}

async function handleRefineScript(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const body = await readJsonBody(req);
  const topic = requireTopic(body.topic);
  const story = optionalStory(body);
  const script = withEstimatedDurations(normalizeDraftScript(body.script), ctx.config.tts.rate);
  const messages = parseRefineMessages(body.messages);
  const settings = parseRefineSettings(body.settings, script, ctx.config);
  const cast = parseRefineCast(body.cast);
  const targetDurationSec =
    settings.durationMode === "auto"
      ? (script.estimatedDurationSec ?? ctx.config.script.targetDurationSec)
      : (settings.targetDurationSec ?? ctx.config.script.targetDurationSec);
  const review = reviewCreation({
    topic,
    story,
    targetDurationSec,
    segments: script.segments,
    cast,
  });
  const result = await refineScriptWithModel({
    config: ctx.config.script,
    logger: ctx.logger,
    context: { topic, story, script, review, settings },
    messages,
    ttsRate: ctx.config.tts.rate,
    signal: AbortSignal.timeout(Math.min(ctx.config.script.timeoutMs, 120_000)),
  });
  if (!result.script) {
    sendJson(res, 200, { reply: result.reply });
    return;
  }
  const refined = withEstimatedDurations(result.script, ctx.config.tts.rate);
  sendJson(res, 200, {
    reply: result.reply,
    script: refined,
    review: reviewCreation({
      topic,
      story,
      targetDurationSec:
        settings.durationMode === "auto"
          ? (refined.estimatedDurationSec ?? targetDurationSec)
          : targetDurationSec,
      segments: refined.segments,
      cast,
    }),
  });
}

async function handleGenerateScript(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const body = await readJsonBody(req);
  const topic = requireTopic(body.topic);
  const config = structuredClone(ctx.config);
  const durationMode = optionalDurationMode(body);
  const segmentsMode = optionalSegmentsMode(body);
  const targetDurationSec =
    durationMode === "auto" ? undefined : optionalNumber(body, "targetDurationSec", "目标时长");
  if (targetDurationSec !== undefined) config.script.targetDurationSec = targetDurationSec;
  if (segmentsMode === "auto") config.script.maxSegments = AUTO_SEGMENTS_MAX;
  else {
    const maxSegments = optionalNumber(body, "maxSegments", "分镜数量");
    if (maxSegments !== undefined) config.script.maxSegments = maxSegments;
  }
  if (body.provider !== undefined && body.provider !== null) {
    if (!SCRIPT_PROVIDERS.includes(body.provider as ScriptProviderName)) {
      throw new AppError(`不支持的脚本供应商：${String(body.provider)}`, {
        code: "INVALID_OPTIONS",
        status: 400,
      });
    }
    config.script.provider = body.provider as ScriptProviderName;
  }
  if (config.script.provider === "openai" && !config.script.apiKey) {
    throw new AppError("脚本供应商为 openai 但未配置 API Key", {
      code: "CONFIG_MISSING_API_KEY",
      status: 400,
    });
  }
  if (durationMode !== "auto" && (config.script.targetDurationSec < 5 || config.script.targetDurationSec > 600)) {
    throw new AppError("目标时长必须在 5 到 600 秒之间", { code: "INVALID_OPTIONS", status: 400 });
  }
  if (config.script.maxSegments < 1 || config.script.maxSegments > 120) {
    throw new AppError("分镜数量必须在 1 到 120 之间（1 表示一镜到底）", { code: "INVALID_OPTIONS", status: 400 });
  }
  const story = optionalStory(body);
  const castIds = optionalCastIds(body);
  const visualStyle = optionalString(body.visualStyle);
  if (visualStyle !== undefined && !isVideoStyleId(visualStyle)) {
    throw new AppError("不支持的画面风格", { code: "INVALID_OPTIONS", status: 400 });
  }
  const allCast = await ctx.cast.list();
  const selectedCast = selectCastAssets(allCast, castIds);
  // 预览同样会在调用模型前拦截明显问题，避免预览就产生费用。
  await preflightScript({ config, topic, story, castAssets: selectedCast });
  const materials = await ctx.library.list();
  const provider = createScriptProvider(config, ctx.logger);
  const generated = await provider.generate(
    {
      topic,
      targetDurationSec: config.script.targetDurationSec,
      maxSegments: config.script.maxSegments,
      ...(durationMode === "auto" ? { durationAuto: true } : {}),
      ...(segmentsMode === "auto" ? { segmentsAuto: true } : {}),
      availableTags: materialTagPool(materials),
      ...(story ? { story } : {}),
      ...(body.dialogue === true ? { dialogue: true } : {}),
      ...(visualStyle ? { visualStyle } : {}),
      ...(selectedCast.length > 0
        ? {
            cast: selectedCast.map(({ name, kind, description }) => ({ name, kind, description })),
          }
        : {}),
    },
    AbortSignal.timeout(Math.min(config.script.timeoutMs, 120_000)),
  );
  const script = withEstimatedDurations(generated, config.tts.rate);
  const estimatedDurationSec = script.estimatedDurationSec ?? config.script.targetDurationSec;
  sendJson(res, 200, {
    script,
    provider: script.provider,
    durationMode,
    segmentsMode,
    targetDurationSec: durationMode === "auto" ? estimatedDurationSec : config.script.targetDurationSec,
    estimatedDurationSec,
    maxSegments: config.script.maxSegments,
    availableTags: materialTagPool(materials),
    cast: selectedCast.map(castView),
    review: reviewCreation({
      topic,
      story,
      targetDurationSec: estimatedDurationSec,
      segments: script.segments,
      cast: selectedCast.map(({ name, kind, imageFile }) => ({ name, kind, ...(imageFile ? { imageFile } : {}) })),
    }),
  });
}

function douyinStatus(ctx: ServerContext, token: DouyinToken | null): Record<string, unknown> {
  const mode = ctx.config.douyin.mode;
  return {
    mode,
    configured: mode === "miniapp" ? true : ctx.douyin.configured,
    authorized: mode === "open-platform" && Boolean(token),
    publicBaseUrlSet: Boolean(ctx.config.videoGen.publicBaseUrl.trim()),
    redirectUri: effectiveRedirectUri(ctx.config),
    scope: ctx.config.douyin.scope,
    token: token
      ? {
          openId: token.openId,
          nickname: token.nickname,
          avatar: token.avatar,
          scope: token.scope,
          expiresAt: token.expiresAt,
          expired: Date.parse(token.expiresAt) <= Date.now(),
        }
      : null,
  };
}

interface CreateH5ShareInput {
  videoUrl: string;
  title?: string;
  hashtags?: string[];
  shareToPublish?: boolean;
  taskId?: string;
  callbackUrl?: string;
}

async function createH5ShareRecord(
  ctx: ServerContext,
  input: CreateH5ShareInput,
): Promise<{ share: DouyinH5Share; schema: string; expiresAt: string }> {
  const result = await ctx.douyinH5.createShare(
    {
      videoUrl: input.videoUrl,
      ...(input.title !== undefined ? { title: input.title } : {}),
      hashtags: input.hashtags ?? [],
      ...(input.shareToPublish !== undefined ? { shareToPublish: input.shareToPublish } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.callbackUrl ? { callbackUrl: input.callbackUrl } : {}),
    },
    AbortSignal.timeout(30_000),
  );
  const now = new Date().toISOString();
  const share: DouyinH5Share = {
    id: shortId(),
    ...(input.taskId ? { taskId: input.taskId } : {}),
    shareId: result.shareId,
    schema: result.schema,
    videoUrl: input.videoUrl,
    title: input.title ?? "AI 成片",
    hashtags: input.hashtags ?? [],
    state: "pending",
    ...(input.callbackUrl ? { callbackUrl: input.callbackUrl } : {}),
    createdAt: now,
    updatedAt: now,
  };
  await ctx.h5Shares.add(share);
  return { share, schema: result.schema, expiresAt: result.expiresAt };
}

async function handleH5Share(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const body = await readJsonBody(req);
  const videoUrl = typeof body.videoUrl === "string" ? body.videoUrl.trim() : "";
  if (!videoUrl) {
    throw new AppError("缺少 videoUrl：请传公网可访问的 https 视频地址", {
      code: "INVALID_OPTIONS",
      status: 400,
    });
  }
  const title =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim().slice(0, 55)
      : undefined;
  const taskId = typeof body.taskId === "string" ? body.taskId.trim().slice(0, 100) : undefined;
  const callbackUrl =
    typeof body.callbackUrl === "string" && body.callbackUrl.trim() ? body.callbackUrl.trim() : undefined;
  let hashtags: string[] = [];
  if (body.hashtags !== undefined) {
    if (!Array.isArray(body.hashtags) || !body.hashtags.every((tag) => typeof tag === "string")) {
      throw new AppError("hashtags 必须是字符串数组", { code: "INVALID_OPTIONS", status: 400 });
    }
    hashtags = (body.hashtags as string[])
      .map((tag) => tag.trim().replace(/^#+/, ""))
      .filter(Boolean)
      .slice(0, 10);
  }
  if (body.shareToPublish !== undefined && typeof body.shareToPublish !== "boolean") {
    throw new AppError("shareToPublish 必须是布尔值", { code: "INVALID_OPTIONS", status: 400 });
  }
  const created = await createH5ShareRecord(ctx, {
    videoUrl,
    ...(title !== undefined ? { title } : {}),
    hashtags,
    ...(typeof body.shareToPublish === "boolean" ? { shareToPublish: body.shareToPublish } : {}),
    ...(taskId ? { taskId } : {}),
    ...(callbackUrl ? { callbackUrl } : {}),
  });
  sendJson(res, 201, {
    share: {
      id: created.share.id,
      taskId: created.share.taskId,
      shareId: created.share.shareId,
      schema: created.schema,
      expiresAt: created.expiresAt,
      state: created.share.state,
    },
  });
}

async function handleJobMiniappShare(
  res: http.ServerResponse,
  ctx: ServerContext,
  jobId: string,
): Promise<void> {
  if (ctx.config.douyin.mode !== "miniapp") {
    throw new AppError("当前不是个人号小程序投稿模式，请在设置中切换接入方式", {
      code: "DOUYIN_MODE_INVALID",
      status: 400,
    });
  }
  const record = requireOwnedJob(ctx, jobId);
  if (record.state !== "succeeded" || !record.result) {
    throw new AppError("成片尚未生成，无法发布", { code: "JOB_NOT_READY", status: 409 });
  }
  const base = ctx.config.videoGen.publicBaseUrl.trim().replace(/\/+$/, "");
  if (!base || !/^https:\/\//i.test(base)) {
    throw new AppError(
      "请先在「设置 → AI 画面生成」填写 https 公网素材地址，才能生成手机下载二维码",
      { code: "DOUYIN_PUBLIC_BASE_REQUIRED", status: 400 },
    );
  }
  const videoUrl = ctx.publicVideo.url(base, record.result.videoPath);
  if (!videoUrl) {
    throw new AppError("成片不在可公开的输出目录中，无法生成下载链接", {
      code: "DOUYIN_VIDEO_UNAVAILABLE",
      status: 400,
    });
  }
  const qrDataUrl = await QRCode.toDataURL(videoUrl, {
    margin: 1,
    width: 320,
    errorCorrectionLevel: "M",
  });
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  sendJson(res, 200, { videoUrl, expiresAt, qrDataUrl });
}

async function deliverH5Callback(
  ctx: ServerContext,
  share: DouyinH5Share,
): Promise<void> {
  if (!share.callbackUrl) return;
  const payload = {
    event: "create_video",
    shareId: share.shareId,
    taskId: share.taskId,
    state: share.state,
    itemId: share.itemId,
    videoId: share.videoId,
    openId: share.openId,
    error: share.error,
  };
  const raw = JSON.stringify(payload);
  try {
    const response = await (ctx.fetchImpl ?? fetch)(share.callbackUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-dsh-signature": signCallback(ctx.config.douyin.clientSecret ?? "", raw),
      },
      body: raw,
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      ctx.logger.warn(`H5 回调返回 HTTP ${response.status}：${share.callbackUrl}`);
    }
  } catch (error) {
    ctx.logger.warn(`H5 回调失败（${share.shareId}）：${toErrorMessage(error)}`);
  }
}

/** 抖音 Webhook 没有登录态：按 share_id 在所有用户里找到归属的投稿记录。 */
async function findH5ShareAnyUser(
  ctx: ServerContext,
  shareId: string,
): Promise<{ share: DouyinH5Share; store: H5ShareStore } | undefined> {
  for (const view of await ctx.users.list()) {
    const workspace = await ctx.workspaces.for(view);
    const store = workspace.h5Shares();
    const share = await store.find(shareId);
    if (share) return { share, store };
  }
  return undefined;
}

async function handleDouyinWebhook(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  const raw = await readRawBody(req);
  let body: Record<string, unknown>;
  try {
    const parsed = raw.length > 0 ? (JSON.parse(raw.toString("utf8")) as unknown) : {};
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("invalid");
    body = parsed as Record<string, unknown>;
  } catch {
    throw new AppError("Webhook 请求体必须是 JSON 对象", { code: "INVALID_JSON", status: 400 });
  }
  const event = typeof body.event === "string" ? body.event : "";
  const content =
    typeof body.content === "object" && body.content !== null && !Array.isArray(body.content)
      ? (body.content as Record<string, unknown>)
      : {};
  if (event === "verify_webhook") {
    const challenge = content.challenge;
    if (body.client_key && body.client_key !== ctx.config.douyin.clientKey) {
      throw new AppError("Webhook client_key 不匹配", { code: "DOUYIN_WEBHOOK_INVALID", status: 401 });
    }
    sendJson(res, 200, { challenge });
    return;
  }
  if (event !== "create_video") {
    sendJson(res, 200, { ok: true, ignored: true });
    return;
  }
  const signature = req.headers["x-douyin-signature"];
  if (!ctx.douyinH5.verifyWebhook(raw, typeof signature === "string" ? signature : undefined)) {
    throw new AppError("Webhook 签名校验失败", { code: "DOUYIN_WEBHOOK_INVALID", status: 401 });
  }
  if (body.client_key && body.client_key !== ctx.config.douyin.clientKey) {
    throw new AppError("Webhook client_key 不匹配", { code: "DOUYIN_WEBHOOK_INVALID", status: 401 });
  }
  const shareId = typeof content.share_id === "string" ? content.share_id : "";
  if (!shareId) {
    sendJson(res, 200, { ok: true, ignored: true });
    return;
  }
  const located = await findH5ShareAnyUser(ctx, shareId);
  if (!located) {
    sendJson(res, 200, { ok: true, ignored: true });
    return;
  }
  const share = located.share;
  if (share.state === "success") {
    sendJson(res, 200, { ok: true, duplicate: true });
    return;
  }
  const itemId = typeof content.item_id === "string" ? content.item_id : undefined;
  const videoId = typeof content.video_id === "string" ? content.video_id : undefined;
  const openId = typeof body.from_user_id === "string" ? body.from_user_id : undefined;
  const updated = await located.store.update(shareId, {
    state: "success",
    ...(itemId ? { itemId } : {}),
    ...(videoId ? { videoId } : {}),
    ...(openId ? { openId } : {}),
  });
  if (updated) {
    ctx.logger.info(`抖音 H5 投稿成功：share_id=${shareId}${itemId ? ` item_id=${itemId}` : ""}`);
    void deliverH5Callback(ctx, updated);
  }
  sendJson(res, 200, { ok: true });
}

async function handlePublish(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
  jobId: string,
): Promise<void> {
  if (ctx.config.douyin.mode === "miniapp") {
    throw new AppError("个人号小程序投稿模式请使用手机下载二维码，在小程序里选择成片发布", {
      code: "DOUYIN_MODE_INVALID",
      status: 400,
    });
  }
  const record = requireOwnedJob(ctx, jobId);
  if (record.state !== "succeeded" || !record.result) {
    throw new AppError("成片尚未生成，无法发布", { code: "JOB_NOT_READY", status: 409 });
  }
  const body = await readJsonBody(req);
  const text = typeof body.text === "string" && body.text.trim() ? body.text.trim() : record.topic;
  const coverTsp = optionalNumber(body, "coverTsp", "封面时间戳");
  if (coverTsp !== undefined && (coverTsp < 0 || coverTsp > record.result.durationSec * 1000)) {
    throw new AppError("封面时间戳超出成片时长", { code: "INVALID_OPTIONS", status: 400 });
  }
  let token = await ctx.tokens.read();
  if (!token) {
    throw new AppError("请先完成抖音授权", { code: "DOUYIN_NOT_AUTHORIZED", status: 401 });
  }
  token = await ctx.douyin.ensureFresh(token);
  await ctx.tokens.write(token);
  const result = await ctx.douyin.publish(
    token,
    { id: record.id, topic: record.topic, videoPath: record.result.videoPath },
    { text, coverTsp },
  );
  await ctx.publishes.add(result.record);
  sendJson(res, 201, { publish: result.record });
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
): Promise<void> {
  await ctx.ready;
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", "http://localhost");
  const pathname = decodeURIComponent(url.pathname);
  ctx.logger.debug(`${method} ${pathname}`);

  if (pathname === "/healthz" && method === "GET") {
    sendJson(res, 200, { ok: true, version: API_VERSION });
    return;
  }

  if ((pathname === "/" || pathname === "/index.html") && (method === "GET" || method === "HEAD")) {
    const index = path.join(ctx.webDir, "index.html");
    if (fs.existsSync(index)) {
      await serveIndexHtml(req, res, ctx.webDir, CONTENT_TYPES[".html"]!);
      return;
    }
  }

  if (pathname === "/api" && method === "GET") {
    sendJson(res, 200, apiIndex(ctx.config));
    return;
  }

  if (pathname === "/api/auth/session" && method === "GET") {
    await handleAuthSession(req, res, ctx);
    return;
  }

  if (pathname === "/api/auth/setup" && method === "POST") {
    await handleSetup(req, res, ctx);
    return;
  }

  if (pathname === "/api/auth/login" && method === "POST") {
    await handleLogin(req, res, ctx);
    return;
  }

  if (pathname === "/api/auth/logout" && method === "POST") {
    await handleLogout(req, res, ctx);
    return;
  }

  if (pathname === "/api/auth/signup" && method === "POST") {
    await handleSignup(req, res, ctx);
    return;
  }

  if (pathname === "/api/auth/verify-email" && method === "POST") {
    await handleVerifyEmail(req, res, ctx);
    return;
  }

  if (pathname === "/api/auth/resend-code" && method === "POST") {
    await handleResendCode(req, res, ctx);
    return;
  }

  if (pathname === "/api/auth/forgot-password" && method === "POST") {
    await handleForgotPassword(req, res, ctx);
    return;
  }

  if (pathname === "/api/auth/reset-password" && method === "POST") {
    await handleResetPassword(req, res, ctx);
    return;
  }

  // One API Lumi 等平台需要公网图片地址：角色库图片通过带签名的临时链接提供，
  // 不经过登录校验，否则平台侧无法取图。链接默认 24 小时过期，只能访问角色库图片。
  if (pathname.startsWith("/api/public/media/") && (method === "GET" || method === "HEAD")) {
    const relative = pathname.slice("/api/public/media/".length);
    const expires = Number(url.searchParams.get("expires"));
    const token = url.searchParams.get("token") ?? "";
    const file = ctx.publicMedia.resolve(relative, expires, token);
    if (!file) {
      throw new AppError("图片链接无效或已过期", { code: "PUBLIC_MEDIA_NOT_FOUND", status: 404 });
    }
    await serveFile(req, res, file, contentTypeFor(file));
    return;
  }

  // 抖音个人号小程序投稿需要手机先下载成片到相册；这里用带签名的临时链接
  // 暴露输出目录里的视频，默认 24 小时过期，只能访问已生成的成片。
  if (pathname.startsWith("/api/public/video/") && (method === "GET" || method === "HEAD")) {
    const relative = pathname.slice("/api/public/video/".length);
    const expires = Number(url.searchParams.get("expires"));
    const token = url.searchParams.get("token") ?? "";
    const file = ctx.publicVideo.resolve(relative, expires, token);
    if (!file) {
      throw new AppError("视频链接无效或已过期", { code: "PUBLIC_VIDEO_NOT_FOUND", status: 404 });
    }
    await serveFile(req, res, file, contentTypeFor(file));
    return;
  }

  if ((method === "GET" || method === "HEAD") && !pathname.startsWith("/api/")) {
    const ext = path.extname(pathname).toLowerCase();
    if (ext && CONTENT_TYPES[ext]) {
      const file = path.join(ctx.webDir, pathname.replace(/^\/+/, ""));
      if (!isInside(ctx.webDir, file)) {
        throw new AppError("文件不存在", { code: "FILE_NOT_FOUND", status: 404 });
      }
      await serveFile(req, res, file, CONTENT_TYPES[ext]!);
      return;
    }
  }

  const actor = await resolveSessionUser(ctx, req);
  if (pathname.startsWith("/api/") && !isPublicApi(pathname)) {
    if (!actor) {
      throw new AppError("请先登录", { code: "AUTH_REQUIRED", status: 401 });
    }
    const required = requiredPermission(method, pathname);
    if (required === "admin" && actor.role !== "admin") {
      throw new AppError("需要管理员权限", { code: "FORBIDDEN", status: 403 });
    }
    if (required && required !== "admin" && !hasMenuPermission(actor, required)) {
      throw new AppError(`没有访问${MENU_PERMISSIONS.includes(required) ? "该模块" : "该资源"}的权限`, {
        code: "FORBIDDEN",
        status: 403,
      });
    }
  }

  // 登录后所有存储都换成该用户自己的：设置、素材、角色、任务与发布记录。
  if (actor) ctx = await scopeContext(ctx, actor);

  // 角色/道具图必须能被外部视频平台直接读取；用随机令牌代替登录 Cookie，
  // 且只暴露单张图，不暴露角色库列表。未配置公网地址时令牌为空，路由不可用。
  const publicCast = /^\/api\/public\/cast\/([A-Za-z0-9_-]+)\/([a-zA-Z0-9]+)$/.exec(pathname);
  if (publicCast && (method === "GET" || method === "HEAD")) {
    // 令牌是每个用户独立的随机值；先按令牌找到归属，再只读取该用户的角色库。
    const workspace = await ctx.workspaces.findByPublicAssetToken(publicCast[1]!);
    if (!workspace) {
      throw new AppError("角色/道具图不存在", { code: "CAST_IMAGE_NOT_FOUND", status: 404 });
    }
    const castLibrary = workspace.cast();
    const asset = await castLibrary.find(publicCast[2]!);
    if (!asset?.imageFile) {
      throw new AppError("角色/道具图不存在", { code: "CAST_IMAGE_NOT_FOUND", status: 404 });
    }
    const file = path.join(castLibrary.dir, asset.imageFile);
    if (!isInside(castLibrary.dir, file)) {
      throw new AppError("角色/道具图不存在", { code: "CAST_IMAGE_NOT_FOUND", status: 404 });
    }
    res.setHeader("cache-control", "public, max-age=300");
    await serveFile(req, res, file, contentTypeFor(file));
    return;
  }

  if (pathname === "/api/users" && method === "GET") {
    const users = await ctx.users.list();
    // 管理员治理视图：顺带给出每个账号的任务数和已生成成片数，省得逐个账号点进去看。
    sendJson(res, 200, {
      users: users.map((user) => {
        const jobs = ctx.jobs.list(user.id);
        return {
          ...user,
          stats: {
            jobs: jobs.length,
            videos: jobs.filter((job) => job.state === "succeeded").length,
          },
        };
      }),
    });
    return;
  }

  if (pathname === "/api/users" && method === "POST") {
    await handleCreateUser(req, res, ctx);
    return;
  }

  const userMatch = /^\/api\/users\/([a-zA-Z0-9]+)$/.exec(pathname);
  if (userMatch && method === "PATCH") {
    await handleUpdateUser(req, res, ctx, userMatch[1]!, actor!);
    return;
  }
  if (userMatch && method === "DELETE") {
    await handleDeleteUser(req, res, ctx, userMatch[1]!, actor!);
    return;
  }

  if (pathname === "/api/me/password" && method === "POST") {
    assertSameOrigin(req);
    const { user } = requireContext(ctx, "修改密码");
    const body = await readJsonBody(req);
    await ctx.users.changeOwnPassword(
      user.id,
      typeof body.currentPassword === "string" ? body.currentPassword : "",
      body.password,
    );
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/settings" && method === "GET") {
    const { settings } = requireContext(ctx, "读取设置");
    sendJson(res, 200, { settings: await settings.view() });
    return;
  }

  if((pathname==="/api/settings/capabilities"||pathname==="/api/settings/charge") && method==="POST"){
    assertSameOrigin(req);
    requireContext(ctx,"检查 ONE 模型");
    const {script,videoGen,imageGen,tts}=ctx.config;
    const key=script.apiKey;
    if(!key||script.baseUrl.replace(/\/+$/,"")!==oneBase||videoGen.channel!=="airongce-seedance"||videoGen.apiKey!==key)
      throw new AppError("请先连接个人统一 ONE 密钥",{status:400});
    if(pathname==="/api/settings/charge"){
      sendJson(res,200,await lookupOneCharge(key,(await readJsonBody(req)).id,ctx.fetchImpl));
      return;
    }
    const {ids}=await readModels(key,ctx.fetchImpl);
    const check=(model:string,shared=true)=>shared?(ids.has(model)?"可见":"未列出"):"未检测";
    sendJson(res,200,{available:[...ids].filter(id=>id.length<=120),models:{
      脚本:check(script.model),视频:check(videoGen.model),识图:check("qwen3-vl-plus"),
      生图:check(imageGen.model,imageGen.apiKey===key&&imageGen.provider==="airongce"),
      配音:check(tts.model,tts.apiKey===key&&tts.provider==="airongce")
    }});
    return;
  }

  if(pathname==="/api/settings/one" && method==="POST"){
    assertSameOrigin(req);
    const {settings,user}=requireContext(ctx,"连接 ONE");
    const {patch,missing}=await connectOne((await readJsonBody(req)).apiKey,ctx.fetchImpl);
    const view=await settings.update(patch);
    ctx.workspaces.invalidate(user.id);
    sendJson(res,200,{settings:view,missing});
    return;
  }

  if (pathname === "/api/settings" && method === "PUT") {
    const { settings, user } = requireContext(ctx, "修改设置");
    const body = await readJsonBody(req);
    const view = await settings.update(body);
    // 令牌或公网地址可能变化，丢掉缓存让下一个请求重建用户上下文。
    ctx.workspaces.invalidate(user.id);
    sendJson(res, 200, { settings: view });
    return;
  }

  if (pathname === "/api/settings/platform" && method === "GET") {
    sendJson(res, 200, { settings: await ctx.platformSettings.view() });
    return;
  }

  if (pathname === "/api/settings/platform" && method === "PUT") {
    const body = await readJsonBody(req);
    const view = await ctx.platformSettings.update(body);
    // 平台地址/邮件变化会影响所有人的默认配置，清空工作区缓存。
    ctx.workspaces.invalidate();
    sendJson(res, 200, { settings: view });
    return;
  }

  if (pathname === "/api/settings/mail/test" && method === "POST") {
    const body = await readJsonBody(req);
    const to = normalizeEmail(body.to);
    const result = await ctx.mailer.sendTest(to);
    sendJson(res, 200, { ok: true, messageId: result.messageId, accepted: result.accepted });
    return;
  }

  if (pathname === "/api/settings/script/models" && method === "POST") {
    await handleScriptModels(req, res, ctx);
    return;
  }

  if (pathname === "/api/settings/imagegen/models" && method === "POST") {
    await handleImageGenModels(req, res, ctx);
    return;
  }

  if (pathname === "/api/settings/test" && method === "POST") {
    await handleSettingsTest(req, res, ctx);
    return;
  }

  const settingsTestVideo = /^\/api\/settings\/test\/video\/([a-zA-Z0-9_-]+\.mp4)$/.exec(pathname);
  if (settingsTestVideo && method === "GET") {
    const dir = path.join(ctx.config.cacheDir, "settings-test");
    const file = path.join(dir, settingsTestVideo[1]!);
    if (!isInside(dir, file) || !fs.existsSync(file)) {
      throw new AppError("测试视频不存在或已过期", { code: "TEST_VIDEO_NOT_FOUND", status: 404 });
    }
    await serveFile(req, res, file, "video/mp4");
    return;
  }


  if (pathname === "/api/cast" && method === "GET") {
    const assets = await ctx.cast.list();
    sendJson(res, 200, { cast: assets.map(castView) });
    return;
  }

  if (pathname === "/api/cast" && method === "POST") {
    await handleCastUpload(req, res, ctx);
    return;
  }

  if (pathname === "/api/tts/voices" && method === "GET") {
    const url = new URL(req.url ?? "/", "http://localhost");
    const config = structuredClone(ctx.config);
    const provider = url.searchParams.get("provider");
    const model = url.searchParams.get("model");
    if (provider && TTS_PROVIDER_NAMES.includes(provider as TtsProviderName)) {
      config.tts.provider = provider as TtsProviderName;
    }
    if (model !== null) config.tts.model = model;
    sendJson(res, 200, { catalog: await voiceCatalog(config.tts, ctx.logger) });
    return;
  }

  if (pathname === "/api/cast/voice-preview" && method === "POST") {
    await handleCastVoicePreview(req, res, ctx);
    return;
  }

  const castImageGenerate = /^\/api\/cast\/([a-zA-Z0-9]+)\/image\/generate$/.exec(pathname);
  if (castImageGenerate && method === "POST") {
    const asset = await ctx.cast.find(castImageGenerate[1]!);
    if (!asset) throw new AppError("角色/道具不存在", { code: "CAST_NOT_FOUND", status: 404 });
    const generated = await generateCastImage(ctx.config, asset, ctx.logger, {
      fetchImpl: ctx.fetchImpl,
    });
    try {
      const updated = await ctx.cast.setImage(asset.id, generated.tempFile);
      sendJson(res, 200, { cast: castView(updated) });
    } finally {
      await fsp.rm(generated.tempFile, { force: true }).catch(() => undefined);
    }
    return;
  }

  const castImage = /^\/api\/cast\/([a-zA-Z0-9]+)\/image$/.exec(pathname);
  if (castImage) {
    const asset = await ctx.cast.find(castImage[1]!);
    if (!asset) throw new AppError("角色/道具不存在", { code: "CAST_NOT_FOUND", status: 404 });
    if (method === "POST") {
      await handleCastUpload(req, res, ctx, asset.id);
      return;
    }
    if (method === "DELETE") {
      const updated = await ctx.cast.clearImage(asset.id);
      sendJson(res, 200, { cast: castView(updated) });
      return;
    }
    if (method === "GET") {
      if (!asset.imageFile) throw new AppError("该角色/道具还没有参考图", { code: "CAST_IMAGE_MISSING", status: 404 });
      const file = path.join(ctx.cast.dir, asset.imageFile);
      if (!isInside(ctx.cast.dir, file)) {
        throw new AppError("角色/道具不存在", { code: "CAST_NOT_FOUND", status: 404 });
      }
      await serveFile(req, res, file, contentTypeFor(file));
      return;
    }
  }

  const castItem = /^\/api\/cast\/([a-zA-Z0-9]+)$/.exec(pathname);
  if (castItem) {
    if (method === "PATCH") {
      await handleCastUpdate(req, res, ctx, castItem[1]!);
      return;
    }
    if (method === "DELETE") {
      const removed = await ctx.cast.remove(castItem[1]!);
      if (!removed) throw new AppError("角色/道具不存在", { code: "CAST_NOT_FOUND", status: 404 });
      sendJson(res, 200, { ok: true });
      return;
    }
  }


  if(pathname==="/api/commerce"&&(method==="GET"||method==="PUT")){
    requireContext(ctx,"商品库");
    if(method==="GET")sendJson(res,200,await commerce(ctx.config.outputDir));
    else{
      const images=new Set((await ctx.library.list()).filter(m=>m.type==="image").map(m=>m.id));
      sendJson(res,200,await commerce(ctx.config.outputDir,await readJsonBody(req),images));
    }
    return;
  }
  if (pathname === "/api/materials" && method === "GET") {
    const materials = await ctx.library.list();
    sendJson(res, 200, {
      materials: materials.map((material) => ({
        ...material,
        url: `/api/materials/${material.id}/file`,
      })),
    });
    return;
  }

  if (pathname === "/api/materials" && method === "POST") {
    await handleUpload(req, res, ctx.config, ctx.library);
    return;
  }

  const materialFile = /^\/api\/materials\/([a-zA-Z0-9]+)\/file$/.exec(pathname);
  if (materialFile && method === "GET") {
    const materials = await ctx.library.list();
    const material = materials.find((item) => item.id === materialFile[1]);
    if (!material) throw new AppError("素材不存在", { code: "MATERIAL_NOT_FOUND", status: 404 });
    const file = path.join(ctx.library.dir, material.file);
    if (!isInside(ctx.library.dir, file)) {
      throw new AppError("素材不存在", { code: "MATERIAL_NOT_FOUND", status: 404 });
    }
    await serveFile(req, res, file, contentTypeFor(file));
    return;
  }

  const materialDelete = /^\/api\/materials\/([a-zA-Z0-9]+)$/.exec(pathname);
  if (materialDelete && method === "DELETE") {
    const removed = await ctx.library.remove(materialDelete[1]!);
    if (!removed) throw new AppError("素材不存在", { code: "MATERIAL_NOT_FOUND", status: 404 });
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/bgm" && method === "POST") {
    await handleBgmUpload(req, res, ctx);
    return;
  }

  const bgmFileMatch = /^\/api\/bgm\/([^/]+)$/.exec(pathname);
  if (bgmFileMatch && method === "GET") {
    requireContext(ctx, "试听背景音乐");
    const id = decodeURIComponent(bgmFileMatch[1]!);
    if (!isBgmId(id)) {
      throw new AppError("背景音乐不存在", { code: "BGM_NOT_FOUND", status: 404 });
    }
    const file = bgmFilePath(ctx.config.libraryDir, id);
    if (!isInside(ctx.config.libraryDir, file)) {
      throw new AppError("背景音乐不存在", { code: "BGM_NOT_FOUND", status: 404 });
    }
    await serveFile(req, res, file, bgmContentType(id));
    return;
  }

  if (pathname === "/api/scripts/generate" && method === "POST") {
    await handleGenerateScript(req, res, ctx);
    return;
  }

  if (pathname === "/api/scripts/refine" && method === "POST") {
    await handleRefineScript(req, res, ctx);
    return;
  }

  if(pathname==="/api/operations"&&(method==="GET"||method==="POST")){
    const {user}=requireContext(ctx,"运营管理");
    const users=await ctx.users.list();
    if(method==="POST")ctx.operations.update(await readJsonBody(req),user.id,users);
    sendJson(res,200,ctx.operations.report(users,ctx.jobs,ctx.projects));return;
  }
  if(pathname==="/api/storyboards"&&method==="POST"){
    const {user}=requireContext(ctx,"分镜图");
    if(!hasMenuPermission(user,"materials"))throw new AppError("需要素材权限",{status:403});
    const body=await readJsonBody(req);
    const prompt=optionalString(body.prompt)?.trim();
    if(!prompt||prompt.length>5000||ctx.config.imageGen.provider!=="airongce"||!isImageGenEnabled(ctx.config.imageGen))
      throw new AppError("请填写分镜描述并配置 ONE 图片模型",{status:400});
    const target=path.join(ctx.config.cacheDir,"boards",continuityId()+".png");
    await fsp.mkdir(path.dirname(target),{recursive:true});
    const provider=new AirongceImageProvider(ctx.config.imageGen,ctx.logger,{fetchImpl:ctx.fetchImpl});
    const image=await provider.generate(prompt,target);
    try{
      const material=await ctx.library.add(image.file,{title:optionalString(body.title)?.slice(0,100)||"分镜图",tags:["分镜图"]});
      sendJson(res,201,{id:material.id});
    }finally{await fsp.rm(image.file,{force:true})}
    return;
  }
  const asr=/^\/api\/videos\/([a-zA-Z0-9-]+)\/transcribe$/.exec(pathname);
  if(asr&&method==="POST"){
    const job=requireOwnedJob(ctx,asr[1]!);
    if(!hasMenuPermission(requireContext(ctx,"转写").user,"create"))throw new AppError("需要创作权限",{status:403});
    sendJson(res,200,await transcribe(job,ctx.config,await readJsonBody(req),ctx.fetchImpl));return;
  }
  const post=/^\/api\/videos\/([a-zA-Z0-9-]+)\/post\/(\d+)(?:\/(clip|clean|voice|portrait|take)(?:\/([a-zA-Z0-9_-]+))?)?$/.exec(pathname);
  if(post){
    const record=requireOwnedJob(ctx,post[1]),r=record.result,index=Number(post[2]);
    if(!r||record.state!=="succeeded")throw new AppError("成片尚未完成",{status:409});
    const s=r.segments[index-1];
    if(method==="GET"&&s&&post[3]){
      const type=post[3],key=post[4];
      const file=type==="clip"?s.renderedFile:type==="clean"?s.cleanFile:type==="voice"?s.voiceFile:
        type==="portrait"&&key&&Object.hasOwn(r.portraits||{},key)?r.portraits?.[key]:
        type==="take"?r.takes?.find(t=>t.segment.index===index&&t.id===key)?.segment.renderedFile:undefined;
      const target=await shotPath(r,file);
      await serveFile(req,res,target,type==="voice"?"audio/mp4":contentTypeFor(target));return;
    }
    if(method==="POST"&&!post[3]){
      assertSameOrigin(req);
      if(!hasMenuPermission(requireContext(ctx,"后期制作").user,"create"))throw new AppError("需要创作权限",{status:403});
      const body=await readJsonBody(req);
      if(index===0&&body.action==="plan"){
        sendJson(res,200,await postPlan(r,body.request,ctx.config,ctx.fetchImpl));return;
      }
      const action=postAction.safeParse(body);
      if(!s||!action.success)throw new AppError("请核对镜号、台词和时间范围",{status:400});
      const updated=await ctx.jobs.postShot(record,index,action.data,ctx.config,body.expectedEdit,ctx.fetchImpl);
      sendJson(res,200,ctx.jobs.serialize(updated,true));return;
    }
    throw new AppError("找不到分镜素材",{status:404});
  }
  const audit=/^\/api\/videos\/([a-zA-Z0-9-]+)\/consistency$/.exec(pathname);
  if(audit&&method==="POST"){
    const job=requireOwnedJob(ctx,audit[1]!);
    const body=await readJsonBody(req);
    if(body.action==="ai"&&!hasMenuPermission(requireContext(ctx,"画面一致性").user,"create"))
      throw new AppError("需要创作权限",{status:403});
    sendJson(res,200,await consistency(job,ctx.config,body,ctx.fetchImpl));return;
  }
  const qc=/^\/api\/videos\/([a-zA-Z0-9-]+)\/quality$/.exec(pathname);
  if(qc){
    const job=requireOwnedJob(ctx,qc[1]!);
    if(method==="GET"&&job.result){
      sendJson(res,200,await readQuality(job));return;
    }
    if(method==="POST"){
      const body=await readJsonBody(req);
      if(body.ai&&!hasMenuPermission(requireContext(ctx,"质检").user,"create"))throw new AppError("需要创作权限",{status:403});
      sendJson(res,200,await inspect(job,ctx.config,body,ctx.fetchImpl));return;
    }
  }
  if(pathname==="/api/projects"){
    const {user}=requireContext(ctx,"项目中心");
    if(method==="GET"){sendJson(res,200,ctx.projects.list(user.id));return}
    if(method==="POST"){
      if(!hasMenuPermission(user,"jobs"))throw new AppError("需要任务权限",{status:403});
      const body=await readJsonBody(req);
      if(body.action==="assets"){
        if(!hasMenuPermission(user,"materials")||!hasMenuPermission(user,"cast"))throw new AppError("需要角色和素材权限",{status:403});
        const ids=optionalCastIds(body)??[];
        selectCastAssets(await ctx.cast.list(),ids);
        const library=new Set((await ctx.library.list()).map(m=>m.id));
        if(!Array.isArray(body.materialIds)||body.materialIds.length>500||body.materialIds.some(id=>!library.has(id)))throw new AppError("素材选择无效",{status:400});
        sendJson(res,200,ctx.projects.assets(user.id,String(body.id),ids,body.materialIds));return;
      }
      if(body.action){
        sendJson(res,200,ctx.projects.control(user.id,String(body.id),body.action));return;
      }
      const options=parseJobOptions(body);
      if(body.materialIds!==undefined){
        if(!hasMenuPermission(user,"materials"))throw new AppError("需要素材权限",{status:403});
        const library=new Set((await ctx.library.list()).map(m=>m.id));
        if(!Array.isArray(body.materialIds)||body.materialIds.length>500||body.materialIds.some(id=>!library.has(id)))throw new AppError("项目素材无效",{status:400});
        options.materialIds=body.materialIds;
      }
      sendJson(res,202,ctx.projects.create(user.id,ctx.config,body,options,publicBaseUrlFromRequest(req)));return;
    }
  }
  const historyRoute=/^\/api\/drafts\/([a-f0-9-]+)\/(history|\d+)$/.exec(pathname);
  if(historyRoute&&method==="GET"){
    requireContext(ctx,"草稿历史");
    sendJson(res,200,await drafts(ctx.config.outputDir,method,historyRoute[1],undefined,historyRoute[2]));
    return;
  }
  const production=/^\/api\/videos\/([a-zA-Z0-9-]+)\/(pause|continue)$/.exec(pathname);
  if(production&&method==="POST"){
    const job=requireOwnedJob(ctx,production[1]!);
    if(production[2]==="pause")ctx.jobs.pauseProduction(job);
    else await ctx.jobs.continueProduction(job,await readJsonBody(req));
    sendJson(res,200,ctx.jobs.serialize(job,true));return;
  }
  const footage=/^\/api\/videos\/([a-zA-Z0-9-]+)\/footage(?:\/([1-9]\d{0,2}))?$/.exec(pathname);
  if(footage&&method==="GET"){
    const job=requireOwnedJob(ctx,footage[1]!);
    if(!job.userId)throw new AppError("旧任务缺少归属记录",{status:404});
    const dir=path.join(job.config.outputDir,job.id,"generated");
    const names=await fsp.readdir(dir).catch(()=>[] as string[]);
    for(const n of Object.keys(job.control?.changes??{})){
      const name="shot-"+n+".json";
      if(!names.includes(name))names.push(name);
    }
    const clips=[];
    const safeRoot=await fsp.realpath(job.config.outputDir);
    const safeDir=await fsp.realpath(dir).catch(()=>null);
    for(const name of names.filter(n=>/^shot-[1-9]\d{0,2}\.json$/.test(n))){
      const index=Number(name.slice(5,-5));
      if(footage[2]&&index!==Number(footage[2]))continue;
      const folder=checkpointDir(dir,job.control,index);
      const record=await fsp.readFile(path.join(folder,name),"utf8").then(JSON.parse).catch(()=>null);
      if(!record&&folder!==dir)continue;
      const file=record?.clip?.file;
      const real=typeof file==="string"&&file.endsWith(".mp4")?await fsp.realpath(file).catch(()=>null):null;
      const ready=!!real&&!!safeDir&&isInside(safeDir,real)&&isInside(safeRoot,real);
      if(footage[2]&&ready){await serveFile(req,res,real!,"video/mp4");return}
      const bill=job.config.videoGen.channel==="airongce-seedance"?record?.clip?.billingId:undefined;
      clips.push({index,ready,...(bill?{billingId:bill}:{})});
    }
    if(footage[2])throw new AppError("该镜尚不可用",{status:404});
    sendJson(res,200,{clips:clips.sort((a,b)=>a.index-b.index)});return;
  }
  const bundle=/^\/api\/videos\/([a-zA-Z0-9-]+)\/package$/.exec(pathname);
  if(bundle&&method==="GET"){
    const job=requireOwnedJob(ctx,bundle[1]!);
    if(!job.userId)throw new AppError("旧任务缺少归属记录",{status:404});
    const result=job.result;
    if(!result||job.state!=="succeeded"||job.edit?.status==="running")throw new AppError("请等待制作完成",{status:409});
    const dir=path.join(job.config.outputDir,job.id);
    const files=[result.videoPath,result.scriptPath,result.srtPath,result.posterPath].filter((f):f is string=>!!f&&isInside(dir,f)&&fs.existsSync(f));
    if(!files.includes(result.videoPath))throw new AppError("成片不存在",{status:404});
    for(const size of ["portrait","landscape","square"]){
      for(const smart of [false,true]){
        const existing=await delivery(result.videoPath,size,false,smart).catch(()=>null);
        if(existing&&isInside(dir,existing))files.push(existing);
      }
    }
    const temp=await fsp.mkdtemp(path.join(dir,"pack-"));
    try{
      await fsp.writeFile(path.join(temp,"copy.txt"),[job.topic,...result.segments.map(s=>s.narration)].join("\n"));
      const zip=path.join(temp,"delivery.zip");
      await promisify(execFile)("zip",["-0","-q","-j",zip,...files,path.join(temp,"copy.txt")],{timeout:120000});
      res.setHeader("Content-Disposition",'attachment; filename="delivery-'+job.id+'.zip"');
      await serveFile(req,res,zip,"application/zip");
    }finally{await fsp.rm(temp,{recursive:true,force:true})}
    return;
  }
  const draftRoute=/^\/api\/drafts(?:\/([a-f0-9-]+))?$/.exec(pathname);
  if(draftRoute){
    requireContext(ctx,"管理草稿");
    sendJson(res,200,await drafts(ctx.config.outputDir,method,draftRoute[1],method==="PUT"?await readJsonBody(req):undefined));
    return;
  }
  if(pathname==="/api/continuity" && method==="POST"){
    requireContext(ctx,"剧集连续性");
    const body=await readJsonBody(req);
    if(body.action==="seams"){
      if(!hasMenuPermission(requireContext(ctx,"连戏分析").user,"create"))throw new AppError("需要创作权限",{status:403});
      sendJson(res,200,{links:await reviewSeams(ctx.config,body.shots,ctx.fetchImpl)});return;
    }
    if(body.action==="sound"||body.action==="revision"){
      sendJson(res,200,await advise(ctx.config,body,ctx.fetchImpl));return;
    }
    if(body.action==="translateCaptions"){
      sendJson(res,200,await translateCaptions(ctx.config,body,ctx.fetchImpl));return;
    }
    if(body.action==="produce"){
      const {user}=requireContext(ctx,"自动制片");
      const assets=body.assets===true&&hasMenuPermission(user,"cast")?await ctx.cast.list():[];
      sendJson(res,200,await produce(ctx.config,body,assets,ctx.fetchImpl));return;
    }
    if(body.action==="director"||body.action==="campaign"){
      sendJson(res,200,{plans:await direct(ctx.config,body,ctx.fetchImpl)});return;
    }
    if(body.action==="structure"){
      sendJson(res,200,{sections:await referenceStructure(ctx.config,body,ctx.fetchImpl)});return;
    }
    if(body.action==="reference"){
      sendJson(res,200,{segments:await referenceShots(ctx.config,body,ctx.fetchImpl)});return;
    }
    if(body.action==="check"){
      const url=ctx.config.videoGen.publicBaseUrl?.trim()||publicBaseUrlFromRequest(req);
      if(!isAiVideoEnabled(ctx.config.videoGen)||ctx.config.videoGen.channel!=="airongce-seedance"||!url?.startsWith("https://")||!isPublicHost(new URL(url).host))
        throw new AppError("请配置 ONE 视频密钥和公网 HTTPS 素材地址",{status:400});
      if(body.lookId)await frozen(ctx.config.castDir,body.lookId);
      sendJson(res,200,{ok:true});return;
    }
    if(body.action==="outline"){
      sendJson(res,200,{items:await outline(ctx.config,body.idea,body.count,ctx.fetchImpl)});return;
    }
    if(body.action==="freeze"){
      const ids=optionalCastIds(body);
      if(!ids?.length)throw new AppError("请先选择角色",{status:400});
      const lookId=await freezeCast(ctx.config.castDir,selectCastAssets(await ctx.cast.list(),ids),body.notes);
      sendJson(res,200,{lookId});return;
    }
    if(body.action!=="analyze")throw new AppError("未知操作",{status:400});
    const source=requireOwnedJob(ctx,String(body.jobId));
    if(source.state!=="succeeded"||!source.result)throw new AppError("请选择已完成的成片",{status:400});
    sendJson(res,200,{summary:await analyze(ctx.config,source.result.videoPath,body.model)});return;
  }
  if(pathname==="/api/episodes" && (method==="GET"||method==="POST")){
    requireContext(ctx,"管理剧集");
    sendJson(res,200,await episodes(ctx.config.outputDir,method==="POST"?await readJsonBody(req):undefined));
    return;
  }
  const deliver=/^\/api\/videos\/([a-zA-Z0-9-]+)\/delivery\/(portrait|landscape|square)(-smart)?$/.exec(pathname);
  if(deliver&&(method==="POST"||method==="GET")){
    const job=requireOwnedJob(ctx,deliver[1]!);
    if(!job.result||job.state!=="succeeded"||job.edit?.status==="running")throw new AppError("请等待成片生成",{status:409});
    const file=await delivery(job.result.videoPath,deliver[2]!,method==="POST",!!deliver[3]);
    if(method==="POST")sendJson(res,200,{url:pathname});
    else await serveFile(req,res,file,"video/mp4");
    return;
  }
  const cuts=/^\/api\/videos\/([a-zA-Z0-9-]+)\/versions(?:\/(\d+-(?:cut|original)-[a-f0-9-]+\.mp4))?$/.exec(pathname);
  if(cuts){
    const job=requireOwnedJob(ctx,cuts[1]!);
    if(!job.result||job.state!=="succeeded")throw new AppError("请等待成片生成",{status:409});
    const dir=versionDir(job.result.videoPath);
    if(method==="GET" && cuts[2]){
      await serveFile(req,res,path.join(dir,cuts[2]),"video/mp4");return;
    }
    if(method==="GET"){
      await fsp.mkdir(dir,{recursive:true});
      const files=(await fsp.readdir(dir)).filter(name=>/^\d+-(cut|original)-[a-f0-9-]+\.mp4$/.test(name)).sort().reverse();
      const list=await Promise.all(files.map(async name=>({name,edit:await fsp.readFile(path.join(dir,name+".json"),"utf8").then(JSON.parse).catch(()=>null)})));
      sendJson(res,200,list);return;
    }
    if(method==="POST"&&!cuts[2]){
      sendJson(res,201,await exportCut(job,await readJsonBody(req),ctx.logger));return;
    }
  }
  if (pathname === "/api/videos" && method === "GET") {
    const { user } = requireContext(ctx, "查看任务");
    sendJson(res, 200, { jobs: ctx.jobs.list(user.id).map((job) => ctx.jobs.serialize(job)) });
    return;
  }

  const checkOnly=pathname==="/api/videos/check-trials";
  if ((pathname === "/api/videos"||checkOnly) && method === "POST") {
    const body = await readJsonBody(req);
    if(checkOnly&&(!body.reuse||!Object.keys(body.reuse).length||body.requestId!==undefined||body.trialIndex!==undefined))
      throw new AppError("请先选择要核对的试片",{status:400});
    const topic = requireTopic(body.topic);
    const options = parseJobOptions(body);
    if(body.requestId!==undefined){
      if(typeof body.requestId!=="string"||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(body.requestId))
        throw new AppError("无效的任务提交编号",{status:400});
      const {user}=requireContext(ctx,"核对提交记录");
      options.submission={id:body.requestId,digest:sha256(JSON.stringify(body))};
      const prior=ctx.jobs.priorSubmission(user.id,options.submission);
      if(prior){sendJson(res,202,ctx.jobs.serialize(prior));return}
    }
    // 先验证这次任务实际会用的配置与角色参考图，再入队，避免扣费后才报错。
    const jobConfig = buildJobConfig(ctx.config, options);
    if(body.trialIndex!==undefined||body.reuse!==undefined){
      const {user}=requireContext(ctx,"试拍");
      if(!hasMenuPermission(user,"jobs"))throw new AppError("需要任务权限",{status:403});
      const shots=options.script?.segments;
      if(!shots||!isAiVideoEnabled(jobConfig.videoGen)||body.previousJobId||body.lookId)
        throw new AppError("试片需要已确认的 AI 分镜，暂不支持跨集锁定和接续",{status:400});
      if(body.trialIndex!==undefined){
        const index=body.trialIndex;
        if(typeof index!=="number"||!Number.isInteger(index)||!shots[index]||body.reuse)
          throw new AppError("请指定一个有效镜头",{status:400});
        const shot=shots[index];
        const seconds=Math.min(10,Math.max(4,Math.ceil(shot.seam?.beat||shot.durationHintSec||5)));
        options.trial={index,total:shots.length,seconds,previousShot:shots[index-1]?.shot};
        options.script!.segments=[shot];
      }else{
        if(!body.reuse||typeof body.reuse!=="object"||Array.isArray(body.reuse))throw new AppError("试片选择无效",{status:400});
        options.reuse={};
        for(const [k,id] of Object.entries(body.reuse)){
          if(!/^(0|[1-9]\d{0,2})$/.test(k)||!shots[Number(k)]||typeof id!=="string")throw new AppError("试片镜号无效",{status:400});
          const source=requireOwnedJob(ctx,id);
          if(source.userId!==user.id||source.state!=="succeeded"||source.options.trial?.index!==Number(k))
            throw new AppError("试片尚未完成或镜号不符",{status:409});
          options.reuse[k]=source.id;
        }
      }
    }
    if(options.script?.segments.some(s=>s.presenter) &&
      (jobConfig.tts.enabled ? jobConfig.tts.provider==="silent" : !isAiVideoEnabled(jobConfig.videoGen)))
      throw new AppError("口播需要有声配音或 AI 视频同期声",{status:400});
    let selectedCast = selectCastAssets(await ctx.cast.list(), options.castIds);
    let mediaBase=publicBaseUrlFromRequest(req);
    if(options.script?.segments.some(s=>s.boardCastId)&&!hasMenuPermission(requireContext(ctx,"角色图").user,"cast"))
      throw new AppError("需要角色库权限",{status:403});
    if(options.script?.segments.some(s=>s.boardId||s.boardCastId)){
      if(options.script.segments.some(s=>s.boardId)&&!hasMenuPermission(requireContext(ctx,"分镜图").user,"materials"))throw new AppError("需要素材权限",{status:403});
      if(isAiVideoEnabled(jobConfig.videoGen)&&!supportsLocalBoard(jobConfig.videoGen)){
        mediaBase=jobConfig.videoGen.publicBaseUrl?.trim()||mediaBase;
        if(!mediaBase?.startsWith("https://")||!isPublicHost(new URL(mediaBase).host))throw new AppError("使用分镜首帧需配置公网 HTTPS 素材地址",{status:400});
      }
    }
    if(options.reuse){
      const failures:{index:number;reason:string}[]=[];
      const shots=options.script!.segments;
      const images=shots.some(s=>s.boardId)?await ctx.library.list():[];
      for(const [k,id] of Object.entries(options.reuse)){
        const index=Number(k),shot=shots[index]!;
        let board:string|undefined;
        if(shot.boardCastId||shot.boardId){
          const file=shot.boardCastId?selectedCast.find(c=>c.id===shot.boardCastId)?.imageFile:
            images.find(m=>m.id===shot.boardId&&m.type==="image")?.file;
          if(!file){failures.push({index,reason:"首帧或角色参考图已移除"});continue}
          board=path.join(shot.boardCastId?jobConfig.castDir:jobConfig.libraryDir,file);
        }
        try{
          const key=await trialKey(jobConfig,topic.trim(),options.visualStyle,shot,index,selectedCast,board);
          await checkTrial(jobConfig.outputDir,id,key,index);
        }catch{
          failures.push({index,reason:"试片文件不可用，或分镜、参考图、角色、模型及声音设置有变化"});
        }
      }
      if(checkOnly){sendJson(res,200,{failures});return}
      if(failures.length)throw new AppError("镜 "+failures.map(f=>f.index+1).join("、")+" 无法复用，请先核对试片",{status:409});
    }
    if(checkOnly)throw new AppError("请选择试片",{status:400});
    if(body.lookId || body.previousJobId){
      if(!isAiVideoEnabled(jobConfig.videoGen)||jobConfig.videoGen.channel!=="airongce-seedance")
        throw new AppError("连续性模式需开启 ONE AI 视频并配置密钥",{status:400});
      mediaBase=jobConfig.videoGen.publicBaseUrl?.trim()||mediaBase;
      if(!mediaBase||!mediaBase.startsWith("https://")||!isPublicHost(new URL(mediaBase).host))throw new AppError("ONE 需要公网 HTTPS 图片，请先配置可访问本服务的公网素材地址",{status:400});
      if(body.lookId){
        const pack=await frozen(ctx.config.castDir,body.lookId);
        options.lookId=String(body.lookId);
        selectedCast=[...pack.assets,...selectedCast.filter(c=>c.kind==="prop")];
      }
      if(body.previousJobId){
        const source=requireOwnedJob(ctx,String(body.previousJobId));
        if(source.state!=="succeeded"||!source.result)throw new AppError("上一集尚未完成",{status:400});
        options.tailId=continuityId();
        await sample(source.result.videoPath,assetPath(ctx.config.castDir,options.tailId,"tail.jpg"),null);
      }
    }
    await preflightVideoJob({
      config: jobConfig,
      topic,
      story: options.story,
      options: {
        ...options,
        videoGenEnabled: options.videoGenEnabled === false ? false : isAiVideoEnabled(jobConfig.videoGen),
      },
      castAssets: selectedCast,
      logger: ctx.logger,
    });
    const { user } = requireContext(ctx, "创建任务");
    const record = ctx.jobs.create(user.id, ctx.config, topic, options, mediaBase);
    res.writeHead(202, {
      ...securityHeaders(),
      "content-type": "application/json; charset=utf-8",
      location: `/api/videos/${record.id}`,
      "cache-control": "no-store",
    });
    res.end(`${JSON.stringify(ctx.jobs.serialize(record), null, 2)}\n`);
    return;
  }

  const jobMiniappShare = /^\/api\/videos\/([a-zA-Z0-9-]+)\/douyin\/miniapp$/.exec(pathname);
  if (jobMiniappShare && method === "POST") {
    await handleJobMiniappShare(res, ctx, jobMiniappShare[1]!);
    return;
  }

  const jobPublish = /^\/api\/videos\/([a-zA-Z0-9-]+)\/publish$/.exec(pathname);
  if (jobPublish && method === "POST") {
    await handlePublish(req, res, ctx, jobPublish[1]!);
    return;
  }
  if (jobPublish && method === "GET") {
    const publishes = await ctx.publishes.list();
    sendJson(res, 200, { publishes: publishes.filter((item) => item.jobId === jobPublish[1]) });
    return;
  }

  const jobBgm = /^\/api\/videos\/([a-zA-Z0-9-]+)\/bgm$/.exec(pathname);
  if (jobBgm && method === "POST") {
    const record = requireOwnedJob(ctx, jobBgm[1]!);
    const body = await readJsonBody(req);
    const bgmId = optionalString(body.bgmId) ?? "";
    const volume = body.volume === undefined ? 0.2 : Number(body.volume);
    const name = optionalString(body.name) ?? "背景音乐";
    const updated = await ctx.jobs.applyBackgroundMusic(record.id, bgmId, volume, name);
    sendJson(res, 200, ctx.jobs.serialize(updated, true));
    return;
  }
  if (jobBgm && method === "DELETE") {
    const record = requireOwnedJob(ctx, jobBgm[1]!);
    const updated = await ctx.jobs.removeBackgroundMusic(record.id);
    sendJson(res, 200, ctx.jobs.serialize(updated, true));
    return;
  }

  const resumeMatch = /^\/api\/videos\/([a-zA-Z0-9-]+)\/resume$/.exec(pathname);
  if(resumeMatch && method==="POST"){
    const job=requireOwnedJob(ctx,resumeMatch[1]!);
    const updated=await ctx.jobs.resumeJob(job.id);
    sendJson(res,202,ctx.jobs.serialize(updated,true));
    return;
  }

  const jobEdit = /^\/api\/videos\/([a-zA-Z0-9-]+)\/edit$/.exec(pathname);
  if (jobEdit && method === "POST") {
    const record = requireOwnedJob(ctx, jobEdit[1]!);
    const body = await readJsonBody(req);
    const segmentIndex = Number(body.segmentIndex);
    if (!Number.isInteger(segmentIndex) || segmentIndex < 1) {
      throw new AppError("请选择要修改的分镜", { code: "JOB_SEGMENT_NOT_FOUND", status: 400 });
    }
    const prompt = optionalString(body.prompt) ?? "";
    const shotPrompt = optionalString(body.shotPrompt);
    const shot = optionalString(body.shot);
    if(!hasMenuPermission(requireContext(ctx,"修改镜头").user,"create"))throw new AppError("需要创作权限",{status:403});
    if(body.expectedEdit!==undefined && body.expectedEdit!==(record.edit?.startedAt??"")){
      throw new AppError("该成片已有新的返修记录，请刷新后再修改",{code:"EDIT_CHANGED",status:409});
    }
    if(record.edit?.status!=="running"){
      record.config.videoGen=structuredClone(ctx.config.videoGen);
      record.config.castDir=ctx.config.castDir;
      record.publicBaseUrl=publicBaseUrlFromRequest(req) || record.publicBaseUrl;
      record.config.video.width=record.result?.video.width??record.config.video.width;
      record.config.video.height=record.result?.video.height??record.config.video.height;
    }
    const updated = ctx.jobs.startVideoEdit(record.id, segmentIndex, prompt, shotPrompt, shot,body.candidate===true,body.replayShot===true);
    res.writeHead(202, {
      ...securityHeaders(),
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(`${JSON.stringify(ctx.jobs.serialize(updated, true), null, 2)}\n`);
    return;
  }

  const jobMatch = /^\/api\/videos\/([a-zA-Z0-9-]+)(?:\/(video|poster|subtitles|script|result))?$/.exec(pathname);
  if (jobMatch) {
    const [, id, resource] = jobMatch;
    const record = requireOwnedJob(ctx, id!);

    if (!resource && method === "GET") {
      sendJson(res, 200, ctx.jobs.serialize(record, true));
      return;
    }

    if (resource && method === "GET") {
      if (record.state !== "succeeded" || !record.result) {
        throw new AppError("成片尚未生成", { code: "JOB_NOT_READY", status: 409 });
      }
      const jobDir = path.join(record.config.outputDir, record.id);
      const files: Record<string, { file: string; type: string }> = {
        video: { file: record.result.videoPath, type: "video/mp4" },
        ...(record.result.posterPath
          ? { poster: { file: record.result.posterPath, type: "image/jpeg" } }
          : {}),
        subtitles: { file: record.result.srtPath, type: "text/plain; charset=utf-8" },
        script: { file: record.result.scriptPath, type: "application/json; charset=utf-8" },
        result: { file: record.result.resultPath, type: "application/json; charset=utf-8" },
      };
      const target = files[resource];
      if (!target || !isInside(jobDir, target.file)) {
        throw new AppError("文件不存在", { code: "FILE_NOT_FOUND", status: 404 });
      }
      if (resource === "video" || resource === "poster") {
        await serveFile(req, res, target.file, target.type);
      } else {
        const text = await fsp.readFile(target.file, "utf8");
        sendText(res, 200, text, target.type);
      }
      return;
    }
  }

  if (pathname === "/api/publishes" && method === "GET") {
    sendJson(res, 200, { publishes: await ctx.publishes.list() });
    return;
  }

  if (pathname === "/api/douyin/status" && method === "GET") {
    sendJson(res, 200, douyinStatus(ctx, await ctx.tokens.read()));
    return;
  }

  if (pathname === "/api/douyin/webhook" && method === "POST") {
    await handleDouyinWebhook(req, res, ctx);
    return;
  }

  if (pathname === "/api/douyin/h5/share" && method === "POST") {
    await handleH5Share(req, res, ctx);
    return;
  }

  if (pathname === "/api/douyin/h5/shares" && method === "GET") {
    sendJson(res, 200, { shares: await ctx.h5Shares.list() });
    return;
  }

  const h5ShareItem = /^\/api\/douyin\/h5\/shares\/([a-zA-Z0-9_-]+)$/.exec(pathname);
  if (h5ShareItem && method === "GET") {
    const share = await ctx.h5Shares.find(h5ShareItem[1]!);
    if (!share) throw new AppError("H5 投稿记录不存在", { code: "DOUYIN_H5_NOT_FOUND", status: 404 });
    sendJson(res, 200, { share });
    return;
  }

  if (pathname === "/api/douyin/authorize" && method === "GET") {
    if (!ctx.douyin.configured) {
      throw new AppError("请先在设置中填写抖音开放平台 client_key 与 client_secret", {
        code: "DOUYIN_NOT_CONFIGURED",
        status: 400,
      });
    }
    const { user } = requireContext(ctx, "发起抖音授权");
    const now = Date.now();
    for (const [key, entry] of ctx.pendingStates) {
      if (entry.expiresAt <= now) ctx.pendingStates.delete(key);
    }
    const state = randomBytes(16).toString("hex");
    ctx.pendingStates.set(state, { userId: user.id, expiresAt: now + 10 * 60 * 1000 });
    sendJson(res, 200, { url: ctx.douyin.authorizeUrl(state), redirectUri: ctx.douyin.redirectUri });
    return;
  }

  if (pathname === "/api/douyin/callback" && method === "GET") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    try {
      const pending = state ? ctx.pendingStates.get(state) : undefined;
      if (!code || !state || !pending || pending.expiresAt <= Date.now()) {
        throw new AppError("授权状态已失效，请重新发起授权", {
          code: "DOUYIN_INVALID_STATE",
          status: 400,
        });
      }
      ctx.pendingStates.delete(state);
      const owner = await ctx.users.findById(pending.userId);
      if (!owner || owner.disabled) {
        throw new AppError("授权账号不存在", { code: "DOUYIN_INVALID_STATE", status: 400 });
      }
      const ownerWorkspace = await ctx.workspaces.for(owner);
      const token = await ctx.douyin.exchangeCode(code);
      try {
        const info = await ctx.douyin.fetchUserInfo(token);
        token.nickname = info.nickname;
        token.avatar = info.avatar;
      } catch (error) {
        ctx.logger.warn(`抖音用户信息获取失败：${toErrorMessage(error)}`);
      }
      await ownerWorkspace.tokens().write(token);
      res.writeHead(302, { ...securityHeaders(), location: "/?douyin=connected#/settings" });
      res.end();
    } catch (error) {
      ctx.logger.warn(`抖音授权失败：${toErrorMessage(error)}`);
      const message = encodeURIComponent(toErrorMessage(error));
      res.writeHead(302, {
        ...securityHeaders(),
        location: `/?douyin=error&message=${message}#/settings`,
      });
      res.end();
    }
    return;
  }

  if (pathname === "/api/douyin/disconnect" && method === "POST") {
    await ctx.tokens.clear();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/douyin/refresh" && method === "POST") {
    const token = await ctx.tokens.read();
    if (!token) {
      throw new AppError("尚未授权抖音", { code: "DOUYIN_NOT_AUTHORIZED", status: 401 });
    }
    const refreshed = await ctx.douyin.refresh(token);
    await ctx.tokens.write(refreshed);
    sendJson(res, 200, douyinStatus(ctx, refreshed));
    return;
  }

  throw new AppError("接口不存在", { code: "NOT_FOUND", status: 404 });
}

export function createVideoServer(config: AppConfig, logger: Logger, deps: ServerDeps = {}): VideoServer {
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const dataDir = path.dirname(config.settingsFile);
  const platformSettings = new PlatformSettingsStore(config, {
    settingsPath: config.settingsFile,
    cwd,
    env,
    logger,
  });
  const publicMedia = new PublicMediaHost(
    config.castDir,
    path.join(config.cacheDir, "public-media-secret"),
    logger,
  );
  const publicVideo = new PublicMediaHost(
    config.outputDir,
    path.join(config.cacheDir, "public-video-secret"),
    logger,
    { extensions: VIDEO_EXTENSIONS, publicPath: "/api/public/video/" },
  );
  const users = new UserStore(path.join(dataDir, "users.json"), logger);
  const workspaces = new WorkspaceManager({
    dataDir,
    baseConfig: () => config,
    cwd,
    env,
    logger,
    listUsers: async () => users.list(),
  });
  const resolveConfig=async(id:string)=>{
    const actor=await users.findById(id);
    if(!actor||actor.disabled||!hasMenuPermission(actor,"create"))throw new AppError("账号无法创作",{status:403});
    return (await workspaces.for(actor)).ensureConfig();
  };
  const operations=new Operations(path.join(dataDir,"operations.json"));
  const jobs = new JobManager(config, logger, undefined, publicMedia, {
    checkQuota:(id,records)=>operations.check(id,records),
    resolveConfig,concurrency:Number(env.DSH_WORKERS||2),
    skipRestore: true,
    configFor: (userId) => scopedConfigFor(config, userId),
  });
  const codes = new EmailCodeStore({ dataDir, logger });
  const mailer = new MailSender(
    () => platformSettings.currentConfig.mail,
    logger,
    deps.mailTransportFactory,
  );
  const library = new MaterialLibrary(config.libraryDir, logger);
  const cast = new CastLibrary(config.castDir, logger);
  const sessions = new SessionStore();
  const loginThrottle = new LoginThrottle();
  const douyin = new DouyinClient(config, logger, deps.fetchImpl ?? fetch);
  const douyinH5 = new DouyinH5Client(config, logger, deps.fetchImpl ?? fetch);
  const tokens = new DouyinTokenStore(path.join(config.cacheDir, "douyin-token.json"), logger);
  const publishes = new PublishStore(path.join(dataDir, "publishes.json"), logger);
  const h5Shares = new H5ShareStore(path.join(dataDir, "douyin-h5-shares.json"), logger);
  const webDir = deps.webDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web");

  const projects=new ProjectQueue(path.join(dataDir,"projects-v3"),jobs,resolveConfig,logger,env);
  const ready = (async () => {
    await platformSettings.ensureLoaded();
    const legacyPersonal = await personalSectionsInSettingsFile(config.settingsFile);
    await migrateLegacyWorkspace({ dataDir, usersPath: users.usersPath, config, logger }).catch(
      (error: unknown) => {
        logger.warn(`多租户数据迁移失败，服务继续启动：${toErrorMessage(error)}`);
      },
    );
    // 旧版 data/settings.json 里的个人设置已经迁给管理员，不能再留在平台默认配置里。
    await platformSettings.resetPersonalSections(legacyPersonal);
    jobs.reloadPersisted();
    await jobs.recoverQueued();
    projects.start();
  })();

  const ctx: ServerContext = {
    operations,projects,
    config,
    logger,
    jobs,
    library,
    cast,
    publicMedia,
    publicVideo,
    platformSettings,
    users,
    sessions,
    workspaces,
    mailer,
    codes,
    loginThrottle,
    douyin,
    douyinH5,
    tokens,
    publishes,
    h5Shares,
    webDir,
    pendingStates: new Map(),
    ready,
    fetchImpl: deps.fetchImpl,
  };
  const server = http.createServer((req, res) => {
    void handleRequest(req, res, ctx).catch((error: unknown) => {
      const status = error instanceof AppError ? error.status : 500;
      const code = error instanceof AppError ? error.code : "INTERNAL_ERROR";
      if (!(error instanceof AppError)) logger.error("请求处理失败", error);
      if (!res.headersSent) {
        sendJson(res, status, { error: { code, message: toErrorMessage(error) } });
      } else {
        res.end();
      }
    });
  });
  return {
    server,
    jobs,
    library,
    cast,
    publicMedia,
    publicVideo,
    platformSettings,
    users,
    sessions,
    workspaces,
    mailer,
    codes,
    douyin,
    douyinH5,
    tokens,
    publishes,
    h5Shares,
    close: () =>
      new Promise<void>((resolve) => {
        projects.close();jobs.stop();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

export async function startServer(
  config: AppConfig,
  logger: Logger,
  deps: ServerDeps = {},
): Promise<StartedServer> {
  const app = createVideoServer(config, logger, deps);
  await new Promise<void>((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(config.server.port, config.server.host, () => resolve());
  });
  const address = app.server.address();
  const port = typeof address === "object" && address ? address.port : config.server.port;
  // 端口为 0 时使用实际监听端口，保证抖音回调地址正确。
  config.server.port = port;
  const host = config.server.host === "0.0.0.0" ? "127.0.0.1" : config.server.host;
  return {
    ...app,
    port,
    url: `http://${host}:${port}`,
  };
}

/** 读取旧版全局设置文件里出现过的个人设置段（用于迁移后清理平台默认配置）。 */
async function personalSectionsInSettingsFile(
  settingsFile: string,
): Promise<Array<(typeof PERSONAL_SECTIONS)[number]>> {
  try {
    const raw = await fsp.readFile(settingsFile, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    return PERSONAL_SECTIONS.filter((section) => section in (parsed as Record<string, unknown>));
  } catch {
    return [];
  }
}
