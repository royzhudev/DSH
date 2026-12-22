import {ProductionPaused,checkpointDir,type ProductionControl} from "./videogen/pause.js";
import {direction} from "./creation/seams.js";
import { actorInput } from "./videogen/actors.js";
import {runFfmpeg} from "./media/ffmpeg.js";
import {reuseTrial,saveTrial,trialKey,type TrialPlan} from "./videogen/trial.js";
import {generateOnce, ReconcileRequired} from "./videogen/checkpoint.js";
import path from "node:path";
import {relayFrame} from "./creation/relay.js";
import {assetPath,frozen} from "./continuity.js";
import fs from "node:fs/promises";
import type {
  AppConfig,
  CastAsset,
  DialogueLine,
  GeneratedClip,
  JobProgress,
  JobStage,
  LipsyncProvider,
  PipelineResult,
  ProgressReporter,
  Script,
  ScriptProvider,
  ScriptSegment,
  SegmentPlan,
  SegmentResult,
  SubtitleCue,
  TtsProvider,
  TtsResult,
  VideoGenProvider,
} from "./types.js";
import { AppError, toErrorMessage } from "./errors.js";
import type { Logger } from "./logger.js";
import { silentLogger } from "./logger.js";
import { createScriptProvider } from "./script/index.js";
import { createTtsProvider } from "./tts/index.js";
import { createVideoGenProvider } from "./videogen/index.js";
import { hasPublicAssetBase, publicCastImageUrl } from "./videogen/public-assets.js";
import { MaterialLibrary } from "./materials/library.js";
import { matchMaterial, materialTagPool } from "./materials/match.js";
import { CastLibrary, castSummary, resolveCastNames, selectCastAssets } from "./cast/library.js";
import { buildShotPrompt } from "./cast/prompt.js";
import { videoStyleSuffix } from "./video-style.js";
import { withEstimatedDurations } from "./script/duration.js";
import { supportsLocalBoard, isAiVideoEnabled, videoGenChannelOption } from "./config.js";
import { preflightVideoJob } from "./preflight.js";
import { burnSegmentSubtitles, renderSegment } from "./render/segment.js";
import { concatSegments } from "./render/concat.js";
import { buildSubtitleCues, renderSrt } from "./subtitles/ass.js";
import { probeMedia, extractPoster, concatAudio, createSilence } from "./media/ffmpeg.js";
import { createLipsyncProvider } from "./lipsync/dashscope.js";
import { synthesizeNaturalSpeech, synthesizeSpeechPieces } from "./tts/speech.js";
import { masterVoiceTrack, masteredVoicePath } from "./audio/mix.js";
import { estimateSentences } from "./tts/estimate.js";
import { normalizeDraftScript } from "./script/draft.js";
import { catalogVoiceOptions } from "./tts/voice-catalog.js";
import {
  assignDialogueVoices,
  assignDialogueVoicesFromCatalog,
  voicePitchFor,
  voiceRateFor,
  voiceStyleFor,
  voiceVolumeFor,
} from "./tts/voices.js";
import { ensureDir, sha256, shortId, writeJsonFile } from "./util/fs.js";

/** 相邻分镜描述雷同时轮流使用的机位，保证画面有变化。 */
const SHOT_VARIATIONS = [
  "近景，人物半身，背景虚化",
  "全景，交代空间与人物位置",
  "侧面跟拍，人物有走动",
  "特写，表情或手部细节",
  "俯拍，强化人物关系",
] as const;

/** 配音关闭时按分镜时长估算字幕：对话按台词长度分配时间，旁白按标点分句。 */
function nativeAudioCues(segment: ScriptSegment, durationSec: number, config: AppConfig): SubtitleCue[] {
  const lines = segment.lines ?? [];
  if (durationSec <= 0) return [];
  const narration = lines.length > 0
    ? lines.map((line) => `${line.speaker}：${line.text}`).join("\n")
    : segment.narration;
  let sentences: Array<{ text: string; startSec: number; endSec: number }>;
  if (lines.length > 0) {
    const texts = lines.map((line) => `${line.speaker}：${line.text}`);
    const weights = texts.map((text) => Math.max(1, text.length));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    let cursor = 0;
    sentences = texts.map((text, index) => {
      const startSec = cursor;
      const endSec =
        index === texts.length - 1
          ? durationSec
          : Math.min(durationSec, cursor + (durationSec * weights[index]!) / totalWeight);
      cursor = endSec;
      return { text, startSec, endSec };
    });
  } else {
    sentences = estimateSentences(narration, durationSec);
  }
  return buildSubtitleCues({
    narration,
    sentences,
    audioDurationSec: durationSec,
    style: config.subtitles,
  });
}

export interface RunPipelineOptions {
  control?:ProductionControl;
  trial?:TrialPlan;
  reuse?:Record<string,string>;
  materialIds?:string[];
  lookId?:string;
  tailId?:string;
  topic: string;
  config: AppConfig;
  logger?: Logger;
  onProgress?: ProgressReporter;
  jobId?: string;
  signal?: AbortSignal;
  library?: MaterialLibrary;
  /** 角色/道具库；默认按 config.castDir 创建。 */
  castLibrary?: CastLibrary;
  scriptProvider?: ScriptProvider;
  ttsProvider?: TtsProvider;
  /** 显式传入 null 可禁用画面生成；未传时按配置创建。 */
  videoGenProvider?: VideoGenProvider | null;
  /** 显式传入 null 可禁口型同步；未传时按配置创建。 */
  lipsyncProvider?: LipsyncProvider | null;
  /** 剧本/大纲文本；为空时只按主题创作。 */
  story?: string;
  /** 本片使用的角色/道具 id；未提供表示使用角色库全部设定。 */
  castIds?: string[];
  /** 用户在脚本预览里编辑过的脚本；提供时跳过脚本模型，直接按这份分镜成片。 */
  script?: Script;
  /** 对话模式：分镜按人物台词生成，并按说话人分配音色。 */
  dialogue?: boolean;
  /** 创作页选择的画面风格 id；影响每个分镜的画面提示词。 */
  visualStyle?: string;
  /** 自动时长：脚本按内容自然展开，分镜时长按台词/正常语速估算。 */
  durationAuto?: boolean;
  /** 自动分镜：由脚本模型按剧情决定镜头数，不固定 maxSegments。 */
  segmentsAuto?: boolean;
  /**
   * 把本地角色/道具图转成平台可访问的公网 URL。
   * 用于网页任务自动识别当前公网访问地址（One API Lumi 只接受公网图片）。
   */
  publicMediaUrl?: (file: string) => string | undefined;
}

const STAGE_LABELS: Record<JobStage, string> = {
  queued: "排队",
  preflight: "检查配置",
  script: "脚本生成",
  materials: "画面准备",
  tts: "配音合成",
  videogen: "AI 画面生成",
  render: "分镜剪辑",
  lipsync: "对口型",
  concat: "成片拼接",
  done: "完成",
};

