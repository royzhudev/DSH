# video-agent

视频创作智能体：输入主题或剧本，自动完成 **脚本/分镜生成 → 角色与道具一致性 → 素材匹配 / AI 画面（文生视频、图生视频） → 语音合成 → 规则化剪辑 → 竖屏成片**，并提供网页控制台、CLI 与本地 HTTP API。

当前版本包含完整的本地创作闭环：网页端可以生成脚本、管理素材与角色库、创建与查看任务、配置模型、授权抖音号并发布成片；并支持按用户分配菜单权限。短剧场景下，同一角色/道具的参考图和外观设定会贯穿每个镜头，也支持先花几秒生成测试视频确认模型效果，并在调用任何付费模型前完成本地预检。

## 能力

- **网页控制台**：创作、任务、角色库、素材库、发布、设置六个页面，移动端自适应；无需前端构建步骤，`pnpm dev serve` 即可使用。
- **用户与权限**：首次启动创建管理员；管理员在「设置 → 用户与权限」添加成员并勾选可见菜单。不同账号登录后只看到被授权的页面，服务端 API 同样按权限校验。
- **主题 / 剧本 → 分镜**：默认 `auto` 模式。配置了脚本 API Key 时调用 OpenAI 兼容的 Chat Completions 接口；没有密钥时使用内置离线模板，保证开箱即可跑通。分镜带 `scene`（场景）、`shot`（镜头）与 `cast`（出场角色/道具），可直接粘贴剧本或故事大纲按剧本改编。
- **本地素材库 + 上传**：支持 mp4/mov/webm/mkv 与 jpg/png/webp；自动探测时长、尺寸；按文件名和自定义标签匹配分镜关键词。没有命中时生成渐变背景，不会把无关素材硬塞进片子。
- **可替换 TTS（可选模块）**：配音默认不启用；开启后默认使用 Edge TTS（免费、无需密钥，中文音色 `zh-CN-XiaoxiaoNeural`），也可切换 OpenAI 兼容 `/audio/speech`、AIRONGCE 声音大模型（只填 Key，内置 `qwen-audio` 模型与角色音色）、ElevenLabs、阿里百炼或静音占位。Edge 返回句级时间戳，用于字幕对齐。
- **角色库与跨镜头一致性**：为人物/道具保存名称、外观设定和参考图；生成时把设定写进每个出场分镜的提示词，并把参考图作为图生视频输入，让同一人物、同一道具在后续镜头（甚至后续视频）保持同一形象。
- **任务历史持久化**：生成完成、失败或中断的任务都会写入 `output/<任务 ID>/job.json`，服务重启或重新发布后自动恢复历史列表与详情；旧版本已有的 `result.json` 也会被自动识别。
- **角色参考图 AI 生成（可选）**：设置里的「AI 角色图生成」固定使用 **AIRONGCE** 图片渠道，只需要填 AIRONGCE API Key，再点「获取模型」在线选择图片模型；接口地址、尺寸和请求参数都由平台自动配置。角色库卡片可以按外观设定一键生成参考图，也可以继续上传本地图片；参考图可单独清空，设定保留，清空后可重新生成。生成结果直接入库，之后仍可随时换图。
- **AI 画面生成（可选）**：通过通用 HTTP 文生视频 / 图生视频接口为分镜生成画面；有角色参考图时自动携带 `image` 与 `reference_images`，失败时按配置回退素材库或渐变背景。
- **预检与费用保护**：任务入队前与流水线开始前做本地预检（配置、密钥、剧本长度、参考图、目录可写、ffmpeg），问题一次性列出并标明阶段，不会先扣费再报错；离线脚本、静音配音、画面回退等降级会在任务详情里显式告警。
- **测试视频**：设置页输入几句提示词，选择 3 秒或 5 秒，真实生成一条测试视频并内嵌播放，正式出片前先确认模型效果。
- **成片分镜编辑**：任务完成后可以在分镜脚本里编辑任意一镜的画面提示词、景别与运镜，或补充「改什么、保留什么」。百炼渠道调用 `wan2.7-videoedit` 视频编辑；AIRONGCE 等其他已启用 AI 画面渠道则按新提示词重绘这一镜，再叠加原音轨、重新烧录原字幕时间轴并拼接成片。单镜需 2–10 秒、成片帧率至少 16fps。
- **背景音乐**：成片后可上传 mp3/wav/m4a/aac/ogg，自动循环或截断到片长，按音量与人声混合；重复调整音量会从无 BGM 备份重新混音，避免叠音，移除音乐可恢复原成片。
- **规则化自动剪辑**：每个分镜时长由配音时长决定，素材自动铺满 9:16 画幅，字幕烧录，分镜间统一淡入淡出转场，最后拼接为成片。
- **自动目标时长**：创作页目标时长可选「自动」，不预设总秒数，脚本按内容自然展开；预览里的每个分镜会标出按正常口播语速（约 4.2 字/秒）估算的预计时长，并显示整片预计总时长。成片实际时长仍以 TTS/画面模型返回为准。
- **自动分镜**：创作页分镜数量可选「自动」，由脚本模型根据剧情场景、动作和情绪转折决定镜头数（最多 10 个），不再固定拆成某个数量；选择数字时仍按固定数量生成。
- **AI 分镜对话优化**：脚本预览的品控下方提供对话框，会把当前主题、剧本、分镜和品控结果一起提交给脚本大模型；可以按品控建议（如钩子、节奏、景别、结尾互动）对话优化，模型返回完整分镜后可一键应用到预览。使用前需要在设置里配置脚本大模型，离线模板不参与对话。
- **丰富画面风格**：内置 75 种画面风格，覆盖真人短剧题材与电影色调、2D 手绘/漫画/像素/水彩、3D 写实/卡通/体素，以及手办、粘土、积木、毛绒等定格动画风格；全部只影响 AI 画面提示词。
- **抖音授权发布**：OAuth 授权、令牌自动刷新、上传成片并创建抖音作品；发布历史保存在本地。
- **抖音个人号小程序投稿（可选）**：个人主体可走「短视频自主挂载」+ 发布抖音视频 JSAPI；网页把成片生成手机下载二维码，用户在个人主体小程序里选择成片并确认发布，不需要网站应用或 OAuth。也可以给外部程序调用 `POST /api/douyin/h5/share`，传入公网 https 视频地址获取 H5 分享 Schema。
- **模型配置**：网页设置页可修改脚本、AI 画面、AI 角色图、视频/字幕、素材、口型同步与配音参数，保存到 `data/settings.json`，新任务生效。
- **产物完整**：成片 `video.mp4`、字幕 `subtitles.srt`、脚本 `script.json`、执行结果 `result.json`。

## 快速开始

环境要求：

- Node.js >= 20.11
- pnpm（仓库使用 pnpm 11）
- 系统安装 CJK 字体（推荐 `Noto Sans CJK SC`；Ubuntu：`sudo apt-get install fonts-noto-cjk`）
- ffmpeg 由 `ffmpeg-static`、ffprobe 由 `@ffprobe-installer/ffprobe` 按当前平台自动安装，无需系统预装；也可用 `FFMPEG_PATH` / `FFPROBE_PATH` 指定系统二进制

```bash
pnpm install
pnpm dev serve
```

打开 `http://127.0.0.1:8787/`：

1. 首次打开会要求创建管理员账号（用户名、显示名称、密码）；账号保存在本机 `data/users.json`。
2. 在「设置 → 脚本模型」里填入 AIRONGCE API Key（不填也能用离线模板），点「获取模型」在线选择令牌可用的文本模型。
3. 在「设置 → 用户与权限」添加成员，勾选每个人可见的菜单。
4. 在「素材库」上传几段竖屏素材；也可以不传，直接用渐变背景。
5. （做短剧时）在「角色库」添加人物与关键道具，填外观设定；参考图可以直接上传，也可以填好图像生成 Key 后点「按外观生成参考图」让 AI 出一张。
6. 回到「创作」输入主题，可粘贴剧本，勾选要出场的角色/道具，预览分镜后创建任务。
7. 在「任务」里查看进度、播放成片、下载字幕；有降级或失败时页面会直接说明阶段与原因。配置好抖音后可一键发布。

也可以直接用 CLI 生成一条演示成片：

```bash
pnpm demo
```

