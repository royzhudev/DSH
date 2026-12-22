export type ScriptProviderName = "auto" | "openai" | "offline";
export type TtsProviderName = "edge" | "openai" | "elevenlabs" | "bailian" | "airongce" | "silent";

/** 所有可用的配音供应商；配置校验、任务选项校验、音色列表共用，避免漏加导致“不支持的配音供应商”。 */
export const TTS_PROVIDER_NAMES: TtsProviderName[] = ["edge", "openai", "elevenlabs", "bailian", "airongce", "silent"];
/** 画面来源：none 只使用素材库；http 调用可配置的 AI 视频生成接口。 */
export type VideoGenProviderName = "none" | "http";

/** 角色或道具：短剧里需要跨镜头保持一致的主体。 */
export type CastKind = "character" | "prop";

/** 角色库中的一条设定：名称 + 外观描述 + 可选参考图。 */
export interface CastAsset {
  id: string;
  kind: CastKind;
  name: string;
  /** 外观设定，会写入每个分镜的画面提示词，保证跨镜头一致。 */
  description: string;
  /** 参考图相对 castDir 的文件名；没有参考图时不参与图生视频。 */
  imageFile?: string;
  /** 对话模式下给这个角色配音的音色（Edge voice id 等）；为空时自动分配。 */
  voice?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  createdAt: string;
  updatedAt: string;
}

/** 一个分镜：口播文案 + 画面检索关键词 + 短剧镜头信息。 */
/** 角色台词：短剧的对话单元，按说话人分配不同配音音色。 */
export interface DialogueLine {
  speaker: string;
  text: string;
}

export interface ScriptSegment {
  seam?: {mode:"action"|"cut"|"transition";out:string;into:string;actors?:string;space?:string;axis?:"left"|"right"|"free";camera?:string;beat?:number};
  boardId?:string;
  boardCastId?:string;
  presenter?:boolean;
  motionOnly?:boolean;
  id: number;
  /** 画外旁白/整段文案；对话模式下由 lines 拼接而来，用于字幕与画面提示。 */
  narration: string;
  keywords: string[];
  durationHintSec?: number;
  /** 按正常口播语速估算的时长（秒）；仅用于创作页展示，实际以 TTS/画面模型为准。 */
  estimatedDurationSec?: number;
  /** 场景（地点/时间/光线），同一场景的多个镜头保持一致。 */
  scene?: string;
  /** 镜头描述：景别、人物动作、构图，用于生成画面提示词。 */
  shot?: string;
  /** 出场角色/道具名称，对应角色库中的名字。 */
  cast?: string[];
  /** 对话模式的台词，按顺序朗读，每个说话人可使用不同音色。 */
  lines?: DialogueLine[];
}

/** 大模型或离线模板生成的完整脚本。 */
export interface Script {
  title: string;
  summary: string;
  segments: ScriptSegment[];
  provider: string;
  /** dialogue：人物对话（多音色）；narration：第三人称旁白。 */
  mode?: "dialogue" | "narration";
  /** 脚本里被判定为重复而丢掉的分镜数量（台词/旁白相同）。 */
  droppedSegments?: number;
  /** 按正常口播语速估算的全片总时长（秒）。 */
  estimatedDurationSec?: number;
}

export type MaterialType = "video" | "image";

/** 本地素材库中的一条素材。 */
export interface Material {
  id: string;
  /** 相对素材库根目录的文件名。 */
  file: string;
  type: MaterialType;
  title: string;
  tags: string[];
  durationSec?: number;
  width?: number;
  height?: number;
  sizeBytes: number;
  addedAt: string;
}

/** Edge TTS 返回的句级时间戳，用于字幕对齐。 */
export interface TtsSentence {
  text: string;
  startSec: number;
  endSec: number;
}

export interface TtsResult {
  provider: TtsProviderName;
  voice: string;
  audioPath: string;
  durationSec: number;
  sentences?: TtsSentence[];
  cached: boolean;
}

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface SegmentPlan {
  index: number;
  segment: ScriptSegment;
  material: Material | null;
  /** AI 生成的分镜画面；存在时优先于素材。 */
  generated?: GeneratedClip;
  /** 该分镜解析出的角色/道具设定。 */
  cast: CastAsset[];
  /** 是否用参考图做了图生视频。 */
  imageToVideo?: boolean;
  tts: TtsResult;
  durationSec: number;
  /** 对话模式下的台词与音色分配。 */
  lines?: Array<DialogueLine & { voice: string; durationSec: number }>;
  /** 相对当前分镜的本地时间轴。 */
  cues: SubtitleCue[];
  /** 成片时间轴上的绝对开始时间，拼接后写入 SRT。 */
  startSec: number;
  /** 实际进入拼接的渲染文件（相对任务目录）与内容哈希，用于拼接校验。 */
  renderedFile?: string;
  renderedSha256?: string;
  /** 本镜实际提交给画面模型的提示词；素材/背景镜头为空。 */
  shotPrompt?: string;
}

