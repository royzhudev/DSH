import {z} from "zod";
import {ProductionPaused,checkpointDir,type ProductionControl} from "../videogen/pause.js";
import {direction} from "../creation/seams.js";
import { shotActors } from "./shotActors.js";
import { actorInput } from "../videogen/actors.js";
import {takeOf,retain,makeTake,finishLayer,shotPath,type Action} from "./post.js";
import {renderSrt} from "../subtitles/ass.js";
import type {ShotTake} from "../types.js";
import {inspect,qualitySummary,checking} from "./quality.js";
import {archiveVideo} from "./studio.js";
import fs from "node:fs";
import path from "node:path";
import fsp from "node:fs/promises";
import { TTS_PROVIDER_NAMES } from "../types.js";
import type {
  AppConfig,
  CastAsset,
  JobOptions,
  JobProgress,
  JobStage,
  PipelineResult,
  Script,
  SegmentResult,
  BgmInfo,
  TtsProviderName,
  VideoGenProvider,
  VideoInfo,
} from "../types.js";
import type { Logger } from "../logger.js";
import { createJobId, runPipeline } from "../pipeline.js";
import { AUTO_SEGMENTS_MAX } from "../script/auto.js";
import { AppError, toErrorMessage } from "../errors.js";
import {relayFrame} from "../creation/relay.js";
import { AIRONGCE_VIDEO_MODEL_OPTIONS, supportsLocalBoard, isAiVideoEnabled, SETTINGS_VIDEO_GEN_CHANNEL_OPTIONS, isVideoEditSupported } from "../config.js";
import { isVideoStyleId } from "../video-style.js";
import { STORY_MAX_LENGTH } from "../preflight.js";
import { concatSegments } from "../render/concat.js";
import { extractPoster, generateSilentAudio, runFfmpeg } from "../media/ffmpeg.js";
import { renderSegment } from "../render/segment.js";
import { createVideoGenProvider } from "../videogen/index.js";
import { mixBackgroundMusic } from "../media/audio.js";
import { bgmFilePath, isBgmId } from "../bgm.js";
import type { PublicMediaHost } from "./publicMedia.js";
import { DashScopeVideoEditProvider } from "../videoedit/dashscope.js";
import type { VideoEditRequest, VideoEditResult } from "../videoedit/dashscope.js";
import { sha256 } from "../util/fs.js";

export type JobState = "paused" | "queued" | "running" | "succeeded" | "failed";

export interface JobVideoEditProvider {
  edit(request: VideoEditRequest): Promise<VideoEditResult>;
}

const JOB_DIR_PATTERN = /^\d{8}-\d{6}-[0-9a-z]{8}$/;

export interface JobManagerOptions {
  /** 按用户解析任务配置（用于重启后恢复历史任务）；取不到时回退基础配置。 */
  configFor?: (userId: string) => AppConfig | undefined;
  /** 服务启动时先迁移旧数据再恢复任务，构造后由调用方触发 restorePersisted。 */
  skipRestore?: boolean;
  concurrency?: number;
  checkQuota?:(id:string,jobs:JobRecord[])=>void;
  resolveConfig?: (userId:string)=>Promise<AppConfig>;
  /** 测试或自定义部署可注入画面生成器，用于非百炼渠道的分镜重绘。 */
  videoGenFactory?: (config: AppConfig, logger: Logger) => VideoGenProvider | null;
}

export type VideoEditProviderFactory = (
  settings: AppConfig["videoGen"],
  logger: Logger,
) => JobVideoEditProvider;