`pnpm demo` 使用离线脚本模板 + Edge TTS 生成一条 720×1280 的演示成片，输出到 `./output/`。首次运行会下载 ffmpeg 二进制。Edge TTS 需要网络；失败时会回退为静音占位并在日志中告警。

生成一条正式视频：

```bash
# 有 SCRIPT_API_KEY 时走大模型；没有则自动使用离线模板
pnpm dev create --topic "城市夜景" --out ./output

# 强制离线脚本 + 静音配音（完全离线、适合 CI）
pnpm dev create --topic "城市夜景" --offline --silent --width 720 --height 1280

# 构建后使用
pnpm build
node dist/cli.js create --topic "城市夜景"
```

## 人物对话（多音色）

默认是第三人称旁白；勾选创作页的「人物对话（多音色）」后，分镜按人物台词生成：

- 脚本输出 `lines: [{speaker, text}]`，`narration` 用“角色：台词”拼接，字幕逐句显示说话人。
- 角色库可以试听音色：音色下拉按设置里当前供应商/模型列出（Edge / OpenAI / ElevenLabs / AIRONGCE 声音大模型 / 百炼 qwen-tts / CosyVoice / MiniMax），选好点「试听」，用该角色设定合成一句示例台词；试听不改设置、不落任务，失败会在按钮下方显示具体原因。角色设定里选的音色会真正用于成片：对话配音按说话人分别用各自的音色合成（Edge/OpenAI/百炼/ElevenLabs 都支持）。
- 配音逐句合成：每个说话人一个音色（Edge voice）。角色库里可以给角色指定音色；没指定时按角色描述自动匹配——描述里写了性别/年龄（如「25 岁女性，齐肩短发」「45 岁男性，声音低沉」）就从对应听感的音色里挑，同一个角色每次生成结果稳定，并尽量避开旁白和其他角色的音色；描述里读不出特征时退回按名字稳定分配。
- 语速跟着人物设定微调（年长角色慢一点、年轻角色快一点）；音高也随年龄微调（年长压低、年轻略提高），喊叫/耳语台词自动加减音量；多句拼接时逐句做响度归一（EBU R128），避免男声/女声混在一起时一句大一句小。
- 配音总开关：设置页「配音」是可选模块，默认不启用；启用后走 TTS 阶段按角色合成，再与画面对齐；关闭后完全不调用配音模型，改为在画面提示词里要求 AI 视频模型直接生成角色台词同期声；AIRONGCE Seedance 同时提交 `metadata.generate_audio=true`，H3 本身自带音轨。此时成片保留模型返回的音轨（源视频没有音轨就补静音），分镜时长以模型成片为准，口型同步自动跳过。需要画面模型本身支持音频。
- 每句配音的时间轴是真实时长，多句按顺序拼接成该分镜的音轨，再接画面。
- 非 Edge 供应商不支持切换音色时，仍逐句合成，字幕保留说话人；静音占位仅用于演示/测试。
- Edge 是免费基础音色；要更接近短剧演员的自然表演，可在设置里换成 OpenAI 兼容 TTS（如 `gpt-4o-mini-tts`），系统会为每个角色分配不同音色，并按角色设定传 `instructions` 表演提示（口语化、停顿起伏、不要朗读腔）。
- AIRONGCE 声音大模型：设置 → 配音的供应商选「AIRONGCE 声音大模型」，只需填 AIRONGCE API Key；接口固定为 `POST https://one.airongce.com/v1/audio/speech`，模型默认 `qwen-audio-3.1-tts-plus`（也可选 3.1 Flash / 3.0 Plus），音色从龙安灵心、许南川、龙安欢、龙安风悦中选择，其他模型/复刻音色可直接输入 voice id。请求会带上 `language_type: Auto`、`response_format: mp3`，沿用逐句语速和停顿处理。
- 百炼 `MiniMax/speech-2.8-hd` 设置：供应商选「阿里百炼」，接口地址填 `https://dashscope.aliyuncs.com`（专属工作空间填自己的地址），模型填 `MiniMax/speech-2.8-hd`，API Key 填百炼密钥，音色填 MiniMax 音色 id（如 `male-qn-qingse`、`female-shaonv`）。服务端会向 `/api/v1/services/aigc/multimodal-generation/generation` 发送 `model + input.text + input.voice_setting.voice_id`，并解析 `output.data.audio` 返回的十六进制音频。
- 百炼原生方案：配音供应商选「阿里百炼」，模型填 `qwen-tts` 或 `qwen3-tts-flash`（多模态 HTTP）、`cosyvoice-v3`（WebSocket 流式）或百炼上的第三方模型如 `MiniMax/speech-2.8-hd`（原生 multimodal-generation 接口，入参为 `input.text` + `input.voice_setting.voice_id`，返回 `output.data.audio` 十六进制音频，也兼容 `output.audio` / `output.audio_url` 与 SSE 分段音频）；接口地址填 `https://dashscope.aliyuncs.com`、专属工作空间地址或完整接口地址均可。音色填百炼/模型对应的音色 id。声音复刻得到的 voice id 可直接填到角色库的音色里（复刻本身在百炼控制台完成）。
- 更自然的方案：配音供应商选 `ElevenLabs`（`eleven_multilingual_v2`），角色库的 voice 填 ElevenLabs `voice_id`，接口地址填 `https://api.elevenlabs.io`、密钥填 `TTS_API_KEY`；合成时按短剧对白给 `stability/style` 表演参数。
- 对白之间会自动留停顿（首次开口 0.12s、同一人 0.18s、换人 0.32s），并按每句内容补情绪提示（争执/疑问/哭腔/耳语/笑意），避免一句顶一句的念稿感。
- 音色分配：角色库里给角色填 `voice` 就固定用该音色（ElevenLabs 填 `voice_id`，可用平台的声音克隆得到“演员本声”）；没填时按描述里的性别、年龄从对应听感的音色池挑，同一角色全片稳定、不同角色互不相同、也不和旁白撞车；同性别同龄角色特别多时先在整池里找没人用过的音色。
- 人声后期（`src/audio/mix.ts`）：每条分镜音轨统一做高通 90Hz 去喷麦与低频轰鸣 → 3:1 轻压缩压平忽大忽小 → 26ms 早期反射给一点房间感 → EBU R128 归一到 -16 LUFS。TTS 直出的干声又小又飘，直接贴画面就像有人在旁边念稿，这一步让它像成片里的一条人声；字幕与分镜时长按处理后音轨重算。
- 单句内部也按标点朗读：`，、` 停 150ms、`；` 210ms、`。` 320ms、`！？` 360ms、`……` 420ms；感叹句与「滚、凭什么、竟然、不可能」等强情绪词会更快更高更响，疑问句略慢并抬高，`……` 与「对不起、算了、原来」等泄气句放慢压低，5 字以内短句轻微放慢。这样即使仍用免费的 Edge 音色，也不会把一整句话一口气念完（这是“播音腔”最主要的来源）。
- 同一角色连续说的台词会合并成一个说话轮次再合成，拿到完整上下文；轮次内部再按标点分句，避免每句都有句尾收束的“背书感”。声线分配与合成策略详见 [docs/voice-design.md](docs/voice-design.md)。
- 命令行为 `video-agent create --dialogue`；API 为 `dialogue: true`（创建任务与 `/api/scripts/generate` 预览都支持）。

## 口型同步（人物对白）

对话模式的台词音轨可以和画面做口型对齐。口型同步（对白）是可选模块、默认不启用；开启并选择 **阿里云百炼 VideoRetalk**（`videoretalk`）后：

- 设置 → 口型同步：选「阿里百炼 VideoRetalk」，填**北京地域**的 API Key；模型、接口地址、轮询/超时都有默认值。
- 链路：分镜渲染 → 上传视频与该分镜配音到百炼临时存储 → 提交 `videoretalk` 异步任务 → 轮询 → 下载口型对齐视频 → 替换该分镜后再拼接成片。
- 只对「对话模式 + 分镜有台词 + 本镜出现角色」的分镜调用；其余分镜跳过。
- 失败默认回退为未对口型片段并写进 warnings；设置里可改为直接中断。
- 计费：VideoRetalk 按生成时长 0.08 元/秒；视频/音频需 2–120 秒、视频边长 640–2048、人物正面近景。临时文件 48 小时有效。