export function createJobId(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${stamp}-${shortId().slice(0, 8)}`;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new AppError("任务已取消", { code: "ABORTED", status: 499 });
  }
}

function round3(value: number): number {
  return Number(value.toFixed(3));
}

function castPromptInput(assets: CastAsset[]): Array<Pick<CastAsset, "name" | "kind" | "description">> {
  return assets.map(({ name, kind, description }) => ({ name, kind, description }));
}

/** 把阶段信息加到错误消息前面，用户能直接看出是哪一步出的问题。 */
function withStageLabel(stage: JobStage, error: unknown): unknown {
  if (error instanceof AppError && error.code === "ABORTED") return error;
  if (stage === "preflight") return error;
  const message = toErrorMessage(error);
  if (message.startsWith("【")) return error;
  return new AppError(`【${STAGE_LABELS[stage] ?? stage}】${message}`, {
    code: error instanceof AppError ? error.code : "PIPELINE_FAILED",
    status: error instanceof AppError ? error.status : 500,
    cause: error,
  });
}

export interface DialogueTurn {
  speaker: string;
  items: DialogueLine[];
  text: string;
}

/**
 * 把同一角色连续说的台词合并成一个说话轮次：一次合成拿到完整上下文，
 * 语气连贯；字幕仍按原句切分。每句单独合成会让每句都有句尾收束，
 * 听起来像一板一眼念稿。
 */
export function mergeDialogueTurns(lines: DialogueLine[]): DialogueTurn[] {
  const turns: DialogueTurn[] = [];
  for (const line of lines) {
    const last = turns[turns.length - 1];
    if (last && last.speaker === line.speaker) {
      last.items.push(line);
    } else {
      turns.push({ speaker: line.speaker, items: [line], text: "" });
    }
  }
  for (const turn of turns) {
    turn.text = turn.items
      .map((item) => item.text.trim())
      .map((text, position, all) =>
        position < all.length - 1 ? text.replace(/[。！!？?；;]+$/, "，") : text,
      )
      .join("");
  }
  return turns;
}

interface DialogueSynthesisInput {
  lines: DialogueLine[];
  cast: CastAsset[];
  config: AppConfig;
  logger: Logger;
  jobDir: string;
  index: number;
  ttsProvider: TtsProvider;
  /** 全片统一的说话人→音色表，避免同一角色在不同分镜换声音。 */
  voices?: Map<string, string>;
  signal?: AbortSignal;
}

/** 按当前供应商给说话人分配音色：Edge/OpenAI 用内置音色池，其他供应商用各自的音色目录。 */
function assignVoicesForConfig(
  speakers: string[],
  cast: CastAsset[],
  config: AppConfig,
): Map<string, string> {
  if (config.tts.provider === "edge" || config.tts.provider === "openai") {
    return assignDialogueVoices(
      speakers,
      cast,
      config.tts.voice,
      config.tts.provider === "openai" ? "openai" : "edge",
    );
  }
  return assignDialogueVoicesFromCatalog(speakers, cast, config.tts.voice, catalogVoiceOptions(config.tts));
}

/**
 * 对话模式：按说话人逐句合成，再把几段配音拼成一条音轨。
 * - 每个说话人固定音色（角色库可指定，未指定时按名字稳定分配）；
 * - 字幕按“角色：台词”逐句出现，时间轴按每句真实时长累加；
 * - Edge 以外的供应商不支持切换音色时，仍按对话逐句合成，字幕保留说话人。
 */
async function synthesizeDialogueLines(input: DialogueSynthesisInput): Promise<{
  tts: TtsResult;
  cues: SubtitleCue[];
  lines: Array<DialogueLine & { voice: string; durationSec: number }>;
}> {
  const { lines, cast, config, logger, jobDir, index, ttsProvider, signal } = input;
  // Edge / OpenAI / 百炼 / ElevenLabs 都支持逐角色换音色；只有静音占位不需要。
  const canSwitchVoice = config.tts.provider !== "silent";
  const voices = canSwitchVoice
    ? (input.voices ??
      assignVoicesForConfig(
        [...new Set(lines.map((line) => line.speaker))],
        cast,
        config,
      ))
    : new Map<string, string>();
  // 按“说话轮次”合成：同一个人连续说的几句合并成一段再来配音。
  // 合并后 TTS 能拿到完整上下文，语气连贯，字幕再按原句比例切分。
  const turns = mergeDialogueTurns(lines);

  const providers = new Map<string, TtsProvider>();
  const audioFiles: string[] = [];
  const synthesized: Array<DialogueLine & { voice: string; durationSec: number }> = [];
  const cues: SubtitleCue[] = [];
  const audioDir = path.join(jobDir, "audio");
  await ensureDir(audioDir);
  const silences = new Map<string, string>();
  const silenceFor = async (seconds: number): Promise<string> => {
    const key = seconds.toFixed(2);
    const existing = silences.get(key);
    if (existing) return existing;
    const file = path.join(audioDir, `pause-${key.replace(".", "-")}.mp3`);
    await createSilence(seconds, file);
    silences.set(key, file);
    return file;
  };
  let offset = 0;
  let allCached = true;
  let previousSpeaker: string | undefined;

  for (const [turnIndex, turn] of turns.entries()) {
    if (signal?.aborted) throw new AppError("任务已取消", { code: "ABORTED", status: 499 });
    const voice = voices.get(turn.speaker) ?? config.tts.voice;
    // 语速跟着人物设定微调（年长慢一点、年轻快一点），比全片一个速度自然。
    const description = cast.find((asset) => asset.name === turn.speaker)?.description ?? "";
    const rate = voiceRateFor(description, config.tts.rate);
    const pitch = voicePitchFor(description);
    const volume = voiceVolumeFor(description, turn.text);
    const instructions =
      config.tts.provider === "openai" || config.tts.provider === "elevenlabs"
        ? voiceStyleFor(description, turn.text)
        : undefined;
    let provider = ttsProvider;
    const providerKey = `${voice}|${rate}`;
    if (canSwitchVoice && (voice !== ttsProvider.voice || rate !== config.tts.rate)) {
      provider = providers.get(providerKey) ?? createTtsProvider(
        { ...config, tts: { ...config.tts, voice, rate } },
        config.cacheDir,
        logger,
      );
      providers.set(providerKey, provider);
    }
    // 对白之间留出自然停顿：首次开口短一点，换人说话停久一点。
    // 没有停顿会让配音一句顶一句，听起来像念稿。
    const pause = turnIndex === 0 ? 0.12 : previousSpeaker === turn.speaker ? 0.18 : 0.32;
    if (pause > 0) {
      audioFiles.push(await silenceFor(pause));
      offset += pause;
    }
    previousSpeaker = turn.speaker;
    // 整轮内部再按标点分句合成：一口气念完是“播音腔”的主要来源，
    // 分句后句与句之间才有呼吸，也能按语气单独调快慢高低。
    const planned = await synthesizeSpeechPieces({
      provider,
      text: turn.text,
      base: { rate, pitch, volume },
      silenceFor,
      signal,
    });
    audioFiles.push(...planned.pieces);
    allCached = allCached && planned.cached;

    // 按原句字数比例切分这一轮的总时长，字幕仍按原句出现。
    const weights = turn.items.map((item) => Math.max(1, item.text.replace(/\s/g, "").length));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    let allocated = 0;
    for (const [itemIndex, item] of turn.items.entries()) {
      const isLast = itemIndex === turn.items.length - 1;
      const share = isLast
        ? round3(Math.max(0.05, planned.durationSec - allocated))
        : round3((planned.durationSec * weights[itemIndex]!) / totalWeight);
      const durationSec = Math.max(0.05, share);
      synthesized.push({
        speaker: turn.speaker,
        text: item.text,
        voice: provider.voice,
        durationSec,
      });
      cues.push({
        startSec: round3(offset + allocated),
        endSec: round3(offset + allocated + durationSec),
        text: `${turn.speaker}：${item.text}`,
      });
      allocated += durationSec;
    }
    offset += planned.durationSec;
  }

  const audioPath = path.join(audioDir, `segment-${String(index + 1).padStart(2, "0")}.mp3`);
  await concatAudio(audioFiles, audioPath);
  const voicesUsed = [...new Set(synthesized.map((line) => line.voice))];
  if (canSwitchVoice) {
    const summary = [...voices.entries()]
      .map(([speaker, voice]) => {
        const description = cast.find((asset) => asset.name === speaker)?.description ?? "";
        return `${speaker}=${voice}（语速 ${voiceRateFor(description, config.tts.rate)}）`;
      })
      .join("，");
    logger.info(`分镜 ${index + 1} 角色音色：${summary || "沿用旁白音色"}`);
  }
  return {
    tts: {
      provider: ttsProvider.name,
      voice: voicesUsed.join("、"),
      audioPath,
      durationSec: round3(offset),
      cached: allCached,
    },
    cues: offset > 0 ? cues : [],
    lines: synthesized,
  };
}


/** 脚本没写清分镜出场角色时，用已上传的角色兜底，避免参考图完全没用上。 */
function inferSegmentCast(segment: ScriptSegment, cast: CastAsset[]): CastAsset[] {
  const characters = cast.filter((asset) => asset.kind === "character");
  if (characters.length === 0) return [];
  if (characters.length === 1) return characters;
  const mentioned = characters.filter(
    (asset) => segment.narration.includes(asset.name) || segment.lines?.some((line) => line.speaker.includes(asset.name)),
  );
  return mentioned;
}

export async function runPipeline(options: RunPipelineOptions): Promise<PipelineResult> {
  const { topic, config } = options;
  const logger = options.logger ?? silentLogger;
  const signal = options.signal;
  const normalizedTopic = topic.trim();
  if (!normalizedTopic) {
    throw new AppError("主题不能为空", { code: "INVALID_TOPIC", status: 400 });
  }
  if (normalizedTopic.length > 200) {
    throw new AppError("主题不能超过 200 个字符", { code: "INVALID_TOPIC", status: 400 });
  }
  const story = options.story?.trim() || undefined;
  const styleSuffix = videoStyleSuffix(
    options.visualStyle,
    config.video.width >= config.video.height ? "16:9" : "9:16",
  );

  let currentStage: JobStage = "preflight";
  const report = (progress: JobProgress): void => {
    currentStage = progress.stage;
    try {
      options.onProgress?.(progress);
    } catch {
      // 进度回调失败不影响主流程
    }
  };

  const createdAt = new Date().toISOString();
  const jobId = options.jobId ?? createJobId();
  const jobDir = path.join(config.outputDir, jobId);
  const outputFile = path.join(jobDir, "video.mp4");
  const srtPath = path.join(jobDir, "subtitles.srt");
  const scriptPath = path.join(jobDir, "script.json");
  const resultPath = path.join(jobDir, "result.json");
  const warnings: string[] = [];
  if (config.videoGen.provider === "http" && !config.videoGen.apiKey) {
    warnings.push(
      "AI 画面生成还没有填写 API Key（默认接阿里百炼 Wan），本次已回退素材库；在设置页填写 Key 后才会调用模型。",
    );
  }

  try {
    await ensureDir(jobDir);
    await ensureDir(config.workDir);
    await ensureDir(config.libraryDir);
    await ensureDir(config.castDir);
    await ensureDir(config.cacheDir);

    // 先做本地检查，再调用任何可能产生费用的模型。
    report({ stage: "preflight", percent: 2, message: "检查配置、参考图与运行环境" });
    const castLibrary = options.castLibrary ?? new CastLibrary(config.castDir, logger);
    const allCast = await castLibrary.list();
    const pack=options.lookId?await frozen(config.castDir,options.lookId):undefined;
    const selected=selectCastAssets(allCast,options.castIds);
    const cast=pack?[...pack.assets,...selected.filter(a=>a.kind==="prop")]:selected;
    const castCheckpoint=path.join(jobDir,"production-cast.json");
    const castStamp=()=>JSON.stringify(cast.map(a=>[a.id,a.updatedAt,a.name,a.imageFile,a.description]));
    if(options.control?.revision&&await fs.readFile(castCheckpoint,"utf8")!==castStamp())
      throw new Error("角色或定妆设定已改变，已停止提交，请核对原任务");
    if(options.control&&!options.control.revision)await fs.writeFile(castCheckpoint,castStamp());
    const portraits:Record<string,string>={};
    const sources=path.join(jobDir,"sources");
    await fs.mkdir(sources,{recursive:true});
    for(const [i,actor] of cast.entries()){
      if(!actor.imageFile)continue;
      const src=path.resolve(config.castDir,actor.imageFile),ext=path.extname(src).toLowerCase();
      if(!src.startsWith(path.resolve(config.castDir)+path.sep)||![".png",".jpg",".jpeg",".webp"].includes(ext))continue;
      const rel="sources/look-"+i+ext;
      if(options.control?.revision){
        if(!(await fs.readFile(src)).equals(await fs.readFile(path.join(jobDir,rel))))
          throw new Error(actor.name+" 的参考图已改变，未提交新镜头");
        portraits[actor.id]=rel;continue;
      }
      try{await fs.copyFile(src,path.join(jobDir,rel));portraits[actor.id]=rel}
      catch{warnings.push(actor.name+" 的定妆图未保存，后期请核对角色库")}
    }
    const tail=options.tailId?assetPath(config.castDir,options.tailId,"tail.jpg"):undefined;
    if((pack||tail)&&!options.publicMediaUrl)throw new Error("连续性素材缺少签名地址");
    await preflightVideoJob({
      config,
      topic: normalizedTopic,
      story,
      castAssets: cast,
      options: { castIds: options.castIds, videoGenEnabled: isAiVideoEnabled(config.videoGen) },
      logger,
    });
    throwIfAborted(signal);

    report({
      stage: "script",
      percent: 5,
      message: options.script ? "使用修改后的脚本" : "读取素材库并生成脚本",
    });
    const library = options.library ?? new MaterialLibrary(config.libraryDir, logger);
    const materials = (await library.list()).filter(m=>!options.materialIds?.length||options.materialIds.includes(m.id));
    const characterFrames=new Map<number,{path:string;asset:CastAsset}>();
    const boards=new Map<number,{file:string,url?:string}>();
    for(const [i,s] of (options.script?.segments||[]).entries()){
      if(!s.boardId&&!s.boardCastId)continue;
      let source:string;
      if(s.boardCastId){
        const asset=cast.find(c=>c.id===s.boardCastId);
        if(!asset?.imageFile)throw new Error("镜 "+(i+1)+" 的参考图不可用，请检查角色选择、定妆版本和参考图");
        source=path.join(config.castDir,asset.imageFile);
        characterFrames.set(i,{path:source,asset});
      }else{
        const image=materials.find(m=>m.id===s.boardId&&m.type==="image");
        if(!image)throw new Error("分镜图已移除，请重新绑定");
        source=path.join(config.libraryDir,image.file);
      }
      if(isAiVideoEnabled(config.videoGen)&&!(i===0&&tail)){
        const file=path.join(config.castDir,"storyboards",jobId,i+path.extname(source));
        const local=supportsLocalBoard(config.videoGen);
        const url=local?undefined:options.publicMediaUrl?.(file);
        if(!local&&!url?.startsWith("https://"))throw new Error("AI 分镜首帧需要公网 HTTPS 素材地址");
        await fs.mkdir(path.dirname(file),{recursive:true});
        await fs.copyFile(source,file);
        boards.set(i,{file,url});
      }
    }
    const reused=new Map<number,GeneratedClip>();
    const keyFor=(i:number)=>trialKey(config,normalizedTopic,options.visualStyle,options.script!.segments[i],options.trial?.index??i,cast,boards.get(i)?.file);
    for(const [key,id] of Object.entries(options.reuse??{})){
      const i=Number(key);
      reused.set(i,await reuseTrial(config.outputDir,id,await keyFor(i),jobDir,i));
    }
    const scriptProvider = options.scriptProvider ?? createScriptProvider(config, logger);
    const scriptRequest = {
      topic: normalizedTopic,
      targetDurationSec: config.script.targetDurationSec,
      maxSegments: config.script.maxSegments,
      availableTags: materialTagPool(materials),
      ...(story ? { story } : {}),
      ...(options.dialogue ? { dialogue: true } : {}),
      ...(options.visualStyle ? { visualStyle: options.visualStyle } : {}),
      ...(options.durationAuto ? { durationAuto: true } : {}),
      ...(options.segmentsAuto ? { segmentsAuto: true } : {}),
      ...(cast.length > 0 ? { cast: castPromptInput(cast) } : {}),
    };
    let script;
    if(options.control?.revision&&options.script){
      script=structuredClone(options.script);
    }else if (options.script) {
      // 预览页允许直接改标题、台词和画面描述；用户点生成后按改过的版本成片，不再二次创作。
      script = normalizeDraftScript(options.script);
      logger.info(`使用用户在预览中修改的脚本：${script.title}（${script.segments.length} 段）`);
    } else
    try {
      script = await scriptProvider.generate(scriptRequest, signal);
    } catch (error) {
      // 模型把同一句台词复制了好几遍时，去掉重复只剩一镜、没法成片。
      // 与其让用户重试，这里自动再要一次脚本，并明确要求别再重复台词。
      if (!(error instanceof AppError) || error.code !== "SCRIPT_DUPLICATED") throw error;
      logger.warn(`脚本重复度过高，自动重新生成一次：${error.message}`);
      report({
        stage: "script",
        percent: 8,
        message: "脚本重复度过高，正在重新生成剧本",
      });
      script = await scriptProvider.generate(
        {
          ...scriptRequest,
          story: `${story ? `${story}\n\n` : ""}注意：上一次生成把同一句台词/旁白重复写了好几次，这次每个分镜的内容必须互不相同，按剧情推进。`,
        },
        signal,
      );
    }
    throwIfAborted(signal);
    if (story && script.provider === "offline") {
      warnings.push(
        "当前使用离线脚本模板，剧本/大纲没有参与分镜生成；配置脚本模型后可严格按剧本生成。",
      );
    }
    if (script.droppedSegments && script.droppedSegments > 0) {
      warnings.push(
        `脚本里有 ${script.droppedSegments} 个内容重复的分镜已自动去掉（台词/旁白相同），避免成片出现同一镜头反复播放。`,
      );
      logger.warn(`脚本去重：丢掉 ${script.droppedSegments} 个重复分镜`);
    }
    // 自动时长和预览展示都按正常口播语速估算；真正成片仍以 TTS/画面模型返回的时长为准。
    script = withEstimatedDurations(script, config.tts.rate);
    await writeJsonFile(scriptPath, script);
    await writeJsonFile(path.join(jobDir,"checkpoint-v2.json"),{jobId});
    logger.info(`脚本已生成：${script.title}（${script.segments.length} 段）`);
    report({
      stage: "script",
      percent: 15,
      message: `脚本已生成，素材库共 ${materials.length} 条`,
    });

    // 配音总开关：关闭后不调用任何 TTS，改由画面模型在生成视频时直接产出同期声。
    const useTts = config.tts.enabled;
    const ttsProvider = useTts
      ? (options.ttsProvider ?? createTtsProvider(config, config.cacheDir, logger))
      : null;
    // 先按整条脚本收集说话人，一次性分配音色：同一角色跨分镜也保持同一个声音。
    const allSpeakers = useTts
      ? [...new Set(script.segments.flatMap((segment) => (segment.lines ?? []).map((line) => line.speaker)))]
      : [];
    const dialogueVoices = useTts ? assignVoicesForConfig(allSpeakers, cast, config) : new Map<string, string>();
    const plans: SegmentPlan[] = [];
    const control=options.control;
    const audioCheckpoint=path.join(jobDir,"production-audio.json");
    const savedAudio:SegmentPlan[]|undefined=control?.revision && useTts
      ? JSON.parse(await fs.readFile(audioCheckpoint,"utf8")) : undefined;
    let cursor = 0;
    const totalSegments = script.segments.length;
    // 自动时长没有固定目标：用脚本台词估算出的总时长作为无 TTS 时的分镜时长兜底。
    const targetDurationSec = options.durationAuto
      ? Math.max(5, Math.round(script.estimatedDurationSec ?? config.script.targetDurationSec))
      : config.script.targetDurationSec;

    for (let index = 0; index < totalSegments; index += 1) {
      throwIfAborted(signal);
      const segment = script.segments[index]!;

      if(savedAudio){
        const prior=savedAudio[index];
        if(!prior?.tts.audioPath||prior.segment.narration!==segment.narration)throw new Error("原配音记录不匹配，未重新调用模型");
        await fs.access(prior.tts.audioPath);
        plans.push({...prior,segment});
        cursor=round3(cursor+prior.durationSec);
        continue;
      }
      if (!useTts) {
        // 不配音：分镜时长先按脚本提示/总时长均分，画面生成后再以模型返回的真实时长为准。
        const explicitCast = resolveCastNames(segment.cast, cast);
        const inferredCast = explicitCast.length > 0 ? [] : inferSegmentCast(segment, cast);
        if (inferredCast.length > 0) {
          warnings.push(
            `分镜 ${index + 1} 的脚本没有标明出场角色，已按角色库代入「${inferredCast.map((item) => item.name).join("、")}」。`,
          );
        }
        const hint =
          options.trial?.seconds ?? segment.seam?.beat ?? segment.durationHintSec ??
          Math.ceil(targetDurationSec / Math.max(1, totalSegments));
        const durationSec = round3(Math.max(config.video.minSegmentSec, Math.min(10, hint)));
        const nativeTts: TtsResult = {
          provider: "silent",
          voice: segment.motionOnly?"无声动作":"画面模型同期声",
          audioPath: "",
          durationSec,
          sentences: [],
          cached: false,
        };
        plans.push({
          index,
          segment,
          material: null,
          cast: explicitCast.length > 0 ? explicitCast : inferredCast,
          tts: nativeTts,
          durationSec,
          cues: [],
          startSec: round3(cursor),
        });
        cursor = round3(cursor + durationSec);
        report({
          stage: "tts",
          percent: Math.round(15 + ((index + 1) / totalSegments) * 35),
          message: segment.motionOnly?"正在安排动作时长":`分镜 ${index + 1}/${totalSegments} 由画面模型生成同期声`,
        });
        continue;
      }
      if (!ttsProvider) {
        throw new AppError("配音模块已启用但供应商未创建", { code: "CONFIG_INVALID" });
      }

      const dialogueLines = segment.lines ?? [];
      let tts: TtsResult;
      let cues: SubtitleCue[];
      let lineResults: SegmentPlan["lines"];
      if (dialogueLines.length > 0) {
        const synthesized = await synthesizeDialogueLines({
          lines: dialogueLines,
          cast,
          config,
          logger,
          jobDir,
          index,
          ttsProvider,
          voices: dialogueVoices,
          signal,
        });
        tts = synthesized.tts;
        cues = synthesized.cues;
        lineResults = synthesized.lines;
      } else {
        const cacheKey = sha256(
          [
            config.tts.provider,
            config.tts.model,
            config.tts.voice,
            String(config.tts.rate),
            segment.narration,
          ].join("|"),
        ).slice(0, 40);
        // 旁白也按标点分句、句间停顿，避免整段一口气念到底。
        const narrationDir = path.join(jobDir, "audio");
        await ensureDir(narrationDir);
        const narrationSilences = new Map<string, string>();
        const natural = await synthesizeNaturalSpeech({
          provider: ttsProvider,
          text: segment.narration,
          base: { rate: config.tts.rate, pitch: "0Hz", volume: 0 },
          silenceFor: async (seconds) => {
            const key = seconds.toFixed(2);
            const existing = narrationSilences.get(key);
            if (existing) return existing;
            const file = path.join(narrationDir, `pause-${key.replace(".", "-")}.mp3`);
            await createSilence(seconds, file);
            narrationSilences.set(key, file);
            return file;
          },
          outputFile: path.join(narrationDir, `narration-${String(index + 1).padStart(2, "0")}-${cacheKey}.mp3`),
          signal,
        });
        tts = {
          provider: ttsProvider.name,
          voice: ttsProvider.voice,
          audioPath: natural.audioPath,
          durationSec: natural.durationSec,
          sentences: estimateSentences(segment.narration, natural.durationSec),
          cached: natural.cached,
        };
        cues = buildSubtitleCues({
          narration: segment.narration,
          sentences: tts.sentences,
          audioDurationSec: tts.durationSec,
          style: config.subtitles,
        });
      }
      // 人声后期：TTS 直出的是干声，又小又飘，贴在画面上像有人在旁边念稿。
      // 统一做去喷麦、压缩、轻微房间感与 EBU R128 响度归一，让它像成片里的一条人声。
      if (tts.provider !== "silent") {
        const target = path.join(jobDir, "audio", `segment-${String(index + 1).padStart(2, "0")}-voice.mp3`);
        try {
          const mastered = await masterVoiceTrack(tts.audioPath, masteredVoicePath(target));
          if (mastered.durationSec > 0 && tts.durationSec > 0) {
            const ratio = mastered.durationSec / tts.durationSec;
            if (Math.abs(ratio - 1) > 0.001) {
              // 响度归一会让音轨长度轻微变化，字幕时间轴按同一比例跟着缩放。
              cues = cues.map((cue) => ({
                ...cue,
                startSec: round3(cue.startSec * ratio),
                endSec: round3(cue.endSec * ratio),
              }));
            }
          }
          tts = {
            ...tts,
            audioPath: mastered.file,
            durationSec: mastered.durationSec > 0 ? mastered.durationSec : tts.durationSec,
          };
        } catch (error) {
          warnings.push(`分镜 ${index + 1} 人声后期处理失败，已使用原始配音：${toErrorMessage(error)}`);
          logger.warn(`分镜 ${index + 1} 人声后期处理失败：${toErrorMessage(error)}`);
        }
      }
      if (useTts && config.tts.provider !== "silent" && tts.provider === "silent") {
        warnings.push(`分镜 ${index + 1} 配音失败，已回退为静音占位（详见服务日志）。`);
      }
      const durationSec = round3(
        Math.max(tts.durationSec + config.video.tailPaddingSec, config.video.minSegmentSec,segment.seam?.beat??0),
      );
      const explicitCast = resolveCastNames(segment.cast, cast);
      const inferredCast = explicitCast.length > 0 ? [] : inferSegmentCast(segment, cast);
      if (inferredCast.length > 0) {
        logger.info(
          `分镜 ${index + 1} 脚本没有写角色名，按已上传角色代入：${inferredCast.map((item) => item.name).join("、")}`,
        );
        warnings.push(
          `分镜 ${index + 1} 的脚本没有标明出场角色，已按角色库代入「${inferredCast.map((item) => item.name).join("、")}」；如需换人请在脚本里写明角色名。`,
        );
      }
      plans.push({
        index,
        segment,
        material: null,
        cast: explicitCast.length > 0 ? explicitCast : inferredCast,
        tts,
        durationSec,
        cues,
        ...(lineResults ? { lines: lineResults } : {}),
        startSec: round3(cursor),
      });
      cursor = round3(cursor + durationSec);
      report({
        stage: "tts",
        percent: Math.round(15 + ((index + 1) / totalSegments) * 35),
        message: `配音 ${index + 1}/${totalSegments} 完成（${durationSec.toFixed(1)}s）`,
      });
    }

    throwIfAborted(signal);
    if(control&&useTts&&!savedAudio){
      const snapshot=structuredClone(plans);
      for(const plan of snapshot){
        const file=path.join(sources,"voice-"+plan.index+path.extname(plan.tts.audioPath));
        await fs.copyFile(plan.tts.audioPath,file);
        plan.tts.audioPath=file;
      }
      await writeJsonFile(audioCheckpoint,snapshot);
    }
    const boundary=()=>{
      if(control?.requested)throw new ProductionPaused(script);
    };
    const videoGen =
      options.videoGenProvider === undefined
        ? createVideoGenProvider(config, logger)
        : options.videoGenProvider;
    if (!useTts && !videoGen) {
      warnings.push(
        "配音模块已关闭，但本次没有启用 AI 画面生成，成片将没有角色台词声音；请同时启用画面生成（需模型支持音频），或重新打开配音模块。",
      );
    }
    const videoChannel = videoGenChannelOption(config.videoGen.channel);
    const needsPublicImages = videoChannel?.referenceImagesSupported === false;
    // 优先用设置页显式配置的公网素材地址；没配置时用创建任务请求的公网
    // Host 自动生成签名链接。这样用户只选渠道和角色也能图生视频。
    const explicitPublicImages = needsPublicImages && hasPublicAssetBase(config.videoGen);
    const signedPublicImages =
      needsPublicImages && !explicitPublicImages && Boolean(options.publicMediaUrl);
    const publicImagesReady = explicitPublicImages || signedPublicImages;
    const referenceImagesSupported = !needsPublicImages || publicImagesReady;
    const castCharacters = cast.filter((asset) => asset.kind === "character");
    const plansWithCast = plans.filter((plan) => plan.cast.some((asset) => asset.kind === "character"));
    if (!videoGen && castCharacters.length > 0) {
      warnings.push(
        `角色库里已有 ${castCharacters.length} 个角色，但没有启用 AI 画面生成，成片只会用素材/背景，不会出现角色形象；在设置里配置 AI 画面模型后才会用角色参考图。`,
      );
    } else if (videoGen && castCharacters.length > 0 && plansWithCast.length === 0) {
      warnings.push(
        "脚本没有任何分镜引用角色库，已上传的角色形象不会出现在成片里；请在剧本里写明角色名，或重新生成脚本。",
      );
    }
    const usedIds = new Set<string>();
    for (let index = 0; index < plans.length; index += 1) {
      throwIfAborted(signal);
      boundary();
      const plan = plans[index]!;
      let fallbackReason: string | undefined;
      if (videoGen) {
        report({
          stage: "videogen",
          percent: Math.round(50 + (index / plans.length) * 14),
          message: `AI 生成画面 ${index + 1}/${plans.length}${plan.cast.length > 0 ? `（${plan.cast.map((item) => item.name).join("、")}）` : ""}`,
        });
        if(pack){
          const actors=plan.cast.filter(a=>a.kind==="character");
          plan.cast=[...(actors.length?actors:pack.assets),...plan.cast.filter(a=>a.kind==="prop")];
        }
        const boardActor=characterFrames.get(index)?.asset;
        if(boardActor && !plan.cast.some(c=>c.id===boardActor.id)) plan.cast.unshift(boardActor);
        const lock=config.videoGen.channel==="airongce-seedance" && !(tail && index===0) && plan.cast.some(c=>c.kind==="character");
        const missing=plan.cast.find(c=>c.kind==="character"&&!c.imageFile);
        if(lock && missing) throw new Error(missing.name+" 缺少定妆图，请补图后再生成");
        // Keep reference slots stable across dialogue order and later regeneration.
        if(lock)plan.cast=[...plan.cast].sort((a,b)=>cast.findIndex(c=>c.id===a.id)-cast.findIndex(c=>c.id===b.id));
        const references = !lock && (boards.has(index)||tail && index===0) ? [] : lock || referenceImagesSupported
          ? plan.cast
              .filter((asset) => asset.imageFile)
              .map((asset) => {
                const localFile = path.join(config.castDir, asset.imageFile!);
                const url = pack ? options.publicMediaUrl?.(localFile) : needsPublicImages
                  ? explicitPublicImages
                    ? publicCastImageUrl(config.videoGen, asset.id)
                    : options.publicMediaUrl?.(localFile)
                  : undefined;
                return {
                  role: asset.kind,
                  name: asset.name,
                  file: localFile,
                  ...(url ? { url } : {}),
                };
              })
          : [];
        const primary = references.find((reference) => reference.role === "character") ?? references[0];
        // Use the last visible frame, not the end of a longer model clip.
        const prior=plans[index-1];
        let relay: {file:string;url?:string}|undefined;
        const matchAction=plan.segment.seam?.mode==="action";
        const matchSpace=plan.segment.seam?.mode==="cut" && !!plan.segment.seam.space && !!plan.segment.scene
          && prior?.segment.scene===plan.segment.scene;
        if((matchAction || (matchSpace && lock)) && prior?.generated && !boards.has(index)
          && !reused.has(index) && !options.trial && config.videoGen.channel==="airongce-seedance"
          && (lock || !references.length)
          && (!lock || (references.every(r=>r.url?.startsWith("https://")) && references.length<(/h3/i.test(config.videoGen.model)?9:4)))) {
          const file=path.join(config.castDir,"storyboards",jobId,"relay-"+index+".jpg");
          const url=options.publicMediaUrl?.(file);
          if(url?.startsWith("https://") || (!lock && supportsLocalBoard(config.videoGen))){
            const measured=(await probeMedia(prior.generated.file)).durationSec||prior.generated.durationSec;
            const visible=useTts?Math.min(prior.durationSec,measured):measured;
            if(await relayFrame(prior.generated.file,file,visible)){
              relay={file,url:url?.startsWith("https://")?url:undefined};
              if(lock)references.push({...relay,role:"prop",name:matchAction?"上一镜结束画面":"场景布局参考"});
            }else warnings.push("镜 "+(index+1)+" 未找到明亮可用的接续帧");
          }
        }
        if(plan.segment.seam?.mode==="action" && !relay)warnings.push("镜 "+(index+1)+" 保留角色或指定首帧，按文字接续动作，未使用上镜尾帧");
        const firstFrame = relay??boards.get(index)??(tail && index===0 ? {file:tail,url:options.publicMediaUrl?.(tail)} : referenceImagesSupported && index === 0 ? primary : undefined);
        if(reused.has(index)){
          if(plan.segment.seam?.mode==="action")warnings.push("镜 "+(index+1)+" 复用试片，未重新接续前镜尾帧");
          plan.generated=reused.get(index);
          plan.imageToVideo=Boolean(lock || firstFrame);
          logger.info("复用试片，跳过镜 "+(index+1)+" 的视频生成");
          continue;
        }
        const sceneBoard=boards.get(index);
        if(lock && sceneBoard && !boardActor && sceneBoard.url) {
          references.push({...sceneBoard,name:"分镜构图",role:"prop"});
        }
        const binding=lock ? await actorInput(config.videoGen,references,path.join(jobDir,"generated","refs-"+index)) : undefined;
        const originalIndex=options.trial?.index??index;
        const previous = plans[index - 1];
        const sameScene = previous && previous.segment.scene === plan.segment.scene;
        const sameShot = options.trial?originalIndex>0&&options.trial.previousShot===plan.segment.shot:previous && previous.segment.shot === plan.segment.shot;
        const variation =
          plan.segment.seam || plan.segment.presenter || plan.segment.motionOnly ? undefined : previous && sameScene && sameShot
            ? SHOT_VARIATIONS[originalIndex % SHOT_VARIATIONS.length]
            : sameShot
              ? SHOT_VARIATIONS[originalIndex % SHOT_VARIATIONS.length]
              : undefined;
        if (variation) {
          warnings.push(
            `分镜 ${index} 与 ${index + 1} 的场景/镜头描述相同，已自动改用「${variation}」构图，避免生成重复画面。`,
          );
        }
        const basePrompt = buildShotPrompt({
          topic: normalizedTopic,
          index: originalIndex + 1,
          total: options.trial?.total??plans.length,
          segment: plan.segment,
          cast: plan.cast,
          ...(variation ? { variation } : {}),
          ...(useTts || plan.segment.motionOnly ? {} : { nativeAudio: true }),
          styleSuffix,
        });
        const correction=control?.changes[index+1]?.note;
        const shotPrompt=[basePrompt,correction?"本镜画面调整（优先执行，不朗读）："+correction:"",direction(plan.segment),relay&&matchSpace?"最后一张仅用于延续场景陈设、光线及轴线，按本镜要求改变机位。":relay?(lock?"最后一张参考为上一镜结束画面，延续其动作。":"从上镜末帧继续动作，避免停顿。"):"",binding?.instruction,pack?"保持角色脸型、五官、发型和服装颜色款式一致，未出场角色不要入画。"+pack.notes:"",
          tail&&index===0?"从上一集最后一帧自然延续人物位置、动作和光线，不复制字幕。":""].filter(Boolean).join("\n");
        plan.shotPrompt = shotPrompt;
        logger.info(
          `分镜 ${index + 1}/${plans.length} 画面提示词：${shotPrompt.split("\n")[1] ?? shotPrompt.slice(0, 40)}`,
        );
        try {
          boundary();
          const generated: GeneratedClip = await generateOnce(videoGen,
            {
              prompt: shotPrompt,
              // 生成片段要覆盖整个分镜：按分镜时长申请，最多 10 秒（平台单段上限），
              // 不足时渲染阶段定格补帧，避免循环同一段画面。
              durationSec: Math.min(10, Math.max(config.videoGen.clipDurationSec, Math.ceil(plan.durationSec))),
              ...(binding?.input ?? {
              ...(firstFrame ? { image: firstFrame.file } : {}),
              ...(firstFrame?.url ? { imageUrl: firstFrame.url } : {}),
              ...(references.length > 0 ? { references } : {}),
              }),
              // 配音关闭时要求 Seedance 直接产出同期声；开启时由 TTS 提供音轨。
              generateAudio: !useTts && !plan.segment.motionOnly,
            },
            checkpointDir(path.join(jobDir,"generated"),control,index+1), index+1,
            signal,boundary,
          );
          if(options.trial)await saveTrial(jobDir,await keyFor(index),generated);
          plan.generated = generated;
          plan.imageToVideo = Boolean(binding || firstFrame);
          if(control&&!control.ready.includes(index+1)){
            control.ready.push(index+1);
            if(control.step)control.requested=true;
          }
          boundary();
        } catch (error) {
          if (signal?.aborted || error instanceof ProductionPaused) throw error;
          if (config.videoGen.channel==="airongce-seedance" || relay || lock || options.trial || plan.segment.presenter || pack || (tail&&index===0) || error instanceof ReconcileRequired || !config.videoGen.fallbackToMaterials) throw error;
          fallbackReason = toErrorMessage(error);
          logger.warn(`分镜 ${index + 1} AI 画面生成失败，回退素材匹配：${fallbackReason}`);
        }
      }
      if (!plan.generated) {
        const actor=characterFrames.get(index)?.asset;
        const material = actor ? {id:actor.id,title:actor.name,type:"image" as const,file:actor.imageFile!,tags:[actor.name],sizeBytes:actor.sizeBytes||0,addedAt:actor.createdAt} : materials.find(m=>m.id===plan.segment.boardId)??matchMaterial(plan.segment, materials, {
          allowUnmatched: config.materials.allowUnmatched,
          usedIds,
        });
        if (material) usedIds.add(material.id);
        plan.material = material;
        if (fallbackReason) {
          warnings.push(
            `分镜 ${index + 1} AI 画面生成失败，已回退${material ? "素材库" : "渐变背景"}：${fallbackReason}`,
          );
        }
      }
    }
    boundary();
    if(control)control.closed=true;
    // 平台偶尔对不同分镜返回同一条视频；这里按文件内容对比，发现重复就明确告警，
    // 免得成片里"同一个分镜出现了两次"却查不出原因。
    const clipOwners = new Map<string, number>();
    for (const plan of plans) {
      if (!plan.generated?.file) continue;
      try {
        const digest = sha256((await fs.readFile(plan.generated.file)).toString("base64"));
        const owner = clipOwners.get(digest);
        if (owner) {
          warnings.push(
            `分镜 ${owner} 与分镜 ${plan.index + 1} 拿到的是同一条生成视频，建议对这两镜换提示词或重新生成。`,
          );
          logger.warn(`分镜 ${owner} 与分镜 ${plan.index + 1} 生成视频内容完全一致：${plan.generated.file}`);
        } else {
          clipOwners.set(digest, plan.index + 1);
        }
      } catch (error) {
        logger.warn(`对比分镜 ${plan.index + 1} 生成视频失败：${toErrorMessage(error)}`);
      }
    }

    if (!useTts) {
      // 画面模型生成的片段就是最终时长和音轨来源：以真实时长重排本镜字幕。
      let clipsWithoutAudio = 0;
      for (const plan of plans) {
        if(plan.segment.presenter){
          if(!plan.generated?.file || !(await probeMedia(plan.generated.file)).hasAudio)
            throw new Error("口播镜头 "+plan.segment.id+" 缺少同期声音轨，请开启配音或更换支持声音的视频模型");
        }
        if (plan.generated?.file) {
          try {
            const clip = await probeMedia(plan.generated.file);
            if (clip.durationSec && clip.durationSec > 0) {
              plan.durationSec = round3(Math.max(config.video.minSegmentSec, clip.durationSec));
              plan.tts = { ...plan.tts, durationSec: plan.durationSec };
            }
            if (!clip.hasAudio&&!plan.segment.motionOnly) clipsWithoutAudio += 1;
          } catch {
            // 读不出时长就沿用脚本估算时长
          }
        } else {
          clipsWithoutAudio += 1;
        }
        plan.cues = plan.segment.motionOnly?[]:nativeAudioCues(plan.segment, plan.durationSec, config);
      }
      if (clipsWithoutAudio > 0) {
        warnings.push(
          `配音模块已关闭，但有 ${clipsWithoutAudio} 个分镜的画面没有音轨，这些分镜会以静音呈现；请确认画面模型支持音频，或重新打开配音模块。`,
        );
      }
      let nativeCursor = 0;
      for (const plan of plans) {
        plan.startSec = round3(nativeCursor);
        nativeCursor = round3(nativeCursor + plan.durationSec);
      }
    }

    report({
      stage: "materials",
      percent: 65,
      message: videoGen ? "画面准备完成" : "素材匹配完成",
    });

    throwIfAborted(signal);
    // 设置里的总开关优先：关闭后即使供应商/Key 都配好，也完全不调用口型同步。
    const lipsyncProvider = !config.lipsync.enabled
      ? null
      : options.lipsyncProvider === undefined
        ? createLipsyncProvider(config.lipsync, logger)
        : options.lipsyncProvider;
    if (config.lipsync.provider === "dashscope" && !config.lipsync.apiKey) {
      warnings.push("口型同步已选择百炼 VideoRetalk，但还没有填写 API Key，本次跳过口型同步。");
    }
    if (!useTts && lipsyncProvider) {
      warnings.push("配音模块已关闭，角色声音由画面模型生成，已自动跳过额外的口型同步。");
    }
    if (lipsyncProvider && useTts) {
      warnings.push(
        "口型同步会按成片时长计费（百炼 VideoRetalk 0.08 元/秒），且只在分镜含台词、画面有人物时生效。",
      );
    }
    const rendered: string[] = [];
    const renderedHashes = new Map<string, number>();
    const duplicatedSegments: string[] = [];
    const lipsyncStats = { synced: 0, skipped: 0, failed: 0 };
    const layers=new Map<number,{cleanFile:string;voiceFile?:string;burned:boolean}>();
    const segmentLipsync = new Map<number, "synced" | "unsynced" | "skipped">();
    const renderBase = videoGen ? 65 : 50;
    for (let index = 0; index < plans.length; index += 1) {
      throwIfAborted(signal);
      const plan = plans[index]!;
      report({
        stage: "render",
        percent: Math.round(renderBase + (index / plans.length) * (88 - renderBase)),
        message: `剪辑分镜 ${index + 1}/${plans.length}`,
      });
      const willSync =
        useTts &&
        Boolean(lipsyncProvider) &&
        Boolean(plan.lines && plan.lines.length > 0) &&
        plan.durationSec > 2 &&
        plan.durationSec < 120 &&
        plan.cast.some((asset) => asset.kind === "character");
      const result = await renderSegment({
        index: plan.index + 1,
        segment: plan.segment,
        nextSeam:plans[plan.index+1]?.segment.seam,
        material: plan.material,
        materialPath: plan.generated?.file??characterFrames.get(index)?.path,
        tts: plan.tts,
        durationSec: plan.durationSec,
        cues: plan.cues,
        config,
        jobDir,
        topic: normalizedTopic,
        logger,
        // 口型同步会把整帧重新生成，先不烧字幕，同步后再补，避免文字被模型重绘。
        burnSubtitles:false,
        ...(useTts ? {} : { keepSourceAudio: true }),
      });
      let segmentFile = result.file;
      // 口型结果按分镜序号记录，供 result.json 展示。
      const syncable = willSync;
      if (syncable && lipsyncProvider) {
        report({
          stage: "lipsync",
          percent: Math.round(renderBase + ((index + 0.5) / plans.length) * (88 - renderBase)),
          message: `对口型 ${index + 1}/${plans.length}`,
        });
        try {
          const synced = await lipsyncProvider.sync(
            { videoFile: result.file, audioFile: plan.tts.audioPath },
            jobDir,
            signal,
          );
          segmentFile = synced.file;
          lipsyncStats.synced += 1;
          // VideoRetalk 会按音频扩展/截断画面，字幕与后续分镜起点必须按真实时长重算。
          const syncedProbe = await probeMedia(segmentFile);
          const syncedDuration = round3(Math.max(syncedProbe.durationSec ?? plan.durationSec, 0.1));
          if (Math.abs(syncedDuration - plan.durationSec) > 0.05) {
            logger.info(
              `分镜 ${index + 1} 口型同步后时长 ${plan.durationSec.toFixed(2)}s → ${syncedDuration.toFixed(2)}s，已按新时长重排字幕与后续分镜`,
            );
            plan.durationSec = syncedDuration;
          }
          logger.info(`分镜 ${index + 1} 口型已同步（${synced.model}）`);
        } catch (error) {
          if (!config.lipsync.fallbackToUnsynced) throw error;
          lipsyncStats.failed += 1;
          warnings.push(
            `分镜 ${index + 1} 口型同步失败，已保留未对口型的片段：${toErrorMessage(error)}`,
          );
          logger.warn(`分镜 ${index + 1} 口型同步失败，回退未对口型画面：${toErrorMessage(error)}`);
        }
      } else if (lipsyncProvider && plan.lines?.length) {
        lipsyncStats.skipped += 1;
      }
      if (lipsyncProvider && plan.lines?.length) {
        segmentLipsync.set(
          plan.index,
          segmentFile === result.file ? (syncable ? "unsynced" : "skipped") : "synced",
        );
      }
      const cleanFile=path.relative(jobDir,segmentFile).split(path.sep).join("/");
      const voiceFile="sources/audio-"+index+".m4a";
      let savedAudio=false;
      try{
        await runFfmpeg(["-y","-v","error","-i",segmentFile,"-vn","-c:a","aac",path.join(jobDir,voiceFile)]);
        savedAudio=true;
      }catch{warnings.push("镜 "+(index+1)+" 无法单独保存音轨")}
      segmentFile=await burnSegmentSubtitles({index:index+1,file:segmentFile,cues:plan.cues,config,logger,
        outputDir:path.join(jobDir,"segments","seg-"+String(index+1).padStart(2,"0"))});
      layers.set(index,{cleanFile,burned:config.subtitles.enabled&&!!plan.cues.length,...(savedAudio?{voiceFile}:{})});
      const digest = sha256((await fs.readFile(segmentFile)).toString("base64"));
      const previous = renderedHashes.get(digest);
      if (previous !== undefined) {
        duplicatedSegments.push(`分镜 ${previous} 与分镜 ${index + 1}`);
      } else {
        renderedHashes.set(digest, index + 1);
      }
      plan.renderedSha256 = digest;
      plan.renderedFile = path.relative(jobDir, segmentFile).split(path.sep).join("/");
      rendered.push(segmentFile);
    }

    // 口型同步可能改变分镜时长：按最终时长重排起点，保证 SRT 与画面一致。
    let finalCursor = 0;
    for (const plan of plans) {
      plan.startSec = round3(finalCursor);
      finalCursor = round3(finalCursor + plan.durationSec);
    }

    throwIfAborted(signal);
    report({ stage: "concat", percent: 88, message: "拼接成片" });
    const finalDuration = await concatSegments({
      segmentFiles: rendered,
      outputFile,
      jobDir,
      config,
      logger,
    });
    throwIfAborted(signal);

    let posterPath: string | undefined;
    try {
      const candidate = path.join(jobDir, "poster.jpg");
      await extractPoster(outputFile, candidate);
      posterPath = candidate;
    } catch (error) {
      logger.warn(`生成播放器封面失败（不影响成片）：${toErrorMessage(error)}`);
    }

    const srtCues = plans.flatMap((plan) =>
      plan.cues.map((cue) => ({ ...cue, startOffsetSec: plan.startSec })),
    );
    await fs.writeFile(srtPath, renderSrt(srtCues), "utf8");

    const videoProbe = await probeMedia(outputFile);
    // 拼接校验：每个分镜的渲染文件都必须进入成片，且成片时长要与分镜合计一致。
    const expectedDurationSec = round3(finalCursor);
    const actualDurationSec = round3(videoProbe.durationSec ?? finalDuration);
    const durationTolerance = Math.max(1, expectedDurationSec * 0.05);
    const assemblyIncluded = rendered.length === plans.length;
    if (!assemblyIncluded) {
      warnings.push(
        `拼接校验失败：共 ${plans.length} 个分镜，只有 ${rendered.length} 段进入成片，请查看任务详情。`,
      );
    }
    if (Math.abs(actualDurationSec - expectedDurationSec) > durationTolerance) {
      warnings.push(
        `拼接校验：成片实际 ${actualDurationSec.toFixed(2)}s，分镜合计 ${expectedDurationSec.toFixed(2)}s，差异较大；可能有分镜未拼入或被重复拼接。`,
      );
    }
    if (duplicatedSegments.length > 0) {
      warnings.push(
        `拼接前发现重复画面：${duplicatedSegments.join("、")} 的渲染结果完全相同，成片会重复播放；请检查脚本内容或画面模型是否返回了同一段视频。`,
      );
      logger.warn(`拼接前发现重复画面：${duplicatedSegments.join("、")}`);
    }
    logger.info(
      `拼接校验：${plans.length} 个分镜 → ${rendered.length} 段进入成片，预计 ${expectedDurationSec.toFixed(2)}s，实际 ${actualDurationSec.toFixed(2)}s`,
    );

    const finishedAt = new Date().toISOString();
    const segmentResults: SegmentResult[] = plans.map((plan) => ({
      index: plan.index + 1,
      ...layers.get(plan.index),
      narration: plan.segment.narration,
      keywords: plan.segment.keywords,
      ...(plan.segment.scene ? { scene: plan.segment.scene } : {}),
      ...(plan.segment.shot ? { shot: plan.segment.shot } : {}),
      ...(plan.cast.length > 0
        ? { cast: plan.cast.map(({ id, name, kind }) => ({ id, name, kind })) }
        : {}),
      material: plan.material
        ? {
            id: plan.material.id,
            title: plan.material.title,
            type: plan.material.type,
            file: plan.material.file,
          }
        : null,
      voice: plan.tts.voice,
      ttsProvider: plan.tts.provider,
      audioSource: plan.segment.motionOnly?"silent":useTts ? "tts" : "video",
      ...(plan.renderedFile ? { renderedFile: plan.renderedFile } : {}),
      ...(plan.renderedSha256 ? { renderedSha256: plan.renderedSha256 } : {}),
      ...(segmentLipsync.has(plan.index) ? { lipsync: segmentLipsync.get(plan.index) } : {}),
      ...(plan.lines ? { lines: plan.lines } : {}),
      durationSec: plan.durationSec,
      startSec: plan.startSec,
      subtitleCues: plan.cues.length,
      source: plan.generated ? "generated" : plan.material ? "material" : "background",
      ...(plan.imageToVideo ? { imageToVideo: true } : {}),
      ...(plan.shotPrompt ? { shotPrompt: plan.shotPrompt } : {}),
      ...(plan.cues.length > 0 ? { cues: plan.cues } : {}),
      generated: plan.generated
        ? { provider: plan.generated.provider, model: plan.generated.model,
            settings: {
              channel: config.videoGen.channel, model: config.videoGen.model,
              resolution: config.videoGen.resolution, ratio: config.videoGen.ratio,
              durationSec: Math.min(10, Math.max(config.videoGen.clipDurationSec, Math.ceil(plan.durationSec))),
              generateAudio: !useTts && !plan.segment.motionOnly,
            } }
        : undefined,
    }));

    const result: PipelineResult = {
      jobId,
      topic: normalizedTopic,
      ...(story ? { story } : {}),
      createdAt,
      finishedAt,
      durationSec: round3(finalDuration || videoProbe.durationSec || cursor),
      videoPath: outputFile,
      posterPath,
      srtPath,
      scriptPath,
      resultPath,
      script,
      cast: castSummary(cast),portraits,
      assembly: {
        segmentCount: plans.length,
        renderedSegments: rendered.length,
        expectedDurationSec,
        actualDurationSec,
        included: assemblyIncluded,
      },
      segments: segmentResults,
      ...(warnings.length > 0 ? { warnings } : {}),
      video: {
        width: videoProbe.width ?? config.video.width,
        height: videoProbe.height ?? config.video.height,
        fps: config.video.fps,
      },
    };
    await writeJsonFile(resultPath, result);
    report({ stage: "done", percent: 100, message: "成片已生成" });
    logger.info(`成片完成：${outputFile}（${result.durationSec.toFixed(1)}s）`);
    return result;
  } catch (error) {
    if(error instanceof ProductionPaused)throw error;
    const failure = withStageLabel(currentStage, error);
    await writeJsonFile(path.join(jobDir, "error.json"), {
      message: toErrorMessage(failure),
      code: failure instanceof AppError ? failure.code : "PIPELINE_FAILED",
      stage: currentStage,
      stack: failure instanceof Error ? failure.stack : undefined,
      at: new Date().toISOString(),
    }).catch(() => undefined);
    throw failure;
  }
}