export interface VideoEditState {
  candidate?:boolean;
  status: "running" | "succeeded" | "failed";
  segmentIndex: number;
  prompt: string;
  /** 编辑后希望保留的画面提示词与景别/运镜；仅用于展示与再次编辑。 */
  shotPrompt?: string;
  shot?: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

export interface JobRecord {
  control?:ProductionControl;
  id: string;
  /** 任务所属用户；列表、成片与素材访问都按它隔离。 */
  userId: string;
  topic: string;
  options: JobOptions;
  state: JobState;
  progress: JobProgress;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: PipelineResult;
  error?: string;
  /** 任务失败时所在的阶段，便于界面提示“失败于哪一步”。 */
  errorStage?: JobStage;
  /** 任务创建时的配置快照，保证运行期间设置变更不影响本任务。 */
  config: AppConfig;
  /** 最近一次分镜局部编辑的状态。 */
  edit?: VideoEditState;
  /** 创建任务时的公网访问地址；用于把本地角色图转成平台可访问的签名链接。 */
  publicBaseUrl?: string;
}

/** 写入任务目录的索引文件；成片和脚本等大字段仍以 result.json 为准。 */
interface PersistedJob {
  control?:ProductionControl;
  fingerprint?:string;
  version: 1;
  id: string;
  userId?: string;
  topic: string;
  options: JobOptions;
  state: JobState;
  progress: JobProgress;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  errorStage?: JobStage;
  edit?: VideoEditState;
  publicBaseUrl?: string;
}

export interface SerializedJob {
  control?:ProductionControl;
  portraits?:string[];
  takes?:Array<{id:string;label:string;at:string;index:number;current:boolean;note:string}>;
  quality?:ReturnType<typeof qualitySummary>;
  id: string;
  topic: string;
  options: JobOptions;
  state: JobState;
  progress: JobProgress;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  durationSec?: number;
  videoUrl?: string;
  posterUrl?: string;
  subtitlesUrl?: string;
  scriptUrl?: string;
  resultUrl?: string;
  error?: string;
  errorStage?: JobStage;
  script?: Script;
  story?: string;
  cast?: Array<Pick<CastAsset, "id" | "name" | "kind" | "description" | "imageFile">>;
  warnings?: string[];
  segments?: SegmentResult[];
  video?: VideoInfo;
  edit?: VideoEditState;
  bgm?: BgmInfo & { url: string };
}


export function validateOptions(options: JobOptions, config: AppConfig): void {
  if (!options.durationAuto && options.targetDurationSec !== undefined) {
    if (
      !Number.isFinite(options.targetDurationSec) ||
      options.targetDurationSec < 5 ||
      options.targetDurationSec > 600
    ) {
      throw new AppError("目标时长必须在 5 到 600 秒之间", { code: "INVALID_OPTIONS", status: 400 });
    }
  }
  if (!options.segmentsAuto && options.maxSegments !== undefined) {
    if (!Number.isFinite(options.maxSegments) || options.maxSegments < 1 || options.maxSegments > 120) {
      throw new AppError("分镜数量必须在 1 到 120 之间（1 表示一镜到底）", { code: "INVALID_OPTIONS", status: 400 });
    }
  }
  if (options.ttsProvider !== undefined && !TTS_PROVIDER_NAMES.includes(options.ttsProvider)) {
    throw new AppError(`不支持的配音供应商：${options.ttsProvider}`, {
      code: "INVALID_OPTIONS",
      status: 400,
    });
  }
  if (options.voice !== undefined && (!options.voice.trim() || options.voice.length > 120)) {
    throw new AppError("音色名称不能为空且不能超过 120 个字符", {
      code: "INVALID_OPTIONS",
      status: 400,
    });
  }
  if (options.videoGenEnabled && config.videoGen.provider === "none") {
    throw new AppError("尚未配置 AI 画面生成模型，请先在设置中启用", {
      code: "VIDEOGEN_NOT_CONFIGURED",
      status: 400,
    });
  }
  if (options.videoModel !== undefined) {
    if (typeof options.videoModel !== "string" || !options.videoModel.trim() || options.videoModel.length > 120) {
      throw new AppError("画面模型名称不能为空且不能超过 120 个字符", {
        code: "INVALID_OPTIONS",
        status: 400,
      });
    }
    const channel = SETTINGS_VIDEO_GEN_CHANNEL_OPTIONS.find(
      (item) => item.channel === config.videoGen.channel,
    );
    if (channel?.models?.length && !channel.models.some((item) => item.id === options.videoModel!.trim())) {
      throw new AppError(`当前画面渠道不支持模型：${options.videoModel}`, {
        code: "INVALID_OPTIONS",
        status: 400,
      });
    }
  }
  if (options.aspectRatio !== undefined && options.aspectRatio !== "9:16" && options.aspectRatio !== "16:9") {
    throw new AppError("画面比例只支持 9:16 或 16:9", { code: "INVALID_OPTIONS", status: 400 });
  }
  if (options.visualStyle !== undefined && !isVideoStyleId(options.visualStyle)) {
    throw new AppError("不支持的画面风格", { code: "INVALID_OPTIONS", status: 400 });
  }
  if (options.story !== undefined) {
    if (typeof options.story !== "string") {
      throw new AppError("剧本/大纲必须是文本", { code: "INVALID_OPTIONS", status: 400 });
    }
    if (options.story.trim().length > STORY_MAX_LENGTH) {
      throw new AppError(`剧本/大纲不能超过 ${STORY_MAX_LENGTH} 个字符`, {
        code: "INVALID_OPTIONS",
        status: 400,
      });
    }
  }
  if (options.dialogue !== undefined && options.dialogue !== true && options.dialogue !== false) {
    throw new AppError("对话模式开关必须是布尔值", { code: "INVALID_OPTIONS", status: 400 });
  }
  if (options.castIds !== undefined) {
    if (!Array.isArray(options.castIds) || options.castIds.some((id) => typeof id !== "string")) {
      throw new AppError("castIds 必须是角色/道具 id 数组", { code: "INVALID_OPTIONS", status: 400 });
    }
    if (options.castIds.length > 30) {
      throw new AppError("单个视频最多选择 30 个角色/道具", { code: "INVALID_OPTIONS", status: 400 });
    }
  }
}

/** 把单次任务选项应用到配置副本，不修改全局配置。 */
export function buildJobConfig(config: AppConfig, options: JobOptions): AppConfig {
  const next = structuredClone(config);
  if (!options.durationAuto && options.targetDurationSec !== undefined) {
    next.script.targetDurationSec = Math.round(options.targetDurationSec);
  }
  if (options.segmentsAuto) {
    next.script.maxSegments = AUTO_SEGMENTS_MAX;
  } else if (options.maxSegments !== undefined) {
    next.script.maxSegments = Math.round(options.maxSegments);
  }
  if (options.ttsProvider !== undefined) next.tts.provider = options.ttsProvider;
  if (options.voice !== undefined) next.tts.voice = options.voice.trim();
  if (options.subtitlesEnabled !== undefined) next.subtitles.enabled = options.subtitlesEnabled;
  if (options.allowUnmatched !== undefined) next.materials.allowUnmatched = options.allowUnmatched;
  if (options.videoGenEnabled === false) next.videoGen.provider = "none";
  if (options.videoModel !== undefined) next.videoGen.model = options.videoModel.trim();
  if(options.speechMode){
    if(!isAiVideoEnabled(next.videoGen))throw new AppError("请先连接 ONE 视频模型",{status:400});
    next.videoGen.fallbackToMaterials=false;
    next.tts.enabled=options.speechMode==="voice";
    if(next.tts.enabled){
      if(next.tts.provider!=="airongce"||config.tts.provider!=="airongce"||!next.tts.apiKey)
        throw new AppError("独立配音需要配置 ONE 配音密钥和音色",{status:400});
      next.tts.fallback="error";
    }
    if(options.speechMode==="motion")next.subtitles.enabled=false;
  }
  if (options.aspectRatio !== undefined) {
    next.videoGen.ratio = options.aspectRatio;
    if (options.aspectRatio === "16:9") {
      next.video.width = 1920;
      next.video.height = 1080;
    } else {
      next.video.width = 1080;
      next.video.height = 1920;
    }
  }
  if (next.tts.enabled && next.tts.provider === "openai" && !next.tts.apiKey) {
    throw new AppError("配音供应商为 openai 但未配置 API Key", {
      code: "CONFIG_MISSING_API_KEY",
      status: 400,
    });
  }
  if (next.tts.enabled && next.tts.provider === "airongce" && !next.tts.apiKey) {
    throw new AppError("配音供应商为 AIRONGCE 但未配置 API Key", {
      code: "CONFIG_MISSING_API_KEY",
      status: 400,
    });
  }
  return next;
}

// Persist a digest only. A queued request must not migrate to a different billing account.
export function jobFingerprint(c:AppConfig){
  return sha256(JSON.stringify([c.script,c.videoGen,c.tts,c.lipsync,c.video,c.subtitles],(k,v)=>
    k==="fallbackToOffline"||k==="fallbackToMaterials"?undefined:v));
}
export class JobManager {
  private readonly jobs = new Map<string, JobRecord>();
  private readonly queue: string[] = [];
  private readonly persistQueue = new Map<string, Promise<void>>();
  private active = new Set<string>();
  private lastUser = "";
  private closed = false;
  stop(){this.closed=true}
  async recoverQueued(){
    if(!this.options.resolveConfig)return;
    for(const job of [...this.jobs.values()].sort((a,b)=>a.createdAt.localeCompare(b.createdAt))){
      const interrupted=job.state==="failed"&&job.error==="服务重启，任务已中断，请先核对分镜记录再继续";
      if((job.state!=="queued"&&!interrupted)||this.queue.includes(job.id))continue;
      try{
        const config=await this.options.resolveConfig(job.userId);
        validateOptions(job.options,config);
        const restored=buildJobConfig(config,job.options);
        const meta=JSON.parse(fs.readFileSync(path.join(this.jobDir(job),"job.json"),"utf8"));
        if(interrupted){
          if(meta.control?.requested||meta.control?.step)continue;
          // Only replay a saved script with no billable narration or lip-sync.
          // generateOnce reconciles existing video IDs and refuses unknown submissions.
          if(meta.state!=="running"||!meta.fingerprint||meta.fingerprint!==jobFingerprint(restored)||
             restored.lipsync.enabled||(restored.tts.enabled&&restored.tts.provider!=="silent"))continue;
          const dir=this.jobDir(job);
          if(!fs.existsSync(path.join(dir,"checkpoint-v2.json"))||!fs.existsSync(path.join(dir,"script.json")))continue;
          job.options.script=JSON.parse(fs.readFileSync(path.join(dir,"script.json"),"utf8"));
          job.state="queued";delete job.error;delete job.errorStage;delete job.finishedAt;
          job.progress={stage:"script",percent:0,message:"正在核对断点"};
        }
        if(!meta.fingerprint||meta.fingerprint!==jobFingerprint(restored))throw new Error("配置变化");
        job.config=restored;
        this.queue.push(job.id);
      }catch{
        job.state="failed";job.error="恢复时账号或配置不可用，请核对";
        await this.persistSafely(job);
      }
    }
    this.drain();
  }
  private durable(record:JobRecord){
    const dir=this.jobDir(record);
    fs.mkdirSync(dir,{recursive:true});
    const temp=path.join(dir,"job.pending");
    fs.writeFileSync(temp,JSON.stringify(this.persistedMeta(record)),{mode:0o600,flush:true});
    fs.renameSync(temp,path.join(dir,"job.json"));
  }

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger,
    private readonly videoEditFactory: VideoEditProviderFactory = (settings, logger) =>
      new DashScopeVideoEditProvider(settings, logger),
    private readonly publicMedia?: PublicMediaHost,
    private readonly options: JobManagerOptions = {},
  ) {
    if (!options.skipRestore) this.restorePersisted();
  }

  /** 幂等恢复历史任务；服务端在迁移完成后调用。 */
  restorePersisted(): void {
    this.loadPersisted();
  }

  /** 初始化后期才创建管理员（首次 setup）时，再扫一遍数据目录。 */
  reloadPersisted(): void {
    this.loadPersisted();
  }

  priorSubmission(userId:string,submission:JobOptions["submission"]):JobRecord|undefined{
    if(!submission)return;
    for(const record of this.jobs.values()){
      if(record.userId!==userId||record.options.submission?.id!==submission.id)continue;
      if(record.options.submission.digest!==submission.digest)
        throw new AppError("提交编号已用于其他内容，请先核对任务列表",{status:409,code:"SUBMISSION_CHANGED"});
      return record;
    }
  }