相关环境变量：`LIPSYNC_ENABLED`（总开关，`false` 时成片完全不调用口型校验）、`LIPSYNC_PROVIDER=dashscope`、`LIPSYNC_API_KEY`、`LIPSYNC_BASE_URL`、`LIPSYNC_MODEL`、`LIPSYNC_TIMEOUT_MS`、`LIPSYNC_POLL_INTERVAL_MS`。

## 创作页的制作设定

创作页的「制作设定」可以按单条视频覆盖设置页的默认值，不需要改全局配置：

- **视频模型**：从当前 AIRONGCE 渠道的内置模型里选择（`seedance2.0-mini`、`seedance2.5`、`MiniMax-H3`）；关闭「AI 生成画面」时不调用。
- **画面比例**：`9:16 竖屏` 或 `16:9 横屏`。会同时写入 AI 视频请求的 `ratio`，并把成片画幅设为 1080×1920 或 1920×1080；素材兜底镜头也按这个画幅输出。
- **画面风格**：真人、2D、3D、定格四组，共 75 种。真人覆盖写实、古装/宫斗/偶像、港式武侠/港风霓虹、好莱坞、美式复古/复古战争、90 年代港片/剧、民国怀旧、国产悬疑、日式青春胶片、仙侠玄幻、都市爱情、甜宠、复仇、豪门、萌宝、职场、乡村、年代、女性成长、新中式、韩系柔光、日系清新、赛博朋克、黑白胶片、暖橙/蓝橙色调、竖屏高饱和、手持纪实、广告大片；2D 覆盖动漫、国风水墨、日漫、美漫，以及热血、灵怪都市、吉卜力、Q 版、暗黑死神、复古/美式动画、复古少女、鸟山明、哆啦A梦、日式侦探、篮球、手冢治虫、粗线条、像素、工笔、简笔画、水彩、少女漫画、恐怖惊悚、绘本；3D 覆盖卡通、写实、国风、玄幻、Q 版、美式、块面、方块世界、手游；定格覆盖手办、粘土、积木、毛绒。风格会同时约束脚本的 `scene/shot` 和每个分镜的 AI 画面提示词，并放在提示词最前面；长角色设定触发截断时也不会把画风截掉，保证全片统一。

模型、比例和风格只作用于本次任务；设置页保存的默认模型不受影响。旧任务或未传这些选项时，按设置页的模型和原画幅生成。

## 创作页的短剧品控

创作页把短剧行业里最容易踩的坑做成可执行检查，都是本地计算，不调用模型、不产生费用：

- **流程与边界**：折叠面板说明每个阶段谁负责——策划、剧本（钩子/反转）、备案与版权、封面与投放由人负责；分镜拆解、画面生成、配音字幕、成片合成由平台承接。
- **创作品控**（生成脚本预览后出现，并给出 0–100 分）：
  - 结尾钩子：最后一句要有疑问、反转或悬念；
  - 台词长度：单句不超过 30 字，适配配音与字幕；
  - 景别多样：至少两种景别，避免一个机位到底；
  - 节奏均衡：单镜 4–8 秒为宜，过长建议拆镜；
  - 人物一致性：分镜里出现的角色/道具要有参考图，跨镜头才不变脸；
  - 发布提醒：备案、素材商用授权、封面与投放需要人工确认，不计入分数。
- **分镜去重与拼接校验**：脚本层去掉重复台词与重复分镜；相邻分镜场景/镜头描述雷同时自动换机位，并把本镜台词写进画面提示词；成片前校验每个分镜的渲染文件都进入拼接、成片时长与分镜合计一致，`result.json` 里记录每段的渲染文件与内容哈希。

## 网页控制台

| 页面 | 能力 |
| --- | --- |
| 创作 `#/create` | 输入主题/剧本、勾选角色与道具、时长（可选自动）、分镜数（可选自动按剧情决定，或 1 = 一镜到底）、视频模型、9:16/16:9 画面比例、真人/2D/3D/定格共 75 种画面风格、配音音色；预览分镜（含场景/镜头/出场角色、每镜预计时长与整片预计总时长）；品控下方可对话优化分镜；创建任务 |
| 任务 `#/jobs` | 任务列表、进度轮询、成片播放、字幕/脚本/结果下载、单镜编辑/重绘、背景音乐、抖音发布；失败阶段与降级告警 |
| 角色库 `#/cast` | 添加/编辑角色与道具、上传或按外观设定 AI 生成参考图、清空参考图、删除；设定跨任务复用 |
| 素材库 `#/materials` | 拖拽/选择上传，编辑标题与标签，预览、下载、删除 |
| 发布 `#/publish` | 抖音授权状态、授权/重新授权/断开、发布历史 |
| 设置 `#/settings` | 脚本模型、AI 画面、AI 角色图、视频与字幕、素材策略、可选的口型同步与配音、抖音应用配置 |

设置页不再包含「账号与密码」；修改密码请点右上角「账号」进入账号页。设置页顺序为脚本模型、AI 画面生成、AI 角色图生成、视频与字幕、素材匹配、可选的口型同步（对白）、可选的配音，最后是平台设置与用户权限。

设置页不会回显已保存的密钥，只显示“已配置”和末四位提示；留空表示保持不变，勾选“清除”后保存才会删除。

脚本模型、配音、AI 画面生成和抖音开放平台四个分组都有“测试”按钮，使用**已保存**的配置验证连通性：脚本/配音会实际生成一次内容；AI 画面可输入测试描述并选择 3 秒或 5 秒，实际生成并预览一段测试视频（会消耗额度，测试视频缓存在 `.cache/settings-test`，只保留最近 20 条）。如果生成较慢，页面会在超时后**自动继续查询同一个任务**（每 5 秒一次，最多 15 分钟，不会重新提交或重复扣费），并显示已等待时间与平台状态；平台拒绝请求时（如密钥无效、限流、时长/尺寸不支持）会显示平台返回的错误码与原文，并给出可执行的建议；抖音会用应用凭证换取 `client_token`。同一个测试（相同接口地址、模型、时长、描述）同时只会有一次提交：连点、自动续查和多标签页共享同一个任务，查询出错或超时都会保留任务 ID 继续查询，不会重复提交、重复扣费；不要在任务未完成时反复点测试。

画面生成是付费操作，因此测试的超时处理遵守两条规则：

- **超时不算失败**：一次测试请求最多等待 3 分钟，超过后接口仍返回 `200` 并带 `pending: true` 与任务 ID，提示“已提交、平台可能已扣费”，而不是报错；
- **不重复提交**：任务没出片时，服务端会记住它（30 分钟内有效），同一配置、描述与时长再次点击测试会复用该任务继续查询；也可以在“已有任务 ID”里填上平台返回的任务号点“取回视频”（等价于传 `resumeTaskId`）。只有拿到成片或任务真正失败后才清除记录。

聚合平台返回结构差异较大，成片地址会按内容智能识别，兼容 `video_url`、`data[0].url`、`output.video_url`、`result.videos[].url` 等嵌套与数组形式；封面图、缩略图不会被误当成视频。任务已完成却找不到可用地址时，错误信息会带上响应片段，便于判断是字段不兼容还是平台异常。

测试提交前会先检查本机 ffmpeg/ffprobe，不可用时直接提示并停止，不会先扣费再失败。取回视频时如果视频已经下载成功、但本机无法解析（例如 ffprobe 不可执行），会立即报错并清理半成品文件，不会把它当成“还没出片”而无限自动续查、反复下载。

## 用户与权限

- **首次初始化**：没有 `data/users.json` 时，网页会显示“创建管理员账号”。创建后需要登录才能使用工作台。
- **菜单权限**：创作、任务、角色库、素材库、发布、设置六个菜单可以按用户勾选；管理员始终拥有全部菜单。
- **服务端校验**：菜单隐藏之外，除公开接口外的所有 `/api/*` 接口都会校验会话与模块权限，直接调用接口也无法越权；设置写操作需要 `settings` 权限，用户管理仅管理员可用。
- **依赖关系**：勾选“创作”会自动包含“任务”，因为创建视频后需要查看任务进度；勾选“素材库”会自动包含“角色库”，因为两者都是创作资源。
- **账号管理**：管理员可在「设置 → 用户与权限」添加用户、修改显示名称/密码/角色/权限、禁用或删除账号。至少保留一个启用的管理员，不能删除或降级自己。
- **会话**：登录使用 HttpOnly、SameSite=Lax 的会话 Cookie，默认 7 天；会话保存在进程内存，重启服务后需要重新登录。密码使用 scrypt 加盐哈希，不保存明文。
- **找回管理员**：如果忘记管理员密码，可由另一个管理员重置；如果所有管理员都无法登录，停止服务后删除 `data/users.json` 会重新进入首次初始化（会清空所有账号）。