export interface VideoInfo {
  width: number;
  height: number;
  fps: number;
}

/** 成片背景音乐；文件保存在素材库 bgm 子目录，按 id 引用。 */
export interface BgmInfo {
  id: string;
  name: string;
  /** 相对人声的音量，0–1。 */
  volume: number;
  updatedAt: string;
}

export interface SegmentResult {
  cleanFile?: string;
  voiceFile?: string;
  burned?: boolean;
  index: number;
  narration: string;
  keywords: string[];
  scene?: string;
  shot?: string;
  /** 本分镜出场的角色/道具。 */
  cast?: Array<Pick<CastAsset, "id" | "name" | "kind">>;
  material: Pick<Material, "id" | "title" | "type" | "file"> | null;
  voice: string;
  ttsProvider: TtsProviderName;
  /** 配音来源：tts 为配音模型；video 为画面模型直接生成的同期声。 */
  audioSource?: "tts" | "video" | "silent";
  /** 该分镜是否做过口型同步（仅对话分镜会记录）。 */
  lipsync?: "synced" | "unsynced" | "skipped";
  /** 对话模式：本分镜的台词、说话人与音色。 */
  lines?: Array<DialogueLine & { voice: string; durationSec: number }>;
  durationSec: number;
  startSec: number;
  subtitleCues: number;
  /** 该分镜画面来源：素材库命中、AI 生成或渐变背景。 */
  source: "material" | "generated" | "background";
  /** AI 画面是否使用了角色/道具参考图（图生视频）。 */
  imageToVideo?: boolean;
  generated?: {
    /** Only replayable settings. Credentials and endpoints always come from the current workspace. */
    settings?: Pick<VideoGenSettings, "channel" | "model" | "resolution" | "ratio"> & {
      durationSec: number;
      generateAudio?: boolean;
    };
    provider: string;
    model: string;
  };
  /** 该分镜实际进入拼接的渲染文件（相对任务目录）。 */
  renderedFile?: string;
  /** 生成该镜时实际使用的完整画面提示词，可在任务详情里查看/编辑。 */
  shotPrompt?: string;
  /** 该镜相对自身时间轴的字幕，局部重绘时用于重新烧录。 */
  cues?: SubtitleCue[];
  /** 是否被局部编辑过；保留最后一次编辑指令便于追溯。 */
  edited?: boolean;
  editPrompt?: string;
  /** 渲染文件内容哈希，用于核对是否把重复片段拼进了成片。 */
  renderedSha256?: string;
}

export interface ShotTake {
  id:string;
  label:string;
  at:string;
  segment:SegmentResult;
  script:ScriptSegment;
}
export interface PipelineResult {
  takes?:ShotTake[];
  portraits?:Record<string,string>;
  /** 拼接校验：分镜数、预计时长与实际成片时长。 */
  assembly?: {
    segmentCount: number;
    renderedSegments: number;
    expectedDurationSec: number;
    actualDurationSec: number;
    included: boolean;
  };
  jobId: string;
  topic: string;
  /** 用户提供的剧本/大纲（如果有）。 */
  story?: string;
  createdAt: string;
  finishedAt: string;
  durationSec: number;
  videoPath: string;
  posterPath?: string;
  srtPath: string;
  scriptPath: string;
  resultPath: string;
  script: Script;
  /** 本片使用的角色/道具设定。 */
  cast: Array<Pick<CastAsset, "id" | "name" | "kind" | "description" | "imageFile">>;
  segments: SegmentResult[];
  /** 生成过程中不致命、但需要告知用户的问题（如画面生成失败已回退）。 */
  warnings?: string[];
  /** 成片背景音乐；不存在表示未添加。 */
  bgm?: BgmInfo;
  /** 成片媒体最近一次变化的时间，用于播放器缓存失效。 */
  mediaUpdatedAt?: string;
  video: VideoInfo;
}

export type JobStage =
  | "queued"
  | "preflight"
  | "script"
  | "materials"
  | "tts"
  | "videogen"
  | "render"
  | "lipsync"
  | "concat"
  | "done";

export interface JobProgress {
  stage: JobStage;
  percent: number;
  message: string;
}

export type ProgressReporter = (progress: JobProgress) => void;