  create(userId: string, config: AppConfig, topic: string, jobOptions: JobOptions = {}, publicBaseUrl?: string): JobRecord {
    // Recheck after asynchronous preflight, in the same turn as queue insertion.
    const prior=this.priorSubmission(userId,jobOptions.submission);
    if(prior)return prior;
    this.options.checkQuota?.(userId,this.list(userId));
    validateOptions(jobOptions, config);
    const jobConfig = buildJobConfig(config, jobOptions);
    const id = createJobId();
    const record: JobRecord = {
      id,
      userId,
      topic,
      options: jobOptions,
      state: "queued",
      progress: { stage: "queued", percent: 0, message: "等待执行" },
      createdAt: new Date().toISOString(),
      config: jobConfig,
      ...(isAiVideoEnabled(jobConfig.videoGen)&&!jobOptions.trial?{control:{revision:0,ready:[],changes:{},step:jobOptions.reviewShots===true}}:{}),
      ...(publicBaseUrl ? { publicBaseUrl } : {}),
    };
    this.durable(record);
    this.jobs.set(id, record);
    this.queue.push(id);
    this.logger.info(`任务入队：${id}（${topic}）`);
    setImmediate(() => {
      void this.drain();
    });
    return record;
  }

  pauseProduction(record:JobRecord){
    const c=record.control;
    if(!c||c.closed||record.state!=="running")throw new AppError("当前任务已进入合成或不在生成中，请刷新查看",{status:409});
    if(!c.requested){
      c.requested=true;
      try{this.durable(record)}catch(err){c.requested=false;throw err}
    }
  }

  async continueProduction(record:JobRecord,body:unknown){
    const input=z.object({
      revision:z.number().int().nonnegative(),step:z.boolean(),
      changes:z.array(z.object({index:z.number().int().min(1).max(120),note:z.string().trim().max(600),redo:z.boolean()})).max(120)
    }).safeParse(body);
    if(!input.success)throw new AppError("请核对镜号和调整内容，每镜最多 600 字",{status:400});
    const c=record.control,script=record.options.script;
    if(!c||!script||record.state!=="paused"||input.data.revision!==c.revision)
      throw new AppError("任务已变化，请刷新后核对",{status:409});
    const dir=this.jobDir(record);
    const restored=this.options.resolveConfig?await this.options.resolveConfig(record.userId):record.config;
    const config=buildJobConfig(restored,record.options);
    const meta=JSON.parse(await fsp.readFile(path.join(dir,"job.json"),"utf8"));
    if(meta.fingerprint!==jobFingerprint(config))throw new AppError("请恢复原模型及密钥配置后再继续",{status:409});
    const next=structuredClone(c);
    next.revision++;next.step=input.data.step;next.requested=false;next.closed=false;
    const changed=new Set<number>();
    for(const {index,note,redo} of input.data.changes){
      if(!script.segments[index-1]||changed.has(index)||record.options.reuse?.[index-1]||
        redo!==c.ready.includes(index)||(!redo&&!note&& !c.changes[index]))
        throw new AppError("镜头状态已变化或复用试片不可修改，请重新核对",{status:409});
      changed.add(index);
      next.changes[index]={note,version:next.revision};
      next.ready=next.ready.filter(n=>n!==index);
    }
    // A missing record must never become an implicit new paid submission.
    for(let i=1;i<=script.segments.length;i++){
      const folder=checkpointDir(path.join(dir,"generated"),c,i);
      const file=path.join(folder,"shot-"+i+".json");
      if(!c.ready.includes(i)&&!fs.existsSync(file))continue;
      const saved=await fsp.readFile(file,"utf8").then(JSON.parse).catch(()=>null);
      if(!saved?.clip?.file||!fs.statSync(saved.clip.file,{throwIfNoEntry:false})?.size||!c.ready.includes(i))
        throw new AppError("镜 "+i+" 的提交或文件状态不明，未继续扣费，请先核对原任务",{status:409});
    }
    if(record.state!=="paused"||record.control!==c)throw new AppError("该任务已经继续，请勿重复提交",{status:409});
    this.options.checkQuota?.(record.userId,this.list(record.userId).filter(j=>j.id!==record.id));
    const updated:JobRecord={...record,config,state:"queued",control:next,progress:{...record.progress,message:"核对已完成镜头"}};
    this.durable(updated);
    Object.assign(record,updated);
    this.queue.push(record.id);
    setImmediate(()=>this.drain());
  }

  async resumeJob(id:string): Promise<JobRecord> {
    const record=this.jobs.get(id);
    if(!record || record.state!=="failed") throw new AppError("只能恢复已中断或失败的任务",{code:"JOB_NOT_FAILED",status:409});
    this.options.checkQuota?.(record.userId,this.list(record.userId));
    const file=path.join(record.config.outputDir,id,"script.json");
    if(!fs.existsSync(path.join(this.jobDir(record),"checkpoint-v2.json"))) throw new AppError("旧任务没有分镜记录，为避免重复扣费已停止",{code:"NO_CHECKPOINT",status:409});
    const raw=await fsp.readFile(file,"utf8").catch(()=>null);
    if(!raw) throw new AppError("没有可恢复的脚本，请返回创作页",{code:"NO_SCRIPT",status:409});
    if(this.jobs.get(id)!==record || record.state!=="failed") throw new AppError("该任务正在恢复",{code:"JOB_BUSY",status:409});
    const restored=this.options.resolveConfig?await this.options.resolveConfig(record.userId):record.config;
    const meta=JSON.parse(await fsp.readFile(path.join(this.jobDir(record),"job.json"),"utf8"));
    if(meta.fingerprint&&meta.fingerprint!==jobFingerprint(buildJobConfig(restored,record.options)))
      throw new AppError("请恢复原模型及密钥配置后再续作",{status:409});
    if(record.state!=="failed")throw new AppError("该任务正在恢复",{status:409});
    record.options.script=JSON.parse(raw);
    if(record.control){
      record.control.closed=false;
      if(record.control.requested){record.control.step=true;record.control.requested=false}
    }
    record.config=buildJobConfig(restored,record.options);
    record.state="queued";
    delete record.error;
    delete record.errorStage;
    delete record.finishedAt;
    record.progress={stage:"script",percent:0,message:"核对已保存的分镜"};
    try{this.durable(record)}catch(error){record.state="failed";throw error}
    this.queue.push(id);
    setImmediate(()=>void this.drain());
    return record;
  }

  get(id: string): JobRecord | undefined {
    return this.jobs.get(id);
  }