## 配置

配置优先级从低到高：

1. 内置默认值
2. `video-agent.config.json`
3. 环境变量
4. 网页设置 `data/settings.json`
5. 命令行参数

网页设置保存在 `data/settings.json`（权限 `0600`，已被 `.gitignore` 忽略），保存后会原地更新运行中的配置；新任务生效，已排队/运行中的任务使用创建时的快照。

复制示例配置后按需修改：

```bash
cp video-agent.config.example.json video-agent.config.json
```

密钥建议通过环境变量注入，不要写进仓库。完整变量见 [.env.example](.env.example)。

### 脚本模型（AIRONGCE）

设置页的「脚本模型」只保留 **AIRONGCE** 一家供应商，只填 API Key，模型通过「获取模型」在线读取：

- 地址固定为 `https://one.airongce.com/v1`，与「AI 画面生成」的 AIRONGCE 渠道共用同一个网关和 Bearer 令牌；旧设置里的 OpenAI 地址与模型会在读取个人设置时自动迁到 AIRONGCE 默认值。
- 「获取模型」调用 `GET https://one.airongce.com/v1/models` 读取当前令牌可用模型，并过滤绘图、视频、向量与语音模型，只保留可走 `chat/completions` 的文本模型；列表为空或获取失败时不会改动已保存配置。
- 温度、目标时长、分镜数量与「失败回退离线模板」都有默认值，不填也能直接生成；脚本请求仍走 `POST {baseUrl}/chat/completions`。
- 离线模板只作为兜底：没有 Key 时自动走离线模板，AIRONGCE 调用失败时按「回退离线模板」开关决定是否降级。

环境变量/配置文件仍保留 `script.provider` 的完整能力（便于 CLI 或自建网关）：

| `script.provider` | 行为 |
| --- | --- |
| `auto`（默认） | 有 `SCRIPT_API_KEY` 时调用大模型，否则使用离线模板 |
| `openai` | 调用 OpenAI 兼容的 `POST {baseUrl}/chat/completions` |
| `offline` | 内置 5 段式模板，不调用外部服务 |

相关变量：`SCRIPT_API_KEY`、`SCRIPT_BASE_URL`、`SCRIPT_MODEL`、`SCRIPT_TARGET_DURATION`、`SCRIPT_MAX_SEGMENTS`。

> 网页设置会把脚本地址固定为 AIRONGCE；通过环境变量或配置文件接入其他兼容 OpenAI Chat Completions 的服务（OpenAI、DeepSeek、通义、自建网关等）仍然可用。模型需支持 `response_format: json_object` 或至少能稳定输出 JSON；解析器也会从代码围栏/说明文字中提取 JSON。

### 配音供应商

| `tts.provider` | 行为 |
| --- | --- |
| `edge`（默认） | 微软 Edge 朗读接口，免费、无需密钥，返回句级时间戳 |
| `openai` | 调用 OpenAI 兼容的 `POST {baseUrl}/audio/speech` |
| `airongce` | 固定调用 AIRONGCE 声音大模型的 `POST https://one.airongce.com/v1/audio/speech`，只需 Key，模型/音色有内置列表 |
| `silent` | 生成静音占位音轨，仅用于演示/测试 |

相关变量：`TTS_VOICE`、`TTS_RATE`、`TTS_API_KEY`、`TTS_BASE_URL`、`TTS_MODEL`、`TTS_FALLBACK`。`TTS_FALLBACK=silent`（默认）时，配音失败会继续出片并告警；设为 `error` 则中断任务。`tts.provider=airongce` 时地址固定，`TTS_BASE_URL` 不生效；模型和音色留空会使用内置默认值。

> Edge TTS 使用的是微软 Edge 的朗读接口，不是带 SLA 的正式 Azure 服务；生产环境建议切换为已购买的 TTS 供应商。

### AI 画面生成

设置页「AI 画面生成」只保留 **AIRONGCE** 一家模型渠道：只填 AIRONGCE API 令牌，再选 `seedance2.0-mini`、`seedance2.5` 或 `MiniMax-H3`；分辨率与画面比例保留原来的可选默认值，地址、协议、提交/查询路径、轮询与超时参数全部固定，不再显示其他渠道。

`videoGen.channel` 仍接受 `bailian-wan3`、`aggregator-seedance2`、`airongce-seedance`、`custom` 和 `none`，用于旧配置、环境变量、CLI 或自建网关；网页设置保存时固定写入 `airongce-seedance`。

`videoGen.provider` 默认为 `http`，默认渠道为 AIRONGCE：服务地址 `https://one.airongce.com`、模型 `seedance2.0-mini`、提交路径 `/v1/videos`、查询路径 `/v1/videos/{id}`。**API Key 需要自己填写**（设置页「AI 画面生成」的 API Key，或 `VIDEOGEN_API_KEY`）；没有 Key 时任务会在本地预检阶段直接报错，不会发起付费请求。需要在单次任务里关闭 AI 画面时，取消创作页的「AI 生成画面」开关即可。

`protocol` 决定请求格式：`auto` 按服务地址与模型名判断——`dashscope.aliyuncs.com` 用阿里百炼异步接口，`one.airongce.com`（兼容旧的 `175.6.32.68:8081`）用 AIRONGCE 协议，`protocol=seedance` 或模型名包含 `Seedance` 时用 One API Lumi 协议，其他地址用下面的通用 HTTP 契约；也可以显式设为 `dashscope`、`seedance`、`airongce` 或 `generic`。网页设置只固定使用 AIRONGCE，入口固定为 `https://one.airongce.com`。

服务地址填的是阿里百炼（`dashscope.aliyuncs.com` / `dashscope-intl.aliyuncs.com`）时会自动纠正成异步写法：协议若是「通用 HTTP 契约」会改回 `dashscope`，提交/查询路径还是通用默认值（`/v1/videos/generations`）也会换成上面的百炼路径；只填域名（少了 `https://`）或把完整接口地址粘进「服务地址」也会被纠正。这样就不会出现平台报 `AccessDenied: current user api does not support synchronous calls`（该接口只支持异步调用，需要 `X-DashScope-Async: enable`）。

阿里百炼模式（`protocol=dashscope`）的请求与轮询：

```http
POST https://dashscope.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis
Authorization: Bearer <API_KEY>
X-DashScope-Async: enable

{"model": "wan3.0-video", "input": {"prompt": "...", "img_url": "data:image/png;base64,..."}, "parameters": {"duration": 5, "size": "720*1280"}}

GET https://dashscope.aliyuncs.com/api/v1/tasks/{task_id}
→ {"output": {"task_id": "...", "task_status": "SUCCEEDED", "video_url": "https://..."}}
```

轮询会识别 `PENDING` / `RUNNING` / `SUCCEEDED` / `FAILED` 等状态。百炼/万相 3.0 的分镜会带上角色库参考图：`media[type=reference_image]`（最多 10 张），没有参考图时才用 `media[type=first_frame]` 首帧——首帧和参考图在平台上互斥，同一请求不能混用；早期 Wan 模型仍走 `input.img_url`。

One API Lumi · Seedance（`protocol=seedance`）：

```http
POST https://nexus.cytain.com/api/v3/contents/generations/tasks
Authorization: Bearer <API_KEY>

{"model": "doubao-seedance-2-5-260628", "content": [{"type": "text", "text": "..."}], "duration": 5, "resolution": "720p", "ratio": "9:16"}

GET https://nexus.cytain.com/api/v3/contents/generations/tasks/{task_id}
→ {"id": "...", "status": "succeeded", "content": {"video_url": "https://..."}}
```