export interface SubtitleStyle {
  enabled: boolean;
  fontFamily: string;
  fontSize: number;
  maxCharsPerLine: number;
  maxLines: number;
  marginV: number;
  primaryColor: string;
  outlineColor: string;
  outline: number;
  shadow: number;
  bold: boolean;
}

export interface VideoSettings {
  width: number;
  height: number;
  fps: number;
  crf: number;
  preset: string;
  transition: "fade";
  transitionDurationSec: number;
  minSegmentSec: number;
  tailPaddingSec: number;
}

export interface ScriptSettings {
  provider: ScriptProviderName;
  baseUrl: string;
  apiKey?: string;
  model: string;
  temperature: number;
  targetDurationSec: number;
  maxSegments: number;
  timeoutMs: number;
  fallbackToOffline: boolean;
}

export interface TtsSettings {
  /** 总开关：关闭后不调用配音供应商，改由画面模型在生成视频时直接生成台词同期声。 */
  enabled: boolean;
  provider: TtsProviderName;
  voice: string;
  rate: number;
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs: number;
  fallback: "silent" | "error";
  cache: boolean;
}

export interface MaterialSettings {
  allowUnmatched: boolean;
}

/**
 * 可选的 AI 画面生成。provider 为 http 时，按下方约定调用用户配置的
 * 文生视频 / 图生视频服务，生成的分镜画面会替代素材匹配结果。
 */
/** 口型同步（lip-sync）设置：默认接阿里云百炼 VideoRetalk。 */
export interface LipsyncSettings {
  /** 总开关：关闭后成片阶段完全不调用口型同步，即使供应商已配置。 */
  enabled: boolean;
  provider: "none" | "dashscope";
  baseUrl: string;
  apiKey?: string;
  /** 模型名，百炼为 videoretalk（仅华北 2 北京地域）。 */
  model: string;
  timeoutMs: number;
  pollIntervalMs: number;
  /** 口型失败时是否保留未对口型的片段继续成片。 */
  fallbackToUnsynced: boolean;
}

export interface LipsyncRequest {
  /** 已渲染的分镜视频（本地路径）。 */
  videoFile: string;
  /** 该分镜的配音音轨（本地路径）。 */
  audioFile: string;
}

export interface LipsyncResult {
  provider: string;
  model: string;
  file: string;
  durationSec: number;
}

export interface LipsyncProvider {
  readonly name: string;
  sync(request: LipsyncRequest, outputDir: string, signal?: AbortSignal): Promise<LipsyncResult>;
}

/**
 * 画面模型渠道：选中渠道后地址、模型、路径等参数由程序自动生成，
 * 用户只需要填写对应平台的 API Key。custom 保留给其他聚合平台/自建网关。
 */
export type VideoGenChannel =
  | "none"
  | "bailian-wan3"
  | "aggregator-seedance2"
  | "airongce-seedance"
  | "custom";

export interface VideoGenSettings {
  channel: VideoGenChannel;
  provider: VideoGenProviderName;
  baseUrl: string;
  /**
   * 接口协议：auto 按服务地址判断（DashScope 用 dashscope，其他用 generic）。
   * dashscope = 阿里百炼异步视频接口（提交带 X-DashScope-Async，任务在 output.task_id）。
   * seedance = One API Lumi（Nexus）的 Seedance 视频接口（content 数组提交 + 任务轮询）。
   * airongce = AIRONGCE 的扁平 Seedance 接口（images/first_frame_url + /content 下载）。
   */
  protocol: "auto" | "dashscope" | "generic" | "seedance" | "airongce";
  apiKey?: string;
  model: string;
  /** AI 视频生成分辨率档位（Seedance 480P/720P/1080P，H3 768P/2K）；留空时按模型默认。 */
  resolution: string;
  /** 画面比例（16:9、9:16 等）；留空时按模型默认。 */
  ratio: string;
  /** 已生成分镜的局部编辑模型；默认 wan2.7-videoedit。 */
  editModel: string;
  /** 提交任务路径，默认 /v1/videos/generations。 */
  submitPath: string;
  /** 查询任务路径模板，{id} 会替换为任务 ID。 */
  pollPath: string;
  pollIntervalMs: number;
  timeoutMs: number;
  /** 每个分镜请求生成的视频时长。 */
  clipDurationSec: number;
  /**
   * 成片地址在查询响应里的点号路径（如 data.output.video_url）。
   * 留空时按常见字段自动识别；配置后没取到地址会回退自动识别。
   */
  resultPath: string;
  /** 生成失败时是否回退到素材库/渐变背景。 */
  fallbackToMaterials: boolean;
  /**
   * 可选的公网服务地址（如 https://video.example.com）。填写后，本机角色/道具图会
   * 通过 /api/public/cast/{token}/{id} 提供给只接受公网 URL 的平台；留空则不上传。
   */
  publicBaseUrl: string;
  /** 公网素材路由的随机访问令牌；网页保存公网地址时自动生成。 */
  publicAssetToken: string;
}