  /** 只返回该用户自己的任务；管理员也一样，避免越权查看他人素材。 */
  list(userId: string): JobRecord[] {
    return [...this.jobs.values()]
      .filter((record) => record.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  serialize(record: JobRecord, detail = false): SerializedJob {
    const base = `/api/videos/${record.id}`;
    // 局部修改后给播放器地址加版本号，避免浏览器继续用旧成片缓存。
    const stamps = [record.edit?.finishedAt, record.result?.mediaUpdatedAt].filter(Boolean);
    const version = stamps.length > 0 ? `?v=${encodeURIComponent(stamps.join("-"))}` : "";
    return {
      id: record.id,
      quality: qualitySummary(record),
      ...(detail&&record.control?{control:record.control}:{}),
      topic: record.topic,
      options: record.options,
      state: record.state,
      progress: record.progress,
      createdAt: record.createdAt,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      durationSec: record.result?.durationSec,
      videoUrl: record.state === "succeeded" ? `${base}/video${version}` : undefined,
      posterUrl:
        record.state === "succeeded" && record.result?.posterPath ? `${base}/poster${version}` : undefined,
      subtitlesUrl: record.state === "succeeded" ? `${base}/subtitles` : undefined,
      scriptUrl: record.state === "succeeded" ? `${base}/script` : undefined,
      resultUrl: record.state === "succeeded" ? `${base}/result` : undefined,
      error: record.error,
      errorStage: record.errorStage,
      edit: record.edit,
      ...(record.result?.bgm
        ? {
            bgm: {
              ...record.result.bgm,
              url: `/api/bgm/${encodeURIComponent(record.result.bgm.id)}`,
            },
          }
        : {}),
      ...(detail && record.result
        ? {
            portraits:Object.keys(record.result.portraits||{}),
            takes:record.result.takes?.map(t=>({id:t.id,label:t.label,at:t.at,index:t.segment.index,
              current:record.result!.segments[t.segment.index-1]?.renderedFile===t.segment.renderedFile,
              note:(t.label==="字幕调整"?t.segment.cues?.map(c=>c.text).join(" / ")||"无字幕":t.label==="重新配音"?t.segment.narration:t.segment.editPrompt||t.segment.narration||"").slice(0,200)})),
            script: record.result.script,
            story: record.result.story,
            cast: record.result.cast,
            warnings: record.result.warnings,
            segments: record.result.segments,
            video: record.result.video,
          }
        : {}),
    };
  }

  /**
   * 对一个已完成任务的分镜做重绘：百炼渠道调用视频编辑模型，其他已启用渠道按新提示词
   * 重新生成这一镜；保留原音轨/字幕时间轴后重新拼接。异步执行，前端轮询任务详情。
   */
  async postShot(record:JobRecord,index:number,action:Action,config:AppConfig,expected:unknown,send=fetch){
    const r=record.result;
    if(!r||record.state!=="succeeded"||checking(record.id)||record.edit?.status==="running"||expected!==(record.edit?.startedAt||""))
      throw new AppError("正在处理或版本已变化，请刷新后重试",{status:409});
    const priorEdit=record.edit;
    const old=takeOf(r,index,"替换前版本");
    const candidate=action.action!=="apply";
    const label=action.action==="apply"?"采用分镜版本":action.action==="dub"?"配音候选":"字幕候选";
    record.edit={status:"running",startedAt:new Date().toISOString(),segmentIndex:index,prompt:label,candidate};
    try{
      await this.persistSafely(record);
      if(action.action==="apply"){
        const take=r.takes?.find(t=>t.id===action.id&&t.segment.index===index);
        if(!take||take.segment.renderedFile===old.segment.renderedFile)throw new AppError("请选择其他有效版本",{status:400});
        const file=await shotPath(r,take.segment.renderedFile);
        if(take.segment.renderedSha256&&sha256((await fsp.readFile(file)).toString("base64"))!==take.segment.renderedSha256)
          throw new AppError("候选视频文件已改变，请重新生成",{status:409});
        const updated=structuredClone(r);
        retain(updated,old);
        updated.segments[index-1]=structuredClone(take.segment);
        updated.script.segments[index-1]=structuredClone(take.script);
        const cues=updated.segments.flatMap(s=>(s.cues||[]).map(c=>({...c,startOffsetSec:s.startSec})));
        const pending={...record,result:updated};
        const paths=[r.scriptPath,r.srtPath,r.resultPath];
        const previous=await Promise.all(paths.map(p=>fsp.readFile(p)));
        const rollback=r.videoPath+".pre-post";
        await fsp.copyFile(r.videoPath,rollback);
        const bgm=path.join(this.jobDir(record),"video-nobgm.mp4");
        if(r.bgm)await fsp.copyFile(bgm,bgm+".pre-post");
        try{
          updated.durationSec=await this.reconcatAfterEdit(pending,index,file);
          updated.mediaUpdatedAt=new Date().toISOString();
          const files=[JSON.stringify(updated.script,null,2),renderSrt(cues),JSON.stringify(updated,null,2)];
          for(const [i,p] of paths.entries()){
            await fsp.writeFile(p+".pending",files[i]);await fsp.rename(p+".pending",p);
          }
          record.result=updated;
        }catch(err){
          await fsp.rename(rollback,r.videoPath);
          if(r.bgm)await fsp.rename(bgm+".pre-post",bgm);
          await Promise.all(paths.map((p,i)=>fsp.writeFile(p,previous[i])));
          throw err;
        }finally{
          await fsp.rm(rollback,{force:true}).catch(()=>{});
          if(r.bgm)await fsp.rm(bgm+".pre-post",{force:true}).catch(()=>{});
        }
      }else{
        const take=await makeTake(r,index,action,config,this.logger,send);
        await this.saveCandidate(r,take);
      }
      record.edit={...record.edit,status:"succeeded",finishedAt:new Date().toISOString()};
    }catch(e){
      record.edit=priorEdit;
      throw e;
    }finally{await this.persistSafely(record)}
    return record;
  }
  private async saveCandidate(result:PipelineResult,take:ShotTake){
    const updated={...result,takes:[...(result.takes||[]),take]};
    await fsp.writeFile(result.resultPath+".pending",JSON.stringify(updated,null,2));
    await fsp.rename(result.resultPath+".pending",result.resultPath);
    result.takes=updated.takes;
  }
  private async completeCandidate(record:JobRecord,take:ShotTake){
    await this.saveCandidate(record.result!,take);
    record.edit={...record.edit!,status:"succeeded",finishedAt:new Date().toISOString()};
    await this.persistSafely(record);
  }

  startVideoEdit(
    id: string,
    segmentIndex: number,
    prompt: string,
    shotPrompt?: string,
    shot?: string,
    candidate=false,
    replayShot=false,
  ): JobRecord {
    const record = this.jobs.get(id);
    if (!record) {
      throw new AppError("任务不存在", { code: "JOB_NOT_FOUND", status: 404 });
    }
    if (record.state !== "succeeded" || !record.result) {
      throw new AppError("只有已生成完成的任务才能局部修改", { code: "JOB_NOT_EDITABLE", status: 409 });
    }
    if(checking(record.id))throw new AppError("正在质检，请等待完成再修改成片",{status:409});
    if (record.edit?.status === "running") {
      throw new AppError("这个任务正在局部修改，请等当前修改完成", { code: "JOB_EDIT_RUNNING", status: 409 });
    }
    const segment = record.result.segments[segmentIndex - 1];
    if (!segment?.renderedFile) {
      throw new AppError("找不到要修改的分镜", { code: "JOB_SEGMENT_NOT_FOUND", status: 404 });
    }
    const trimmed = prompt.trim();
    if (!trimmed) {
      throw new AppError("请填写局部修改要求", { code: "JOB_EDIT_PROMPT_EMPTY", status: 400 });
    }
    if (trimmed.length > 2000) {
      throw new AppError("局部修改要求不能超过 2000 字", { code: "JOB_EDIT_PROMPT_TOO_LONG", status: 400 });
    }
    const canUseVideoEdit = isVideoEditSupported(record.config.videoGen);
    const canRegenerate =
      record.config.videoGen.provider === "http" && Boolean(record.config.videoGen.apiKey);
    if (!canUseVideoEdit && !canRegenerate) {
      throw new AppError(
        "当前 AI 画面渠道没有可用的 API Key，无法重绘分镜；请先在设置里启用并填写画面生成 API Key。",
        { code: "JOB_EDIT_UNSUPPORTED", status: 409 },
      );
    }
    const saved = segment.generated?.settings;
    if (replayShot && saved && saved.channel !== record.config.videoGen.channel) {
      throw new AppError("原视频渠道已变更，请切回原渠道后再生成", {status:409});
    }
    const nextShotPrompt = replayShot ? shotPrompt?.trim() || segment.shotPrompt : shotPrompt?.trim().slice(0, 1500);
    const nextShot = replayShot ? shot?.trim() || segment.shot : shot?.trim().slice(0, 300);
    if (replayShot && ((nextShotPrompt?.length ?? 0)>16000 || (nextShot?.length ?? 0)>1000)) {
      throw new AppError("请将画面提示词缩短至 16000 字以内，运镜缩短至 1000 字以内", {status:400});
    }
    record.edit = {
      status: "running",
      segmentIndex,
      prompt: trimmed,...(candidate?{candidate}:{}),
      ...(nextShotPrompt ? { shotPrompt: nextShotPrompt } : {}),
      ...(nextShot ? { shot: nextShot } : {}),
      startedAt: new Date().toISOString(),
    };
    void this.persistSafely(record);
    if (canUseVideoEdit) {
      void this.runVideoEdit(record, segmentIndex, trimmed, nextShotPrompt, nextShot);
    } else {
      void this.runShotRegeneration(record, segmentIndex, trimmed, nextShotPrompt, nextShot, replayShot);
    }
    return record;
  }

  /** 给已完成任务混入/替换背景音乐；重复调用时从无 BGM 的备份重新混音，避免叠音。 */
  async applyBackgroundMusic(
    id: string,
    bgmId: string,
    volume: number,
    name: string,
  ): Promise<JobRecord> {
    const record = this.jobs.get(id);
    if (!record) throw new AppError("任务不存在", { code: "JOB_NOT_FOUND", status: 404 });
    if (record.state !== "succeeded" || !record.result) {
      throw new AppError("只有已生成完成的任务才能添加背景音乐", { code: "JOB_NOT_EDITABLE", status: 409 });
    }
    if(checking(record.id))throw new AppError("正在质检，请等待完成再修改成片",{status:409});
    if (record.edit?.status === "running") {
      throw new AppError("这个任务正在修改分镜，请等当前修改完成", { code: "JOB_EDIT_RUNNING", status: 409 });
    }
    if (!isBgmId(bgmId)) {
      throw new AppError("背景音乐文件无效", { code: "BGM_INVALID", status: 400 });
    }
    const bgmFile = bgmFilePath(record.config.libraryDir, bgmId);
    try {
      await fsp.access(bgmFile, fs.constants.R_OK);
    } catch {
      throw new AppError("背景音乐文件不存在，请重新上传", { code: "BGM_NOT_FOUND", status: 404 });
    }
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
      throw new AppError("背景音乐音量必须在 0 到 1 之间", { code: "BGM_VOLUME_INVALID", status: 400 });
    }
    const result = record.result;
    const jobDir = path.dirname(result.videoPath);
    const backup = path.join(jobDir, "video-nobgm.mp4");
    const hasBgm = Boolean(result.bgm);
    const hasBackup = await fsp.access(backup, fs.constants.R_OK).then(() => true, () => false);
    // 第一次加音乐前保留一份无 BGM 的成片；之后只从这份备份重新混音。
    if (!hasBackup) {
      if (hasBgm) {
        this.logger.warn(`任务 ${id} 有背景音乐记录但缺少无 BGM 备份，将在当前成片上重新混音`);
      } else {
        await fsp.copyFile(result.videoPath, backup);
      }
    }
    const source = hasBackup ? backup : result.videoPath;
    const temp = path.join(jobDir, `bgm-${Date.now()}.mp4`);
    await mixBackgroundMusic({
      videoFile: source,
      bgmFile,
      outputFile: temp,
      volume,
      logger: this.logger,
    });
    await archiveVideo(result.videoPath);
    await fsp.rename(temp, result.videoPath);
    result.bgm = {
      id: bgmId,
      name: name.trim().slice(0, 120) || "背景音乐",
      volume,
      updatedAt: new Date().toISOString(),
    };
    result.mediaUpdatedAt = result.bgm.updatedAt;
    await fsp.writeFile(result.resultPath, JSON.stringify(result, null, 2), "utf8");
    await this.persistSafely(record);
    this.logger.info(`任务 ${id} 已添加背景音乐（音量 ${Math.round(volume * 100)}%）`);
    return record;
  }

  /** 移除背景音乐并恢复添加前的成片；没有备份时说明无法恢复。 */
  async removeBackgroundMusic(id: string): Promise<JobRecord> {
    const record = this.jobs.get(id);
    if (!record) throw new AppError("任务不存在", { code: "JOB_NOT_FOUND", status: 404 });
    if (record.state !== "succeeded" || !record.result) {
      throw new AppError("只有已生成完成的任务才能移除背景音乐", { code: "JOB_NOT_EDITABLE", status: 409 });
    }
    if(checking(record.id))throw new AppError("正在质检，请等待完成再修改成片",{status:409});
    if (record.edit?.status === "running") {
      throw new AppError("这个任务正在修改分镜，请等当前修改完成", { code: "JOB_EDIT_RUNNING", status: 409 });
    }
    const result = record.result;
    if (!result.bgm) throw new AppError("这个任务还没有背景音乐", { code: "BGM_NOT_FOUND", status: 404 });
    const backup = path.join(path.dirname(result.videoPath), "video-nobgm.mp4");
    const hasBackup = await fsp.access(backup, fs.constants.R_OK).then(() => true, () => false);
    if (!hasBackup) {
      throw new AppError("找不到无背景音乐的原始成片，无法自动移除；请重新生成或重新添加背景音乐", {
        code: "BGM_BACKUP_MISSING",
        status: 409,
      });
    }
    await archiveVideo(result.videoPath);
    await fsp.copyFile(backup, result.videoPath);
    await fsp.rm(backup, { force: true });
    delete result.bgm;
    result.mediaUpdatedAt = new Date().toISOString();
    await fsp.writeFile(result.resultPath, JSON.stringify(result, null, 2), "utf8");
    await this.persistSafely(record);
    this.logger.info(`任务 ${id} 已移除背景音乐`);
    return record;
  }

  /** 替换一镜后用全部分镜重新拼接，并在有背景音乐时从无 BGM 版本重新混音。 */
  private async reconcatAfterEdit(
    record: JobRecord,
    segmentIndex: number,
    editedFile: string,
  ): Promise<number> {
    const result = record.result!;
    const jobDir = this.jobDir(record);
    const segmentFiles = result.segments.map((item, index) => {
      if (index === segmentIndex - 1) return editedFile;
      if (!item.renderedFile) throw new AppError("有分镜缺少渲染文件，无法重新拼接", { code: "JOB_SEGMENT_NOT_FOUND" });
      return path.resolve(jobDir, item.renderedFile);
    });
    const tempFinal = path.join(jobDir, `final-edit-${Date.now()}.mp4`);
    const durationSec = await concatSegments({
      segmentFiles,
      outputFile: tempFinal,
      jobDir,
      config: record.config,
      logger: this.logger,
    });
    const bgmBackup = path.join(jobDir, "video-nobgm.mp4");
    if (result.bgm) {
      try {
        await fsp.copyFile(tempFinal, bgmBackup);
        const mixed = path.join(jobDir, `final-edit-bgm-${Date.now()}.mp4`);
        await mixBackgroundMusic({
          videoFile: tempFinal,
          bgmFile: bgmFilePath(record.config.libraryDir, result.bgm.id),
          outputFile: mixed,
          volume: result.bgm.volume,
          logger: this.logger,
        });
        await fsp.rename(mixed, tempFinal);
        result.mediaUpdatedAt = new Date().toISOString();
      } catch (error) {
        // 重绘已经成功；背景音乐失败不应让整次修改回滚。清掉记录，提示用户重新添加。
        await fsp.rm(bgmBackup, { force: true });
        delete result.bgm;
        result.warnings = [...(result.warnings ?? []), `修改分镜后重新混入背景音乐失败：${toErrorMessage(error)}`];
        this.logger.warn(`任务 ${record.id} 修改分镜后重新混入背景音乐失败：${toErrorMessage(error)}`);
      }
    } else {
      await fsp.rm(bgmBackup, { force: true });
    }
    await archiveVideo(result.videoPath);
    await fsp.rename(tempFinal, result.videoPath);
    const posterFile = result.posterPath ?? path.join(jobDir, "poster.jpg");
    await extractPoster(result.videoPath, posterFile)
      .then(() => {
        result.posterPath = posterFile;
      })
      .catch((error) => {
        this.logger.warn(`局部修改后更新封面失败（不影响成片）：${toErrorMessage(error)}`);
      });
    return durationSec;
  }

  private async runShotRegeneration(
    record: JobRecord,
    segmentIndex: number,
    prompt: string,
    shotPrompt?: string,
    shot?: string,
    replayShot=false,
  ): Promise<void> {
    try {
      const result = record.result!;
      const segment = result.segments[segmentIndex - 1]!;
      const jobDir = this.jobDir(record);
      const editDir = path.join(jobDir, "edits", `regen-${String(segmentIndex).padStart(2, "0")}-${Date.now()}`);
      await fsp.mkdir(editDir, { recursive: true });
      const saved = replayShot ? segment.generated?.settings : undefined;
      const v = {...record.config.videoGen};
      if (saved) {
        v.model=saved.model;
        v.ratio=saved.ratio;
        v.resolution=saved.resolution;
      } else if (replayShot && segment.generated?.model && v.channel==="airongce-seedance"
        && AIRONGCE_VIDEO_MODEL_OPTIONS.some(option=>option.id===segment.generated?.model)) {
        const option=AIRONGCE_VIDEO_MODEL_OPTIONS.find(item=>item.id===segment.generated?.model)!;
        v.model=option.id;
        if (!option.resolutions?.includes(v.resolution)) v.resolution=option.defaultResolution ?? "";
      }
      const generationConfig={...record.config,videoGen:v};
      const provider =
        this.options.videoGenFactory?.(generationConfig, this.logger) ??
        createVideoGenProvider(generationConfig, this.logger);
      if (!provider) {
        throw new AppError("当前 AI 画面渠道未启用，无法重绘分镜", {
          code: "JOB_EDIT_UNSUPPORTED",
          status: 409,
        });
      }
      const oldFile = path.resolve(jobDir, segment.renderedFile!);
      const audioPath = path.join(editDir, "original-audio.m4a");
      try {
        await runFfmpeg([
          "-y", "-hide_banner", "-loglevel", "error",
          "-i", oldFile, "-vn", "-c:a", "aac", "-b:a", "128k", audioPath,
        ], { timeoutMs: 120_000 });
      } catch (error) {
        this.logger.warn(`提取分镜 ${segmentIndex} 原音轨失败，改用静音：${toErrorMessage(error)}`);
        await generateSilentAudio(audioPath, segment.durationSec);
      }
      const clipSec = saved?.durationSec ?? Math.min(
        10,
        Math.max(record.config.videoGen.clipDurationSec, Math.ceil(segment.durationSec)),
      );
      this.logger.info(`开始重绘任务 ${record.id} 分镜 ${segmentIndex}（${clipSec}s）`);
      let generationPrompt = prompt;
      if (replayShot) {
        generationPrompt = [
          shotPrompt || segment.scene || segment.narration,
          shot && !shotPrompt?.includes("景别与运镜：" + shot) ? "景别与运镜：" + shot : "",
          prompt==="按原参数重新生成" ? "" : "本次修改（优先执行，不朗读，未提及的内容保持一致）：" + prompt,
        ].filter(Boolean).join("\n");
      } else if (shotPrompt?.trim()) {
        const extra = prompt
          .replace(shotPrompt, "")
          .replace(/景别与运镜：.*/g, "")
          .replace(/画面提示词：/g, "")
          .trim();
        generationPrompt = [shotPrompt.trim(), extra ? `修改要求：${extra}` : "", shot ? `景别与运镜：${shot}` : ""]
          .filter(Boolean)
          .join("\n");
      }
      const replayPrompt = generationPrompt;
      const scriptSegment = result.script.segments[segmentIndex - 1];
      if (!scriptSegment) throw new AppError("找不到分镜脚本", { code: "JOB_SEGMENT_NOT_FOUND" });

      const base=v.publicBaseUrl?.trim()||record.publicBaseUrl;
      const {refs,descriptions,board}=await shotActors(result,segmentIndex,record.config.castDir,
        file=>base?.startsWith("https://") ? this.publicMedia?.url(base,file) : undefined);
      const prior=result.segments[segmentIndex-2];
      const action=scriptSegment.seam?.mode==="action";
      const scene=scriptSegment.seam?.mode==="cut" && scriptSegment.seam.space && scriptSegment.scene
        && scriptSegment.scene===result.script.segments[segmentIndex-2]?.scene;
      let localRelay:string|undefined;
      let referenceNote="";
      if(prior && !board && !scriptSegment.boardCastId && v.channel==="airongce-seedance" && (action||scene)){
        const multi=refs.length>0 && refs.length<(/h3/i.test(v.model)?9:4) && refs.every(r=>r.url);
        const file=path.join(record.config.castDir,"storyboards",record.id,"relay-"+path.basename(editDir)+".jpg");
        const url=base?.startsWith("https://")?this.publicMedia?.url(base,file):undefined;
        if((multi&&url)||(!refs.length&&action&&(url||supportsLocalBoard(v)))){
          const source=await shotPath(result,prior.cleanFile||prior.renderedFile);
          if(await relayFrame(source,file,prior.durationSec)){
            if(multi)refs.push({role:"prop",name:"上镜参考",file,url});
            else localRelay=url||file;
            referenceNote=action?"承接上镜末帧动作，勿重复。":"最后一张只参考场景布局，按本镜切换机位。";
          }
        }
      }
      const {input,instruction}=await actorInput(v,refs,editDir);
      if(localRelay)input.image=localRelay;
      generationPrompt=generationPrompt.replace(/最后一张参考为上一镜结束画面，延续其动作。|从上镜末帧继续动作，避免停顿。|最后一张仅用于延续场景陈设、光线及轴线，按本镜要求改变机位。/g,"");
      // Replace the previous reference numbering when recreating an older shot.
      generationPrompt=generationPrompt.split("\n").filter(line=>!line.match(/^(按参考图顺序|定妆图从左到右).*号为/)).join("\n");
      const neighbors=[result.script.segments[segmentIndex-2],result.script.segments[segmentIndex]]
        .map((s,i)=>s?(i?"下一镜":"上一镜")+"（只作连续性参照，不重演）："+[s.scene,s.shot,s.seam?.actors,s.seam?.space].filter(Boolean).join("，").slice(0,320):"");
      generationPrompt=[generationPrompt,...neighbors,generationPrompt.includes("连戏要求：")?"":direction(scriptSegment),referenceNote,instruction,...descriptions].filter(Boolean).join("\n");
      const generated=await provider.generate({prompt:generationPrompt,durationSec:clipSec,generateAudio:saved?.generateAudio,...input,...board},editDir);
      const rendered = await renderSegment({
        index: segmentIndex,
        nextSeam:result.script.segments[segmentIndex]?.seam,
        segment: {
          ...scriptSegment,
          ...(shot ? { shot } : {}),
        },
        material: null,
        materialPath: generated.file,
        tts: {
          provider: segment.ttsProvider,
          voice: segment.voice,
          audioPath,
          durationSec: segment.durationSec,
          cached: true,
        },
        durationSec: segment.durationSec,
        cues:
          segment.cues?.length
            ? segment.cues
            : [{ startSec: 0, endSec: segment.durationSec, text: segment.narration }],
        config: record.config,
        jobDir: editDir,burnSubtitles:false,
        topic: record.topic,
        logger: this.logger,
      });
      const take=takeOf(result,segmentIndex,"画面重绘");
      const next=take.segment;
      next.editPrompt=prompt;next.source="generated";next.generated={provider:generated.provider,model:generated.model,
        settings:{channel:v.channel,model:v.model,ratio:v.ratio,resolution:v.resolution,
          durationSec:clipSec,generateAudio:saved?.generateAudio}};
      next.imageToVideo=refs.length>0 || !!board || !!localRelay;
      next.voiceFile=path.relative(jobDir,audioPath).split(path.sep).join("/");
      if(replayShot)next.shotPrompt=replayPrompt;
      else if(shotPrompt)next.shotPrompt=shotPrompt;
      if(shot)next.shot=take.script.shot=shot;
      const cfg=structuredClone(record.config);
      cfg.subtitles.enabled=segment.burned??cfg.subtitles.enabled;
      await finishLayer(result,take,rendered.file,editDir,cfg,this.logger);
      if(record.edit?.candidate){await this.completeCandidate(record,take);return}
      const old=takeOf(result,segmentIndex,"重绘前");
      rendered.file=await shotPath(result,next.renderedFile);
      const durationSec = await this.reconcatAfterEdit(record, segmentIndex, rendered.file);
      retain(result,old);Object.assign(segment,next);
      segment.renderedFile = path.relative(jobDir, rendered.file).split(path.sep).join("/");
      segment.renderedSha256 = sha256((await fsp.readFile(rendered.file)).toString("base64"));
      segment.edited = true;
      segment.editPrompt = prompt;
      segment.source = "generated";

      if (shot) {
        segment.shot = shot;
        scriptSegment.shot = shot;
      }
      result.durationSec = durationSec;
      result.mediaUpdatedAt = new Date().toISOString();
      await fsp.writeFile(result.resultPath, JSON.stringify(result, null, 2), "utf8");
      record.edit = {
        ...record.edit!,
        status: "succeeded",
        finishedAt: new Date().toISOString(),
      };
      await this.persistSafely(record);
      this.logger.info(`重绘完成：${record.id} 分镜 ${segmentIndex}`);
    } catch (error) {
      record.edit = {
        ...record.edit!,
        status: "failed",
        error: toErrorMessage(error),
        finishedAt: new Date().toISOString(),
      };
      await this.persistSafely(record);
      this.logger.error(`重绘失败：${record.id} 分镜 ${segmentIndex}`, error);
    }
  }

  private async runVideoEdit(
    record: JobRecord,
    segmentIndex: number,
    prompt: string,
    shotPrompt?: string,
    shot?: string,
  ): Promise<void> {
    const result = record.result;
    if (!result) return;
    const jobDir = path.dirname(result.videoPath);
    const segment = result.segments[segmentIndex - 1];
    try {
      if (!segment?.renderedFile) throw new AppError("找不到要修改的分镜", { code: "JOB_SEGMENT_NOT_FOUND" });
      const sourceFile = path.resolve(jobDir, segment.renderedFile);
      if (!sourceFile.startsWith(`${jobDir}${path.sep}`)) {
        throw new AppError("分镜文件路径异常", { code: "JOB_SEGMENT_NOT_FOUND" });
      }
      const editsDir = path.join(jobDir, "edits");
      await fsp.mkdir(editsDir, { recursive: true });
      const outputFile = path.join(editsDir, `segment-${String(segmentIndex).padStart(2, "0")}-${Date.now()}.mp4`);
      const provider = this.videoEditFactory(record.config.videoGen, this.logger);
      this.logger.info(`开始局部修改任务 ${record.id} 分镜 ${segmentIndex}：${prompt}`);
      const edited = await provider.edit({
        sourceFile,
        prompt,
        outputFile,
        durationSec: segment.durationSec,
        config: record.config,
        logger: this.logger,
      });

      const take=takeOf(result,segmentIndex,"局部修改");
      const next=take.segment;
      next.renderedFile=path.relative(jobDir,edited.file).split(path.sep).join("/");
      next.renderedSha256=sha256((await fsp.readFile(edited.file)).toString("base64"));
      next.edited=true;next.editPrompt=prompt;
      delete next.cleanFile;delete next.voiceFile;
      if(shotPrompt)next.shotPrompt=shotPrompt;
      if(shot)next.shot=take.script.shot=shot;
      if(record.edit?.candidate){await this.completeCandidate(record,take);return}
      const old=takeOf(result,segmentIndex,"局部修改前");
      const durationSec = await this.reconcatAfterEdit(record, segmentIndex, edited.file);
      retain(result,old);delete segment.cleanFile;delete segment.voiceFile;

      segment.renderedFile = path.relative(jobDir, edited.file).split(path.sep).join("/");
      segment.renderedSha256 = sha256((await fsp.readFile(edited.file)).toString("base64"));
      segment.edited = true;
      segment.editPrompt = prompt;
      if (shotPrompt) segment.shotPrompt = shotPrompt;
      if (shot) segment.shot = shot;
      result.durationSec = durationSec;result.mediaUpdatedAt=new Date().toISOString();
      await fsp.writeFile(path.join(jobDir, "result.json"), JSON.stringify(result, null, 2), "utf8");
      record.edit = {
        ...record.edit!,
        status: "succeeded",
        finishedAt: new Date().toISOString(),
      };
      await this.persistSafely(record);
      this.logger.info(`局部修改完成：${record.id} 分镜 ${segmentIndex}`);
    } catch (error) {
      record.edit = {
        ...record.edit!,
        status: "failed",
        error: toErrorMessage(error),
        finishedAt: new Date().toISOString(),
      };
      await this.persistSafely(record);
      this.logger.error(`局部修改失败：${record.id} 分镜 ${segmentIndex}`, error);
    }
  }

  private jobDir(record: JobRecord): string {
    return path.join(record.config.outputDir, record.id);
  }

  private persistedMeta(record: JobRecord): PersistedJob {
    return {
      version: 1,
      fingerprint:jobFingerprint(record.config),
      control:record.control,
      id: record.id,
      userId: record.userId,
      topic: record.topic,
      options: record.options,
      state: record.state,
      progress: record.progress,
      createdAt: record.createdAt,
      ...(record.startedAt ? { startedAt: record.startedAt } : {}),
      ...(record.finishedAt ? { finishedAt: record.finishedAt } : {}),
      ...(record.error ? { error: record.error } : {}),
      ...(record.errorStage ? { errorStage: record.errorStage } : {}),
      ...(record.edit ? { edit: record.edit } : {}),
      ...(record.publicBaseUrl ? { publicBaseUrl: record.publicBaseUrl } : {}),
    };
  }

  /** 原子写入 job.json，避免进程在写入中途退出留下半个文件。 */
  private async persist(record: JobRecord): Promise<void> {
    const dir = this.jobDir(record);
    await fsp.mkdir(dir, { recursive: true });
    const target = path.join(dir, "job.json");
    const temp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await fsp.writeFile(temp, JSON.stringify(this.persistedMeta(record), null, 2), "utf8");
    await fsp.rename(temp, target);
  }

  /** 同一个任务的多次保存按调用顺序串行执行，避免“排队中”的旧状态覆盖最终状态。 */
  private persistSafely(record: JobRecord): Promise<void> {
    const previous = this.persistQueue.get(record.id) ?? Promise.resolve();
    const next = previous
      .then(() => this.persist(record))
      .catch((error: unknown) => {
        this.logger.warn(`保存任务记录失败（不影响成片）：${record.id}：${toErrorMessage(error)}`);
      });
    this.persistQueue.set(record.id, next);
    void next.finally(() => {
      if (this.persistQueue.get(record.id) === next) this.persistQueue.delete(record.id);
    });
    return next;
  }

  /**
   * 从 output 目录恢复历史任务：优先读 job.json，老版本任务则直接用 result.json 重建。
   * 运行中/排队中的任务在进程重启后不可能继续，标记为中断，避免页面一直转圈。
   */
  private loadPersisted(): void {
    const root = this.config.outputDir;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") this.logger.warn(`读取历史任务目录失败：${toErrorMessage(error)}`);
      return;
    }
    let restored = 0;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === "users") {
        restored += this.loadPersistedUsers(path.join(root, entry.name));
        continue;
      }
      if (JOB_DIR_PATTERN.test(entry.name)) {
        // 旧布局（多租户迁移前）任务没有归属信息，迁移未完成时不猜测用户，保留文件不恢复。
        this.logger.warn(`发现未归属的历史任务目录，已跳过：${entry.name}`);
      }
    }
    if (restored > 0) this.logger.info(`已恢复 ${restored} 条历史任务记录`);
  }

  private loadPersistedUsers(usersRoot: string): number {
    let userDirs: fs.Dirent[];
    try {
      userDirs = fs.readdirSync(usersRoot, { withFileTypes: true });
    } catch (error) {
      this.logger.warn(`读取用户任务目录失败：${toErrorMessage(error)}`);
      return 0;
    }
    let restored = 0;
    for (const userDir of userDirs) {
      if (!userDir.isDirectory()) continue;
      let config: AppConfig;
      try {
        config = this.options.configFor?.(userDir.name) ?? this.config;
      } catch (error) {
        this.logger.warn(`用户 ${userDir.name} 配置读取失败，历史任务不恢复：${toErrorMessage(error)}`);
        continue;
      }
      let jobs: fs.Dirent[];
      try {
        jobs = fs.readdirSync(path.join(usersRoot, userDir.name), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const job of jobs) {
        if (!job.isDirectory() || !JOB_DIR_PATTERN.test(job.name)) continue;
        const dir = path.join(usersRoot, userDir.name, job.name);
        const record = this.readPersisted(job.name, dir, userDir.name, config);
        if (!record) continue;
        if(this.jobs.has(record.id)||record.userId!==userDir.name)continue;
        this.jobs.set(record.id, record);
        restored += 1;
      }
    }
    return restored;
  }

  private readPersisted(
    id: string,
    dir: string,
    userId: string,
    config: AppConfig,
  ): JobRecord | undefined {
    const resultPath = path.join(dir, "result.json");
    let result: PipelineResult | undefined;
    try {
      const parsed = JSON.parse(fs.readFileSync(resultPath, "utf8")) as PipelineResult;
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.segments) && parsed.script) {
        result = parsed;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.warn(`历史任务 ${id} 的 result.json 无法读取：${toErrorMessage(error)}`);
      }
    }

    let meta: Partial<PersistedJob> | undefined;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, "job.json"), "utf8")) as Partial<PersistedJob>;
      if (parsed && typeof parsed === "object") meta = parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.warn(`历史任务 ${id} 的 job.json 无法读取，改用 result.json：${toErrorMessage(error)}`);
      }
    }

    if (!meta && !result) return undefined;

    const stat = (() => {
      try {
        return fs.statSync(dir);
      } catch {
        return undefined;
      }
    })();
    const createdAt = meta?.createdAt ?? result?.createdAt ?? stat?.birthtime.toISOString() ?? new Date().toISOString();
    const finishedAt = meta?.finishedAt ?? result?.finishedAt;
    let state: JobState =
      meta?.state === "paused" || meta?.state === "failed" || meta?.state === "running" || meta?.state === "queued" || meta?.state === "succeeded"
        ? meta.state
        : result
          ? "succeeded"
          : "failed";
    let error = meta?.error;
    let errorStage = meta?.errorStage;
    let interrupted = false;
    const progress = meta?.progress ?? { stage: "done", percent: 100, message: "成片已生成" };
    if(state==="running" && result && fs.existsSync(path.join(dir,path.basename(result.videoPath)))) state="succeeded";
    if (state === "running" || (state === "queued" && !this.options.resolveConfig)) {
      state = "failed";
      error = "服务重启，任务已中断，请先核对分镜记录再继续";
      errorStage = progress.stage;
      interrupted = true;
    }
    if (state === "succeeded" && !result) {
      state = "failed";
      error = "成片记录缺失，无法恢复这个任务";
      errorStage = "concat";
    }

    let edit = meta?.edit;
    if (edit?.status === "running") {
      edit = { ...edit, status: "failed", error: "服务重启，局部修改已中断", finishedAt: new Date().toISOString() };
    }

    if (result) {
      // 输出目录可能随部署迁移；以当前 job 目录重新定位，避免继续引用旧路径。
      const rebased = (value: string | undefined, fallback: string): string =>
        path.join(dir, path.basename(value || fallback));
      result.jobId = id;
      result.videoPath = rebased(result.videoPath, "video.mp4");
      result.srtPath = rebased(result.srtPath, "subtitles.srt");
      result.scriptPath = rebased(result.scriptPath, "script.json");
      result.resultPath = rebased(result.resultPath, "result.json");
      if (result.posterPath) result.posterPath = rebased(result.posterPath, "poster.jpg");
    }

    return {
      id,
      userId: meta?.userId ?? userId,
      control:meta?.control,
      topic: meta?.topic ?? result?.topic ?? id,
      options: (meta?.options && typeof meta.options === "object" ? meta.options : {}) as JobOptions,
      state,
      progress: interrupted ? { ...progress, message: "任务已中断" } : progress,
      createdAt,
      ...(meta?.startedAt ? { startedAt: meta.startedAt } : {}),
      ...(finishedAt || interrupted ? { finishedAt: finishedAt ?? new Date().toISOString() } : {}),
      ...(result ? { result } : {}),
      ...(error ? { error } : {}),
      ...(errorStage ? { errorStage } : {}),
      ...(edit ? { edit } : {}),
      ...(meta?.publicBaseUrl ? { publicBaseUrl: meta.publicBaseUrl } : {}),
      config,
    };
  }

  private drain():void {
    const limit=Math.max(1,Math.min(8,Math.floor(this.options.concurrency||1)));
    while(!this.closed && this.active.size<limit){
      const eligible=this.queue.filter(id=>!this.active.has(this.jobs.get(id)!.userId));
      const id=eligible.find(id=>this.jobs.get(id)!.userId!==this.lastUser)??eligible[0];
      if(!id)return;
      this.queue.splice(this.queue.indexOf(id),1);
      const record=this.jobs.get(id)!;
      this.lastUser=record.userId;
      this.active.add(record.userId);
      void this.execute(record).finally(()=>{
        this.active.delete(record.userId);
        this.drain();
      });
    }
  }
  private async execute(record:JobRecord){
    const id=record.id;
        record.state = "running";
        record.startedAt = new Date().toISOString();
        record.progress = { stage: "script", percent: 1, message: "开始生成" };
        this.logger.info(`任务开始：${id}`);
        try {
          await this.persist(record);
          if(this.options.resolveConfig){
            const latest=buildJobConfig(await this.options.resolveConfig(record.userId),record.options);
            if(jobFingerprint(record.config)!==jobFingerprint(latest))throw new Error("排队期间模型或密钥配置变化，未发起模型调用");
          }
          if(record.options.projectId){
            record.config.script.fallbackToOffline=false;
            record.config.videoGen.fallbackToMaterials=false;
          }
          const result = await runPipeline({
            topic: record.topic,
            config: record.config,
            control:record.control,
            ...(record.control&&this.options.videoGenFactory?{videoGenProvider:this.options.videoGenFactory(record.config,this.logger)}:{}),
            logger: this.logger,
            jobId: id,
            story: record.options.story,
            trial:record.options.trial,reuse:record.options.reuse,
            materialIds:record.options.materialIds,
            castIds: record.options.castIds,
            lookId:record.options.lookId,tailId:record.options.tailId,
            dialogue: record.options.dialogue,
            visualStyle: record.options.visualStyle,
            durationAuto: record.options.durationAuto,
            segmentsAuto: record.options.segmentsAuto,
            script: record.options.script,
            publicMediaUrl:
              record.publicBaseUrl && this.publicMedia
                ? (file: string) => this.publicMedia!.url(record.publicBaseUrl!, file)
                : undefined,
            onProgress: (progress) => {
              record.progress = progress;
            },
          });
          let message="成片已生成";
          if(record.options.localCheck&&!record.options.trial){
            record.progress={stage:"done",percent:99,message:"正在执行本地质检"};
            try{
              const report=await inspect({...record,result,state:"succeeded"},record.config,{ai:false,all:true});
              message+=" · 已检查 "+report.rows.length+" 镜，"+report.rows.filter(r=>r.flags.length).length+" 镜需复核";
            }catch{message+=" · 本地质检未完成，可在详情页重试"}
          }
          record.result = result;
          record.state = "succeeded";
          record.finishedAt = new Date().toISOString();
          record.progress = { stage: "done", percent: 100, message };
          await this.persistSafely(record);
          this.logger.info(`任务完成：${id}（${result.durationSec.toFixed(1)}s）`);
        } catch (error) {
          if(error instanceof ProductionPaused && record.control){
            record.options.script=error.script;
            record.control.requested=false;
            record.control.step=false;
            record.state="paused";
            record.progress={...record.progress,message:"已暂停，等待确认分镜"};
            try{this.durable(record)}catch{await this.persistSafely(record)}
            return;
          }
          record.state = "failed";
          record.error = toErrorMessage(error);
          record.errorStage = record.progress.stage;
          record.finishedAt = new Date().toISOString();
          record.progress = { ...record.progress, message: "任务失败" };
          await this.persistSafely(record);
          this.logger.error(`任务失败：${id}`, error);
        }
  }
}