支持 `doubao-seedance-2-5-260628`（4–30 秒、最高 1080p）、`doubao-seedance-2-0-260128`（4–15 秒、最高 4k）、`doubao-seedance-2-0-fast-260128` 和 `doubao-seedance-2-0-mini-260615`（4–15 秒、最高 720p），设置页可切换。提交返回任务 `id`；轮询状态为 `queued` / `running` / `succeeded` / `failed` / `cancelled` / `expired`，成功后取 `content.video_url`。比例支持 `adaptive/21:9/16:9/4:3/1:1/3:4/9:16`，程序默认竖屏 `9:16`、`720p`。

AIRONGCE · Seedance / H3（`protocol=airongce`）：

```http
POST https://one.airongce.com/v1/videos
Authorization: Bearer <API_TOKEN>

{"model": "seedance2.5", "prompt": "...", "duration": 5, "resolution": "720P", "ratio": "16:9", "images": ["https://..."], "metadata": {"generate_audio": true}}

GET https://one.airongce.com/v1/videos/{task_id}
→ {"id": "task_xxx", "status": "SUCCESS"}

GET https://one.airongce.com/v1/videos/{task_id}/content
Authorization: Bearer <API_TOKEN>
```

AIRONGCE 只开放文档验证的三款模型：`seedance2.0-mini`（4–15 秒、480P/720P）、`seedance2.5`（4–30 秒、480P/720P/1080P）和 `MiniMax-H3`（4–15 秒、768P/2K）。Seedance 请求带 `prompt + duration + resolution + ratio + metadata.generate_audio`，其中 `generate_audio` 跟随配音总开关：关闭配音时为 `true`（让 Seedance 直接生成同期声），开启配音时为 `false`（音轨交给 TTS）。默认 `720P`、`16:9`；设置页仍可按需选择分辨率和比例。Seedance 参考图最多 4 张，程序按角色优先提交多张定妆照（网关已实测 3/4 张可提交并完成）；超过 4 张时保留前 4 张，其余角色靠提示词描述。旧配置里的像素尺寸会回退到 `720P`。

H3 使用扁平请求形状（`duration + resolution + ratio`，支持参考图和首帧）；H3 的 768P/2K 是价格档，不保证固定像素；扁平档比例支持 `16:9` / `9:16` / `1:1` / `4:3` / `3:4` / `21:9`，首帧场景自动用 `adaptive`。查询状态兼容 `queued` / `pending` / `not_start` / `submitted` / `in_progress` / `running` / `processing` / `completed` / `succeeded` / `success` / `failed` / `failure` / `cancelled` / `canceled` / `expired`；查询遇到 5xx/429/408 会继续轮询同一个任务，不会重新提交或重复扣费。完成后优先使用返回的 `output.video_url`，如果是 OSS 等外部签名直链则**不带** Bearer 或 JSON 请求头（否则签名校验会 403）；只有同源 `/v1/videos/{id}/content` 才带 Bearer 令牌，并校验内容类型、MP4 头和文件长度。取片失败时保留任务 ID，重试复用同一任务，不重新提交。参考素材必须是**公网 HTTPS URL**，不接受 Base64；本地角色图会走签名公网链接，纯本机访问且未配置公网地址时按文字生成。

> AIRONGCE 固定走 `https://one.airongce.com`，令牌通过 HTTPS 传输。旧配置里的 `http://175.6.32.68:8081`、手填地址/路径或已下线的 Seedance 2.0/Fast 会在加载时自动迁到新入口和受支持模型。

注意：One API 的 OpenAI 兼容前缀 `/v1` 不适用于 Seedance 任务接口（拼成 `/v1/api/v3/...` 会 404）；程序会自动把 `https://nexus.cytain.com/v1` 收回域名。该接口要求所有图片是**公网 HTTP(S) URL**，不接受 Base64 data URL 或 `asset://`。本程序的角色/道具图保存在本地；通过公网域名或公网 IP 访问控制台时，程序会自动识别当前访问地址，把角色/道具图以带签名的临时链接（默认 24 小时过期，只对角色库图片生效）提供给平台，含参考图的分镜可直接图生视频，不需要手填地址。仅在 localhost/局域网访问且未配置公网地址时，才会按纯文字生成并在任务告警里说明。

也可以把本控制台部署到外网后，在设置页「AI 画面生成 → 公网素材地址」显式填写它的公网地址（例如 `https://video.example.com`）并保存；服务端会生成随机令牌，通过 `/api/public/cast/{token}/{id}` 提供**无需登录、只能读取单张图**的只读链接。显式配置优先于自动识别，清除地址会同时清除令牌。图生视频的图片链接由 `/api/public/...` 提供，**不需要登录**（平台侧不会带 Cookie），反向代理需要放行该路径且不要加 Basic Auth；HTTPS 在代理上终止时请转发 `X-Forwarded-Proto`，否则自动识别会按 `http://` 生成链接。百炼 Wan 仍直接读本地图，不受影响，也不需要使用这个地址。

> **百炼的两个相反报错**：提交时缺 `X-DashScope-Async: enable` 会报 `current user api does not support synchronous calls`；任务查询接口是同步的，给查询请求加了这个头则报 `current user api does not support asynchronous calls`。现在只在**提交**请求加异步头，查询不带。
>
> 成片分镜编辑有两条路径：百炼渠道使用视频编辑模型 `wan2.7-videoedit`，走同一个 API Key 与异步任务接口，一次只处理一镜、输出 720P；AIRONGCE 等非百炼渠道则按编辑后的提示词重新生成这一镜，再抽取原分镜音轨、按原字幕时间轴重新烧录并拼接。两条路径都保留原台词与分镜时长。当前 AI 画面渠道未启用或没有 API Key 时，页面不会显示编辑入口，接口也会返回 409。
>
> 接入步骤：设置 → AI 画面生成 → 只填 AIRONGCE API 令牌并选择模型 → 保存设置 → 点「生成测试视频」。地址、协议、提交/查询路径、轮询与超时参数固定，无需填写；图生视频通常不需要填公网素材地址，通过公网域名/IP 访问控制台即可自动识别。
>
> 万相 3.0 的请求体是 `{model, input:{prompt, media[]}, parameters:{resolution, ratio, duration}}`：竖屏默认 `720P` + `9:16`，时长 2–30 秒；图生视频首帧放 `media:[{type:"first_frame", url:"data:image/png;base64,..."}]`。早期 Wan 模型仍用 `parameters.size` 与 `input.img_url`。
>
> 地址用业务空间专属域名（`https://{业务空间ID}.cn-beijing.maas.aliyuncs.com`）时，API Key、模型和地址必须在同一地域；官方文档建议生产环境使用这种域名。自定义域名/反向代理请显式选择「通用 HTTP 契约」，程序不会把它误判成百炼。

同一个测试的并发请求（双击、两个标签页、自动续查同时触发）共用一次执行，只会提交一条任务；页面成功时也会写明「本次只提交 1 次生成」。如果上一个任务还在生成时改了提示词或时长再点测试，页面会先弹确认——重新提交会再生成一条并再次扣费；只想起回旧任务就把提示词和时长改回原样。

> 反向代理/自建网关如果改写了域名和路径，请把「接口协议」显式设为「阿里百炼 DashScope」，否则无法识别为百炼接口。

通用 HTTP 契约（`protocol=generic`，任务创建时打开“AI 画面”开关）：

接口约定（`baseUrl` + `submitPath`）：

```http
POST {baseUrl}{submitPath}
Content-Type: application/json

{
  "model": "video-gen-1",
  "prompt": "...",
  "duration_sec": 5,
  "aspect_ratio": "9:16",
  "image": "data:image/png;base64,...",
  "reference_images": [
    {"role": "character", "name": "林小满", "image": "data:image/png;base64,..."}
  ]
}
```

`image` 与 `reference_images` 只在有参考图时出现：第一个出场角色（没有角色则取第一张参考图）同时作为首帧 `image`，所有出场角色/道具按顺序放进 `reference_images`。没有参考图时就是纯文生视频，请求体只有前四个字段。图片以 data URL 传输，单张上限 8MB，支持 jpg/png/webp。

返回 `{"video_url":"https://..."}` 表示同步完成；返回 `{"id":"task-1"}` 或 `{"task_id":"task-1"}` 表示异步任务。随后轮询：

```http
GET {baseUrl}{pollPath}    # pollPath 中的 {id} 会替换为任务 ID
```