/** 抖音接入方式：企业应用走开放平台 OAuth；个人号走小程序投稿（人工确认）。 */
export type DouyinMode = "open-platform" | "miniapp";

/** 抖音开放平台应用配置；clientKey/clientSecret 需在开放平台申请。 */
export interface DouyinSettings {
  mode: DouyinMode;
  clientKey: string;
  clientSecret?: string;
  /** 为空时使用 http://<host>:<port>/api/douyin/callback。 */
  redirectUri: string;
  scope: string;
  apiBaseUrl: string;
}

/** 邮箱验证码的发件通道；凭据只保存在本机设置文件，绝不写入日志。 */
export interface MailSettings {
  enabled: boolean;
  host: string;
  port: number;
  /** true 用 465 隐式 TLS；false 用 587 STARTTLS 或 25 明文。 */
  secure: boolean;
  /** 587 等端口要求 STARTTLS。 */
  starttls: boolean;
  user: string;
  password?: string;
  /** 发件地址；留空时使用账号本身。 */
  from: string;
  fromName: string;
}

/** 外部邮箱注册开关；关闭后只有管理员能创建账号。 */
export interface RegistrationSettings {
  enabled: boolean;
  /** 允许注册的邮箱域名，空数组表示不限制。 */
  allowedEmailDomains: string[];
}

export interface ServerSettings {
  host: string;
  port: number;
  maxUploadBytes: number;
  /** 部署的公网地址，作为个人公网素材地址的默认值，例如 https://video.example.com。 */
  publicBaseUrl: string;
}

/** 角色/道具参考图的文生图供应商；独立于视频模型，可单独填 Key。 */
export type ImageGenProviderName = "none" | "airongce" | "bailian";

export interface ImageGenSettings {
  provider: ImageGenProviderName;
  /** 图像接口地址；网页固定 AIRONGCE，留空时按供应商回落默认地址。 */
  baseUrl: string;
  apiKey?: string;
  model: string;
  /** 输出尺寸，格式 width*height。 */
  size: string;
  negativePrompt: string;
  promptExtend: boolean;
  timeoutMs: number;
}

export interface AppConfig {
  outputDir: string;
  workDir: string;
  libraryDir: string;
  /** 角色/道具参考图与设定索引目录。 */
  castDir: string;
  cacheDir: string;
  /** 网页设置持久化文件；由 loadConfig 解析为绝对路径。 */
  settingsFile: string;
  video: VideoSettings;
  script: ScriptSettings;
  tts: TtsSettings;
  subtitles: SubtitleStyle;
  materials: MaterialSettings;
  videoGen: VideoGenSettings;
  imageGen: ImageGenSettings;
  lipsync: LipsyncSettings;
  douyin: DouyinSettings;
  mail: MailSettings;
  registration: RegistrationSettings;
  server: ServerSettings;
}

/** 单次任务可覆盖的创作参数，不影响全局设置。 */
export interface JobOptions {
  reviewShots?:boolean;
  sourceDraftId?:string;
  submission?: {id:string; digest:string};
  soundPlan?:{music:string;bpm:number;effects:{index:number;cue:string}[]};
  localCheck?:boolean;
  plannedCents?:number;
  trial?:import("./videogen/trial.js").TrialPlan;
  reuse?:Record<string,string>;
  materialIds?:string[];
  projectId?: string;
  episode?: number;
  lookId?:string;
  tailId?:string;
  targetDurationSec?: number;
  /** 自动时长：不预设总时长，按脚本台词与正常语速自然生成。 */
  durationAuto?: boolean;
  /** 自动分镜：不预设镜头数，由脚本模型按剧情决定（受安全上限约束）。 */
  segmentsAuto?: boolean;
  maxSegments?: number;
  speechMode?:"native"|"voice"|"motion";
  ttsProvider?: TtsProviderName;
  voice?: string;
  /** 对话模式：分镜按人物台词生成，并按说话人分配音色。 */
  dialogue?: boolean;
  subtitlesEnabled?: boolean;
  videoGenEnabled?: boolean;
  /** 本次任务覆盖的画面模型；必须是当前渠道可选的模型。 */
  videoModel?: string;
  /** 本次任务的成片画幅；同时用于 AI 视频请求比例。 */
  aspectRatio?: "9:16" | "16:9";
  /** 画面风格 id；映射为分镜提示词的画风后缀。 */
  visualStyle?: string;
  allowUnmatched?: boolean;
  /** 剧本或大纲文本；为空时只按主题创作。 */
  story?: string;
  /** 本片使用的角色/道具 id；未提供表示使用角色库全部设定，空数组表示不使用。 */
  castIds?: string[];
  /** 用户在预览里改过的脚本；提供时成片严格按它执行，不再重新生成。 */
  script?: Script;
}