状态为 `queued` / `running` / `succeeded` / `failed`；成功后返回 `video_url`。响应字段兼容 `{"data": {...}}` 包裹。下载后会用 ffprobe 校验，失败时按 `videoGen.fallbackToMaterials` 回退素材库或渐变背景。

状态与地址字段的兼容：除了 `status` / `state` 与 `video_url`，也识别嵌套结构（`data.status`、`data.task.status`、`data.output.video_url`、`output.url`、`videos[0].file_url` 等）与数组；封面、缩略图字段会被跳过。任务已完成但没解析到地址时，错误信息会带上响应结构摘要，提示用「视频地址字段」补一条点号路径（如 `data.output.video_url`），配置后没取到会自动回退识别。

相关变量：`VIDEOGEN_CHANNEL`、`VIDEOGEN_PROVIDER`、`VIDEOGEN_PROTOCOL`、`VIDEOGEN_BASE_URL`、`VIDEOGEN_MODEL`、`VIDEOGEN_API_KEY`、`VIDEOGEN_SUBMIT_PATH`、`VIDEOGEN_POLL_PATH`、`VIDEOGEN_RESULT_PATH`、`VIDEOGEN_PUBLIC_BASE_URL`、`VIDEOGEN_PUBLIC_ASSET_TOKEN`。网页设置优先于这些变量；网页「AI 画面生成」固定使用 AIRONGCE，日常使用只需在设置页填 AIRONGCE API 令牌并选择模型。

> 默认内置阿里百炼（DashScope）异步视频协议；通用 HTTP 契约适合自建网关和 One API Lumi 之外的聚合平台。使用 Runway、可灵、即梦等其它模型时，请通过网关把厂商 API 适配成通用格式。

### 角色参考图生成

设置页的「AI 角色图生成」只保留 **AIRONGCE** 一家供应商：

- 只填 AIRONGCE API Key；地址固定为 `https://one.airongce.com/v1`，图片请求走 `POST {baseUrl}/images/generations`，不会沿用「AI 画面生成」或自定义网关的地址。
- 先填 Key 再点「获取模型」，调用 `GET https://one.airongce.com/v1/models` 读取当前令牌可用的图片模型；设置只展示声明支持 `image-generation` 且实测可用的 Wan 2.7 系列。模型选择与 Key 必须属于同一个 AIRONGCE 令牌。
- 尺寸固定为 `2K`，负向提示词、提示词改写、轮询等参数全部使用平台默认；请求体只发送模型、提示词、`n` 和尺寸，避免把百炼专用参数发给 AIRONGCE。
- 当前 AIRONGCE 网关的 `qwen-image-3.0-pro` 计费声明为 1K/2K，但图片接口又要求 `width*height`，两者互斥；设置页暂不提供该模型，选 Wan 2.7 可正常生成。
- 返回的图片地址可能是外部 OSS 签名直链，下载时不会带 API Bearer 令牌；下载后仍用 ffprobe 校验，成功后入库。
- 「AI 角色图生成」卡片有「测试连接」按钮：使用已保存的 Key 和模型真实生成一张 1K 小图，成功显示供应商、模型和尺寸，失败显示具体原因；测试图只用于校验，不写入角色库，但会消耗一次图片生成额度。

旧版本保存的百炼角色图配置会在读取个人设置时迁移到 AIRONGCE 默认值；两家平台的 API Key 不通用，旧百炼 Key 会被清空，需要重新填写 AIRONGCE 令牌。

### 抖音个人号小程序投稿

个人主体无法创建网站应用，拿不到 `client_key` / `client_secret`，因此不能走 OAuth `video.create`。个人号可以用抖音官方的 **短视频自主挂载 + 发布抖音视频 JSAPI**：在个人主体小程序里选择成片，拉起抖音发布页，由用户确认后发布。

前置条件：