export interface ScriptRequest {
  topic: string;
  targetDurationSec: number;
  /** 自动时长：不要求模型凑到固定总时长，按内容自然展开。 */
  durationAuto?: boolean;
  /** 自动分镜：不要求固定镜头数，由模型按剧情自然拆分。 */
  segmentsAuto?: boolean;
  maxSegments: number;
  availableTags: string[];
  /** 用户提供的剧本/大纲，生成分镜时必须遵循。 */
  story?: string;
  /** 可选的角色/道具设定，用于安排出场并保持外观一致。 */
  cast?: Array<Pick<CastAsset, "name" | "kind" | "description">>;
  /** 生成人物对话（多角色台词）而不是第三人称旁白。 */
  dialogue?: boolean;
  /** 创作页选择的画面风格 id；写入脚本要求，让 scene/shot 与最终画风一致。 */
  visualStyle?: string;
}

export interface ScriptProvider {
  readonly name: string;
  generate(request: ScriptRequest, signal?: AbortSignal): Promise<Script>;
}

export interface TtsRequest {
  text: string;
  cacheKey: string;
  /** 逐句语气：语速倍率（1 为正常）、音量增量（百分比）、音高增量（如 "-4Hz"）。 */
  rate?: number;
  volume?: number;
  pitch?: string;
  /** 表演提示（OpenAI gpt-4o-mini-tts 等支持 instructions 的模型）。 */
  instructions?: string;
}

export interface TtsProvider {
  readonly name: TtsProviderName;
  readonly voice: string;
  synthesize(request: TtsRequest, signal?: AbortSignal): Promise<TtsResult>;
}
export interface VideoGenReferenceImage {
  role: CastKind;
  name: string;
  /** 本地参考图绝对路径。 */
  file: string;
  /** 可公开访问的图片 URL；只给接受公网 URL 的平台使用。 */
  url?: string;
}

export interface VideoGenRequest {
  prompt: string;
  durationSec: number;
  /** 图生视频的首帧/主参考图（本地路径）；为空时按文生视频处理。 */
  image?: string;
  /** 首帧的公网 URL；与 image 同时提供时优先使用。 */
  imageUrl?: string;
  /** 角色/道具参考图，按出场顺序排列。 */
  references?: VideoGenReferenceImage[];
  /** 是否要求画面模型直接生成音轨；配音关闭时为 true。 */
  generateAudio?: boolean;
}

export interface GeneratedClip {
  billingId?:string;
  /** 生成视频的本地绝对路径。 */
  file: string;
  durationSec: number;
  provider: string;
  model: string;
}

export interface VideoGenProvider {
  readonly name: string;
  readonly model: string;
  generate(request: VideoGenRequest, outputDir: string, signal?: AbortSignal, onTask?: (id:string)=>Promise<void>): Promise<GeneratedClip>;
  resume?(taskId:string,outputDir:string,signal?:AbortSignal):Promise<GeneratedClip>;
}

/** 抖音授权令牌；持久化在 .cache/douyin-token.json，权限 0600。 */
export interface DouyinToken {
  accessToken: string;
  refreshToken: string;
  openId: string;
  scope: string;
  expiresAt: string;
  refreshExpiresAt?: string;
  nickname?: string;
  avatar?: string;
  updatedAt: string;
}

export type DouyinH5ShareState = "pending" | "success" | "failed";

/** H5 投稿任务；分享链接生成后等待抖音 Webhook 回传发布结果。 */
export interface DouyinH5Share {
  id: string;
  /** 调用方自带的任务标识，原样回传，便于对账。 */
  taskId?: string;
  shareId: string;
  schema: string;
  videoUrl: string;
  title: string;
  hashtags: string[];
  state: DouyinH5ShareState;
  callbackUrl?: string;
  itemId?: string;
  videoId?: string;
  openId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublishRecord {
  id: string;
  jobId: string;
  topic: string;
  text: string;
  itemId: string;
  videoId: string;
  coverTsp?: number;
  createdAt: string;
}