1. 在[抖音开放平台](https://developer.open-douyin.com/)创建**个人主体小程序**，拿到 `appid`。
2. 申请并开通「短视频自主挂载」能力（通常 2–3 个工作日；只做发布、内容单薄的小程序可能被驳回）。
3. 绑定一个普通抖音号：已实名认证的成年人、近 90 天无违规；短视频挂载要求账号有效粉丝数 **> 500**。粉丝数只是账号侧资格，不等于能力审核一定通过。
4. 小程序端源码在 `miniapp/`（见 PR #69），把 `miniapp/project.config.json` 的 AppID 换成自己的，用抖音开发者工具上传并审核。

网页侧使用：

1. 打开「设置 → 抖音发布」，接入方式选「个人号小程序投稿」并保存。这个模式不需要 `client_key` / `client_secret`。
2. 在「设置 → AI 画面生成」配置可公网访问的 `videoGen.publicBaseUrl`（https）。生成成片后，任务详情页可以生成手机下载二维码；没有公网地址时仍可直接下载成片。
3. 手机扫码下载成片到相册，打开小程序，进入发布页选择这条成片，填写标题/话题，点「发布到抖音」，在抖音发布器里确认。

说明：

- 小程序用 `tt.chooseVideo` 从相册取本地 `ttfile`，再通过 `open-type="uploadDouyinVideo"` 的 `onUploadDouyinVideo` 发布；不经过服务端静默发布，也没有发布结果回调。
- 小程序也支持带 `videoUrl` 参数打开后先下载成片，但 `tt.downloadFile` 需要把公网域名加入小程序的 downloadFile 合法域名；相册方式不需要。
- 个人主体小程序、能力审核、账号绑定和真机发布都由抖音控制；没有 AppID 和审核通过前无法做端到端验证。

### 抖音开放平台

1. 在[抖音开放平台](https://developer.open-douyin.com/)创建应用，获取 `client_key` 与 `client_secret`。
2. 为应用申请 `user_info` 与 `video.create` 权限，并配置回调地址，例如 `http://127.0.0.1:8787/api/douyin/callback`。
3. 在网页「设置 → 抖音开放平台」填入应用信息，保存后点击「授权抖音」。
4. 授权成功后，在任务详情或「发布」页填写文案并发布。

说明：

- 未填写 `redirectUri` 时，默认使用 `http://<server.host>:<server.port>/api/douyin/callback`；设置页会显示当前生效地址。
- 授权令牌保存在 `.cache/douyin-token.json`（`0600`），发布历史保存在 `data/publishes.json`。
- 发布文案限制 55 个字符；发布前会确保令牌有效，过期前 60 秒自动刷新。
- 开放平台的应用审核、权限与沙箱限制由抖音控制；未通过审核的应用可能无法真正发布。
- 发布失败会返回抖音接口的错误码与描述，便于排查。

相关变量：`DOUYIN_MODE`（`open-platform` 或 `miniapp`）、`DOUYIN_CLIENT_KEY`、`DOUYIN_CLIENT_SECRET`、`DOUYIN_REDIRECT_URI`、`DOUYIN_SCOPE`、`DOUYIN_API_BASE_URL`。`miniapp` 模式不需要 client_key/client_secret。

### 抖音 H5 投稿接口

如果应用拿不到 `video.create.bind`（静默发布）权限，可以走官方 H5 投稿：外部程序把成片上传到自己的公网存储，再调用本服务的 H5 接口获取分享链接/二维码；用户在抖音里确认发布，抖音通过 Webhook 回传结果。**H5 不能完全静默，最后一步必须由用户确认。**

1. 在开放平台为应用申请 `h5.share`（H5 场景）、`open.get.ticket`、`jump.basic`，以及新版抖音要求的 `aweme.share`（投稿）和 `aweme.forward`（生成/查询 share_id）；具体以开放平台当前要求为准。个人主体能否申请取决于抖音当前政策，以开放平台控制台实际显示为准。
2. 在控制台「设置 → 开发配置 → Webhooks」把请求网址填为 `https://<你的公网域名>/api/douyin/webhook`，并订阅 `create_video` 事件；服务会自动回应 `verify_webhook` 的 challenge。
3. 用有「发布」菜单权限的账号调用：

```http
POST /api/douyin/h5/share
Content-Type: application/json

{
  "taskId": "外部系统任务 ID（可选，原样回传）",
  "videoUrl": "https://cdn.example.com/final.mp4",
  "title": "短剧标题",
  "hashtags": ["短剧", "AI成片"],
  "shareToPublish": true,
  "callbackUrl": "https://your-app.example.com/douyin/callback"
}
```

返回 `share.schema`（`snssdk1128://...`，可直接生成二维码或在手机端打开）、`share.shareId` 和过期时间；`share.state` 初始为 `pending`。

- `GET /api/douyin/h5/shares/:shareId` 查询状态，成功后包含 `itemId`、`videoId`、`openId`。
- Webhook 使用 `X-Douyin-Signature: sha1(client_secret + 原始 body)` 校验；未知 `share_id` 会被安全忽略。
- 配置 `callbackUrl` 后，服务会在收到成功回调时再向该地址 POST 一次；请求头 `X-DSH-Signature: sha1(client_secret + 原始 body)`，失败只记日志，不阻塞抖音重试，调用方可继续轮询查询接口。
- `videoUrl` 必须是公网可访问的 https 地址（mp4/mov，单文件不超过 128MB）；外部程序需自行提供公网存储。
- 记录保存在 `data/douyin-h5-shares.json`，最多保留 200 条。

相关变量：`DOUYIN_CLIENT_KEY`、`DOUYIN_CLIENT_SECRET`、`DOUYIN_API_BASE_URL`。

### 视频与字幕

- 默认 1080×1920、30fps、H.264 + AAC。
- 每个分镜时长 = 配音时长 + `video.tailPaddingSec`（默认 0.4s），且不小于 `video.minSegmentSec`。
- 字幕优先使用 TTS 返回的句级时间戳；没有时间戳时按字符占比估算。字幕按 `subtitles.maxCharsPerLine × maxLines` 拆屏，手动换行避免溢出。
- 分镜之间统一使用 `fade` 淡入淡出（`video.transitionDurationSec`，默认 0.2s）。
- 字幕字体默认 `Noto Sans CJK SC`，可通过 `subtitles.fontFamily` 或 `SUBTITLE_FONT` 修改。

## CLI

```text
video-agent create --topic "主题" [选项]
video-agent materials add <文件...> [--tags 城市,夜景]
video-agent materials list [--json]
video-agent serve [--port 8787] [--host 127.0.0.1]
```

常用选项：

| 选项 | 说明 |
| --- | --- |
| `-t, --topic <主题>` | 视频主题（必填） |
| `-c, --config <路径>` | 配置文件，默认 `./video-agent.config.json` |
| `--out <目录>` | 成片输出目录 |
| `--offline` | 强制使用离线脚本模板 |
| `--silent` | 使用静音占位配音（仅演示/测试） |
| `--voice <音色>` | 覆盖 TTS 音色 |
| `--story <文本>` | 剧本/大纲，分镜按剧本生成 |
| `--cast <id,id>` | 使用角色库中的角色/道具（默认全部） |
| `--width/--height` | 覆盖输出尺寸，默认 1080×1920 |
| `--json` | 以 JSON 输出结果 |

`serve` 会同时启动网页控制台与 API，默认只监听 `127.0.0.1:8787`。

## HTTP API

```bash
pnpm dev serve --port 8787
```

启动后访问 `http://127.0.0.1:8787/` 打开网页控制台，`/api` 返回接口清单。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api` | 接口清单 |
| `GET` | `/api/auth/session` | 当前登录状态；未初始化时 `needsSetup: true` |
| `POST` | `/api/auth/setup` | 首次创建管理员，`{username,displayName?,password}` |
| `POST` | `/api/auth/login` | 登录，`{username,password}`，返回会话 Cookie |
| `POST` | `/api/auth/logout` | 退出登录并清除 Cookie |
| `GET/POST` | `/api/users` | 用户列表 / 添加用户（仅管理员） |
| `PATCH/DELETE` | `/api/users/:id` | 修改（密码/角色/权限/禁用）/ 删除用户（仅管理员） |
| `GET/PUT` | `/api/settings` | 读取/保存设置（密钥只返回是否已配置；保存需要 `settings` 权限） |
| `POST` | `/api/settings/script/models` | 用 `{"apiKey":"…"}`（留空则用已保存的 Key）在线获取 AIRONGCE 脚本模型，返回过滤后的 `models` 与平台总数 `total` |
| `POST` | `/api/settings/test` | 测试设置配置，`{"kind":"script"\|"tts"\|"videogen"\|"douyin"}`；`videogen` 可带 `prompt`、`durationSec`（3 或 5）与 `resumeTaskId`，返回测试视频地址，或在未出片时返回 `pending` 与 `taskId` |
| `GET` | `/api/settings/test/video/:name` | 读取最近生成的 AI 画面测试视频（需要 `settings` 权限） |
| `GET/POST` | `/api/cast` | 角色/道具列表 / 添加（multipart：`kind`、`name`、`description?`、`file?`） |
| `PATCH/DELETE` | `/api/cast/:id` | 修改设定 / 删除 |
| `GET` | `/api/cast/:id/image` | 参考图 |
| `POST` | `/api/cast/:id/image` | 更换参考图（multipart：`file`） |

| `GET/POST` | `/api/materials` | 素材列表 / 上传（multipart：`file`、`title`、`tags`） |
| `GET/DELETE` | `/api/materials/:id` | 素材详情 / 删除 |
| `GET` | `/api/materials/:id/file` | 素材文件（支持 Range） |
| `POST` | `/api/scripts/generate` | 预览脚本，`{topic,story?,castIds?,visualStyle?,maxSegments?,durationMode?,segmentsMode?}`；`durationMode:"auto"` 时不传固定目标，返回每镜 `estimatedDurationSec` 与整片 `estimatedDurationSec`；`segmentsMode:"auto"` 时由模型按剧情决定镜头数 |
| `POST` | `/api/scripts/refine` | 对话优化分镜，`{topic,story?,script,settings,cast?,messages}`；返回 `reply`，以及可选的完整 `script` 和更新后的 `review`；需要配置脚本大模型 |
| `GET/POST` | `/api/videos` | 任务列表 / 创建任务 |
| `GET` | `/api/videos/:id` | 任务详情（脚本、分镜、成片信息） |
| `POST` | `/api/bgm` | 上传背景音乐（multipart `file`，mp3/wav/m4a/aac/ogg） |
| `GET` | `/api/bgm/:id` | 试听已上传的背景音乐 |
| `POST` / `DELETE` | `/api/videos/:id/bgm` | 给成片添加/更新背景音乐，或移除并恢复原成片 |
| `GET` | `/api/videos/:id/video` | 成片（支持 Range） |
| `GET` | `/api/videos/:id/poster` | 播放器封面（JPEG） |
| `GET` | `/api/videos/:id/subtitles` | SRT 字幕 |
| `GET` | `/api/videos/:id/script` | 脚本 JSON |
| `GET` | `/api/videos/:id/result` | 执行结果 JSON |
| `POST` | `/api/videos/:id/publish` | 开放平台模式发布到抖音，`{text,coverTsp?}` |
| `POST` | `/api/videos/:id/douyin/miniapp` | 个人号小程序投稿：为成片生成手机下载二维码和临时公网视频地址 |
| `GET` | `/api/videos/:id/publish` | 该任务的发布记录 |
| `GET` | `/api/publishes` | 全部发布记录 |
| `GET` | `/api/douyin/status` | 抖音配置/授权状态 |
| `POST` | `/api/douyin/h5/share` | 外部程序创建 H5 投稿分享，`{videoUrl,taskId?,title?,hashtags?,shareToPublish?,callbackUrl?}` |
| `GET` | `/api/douyin/h5/shares` | H5 投稿记录 |
| `GET` | `/api/douyin/h5/shares/:shareId` | H5 投稿状态 |
| `POST` | `/api/douyin/webhook` | 抖音 Webhook（公开，签名校验） |
| `GET` | `/api/public/video/...` | 签名临时成片地址，供抖音下载；无需登录，24 小时过期 |
| `GET` | `/api/douyin/authorize` | 获取授权 URL |
| `GET` | `/api/douyin/callback` | OAuth 回调 |
| `POST` | `/api/douyin/refresh` | 手动刷新令牌 |
| `POST` | `/api/douyin/disconnect` | 断开授权 |

创建任务示例（先登录，Cookie 会保存到 `/tmp/video-agent.cookies`）：

```bash
curl -s -c /tmp/video-agent.cookies -X POST http://127.0.0.1:8787/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"admin","password":"你的密码"}'

curl -s -b /tmp/video-agent.cookies -X POST http://127.0.0.1:8787/api/videos \
  -H 'content-type: application/json' \
  -d '{"topic":"城市夜景","targetDurationSec":30,"maxSegments":4,"ttsProvider":"edge","subtitlesEnabled":true,"videoGenEnabled":false}'
```

带剧本与角色时：

```bash
curl -s -b /tmp/video-agent.cookies -X POST http://127.0.0.1:8787/api/videos \
  -H 'content-type: application/json' \
  -d '{"topic":"钟表店","story":"林小满在钟表店遇到一位神秘客人。","castIds":["<角色 id>"],"maxSegments":4}'
```

`story` 最多 6000 个字符；`castIds` 省略表示使用角色库全部设定，传入不存在的 id 会直接返回 400。创建任务前会先做本地预检，配置、参考图或运行环境有问题时返回 400（`PREFLIGHT_FAILED` / `INVALID_OPTIONS` / `CAST_NOT_FOUND`），不会先调用模型。

除 `/api`、`/api/auth/*` 与抖音 OAuth 回调外，所有 API 都需要登录会话。接口按菜单权限校验：创作对应脚本/创建任务，任务对应任务读取，角色库对应角色/道具读写，素材库对应素材读写，发布对应抖音与发布记录；设置写操作需要 `settings` 权限，用户管理仅管理员可用。

任务状态为 `queued` / `running` / `succeeded` / `failed`。任务在进程内串行执行；重启后内存中的任务列表会丢失，但已生成的 `output/` 目录仍在。

## 输出结构

```text
output/<jobId>/
├── video.mp4        # 成片
├── poster.jpg       # 播放器封面
├── subtitles.srt    # 全片字幕
├── script.json      # 脚本与分镜关键词
├── result.json      # 每个分镜的素材/生成画面、配音、时长、字幕、背景音乐信息
├── segments/        # 分镜中间文件（含 ASS 字幕、背景图）
└── error.json       # 失败时记录错误
```

`result.json` 中的每个分镜带有 `source`：`material`（素材库）、`generated`（AI 生成）或 `background`（渐变背景）；图生视频的分镜额外带 `imageToVideo: true`，并记录本镜 `shotPrompt`、`cues` 与当前渲染文件。顶层还有 `story`、`cast`（本片使用的角色/道具）、`bgm`（背景音乐 id、音量、更新时间）与 `warnings`（离线脚本、静音配音、画面回退等降级提示）。

## 剧本与角色一致性

- **剧本**：创作页可粘贴剧本/故事大纲（最多 6000 字），脚本模型会按剧本改编成分镜；不填时只围绕主题创作。离线模板没有理解能力，会把剧本首句带进分镜并在任务里告警提示“离线模板不改编剧本”。
- **角色库**：`cast/` 目录保存角色（`character`）与道具（`prop`）的设定和参考图，索引为 `cast/.cast.json`。名称唯一（不区分大小写），参考图支持 jpg/png/webp；直接把图片放进 `cast/` 也会自动导入（`char-` / `prop-` 前缀决定类型）。
- **一致性怎么生效**：分镜的 `cast` 字段按名称匹配角色库 → 把外观设定写进提示词（`场景/镜头/人物/道具/一致性要求`）→ 有参考图时作为图生视频输入；同一设定可跨任务复用。
- **预检**：`preflightVideoJob` 在本地检查脚本/配音密钥、AI 画面地址与路径、剧本长度、参考图是否存在、目录是否可写、ffmpeg/ffprobe 是否可用；`POST /api/videos` 入队前和流水线开始时各跑一次（媒体工具探测有缓存）。错误统一带 `【阶段】` 前缀，任务详情显示 `errorStage`。
- **降级告警**：离线脚本、静音配音、AI 画面回退都会写进任务的 `warnings`，在任务详情顶部展示，不再静默继续。

## 素材库

素材库默认是 `./materials/`，索引保存在 `.materials.json`（自动维护）。添加素材：

```bash
# 本地文件
pnpm dev materials add ./clips/city-night.mp4 --tags 城市,夜景

# 查看
pnpm dev materials list
```

素材标签来源：文件名分词（`city-night_01.mp4` → `city`、`night`、`01`）+ 自定义标签。匹配时：

1. 分镜关键词命中标签得分最高；
2. 其次匹配标题/文件名；
3. 未命中时默认生成渐变背景（`materials.allowUnmatched=true` 可改为使用任意未使用素材）。

脚本生成时会把素材库标签一起传给大模型，引导它优先选择能匹配到素材的关键词。

## 测试

```bash
pnpm typecheck
pnpm test
```

测试包含：

- 单元测试：脚本 JSON 解析/归一化（含 `scene`/`shot`/`cast`）、配置合并与设置持久化、用户存储/密码哈希/权限归一化、字幕拆屏与时间码、Edge 元数据解析、素材标签与匹配、抖音 OAuth/上传/发布（本地 mock）、HTTP 文生/图生视频提交/轮询/下载、角色库 CRUD 与自动导入、预检规则。
- 集成测试：用离线脚本 + 静音配音跑完整链路，并用 ffprobe 校验成片；启动真实 HTTP 服务，覆盖首次初始化、登录/登出、菜单权限与用户管理、静态页面、设置读写与密钥屏蔽、素材上传/Range 播放、脚本预览、任务轮询、抖音授权回调与发布、断开授权；角色库 CRUD/参考图、带剧本与角色的任务、预检拦截。
- 流水线测试覆盖 AI 生成画面、失败回退，以及剧本 + 角色参考图的图生视频请求。

集成测试需要 ffmpeg 与 CJK 字体；CI 会自动安装 `fonts-noto-cjk`。

## 已知限制与下一步

- 抖音发布依赖开放平台应用权限与审核；自动化测试使用本地 mock，未在真实账号上验证发布结果。
- AI 画面生成内置阿里百炼（DashScope）异步协议与通用 HTTP 契约；其它厂商需通过网关适配。DashScope 模式的图生视频只发首帧 `img_url`，多张角色参考图请用通用 HTTP 契约。
- 角色一致性依赖参考图与提示词，不是人脸/物体特征锁定；参考图角度差异过大时仍可能出现外观漂移。
- 素材匹配是关键词规则，不是向量语义检索；素材少时观感主要依赖渐变背景。
- 单进程串行任务，未做任务持久化/断点续跑；适合单机 MVP。
- 转场是固定的淡入淡出，暂未提供多种转场模板。
- 未配置大模型密钥时脚本来自离线模板，内容质量有限；配置 `SCRIPT_API_KEY` 后走真实模型。
- Edge TTS 依赖第三方接口，稳定性和音色受微软服务影响；可切换到 `openai` 兼容供应商。
- 账号体系是本地账号密码，不包含 SSO、邮箱验证或找回密码邮件；忘记密码需要其他管理员重置，或删除 `data/users.json` 重新初始化。
- 会话保存在进程内存，服务重启后所有用户需要重新登录；多实例部署需要改为共享会话存储。
- 网页控制台与 API 默认只监听本机；即使有账号体系，也不建议直接暴露到公网，远程访问请放在 HTTPS 反向代理之后。

## 目录结构

```text
src/
├── cli.ts                 # 命令行入口
├── pipeline.ts            # 主流程编排
├── config.ts              # 配置加载/校验
├── preflight.ts           # 调用模型前的本地预检与错误阶段
├── script/                # 脚本供应商（openai / offline）与 JSON 归一化
├── cast/                  # 角色/道具库、名称解析与分镜提示词
├── tts/                   # 配音供应商（edge / openai / silent）与时间戳估算
├── materials/             # 素材库、索引、匹配规则
├── videogen/              # 通用 HTTP 文生/图生视频供应商
├── publish/               # 抖音 OAuth、令牌与发布记录
├── media/                 # ffmpeg/ffprobe 封装、渐变背景生成
├── subtitles/             # ASS/SRT 字幕生成
├── render/                # 分镜渲染与成片拼接
├── server/                # HTTP API、任务队列、测试视频、设置/用户存储、会话鉴权
└── util/                  # 文件、文本、时间码工具
web/                       # 无构建步骤的网页控制台（原生 ES Modules）
cast/                      # 角色/道具设定与参考图（运行时数据，已 gitignore）
data/                      # 运行时数据：settings.json、users.json（已 gitignore）
```

## License

MIT
