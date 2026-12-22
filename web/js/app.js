import { api, replaceCastImage, uploadCast, uploadMaterial } from "./api.js";
import { icon, hydrateIcons } from "./icons.js";

const AIRONGCE_TTS_MODELS = [
  ["qwen-audio-3.1-tts-plus", "Qwen Audio 3.1 TTS Plus · 高质量（推荐）"],
  ["qwen-audio-3.1-tts-flash", "Qwen Audio 3.1 TTS Flash · 低延迟"],
  ["qwen-audio-3.0-tts-plus", "Qwen Audio 3.0 TTS Plus"],
];
const AIRONGCE_TTS_VOICES = [
  ["longanlingxin_v3.1", "龙安灵心 · v3.1 女声"],
  ["xunanchuan_v3.1", "许南川 · v3.1 男声"],
  ["longanhuan_v3.1", "龙安欢 · v3.1 女声"],
  ["longanfengyue_v3.1", "龙安风悦 · v3.1 女声"],
];
const AIRONGCE_TTS_BASE_URL = "https://one.airongce.com/v1";
/** 自动分镜上限，和 src/script/auto.ts 保持一致。 */
const AUTO_SEGMENTS_MAX = 10;

const EDGE_VOICES = [
  ["zh-CN-XiaoxiaoNeural", "晓晓 · 女声（默认）"],
  ["zh-CN-YunxiNeural", "云希 · 男声"],
  ["zh-CN-XiaoyiNeural", "晓伊 · 女声"],
  ["zh-CN-YunjianNeural", "云健 · 男声"],
  ["zh-CN-YunyangNeural", "云扬 · 男声"],
  ["zh-CN-XiaochenNeural", "晓辰 · 女声"],
  ["zh-CN-liaoning-XiaobeiNeural", "晓北 · 东北女声"],
  ["zh-CN-shaanxi-XiaoniNeural", "晓妮 · 陕西女声"],
  ["zh-HK-HiuMaanNeural", "曉曼 · 粤语女声"],
  ["zh-TW-HsiaoChenNeural", "曉臻 · 台湾女声"],
];

const TOPIC_SUGGESTIONS = [
  "城市夜景怎么拍才有电影感",
  "3 分钟学会一杯手冲咖啡",
  "新手第一次去健身房该练什么",
  "周末去海边小镇的两天一夜",
  "如何挑选一台适合自己的相机",
];

const STAGES = [
  { key: "queued", label: "排队等待" },
  { key: "preflight", label: "检查配置" },
  { key: "script", label: "生成脚本" },
  { key: "tts", label: "合成配音" },
  { key: "visual", label: "准备画面" },
  { key: "render", label: "剪辑分镜" },
  { key: "concat", label: "拼接成片" },
  { key: "done", label: "完成" },
];

const MENU_META = [
  { key: "create", label: "创作", desc: "生成脚本、创建视频" },
  { key: "jobs", label: "任务", desc: "查看进度、播放与下载成片" },
  { key: "cast", label: "角色库", desc: "管理角色/道具设定与参考图" },
  { key: "materials", label: "素材库", desc: "上传、预览与删除素材" },
  { key: "publish", label: "发布", desc: "抖音授权与发布记录" },
  { key: "settings", label: "设置", desc: "模型、抖音与系统配置" },
];

const MENU_KEYS = MENU_META.map((item) => item.key);

const STAGE_INDEX = {
  queued: 0,
  preflight: 1,
  script: 2,
  tts: 3,
  materials: 4,
  videogen: 4,
  render: 5,
  concat: 6,
  done: 7,
};

const CAST_KIND_LABEL = { character: "角色", prop: "道具" };

const VIDEO_PROTOCOL_OPTIONS = [
  ["auto", "自动（按服务地址）"],
  ["dashscope", "阿里百炼 DashScope"],
  ["seedance", "One API Lumi Seedance"],
  ["airongce", "AIRONGCE Seedance"],
  ["generic", "通用 HTTP 契约"],
];

const STAGE_LABEL = Object.fromEntries(STAGES.map((stage) => [stage.key, stage.label]));

const STATUS_TEXT = {
  queued: "排队中",
  running: "生成中",
  paused: "已暂停",
  succeeded: "已完成",
  failed: "失败",
};

const STATUS_CLASS = {
  queued: "pill-soft",
  running: "pill-info",
  paused: "pill-soft",
  succeeded: "pill-success",
  failed: "pill-danger",
};

/** 上一次未出片的 AI 画面测试任务；再次点击时复用它，避免重复扣费。 */
let pendingVideoTest = null;
// 测试视频超时后自动继续查询，避免用户反复点、反复提交（会重复扣费）。
let videoTestAuto = { timer: 0, startedAt: 0, taskId: "" };

function stopVideoTestAuto() {
  if (videoTestAuto.timer) {
    clearTimeout(videoTestAuto.timer);
    videoTestAuto.timer = 0;
  }
}

function formatWaited(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const state = {
  user: null,
  permissions: [],
  users: [],
  booted: false,
  registration: { enabled: false, mailConfigured: false, allowedEmailDomains: [] },
  authEmail: "",
  settings: null,
  platformSettings: null,
  jobs: [],
  job: null,
  materials: [],
  cast: [],
  castIds: null,
  castUploadFile: null,
  douyin: null,
  publishes: [],
  scriptPreview: null,
  scriptChat: null,
  previewStale: false,
  createDialogue: false,
  createTopic: "",
  createStory: "",
  pollTimer: null,
  jobWatch: null,
  uploadFile: null,
  castDenied: false,
  route: { name: "create" },
};

const view = document.getElementById("view");

/* ---------------- utils ---------------- */

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function attr(value) {
  return esc(value);
}

function formatDate(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "—";
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes} 分 ${rest} 秒`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function toast(message, type = "info") {
  const container = document.getElementById("toasts");
  const node = document.createElement("div");
  node.className = `toast ${type}`;
  const iconName = type === "success" ? "check-circle" : type === "error" ? "alert" : "info";
  node.innerHTML = `${icon(iconName, 16)}<div>${esc(message)}</div>`;
  container.appendChild(node);
  setTimeout(() => {
    node.style.opacity = "0";
    node.style.transform = "translateY(6px)";
    node.style.transition = "all .2s ease";
    setTimeout(() => node.remove(), 220);
  }, type === "error" ? 6000 : 4200);
}

function loadingView(text = "正在加载…") {
  return `<div class="loading-view"><span class="spinner"></span><span>${esc(text)}</span></div>`;
}

function errorView(error) {
  return `<div class="empty-state">
    <div class="empty-icon">${icon("alert", 30)}</div>
    <h3>加载失败</h3>
    <p>${esc(error instanceof Error ? error.message : String(error))}</p>
    <button class="btn btn-primary" id="retry-btn" type="button">重新加载</button>
  </div>`;
}

function emptyState(iconName, title, text, actionHtml = "") {
  return `<div class="empty-state">
    <div class="empty-icon">${icon(iconName, 30)}</div>
    <h3>${esc(title)}</h3>
    <p>${esc(text)}</p>
    ${actionHtml}
  </div>`;
}

function statusBadge(status) {
  return `<span class="pill ${STATUS_CLASS[status] ?? "pill-soft"}">${STATUS_TEXT[status] ?? status}</span>`;
}

function setPage(crumb, title) {
  document.getElementById("crumb").textContent = crumb;
  document.getElementById("page-title").textContent = title;
  document.title = `${title} · 融策 AI STUDIO 4.2.35`;
}

function setActiveNav(name) {
  for (const link of document.querySelectorAll("#nav a")) {
    const active = link.dataset.nav === name;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

function clearPoll() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  state.jobWatch?.stop();state.jobWatch=null;
}

function creationTypes(){
  return [
    ["drama","写剧情","审分镜"],["ad","填卖点","审广告"],["explain","写要点","审讲解"],["free","写想法","审分镜"],
    ["remix","传样片","审改编"],["motion","选动作","审动作"],["avatar","写口播","审口播"]
  ];
}
function creationUrl(index){
  const type=creationTypes()[index];
  return "#/create"+(type?"/"+type[0]:"");
}
function ideaFormat(text){
  if(/动作复刻|动作迁移|模仿动作/.test(text))return 5;
  if(/视频复刻|复刻视频|改编样片/.test(text))return 4;
  if(/数字人|口播/.test(text))return 6;
  if(/广告|商品|带货|推广/.test(text))return 1;
  if(/讲解|科普|教程/.test(text))return 2;
  return /短剧|故事|剧情/.test(text)?0:3;
}
function startWriting(format,topic,story){
  state.workingDraft=null;state.openDraft=null;
  Object.assign(state,{formatIndex:undefined,scriptPreview:null,scriptChat:null,createTopic:"",createStory:"",castIds:null,createDialogue:false,previewStale:false});
  state.writing={format,topic,story};
  location.hash=creationUrl(format);
}
function renderHub(templates){
  const jobs=state.permissions.includes("jobs"),all=formats();
  setPage("创作",templates?"模板中心":"工作台首页");
  view.innerHTML=`<div class="studio-hub">
    ${templates?`<header class="page-head"><h2>模板中心</h2><p>预览 8 秒动画，选用脚本或创作要求。人物和素材可在下一步添加。</p></header>
      <div class="hub-filters"><input class="input" type="search" placeholder="搜索类型、主题或关键词" aria-label="搜索模板">
      <select class="select" aria-label="模板类型"><option value="">全部类型</option>${all.map((f,i)=>`<option value="${i}">${f.name}</option>`).join("")}</select></div>`:
    `<section class="hub-intro">
      <h2>今天想拍什么？</h2>
      <form><input class="input" required maxlength="200" aria-label="创作想法" placeholder="例如，给折叠咖啡杯做一条 15 秒广告">
      <select class="select" aria-label="创作类型"><option value="">自动匹配类型</option>${all.map((f,i)=>`<option value="${i}">${f.name}</option>`).join("")}</select>
      <button class="btn btn-primary">开始策划 →</button></form>
      <details class="welcome-steps"><summary>第一次使用？从这里开始</summary>
      <ol><li>写一句想法，或选择下方的示例。</li><li>核对类型、时长和素材，生成分镜或免费按行拆镜。</li><li>先免费预演，确认费用后制作。进度与下载在任务页。</li></ol></details>
      <small id="hub-match" role="status">输入想法后可调整类型。开始策划不调用模型。</small>
      <div class="hub-types">${all.map((f,i)=>`<a href="${creationUrl(i)}">${icon(f.icon,16)}${f.name}</a>`).join("")}</div>
    </section>`}
    <section id="hub-drafts"></section>
    ${templates?"":'<div class="coach-entry"><strong>AI 导演</strong><span>填写主题后，在工作台展开「AI 导演」，可多轮改稿并保留项目设定。</span><a href="#/create/drama">短剧策划 →</a><a href="#/create/ad">广告策划 →</a></div>'}
    ${jobs&&!templates?'<section id="hub-jobs"></section>':""}
    <section><div class="row-between"><h3>${templates?"内置模板":"精选模板"}</h3>${templates?"":'<a href="#/templates">全部模板 →</a>'}</div>
    <div class="hub-grid">${all.map((f,i)=>{
      if(!templates&&![0,1,4,6].includes(i))return "";
      const path="/examples/"+creationTypes()[i][0];
      return `<article class="card" data-template="${i}"><video controls playsinline muted preload="none" aria-label="${f.name}示例" src="${path}.mp4" poster="${path}.jpg"></video>
        <div><small>${f.name} · 8 秒示例</small><strong>${esc(f.topic)}</strong>
        <button class="btn btn-sm" type="button">${i===6?"套用口播稿":i>=4?"套用创作要求":"套用脚本"} →</button></div></article>`;
    }).join("")}</div><p id="hub-empty" hidden>没有匹配的模板，请尝试其他关键词或类型。</p></section>
    </div>`;
  const hub=view.querySelector(".studio-hub"),q=s=>hub.querySelector(s);
  const input=q("input"),select=q("select");
  if(templates){
    const filter=()=>{
      let count=0;
      for(const el of hub.querySelectorAll("[data-template]")){
        const i=el.dataset.template,f=all[i];
        el.hidden=!!(select.value&&select.value!==i)||![f.name,f.topic,f.desc,f.example].join(" ").toLowerCase().includes(input.value.trim().toLowerCase());
        if(el.hidden){const v=el.querySelector("video");if(!v.paused)v.pause()}else count++;
      }
      q("#hub-empty").hidden=count>0;
    };
    input.oninput=select.onchange=filter;
  }else {
    input.oninput=select.onchange=()=>{
      const text=input.value.trim();
      const i=select.value===""?ideaFormat(text):Number(select.value);
      const ratio=/横屏|16:9/.test(text)?"16:9":/竖屏|9:16|抖音/.test(text)?"9:16":"";
      const length=text.match(/(120|90|60|45|30|15|5)\s*秒/);
      const checklist=["主角、冲突与结尾","商品图片与真实卖点","讲解要点","画面要求","参考视频","动作视频与角色照","人物照和口播稿"];
      q("#hub-match").textContent=!text&&select.value===""?"输入想法后可调整类型。开始策划不调用模型。":
        all[i].name+" · "+(i===6?"将作为口播原稿":i===5?"将作为动作要求":i===4?"将作为改编主题":"将作为创作主题")+[ratio,length?.[0],"建议准备"+checklist[i],"策划入口免费"].filter(Boolean).map(v=>" · "+v).join("");
    };
    q("form").insertAdjacentHTML("afterend",'<div class="desk-row"><select class="select" id="hub-mode" aria-label="制作方式"><option value="quick">快速创作</option><option value="pro">专业分镜</option><option value="team">团队交接</option></select><button type="button" class="btn" id="hub-auto">一句话制片 →</button><small>短剧、广告、讲解、自由创作可自动策划，其他类型进入素材引导。</small></div>');
    let auto=false;
    q("#hub-auto").onclick=()=>{auto=true;q("form").requestSubmit();auto=false};
    q("form").onsubmit=e=>{
    e.preventDefault();
    const text=input.value.trim();
    if(!text)return input.focus();
    const i=select.value===""?ideaFormat(text):Number(select.value);
    startWriting(i,i>=5?"":text,i>=5?text:"");
    Object.assign(state.writing,{mode:q("#hub-mode").value,auto});
    };
  }
  hub.addEventListener("play",e=>{
    for(const v of hub.querySelectorAll("video"))if(v!==e.target&&!v.paused)v.pause();
  },true);
  q(".hub-grid").onclick=e=>{
    const card=e.target.closest("button")?.closest("[data-template]");
    if(!card)return;
    const i=Number(card.dataset.template);
    startWriting(i,i>=5?"":all[i].topic,all[i].example);
  };
  void showDraftList(q("#hub-drafts"),templates?12:4,templates);
  const panel=q("#hub-jobs");
  if(!panel)return;
  const refresh=async()=>{
    try{
      const {jobs=[]}=await api("/api/videos");
      if(!hub.isConnected)return;
      updateJobBadge(jobs);
      const running=jobs.filter(j=>["queued","running"].includes(j.state)||j.edit?.status==="running");
      const recent=jobs.filter(j=>!running.includes(j)&&["succeeded","failed"].includes(j.state));
      panel.innerHTML=jobs.length?`<div class="row-between"><h3>最近制作</h3><a href="#/jobs">全部任务 →</a></div>
        <div class="job-list">${running.concat(recent).slice(0,3).map(jobCard).join("")}</div>`:"";
      if(running.length)state.pollTimer=setTimeout(refresh,5000);
    }catch{
      if(!hub.isConnected)return;
      panel.innerHTML='<button class="btn btn-sm">最近制作加载失败，点击重试</button>';
      panel.firstChild.onclick=refresh;
    }
  };
  void refresh();
}

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, "");
  const parts = raw.split("/").filter(Boolean);
  if(!parts.length||parts[0]==="home"||parts[0]==="templates")return {name:parts[0]||"home"};
  if(parts[0]==="create")return {name:"create",format:creationTypes().findIndex(t=>t[0]===parts[1])};
  if (parts[0] === "jobs" && parts[1]) return { name: "job", id: parts[1] };
  if (["commerce","operations","projects", "jobs", "cast", "materials", "publish", "settings", "account"].includes(parts[0])) return { name: parts[0] };
  return { name: "create" };
}

function leavingCoach(){
  return view.querySelector("#plan-coach[aria-busy=true]")&&!confirm("导演正在处理，离开可能丢失结果，已提交的请求仍可能计费。确定离开？");
}
async function render() {
  if(state.route?.name==="create"&&state.desk){
    if(leavingCoach()){history.replaceState(null,"",creationUrl(state.route.format));return}
    const desk=state.desk;
    const saved=await desk.flush();
    if(state.desk!==desk)return;
    if(!saved&&state.user){
      history.replaceState(null,"",creationUrl(state.route.format));
      toast("草稿保存失败，请重试或另存后再离开","error");
      return;
    }
    desk.stop();state.desk=null;
  }
  clearPoll();
  view.oninput = null;
  view.onchange = null;
  if (!state.user) return;
  const route = parseRoute();
  state.route = route;
  if(route.name!=="create"||route.format!==state.writing?.format)state.writing=null;
  if(route.name==="operations"&&state.user.role!=="admin"){location.hash="#/create";return}
  const menu = route.name==="commerce"?"materials":["home","templates"].includes(route.name)?"create":route.name==="operations"?"settings":["projects","job"].includes(route.name) ? "jobs" : route.name;
  // 账号页对任何已登录用户开放：没有菜单权限的成员也要能改自己的密码。
  if (route.name !== "account" && !state.permissions.includes(menu)) {
    const first = MENU_KEYS.find((key) => state.permissions.includes(key));
    if (first) {
      if (location.hash !== `#/${first}`) location.hash = `#/${first}`;
      return;
    }
    showNoAccess();
    return;
  }
  const navName = route.name === "job" ? "jobs" : route.name;
  setActiveNav(navName);
  document.getElementById("create-menu").open=navName==="create";
  try {
    if(["home","templates"].includes(route.name))renderHub(route.name==="templates");
    else if (route.name === "create") await renderCreate();
    else if (route.name === "projects") await renderProjects();
    else if (route.name === "jobs") await renderJobs();
    else if (route.name === "job") await renderJob(route.id);
    else if (route.name === "cast") await renderCast();
    else if(route.name==="commerce")await renderCommerce();
    else if (route.name === "materials") await renderMaterials();
    else if (route.name === "publish") await renderPublish();
    else if (route.name === "operations") await renderOperations();
    else if (route.name === "settings") await renderSettings();
    else if (route.name === "account") await renderAccount();
  } catch (error) {
    if (handleAuthError(error)) return;
    console.error(error);
    view.innerHTML = errorView(error);
    document.getElementById("retry-btn")?.addEventListener("click", () => render());
  }
}

/* ---------------- auth ---------------- */

function initialOf(name) {
  const text = String(name ?? "").trim();
  if (!text) return "?";
  return text.slice(0, 1).toUpperCase();
}

function authRegistration() {
  return state.registration ?? { enabled: false, mailConfigured: false, allowedEmailDomains: [] };
}

const AUTH_COPY = {
  setup: {
    eyebrow: "First run",
    title: "创建管理员账号",
    description: "首次使用需要初始化管理员。之后成员可以通过邮箱验证码自助注册。",
    submit: "创建并进入",
  },
  login: {
    eyebrow: "Welcome back",
    title: "登录工作台",
    description: "使用邮箱和密码登录；历史管理员也可以直接用用户名登录。",
    submit: "登录",
  },
  signup: {
    eyebrow: "Create account",
    title: "注册账号",
    description: "填写邮箱，我们会发送 6 位验证码；验证通过后即可开始创作。",
    submit: "发送验证码",
  },
  verify: {
    eyebrow: "Verify email",
    title: "验证邮箱",
    description: "验证码已发送到你的邮箱，10 分钟内有效，只能使用一次。",
    submit: "验证并登录",
  },
  forgot: {
    eyebrow: "Reset password",
    title: "忘记密码",
    description: "填写注册邮箱，我们会发送重置验证码。",
    submit: "发送重置验证码",
  },
  reset: {
    eyebrow: "New password",
    title: "重置密码",
    description: "输入邮箱收到的验证码，并设置新密码。",
    submit: "重置密码",
  },
};

function authField(label, id, options = {}) {
  const type = options.type ?? "text";
  const autocomplete = options.autocomplete ?? "off";
  const placeholder = options.placeholder ?? "";
  const maxlength = options.maxlength ? ` maxlength="${options.maxlength}"` : "";
  const required = options.required === false ? "" : " required";
  const value = options.value ? ` value="${attr(options.value)}"` : "";
  return `<div class="field">
    <label for="${id}">${esc(label)}</label>
    <input class="input" ${type !== "text" ? `type="${type}"` : ""} id="${id}" name="${id}" autocomplete="${autocomplete}" placeholder="${attr(placeholder)}"${maxlength}${required}${value} />
  </div>`;
}

function renderAuth(mode, message = "") {
  const copy = AUTH_COPY[mode] ?? AUTH_COPY.login;
  const reg = authRegistration();
  const setup = mode === "setup";
  const screen = document.getElementById("auth-screen");
  screen.hidden = false;
  const emailValue = state.authEmail ?? "";
  const fields = (() => {
    if (setup) {
      return `${authField("显示名称", "auth-display", { placeholder: "例如 管理员", maxlength: 40, required: false })}
        ${authField("用户名", "auth-username", { autocomplete: "username", placeholder: "3-32 位字母、数字或 _.-" })}
        ${authField("密码", "auth-password", { type: "password", autocomplete: "new-password", placeholder: "至少 8 位" })}
        ${authField("确认密码", "auth-confirm", { type: "password", autocomplete: "new-password", placeholder: "再次输入密码" })}`;
    }
    if (mode === "login") {
      return `${authField("邮箱或用户名", "auth-username", { autocomplete: "username", placeholder: "you@example.com" })}
        ${authField("密码", "auth-password", { type: "password", autocomplete: "current-password", placeholder: "输入密码" })}`;
    }
    if (mode === "signup") {
      return `${authField("邮箱", "auth-email", { type: "email", autocomplete: "email", placeholder: "you@example.com" })}
        ${authField("显示名称（可选）", "auth-display", { placeholder: "例如 小王", maxlength: 40, required: false })}
        ${authField("密码", "auth-password", { type: "password", autocomplete: "new-password", placeholder: "至少 8 位" })}
        ${authField("确认密码", "auth-confirm", { type: "password", autocomplete: "new-password", placeholder: "再次输入密码" })}`;
    }
    if (mode === "verify") {
      return `${authField("邮箱", "auth-email", { type: "email", autocomplete: "email", placeholder: "you@example.com", value: emailValue })}
        ${authField("6 位验证码", "auth-code", { inputmode: "numeric", autocomplete: "one-time-code", placeholder: "000000", maxlength: 6 })}`;
    }
    if (mode === "forgot") {
      return authField("注册邮箱", "auth-email", { type: "email", autocomplete: "email", placeholder: "you@example.com", value: emailValue });
    }
    return `${authField("注册邮箱", "auth-email", { type: "email", autocomplete: "email", placeholder: "you@example.com", value: emailValue })}
      ${authField("6 位验证码", "auth-code", { inputmode: "numeric", autocomplete: "one-time-code", placeholder: "000000", maxlength: 6 })}
      ${authField("新密码", "auth-password", { type: "password", autocomplete: "new-password", placeholder: "至少 8 位" })}
      ${authField("确认新密码", "auth-confirm", { type: "password", autocomplete: "new-password", placeholder: "再次输入新密码" })}`;
  })();
  const links = (() => {
    if (setup) return "";
    const parts = [];
    if (mode !== "login") parts.push(`<button class="btn-link" type="button" data-auth-mode="login">返回登录</button>`);
    if (mode === "login") {
      if (reg.enabled && reg.mailConfigured) {
        parts.push(`<button class="btn-link" type="button" data-auth-mode="signup">注册新账号</button>`);
      }
      if (reg.mailConfigured) parts.push(`<button class="btn-link" type="button" data-auth-mode="forgot">忘记密码</button>`);
    }
    if (mode === "verify") parts.push(`<button class="btn-link" type="button" data-auth-action="resend">重新发送验证码</button>`);
    if (mode === "forgot") parts.push(`<button class="btn-link" type="button" data-auth-mode="login">返回登录</button>`);
    return parts.length ? `<div class="auth-links">${parts.join("<span>·</span>")}</div>` : "";
  })();
  const registrationHint =
    !setup && mode === "login" && !(reg.enabled && reg.mailConfigured)
      ? `<p class="auth-foot">注册功能暂未开放，请联系管理员开通账号。${reg.mailConfigured ? "" : "邮件通道未配置，无法发送验证码。"}</p>`
      : `<p class="auth-foot">${setup ? "账号保存在本机 data/users.json，密码仅保存加盐哈希。" : "验证码邮件由平台统一发送；请勿把验证码告诉他人。"}</p>`;
  screen.innerHTML = `<div class="auth-card">
    <div class="auth-brand">
      <span class="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none">
          <path d="M8 5.5v13l10-6.5-10-6.5Z" fill="currentColor" />
        </svg>
      </span>
      <span class="brand-text"><strong>融策 AI STUDIO 4.2.35</strong><small>AI VIDEO STUDIO</small></span>
    </div>
    <div class="auth-head">
      <p class="eyebrow">${copy.eyebrow}</p>
      <h1>${copy.title}</h1>
      <p>${copy.description}</p>
    </div>
    <form class="auth-form" id="auth-form" data-mode="${mode}" novalidate>
      ${fields}
      <div class="auth-error" id="auth-error" ${message ? "" : "hidden"}>${esc(message)}</div>
      <button class="btn btn-primary btn-block" type="submit">${copy.submit}</button>
    </form>
    ${links}
    ${registrationHint}
  </div>`;
  hydrateIcons();
}

function bindAuthForm() {
  const form = document.getElementById("auth-form");
  if (form) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void submitAuth(form);
    });
    form.addEventListener("input", () => {
      const error = document.getElementById("auth-error");
      if (error) error.hidden = true;
    });
  }
  for (const button of document.querySelectorAll("[data-auth-mode]")) {
    button.addEventListener("click", () => {
      const mode = button.dataset.authMode;
      formEmail();
      showAuth(mode);
    });
  }
  document.querySelector('[data-auth-action="resend"]')?.addEventListener("click", () => {
    void resendAuthCode();
  });
}

function formEmail() {
  const email = document.getElementById("auth-email")?.value.trim();
  if (email) state.authEmail = email;
}

function authFail(text) {
  const errorEl = document.getElementById("auth-error");
  if (errorEl) {
    errorEl.hidden = false;
    errorEl.textContent = text;
  }
  const button = document.querySelector('#auth-form button[type="submit"]');
  if (button) button.disabled = false;
  const mode = document.getElementById("auth-form")?.dataset.mode;
  const copy = AUTH_COPY[mode] ?? AUTH_COPY.login;
  if (button) button.textContent = copy.submit;
}

function authPending(text) {
  const button = document.querySelector('#auth-form button[type="submit"]');
  if (button) {
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> ${esc(text)}`;
  }
}

async function submitAuth(form) {
  const mode = form.dataset.mode ?? "login";
  const value = (id) => form.querySelector(`#${id}`)?.value ?? "";
  const email = value("auth-email").trim().toLowerCase();
  const password = value("auth-password");
  const confirm = value("auth-confirm") || password;
  const code = value("auth-code").trim();
  if (mode === "login") {
    const login = value("auth-username").trim();
    if (!login) return authFail("请填写邮箱或用户名");
    if (!password) return authFail("请填写密码");
    authPending("登录中…");
    try {
      const data = await api("/api/auth/login", { method: "POST", body: { username: login, password } });
      state.user = data.user;
      state.permissions = data.menus ?? [];
      await startApp();
    } catch (error) {
      authFail(error.message);
    }
    return;
  }
  if (mode === "setup") {
    const username = value("auth-username").trim();
    if (!username) return authFail("请填写用户名");
    if (password.length < 8) return authFail("密码至少需要 8 位");
    if (password !== confirm) return authFail("两次输入的密码不一致");
    authPending("正在创建…");
    try {
      const data = await api("/api/auth/setup", {
        method: "POST",
        body: { username, displayName: value("auth-display").trim(), password },
      });
      state.user = data.user;
      state.permissions = data.menus ?? [];
      await startApp();
    } catch (error) {
      authFail(error.message);
    }
    return;
  }
  if (mode === "signup") {
    if (!email) return authFail("请填写邮箱");
    if (password.length < 8) return authFail("密码至少需要 8 位");
    if (password !== confirm) return authFail("两次输入的密码不一致");
    authPending("发送中…");
    try {
      await api("/api/auth/signup", {
        method: "POST",
        body: { email, password, displayName: value("auth-display").trim() },
      });
      state.authEmail = email;
      showAuth("verify", "验证码已发送，请查收邮件");
    } catch (error) {
      authFail(error.message);
    }
    return;
  }
  if (mode === "verify") {
    if (!email) return authFail("请填写邮箱");
    if (!/^\d{6}$/.test(code)) return authFail("请输入 6 位数字验证码");
    authPending("验证中…");
    try {
      const data = await api("/api/auth/verify-email", { method: "POST", body: { email, code } });
      state.user = data.user;
      state.permissions = data.menus ?? [];
      await startApp();
    } catch (error) {
      authFail(error.message);
    }
    return;
  }
  if (mode === "forgot") {
    if (!email) return authFail("请填写注册邮箱");
    authPending("发送中…");
    try {
      await api("/api/auth/forgot-password", { method: "POST", body: { email } });
      state.authEmail = email;
      showAuth("reset", "如果该邮箱已注册，重置验证码已发送");
    } catch (error) {
      authFail(error.message);
    }
    return;
  }
  if (mode === "reset") {
    if (!email) return authFail("请填写注册邮箱");
    if (!/^\d{6}$/.test(code)) return authFail("请输入 6 位数字验证码");
    if (password.length < 8) return authFail("新密码至少需要 8 位");
    if (password !== confirm) return authFail("两次输入的新密码不一致");
    authPending("重置中…");
    try {
      await api("/api/auth/reset-password", { method: "POST", body: { email, code, password } });
      state.authEmail = email;
      showAuth("login", "密码已重置，请用新密码登录");
    } catch (error) {
      authFail(error.message);
    }
  }
}

async function resendAuthCode() {
  const email = (document.getElementById("auth-email")?.value ?? state.authEmail ?? "").trim().toLowerCase();
  if (!email) return authFail("请填写邮箱");
  const button = document.querySelector('[data-auth-action="resend"]');
  if (button) button.disabled = true;
  try {
    await api("/api/auth/resend-code", { method: "POST", body: { email } });
    toast("验证码已重新发送", "success");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    if (button) button.disabled = false;
  }
}

function applySession() {
  const user = state.user;
  if (!user) return;
  for (const link of document.querySelectorAll("#nav a[data-nav]")) {
    // 账号页不属于菜单权限，始终可见。
    if (link.dataset.nav === "account") continue;
    if(link.dataset.nav==="operations"){link.hidden=user.role!=="admin";continue}
    link.hidden = !state.permissions.includes(link.dataset.nav==="commerce"?"materials":["home","templates"].includes(link.dataset.nav)?"create":link.dataset.nav==="projects"?"jobs":link.dataset.nav);
  }
  const submenu=document.getElementById("create-menu");
  submenu.hidden=!state.permissions.includes("create");
  submenu.querySelector("div").innerHTML=formats().map((f,i)=>`<a href="${creationUrl(i)}">${icon(f.icon,16)}${f.name}</a>`).join("");
  const newVideo = document.getElementById("new-video-btn");
  if (newVideo) newVideo.hidden = !state.permissions.includes("create");
  const menu = document.getElementById("user-menu");
  if (menu) menu.hidden = false;
  const avatar = document.getElementById("user-avatar");
  if (avatar) avatar.textContent = initialOf(user.displayName || user.username);
  const name = document.getElementById("user-name");
  if (name) name.textContent = user.displayName || user.username;
  const role = document.getElementById("user-role");
  if (role) role.textContent = user.role === "admin" ? "管理员" : "成员";
}

function showAuth(mode, message = "") {
  state.writing=null;
  state.desk?.stop();state.desk=null;state.workingDraft=null;state.openDraft=null;
  Object.assign(state,{formatIndex:undefined,scriptPreview:null,scriptChat:null,createTopic:"",createStory:"",castIds:null,cast:[],job:null,jobs:[],createDialogue:false,previewStale:false});
  state.jobReturn=null;state.shotPositions=null;
  state.user = null;
  state.permissions = [];
  state.users = [];
  state.settings = null;
  state.booted = false;
  clearPoll();
  view.innerHTML = "";
  document.body.classList.add("auth-locked");
  const menu = document.getElementById("user-menu");
  if (menu) menu.hidden = true;
  renderAuth(mode, message);
  bindAuthForm();
}

function handleAuthError(error) {
  if (error && error.status === 401) {
    if (state.user) showAuth("login", "登录已过期，请重新登录");
    return true;
  }
  return false;
}

function showNoAccess() {
  setPage("提示", "没有可用模块");
  view.innerHTML = emptyState(
    "shield",
    "没有可用模块",
    "当前账号还没有被分配任何菜单权限，请联系管理员。",
    `<button class="btn btn-primary" type="button" id="no-access-logout">退出登录</button>`,
  );
  document.getElementById("no-access-logout")?.addEventListener("click", () => {
    void logout();
  });
}

async function logout() {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch {
    /* 会话可能已经过期，直接回到登录页 */
  }
  showAuth("login");
}

async function startApp() {
  view.innerHTML = loadingView("正在加载…");
  applySession();
  document.body.classList.remove("auth-locked");
  const screen = document.getElementById("auth-screen");
  if (screen) screen.hidden = true;
  if (!state.booted) {
    state.booted = true;
    await checkService();
    try {
      await ensureSettings();
    } catch (error) {
      if (handleAuthError(error)) return;
      toast(error.message, "error");
    }
    void refreshJobBadge();
  }
  await render();
}

/* ---------------- service / settings ---------------- */

async function ensureSettings(force = false) {
  if (state.settings && !force) return state.settings;
  const data = await api("/api/settings");
  state.settings = data.settings;
  updateModelPill();
  return state.settings;
}

const voiceCatalogCache = new Map();

/** 拉取当前配音供应商/模型的音色列表；失败时退回 Edge 常用音色，保证输入框仍能用。 */
async function loadVoiceCatalog(force = false, provider, model) {
  // 没有显式指定时，跟随设置里保存的供应商/模型，避免沿用页面打开前的旧缓存。
  if (!provider && state.settings?.tts?.provider) {
    provider = state.settings.tts.provider;
    model = state.settings.tts.model;
  }
  const key = `${provider ?? ""}|${model ?? ""}`;
  if (!force && voiceCatalogCache.has(key)) return voiceCatalogCache.get(key);
  const query = new URLSearchParams();
  if (provider) query.set("provider", provider);
  if (model) query.set("model", model);
  const suffix = query.toString() ? `?${query}` : "";
  try {
    const data = await api(`/api/tts/voices${suffix}`);
    const catalog = data.catalog;
    voiceCatalogCache.set(key, catalog);
    return catalog;
  } catch {
    const fallback = {
      provider: provider ?? "edge",
      model: model ?? "",
      allowCustom: true,
      hint: "读取音色列表失败，可手动输入音色 ID。",
      voices: EDGE_VOICES.map(([value, label]) => ({ value, label })),
    };
    return fallback;
  }
}

function updateModelPill() {
  const pill = document.getElementById("model-pill");
  const settings = state.settings;
  if (!settings) {
    pill.textContent = "未连接";
    return;
  }
  const scriptLabel =
    settings.script.provider === "offline"
      ? "离线模板"
      : settings.script.provider === "auto" && !settings.script.apiKeySet
        ? "离线模板"
        : settings.script.model || "大模型";
  const ttsLabel =
    !settings.tts.enabled ? "视频同期声" : settings.tts.provider === "edge"
      ? "Edge 配音"
      : settings.tts.provider === "openai"
        ? "OpenAI 配音"
        : settings.tts.provider === "airongce"
          ? "AIRONGCE 配音"
          : "静音";
  pill.textContent = `${scriptLabel} · ${ttsLabel}`;
  pill.title = `脚本：${settings.script.provider}；配音：${settings.tts.provider}`;
}

async function checkService() {
  const status = document.getElementById("service-status");
  try {
    const health = await api("/healthz");
    status.classList.remove("offline");
    status.innerHTML = `<span class="dot"></span><span>服务在线 · v${esc(health.version)}</span>`;
    return true;
  } catch {
    status.classList.add("offline");
    status.innerHTML = `<span class="dot"></span><span>服务未连接</span>`;
    return false;
  }
}

function updateJobBadge(jobs) {
  const badge = document.getElementById("nav-job-badge");
  const active = jobs.filter((job) => job.state === "queued" || job.state === "running" || job.edit?.status==="running").length;
  badge.hidden = active === 0;
  badge.textContent = String(active);
}

async function refreshJobBadge() {
  if (!state.permissions.includes("jobs")) return;
  try {
    const data = await api("/api/videos");
    updateJobBadge(data.jobs ?? []);
  } catch {
    /* 忽略角标刷新失败 */
  }
}

/* ---------------- create ---------------- */

function previewEmpty() {
  return `<div class="preview-empty">
    ${icon("wand", 44)}
    <strong>还没有脚本</strong>
    <p>填写主题后点击「生成脚本预览」，可以看到标题、口播和画面关键词。</p>
  </div>`;
}

const REVIEW_LEVEL_MARK = { ok: "✓", warn: "!", todo: "–" };
const REVIEW_STAGE_NAME = { plan: "策划", script: "剧本", storyboard: "分镜", assets: "素材", publish: "发布" };

function renderCreationReview(review) {
  if (!review || !Array.isArray(review.items) || review.items.length === 0) return "";
  const items = review.items
    .map(
      (item) => `<li class="review-item review-${esc(item.level)}">
        <span class="review-mark" aria-hidden="true">${REVIEW_LEVEL_MARK[item.level] ?? "·"}</span>
        <div>
          <p class="review-title">${esc(item.title)}<span class="review-stage">${esc(REVIEW_STAGE_NAME[item.stage] ?? item.stage)}</span></p>
          <p class="review-detail">${esc(item.detail)}</p>
        </div>
      </li>`,
    )
    .join("");
  return `<div class="review-block">
    <div class="review-head">
      <span class="review-score">品控 ${esc(review.score)} 分</span>
      <span class="hint">本地检查，不调用模型、不产生费用</span>
    </div>
    <ul class="review-list">${items}</ul>
  </div>`;
}

function ensureScriptChat() {
  if (!state.scriptChat) state.scriptChat = { messages: [], draft: "", pending: false };
  return state.scriptChat;
}

function renderScriptChat(script) {
  const chat = ensureScriptChat();
  const offline = script?.provider === "offline" && !state.settings?.script?.apiKeySet;
  const messages = chat.messages
    .map(
      (message, index) => `<div class="chat-msg chat-${esc(message.role)}">
        <div class="chat-text">${esc(message.text)}</div>
        ${
          message.role === "assistant" && message.script
            ? `<button class="btn btn-ghost btn-sm" type="button" data-chat-apply="${index}">${icon("wand", 14)} 应用这份分镜</button>`
            : ""
        }
      </div>`,
    )
    .join("");
  return `<div class="chat-block" id="script-chat">
    <div class="chat-head">
      <div>
        <strong>AI 优化分镜</strong>
        <p class="hint">会把当前主题、剧本、分镜和品控结果一起发给脚本大模型；可以按品控建议修改，也可以直接说想怎么改。</p>
      </div>
    </div>
    ${
      offline
        ? `<p class="chat-empty">当前脚本来自离线模板。到「设置 → 脚本」配置脚本大模型后，就可以在对话里直接优化分镜。</p>`
        : messages
          ? `<div class="chat-log">${messages}</div>`
          : `<p class="chat-empty">例如：「品控分数太低了，帮我加强开头钩子和结尾，不要改成别的故事」</p>`
    }
    <form class="chat-form" id="chat-form">
      <textarea class="input" id="chat-input" rows="2" maxlength="2000" placeholder="告诉助手你想怎么改分镜…" ${chat.pending || offline ? "disabled" : ""}>${esc(chat.draft)}</textarea>
      <button class="btn btn-primary" type="submit" ${chat.pending || offline ? "disabled" : ""}>${icon("send", 15)} ${chat.pending ? "优化中…" : "发送"}</button>
    </form>
  </div>`;
}

function bindScriptChat(root) {
  const chat = ensureScriptChat();
  const input = root.querySelector("#chat-input");
  input?.addEventListener("input", () => {
    chat.draft = input.value;
  });
  root.querySelector("#chat-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void sendScriptChat();
  });
  root.querySelectorAll("[data-chat-apply]").forEach((button) => {
    button.addEventListener("click", () => applyScriptChat(Number(button.dataset.chatApply)));
  });
  const log = root.querySelector("#chat-log");
  if (log) log.scrollTop = log.scrollHeight;
}

async function sendScriptChat() {
  const preview = state.scriptPreview;
  const chat = ensureScriptChat();
  if (!preview?.script || chat.pending) return;
  const input = document.getElementById("chat-input");
  const text = (input?.value ?? chat.draft).trim();
  if (!text) return;
  chat.draft = "";
  chat.messages.push({ role: "user", text });
  chat.pending = true;
  renderPreview(preview);
  try {
    const values = readCreateForm();
    const data = await api("/api/scripts/refine", {
      method: "POST",
      body: {
        topic: preview.topic,
        story: preview.story || values.story || undefined,
        script: preview.script,
        settings: {
          durationMode: preview.durationMode ?? "fixed",
          targetDurationSec: Number(preview.targetDurationSec ?? 15),
          segmentsMode: preview.segmentsMode ?? "fixed",
          maxSegments: Number(preview.maxSegments ?? preview.script.segments.length),
          visualStyle: preview.visualStyle,
          dialogue: preview.script.mode === "dialogue",
        },
        cast: preview.cast ?? [],
        messages: chat.messages.map((message) => ({ role: message.role, content: message.text })),
      },
    });
    chat.messages.push({
      role: "assistant",
      text: data.reply,
      ...(data.script ? { script: data.script } : {}),
      ...(data.review ? { review: data.review } : {}),
    });
  } catch (error) {
    toast(error.message, "error");
  } finally {
    chat.pending = false;
    renderPreview(preview);
  }
}

function applyScriptChat(index) {
  const preview = state.scriptPreview;
  const message = ensureScriptChat().messages[index];
  if (!preview?.script || !message?.script) return;
  preview.script = structuredClone(message.script);
  if (message.review) preview.review = message.review;
  preview.edited = true;
  preview.estimatedDurationSec = message.script.estimatedDurationSec;
  refreshPreviewDurations();
  renderPreview(preview);
  toast("已应用优化后的分镜", "success");
}

function renderPreview(data) {
  const body = document.getElementById("preview-body");
  const pill = document.getElementById("preview-provider");
  if (!body) return;
  const script = data.script;
  const seamButton=document.getElementById("seam-director");
  if(seamButton)seamButton.textContent="AI 连戏导演"+(script.segments.some(s=>s.seam)?" · 已设 "+script.segments.filter(s=>s.seam).length+" 处":"");
  soundReport(data);
  if (pill) {
    pill.textContent = `${script.provider === "offline" ? "离线模板" : script.provider} · ${script.segments.length} 段`;
    pill.className = "pill pill-brand";
  }
  body.innerHTML = `<div class="script-preview">
    <p class="preview-edit-hint">${icon("wand", 14)} 下面的标题、摘要、旁白/台词、场景、镜头和关键词都可以直接点击修改；开始生成视频会按修改后的脚本执行。</p>
    <details class="guide-extra"><summary>画面估价与预算（可选）</summary><div class="estimate-strip"><label>画面估算单价（元/秒） <input class="input" type="number" min="0" step="0.001" id="shot-price" placeholder="按渠道填写" value="${attr(data.price??'')}"></label>
      <label>画面预算（元） <input class="input" type="number" min="0" step="0.01" id="shot-budget" placeholder="可选" value="${attr(data.budget??'')}"></label>
      <strong id="shot-cost"></strong></div></details>
    <div class="script-head">
      <input class="input script-edit-input" data-preview="title" value="${attr(script.title)}" maxlength="80" aria-label="脚本标题" />
      <textarea class="input script-edit-area" data-preview="summary" rows="2" maxlength="300" aria-label="脚本摘要">${esc(script.summary)}</textarea>
      <div class="script-meta">
        <span class="pill pill-soft">${data.durationMode === "auto" ? "自动时长" : `目标 ${esc(data.targetDurationSec)} 秒`}</span>
        ${Number(data.estimatedDurationSec) > 0 ? `<span class="pill pill-brand" id="preview-total-duration">预计 ${formatDuration(Number(data.estimatedDurationSec))}</span>` : ""}
        <span class="pill pill-soft">${data.segmentsMode === "auto" ? "自动 · " : ""}${esc(script.segments.length)} 个分镜</span>
        ${(data.cast ?? []).length ? `<span class="pill pill-soft">${esc(data.cast.length)} 个角色/道具</span>` : ""}
        <span class="pill pill-brand">可直接修改</span>
      </div>
    </div>
    ${data.reference?`<details class="guide-extra" id="source-review">
      <summary>对照原片 · 查看 10 张参考帧</summary>
      <p class="hint">时间为原片位置。分析只参考画面内容，不会自动把原片图片用作首帧。</p>
      <div class="sample-strip">${data.reference.frames.map((src,i)=>`<figure><img src="${attr(src)}" alt="参考帧 ${i+1}"><figcaption>${(data.reference.offset+data.reference.duration*(i+.5)/10).toFixed(1)} 秒</figcaption>
        ${state.formatIndex===4&&state.permissions.includes("materials")?`<button class="btn btn-sm" type="button" data-use-frame="${i}">用作首帧</button>`:""}</figure>`).join("")}</div>
      ${state.formatIndex===4&&state.permissions.includes("materials")?`<label>应用到 <select class="select" id="source-shot">${script.segments.map((shot,i)=>`<option value="${i}">镜 ${i+1} · ${esc(shot.narration.slice(0,20))}</option>`).join("")}</select></label>`:""}
    </details>`:""}
    <div id="board-bar">${boardStrip(script)}</div>
    ${script.segments
      .map(
        (segment, index) => `<div class="script-segment" data-seg="${index}">
          <span class="seg-index">${esc(segment.id)}</span>
          <div class="script-edit-main">
            <details class="guide-extra"><summary>选角色与画面、运镜和时长</summary><div class="shot-design">
              ${frameUrl(segment)?`<a href="${attr(frameUrl(segment))}" target="_blank" rel="noopener"><img src="${attr(frameUrl(segment))}" alt="分镜图"></a>`:""}
              <div class="studio-row">
              <button type="button" class="btn btn-sm" data-design="generate">生成分镜图</button>
              <button type="button" class="btn btn-sm" data-design="choose">选角色 / 选图</button>
              ${frameUrl(segment)?'<button type="button" class="btn btn-sm" data-design="clear">解绑</button>':""}
              <select data-camera aria-label="镜头预设"><option value="">景别与运镜</option>${["远景 · 缓慢推进","中景 · 横向跟拍","特写 · 固定机位","近景 · 环绕","俯拍 · 缓慢拉远","过肩镜头 · 跟随"].map(c=>`<option>${c}</option>`).join("")}</select>
              <label>时长提示 <input type="number" data-seconds min="1" max="120" step=".1" value="${attr(segment.durationHintSec??"")}" placeholder="自动"> 秒</label>
              </div></div>
            </details><div class="shot-tools">${["上移","下移","复制","删除"].map((name,i)=>`<button type="button" class="btn btn-sm" data-clip-action="${i}">${name}</button>`).join("")}</div>
            ${
              (segment.lines ?? []).length
                ? `<div class="seg-lines-edit">${segment.lines
                    .map(
                      (line, lineIndex) => `<div class="seg-line-edit" data-line="${lineIndex}">
                        <input class="input seg-speaker-input" data-preview="line-speaker" data-seg="${index}" data-line="${lineIndex}" value="${attr(line.speaker)}" maxlength="24" aria-label="说话人" />
                        <input class="input" data-preview="line-text" data-seg="${index}" data-line="${lineIndex}" value="${attr(line.text)}" maxlength="300" aria-label="台词" />
                      </div>`,
                    )
                    .join("")}</div>`
                : `<textarea class="input script-edit-area" data-preview="narration" data-seg="${index}" rows="3" maxlength="800" aria-label="分镜旁白">${esc(segment.narration)}</textarea>`
            }
            <div class="seg-edit-row">
              <input class="input" data-preview="scene" data-seg="${index}" value="${attr(segment.scene ?? "")}" placeholder="场景：地点/时间/光线" maxlength="300" aria-label="场景" />
              <input class="input" data-preview="shot" data-seg="${index}" value="${attr(segment.shot ?? "")}" placeholder="镜头：景别/动作/构图" maxlength="300" aria-label="镜头" />
            </div>
            <input class="input" data-preview="keywords" data-seg="${index}" value="${attr((segment.keywords ?? []).join("、"))}" placeholder="画面关键词，用、或逗号分隔" maxlength="300" aria-label="画面关键词" />
            ${
              (segment.cast ?? []).length
                ? `<div class="seg-tags">${segment.cast.map((name) => `<span class="tag tag-brand">${esc(name)}</span>`).join("")}</div>`
                : ""
            }
          </div>
          ${
            Number(segment.estimatedDurationSec) > 0
              ? `<span class="seg-duration" data-seg-duration="${index}" title="按正常口播语速估算，实际配音以成片为准">约 ${formatDuration(Number(segment.estimatedDurationSec))}</span>`
              : ""
          }
        </div>`,
      )
      .join("")}
    <details class="guide-extra" ${state.scriptChat?.messages?.length?"open":""}><summary>创作品控与 AI 导演助手</summary>
    ${renderCreationReview(data.review)}
    <div class="studio-row" id="director-tools"><strong>导演助手</strong>
      <button type="button" class="btn btn-sm" data-direct="作为编剧，逐场检查人物动机、冲突和结尾钩子，输出改写后的完整分镜">编剧改稿</button>
      <button type="button" class="btn btn-sm" data-direct="作为摄影指导，设计景别、主体位置、运镜和自然转场，保留对白及人物设定，输出完整分镜">设计运镜</button>
      <button type="button" class="btn btn-sm" data-direct="作为场记，逐镜检查衣着、持物、光线、人物关系和空间连续性，按镜号列出问题，不改动剧本">检查连续性</button>
      <button type="button" class="btn btn-primary btn-sm" id="team-run">编剧 → 导演 → 场记</button></div>
    ${renderScriptChat(script)}</details>
    <p class="fineprint">标题、摘要、旁白/台词、场景、镜头和画面关键词都可以直接改；点「开始生成视频」会按改后的脚本成片，不再重新生成剧本。手工修改后品控评分不会自动更新，从对话应用优化分镜时会重新计算。</p>
  </div>`;
  bindScriptChat(body);
  bindBoards(body,data);
  body.querySelectorAll("[data-use-frame]").forEach(button=>button.onclick=async()=>{
    const index=Number(body.querySelector("#source-shot").value),shot=script.segments[index];
    const frame=Number(button.dataset.useFrame),sample=data.reference,owner=state.user;
    if(!shot||!sample||data.savingFrame)return;
    if(data.pins?.[index])return toast("请先在分镜工作台解锁此镜","error");
    if(!confirm("确认有权使用此画面？它会保存到你的素材库并替换镜 "+(index+1)+" 的首帧。生成视频时会提交给 ONE。"))return;
    data.savingFrame=true;button.disabled=true;
    try{
      sample.saved??={};
      if(!sample.saved[frame]){
        const bytes=Uint8Array.from(atob(sample.frames[frame].split(",")[1]),c=>c.charCodeAt(0));
        const file=new File([bytes],"sample-"+(frame+1)+".jpg",{type:"image/jpeg"});
        const result=await uploadMaterial(file,{title:script.title.slice(0,40)+" · 参考帧 "+(frame+1)});
        sample.saved[frame]=result.material.id;
      }
      if(owner!==state.user||data!==state.scriptPreview||!button.isConnected||script.segments[index]!==shot)return;
      shot.boardId=sample.saved[frame];delete shot.boardCastId;data.edited=true;
      renderPreview(data);
      body.querySelector("#source-review").open=true;
      body.querySelector("#source-shot").value=String(Math.min(index+1,script.segments.length-1));
      toast("已绑定到镜 "+(index+1),"success");
    }catch(error){toast(error.message,"error")}
    finally{data.savingFrame=false;button.disabled=false}
  });
  for(const input of body.querySelectorAll("[data-preview][data-seg]"))if(data.pins?.[input.dataset.seg])input.disabled=true;
  bindDirector(body.querySelector("#director-tools"));
  body.querySelector("#board-bar").onclick=e=>{
    const button=e.target.closest("[data-frame]");
    if(button)body.querySelectorAll(".script-segment")[Number(button.dataset.frame)]?.scrollIntoView({block:"center"});
  };
  refreshPreviewDurations();
  state.desk?.refresh();
  for(const [key,id] of [["price","shot-price"],["budget","shot-budget"]]){
    const field=document.getElementById(id);
    field.oninput=()=>{
      data[key]=field.value;
      if(key==="price"&&data.rates)data.rates[document.getElementById("create-video-model").value]=field.value;
      refreshPreviewDurations();
    };
  }
  body.querySelectorAll("[data-clip-action]").forEach(button=>button.onclick=()=>{
    const i=Number(button.closest(".script-segment").dataset.seg), list=script.segments;
    const previous=list.slice();
    const action=Number(button.dataset.clipAction);
    const backup=()=>structuredClone({rows:data.script.segments,variants:data.variants,handoff:data.handoff,flow:data.flow,mapLayout:data.mapLayout,soundPlan:data.soundPlan,pins:data.pins});
    const before=action===3?backup():null;
    if(Object.keys(data.pins||{}).some(n=>action<2?Number(n)===i||Number(n)===i+(action===0?-1:1):Number(n)>=i))return toast("请先解锁受影响的镜号","error");
    if(action<2){
      const j=i+(action===0?-1:1);
      if(!list[j])return;
      [list[i],list[j]]=[list[j],list[i]];
    }else if(action===2){
      if(list.length>=120)return toast("每次最多 120 镜","error");
      list.splice(i+1,0,structuredClone(list[i]));
    }else{
      if(list.length<=1)return toast("至少保留一个镜头");
      list.splice(i,1);
    }
    if(state.scriptPreview===data)state.desk?.invalidateTrials?.(previous.flatMap((s,i)=>list[i]===s?[]:[i]));
    list.forEach((row,n)=>{
      if(row.seam&&(!n||previous[previous.indexOf(row)-1]!==list[n-1])&&!data.pins?.[n]){
        delete row.seam;
        state.desk?.invalidateTrials?.([n]);
      }
    });
    syncShotOrder(data,previous);
    list.forEach((shot,index)=>shot.id=index+1);
    data.edited=true;
    renderPreview(data);
    if(before){
      const after=JSON.stringify(backup());
      document.getElementById("undo-shot")?.remove();
      const box=document.createElement("div");box.id="undo-shot";box.className="desk-row";box.setAttribute("role","status");
      box.innerHTML=`已删除镜 ${i+1}<button class="btn btn-sm" type="button">撤销删除</button>`;
      const anchor=body.querySelectorAll(".script-segment")[Math.min(i,list.length-1)];
      anchor.before(box);
      box.querySelector("button").onclick=()=>{
        if(state.scriptPreview!==data||after!==JSON.stringify(backup()))return toast("分镜已有新修改，请从项目历史查看旧版");
        const {rows,...other}=before;
        Object.assign(data,other);data.script.segments=rows;
        renderPreview(data);guideReview();void state.desk?.flush();
      };
    }
    body.querySelectorAll(".script-segment")[Math.min(list.length-1,action<2?i+(action===0?-1:1):i)]?.scrollIntoView({block:"nearest"});
  });
}

/** 把预览里的手工修改同步回 state，生成视频时随任务一起提交。 */
/** 主题改了以后，右侧预览就不再对应当前主题；明确提示并暂时禁止开拍，避免成片和预览对不上。 */
function setPreviewStale(stale) {
  state.previewStale = stale;
  const reviewButton=document.querySelector('.creation-steps [data-go="3"]');
  if(reviewButton)reviewButton.disabled=stale||!state.scriptPreview;
  const note = document.getElementById("preview-stale");
  if (note) note.hidden = !stale;
  const button = document.getElementById("create-btn");
  if (button && !button.dataset.busy) button.disabled = stale;
}

/** 主题、目标时长或画面风格变了，脚本预览就不再对应当前设置。 */
function syncPreviewStale() {
  const preview = state.scriptPreview;
  if (!preview) {
    setPreviewStale(false);
    return;
  }
  const values = readCreateForm();
  const mode = values.durationAuto ? "auto" : "fixed";
  const sameDuration =
    (preview.durationMode ?? "fixed") === mode &&
    (mode === "auto" || Number(preview.targetDurationSec) === Number(values.targetDurationSec));
  const segmentsMode = values.segmentsAuto ? "auto" : "fixed";
  const sameSegments =
    (preview.segmentsMode ?? "fixed") === segmentsMode &&
    (segmentsMode === "auto" || Number(preview.maxSegments) === Number(values.maxSegments));
  setPreviewStale(
    (state.formatIndex>=4&&(preview.mediaKey||"")!==mediaKey(state.formatIndex))||preview.topic !== values.topic || (preview.story??"")!==values.story ||
      !sameDuration ||
      !sameSegments ||
      (preview.visualStyle ?? "live-action") !== values.visualStyle,
  );
}

function updatePreviewFromInput(input) {
  const preview = state.scriptPreview;
  if (!preview?.script) return;
  const field = input.dataset.preview;
  const segmentIndex = input.dataset.seg === undefined ? -1 : Number(input.dataset.seg);
  if (field === "title") preview.script.title = input.value;
  else if (field === "summary") preview.script.summary = input.value;
  else if (segmentIndex >= 0) {
    const segment = preview.script.segments[segmentIndex];
    if (!segment) return;
    if (field === "narration") segment.narration = input.value;
    else if (field === "scene") segment.scene = input.value;
    else if (field === "shot") segment.shot = input.value;
    else if (field === "keywords") {
      segment.keywords = input.value
        .split(/[、,，\s]+/)
        .map((keyword) => keyword.trim())
        .filter(Boolean);
    } else if (field === "line-speaker" || field === "line-text") {
      const line = segment.lines?.[Number(input.dataset.line)];
      if (!line) return;
      if (field === "line-speaker") line.speaker = input.value;
      else line.text = input.value;
      segment.narration = segment.lines.map((item) => `${item.speaker}：${item.text}`).join("");
    }
  }
  const bench=document.getElementById("bench42");
  if(bench&&!bench.hidden&&Number(bench.dataset.index||0)===segmentIndex){
    const mirror=[...bench.querySelectorAll("[data-edit]")].find(el=>el.dataset.edit===field);
    if(mirror&&mirror.value!==input.value)mirror.value=input.value;
    const screen=bench.querySelector("[data-screen] span");
    if(field==="shot"&&screen)screen.textContent=input.value;
  }
  preview.edited = true;
  if(preview.soundPlan)soundReport(preview);
  const bar=document.getElementById("board-bar");
  if(bar)bar.innerHTML=boardStrip(preview.script);
  refreshPreviewDurations();state.desk?.costs();
}

const NORMAL_SPEECH_CHARS_PER_SEC = 4.2;

/** 和 src/script/duration.ts 保持同一套正常语速估算，编辑台词后即时刷新。 */
function estimatePreviewSegmentDuration(segment) {
  if(segment.motionOnly&&segment.seam?.beat)return segment.seam.beat;
  if(segment.motionOnly&&segment.durationHintSec)return segment.durationHintSec;
  const text = (segment.lines?.length ? segment.lines.map((line) => line.text).join(" ") : segment.narration) ?? "";
  const chars = text.replace(/[\s，。！？、；：,.!?;:"'“”‘’（）()【】《》〈〉…—~\-]/g, "").length;
  const sentences = (text.match(/[。！？!?；;]/g) ?? []).length;
  const pauses = Math.min(3, Math.max(0, sentences - 1) * 0.18) + 0.2;
  const turns = segment.lines?.length ? Math.max(0, segment.lines.length - 1) : 0;
  return Math.max(segment.seam?.beat||0,Math.round((Math.max(1.5, chars / NORMAL_SPEECH_CHARS_PER_SEC + pauses) + turns * 0.14) * 10) / 10);
}

function refreshPreviewDurations() {
  const preview = state.scriptPreview;
  if (!preview?.script?.segments) return;
  let total = 0;
  preview.script.segments.forEach((segment, index) => {
    const duration = estimatePreviewSegmentDuration(segment);
    segment.estimatedDurationSec = duration;
    total += duration;
    const badge = document.querySelector(`[data-seg-duration="${index}"]`);
    if (badge) badge.textContent = `约 ${formatDuration(duration)}`;
  });
  preview.script.estimatedDurationSec = Math.round(total * 10) / 10;
  const cost=document.getElementById("shot-cost");
  if(cost&&state.desk?.costs)state.desk.costs();
  else if(cost){
    const seconds=preview.script.segments.reduce((n,s)=>n+Math.min(10,Math.max(Number(state.settings?.videoGen?.clipDurationSec)||5,Math.ceil(s.estimatedDurationSec))),0);
    preview.cost=Number(preview.price)*seconds;
    cost.textContent="约 "+seconds+" 秒画面"+(preview.price?" · ¥"+preview.cost.toFixed(2):"")+"（不含配音等费用）";
  }
  const totalPill = document.getElementById("preview-total-duration");
  if (totalPill) totalPill.textContent = `预计 ${formatDuration(preview.script.estimatedDurationSec)}`;
}

function castPickerHtml(cast, denied = false) {
  if (denied) {
    return `<div class="settings-note">${icon("info", 16)}<span>当前账号没有「角色库」菜单权限，本片会使用角色库中已保存的全部设定；需要挑选出场角色时请联系管理员开通权限。</span></div>`;
  }
  if (!cast.length) {
    return `<div class="settings-note">${icon("info", 16)}<span>角色库还没有设定。先在「角色库」上传人物或道具的参考图和外观描述，生成时会自动保持跨镜头一致。</span><a class="btn-link" href="#/cast">去添加</a></div>`;
  }
  const selected = new Set(state.castIds ?? cast.map((asset) => asset.id));
  return `<div class="cast-picker" id="cast-picker">
    ${cast
      .map(
        (asset) => `<button class="cast-chip ${selected.has(asset.id) ? "active" : ""}" type="button" data-cast-id="${attr(asset.id)}" aria-pressed="${selected.has(asset.id)}">
          <span class="cast-chip-thumb">${asset.imageUrl ? `<img src="${attr(asset.imageUrl)}" alt="" loading="lazy" />` : icon(asset.kind === "character" ? "users" : "box", 16)}</span>
          <span class="cast-chip-main"><strong>${esc(asset.name)}</strong><small>${esc(CAST_KIND_LABEL[asset.kind] ?? asset.kind)}${asset.imageFile ? " · 有参考图" : ""}</small></span>
        </button>`,
      )
      .join("")}
  </div>
  <div class="hint-row">
    <span>选中的角色/道具会参与分镜编排；有参考图的分镜会用图生视频延续形象</span>
    <span class="cast-picker-actions">
      <button class="btn-link" type="button" id="cast-select-all">全选</button>
      <button class="btn-link" type="button" id="cast-select-none">清空</button>
    </span>
  </div>`;
}

function updateCastPickerSelection() {
  const cast = state.cast ?? [];
  const selected = new Set(state.castIds ?? cast.map((asset) => asset.id));
  for (const chip of document.querySelectorAll("#cast-picker [data-cast-id]")) {
    const active = selected.has(chip.dataset.castId);
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", String(active));
  }
}

async function renderCreate() {
  const entry=state.route;
  setPage("创作", "创作大厅");
  const settings = await ensureSettings();
  const opened=state.openDraft;
  if(opened){
    state.openDraft=null;state.workingDraft=opened;
    Object.assign(state,{formatIndex:opened.format,createTopic:opened.topic,createStory:opened.story,
      scriptPreview:opened.preview,castIds:opened.cast,scriptChat:null,createDialogue:!!opened.fields.dialogue,previewStale:false});
  }
  let cast = [];
  let castDenied = false;
  try {
    cast = (await api("/api/cast")).cast ?? [];
  } catch (error) {
    // 没有角色库权限时仍然可以创作，服务端会使用全部角色设定。
    castDenied = error.status === 403;
  }
  if (state.route!==entry) return;
  state.cast = cast;
  state.castDenied = castDenied;
  if (state.castIds === null) {
    state.castIds = cast.map((asset) => asset.id);
  } else {
    // 角色可能已在别的页面被删除，避免提交时带着失效 id。
    const known = new Set(cast.map((asset) => asset.id));
    state.castIds = state.castIds.filter((id) => known.has(id));
  }
  const target = 15;
  const durations = [5, 15, 30, 45, 60, 90, 120];
  const segmentOptions = [...new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 16, 20, 24, 28, 32, 44, 60, 90, 100, 120, Number(settings.script.maxSegments) || 6])].sort(
    (a, b) => a - b,
  );
  const videoGenReady = settings.videoGen.provider === "http" && settings.videoGen.apiKeySet;
  const videoChannel = settings.videoGenChannels?.find((item) => item.channel === settings.videoGen.channel);
  const videoModels = videoChannel?.models ?? [];
  const activeVideoModel =
    videoModels.find((item) => item.id === settings.videoGen.model) ?? videoModels[0];
  const videoStyles = settings.videoStyles ?? [];
  const styleGroups = ["真人", "2D", "3D", "定格"]
    .map((group) => {
      const items = videoStyles.filter((item) => item.group === group);
      if (!items.length) return "";
      return `<optgroup label="${attr(group)}">${items
        .map(
          (item) =>
            `<option value="${attr(item.id)}" ${item.id === "live-action" ? "selected" : ""}>${esc(item.label)}</option>`,
        )
        .join("")}</optgroup>`;
    })
    .join("");
  const currentAspect = settings.video.width >= settings.video.height ? "16:9" : "9:16";
  const castWithImages = cast.filter((asset) => asset.imageFile).length;
  const voiceCatalog = await loadVoiceCatalog(
    true,
    settings.tts.provider,
    settings.tts.model,
  );

  if(state.route!==entry)return;
  view.innerHTML = `
    <div class="creation-guide">
      ${studioSteps(1)}
      <header class="guide-title"><h2 tabindex="-1"></h2><p></p></header>
      ${state.permissions.includes("settings")&&(!settings.script.apiKeySet||!videoGenReady)?`
        <section class="card one-welcome" id="quick-one">
          <strong>首次创作 · 连接个人 ONE 账号</strong>
          <p>只需配置一次。视觉分析、视频、图片和配音使用你自己的密钥，费用由你的 ONE 账号承担。首次连接默认使用视频同期声。</p>
          <div class="quick-fields">
            <input class="input" type="password" autocomplete="off" aria-label="个人 ONE API Key" id="quick-key" placeholder="粘贴个人 ONE API Key">
            <button class="btn btn-primary" id="quick-connect" type="button">验证并保存</button>
            <a href="https://one.airongce.com" target="_blank" rel="noopener noreferrer">获取密钥</a>
          </div>
          <div role="status" id="quick-status"></div>
        </section>`:""}
      <div id="draft-actions" hidden class="desk-row"><span id="draft-state" role="status">新草稿</span>
        <button type="button" class="btn btn-sm" id="retry-save" hidden>重试保存</button>
        <button type="button" class="btn btn-sm" id="project-room">项目与历史</button><button type="button" class="btn btn-sm" id="save-copy">另存为新草稿</button></div>
      <section id="choose-format">
        <div id="local-recovery"></div>
        ${["从想法或脚本开始","用视频或人物照开始"].map((group,g)=>`<h3>${group}</h3>
          <div class="format-grid ${g?"media-grid":""}">${formats().map((f,i)=>(i>=4)!==Boolean(g)?"":`<button type="button" class="format-choice" data-format="${i}">
          <img class="format-icon" src="/examples/${creationTypes()[i][0]}.jpg" alt="">
          <strong>${f.name}</strong><span>${f.desc}</span><small>${["上传参考视频","视频 + 角色照","角色照 + 口播稿"][i-4]||f.time+" 秒起步"} ${icon("arrow-right",16)}</small></button>`).join("")}</div>`).join("")}
        <div id="recent-drafts"></div>
        <div class="idea-start card">
          <label for="idea-start">一句话开始创作</label>
          <div class="desk-row"><input id="idea-start" class="input" maxlength="200" placeholder="例如，给户外咖啡杯拍一条 15 秒竖屏广告">
          <button type="button" class="btn" id="idea-next">手动策划</button><button type="button" class="btn btn-primary" id="produce-start">自动制片 →</button></div>
          <div class="desk-row"><label id="mode-picker">制作方式 <select class="select" id="studio-mode"><option value="quick">快速创作</option><option value="pro">专业分镜</option><option value="team">团队交接</option></select></label>
          <button type="button" class="btn" id="picture-start">图片转视频</button></div>
          <div id="one-check" class="desk-row hint" hidden><span role="status"></span><button class="btn" type="button">重新检测</button></div>
        </div>

        <p class="guide-return">已经开始制作？ <a href="#/projects">继续剧集项目</a> · <a href="#/jobs">查看任务与成片</a></p>
      </section>
      <div class="planning" hidden>
      <aside class="card template-panel">
        <strong>示例短片</strong><small>8 秒 · 无声动画</small>
        <video id="template-film" controls playsinline muted preload="none"></video>
        <h3 id="template-topic"></h3>
        <p id="template-note" class="hint"></p>
        <button type="button" class="btn" id="apply-template">套用文案</button>
        <button type="button" class="btn" hidden id="use-source">使用示例视频</button>
        <small>仅供构思参考，实际效果取决于素材和模型。套用不调用模型。</small>
      </aside>
      <section class="card form-card" hidden>
        <div class="card-body">
          <div id="mode-inputs" hidden></div>
          <div class="media-controls" id="media-controls" hidden>
            <label>改编方式<select id="rework" class="select"><option>保留构图和镜头节奏</option><option>仅借鉴开场和叙事结构，重设场景与运镜</option><option>保留动作与机位，替换商品和人物</option></select></label>
            <label>动作节奏<select id="pace" class="select"><option>原速</option><option>慢动作</option><option>快节奏</option></select></label>
            <label>动作幅度<select id="extent" class="select"><option>自然</option><option>克制</option><option>舒展</option></select></label>
            <label>口播表现<select id="delivery-tone" class="select"><option>自然讲解</option><option>亲切微笑</option><option>专业播报</option><option>热情推荐</option></select></label>
            <label>人物构图<select id="portrait-size" class="select"><option>半身中景</option><option>肩部近景</option><option>腰部以上中景</option></select></label>
            <label>场景设定<input class="input" id="media-scene" maxlength="90" placeholder="选填，例如明亮的摄影棚"></label>
            <p id="media-advice" class="hint"></p>
            <details id="speech-check"><summary>查看口播分段与时间</summary><div></div></details>
          </div>
          <div class="field">
            <label for="topic">视频主题</label>
            <textarea class="textarea" id="topic" maxlength="200" rows="2" placeholder="例如：3 分钟看懂城市夜景怎么拍">${esc(state.createTopic)}</textarea>
            <div class="hint-row"><span>一句话描述即可，越具体越好</span><span id="topic-count">${state.createTopic.length} / 200</span></div>
            <div class="chips" id="topic-chips" hidden>
              ${TOPIC_SUGGESTIONS.map((topic) => `<button type="button" class="chip" data-topic="${attr(topic)}">${esc(topic)}</button>`).join("")}
            </div>
          </div>

          <div class="field">
            <label for="story">剧本 / 大纲 <span class="optional">可选</span></label>
            <button id="script43" type="button" class="btn btn-sm">剧本编辑室 · 导入与拆镜</button>
            <textarea class="textarea" id="story" maxlength="6000" rows="5" placeholder="粘贴剧本或故事大纲，例如：
林小满在老城区开了一家钟表店，某天一位客人送来一块旧怀表……">${esc(state.createStory)}</textarea>
            <div class="hint-row"><span>已有脚本？每行写一个镜头，可直接按行拆镜</span><span id="story-count">${state.createStory.length} / 6000</span></div>
          </div>

          <a id="go-ads" href="#/commerce" hidden>使用商品库批量制作广告 →</a>
          ${directorPanel()}
          <details class="guide-series"><summary>连续短剧 · 载入旧稿、续写或批量制作</summary>
            <p class="hint">只做一集可以跳过。制作整部剧时，填写剧名和起始集，展开「跨集衔接与批量制作」，规划大纲并提交到项目中心。</p>
            ${seriesPanel()}
          </details>
          <details class="guide-options"><summary>调整制作设置　<span id="guide-summary"></span></summary>
          <div class="guide-fields">
          <div class="field">
            <span class="field-label">制作设定</span>
            <div class="field-grid-3">
              <div class="field">
                <label for="create-video-model">视频模型</label>
                <select class="select" id="create-video-model" ${videoGenReady && videoModels.length ? "" : "disabled"}>
                  ${videoModels.length
                    ? videoModels
                        .map(
                          (item) =>
                            `<option value="${attr(item.id)}" ${item.id === activeVideoModel?.id ? "selected" : ""}>${esc(item.label)}</option>`,
                        )
                        .join("")
                    : `<option value="${attr(settings.videoGen.model)}">${esc(settings.videoGen.model)}</option>`}
                </select>
                <span class="hint" id="create-video-model-hint">${videoGenReady ? esc(activeVideoModel?.hint ?? "使用设置里当前的画面模型") : "未配置 AI 画面模型，可在设置中启用"}</span>
              </div>
              <div class="field">
                <label for="create-aspect-ratio">画面比例</label>
                <select class="select" id="create-aspect-ratio">
                  <option value="9:16" ${currentAspect === "9:16" ? "selected" : ""}>9:16 竖屏</option>
                  <option value="16:9" ${currentAspect === "16:9" ? "selected" : ""}>16:9 横屏</option>
                </select>
                <span class="hint">同时改变 AI 视频请求比例和成片画幅</span>
              </div>
              <div class="field">
                <label for="create-visual-style">画面风格</label>
                <select class="select" id="create-visual-style">
                  ${styleGroups}
                </select>
                <span class="hint">风格会写进每个分镜的 AI 画面提示词；内置 ${videoStyles.length} 种，覆盖真人 / 2D / 3D / 定格</span>
              </div>
            </div>
          </div>

          <div class="field">
            <span class="field-label">角色与道具</span>
            <div id="creation-cast">${castPickerHtml(cast, castDenied)}</div>
          </div>

          <div class="field-row">
            <div class="field">
              <span class="field-label">目标时长</span>
              <div class="segmented" id="duration">
                <button type="button" data-value="auto" title="按正常口播语速，根据脚本内容自动估算">自动</button>
                ${durations
                  .map(
                    (value) =>
                      `<button type="button" data-value="${value}" class="${value === target ? "active" : ""}">${value}s</button>`,
                  )
                  .join("")}
              </div>
            </div>
            <div class="field">
              <label for="segments">分镜数量</label>
              <select class="select" id="segments">
                <option value="auto">自动（按剧情决定，最多 ${AUTO_SEGMENTS_MAX} 个）</option>
                ${segmentOptions.map((value) => `<option value="${value}" ${value === Number(settings.script.maxSegments) ? "selected" : ""}>${value === 1 ? "1 个分镜（一镜到底）" : `${value} 个分镜`}</option>`).join("")}
              </select>
              <span class="hint">自动会按剧情拆镜；选择数字则固定镜头数</span>
            </div>
          </div>

          <div class="field-row">
            <div class="field">
              <label for="voice">配音音色</label>
              <input class="input" id="voice" list="voice-options" value="${attr(settings.tts.voice)}" />
              <datalist id="voice-options">
                ${voiceCatalog.voices.map((item) => `<option value="${attr(item.value)}">${esc(item.label)}</option>`).join("")}
              </datalist>
              <span class="hint">${esc(voiceCatalog.hint)}</span>
            </div>
            <div class="field">
              <span class="field-label">字幕与画面</span>
              <label class="switch">
                <input type="checkbox" id="subtitles" ${settings.subtitles.enabled ? "checked" : ""} />
                <span class="track"></span>
                <span>烧录字幕</span>
              </label>
              <span class="hint">按配音时间轴自动对齐，同时导出 SRT</span>
              <label class="switch ${videoGenReady ? "" : "disabled"}" id="videogen-row" title="${videoGenReady ? "有角色参考图的分镜使用图生视频，其余分镜文生视频" : "未配置 AI 画面模型，可在设置中启用"}">
                <input type="checkbox" id="videogen" ${videoGenReady ? "checked" : "disabled"} />
                <span class="track"></span>
                <span>AI 生成画面</span>
              </label>
              <span class="hint">${videoGenReady ? `${esc(settings.videoGen.model)}${castWithImages > 0 ? ` · ${castWithImages} 个角色/道具可图生视频` : " · 有参考图时自动图生视频"}` : "未配置 AI 画面模型，可在设置中启用"}</span>
              <label class="switch">
                <input type="checkbox" id="dialogue" ${state.createDialogue ? "checked" : ""} />
                <span class="track"></span>
                <span>人物对话（多音色）</span>
              </label>
              <span class="hint">分镜写成“角色：台词”，每个角色用自己的音色；关闭则用第三人称旁白讲解。角色音色可在「角色与道具」里设置，未设置会自动分配。${settings.lipsync.enabled && settings.lipsync.provider === "dashscope" ? "成片会调用百炼 VideoRetalk 对齐口型（按秒计费）。" : "需要口型对齐时在设置里启用口型同步。"}</span>
            </div>
          </div>

          </div></details>
          <section id="reference-fields" hidden>
            <div class="field" id="sound-field">
              <label for="speech-mode">声音</label>
              <select id="speech-mode" class="select">
                <option value="native">视频同期声 · 人物直接说话</option>
                <option value="voice">独立配音 · 按稿朗读</option>
              </select>
              <small id="speech-note" class="hint"></small>
              <select id="speaker-choice" class="select" aria-label="选择配音音色" hidden></select>
              <button class="btn btn-sm" type="button" id="try-speaker" hidden>试听音色</button>
              <span id="speaker-note" class="hint"></span>
            </div>
            <div id="reference-video" class="field">
              <label for="sample-file">参考视频 · MP4，最多 512 MB，单次选段 ≤ 10 分钟</label>
              <input id="sample-file" type="file" accept="video/mp4,.mp4">
              <input type="hidden" id="archived-source">
              <button class="btn btn-sm" id="archive-source" type="button" ${state.permissions.includes("materials")?"":"hidden"}>保存参考视频到素材库</button>
              <button class="btn btn-sm" id="restore-source" type="button" hidden>读取已归档视频</button>
              <video id="sample-player" controls playsinline muted hidden></video>
              <div id="sample-range" hidden>
                <div class="trim-tools">
                  <button class="btn btn-sm" id="mark-start" type="button">当前画面设为起点</button>
                  <button class="btn btn-sm" id="mark-end" type="button">设为终点</button>
                  <button class="btn btn-sm" id="trim-reset" type="button">恢复整段</button>
                </div>
                <div class="sample-controls">
                  <label>从第几秒开始<input class="input" id="sample-start" type="number" value="0" min="0" step="0.1"></label>
                  <label>到第几秒结束<input class="input" id="sample-end" type="number" min="0" step="0.1" placeholder="视频结尾"></label>
                  <button type="button" class="btn" id="sample-refresh">本地预览</button>
                </div>
                <details><summary>查看分析用的 10 张抽帧</summary><div class="sample-strip" id="sample-strip"></div></details>
                <small id="sample-status" role="status"></small>
                <div class="desk-row">
                  <button type="button" class="btn btn-sm" id="loop-part">循环选段</button>
                  <select class="select" aria-label="样片预览速度" id="sample-speed"><option value="1">原速</option><option value=".5">半速</option><option value=".25">四分之一速</option></select>
                </div><div id="cut-hints" class="hint"></div>
                <button class="btn" id="structure" type="button">拆解样片结构</button>
                <div id="structure-report" class="director-options" aria-live="polite"></div>
              </div>
              <details id="vision-settings"><summary>高级 · 视觉模型</summary>
              <label for="vision-name">ONE 多图视觉模型</label>
              <input class="input" id="vision-name" maxlength="160" value="qwen3-vl-plus" placeholder="默认 qwen3-vl-plus"></details>
            </div>
            <div class="field" id="lead-field"><label for="lead">出镜人物 · 角色库中有图片的角色</label>
            <div id="lead-gallery"></div>
            <select class="select" id="lead"><option value="">选择角色</option>
            ${cast.filter(a=>a.kind==="character"&&a.imageUrl).map(a=>`<option value="${attr(a.id)}">${esc(a.name)}</option>`).join("")}</select>
            <div id="lead-info" class="hint"></div>
            ${castDenied?"":`<details class="quick-actor" ${cast.some(a=>a.kind==="character"&&a.imageUrl)?"":"open"}>
              <summary>从设备添加新角色</summary>
              <p class="hint">请使用已获授权的单人照片。上传后存入你的角色库，并自动选为本次主角。</p>
              <div class="quick-fields">
                <input class="input" id="actor-name" maxlength="40" placeholder="角色名" aria-label="角色名">
                <input type="file" id="actor-photo" accept="image/jpeg,image/png,image/webp" aria-label="角色照片">
                <button class="btn" id="actor-add" type="button">上传并选用</button>
              </div><small id="actor-status" role="status"></small>
            </details>`}
            <button type="button" class="btn" id="replace-lead" hidden>仅替换原主角，保留已编辑分镜</button>
            </div>
          </section>
          <div role="status" id="mode-status" hidden></div>
          <p id="guide-tip" class="hint"></p>
          <div class="actions">
            <button class="btn btn-ghost" type="button" data-go="1">返回大厅</button>
            <button class="btn" id="restart-analysis" type="button" hidden>重新拆镜</button>
            <button class="btn btn-primary" id="reference-run" type="button" hidden></button>
            <button class="btn btn-ghost" id="line-board" type="button">按行拆镜</button>
            <button class="btn btn-primary" id="preview-btn" type="button">生成分镜 ${icon("arrow-right",16)}</button>
          </div>
        </div>
      </section>
      <aside class="card plan-check"><strong>创作清单</strong>
        <div id="plan-fields"></div>
        <button class="btn btn-sm" id="plan-settings" type="button">调整制作设置</button>
        <p class="hint" id="plan-next"></p>
      </aside></div>
      <section id="review-step" hidden>
      <section class="card preparation" id="preparation" aria-label="制作前检查"></section>
      <section class="card desk-preview">
        <div class="desk-row review-start"><button class="btn btn-primary" id="play-board" type="button">▶ 免费预演</button>
          <button class="btn" type="button" id="seam-director">AI 连戏导演</button><button class="btn" id="shot-room" type="button">分镜工作台</button><button class="btn" type="button" id="director-chat">导演助手</button>
          <span class="hint">预演使用图片和文字，检查节奏，不消耗模型额度。</span></div>
        <details class="review-group" id="trial-tools"><summary>试拍与预算 <small id="take-count">可选 · 先看一镜效果</small></summary>
          <div class="desk-row">
          <button type="button" class="btn" id="arena">对比模型和价格</button>
          <select id="trial-shot" class="select" aria-label="试拍镜头"></select>
          <button class="btn" type="button" id="trial-create">单镜试拍</button>
          <button class="btn btn-sm" type="button" id="desk-cost">设置估价</button>
        </div><div id="desk-estimate" class="hint"></div>
        <label class="desk-row local-check"><input type="checkbox" id="local-check"> 成片后自动本地质检（全部镜头，免费）</label>
        <details id="reuse-plan" hidden><summary>成片镜头清单</summary>
          <div id="reuse-rows" class="desk-row"></div>
          <button class="btn" type="button" id="check-trials">免费核对已选试片</button>
          <small>核对当前分镜、模型、角色与首帧文件，不提交制作任务。</small>
        </details>
        <div id="trial-list"></div></details>
        <details class="review-group" id="creative-tools"><summary>专业工具 <small>画布、连戏与分镜优化</small></summary>
        <div class="desk-row director-tools-map"><button type="button" class="btn" id="crew-room">智能剧组</button><button type="button" class="btn btn-primary" id="production-map">打开制片画布</button>
        <button type="button" class="btn" id="continuity41">跨镜连戏设定</button>
        <button type="button" class="btn" id="sound41">AI 声音策划</button></div>
        <div hidden id="sound-report"></div>
        <div class="desk-row director-tools"><strong>智能导演</strong>
          <button type="button" class="btn" id="director">AI 运镜建议</button>
          <button type="button" class="btn" id="fill-boards">补齐场景与道具图</button>
          <button type="button" class="btn" id="lock-actor">跨镜统一人物</button>
          <button type="button" class="btn" id="campaign">生成三版广告策划</button>
        </div></details>
      </section>
      <section id="bench42" class="card" hidden></section><section id="simple-review" class="card" hidden></section>
      <button class="btn" id="toggle-board" type="button" hidden>展开专业分镜编辑</button>
      <aside class="card preview-card">
        <div class="card-head">
          <div>
            <div class="card-title">脚本预览</div>
            <div class="card-sub">点镜头定位，拖动卡片排序。可直接修改台词和画面描述。</div>
          </div>
          <span class="pill pill-soft" id="preview-provider">待生成</span>
        </div>
        <div class="hint preview-stale" id="preview-stale" hidden>主题、目标时长或画面风格已修改，当前分镜对应的是旧设置。请重新生成脚本预览，或把设置改回去再生成视频。</div>
        <div class="card-body" id="preview-body">${state.scriptPreview ? "" : previewEmpty()}</div>
      </aside>
      <footer class="guide-submit card">
        <button class="btn btn-ghost" type="button" data-go="2">返回修改</button>
        <button class="btn" type="button" id="snapshot-shortcut">保存本集</button>
        <button type="button" id="review-cost" class="btn btn-ghost" title="设置画面估价"></button>
        <button type="button" class="btn btn-primary" id="review-fix" hidden>处理问题</button>
        <label class="desk-row" title="每生成一镜就暂停，预览满意后再继续"><input type="checkbox" id="review-shots"> 逐镜确认</label>
        <button class="btn btn-primary" id="create-btn" type="button">${icon("play",16)} 开始生成视频</button>
      </footer>
      </section>
    </div>`;

  if (state.scriptPreview) renderPreview(state.scriptPreview);

  bindSeries();

  const topicInput = document.getElementById("topic");
  const topicCount = document.getElementById("topic-count");
  topicInput.addEventListener("input", () => {
    state.createTopic = topicInput.value;
    syncPreviewStale();
    topicCount.textContent = `${topicInput.value.length} / 200`;
  });

  const storyInput = document.getElementById("story");
  const storyCount = document.getElementById("story-count");
  storyInput.addEventListener("input", () => {
    state.createStory = storyInput.value;
    syncPreviewStale();
    storyCount.textContent = `${storyInput.value.length} / 6000`;
  });

  document.getElementById("dialogue").addEventListener("change", (event) => {
    state.createDialogue = Boolean(event.target.checked);
  });

  document.getElementById("create-video-model")?.addEventListener("change", (event) => {
    const model = videoModels.find((item) => item.id === event.target.value);
    const hint = document.getElementById("create-video-model-hint");
    if (hint) hint.textContent = model?.hint ?? "使用设置里当前的画面模型";
  });

  document.getElementById("create-visual-style")?.addEventListener("change", () => {
    syncPreviewStale();
  });

  document.getElementById("topic-chips").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-topic]");
    if (!chip) return;
    topicInput.value = chip.dataset.topic;
    state.createTopic = topicInput.value;
    syncPreviewStale();
    topicCount.textContent = `${topicInput.value.length} / 200`;
    topicInput.focus();
  });

  document.getElementById("creation-cast").addEventListener("click",event=>{
    const chip=event.target.closest("[data-cast-id]");
    if(event.target.closest("#cast-select-all"))state.castIds=state.cast.map(asset=>asset.id);
    else if(event.target.closest("#cast-select-none"))state.castIds=[];
    else if(chip){
      const selected=new Set(state.castIds??[]),id=chip.dataset.castId;
      if(selected.has(id))selected.delete(id);else selected.add(id);
      state.castIds=[...selected];
    }else return;
    updateCastPickerSelection();
  });

  document.getElementById("segments")?.addEventListener("change", () => {
    syncPreviewStale();
  });

  document.getElementById("duration").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-value]");
    if (!button) return;
    for (const item of document.querySelectorAll("#duration button")) item.classList.remove("active");
    button.classList.add("active");
    syncPreviewStale();
  });

  bindGuide(settings);
  setupDesk(settings);
  const guide=view.querySelector(".creation-guide");
  guide.ready=true;
  if(opened)guide.syncUrl();
  else {
    await guide.navigate(entry.format??-1);
    const seed=state.writing;
    if(seed&&state.route===entry&&guide.isConnected&&seed.format===state.formatIndex){
      state.writing=null;
      for(const id of ["topic","story"]){
        const field=guide.querySelector("#"+id);
        field.value=seed[id];
        field.dispatchEvent(new Event("input",{bubbles:true}));
      }
      const seconds=seed.topic.match(/(?:^|[^0-9])(120|90|60|45|30|15|5)\s*秒/);
      if(seconds&&seed.format<4)guide.querySelector('#duration [data-value="'+seconds[1]+'"]')?.click();
      const ratio=/横屏|16:9/.test(seed.topic)?"16:9":/竖屏|9:16|抖音/.test(seed.topic)?"9:16":"";
      const aspect=guide.querySelector("#create-aspect-ratio");
      if(ratio&&[...aspect.options].some(o=>o.value===ratio)){aspect.value=ratio;aspect.dispatchEvent(new Event("change",{bubbles:true}))}
      if(seed.mode){
        const mode=guide.querySelector("#studio-mode");
        mode.value=seed.mode;mode.dispatchEvent(new Event("change",{bubbles:true}));
      }
      void state.desk.flush();
      if(seed.auto&&seed.format<4){
        guide.querySelector("#idea-start").value=seed.topic;
        const start=guide.querySelector("#produce-start");
        start.dataset.format=String(seed.format);start.click();delete start.dataset.format;
      }
    }
  }
  document.getElementById("line-board").onclick=()=>{
    const values=readCreateForm();
    const lines=(values.story||"").split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    if(!values.topic||!lines.length)return toast("请填写主题和剧本，每行一个镜头","error");
    if(lines.length>120||lines.some(line=>line.length>800))return toast("最多 120 镜，每行最多 800 字","error");
    if(state.scriptPreview?.savingFrame)return toast("请等待首帧上传完成","error");
    if(Object.keys(state.scriptPreview?.pins||{}).length)return toast("请先在分镜工作台解锁，再重新拆镜","error");
    if(state.scriptPreview?.edited&&!confirm("重新拆镜会替换当前预览，确认继续？"))return;
    const segments=lines.map((line,i)=>{
      const match=values.dialogue&&line.match(/^([^:：]{1,24})[：:]\s*(.+)$/);
      return {id:i+1,narration:line,keywords:[],scene:"",shot:"",
        ...(match&&match[2].length<=300?{lines:[{speaker:match[1],text:match[2]}],cast:[match[1]]}:{}),
        estimatedDurationSec:estimatePreviewSegmentDuration({narration:line})};
    });
    showDraft(values,segments);
  };
  document.getElementById("preview-btn").addEventListener("click", () => {
    void previewScript();
  });
  document.getElementById("create-btn").addEventListener("click", () => {
    void createVideo();
  });
}

function showDraft(values,segments,leadId,reference){
    state.scriptChat={messages:[],draft:"",pending:false};
    state.scriptPreview={mediaKey:mediaKey(state.formatIndex),leadId,reference,imageOnly:!!segments[0]?.boardId&&!!segments[0]?.motionOnly,topic:values.topic,story:values.story,visualStyle:values.visualStyle,
      durationMode:values.durationAuto?"auto":"fixed",targetDurationSec:values.targetDurationSec,
      segmentsMode:values.segmentsAuto?"auto":"fixed",maxSegments:values.maxSegments,edited:true,
      estimatedDurationSec:segments.reduce((n,s)=>n+s.estimatedDurationSec,0),
      script:{title:values.topic.slice(0,80),provider:"edited",summary:"",segments}};
    setPreviewStale(false);
    renderPreview(state.scriptPreview);
    guideReview();
}

function readCreateForm() {
  const activeDuration = document.querySelector("#duration button.active");
  const voice = document.getElementById("voice")?.value.trim() ?? "";
  return {
    topic: document.getElementById("topic")?.value.trim() ?? "",
    story: document.getElementById("story")?.value.trim() ?? "",
    castIds: state.castDenied ? undefined : (state.castIds ?? []),
    durationAuto: activeDuration?.dataset.value === "auto",
    targetDurationSec: activeDuration?.dataset.value === "auto" ? undefined : Number(activeDuration?.dataset.value ?? 15),
    segmentsAuto: document.getElementById("segments")?.value === "auto",
    maxSegments:
      document.getElementById("segments")?.value === "auto"
        ? AUTO_SEGMENTS_MAX
        : Number(document.getElementById("segments")?.value ?? 6),
    voice,
    subtitlesEnabled: Boolean(document.getElementById("subtitles")?.checked),
    videoGenEnabled: Boolean(document.getElementById("videogen")?.checked),
    videoModel: document.getElementById("create-video-model")?.value || undefined,
    aspectRatio: document.getElementById("create-aspect-ratio")?.value || "9:16",
    visualStyle: document.getElementById("create-visual-style")?.value || "live-action",
    dialogue: Boolean(document.getElementById("dialogue")?.checked),
  };
}

async function previewScript() {
  if(Object.keys(state.scriptPreview?.pins||{}).length)return toast("请先在分镜工作台解锁，再重新生成分镜","error");
  const values = readCreateForm();
  if (!values.topic) {
    toast("请先填写视频主题", "error");
    document.getElementById("topic")?.focus();
    return;
  }
  if(state.scriptPreview?.edited&&!confirm("重新生成会替换手动修改的分镜，继续吗？"))return;
  const button = document.getElementById("preview-btn");
  const originalFormat=state.formatIndex;
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span> 生成中…`;
  try {
    const bible=document.getElementById("series-bible");
    const world=()=>state.formatIndex===0&&document.getElementById("attach-world43")?.checked?bible.value.trim():"";
    const notes=world();
    const scriptText=notes&&!values.story.includes(notes)?[values.story,"跨集设定（仅作为约束，不朗读）："+notes].filter(Boolean).join("\n"):values.story;
    if(scriptText.length>6000)throw Error("剧本与跨集设定合计超过 6000 字，请精简或取消附带设定");
    const data = await api("/api/scripts/generate", {
      method: "POST",
      body: {
        topic: values.topic,
        story: scriptText || undefined,
        castIds: values.castIds,
        ...(values.durationAuto ? { durationMode: "auto" } : { targetDurationSec: values.targetDurationSec }),
        ...(values.segmentsAuto ? { segmentsMode: "auto" } : { maxSegments: values.maxSegments }),
        visualStyle: values.visualStyle,
        ...(values.dialogue ? { dialogue: true } : {}),
      },
    });
    if(!button.isConnected||state.formatIndex!==originalFormat||world()!==notes||JSON.stringify(values)!==JSON.stringify(readCreateForm()))return toast("内容已变更，请重新生成分镜","error");
    state.scriptChat = { messages: [], draft: "", pending: false };
    state.scriptPreview = {
      ...data,
      topic: values.topic,
      story: values.story,
      durationMode: values.durationAuto ? "auto" : "fixed",
      segmentsMode: values.segmentsAuto ? "auto" : "fixed",
      visualStyle: values.visualStyle,
      edited: false,
    };
    setPreviewStale(false);
    renderPreview(state.scriptPreview);
    guideReview();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.innerHTML = `生成分镜 ${icon("arrow-right",16)}`;
  }
}

async function createVideo(trialIndex,checkOnly=false) {
  const trial=Number.isInteger(trialIndex);
  const conflicts=pinConflicts(state.scriptPreview);
  if(conflicts.length)return toast("镜 "+conflicts.map(n=>n+1).join("、")+" 与锁定内容不同，请在分镜工作台还原或解锁","error");
  if(state.scriptPreview?.savingFrame)return toast("正在保存首帧，请稍候","error");
  const values = readCreateForm();
  if (state.previewStale) {
    toast("主题、目标时长、分镜数量或画面风格已修改，请重新生成脚本预览后再开始生成", "error");
    return;
  }
  if (!values.topic) {
    toast("请先填写视频主题", "error");
    document.getElementById("topic")?.focus();
    return;
  }
  const settings = await ensureSettings();
  const special=state.formatIndex>=4;
  const speechMode=state.formatIndex===5||state.scriptPreview?.imageOnly?"motion":document.getElementById("speech-mode")?.value;
  const body = {
    ...(special?{speechMode}:{}),
    topic: values.topic,
    ...(values.durationAuto ? { durationMode: "auto" } : { targetDurationSec: values.targetDurationSec }),
    ...(values.segmentsAuto ? { segmentsMode: "auto" } : { maxSegments: values.maxSegments }),
    subtitlesEnabled: values.subtitlesEnabled,
    videoGenEnabled: values.videoGenEnabled,
    aspectRatio: values.aspectRatio,
    visualStyle: values.visualStyle,
    ttsProvider: settings.tts.provider,
    ...(values.castIds ? { castIds: values.castIds } : {}),
    ...(values.dialogue ? { dialogue: true } : {}),
  };
  if (values.story) body.story = values.story;
  if (values.voice) body.voice = values.voice;
  if (values.videoGenEnabled && values.videoModel) body.videoModel = values.videoModel;
  // 只有预览对应的主题没变时才带上编辑过的脚本，避免改了主题还按旧脚本成片。
  if (state.scriptPreview?.script && state.scriptPreview.topic === values.topic) {
    const preview=state.scriptPreview;
    if(!checkOnly&&values.videoGenEnabled && preview.budget && (!(Number(preview.price)>0) ||
      (state.desk?.estimate(trialIndex)?.cost??preview.cost)>Number(preview.budget))){
      toast("请填写画面单价并确认估算未超过预算","error");return;
    }
    body.script = state.scriptPreview.script;
    const missing=body.script.segments.find(s=>s.boardCastId&&values.castIds&&!values.castIds.includes(s.boardCastId));
    if(missing)return toast("请重新勾选镜 "+missing.id+" 的参考角色，或更换分镜图","error");
  }
  const sound=state.scriptPreview?.soundPlan;
  if(sound&&!special&&!trial){
    if(soundOutdated(state.scriptPreview)){
      soundReport(state.scriptPreview);
      document.getElementById("sound-report")?.scrollIntoView({block:"center"});
      return toast("分镜已更新，请核对声音方案或移除后再提交","error");
    }
    body.soundPlan={music:sound.music,bpm:sound.bpm,effects:sound.effects};
  }
  if(!special&&sound?.enabled&&sound.voiceId){
    if(!values.videoGenEnabled)return toast("推荐配音需要开启 AI 画面","error");
    body.speechMode="voice";body.voice=sound.voiceId;body.ttsProvider="airongce";
  }
  if(state.scriptPreview?.imageOnly)body.speechMode="motion";
  if(special||state.scriptPreview?.imageOnly){
    if(!values.videoGenEnabled){document.getElementById("quick-key")?.focus();return toast("请先连接 ONE 视频模型","error")}
    if(!body.script?.segments.length)return toast("请先确认内容","error");
    if(speechMode==="motion"){
      body.subtitlesEnabled=false;
      if(body.script.segments.some(s=>!s.shot?.trim()||!(s.boardCastId||s.boardId)))return toast("请为每个动作保留人物照片和动作描述","error");
    }else if(body.script.segments.some(s=>!s.narration?.trim()&&!s.lines?.length))return toast("请补全空白台词或删除该段","error");
    if(speechMode==="voice"){
      body.voice=document.getElementById("speaker-choice").value;
      if(!body.voice)return toast("请返回选择配音音色","error");
    }else delete body.voice;
  }
  if(state.formatIndex===0)body.lookId=document.getElementById("look-status")?.dataset.id;
  if(state.formatIndex===0&&document.getElementById("join-tail")?.checked){
    body.previousJobId=document.getElementById("last-film").value;
    if(!body.previousJobId)return toast("请选择上一集成片","error");
  }
  const desk=state.desk;
  const estimate=desk?.estimate(trialIndex);
  if(!trial&&!checkOnly&&estimate&&state.scriptPreview){
    const checks=productionChecks(state.scriptPreview,values,estimate,settings,state.cast||[]);
    if(checks.blocking.length){
      document.getElementById("preparation")?.scrollIntoView({block:"center"});
      return toast(checks.blocking[0],"error");
    }
  }
  if(!trial&&values.videoGenEnabled&&document.getElementById("review-shots")?.checked)body.reviewShots=true;
  if(!trial&&document.getElementById("local-check")?.checked)body.localCheck=true;
  if(!trial&&estimate?.checking)return toast("正在核对已选试片，请稍后再生成","error");
  if(values.videoGenEnabled&&Number(state.scriptPreview?.price)>0&&estimate)
    body.plannedCents=Math.round(estimate.cost*100);
  if(trial)body.trialIndex=trialIndex;
  else if(estimate?.used)body.reuse=estimate.reuse;
  if((trial||body.reuse)&&(body.lookId||body.previousJobId))return toast("跨集锁定与尾帧接续暂不支持试片，请先取消勾选","error");
  if(checkOnly){
    if(!body.reuse||!body.script)return toast("请先确认分镜并选择试片","error");
    const preview=state.scriptPreview;
    const selected={...body.reuse};
    try{
      const {failures}=await api("/api/videos/check-trials",{method:"POST",body});
      if(desk===state.desk&&preview===state.scriptPreview)desk.reviewTrials(selected,failures);
    }catch(error){toast(error.message,"error")}
    return;
  }
  const notice=trial?"仅试拍镜 "+(trialIndex+1):"制作成片";
  const count=estimate?.count??body.script?.segments.length??values.maxSegments;
  if(values.videoGenEnabled&&!confirm(notice+" · "+(body.videoModel||settings.videoGen.model)+" · 新生成 "+count+" 镜"+
    (estimate?.used?"，复用 "+estimate.used+" 镜原始画面":"")+
    (estimate?.cost?"，预计画面费用 ¥"+estimate.cost.toFixed(2):"")+
    "。独立配音会另行合成并可能计费。实际费用以个人 ONE 账单为准。继续吗？"))return;
  const button = document.getElementById("create-btn");
  if(button.disabled)return;
  button.disabled = true;button.dataset.busy="1";
  const original=button.innerHTML;
  button.innerHTML = `<span class="spinner"></span> 正在检查并创建…`;
  try {
    const payload=structuredClone(body);
    if(desk){
      if(!await desk.flush())return toast("草稿保存失败，尚未提交制作。请重试保存。","error");
      if(!button.isConnected||desk!==state.desk)return;
      payload.sourceDraftId=state.workingDraft?.id;
    }
    const pending=await desk?.submission(payload);
    if(!button.isConnected||desk!==state.desk)return;
    const job = await api("/api/videos", { method: "POST", body:{...payload,requestId:pending?.id} });
    if(!job?.id)throw Error("未收到任务编号，请核对任务列表后重试");
    pending?.done();
    if(!button.isConnected||desk!==state.desk)return;
    if(trial){
      desk?.registerTrial(job,trialIndex,body.videoModel||settings.videoGen.model);
      toast("试片已提交，可继续编辑，完成后在此查看","success");
      return;
    }
    toast("任务已创建，正在生成", "success");
    location.hash = `#/jobs/${job.id}`;
  } catch (error) {
    toast(error.status?error.message:"未确认提交结果，请先核对任务列表。原样重试会复用本次提交编号。","error");
  }finally{
    delete button.dataset.busy;button.disabled=state.previewStale;button.innerHTML=original;
  }
}

/* ---------------- jobs ---------------- */

function jobCard(job) {
  const percent = job.state === "succeeded" ? 100 : Number(job.progress?.percent) || 0;
  const barClass = job.state === "succeeded" ? "done" : job.state === "failed" ? "failed" : "";
  return `<a class="card job-card" href="#/jobs/${attr(job.id)}">
    <span class="job-thumb">${icon("film", 22)}</span>
    <div class="job-card-main">
      <div class="job-top">
        <span class="job-topic">${job.options?.trial?"试拍镜 "+(Number(job.options.trial.index)+1)+" · ":""}${esc(job.topic)}</span>
        ${job.edit?.status==="running"?"返修中":job.edit?.status==="failed"?"返修失败":statusBadge(job.state)}
      </div>
      <div class="job-meta-row">
        <span>${formatDate(job.createdAt)}</span>
        ${job.durationSec ? `<span>${formatDuration(job.durationSec)}</span>` : ""}
        <span>${esc(job.quality?.at&&job.state==="succeeded"?"成片已生成":job.progress?.message ?? "")}</span>
      </div>
      <div class="progress mt-8"><div class="progress-bar ${barClass}" style="width:${percent}%"></div></div>
    </div>
    <span class="job-card-side">
      ${qcChip(job)}
      <span class="muted small">${percent}%</span>
    </span>
  </a>`;
}

function jobListHtml(jobs) {
  if (!jobs.length) {
    return emptyState(
      "film",
      "还没有任务",
      "填写一个主题，生成你的第一条竖屏成片。",
      `<a class="btn btn-primary" href="#/create">${icon("plus", 16)} 开始创作</a>`,
    );
  }
  return `<div class="job-list">${jobs.map(jobCard).join("")}</div>`;
}

async function renderJobs() {
  setPage("任务", "任务列表");
  view.innerHTML = loadingView("正在读取任务…");
  const data = await api("/api/videos");
  if (state.route.name !== "jobs") return;
  const jobs = data.jobs ?? [];
  state.jobs = jobs;
  updateJobBadge(jobs);
  const active = jobs.some((job) => job.state === "queued" || job.state === "running" || job.edit?.status==="running");
  view.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">Jobs</p>
      <h2>任务</h2>
      <p>所有生成任务都在本机执行，完成后可直接播放、下载或发布到抖音。</p>
    </section>
    <div class="row-between">
      <span class="muted small" id="job-count">共 ${jobs.length} 个任务${active ? " · 有任务正在生成" : ""}</span>
      <button class="btn btn-ghost btn-sm" id="refresh-jobs" type="button">${icon("refresh", 15)} 刷新</button>
    </div>
    <div class="desk-row job-finder"><input type="search" class="input" id="job-query" aria-label="搜索任务" placeholder="搜索主题或任务编号">
      <select id="job-kind" class="select" aria-label="筛选制作类型"><option value="">全部类型</option><option value="full">成片任务</option><option value="trial">单镜试拍</option></select>
      <button type="button" id="clear-filter" class="btn btn-sm" hidden>清空筛选</button></div>
    <div id="progress-board" aria-label="制作进度"></div>
    <section class="qc-desk"><strong>成片质检</strong> <small>点击状态筛选，再点任务中的质检标签查看报告。自动检查为本地检测，AI 检查需手动发起。</small><div class="desk-row" id="qc-filters"></div></section>
    <div class="mt-16" id="job-list"></div>`;
  const board=document.getElementById("progress-board"),search=document.getElementById("job-query"),kind=document.getElementById("job-kind");
  const list=document.getElementById("job-list");
  const back=state.jobReturn;
  state.jobReturn=null;
  if(back){
    search.value=back.text;kind.value=back.kind;board.dataset.filter=back.phase;board.dataset.qc=back.qc||"";
  }
  list.onclick=e=>{
    const card=e.target.closest("a.job-card");
    if(!card||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    state.openQC=e.target.closest(".qc-chip")||board.dataset.qc?card.getAttribute("href").split("/").pop():null;
    state.jobReturn={text:search.value,kind:kind.value,qc:board.dataset.qc||"",phase:board.dataset.filter||"",href:card.getAttribute("href")};
  };
  search.oninput=kind.onchange=()=>progressBoard(state.jobs);
  document.getElementById("clear-filter").onclick=()=>{
    search.value=kind.value=board.dataset.qc=board.dataset.filter="";progressBoard(state.jobs);search.focus();
  };
  progressBoard(jobs);
  if(back){
    const item=[...list.querySelectorAll(".job-card")].find(a=>a.getAttribute("href")===back.href);
    if(item){item.focus({preventScroll:true});item.scrollIntoView({block:"center"})}
    else toast("原任务状态已变化，可清空筛选查看全部任务");
  }

  document.getElementById("refresh-jobs").addEventListener("click", () => {
    void refreshJobList();
  });
  state.pollTimer=setInterval(()=>{if(!document.hidden)void refreshJobList()},3000);
}

async function refreshJobList() {
  const board=document.getElementById("progress-board");
  if(!board||board.dataset.loading)return;
  board.dataset.loading="1";
  try {
    const data = await api("/api/videos",{signal:AbortSignal.timeout(18000)});
    if(!board.isConnected)return;
    delete board.dataset.error;
    const jobs = data.jobs ?? [];
    state.jobs = jobs;
    updateJobBadge(jobs);
    const list = document.getElementById("job-list");
    if (list) progressBoard(jobs);
    const count = document.getElementById("job-count");
    if (count) {
      const active = jobs.some((job) => job.state === "queued" || job.state === "running" || job.edit?.status==="running");
      count.textContent = `共 ${jobs.length} 个任务${active ? " · 有任务正在生成" : ""}`;

    }
  } catch (error) {
    if(board.isConnected&&!board.dataset.error)toast("进度更新失败，将自动重试","error");
    board.dataset.error="1";
  }finally{delete board.dataset.loading}
}

function progressBarHtml(job) {
  const percent = job.state === "succeeded" ? 100 : Number(job.progress?.percent) || 0;
  const barClass = job.state === "succeeded" ? "done" : job.state === "failed" ? "failed" : "";
  return `<div class="progress"><div class="progress-bar ${barClass}" id="job-progress-bar" style="width:${percent}%"></div></div>`;
}

function stagesHtml(job) {
  const current = STAGE_INDEX[job.errorStage??job.progress?.stage] ?? 0;
  const failed = job.state === "failed";
  return STAGES.map((stage, index) => {
    let className = "";
    if (job.state === "succeeded") className = "done";
    else if (index < current) className = "done";
    else if (index === current) className = failed ? "failed" : "active";
    return `<div class="stage ${className}"><span class="stage-dot"></span><span>${stage.label}</span></div>`;
  }).join("");
}

function publishRecordsHtml(job) {
  const records = state.publishes.filter((item) => item.jobId === job.id);
  if (!records.length) return "";
  return `<div class="divider mt-12"></div>
    <div class="hint mt-8">发布记录</div>
    ${records
      .map(
        (record) => `<div class="publish-item" style="padding:10px 0">
          <span class="publish-icon">${icon("check-circle", 18)}</span>
          <div class="publish-main">
            <div class="publish-text">${esc(record.text)}</div>
            <div class="publish-meta"><span>item_id：${esc(record.itemId)}</span><span>${formatDate(record.createdAt)}</span></div>
          </div>
        </div>`,
      )
      .join("")}`;
}

function miniappPublishCardHtml(job) {
  const douyin = state.douyin;
  return `<section class="card"><div class="card-head"><div><div class="card-title">发布到抖音</div><div class="card-sub">个人号小程序投稿，发布前手动确认</div></div><span class="pill pill-warning">人工确认</span></div>
    <div class="card-body">
      ${douyin.publicBaseUrlSet ? "" : `<div class="settings-note">${icon("alert", 16)}<span>还没有配置 https 公网素材地址，暂时不能生成下载二维码。可以先把成片下载到手机相册，再在小程序里选择视频。</span></div>`}
      <div class="hint">先在手机上下载成片，再打开已开通「短视频自主挂载」的个人主体小程序，选择相册里的成片并确认发布。小程序会用抖音官方发布器拉起投稿页，不经过服务端静默发布。</div>
      ${douyin.publicBaseUrlSet ? `<button class="btn btn-primary btn-block mt-12" id="miniapp-publish-btn" type="button">${icon("qrcode", 15)} 生成手机下载二维码</button>` : `<a class="btn btn-primary btn-block mt-12" href="/api/videos/${attr(job.id)}/video" download>${icon("download", 15)} 下载成片</a>`}
      <div id="miniapp-publish-result"></div>
      <div class="hint mt-8">发布结果只在抖音 App 内确认，网页不会自动显示已发布；500+ 粉等资格以抖音开放平台当前审核为准。</div>
    </div></section>`;
}

function publishCardHtml(job) {
  const douyin = state.douyin;
  if (!douyin) return "";
  if (douyin.mode === "miniapp") return miniappPublishCardHtml(job);
  if (!douyin.configured) {
    return `<section class="card"><div class="card-head"><div><div class="card-title">发布到抖音</div><div class="card-sub">需要先配置开放平台应用</div></div></div>
      <div class="card-body">
        <div class="settings-note">${icon("info", 16)}<span>尚未配置抖音开放平台 client_key / client_secret。</span></div>
        <a class="btn btn-ghost btn-sm mt-12" href="#/settings">前往设置</a>
      </div></section>`;
  }
  if (!douyin.authorized) {
    return `<section class="card"><div class="card-head"><div><div class="card-title">发布到抖音</div><div class="card-sub">授权后即可把成片发布到抖音号</div></div></div>
      <div class="card-body">
        <div class="settings-note">${icon("info", 16)}<span>还没有授权抖音账号，授权令牌只保存在本机。</span></div>
        <button class="btn btn-primary btn-sm mt-12" id="connect-douyin" type="button">${icon("external", 15)} 授权抖音</button>
      </div></section>`;
  }
  return `<section class="card"><div class="card-head"><div><div class="card-title">发布到抖音</div><div class="card-sub">${esc(douyin.token?.nickname || douyin.token?.openId || "已授权")}</div></div><span class="pill pill-success">已授权</span></div>
    <div class="card-body">
      <div class="field">
        <label for="publish-text">发布文案</label>
        <textarea class="textarea" id="publish-text" maxlength="55" rows="2" placeholder="写一句发布文案">${esc(job.topic)}</textarea>
        <span class="char-count" id="publish-count">${esc(job.topic).length} / 55</span>
      </div>
      <div class="field mt-8">
        <label for="publish-cover">封面时间（秒，可选）</label>
        <input class="input" id="publish-cover" type="number" min="0" step="0.1" placeholder="例如 1.5" />
      </div>
      <button class="btn btn-primary btn-block mt-12" id="publish-btn" type="button">${icon("send", 15)} 发布到抖音</button>
      ${publishRecordsHtml(job)}
    </div></section>`;
}

function segmentEditStatusHtml(job) {
  const edit = job.edit;
  if (!edit) return "";
  const summary = (edit.shotPrompt ?? edit.prompt).slice(0, 80);
  if(edit.candidate&&edit.status!=="failed")return `<div class="segment-edit-status">镜 ${Number(edit.segmentIndex)} · ${edit.status==="running"?"候选制作中":"候选已就绪，请进入版本对比"}，主片保持不变。</div>`;
  if(edit.prompt==="采用分镜版本"&&edit.status==="succeeded")return '<div class="segment-edit-status">版本已采用，请重新检查对应分镜。</div>';
  if (edit.status === "running") {
    return `<div class="segment-edit-status running" id="segment-edit-status">${icon("wand", 15)}<span>正在重绘分镜 ${esc(edit.segmentIndex)}：${esc(summary)}。完成后播放器会自动刷新。</span></div>`;
  }
  if (edit.status === "failed") {
    return `<div class="segment-edit-status failed" id="segment-edit-status">${icon("alert", 15)}<span>分镜 ${esc(edit.segmentIndex)} 重绘失败：${esc(edit.error ?? "未知错误")}。可以修改描述后重试。</span></div>`;
  }
  return `<div class="segment-edit-status" id="segment-edit-status">${icon("check", 15)}<span>分镜 ${esc(edit.segmentIndex)} 已按新提示词重绘：${esc(summary)}。成片已重新拼接，原台词音轨保持不变。</span></div>`;
}

function segmentEditDialogHtml(){
  return `<dialog class="user-dialog post20" id="segment-edit-dialog">
    <div class="dialog-head"><div><strong>AI 导演后期工作台</strong><div class="hint" id="segment-edit-sub"></div></div>
    <button class="icon-btn" type="button" id="close-segment-edit-dialog" aria-label="关闭">${icon("x",16)}</button></div>
    <form id="segment-edit-form" novalidate></form>
    <div class="dialog-actions"><span role="status" id="segment-edit-error"></span>
    <button class="btn" type="button" id="cancel-segment-edit">关闭</button></div>
  </dialog>`;
}
function postActors(job,s,script){
  const cast=job.cast||[],items=new Map();
  for(const c of s.cast||[])items.set(c.id,{...cast.find(x=>x.id===c.id),...c});
  if(script.boardCastId&&!items.has(script.boardCastId)){
    const c=cast.find(x=>x.id===script.boardCastId);if(c)items.set(c.id,c);
  }
  for(const name of [...(script.cast||[]),...(s.lines||script.lines||[]).map(l=>l.speaker)]){
    if([...items.values()].some(x=>x.name===name))continue;
    const matches=cast.filter(c=>c.name===name),c=matches.length===1?matches[0]:{name};
    items.set(c.id||"unknown:"+name,c);
  }
  return [...items.values()];
}
function postImage20(job,index,c){
  if(!c.id)return "";
  const id=encodeURIComponent(c.id);
  return job.portraits?.includes(c.id)?"/api/videos/"+job.id+"/post/"+index+"/portrait/"+id:"/api/cast/"+id+"/image";
}
function postCastCards(job,s,script){
  const cast=postActors(job,s,script);
  return cast.map(c=>{
    const frozen=job.portraits?.includes(c.id),url=postImage20(job,s.index,c);
    return `<section class="actor20">${url?`<button type="button" data-look20><img src="${attr(url)}" loading="lazy" alt="${attr(c.name)}"></button>`:""}
      <div><strong>${esc(c.name)}</strong> · ${c.kind==="prop"?"道具":"角色"}<small>${frozen?"制作时快照":url?"当前角色库 · 非历史快照":"未关联定妆图"}</small>
      <p>${esc(c.description||"暂无人物设定")}</p></div></section>`;
  }).join("")||'<small>没有记录本镜出场角色。可展开全片角色查阅。</small>';
}
function postCues20(s){
  const rows=s.cues?.length?s.cues:[{startSec:0,endSec:s.durationSec,text:s.narration||""}];
  return rows.map(c=>`<div class="cue20"><input aria-label="入点秒" type="number" step=".001" value="${attr(c.startSec)}"><input aria-label="出点秒" type="number" step=".001" value="${attr(c.endSec)}">
      <input class="input" maxlength="800" aria-label="字幕正文" value="${attr(c.text)}"><button type="button" class="btn btn-sm" data-remove20>删除</button></div>`).join("");
}
function postLines20(s){
  const lines=s.lines?.length?s.lines:[{text:s.narration,speaker:"旁白",voice:s.voice}];
  const speakers=[...new Set(lines.map(l=>l.speaker))];
  return lines.map(l=>`<fieldset class="dub20"><legend>${esc(l.speaker)} · 原音色 ${esc(l.voice||"未记录")}</legend>
    <textarea class="textarea" rows="2" maxlength="${s.lines?.length?300:800}" aria-label="台词">${esc(l.text)}</textarea>
    <label>ONE 音色 ID<input class="input" list="post-voices" value="${attr(AIRONGCE_TTS_VOICES.some(v=>v[0]===l.voice)?l.voice:AIRONGCE_TTS_VOICES[speakers.indexOf(l.speaker)%AIRONGCE_TTS_VOICES.length][0])}"></label>
    <label>语速倍率<input type="number" min=".5" max="2" step=".05" value="1"></label>
    <input class="input" maxlength="250" placeholder="表演要求，如轻声、迟疑（取决于模型）"></fieldset>`).join("");
}

function scriptSectionHtml(job) {
  if (!job.segments?.length) return "";
  const cast = job.cast ?? [];
  return `<section class="card mt-24">
    <div class="card-head">
      <div><div class="card-title">分镜脚本</div><div class="card-sub">${esc(job.script?.title ?? job.topic)}</div></div>
      <span class="pill pill-soft">${job.segments.length} 段${job.durationSec ? ` · ${formatDuration(job.durationSec)}` : ""}</span>
    </div>
    <div class="card-body">
      ${
        cast.length
          ? `<div class="cast-summary">
              <span class="muted small">本片角色/道具</span>
              ${cast
                .map(
                  (asset) => `<span class="tag tag-brand">${esc(asset.name)} · ${esc(CAST_KIND_LABEL[asset.kind] ?? asset.kind)}${asset.imageFile ? " · 有参考图" : ""}</span>`,
                )
                .join("")}
            </div>`
          : ""
      }
      ${segmentEditStatusHtml(job)}
      <div class="script-table">
        ${job.segments
          .map((segment) => {
            const visual =
              segment.source === "generated"
                ? `AI 生成画面${segment.imageToVideo ? "（图生视频）" : ""}${segment.generated?.model ? ` · ${segment.generated.model}` : ""}`
                : segment.material
                  ? `${segment.material.title}（${segment.material.type === "video" ? "视频" : "图片"}）`
                  : "渐变背景";
            return `<div class="script-row">
              <span class="num">${esc(segment.index)}</span>
              <div>
                <p class="narration">${esc(segment.narration)}</p>
                ${segment.scene || segment.shot ? `<p class="seg-shot">${[segment.scene, segment.shot].filter(Boolean).map((text) => esc(text)).join(" · ")}</p>` : ""}
                <div class="desk-row">${postActors(job,segment,job.script?.segments?.[segment.index-1]||{}).map(c=>{
                  const src=postImage20(job,segment.index,c);
                  return `<span class="cast20" title="${attr(job.portraits?.includes(c.id)?"制作时快照":"当前角色库")}">${src?`<img loading="lazy" src="${attr(src)}" alt="">`:""}${esc(c.name)}</span>`;
                }).join("")}</div>
                <div class="keywords">${(segment.keywords ?? []).map((keyword) => `<span class="tag">${esc(keyword)}</span>`).join("")}</div>
              </div>
              <div class="visual">
                <strong>画面来源</strong>
                ${esc(visual)}
                ${segment.edited ? `<div><span class="pill pill-brand">已编辑</span></div>` : ""}
                <div class="material-meta">${formatDuration(segment.durationSec)}</div>
                ${
                  job.state === "succeeded" && segment.renderedFile
                    ? `<button class="btn btn-ghost btn-sm segment-edit-btn mt-8" type="button" data-seg="${esc(segment.index)}" ${job.edit?.status === "running" ? "disabled" : ""}>${icon("wand", 14)} 编辑分镜</button>
                    <button class="btn btn-sm segment-edit-btn mt-8" type="button" data-replay data-seg="${esc(segment.index)}" ${job.edit?.status==="running"||!state.permissions.includes("create")?"disabled":""}>重新生成本镜</button>`
                    : ""
                }
              </div>
            </div>`;
          })
          .join("")}
      </div>
    </div>
  </section>`;
}

function bgmCardHtml(job) {
  const bgm = job.bgm;
  const volume = Math.round((Number(bgm?.volume) || 0.2) * 100);
  return `<section class="card mt-24" id="bgm-card">
    <div class="card-head">
      <div><div class="card-title">背景音乐 <span class="optional">可选</span></div><div class="card-sub">上传后自动循环/裁剪到成片时长，与人声混合，不改变画面</div></div>
      ${bgm ? `<span class="pill pill-success">已添加</span>` : `<span class="pill pill-soft">未添加</span>`}
    </div>
    <div class="card-body">
      ${
        bgm
          ? `<div class="bgm-current">
              <audio controls preload="metadata" src="${attr(bgm.url)}"></audio>
              <div class="hint">${esc(bgm.name)} · 音量 ${Math.round(bgm.volume * 100)}%</div>
            </div>`
          : `<p class="hint">适合在成片完成后添加；音乐超过片长会自动循环，不足片长会截断。请确认音乐商用授权。</p>`
      }
      <div class="field-row mt-12">
        <div class="field">
          <label for="bgm-file">选择音频</label>
          <input class="input" id="bgm-file" type="file" accept=".mp3,.wav,.m4a,.aac,.ogg,audio/*" />
          <span class="hint">支持 mp3 / wav / m4a / aac / ogg；单文件不超过上传上限</span>
        </div>
        <div class="field">
          <label for="bgm-volume">音乐音量 <span id="bgm-volume-value">${volume}%</span></label>
          <input class="range" id="bgm-volume" type="range" min="0" max="100" step="5" value="${volume}" />
          <span class="hint">相对于人声的音量，建议 15%–30%</span>
        </div>
      </div>
      <div class="actions">
        <button class="btn btn-primary btn-sm" id="bgm-apply" type="button">${icon("music", 15)} ${bgm ? "更新背景音乐" : "上传并混入"}</button>
        ${bgm ? `<button class="btn btn-ghost btn-sm" id="bgm-remove" type="button">移除背景音乐</button>` : ""}
      </div>
      <div class="hint mt-8" id="bgm-status"></div>
    </div>
  </section>`;
}

async function uploadBgmFile(file) {
  const form = new FormData();
  form.append("file", file);
  let response;
  try {
    response = await fetch("/api/bgm", { method: "POST", body: form });
  } catch (error) {
    throw new Error(error instanceof Error ? `上传失败：${error.message}` : "上传失败");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message ?? data?.message ?? `上传失败（HTTP ${response.status}）`);
  }
  return data.bgm;
}

async function applyBackgroundMusic(job) {
  const input = document.getElementById("bgm-file");
  const file = input?.files?.[0];
  if (!file && !job.bgm) {
    toast("请先选择要添加的音频文件", "error");
    return;
  }
  const volume = Math.max(0, Math.min(100, Number(document.getElementById("bgm-volume")?.value ?? 20))) / 100;
  const button = document.getElementById("bgm-apply");
  const status = document.getElementById("bgm-status");
  if (button) {
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> 处理中…`;
  }
  if (status) status.textContent = "正在上传并混入背景音乐，长视频可能需要一会儿…";
  try {
    const bgm = file ? await uploadBgmFile(file) : job.bgm;
    if (!bgm) throw new Error("请先选择要添加的音频文件");
    const updated = await api(`/api/videos/${job.id}/bgm`, {
      method: "POST",
      body: { bgmId: bgm.id, name: bgm.name, volume },
    });
    state.job = updated;
    renderJobView();
    toast(file ? "背景音乐已添加" : "背景音乐音量已更新", "success");
  } catch (error) {
    if (status) status.textContent = error.message;
    if (button) {
      button.disabled = false;
      button.innerHTML = `${icon("music", 15)} ${job.bgm ? "更新背景音乐" : "上传并混入"}`;
    }
    toast(error.message, "error");
  }
}

async function removeBackgroundMusic(job) {
  if (!window.confirm("移除背景音乐并恢复添加前的成片？")) return;
  const button = document.getElementById("bgm-remove");
  if (button) button.disabled = true;
  try {
    const updated = await api(`/api/videos/${job.id}/bgm`, { method: "DELETE" });
    state.job = updated;
    renderJobView();
    toast("背景音乐已移除", "success");
  } catch (error) {
    if (button) button.disabled = false;
    toast(error.message, "error");
  }
}

function warningsHtml(job) {
  const warnings = job.warnings ?? [];
  if (!warnings.length) return "";
  return `<div class="warning-box mt-12">
    <div class="warning-head">${icon("alert", 15)}<strong>生成过程中有以下问题，请确认是否符合预期</strong></div>
    <ul>${warnings.map((warning) => `<li>${esc(warning)}</li>`).join("")}</ul>
  </div>`;
}

function stageSummary(job){
  const percent=Math.max(0,Math.min(100,Math.round(Number(job.progress?.percent)||0)));
  return (STAGE_LABEL[job.progress?.stage]||STATUS_TEXT[job.state]||"制作中")+" · "+percent+"%";
}

function jobErrorHtml(job) {
  if (!job.error) return "";
  const stage = job.errorStage ? STAGE_LABEL[job.errorStage] : "";
  return `<div class="error-box mt-12">
    ${stage ? `<strong>失败于：${esc(stage)}</strong><br />` : ""}
    ${esc(job.error)}
  </div>`;
}

async function openTaskDraft(job,button){
  const owner=state.user,route=state.route;
  const active=()=>owner===state.user&&state.route===route;
  const open=async id=>{
    const saved=await api("/api/drafts/"+encodeURIComponent(id));
    if(!active())return;
    if(saved.id!==id)throw Error("草稿编号不匹配，请重新选择");
    state.openDraft=saved;location.hash="#/create";
  };
  button.disabled=true;
  try{
    if(job.options?.sourceDraftId){
      try{return await open(job.options.sourceDraftId)}
      catch(e){if(e.status!==404)throw e}
    }
    const drafts=await api("/api/drafts");
    if(!active())return;
    if(!drafts.length)return toast("当前工作区还没有保存的草稿");
    const list=[...drafts].sort((a,b)=>Number(b.title===job.topic)-Number(a.title===job.topic));
    const d=assetDialog("查找相关草稿",`
      <p>本任务未找到直接关联的草稿。同名草稿排在前面，请核对标题、镜数与保存时间。</p>
      <input type="search" class="input" aria-label="搜索草稿" placeholder="搜索草稿标题">
      <select class="select" size="6" name="draft" required aria-label="选择草稿"></select>
      <small>打开最近保存的内容，不会修改已生成的视频。</small>`,"打开所选草稿",form=>open(form.get("draft")));
    const search=d.querySelector("input"),select=d.querySelector("select");
    search.oninput=()=>{
      select.replaceChildren(...list.filter(row=>(row.title||"").toLowerCase().includes(search.value.trim().toLowerCase()))
        .map(row=>new Option((row.title||"未命名")+" · "+row.count+" 镜 · "+formatDate(row.updated),row.id)));
      d.querySelector("[role=alert]").textContent=select.length?"":"没有匹配的草稿";
    };
    search.oninput();
  }catch(e){if(active())toast(e.message,"error")}
  finally{button.disabled=false}
}

function renderJobView() {
  const job = state.job;
  if (!job) return;
  const succeeded = job.state === "succeeded";
  const pending=job.state==="queued"||job.state==="running"||job.edit?.status==="running";
  const placeholderIcon = job.state === "failed" ? icon("alert", 34) : "";
  const player = job.state==="paused"?"":succeeded && job.videoUrl
    ? `<div class="video-frame"><video controls playsinline preload="auto" ${job.posterUrl ? `poster="${attr(job.posterUrl)}"` : ""} src="${attr(job.videoUrl)}"></video></div>`
    : `<div class="video-frame waiting-film"><div class="video-placeholder">
        ${job.state === "failed" ? placeholderIcon : `<span class="spinner"></span>`}
        <strong id="live-stage">${job.state==="failed"?"制作中断":esc(stageSummary(job))}</strong>
        ${job.state==="failed"?`<p>${esc(recoveryTip(job))}</p>
          ${state.permissions.includes("create")?'<button class="btn btn-primary" id="resume-production">核对并继续制作</button>':"请联系有创作权限的成员处理"}
          <span role="status" id="resume-result"></span>`:`<p id="job-placeholder-message">${esc(job.progress?.message??"等待任务进度")}</p>`}
      </div></div>`;

  const downloads = succeeded
    ? `<section class="card"><div class="card-head"><div class="card-title">下载</div></div>
        <div class="card-body downloads">
          <a class="download-link" href="${attr(job.videoUrl)}" download><span>${icon("video", 15)} MP4 成片</span><span>${job.durationSec ? formatDuration(job.durationSec) : ""}</span></a>
          <a class="download-link" href="${attr(job.subtitlesUrl)}" download><span>${icon("book", 15)} SRT 字幕</span><span>字幕文件</span></a>
          <a class="download-link" href="${attr(job.scriptUrl)}" download><span>${icon("code", 15)} 脚本 JSON</span><span>分镜与关键词</span></a>
          <a class="download-link" href="${attr(job.resultUrl)}" download><span>${icon("layers", 15)} 结果 JSON</span><span>完整元数据</span></a>
        </div></section>`
    : "";

  view.innerHTML = `
    ${studioSteps(succeeded?5:4)}
    <div class="desk-row job-next"><a class="back-link" href="#/jobs">${icon("arrow-left", 14)} 返回任务列表</a>
      ${state.permissions.includes("create")?`<button class="btn btn-sm" type="button" id="source-draft">${job.options?.sourceDraftId?"返回原草稿":"查找相关草稿"}</button>`:""}
      ${succeeded?`<button type="button" class="btn btn-primary" id="jump-post20">二次编辑</button><button type="button" class="btn btn-sm" id="jump-quality">质检报告</button><button type="button" class="btn btn-sm" id="jump-cut">继续剪辑</button>
        <button type="button" class="btn btn-sm" id="jump-delivery">封面与多尺寸交付</button>
        ${job.videoUrl?`<a class="btn btn-primary btn-sm" download href="${attr(job.videoUrl)}">${job.edit?.status==="running"?"下载返修前版本":"下载 MP4"}</a>`:""}`:'<span class="hint">'+(job.state==="paused"?"已暂停，离开页面不会继续提交":job.state==="failed"?"可先核对原因，再决定是否续作":"可离开此页，服务运行时制作会继续")+'</span>'}
    </div>
    ${pending?`<div class="desk-row sync-row"><span id="job-sync">自动更新进度中</span><button class="btn btn-sm" type="button" id="job-refresh">立即刷新</button></div>`:""}
    ${state.permissions.includes("settings")?`<details class="job-bills"><summary>本次制作费用 · ${Number.isSafeInteger(job.options?.plannedCents)?"画面估价 ¥"+(job.options.plannedCents/100).toFixed(2):"暂无估价"}</summary>
      <p>仅核对本任务已记录 ONE 请求编号的画面，未包含配音、脚本或此前试片。</p>
      <button type="button" class="btn btn-sm" id="check-bills">逐镜查账</button><div role="status"></div></details>`:""}
    <div class="job-layout">
      <section class="card player-card">
        <div id="production35" hidden></div>
        ${player}
        ${!succeeded?'<div id="live-footage" hidden><strong>已生成的原始镜头</strong><nav class="desk-row"></nav><video controls playsinline hidden></video><small>未合成字幕和配音，最终以成片为准。</small></div>':""}
        <div id="screening" hidden></div>
        <div class="player-foot">
          <div class="meta">
            <span class="truncate" style="max-width:320px">${esc(job.topic)}</span>
            <span>${formatDate(job.createdAt)}</span>
            ${job.durationSec ? `<span>${formatDuration(job.durationSec)}</span>` : ""}
            ${job.video ? `<span>${job.video.width}×${job.video.height}</span>` : ""}
          </div>
          <a class="btn btn-ghost btn-sm" href="#/create">再做一个</a>
        </div>
      </section>

      <div class="job-side">
        <section class="card"><div class="card-body">
          <div class="status-line">
            <strong id="job-status-text">${esc(job.progress?.message ?? STATUS_TEXT[job.state] ?? "")}</strong>
            <span id="job-status-badge" class="pill ${STATUS_CLASS[job.state] ?? "pill-soft"}">${STATUS_TEXT[job.state] ?? job.state}</span>
          </div>
          <div class="mt-12">${progressBarHtml(job)}</div>
          <p class="hint mt-8" id="job-message">${esc(job.progress?.message ?? "")}</p>
          <div class="stage-list" id="job-stages">${stagesHtml(job)}</div>
          ${jobErrorHtml(job)}
          ${warningsHtml(job)}
        </div></section>
        ${downloads}
        ${succeeded ? publishCardHtml(job) : ""}
      </div>
    </div>
    ${succeeded ? '<section class="card" hidden id="revision-chat"></section><section class="card" id="delivery"></section><section class="card series-panel" id="quality"></section><section class="card" id="cut-workspace"></section>' : ""}
    ${scriptSectionHtml(job)}
    ${succeeded ? bgmCardHtml(job) : ""}
    ${succeeded ? segmentEditDialogHtml() : ""}`;

  const bills=document.getElementById("check-bills");
  if(bills)bills.onclick=async()=>{
    const out=bills.nextElementSibling;
    bills.disabled=true;out.textContent="正在读取请求记录…";
    try{
      const {clips}=await api("/api/videos/"+job.id+"/footage");
      out.textContent=clips.length?"":"没有可核对的请求记录。";
      const totals=new Map(),seen=new Set();
      for(const clip of clips){
        if(!bills.isConnected)return;
        const line=document.createElement("p");out.append(line);
        const label="镜 "+(job.options?.trial?job.options.trial.index+1:clip.index)+" · ";
        if(!clip.billingId){line.textContent=label+"未记录请求编号";continue}
        if(seen.has(clip.billingId)){line.textContent=label+"同一请求已核对";continue}
        seen.add(clip.billingId);
        line.textContent=label+"查询中…";
        try{
          const row=await api("/api/settings/charge",{method:"POST",body:{id:clip.billingId}});
          const value=row.total_cost??row.cost,currency=row.currency;
          if(value==null||!String(value).trim()||!Number.isFinite(Number(value))||!currency){line.textContent=label+"金额或币种未知";continue}
          line.textContent=label+value+" "+currency;
          totals.set(currency,(totals.get(currency)||0)+Number(value));
        }catch(e){line.textContent=label+e.message}
      }
      for(const [unit,amount] of totals)out.append("已核对小计 "+Number(amount.toFixed(8))+" "+unit+" ");
    }catch(e){out.textContent=e.message}finally{bills.disabled=false}
  };
  if(!succeeded){if(job.state!=="paused"||!state.permissions.includes("create"))liveFootage(job);productionControls(job)}
  const source=document.getElementById("source-draft");
  if(source)source.onclick=()=>openTaskDraft(job,source);
  if(succeeded){
    bindCut(job);bindQuality(job);bindDelivery(job);revisionChat(job);bindScreening(job);
    const post=document.getElementById("jump-post20");
    post.disabled=!job.segments?.length||job.edit?.status==="running";
    post.onclick=()=>{
      const selected=document.querySelector('#screening [data-seek][aria-pressed="true"]');
      openSegmentEdit(job,Number(selected?.dataset.seek||0)+1);
    };
    if(job.edit?.candidate&&job.edit.status==="succeeded"){
      const link=document.createElement("button");link.type="button";link.className="btn";
      link.textContent="查看镜 "+job.edit.segmentIndex+" 新候选";
      link.onclick=()=>openSegmentEdit(job,job.edit.segmentIndex,"版本");
      post.after(link);
    }
    document.getElementById("jump-cut").onclick=()=>document.getElementById("cut-workspace").scrollIntoView({block:"start"});
    document.getElementById("jump-delivery").onclick=()=>document.getElementById("delivery").scrollIntoView({block:"center"});
  }
  document.querySelectorAll(".cast20 img").forEach(img=>img.onerror=()=>img.hidden=true);
  document.querySelectorAll(".segment-edit-btn").forEach((button) => {
    button.addEventListener("click", () => {
      openSegmentEdit(job, Number(button.dataset.seg),button.hasAttribute("data-replay")?"画面":"剧情");
    });
  });
  document.getElementById("bgm-volume")?.addEventListener("input", (event) => {
    const label = document.getElementById("bgm-volume-value");
    if (label) label.textContent = `${event.target.value}%`;
  });
  document.getElementById("bgm-apply")?.addEventListener("click", () => {
    void applyBackgroundMusic(job);
  });
  document.getElementById("bgm-remove")?.addEventListener("click", () => {
    void removeBackgroundMusic(job);
  });
  document.getElementById("close-segment-edit-dialog")?.addEventListener("click", closeSegmentEdit);
  document.getElementById("cancel-segment-edit")?.addEventListener("click", closeSegmentEdit);
  const editForm = document.getElementById("segment-edit-form");
  editForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitSegmentEdit(job);
  });
  if (job.edit?.status === "running") startEditPolling(job.id);

  document.getElementById("connect-douyin")?.addEventListener("click", () => {
    void connectDouyin();
  });
  const publishButton = document.getElementById("publish-btn");
  if (publishButton) {
    const textArea = document.getElementById("publish-text");
    const counter = document.getElementById("publish-count");
    textArea?.addEventListener("input", () => {
      if (counter) counter.textContent = `${textArea.value.length} / 55`;
    });
    publishButton.addEventListener("click", () => {
      void publishJob(job);
    });
  }
  const miniappPublishButton = document.getElementById("miniapp-publish-btn");
  if (miniappPublishButton) {
    miniappPublishButton.addEventListener("click", () => {
      void createMiniappShare(job);
    });
  }
}

function openSegmentEdit(job,index,tab="剧情",instruction=""){
  const d=document.getElementById("segment-edit-dialog"),rows=job.segments||[],s=rows[index-1];
  if(!d||!s||d.dataset.busy)return;
  d.querySelectorAll("video,audio").forEach(el=>{if(!el.paused)el.pause()});
  if(d.open&&d.dataset.dirty&&!confirm("切换镜头将放弃本镜未提交的编辑，继续？"))return;
  const script=job.script?.segments?.[index-1]||{},form=d.querySelector("form"),q=k=>form.querySelector(k);
  delete d.dataset.dirty;
  const base="/api/videos/"+encodeURIComponent(job.id)+"/post/",url=n=>base+n+"/clip?v="+encodeURIComponent(rows[n-1]?.renderedSha256||job.edit?.startedAt||"");
  const takes=(job.takes||[]).filter(t=>t.index===index&&!t.current).reverse();
  const can=state.permissions.includes("create")&&job.edit?.status!=="running";
  const msg=d.querySelector("#segment-edit-error"),notice=t=>msg.textContent=t;
  const saved=s.generated?.settings;
  const originalPrompt=s.shotPrompt||[s.scene||script.scene,s.shot||script.shot,s.narration].filter(Boolean).join("，");
  const originalShot=s.shot||script.shot||"";
  const tabs=["剧情","画面","对白","字幕","版本","AI 导演"];
  const cast=postCastCards(job,s,script);
  const planKey="director20:"+state.user?.id+":"+job.id;
  let plan=[];
  try{plan=JSON.parse(localStorage.getItem(planKey)||"[]");if(!Array.isArray(plan))plan=[]}catch{plan=[]}
  const dialogue=s.lines?.length?s.lines:script.lines||[];
  const time=v=>Number(v||0).toFixed(2)+" 秒";
  const playback=`<video controls playsinline preload="metadata" src="${attr(url(index))}"></video>`;
  const frame=(n,t,title)=>rows[n-1]?`<button type="button" data-frame20="${n}" data-at="${t}"><video muted playsinline preload="metadata" src="${attr(url(n))}#t=${Math.max(.001,t)}"></video><small>${title}</small></button>`:"";
  d.querySelector("#segment-edit-sub").textContent=(job.script?.title||job.topic)+" · 镜 "+index+"/"+rows.length+" · "+time(s.startSec)+" 起 · 时长 "+time(s.durationSec);
  document.querySelector(".player-card video")?.pause();
  document.querySelector("#cut-workspace .fine43")?.stop43?.();
  notice("");
  form.innerHTML=`<div class="desk20">
    <aside><strong>分镜脚本</strong><div class="rail20">${rows.map((r,i)=>`<button type="button" data-shot20="${i+1}" aria-pressed="${index===i+1}"><b>镜 ${i+1} · ${time(r.startSec)}</b><span>${esc((r.narration||r.shot||"无台词").slice(0,64))}</span></button>`).join("")}</div></aside>
    <section><div class="monitor20">${playback}</div>
    <div class="frames20">${frame(index-1,(rows[index-2]?.durationSec||0)-.15,"上镜尾帧")}${frame(index,0,"首帧")}${frame(index,s.durationSec/2,"中间帧")}${frame(index,s.durationSec-.15,"尾帧")}${frame(index+1,0,"下镜首帧")}</div>
    <div class="desk-row"><label><input type="checkbox" data-loop20> 循环本镜</label><button class="btn btn-sm" type="button" data-go20="cut">时间轴与音效</button><button class="btn btn-sm" type="button" data-go20="qc">质检与复检</button></div>
    <h4>本镜人物与道具</h4>${cast}
    <details><summary>全片角色与道具</summary>${postCastCards(job,{index,cast:job.cast||[]},{})}</details>
    </section>
    <section class="edit20"><nav>${tabs.map(t=>`<button type="button" class="btn btn-sm" data-tab20="${t}">${t==="画面"?"重新生成":t}${t==="版本"?" "+takes.length:""}</button>`).join("")}</nav>
    <input type="hidden" id="segment-edit-index" value="${index}">
    <div data-pane20="剧情">
      <h4>本镜剧本</h4><p>${esc(s.scene||script.scene||"未记录场景")}</p><p>${esc(s.shot||script.shot||"未记录运镜")}</p>
      ${dialogue.length?dialogue.map((l,i)=>`<article><b>${esc(l.speaker)}</b> <small>${esc(l.voice||"")} ${l.durationSec?time(l.durationSec):""}</small>${l.durationSec?`<button type="button" class="btn btn-sm" data-say20="${i}">试听这句</button>`:""}<p>${esc(l.text)}</p></article>`).join(""):`<article><b>旁白</b><p>${esc(s.narration||"无台词")}</p></article>`}
      <h4>剧情衔接</h4>${[index-1,index+1].filter(n=>rows[n-1]).map(n=>`<p><b>${n<index?"上一镜":"下一镜"}</b> · ${esc(rows[n-1].narration||rows[n-1].shot||"无台词")}</p>`).join("")}
      <details><summary>原始故事与全片脚本</summary><p>${esc(job.story||job.script?.summary||"未保存故事大纲")}</p>${rows.map((r,i)=>`<p>镜 ${i+1} · ${esc(r.narration||r.shot||"")}</p>`).join("")}</details>
      <h4>镜头源文件</h4><div class="desk-row"><a download href="${attr(url(index))}">当前镜头</a>${s.cleanFile?`<a download href="${base}${index}/clean">无烧录字幕版</a>`:""}${s.voiceFile?`<a download href="${base}${index}/voice">原音轨</a>`:""}</div></div>
    <div data-pane20="画面">
      <h4>重新生成镜 ${index} · 保留原片</h4>
      <p>${esc(saved?.model||s.generated?.model||"当前视频模型")} · 成片 ${time(s.durationSec)} · 保留原声与字幕</p>
      <small>${saved?esc([saved.ratio||"默认比例",saved.resolution||"默认分辨率","请求 "+saved.durationSec+" 秒"].join(" · ")):"未保存完整生成参数，将沿用已有信息，缺失项使用当前设置。"}</small>
      <label>告诉 AI 这次想优化哪里<textarea class="textarea" id="segment-edit-prompt" maxlength="1000" rows="4" placeholder="例如，女主先停顿半秒再回头，镜头推近一点，保持服装和背景不变。留空可按原参数重试。">${esc(instruction)}</textarea></label>
      <details><summary>查看或调整原提示词与运镜</summary>
      <label>画面提示词<textarea class="textarea" id="segment-edit-shot-prompt" rows="6" maxlength="16000">${esc(originalPrompt)}</textarea></label>
      <label>景别与运镜<input class="input" id="segment-edit-shot" maxlength="1000" value="${attr(originalShot)}"></label>
      <button type="button" class="btn btn-sm" data-restore20>恢复本镜参数</button></details>
      <div class="desk-row"><button class="btn btn-sm" type="button" data-context20="actors">加入人物设定</button><button class="btn btn-sm" type="button" data-context20="continuity">加入前后镜约束</button></div>
      <small>重绘自动沿用本镜绑定的角色图，缺图时停止提交。Mini 本地多人模式使用拼合首帧，请核对片头和人物相似度。重绘保留原音轨。生成候选后可对比，再选择是否合成。</small>
      <button class="btn btn-primary" id="save-segment-edit" type="submit" ${can?"":"disabled"}>重新生成本镜 · 预览候选</button></div>
    <div data-pane20="对白">
      ${s.voiceFile?`<audio controls preload="none" src="${base}${index}/voice"></audio>`:""}
      <p>调整台词、音色与语速。缺少原音色时按出场顺序预填，请核对。生成整镜新配音并重排字幕，会替换本镜所有原声，包括同期环境音。保持原时长，不自动重做口型。</p>
      <datalist id="post-voices">${AIRONGCE_TTS_VOICES.map(([v,l])=>`<option value="${attr(v)}">${esc(l)}</option>`).join("")}</datalist>
      ${s.cleanFile?postLines20({...s,lines:dialogue}):"此镜没有干净画面，无法无损替换台词。可在时间轴静音并添加录音。"}
      ${s.cleanFile?`<label><input type="checkbox" data-burn20 checked> 烧录新台词字幕</label><button class="btn btn-primary" type="button" data-post20="dub" ${can?"":"disabled"}>生成配音候选 · ONE</button>`:""}</div>
    <div data-pane20="字幕">
      <p>修改本镜字幕与时间，不改变原声和对白脚本。时间从本镜 0 秒起算。</p>
      ${s.cleanFile?`<small>入点秒 / 出点秒 / 字幕</small><div data-cues20>${postCues20(s)}</div>
      <button class="btn btn-sm" type="button" data-add20>添加字幕</button>
      <label><input type="checkbox" data-sub20 ${s.burned?"checked":""}> 烧录到画面（取消则仅保留外挂字幕）</label>
      <button type="button" class="btn btn-primary" data-post20="captions" ${can?"":"disabled"}>本地生成字幕候选</button>`:"旧分镜未保留干净画面，可在时间轴新增字幕，已烧录文字无法直接移除。"}</div>
    <div data-pane20="版本">
      <p>${takes.length?"左侧为当前镜。选中候选对比，确认后才替换成片。原镜头会保留，可再次采用。":"还没有其他版本。先在画面、对白或字幕页生成候选。"}</p>
      ${takes.length?`<select class="select" data-take20>${takes.map((t,i)=>`<option value="${i}">${esc(t.label)} · ${formatDate(t.at)}</option>`).join("")}</select><p data-note20></p>
      <video controls playsinline preload="metadata" data-compare20></video>
      <div class="desk-row"><button type="button" class="btn" data-sync20>同步对比</button><button type="button" class="btn" data-stop20>暂停</button><label><input type="checkbox" checked data-hear20> 听候选声音</label></div>
      <button class="btn" type="button" data-audit34>检查候选与前后镜</button><button class="btn btn-primary" type="button" data-post20="apply" ${can?"":"disabled"}>采用此版并重新合成</button>`:""}</div>
    <div data-pane20="AI 导演"><textarea class="textarea" data-goal20 rows="4" maxlength="800" placeholder="例如，压缩前两镜旁白，统一人物的服装"></textarea>
      <button type="button" class="btn btn-primary" data-post20="plan" ${can?"":"disabled"}>规划多镜修改 · ONE</button><p>只生成修改清单，不批量重绘。点击每项进入对应工具，逐镜确认。清单保存在本浏览器。</p>
      <div data-plan20></div></div>
    </section></div>`;
  const main=q(".monitor20 video"),other=q("[data-compare20]");
  const stop=()=>{main.ontimeupdate=null;for(const el of form.querySelectorAll("video,audio"))if(!el.paused)el.pause()};
  d.onclose=()=>{if(!d.open){stop();delete d.dataset.dirty}};
  form.querySelectorAll("[data-frame20] video").forEach(video=>{
    video.onloadedmetadata=()=>{video.currentTime=Math.max(0,Math.min(video.duration-.04,Number(video.parentElement.dataset.at)))};
  });
  main.onerror=()=>notice("镜头源文件不可用，请检查任务目录，或回到成片播放器查看。");
  form.querySelectorAll("[data-look20] img").forEach(img=>img.onerror=()=>{img.parentElement.nextElementSibling.querySelector("small").textContent="参考图不可用，仅展示设定";img.parentElement.hidden=true});
  const show=name=>{
    stop();main.muted=false;main.loop=q("[data-loop20]").checked;
    form.querySelectorAll("[data-tab20]").forEach(b=>b.setAttribute("aria-pressed",String(name===b.dataset.tab20)));
    form.querySelectorAll("[data-pane20]").forEach(el=>el.hidden=el.dataset.pane20!==name);
    q(".edit20").scrollTop=0;
  };
  const drawPlan=()=>{
    q("[data-plan20]").innerHTML=plan.map((item,i)=>`<article><b>镜 ${Number(item.index)} · ${esc(item.type)}</b><p>${esc(item.instruction)}</p>
      <button class="btn btn-sm" type="button" data-action20="${i}">前往修改</button>
      <button class="btn btn-sm" type="button" data-done20="${i}">${item.done?"已处理 · 撤销":"标为已处理"}</button></article>`).join("");
  };
  const savePlan=()=>{drawPlan();try{localStorage.setItem(planKey,JSON.stringify(plan))}catch{notice("清单仅本次可用")}};
  drawPlan();show(tab);
  if(other){
    const choose=()=>{stop();const take=takes[Number(q("[data-take20]").value)];other.src=base+index+"/take/"+take.id;q("[data-note20]").textContent=take.note};
    q("[data-take20]").onchange=choose;choose();
    q("[data-audit34]").onclick=()=>{stop();const t=takes[Number(q("[data-take20]").value)];void visualReview(job,"take:"+t.id,"镜 "+index+" 候选与前后镜")};
    q("[data-hear20]").onchange=e=>{main.muted=e.target.checked;other.muted=!main.muted};
  }
  form.oninput=e=>{if(e.target.matches("textarea,input:not([type=checkbox]):not([type=hidden])"))d.dataset.dirty="1"};
  form.onchange=e=>{if(e.target.matches("[data-burn20],[data-sub20]"))d.dataset.dirty="1"};
  q("[data-loop20]").onchange=e=>main.loop=e.target.checked;
  form.onclick=async e=>{
    const b=e.target.closest("button");if(!b||b.disabled)return;
    const v=b.dataset;
    if(v.tab20)return show(v.tab20);
    if("restore20" in v){
      q("#segment-edit-shot-prompt").value=originalPrompt;
      q("#segment-edit-shot").value=originalShot;
      return;
    }
    if(v.say20!==undefined){
      stop();main.muted=false;main.loop=false;
      const number=Number(v.say20),begin=dialogue.slice(0,number).reduce((a,l)=>a+Number(l.durationSec||0),0);
      main.currentTime=begin;
      main.ontimeupdate=()=>{if(main.currentTime>=begin+dialogue[number].durationSec){main.pause();main.ontimeupdate=null}};
      try{await main.play()}catch{notice("请点击播放器试听")}
      return;
    }
    if(v.shot20)return openSegmentEdit(job,Number(v.shot20),q('[data-pane20="画面"]').hidden?"剧情":"画面");
    if(v.frame20){
      if(Number(v.frame20)!==index)return openSegmentEdit(job,Number(v.frame20));
      main.pause();main.currentTime=Number(v.at);return;
    }
    if("look20" in v){
      const pop=assetDialog("角色参考图",`<img class="sheet-preview" src="${attr(b.querySelector("img").src)}" alt="参考图">`,"返回",()=>{});
      pop.querySelector("img").style.maxHeight="70vh";return;
    }
    if(v.go20)return leave(v.go20,index);
    if("remove20" in v){b.parentElement.remove();d.dataset.dirty="1";return}
    if("add20" in v){
      q("[data-cues20]").insertAdjacentHTML("beforeend",postCues20({durationSec:s.durationSec,cues:[{startSec:+main.currentTime.toFixed(3),endSec:s.durationSec,text:""}]}));
      d.dataset.dirty="1";return;
    }
    if(v.context20){
      const text=v.context20==="actors"?postActors(job,s,script).map(c=>[c.name,c.description].filter(Boolean).join("：")).join("；"):
        [rows[index-2],rows[index]].map((r,i)=>r?(i?"衔接下一镜：":"延续上一镜：")+[r.scene,r.shot,r.narration].filter(Boolean).join("，"):"").filter(Boolean).join("\n");
      const input=q("#segment-edit-prompt");
      if(!text)return notice("没有可添加的设定");
      if(input.value.length+text.length+1>1000)return notice("合计超过 1000 字，请精简要求");
      input.value=[input.value,text].filter(Boolean).join("\n");d.dataset.dirty="1";return;
    }
    if("sync20" in v){
      main.loop=false;main.currentTime=other.currentTime=0;
      q("[data-hear20]").onchange({target:q("[data-hear20]")});
      try{await Promise.all([main.play(),other.play()])}catch{stop();notice("请等待视频加载后再同步播放")}return;
    }
    if("stop20" in v){stop();main.muted=false;return}
    if(v.done20){plan[v.done20].done=!plan[v.done20].done;savePlan();return}
    if(v.action20){
      const item=plan[v.action20];
      if(item.type==="剪辑")return leave("cut",item.index);
      openSegmentEdit(job,item.index,item.type==="配音"?"对白":item.type,item.type==="画面"?item.instruction:"");
      notice(item.instruction);return;
    }
    const action=v.post20;if(!action)return;
    const body={action,expectedEdit:job.edit?.startedAt||""};
    if(action==="apply"){
      body.id=takes[Number(q("[data-take20]").value)].id;
      if(!confirm("将替换镜 "+index+" 并重新合成主片。当前版本将归档，其他镜头不变。继续？"))return;
    }else if(action==="captions"){
      body.burn=q("[data-sub20]").checked;
      body.cues=[...form.querySelectorAll(".cue20")].map(row=>{
        const [a,b,t]=row.querySelectorAll("input");return {startSec:Number(a.value),endSec:Number(b.value),text:t.value};
      });
      if(!body.cues.length&&!confirm("生成无字幕候选？"))return;
    }else if(action==="dub"){
      body.burn=q("[data-burn20]").checked;
      body.lines=[...form.querySelectorAll(".dub20")].map(row=>{
        const [voice,rate,note]=row.querySelectorAll("input");
        return {text:row.querySelector("textarea").value,voice:voice.value,rate:Number(rate.value),instructions:note.value};
      });
      if(!confirm("使用个人 ONE 重新合成 "+body.lines.length+" 句配音，按句请求，可能计费。过长台词可能需精简后重试。仅生成候选，继续？"))return;
    }else{
      body.request=q("[data-goal20]").value.trim();
      if(!body.request)return notice("请填写修改目标");
      if(!confirm("把修改要求、全片分镜文字和人物名称发送给个人 ONE，生成新方案将替换本地清单。可能计费，继续？"))return;
    }
    stop();d.dataset.busy="1";form.inert=true;notice("正在处理，请勿重复提交…");
    try{
      const updated=await api(base+(action==="plan"?0:index),{method:"POST",body});
      if(!d.isConnected)return;
      if(action==="plan"){plan=updated.items;savePlan();notice("已生成 "+plan.length+" 条修改建议");return}
      state.job=updated;delete d.dataset.dirty;closeSegmentEdit();renderJobView();
      openSegmentEdit(updated,index,action==="apply"?"剧情":"版本");
      toast(action==="apply"?"已更新主片，请复检本镜":"候选已保存，主片未改变","success");
    }catch(err){notice(err.message)}
    finally{delete d.dataset.busy;form.inert=false}
  };
  function leave(where,n){
    if(d.dataset.dirty&&!confirm("放弃未提交内容并前往其他工具？"))return;
    delete d.dataset.dirty;closeSegmentEdit();
    if(where==="qc"){
      const input=document.querySelector('#quality input[type="number"]');
      if(input){input.value=String(n);input.dispatchEvent(new Event("input"))}
      document.getElementById("jump-quality")?.click();
    }else{
      document.getElementById("cut-workspace")?.seekShot20?.(n);
      document.getElementById("jump-cut")?.click();
    }
  }
  d.oncancel=e=>{if(d.dataset.busy||d.dataset.dirty&&!confirm("放弃未提交的编辑？"))e.preventDefault()};
  if(!d.open)d.showModal();
  q('[data-shot20][aria-pressed=true]')?.scrollIntoView({block:"nearest"});
}

function closeSegmentEdit() {
  const dialog=document.getElementById("segment-edit-dialog");
  if(dialog?.dataset.busy||dialog?.dataset.dirty&&!confirm("放弃未提交的编辑？"))return;
  dialog?.close();
}

async function submitSegmentEdit(job) {
  const dialog=document.getElementById("segment-edit-dialog");
  if(!dialog?.open||dialog.dataset.busy||dialog.querySelector('[data-pane20="画面"]').hidden)return;
  const index = Number(document.getElementById("segment-edit-index")?.value);
  const extra = document.getElementById("segment-edit-prompt")?.value.trim() ?? "";
  const shotPrompt = document.getElementById("segment-edit-shot-prompt")?.value.trim() ?? "";
  const shot = document.getElementById("segment-edit-shot")?.value.trim() ?? "";
  const error = document.getElementById("segment-edit-error");
  if (error) error.hidden = true;
  if (!extra && !shotPrompt && !shot) {
    if (error) {
      error.textContent = "请填写画面提示词、景别/运镜或补充修改要求";
      error.hidden = false;
    }
    return;
  }
  const prompt = extra || "按原参数重新生成";
  if(!confirm("使用个人 ONE 生成镜 "+index+" 的画面候选，可能计费。主片保留，选定版本后再合成。继续？"))return;
  dialog.dataset.busy="1";dialog.querySelector("form").inert=true;
  const button = document.getElementById("save-segment-edit");
  if (button) {
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> 提交中…`;
  }
  try {
    const updated = await api(`/api/videos/${job.id}/edit`, {
      method: "POST",
      body: {
        candidate:true,replayShot:true,expectedEdit:job.edit?.startedAt||"",segmentIndex: index,
        prompt,
        ...(shotPrompt ? { shotPrompt } : {}),
        ...(shot ? { shot } : {}),
      },
    });
    if(!dialog.isConnected)return;
    state.job = updated;
    delete dialog.dataset.busy;delete dialog.dataset.dirty;
    closeSegmentEdit();
    renderJobView();
    toast("已提交画面候选，完成后可在版本中对比", "success");
  } catch (err) {
    if (error) {
      error.textContent = err.message;
      error.hidden = false;
    }
    delete dialog.dataset.busy;dialog.querySelector("form").inert=false;
    if (button) {
      button.disabled = false;
      button.innerHTML = `${icon("wand", 15)} 重新生成本镜 · 预览候选`;
    }
  }
}

function startEditPolling(id){
  if(state.route.name==="job"&&state.route.id===id)watchJob(id,true);
}

function watchJob(id,editing=false){
  clearPoll();
  const route=state.route,owner=state.user;
  const active=()=>state.jobWatch===watch&&state.route===route&&route.id===id&&owner===state.user;
  const notice=document.getElementById("job-sync"),retry=document.getElementById("job-refresh");
  let busy=false,failures=0;
  function schedule(delay){
    clearTimeout(state.pollTimer);
    state.pollTimer=setTimeout(refresh,delay);
  }
  function wake(){if(!document.hidden&&active()&&!busy)void refresh()}
  const watch=state.jobWatch={stop(){
    document.removeEventListener("visibilitychange",wake);
    window.removeEventListener("online",wake);
    if(retry)retry.onclick=null;
  }};
  async function refresh(){
    if(!active()||busy)return;
    busy=true;clearTimeout(state.pollTimer);
    if(retry)retry.disabled=true;
    try{
      const next=await api("/api/videos/"+encodeURIComponent(id),{signal:AbortSignal.timeout(18000)});
      if(!active())return;
      if(next.id!==id||!["queued","running","paused","succeeded","failed"].includes(next.state))throw Error("任务返回异常");
      state.job=next;failures=0;
      if(notice)notice.textContent="更新于 "+new Date().toLocaleTimeString();
      if(editing?next.edit?.status!=="running":["succeeded","failed","paused"].includes(next.state)){
        clearPoll();renderJobView();void refreshJobBadge();
        if(editing)toast(next.edit?.status==="succeeded"?next.edit.candidate?"候选已完成，主片未改变":"已更新成片":"返修已停止，请核对任务状态",next.edit?.status==="succeeded"?"success":"error");
        else if(next.state==="paused")toast("已暂停，可调整分镜后继续","success");
        else toast(next.state==="succeeded"?"制作完成，可以看片了":"制作未完成，请查看处理建议",next.state==="succeeded"?"success":"error");
        return;
      }
      if(!editing){
        updateJobProgress(next);liveFootage(next);productionControls(next);
        if(next.quality?.run&&notice)notice.textContent=qcState(next)[1];
      }
      schedule(document.hidden?15000:editing?2500:1800);
    }catch(error){
      if(!active())return;
      if([401,403,404].includes(error.status)){
        clearPoll();
        if(notice)notice.textContent=error.message;
        if(retry)retry.hidden=true;
        return;
      }
      const delay=Math.min(30,2**Math.min(5,++failures));
      if(notice)notice.textContent="连接中断，显示上次进度。"+delay+" 秒后重查，请勿重复提交。";
      schedule(delay*1000);
    }finally{busy=false;if(retry)retry.disabled=false}
  }
  if(retry)retry.onclick=refresh;
  document.addEventListener("visibilitychange",wake);
  window.addEventListener("online",wake);
  schedule(editing?2500:1800);
}

function recoveryTip(job){
  const message=String(job.error||"");
  if(/余额|额度|quota|insufficient/i.test(message))return "先核对账户额度和 ONE 余额，再决定是否续作。";
  if(/密钥|鉴权|401|403|api.key/i.test(message))return "请检查个人 ONE 密钥及模型权限，续作时需要原模型配置。";
  if(/试片|参考图|首帧|素材|分镜图/.test(message))return "请先核对素材和试片。需要换图或改分镜时，请打开原草稿修改。";
  if(/超时|中断|网络|连接|timeout|network/i.test(message))return "先检查网络和原任务状态。续作会核对已记录的镜头，避免重复提交。";
  return "先查看下方失败原因。保留了分镜记录的任务可尝试续作，未完成部分可能计费。";
}

function bindScreening(job){
  const container=document.getElementById("screening"),video=view.querySelector(".player-card video");
  if(!container||!video)return;
  const rows=job.segments||[];
  if(!rows.length||!rows.every(s=>Number.isFinite(s.startSec)&&s.startSec>=0&&s.durationSec>0))return;
  container.hidden=false;
  container.innerHTML=`<div class="desk-row"><strong>按镜看片</strong><label><input type="checkbox" data-loop-shot> 循环本镜</label>
    <button type="button" class="btn btn-sm" data-change-shot>修改本镜</button></div>
    <button type="button" class="btn btn-sm" data-edit20>编辑当前分镜</button>
    <nav aria-label="定位到分镜">${rows.map((s,i)=>`<button type="button" data-seek="${i}" aria-pressed="${i===0}">镜 ${i+1}<small>${Number(s.startSec).toFixed(1)} 秒</small></button>`).join("")}</nav><p></p>`;
  const loop=container.querySelector("input"),change=container.querySelector("[data-change-shot]"),buttons=container.querySelectorAll("[data-seek]");
  const edit=document.querySelector("#revision-chat form select");
  change.hidden=!edit||job.edit?.status==="running";
  let current=0;
  container.querySelector("[data-edit20]").onclick=()=>openSegmentEdit(job,current+1);
  function highlight(i){
    buttons[current].setAttribute("aria-pressed","false");current=i;
    buttons[i].setAttribute("aria-pressed","true");
    container.querySelector("p").textContent="镜 "+(i+1)+" · "+(rows[i].narration||rows[i].shot||"无台词");
    const nav=buttons[i].parentElement;
    if(buttons[i].offsetLeft<nav.scrollLeft||buttons[i].offsetLeft+buttons[i].offsetWidth>nav.scrollLeft+nav.clientWidth)
      nav.scrollLeft=buttons[i].offsetLeft;
  }
  highlight(0);
  buttons.forEach((b,i)=>b.onclick=()=>{
    highlight(i);video.currentTime=rows[i].startSec;
    video.play().catch(()=>toast("请点击播放器继续播放"));
  });
  video.ontimeupdate=()=>{
    if(video.seeking)return;
    const row=rows[current],time=video.currentTime;
    if(loop.checked){
      if(!video.paused&&(time>=row.startSec+row.durationSec||time<row.startSec-.05))video.currentTime=row.startSec;
      return;
    }
    const i=rows.findLastIndex(s=>time>=s.startSec);
    if(i>=0&&i!==current)highlight(i);
  };
  loop.onchange=()=>{if(loop.checked)buttons[current].click();else video.ontimeupdate()};
  video.onended=()=>{if(loop.checked)buttons[current].click()};
  change.onclick=()=>{
    if(edit.disabled)return toast("请等待当前修改请求完成");
    const plan=document.querySelector(".revision-plan");
    if(plan?.querySelector("textarea")&&Number(plan.dataset.index)!==current+1){
      if(!confirm("切换返修镜头将清除之前未提交的修改方案，继续？"))return;
      plan.replaceChildren();
    }
    video.pause();edit.value=String(current+1);edit.dispatchEvent(new Event("change"));
    edit.closest("form").querySelector("input").focus();
    edit.closest("form").scrollIntoView({block:"center"});
  };
}

document.addEventListener("click",async event=>{
  const button=event.target.closest?.("#resume-production");
  if(!button||button.disabled||!state.job)return;
  const id=state.job.id;
  if(!confirm("继续使用原脚本，复用已保存的视频，已提交的镜头只查询原任务。未生成的画面、配音和口型同步可能产生费用。确认继续？"))return;
  button.disabled=true;
  try{
    await api(`/api/videos/${id}/resume`,{method:"POST",body:{}});
    if(button.isConnected&&state.route.id===id)await renderJob(id);
  }catch(e){
    if(!button.isConnected)return;
    const result=document.getElementById("resume-result");
    result.textContent=e.status?e.message:"未能确认续作结果，请先刷新任务状态。";
    if(!e.status||["NO_CHECKPOINT","NO_SCRIPT","JOB_BUSY","JOB_NOT_FAILED"].includes(e.code)){
      button.textContent="重新读取任务";button.removeAttribute("id");
      button.onclick=()=>void renderJob(id).catch(err=>toast(err.message,"error"));
    }
    button.disabled=false;
  }
});
async function renderJob(id) {
  const route=state.route;
  setPage("任务", "任务详情");
  view.innerHTML = loadingView("正在读取任务…");
  let job,publishData,douyin;
  try{
    const read=path=>api(path,{signal:AbortSignal.timeout(18000)});
    [job,publishData,douyin]=await Promise.all([
      read("/api/videos/"+id),
      state.permissions.includes("publish")?read("/api/videos/"+id+"/publish").catch(()=>({})): {},
      state.permissions.includes("publish")?read("/api/douyin/status").catch(()=>null):null,
    ]);
    if(job?.id!==id)throw Error("未获取到对应任务");
  }catch(error){
    if(state.route!==route)return;
    view.innerHTML=`<section class="card"><div class="card-body"><h2>暂时无法读取任务</h2>
      <p role="alert">${esc(error.message)}</p><p>重新读取只查询状态，不会提交制作请求。</p>
      <div class="desk-row"><button type="button" class="btn btn-primary" id="read-again">重新读取</button><a href="#/jobs">返回任务列表</a></div></div></section>`;
    document.getElementById("read-again").onclick=()=>renderJob(id);
    return;
  }
  if(state.route!==route||route.name!=="job"||route.id!==id)return;
  state.job = job;
  state.publishes = publishData.publishes ?? [];
  state.douyin = douyin;
  renderJobView();
  if (job.state === "queued" || job.state === "running") {
    watchJob(id);
  }
}

function updateJobProgress(job) {
  const stage=document.getElementById("live-stage");if(stage)stage.textContent=stageSummary(job);
  const statusText = document.getElementById("job-status-text");
  if (statusText) statusText.textContent = job.progress?.message ?? STATUS_TEXT[job.state] ?? "";
  const badge = document.getElementById("job-status-badge");
  if (badge) {
    badge.className = `pill ${STATUS_CLASS[job.state] ?? "pill-soft"}`;
    badge.textContent = STATUS_TEXT[job.state] ?? job.state;
  }
  const bar = document.getElementById("job-progress-bar");
  if (bar) {
    bar.style.width = `${Number(job.progress?.percent) || 0}%`;
    bar.className = `progress-bar ${job.state === "failed" ? "failed" : ""}`;
  }
  const message = document.getElementById("job-message");
  if (message) message.textContent = job.progress?.message ?? "";
  const placeholder = document.getElementById("job-placeholder-message");
  if (placeholder) placeholder.textContent = job.progress?.message ?? "";
  const stages = document.getElementById("job-stages");
  if (stages) stages.innerHTML = stagesHtml(job);
}

async function publishJob(job) {
  const text = document.getElementById("publish-text")?.value.trim() ?? "";
  const coverValue = document.getElementById("publish-cover")?.value;
  if (!text) {
    toast("请填写发布文案", "error");
    return;
  }
  const body = { text };
  if (coverValue !== "" && coverValue !== undefined) {
    const seconds = Number(coverValue);
    if (!Number.isFinite(seconds) || seconds < 0) {
      toast("封面时间必须是数字", "error");
      return;
    }
    body.coverTsp = Math.round(seconds * 1000);
  }
  const button = document.getElementById("publish-btn");
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span> 发布中…`;
  try {
    const data = await api(`/api/videos/${job.id}/publish`, { method: "POST", body });
    state.publishes = [data.publish, ...state.publishes];
    toast("已发布到抖音", "success");
    renderJobView();
  } catch (error) {
    toast(error.message, "error");
    button.disabled = false;
    button.innerHTML = `${icon("send", 15)} 发布到抖音`;
  }
}

async function createMiniappShare(job) {
  const button = document.getElementById("miniapp-publish-btn");
  const result = document.getElementById("miniapp-publish-result");
  if (!button || !result) return;
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span> 生成中…`;
  result.innerHTML = "";
  try {
    const data = await api(`/api/videos/${job.id}/douyin/miniapp`, { method: "POST" });
    result.innerHTML = `<div class="miniapp-share-result">
      <img class="miniapp-share-qr" src="${attr(data.qrDataUrl)}" alt="成片下载二维码" />
      <div class="miniapp-share-body">
        <div class="miniapp-share-title">用手机扫码下载成片</div>
        <div class="miniapp-share-actions">
          <a class="btn btn-primary btn-sm" href="${attr(data.videoUrl)}" target="_blank" rel="noreferrer">${icon("external", 15)} 打开下载链接</a>
          <button class="btn btn-ghost btn-sm" type="button" id="miniapp-copy-video">${icon("copy", 15)} 复制链接</button>
        </div>
        <div class="hint">链接 24 小时内有效。下载到相册后，打开小程序「发布到抖音」，选择这条成片并确认发布。</div>
      </div>
    </div>`;
    document.getElementById("miniapp-copy-video")?.addEventListener("click", () => {
      void copyText(data.videoUrl);
    });
    toast("已生成手机下载二维码", "success");
  } catch (error) {
    result.innerHTML = `<div class="settings-note">${icon("alert", 16)}<span>${esc(error.message)}</span></div>`;
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.innerHTML = `${icon("qrcode", 15)} 生成手机下载二维码`;
  }
}

/* ---------------- materials ---------------- */

function materialCard(material) {
  const preview =
    material.type === "video"
      ? `<video muted loop playsinline preload="metadata" data-hover-video src="${attr(material.url)}"></video>`
      : `<img loading="lazy" src="${attr(material.url)}" alt="${attr(material.title)}" />`;
  const meta = [
    material.width && material.height ? `${material.width}×${material.height}` : "",
    material.type === "video" && material.durationSec ? formatDuration(material.durationSec) : "",
    formatBytes(material.sizeBytes),
  ]
    .filter(Boolean)
    .join(" · ");
  return `<article class="card material-card">
    <div class="material-thumb">
      ${preview}
      <span class="material-type">${material.type === "video" ? "视频" : "图片"}</span>
    </div>
    <div class="material-body">
      <div class="material-title" title="${attr(material.title)}">${esc(material.title)}</div>
      <div class="material-meta">${esc(meta)}</div>
      <div class="material-tags">
        ${(material.tags ?? []).slice(0, 5).map((tag) => `<span class="tag">${esc(tag)}</span>`).join("")}
      </div>
    </div>
    <div class="material-foot">
      <span class="material-meta">${formatDate(material.addedAt)}</span>
      <button class="icon-btn" type="button" data-delete-material="${attr(material.id)}" title="删除素材">${icon("trash", 15)}</button>
    </div>
  </article>`;
}

function renderUploadCard() {
  return `<section class="card">
    <div class="card-head">
      <div><div class="card-title">上传素材</div><div class="card-sub">上传后会自动探测尺寸、时长并加入关键词匹配</div></div>
    </div>
    <div class="card-body">
      <div class="dropzone" id="dropzone">
        ${icon("upload", 28)}
        <strong id="drop-title">点击或拖拽文件到这里</strong>
        <small id="drop-hint">支持 mp4 / mov / webm / mkv 与 jpg / png / webp</small>
        <input type="file" id="file-input" accept="video/*,image/*,.mkv,.mov,.webm,.m4v,.jpg,.jpeg,.png,.webp" />
      </div>
      <div class="field-grid-2 mt-16">
        <div class="field">
          <label for="material-title">标题 <span class="optional">可选</span></label>
          <input class="input" id="material-title" maxlength="80" placeholder="例如：城市夜景空镜" />
        </div>
        <div class="field">
          <label for="material-tags">标签 <span class="optional">可选</span></label>
          <input class="input" id="material-tags" placeholder="城市,夜景（逗号分隔）" />
        </div>
      </div>
      <div class="actions">
        <button class="btn btn-primary" id="upload-btn" type="button" disabled>${icon("upload", 16)} 上传素材</button>
      </div>
    </div>
  </section>`;
}

function adVariants(item){
  const {name,brand,audience,benefit,cta,images,voice,logo}=item;
  return [
    ["场景演示","给"+audience+"的"+name,"生活场景中展示商品","近景演示使用方式"],
    ["细节特写",name+"，细节值得一看","微距拍摄商品细节","缓慢拉远，展示整体外观"],
    ["品牌故事",brand+"，为"+audience+"而来","柔和光线下呈现品牌产品","环绕商品展示使用场景"]
  ].map(([label,opening,first,middle])=>({
    title:name.slice(0,70)+" · "+label,summary:"",
    segments:[opening,benefit,cta].map((narration,i)=>({
      id:i+1,narration,keywords:[],durationHintSec:5,
      boardId:i===2&&logo?logo:images[i%images.length],
      scene:(brand+" · "+name+"。"+voice).slice(0,300),
      shot:[first,middle,logo?"品牌标志静态定格":"商品正面定格"][i]+"，保留参考图原色、外观和文字，不添加宣传数据"
    }))
  }));
}
async function renderCommerce(){
  const route=state.route;
  setPage("创作","广告生产中心");
  view.innerHTML=loadingView("读取商品与品牌资料…");
  const [catalog,{materials},settings]=await Promise.all([api("/api/commerce"),api("/api/materials"),ensureSettings()]);
  if(route!==state.route)return;
  const images=materials.filter(m=>m.type==="image"),lookup=id=>images.find(m=>m.id===id);
  const canMake=state.permissions.includes("create"),canSubmit=canMake&&state.permissions.includes("jobs");
  view.innerHTML=`<div class="studio-hub">
    <section class="hub-intro"><h2>广告生产中心</h2>
      <p>1　登记商品和品牌　 →　 2　审核三版脚本　 →　 3　勾选并制作</p>
      <div class="desk-row"><button class="btn btn-primary" id="add-product">＋ 新建商品</button>
      <a class="btn" href="#/materials">上传实拍图与品牌标志</a></div></section>
    <section><h3>商品与品牌 · ${catalog.items.length}</h3>
      <div class="hub-grid">${catalog.items.map((p,i)=>`<article class="card">
        ${lookup(p.images[0])?`<img class="sku-cover" src="${attr(lookup(p.images[0]).url)}" alt="">`:"图片已失效"}
        <div><small>${esc(p.brand)}</small><strong>${esc(p.name)}</strong>
        <button class="btn btn-sm" data-edit-product="${i}">编辑商品</button>
        <button class="btn btn-sm" data-copy-product="${i}">沿用品牌新建</button>
        ${canMake?`<button class="btn btn-primary btn-sm" data-make-product="${i}">策划三版广告</button>`:""}</div></article>`).join("")}</div>
        ${catalog.items.length?"":'<p>在素材库上传至少一张商品图，即可建立第一份商品档案。</p>'}</section>
    <section id="ad-batch"></section></div>`;
  const hub=view.querySelector(".studio-hub"),panel=hub.querySelector("#ad-batch");
  let submitting=false;
  function edit(p={}){
    if(!images.length)return toast("请先在素材库上传商品图片");
    const id=p.id||crypto.randomUUID();
    assetDialog(p.id?"编辑商品":"新建商品",`
      ${[["brand","品牌名称",80],["voice","品牌风格与画面要求（选填）",160],["name","商品名称",80],["audience","面向人群",80],["benefit","核心卖点，请填写已核实的信息",180],["cta","结尾引导语",80]].map(([key,title,len])=>`<label>${title}<input class="input" name="${key}" ${key==="voice"?"":"required"} maxlength="${len}" value="${attr(p[key]||"")}"></label>`).join("")}
      <label>品牌标志（选填，用作尾镜参考图）<select name="logo" class="select"><option value="">不使用</option>${images.map(m=>`<option value="${attr(m.id)}" ${p.logo===m.id?"selected":""}>${esc(m.title||m.filename||m.id)}</option>`).join("")}</select></label>
      <strong>商品图 · 请选择 1 至 6 张</strong>${assetChoices(images,"images",p.images||[])}`,"保存商品",async f=>{
      if(!hub.isConnected||submitting)throw Error("请返回商品库后重试");
      const item={...Object.fromEntries(f),id,images:f.getAll("images"),logo:f.get("logo")||undefined};
      await api("/api/commerce",{method:"PUT",body:{revision:catalog.revision,item}});
      if(hub.isConnected)await renderCommerce();
    });
  }
  hub.onclick=e=>{
    const b=e.target.closest("button");if(!b||submitting)return;
    const {editProduct,copyProduct,makeProduct}=b.dataset;
    if((b.id==="add-product"||editProduct!=null||copyProduct!=null||makeProduct!=null)&&panel.children.length&&!confirm("当前脚本尚未保存的修改会丢失，继续？"))return;
    if(b.id==="add-product")edit();
    if(editProduct!=null)edit(catalog.items[editProduct]);
    if(copyProduct!=null){const {brand,voice,logo}=catalog.items[copyProduct];edit({brand,voice,logo})}
    if(makeProduct!=null&&canMake)plan(catalog.items[makeProduct]);
  };
  function plan(item){
    if([...item.images,item.logo].some(id=>id&&!lookup(id)))return toast("商品图片已失效，请编辑后再制作","error");
    const variants=adVariants(item);
    panel.innerHTML=`<h3>${esc(item.name)} · 15 秒广告</h3>
      <p class="hint">本地模板生成，每版三镜。确认商品信息和旁白后再提交。品牌标志是尾镜参考图，生成后请核对文字及商品外观。</p>
      <button class="btn" type="button" data-lab>广告创意实验室 · 对比开场或卖点</button>
      <div class="ad-grid">${variants.map((v,n)=>`<article class="card"><label><input type="checkbox" checked> <span data-ad-title>${esc(v.title)}</span></label>
        ${v.segments.map(s=>`<label><img alt="参考图" src="${attr(lookup(s.boardId).url)}"><span data-ad-shot>镜 ${s.id} · ${esc(s.shot.split("，")[0])}</span>
        <textarea class="textarea" maxlength="200" rows="2">${esc(s.narration)}</textarea></label>`).join("")}
        <output></output></article>`).join("")}</div>
      <div class="desk-row"><select class="select" aria-label="广告画幅"><option>9:16</option><option>16:9</option></select>
      <button class="btn" data-save>保存选中脚本到草稿</button>
      ${canSubmit?'<button class="btn btn-primary" data-submit>批量制作</button>':""}</div>
      <p class="hint">直接制作使用个人 ONE 视频模型 ${esc(settings.videoGen.model||"未设置")}，开启自动本地质检，默认关闭烧录字幕，便于后续翻译。请保持本页打开直到提交完成。</p>
      <div role="status"></div>`;
    panel.scrollIntoView({block:"start"});
    const requests=new Map(),savedKeys=new Set(),status=panel.querySelector("[role=status]");
    const cards=[...panel.querySelectorAll("article")];
    panel.onclick=async e=>{
      if(e.target.hasAttribute("data-lab")&&!submitting){
        if(cards.some(c=>c.dataset.done))return toast("已有版本提交，请重新打开商品策划");
        const d=assetDialog("广告创意实验室",`
          <p>以第一版为基础，统一画面和其余旁白，仅替换一处文案。应用会覆盖三版当前脚本，生成视频时仍有画面差异。</p>
          <label>对比项<select name="variable" class="select"><option value="0">开场白</option><option value="1">核心卖点</option></select></label>
          ${["A","B","C"].map((v,i)=>`<label>版本 ${v}<input class="input" name="v${i}" maxlength="200" required></label>`).join("")}
          <small>卖点需自行填写并核实。应用后可先保存为草稿。</small>`,"应用到三版脚本",form=>{
          const index=Number(form.get("variable")),values=cards.map((_,i)=>form.get("v"+i).trim());
          if(values.some(v=>!v)||new Set(values).size!==3)throw Error("请填写三个不同的文案");
          const base=structuredClone(variants[0]);
          cards[0].querySelectorAll("textarea").forEach((el,i)=>base.segments[i].narration=el.value);
          cards.forEach((card,i)=>{
            const v=variants[i]=structuredClone(base);
            v.title=item.name.slice(0,65)+" · "+(index?"卖点":"开场")+"ABC"[i];
            v.segments[index].narration=values[i];
            card.querySelector("input").checked=true;
            card.querySelector("[data-ad-title]").textContent=v.title;
            card.querySelectorAll("textarea").forEach((el,j)=>{
              el.value=v.segments[j].narration;
              el.parentElement.querySelector("[data-ad-shot]").textContent="镜 "+(j+1)+" · "+v.segments[j].shot.split("，")[0];
            });
            card.querySelector("output").textContent="";
          });
          status.textContent="已应用单变量对比，请核对三版内容。";
        });
        const change=d.querySelector("select");
        change.onchange=()=>d.querySelectorAll("input").forEach((el,i)=>el.value=change.value==="0"?cards[i].querySelector("textarea").value:i?"":cards[0].querySelectorAll("textarea")[1].value);
        change.onchange();return;
      }
      const save=e.target.hasAttribute("data-save");
      if(submitting||(!save&&!e.target.hasAttribute("data-submit")))return;
      const selected=cards.filter(card=>card.querySelector("input").checked&&!card.dataset.done);
      if(!selected.length)return toast("请勾选尚未提交的方案");
      const ratio=panel.querySelector("select").value;
      if(!save&&(!canSubmit||!settings.videoGen.apiKeySet||settings.videoGen.provider!=="http"||settings.videoGen.channel!=="airongce-seedance"))return toast("请先配置个人 ONE 视频模型","error");
      if(selected.some(card=>[...card.querySelectorAll("textarea")].some(el=>!el.value.trim())))return toast("请填写每个镜头的旁白","error");
      if(!save&&!confirm("确认向个人 ONE 提交 "+selected.length+" 条广告，共 "+selected.length*3+" 镜，目标 "+selected.length*15+" 秒？商品图和文案将用于生成，视频和配音可能计费，以 ONE 账单为准。"))return;
      submitting=true;panel.inert=true;
      try{
        for(const card of selected){
          if(!hub.isConnected)break;
          const script=structuredClone(variants[cards.indexOf(card)]);
          card.querySelectorAll("textarea").forEach((el,i)=>script.segments[i].narration=el.value.trim());
          const topic=script.title,key=JSON.stringify([script,ratio,save]);
          const id=requests.get(key)||crypto.randomUUID();requests.set(key,id);
          const result=card.querySelector("output");
          if(save&&savedKeys.has(key)){result.textContent="已存至最近草稿";continue}
          result.textContent=save?"保存中…":"正在提交…";
          if(save){
            const draft={id,revision:0,format:1,topic,story:"",cast:[],trials:[],
              fields:{duration:"15",segments:"3","create-aspect-ratio":ratio,videogen:true,subtitles:false,dialogue:false,"create-visual-style":"live-action"},
              preview:{script:{...script,provider:"edited",summary:""},topic,story:"",edited:true,visualStyle:"live-action",durationMode:"fixed",targetDurationSec:15,segmentsMode:"fixed",maxSegments:3}};
            await api("/api/drafts/"+id,{method:"PUT",body:draft});
            savedKeys.add(key);result.textContent="已存至最近草稿";
          }else{
            const job=await api("/api/videos",{method:"POST",body:{topic,script,requestId:id,castIds:[],targetDurationSec:15,maxSegments:3,subtitlesEnabled:false,localCheck:true,videoGenEnabled:true,videoModel:settings.videoGen.model,aspectRatio:ratio}});
            if(!job.id)throw Error("未收到任务编号，请先核对任务列表");
            card.dataset.done="1";card.querySelector("input").checked=false;
            card.querySelectorAll("input,textarea").forEach(el=>el.disabled=true);
            result.innerHTML=`<a href="#/jobs/${attr(job.id)}">查看制作任务 →</a>`;
          }
        }
        status.textContent=save?"已保存，可从工作台首页继续编辑。":"提交完成，制作进度请查看任务。";
      }catch(err){status.textContent="已暂停后续提交 · "+err.message+"。请先核对草稿或任务，同页原样重试将沿用编号。"}
      finally{submitting=false;panel.inert=false}
    };
  }
}

async function renderMaterials() {
  setPage("素材", "素材库");
  view.innerHTML = loadingView("正在读取素材…");
  const data = await api("/api/materials");
  if (state.route.name !== "materials") return;
  const materials = data.materials ?? [];
  state.materials = materials;
  view.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">Materials</p>
      <h2>素材库</h2>
      <p>本地素材会按标签、标题和文件名参与分镜匹配；没有命中时默认使用渐变背景，也可以启用 AI 画面生成。</p>
    </section>
    ${renderUploadCard()}
    <div class="materials-toolbar mt-24">
      <span class="muted small">共 ${materials.length} 条素材</span>
      <a class="btn btn-ghost btn-sm" href="#/create">${icon("plus", 15)} 去创作</a>
    </div>
    ${
      materials.length
        ? `<div class="material-grid">${materials.map(materialCard).join("")}</div>`
        : emptyState("image", "素材库还是空的", "上传几段视频或图片，生成时就能自动匹配到分镜。")
    }`;

  const fileInput = document.getElementById("file-input");
  const dropzone = document.getElementById("dropzone");
  const uploadButton = document.getElementById("upload-btn");
  const titleInput = document.getElementById("material-title");
  const tagsInput = document.getElementById("material-tags");
  const dropTitle = document.getElementById("drop-title");
  const dropHint = document.getElementById("drop-hint");

  function selectFile(file) {
    if (!file) return;
    state.uploadFile = file;
    dropTitle.textContent = file.name;
    dropHint.textContent = formatBytes(file.size);
    uploadButton.disabled = false;
    if (!titleInput.value.trim()) {
      titleInput.value = file.name.replace(/\.[^.]+$/, "");
    }
  }

  dropzone.addEventListener("click", (event) => {
    if (event.target === fileInput) return;
    fileInput.click();
  });
  fileInput.addEventListener("click", (event) => event.stopPropagation());
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragover");
    selectFile(event.dataTransfer?.files?.[0]);
  });
  fileInput.addEventListener("change", () => selectFile(fileInput.files?.[0]));
  uploadButton.addEventListener("click", async () => {
    if (!state.uploadFile) return;
    uploadButton.disabled = true;
    uploadButton.innerHTML = `<span class="spinner"></span> 上传中…`;
    try {
      await uploadMaterial(state.uploadFile, {
        title: titleInput.value,
        tags: tagsInput.value,
      });
      state.uploadFile = null;
      toast("素材已上传", "success");
      await renderMaterials();
    } catch (error) {
      toast(error.message, "error");
      uploadButton.disabled = false;
      uploadButton.innerHTML = `${icon("upload", 16)} 上传素材`;
    }
  });

  for (const button of view.querySelectorAll("[data-delete-material]")) {
    button.addEventListener("click", async () => {
      const id = button.dataset.deleteMaterial;
      if (!window.confirm("确定删除这条素材？")) return;
      try {
        await api(`/api/materials/${id}`, { method: "DELETE" });
        toast("素材已删除", "success");
        await renderMaterials();
      } catch (error) {
        toast(error.message, "error");
      }
    });
  }

  for (const video of view.querySelectorAll("[data-hover-video]")) {
    video.addEventListener("mouseenter", () => {
      void video.play().catch(() => undefined);
    });
    video.addEventListener("mouseleave", () => {
      video.pause();
      video.currentTime = 0;
    });
  }
}

/* ---------------- cast ---------------- */

function castThumb(asset) {
  if (!asset.imageUrl) {
    return `<span class="cast-placeholder">${icon(asset.kind === "character" ? "users" : "box", 26)}</span>`;
  }
  const version = encodeURIComponent(asset.updatedAt ?? "");
  return `<img loading="lazy" src="${attr(asset.imageUrl)}?v=${version}" alt="${attr(asset.name)}" />`;
}

function castCardHtml(asset, imageGenReady = false) {
  const canGenerate = imageGenReady && Boolean(asset.description?.trim());
  const generateHint = !imageGenReady
    ? "先在「设置 → AI 角色图生成」填写 API Key"
    : !asset.description?.trim()
      ? "先补充外观设定"
      : asset.imageFile
        ? "按外观设定重新生成参考图（会覆盖当前参考图）"
        : "按外观设定生成参考图";
  const meta = [
    asset.imageFile ? "参考图已上传" : "仅文字设定",
    asset.width && asset.height ? `${asset.width}×${asset.height}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return `<article class="card cast-card" data-cast="${attr(asset.id)}">
    <div class="cast-thumb">
      ${castThumb(asset)}
      <span class="material-type">${esc(CAST_KIND_LABEL[asset.kind] ?? asset.kind)}</span>
    </div>
    <div class="material-body">
      <div class="material-title" title="${attr(asset.name)}">${esc(asset.name)}</div>
      <p class="cast-desc">${esc(asset.description || "（未填写外观设定，建议补充）")}</p>
      <div class="material-meta">${esc(meta)}</div>
      ${state.permissions.includes("materials")?`<button class="btn btn-sm" type="button" data-sheet="${attr(asset.id)}">${asset.kind==="character"?"三视图与定妆照":"三视图与商品主图"}</button>`:""}
      <button class="btn btn-ghost btn-sm cast-generate-btn" type="button" data-generate-cast="${attr(asset.id)}" ${canGenerate ? "" : "disabled"} title="${attr(generateHint)}">${icon("wand", 14)} 按外观生成参考图</button>
    </div>
    <div class="material-foot">
      <div class="cast-actions">
        <button class="icon-btn" type="button" data-edit-cast="${attr(asset.id)}" title="编辑设定">${icon("pencil", 15)}</button>
        <button class="icon-btn" type="button" data-replace-cast="${attr(asset.id)}" title="${asset.imageFile ? "更换参考图" : "上传参考图"}">${icon("image", 15)}</button>
        ${asset.imageFile ? `<button class="icon-btn" type="button" data-clear-cast="${attr(asset.id)}" title="清空参考图" aria-label="清空参考图">${icon("x", 15)}</button>` : ""}
        <button class="icon-btn" type="button" data-delete-cast="${attr(asset.id)}" title="删除">${icon("trash", 15)}</button>
      </div>
      <span class="material-meta">${formatDate(asset.updatedAt)}</span>
    </div>
  </article>`;
}

const TTS_PROVIDER_LABELS = {
  edge: "Edge TTS",
  openai: "OpenAI 兼容",
  elevenlabs: "ElevenLabs",
  bailian: "阿里百炼",
  airongce: "AIRONGCE 声音大模型",
  silent: "静音",
};

function voiceSourcePrefix(voiceCatalog) {
  if (!voiceCatalog?.provider) return "";
  const provider = TTS_PROVIDER_LABELS[voiceCatalog.provider] ?? voiceCatalog.provider;
  const model = voiceCatalog.model ? ` · ${voiceCatalog.model}` : "";
  return `音色列表来自设置里的 ${provider}${model}；`;
}

function castUploadCardHtml(voiceCatalog = null, imageGenReady = false) {
  const castVoiceOptions = voiceCatalog?.voices?.length
    ? voiceCatalog.voices
    : EDGE_VOICES.map(([value, label]) => ({ value, label }));
  const castVoiceHint = `${voiceSourcePrefix(voiceCatalog)}${
    voiceCatalog?.hint ?? "开启「人物对话」时，这个角色用该音色；留空时按设定里的性别自动挑男声/女声。"
  }成片配音会按这里给每个角色分别合成；列表是常用音色，模型支持的其他 id 可直接输入。`;
  return `<section class="card">
    <div class="card-head">
      <div><div class="card-title">添加角色或道具</div><div class="card-sub">名称 + 外观设定 + 参考图；参考图会用于图生视频，让后续镜头保持同一形象</div></div>
    </div>
    <div class="card-body">
      <div class="field-row">
        <div class="field">
          <span class="field-label">类型</span>
          <div class="segmented" id="cast-kind">
            <button type="button" data-value="character" class="active">角色</button>
            <button type="button" data-value="prop">道具</button>
          </div>
        </div>
        <div class="field">
          <label for="cast-name">名称</label>
          <input class="input" id="cast-name" maxlength="40" placeholder="例如：林小满 / 旧怀表" />
          <span class="hint">名称会和剧本里的出场名称对应，请保持简短一致</span>
        </div>
      </div>
      <div class="field">
        <label for="cast-desc">外观设定 <span class="optional">建议填写</span></label>
        <textarea class="textarea" id="cast-desc" maxlength="500" rows="3" placeholder="例如：25 岁女性，齐肩短发，米色风衣，左眉有一道浅疤"></textarea>
        <span class="hint">会写进每个出场分镜的提示词，越具体越容易保持一致</span>
      </div>
      <div class="field">
        <label for="cast-voice">对话配音音色 <span class="optional">可选</span></label>
        <div class="input-with-action">
          <input class="input" id="cast-voice" list="cast-voice-options" placeholder="留空自动分配；或选择当前供应商的音色" maxlength="120" />
          <button class="btn btn-ghost btn-sm" type="button" id="cast-voice-preview">试听</button>
          <button class="btn btn-ghost btn-sm" type="button" id="cast-voice-refresh">刷新音色</button>
        </div>
        <datalist id="cast-voice-options">
          ${castVoiceOptions.map((item) => `<option value="${attr(item.value)}">${esc(item.label)}</option>`).join("")}
        </datalist>
        <span class="hint" id="cast-voice-hint">${esc(castVoiceHint)}</span>
        <span class="hint" id="cast-voice-preview-status"></span>
      </div>
      <div class="dropzone" id="cast-dropzone">
        ${icon("upload", 26)}
        <strong id="cast-drop-title">点击或拖拽上传参考图</strong>
        <small id="cast-drop-hint">支持 jpg / png / webp，可选；没有参考图时只做文字一致性</small>
        <input type="file" id="cast-file-input" accept="image/*,.jpg,.jpeg,.png,.webp" />
      </div>
      <span class="hint">${imageGenReady ? "也可以先添加，再在卡片上点「按外观生成参考图」让 AI 出一张；两种方式可以随时替换。" : "也可以先添加，之后在「设置 → AI 角色图生成」填好 API Key，再在卡片上一键生成参考图。"}</span>
      <div class="actions">
        <button class="btn btn-primary" id="cast-add-btn" type="button" disabled>${icon("plus", 16)} 添加</button>
      </div>
    </div>
  </section>`;
}

function castDialogHtml(voiceCatalog = null) {
  const castVoiceOptions = voiceCatalog?.voices?.length
    ? voiceCatalog.voices
    : EDGE_VOICES.map(([value, label]) => ({ value, label }));
  const castVoiceHint = `${voiceSourcePrefix(voiceCatalog)}${voiceCatalog?.hint ?? "留空自动分配。"}成片配音会按这里给每个角色分别合成；模型支持的其他 id 可直接输入。`;
  return `<dialog class="user-dialog" id="cast-dialog">
    <form id="cast-form" novalidate>
      <div class="dialog-head">
        <div>
          <div class="card-title" id="cast-dialog-title">编辑角色/道具</div>
          <div class="card-sub" id="cast-dialog-sub">修改名称、类型与外观设定</div>
        </div>
        <button class="icon-btn" type="button" id="close-cast-dialog" aria-label="关闭">${icon("x", 16)}</button>
      </div>
      <div class="dialog-body">
        <input type="hidden" id="cast-edit-id" />
        <div class="field-grid-2">
          <div class="field">
            <label for="cast-edit-kind">类型</label>
            <select class="select" id="cast-edit-kind">
              <option value="character">角色</option>
              <option value="prop">道具</option>
            </select>
          </div>
          <div class="field">
            <label for="cast-edit-name">名称</label>
            <input class="input" id="cast-edit-name" maxlength="40" />
          </div>
        </div>
        <div class="field">
          <label for="cast-edit-desc">外观设定</label>
          <textarea class="textarea" id="cast-edit-desc" maxlength="500" rows="4"></textarea>
        </div>
        <div class="field">
          <label for="cast-edit-voice">对话配音音色</label>
          <div class="input-with-action">
            <input class="input" id="cast-edit-voice" list="cast-edit-voice-options" maxlength="120" placeholder="留空自动分配；或选择当前供应商的音色" />
            <button class="btn btn-ghost btn-sm" type="button" id="cast-edit-voice-preview">试听</button>
            <button class="btn btn-ghost btn-sm" type="button" id="cast-edit-voice-refresh">刷新音色</button>
          </div>
          <datalist id="cast-edit-voice-options">
            ${castVoiceOptions.map((item) => `<option value="${attr(item.value)}">${esc(item.label)}</option>`).join("")}
          </datalist>
          <span class="hint" id="cast-edit-voice-hint">${esc(castVoiceHint)}</span>
          <span class="hint" id="cast-edit-voice-preview-status"></span>
        </div>
        <div class="dialog-error" id="cast-form-error" hidden></div>
      </div>
      <div class="dialog-actions">
        <button class="btn btn-ghost" type="button" id="cancel-cast-dialog">取消</button>
        <button class="btn btn-primary" type="submit" id="save-cast">保存</button>
      </div>
    </form>
  </dialog>`;
}

function openCastDialog(id) {
  const asset = (state.cast ?? []).find((item) => item.id === id);
  const dialog = document.getElementById("cast-dialog");
  if (!asset || !dialog) return;
  document.getElementById("cast-edit-id").value = asset.id;
  document.getElementById("cast-edit-kind").value = asset.kind;
  document.getElementById("cast-edit-name").value = asset.name;
  document.getElementById("cast-edit-desc").value = asset.description ?? "";
  document.getElementById("cast-edit-voice").value = asset.voice ?? "";
  const error = document.getElementById("cast-form-error");
  if (error) error.hidden = true;
  dialog.showModal();
  document.getElementById("cast-edit-name").focus();
}

async function saveCastEdit() {
  const id = document.getElementById("cast-edit-id")?.value ?? "";
  const kind = document.getElementById("cast-edit-kind")?.value ?? "character";
  const name = document.getElementById("cast-edit-name")?.value.trim() ?? "";
  const description = document.getElementById("cast-edit-desc")?.value.trim() ?? "";
  const voice = document.getElementById("cast-edit-voice")?.value.trim() ?? "";
  const error = document.getElementById("cast-form-error");
  const button = document.getElementById("save-cast");
  if (error) error.hidden = true;
  if (!name) {
    if (error) {
      error.hidden = false;
      error.textContent = "请填写名称";
    }
    return;
  }
  if (button) {
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> 保存中…`;
  }
  try {
    await api(`/api/cast/${id}`, { method: "PATCH", body: { kind, name, description, voice } });
    document.getElementById("cast-dialog")?.close();
    toast("设定已更新", "success");
    await renderCast();
  } catch (caught) {
    if (error) {
      error.hidden = false;
      error.textContent = caught.message;
    }
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "保存";
    }
  }
}

async function generateCastImage(id, button) {
  const asset = (state.cast ?? []).find((item) => item.id === id);
  if (!asset) return;
  if (!asset.description?.trim()) {
    toast("请先补充外观设定，AI 需要根据设定生成参考图", "error");
    return;
  }
  if (asset.imageFile && !window.confirm(`「${asset.name}」已有参考图，生成会覆盖它，继续吗？`)) return;
  const original = button.innerHTML;
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span> 生成中，约需半分钟…`;
  try {
    const data = await api(`/api/cast/${id}/image/generate`, { method: "POST" });
    state.cast = (state.cast ?? []).map((item) => (item.id === id ? data.cast : item));
    toast("参考图已生成", "success");
    await renderCast();
  } catch (error) {
    toast(error.message, "error");
    button.disabled = false;
    button.innerHTML = original;
  }
}

async function clearCastImage(id) {
  const asset = (state.cast ?? []).find((item) => item.id === id);
  if (!asset?.imageFile) return;
  if (!window.confirm(`确定清空「${asset.name}」的参考图？外观设定会保留，之后可以重新上传或按设定生成。`)) return;
  try {
    const data = await api(`/api/cast/${id}/image`, { method: "DELETE" });
    state.cast = (state.cast ?? []).map((item) => (item.id === id ? data.cast : item));
    toast("参考图已清空，可以按外观设定重新生成", "success");
    await renderCast();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function deleteCast(id) {
  const asset = (state.cast ?? []).find((item) => item.id === id);
  if (!asset) return;
  if (!window.confirm(`确定删除「${asset.name}」？已有任务不受影响，之后的分镜将不再使用这个设定。`)) return;
  try {
    await api(`/api/cast/${id}`, { method: "DELETE" });
    state.castIds = (state.castIds ?? []).filter((item) => item !== id);
    toast("已删除", "success");
    await renderCast();
  } catch (error) {
    toast(error.message, "error");
  }
}

let castPreviewAudio = null;

/** 试听角色音色：用当前填写的音色与设定合成一句示例台词。 */
async function previewCastVoice(button, { voice, name, description, statusId }) {
  const status = statusId ? document.getElementById(statusId) : null;
  if (status) status.textContent = "";
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "试听中…";
  try {
    const response = await fetch("/api/cast/voice-preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ voice, name, description }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(data?.error?.message ?? `试听失败（${response.status}）`);
    }
    const blob = await response.blob();
    const actualVoice = response.headers.get("x-preview-voice");
    const played = actualVoice ? decodeURIComponent(actualVoice) : voice;
    if (status) status.textContent = `正在播放：${played}（${state.settings?.tts?.provider ?? ""}）`;
    if (castPreviewAudio) {
      castPreviewAudio.pause();
      URL.revokeObjectURL(castPreviewAudio.src);
    }
    castPreviewAudio = new Audio(URL.createObjectURL(blob));
    await castPreviewAudio.play();
  } catch (error) {
    const provider = state.settings?.tts?.provider ?? "当前";
    const model = state.settings?.tts?.model ?? "";
    const detail = `${provider}${model ? ` / ${model}` : ""} 试听失败：${error.message}`;
    if (status) status.textContent = detail;
    toast(detail, "error");
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function renderCast() {
  setPage("角色库", "角色与道具");
  view.innerHTML = loadingView("正在读取角色库…");
  const data = await api("/api/cast");
  if (state.route.name !== "cast") return;
  const cast = data.cast ?? [];
  state.cast = cast;
  const imageGenReady =
    (state.settings?.imageGen?.provider === "airongce" ||
      state.settings?.imageGen?.provider === "bailian") &&
    Boolean(state.settings?.imageGen?.apiKeySet);
  // 每次都按设置里保存的供应商/模型重新拉一次，避免角色库停留在旧模型的音色列表。
  const voiceCatalog = await loadVoiceCatalog(
    true,
    state.settings?.tts?.provider,
    state.settings?.tts?.model,
  );
  view.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">Cast & Props</p>
      <h2>角色与道具</h2>
      <p>给人物和关键物品建立设定与参考图。生成短剧时，同一角色/道具会复用同一套外观描述和参考图，保证跨镜头、甚至跨视频延续同一形象。</p>
    </section>
    ${castUploadCardHtml(voiceCatalog, imageGenReady)}
    <div class="materials-toolbar mt-24">
      <span class="muted small">共 ${cast.length} 个设定${cast.filter((asset) => asset.imageFile).length ? ` · ${cast.filter((asset) => asset.imageFile).length} 个有参考图` : ""}</span>
      <a class="btn btn-ghost btn-sm" href="#/create">${icon("plus", 15)} 去创作</a>
    </div>
    ${
      cast.length
        ? `<div class="material-grid">${cast.map((asset) => castCardHtml(asset, imageGenReady)).join("")}</div>`
        : emptyState("users", "还没有角色或道具", "添加人物或物品的参考图与外观设定，之后的分镜会保持同一形象。")
    }
    <input type="file" id="cast-image-input" accept="image/*,.jpg,.jpeg,.png,.webp" hidden />
    ${castDialogHtml(voiceCatalog)}`;

  view.querySelectorAll("[data-sheet]").forEach(btn=>btn.onclick=()=>castStudio(cast.find(a=>a.id===btn.dataset.sheet)));
  const kindPicker = document.getElementById("cast-kind");
  const fileInput = document.getElementById("cast-file-input");
  const dropzone = document.getElementById("cast-dropzone");
  const addButton = document.getElementById("cast-add-btn");
  const dropTitle = document.getElementById("cast-drop-title");
  const dropHint = document.getElementById("cast-drop-hint");
  const nameInput = document.getElementById("cast-name");
  const descInput = document.getElementById("cast-desc");
  const imageInput = document.getElementById("cast-image-input");
  const voiceCatalogHint = (catalog) => `${voiceSourcePrefix(catalog)}${catalog.hint}`;
  async function refreshCastVoices(button, datalistId, hintId, statusId) {
    const original = button.textContent;
    button.disabled = true;
    button.textContent = "刷新中…";
    try {
      const catalog = await loadVoiceCatalog(
        true,
        state.settings?.tts?.provider,
        state.settings?.tts?.model,
      );
      const datalist = document.getElementById(datalistId);
      if (datalist) {
        datalist.innerHTML = catalog.voices
          .map((item) => `<option value="${attr(item.value)}">${esc(item.label)}</option>`)
          .join("");
      }
      const hint = document.getElementById(hintId);
      if (hint) hint.textContent = voiceCatalogHint(catalog);
      const status = document.getElementById(statusId);
      if (status) status.textContent = `已按 ${catalog.model || catalog.provider} 刷新音色列表`;
    } catch (error) {
      toast(`刷新音色失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  }
  document.getElementById("cast-voice-refresh")?.addEventListener("click", (event) => {
    void refreshCastVoices(event.currentTarget, "cast-voice-options", "cast-voice-hint", "cast-voice-preview-status");
  });
  document.getElementById("cast-edit-voice-refresh")?.addEventListener("click", (event) => {
    void refreshCastVoices(event.currentTarget, "cast-edit-voice-options", "cast-edit-voice-hint", "cast-edit-voice-preview-status");
  });

  const voicePreview = document.getElementById("cast-voice-preview");
  const voiceInput = document.getElementById("cast-voice");
  const editVoicePreview = document.getElementById("cast-edit-voice-preview");
  let pendingReplaceId = null;

  function selectFile(file) {
    if (!file) return;
    state.castUploadFile = file;
    dropTitle.textContent = file.name;
    dropHint.textContent = formatBytes(file.size);
    addButton.disabled = false;
    if (!nameInput.value.trim()) nameInput.value = file.name.replace(/\.[^.]+$/, "").slice(0, 40);
  }

  kindPicker.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-value]");
    if (!button) return;
    for (const item of kindPicker.querySelectorAll("button")) item.classList.remove("active");
    button.classList.add("active");
  });
  voicePreview?.addEventListener("click", () => {
    void previewCastVoice(voicePreview, {
      voice: voiceInput?.value.trim() ?? "",
      name: nameInput.value.trim(),
      description: descInput.value.trim(),
      statusId: "cast-voice-preview-status",
    });
  });
  editVoicePreview?.addEventListener("click", () => {
    void previewCastVoice(editVoicePreview, {
      voice: document.getElementById("cast-edit-voice")?.value.trim() ?? "",
      name: document.getElementById("cast-edit-name")?.value.trim() ?? "",
      description: document.getElementById("cast-edit-desc")?.value.trim() ?? "",
      statusId: "cast-edit-voice-preview-status",
    });
  });
  dropzone.addEventListener("click", (event) => {
    if (event.target === fileInput) return;
    fileInput.click();
  });
  fileInput.addEventListener("click", (event) => event.stopPropagation());
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragover");
    selectFile(event.dataTransfer?.files?.[0]);
  });
  fileInput.addEventListener("change", () => selectFile(fileInput.files?.[0]));

  addButton.addEventListener("click", async () => {
    const kind = kindPicker.querySelector("button.active")?.dataset.value ?? "character";
    const name = nameInput.value.trim();
    if (!name) {
      toast("请填写名称", "error");
      nameInput.focus();
      return;
    }
    addButton.disabled = true;
    addButton.innerHTML = `<span class="spinner"></span> 添加中…`;
    try {
      await uploadCast(state.castUploadFile, {
        kind,
        name,
        description: descInput.value.trim(),
        voice: document.getElementById("cast-voice")?.value.trim() ?? "",
      });
      state.castUploadFile = null;
      toast("已添加到角色库", "success");
      await renderCast();
    } catch (error) {
      toast(error.message, "error");
      addButton.disabled = false;
      addButton.innerHTML = `${icon("plus", 16)} 添加`;
    }
  });

  for (const button of view.querySelectorAll("[data-edit-cast]")) {
    button.addEventListener("click", () => openCastDialog(button.dataset.editCast));
  }
  for (const button of view.querySelectorAll("[data-generate-cast]")) {
    button.addEventListener("click", () => {
      void generateCastImage(button.dataset.generateCast, button);
    });
  }
  for (const button of view.querySelectorAll("[data-clear-cast]")) {
    button.addEventListener("click", () => {
      void clearCastImage(button.dataset.clearCast);
    });
  }
  for (const button of view.querySelectorAll("[data-delete-cast]")) {
    button.addEventListener("click", () => {
      void deleteCast(button.dataset.deleteCast);
    });
  }
  for (const button of view.querySelectorAll("[data-replace-cast]")) {
    button.addEventListener("click", () => {
      pendingReplaceId = button.dataset.replaceCast;
      imageInput.value = "";
      imageInput.click();
    });
  }
  imageInput.addEventListener("change", async () => {
    const file = imageInput.files?.[0];
    if (!file || !pendingReplaceId) return;
    const id = pendingReplaceId;
    pendingReplaceId = null;
    try {
      await replaceCastImage(id, file);
      toast("参考图已更新", "success");
      await renderCast();
    } catch (error) {
      toast(error.message, "error");
    }
  });

  document.getElementById("close-cast-dialog")?.addEventListener("click", () => {
    document.getElementById("cast-dialog")?.close();
  });
  document.getElementById("cancel-cast-dialog")?.addEventListener("click", () => {
    document.getElementById("cast-dialog")?.close();
  });
  document.getElementById("cast-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveCastEdit();
  });
  const dialog = document.getElementById("cast-dialog");
  dialog?.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}

/* ---------------- publish ---------------- */

async function connectDouyin() {
  try {
    const data = await api("/api/douyin/authorize");
    if (!data.url) throw new Error("没有拿到授权地址");
    window.location.href = data.url;
  } catch (error) {
    toast(error.message, "error");
  }
}

async function disconnectDouyin() {
  if (!window.confirm("确定断开抖音授权？本机保存的令牌会被删除。")) return;
  try {
    await api("/api/douyin/disconnect", { method: "POST" });
    toast("已断开抖音授权", "success");
    await render();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function refreshDouyin() {
  try {
    await api("/api/douyin/refresh", { method: "POST" });
    toast("授权已刷新", "success");
    await render();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("已复制", "success");
  } catch {
    toast("复制失败，请手动选择文本", "error");
  }
}

function douyinSetupHtml(douyin) {
  if (douyin?.mode === "miniapp") {
    return `<div class="mt-16">
      <div class="hint">个人号小程序投稿</div>
      <ol class="setup-steps">
        <li>在抖音开放平台创建个人主体小程序，申请并开通「短视频自主挂载」能力；绑定有效粉丝数超过 500 的普通抖音号。</li>
        <li>把仓库 <code>miniapp/</code> 目录导入抖音开发者工具，替换 <code>project.config.json</code> 里的 AppID，上传并提交审核。</li>
        <li>成片生成后，在任务详情页生成手机下载二维码，把成片保存到相册；打开小程序选择成片，在抖音发布器里确认发布。</li>
      </ol>
      <div class="settings-note">${icon("info", 16)}<span>这个模式不需要 client_key / client_secret，也不经过服务端静默发布；实际能否发布由抖音小程序的短视频挂载审核和账号资格决定。</span></div>
    </div>`;
  }
  const redirectUri = douyin?.redirectUri || "http://127.0.0.1:8787/api/douyin/callback";
  return `<div class="mt-16">
    <div class="hint">回调地址（需在抖音开放平台登记）</div>
    <div class="code-line">
      <code>${esc(redirectUri)}</code>
      <button class="btn-link" type="button" data-copy="${attr(redirectUri)}">${icon("copy", 14)} 复制</button>
    </div>
    <ol class="setup-steps">
      <li>在抖音开放平台创建应用，申请「视频发布」相关能力，获取 client_key 与 client_secret。</li>
      <li>把上面的回调地址填入开放平台的授权回调地址。</li>
      <li>在「设置 → 抖音开放平台」保存应用信息，然后点击「授权抖音」完成扫码授权。</li>
    </ol>
  </div>`;
}

async function renderPublish() {
  setPage("发布", "发布");
  view.innerHTML = loadingView("正在读取抖音授权…");
  const [douyin, data] = await Promise.all([api("/api/douyin/status"), api("/api/publishes")]);
  if (state.route.name !== "publish") return;
  state.douyin = douyin;
  const publishes = data.publishes ?? [];
  state.publishes = publishes;

  const miniapp = douyin.mode === "miniapp";
  const authorized = !miniapp && Boolean(douyin.authorized);
  const configured = Boolean(douyin.configured);
  const account = miniapp
    ? `<div class="settings-note mt-16">${icon("info", 16)}<span>${douyin.publicBaseUrlSet ? "成片生成后，在任务详情页生成手机下载二维码，下载到相册后在已开通短视频挂载的小程序里选择发布。" : "还没配置公网素材地址；可以先在手机上打开任务下载成片，再在小程序里从相册选择。"}</span></div>
      <div class="account-actions">
        <a class="btn btn-primary" href="#/settings">${icon("sliders", 15)} 查看设置</a>
      </div>`
    : authorized
    ? `<div class="account">
        <div class="avatar">${douyin.token?.avatar ? `<img src="${attr(douyin.token.avatar)}" alt="" />` : esc((douyin.token?.nickname || "抖").slice(0, 1))}</div>
        <div>
          <div class="account-name">${esc(douyin.token?.nickname || "抖音账号")}</div>
          <div class="account-meta">open_id：${esc(douyin.token?.openId ?? "")}</div>
          <div class="account-meta">令牌有效期至 ${formatDate(douyin.token?.expiresAt)}${douyin.token?.expired ? "（已过期，发布时会尝试刷新）" : ""}</div>
        </div>
      </div>
      <div class="account-actions">
        <button class="btn btn-ghost btn-sm" id="refresh-douyin" type="button">${icon("refresh", 15)} 刷新授权</button>
        <button class="btn btn-danger btn-sm" id="disconnect-douyin" type="button">断开连接</button>
      </div>`
    : `<div class="settings-note mt-16">${icon("info", 16)}<span>${configured ? "应用已配置，授权后即可把成片发布到抖音号。" : "还没有配置抖音开放平台应用，请先到设置中填写应用信息。"}</span></div>
      <div class="account-actions">
        ${configured ? `<button class="btn btn-primary" id="connect-douyin" type="button">${icon("external", 15)} 授权抖音</button>` : `<a class="btn btn-primary" href="#/settings">${icon("sliders", 15)} 去配置</a>`}
      </div>`;

  view.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">Publishing</p>
      <h2>发布到抖音</h2>
      <p>${miniapp ? "个人号小程序投稿：把成片下载到手机相册，在已开通「短视频自主挂载」的小程序里选择成片，再由抖音发布器确认发布；不需要 OAuth。" : "通过抖音开放平台授权后，可以把生成的成片直接发布到自己的抖音号。令牌只保存在本机。"}</p>
    </section>
    <div class="publish-grid">
      <section class="card account-card">
        <div class="card-head">
          <div><div class="card-title">抖音账号</div><div class="card-sub">${miniapp ? "个人号小程序投稿" : "OAuth 授权状态"}</div></div>
          <span class="pill ${miniapp ? (douyin.publicBaseUrlSet ? "pill-warning" : "pill-soft") : authorized ? "pill-success" : configured ? "pill-warning" : "pill-soft"}">${miniapp ? (douyin.publicBaseUrlSet ? "小程序待发布" : "待配公网地址") : authorized ? "已授权" : configured ? "待授权" : "未配置"}</span>
        </div>
        <div class="card-body">
          ${account}
          ${douyinSetupHtml(douyin)}
        </div>
      </section>
      <section class="card">
        <div class="card-head">
          <div><div class="card-title">发布记录</div><div class="card-sub">最近 ${publishes.length} 条</div></div>
        </div>
        <div class="card-body">
          ${
            publishes.length
              ? `<div class="publish-list">${publishes
                  .map(
                    (record) => `<div class="publish-item">
                      <span class="publish-icon">${icon("check-circle", 18)}</span>
                      <div class="publish-main">
                        <div class="publish-text">${esc(record.text)}</div>
                        <div class="publish-meta">
                          <span>${esc(record.topic)}</span>
                          <span>item_id：${esc(record.itemId)}</span>
                          <span>${formatDate(record.createdAt)}</span>
                        </div>
                      </div>
                    </div>`,
                  )
                  .join("")}</div>`
              : emptyState("send", "还没有发布记录", miniapp ? "生成成片后，在任务详情页下载成片，再打开小程序选择成片发布。" : "生成成片后，在任务详情页点击「发布到抖音」。")
          }
        </div>
      </section>
    </div>`;

  document.getElementById("connect-douyin")?.addEventListener("click", () => {
    void connectDouyin();
  });
  document.getElementById("disconnect-douyin")?.addEventListener("click", () => {
    void disconnectDouyin();
  });
  document.getElementById("refresh-douyin")?.addEventListener("click", () => {
    void refreshDouyin();
  });
  for (const button of view.querySelectorAll("[data-copy]")) {
    button.addEventListener("click", () => {
      void copyText(button.dataset.copy);
    });
  }
}

/* ---------------- settings ---------------- */

function options(list, current) {
  return list
    .map(([value, label]) => `<option value="${attr(value)}" ${String(value) === String(current) ? "selected" : ""}>${esc(label)}</option>`)
    .join("");
}

function secretField(id, label, secret = {}, hintText = "") {
  const set = Boolean(secret.set);
  const placeholder = set ? `已配置（${secret.hint ?? ""}），留空保持不变` : "未配置";
  return `<div class="field">
    <label for="${id}">${label}</label>
    <input class="input" type="password" id="${id}" autocomplete="new-password" placeholder="${attr(placeholder)}" />
    <div class="row-between">
      <span class="hint">${esc(hintText || "只保存在你自己的账号设置里，不会回显")}</span>
      ${set ? `<label class="switch"><input type="checkbox" id="${id}-clear" /><span class="track"></span><span>清除</span></label>` : ""}
    </div>
  </div>`;
}

function numberField(id, label, value, { min, max, step = 1, hint = "" } = {}) {
  return `<div class="field">
    <label for="${id}">${label}</label>
    <input class="input" type="number" id="${id}" value="${attr(value)}" ${min !== undefined ? `min="${min}"` : ""} ${max !== undefined ? `max="${max}"` : ""} step="${step}" />
    ${hint ? `<span class="hint">${esc(hint)}</span>` : ""}
  </div>`;
}

function switchField(id, label, checked, hint = "") {
  return `<label class="switch">
    <input type="checkbox" id="${id}" ${checked ? "checked" : ""} />
    <span class="track"></span>
    <span>${esc(label)}</span>
  </label>
  ${hint ? `<span class="hint">${esc(hint)}</span>` : ""}`;
}

/* ---------------- users (settings, admin only) ---------------- */

function permissionChips(user) {
  if (user.role === "admin") return `<span class="tag tag-brand">全部模块</span>`;
  const labels = MENU_META.filter((item) => user.permissions.includes(item.key)).map((item) => item.label);
  if (!labels.length) return `<span class="muted small">无菜单权限</span>`;
  return labels.map((label) => `<span class="tag">${esc(label)}</span>`).join("");
}

function userRowHtml(user) {
  const isSelf = state.user?.id === user.id;
  return `<div class="user-row" data-user="${attr(user.id)}">
    <span class="user-avatar">${esc(initialOf(user.displayName || user.username))}</span>
    <div class="user-main">
      <div class="user-name-line">
        <strong>${esc(user.displayName)}</strong>
        ${isSelf ? `<span class="pill pill-soft">我</span>` : ""}
        ${user.disabled ? `<span class="pill pill-danger">已禁用</span>` : user.email && !user.emailVerified ? `<span class="pill pill-warning">邮箱未验证</span>` : ""}
      </div>
      <div class="user-meta">@${esc(user.username)}${user.email ? ` · ${esc(user.email)}${user.emailVerified ? "" : "（未验证）"}` : ""} · ${user.role === "admin" ? "管理员" : "成员"} · 视频 ${user.stats?.videos ?? 0} 个${user.stats?.jobs ? `（任务 ${user.stats.jobs} 个）` : ""} · 创建于 ${formatDate(user.createdAt)}${user.lastLoginAt ? ` · 最近登录 ${formatDate(user.lastLoginAt)}` : ""}</div>
      <div class="user-perms">${permissionChips(user)}</div>
    </div>
    <div class="user-actions">
      <button class="btn btn-ghost btn-sm" type="button" data-edit-user="${attr(user.id)}">编辑</button>
      <button class="btn btn-ghost btn-sm" type="button" data-reset-user="${attr(user.id)}">重置密码</button>
      <button class="btn btn-danger btn-sm" type="button" data-delete-user="${attr(user.id)}" ${isSelf ? "disabled" : ""}>删除</button>
    </div>
  </div>`;
}

function userDialogHtml() {
  return `<dialog class="user-dialog" id="user-dialog">
    <form id="user-form" novalidate>
      <div class="dialog-head">
        <div>
          <div class="card-title" id="user-dialog-title">添加用户</div>
          <div class="card-sub" id="user-dialog-sub">创建账号并分配可见菜单</div>
        </div>
        <button class="icon-btn" type="button" id="close-user-dialog" aria-label="关闭">${icon("x", 16)}</button>
      </div>
      <div class="dialog-body">
        <div class="field-grid-2">
          <div class="field">
            <label for="user-username">用户名</label>
            <input class="input" id="user-username" autocomplete="off" placeholder="3-32 位字母、数字或 _.-" />
            <span class="hint">登录使用，创建后不可修改</span>
          </div>
          <div class="field">
            <label for="user-display">显示名称</label>
            <input class="input" id="user-display" autocomplete="off" maxlength="40" placeholder="例如 剪辑师小王" />
          </div>
        </div>
        <div class="field">
          <label for="user-password">密码 <span class="optional" id="user-password-hint">至少 8 位</span></label>
          <input class="input" type="password" id="user-password" autocomplete="new-password" />
        </div>
        <div class="field">
          <label for="user-role-select">角色</label>
          <select class="select" id="user-role-select">
            <option value="member">成员（按勾选菜单访问）</option>
            <option value="admin">管理员（全部菜单与用户管理）</option>
          </select>
        </div>
        <div class="field">
          <label class="switch">
            <input type="checkbox" id="user-disabled" />
            <span class="track"></span>
            <span>禁用账号</span>
          </label>
          <span class="hint">禁用后立即注销该用户的登录会话，可随时重新启用。</span>
        </div>
        <div class="field">
          <span class="field-label">可见菜单</span>
          <div class="permission-grid" id="permission-grid">
            ${MENU_META.map(
              (item) => `<label class="permission-item">
                <input type="checkbox" value="${attr(item.key)}" />
                <span><strong>${esc(item.label)}</strong><small>${esc(item.desc)}</small></span>
              </label>`,
            ).join("")}
          </div>
          <span class="hint">勾选「创作」会自动包含「任务」，否则创建后无法查看进度。</span>
        </div>
        <div class="form-error" id="user-form-error" hidden></div>
      </div>
      <div class="dialog-actions">
        <button class="btn btn-ghost" type="button" id="cancel-user-dialog">取消</button>
        <button class="btn btn-primary" type="submit" id="save-user">保存</button>
      </div>
    </form>
  </dialog>`;
}

function accountCardHtml() {
  const user = state.user ?? {};
  const identity = user.email
    ? `${esc(user.email)}${user.emailVerified ? "" : "（邮箱未验证）"}`
    : `@${esc(user.username ?? "")}`;
  return `<section class="card settings-card" id="account-card">
    <div class="card-head">
      <div><div class="card-title">账号与密码</div><div class="card-sub">当前登录：${identity}；修改密码后当前登录保持，下次登录使用新密码</div></div>
      <span class="pill pill-soft">${user.role === "admin" ? "管理员" : "成员"}</span>
    </div>
    <div class="card-body">
      <div class="field-grid-3">
        <div class="field"><label for="account-current-password">当前密码</label><input class="input" type="password" id="account-current-password" autocomplete="current-password" placeholder="当前登录密码" /></div>
        <div class="field"><label for="account-new-password">新密码</label><input class="input" type="password" id="account-new-password" autocomplete="new-password" placeholder="至少 8 位" /></div>
        <div class="field"><label for="account-confirm-password">确认新密码</label><input class="input" type="password" id="account-confirm-password" autocomplete="new-password" placeholder="再输入一次" /></div>
      </div>
      <div class="test-row">
        <button class="btn btn-ghost btn-sm" type="button" id="change-password-btn">修改密码</button>
        <span class="test-result" id="change-password-result">忘记密码可以在登录页用邮箱验证码重置</span>
      </div>
    </div>
  </section>`;
}

function bindAccountCard() {
  document.getElementById("change-password-btn")?.addEventListener("click", () => {
    void changeOwnPassword();
  });
}

async function changeOwnPassword() {
  const button = document.getElementById("change-password-btn");
  const result = document.getElementById("change-password-result");
  if (!button || !result) return;
  const value = (id) => document.getElementById(id)?.value ?? "";
  const current = value("account-current-password");
  const next = value("account-new-password");
  const confirm = value("account-confirm-password");
  const fail = (message) => {
    result.textContent = message;
    result.className = "test-result fail";
  };
  if (!current.trim()) return fail("请先填写当前密码");
  if (next.length < 8) return fail("新密码至少 8 位");
  if (next !== confirm) return fail("两次输入的新密码不一致");
  button.disabled = true;
  result.textContent = "正在更新密码…";
  result.className = "test-result";
  try {
    await api("/api/me/password", {
      method: "POST",
      body: { currentPassword: current, password: next },
    });
    for (const id of ["account-current-password", "account-new-password", "account-confirm-password"]) {
      const input = document.getElementById(id);
      if (input) input.value = "";
    }
    result.textContent = "密码已更新，下次登录使用新密码";
    result.className = "test-result ok";
  } catch (error) {
    fail(error.message);
  } finally {
    button.disabled = false;
  }
}

function usersCardHtml() {
  return `<section class="card settings-card users-card">
    <div class="card-head">
      <div><div class="card-title">用户与权限</div><div class="card-sub">成员通过邮箱验证码自助注册；管理员可调整权限、重置密码或禁用账号</div></div>
    </div>
    <div class="card-body">
      <div class="user-list" id="user-list">${state.users.map(userRowHtml).join("")}</div>
      <div class="settings-note">${icon("shield", 16)}<span>用户注册的邮箱与验证状态见上方列表；由管理员创建的历史账号仍用用户名登录。成员权限保存后立即生效；删除或禁用账号会立刻注销其登录会话。</span></div>
    </div>
  </section>
  ${userDialogHtml()}`;
}

function syncUserPermissionControls() {
  const grid = document.getElementById("permission-grid");
  const role = document.getElementById("user-role-select")?.value;
  if (!grid) return;
  const admin = role === "admin";
  for (const checkbox of grid.querySelectorAll('input[type="checkbox"]')) {
    checkbox.disabled = admin;
    if (admin) checkbox.checked = true;
  }
  if (admin) return;
  const create = grid.querySelector('input[value="create"]');
  const jobs = grid.querySelector('input[value="jobs"]');
  if (create?.checked && jobs) jobs.checked = true;
  if (jobs && !jobs.checked && create) create.checked = false;
  const materials = grid.querySelector('input[value="materials"]');
  const cast = grid.querySelector('input[value="cast"]');
  if (materials?.checked && cast) cast.checked = true;
  if (cast && !cast.checked && materials) materials.checked = false;
}

function openUserDialog(id, focusPassword = false) {
  const dialog = document.getElementById("user-dialog");
  const form = document.getElementById("user-form");
  if (!dialog || !form) return;
  const user = id ? state.users.find((item) => item.id === id) : null;
  form.reset();
  document.getElementById("user-id")?.remove();
  const hidden = document.createElement("input");
  hidden.type = "hidden";
  hidden.id = "user-id";
  hidden.value = user?.id ?? "";
  form.prepend(hidden);
  document.getElementById("user-dialog-title").textContent = user ? "编辑用户" : "添加用户";
  document.getElementById("user-dialog-sub").textContent = user ? `@${user.username}` : "创建账号并分配可见菜单";
  const username = document.getElementById("user-username");
  username.value = user?.username ?? "";
  username.disabled = Boolean(user);
  document.getElementById("user-display").value = user?.displayName ?? "";
  const password = document.getElementById("user-password");
  password.value = "";
  password.required = !user;
  password.placeholder = user ? "留空则不修改密码" : "至少 8 位";
  document.getElementById("user-password-hint").textContent = user ? "留空则不修改" : "至少 8 位";
  document.getElementById("user-role-select").value = user?.role ?? "member";
  const roleSelect = document.getElementById("user-role-select");
  roleSelect.disabled = Boolean(user && state.user?.id === user.id);
  roleSelect.title = roleSelect.disabled ? "不能修改自己的角色" : "";
  const disabledToggle = document.getElementById("user-disabled");
  disabledToggle.checked = Boolean(user?.disabled);
  disabledToggle.disabled = Boolean(user && state.user?.id === user.id);
  disabledToggle.title = disabledToggle.disabled ? "不能禁用自己的账号" : "";
  const selected = new Set(
    user ? (user.role === "admin" ? MENU_KEYS : user.permissions) : ["create", "jobs"],
  );
  for (const checkbox of document.querySelectorAll('#permission-grid input[type="checkbox"]')) {
    checkbox.checked = selected.has(checkbox.value);
  }
  const error = document.getElementById("user-form-error");
  if (error) error.hidden = true;
  syncUserPermissionControls();
  if (user && focusPassword) {
    document.getElementById("user-dialog-title").textContent = "重置密码";
    document.getElementById("user-password-hint").textContent = "输入新密码后保存；该用户已登录的会话会立即失效";
  }
  dialog.showModal();
  if (user && focusPassword) password.focus();
  else (user ? document.getElementById("user-display") : username).focus();
}

function bindUserRowActions() {
  for (const button of view.querySelectorAll("[data-edit-user]")) {
    button.addEventListener("click", () => openUserDialog(button.dataset.editUser));
  }
  for (const button of view.querySelectorAll("[data-reset-user]")) {
    button.addEventListener("click", () => openUserDialog(button.dataset.resetUser, true));
  }
  for (const button of view.querySelectorAll("[data-delete-user]")) {
    button.addEventListener("click", () => {
      void deleteUser(button.dataset.deleteUser);
    });
  }
}

function bindUserManagement() {
  document.getElementById("add-user")?.addEventListener("click", () => openUserDialog());
  document.getElementById("user-role-select")?.addEventListener("change", syncUserPermissionControls);
  document.getElementById("permission-grid")?.addEventListener("change", syncUserPermissionControls);
  document.getElementById("close-user-dialog")?.addEventListener("click", () => {
    document.getElementById("user-dialog")?.close();
  });
  document.getElementById("cancel-user-dialog")?.addEventListener("click", () => {
    document.getElementById("user-dialog")?.close();
  });
  document.getElementById("user-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveUser();
  });
  const dialog = document.getElementById("user-dialog");
  dialog?.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  bindUserRowActions();
}

async function refreshUsers() {
  const data = await api("/api/users");
  state.users = data.users ?? [];
  const list = document.getElementById("user-list");
  if (list) {
    list.innerHTML = state.users.map(userRowHtml).join("");
    bindUserRowActions();
  }
}

async function saveUser() {
  const id = document.getElementById("user-id")?.value ?? "";
  const username = document.getElementById("user-username")?.value.trim() ?? "";
  const displayName = document.getElementById("user-display")?.value.trim() ?? "";
  const password = document.getElementById("user-password")?.value ?? "";
  const role = document.getElementById("user-role-select")?.value ?? "member";
  const disabled = document.getElementById("user-disabled")?.checked ?? false;
  const permissions =
    role === "admin"
      ? MENU_KEYS
      : [...document.querySelectorAll('#permission-grid input[type="checkbox"]:checked')].map(
          (checkbox) => checkbox.value,
        );
  const errorEl = document.getElementById("user-form-error");
  const button = document.getElementById("save-user");
  const fail = (message) => {
    if (errorEl) {
      errorEl.hidden = false;
      errorEl.textContent = message;
    }
  };
  if (errorEl) errorEl.hidden = true;
  if (!id && !/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    return fail("用户名需为 3-32 位字母、数字、下划线、点或短横线");
  }
  if (!id && password.length < 8) return fail("新用户密码至少需要 8 位");
  if (id && password && password.length < 8) return fail("新密码至少需要 8 位");
  if (button) {
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> 保存中…`;
  }
  try {
    const body = { displayName, role, permissions, disabled };
    if (password) body.password = password;
    let data;
    if (id) {
      data = await api(`/api/users/${id}`, { method: "PATCH", body });
    } else {
      data = await api("/api/users", { method: "POST", body: { ...body, username } });
    }
    if (id && state.user?.id === id && data.user) {
      state.user.displayName = data.user.displayName;
      applySession();
    }
    document.getElementById("user-dialog")?.close();
    toast(id ? "用户已更新" : "用户已添加", "success");
    await refreshUsers();
  } catch (error) {
    fail(error.message);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "保存";
    }
  }
}

async function deleteUser(id) {
  const user = state.users.find((item) => item.id === id);
  if (!user) return;
  if (!window.confirm(`确定删除用户「${user.displayName}」？该账号将立即失去访问权限。`)) return;
  try {
    await api(`/api/users/${id}`, { method: "DELETE" });
    toast("用户已删除", "success");
    await refreshUsers();
  } catch (error) {
    toast(error.message, "error");
  }
}

function platformCardHtml(platform, douyin) {
  if (!platform) return "";
  const mail = platform.mail ?? {};
  const registration = platform.registration ?? { enabled: false, allowedEmailDomains: [] };
  const app = platform.douyin ?? {};
  const redirectUri = app.effectiveRedirectUri ?? "";
  const mailReady = Boolean(mail.enabled && mail.host && mail.from);
  return `<section class="card settings-card" id="platform-settings-card">
    <div class="card-head">
      <div><div class="card-title">平台设置（仅管理员）</div><div class="card-sub">邮件通道、注册开关、部署公网地址与抖音应用凭证；影响所有用户</div></div>
      <span class="pill ${mailReady ? "pill-success" : "pill-warning"}">${mailReady ? "邮件已配置" : "邮件未配置"}</span>
    </div>
    <div class="card-body">
      <div class="settings-note">${icon("shield", 16)}<span>个人模型 API Key 由每个用户在「设置」里各自填写；这里只放平台级配置。SMTP 授权码只保存在本机 <span class="mono">data/settings.json</span>，不会回显、不会写日志。</span></div>
      <div class="field">
        <label for="platform-public-base-url">部署公网地址</label>
        <input class="input" id="platform-public-base-url" value="${attr(platform.server?.publicBaseUrl ?? "")}" placeholder="https://video.example.com" />
        <span class="hint">可选。填写后作为所有用户「公网素材地址」的默认值，用于把角色/道具图转成平台可访问的签名链接；个人仍可覆盖。</span>
      </div>

      <div class="settings-divider"></div>
      <div class="card-title">邮件通道（SMTP）</div>
      ${switchField("mail-enabled", "启用邮件通道", Boolean(mail.enabled), "注册验证码、找回密码都依赖它。没有可用通道时注册功能不可用。")}
      <div class="field-grid-3">
        <div class="field"><label for="mail-host">SMTP 服务器</label><input class="input" id="mail-host" value="${attr(mail.host ?? "")}" placeholder="smtp.example.com" /></div>
        ${numberField("mail-port", "端口", mail.port ?? 465, { min: 1, max: 65535 })}
        <div class="field"><label for="mail-encryption">加密方式</label>
          <select class="select" id="mail-encryption">
            <option value="ssl" ${mail.secure ? "selected" : ""}>SSL（465）</option>
            <option value="starttls" ${!mail.secure ? "selected" : ""}>STARTTLS（587）</option>
          </select>
          <span class="hint">465 用 SSL；587 用 STARTTLS；25 端口多数服务器不开放。</span>
        </div>
      </div>
      <div class="field-grid-2">
        <div class="field"><label for="mail-user">账号</label><input class="input" id="mail-user" value="${attr(mail.user ?? "")}" placeholder="noreply@example.com" autocomplete="off" /></div>
        <div class="field"><label for="mail-from">发件地址</label><input class="input" id="mail-from" value="${attr(mail.from ?? "")}" placeholder="留空使用账号地址" autocomplete="off" /></div>
      </div>
      ${secretField("mail-password", "SMTP 授权码 / 密码", { set: mail.passwordSet, hint: mail.passwordHint }, "授权码只保存在本机设置文件")}
      <div class="field"><label for="mail-from-name">发件人名称</label><input class="input" id="mail-from-name" value="${attr(mail.fromName ?? "")}" maxlength="60" /></div>
      <div class="test-row">
        <input class="input" id="mail-test-to" placeholder="收件邮箱，用于测试" style="max-width:260px" />
        <button class="btn btn-ghost btn-sm" type="button" id="mail-test-btn">发送测试邮件</button>
        <span class="test-result" id="mail-test-result">先保存再测试</span>
      </div>

      <div class="settings-divider"></div>
      <div class="card-title">注册</div>
      ${switchField("registration-enabled", "开放邮箱验证码注册", Boolean(registration.enabled), "关闭后只能由管理员创建账号。控制台走 HTTPS 时再开放注册，避免验证码在明文网络里被截获。")}
      <div class="field">
        <label for="registration-domains">允许注册的邮箱域名 <span class="optional">留空不限制</span></label>
        <input class="input" id="registration-domains" value="${attr((registration.allowedEmailDomains ?? []).join(", "))}" placeholder="example.com, company.cn" />
      </div>

      <div class="settings-divider"></div>
      <div class="card-title">抖音发布</div>
      <div class="field">
        <label for="douyin-mode">接入方式</label>
        <select class="select" id="douyin-mode">
          <option value="miniapp" ${app.mode === "miniapp" ? "selected" : ""}>个人号小程序投稿（人工确认发布）</option>
          <option value="open-platform" ${app.mode !== "miniapp" ? "selected" : ""}>开放平台应用（企业/网站应用，自动发布）</option>
        </select>
      </div>
      <div class="settings-note" id="douyin-miniapp-note" ${app.mode === "miniapp" ? "" : "hidden"}>${icon("info", 16)}<span>个人号小程序投稿：在抖音开放平台创建个人主体小程序，申请「短视频自主挂载」并绑定有效粉丝超过 500 的普通抖音号。成片先下载到手机相册，再在小程序里选择视频、由抖音发布器确认发布；不需要 client_key / client_secret。</span></div>
      <div id="douyin-credentials-fields" ${app.mode === "miniapp" ? "hidden" : ""}>
        <div class="field-grid-2">
          <div class="field"><label for="douyin-client-key">client_key</label><input class="input" id="douyin-client-key" value="${attr(app.clientKey ?? "")}" /></div>
          <div class="field"><label for="douyin-scope">scope</label><input class="input" id="douyin-scope" value="${attr(app.scope ?? "")}" /></div>
        </div>
        ${secretField("douyin-client-secret", "client_secret", { set: app.clientSecretSet, hint: app.clientSecretHint })}
      </div>
      <div id="douyin-open-platform-fields" ${app.mode === "miniapp" ? "hidden" : ""}>
        <div class="field-grid-2">
          <div class="field"><label for="douyin-redirect-uri">回调地址 <span class="optional">留空使用默认</span></label><input class="input" id="douyin-redirect-uri" value="${attr(app.redirectUri ?? "")}" placeholder="${attr(redirectUri)}" /></div>
          <div class="field"><label for="douyin-api-base">接口地址</label><input class="input" id="douyin-api-base" value="${attr(app.apiBaseUrl ?? "")}" /></div>
        </div>
        <div class="settings-note">${icon("shield", 16)}<span>当前生效回调地址：<span class="mono">${esc(redirectUri)}</span>。授权令牌按用户保存；管理员配置的应用凭证对所有用户生效。</span></div>
      </div>
      <div class="test-row">
        <button class="btn btn-ghost btn-sm" type="button" data-test="douyin">测试发布配置</button>
        <span class="test-result" id="test-douyin-result">测试使用已保存的配置</span>
        ${app.mode !== "miniapp" && douyin?.configured ? `<button class="btn btn-ghost btn-sm" type="button" id="settings-connect-douyin">${icon("external", 15)} ${douyin.authorized ? "重新授权" : "授权抖音"}</button>` : ""}
        ${app.mode !== "miniapp" && douyin?.authorized ? `<button class="btn btn-danger btn-sm" type="button" id="settings-disconnect-douyin">断开连接</button>` : ""}
      </div>

      <div class="settings-note" id="platform-save-hint">${icon("info", 16)}<span>邮件通道、注册开关与抖音凭证随页面底部「保存设置」一起保存，保存后立即生效。</span></div>
    </div>
  </section>`;
}

function platformReadonlyCardHtml() {
  return `<section class="card settings-card">
    <div class="card-head"><div><div class="card-title">平台设置</div><div class="card-sub">邮件通道、注册开关与抖音应用凭证由管理员统一配置</div></div></div>
    <div class="card-body"><div class="settings-note">${icon("info", 16)}<span>如需开通邮箱注册或调整抖音发布配置，请联系管理员。</span></div></div>
  </section>`;
}

function collectPlatformSettings() {
  const value = (id) => document.getElementById(id)?.value ?? "";
  const checked = (id) => Boolean(document.getElementById(id)?.checked);
  const secret = (id) => {
    const clear = document.getElementById(`${id}-clear`);
    if (clear?.checked) return null;
    const raw = value(id).trim();
    return raw ? raw : undefined;
  };
  const encrypted = value("mail-encryption") === "ssl";
  const mail = {
    enabled: checked("mail-enabled"),
    host: value("mail-host").trim(),
    port: Number(value("mail-port")),
    secure: encrypted,
    starttls: !encrypted,
    user: value("mail-user").trim(),
    from: value("mail-from").trim(),
    fromName: value("mail-from-name").trim(),
  };
  const password = secret("mail-password");
  if (password !== undefined) mail.password = password;
  const douyin = {
    mode: value("douyin-mode") || "open-platform",
    clientKey: value("douyin-client-key").trim(),
    scope: value("douyin-scope").trim(),
    redirectUri: value("douyin-redirect-uri").trim(),
    apiBaseUrl: value("douyin-api-base").trim(),
  };
  const clientSecret = secret("douyin-client-secret");
  if (clientSecret !== undefined) douyin.clientSecret = clientSecret;
  return {
    server: { publicBaseUrl: value("platform-public-base-url").trim() },
    mail,
    registration: {
      enabled: checked("registration-enabled"),
      allowedEmailDomains: value("registration-domains")
        .split(/[,;\s]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    },
    douyin,
  };
}

async function sendMailTest() {
  const button = document.getElementById("mail-test-btn");
  const result = document.getElementById("mail-test-result");
  const to = (document.getElementById("mail-test-to")?.value ?? "").trim();
  if (!button || !result) return;
  if (!to) {
    result.textContent = "请先填写收件邮箱";
    result.className = "test-result fail";
    return;
  }
  button.disabled = true;
  result.textContent = "发送中…";
  result.className = "test-result";
  try {
    await api("/api/settings/mail/test", { method: "POST", body: { to } });
    result.textContent = "SMTP 已受理并返回成功，请检查收件箱";
    result.className = "test-result ok";
  } catch (error) {
    result.textContent = `发送失败：${error.message}`;
    result.className = "test-result fail";
  } finally {
    button.disabled = false;
  }
}

function bindPlatformSettings() {
  document.getElementById("mail-test-btn")?.addEventListener("click", () => {
    void sendMailTest();
  });
  const modeSelect = document.getElementById("douyin-mode");
  const syncDouyinMode = () => {
    const miniapp = (modeSelect?.value ?? "open-platform") === "miniapp";
    const note = document.getElementById("douyin-miniapp-note");
    const credentials = document.getElementById("douyin-credentials-fields");
    const openFields = document.getElementById("douyin-open-platform-fields");
    if (note) note.hidden = !miniapp;
    if (credentials) credentials.hidden = miniapp;
    if (openFields) openFields.hidden = miniapp;
    const connect = document.getElementById("settings-connect-douyin");
    const disconnect = document.getElementById("settings-disconnect-douyin");
    if (connect) connect.hidden = miniapp;
    if (disconnect) disconnect.hidden = miniapp;
  };
  modeSelect?.addEventListener("change", syncDouyinMode);
  syncDouyinMode();
  document.getElementById("settings-connect-douyin")?.addEventListener("click", () => {
    void connectDouyin();
  });
  document.getElementById("settings-disconnect-douyin")?.addEventListener("click", () => {
    void disconnectDouyin();
  });
}

async function renderAccount() {
  setPage("账号", "账号");
  const user = state.user ?? {};
  const identity = user.email
    ? `${esc(user.email)}${user.emailVerified ? "" : "（邮箱未验证）"}`
    : `@${esc(user.username ?? "")}`;
  view.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">Account</p>
      <h2>账号</h2>
      <p>当前登录 ${identity}。修改密码需要先验证当前密码；忘记密码可以在登录页用邮箱验证码重置。</p>
    </section>
    <div class="settings-layout">
      ${accountCardHtml()}
    </div>`;
  bindAccountCard();
}

async function renderSettings() {
  setPage("设置", "设置");
  view.innerHTML = loadingView("正在读取设置…");
  const isAdmin = state.user?.role === "admin";
  const [settingsData, douyin, usersData, platformData] = await Promise.all([
    api("/api/settings"),
    api("/api/douyin/status").catch(() => null),
    isAdmin ? api("/api/users") : Promise.resolve({ users: [] }),
    isAdmin ? api("/api/settings/platform").catch(() => null) : Promise.resolve(null),
  ]);
  if (state.route.name !== "settings") return;
  const s = settingsData.settings;
  const platform = platformData?.settings ?? null;
  state.settings = s;
  state.platformSettings = platform;
  state.douyin = douyin;
  state.users = usersData.users ?? [];
  updateModelPill();
  const voiceCatalog = await loadVoiceCatalog(false, s.tts.provider, s.tts.model);
  const redirectUri = platform?.douyin?.effectiveRedirectUri ?? "";
  const videoChannels = s.videoGenChannels ?? [];
  const activeVideoChannel =
    videoChannels.find((item) => item.channel === s.videoGen.channel) ?? videoChannels[0];
  const videoModelOptions = activeVideoChannel?.models ?? [];
  const activeVideoModel =
    videoModelOptions.find((item) => item.id === s.videoGen.model) ?? videoModelOptions[0];
  const imageGenModels = s.imageGenModels ?? [];
  const activeImageModel = imageGenModels.find((item) => item.id === s.imageGen.model);
  const customImageModel =
    s.imageGen.model && !activeImageModel ? s.imageGen.model : "";

  view.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">Settings</p>
      <h2>设置</h2>
      <p>配置你自己的脚本模型、AI 画面、AI 角色图、口型同步与配音参数；保存后对新任务生效，正在运行的任务使用创建时的配置。您可以点击 <a class="settings-register-link" href="https://one.airongce.com" target="_blank" rel="noopener noreferrer">one.airongce.com</a>，注册后获取 API-KEY。${isAdmin ? "邮件通道、注册开关与抖音应用凭证在下方「平台设置」里统一配置。" : ""}</p>
    </section>

    <div class="studio-row card one-bar"><strong>ONE 统一配置</strong>
      <input type="password" autocomplete="off" class="input" id="one-shared" placeholder="当前账号的 ONE API Key">
      <button type="button" class="btn btn-primary" id="one-apply">校验并应用到四个渠道</button>
      <span class="hint">口型同步沿用原有独立配置</span></div>
    <div class="settings-layout">
      <section class="card settings-card">
        <div class="card-head">
          <div><div class="card-title">脚本模型</div><div class="card-sub">AIRONGCE 聚合平台生成分镜、口播和画面关键词；只需填 API Key，模型可在线获取，其余参数默认</div></div>
          <span class="pill pill-soft">AIRONGCE</span>
        </div>
        <div class="card-body">
          <div class="field-grid-2">
            <div class="field">
              <label for="script-model">模型</label>
              <div class="input-with-action">
                <select class="select" id="script-model">
                  ${s.script.model ? options([[s.script.model, s.script.model]], s.script.model) : `<option value="">填好 Key 后获取模型</option>`}
                </select>
                <button class="btn btn-ghost btn-sm" type="button" id="script-model-fetch">获取模型</button>
              </div>
              <span class="hint" id="script-model-hint">${s.script.apiKeySet ? "点「获取模型」从 AIRONGCE 在线刷新，当前模型会保留" : "先填下面的 API Key，再点「获取模型」从 AIRONGCE 读取可用模型"}</span>
            </div>
            ${secretField("script-api-key", "API Key", { set: s.script.apiKeySet, hint: s.script.apiKeyHint }, "在 AIRONGCE 控制台「令牌管理」创建，分组选 default；地址与接口协议由 AIRONGCE 自动配置")}
          </div>
          <div class="field-grid-3">
            ${numberField("script-temperature", "温度（默认即可）", s.script.temperature, { min: 0, max: 2, step: 0.1 })}
            ${numberField("script-duration", "目标时长（秒）", s.script.targetDurationSec, { min: 5, max: 600 })}
            ${numberField("script-segments", "分镜数量", s.script.maxSegments, { min: 1, max: 120 })}
          </div>
          ${switchField("script-fallback", "AIRONGCE 调用失败时回退离线模板", s.script.fallbackToOffline)}
          <div class="test-row">
            <button class="btn btn-ghost btn-sm" type="button" data-test="script">测试脚本模型</button>
            <span class="test-result" id="test-script-result">测试使用已保存的配置</span>
          </div>
        </div>
      </section>

      <section class="card settings-card">
        <div class="card-head">
          <div><div class="card-title">AI 画面生成</div><div class="card-sub">固定使用 AIRONGCE；只需填写 API Key 并选择模型，其余参数自动保持一致</div></div>
          <span class="pill ${s.videoGen.provider === "http" ? "pill-brand" : "pill-soft"}">${s.videoGen.provider === "http" ? (s.videoGen.apiKeySet ? "已启用" : "待填 API Key") : "未启用"}</span>
        </div>
        <div class="card-body">
          <div class="settings-note">${icon("info", 16)}<span><strong>只需填写 AIRONGCE API 令牌并选择模型</strong>：接口地址、协议、提交/查询路径、轮询与超时参数全部固定，不再显示其他模型渠道。<strong>Seedance Mini 单张分镜首帧可直接上传，其他参考图需要公网 HTTPS 地址</strong>：通过公网域名/IP 访问本控制台时会自动识别地址，把本地角色/道具图转成带令牌的只读链接；也可在下方手动填写公网素材地址。没有 Key 时任务会在本地预检阶段报错，不会发起付费请求。</span></div>
          <div class="field-grid-2">
            <div class="field">
              <label>模型渠道</label>
              <input class="input" id="videogen-channel-display" value="AIRONGCE · Seedance / H3" readonly />
              <input type="hidden" id="videogen-channel" value="airongce-seedance" />
              <span class="hint" id="videogen-channel-hint">${esc(activeVideoChannel?.description ?? "AIRONGCE 地址、协议和路径固定，无需填写。")}</span>
            </div>
            <div class="field">
              <label>自动生成参数</label>
              <span class="hint" id="videogen-auto-hint">模型、路径、轮询与超时参数按 AIRONGCE 自动生成，保持默认即可。</span>
            </div>
          </div>
          <div id="videogen-key-wrap">
            ${secretField("videogen-api-key", "API Key（只需填这一项）", { set: s.videoGen.apiKeySet, hint: s.videoGen.apiKeyHint }, "只填 AIRONGCE API 令牌；其余参数由渠道自动生成")}
          </div>
          <div class="field-grid-3" id="videogen-auto-fields" ${activeVideoChannel?.fields ? "" : "hidden"}>
            <div class="field" id="videogen-model-select-wrap" ${videoModelOptions.length ? "" : "hidden"}>
              <label for="videogen-channel-model">模型（可切换）</label>
              <select class="select" id="videogen-channel-model">
                ${videoModelOptions.map((item) => `<option value="${attr(item.id)}" ${item.id === activeVideoModel?.id ? "selected" : ""}>${esc(item.label)}</option>`).join("")}
              </select>
              <span class="hint" id="videogen-model-hint">${esc(activeVideoModel?.hint ?? "")}</span>
            </div>
            <div class="field" id="videogen-model-readonly-wrap" ${videoModelOptions.length ? "hidden" : ""}>
              <label>模型（自动）</label><input class="input" id="videogen-auto-model" readonly />
            </div>
            <div class="field" id="videogen-resolution-wrap" hidden>
              <label for="videogen-resolution">分辨率（自动，可修改）</label>
              <select class="select" id="videogen-resolution"></select>
              <span class="hint" id="videogen-resolution-hint"></span>
            </div>
            <div class="field" id="videogen-ratio-wrap" hidden>
              <label for="videogen-ratio">画面比例（自动，可修改）</label>
              <select class="select" id="videogen-ratio"></select>
              <span class="hint" id="videogen-ratio-hint"></span>
            </div>
            <div class="field" id="videogen-auto-base-wrap">
              <label for="videogen-auto-base-url">接口地址（自动，可修改）</label>
              <input class="input" id="videogen-auto-base-url" placeholder="https://one.airongce.com/" />
              <span class="hint">默认按渠道自动生成，可手动覆盖为自建网关地址。</span>
            </div>
            <div class="field" id="videogen-auto-protocol-wrap">
              <label for="videogen-auto-protocol">接口协议（自动，可修改）</label>
              <select class="select" id="videogen-auto-protocol">
                ${options(VIDEO_PROTOCOL_OPTIONS, s.videoGen.protocol ?? "auto")}
              </select>
              <span class="hint">默认按渠道自动选择，可手动切换后保存。</span>
            </div>
            <div class="field" id="videogen-auto-submit-wrap"><label>提交路径（自动）</label><input class="input" id="videogen-auto-submit-path" readonly /></div>
            <div class="field" id="videogen-auto-poll-wrap"><label>查询路径（自动）</label><input class="input" id="videogen-auto-poll-path" readonly /></div>
            <div class="field" id="videogen-auto-timing-wrap"><label>轮询 / 超时（自动）</label><input class="input" id="videogen-auto-timing" readonly /></div>
          </div>
          <span class="hint" id="videogen-auto-result-hint"></span>
          <span class="hint" id="videogen-airongce-auto-note" hidden>AIRONGCE 的接口地址、协议和提交/查询路径已固定，无需填写；只需选择模型，必要时调整分辨率/比例即可。</span>
          <div class="field" id="videogen-public-base-wrap" ${activeVideoChannel?.referenceImagesSupported === false ? "" : "hidden"}>
            <label for="videogen-public-base-url">公网素材地址 <span class="optional">通常不用填</span></label>
            <input class="input" id="videogen-public-base-url" value="${attr(s.videoGen.publicBaseUrl ?? "")}" placeholder="https://video.example.com" />
            <span class="hint">多图独立参考需要公网图片（AIRONGCE 必须是 HTTPS）。通过公网域名/IP 访问本控制台时会自动使用当前地址，一般不用填；填了则优先使用这里配置的地址。仅本机访问时，ONE Mini 可使用本地角色首帧，多人图会合并。其他 ONE 模型缺少 HTTPS 角色图时将暂停生成。</span>
          </div>
          <div id="videogen-advanced" ${activeVideoChannel?.channel === "custom" ? "" : "hidden"}>
            <div class="field-grid-3">
              <div class="field">
                <label for="videogen-provider">供应商</label>
                <select class="select" id="videogen-provider">
                  ${options([["none", "不使用"], ["http", "HTTP 文生/图生视频接口"]], s.videoGen.provider)}
                </select>
              </div>
              <div class="field">
                <label for="videogen-model">模型</label>
                <input class="input" id="videogen-model" value="${attr(s.videoGen.model)}" placeholder="video-gen-1" />
              </div>
              <div class="field">
                <label for="videogen-edit-model">局部编辑模型</label>
                <input class="input" id="videogen-edit-model" value="${attr(s.videoGen.editModel)}" placeholder="wan2.7-videoedit" />
                <span class="hint">成片详情里的「局部修改」用这个模型；仅阿里百炼渠道支持。</span>
              </div>
              <div class="field">
                <label for="videogen-base-url">接口地址</label>
                <input class="input" id="videogen-base-url" value="${attr(s.videoGen.baseUrl)}" placeholder="https://api.example.com" />
              </div>
            </div>
            <div class="field-grid-3">
              <div class="field">
                <label for="videogen-submit-path">提交路径</label>
                <input class="input" id="videogen-submit-path" value="${attr(s.videoGen.submitPath)}" />
              </div>
              <div class="field">
                <label for="videogen-poll-path">查询路径模板</label>
                <input class="input" id="videogen-poll-path" value="${attr(s.videoGen.pollPath)}" />
              </div>
              <div class="field">
                <label for="videogen-protocol">接口协议</label>
                <select class="select" id="videogen-protocol">
                  ${options(VIDEO_PROTOCOL_OPTIONS, s.videoGen.protocol ?? "auto")}
                </select>
                <div class="field-hint">服务地址或提交路径是阿里百炼时默认按异步接口发送；One API Lumi Seedance 会用 <code>content[]</code>（文字 + 公网图片）提交，并轮询 <code>content.video_url</code>；AIRONGCE 用扁平的 <code>images</code>/<code>first_frame_url</code> 提交，完成后从 <code>/v1/videos/{id}/content</code> 下载。</div>
              </div>
            </div>
            <div class="field-grid-3">
              ${numberField("videogen-poll-interval", "轮询间隔（毫秒）", s.videoGen.pollIntervalMs, { min: 200, max: 60000, step: 100 })}
              ${numberField("videogen-timeout", "超时（毫秒）", s.videoGen.timeoutMs, { min: 5000, max: 1800000, step: 1000 })}
              ${numberField("videogen-clip-duration", "单段时长（秒）", s.videoGen.clipDurationSec, { min: 2, max: 60 })}
            </div>
            <div class="field">
              <label for="videogen-result-path">视频地址字段 <span class="optional">可选，留空自动识别</span></label>
              <input class="input" id="videogen-result-path" value="${attr(s.videoGen.resultPath ?? "")}" placeholder="例如 data.output.video_url" />
              <span class="hint">自动兼容 video_url / url / output / data.* 等常见字段；聚合平台结构特殊时再填点号路径，取不到会自动回退</span>
            </div>
          </div>
          ${switchField("videogen-fallback", "生成失败时回退素材库", s.videoGen.fallbackToMaterials)}
          <div class="test-generator">
            <div class="field-grid-2">
              <div class="field">
                <label for="videogen-test-prompt">测试描述 <span class="optional">留空使用默认</span></label>
                <textarea class="textarea" id="videogen-test-prompt" rows="2" maxlength="500" placeholder="例如：一只橘猫在窗台上看雨，电影感，近景"></textarea>
              </div>
              <div class="field">
                <label for="videogen-test-duration">测试时长</label>
                <select class="select" id="videogen-test-duration">
                  <option value="3">3 秒</option>
                  <option value="5" selected>5 秒</option>
                </select>
              </div>
            </div>
            <div class="test-row">
              <button class="btn btn-ghost btn-sm" type="button" data-test="videogen">生成测试视频</button>
              <span class="test-result" id="test-videogen-result">测试使用已保存的配置，会真实生成视频并可能消耗额度；未完成时会复用同一任务继续查询</span>
            </div>
            <div class="test-row test-task-row">
              <input class="input test-task-input" id="videogen-test-task" placeholder="已有任务 ID（可选）：只取回该任务的视频，不重新生成" />
              <button class="btn btn-ghost btn-sm" type="button" data-resume="videogen">取回视频</button>
            </div>
            <div id="test-videogen-preview"></div>
          </div>
        </div>
      </section>

      <section class="card settings-card">
        <div class="card-head">
          <div><div class="card-title">AI 角色图生成</div><div class="card-sub">固定使用 AIRONGCE；只需填写 API Key 并从在线列表选择模型，其余参数默认</div></div>
          <span class="pill ${s.imageGen.provider === "airongce" && s.imageGen.apiKeySet ? "pill-brand" : "pill-soft"}">${s.imageGen.provider === "airongce" ? (s.imageGen.apiKeySet ? "已启用" : "待填 Key") : "待切换"}</span>
        </div>
        <div class="card-body">
          <div class="settings-note">${icon("info", 16)}<span><strong>供应商固定为 AIRONGCE</strong>：接口地址、尺寸、计费和请求格式都由平台自动配置，列表里只保留当前令牌可用的图片模型。第一次使用先填 AIRONGCE API Key，再点「获取模型」在线读取；选中模型后点「保存设置」即可在角色库生成参考图。</span></div>
          <div class="field">
            <label for="imagegen-model">模型（可获取后选择）</label>
            <div class="test-row">
              <select class="select" id="imagegen-model">
                ${imageGenModels.map((item) => `<option value="${attr(item.id)}" ${item.id === activeImageModel?.id ? "selected" : ""}>${esc(item.label)}</option>`).join("")}
                ${customImageModel ? `<option value="${attr(customImageModel)}" selected>${esc(customImageModel)}（自定义）</option>` : ""}
              </select>
              <button class="btn btn-ghost btn-sm" type="button" id="imagegen-model-fetch">获取模型</button>
            </div>
            <span class="hint" id="imagegen-model-hint">${esc(activeImageModel?.hint ?? "选一个 AIRONGCE 图片模型；参数由平台自动配置。")}</span>
            <span class="hint" id="imagegen-model-fetch-hint">${s.imageGen.apiKeySet ? "点「获取模型」从 AIRONGCE 在线刷新，当前模型会保留" : "先填下面的 API Key，再点「获取模型」从 AIRONGCE 读取可用图片模型"}</span>
          </div>
          ${secretField("imagegen-api-key", "AIRONGCE API Key", { set: s.imageGen.apiKeySet, hint: s.imageGen.provider === "airongce" ? s.imageGen.apiKeyHint : "已保存的旧百炼 Key 不会用于 AIRONGCE，请重新填写" }, "只填 AIRONGCE API 令牌；地址、尺寸等参数自动保持一致")}
          <div class="test-row">
            <button class="btn btn-ghost btn-sm" type="button" data-test="imagegen">测试连接</button>
            <span class="test-result" id="test-imagegen-result">测试使用已保存的配置，会真实生成一张 1K 测试图并可能消耗额度</span>
          </div>
        </div>
      </section>

      <section class="card settings-card">
        <div class="card-head">
          <div><div class="card-title">视频与字幕</div><div class="card-sub">输出画幅、编码与字幕样式</div></div>
        </div>
        <div class="card-body">
          <div class="field-grid-2">
            ${numberField("video-width", "宽度", s.video.width, { min: 160, max: 7680 })}
            ${numberField("video-height", "高度", s.video.height, { min: 160, max: 7680 })}
            ${numberField("video-fps", "帧率", s.video.fps, { min: 10, max: 60 })}
            ${numberField("video-crf", "CRF（越小越清晰）", s.video.crf, { min: 0, max: 51 })}
          </div>
          ${switchField("subtitles-enabled", "烧录字幕", s.subtitles.enabled)}
          <div class="field-grid-3">
            <div class="field">
              <label for="subtitle-font">字体</label>
              <input class="input" id="subtitle-font" value="${attr(s.subtitles.fontFamily)}" />
            </div>
            ${numberField("subtitle-size", "字号", s.subtitles.fontSize, { min: 12, max: 160 })}
            ${numberField("subtitle-margin", "底部边距", s.subtitles.marginV, { min: 0, max: 2000 })}
            ${numberField("subtitle-chars", "每行字数", s.subtitles.maxCharsPerLine, { min: 4, max: 60 })}
            ${numberField("subtitle-lines", "最多行数", s.subtitles.maxLines, { min: 1, max: 4 })}
          </div>
        </div>
      </section>

      <section class="card settings-card">
        <div class="card-head">
          <div><div class="card-title">素材匹配</div><div class="card-sub">关键词没有命中时的兜底策略</div></div>
        </div>
        <div class="card-body">
          ${switchField("materials-unmatched", "没有关键词命中时使用任意未使用素材", s.materials.allowUnmatched, "关闭时使用渐变背景，避免硬塞无关素材")}
        </div>
      </section>

      <section class="card settings-card">
        <div class="card-head">
          <div><div class="card-title">口型同步（对白） <span class="optional">可不启用</span></div><div class="card-sub">可选模块：分镜渲染后把人物口型对齐到台词音轨，不启用时完全跳过</div></div>
          <span class="pill ${s.lipsync.enabled && s.lipsync.provider === "dashscope" ? "pill-brand" : "pill-soft"}">${s.lipsync.enabled && s.lipsync.provider === "dashscope" ? "已启用" : "未启用"}</span>
        </div>
        <div class="card-body">
          ${switchField("lipsync-enabled", "启用口型同步（对白）", s.lipsync.enabled, "关闭后成片阶段不调用口型校验；开启则沿用下面的供应商与参数")}
          <div class="settings-note">${icon("info", 16)}<span>默认接<strong>阿里云百炼 VideoRetalk</strong>（<code>videoretalk</code>）：提交人物视频 + 人声音频，返回口型对齐的新视频。只支持<strong>华北 2（北京）</strong>地域，必须使用该地域的 API Key；视频/音频需 2–120 秒、视频边长 640–2048、画面是人物正面近景。程序会先把本地文件上传到百炼临时存储（48 小时有效），再提交异步任务并轮询，成片按秒计费（0.08 元/秒）。只在同时满足「对话模式 + 分镜有台词 + 出现角色」时才调用。</span></div>
          <div class="field-grid-3">
            <div class="field">
              <label for="lipsync-provider">供应商</label>
              <select class="select" id="lipsync-provider">
                ${options([["none", "不使用"], ["dashscope", "阿里百炼 VideoRetalk"]], s.lipsync.provider)}
              </select>
            </div>
            <div class="field">
              <label for="lipsync-model">模型</label>
              <input class="input" id="lipsync-model" value="${attr(s.lipsync.model)}" placeholder="videoretalk" />
            </div>
            <div class="field">
              <label for="lipsync-base-url">接口地址</label>
              <input class="input" id="lipsync-base-url" value="${attr(s.lipsync.baseUrl)}" placeholder="https://dashscope.aliyuncs.com" />
            </div>
          </div>
          ${secretField("lipsync-api-key", "百炼 API Key（北京地域）", { set: s.lipsync.apiKeySet, hint: s.lipsync.apiKeyHint })}
          <div class="field-grid-2">
            ${numberField("lipsync-poll-interval", "轮询间隔（毫秒）", s.lipsync.pollIntervalMs, { min: 1000, max: 60000, step: 1000 })}
            ${numberField("lipsync-timeout", "超时（毫秒）", s.lipsync.timeoutMs, { min: 30000, max: 3600000, step: 10000 })}
          </div>
          ${switchField("lipsync-fallback", "口型失败时保留未对口型片段", s.lipsync.fallbackToUnsynced)}
        </div>
      </section>

      <section class="card settings-card">
        <div class="card-head">
          <div><div class="card-title">配音 <span class="optional">可不启用</span></div><div class="card-sub">Edge TTS 免费无需密钥；也支持 OpenAI 兼容、ElevenLabs、AIRONGCE 声音大模型与阿里百炼（qwen-tts / qwen3-tts-flash / CosyVoice / MiniMax，含声音复刻音色）</div></div>
          <span class="pill ${s.tts.enabled ? "pill-soft" : "pill-brand"}">${s.tts.enabled ? esc(s.tts.provider === "airongce" ? "AIRONGCE 声音大模型" : s.tts.provider) : "已关闭，画面模型出声"}</span>
        </div>
        <div class="card-body">
          ${switchField("tts-enabled", "启用配音模块", s.tts.enabled, "启用后按下面的供应商合成配音；关闭后不调用配音模型，改由 AI 画面模型根据分镜台词直接生成同期声（画面模型需支持音频，否则成片没有台词声）")}
          <div class="settings-note" id="tts-airongce-note" ${s.tts.provider === "airongce" ? "" : "hidden"}>
            ${icon("info", 16)}<span><strong>AIRONGCE 声音大模型已内置</strong>：接口固定为 <code>https://one.airongce.com/v1/audio/speech</code>，只需填 API Key，再选模型和音色；模型、音色可直接用默认值。</span>
          </div>
          <div class="field-grid-3">
            <div class="field">
              <label for="tts-provider">供应商</label>
              <select class="select" id="tts-provider">
                ${options([["edge", "Edge TTS（免费）"], ["openai", "OpenAI 兼容 /audio/speech"], ["elevenlabs", "ElevenLabs（自然表演）"], ["airongce", "AIRONGCE 声音大模型"], ["bailian", "阿里百炼（qwen-tts / CosyVoice / MiniMax）"], ["silent", "静音占位"]], s.tts.provider)}
              </select>
            </div>
            <div class="field">
              <label for="tts-voice">音色</label>
              <input class="input" id="tts-voice" list="tts-voice-options" value="${attr(s.tts.voice)}" />
              <datalist id="tts-voice-options">
                ${voiceCatalog.voices.map((item) => `<option value="${attr(item.value)}">${esc(item.label)}</option>`).join("")}
              </datalist>
              <span class="hint" id="tts-voice-hint">${esc(voiceCatalog.hint)}</span>
            </div>
            ${numberField("tts-rate", "语速", s.tts.rate, { min: 0.5, max: 2, step: 0.1 })}
          </div>
          <div class="field-grid-3">
            <div class="field" id="tts-base-url-field" ${s.tts.provider === "airongce" ? "hidden" : ""}>
              <label for="tts-base-url">接口地址</label>
              <input class="input" id="tts-base-url" value="${attr(s.tts.baseUrl)}" placeholder="https://api.openai.com/v1" />
              <span class="hint">阿里百炼填 https://dashscope.aliyuncs.com、专属工作空间地址或完整接口地址（.../multimodal-generation/generation）均可</span>
            </div>
            <div class="field" id="tts-model-field" ${s.tts.provider === "airongce" ? "hidden" : ""}>
              <label for="tts-model">模型</label>
              <input class="input" id="tts-model" value="${attr(s.tts.model)}" placeholder="tts-1 / qwen-tts / qwen3-tts-flash / MiniMax/speech-2.8-hd" />
            </div>
            <div class="field" id="tts-airongce-model-field" ${s.tts.provider === "airongce" ? "" : "hidden"}>
              <label for="tts-airongce-model">AIRONGCE 模型</label>
              <select class="select" id="tts-airongce-model">
                ${options(AIRONGCE_TTS_MODELS, s.tts.model)}
              </select>
              <span class="hint">默认 Plus，音质优先；Flash 延迟低。中文/英文按文本自动识别。</span>
            </div>
            <div class="field">
              <label for="tts-fallback">失败处理</label>
              <select class="select" id="tts-fallback">
                ${options([["silent", "回退静音占位"], ["error", "中断任务"]], s.tts.fallback)}
              </select>
            </div>
          </div>
          ${secretField("tts-api-key", "TTS API Key", { set: s.tts.apiKeySet, hint: s.tts.apiKeyHint }, s.tts.provider === "airongce" ? "只填 AIRONGCE API 令牌；地址和接口由平台固定" : "")}
          ${switchField("tts-cache", "缓存配音结果", s.tts.cache)}
          <div class="test-row">
            <button class="btn btn-ghost btn-sm" type="button" data-test="tts">测试配音</button>
            <span class="test-result" id="test-tts-result">测试使用已保存的配置</span>
          </div>
        </div>
      </section>

      ${isAdmin && platform ? platformCardHtml(platform, douyin) : platformReadonlyCardHtml()}

      ${isAdmin ? usersCardHtml() : ""}

      <div class="save-bar">
        <span class="save-state" id="save-state">修改后点击保存；新任务生效</span>
        <button class="btn btn-primary" id="save-settings" type="button">保存设置</button>
      </div>
    </div>`;

  const markDirty = (event) => {
    if (event?.target?.closest?.("#user-dialog")) return;
    if (event?.target?.closest?.(".test-generator")) return;
    const stateEl = document.getElementById("save-state");
    if (stateEl) stateEl.textContent = "有未保存的修改";
  };
  view.oninput = markDirty;
  view.onchange = markDirty;

  const refreshVoiceOptions = async () => {
    const provider = document.getElementById("tts-provider")?.value ?? s.tts.provider;
    const model = document.getElementById("tts-model")?.value ?? s.tts.model;
    const next = await loadVoiceCatalog(true, provider, model);
    const datalist = document.getElementById("tts-voice-options");
    if (datalist) {
      datalist.innerHTML = next.voices
        .map((item) => `<option value="${attr(item.value)}">${esc(item.label)}</option>`)
        .join("");
    }
    const hint = document.getElementById("tts-voice-hint");
    if (hint) hint.textContent = next.hint;
  };
  // AIRONGCE 声音大模型：地址固定、模型用下拉；用户只填 Key。切回其他供应商时恢复手填。
  const syncTtsProvider = ({ reset = false } = {}) => {
    const provider = document.getElementById("tts-provider")?.value ?? s.tts.provider;
    const isAir = provider === "airongce";
    const baseField = document.getElementById("tts-base-url-field");
    const modelField = document.getElementById("tts-model-field");
    const airField = document.getElementById("tts-airongce-model-field");
    const note = document.getElementById("tts-airongce-note");
    if (baseField) baseField.hidden = isAir;
    if (modelField) modelField.hidden = isAir;
    if (airField) airField.hidden = !isAir;
    if (note) note.hidden = !isAir;
    const baseInput = document.getElementById("tts-base-url");
    const modelInput = document.getElementById("tts-model");
    if (!isAir) {
      // 离开 AIRONGCE 时恢复原地址/模型，避免把其他供应商的 Key 发到 AIRONGCE。
      if (baseInput && baseInput.dataset.previousBase !== undefined) {
        baseInput.value = baseInput.dataset.previousBase;
        delete baseInput.dataset.previousBase;
      }
      if (modelInput && modelInput.dataset.previousModel !== undefined) {
        modelInput.value = modelInput.dataset.previousModel || "tts-1";
        delete modelInput.dataset.previousModel;
      }
      const voice = document.getElementById("tts-voice");
      if (voice && AIRONGCE_TTS_VOICES.some(([value]) => value === voice.value)) voice.value = "";
      return;
    }
    if (baseInput) {
      if (!baseInput.dataset.previousBase) {
        const current = baseInput.value.trim();
        baseInput.dataset.previousBase = current === AIRONGCE_TTS_BASE_URL ? "" : current;
      }
      baseInput.value = AIRONGCE_TTS_BASE_URL;
    }
    if (modelInput && !modelInput.dataset.previousModel) {
      const current = modelInput.value.trim();
      modelInput.dataset.previousModel = current === AIRONGCE_TTS_MODELS[0][0] ? "" : current;
    }
    const select = document.getElementById("tts-airongce-model");
    if (!modelInput || !select) return;
    const preferred = reset ? AIRONGCE_TTS_MODELS[0][0] : modelInput.value.trim() || AIRONGCE_TTS_MODELS[0][0];
    if (![...select.options].some((option) => option.value === preferred)) {
      const option = document.createElement("option");
      option.value = preferred;
      option.textContent = `${preferred}（当前）`;
      select.append(option);
    }
    select.value = preferred;
    modelInput.value = preferred;
    const voice = document.getElementById("tts-voice");
    if (reset && voice) voice.value = AIRONGCE_TTS_VOICES[0][0];
  };
  document.getElementById("tts-provider")?.addEventListener("change", () => {
    syncTtsProvider({ reset: true });
    void refreshVoiceOptions();
  });
  document.getElementById("tts-model")?.addEventListener("change", () => void refreshVoiceOptions());
  document.getElementById("tts-airongce-model")?.addEventListener("change", () => {
    const modelInput = document.getElementById("tts-model");
    const select = document.getElementById("tts-airongce-model");
    if (modelInput && select) modelInput.value = select.value;
    void refreshVoiceOptions();
  });
  syncTtsProvider();
  document.getElementById("save-settings").addEventListener("click", () => {
    void saveSettings();
  });

  // 渠道切换：选中预设渠道后自动回填地址、模型、路径与轮询参数，用户只需要填 Key。
  const videoChannelSelect = document.getElementById("videogen-channel");
  const videoChannelHint = document.getElementById("videogen-channel-hint");
  const videoKeyWrap = document.getElementById("videogen-key-wrap");
  const videoAutoFields = document.getElementById("videogen-auto-fields");
  const videoAdvanced = document.getElementById("videogen-advanced");
  const videoModelSelect = document.getElementById("videogen-channel-model");
  const videoModelSelectWrap = document.getElementById("videogen-model-select-wrap");
  const videoModelReadonlyWrap = document.getElementById("videogen-model-readonly-wrap");
  const videoModelHint = document.getElementById("videogen-model-hint");
  const videoPublicBaseWrap = document.getElementById("videogen-public-base-wrap");
  const setVideoField = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.value = value;
  };
  const videoField = (id) => document.getElementById(id)?.value ?? "";
  const updateVideoModelHint = (models) => {
    if (!videoModelHint) return;
    const current = models.find((item) => item.id === videoField("videogen-model"));
    videoModelHint.textContent = current?.hint ?? "";
  };
  const updateVideoResolutionOptions = (model, preferred = "") => {
    const wrap = document.getElementById("videogen-resolution-wrap");
    const select = document.getElementById("videogen-resolution");
    const hint = document.getElementById("videogen-resolution-hint");
    if (!wrap || !select) return;
    const resolutions = model?.resolutions ?? [];
    wrap.hidden = resolutions.length === 0;
    if (!resolutions.length) {
      select.innerHTML = "";
      if (hint) hint.textContent = "";
      return;
    }
    const selected = resolutions.includes(preferred) ? preferred : "";
    select.innerHTML = [
      `<option value="">自动（${esc(model.defaultResolution ?? resolutions[0])}）</option>`,
      ...resolutions.map((value) => `<option value="${attr(value)}">${esc(value)}</option>`),
    ].join("");
    select.value = selected;
    if (hint) {
      hint.textContent = `平台分辨率档位；可选 ${resolutions.join(" / ")}。`;
    }
  };
  const updateVideoRatioOptions = (model, preferred = "") => {
    const wrap = document.getElementById("videogen-ratio-wrap");
    const select = document.getElementById("videogen-ratio");
    const hint = document.getElementById("videogen-ratio-hint");
    if (!wrap || !select) return;
    const ratios = model?.ratios ?? [];
    wrap.hidden = ratios.length === 0;
    if (!ratios.length) {
      select.innerHTML = "";
      if (hint) hint.textContent = "";
      return;
    }
    const selected = ratios.includes(preferred) ? preferred : "";
    select.innerHTML = [
      `<option value="">自动（${esc(model.defaultRatio ?? ratios[0])}）</option>`,
      ...ratios.map((value) => `<option value="${attr(value)}">${esc(value)}</option>`),
    ].join("");
    select.value = selected;
    if (hint) {
      hint.textContent = model?.h3Shape === "flat"
        ? "H3 默认 16:9；竖屏成片可选 9:16。首帧参考会自动改用 adaptive。"
        : "Seedance 默认 16:9；竖屏成片可选 9:16。首帧参考会自动改用 adaptive。";
    }
  };
  const syncVideoChannel = (channel, resetModel = false) => {
    const option = videoChannels.find((item) => item.channel === channel);
    const fields = option?.fields;
    const models = option?.models ?? [];
    const keepSavedOverrides = !resetModel;
    if (videoChannelHint) videoChannelHint.textContent = option?.description ?? "";
    if (videoKeyWrap) videoKeyWrap.hidden = channel === "none";
    if (videoAutoFields) videoAutoFields.hidden = !fields;
    if (videoAdvanced) videoAdvanced.hidden = channel !== "custom";
    // AIRONGCE 文档要求固定入口；不再让用户填写地址、协议或提交/查询路径。
    const airongceFixed = channel === "airongce-seedance";
    for (const id of [
      "videogen-auto-base-wrap",
      "videogen-auto-protocol-wrap",
      "videogen-auto-submit-wrap",
      "videogen-auto-poll-wrap",
      "videogen-auto-timing-wrap",
    ]) {
      const el = document.getElementById(id);
      if (el) el.hidden = airongceFixed;
    }
    const airongceNote = document.getElementById("videogen-airongce-auto-note");
    if (airongceNote) airongceNote.hidden = !airongceFixed;
    const resultHint = document.getElementById("videogen-auto-result-hint");
    if (resultHint) resultHint.hidden = airongceFixed;
    if (videoPublicBaseWrap) videoPublicBaseWrap.hidden = option?.referenceImagesSupported !== false;
    if (fields) {
      // 首次渲染保留已保存的手动覆盖；只有切换渠道（resetModel）才回到预设值。
      setVideoField("videogen-provider", fields.provider);
      setVideoField(
        "videogen-protocol",
        keepSavedOverrides ? s.videoGen.protocol : fields.protocol,
      );
      setVideoField(
        "videogen-base-url",
        keepSavedOverrides ? s.videoGen.baseUrl : fields.baseUrl,
      );
      setVideoField("videogen-edit-model", fields.editModel);
      setVideoField("videogen-submit-path", fields.submitPath);
      setVideoField("videogen-poll-path", fields.pollPath);
      setVideoField("videogen-poll-interval", String(fields.pollIntervalMs));
      setVideoField("videogen-timeout", String(fields.timeoutMs));
      setVideoField("videogen-clip-duration", String(fields.clipDurationSec));
      setVideoField("videogen-result-path", fields.resultPath);
    } else if (channel === "none") {
      setVideoField("videogen-provider", "none");
    } else if (videoField("videogen-provider") === "none") {
      setVideoField("videogen-provider", "http");
    }
    if (models.length > 0) {
      const selectedId = resetModel
        ? fields?.model
        : models.find((item) => item.id === videoField("videogen-model"))?.id ?? fields?.model;
      const selected = models.find((item) => item.id === selectedId) ?? models[0];
      if (videoModelSelect) {
        videoModelSelect.innerHTML = models
          .map((item) => `<option value="${attr(item.id)}">${esc(item.label)}</option>`)
          .join("");
        videoModelSelect.value = selected.id;
      }
      setVideoField("videogen-model", selected.id);
      if (videoModelSelectWrap) videoModelSelectWrap.hidden = false;
      if (videoModelReadonlyWrap) videoModelReadonlyWrap.hidden = true;
      updateVideoModelHint(models);
      updateVideoResolutionOptions(
        selected,
        keepSavedOverrides ? s.videoGen.resolution : "",
      );
      updateVideoRatioOptions(
        selected,
        keepSavedOverrides ? s.videoGen.ratio : "",
      );
    } else {
      if (videoModelSelectWrap) videoModelSelectWrap.hidden = true;
      if (videoModelReadonlyWrap) videoModelReadonlyWrap.hidden = false;
      if (fields) setVideoField("videogen-model", fields.model);
      const resolutionWrap = document.getElementById("videogen-resolution-wrap");
      const ratioWrap = document.getElementById("videogen-ratio-wrap");
      if (resolutionWrap) resolutionWrap.hidden = true;
      if (ratioWrap) ratioWrap.hidden = true;
    }
    const autoValues = {
      "videogen-auto-model": videoField("videogen-model"),
      "videogen-auto-base-url": videoField("videogen-base-url"),
      "videogen-auto-protocol": videoField("videogen-protocol"),
      "videogen-auto-submit-path": videoField("videogen-submit-path"),
      "videogen-auto-poll-path": videoField("videogen-poll-path"),
      "videogen-auto-timing": `${videoField("videogen-poll-interval")} 毫秒 / ${videoField("videogen-timeout")} 毫秒`,
    };
    for (const [id, value] of Object.entries(autoValues)) {
      const el = document.getElementById(id);
      if (el) el.value = value;
    }
    if (resultHint && !airongceFixed) {
      const resultPath = videoField("videogen-result-path");
      resultHint.textContent = `视频地址字段（自动）：${resultPath || "自动识别"}`;
    }
  };
  videoChannelSelect?.addEventListener("change", () => syncVideoChannel(videoChannelSelect.value, true));
  document.getElementById("videogen-auto-base-url")?.addEventListener("input", (event) => {
    setVideoField("videogen-base-url", event.target.value);
  });
  document.getElementById("videogen-auto-protocol")?.addEventListener("change", (event) => {
    setVideoField("videogen-protocol", event.target.value);
  });
  videoModelSelect?.addEventListener("change", () => {
    setVideoField("videogen-model", videoModelSelect.value);
    const channelModels =
      videoChannels.find((item) => item.channel === videoChannelSelect?.value)?.models ?? [];
    updateVideoModelHint(channelModels);
    const model = channelModels.find((item) => item.id === videoModelSelect.value);
    updateVideoResolutionOptions(model, "");
    updateVideoRatioOptions(model, "");
  });
  syncVideoChannel("airongce-seedance");

  const imageModelSelect = document.getElementById("imagegen-model");
  const imageModelHint = document.getElementById("imagegen-model-hint");
  const updateImageModelHint = () => {
    if (!imageModelHint) return;
    const selected = imageGenModels.find((item) => item.id === imageModelSelect?.value);
    imageModelHint.textContent =
      selected?.hint ?? "自定义模型：仍按 AIRONGCE 图片接口发送；建议从在线列表选择。";
  };
  imageModelSelect?.addEventListener("change", updateImageModelHint);

  const imageModelFetch = document.getElementById("imagegen-model-fetch");
  if (imageModelFetch) {
    imageModelFetch.addEventListener("click", () => {
      void fetchImageModelsOnline(imageModelFetch);
    });
  }

  const scriptModelFetch = document.getElementById("script-model-fetch");
  if (scriptModelFetch) {
    scriptModelFetch.addEventListener("click", () => {
      void fetchScriptModelsOnline(scriptModelFetch);
    });
  }
  for (const button of view.querySelectorAll("[data-test]")) {
    button.addEventListener("click", () => {
      void testProvider(button.dataset.test, button);
    });
  }
  for (const button of view.querySelectorAll("[data-resume]")) {
    button.addEventListener("click", () => {
      const input = document.getElementById("videogen-test-task");
      const taskId = (input?.value ?? "").trim();
      if (!taskId) {
        const result = document.getElementById("test-videogen-result");
        if (result) {
          result.textContent = "请先填写任务 ID";
          result.className = "test-result fail";
        }
        return;
      }
      void testProvider(button.dataset.resume, button, { resumeTaskId: taskId });
    });
  }
  if (isAdmin) bindPlatformSettings();
  for (const button of view.querySelectorAll("[data-copy]")) {
    button.addEventListener("click", () => {
      void copyText(button.dataset.copy);
    });
  }
  if (isAdmin) bindUserManagement();
}

function collectSettings() {
  const value = (id) => document.getElementById(id)?.value ?? "";
  const number = (id) => Number(value(id));
  const checked = (id) => Boolean(document.getElementById(id)?.checked);
  const secret = (id) => {
    const clear = document.getElementById(`${id}-clear`);
    if (clear?.checked) return null;
    const raw = value(id).trim();
    return raw ? raw : undefined;
  };
  const script = {
    // 脚本供应商固定为 AIRONGCE；auto 表示有 Key 时调用 AIRONGCE、没有 Key 时用离线模板。
    provider: "auto",
    model: value("script-model").trim(),
    temperature: number("script-temperature"),
    targetDurationSec: number("script-duration"),
    maxSegments: number("script-segments"),
    fallbackToOffline: checked("script-fallback"),
  };
  const scriptKey = secret("script-api-key");
  if (scriptKey !== undefined) script.apiKey = scriptKey;

  const tts = {
    enabled: checked("tts-enabled"),
    provider: value("tts-provider"),
    voice: value("tts-voice").trim(),
    rate: number("tts-rate"),
    baseUrl: value("tts-base-url").trim(),
    model: value("tts-model").trim(),
    fallback: value("tts-fallback"),
    cache: checked("tts-cache"),
  };
  const ttsKey = secret("tts-api-key");
  if (ttsKey !== undefined) tts.apiKey = ttsKey;

  const videoAutoFields = document.getElementById("videogen-auto-fields");
  const videoUsesAutoFields = Boolean(videoAutoFields && !videoAutoFields.hidden);
  const videoGen = {
    channel: value("videogen-channel"),
    provider: value("videogen-provider"),
    model: value("videogen-model").trim(),
    resolution: videoUsesAutoFields ? value("videogen-resolution") : "",
    ratio: videoUsesAutoFields ? value("videogen-ratio") : "",
    editModel: value("videogen-edit-model").trim() || "wan2.7-videoedit",
    baseUrl: value(
      videoUsesAutoFields ? "videogen-auto-base-url" : "videogen-base-url",
    ).trim(),
    submitPath: value("videogen-submit-path").trim(),
    pollPath: value("videogen-poll-path").trim(),
    protocol: value(videoUsesAutoFields ? "videogen-auto-protocol" : "videogen-protocol"),
    pollIntervalMs: number("videogen-poll-interval"),
    timeoutMs: number("videogen-timeout"),
    clipDurationSec: number("videogen-clip-duration"),
    resultPath: value("videogen-result-path").trim(),
    publicBaseUrl: value("videogen-public-base-url").trim(),
    fallbackToMaterials: checked("videogen-fallback"),
  };
  const videoGenKey = secret("videogen-api-key");
  if (videoGenKey !== undefined) videoGen.apiKey = videoGenKey;

  // 供应商、地址、尺寸和其他生成参数固定为 AIRONGCE 默认值，只让用户选模型和填 Key。
  const imageGen = {
    provider: "airongce",
    model: value("imagegen-model").trim() || "wan2.7-image",
    size: "2K",
    baseUrl: "https://one.airongce.com/v1",
    negativePrompt: "",
    promptExtend: false,
    timeoutMs: 300_000,
  };
  const imageGenKey = secret("imagegen-api-key");
  if (imageGenKey !== undefined) imageGen.apiKey = imageGenKey;

  const lipsyncEnabled = checked("lipsync-enabled");
  const lipsyncProvider = value("lipsync-provider");
  const lipsync = {
    enabled: lipsyncEnabled,
    // 总开关打开但供应商还是「不使用」时，直接切到唯一的云供应商，避免开关看似开了却没生效。
    provider: lipsyncEnabled && lipsyncProvider === "none" ? "dashscope" : lipsyncProvider,
    model: value("lipsync-model").trim(),
    baseUrl: value("lipsync-base-url").trim(),
    pollIntervalMs: number("lipsync-poll-interval"),
    timeoutMs: number("lipsync-timeout"),
    fallbackToUnsynced: checked("lipsync-fallback"),
  };
  const lipsyncKey = secret("lipsync-api-key");
  if (lipsyncKey !== undefined) lipsync.apiKey = lipsyncKey;

  return {
    script,
    tts,
    videoGen,
    imageGen,
    lipsync,
    video: {
      width: number("video-width"),
      height: number("video-height"),
      fps: number("video-fps"),
      crf: number("video-crf"),
    },
    subtitles: {
      enabled: checked("subtitles-enabled"),
      fontFamily: value("subtitle-font").trim(),
      fontSize: number("subtitle-size"),
      marginV: number("subtitle-margin"),
      maxCharsPerLine: number("subtitle-chars"),
      maxLines: number("subtitle-lines"),
    },
    materials: {
      allowUnmatched: checked("materials-unmatched"),
    },
  };
}

async function saveSettings() {
  const button = document.getElementById("save-settings");
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span> 保存中…`;
  try {
    // 管理员的页面里同时有平台设置卡片：一次「保存设置」必须把平台配置也写入，
    // 否则只填了 SMTP 就点底部保存时，邮件通道的数据会被悄悄丢掉。
    const platformCard = document.getElementById("platform-settings-card");
    if (platformCard) {
      const platformData = await api("/api/settings/platform", {
        method: "PUT",
        body: collectPlatformSettings(),
      });
      state.platformSettings = platformData.settings;
    }
    const data = await api("/api/settings", { method: "PUT", body: collectSettings() });
    state.settings = data.settings;
    // 供应商/模型变了，角色库和创作页的音色下拉要重新按新模型拉取。
    voiceCatalogCache.clear();
    updateModelPill();
    toast(platformCard ? "设置已保存（含平台配置）" : "设置已保存", "success");
    const scrollY = window.scrollY;
    await renderSettings();
    window.scrollTo(0, scrollY);
  } catch (error) {
    toast(error.message, "error");
    button.disabled = false;
    button.textContent = "保存设置";
  }
}

/** 测试任务还没出片时自动继续查询：不重新提交，也不重复扣费。 */
function scheduleVideoTestResume(button) {
  stopVideoTestAuto();
  const elapsed = (Date.now() - videoTestAuto.startedAt) / 1000;
  if (elapsed > 15 * 60) return;
  videoTestAuto.timer = setTimeout(() => {
    videoTestAuto.timer = 0;
    if (!document.contains(button)) return;
    void testProvider("videogen", button, { resumeTaskId: videoTestAuto.taskId, auto: true });
  }, 5000);
}

/** 用已保存或刚填入的 AIRONGCE API Key 在线获取脚本模型列表；失败只提示，不改已保存配置。 */
async function fetchScriptModelsOnline(button) {
  const select = document.getElementById("script-model");
  const hint = document.getElementById("script-model-hint");
  const typedKey = document.getElementById("script-api-key")?.value.trim() ?? "";
  const previous = select?.value ?? "";
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span> 获取中…`;
  if (hint) {
    hint.textContent = "正在从 AIRONGCE 获取模型列表…";
    hint.className = "hint";
  }
  try {
    const data = await api("/api/settings/script/models", {
      method: "POST",
      body: typedKey ? { apiKey: typedKey } : {},
    });
    const models = Array.isArray(data.models) ? data.models.map(String) : [];
    if (select) {
      select.innerHTML = models
        .map((id) => `<option value="${attr(id)}">${esc(id)}</option>`)
        .join("");
      const keep = models.includes(previous) ? previous : models[0];
      if (keep) select.value = keep;
    }
    if (hint) {
      const switched = Boolean(previous) && !models.includes(previous);
      hint.textContent = switched
        ? `已获取 ${models.length} 个模型；原来保存的「${previous}」不在列表中，已选中「${select?.value ?? ""}」，点「保存设置」后生效`
        : `已获取 ${models.length} 个模型，点「保存设置」后生效`;
    }
  } catch (error) {
    if (hint) {
      hint.textContent = `获取模型失败：${error.message}`;
      hint.className = "hint hint-error";
    }
  } finally {
    button.disabled = false;
    button.textContent = "获取模型";
  }
}

/** 用已保存或刚填入的 AIRONGCE Key 在线刷新图片模型；失败只提示，不改已保存配置。 */
async function fetchImageModelsOnline(button) {
  const select = document.getElementById("imagegen-model");
  const hint = document.getElementById("imagegen-model-fetch-hint");
  const modelHint = document.getElementById("imagegen-model-hint");
  const typedKey = document.getElementById("imagegen-api-key")?.value.trim() ?? "";
  const previous = select?.value ?? "";
  const known = new Map(
    (state.settings?.imageGenModels ?? []).map((item) => [String(item.id), String(item.label ?? item.id)]),
  );
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span> 获取中…`;
  if (hint) {
    hint.textContent = "正在从 AIRONGCE 获取图片模型列表…";
    hint.className = "hint";
  }
  try {
    const data = await api("/api/settings/imagegen/models", {
      method: "POST",
      body: typedKey ? { apiKey: typedKey } : {},
    });
    const models = Array.isArray(data.models) ? data.models.map(String) : [];
    if (select) {
      select.innerHTML = models
        .map((id) => `<option value="${attr(id)}">${esc(known.get(id) ?? id)}</option>`)
        .join("");
      const keep = models.includes(previous) ? previous : models[0];
      if (keep) select.value = keep;
    }
    if (modelHint) {
      modelHint.textContent =
        (state.settings?.imageGenModels ?? []).find((item) => item.id === select?.value)?.hint ??
        "已从 AIRONGCE 获取该模型；参数由平台自动配置。";
    }
    if (hint) {
      const switched = Boolean(previous) && !models.includes(previous);
      hint.textContent = switched
        ? `已获取 ${models.length} 个图片模型；原来保存的「${previous}」不在可用列表中，已选中「${select?.value ?? ""}」，点「保存设置」后生效`
        : `已获取 ${models.length} 个图片模型，点「保存设置」后生效`;
    }
  } catch (error) {
    if (hint) {
      hint.textContent = `获取模型失败：${error.message}`;
      hint.className = "hint hint-error";
    }
  } finally {
    button.disabled = false;
    button.textContent = "获取模型";
  }
}

async function testProvider(kind, button, options = {}) {
  const result = document.getElementById(`test-${kind}-result`);
  const preview = kind === "videogen" ? document.getElementById("test-videogen-preview") : null;
  button.disabled = true;
  if (result) {
    result.textContent = "测试中…";
    result.className = "test-result";
  }
  if (preview && !options.auto) preview.innerHTML = "";
  if (kind === "videogen" && !options.auto) stopVideoTestAuto();
  try {
    const body = { kind };
    if (kind === "videogen" && options.resumeTaskId) {
      body.resumeTaskId = options.resumeTaskId;
      body.durationSec = Number(document.getElementById("videogen-test-duration")?.value ?? 5);
      if (result) result.textContent = `正在取回任务 ${options.resumeTaskId} 的视频，不会重新生成…`;
    } else if (kind === "videogen") {
      const prompt = document.getElementById("videogen-test-prompt")?.value ?? "";
      const durationSec = Number(document.getElementById("videogen-test-duration")?.value ?? 5);
      body.prompt = prompt;
      body.durationSec = durationSec;
      videoTestAuto.startedAt = Date.now();
      const reusable =
        pendingVideoTest &&
        pendingVideoTest.taskId &&
        pendingVideoTest.prompt === prompt.trim() &&
        pendingVideoTest.durationSec === durationSec;
      if (reusable) {
        body.resumeTaskId = pendingVideoTest.taskId;
        if (result) {
          result.textContent = `继续查询上次已提交的任务（${pendingVideoTest.taskId}），不会重复提交…`;
        }
      } else {
        // 上一个任务还在生成时改提示词/时长会再提交一条新任务（再扣一次费），先确认。
        if (pendingVideoTest && pendingVideoTest.taskId) {
          const ok = window.confirm(
            `上一个任务 ${pendingVideoTest.taskId} 还在生成，重新提交会再生成一条视频并可能再次扣费。\n\n` +
              "只想取回旧任务：把提示词和时长改回原样再点测试。\n继续提交新任务吗？",
          );
          if (!ok) {
            if (result) {
              result.textContent = `已取消：没有提交新任务，${pendingVideoTest.taskId} 还可以继续等待。`;
            }
            stopVideoTestAuto();
            return;
          }
        }
        if (result) result.textContent = "生成中…（可能需要 1–2 分钟）";
      }
    }
    const data = await api("/api/settings/test", { method: "POST", body });
    if (result) {
      if (kind === "script") {
        result.textContent = `连接成功：${data.provider}，生成 ${data.segments} 个分镜`;
      } else if (kind === "tts") {
        result.textContent = `连接成功：${data.provider} / ${data.voice}，${Number(data.durationSec).toFixed(1)} 秒`;
      } else if (kind === "imagegen") {
        result.textContent = `连接成功：${data.provider} / ${data.model}，生成 ${data.width}×${data.height} 测试图`;
      } else if (kind === "videogen") {
        // 已提交但还没出片：不要显示成“失败”，也不能让用户误以为需要重新提交。
        if (data.pending) {
          pendingVideoTest = data.taskId
            ? {
                taskId: data.taskId,
                prompt: String(data.prompt ?? "").trim(),
                durationSec: Number(data.durationSec),
              }
            : null;
          const taskInput = document.getElementById("videogen-test-task");
          if (taskInput && data.taskId) taskInput.value = data.taskId;
          button.textContent = data.taskId ? "继续等待这个任务" : "重新生成测试视频";
          if (data.taskId) {
            videoTestAuto.taskId = data.taskId;
            if (!videoTestAuto.startedAt) videoTestAuto.startedAt = Date.now();
            const waited = (Date.now() - videoTestAuto.startedAt) / 1000;
            const statusText = data.lastStatus ? `，平台状态 ${String(data.lastStatus).toUpperCase()}` : "";
            result.textContent = data.submitted
              ? `已提交，正在自动继续查询（已等待 ${formatWaited(waited)}${statusText}），不会重复提交或扣费。`
              : data.message;
            scheduleVideoTestResume(button);
          } else {
            videoTestAuto.startedAt = 0;
            result.textContent = data.message;
          }
        } else {
          pendingVideoTest = null;
          stopVideoTestAuto();
          videoTestAuto.startedAt = 0;
          button.textContent = "生成测试视频";
          result.textContent = data.reused
            ? `生成成功：${data.model}，${Number(data.durationSec).toFixed(1)} 秒（复用之前已提交的任务，未重复扣费）`
            : `生成成功：${data.model}，${Number(data.durationSec).toFixed(1)} 秒（本次只提交 1 次生成）`;
          if (preview && data.videoUrl) {
            preview.innerHTML = `<video class="test-video" controls playsinline preload="metadata" src="${attr(data.videoUrl)}"></video>`;
          }
        }
        result.className = data.pending ? "test-result warn" : "test-result ok";
        return;
      } else if (kind === "douyin") {
        result.textContent =
          data.mode === "miniapp"
            ? data.publicBaseUrlSet
              ? "小程序投稿已就绪：出片后可以生成手机下载二维码"
              : "小程序投稿已就绪；配置 https 公网地址后可生成下载二维码"
            : `连接成功：应用凭证有效，client_token 有效期 ${Number(data.expiresInSec) || 0} 秒`;
      } else {
        result.textContent = "连接成功";
      }
      result.className = "test-result ok";
    }
  } catch (error) {
    stopVideoTestAuto();
    if (result) {
      result.textContent = `测试失败：${error.message}`;
      result.className = "test-result fail";
    }
  } finally {
    button.disabled = false;
  }
}

/* ---------------- boot ---------------- */

function handleDouyinQuery() {
  const params = new URLSearchParams(window.location.search);
  const result = params.get("douyin");
  if (!result) return;
  if (result === "connected") {
    toast("抖音授权成功", "success");
  } else if (result === "error") {
    toast(`抖音授权失败：${params.get("message") || "未知错误"}`, "error");
  }
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.hash}`);
}

async function init() {
  hydrateIcons();
  document.getElementById("new-video-btn")?.addEventListener("click",async e=>{
    e.preventDefault();
    if(leavingCoach()||state.desk&&!await state.desk.flush())return;
    state.desk?.stop();state.desk=null;state.workingDraft=null;
    Object.assign(state,{formatIndex:undefined,scriptPreview:null,scriptChat:null,createTopic:"",createStory:"",castIds:null,createDialogue:false,previewStale:false});
    if(location.hash==="#/create")void render();else location.hash="#/create";
  });
  // 预览编辑用文档级委托：预览区域会被重新渲染，绑在旧容器上的监听会丢。
  document.addEventListener("input", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) && !(input instanceof HTMLTextAreaElement)) return;
    if (input.dataset.preview && input.closest("#preview-body")) updatePreviewFromInput(input);
  });
  window.addEventListener("beforeunload",e=>{
    if(view.querySelector("#plan-coach[aria-busy=true]")){e.preventDefault();e.returnValue=true}
  });
  window.addEventListener("hashchange", () => {
    const guide=view.querySelector(".creation-guide"),next=parseRoute();
    if(state.user&&state.route.name==="create"&&next.name==="create"&&guide?.ready&&state.desk){
      void guide.navigate(next.format??-1);
    }else if(state.user)void render();
  });
  window.addEventListener("va:unauthorized", () => {
    if (state.user) showAuth("login", "登录已过期，请重新登录");
  });
  document.getElementById("logout-btn")?.addEventListener("click", () => {
    void logout();
  });
  handleDouyinQuery();
  let session;
  try {
    session = await api("/api/auth/session");
  } catch (error) {
    showAuth("login", `无法读取登录状态：${error.message}`);
    return;
  }
  state.registration = session.registration ?? state.registration;
  if (!session.authenticated) {
    showAuth(session.needsSetup ? "setup" : "login");
    return;
  }
  state.user = session.user;
  state.permissions = session.menus ?? [];
  await startApp();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    void init();
  });
} else {
  void init();
}

function seriesPanel(){
  return `<section class="card series-panel"><div class="card-body">
    <div class="studio-row"><strong>剧集工作区</strong><select class="select" id="episode-list"><option value="">读取已保存的剧集版本</option></select>
    <button type="button" class="btn btn-ghost" id="open-episode">载入</button>
    <button type="button" class="btn btn-ghost" id="next-episode">续写下一集</button>
    <button type="button" class="btn btn-primary" id="save-episode">保存本集快照</button></div>
    <strong>1　填写剧名和起始集</strong><div class="series-fields">
      <label>剧名<input id="series-title" class="input" maxlength="100" placeholder="例如：山海来信"></label>
      <label>第几集<input id="episode-no" class="input" type="number" min="1" max="9999" value="1"></label>
      <label>跨集设定<textarea id="series-bible" class="input" rows="2" maxlength="4000" placeholder="服装、场景、人物关系和道具"></textarea></label>
      <label>本集结尾状态<textarea id="series-ending" class="input" rows="2" maxlength="2000" placeholder="人物位置、持有物和未解伏笔"></textarea></label>
    </div>
    <label><input type="checkbox" id="attach-world43"> 手动生成分镜时将跨集设定一并发送给个人剧本模型</label>
    <button class="btn" type="button" id="world43">世界观 · 人物关系 · 跨集检查</button>
    <button class="btn btn-sm" id="sync-actors" type="button">从导演记忆同步角色卡</button>
    <details class="drama-tools"><summary>跨集衔接与批量制作 · 最多 30 集</summary>
      <details><summary>接续上集或锁定角色（可选）</summary>
      <div class="studio-row">
        <select class="select" id="last-film"><option value="">选择上一集成片</option></select>
        <input class="input" id="vision-model" placeholder="视觉模型 ID，默认脚本模型">
        <button class="btn" type="button" id="analyze-film">识别前情</button>
      </div>
      <textarea class="textarea" rows="3" maxlength="1500" id="previous-summary" placeholder="识别结果可校正，点下方按钮写入剧本或直接用于批量制作"></textarea>
      <div class="studio-row">
        <button type="button" class="btn" id="apply-summary">写入剧本前情</button>
        <button type="button" class="btn" id="freeze-look">锁定所选定妆照</button>
        <button type="button" class="btn" id="clear-look">解除锁定</button>
        <strong id="look-status">未锁定</strong>
        <label><input type="checkbox" id="join-tail"> 尾帧接续</label>
      </div>
      <p class="hint">锁定 1–4 位角色的参考图和外观描述，随快照保存。尾帧接续时首镜优先使用上一集尾帧。两项均需 ONE 视频和公网素材地址。</p></details>
      <strong>2　选择集数，填写或生成每集大纲</strong>
      <div class="studio-row">
        <label>制作集数 <input type="number" id="batch-count" min="1" max="30" value="3"></label>
        <button class="btn" type="button" id="plan-drama">AI 规划分集</button>
        <label><input type="checkbox" id="auto-analyze"> 每集完成后识别前情供下一集使用</label>
      </div>
      <textarea class="textarea" rows="5" id="drama-plan" placeholder="每行一集，可直接填写或通过主题、剧本和跨集设定规划。按上方集数从当前集开始。"></textarea>
      <strong>3　核对预算，提交后到项目中心查看</strong>
      <div class="studio-row">
        <label>每集预留（元）<input class="input" id="episode-reserve" type="number" min=".01" step=".01"></label>
        <label>项目预算（元）<input class="input" id="project-budget" type="number" min=".01" step=".01"></label>
        <label><input type="checkbox" id="series-check"> 每集完成后自动本地质检（全部镜头）</label>
        <button type="button" class="btn" id="project-library">选择项目素材</button>
        <button type="button" class="btn btn-primary" id="run-drama">提交后台制作</button>
        <button type="button" class="btn" id="stop-drama" disabled>停止等待</button>
        <a href="#/projects">查看项目</a>
        <span class="hint">按下方设置重新生成分镜。预留按手填金额计算，无法限制 ONE 实际扣费。提交成功后可关闭页面，服务需保持运行。</span>
      </div>
      <div role="status" id="drama-status"></div>
      <div id="drama-jobs" class="studio-row"></div>
    </details>
    <div class="hint" id="episode-note">快照保存剧本、分镜、画风和角色选择。成片在任务详情管理。</div>
  </div></section>`;
}
function bindSeries(){
  const byId=id=>document.getElementById(id);
  const list=byId("episode-list"),note=byId("episode-note");
  let rows=[];
  bindDrama(row=>{rows.unshift(row);refresh(row.id)});
  function refresh(selected){
    list.replaceChildren(new Option("选择剧集及版本",""));
    for(const r of rows)list.add(new Option(r.series+" · 第"+r.episode+"集 · "+new Date(r.created).toLocaleString(),r.id));
    list.value=selected||"";
  }
  byId("world43").onclick=()=>worldDesk43(s=>document.querySelector(s),Array.isArray(rows)?rows:[]);
  const save=byId("save-episode");
  save.disabled=true;
  api("/api/episodes").then(items=>{rows=items;refresh();save.disabled=false}).catch(e=>{note.textContent=e.message});
  save.onclick=async()=>{
    const values=readCreateForm(),preview=state.scriptPreview;
    if(!preview?.script||state.previewStale||(preview.story??"")!==values.story)return toast("请先按当前剧本生成或拆分分镜","error");
    if(!byId("series-title").value.trim())return toast("请填写剧名","error");
    save.disabled=true;
    try{
      const row=await api("/api/episodes",{method:"POST",body:{
        lookId:byId("look-status").dataset.id,series:byId("series-title").value,episode:Number(byId("episode-no").value),bible:byId("series-bible").value,
        ending:byId("series-ending").value,topic:values.topic,story:values.story,castIds:values.castIds,
        visualStyle:values.visualStyle,dialogue:values.dialogue,script:preview.script
      }});
      rows.unshift(row);refresh(row.id);note.textContent="已保存新版本 · "+row.script.segments.length+" 镜";toast(note.textContent,"success");
    }catch(e){toast(e.message,"error")}finally{save.disabled=false}
  };
  function load(next){
    const r=rows.find(x=>x.id===list.value);
    if(!r)return toast("请先选择版本","error");
    if((readCreateForm().topic||readCreateForm().story||state.scriptPreview)&&!confirm("载入版本将替换当前未保存内容，是否继续？"))return;
    const no=r.episode+(next?1:0);
    if(no>9999)return toast("集数已达上限","error");
    const topic=next?(r.series+" · 第"+no+"集"):r.topic;
    const story=next?[r.bible&&"固定设定："+r.bible,r.ending&&"前情："+r.ending,"本集剧情："].filter(Boolean).join("\n"):r.story;
    if(story.length>6000)return toast("设定与前情合计超过 6000 字，请先精简","error");
    setLook(r.lookId);
    byId("last-film").value="";
    byId("previous-summary").value="";
    byId("join-tail").checked=false;
    byId("series-title").value=r.series;byId("episode-no").value=no;
    byId("attach-world43").checked=false;byId("series-bible").value=r.bible;byId("series-ending").value=next?"":r.ending;
    state.scriptPreview=null;
    for(const [id,v] of [["story",story],["topic",topic]]){byId(id).value=v;byId(id).dispatchEvent(new Event("input"))}
    byId("dialogue").checked=r.dialogue;
    state.createDialogue=r.dialogue;
    byId("create-visual-style").value=r.visualStyle;
    if(!state.castDenied){
      state.castIds=(r.castIds??[]).filter(id=>(state.cast??[]).some(c=>c.id===id));updateCastPickerSelection();
    }
    state.scriptChat={messages:[],draft:"",pending:false};
    const select=byId("segments"),n=String(r.script.segments.length);
    if(!next&&!Array.from(select.options).some(o=>o.value===n))select.add(new Option(n+" 个分镜",n));
    select.value=next?"auto":n;
    document.querySelector('#duration [data-value="auto"]')?.click();
    if(next){byId("preview-body").innerHTML=previewEmpty();byId("story").focus()}
    else{
      const script=structuredClone(r.script);
      const cast=state.castDenied?[]:(state.cast??[]).filter(asset=>state.castIds?.includes(asset.id));
      state.scriptPreview={topic,story,script,cast,visualStyle:r.visualStyle,segmentsMode:"fixed",maxSegments:Number(n),
        durationMode:"auto",estimatedDurationSec:script.segments.reduce((t,s)=>t+estimatePreviewSegmentDuration(s),0)};
      renderPreview(state.scriptPreview);
    }
    setPreviewStale(false);
    if(!next)guideReview();
    note.textContent=next?"已继承画风、角色和前情，请补充本集剧情。":"已载入快照，沿用当前模型配置，时长设为自动。";
  }
  byId("open-episode").onclick=()=>load(false);
  byId("next-episode").onclick=()=>load(true);
}
function boardStrip(script){
  return `<div class="board-strip">${script.segments.map((s,i)=>{
    const names=[...new Set([...(s.cast||[]),...(s.lines||[]).map(l=>l.speaker)])];
    const actor=state.cast?.find(c=>names.includes(c.name)&&c.imageUrl);
    const missing=names.filter(n=>!state.cast?.some(c=>c.name===n));
    return `<button type="button" class="board-frame" draggable="true" data-frame="${i}">
      ${frameUrl(s)?`<img alt="分镜图" src="${attr(frameUrl(s))}">`:actor?`<img alt="角色参考图" src="${attr(actor.imageUrl)}">`:""}
      <b>${String(i+1).padStart(2,"0")} · ${estimatePreviewSegmentDuration(s)}s</b>
      <span>${esc(s.scene||s.narration)}</span><small>${esc(missing.length?"待匹配 "+missing.join("、"):names.join("、")||"空镜 / 旁白")}</small></button>`;
  }).join("")}</div>`;
}
function bindDirector(root){
  root.querySelector("#team-run").onclick=()=>void runTeam();
  root.onclick=event=>{
    const b=event.target.closest("[data-direct]");
    if(!b)return;
    const input=document.getElementById("chat-input");
    if(!input||input.disabled)return toast("请先配置脚本模型，并使用可对话的分镜预览","error");
    const notes=document.getElementById("series-bible")?.value||"";
    input.value=(b.dataset.direct+"。角色、服装和场景约束："+notes).slice(0,2000);
    input.dispatchEvent(new Event("input",{bubbles:true}));input.focus();
  };
}

function scriptCues(clips,segments){
  const cues=[];
  let at=0;
  for(const clip of clips){
    const segment=segments[clip.index],duration=clip.end-clip.start;
    const text=String(segment.narration||"").trim();
    const chars=Array.from(text);
    const from=Math.round(chars.length*clip.start/segment.durationSec),to=Math.round(chars.length*clip.end/segment.durationSec);
    const part=chars.slice(from,to).join("");
    const words=part.match(/[^。？！!?；;，,\n]+[。？！!?；;，,\n]*|[。？！!?；;，,\n]+/gu)||[];
    let pos=0;
    for(const sentence of words){
      for(const piece of sentence.match(/.{1,36}/gsu)||[]){
        const start=at+duration*pos/part.length;
        pos+=piece.length;
        if(piece.trim())cues.push({text:piece.trim(),start:+start.toFixed(3),end:+(at+duration*pos/part.length).toFixed(3)});
      }
    }
    at+=duration;
  }
  return cues;
}
function removeCueRanges(edit,cues,drop){
  const ranges=[];
  let cursor=0,at=0;
  for(const cue of cues.filter((_,i)=>drop.has(i))){
    if(cue.start>cursor)ranges.push([cursor,cue.start]);
    cursor=Math.max(cursor,cue.end);
  }
  const total=edit.clips.reduce((sum,c)=>sum+c.end-c.start,0);
  if(total-cursor>.001)ranges.push([cursor,total]);
  if(!drop.size)return {...edit,captions:cues};
  const clips=[],audio=[],captions=[];
  const round=n=>+n.toFixed(6);
  for(const [lo,hi] of ranges){
    let t=0;
    for(const c of edit.clips){
      const end=t+c.end-c.start;
      const a=Math.max(lo,t),b=Math.min(hi,end);
      if(b-a>.00001){
        if(b-a<.1-1e-6)throw Error("剪辑后出现不足 0.1 秒的片段，请调整字幕边界");
        clips.push({...c,start:round(c.start+a-t),end:round(c.start+b-t)});
      }
      t=end;
    }
    for(const track of edit.audio){
      const a=Math.max(lo,track.start),b=Math.min(hi,track.end);
      if(b<=a)continue;
      const clone={...track,start:round(at+a-lo),end:round(at+b-lo),offset:round((track.offset||0)+a-track.start)};
      delete clone.follow;audio.push(clone);
    }
    cues.forEach((cue,i)=>{
      if(!drop.has(i)&&cue.start>=lo-.00001&&cue.end<=hi+.00001)
        captions.push({...cue,start:round(at+cue.start-lo),end:round(at+cue.end-lo)});
    });
    at+=hi-lo;
  }
  if(!clips.length||clips.length>120||audio.length>16)throw Error("请保留 1 至 120 段视频，拆分后的音轨不能超过 16 条");
  return {...edit,clips,audio,captions};
}
function cueStamp(sec){
  const n=Math.round(sec*1000),two=x=>String(x).padStart(2,"0");
  return two(Math.floor(n/3600000))+":"+two(Math.floor(n/60000)%60)+":"+two(Math.floor(n/1000)%60)+","+String(n%1000).padStart(3,"0");
}
function cueSrt(cues){
  return cues.map((c,i)=>[i+1,cueStamp(c.start)+" --> "+cueStamp(c.end),c.text.trim()].join("\n")).join("\n\n")+"\n";
}
function parseCues(text){
  const sec=x=>{const [h,m,s,ms]=x.split(/[:,.]/).map(Number);return h*3600+m*60+s+ms/1000};
  return text.trim().replace(/\r/g,"").split(/\n\s*\n/).map(block=>{
    const lines=block.split("\n");
    if(/^\d+$/.test(lines[0].trim()))lines.shift();
    const match=lines.shift()?.trim().match(/^(\d{2}:[0-5]\d:[0-5]\d[,.]\d{3})\s*-->\s*(\d{2}:[0-5]\d:[0-5]\d[,.]\d{3})$/);
    if(!match)throw Error("请导入 UTF-8 编码的标准 SRT 文件");
    return {start:sec(match[1]),end:sec(match[2]),text:lines.join("\n").trim()};
  });
}
function verifyCues(rows,total){
  if(!rows.length||rows.length>300)throw Error("请准备 1 至 300 条字幕");
  let end=0;
  for(const [i,c] of rows.entries()){
    if(!c.text.trim()||c.text.length>300||!Number.isFinite(c.start+c.end)||c.start<end||c.end<=c.start||c.end>total+.001)
      throw Error("请检查第 "+(i+1)+" 条字幕，需有文字、按时间排序、无重叠且在成片范围内");
    end=c.end;
  }
  return rows;
}
function transcriptEditor(job,edit,apply){
  const total=edit.clips.reduce((sum,c)=>sum+c.end-c.start,0);
  const initial=scriptCues(edit.clips,job.segments);
  let rows=structuredClone(edit.captions.length?edit.captions:initial);
  const d=assetDialog("文字剪辑与多语言字幕",`
    <p class="hint">按脚本字数估算时间，精确剪辑请导入已校对的 SRT。改字仅修改新增字幕，不会修改原声或移除已烧录字幕。</p>
    <div class="desk-row"><button class="btn btn-sm" type="button" data-reset>从脚本重新分句</button>
      <label class="btn btn-sm">导入 SRT<input type="file" accept=".srt" hidden></label><button type="button" class="btn btn-sm" data-srt>下载 SRT</button></div>
    ${state.permissions.includes("create")?`<div class="desk-row"><input class="input" aria-label="转写模型" data-asr-model maxlength="120" value="whisper-1"><button type="button" class="btn" data-asr>ONE 原声转字幕</button></div>
    <div class="desk-row"><select class="select" aria-label="翻译目标语言">${["英语","简体中文","日语","韩语","法语","西班牙语","德语","葡萄牙语"].map(l=>"<option>"+l+"</option>").join("")}</select>
    <input class="input" maxlength="500" aria-label="翻译术语" placeholder="品牌与术语，例如融策保留中文" data-terms>
    <button type="button" data-translate class="btn">ONE 翻译</button><button type="button" class="btn" data-back disabled>还原译前字幕</button></div>`:""}
    <p role="status"></p><div class="cue-lines"></div>
    <p class="hint">勾选「剪掉」将删除该时段的视频和声音，同时移动字幕和额外音轨。剪辑后音效采用绝对时间，背景音乐从头铺放。应用后可撤销。</p>`,"应用到时间轴",()=>{
      const {cues,drop}=read();
      if(drop.size&&!confirm("确定剪掉 "+drop.size+" 个时间段并更新字幕轨？"))throw Error("未修改时间轴");
      apply(removeCueRanges(edit,cues,drop));
    });
  d.classList.add("cue-editor");
  const q=s=>d.querySelector(s),box=q(".cue-lines"),status=q("[role=status]");
  let prior;
  function paint(){
    box.innerHTML=rows.map((r,i)=>`<div><label><input type="checkbox"> 剪掉</label><input type="number" step=".001" aria-label="第${i+1}句起点" value="${Number(r.start)}"><input type="number" step=".001" aria-label="第${i+1}句终点" value="${Number(r.end)}"><textarea class="textarea" maxlength="300" rows="2" aria-label="字幕 ${i+1}">${esc(r.text)}</textarea></div>`).join("");
    status.textContent=rows.length+" 条 · 起止时间以秒为单位";
  }
  function read(){
    const drop=new Set();
    const cues=[...box.children].map((row,i)=>{
      const [cut,a,b]=row.querySelectorAll("input");
      if(cut.checked)drop.add(i);
      return {start:a.valueAsNumber,end:b.valueAsNumber,text:row.querySelector("textarea").value.trim()};
    });
    return {cues:verifyCues(cues,total),drop};
  }
  q("[data-reset]").onclick=()=>{if(confirm("替换当前编辑框内的字幕？")){rows=initial;paint()}};
  q("input[type=file]").onchange=async e=>{
    const file=e.target.files[0];if(!file)return;
    try{
      if(file.size>500000)throw Error("SRT 文件不能超过 500 KB");
      const parsed=verifyCues(parseCues(await file.text()),total);
      if(!confirm("使用导入的字幕替换编辑框内容？"))return;
      rows=parsed;paint();
    }catch(err){status.textContent=err.message}finally{e.target.value=""}
  };
  q("[data-srt]").onclick=()=>{
    try{
      const {cues,drop}=read(),result=removeCueRanges(edit,cues,drop);
      const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([cueSrt(result.captions)],{type:"text/plain;charset=utf-8"}));
      a.download="subtitles-"+job.id+".srt";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
    }catch(err){status.textContent=err.message}
  };
  const translate=q("[data-translate]"),back=q("[data-back]");
  if(translate){
    q("[data-asr]").onclick=async()=>{
      const model=q("[data-asr-model]").value.trim();
      if(!model)return toast("请填写语音识别模型","error");
      if(!confirm("将当前剪辑保留的分镜原声（约 "+Math.ceil(total)+" 秒，不含附加音轨）发送给个人 ONE 的 "+model+" 转写，可能计费。结果替换编辑框中的字幕，继续？"))return;
      d.querySelector("form").inert=true;status.textContent="正在提取原声并转写…";
      try{
        const data=await api("/api/videos/"+encodeURIComponent(job.id)+"/transcribe",{method:"POST",body:{model,clips:edit.clips}});
        if(!d.open)return;
        rows=verifyCues(data.cues,total);paint();back.disabled=true;
      }catch(err){status.textContent=err.message}
      finally{d.querySelector("form").inert=false}
    };
    back.onclick=()=>{rows=prior;paint();back.disabled=true};
    translate.onclick=async()=>{
      try{
        const {cues,drop}=read();
        if(drop.size)throw Error("请先应用剪辑，再翻译保留的字幕");
        const language=q("select").value,glossary=q("[data-terms]").value;
        if(!confirm("向个人 ONE 发送字幕和术语，翻译为"+language+"。预计调用 "+Math.ceil(cues.length/30)+" 次脚本模型，可能计费。继续？"))return;
        d.querySelector("form").inert=true;
        const translated=[];
        for(let i=0;i<cues.length;i+=30){
          if(!d.open)return;
          status.textContent="翻译中 · "+(i+1)+" / "+cues.length;
          const batch=cues.slice(i,i+30);
          const {lines}=await api("/api/continuity",{method:"POST",body:{action:"translateCaptions",language,glossary,lines:batch.map(c=>c.text)}});
          if(lines?.length!==batch.length)throw Error("翻译不完整，原稿已保留");
          batch.forEach((c,j)=>translated.push({...c,text:lines[j]}));
        }
        prior=cues;rows=translated;paint();back.disabled=false;
      }catch(err){status.textContent=err.message}
      finally{d.querySelector("form").inert=false}
    };
  }
  paint();
}
function alignClipEffects(clips,audio){
  let time=0;
  const range=new Map();
  for(const c of clips){
    const end=time+c.end-c.start;
    if(!range.has(c.index))range.set(c.index,{start:+time.toFixed(3),end:+end.toFixed(3)});
    time=end;
  }
  return audio.filter(t=>{
    if(!Number.isInteger(t.follow))return true;
    const span=range.get(t.follow);
    if(!span)return false;
    Object.assign(t,span);
    return true;
  });
}

function cutMap43(clips,segments){
  let cursor=0,source=0;
  const starts=segments.map(s=>{
    const start=Number.isFinite(s.startSec)?s.startSec:source;
    source=start+s.durationSec;return start;
  });
  return clips.map((c,i)=>{
    const start=cursor;
    cursor=+(cursor+c.end-c.start).toFixed(6);
    return {i,start,end:cursor,source:starts[c.index]+c.start};
  });
}
function cutIssues43(edit,segments){
  const {clips,audio,captions,music}=edit;
  const valid=(n,max)=>Number.isFinite(n)&&n>=0&&n<=max;
  const issues=[];
  if(!Array.isArray(clips)||!clips.length||clips.length>120||!Array.isArray(audio)||audio.length>16||!Array.isArray(captions)||captions.length>300||!valid(music,1))return ["轨道数量或背景音量不符合要求"];
  let total=0;
  clips.forEach((c,i)=>{
    if(!Number.isInteger(c?.index)||!segments[c.index]||!valid(c.volume,2)||!valid(c.start,86400)||!valid(c.end,segments[c.index].durationSec+.05)||c.end-c.start<.1)issues.push("片段 "+(i+1)+" · 请核对入出点及音量");
    else total+=c.end-c.start;
  });
  for(const [kind,rows] of [["音频",audio],["字幕",captions]])rows.forEach((t,i)=>{
    const name=kind+" "+(i+1);
    if(!valid(t?.start,86400)||!valid(t?.end,Math.min(86400,total+.05))||t.end<=t.start)issues.push(name+" · 时间超出成片范围或顺序错误");
    else if(kind==="字幕"){
      if(typeof t.text!=="string"||!t.text.trim()||t.text.length>300)issues.push(name+" · 请填写 1–300 字");
    }else if(typeof t.id!=="string"||!t.id||t.id.length>100||typeof t.name!=="string"||t.name.length>200||!valid(t.offset,86400)||!valid(t.volume,2)||!valid(t.fadeIn??0,10)||!valid(t.fadeOut??0,10)||
      (t.follow!==undefined&&(!Number.isInteger(t.follow)||!segments[t.follow])))issues.push(name+" · 音源、偏移或音量错误");
  });
  return issues;
}
function ripple43(edit,lo,hi){
  if(!(lo>=0&&hi>lo))throw Error("请先设置有效的入点与出点");
  const next={...edit,clips:[],captions:[],audio:[]},round=v=>+v.toFixed(6);
  const parts=(a,b)=>[[a,Math.min(b,lo),0],[Math.max(a,hi),b,hi-lo]].filter(([x,y])=>y-x>1e-6);
  let cursor=0;
  for(const c of edit.clips){
    const end=round(cursor+c.end-c.start);
    for(const [a,b] of parts(cursor,end)){
      if(b-a<.099999)throw Error("保留片段不足 0.1 秒，请调整选区");
      next.clips.push({...c,start:round(c.start+a-cursor),end:round(c.start+b-cursor)});
    }
    cursor=end;
  }
  if(hi>cursor+.000001||!next.clips.length||next.clips.length>120)throw Error("请在片长内选择并保留 1–120 个片段");
  for(const t of edit.audio){
    for(const [a,b,shift] of parts(t.start,t.end)){
      const track={...t,start:round(a-shift),end:round(b-shift),offset:round(t.offset+a-t.start)};
      if(t.end>lo)delete track.follow;
      next.audio.push(track);
    }
  }
  if(next.audio.length>16)throw Error("拆分后超过 16 条音轨，请先精简音轨");
  for(const t of edit.captions){
    const kept=parts(t.start,t.end);
    if(!kept.length)continue;
    const [a,,left]=kept[0],[,b,right]=kept.at(-1);
    next.captions.push({...t,start:round(a-left),end:round(b-right)});
  }
  return next;
}
function importCut43(data,jobId,signature,segments){
  if(data?.schema!=="dsh-cut-1"||data.job!==jobId||data.signature!==signature||!data.edit)throw Error("工程与当前任务或分镜版本不匹配");
  const errors=cutIssues43(data.edit,segments);
  if(errors.length)throw Error(errors[0]);
  const {clips,audio,captions,music}=data.edit;
  return {clips:clips.map(({index,start,end,volume})=>({index,start,end,volume})),
    audio:audio.map(({id,name,start,end,offset,volume,follow,fadeIn,fadeOut})=>({id,name,start,end,offset,volume,follow,...(fadeIn!=null?{fadeIn}:{}),...(fadeOut!=null?{fadeOut}:{})})),
    captions:captions.map(({text,start,end})=>({text,start,end})),music};
}

function edl43(edit,segments,fps){
  if(![24,25,30,50,60].includes(fps))throw Error("请选择整数帧率");
  const stamp=n=>[Math.floor(n/fps/3600),Math.floor(n/fps/60)%60,Math.floor(n/fps)%60,n%fps].map(x=>String(x).padStart(2,"0")).join(":");
  const events=cutMap43(edit.clips,segments).map(({i,source,start,end})=>{
    const src=Math.round(source*fps),a=Math.round(start*fps),b=Math.round(end*fps);
    if(b<=a||src+b-a>=86400*fps||b>=86400*fps)throw Error("存在不足一帧的片段或时码超出 24 小时");
    return String(i+1).padStart(3,"0")+"  MASTER   V     C        "+[src,src+b-a,a,b].map(stamp).join(" ")+"\r\n* FROM CLIP NAME: MASTER.mp4";
  });
  return ["TITLE: DSH CUT","FCM: NON-DROP FRAME","",...events,""].join("\r\n");
}
function exchange43(job,edit,segments){
  const d=assetDialog("剪辑工程交换",`<p>CMX 3600 视频切点表以原片为唯一源文件。下载原片后命名为 MASTER.mp4，在剪辑软件中按 00:00:00:00 起始时码重新链接。</p>
    <label>时间线帧率（请与原片一致，仅整数非丢帧）<select name="fps" class="select">${[24,25,30,50,60].map(n=>`<option ${n===25?"selected":""}>${n}</option>`).join("")}</select></label>
    <small>EDL 仅含视频轨硬切。音量、音效与字幕不写入 EDL。原片已有的混音和压制字幕无法分离。</small>
    <div class="desk-row"><a href="${attr(job.videoUrl)}" download="MASTER.mp4">下载原片</a>
    <button type="button" class="btn" data-srt ${edit.captions.length?"":"disabled"}>新增字幕 SRT</button>
    <button type="button" class="btn" data-csv>剪辑清单 CSV</button></div>`,"导出视频轨 EDL",f=>saveFile43("DSH.edl",edl43(edit,segments,Number(f.get("fps")))));
  d.querySelector("[data-srt]").onclick=()=>saveFile43("DSH.srt",cueSrt([...edit.captions].sort((a,b)=>a.start-b.start)));
  d.querySelector("[data-csv]").onclick=()=>{
    const lines=cutMap43(edit.clips,segments).map(({i,source,start,end})=>{
      const c=edit.clips[i];
      return [i+1,c.index+1,source.toFixed(6),(source+end-start).toFixed(6),start,end,c.volume].join(",");
    });
    saveFile43("DSH.csv","\uFEFF片段,原镜号,源入秒,源出秒,时间线入秒,时间线出秒,音量\r\n"+lines.join("\r\n"),"text/csv");
  };
}

function bindCut(job){
  const root=document.getElementById("cut-workspace");
  if(!root)return;
  const base="/api/videos/"+job.id+"/versions";
  const segments=job.segments||[];
  const initial=()=>segments.map((s,index)=>({index,start:0,end:s.durationSec,volume:1}));
  let audio=[],captions=[],history=[],future=[],playback="";
  let clips=initial(),music=job.bgm?.volume??0,versions=[];
  const mix=job.options?.soundPlan;
  const editable=segments.length&&segments.every(s=>s.renderedFile);
  let head=0,markIn=null,markOut=null,zoom=1;
  const find43=s=>root.querySelector(s);
  root.trimLead=(index,seconds)=>{
    const pos=clips.findIndex(c=>c.index===index);
    if(pos<1||clips[pos-1].index!==index-1||clips[pos].start!==0||Math.abs(clips[pos-1].end-segments[index-1].durationSec)>.01)
      return toast("当前剪辑切点与质检原片不同，请手动核对","error");
    const lo=clips.slice(0,pos).reduce((n,c)=>n+c.end-c.start,0);
    try{
      const next=ripple43(snapshot(),lo,lo+seconds);
      if(!confirm("试剪镜 "+(index+1)+" 开头 "+seconds+" 秒并同步移动后续字幕和音效？受影响音效会解除绑定，可撤销。原片保留。"))return;
      remember();restore(next);draw();
      document.getElementById("jump-cut")?.click();
      root.seekShot20?.(index+1);
    }catch(err){toast(err.message,"error")}
  };
  function split43(i,n){
    const c=clips[i];
    if(clips.findIndex(item=>item.index===c.index)===i){
      for(const t of audio)if(t.follow===c.index)delete t.follow;
    }
    clips.splice(i,1,{...c,end:n},{...c,start:n});
  }
  function cutPanel43(){
    return `<details class="fine43"><summary>精剪预演 · 播放头分割与区间删除</summary>
      <div class="monitor43"><video playsinline preload="none" src="${attr(job.videoUrl||"")}"></video><output></output></div>
      <p class="hint">按剪辑顺序预演原片与新增字幕。叠加试听新增音轨，增益最多预演至 100%。原片背景音乐已经混入，最终混音和字幕样式以导出为准。</p><p data-preview-note role="status"></p>
      <div class="studio-row"><button data-cut="play43" class="btn btn-primary">播放</button>
      <button data-cut="back43" class="btn">−0.1 秒</button><button data-cut="forward43" class="btn">+0.1 秒</button>
      <button data-cut="split43" class="btn">在此分割</button><button data-cut="text43" class="btn">在此加字幕</button>
      <button data-cut="in43" class="btn">标入点</button><button data-cut="out43" class="btn">标出点</button>
      <button data-cut="erase43" class="btn">联动删除选区</button><button data-cut="clear43" class="btn">清除选区</button></div>
      <p class="hint">分割保留关联音效的完整时长并解除绑定。点时间轴选位置，聚焦播放头后用方向键微调，空格播放，I / O 标记，S 分割。删除会同步裁剪新增音轨和字幕。</p></details>
      <div class="studio-row"><strong data-clock43></strong><span data-marks43></span>
      <label>缩放 <select data-zoom43 class="select">${[1,2,4,8].map(n=>`<option value="${n}" ${zoom===n?"selected":""}>${n}×</option>`).join("")}</select></label></div>
      <div class="scroll43"><div class="timeline43" style="width:${zoom*100}%">
      <input type="range" aria-label="剪辑播放头" min="0" step=".01" data-head43>
      <div class="cut-ruler"></div><div class="track-bars"></div><div class="needle43"></div><div class="range43"></div></div></div>
      <div class="studio-row"><button class="btn" data-cut="backup43">下载工程 JSON</button><button class="btn" data-cut="exchange43">交换 EDL / CSV / SRT</button>
      <label class="btn">恢复工程<input hidden type="file" accept=".json" data-import43></label>
      <span class="hint">仅包含剪辑参数，需在同一任务恢复。</span></div><div data-check43 role="status"></div>`;
  }
  function bindFine43(open){
    const panel=find43(".fine43"),video=find43(".monitor43 video"),play=find43('[data-cut="play43"]'),slider=find43("[data-head43]");
    panel.open=open;
    let current=-1,frame;
    const voices=audio.map(t=>{
      const el=new Audio("/api/bgm/"+encodeURIComponent(t.id));el.preload="none";return el;
    });
    const requested=new Set();
    const silence=()=>{for(const el of voices)if(!el.paused)el.pause();requested.clear()};
    const stop=()=>{if(frame!=null)cancelAnimationFrame(frame);if(!video.paused)video.pause();silence();play.textContent="播放"};
    panel.stop43=stop;
    function listen(){
      if(video.paused||video.seeking||video.readyState<2){silence();return}
      video.volume=Math.max(0,Math.min(1,clips[current].volume));
      voices.forEach((el,i)=>{
        const t=audio[i],at=head-t.start+t.offset;
        if(head<t.start||head>=t.end||at>=el.duration||!t.volume){
          if(!el.paused)el.pause();requested.delete(el);return;
        }
        const duration=Math.min(t.end-t.start,Number.isFinite(el.duration)?el.duration-t.offset:Infinity);
        const fadeIn=Math.min(t.fadeIn||0,duration/2),fadeOut=Math.min(t.fadeOut||0,duration/2);
        const elapsed=head-t.start;
        const gain=Math.min(1,fadeIn?elapsed/fadeIn:1,fadeOut?(duration-elapsed)/fadeOut:1);
        el.volume=Math.max(0,Math.min(1,t.volume*gain));
        if(!requested.has(el)||Math.abs(el.currentTime-at)>.15)el.currentTime=at;
        if(requested.has(el))return;
        requested.add(el);
        void el.play().catch(err=>{
          if(panel.isConnected&&err.name!=="AbortError")panel.querySelector("[data-preview-note]").textContent="部分音轨无法试听，请核对文件或浏览器播放权限";
        });
      });
    }
    panel.ontoggle=()=>{if(!panel.open)stop();else sync(true)};
    function sync(seek=false){
      const map=cutMap43(clips,segments),total=Math.max(0,map.at(-1).end);
      head=Math.max(0,Math.min(head,total));
      const row=map.find(r=>r.end>head)||map.at(-1);
      slider.max=String(total);slider.value=String(head);
      find43("[data-clock43]").textContent="镜 "+(clips[row.i].index+1)+" · "+head.toFixed(2)+" / "+total.toFixed(2)+" 秒";
      find43("[data-marks43]").textContent=[markIn,markOut].some(v=>v!==null)?"选区 "+(markIn??"—")+" 至 "+(markOut??"—")+" 秒":"";
      find43(".needle43").style.left=100*head/(total||1)+"%";
      const band=find43(".range43");
      band.hidden=markIn===null||markOut===null||markOut<=markIn;
      if(!band.hidden){band.style.left=100*markIn/total+"%";band.style.width=100*(markOut-markIn)/total+"%"}
      find43(".monitor43 output").textContent=captions.filter(c=>c.start<=head&&c.end>head).map(c=>c.text).join(" · ");
      if(panel.open&&seek&&total>0){
        current=row.i;video.currentTime=Math.max(0,row.source+head-row.start);
      }
      return row;
    }
    const tick=()=>{
      if(!root.isConnected||!panel.isConnected||!panel.open)return stop();
      const row=cutMap43(clips,segments)[current];
      if(!row)return stop();
      if(!video.seeking){
        head=Math.max(row.start,row.start+video.currentTime-row.source);
        if(head>=row.end||video.ended){
          head=row.end;sync(true);
          if(current===row.i)return stop();
          if(video.paused)void video.play().catch(stop);
        }else sync();
      }
      listen();frame=requestAnimationFrame(tick);
    };
    function move(t){stop();head=t;sync(true)}
    slider.oninput=()=>move(Number(slider.value));
    slider.onkeydown=e=>{
      const op={" ":"play43",s:"split43",i:"in43",o:"out43",arrowleft:"back43",arrowright:"forward43"}[e.key.toLowerCase()];
      if(op&&!e.ctrlKey&&!e.metaKey&&panel.open){e.preventDefault();find43('[data-cut="'+op+'"]').click()}
    };
    find43("[data-zoom43]").onchange=e=>{zoom=Number(e.target.value);find43(".timeline43").style.width=zoom*100+"%"};
    find43("[data-import43]").onchange=async e=>{
      const file=e.target.files[0];e.target.value="";
      if(!file)return;
      try{
        if(file.size>2000000)throw Error("工程文件超过 2 MB");
        const next=importCut43(JSON.parse(await file.text()),job.id,exchangeSignature,segments);
        if(!panel.isConnected||panel.closest("[inert]")||!confirm("恢复这个任务的工程参数？当前编辑可撤销。"))return;
        remember();restore(next);head=0;markIn=markOut=null;draw();
      }catch(err){toast(err.message,"error")}
    };
    panel.action=k=>{
      if(k==="exchange43"){
        const edit=snapshot(),errors=cutIssues43(edit,segments);
        if(errors.length)return toast(errors[0],"error");
        return exchange43(job,edit,segments);
      }
      if(k==="backup43"){
        const edit=snapshot(),errors=cutIssues43(edit,segments);
        if(errors.length)return toast(errors[0],"error");
        const a=document.createElement("a");
        a.href=URL.createObjectURL(new Blob([JSON.stringify({schema:"dsh-cut-1",job:job.id,signature:exchangeSignature,edit})],{type:"application/json"}));
        a.download="DSH-"+job.id+".json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);return;
      }
      if(k==="play43"){
        if(!video.paused)return stop();
        if(cutIssues43(snapshot(),segments).length)return toast("请先修正时间轴检查中的错误","error");
        if(head>=duration())head=0;
        document.querySelector(".player-card video")?.pause();
        sync(true);play.textContent="暂停";
        cancelAnimationFrame(frame);frame=requestAnimationFrame(tick);
        void video.play().catch(()=>{stop();toast("无法播放，请检查原片","error")});return;
      }
      stop();
      if(k==="back43"||k==="forward43")return move(+(head+(k==="back43"?-.1:.1)).toFixed(3));
      if(k==="in43")markIn=+head.toFixed(3);
      if(k==="out43")markOut=+head.toFixed(3);
      if(k==="clear43")markIn=markOut=null;
      if(k==="split43"){
        const row=sync(),c=clips[row.i],n=+(c.start+head-row.start).toFixed(6);
        if(clips.length>=120||n-c.start<.1||c.end-n<.1)return toast("请保留两侧至少 0.1 秒，最多 120 段","error");
        remember();split43(row.i,n);draw();find43("[data-head43]").focus();return;
      }
      if(k==="text43"){
        if(captions.length>=300||head>=duration())return toast("请检查字幕数量和播放位置","error");
        remember();captions.push({text:"新字幕",start:+head.toFixed(3),end:Math.min(duration(),+(head+3).toFixed(3))});draw();
        find43('[data-track="captions"][data-n="'+(captions.length-1)+'"] [name=text]')?.select();return;
      }
      if(k==="erase43"){
        try{
          if(markIn===null||markOut===null)throw Error("请先标入点和出点");
          const next=ripple43(snapshot(),markIn,markOut),errors=cutIssues43(next,segments);
          if(errors.length)throw Error(errors[0]);
          if(!confirm("删除 "+markIn+" 至 "+markOut+" 秒并前移后续内容？受影响音效将解除镜头绑定，跨界字幕请复核。"))return;
          remember();restore(next);head=markIn;markIn=markOut=null;draw();return;
        }catch(err){toast(err.message,"error")}
      }
      sync();
    };
    panel.sync43=()=>{stop();sync(true)};
    sync(open);
  }
  let cutStatus="剪辑改动会自动保存到此浏览器";
  function draw(){
    const open43=find43(".fine43")?.open||false;
    find43(".fine43")?.stop43?.();
    audio=alignClipEffects(clips,audio);
    root.innerHTML=`<div class="card-body"><div class="studio-row"><strong>剪辑与版本</strong>
      <span class="hint">独立导出，原片保留。字幕跟随已渲染镜头。</span></div>
      ${editable?`<div class="track-panel">
      ${mix?`<details class="mix-notes" open><summary>声音策划 · ${mix.bpm} BPM · ${esc(mix.music)}</summary>
        <p class="hint">推荐音效跟随该镜首次出现的片段。拖动音效或修改时间可解除联动。</p>
        ${mix.effects.map(e=>`<label class="btn btn-sm">＋ 镜 ${e.index} · ${esc(e.cue)}<input hidden type="file" accept="audio/*" data-sfx="${e.index}"></label>`).join("")}</details>`:""}
      <div class="studio-row"><strong>多轨时间轴</strong>
      <button data-cut="undo" class="btn btn-sm" ${history.length?"":"disabled"}>撤销</button>
      <button data-cut="redo" class="btn btn-sm" ${future.length?"":"disabled"}>重做</button>
      <button data-cut="smooth" class="btn btn-sm">柔化重叠音轨</button>
      <button data-cut="transcript" class="btn btn-primary btn-sm">文字剪辑与字幕翻译</button>
      <button data-cut="caption" class="btn btn-sm">＋ 字幕</button>
      <label class="btn btn-sm">＋ 配音 / 音效<input type="file" accept="audio/*" hidden id="track-file"></label>
      <button data-cut="save" class="btn btn-sm">手动存档</button>
      <button data-cut="load" class="btn btn-sm">载入手动存档</button></div>
      <p class="hint" role="status" id="cut-saved">${esc(cutStatus)}</p>
      ${cutPanel43()}
      ${audio.length?'<small>环境音可跨镜铺放，重叠部分分别设置淡出和淡入。每端最多 10 秒，实际不超过音轨可用时长的一半。</small>':""}<div class="track-edit">${audio.map((t,i)=>trackEditor(t,i,"audio")).join("")}${captions.map((t,i)=>trackEditor(t,i,"captions")).join("")}</div></div><div class="cut-table">
      ${clips.map((c,i)=>`<div class="cut-row" data-pos="${i}">
      <button class="btn btn-ghost" data-cut="seek">▶ 镜 ${c.index+1}</button>
      <span class="truncate">${esc(segments[c.index].narration)}</span>
      <label>入点 <input type="number" min="0" step="0.1" data-prop="start" value="${c.start}"></label>
      <label>出点 <input type="number" min="0" step="0.1" data-prop="end" value="${c.end}"></label>
      <label>原声 <input type="range" min="0" max="2" step="0.05" data-prop="volume" value="${c.volume}"></label>
      <span><button class="btn btn-sm" data-cut="split">分割</button><button class="btn btn-sm" data-cut="up">上移</button><button class="btn btn-sm" data-cut="down">下移</button>
      <button class="btn btn-sm" data-cut="drop">移除</button></span></div>`).join("")}</div>
      <div class="studio-row">${job.bgm?`<label>背景音乐 · ${esc(job.bgm.name)} <input id="mix-gain" type="range" min="0" max="1" step=".01" value="${music}"></label>`:""}
      ${job.bgm?'<button data-cut="beat" class="btn">按背景音乐卡点</button>':""}
      <button data-cut="reset" class="btn btn-ghost">重置剪辑</button>
      <button data-cut="export" class="btn btn-primary">导出新版本</button><span id="cut-time"></span></div>`:'<p>当前任务无可用分镜文件。</p>'}
      <div id="version-player"></div><div id="version-links"></div></div>`;
    ruler();links();saveCut();if(editable)bindFine43(open43);
    for(const field of root.querySelectorAll("#track-file,[data-sfx]"))field.onchange=async()=>{
      if(!field.files[0])return;
      if(audio.length>=16)return toast("音轨已达到 16 条上限","error");
      try{
        field.disabled=true;
        const a=await uploadBgmFile(field.files[0]);
        if(!field.isConnected)return;
        const pos=field.dataset.sfx?clips.findIndex(c=>c.index===Number(field.dataset.sfx)-1):0;
        if(pos<0)return toast("该镜头已移除","error");
        const start=Number(clips.slice(0,pos).reduce((n,c)=>n+c.end-c.start,0).toFixed(3));
        const end=field.dataset.sfx?Number((start+clips[pos].end-clips[pos].start).toFixed(3)):duration();
        remember();audio.push({id:a.id,name:a.name,start,end,offset:0,volume:.65,...(field.dataset.sfx?{follow:clips[pos].index}:{})});draw();
      }catch(err){toast(err.message,"error")}finally{field.disabled=false}
    };
  }
  const duration=()=>Number(clips.reduce((n,c)=>n+c.end-c.start,0).toFixed(3));
  const snapshot=()=>structuredClone({clips,audio,captions,music});
  const restore=o=>{clips=structuredClone(o.clips);audio=structuredClone(o.audio||[]);captions=structuredClone(o.captions||[]);music=o.music};
  function remember(){history.push(snapshot());if(history.length>50)history.shift();future=[]}
  const draftKey="cut3:"+state.user.id+":"+job.id;
  const autoKey=draftKey+":auto";
  const signature=JSON.stringify(segments.map(s=>[s.index,s.durationSec,s.renderedFile]));
  const exchangeSignature=JSON.stringify([signature,job.bgm?.id||""]);
  let stored=null,blocked=false;
  const compatible=o=>Array.isArray(o?.clips)&&o.clips.length&&o.clips.every(c=>segments[c.index]&&Number.isFinite(c.start)&&Number.isFinite(c.end))&&
    Array.isArray(o.audio||[])&&Array.isArray(o.captions||[]);
  if(editable)try{
    stored=localStorage.getItem(autoKey);
    if(stored){
      const saved=JSON.parse(stored);
      if(saved.signature===signature&&compatible(saved.edit)){
        restore(saved.edit);
        if(saved.bgm!==(job.bgm?.id||"")||saved.originalGain!==job.bgm?.volume)music=job.bgm?.volume??0;
        cutStatus="已恢复本机剪辑 · "+formatDate(saved.at);
      }else{
        blocked=true;cutStatus="原片或分镜已变化，已暂停自动覆盖。请手动存档后继续。";
      }
    }
  }catch{blocked=true;cutStatus="本机剪辑记录不可读，请手动存档"}
  let lastCut=JSON.stringify(snapshot());
  function saveCut(force=false){
    if(!editable||!root.isConnected)return;
    const edit=snapshot(),text=JSON.stringify(edit);
    if(!force&&(blocked||text===lastCut))return;
    try{
      if(!force&&localStorage.getItem(autoKey)!==stored){
        blocked=true;cutStatus="其他页面已修改此剪辑，自动保存已暂停。可手动存档保留当前版本。";
      }else{
        const value=JSON.stringify({edit,signature,at:new Date().toISOString(),bgm:job.bgm?.id||"",originalGain:job.bgm?.volume});
        localStorage.setItem(autoKey,value);
        stored=value;lastCut=text;blocked=false;
        cutStatus="已自动保存到本机 · "+new Date().toLocaleTimeString();
      }
    }catch{cutStatus="保存失败，请检查本机存储空间，暂勿刷新页面"}
    root.querySelector("#cut-saved").textContent=cutStatus;
    root.querySelector('[data-cut="undo"]').disabled=!history.length;
    root.querySelector('[data-cut="redo"]').disabled=!future.length;
  }
  function ruler(){
    if(!editable)return;
    const rail=root.querySelector(".cut-ruler");rail.replaceChildren();
    let length=0;
    let drag;
    for(const [position,c] of clips.entries()){
      const block=document.createElement("span");
      block.textContent=String(c.index+1);
      block.onclick=()=>{
        const panel=find43(".fine43");
        panel.stop43();head=cutMap43(clips,segments)[position].start;panel.open=true;panel.sync43();
      };
      block.draggable=true;block.title="拖动镜头排序";
      block.ondragstart=()=>{drag=position};
      block.ondragover=e=>e.preventDefault();
      block.ondrop=e=>{
        e.preventDefault();if(drag==null||drag===position)return;
        remember();clips.splice(position,0,clips.splice(drag,1)[0]);draw();
      };
      block.style.flexGrow=String(Math.max(.1,c.end-c.start));
      rail.append(block);length+=c.end-c.start;
    }
    const bars=root.querySelector(".track-bars");
    bars.innerHTML=[...audio,...captions].map((t,i)=>`<div class="track-lane"><span class="${t.id?"sound":"words"}" data-lane="${i}" style="left:${100*t.start/length}%;width:${100*(t.end-t.start)/length}%">${esc(t.name||t.text)}</span></div>`).join("");
    bars.querySelectorAll("[data-lane]").forEach(b=>b.onpointerdown=e=>{
      find43(".fine43")?.stop43?.();
      const t=[...audio,...captions][Number(b.dataset.lane)],x=e.clientX,origin=t.start,len=t.end-t.start,w=b.parentElement.clientWidth;
      remember();b.setPointerCapture(e.pointerId);
      b.onpointermove=ev=>{
        delete t.follow;
        t.start=Math.max(0,Math.min(length-len,origin+(ev.clientX-x)*length/w));
        t.start=Number(t.start.toFixed(2));t.end=Number((t.start+len).toFixed(2));b.style.left=100*t.start/length+"%";
      };
      b.onlostpointercapture=()=>draw();
    });
    const errors=cutIssues43(snapshot(),segments);
    const sorted=captions.slice().sort((a,b)=>a.start-b.start);
    const hints=[];
    if(sorted.some((t,i)=>i&&t.start<sorted[i-1].end))hints.push("字幕有重叠");
    if(sorted.some(t=>Array.from(t.text).length>10*(t.end-t.start)))hints.push("部分字幕超过每秒 10 字");
    find43("[data-check43]").textContent=errors.length?"导出前修正 · "+errors.join(" / "):"时间轴检查通过"+(hints.length?" · 建议复核 "+hints.join("、"):"");
    find43(".fine43").sync43?.();
    root.querySelector("#cut-time").textContent="预计 "+length.toFixed(1)+" 秒";
  }
  function links(){
    root.querySelector("#version-player").innerHTML=playback?`<h4>已导出版本预览</h4><video controls playsinline preload="metadata" style="background:#151c31;border-radius:14px;width:100%;max-height:60vh" src="${base}/${attr(playback)}"></video>`:"";
    root.querySelector("#version-links").innerHTML=versions.map((r,i)=>`<div class="studio-row">
      <strong>${r.edit?"剪辑版":"修改前原片"}</strong>${new Date(Number(r.name.split("-")[0])).toLocaleString()}
      <button type="button" class="btn btn-sm" data-cut="audit" data-id="${i}">检查此版画面</button><button class="btn btn-sm" data-cut="preview" data-id="${i}">回放此版</button>
      <a class="btn btn-sm" href="${base}/${attr(r.name)}" download>下载 MP4</a>
      ${r.edit&&editable?'<button class="btn btn-sm" data-cut="restore" data-id="'+i+'">载入剪辑参数</button>':""}</div>`).join("");
  }
  root.onfocusin=e=>{if(e.target.matches("input:not([type=file]):not([data-head43])"))remember()};
  root.oninput=e=>{
    if(e.target.matches("[data-head43],[data-zoom43],[data-import43]"))return;
    const line=e.target.closest("[data-track]");
    if(line){
      const t=(line.dataset.track==="audio"?audio:captions)[Number(line.dataset.n)];
      if(e.target.name==="start"||e.target.name==="end"){
        delete t.follow;line.querySelector("[data-linked]")?.remove();
      }
      t[e.target.name]=e.target.name==="text"?e.target.value:Number(e.target.value);
      ruler();saveCut();return;
    }
    if(e.target.id==="mix-gain")music=Number(e.target.value);
    const prop=e.target.dataset.prop;
    if(prop){
      clips[Number(e.target.closest("[data-pos]").dataset.pos)][prop]=Number(e.target.value);
      audio=alignClipEffects(clips,audio);
      audio.forEach((t,n)=>{
        if(!Number.isInteger(t.follow))return;
        const row=root.querySelector('[data-track="audio"][data-n="'+n+'"]');
        for(const key of ["start","end"])row.querySelector('[name="'+key+'"]').value=t[key];
      });
      ruler();
    }
    saveCut();
  };
  root.onclick=async e=>{
    const button=e.target.closest("[data-cut]");
    if(!button)return;
    const k=button.dataset.cut,i=Number(button.closest("[data-pos]")?.dataset.pos);
    if(k.endsWith("43"))return find43(".fine43").action(k);
    find43(".fine43")?.stop43?.();
    if(k==="smooth"){
      const sorted=[...audio].sort((a,b)=>a.start-b.start);
      const updates=[];
      for(let n=1;n<sorted.length;n++){
        const a=sorted[n-1],b=sorted[n],overlap=a.end-b.start;
        if(overlap<=0||a.start===b.start||a.end>=b.end||overlap>2||a.fadeOut||b.fadeIn)continue;
        const seconds=Math.min(overlap,(a.end-a.start)/2,(b.end-b.start)/2);
        updates.push({a,b,seconds});
      }
      if(!updates.length)return toast("请先让相邻音轨交叠 0 至 2 秒，已设淡化的切点会跳过");
      if(!confirm("为 "+updates.length+" 组重叠音轨设置前段淡出、后段淡入？不会移动音轨，可撤销。"))return;
      remember();
      for(const {a,b,seconds} of updates)a.fadeOut=b.fadeIn=seconds;
      draw();return;
    }
    if(k==="transcript"){
      const before=snapshot();
      transcriptEditor(job,before,next=>{
        if(!root.isConnected||JSON.stringify(snapshot())!==JSON.stringify(before))throw Error("时间轴已变化，请重新打开文字剪辑。");
        remember();restore(next);draw();
      });
      return;
    }
    if(k==="audit"){const v=versions[Number(button.dataset.id)];return visualReview(job,v.name,v.edit?"剪辑版":"归档版")}
    if(k==="preview"){
      playback=versions[Number(button.dataset.id)].name;links();
      const video=root.querySelector("#version-player video");video.scrollIntoView({block:"center"});void video.play().catch(()=>{});return;
    }
    if(k==="beat"){
      if(clips.length<2)return toast("至少需要两个镜头","error");
      if(audio.length||captions.length)return toast("请在添加额外音轨和字幕前完成卡点，避免错位","error");
      const before=JSON.stringify(snapshot());
      let context;
      button.disabled=true;button.textContent="分析节拍中…";
      try{
        const response=await fetch(job.bgm.url);
        if(!response.ok)throw Error("背景音乐读取失败");
        context=new AudioContext();
        const buffer=await context.decodeAudioData(await response.arrayBuffer());
        const peaks=musicPeaks(buffer.getChannelData(0),buffer.sampleRate);
        const result=snapMusic(clips,peaks,buffer.duration);
        if(!button.isConnected||before!==JSON.stringify(snapshot()))return;
        if(!result.changed)return toast("没有找到合适的重拍，保留当前剪辑");
        if(!confirm("可对齐 "+result.changed+" 处切点，片长从 "+duration()+" 秒变为 "+result.seconds.toFixed(2)+" 秒。每镜最多裁去末尾 0.35 秒，可能截断台词。应用后可撤销，继续吗？"))return;
        remember();clips=result.edits;draw();
      }catch(err){toast(err.message,"error")}
      finally{if(context)void context.close();button.disabled=false;button.textContent="按背景音乐卡点"}
      return;
    }
    if(k==="save"){try{
      if(blocked&&!confirm("将当前剪辑设为本机最新版本并覆盖手动存档？"))return;
      localStorage.setItem(draftKey,JSON.stringify(snapshot()));saveCut(true);toast("已保存到本机","success")}catch{toast("本机存储不可用","error")}return}
    if(k==="load"){
      let o;
      try{o=JSON.parse(localStorage.getItem(draftKey)||"null")}catch{return toast("无法读取手动存档","error")}
      if(!compatible(o)||cutIssues43(o,segments).length)return toast("没有匹配的手动存档","error");
      remember();restore(o);draw();return;
    }
    if(k==="add")return editLink();
    if(k==="undo"||k==="redo"){
      const src=k==="undo"?history:future;
      if(src.length){(k==="undo"?future:history).push(snapshot());restore(src.pop());draw()}return;
    }
    if(!["export","seek"].includes(k))remember();
    if(k==="caption"&&captions.length<300)captions.push({text:"新字幕",start:0,end:Math.min(3,duration())});
    if(k==="remove-track"){
      const line=button.closest("[data-track]");
      (line.dataset.track==="audio"?audio:captions).splice(Number(line.dataset.n),1);
    }
    if(k==="seek"){
      const player=document.querySelector(".player-card video");
      if(player){player.currentTime=segments[clips[i].index].startSec+clips[i].start;player.scrollIntoView({block:"center"});}
      return;
    }
    if(k==="export"){
      const errors=cutIssues43(snapshot(),segments);
      if(errors.length)return toast(errors[0],"error");
      find43(".fine43").sync43();
      if(clips.some(c=>c.start<0||c.end-c.start<.1||c.end>segments[c.index].durationSec+.05))return toast("请核对入点、出点和镜头总时长","error");
      root.querySelectorAll("button,input").forEach(b=>b.disabled=true);
      root.querySelector(".track-panel").inert=true;
      button.textContent="正在合成…";
      try{const exported=await api(base,{method:"POST",body:snapshot()});playback=exported.name;versions=await api(base);toast("新版本已保存","success")}
      catch(err){toast(err.message,"error")}
    }
    if(k==="restore"){const edit=versions[Number(button.dataset.id)].edit;restore(edit)}
    if(k==="reset"){head=0;markIn=markOut=null;audio=[];captions=[];clips=initial();music=job.bgm?.volume??0}
    if(k==="split"){
      const c=clips[i];
      if(clips.length>=120)return toast("最多 120 段","error");
      const val=prompt("输入原镜头内的分割时间（秒）",((c.start+c.end)/2).toFixed(2));
      if(val===null)return;
      const n=Number(val);
      if(!Number.isFinite(n)||n-c.start<.1||c.end-n<.1)return toast("请在镜头入点和出点之间分割","error");
      split43(i,n);
    }
    if(k==="drop"&&clips.length>1){
      const index=clips[i].index;
      if(clips.filter(c=>c.index===index).length===1&&audio.some(t=>t.follow===index)&&!confirm("同时移除此镜关联的音效？可通过撤销恢复。"))return;
      clips.splice(i,1);
    }
    if(k==="up"||k==="down"){const j=i+(k==="up"?-1:1);if(clips[j])[clips[i],clips[j]]=[clips[j],clips[i]]}
    draw();
  };
  root.seekShot20=n=>{
    if(!editable)return;
    const pos=clips.findIndex(c=>c.index===n-1);
    if(pos<0)return toast("本镜已从当前剪辑中移除");
    find43(".cut-ruler").children[pos]?.click();
  };
  draw();api(base).then(rows=>{versions=rows;links()}).catch(e=>toast(e.message,"error"));
}

document.addEventListener("click",async e=>{
  const button=e.target.closest("#one-apply");
  if(!button)return;
  const field=document.getElementById("one-shared");
  const apiKey=field.value.trim();
  if(!apiKey)return toast("请填写 ONE 密钥","error");
  if(!confirm("将先检查 ONE 模型列表，再替换当前账号的脚本、角色图、视频和配音渠道及密钥。未保存的设置会丢失，是否继续？"))return;
  button.disabled=true;
  try{
    const catalog=await api("/api/settings/script/models",{method:"POST",body:{apiKey}});
    if(!catalog.models?.length)throw Error("未读取到可用脚本模型，配置未修改");
    await api("/api/settings",{method:"PUT",body:{
      script:{provider:"auto",apiKey},imageGen:{provider:"airongce",apiKey},
      videoGen:{channel:"airongce-seedance",provider:"http",apiKey},tts:{provider:"airongce",apiKey}
    }});
    field.value="";state.settings=null;await renderSettings();toast("ONE 渠道已更新，请核对各项模型权限","success");
  }catch(err){toast(err.message,"error")}finally{button.disabled=false}
});

async function runTeam(){
  const preview=state.scriptPreview,chat=ensureScriptChat();
  if(!preview?.script||chat.pending)return;
  if(state.previewStale)return toast("请先更新预览","error");
  if(!state.settings?.script?.apiKeySet)return toast("请先在设置中配置脚本模型","error");
  const notes=document.getElementById("series-bible")?.value||"";
  if(notes.length>1750)return toast("协作设定请精简至 1750 字内","error");
  if(!confirm("将把当前剧本、分镜和跨集设定发给 ONE 脚本模型，按三个角色依次调用，最多 3 次，可能产生费用。结果供预览，不会自动覆盖。"))return;
  const stages=[
    ["编剧","保留原剧情，增强开场冲突、人物动机和结尾悬念。返回完整分镜。"],
    ["导演","按现有分镜设计景别、运镜、转场和人物站位，保留台词。返回完整分镜。"],
    ["场记","按镜号检查衣着、时间、场景、持物和人物关系的矛盾。只回复检查结果，不改稿。"]
  ];
  let script=structuredClone(preview.script);
  const current=()=>state.scriptPreview===preview&&state.scriptChat===chat&&state.route.name==="create";
  chat.pending=true;
  try{
    for(const [role,goal] of stages){
      if(!current()||state.previewStale)return;
      const message=role+"任务："+goal+" 跨集约束："+notes;
      chat.messages.push({role:"user",text:role+" · "+goal});
      renderPreview(preview);
      const data=await api("/api/scripts/refine",{method:"POST",body:{
        topic:preview.topic,story:preview.story,script,cast:preview.cast??[],
        settings:{durationMode:preview.durationMode,targetDurationSec:preview.targetDurationSec??15,
          segmentsMode:"fixed",maxSegments:script.segments.length,visualStyle:preview.visualStyle,dialogue:script.segments.some(s=>s.lines?.length)},
        messages:[{role:"user",content:message}]
      }});
      if(!current())return;
      if(data.script&&role!=="场记")script=data.script;
      chat.messages.push({role:"assistant",text:role+" · "+data.reply,...(role!=="场记"&&data.script?{script,review:data.review}:{})});
    }
  }catch(error){if(current())toast(error.message,"error")}
  finally{chat.pending=false;if(current())renderPreview(preview)}
}

function setLook(id){
  const status=document.getElementById("look-status");
  if(id)status.dataset.id=id;
  else delete status.dataset.id;
  status.textContent=id?"已锁定 · "+id.slice(0,8):"未锁定";
}
function bindDrama(saved){
  const $=id=>document.getElementById(id);
  const last=$("last-film"),summary=$("previous-summary"),plan=$("drama-plan");
  const status=$("drama-status"),stop=$("stop-drama"),links=$("drama-jobs");
  const post=(path,body)=>api(path,{method:"POST",body});
  const act=(action,fields)=>post("/api/continuity",{action,...fields});
  const add=job=>last.add(new Option(job.topic+" · "+formatDate(job.createdAt),job.id));
  api("/api/videos").then(({jobs})=>{
    jobs.filter(j=>j.state==="succeeded").forEach(add);
    if(last.dataset.restore){last.value=last.dataset.restore;delete last.dataset.restore}
  }).catch(()=>last.options[0].text="无成片读取权限");
  last.onchange=()=>summary.value="";
  $("clear-look").onclick=()=>setLook();
  $("apply-summary").onclick=()=>{
    const story=$("story"),text="前情："+summary.value.trim()+"\n"+story.value;
    if(!summary.value.trim()||text.length>6000)return toast("请填写前情并确保合计不超过 6000 字","error");
    story.value=text;story.dispatchEvent(new Event("input"));
  };
  let materialIds;
  const libraryButton=$("project-library");
  libraryButton.restoreSelection=ids=>{
    materialIds=ids;
    libraryButton.textContent=ids?.length?"已选 "+ids.length+" 项":"选择项目素材";
  };
  libraryButton.onclick=async()=>{
    try{
      const {materials}=await api("/api/materials");
      assetDialog("项目匹配范围",assetChoices(materials,"material",materialIds||[]),"确定",f=>{
        libraryButton.restoreSelection(f.getAll("material"));
        libraryButton.dataset.materials=JSON.stringify(materialIds);
        void state.desk?.flush();
      });
    }catch(err){toast(err.message,"error")}
  };
  let stopped=false,busy=false,requestId="",lastRequest="";
  stop.onclick=()=>{stopped=true;status.textContent="已停止等待，已发出的请求可能仍在执行"};
  function guard(){
    if(stopped||!status.isConnected)throw Error("已停止后续提交");
  }
  for(const key of ["freeze-look","analyze-film","plan-drama","run-drama"]){
    $(key).onclick=async()=>{
      if(busy)return;
      busy=true;stopped=false;
      const controls=Array.from(status.closest("details").querySelectorAll("input,button,select,textarea"));
      controls.forEach(c=>c.disabled=c!==stop||key==="run-drama");
      const v=readCreateForm(),notes=$("series-bible").value,model=$("vision-model").value;
      const series=$("series-title").value.trim(),count=Number($("batch-count").value);
      const first=Number($("episode-no").value),lookId=$("look-status").dataset.id;
      const join=$("join-tail").checked,vision=$("auto-analyze").checked;
      let previous=last.value,context=summary.value.trim();
      try{
        if(key==="freeze-look"){
          const data=await act("freeze",{castIds:v.castIds,notes});guard();
          setLook(data.lookId);status.textContent="定妆已冻结。修改外观或角色后，请重新锁定。";return;
        }
        if(key==="analyze-film"){
          if(!previous)throw Error("请先选择上一集");
          if(!confirm("将从成片抽取 5 帧发给 ONE 视觉模型分析，可能计费。继续？"))return;
          status.textContent="正在分析成片…";
          const result=await act("analyze",{jobId:previous,model});guard();
          summary.value=result.summary;status.textContent="请核对前情，抽帧可能遗漏动作或对白。";return;
        }
        if(!series||!Number.isInteger(first)||first<1||!Number.isInteger(count)||count<1||count>30||first+count-1>9999)
          throw Error("请填写剧名、起始集和 1–30 集的制作数量");
        if(key==="plan-drama"){
          if(!confirm("向 ONE 提交主题、剧本、前情和设定，生成大纲并替换当前列表，可能计费。继续？"))return;
          status.textContent="正在规划分集…";
          const data=await act("outline",{idea:[series,"从第"+first+"集开始",notes,context,v.topic,v.story].join("\n"),count});guard();
          plan.value=data.items.join("\n");status.textContent="请审核大纲，每行一集。";return;
        }
        const items=plan.value.split(/\n/).map(x=>x.trim()).filter(Boolean);
        if(items.length!==count||items.some(x=>x.length>800))throw Error("请按集数填写大纲，每行一集，每集最多 800 字");
        if(join&&first>1&&!previous)throw Error("续集接续需要选择上一集成片");
        if((join||lookId)&&!v.videoGenEnabled)throw Error("请先开启 AI 视频");
        if(join||lookId){await act("check",{lookId});guard()}
        const reserve=Math.round(Number($("episode-reserve").value)*100);
        const budget=Math.round(Number($("project-budget").value)*100);
        if(!(reserve>0&&budget>0)||reserve*count>budget)throw Error("请填写每集预留和项目预算，预留总额不能超过预算");
        const settings=await ensureSettings();guard();
        if(!settings.script.apiKeySet||settings.script.provider==="offline")throw Error("请先配置 ONE 在线剧本模型");
        const body={series,first,items,localCheck:$("series-check").checked,materialIds,notes,model,context,previous,join,vision,lookId,reserve,budget,
          castIds:v.castIds,visualStyle:v.visualStyle,dialogue:v.dialogue,
          ...(v.durationAuto?{durationMode:"auto"}:{targetDurationSec:v.targetDurationSec}),
          ...(v.segmentsAuto?{segmentsMode:"auto"}:{maxSegments:v.maxSegments}),
          subtitlesEnabled:v.subtitlesEnabled,videoGenEnabled:v.videoGenEnabled,videoModel:v.videoGenEnabled?v.videoModel:undefined,
          aspectRatio:v.aspectRatio,ttsProvider:settings.tts.provider,voice:v.voice||undefined};
        const fingerprint=JSON.stringify(body);
        if(lastRequest!==fingerprint){requestId=crypto.randomUUID();lastRequest=fingerprint}
        if(!confirm("后台制作 "+count+" 集，最多 "+(v.videoGenEnabled?count*v.maxSegments:0)+" 个 AI 镜头，"+(vision?count-1:0)+" 次前情分析。预留合计 ¥"+(reserve*count/100).toFixed(2)+"，以 ONE 实际账单为准，关闭网页后继续。确认提交？"))return;
        const project=await post("/api/projects",{...body,requestId});
        if(status.isConnected){status.textContent="已提交 "+project.series;location.hash="#/projects"}
      }catch(e){status.textContent=e.message+"。请核对已生成的快照和任务，避免重复提交。"}
      finally{busy=false;controls.forEach(c=>c.disabled=c===stop)}
    };
  }
}

async function renderProjects(){
  setPage("项目","项目中心");
  const route=state.route;
  view.innerHTML=loadingView("正在读取项目…");
  let busy=false;
  async function refresh(){
    if(busy||state.route!==route)return;
    busy=true;
    try{
      const rows=await api("/api/projects");
      if(state.route!==route)return;
      const labels={active:"制作中",failed:"需核对",paused:"已暂停",done:"已完成",cancelled:"已取消"};
      const cash=n=>"¥"+(n/100).toFixed(2);
      const expanded=new Set([...view.querySelectorAll("details[open]")].map(d=>d.dataset.id));
      view.innerHTML=`<section class="page-head"><p class="eyebrow">STUDIO 4.2.35</p><h2>项目中心</h2>
        <p>共 ${rows.length} 个制作计划 · ${rows.filter(p=>p.state==="active").length} 个进行中。暂停或取消只影响后续集数，已提交的任务会继续。</p>
        <a class="btn btn-primary" href="#/create/drama">新建剧集</a></section>
        <div id="project-drafts"></div>
        <div id="single-jobs"></div>
        ${rows.length?"":emptyState("film","还没有后台项目","在创作页展开「跨集衔接与批量制作」，提交分集大纲。已有单片可在任务页查看。")}
        ${rows.map(p=>{
          const action=(key,text)=>`<button class="btn btn-sm" data-action="${key}" data-id="${attr(p.id)}">${text}</button>`;
          const editable=state.permissions.includes("create")&&!["done","cancelled"].includes(p.state);
          return `<article class="card series-panel"><div class="card-body">
          <div class="studio-row"><span class="pill pill-brand">${labels[p.state]}</span><strong>${esc(p.series)}</strong>
          <span>已完成 ${p.completed} / ${p.items.length} 集</span>
          ${action("assets","项目资产")}
          ${editable?(p.state==="active"?action("pause","暂停"):action("resume","继续"))+action("cancel","取消后续"):""}</div>
          <div class="progress mt-8"><div class="progress-bar" style="width:${100*p.completed/p.items.length}%"></div></div>
          <p class="hint">${formatDate(p.created)} · ${esc(p.route)} · 已归档 ${p.archived} 集</p>
          <p>已提交预留 ${cash(p.reserved)}　计划 ${cash(p.total)}　预算 ${cash(p.budget)} <small>（非账单）</small></p>
          ${p.error?`<p role="alert">${esc(p.error)}</p>`:""}
          <details data-id="${attr(p.id)}" ${expanded.has(p.id)?"open":""}><summary>分集大纲与制作进度</summary>
          ${p.items.map((item,i)=>`<div class="studio-row"><strong>第 ${p.first+i} 集</strong>
            ${p.jobs[i]?`<a href="#/jobs/${attr(p.jobs[i].id)}">${statusBadge(p.jobs[i].state)} ${esc(p.jobs[i].progress.message)} →</a>`:"未提交"}
            <span class="hint">${esc(item)}</span></div>`).join("")}</details></div></article>`;
        }).join("")}`;
      if(state.permissions.includes("create"))void showDraftList(document.getElementById("project-drafts"),50);
      const singles=document.getElementById("single-jobs");
      api("/api/videos").then(({jobs})=>{
        if(!singles?.isConnected)return;
        const priced=jobs.filter(j=>Number.isSafeInteger(j.options?.plannedCents));
        const items=jobs.filter(j=>!j.options?.projectId).slice(0,6);
        const summary=priced.length?'<p class="hint">有估价的单片及试拍共 '+priced.length+' 条 · 完成任务原估价 '+cash(priced.filter(j=>j.state==="succeeded").reduce((n,j)=>n+j.options.plannedCents,0))+' · 排队及制作中 '+cash(priced.filter(j=>["queued","running"].includes(j.state)).reduce((n,j)=>n+j.options.plannedCents,0))+'（画面预估，不含失败任务与配音，实际以 ONE 账单为准）</p>':"";
        singles.innerHTML=summary+'<h3>最近单片与试拍 · <a href="#/jobs">全部任务 →</a></h3><div class="desk-row">'+items.map(j=>`<a class="btn" href="#/jobs/${attr(j.id)}">${j.options?.trial?"试片 · ":""}${esc(j.topic.slice(0,22))} ${statusBadge(j.state)}</a>`).join("")+"</div>";
      }).catch(()=>{});
    }finally{busy=false}
  }
  await refresh();
  if(state.route!==route)return;
  const controls=async e=>{
    if(state.route!==route)return;
    const button=e.target.closest("[data-action][data-id]");
    if(!button)return;
    const {action,id}=button.dataset;
    if(action==="assets"){
      try{await projectAssets(id);await refresh()}catch(err){toast(err.message,"error")}
      return;
    }
    if(action==="cancel"&&!confirm("取消后续集数？该计划无法再继续，已生成的视频保留。"))return;
    if(action==="resume"&&!confirm("确认继续后续制作？中断的视觉分析可能再次计费。"))return;
    button.disabled=true;
    try{await api("/api/projects",{method:"POST",body:{action,id}});await refresh()}
    catch(err){toast(err.message,"error")}finally{button.disabled=false}
  };
  view.onclick=controls;
  state.pollTimer=setInterval(()=>refresh().catch(err=>toast(err.message,"error")),5000);
}

function trackEditor(t,i,type){
  const input=(name,label,max=86400)=>`<label>${label}<input type="number" min="0" max="${max}" name="${name}" value="${attr(t[name]??0)}" step=".01"></label>`;
  return `<div class="studio-row" data-track="${type}" data-n="${i}">
    ${type==="audio"?`<strong>${esc(t.name)}</strong><audio controls preload="none" src="/api/bgm/${encodeURIComponent(t.id)}"></audio>${input("offset","源入点")}${input("volume","音量",2)}${input("fadeIn","淡入秒",10)}${input("fadeOut","淡出秒",10)}`:`<input class="input" name="text" value="${attr(t.text)}" maxlength="300" aria-label="字幕文本">`}
    ${Number.isInteger(t.follow)?`<small data-linked>跟随镜 ${t.follow+1}</small>`:""}
    ${input("start","开始")}${input("end","结束")}<button class="btn btn-sm" data-cut="remove-track">移除</button></div>`;
}

function assetDialog(title,content,submit,callback){
  const dialog=document.createElement("dialog");
  dialog.className="asset-dialog";
  dialog.innerHTML=`<form><div class="studio-row"><h3>${esc(title)}</h3><button type="button" class="btn btn-sm">关闭</button></div>
    ${content}<p role="alert"></p><button class="btn btn-primary">${esc(submit)}</button></form>`;
  document.body.append(dialog);
  dialog.onclose=()=>dialog.remove();
  dialog.querySelector("button").onclick=()=>dialog.close();
  dialog.querySelector("form").onsubmit=async e=>{
    e.preventDefault();const button=e.submitter||dialog.querySelector(".btn-primary");button.disabled=true;
    try{await callback(new FormData(e.target),e.submitter);dialog.close()}
    catch(err){dialog.querySelector("[role=alert]").textContent=err.message}
    finally{button.disabled=false}
  };
  dialog.showModal();
  return dialog;
}
function assetChoices(list,field,ids,radio=false){
  return `<div class="asset-grid">${list.map(a=>`<label>
    ${a.type==="video"?`<video muted preload="metadata" src="${attr(a.url)}"></video>`:a.url||a.imageUrl?`<img loading="lazy" alt="" src="${attr(a.url||a.imageUrl)}">`:""}
    <span><input type="${radio?"radio":"checkbox"}" name="${field}" value="${attr(a.id)}" ${ids.includes(a.id)?"checked":""}> ${esc(a.title||a.name)}</span></label>`).join("")||"暂无资产，请先在对应库添加。"}</div>`;
}
async function projectAssets(id){
  const [rows,{cast},{materials}]=await Promise.all([api("/api/projects"),api("/api/cast"),api("/api/materials")]);
  const p=rows.find(r=>r.id===id);
  if(!p)return;
  const dialog=assetDialog(p.series+" · 项目资产",`<p>暂停后保存，后续集数使用新选择。未选素材时在全部素材中匹配。已完成镜头保持原样。</p>
    <h4>角色与道具</h4>${assetChoices(cast,"cast",p.assets.castIds??cast.map(c=>c.id))}
    <h4>场景、视频与分镜图</h4>${assetChoices(materials,"material",p.assets.materialIds||[])}`,"保存项目资产",async f=>{
      const castIds=f.getAll("cast");
      if(p.lookId)castIds.splice(0,castIds.length,...(p.assets.castIds||[]));
      await api("/api/projects",{method:"POST",body:{action:"assets",id,castIds,materialIds:f.getAll("material")}});
      toast("项目资产已更新","success");
    });
  if(p.lookId)dialog.querySelectorAll('[name="cast"]').forEach(c=>c.disabled=true);
  if(p.state==="active")dialog.querySelector(".btn-primary").disabled=true;
}

function bindBoards(root,data){
  const list=data.script.segments;
  root.querySelectorAll(".script-segment").forEach((el,i)=>{
    const shot=list[i];
    if(data.pins?.[i]){
      el.querySelectorAll("input,textarea,select,button").forEach(field=>field.disabled=true);
      return;
    }
    const update=()=>{data.edited=true;if(state.scriptPreview===data){renderPreview(data);guideReview()}};
    el.querySelector("[data-camera]").onchange=e=>{
      const field=el.querySelector('[data-preview="shot"]');
      field.value=[e.target.value,field.value].filter(Boolean).join("，").slice(0,300);
      field.dispatchEvent(new Event("input",{bubbles:true}));
    };
    el.querySelector("[data-seconds]").onchange=e=>{
      if(e.target.value&&e.target.checkValidity())shot.durationHintSec=Number(e.target.value);
      else delete shot.durationHintSec;
      update();
    };
    el.querySelectorAll("[data-design]").forEach(btn=>btn.onclick=async()=>{
      const action=btn.dataset.design;
      try{
        if(action==="clear"){delete shot.boardCastId;delete shot.boardId;update();return}
        if(action==="choose"){
          await chooseFrame(shot,update);return;
        }
        const names=new Set([...(shot.cast||[]),...(shot.lines||[]).map(l=>l.speaker)]);
        const cast=(state.cast||[]).filter(c=>names.has(c.name)).map(c=>c.name+" "+c.description);
        const prompt=["电影分镜单幅画面，不要文字和拼贴",data.visualStyle,shot.scene,shot.shot,shot.narration,...cast].filter(Boolean).join("。");
        assetDialog("镜 "+(i+1)+" · 生成分镜图",`<textarea class="textarea" name="prompt" maxlength="5000" required rows="6">${esc(prompt)}</textarea><p>提交后调用一次 ONE 图片模型，可能计费。图片保存至素材库并绑定本镜。AI 视频将使用它作为首帧，跨集尾帧优先。</p>`,"确认生成",async f=>{
          const result=await api("/api/storyboards",{method:"POST",body:{prompt:f.get("prompt"),title:(data.topic||"分镜")+" · 镜 "+(i+1)}});
          delete shot.boardCastId;shot.boardId=result.id;update();
        });
      }catch(err){toast(err.message,"error")}
    });
  });
  const bar=root.querySelector("#board-bar");
  let from;
  bar.ondragstart=e=>{from=e.target.closest("[data-frame]")?.dataset.frame};
  bar.ondragover=e=>e.preventDefault();
  bar.ondrop=e=>{
    e.preventDefault();const to=e.target.closest("[data-frame]")?.dataset.frame;
    if(from==null||to==null||from===to)return;
    if(Object.keys(data.pins||{}).some(k=>Number(k)>=Math.min(from,to)&&Number(k)<=Math.max(from,to)))return toast("拖动范围包含锁定镜头，请先解锁","error");
    const previous=list.slice();
    list.splice(Number(to),0,list.splice(Number(from),1)[0]);
    if(state.scriptPreview===data)state.desk?.invalidateTrials?.(previous.flatMap((s,i)=>list[i]===s?[]:[i]));
    list.forEach((row,n)=>{
      if(row.seam&&(!n||previous[previous.indexOf(row)-1]!==list[n-1])&&!data.pins?.[n]){
        delete row.seam;
        state.desk?.invalidateTrials?.([n]);
      }
    });
    syncShotOrder(data,previous);
    list.forEach((s,i)=>s.id=i+1);data.edited=true;renderPreview(data);
  };
}
function qcName(mode){return {ai:"AI 视觉",seams:"AI 连戏",local:"本地检测"}[mode]||"质检"}
function qcState(job){
  const q=job.quality,r=q?.run;
  if(r&&r.stage!=="failed")return ["busy",(r.mode==="local"?"本地检查中":qcName(r.mode)+"检查中")+" · "+(r.stage==="model"?"等待模型分析":r.done+"/"+r.total+" 镜")];
  if(job.state!=="succeeded")return ["",""];
  if(job.edit?.status==="running")return ["editing","返修中 · 完成后复检"];
  if(r?.stage==="failed")return ["failed",qcName(r.mode)+"未完成 · 查看原因"];
  if(q?.stale)return ["stale","成片已修改 · 待复检"];
  if(!q?.at)return ["none","未质检 · 开始检查"];
  const scope=q.checked+"/"+q.total+" 镜";
  if(q.issues||q.missing)return ["issues",(q.missing?"音视频异常 · ":"")+(q.issues?q.issues+" 镜待复核 · ":"")+scope];
  return ["done",scope+" 已查 · 未发现异常"];
}
function qcChip(job){
  const [key,text]=qcState(job);
  return key?`<span data-qc-key="${key}" class="qc-chip">${esc(text)}${job.state==="succeeded"?" ›":""}</span>`:"";
}
function qcFilters(jobs,board){
  const bar=document.getElementById("qc-filters");
  if(!bar)return jobs;
  const selected=board.dataset.qc||"";
  const keys=[["busy","检查中"],["issues","待复核"],["editing","返修中"],["stale","待复检"],["failed","检查失败"],["done","未发现异常"],["none","未检查"]];
  const html=keys.map(([key,label])=>`<button type="button" class="btn btn-sm" data-qc-key="${key}" aria-pressed="${key===selected}">${label} ${jobs.filter(j=>qcState(j)[0]===key).length}</button>`).join("");
  if(bar.last!==html){bar.innerHTML=html;bar.last=html}
  bar.onclick=e=>{
    const key=e.target.closest("button")?.dataset.qcKey;
    if(key){board.dataset.qc=key===selected?"":key;board.dataset.filter="";progressBoard(state.jobs)}
  };
  return selected?jobs.filter(j=>qcState(j)[0]===selected):jobs;
}
function bindQuality(job){
  const root=document.getElementById("quality"),jump=document.getElementById("jump-quality");
  if(!root||!job.segments?.length){if(jump)jump.hidden=true;return}
  const base="/api/videos/"+job.id,can=state.permissions.includes("create"),editing=job.edit?.status==="running";
  const find=s=>root.querySelector(s),count=job.segments.length;
  let data={},selected="",only=false,submitting=false,timer,seq=0,reading=false;
  root.innerHTML=`<div class="card-body">
    <div class="desk-row"><strong>成片质检</strong><button class="btn btn-primary" data-review34>检查编辑后画面</button><span data-qc-state role="status"></span><button class="btn btn-sm" data-refresh>刷新报告</button><a href="#/jobs">全部任务</a></div>
    <p class="hint" data-summary34 role="status"></p>
    <p class="hint">检查主成片与原始分镜，剪辑版请在「剪辑与版本」选择「检查此版画面」。自动本地检测免费，AI 检查需确认并使用个人 ONE。视觉检查每镜抽取中间帧，连戏检查对比首尾帧。</p>
    <div class="desk-row"><label>起始镜号 <input type="number" min="1" max="${count}" value="1"></label>
    <input class="input" aria-label="视觉模型" placeholder="视觉模型 ID，默认脚本模型" ${can?"":"hidden"}>
    <button class="btn" data-scan="single">本地复检本镜</button><button class="btn" data-scan="all">免费全片检测</button>
    <button class="btn" data-scan="local">本地检测 · 12 镜</button>
    ${can?'<button class="btn" data-scan="singleAI">AI 复检本镜</button><button class="btn btn-primary" data-scan="ai">AI 视觉 · 12 镜</button><button class="btn" data-scan="seams">AI 连戏 · 6 镜</button><button class="btn" data-scan="whole">全片连戏检查</button><button class="btn" data-scan="auto">AI 检查并返修一镜</button>':""}</div>
    <div data-notice role="status"></div><div class="qc-report"></div></div>`;
  const report=find(".qc-report"),start=find('input[type="number"]'),model=find(".input"),notice=find("[data-notice]");
  const summary=find("[data-summary34]"),audit=find("[data-review34]");
  const fallback=job.segments.filter(s=>s.source==="background").map(s=>s.index);
  const warning=fallback.length?"镜 "+fallback.join("、")+" 仅有背景。请先核对平台是否已扣费及原片音轨，再决定是否重绘。":"";
  summary.textContent=warning;
  audit.disabled=editing;
  if(!editing)void (async()=>{
    const request=(action,revision)=>api(base+"/consistency",{method:"POST",body:{target:"main",action,revision}});
    try{
      let current=await request("read");
      if(!summary.isConnected||!current?.revision)return;
      if(!current.local&&job.edit?.status==="succeeded"&&!job.edit.candidate){
        summary.textContent=warning+" 正在免费检查编辑后的成片…";audit.disabled=true;
        current=await request("local",current.revision);
      }
      if(current.local)summary.textContent=warning+" 本版已检查 "+current.count+" 段，本地提示 "+current.local.rows.filter(r=>r.flags.length).length+" 段。";
    }catch{summary.textContent=warning+" 可点击「检查编辑后画面」重试。"}
    finally{audit.disabled=editing}
  })();
  jump.onclick=()=>root.scrollIntoView({block:"start"});
  if(state.openQC===job.id){state.openQC=null;requestAnimationFrame(()=>{if(jump.isConnected)jump.click()})}
  const running=()=>qcState(job)[0]==="busy";
  function status(){
    const r=job.quality?.run;
    find("[data-qc-state]").innerHTML=qcChip(job);
    jump.textContent="质检报告 · "+qcState(job)[1];
    if(!editing){
      document.getElementById("job-status-text").textContent="成片已生成";
      document.getElementById("job-message").textContent=qcState(job)[1];
    }
    root.querySelectorAll("[data-scan],[data-repair],[data-candidate]").forEach(b=>b.disabled=editing||submitting||running());
    if(r?.stage==="failed"){
      if(!start.dataset.edited)start.value=String(r.start);
      notice.textContent=qcName(r.mode)+"从镜 "+r.start+" 开始的检查未完成。"+r.error+"。可重新发起检查，上次成功报告仍可查看。";
    }else if(running())notice.textContent="从镜 "+r.start+" 开始。可返回任务页查看进度，离开本页后不会自动提交返修。";
    else if(editing)notice.textContent="正在返修，请等待成片更新后复检。";
    else notice.textContent=job.quality?.stale?"主成片已变化，下方为修改前报告，请复检。":"";
  }
  function show(){
    const reports=data.reports||{},modes=Object.keys(reports);
    if(!modes.length){
      report.textContent=running()?"完成后将在此显示逐镜结果。":"还没有报告。先做本地检测排查黑场、静帧和静音，或用 AI 核对画面与剧本。";return;
    }
    if(!reports[selected])selected=modes.find(k=>reports[k].rows.some(x=>x.flags.length||x.issue||x.fix))||job.quality?.mode||modes[0];
    const r=reports[selected],stale=job.quality?.stale;
    const issue=x=>!!(x.flags.length||x.issue||x.fix);
    const checked=new Set(r.rows.map(x=>x.index));
    const oldRows=new Map((data.before?.[selected]?.rows||[]).map(x=>[x.index,x]));
    const pairs=new Set(r.rows.filter(x=>x.pair).map(x=>x.index));
    const gap=job.segments.findIndex((_,i)=>selected==="seams"?i>0&&!pairs.has(i+1):!checked.has(i))+1;
    const next=selected==="seams"&&gap>1?gap-1:gap;
    const bad=r.rows.filter(issue).length;
    const pairIssues=r.rows.filter(x=>x.pair&&(x.issue||x.fix)).length;
    report.innerHTML=`<div class="desk-row">${modes.map(k=>`<button class="btn btn-sm" data-mode="${k}" aria-pressed="${selected===k}">${qcName(k)} · ${reports[k].rows.filter(issue).length} 镜待复核</button>`).join("")}</div>
      ${selected==="seams"?`<p>切点覆盖 ${pairs.size}/${count-1} · AI 提示 ${pairIssues} 处 · ${pairs.size?"未报告画面问题的切点占 "+Math.round(100*(pairs.size-pairIssues)/pairs.size)+"%":"请重新检查以获取切点统计"}</p>`:""}
      <p>${stale?"旧版 · ":""}最近检查 ${formatDate(r.at)} · 已查 ${checked.size}/${count} 镜 · 视频${r.video?"正常":"缺失"} / 音轨${r.audio?"存在":"缺失"}</p>
      <div class="desk-row"><label><input type="checkbox" data-only ${only?"checked":""}> 只看待复核（${bad}）</label>
      ${next&&!stale?`<button class="btn btn-sm" data-nextqc="${next}">定位下一批 · 镜 ${next}${gap!==next?"（衔接前镜）":""}</button>`:""}
      <button class="btn btn-sm" data-download>下载此报告</button><button class="btn btn-sm" data-cutqc>打开剪辑与版本</button></div>
      ${only&&!bad?"<p>本次已检查范围内未发现异常。</p>":""}
      ${r.rows.filter(x=>!only||issue(x)).map(row=>{
        const n=row.index,seg=job.segments[n-1],visual=row.issue||row.fix||row.flags.some(v=>/黑场|静帧|视频|仅有背景|图像参考/.test(v));
        return `<article class="qc-row" data-issue="${issue(row)}"><div class="desk-row"><b>${row.pair?"镜 "+(n-1)+" → ":""}镜 ${n}</b>
        <small>${esc(formatDuration(seg?.startSec||0))} · ${esc(row.model||r.model||"本地")} · ${formatDate(row.at||r.at)}</small>
        ${row.pair&&seg?`<button class="btn btn-sm" data-pair="${n}">回看切点</button>`:""}
        ${seg?`<button class="btn btn-sm" data-watch="${n}">回看此镜</button>`:""}</div>
        ${oldRows.has(n)?`<small>修改前 · ${esc([...oldRows.get(n).flags,oldRows.get(n).issue].filter(Boolean).join(" · ")||"未检出异常")} → 本次 · ${issue(row)?"待复核":"未检出异常"}</small>`:""}
        <p>${esc([...row.flags,row.issue].filter(Boolean).join(" · ")||(row.fix?"有修复建议":"未检出异常"))}</p>
        ${row.trim&&!stale&&!editing&&can?`<button class="btn btn-sm" data-trimlead="${n}">试剪重复片头 · ${row.trim} 秒</button>`:""}
        ${issue(row)&&!visual?"<small>静音、缺音或时长问题请在剪辑器检查音轨和出入点，画面重绘会保留原声。</small>":""}
        ${!stale&&seg&&can&&!editing?`<div class="desk-row">${visual?`<input class="input" aria-label="镜 ${n} 修复指令" maxlength="800" value="${attr(row.fix||row.issue||"修复黑场或异常静帧，保留人物与场景")}">
        <button class="btn btn-sm" data-repair="${n}">确认重绘此镜</button><button class="btn btn-sm" data-candidate="${n}">生成返修候选</button>`:""}
        <button class="btn btn-sm" data-postqc="${n}" data-visual="${visual?1:0}">${visual?"进入后期工作台":"定位剪辑音轨"}</button>
        <button class="btn btn-sm" data-revise="${n}">对话改片</button></div>`:row.fix?`<p>${esc(row.fix)}</p>`:""}</article>`;
      }).join("")}`;
    find("[data-only]").onchange=e=>{only=e.target.checked;show()};
    status();
  }
  function schedule(){
    clearTimeout(timer);
    if(root.isConnected&&(running()||submitting))timer=setTimeout(()=>load(),2200);
  }
  async function load(force=false){
    if(!root.isConnected||reading&&!force)return;
    const id=++seq;reading=true;
    try{
      const res=await api(base+"/quality",{signal:AbortSignal.timeout(15000)});
      if(!root.isConnected||id!==seq)return;
      const changed=force||!data.quality||JSON.stringify(res.quality)!==JSON.stringify(data.quality);
      data=res;job.quality=res.quality;status();
      if(changed&&!running())show();
      if(running()&&!report.innerHTML)report.textContent="完成后将在此显示逐镜结果。";
    }catch(err){if(root.isConnected&&id===seq)notice.textContent="读取报告失败 · "+err.message+"，请刷新报告。"}
    finally{if(id===seq){reading=false;schedule()}}
  }
  async function repair(index,prompt,candidate=false){
    const seg=job.segments[index-1];
    const updated=await api(base+"/edit",{method:"POST",body:{candidate,expectedEdit:job.edit?.startedAt||"",segmentIndex:index,prompt,shotPrompt:seg.shotPrompt||seg.narration,shot:seg.shot}});
    if(root.isConnected){state.job=updated;renderJobView()}
  }
  root.onclick=async e=>{
    const b=e.target.closest("button");if(!b||b.disabled)return;
    const v=b.dataset;
    if("review34" in v)return visualReview(job,"main","当前主成片");
    if("refresh" in v)return load(true);
    if(v.mode){selected=v.mode;show();return}
    if(v.nextqc){start.value=v.nextqc;start.dataset.edited="1";start.focus();notice.textContent="已定位起始镜号，请点击上方「"+qcName(selected)+"」继续。";return}
    if("cutqc" in v)return document.getElementById("jump-cut").click();
    if("download" in v)return saveFile43(job.id+"-"+selected+".json",JSON.stringify(data.reports[selected],null,2),"application/json");
    if(v.trimlead)return document.getElementById("cut-workspace")?.trimLead?.(+v.trimlead-1,.2);
    if(v.pair){
      const video=document.querySelector(".player-card video"),i=Number(v.pair)-1;
      if(!video||!job.segments[i])return;
      const loop=document.querySelector("[data-loop-shot]");
      if(loop)loop.checked=false;
      video.currentTime=Math.max(0,job.segments[i].startSec-Math.min(1.5,job.segments[i-1].durationSec));
      video.scrollIntoView({block:"center"});void video.play().catch(()=>{});return;
    }
    if(v.watch){
      const seek=document.querySelector('[data-seek="'+(Number(v.watch)-1)+'"]');
      if(!seek)return toast("该镜头缺少播放时间信息","error");
      seek.click();seek.closest(".player-card").scrollIntoView({block:"center"});return;
    }
    if(v.postqc){
      if(v.visual==="1")return openSegmentEdit(job,Number(v.postqc),"画面",b.parentElement.querySelector("input")?.value||"");
      document.getElementById("cut-workspace")?.seekShot20?.(Number(v.postqc));
      document.getElementById("jump-cut")?.click();return;
    }
    if(v.revise){
      const form=document.querySelector("#revision-chat form");
      if(!form)return;
      const input=form.querySelector("input"),select=form.querySelector("select");
      if(input.value&&!confirm("替换当前改片要求？"))return;
      select.value=v.revise;select.dispatchEvent(new Event("change"));
      input.value=(b.parentElement.querySelector("input")?.value||"").slice(0,500);
      input.dispatchEvent(new Event("input",{bubbles:true}));input.focus();form.scrollIntoView({block:"center"});return;
    }
    if(submitting||running()||editing)return;
    if(v.candidate){
      const prompt=b.parentElement.querySelector("input").value.trim();
      if(!prompt||!confirm("使用个人 ONE 生成镜 "+v.candidate+" 的返修候选，可能计费。保留原片和原声，完成后在后期工作台比较。继续？"))return;
      submitting=true;status();
      try{await repair(+v.candidate,prompt,true)}catch(err){notice.textContent=err.message}
      finally{submitting=false;if(root.isConnected)root.querySelectorAll("[data-scan],[data-repair],[data-candidate]").forEach(el=>el.disabled=false)}
      return;
    }
    if(v.repair){
      const prompt=b.previousElementSibling.value.trim();
      if(!prompt)return toast("请填写修复指令","error");
      if(!confirm("使用个人 ONE 重绘镜 "+v.repair+"，可能计费。沿用本镜角色图，缺图时停止。Mini 本地多人首帧可能出现拼图。保留原声，修改前成片将归档。继续？"))return;
      submitting=true;status();
      try{await repair(Number(v.repair),prompt)}catch(err){notice.textContent=err.message}
      finally{submitting=false;if(root.isConnected)root.querySelectorAll("[data-scan],[data-repair],[data-candidate]").forEach(el=>el.disabled=false)}
      return;
    }
    if(v.scan==="whole"){
      if(count<2)return toast("至少需要两镜");
      const batches=Math.ceil((count-1)/5);
      if(!confirm("向个人 ONE 发送全片分镜首尾帧与脚本，最多 "+batches+" 次视觉分析，可能计费。请留在此页，离开会停止后续批次。继续？"))return;
      submitting=true;status();selected="seams";only=false;
      const modelId=model.value;
      let message="";
      try{
        for(let n=1;n<count&&root.isConnected;n+=5){
          start.value=String(n);
          notice.textContent="正在检查镜 "+n+" – "+Math.min(n+5,count);
          await api(base+"/quality",{method:"POST",body:{ai:true,seams:true,start:n,model:modelId}});
        }
      }catch(err){message=err.message}
      finally{submitting=false;if(root.isConnected){await load(true);if(message)notice.textContent+=" "+message}}
      return;
    }
    if(!v.scan||v.scan!=="all"&&(!start.value||!start.reportValidity()))return;
    const seams=v.scan==="seams",auto=v.scan==="auto",all=v.scan==="all",single=["single","singleAI"].includes(v.scan),ai=!all&&v.scan!=="single"&&v.scan!=="local";
    const from=all?1:Number(start.value),end=all?count:single?from:Math.min(count,from+(seams?5:11));
    if(ai&&!confirm("向个人 ONE 发送镜 "+from+"–"+end+" 的"+(seams?"首尾帧":"中间帧")+"与脚本片段进行一次视觉分析。"+(auto?"留在此页将自动重绘首个有视觉建议的镜头，最多再调用一次视频模型，原声保留、原片归档。":"")+"可能计费，继续？"))return;
    submitting=true;status();notice.textContent="已提交，正在检查镜 "+from+"–"+end+"…";schedule();
    let error="";
    try{
      const result=await api(base+"/quality",{method:"POST",body:{ai,seams,all,single,start:from,model:model.value}});
      if(!root.isConnected)return;
      selected=seams?"seams":ai?"ai":"local";only=false;
      if(auto){
        const first=result.rows.find(r=>r.issue&&r.fix);
        if(first)await repair(first.index,first.fix);
        else toast("没有需要自动重绘的镜头","success");
      }
    }catch(err){error=err.message}
    finally{
      submitting=false;
      if(root.isConnected){status();await load(true);if(error)notice.textContent+=" "+error}
    }
  };
  start.oninput=()=>start.dataset.edited="1";
  status();void load(true);
}

async function renderOperations(){
  const route=state.route;
  setPage("运营","运营后台");
  view.innerHTML=loadingView("读取运营数据…");
  const data=await api("/api/operations");
  if(route!==state.route)return;
  const sum=key=>data.rows.reduce((n,r)=>n+r[key],0);
  const money=n=>"¥"+(n/100).toFixed(2);
  const cards=[["用户",data.rows.length],["项目",sum("projects")],["排队及制作",sum("pending")],["成功",sum("done")],["失败",sum("failed")],["已提交预留",money(sum("reserved"))],["手工净收款",money(data.net)]];
  view.innerHTML=`<section class="page-head"><p class="eyebrow">STUDIO / OPERATIONS</p>
    <h2>运营概览</h2><p>任务按现有记录累计。项目预留与手工收退款分别统计，未对接支付渠道或 ONE 账单。</p>
    <button id="ops-refresh" class="btn btn-sm">刷新数据</button></section>
    <section class="ops-metrics">${cards.map(([label,value])=>`<article class="card"><small>${label}</small><strong>${value}</strong></article>`).join("")}</section>
    <section class="card ops-table"><h3>账户与套餐</h3>
    <p class="hint">按 UTC 自然月统计排队、运行和成功的制作任务。失败释放额度。单镜重绘和分镜图不计入视频任务数。</p>
    <input id="ops-search" class="input" placeholder="搜索用户名或套餐"><table><thead><tr><th>用户</th><th>套餐</th><th>本月使用 / 上限</th><th>项目</th><th>成功 / 失败</th><th>预留</th><th>管理</th></tr></thead>
    <tbody>${data.rows.map((r,i)=>`<tr><td>${esc(r.name)} · @${esc(r.username)} ${r.disabled?"（停用）":""}</td><td>${esc(r.plan)}</td>
      <td>${r.used} / ${r.limit<0?"不限":r.limit}</td><td>${r.projects}</td><td>${r.done} / ${r.failed}</td><td>${money(r.reserved)}</td>
      <td><button class="btn btn-sm" data-account="${i}">调整 / 记账</button></td></tr>`).join("")}</tbody></table></section>
    <section class="card ops-table"><h3>近期流水 · 最多 100 条</h3>
      <table><thead><tr><th>时间</th><th>用户</th><th>套餐 / 额度</th><th>金额</th><th>流水号</th><th>说明</th><th>操作人</th></tr></thead>
      <tbody>${data.entries.map(e=>`<tr><td>${formatDate(e.at)}</td><td>${esc(data.rows.find(r=>r.id===e.userId)?.username||e.userId)}</td>
        <td>${esc(e.plan)} / ${e.limit<0?"不限":e.limit}</td><td>${money(e.amount)}</td><td>${esc(e.ref)}</td><td>${esc(e.note)}</td><td>${esc(data.rows.find(r=>r.id===e.by)?.username||e.by)}</td></tr>`).join("")}</tbody></table></section>`;
  document.getElementById("ops-refresh").onclick=()=>void render();
  document.getElementById("ops-search").oninput=e=>view.querySelectorAll(".ops-table:first-of-type tbody tr,#ops-search + table tbody tr").forEach(row=>row.hidden=!row.textContent.toLowerCase().includes(e.target.value.trim().toLowerCase()));
  view.querySelectorAll("[data-account]").forEach(button=>button.onclick=()=>{
    const user=data.rows[Number(button.dataset.account)];
    assetDialog("管理 "+user.username,`<div class="ops-form">
      <label>套餐名称<input class="input" required maxlength="40" name="plan" value="${attr(user.plan)}"></label>
      <label>月制作数（-1 不限，0 停止新建）<input class="input" required type="number" min="-1" max="1000000" name="limit" value="${user.limit}"></label>
      <label>实收金额（元，退款填负数，仅改额度填 0）<input class="input" required name="amount" type="number" step=".01" value="0"></label>
      <label>唯一流水号<input class="input" required name="ref" maxlength="80" value="${crypto.randomUUID()}"></label>
      <label>调整原因或凭证说明<input class="input" name="note" required maxlength="160"></label></div>`,"确认登记",async form=>{
        const entry=Object.fromEntries(form);
        await api("/api/operations",{method:"POST",body:{...entry,userId:user.id,amount:Math.round(Number(entry.amount)*100),limit:Number(entry.limit)}});
        if(route===state.route)await renderOperations();
      });
  });
}

function formats(){
  return [
    {name:"剧情短剧",icon:"film",time:30,desc:"做一集故事，或规划整部连续剧",label:"这集讲什么？",story:"本集剧情",tip:"写出主角、遇到的难题和结尾的悬念。",
      topic:"钟表店女孩收到一封来自明天的信",example:"打烊前，小满在柜台上发现一封写给自己的信。\n邮戳上的日期竟然是明天。\n信里只有一句话，千万别给十二点的客人开门。\n钟声刚响，门外传来她自己的声音。"},
    {name:"商品广告",icon:"box",time:15,desc:"展示使用场景、产品卖点和购买理由",label:"要推广什么产品？",story:"产品卖点与行动引导",tip:"写清产品、目标顾客和真实卖点。下一步展开「选角色与画面、运镜和时长」绑定商品实拍图。",
      topic:"给通勤族的折叠咖啡杯，突出收纳方便",example:"出门赶地铁，包里已经装得满满当当。\n把喝完的咖啡杯轻轻一折，放进侧袋。\n明天上班，带上你的随行折叠杯。"},
    {name:"知识讲解",icon:"book",time:45,desc:"用例子和步骤讲清一个知识点",label:"想教大家什么？",story:"讲解要点",tip:"先提出观众的问题，再给出两三个能照着做的步骤。",
      topic:"教新手用手机拍出清晰的城市夜景",example:"为什么夜景总是拍得又亮又糊？\n先把手机靠在栏杆上，稳住画面。\n点一下招牌，再把曝光滑块稍微往下拉。\n对比两张照片，看看灯光和天空的细节。"},
    {name:"自由创作",icon:"spark",time:15,desc:"旅行记录、品牌故事或自定义脚本",label:"你想拍什么？",story:"脚本或画面描述",tip:"写下想展示的画面、情绪和受众，也可以直接粘贴现成脚本。",
      topic:"用三个镜头记录雨后的海边小城",example:"雨停了，屋檐上的水珠一滴滴落下。\n沿着石板路，远处的渔船慢慢靠岸。\n晚霞映在海面上，小城亮起第一盏灯。"},
    {name:"视频复刻",icon:"film",time:30,desc:"参考样片构图与节奏，重写分镜",label:"新视频要讲什么？",story:"改编要求",tip:"上传有权使用的样片，保留镜头节奏或改编内容。仅分析画面，不提取原声。",topic:"参考样片拍一支咖啡广告",example:"保留特写和转场节奏，改为清晨的咖啡店。"},
    {name:"动作复刻",icon:"play",time:15,desc:"让照片中的人物参考视频做动作",label:"角色要做什么？",story:"动作要求",tip:"选择一段单人动作，再选出镜人物。AI 根据抽帧重现动作，输出无声视频，无法逐帧同步。",topic:"复现挥手问候的动作",example:"保持动作顺序，人物全身入镜。"},
    {name:"口播数字人",icon:"users",time:30,desc:"按原稿拆镜，统一出镜人物",label:"节目标题",story:"口播原稿",tip:"选择正面人物照，粘贴要说的话，再选择声音。无需编写分镜。",topic:"一分钟学会拍夜景",example:"夜景拍得又暗又糊？先找一个能靠稳手机的地方。然后点亮画面中的主体，稍微降低曝光。最后，按下快门后保持两秒不动。"}
  ];
}
function guideReview(){
  document.getElementById("review-step")?.dispatchEvent(new Event("review"));
}
function bindGuide(settings){
  const root=view.querySelector(".creation-guide"),q=s=>root.querySelector(s);
  q("#script43").onclick=()=>scriptDesk43(q);
  const form=q(".form-card"),review=q("#review-step"),series=q(".guide-series");
  const topic=q("#topic"),story=q("#story"),title=q("h2"),help=q(".guide-title p");
  let online=settings.script.provider!=="offline"&&settings.script.apiKeySet;
  const mode=()=>formats()[state.formatIndex]||formats()[3];
  const run=q("#reference-run"),file=q("#sample-file"),lead=q("#lead"),vision=q("#vision-name");
  const start=q("#sample-start"),end=q("#sample-end"),strip=q("#sample-strip"),status=q("#sample-status");
  let revision=0,sampleVersion=0,pending,cache;
  const inputs=q("#mode-inputs");
  const topicBox=topic.closest(".field"),storyBox=story.closest(".field"),actorBox=q("#lead-field");
  const speech=q("#speech-mode"),speaker=q("#speaker-choice"),player=q("#sample-player");
  const simple=q("#simple-review"),expand=q("#toggle-board"),full=q(".preview-card");
  let playerUrl="",advanced=false,autoTitle="",forceRebuild=false;
  function clearPlayer(){
    if(playerUrl){player.pause();player.removeAttribute("src");URL.revokeObjectURL(playerUrl);playerUrl=""}
    player.hidden=true;
  }
  const observer=new MutationObserver(()=>{if(!root.isConnected){clearPlayer();observer.disconnect()}});
  observer.observe(view,{childList:true});
  const gallery=q("#lead-gallery");
  function drawActors(){
    const actors=state.cast.filter(a=>a.kind==="character"&&a.imageUrl);
    gallery.hidden=!actors.length;
    gallery.innerHTML=actors.map(a=>`<button type="button" data-person="${attr(a.id)}" aria-pressed="${a.id===lead.value}"><img alt="" loading="lazy" src="${attr(a.imageUrl)}">${esc(a.name)}</button>`).join("");
    lead.hidden=actors.length<=6&&state.formatIndex!==4;
  }
  gallery.onclick=event=>{
    const item=event.target.closest("[data-person]");
    if(!item)return;
    lead.value=item.dataset.person;
    lead.dispatchEvent(new Event("input",{bubbles:true}));
    lead.dispatchEvent(new Event("change",{bubbles:true}));
  };
  q("#try-speaker").onclick=async e=>{
    if(!confirm("试听会调用 ONE 合成一句示例语音，可能计费。继续？"))return;
    await previewCastVoice(e.currentTarget,{voice:speaker.value,name:actorForLead()?.name||"",description:"",statusId:"speaker-note"});
  };
  function setupVoice(){
    const available=settings.tts.provider==="airongce"&&settings.tts.apiKeySet;
    speech.options[1].disabled=!available;
    speech.value=available&&settings.tts.enabled?"voice":"native";
    speaker.replaceChildren();
    const voices=[[settings.tts.voice,"当前音色"],["longanlingxin_v3.1","龙安灵心 · 女声"],["xunanchuan_v3.1","许南川 · 男声"],["longanhuan_v3.1","龙安欢 · 女声"],["longanfengyue_v3.1","龙安风悦 · 男声"]];
    for(const [id,label] of voices.slice(1))speaker.add(new Option(label,id));
    if(available&&settings.tts.voice){
      if(!Array.from(speaker.options).some(o=>o.value===settings.tts.voice))speaker.add(new Option(settings.tts.voice,settings.tts.voice));
      speaker.value=settings.tts.voice;
    }
  }
  setupVoice();
  function layout(){
    const index=state.formatIndex,special=index>=4,motion=index===5,presenter=index===6;
    inputs.hidden=!special;
    q("#media-controls").hidden=!special;
    q("#speech-check").hidden=!presenter;
    for(const [id,kind] of [["rework",4],["pace",5],["extent",5],["delivery-tone",6],["portrait-size",6]])q("#"+id).parentElement.hidden=index!==kind;
    q("#media-advice").textContent=presenter?"表现和构图用于画面提示，独立配音不保证口型同步。换行可指定分段。":motion?"基于 10 帧近似动作，建议截取 4 至 10 秒单人片段。节奏会调整建议时长，不保证逐帧同步。":"只分析 10 张画面，不提取原声。可先拆解结构再改编。";
    q("#plan-coach").hidden=special;
    q("#go-ads").hidden=index!==1||!state.permissions.includes("materials");
    root.classList.toggle("guided-media",special);
    topicBox.hidden=special&&index!==4;
    storyBox.querySelector(".hint-row span").textContent=presenter?"按标点自动分段，换行可手动分段":special?"可留空，按参考画面创作":"已有脚本？每行写一个镜头，可直接按行拆镜";
    if(special){
      drawActors();
      inputs.append(q("#reference-video"),actorBox,topicBox,storyBox,q("#sound-field"));
      q("#sound-field").hidden=motion;
      q("label[for=lead]").textContent=presenter?"谁来讲？":motion?"让谁来做这个动作？":"替换出镜人物（可选）";
      lead.options[0].textContent=index===4?"不指定人物，按分镜生成":"从角色库选择人物";
      q("label[for=sample-file]").textContent=(motion?"动作视频":"参考视频")+" · MP4，最多 512 MB";
      q("label[for=topic]").textContent="想改成什么内容？（可选）";
      topic.placeholder="留空则参考原片，或填写新主题，例如改拍一支咖啡广告";
      q("label[for=story]").textContent=presenter?"口播稿":motion?"动作要求（可选）":"保留或调整哪些细节？（可选）";
      q("#reference-video").hidden=presenter;
      q("#dialogue").checked=false;
    }else{
      q("#plan-coach").before(topicBox,storyBox);
    }
    for(const node of [q("#creation-cast").closest(".field"),q("#duration").closest(".field-row"),q("#voice").closest(".field"),q("#dialogue").parentElement,q("#dialogue").parentElement.nextElementSibling,q("#videogen-row"),q("#videogen-row").nextElementSibling])node.hidden=special;
    q("#subtitles").closest(".field").hidden=motion;
    q("#reference-fields").hidden=true;
  }
  function titleIfNeeded(){
    if(state.formatIndex<4)return;
    if(topic.value.trim()&&topic.value!==autoTitle)return;
    autoTitle=state.formatIndex===6?story.value.trim().split(/\s|[，。！？]/)[0].slice(0,32)||"口播视频":
      state.formatIndex===5?"参考视频中的人物动作":"沿用参考视频的内容与镜头顺序";
    topic.value=autoTitle;state.createTopic=autoTitle;
    q("#topic-count").textContent=autoTitle.length+" / 200";
  }
  q("#media-controls").oninput=()=>{syncPreviewStale();summary()};
  const draftMatches=()=>state.scriptPreview&&!state.previewStale&&
    (state.formatIndex===6||(!file.files[0]&&!state.scriptPreview.reference)||state.scriptPreview.reference?.version===sampleVersion)&&
    (state.scriptPreview.leadId||"")===lead.value;
  function simpleReview(){
    const draft=state.scriptPreview,rows=draft.script.segments,index=state.formatIndex;
    const motion=index===5||draft.imageOnly,presenter=index===6,actor=actorForLead();
    const audio=motion?"无声动作":index<4?"分镜预览":speech.value==="voice"?speaker.selectedOptions[0]?.textContent:"视频同期声";
    simple.innerHTML=`<div class="review-facts"><strong>${esc(actor?.name||mode().name)}</strong><span>${esc(readCreateForm().aspectRatio)} · ${esc(audio)} · ${rows.length} 段</span></div>
      <p class="hint">${motion?"按顺序核对动作。描述只用来指导画面，不会读出来。":presenter?"直接修改每段要说的话。生成后请试听人声。":"核对画面和台词。点击「选首帧」可使用角色照或素材库图片。"}</p>
      ${rows.map((shot,i)=>`<div class="simple-shot">
        <div>${frameUrl(shot)?`<img src="${attr(frameUrl(shot))}" alt="首帧">`:""}<b>第 ${i+1} 段</b>
          <button type="button" class="btn btn-sm" data-pick-frame="${i}" aria-label="第 ${i+1} 段选择首帧">${draft.pins?.[i]?"已锁定":frameUrl(shot)?"换首帧":"选首帧"}</button></div>
        <div>${presenter?"":`<label>${motion?"动作":"画面与运镜"}<textarea class="textarea" data-simple="shot" data-index="${i}" maxlength="300" rows="2">${esc(shot.shot||"")}</textarea></label>`}
        ${motion?"":`<label>${presenter?"口播内容":"台词"}<textarea class="textarea" data-simple="narration" data-index="${i}" maxlength="800" rows="2">${esc(shot.narration)}</textarea></label>`}</div></div>`).join("")}`;
    for(const field of simple.querySelectorAll("[data-simple]"))field.disabled=!!draft.pins?.[field.dataset.index];

    simple.onclick=e=>{
      const b=e.target.closest("[data-pick-frame]");if(!b)return;
      const i=Number(b.dataset.pickFrame);
      if(draft.pins?.[i])return shotRoom(i);
      full.querySelector('.script-segment[data-seg="'+i+'"] [data-design="choose"]').click();
    };
    simple.oninput=e=>{
      const el=e.target,key=el.dataset.simple,i=Number(el.dataset.index);
      if(!key)return;
      const draftId=state.workingDraft?.id;
      if(draftId)(state.shotPositions??=new Map()).set(draftId,Number(i));
      const field=full.querySelector('[data-preview="'+key+'"][data-seg="'+i+'"]');
      if(field){field.value=el.value;updatePreviewFromInput(field)}
      if(presenter){
        rows[i].durationHintSec=Math.min(10,Math.ceil(estimatePreviewSegmentDuration(rows[i])+.6));
        full.querySelectorAll("[data-seconds]")[i].value=String(rows[i].durationHintSec);
      }
    };
  }
  function showEditor(){
    const special=state.formatIndex>=4||state.scriptPreview.imageOnly;
    q(".director-tools").hidden=state.formatIndex>=5||!!state.scriptPreview.imageOnly;
    q("#crew-room").hidden=special;q("#sound41").hidden=special;
    soundReport(state.scriptPreview);
    q("#fill-boards").hidden=!state.permissions.includes("materials");
    q("#campaign").hidden=state.formatIndex!==1;
    q("#lock-actor").hidden=state.formatIndex>=4||state.castDenied;
    const complex=state.scriptPreview.script.segments.some(s=>s.lines?.length);
    if(complex)advanced=true;
    renderBench(q);
    simple.hidden=advanced;
    full.hidden=!advanced;
    expand.hidden=complex;
    expand.textContent=advanced?"返回简洁预览":"展开专业分镜编辑";
    if(!simple.hidden)simpleReview();
    if(special){
      q("#create-btn").textContent=state.scriptPreview.imageOnly?"生成无声视频":state.formatIndex===5?"生成无声动作视频":state.formatIndex===6?"生成口播视频":"生成改编视频";
    }else q("#create-btn").textContent="开始生成视频";
  }
  expand.onclick=()=>{
    advanced=!advanced;q("#studio-mode").value=advanced?"pro":"quick";
    showEditor();state.desk?.flush();
    (advanced?(q("#bench42").hidden?full:q("#bench42")):simple).scrollIntoView({block:"start"});
  };
  q("#restart-analysis").onclick=async()=>{forceRebuild=true;try{await run.onclick()}finally{forceRebuild=false;summary()}};

  const connect=q("#quick-connect");
  if(connect)connect.onclick=async()=>{
    const field=q("#quick-key"),key=field.value.trim(),message=q("#quick-status"),owner=state.user;
    if(!key){field.focus();message.textContent="请先粘贴个人 ONE 密钥";return}
    if([settings.script,settings.imageGen,settings.tts,settings.videoGen].some(s=>s?.apiKeySet)&&
       !confirm("将更新个人脚本、视频、图片、配音的密钥和默认模型，并改用视频同期声。继续吗？"))return;
    connect.disabled=field.disabled=true;message.textContent="正在验证模型权限…";
    try{
      const result=await api("/api/settings/one",{method:"POST",body:{apiKey:key}});
      field.value="";
      if(state.user!==owner)return;
      state.settings=result.settings;
      if(!connect.isConnected)return;
      settings=result.settings;online=true;revision++;setupVoice();
      const video=q("#videogen"),model=q("#create-video-model");
      video.disabled=false;video.checked=true;video.dispatchEvent(new Event("change",{bubbles:true}));
      q("#videogen-row").classList.remove("disabled");
      q("#videogen-row").title="使用 ONE 生成 AI 画面";
      q("#videogen-row").nextElementSibling.textContent="已启用 ONE 视频生成";
      model.disabled=false;model.value=settings.videoGen.model;
      q("#create-video-model-hint").textContent="Seedance Mini 支持直接上传本地首帧";
      q("#voice").value=settings.tts.voice;
      updateModelPill();
      q("#quick-one").innerHTML='<strong>个人 ONE 账号已连接</strong><p role="status"></p>';
      q("#quick-one p").textContent=result.missing.length?"未检测到以下模型，请按需在 ONE 开通权限或更换模型："+result.missing.join("、"):"已启用视频同期声。可直接选择创作类型。";
      summary();
    }catch(error){message.textContent=error.message}
    finally{connect.disabled=field.disabled=false}
  };
  const add=q("#actor-add");
  if(add)add.onclick=async()=>{
    const photo=q("#actor-photo"),name=q("#actor-name"),message=q("#actor-status");
    const selected=photo.files[0],owner=state.user,index=state.formatIndex;
    if(!name.value.trim()){message.textContent="请填写角色名";name.focus();return}
    if(!selected||!/[.](png|jpe?g|webp)$/i.test(selected.name)||selected.size>10*1024*1024){
      message.textContent="请选择 10 MB 内的 JPG、PNG 或 WebP 图片";return;
    }
    add.disabled=name.disabled=photo.disabled=true;
    message.textContent="正在保存到你的角色库…";
    try{
      const {cast:actor}=await uploadCast(selected,{kind:"character",name:name.value.trim()});
      if(!add.isConnected||state.user!==owner)return;
      state.cast.push(actor);
      lead.add(new Option(actor.name,actor.id));
      q("#creation-cast").innerHTML=castPickerHtml(state.cast);
      photo.value=name.value="";
      if(index===state.formatIndex){
        lead.value=actor.id;drawActors();revision++;summary();q(".quick-actor").open=false;
      }
      message.textContent="已添加到角色库";
    }catch(error){message.textContent=error.message}
    finally{add.disabled=name.disabled=photo.disabled=false}
  };
  if(add)q("#actor-photo").onchange=()=>{
    const name=q("#actor-name"),photo=q("#actor-photo").files[0];
    if(photo&&!name.value.trim())name.value=photo.name.replace(/\.[^.]+$/,"").slice(0,40);
  };
  let looping=false;
  const loopButton=q("#loop-part");
  function stopLoop(){
    if(looping)player.pause();
    looping=false;loopButton.textContent="循环选段";
  }
  q("#sample-speed").onchange=e=>player.playbackRate=Number(e.target.value);
  loopButton.onclick=async()=>{
    if(looping)return stopLoop();
    const sample=await previewFrames();
    if(!sample||!playerUrl||form.hidden)return;
    player.currentTime=sample.offset;
    player.playbackRate=Number(q("#sample-speed").value);
    looping=true;loopButton.textContent="停止循环";
    try{await player.play()}catch{stopLoop();toast("当前视频无法播放")}
  };
  player.ontimeupdate=()=>{
    if(looping&&player.currentTime>=(end.value?end.valueAsNumber:player.duration)-.025)player.currentTime=start.valueAsNumber;
  };
  player.onended=()=>{if(looping){player.currentTime=start.valueAsNumber;player.play().catch(stopLoop)}};
  const resetSample=()=>{
    stopLoop();q("#cut-hints").replaceChildren();
    sampleVersion++;
    pending=cache=null;
    q("#structure-report").replaceChildren();
    strip.replaceChildren();
    status.textContent="";
    q("#sample-range").hidden=!file.files[0];
  };
  function previewFrames(){
    if(pending)return pending;
    const token=sampleVersion;
    status.textContent="正在本地提取参考帧…";
    pending=sampleReference(file.files[0],start.valueAsNumber,end.value===""?null:end.valueAsNumber)
      .then(sample=>{
        if(token!==sampleVersion)return null;
        for(const [i,src] of sample.frames.entries()){
          const figure=document.createElement("figure"),image=document.createElement("img"),caption=document.createElement("figcaption");
          image.src=src;image.alt="参考帧 "+(i+1);
          caption.textContent=(sample.offset+sample.duration*(i+.5)/10).toFixed(1)+" 秒";
          figure.append(image,caption);strip.append(figure);
        }
        const changes=sample.changes.filter(c=>c.score>10).sort((a,b)=>b.score-a.score).slice(0,3).sort((a,b)=>a.time-b.time);
        const hints=q("#cut-hints");
        hints.textContent=changes.length?"抽帧变化较大，点击回看附近画面（非精确切点） ":"抽帧间未发现明显画面变化";
        for(const c of changes){
          const b=document.createElement("button");b.type="button";b.className="btn btn-sm";b.textContent=c.time.toFixed(1)+" 秒";
          b.onclick=()=>{stopLoop();player.currentTime=Math.max(sample.offset,c.time-.4);player.play().catch(()=>toast("请手动播放"))};
          hints.append(b);
        }
        status.textContent=(state.formatIndex===5&&sample.duration>10?"建议缩短到 10 秒以内，避免抽帧遗漏动作。":"")+"原片 "+sample.total.toFixed(1)+" 秒 · 选段 "+sample.duration.toFixed(1)+" 秒 · 仅本地预览";
        return sample;
      }).catch(error=>{
        if(token===sampleVersion){pending=null;status.textContent=error.message}
        return null;
      });
    return pending;
  }
  q("#structure").onclick=async()=>{
    const btn=q("#structure"),box=q("#structure-report"),token=sampleVersion;
    if(!file.files[0]||!confirm("将 10 张选段抽帧与主题发送给 ONE 视觉模型分析，可能计费。继续吗？"))return;
    btn.disabled=true;box.textContent="正在拆解样片…";
    try{
      const sample=await previewFrames();
      if(!sample||token!==sampleVersion){if(token===sampleVersion)box.textContent="请先检查选段";return}
      const {sections}=await api("/api/continuity",{method:"POST",body:{action:"structure",model:vision.value.trim(),
        topic:topic.value.trim()||"保留可见节奏，原创改编",frames:sample.frames,duration:sample.duration}});
      if(token!==sampleVersion||!btn.isConnected)return;
      box.innerHTML='<small>仅根据抽帧分析，未读取声音或传播数据</small>'+sections.map((s,i)=>
        `<article><b>${["开场","推进","收尾"][i]}</b><p>${esc(s.observation)}</p>建议 · ${esc(s.suggestion)}</article>`).join("")+
        '<button type="button" class="btn">追加建议到创作要求</button>';
      box.querySelector("button").onclick=e=>{
        const next=[story.value,...sections.map(s=>s.suggestion)].filter(Boolean).join("\n");
        if(next.length>6000)return toast("创作要求超过 6000 字，请先精简","error");
        story.value=next;story.dispatchEvent(new Event("input",{bubbles:true}));e.target.disabled=true;
      };
    }catch(e){if(token===sampleVersion)box.textContent=e.message}
    finally{btn.disabled=false}
  };
  q("#sample-refresh").onclick=()=>previewFrames();
  const archive=q("#archived-source"),reload=q("#restore-source");
  q("#archive-source").onclick=async e=>{
    const source=file.files[0],b=e.currentTarget,desk=state.desk;
    if(!source)return toast("请先选择参考视频");
    if(archive.value)return toast("当前参考视频已经归档");
    b.disabled=true;
    try{
      const {material}=await uploadMaterial(source,{title:source.name.slice(0,40)});
      if(source!==file.files[0]||desk!==state.desk||!b.isConnected)return;
      archive.value=material.id;reload.hidden=false;
      toast(await desk.flush()?"已归档到素材库并关联草稿":"已上传，请重试保存草稿");
    }catch(err){toast(err.message,"error")}finally{b.disabled=false}
  };
  reload.onclick=async()=>{
    const id=archive.value;
    if(!id||reload.disabled)return;
    reload.disabled=true;
    try{
      const res=await fetch("/api/materials/"+encodeURIComponent(id)+"/file");
      if(!res.ok)throw Error("素材不可用，请重新选择");
      const data=await res.blob();
      if(!reload.isConnected||archive.value!==id)return;
      const transfer=new DataTransfer();transfer.items.add(new File([data],"reference.mp4",{type:"video/mp4"}));
      file.files=transfer.files;file.dispatchEvent(new Event("change",{bubbles:true}));
      archive.value=id;reload.hidden=false;
    }catch(err){toast(err.message,"error")}finally{reload.disabled=false}
  };
  file.onchange=()=>{
    archive.value="";reload.hidden=true;
    clearPlayer();
    const source=file.files[0];
    if(source&&source.size&&source.size<=512*1024*1024&&URL.createObjectURL){
      playerUrl=URL.createObjectURL(source);player.src=playerUrl;player.hidden=false;
    }
    start.value="0";end.value="";
    resetSample();
    if(file.files[0])previewFrames();
  };
  for(const field of [start,end])field.oninput=resetSample;
  for(const [id,field] of [["mark-start",start],["mark-end",end]])q("#"+id).onclick=()=>{
    if(!player.duration)return;
    field.value=String(Math.floor(player.currentTime*10)/10);
    field.dispatchEvent(new Event("input",{bubbles:true}));
    previewFrames();
  };
  q("#trim-reset").onclick=()=>{start.value="0";end.value="";revision++;resetSample();summary();previewFrames()};
  strip.onclick=e=>{
    const fig=e.target.closest("figure");if(!fig||!player.duration)return;
    const a=start.valueAsNumber,b=end.value?end.valueAsNumber:player.duration;
    player.currentTime=a+(b-a)*(Array.from(strip.children).indexOf(fig)+.5)/10;
  };
  form.addEventListener("input",()=>revision++);
  const actorForLead=()=>state.cast.find(a=>a.id===lead.value);
  const replace=q("#replace-lead");
  replace.onclick=()=>{
    const draft=state.scriptPreview,actor=actorForLead(),old=state.cast.find(a=>a.id===draft?.leadId);
    if(!draft||!actor||!old||actor.id===old.id)return;
    const shots=draft.script.segments.filter(s=>s.boardCastId===old.id);
    if(draft.script.segments.some((s,i)=>s.boardCastId===old.id&&draft.pins?.[i]))return toast("换角涉及锁定镜头，请先解锁","error");
    if(!shots.length)return toast("原主角已不在分镜中","error");
    if(!confirm("将 "+shots.length+" 镜的参考图从「"+old.name+"」换为「"+actor.name+"」？台词、描述和其他镜头保持不变。"))return;
    for(const shot of shots){
      shot.boardCastId=actor.id;
      shot.cast=[...new Set([...(shot.cast||[]).filter(n=>n!==old.name),actor.name])];
    }
    const keepOld=draft.script.segments.some(s=>s.cast?.includes(old.name));
    state.castIds=[...new Set([...(state.castIds||[]).filter(id=>keepOld||id!==old.id),actor.id])];
    draft.leadId=actor.id;draft.edited=true;
    updateCastPickerSelection();renderPreview(draft);syncPreviewStale();summary();
    if(!state.previewStale)guideReview();
  };
  run.onclick=async()=>{
    if(run.disabled)return;
    if(!forceRebuild&&draftMatches()){go(3);return}
    if(!forceRebuild&&!replace.hidden){replace.click();return}
    if(state.formatIndex===6&&!story.value.trim()){story.focus();return toast("请粘贴要说的口播稿","error")}
    titleIfNeeded();
    const values=readCreateForm(),index=state.formatIndex,version=revision;
    const actor=actorForLead();
    if(!values.topic)return toast("请先填写主题或标题","error");
    if(index!==4&&!actor){
      if(q(".quick-actor")&&lead.options.length===1)q(".quick-actor").open=true;
      lead.focus();return toast("请上传新角色或选择已有角色图","error");
    }
    if(values.dialogue)return toast("请关闭多人对话模式","error");
    if(index!==6&&!values.videoGenEnabled){
      if(q("#quick-key")){q("#quick-key").focus();return toast("请先连接个人 ONE 密钥","error")}
      q(".guide-options").open=true;q("#videogen").focus();
      return toast("请先启用 ONE 视频模型","error");
    }
    if(index!==6&&!file.files[0])return toast("请选择 MP4 参考视频","error");
    if(index!==6&&!settings.script.apiKeySet){
      q("#quick-key")?.focus();return toast("请先连接个人 ONE 密钥","error");
    }
    if(state.scriptPreview?.savingFrame)return toast("请等待首帧上传完成","error");
    if(Object.keys(state.scriptPreview?.pins||{}).length)return toast("请先在分镜工作台解锁，再重新分析","error");
    if(state.scriptPreview?.edited&&!confirm("重新拆镜将覆盖当前修改。仅换角色请使用「仅替换原主角」。继续？"))return;
    run.disabled=true;
    try{
      let shots,reference;
      if(index===6)shots=presenterShots(values.story).map(s=>({...s,shot:"正面"+q("#portrait-size").value+"，"+q("#delivery-tone").value+"，看向镜头，手势自然，嘴部清晰无遮挡"}));
      else{
        const model=vision.value.trim(),token=sampleVersion;
        run.textContent="提取参考帧…";
        const sample=await previewFrames();
        if(!sample||!run.isConnected||version!==revision||index!==state.formatIndex||token!==sampleVersion)return;
        reference=sample;reference.version=token;
        const key=JSON.stringify([model,index,values.topic,values.story,index===4?q("#rework").value:""]);
        if(cache?.key===key)shots=cache.shots;
        else{
          if(!confirm("将选段的 10 张图片与创作要求发给 ONE 分析，可能计费。继续？"))return;
          run.textContent="ONE 正在分析…";
          shots=(await api("/api/continuity",{method:"POST",body:{action:"reference",mode:index===5?"motion":"remix",
            model,topic:values.topic,story:values.story,approach:index===4?q("#rework").value:"",frames:sample.frames,duration:sample.duration}})).segments;
          if(token===sampleVersion)cache={key,shots};
        }
      }
      if(!run.isConnected||index!==state.formatIndex)return;
      if(version!==revision||JSON.stringify(values)!==JSON.stringify(readCreateForm()))return toast("内容已变化，请按当前设置重新预览","error");
      const previous=state.scriptPreview?.leadId;
      if(previous||actor){
        state.castIds=[...new Set([...(state.castIds||[]).filter(id=>id!==previous),...(actor?[actor.id]:[])])];
        updateCastPickerSelection();
      }
      advanced=false;
      showDraft(values,shots.map((shot,i)=>({...structuredClone(shot),id:i+1,keywords:[],
        ...(index===5?{motionOnly:true,shot:(q("#pace").value+"，动作幅度"+q("#extent").value+"，"+shot.shot).slice(0,300),
          durationHintSec:motionSeconds(reference.duration,shots.length,q("#pace").value)}:{}),
        ...(q("#media-scene").value.trim()?{scene:q("#media-scene").value.trim()+"，保持背景和光线一致"}:{}),
        ...(actor?{boardCastId:actor.id,cast:[actor.name]}:{}),
        estimatedDurationSec:estimatePreviewSegmentDuration(shot)})),actor?.id,reference);
    }catch(e){toast(e.message,"error")}
    finally{run.disabled=false;summary()}
  };
  const film=q("#template-film"),useSource=q("#use-source");
  function prepareTemplate(index){
    const slug=creationTypes()[index][0];
    if(film.dataset.slug===slug)return;
    film.dataset.slug=slug;
    film.src="/examples/"+slug+".mp4";
    film.poster="/examples/"+slug+".jpg";
    film.setAttribute("aria-label",mode().name+"示例");
    q("#template-topic").textContent=mode().topic;
    q("#template-note").textContent=["悬念开场 → 发现线索 → 意外反转","通勤痛点 → 演示折叠 → 购买引导","提出问题 → 拍摄技巧 → 操作步骤","雨后街景 → 渔船靠岸 → 城市夜色","可套用改编要求，另选样片或使用下方示例。","示例用于体验抽帧。正式制作建议使用真人动作素材和已授权角色照。","套用口播稿后，请选择自己的出镜人物。"][index];
    useSource.hidden=index!==4&&index!==5;
    q("#apply-template").textContent=index<4?"套用脚本":index===6?"套用口播稿":"套用创作要求";
  }
  useSource.onclick=async()=>{
    const slug=film.dataset.slug,previous=file.files[0];
    if(previous&&!confirm("用示例视频替换当前参考视频和选段？"))return;
    useSource.disabled=true;
    try{
      const res=await fetch("/examples/"+slug+"-source.mp4");
      if(!res.ok)throw Error();
      const blob=await res.blob();
      if(!root.isConnected||film.dataset.slug!==slug||previous!==file.files[0]||form.hidden||run.disabled)return;
      const transfer=new DataTransfer();
      transfer.items.add(new File([blob],slug+".mp4",{type:"video/mp4"}));
      file.files=transfer.files;
      file.dispatchEvent(new Event("change",{bubbles:true}));
      file.focus();
    }catch{toast("未能载入示例，请手动选择参考视频","error")}
    finally{useSource.disabled=false}
  };
  q("#plan-settings").onclick=()=>{
    const options=q(".guide-options");options.open=true;
    options.querySelector("summary").focus();
  };
  q("#plan-fields").onclick=e=>{
    const id=e.target.closest("button")?.dataset.target;
    if(id==="lead"&&lead.hidden){
      const person=gallery.querySelector("button");
      if(person)person.focus();
      else if(q("#actor-name")){
        q(".quick-actor").open=true;
        q("#actor-name").focus();
      }else toast("请联系管理员添加角色或开放角色库权限");
    }else if(id)q("#"+id).focus();
  };
  function planFields(){
    const i=state.formatIndex;
    if(i==null||form.hidden)return;
    const rows=i<4?[["topic",mode().label],["story","脚本或大纲",true]]:
      i===6?[["lead","选择人物"],["story","填写口播稿"],["speech-mode","选择声音"]]:
      [["sample-file",i===4?"选择样片":"选择动作视频"],["lead","选择人物",i===4],["story","调整要求",true]];
    const panel=q("#plan-fields");
    if(panel.dataset.format!==String(i)){
      panel.dataset.format=String(i);
      panel.innerHTML=rows.map(([id,label,optional])=>`<button type="button" data-target="${id}"><b></b>${esc(label)}${optional?"（可选）":""}</button>`).join("");
    }
    let next="";
    rows.forEach(([id,label,optional],n)=>{
      const done=id==="sample-file"?!!file.files[0]:!!q("#"+id).value.trim();
      const button=panel.children[n];
      button.firstChild.textContent=done?"✓":String(n+1);
      button.classList.toggle("done",done);
      if(!done&&!optional&&!next)next=label;
    });
    q("#plan-next").textContent=next?"下一步 · "+next:i<4?"接下来生成分镜，或将脚本按行拆镜。":i===6?"接下来预览口播。":"接下来检查选段，再分析视频。";
  }
  const summary=()=>{
    planFields();
    const v=readCreateForm();
    q("#guide-summary").textContent=[v.durationAuto?"自动时长":v.targetDurationSec+" 秒",v.aspectRatio,v.videoGenEnabled?"AI 画面":"素材画面",v.dialogue?"对话":"旁白"].join(" · ");
    q("#line-board").hidden=!story.value.trim();
    q("#line-board").classList.toggle("btn-primary",!online);
    q("#line-board").classList.toggle("btn-ghost",!!online);
    const manual=!online&&!!story.value.trim();
    q("#preview-btn").hidden=manual;
    q("#guide-tip").textContent=manual?"每个非空行会成为一个镜头。按行拆镜不调用模型。":online?"生成分镜将调用脚本模型，可能计费。"+(story.value.trim()?"按行拆镜可保留原文，不调用模型。":""):"当前使用离线模板。建议先填入示例，再按行拆镜。";
    if(!v.videoGenEnabled)q("#guide-tip").textContent+=" 未启用 AI 画面，建议在第 3 步为每镜选图，避免出现纯背景。";
    const special=state.formatIndex>=4,presenter=state.formatIndex===6;
    q("#script43").hidden=special;
    run.hidden=!special;
    q("#reference-fields").hidden=true;
    q("#restart-analysis").hidden=true;
    q("#mode-status").hidden=!special;
    q("#reference-video").hidden=presenter;
    if(special){
      const motion=state.formatIndex===5;
      speaker.hidden=speech.value!=="voice";
      q("#try-speaker").hidden=speaker.hidden||!state.permissions.includes("cast");
      q("#speaker-note").hidden=speaker.hidden;
      gallery.querySelectorAll("[data-person]").forEach(el=>el.setAttribute("aria-pressed",String(el.dataset.person===lead.value)));
      q("#speech-note").textContent=speech.value==="voice"?"按原稿独立配音，口型可能有偏差，另计配音费用。":"人物在画面中说话，可能与原稿略有出入。"+(speech.options[1].disabled?"连接 ONE 配音后可选择指定音色。":"");
      q("#guide-summary").textContent=[v.aspectRatio,v.videoModel||settings.videoGen.model,motion?"无声":speech.value==="voice"?"独立配音":"视频同期声"].filter(Boolean).join(" · ");
      q("#line-board").hidden=q("#preview-btn").hidden=true;
      const actor=actorForLead(),prior=state.scriptPreview?.leadId;
      if(state.scriptPreview&&actor?.id!==prior)q("#guide-summary").textContent+=" · 新角色尚未应用";
      replace.hidden=!actor||!prior||actor.id===prior||state.previewStale||
        (!presenter&&file.files[0]&&state.scriptPreview.reference?.version!==sampleVersion)||
        !state.scriptPreview.script.segments.some(s=>s.boardCastId===prior);
      const info=q("#lead-info");
      info.replaceChildren();
      if(actor)info.append("已选 "+actor.name);
      else if(lead.options.length===1)info.append(state.castDenied?"请联系管理员开通角色库权限。":"可在下方上传人物照。");
      if(presenter){
        try{
          const shots=presenterShots(v.story);
          const spans=shotTimeline(shots);
          q("#speech-check div").innerHTML=shots.map((s,i)=>`<p><b>${spans[i].start.toFixed(1)}–${spans[i].end.toFixed(1)} 秒</b> ${esc(s.narration)} ${estimatePreviewSegmentDuration(s)>10?" · 建议换行拆短":""}</p>`).join("");
          info.append(" · "+shots.length+" 镜 · 预计 "+Math.ceil(shots.reduce((sum,shot)=>sum+estimatePreviewSegmentDuration(shot),0))+" 秒");
        }catch(e){q("#speech-check div").textContent=e.message;info.append(" "+e.message)}
      }
      const cached=!presenter&&cache?.key===JSON.stringify([vision.value.trim(),state.formatIndex,v.topic,v.story,state.formatIndex===4?q("#rework").value:""]);
      const same=draftMatches();
      const missing=[];
      if(!presenter&&!file.files[0]&&!same)missing.push(motion?"动作视频":"参考视频");
      if((motion||presenter)&&!actor)missing.push("出镜人物");
      if(presenter&&!v.story)missing.push("口播稿");
      if(!v.videoGenEnabled)missing.push("ONE 视频密钥");
      q("#mode-status").textContent=missing.length?"还需准备 · "+missing.join("、"):same?"已有预览，继续查看会保留你的修改":"素材已就绪";
      q("#mode-status").classList.toggle("ready",!missing.length);
      q("#restart-analysis").hidden=!same||!presenter&&!file.files[0];
      q("#restart-analysis").textContent=presenter?"按原稿重拆":"重建分镜";
      if(!run.disabled)run.textContent=!replace.hidden?"换角并保留编辑":same?"继续查看预览":presenter?"预览口播":motion?"提取动作并预览":"分析样片并预览";
      q("#guide-tip").textContent=(!replace.hidden?"仅替换人物，保留已修改的内容。":same?"继续查看不调用模型。":presenter?"预览免费，确认后才生成视频。":cached?"复用上次分析，不重复计费。":"仅发送 10 张抽帧和创作要求给 ONE，分析可能计费。")+
        (actor?"生成时会把人物照作为首帧发送给 ONE。":"");
    }
  };
  q("#studio-mode").onchange=()=>{
    advanced=q("#studio-mode").value!=="quick";
    q(".guide-options").open=advanced;
    q("#creative-tools").open=advanced;
    if(!review.hidden&&state.scriptPreview)showEditor();
  };
  let visibleStep=1;
  root.syncUrl=(push=false)=>{
    if(!root.ready||!root.isConnected||state.route.name!=="create")return;
    const i=visibleStep===1?-1:state.formatIndex,url=creationUrl(i);
    state.route.format=i;
    if(location.hash!==url)history[push?"pushState":"replaceState"](null,"",url);
    setPage("创作",i<0?"创作大厅":mode().name);
    for(const a of document.querySelectorAll('#nav a[href^="#/create"]')){
      const active=a.hash===url;
      a.classList.toggle("active",active);
      if(active)a.setAttribute("aria-current","page");else a.removeAttribute("aria-current");
    }
  };
  root.navigate=async index=>{
    if(run.disabled||switching){root.syncUrl();return toast("请等待当前操作完成")}
    if(index<0){
      go(1,false);
      if(!state.desk||state.formatIndex==null)return;
      if(await state.desk.flush())void showDraftList(q("#recent-drafts"));
    }else if(index!==state.formatIndex)await q('[data-format="'+index+'"]').onclick();
    else if(visibleStep===1)go(2,false);
    root.syncUrl();
  };
  function go(step,focus=true){
    if(step===2&&state.formatIndex==null)return;
    if(step===3&&focus&&state.formatIndex>=4&&state.scriptPreview&&!draftMatches()&&!state.previewStale){
      if(!replace.hidden){replace.click();return}
      return toast("请先应用刚修改的素材，再查看预览","error");
    }
    if(step===3&&(!state.scriptPreview||state.previewStale))return toast("请先根据当前内容生成分镜","error");
    const f=mode(),special=state.formatIndex>=4;
    if(step!==2&&playerUrl){stopLoop();player.pause()}
    q("#draft-actions").hidden=step===1;
    if(step===3){
      if(q("#studio-mode").value!=="quick")advanced=true;
      if(visibleStep!==3)q("#creative-tools").open=advanced;
      showEditor();
      state.desk?.refresh();
      if(special&&!readCreateForm().videoGenEnabled)q("#quick-key")?.focus();
    }
    const labels=step===1||!special?["写内容","确认分镜并生成"]:state.formatIndex===6?["选人物、写口播","确认口播"]:state.formatIndex===5?["选视频和人物","确认动作"]:["上传样片","确认改编"];

    const picker=q("#mode-picker");
    (step===1?q("#picture-start").parentElement:q("#draft-actions")).prepend(picker);
    visibleStep=step;
    root.syncUrl(focus);
    q(".creation-steps").hidden=step===1;
    q("#choose-format").hidden=step!==1;
    form.hidden=step!==2;review.hidden=step!==3;
    q(".planning").hidden=form.hidden;
    if(step===2)prepareTemplate(state.formatIndex);
    else if(!film.paused)film.pause();
    series.hidden=state.formatIndex!==0;
    q("#snapshot-shortcut").hidden=series.hidden;
    q("label[for=topic]").textContent=f.label;
    q("label[for=story]").textContent=f.story+(state.formatIndex===6?"":"（可选）");
    topic.placeholder=f.topic;story.placeholder=f.example;
    layout();
    title.textContent=step===1?"今天想创作什么？":step===2?f.name+(special?"":" · 写下你的想法"):special?labels[1]:"确认分镜，准备生成";
    help.textContent=step===1?"选择一种创作方式，或在下方继续已有草稿。":step===2?f.tip:
      "先检查 "+state.scriptPreview.script.segments.length+" 个镜头，再免费预演。满意后点击下方「"+q("#create-btn").textContent.trim()+"」，进度可在任务里查看。";
    root.querySelectorAll(".creation-steps button").forEach((b,i)=>{
      const type=creationTypes()[state.formatIndex];
      if(type&&i<3)b.lastChild.textContent=["大厅",type[1],type[2]][i];
      b.disabled=i>=3||i===1&&state.formatIndex==null||i===2&&(!state.scriptPreview||state.previewStale);
      b.setAttribute("aria-current",i+1===step?"step":"false");
      b.classList.toggle("complete",i+1<step);
    });
    summary();
    if(focus){title.focus({preventScroll:true});root.scrollIntoView({block:"start"})}
  }
  q("#apply-template").onclick=()=>{
    if((topic.value.trim()||story.value.trim()||state.scriptPreview)&&!confirm("套用后会替换对应文案，原分镜可能需要重新生成。继续？"))return;
    if(state.formatIndex!==5&&state.formatIndex!==6)topic.value=mode().topic;
    story.value=mode().example;
    for(const field of [topic,story])field.dispatchEvent(new Event("input",{bubbles:true}));
    story.focus();
  };
  let switching=false;
  root.querySelectorAll("[data-format]").forEach(b=>b.onclick=async()=>{
    if(switching||run.disabled)return;
    const index=Number(b.dataset.format);
    if(index!==state.formatIndex){
      if(leavingCoach())return;
      if(state.formatIndex!=null&&(file.files[0]||lead.value||topic.value||story.value||state.scriptPreview)&&!confirm("切换后当前内容将保留为独立草稿，原始本地视频需要重新选择。继续？"))return;
      if(state.formatIndex!=null&&state.desk){
        const current=state.desk;
        switching=true;root.inert=true;
        let ok;
        try{ok=await current.flush()}finally{switching=false;root.inert=false}
        if(!root.isConnected||current!==state.desk)return;
        if(!ok){go(2);return toast("旧草稿保存失败，已保留当前内容。请重试或另存。","error")}
      }
      state.desk?.newDraft();
      if(state.formatIndex!=null){
        state.scriptPreview=null;state.scriptChat=null;
        for(const field of [topic,story]){field.value="";field.dispatchEvent(new Event("input",{bubbles:true}))}
        q("#preview-body").innerHTML=previewEmpty();
      }
      clearPlayer();autoTitle="";advanced=false;
      revision++;lead.value=file.value="";resetSample();
      state.formatIndex=index;
      q('#duration [data-value="'+mode().time+'"]').click();
      if(index>=4){
        q('#duration [data-value="auto"]')?.click();
        if(!q("#videogen").disabled)q("#videogen").checked=true;
        setupVoice();
      }
      q("#segments").value="auto";
      q("#dialogue").checked=state.createDialogue=false;
      if(index!==0)q("#cast-select-none")?.click();
      else q("#cast-select-all")?.click();
      series.open=false;q(".guide-options").open=q("#studio-mode").value!=="quick";
      setPreviewStale(false);
    }
    go(2);
  });
  root.querySelectorAll("[data-go]").forEach(b=>b.onclick=()=>{
    if(run.disabled)return toast("正在分析，请等待结果，避免重复提交");
    go(Number(b.dataset.go));
  });
  review.addEventListener("review",()=>{
    if(visibleStep===3&&state.scriptPreview&&!state.previewStale){
      showEditor();state.desk?.refresh();
    }else go(3);
  });
  form.addEventListener("input",summary);
  form.addEventListener("change",summary);
  q("#duration").addEventListener("click",()=>queueMicrotask(summary));
  q("#snapshot-shortcut").onclick=()=>{
    if(!q("#series-title").value.trim()){go(2);series.open=true;q("#series-title").focus();toast("填写剧名后，点「保存本集快照」");return}
    q("#save-episode").click();
  };
  if(state.formatIndex!=null){
    const draft=state.scriptPreview;
    lead.value=draft?.leadId||"";
    if(draft?.reference)sampleVersion=draft.reference.version;
    q('#duration [data-value="'+(draft?.durationMode==="auto"?"auto":draft?.targetDurationSec||mode().time)+'"]')?.click();
    q("#segments").value=draft?.segmentsMode==="fixed"?String(draft.maxSegments):"auto";
    if(draft?.visualStyle)q("#create-visual-style").value=draft.visualStyle;
    syncPreviewStale();
  }
  root.addEventListener("restore-draft",()=>{
    reload.hidden=!archive.value;
    advanced=q("#studio-mode").value!=="quick";
    syncPreviewStale();
    go(state.scriptPreview&&!state.previewStale?3:2,false);
  });
  go(state.formatIndex==null?1:2,false);
}

function frameUrl(s){
  if(s.boardCastId)return "/api/cast/"+encodeURIComponent(s.boardCastId)+"/image";
  return s.boardId?"/api/materials/"+encodeURIComponent(s.boardId)+"/file":"";
}

async function chooseFrame(shot,update){
  const owner=state.user,preview=state.scriptPreview;
  const [actors,media]=await Promise.allSettled([api("/api/cast"),api("/api/materials")]);
  if(owner!==state.user||preview!==state.scriptPreview||state.route.name!=="create")return;
  const cast=actors.value?.cast||[],pictures=(media.value?.materials||[]).filter(m=>m.type==="image");
  const names=shot.cast||[],selected=shot.boardCastId?"actor:"+shot.boardCastId:shot.boardId?"image:"+shot.boardId:"";
  const unavailable=r=>r.reason?.status===403?"当前账号没有访问权限。":"暂时无法读取，请关闭后重试。";
  const cards=cast.map(a=>`<div class="actor-option">
    <label>${a.imageUrl?`<img loading="lazy" src="${attr(a.imageUrl)}" alt="">`:""}
    <span><input type="checkbox" name="actor" value="${attr(a.id)}" ${names.includes(a.name)||a.id===shot.boardCastId?"checked":""}> ${esc(a.name)}</span></label>
    ${a.imageUrl?`<label><input type="radio" name="frame" value="actor:${attr(a.id)}" ${a.id===shot.boardCastId?"checked":""}> 用作画面</label>`:"<small>仅文字设定，未添加参考图</small>"}
    </div>`).join("");
  const dialog=assetDialog("镜 "+shot.id+" · 出场角色与画面",`
    <h4>角色与道具（${cast.length}）</h4>
    <p>勾选名字可安排出场。选「用作画面」可直接使用参考图，无需重复上传。</p>
    ${cards?`<div class="asset-grid">${cards}</div>`:actors.reason?unavailable(actors):"角色库还没有人物或道具。"}
    <h4>镜头画面 · 单选</h4>
    <label><input type="radio" name="frame" value="" ${!selected?"checked":""}> 自动配图，保留出场设定</label>
    <p>素材库图片（${pictures.length}）</p>
    ${pictures.length?assetChoices(pictures.map(a=>({...a,id:"image:"+a.id})),"frame",[selected],true):media.reason?unavailable(media):"素材库还没有图片，可以直接使用上方的角色参考图。"}
    <p class="hint">Seedance Mini 将指定首帧直接发送至 ONE，其他模型需要公网 HTTPS 素材地址。开启尾帧接续时，首镜优先使用上一集尾帧。</p>`,"应用到本镜",f=>{
      if(owner!==state.user||preview!==state.scriptPreview)throw Error("当前草稿已变化，请重新打开选择窗口");
      const choice=f.get("frame");
      if(choice===null)throw Error("原图无法读取，请重新选择或使用自动配图");
      const chosen=cast.filter(a=>f.getAll("actor").includes(a.id)||choice==="actor:"+a.id);
      const next=[...new Set([...names.filter(n=>!cast.some(a=>a.name===n)),...chosen.map(a=>a.name)])];
      if(next.length>12)throw Error("单个镜头最多选择 12 个角色或道具");
      if(actors.status==="fulfilled"){
        state.cast=cast;
        state.castIds=[...new Set([...(state.castIds||[]).filter(id=>cast.some(a=>a.id===id)),...chosen.map(a=>a.id)])];
        preview.cast=cast.filter(a=>state.castIds.includes(a.id));
        updateCastPickerSelection();
      }
      shot.cast=next;
      delete shot.boardCastId;delete shot.boardId;
      if(choice.startsWith("actor:"))shot.boardCastId=choice.slice(6);
      if(choice.startsWith("image:"))shot.boardId=choice.slice(6);
      update();
    });
  dialog.onchange=e=>{
    const field=e.target,card=field.closest(".actor-option");
    if(!card)return;
    if(field.name==="frame")card.querySelector("[name=actor]").checked=true;
    if(field.name==="actor"&&!field.checked&&card.querySelector("[name=frame]")?.checked)
      dialog.querySelector('[name=frame][value=""]').checked=true;
  };
}

async function sampleReference(file,offset=0,end=null){
  if(!file||!file.name.toLowerCase().endsWith(".mp4")||file.size>512*1024*1024)
    throw Error("请选择 512 MB 以内的 MP4 视频");
  const video=document.createElement("video"),url=URL.createObjectURL(file);
  video.muted=true;
  function wait(event){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(fail,15000);
      function done(){
        clearTimeout(timer);
        video.onerror=video["on"+event]=null;
      }
      function fail(){done();reject(Error("读取视频失败，请使用可播放的 H.264 MP4"))}
      video.onerror=fail;
      video["on"+event]=()=>{done();resolve()};
    });
  }
  try{
    const ready=wait("loadeddata");
    video.src=url;video.load();await ready;
    const {duration:total,videoWidth:w,videoHeight:h}=video;
    if(!(Number.isFinite(total)&&total>0&&w&&h))throw Error("视频时长或尺寸无效");
    const duration=(end??total)-offset;
    if(!(offset>=0&&duration>0&&duration<=600&&(end??total)<=total))
      throw Error("原片 "+total.toFixed(2)+" 秒，请选择有效区间，最长 600 秒");
    const canvas=document.createElement("canvas"),scale=Math.min(1,448/Math.max(w,h));
    canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
    const frames=[],changes=[];
    const thumb=document.createElement("canvas");thumb.width=24;thumb.height=14;
    const ctx=thumb.getContext("2d",{willReadFrequently:true});
    let prior;
    for(let i=0;i<10;i++){
      const seek=wait("seeked");
      video.currentTime=offset+duration*(i+.5)/10;await seek;
      canvas.getContext("2d").drawImage(video,0,0,canvas.width,canvas.height);
      ctx.drawImage(canvas,0,0,24,14);
      const pixels=ctx.getImageData(0,0,24,14).data;
      if(prior){
        let delta=0;
        for(let j=0;j<pixels.length;j++)if(j%4!==3)delta+=Math.abs(pixels[j]-prior[j]);
        changes.push({time:offset+duration*i/10,score:delta/(24*14*3)});
      }
      prior=pixels;
      const frame=canvas.toDataURL("image/jpeg",.72);
      frames.push(frame.length<=90000?frame:canvas.toDataURL("image/jpeg",.4));
    }
    return {frames,duration,offset,total,changes};
  }finally{video.removeAttribute("src");video.load();URL.revokeObjectURL(url)}
}

function motionSeconds(duration,count,pace){
  const scale=pace==="慢动作"?1.5:pace==="快节奏"?.75:1;
  return Math.min(10,Math.max(4,Math.round(duration/count*scale)));
}
function mediaKey(index){
  if(!(index>=4))return "";
  const items=document.querySelectorAll("#media-controls select");
  const scene=document.getElementById("media-scene").value.trim();
  const modes=[...items].map(f=>f.selectedIndex);
  return scene||modes.some(n=>n>0)?JSON.stringify([scene,modes]):"";
}
function presenterShots(text){
  const lines=[];
  for(const paragraph of text.split(/\r?\n/)){
    let line="";
    for(const char of paragraph.trim()){
      line+=char;
      if(line.length>=34||(/[。！？!?；]/.test(char)&&line.length>=16)||(/[，,、：:]/.test(char)&&line.length>=24)){
        lines.push(line);line="";
      }
    }
    if(line)lines.push(line);
  }
  if(!lines.length||lines.length>120)throw Error("请输入口播稿，拆分后最多支持 120 镜");
  return lines.map(narration=>({narration,presenter:true,durationHintSec:Math.min(10,Math.ceil(estimatePreviewSegmentDuration({narration})+.6)),scene:"固定背景，保持人物和光线一致",shot:"正面半身中景，看向镜头自然说话，轻微点头，手势克制"}));
}

async function showDraftList(panel,limit=4,copy=false){
  if(!panel)return;
  const owner=state.user;
  try{
    const load=panel.loadDrafts=Symbol();
    const list=await api("/api/drafts");
    if(!panel.isConnected||owner!==state.user||panel.loadDrafts!==load||!Array.isArray(list))return;
    panel.replaceChildren();
    const visible=copy?list.filter(d=>Number.isInteger(d.format)&&formats()[d.format]):list;
    if(!visible.length)return;
    const searchable=visible.length>4;
    panel.innerHTML=`<div class="draft-heading"><h3>${copy?"复用最近草稿的文案":"继续创作"}</h3>
      ${searchable?`<input type="search" class="input" placeholder="搜索草稿标题" aria-label="搜索草稿标题">
        <select class="select" aria-label="草稿类型"><option value="">全部类型</option>
        ${formats().map((f,i)=>visible.some(d=>d.format===i)?`<option value="${i}">${esc(f.name)}</option>`:"").join("")}</select>`:""}</div>
      <div class="saved-grid"></div><div class="draft-foot"><small role="status"></small>
      <button type="button" class="btn btn-sm" data-more hidden>加载更多</button></div>`;
    const grid=panel.querySelector(".saved-grid"),search=panel.querySelector("input"),filter=panel.querySelector("select"),more=panel.querySelector("[data-more]");
    function drawDrafts(append=false){
      const keyword=search?.value.trim().toLowerCase()||"";
      const matches=visible.filter(d=>(!filter?.value||String(d.format)===filter.value)&&
        (!keyword||String(d.title||"未命名草稿").toLowerCase().includes(keyword)));
      if(!append)grid.replaceChildren();
      const start=grid.childElementCount;
      grid.insertAdjacentHTML("beforeend",matches.slice(start,start+limit).map(d=>
        `<button type="button" data-open="${attr(d.id)}"><small>${esc(formats()[d.format]?.name||"创作")} · ${d.count?Number(d.count)+" 镜":"待写分镜"}</small><strong>${esc(d.title||"未命名草稿")}</strong><small>${formatDate(d.updated)}　${copy?"复制文案":d.count?"继续分镜":"继续填写"} →</small></button>`).join(""));
      more.hidden=grid.childElementCount>=matches.length;
      panel.querySelector("[role=status]").textContent=!matches.length?"没找到草稿，请更换关键词或类型。":searchable?"已显示 "+grid.childElementCount+" / "+matches.length+" 份":"";
      if(append)grid.children[start]?.focus();
    }
    if(searchable){search.oninput=()=>drawDrafts();filter.onchange=()=>drawDrafts()}
    more.onclick=()=>drawDrafts(true);
    drawDrafts();
    panel.onclick=async e=>{
      const id=e.target.closest("[data-open]")?.dataset.open;
      if(!id)return;
      try{
        if(state.desk&&!await state.desk.flush())return;
        const saved=await api("/api/drafts/"+encodeURIComponent(id));
        if(owner!==state.user||!panel.isConnected)return;
        state.desk?.stop();state.desk=null;
        if(copy){
          if(!saved.topic&&!saved.story)return toast("此草稿没有可复制的文案");
          return startWriting(saved.format,saved.topic||"",saved.story||"");
        }
        state.openDraft=saved;
        if(state.route.name==="create")await renderCreate();else location.hash="#/create";
      }catch(err){toast(err.message,"error")}
    };
  }catch{panel.textContent="草稿暂时无法读取，请刷新重试。"}
}

function shotTimeline(rows){
  let total=0;
  return rows.map(s=>{
    const start=total;
    const duration=Math.max(1,Number(s.durationHintSec)||estimatePreviewSegmentDuration(s));
    total+=duration;
    return {start,duration,end:total};
  });
}
function pinConflicts(p){
  if(!p?.pins)return [];
  return Object.keys(p.pins).map(Number).filter(i=>{
    const clean=s=>s&&JSON.stringify({...s,id:0,estimatedDurationSec:0});
    return clean(p.pins[i])!==clean(p.script.segments[i]);
  });
}
function sequenceWarnings(rows,cast){
  const names=new Set(cast.map(c=>c.name)),faces=new Map();
  return rows.map((s,i)=>{
    const warnings=[];
    const actor=cast.find(c=>c.id===s.boardCastId);
    const people=[...new Set([...(s.cast||[]),...(s.lines||[]).map(l=>l.speaker)])];
    if(s.boardCastId&&!actor?.imageUrl)warnings.push("人物参考图不可用");
    if(people.some(n=>!names.has(n)))warnings.push("角色库未匹配 "+people.filter(n=>!names.has(n)).join("、"));
    if(actor&&people.length&&!people.includes(actor.name))warnings.push("首帧角色与出场名单不符");
    if(people.length===1&&s.boardCastId){
      if(faces.has(people[0])&&faces.get(people[0])!==s.boardCastId)warnings.push("同名角色使用不同参考图");
      faces.set(people[0],s.boardCastId);
    }
    const tag=r=>r?.scene?.split("【连戏】")[1]||"";
    if(i&&tag(rows[i-1])!==tag(s))warnings.push("连戏设定变化，请确认是否转场");
    if(!s.scene?.trim())warnings.push("未写场景");
    if(!s.shot?.trim())warnings.push("未写动作或运镜");
    return warnings;
  });
}
function rehearseBoard(from=0){
  const rows=state.scriptPreview?.script.segments;
  if(!rows?.length)return;
  const timeline=shotTimeline(rows),total=timeline.at(-1).end;
  const dialog=document.createElement("dialog");
  dialog.className="asset-dialog rehearsal";
  dialog.innerHTML=`<div class="desk-row"><strong>动态预演</strong><button class="btn">关闭</button></div>
    <div class="stage"></div><input type="range" min="0" max="${total}" step=".05" aria-label="预演时间">
    <div class="desk-row"><button class="btn">上一镜</button><button class="btn btn-primary">暂停</button><button class="btn">下一镜</button>
    <select class="select" aria-label="播放速度"><option value=".5">0.5×</option><option selected value="1">1×</option><option value="1.5">1.5×</option><option value="2">2×</option></select><output></output></div>
    <p class="hint">本地模拟运镜与字幕，不生成音视频。可拖动时间轴检查节奏。</p>`;
  document.body.append(dialog);
  const stage=dialog.querySelector(".stage"),[close,prev,toggle,next]=dialog.querySelectorAll("button");
  const range=dialog.querySelector("input"),speed=dialog.querySelector("select"),out=dialog.querySelector("output");
  let time=timeline[from]?.start||0,index=-1,playing=true,handle,last=performance.now();
  function draw(){
    const i=time>=total?rows.length-1:timeline.findIndex(t=>t.end>time);
    const s=rows[i],part=timeline[i],t=(time-part.start)/part.duration;
    if(index!==i){
      index=i;
      const url=frameUrl(s);
      stage.innerHTML=(url?`<img alt="分镜参考" src="${attr(url)}">`:"")+
        `<div><small>${esc(s.scene||"")}</small><p>${esc([s.seam?.camera,s.seam?.into,s.seam?.actors,s.seam?.space,s.shot].filter(Boolean).join(" · "))}</p><strong>${esc(s.motionOnly?"":s.lines?.map(l=>l.text).join(" ")||s.narration)}</strong></div>`;
    }
    const img=stage.querySelector("img");
    if(img){
      img.style.animation="none";
      const mode=s.shot||"";
      img.style.transform=matchMedia("(prefers-reduced-motion: reduce)").matches||/固定|静止/.test(mode)?"none":
        /横移|摇镜|平移/.test(mode)?`scale(1.14) translateX(${(t-.5)*10}%)`:`scale(${1+.13*(/拉远|拉镜/.test(mode)?1-t:t)})`;
    }
    range.value=time;out.textContent=`镜 ${i+1}/${rows.length} · ${time.toFixed(1)} / ${total.toFixed(1)} 秒`;
    prev.disabled=!i;next.disabled=i===rows.length-1;
    toggle.textContent=playing?"暂停":time>=total?"重播":"播放";
  }
  function tick(now){
    if(!dialog.open)return;
    time=Math.min(total,time+Math.max(0,now-last)*Number(speed.value)/1000);last=now;
    if(time>=total)playing=false;
    draw();if(playing)handle=requestAnimationFrame(tick);
  }
  function seek(t){last=performance.now();time=t;draw()}
  close.onclick=()=>dialog.close();
  prev.onclick=()=>seek(timeline[index-1].start);next.onclick=()=>seek(timeline[index+1].start);
  range.oninput=()=>seek(Number(range.value));
  toggle.onclick=()=>{
    playing=!playing;cancelAnimationFrame(handle);seek(time>=total?0:time);
    if(playing)handle=requestAnimationFrame(tick);
  };
  dialog.onclose=()=>{cancelAnimationFrame(handle);dialog.remove()};
  dialog.showModal();draw();handle=requestAnimationFrame(tick);
}

function shotRoom(start){
  const positions=state.shotPositions??=new Map();
  const key=state.workingDraft?.id;
  if(start===undefined&&key)start=positions.get(key);
  const p=state.scriptPreview,rows=p.script.segments,desk=state.desk;
  if(!rows.length)return toast("请先添加分镜");
  const d=document.createElement("dialog");
  d.className="shot-room";
  d.innerHTML=`<header class="desk-row"><strong>分镜工作台</strong><div class="shot-pager"><button type="button" class="btn btn-sm" data-prev>← 上一镜</button><output aria-live="polite"></output><button type="button" class="btn btn-sm" data-next>下一镜 →</button></div><button class="btn" data-watch>从此镜预演</button><button class="btn" data-exit>返回制作</button></header>
    <div class="shot-layout"><nav aria-label="镜头列表"></nav><section></section><aside></aside></div><footer class="hint">左右键切换镜头，编辑文字时用 Alt / Option + 方向键。锁定会保存此镜号的内容快照。其他编辑器改动后，必须还原或解锁才能制作。锁定分镜不会自动复用付费试片。</footer>`;
  document.body.append(d);
  const q=s=>d.querySelector(s);
  let i=Number.isInteger(start)&&rows[start]?start:0;
  const fresh=()=>p===state.scriptPreview&&desk===state.desk;
  function draw(){
    if(key)positions.set(key,i);
    q("output").textContent=(i+1)+" / "+rows.length;
    q("[data-prev]").disabled=i===0;q("[data-next]").disabled=i===rows.length-1;
    const times=shotTimeline(rows),issues=sequenceWarnings(rows,state.cast||[]),conflicts=pinConflicts(p);
    q("nav").innerHTML=rows.map((s,n)=>`<button type="button" data-jump="${n}" aria-pressed="${i===n}">${frameUrl(s)?`<img alt="" src="${attr(frameUrl(s))}">`:""}镜 ${n+1} · ${times[n].start.toFixed(1)}s ${p.pins?.[n]?"锁定":""}${issues[n].length?" · 待查":""}</button>`).join("");
    const s=rows[i],locked=!!p.pins?.[i];
    q("section").innerHTML=`${frameUrl(s)?`<img alt="当前镜头首帧" src="${attr(frameUrl(s))}">`:"<p>尚未绑定首帧</p>"}<p>${esc(s.narration)}</p><small>${esc((s.cast||[]).join(" · "))}</small>`;
    q("aside").innerHTML=`<strong>镜 ${i+1} · ${times[i].duration.toFixed(1)} 秒</strong>
      <button class="btn" data-pin>${locked?"解锁":"锁定分镜"}</button>
      ${conflicts.includes(i)?'<button class="btn" data-restore>还原锁定内容</button>':""}
      ${s.lines?.length||s.motionOnly?"":`<label>旁白<textarea class="textarea" maxlength="800" data-key="narration" ${locked?"disabled":""}>${esc(s.narration||"")}</textarea></label>`}
      <label>场景与光线<textarea class="textarea" maxlength="300" data-key="scene" ${locked?"disabled":""}>${esc(s.scene||"")}</textarea></label>
      <label>动作与运镜<textarea class="textarea" maxlength="300" data-key="shot" ${locked?"disabled":""}>${esc(s.shot||"")}</textarea></label>
      <label>建议秒数<input class="input" type="number" min="1" step=".1" max="120" data-sec value="${Number(s.durationHintSec)||""}" ${locked?"disabled":""}></label>
      <p role="status">${esc(issues[i].join(" · ")||"未发现设定冲突")}</p>
      ${i&&!locked&&rows[i-1].scene?'<button class="btn" data-inherit>沿用上镜场景与连戏要求</button>':""}
      ${conflicts.length?`<b>锁定冲突 · 镜 ${conflicts.map(n=>n+1).join("、")}</b><button class="btn" data-release>解锁所有冲突镜号</button>`:""}`;
  }
  function commit(){
    if(!fresh())return;
    p.edited=true;void desk.flush();
  }
  d.oninput=e=>{
    if(!fresh()||p.pins?.[i])return;
    if(e.target.dataset.key){
      rows[i][e.target.dataset.key]=e.target.value;
      if(e.target.dataset.key==="narration")q("section p:last-of-type").textContent=e.target.value;
    }
    else if(e.target.hasAttribute("data-sec")){
      if(e.target.value==="")delete rows[i].durationHintSec;
      else if(e.target.validity.valid)rows[i].durationHintSec=e.target.valueAsNumber;
      else return;
    }else return;
    q("[role=status]").textContent=sequenceWarnings(rows,state.cast||[])[i].join(" · ")||"未发现设定冲突";
    p.edited=true;
  };
  d.onchange=commit;
  function jump(index){
    if(!fresh()||!rows[index])return;
    const field=document.activeElement?.dataset.key;
    if(!q("[data-sec]").checkValidity())return q("[data-sec]").reportValidity();
    if(field||document.activeElement===q("[data-sec]"))commit();
    i=index;draw();
    const active=q('[aria-pressed="true"]');
    active.scrollIntoView({block:"nearest",inline:"nearest"});
    if(field&&q('[data-key="'+field+'"]:enabled'))q('[data-key="'+field+'"]').focus();
    else active.focus({preventScroll:true});
  }
  d.onkeydown=e=>{
    if(e.isComposing||e.shiftKey)return;
    if(e.ctrlKey||e.metaKey){
      if(e.key.toLowerCase()==="s"&&fresh()){
        e.preventDefault();void desk.flush().then(ok=>{if(fresh()&&d.open)q("[role=status]").textContent=ok?"当前草稿已保存":"保存失败，请重试"});
      }
      return;
    }
    if(e.target.closest("textarea,input,select")&&!e.altKey)return;
    if(!["ArrowLeft","ArrowRight"].includes(e.key))return;
    e.preventDefault();jump(i+(e.key==="ArrowLeft"?-1:1));
  };
  d.onclick=e=>{
    const b=e.target.closest("button");if(!b||!fresh())return;
    const a=b.dataset;
    if("exit" in a)return d.close();
    if("watch" in a)return rehearseBoard(i);
    if("jump" in a)return jump(Number(a.jump));
    if("prev" in a||"next" in a)return jump(i+("prev" in a?-1:1));
    if("pin" in a){
      p.pins??={};
      if(p.pins[i])delete p.pins[i];else p.pins[i]=structuredClone(rows[i]);
    }
    if("restore" in a)rows[i]=structuredClone(p.pins[i]);
    if("release" in a&&confirm("保留当前修改并解除所有冲突镜号的锁定？"))for(const n of pinConflicts(p))delete p.pins[n];
    if("inherit" in a&&confirm("用上一镜场景替换本镜场景？"))rows[i].scene=rows[i-1].scene;
    commit();
    const top=q("nav").scrollTop,left=q("nav").scrollLeft;
    draw();q("nav").scrollTop=top;q("nav").scrollLeft=left;
  };
  d.onclose=()=>{d.remove();if(fresh()){renderPreview(p);refreshPreviewDurations();guideReview();void desk.flush()}};
  draw();d.showModal();
  q('[aria-pressed="true"]').scrollIntoView({block:"nearest",inline:"nearest"});
}

function compareTakes(list){
  const clips=[...list.querySelectorAll("video")];
  if(clips.length<2)return;
  const bar=document.createElement("div");bar.className="desk-row trial-sync";
  bar.innerHTML='<button class="btn" type="button">同步播放</button><button type="button" class="btn">暂停</button><input type="range" min="0" max="1000" value="0" aria-label="试片同步进度"><small>同镜候选同步静音对比，以最短版本为准</small>';
  list.prepend(bar);
  const [play,stop]=bar.querySelectorAll("button"),range=bar.querySelector("input");
  const limit=()=>Math.min(...clips.map(v=>v.duration));
  let linked=false;
  stop.onclick=()=>{linked=false;clips.forEach(v=>v.pause())};
  play.onclick=async()=>{
    if(!Number.isFinite(limit()))return toast("请等待视频加载完成");
    linked=true;
    try{await Promise.all(clips.map(v=>{v.muted=true;v.currentTime=limit()*Number(range.value)/1000;return v.play()}))}
    catch{stop.click();toast("请检查试片能否正常播放")}
  };
  range.oninput=()=>{if(Number.isFinite(limit()))clips.forEach(v=>v.currentTime=limit()*Number(range.value)/1000)};
  clips[0].ontimeupdate=()=>{
    if(!linked)return;
    const t=clips[0].currentTime;
    range.value=1000*t/limit();
    for(const v of clips.slice(1))if(Math.abs(t-v.currentTime)>.22)v.currentTime=Math.min(t,limit());
  };
  for(const v of clips)v.onended=()=>{if(linked){stop.click();range.value=0}};
}

function compareDrafts(a,b){
  const changes=[];
  for(const [key,label] of [["topic","主题"],["story","正文"]]){
    if(a[key]!==b[key])changes.push([label,a[key],b[key]]);
  }
  const rows=d=>d.preview?.script?.segments||[];
  const left=rows(a),right=rows(b);
  for(let i=0;i<Math.max(left.length,right.length);i++){
    const describe=s=>s?[s.scene,s.shot,s.narration,s.boardId||s.boardCastId,s.durationHintSec].filter(Boolean).join(" · "):"无此镜";
    if(describe(left[i])!==describe(right[i]))changes.push(["镜 "+(i+1),describe(left[i]),describe(right[i])]);
  }
  return changes;
}

async function projectRoom(desk){
  if(!await desk.flush()||desk!==state.desk)return toast("请先保存草稿");
  const draft=state.workingDraft;
  if(!draft?.revision)return toast("先填写主题或内容，再打开项目");
  const current=structuredClone(draft),base="/api/drafts/"+current.id;
  const valid=()=>desk===state.desk&&state.workingDraft===draft;
  const rows=current.preview?.script?.segments||[];
  const assets=[...new Set(rows.map(frameUrl).filter(Boolean))];
  const d=assetDialog("项目工作区",`
    <strong>${esc(current.topic||"未命名")} · 当前 v${current.revision}</strong>
    <div class="desk-row"><span>${rows.length} 镜</span><span>${current.cast.length} 个角色与道具</span><span>${current.trials.length} 次试拍</span></div>
    <details><summary>项目素材 · ${assets.length} 个首帧引用</summary>
      ${current.fields["archived-source"]?`<a target="_blank" rel="noopener" href="/api/materials/${encodeURIComponent(current.fields["archived-source"])}/file">打开归档参考视频</a>`:""}
      <div class="project-frames">${assets.map(url=>`<a target="_blank" rel="noopener" href="${attr(url)}"><img loading="lazy" alt="首帧" src="${attr(url)}"></a>`).join("")}</div>
      ${(state.cast||[]).filter(c=>current.cast.includes(c.id)).map(c=>esc(c.name)).join("、")}
      <p>保留素材库引用。临时选取的原始视频不在此处保存。</p></details>
    <details open><summary>关联任务和画面估价</summary><div data-jobs>正在核对…</div></details>
    <label>自动历史 · 最近 60 次保存<select class="select" name="version"><option value="">当前版本</option></select></label>
    <div data-diff></div>
    <label><input type="checkbox" name="replace"> 将选中历史版本恢复到当前草稿（默认另存分支）</label>
    <small>历史版恢复全部草稿字段，任务与成片不受影响。下方对比只列出主题、正文、镜头主要内容。</small>`,"另存为分支",async form=>{
      if(!valid()||!await desk.flush()||!valid()||draft.revision!==current.revision)throw Error("草稿有更新，请重新打开工作区");
      if(String(form.get("version"))!==chosen)throw Error("请等待版本加载完成");
      const replace=form.has("replace");
      if(replace&&!chosen)throw Error("请选择历史版本");
      if(replace&&!confirm("恢复 v"+chosen+"？当前内容会保留在历史版本中。"))throw Error("已取消恢复");
      const copy=structuredClone(selected);
      copy.id=replace?draft.id:crypto.randomUUID();copy.revision=replace?draft.revision:0;
      if(!replace){
        const label=((copy.preview?.script?.title||copy.topic||"未命名").slice(0,68)+" · 分支 v"+selected.revision).slice(0,80);
        if(copy.preview)copy.preview.script.title=label;else copy.topic=label;
      }
      const saved=await api("/api/drafts/"+copy.id,{method:"PUT",body:copy});
      if(!valid())return;
      desk.stop();state.desk=null;state.openDraft={...copy,...saved};await renderCreate();
    });
  let selected=current,chosen="";
  const q=s=>d.querySelector(s),select=q("select"),diff=q("[data-diff]");
  q("[name=replace]").onchange=e=>q(".btn-primary").textContent=e.target.checked?"确认恢复":"另存为分支";
  select.onchange=async()=>{
    const value=select.value;diff.textContent="读取中…";
    try{
      const saved=value?await api(base+"/"+value):current;
      if(value!==select.value)return;
      selected=saved;chosen=value;
      diff.innerHTML=value?`<p>${formatDate(saved.updated)} · 当前 → 所选版本</p>`+ (compareDrafts(current,saved).map(([name,from,to])=>`<p><b>${name}</b><br><del>${esc(from||"空")}</del><br>${esc(to||"空")}</p>`).join("")||"主要内容无变化，设置可能不同。"):"";
    }catch(e){diff.textContent=e.message}
  };
  api(base+"/history").then(items=>{
    for(const n of items)select.add(new Option("v"+n,String(n)));
    if(!items.length)diff.textContent="首次保存，下一次保存后可回看旧版。";
  }).catch(e=>diff.textContent=e.message);
  const out=q("[data-jobs]");
  if(!state.permissions.includes("jobs"))return out.textContent="当前账号无任务权限";
  try{
    const {jobs}=await api("/api/videos");
    const related=jobs.filter(j=>j.options?.sourceDraftId===draft.id||current.trials.some(t=>t.id===j.id));
    const priced=related.filter(j=>Number.isSafeInteger(j.options?.plannedCents));
    out.innerHTML=`<p>已记录画面估价 ¥${(priced.reduce((n,j)=>n+j.options.plannedCents,0)/100).toFixed(2)} · ${related.length-priced.length} 条未知，含失败任务，非实际账单</p>`+
      related.map(j=>`<a href="#/jobs/${attr(j.id)}">${j.options?.trial?"试拍镜 "+(j.options.trial.index+1):"成片"} · ${esc(j.topic)} · ${esc(STATUS_TEXT[j.state])} →</a>`).join("");
    out.onclick=e=>{if(e.target.closest("a"))d.close()};
  }catch(e){out.textContent=e.message}
}

function liveFootage(job){
  const area=document.getElementById("live-footage");
  if(!area||area.dataset.loading)return;
  area.dataset.loading="1";
  api("/api/videos/"+job.id+"/footage").then(({clips})=>{
    if(!area.isConnected||!clips?.length)return;
    area.hidden=false;
    const list=area.querySelector("nav");
    for(const clip of clips){
      let button=list.querySelector('[data-clip="'+clip.index+'"]');
      if(!button){
        button=document.createElement("button");button.type="button";button.className="btn btn-sm";button.dataset.clip=clip.index;list.append(button);
        button.onclick=()=>{
          const video=area.querySelector("video");
          video.hidden=false;video.src="/api/videos/"+job.id+"/footage/"+clip.index;
          video.play().catch(()=>{area.querySelector("small").textContent="请点击播放，或稍后重试"});
        };
      }
      button.disabled=!clip.ready;
      button.textContent="镜 "+(job.options?.trial?job.options.trial.index+1:clip.index)+(clip.ready?" ▶":" 处理中");
    }
  }).catch(()=>{}).finally(()=>delete area.dataset.loading);
}

function assistantChanges(rows,proposal,pins,target){
  if(rows.length!==proposal.length)throw Error("镜头数变化，请要求导演保留镜数");
  return rows.flatMap((s,i)=>{
    if(pins?.[i]||target>=0&&i!==target)return [];
    const changes=[];
    for(const key of ["scene","shot","narration"]){
      if(key==="narration"&&(s.lines?.length||s.motionOnly))continue;
      const value=proposal[i]?.[key];
      if(typeof value==="string"&&value.trim()&&value!==s[key]&&value.length<=(key==="narration"?800:300))changes.push({i,key,old:s[key]||"",value});
    }
    return changes;
  });
}

function directorPrompts(root,field,tips){
  const bar=document.createElement("div");bar.className="desk-row";
  for(const [name,value] of Object.entries(tips)){
    const b=document.createElement("button");b.type="button";b.className="btn btn-sm";b.textContent=name;
    b.onclick=()=>{field.value=value;field.dispatchEvent(new Event("input",{bubbles:true}));field.focus()};
    bar.append(b);
  }
  root.before(bar);
}
function directScene(target=-1){
  const p=state.scriptPreview,desk=state.desk;
  if(!p||state.previewStale)return toast("请先更新分镜");
  const rows=p.script.segments,signature=JSON.stringify([rows,p.pins]);
  const fresh=()=>state.desk===desk&&state.scriptPreview===p&&JSON.stringify([p.script.segments,p.pins])===signature;
  let changes=[],last="",busy=false;
  const d=assetDialog("导演助手 · 逐项修改",`
    <label>修改范围<select class="select" name="scope"><option value="-1">全部未锁定镜头</option>${rows.map((s,i)=>`<option value="${i}" ${p.pins?.[i]?"disabled":""}>镜 ${i+1} · ${esc((s.shot||s.narration||"").slice(0,20))}</option>`).join("")}</select></label>
    <textarea class="textarea" name="instruction" required maxlength="450" placeholder="例如，把光线改成傍晚，保留服装和台词"></textarea>
    <button class="btn" type="button" data-ask>生成修改建议 · ONE</button>
    <p class="hint">修改场景、运镜或旁白。保留首帧、多人对白、锁定镜头和时长。应用时不生成视频。</p>
    <div data-output></div>`,"采纳所选修改",async form=>{
      const chosen=form.getAll("change").map(n=>changes[Number(n)]);
      if(busy||!chosen.length||last!==request())throw Error("请先生成并勾选当前要求的修改");
      if(!fresh()||!await desk.flush()||!fresh())throw Error("草稿已变化或保存失败，请重新打开");
      for(const c of chosen)rows[c.i][c.key]=c.value;
      p.edited=true;renderPreview(p);refreshPreviewDurations();guideReview();
      if(!await desk.flush())toast("修改已应用，草稿保存失败，请重试保存","error");
    });
  const q=s=>d.querySelector(s),out=q("[data-output]"),ask=q("[data-ask]");
  q("select").value=String(target);
  if(target>=0){
    const issues=sequenceWarnings(rows,state.cast||[])[target];
    if(issues.length){
      const hint=document.createElement("p");hint.className="hint";
      hint.textContent="本镜检查 · "+issues.join("、")+"。角色与图片需在素材库手动核对。";
      q("textarea").before(hint);
      const textIssues=issues.filter(v=>/未写|连戏/.test(v));
      if(textIssues.length)q("textarea").value="结合上下镜头修正以下问题："+textIssues.join("、")+"。保留人物与原意。";
    }
  }
  directorPrompts(q("textarea"),q("textarea"),{"加强开场":"用具体动作或悬念开场，保留原有事实和人物设定","衔接动作":"检查前后镜的视线、动作方向与光线，修正跳变","精简旁白":"按每镜时长精简旁白，保留核心事实和语气"});
  const request=()=>q("select").value+"|"+q("textarea").value.trim();
  const history=[];
  ask.onclick=async()=>{
    const instruction=q("textarea").value.trim(),index=Number(q("select").value);
    if(!instruction||busy||!fresh())return toast("请填写要求并确认分镜未改变");
    if(!confirm("发送当前分镜、剧本及项目记忆给个人 ONE 脚本模型，可能计费。继续？"))return;
    busy=ask.disabled=true;changes=[];last=request();out.textContent="导演正在审阅…";
    try{
      const scope=index<0?"所有未锁定镜头":"仅镜 "+(index+1);
      const data=await api("/api/scripts/refine",{method:"POST",body:{topic:p.topic,story:p.story,script:p.script,cast:p.cast||[],
        settings:{durationMode:p.durationMode||"fixed",targetDurationSec:p.targetDurationSec||15,segmentsMode:"fixed",maxSegments:rows.length,visualStyle:p.visualStyle,dialogue:rows.some(s=>s.lines?.length)},
        messages:[{role:"user",content:(scope+"。保留镜数及顺序，返回完整分镜。要求："+instruction+"。此前要求："+history.slice(-2).join("；")+"。项目记忆："+document.getElementById("coach-memory").value).slice(0,1990)}]}});
      if(!fresh()||last!==request())throw Error("要求已改变，请重新生成");
      history.push(instruction);
      changes=assistantChanges(rows,data.script?.segments||rows,p.pins,index);
      out.innerHTML=`<p>${esc(data.reply||"")}</p>`+changes.map((c,n)=>`<label><input type="checkbox" checked name="change" value="${n}"> 镜 ${c.i+1} · ${({scene:"场景",shot:"运镜",narration:"旁白"})[c.key]}<br><del>${esc(c.old)}</del><br>${esc(c.value)}</label>`).join("");
      if(!changes.length)out.append("当前范围没有可应用的变化。");
    }catch(e){out.textContent=e.message}finally{busy=ask.disabled=false}
  };
}

function saveFile43(name,text,type="text/plain"){
  const a=document.createElement("a");
  a.download=name;a.href=URL.createObjectURL(new Blob([text],{type:type+";charset=utf-8"}));
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
function parseScript43(source){
  let scene="",action="",speaker="";
  const rows=[],scenes=[],people=new Set();
  for(const raw of source.split(/\r?\n/)){
    const line=raw.trim();
    if(!line){speaker="";continue}
    if(/^(?:#{1,4}\s+|第.{1,6}场|场景[：:]|(?:内景|外景|内外景)[.． ：:]|(?:INT|EXT|INT\/EXT)\.|\.[^\s.])/i.test(line)){
      scene=line.replace(/^#+\s*|^\./,"");scenes.push({name:scene,at:rows.length});speaker="";continue;
    }
    if(/^@.{1,24}$/.test(line)){speaker=line.slice(1);continue}
    if(/^(?:动作|画面|镜头)[：:]/.test(line)){action=[action,line.slice(3)].filter(Boolean).join("，");continue}
    const m=line.match(/^([^：:，。！？]{1,24})[：:]\s*(.+)$/);
    const name=m?m[1]:speaker,text=m?m[2]:line;
    const actor=name&&!["旁白","解说","VO"].includes(name);
    if(actor)people.add(name);
    rows.push({id:rows.length+1,scene,shot:action,narration:actor?name+"："+text:text,keywords:[],
      ...(actor?{cast:[name],lines:[{speaker:name,text}]}:{})});
    action="";speaker="";
  }
  return {rows,scenes,people:[...people],pending:!!action||scenes.at(-1)?.at===rows.length};
}
async function readScript43(file){
  if(file.size>5000000)throw Error("请选择 5 MB 内的剧本");
  if(!/\.(fdx|docx)$/i.test(file.name))return (await file.text()).replace(/^\uFEFF/,"");
  const word=/\.docx$/i.test(file.name);
  let xml;
  if(word){
    const buf=await file.arrayBuffer(),v=new DataView(buf);
    const u16=i=>v.getUint16(i,true),u32=i=>v.getUint32(i,true);
    let p=v.byteLength-22;
    while(p>=0&&u32(p)!==0x06054b50)p--;
    if(p<0)throw Error("无法读取 Word 文件");
    let pos=u32(p+16);
    for(let i=0;i<u16(p+10)&&u32(pos)===0x02014b50;i++){
      const n=u16(pos+28),name=new TextDecoder().decode(new Uint8Array(buf,pos+46,n));
      if(name==="word/document.xml"){
        const local=u32(pos+42),from=local+30+u16(local+26)+u16(local+28);
        const blob=new Blob([buf.slice(from,from+u32(pos+20))]);
        const stream=u16(pos+10)===0?blob.stream():blob.stream().pipeThrough(new DecompressionStream("deflate-raw"));
        const reader=stream.getReader(),parts=[];let size=0;
        for(;;){
          const {value,done}=await reader.read();if(done)break;
          if((size+=value.length)>8000000){await reader.cancel();throw Error("文档正文过大，请按集拆分")}
          parts.push(value);
        }
        xml=await new Blob(parts).text();break;
      }
      pos+=46+n+u16(pos+30)+u16(pos+32);
    }
  }else xml=await file.text();
  if(!xml||/<!DOCTYPE/i.test(xml))throw Error("不支持该文档结构");
  const doc=new DOMParser().parseFromString(xml,"application/xml");
  if(doc.querySelector("parsererror"))throw Error("剧本文档格式错误");
  return [...doc.getElementsByTagNameNS("*",word?"p":"Paragraph")].map(p=>{
    const prefix=word?"":({"Scene Heading":"# ",Character:"@",Action:"动作："})[p.getAttribute("Type")]||"";
    return prefix+[...p.getElementsByTagNameNS("*",word?"t":"Text")].map(t=>t.textContent).join("");
  }).join("\n");
}
function scriptDesk43(q){
  const field=q("#story"),before=field.value,desk=state.desk;
  const d=assetDialog("剧本编辑室",`<div class="desk-row">
    <label class="btn">导入文件<input hidden type="file" accept=".txt,.md,.fountain,.docx,.fdx"></label>
    <button type="button" class="btn" data-save>导出文本</button>
    <button type="button" class="btn" data-back>撤销上次导入</button></div>
    <small>支持 UTF-8 文本、Markdown、Fountain 基础语法及 DOCX、FDX 正文。请核对格式，超长剧本可分集选取。</small>
    <div class="desk-row">${["# 内景 · 地点 · 日","动作：","角色：","旁白："].map(t=>`<button class="btn btn-sm" type="button" data-add>${t}</button>`).join("")}</div>
    <textarea class="textarea" rows="13" name="script" placeholder="# 内景 · 钟表店 · 夜&#10;动作：推近旧怀表&#10;小满：它又走了。">${esc(before)}</textarea>
    <p role="status"></p><div class="desk-row" data-scenes></div>
    <label><input type="checkbox" name="board"> 同时本地拆镜（每行对白或旁白一镜，动作附到下一镜）</label>`,"应用到当前剧本",f=>{
      if(state.desk!==desk||field.value!==before)throw Error("原稿已变化，请重新打开");
      const text=f.get("script").trim(),plan=parseScript43(text);
      if(!text||text.length>6000)throw Error("请保留 1–6000 字，可先导出全文再分集处理");
      if(f.has("board")){
        if(!q("#topic").value.trim())throw Error("请先在工作台填写主题");
        if(!plan.rows.length||plan.rows.length>120||plan.pending)throw Error("请保留 1–120 镜，并在场景或动作后补上台词或旁白");
        if(plan.rows.some(r=>r.narration.length>800||r.scene.length>300||r.shot.length>300||r.lines?.[0].text.length>300))throw Error("请拆短长句，场景、动作、对白各限 300 字，旁白限 800 字");
        if(state.scriptPreview?.savingFrame||Object.keys(state.scriptPreview?.pins||{}).length)throw Error("请等待上传完成并解锁镜头");
        if(state.scriptPreview&&!confirm("本地拆镜会替换现有分镜及候选，继续吗？"))return Promise.reject(Error("已取消"));
      }
      field.value=text;field.dispatchEvent(new Event("input",{bubbles:true}));
      if(f.has("board")){
        q("#dialogue").checked=state.createDialogue=!!plan.people.length;
        desk.invalidateTrials(Array.from({length:120},(_,i)=>i));
        showDraft(readCreateForm(),plan.rows.map(r=>({...r,estimatedDurationSec:estimatePreviewSegmentDuration(r)})));
      }
      void desk.flush();
    });
  const area=d.querySelector("textarea"),status=d.querySelector("[role=status]"),nav=d.querySelector("[data-scenes]");
  let last=null;
  const refresh=()=>{
    const plan=parseScript43(area.value);
    status.textContent=area.value.length+" / 6000 字 · "+plan.scenes.length+" 场 · "+plan.rows.length+" 镜 · "+(plan.people.join("、")||"无对白角色");
    nav.replaceChildren();let pos=0;
    for(const scene of plan.scenes.slice(0,120)){
      const start=area.value.indexOf(scene.name,pos);pos=start+scene.name.length;
      const b=document.createElement("button");b.type="button";b.className="btn btn-sm";b.textContent=scene.name.slice(0,32);
      b.onclick=()=>{area.focus();area.setSelectionRange(start,start+scene.name.length);area.scrollTop=area.scrollHeight*start/area.value.length};
      nav.append(b);
    }
  };
  area.oninput=refresh;refresh();
  d.querySelector("[data-save]").onclick=()=>saveFile43("剧本.txt",area.value);
  d.querySelector("[data-back]").onclick=()=>{if(last!==null){area.value=last;last=null;refresh()}};
  d.querySelectorAll("[data-add]").forEach(b=>b.onclick=()=>{
    const pos=area.selectionStart;
    area.setRangeText((pos&&area.value[pos-1]!=="\n"?"\n":"")+b.textContent,pos,area.selectionEnd,"end");area.focus();refresh();
  });
  d.querySelector("input[type=file]").onchange=async e=>{
    const file=e.target.files[0];e.target.value="";if(!file)return;
    try{
      const text=await readScript43(file);
      if(!text.trim()||text.length>150000||text.includes("\0"))throw Error("正文为空、编码错误或超过 15 万字，请分集导入");
      if(area.value&&!confirm("用导入的正文替换编辑室内容？应用前不会改动工作台原稿。"))return;
      last=area.value;area.value=text;refresh();
    }catch(err){status.textContent="导入失败 · "+err.message}
  };
}

function diffWorld43(oldText,newText){
  const clean=s=>new Set(s.split("\n").map(l=>l.trim()).filter(Boolean));
  const a=clean(oldText),b=clean(newText);
  return [...[...a].filter(l=>!b.has(l)).map(l=>"上集有，本集未保留 · "+l),...[...b].filter(l=>!a.has(l)).map(l=>"本集新增 · "+l)];
}
function worldDesk43(q,episodes){
  const field=q("#series-bible"),original=field.value;
  const title=q("#series-title").value.trim(),episode=Number(q("#episode-no").value);
  const previous=episodes.filter(e=>e.series===title&&e.episode<episode).sort((a,b)=>b.episode-a.episode||Date.parse(b.created)-Date.parse(a.created))[0];
  const d=assetDialog("世界观与人物关系",`<small>设定保存在剧集快照中，续写时带入下集。对比为逐行差异，请人工确认剧情变化。</small>
    <div class="desk-row"><select class="select" data-type>${["世界规则","时间线","地点","道具","服装","伏笔"].map(v=>"<option>"+v+"</option>").join("")}</select><input class="input" data-rule placeholder="例如：钟表只能倒退一次" maxlength="300"><button type="button" class="btn" data-add>添加设定</button></div>
    <datalist id="names43">${(state.cast||[]).map(c=>`<option value="${attr(c.name)}"></option>`).join("")}</datalist>
    <div class="desk-row"><input class="input" data-from list="names43" placeholder="人物甲" maxlength="40"><input class="input" data-link maxlength="80" placeholder="关系，如：隐瞒身份"><input class="input" data-to list="names43" maxlength="40" placeholder="人物乙"><button type="button" class="btn" data-rel>添加关系</button></div>
    <div data-graph class="desk-row"></div>
    <label>跨集设定<textarea name="world" class="textarea" rows="8" maxlength="4000">${esc(original)}</textarea></label>
    <strong>${previous?"对比第 "+previous.episode+" 集快照":"暂无同剧前集快照，请核对剧名和集数"}</strong>
    ${previous?`<p>前情 · ${esc(previous.ending||"未填写")}</p><button type="button" class="btn" data-inherit>补入上集缺少的设定</button>`:""}
    <div data-diff></div><p role="status"></p>`,"保存到跨集设定",f=>{
      if(!field.isConnected||field.value!==original)throw Error("剧集已变化，请重新打开");
      field.value=f.get("world");field.dispatchEvent(new Event("input",{bubbles:true}));void state.desk?.flush();
    });
  const get=k=>d.querySelector(k),area=get("textarea");
  function redraw(){
    const relations=area.value.split("\n").filter(l=>l.startsWith("【关系】"));
    get("[data-graph]").innerHTML=relations.map(l=>`<span class="pill">${esc(l.slice(4))}</span>`).join("");
    get("[data-diff]").innerHTML=previous?diffWorld43(previous.bible||"",area.value).map(l=>"<p>"+esc(l)+"</p>").join("")||"与上集一致":"";
    get("[role=status]").textContent=area.value.length+" / 4000 字";
  }
  const add=lines=>{
    const next=[...new Set([...area.value.split("\n"),...lines].filter(Boolean))].join("\n");
    if(next.length>4000)return get("[role=status]").textContent="超过 4000 字，请先精简";
    area.value=next;redraw();
  };
  get("[data-add]").onclick=()=>{const input=get("[data-rule]");if(input.value.trim())add(["【"+get("[data-type]").value+"】"+input.value.trim()])};
  get("[data-rel]").onclick=()=>{
    const [a,r,b]=["from","link","to"].map(k=>get("[data-"+k+"]").value.trim());
    if(!a||!r||!b||a===b)return get("[role=status]").textContent="请填写两位不同人物与关系";
    add(["【关系】"+a+" → "+r+" → "+b]);
  };
  if(previous)get("[data-inherit]").onclick=()=>add((previous.bible||"").split("\n"));
  area.oninput=redraw;redraw();
}
function variant43(s){
  return Object.fromEntries(["scene","shot","narration","cast","lines","keywords","durationHintSec","boardId","boardCastId"].map(k=>[k,structuredClone(s[k])]));
}
function variants43(p,i,q){
  const row=p.script.segments[i],desk=state.desk;
  const list=p.variants?.[i]||[],current=variant43(row);
  const view=(v,label)=>`<article><strong>${esc(label)}</strong>${frameUrl(v)?`<img src="${attr(frameUrl(v))}" alt="候选首帧">`:""}
    <p>${esc(v.scene||"未设场景")} · ${esc(v.shot||"未设动作")}</p><p>${esc(v.narration||"")} · ${esc(String(v.durationHintSec||"自动"))} 秒</p></article>`;
  const d=assetDialog("镜 "+(i+1)+" · 分镜版本",`<p>保存当前镜头后再修改。恢复只替换本镜内容，不改变镜号和分工。首帧引用原素材，请保留源文件。</p>
    <div class="compare43">${view(current,"当前")}${list.map((v,j)=>`<div>${view(v.content,v.name)}<button class="btn" type="button" data-load="${j}" ${p.pins?.[i]?"disabled":""}>恢复</button> <button type="button" class="btn" data-delete="${j}">删除</button></div>`).join("")}</div>
    <input class="input" name="label" maxlength="50" placeholder="版本名，如：逆光近景">
    <button class="btn" type="button" data-trials>查看本镜试拍与复用</button>`,"存为候选",async f=>{
      if(!valid())throw Error("镜头已有变化，请重新打开");
      if(list.length>=8)throw Error("每镜最多 8 个候选，请先整理");
      if(list.some(v=>JSON.stringify(v.content)===JSON.stringify(current)))throw Error("已保存相同版本");
      list.push({name:f.get("label").trim()||"候选 "+new Date().toLocaleTimeString(),content:current});
      (p.variants??=[])[i]=list;
      if(!await desk.flush())throw Error("候选已添加，草稿尚未同步，请重试保存");
      renderBench(q);
    });
  function valid(){return state.desk===desk&&state.scriptPreview===p&&row===p.script.segments[i]&&JSON.stringify(current)===JSON.stringify(variant43(row))}
  d.querySelectorAll("[data-load]").forEach(b=>b.onclick=()=>{
    if(!valid()||p.pins?.[i]||!confirm("当前镜头将被替换，并取消本镜试片复用。未保存的修改会丢失，继续吗？"))return;
    desk.invalidateTrials([i]);
    Object.assign(row,variant43(list[b.dataset.load].content));p.edited=true;
    d.close();renderPreview(p);guideReview();void desk.flush();
  });
  d.querySelectorAll("[data-delete]").forEach(b=>b.onclick=()=>{
    if(!valid()||!confirm("删除此候选版本？"))return;
    list.splice(Number(b.dataset.delete),1);d.close();renderBench(q);void desk.flush();variants43(p,i,q);
  });
  d.querySelector("[data-trials]").onclick=()=>{
    if(!valid())return;
    d.close();q("#bench42").classList.remove("wide42");renderBench(q);
    q("#trial-tools").open=true;q("#trial-shot").value=String(i);q("#trial-shot").dispatchEvent(new Event("change"));
    q("#trial-tools").scrollIntoView({block:"center"});
  };
}
async function center43(q,index){
  const p=state.scriptPreview,desk=state.desk,rows=p.script.segments;
  const [actors,media]=await Promise.allSettled([api("/api/cast"),api("/api/materials")]);
  if(state.desk!==desk||p!==state.scriptPreview)return;
  const items=[...(actors.value?.cast||[]).map(c=>({actor:c,title:c.name,type:c.kind==="character"?"角色":"道具",boardCastId:c.id,url:c.imageUrl})),
    ...(media.value?.materials||[]).map(m=>({title:m.title,type:m.type==="video"?"视频":"图片",boardId:m.id,url:m.url}))];
  const used=item=>rows.flatMap((s,i)=>((item.actor?(s.boardCastId===item.boardCastId||s.cast?.includes(item.title)):s.boardId===item.boardId)?[i+1]:[]));
  const d=assetDialog("数字资产中心 · 定妆与首帧",`<div class="desk-row"><input class="input" data-search placeholder="搜索名称、外貌与服装"><select class="select" data-filter>${["全部","本片使用","未使用","角色","道具","图片","视频"].map(t=>"<option>"+t+"</option>").join("")}</select></div>
    <small>${actors.reason?"角色库不可用。":""}${media.reason?"素材库不可用。":""}选一张参考图，再勾选目标镜头。视频仅预览。定妆生成会使用个人 ONE，生成后请重新打开本中心。</small>
    <div class="compare43">${items.map((item,j)=>`<article data-item="${j}">
      ${item.type==="视频"?`<video controls preload="none" src="${attr(item.url)}"></video>`:item.url?`<img loading="lazy" src="${attr(item.url)}" alt="">`:"暂无参考图"}
      <label><input type="radio" name="asset" value="${j}" ${item.type==="视频"||!item.url?"disabled":""}>${esc(item.title)}</label>
      <small>${item.type} · ${used(item).length?"镜 "+used(item).join("、"):"未使用"}</small>
      ${item.actor&&state.permissions.includes("materials")?`<button type="button" class="btn btn-sm" data-sheet43="${j}">定妆与三视图</button>`:""}</article>`).join("")||"暂无可用资产"}</div>
    <div class="desk-row">${rows.map((s,i)=>`<label><input type="checkbox" name="target" value="${i}" ${p.pins?.[i]?"disabled":i===index?"checked":""}>镜 ${i+1}${p.pins?.[i]?"（锁定）":""}</label>`).join("")}</div>
    <label><input type="checkbox" name="cast"> 使用角色图时同时添加出场角色</label>`,"应用首帧",async f=>{
      const item=items[Number(f.get("asset"))],targets=f.getAll("target").map(Number);
      if(!f.has("asset")||!targets.length)throw Error("请选择图片和目标镜头");
      if(p!==state.scriptPreview||desk!==state.desk||targets.some(i=>p.pins?.[i]))throw Error("分镜或锁定状态已变化");
      if(targets.some(i=>frameUrl(rows[i]))&&!confirm("替换所选镜头的已有首帧？"))throw Error("已取消");
      desk.invalidateTrials(targets);
      for(const i of targets){
        const s=rows[i];s.boardId=item.boardId;s.boardCastId=item.boardCastId;
        if(item.actor&&f.has("cast"))s.cast=[...new Set([...(s.cast||[]),item.title])];
      }
      p.edited=true;renderPreview(p);guideReview();void desk.flush();
    });
  const search=d.querySelector("[data-search]"),filter=d.querySelector("[data-filter]");
  search.oninput=filter.onchange=()=>d.querySelectorAll("[data-item]").forEach(el=>{
    const item=items[el.dataset.item],match=filter.value==="全部"||filter.value===item.type||filter.value===(used(item).length?"本片使用":"未使用");
    el.hidden=!match||!(item.title+" "+(item.actor?.description||"")).toLowerCase().includes(search.value.trim().toLowerCase());
    if(el.hidden)el.querySelector("input").checked=false;
  });
  d.querySelectorAll("[data-sheet43]").forEach(b=>b.onclick=()=>castStudio(items[b.dataset.sheet43].actor));
}

function renderBench(q){
  const box=q("#bench42"),p=state.scriptPreview,mode=q("#studio-mode").value;
  if(!box)return;
  const rows=p?.script?.segments;
  box.hidden=mode==="quick"||!rows?.length||!!p.imageOnly||state.formatIndex>=4;
  if(box.hidden){box.classList.remove("wide42");return}
  const i=Math.min(Number(box.dataset.index)||0,rows.length-1),s=rows[i],locked=!!p.pins?.[i];
  const team=mode==="team",task=p.handoff?.[i]||{},one=k=>box.querySelector(k);
  const sources=[...new Map([...rows,...(state.cast||[]).filter(c=>c.imageUrl).map(c=>({boardCastId:c.id,shot:c.name}))].filter(frameUrl).map(r=>[frameUrl(r),r])).values()];
  const phases=["待分配","制作中","待审核","需返修","已通过"];
  const lines=()=>rows.map((r,n)=>{
    const t=p.handoff?.[n];
    return "镜 "+(n+1)+" · "+(t?.owner||"未指派")+" · "+(t?.status||phases[0])+"\n"+(r.shot||r.narration||"")+"\n交接说明："+(t?.note||"无");
  });
  const disabled=locked?"disabled":"";
  let width=21;
  try{width=Math.min(32,Math.max(16,Number(localStorage.getItem("studio-pane42"))||21))}catch{}
  box.style.setProperty("--pane42",width+"%");
  box.innerHTML=`<div class="desk-row"><strong>${team?"团队交接":"专业工作台"} · 镜 ${i+1}/${rows.length}</strong>
    <button class="btn" type="button" data-center43>数字资产中心</button>
    <button class="btn" type="button" data-variants43>分镜版本 · ${p.variants?.[i]?.length||0}</button>
    <label>素材栏宽度 <input type="range" min="16" max="32" value="${width}"></label>
    <button type="button" class="btn" data-wide>${box.classList.contains("wide42")?"退出全屏":"全屏工作台"}</button>
    ${team?'<button class="btn" type="button" data-export>导出交接单</button><small>分工随草稿保存，不发送邀请或通知。</small>':""}</div>
    <div class="grid42"><div><b>角色与已有首帧</b><p>点击或拖至监看区</p>
    <button class="btn" type="button" data-library ${disabled}>打开素材库</button>
    <div class="frames42">${sources.map((r,j)=>`<button type="button" data-source="${j}" draggable="true" ${disabled}><img draggable="false" src="${attr(frameUrl(r))}" alt="${attr(r.shot||"参考图")}"></button>`).join("")}</div></div>
    <div><div class="screen42" data-screen>${frameUrl(s)?`<img src="${attr(frameUrl(s))}" alt="当前首帧">`:"<span>"+esc(s.shot||s.scene||"拖入首帧，或从素材库选择")+"</span>"}</div>
    <div class="desk-row"><button type="button" class="btn" data-play>从这里预演</button><button type="button" class="btn" data-ai ${disabled}>导演改这镜</button><button type="button" class="btn" data-model>模型与预算</button></div></div>
    <div>${team?`<label>负责人<input class="input" maxlength="40" data-task="owner" value="${attr(task.owner||"")}"></label>
    <label>进度<select class="select" data-task="status">${phases.map(v=>`<option ${task.status===v?"selected":""}>${v}</option>`).join("")}</select></label>
    <label>交接说明<textarea class="input" maxlength="500" data-task="note">${esc(task.note||"")}</textarea></label>`:""}
    <b>${locked?"已锁定":"镜头属性"}</b>
    ${Object.entries({scene:"场景",shot:"运镜与动作",...(!s.lines?.length&&!s.motionOnly?{narration:"旁白"}:{})}).map(([k,v])=>`<label>${v}<textarea class="input" data-edit="${k}" maxlength="${k==="narration"?800:300}" ${disabled}>${esc(s[k]||"")}</textarea></label>`).join("")}
    <label>时长提示（秒）<input class="input" data-duration type="number" step=".1" min="1" max="120" placeholder="自动" value="${attr(s.durationHintSec??"")}" ${disabled}></label></div></div>
    <div class="strip42">${shotTimeline(rows).map((t,j)=>`<button type="button" class="btn ${j===i?"btn-primary":""}" data-index="${j}" style="min-width:${Math.min(260,100+t.duration*6)}px">镜 ${j+1} · ${t.start.toFixed(1)}s${team?" · "+esc(p.handoff?.[j]?.status||phases[0]):""}</button>`).join("")}</div>`;
  one("[data-index='"+i+"']").parentElement.scrollLeft=Math.max(0,one("[data-index='"+i+"']").offsetLeft-100);
  const redraw=()=>{renderPreview(p);guideReview()};
  const apply=j=>{
    const r=sources[j];if(!r||locked||p!==state.scriptPreview)return;
    state.desk?.invalidateTrials?.([i]);s.boardId=r.boardId;s.boardCastId=r.boardCastId;p.edited=true;redraw();
  };
  let drag;
  box.querySelectorAll("[data-source]").forEach(b=>{
    b.onclick=()=>apply(b.dataset.source);
    b.ondragstart=e=>{drag=b.dataset.source;e.dataTransfer.setData("text/plain","首帧")};
    b.ondragend=()=>drag=undefined;
  });
  one("[data-screen]").ondragover=e=>e.preventDefault();
  one("[data-screen]").ondrop=e=>{e.preventDefault();apply(drag)};
  one("[data-library]").onclick=()=>q('.preview-card').querySelectorAll(".script-segment")[i].querySelector('[data-design="choose"]').click();
  one("[data-center43]").onclick=()=>center43(q,i).catch(e=>toast(e.message,"error"));
  one("[data-variants43]").onclick=()=>variants43(p,i,q);
  one("[data-play]").onclick=()=>rehearseBoard(i);
  one("[data-ai]").onclick=()=>directScene(i);
  one("[data-model]").onclick=()=>{q("#trial-shot").value=String(i);q("#arena").click()};
  one("[data-wide]").onclick=()=>{box.classList.toggle("wide42");renderBench(q);box.tabIndex=-1;box.focus()};
  box.onkeydown=e=>{if(e.key==="Escape"&&box.classList.contains("wide42"))one("[data-wide]").click()};
  one("input[type=range]").oninput=e=>{box.style.setProperty("--pane42",e.target.value+"%");try{localStorage.setItem("studio-pane42",e.target.value)}catch{}};
  box.querySelectorAll("[data-index]").forEach(b=>b.onclick=()=>{box.dataset.index=b.dataset.index;renderBench(q)});
  box.querySelectorAll("[data-edit]").forEach(a=>a.oninput=()=>{
    const field=q('.preview-card [data-preview="'+a.dataset.edit+'"][data-seg="'+i+'"]');
    field.value=a.value;updatePreviewFromInput(field);
    const times=shotTimeline(rows);
    box.querySelectorAll("[data-index]").forEach((b,j)=>{b.textContent="镜 "+(j+1)+" · "+times[j].start.toFixed(1)+"s"+(team?" · "+(p.handoff?.[j]?.status||phases[0]):"")});
  });
  one("[data-duration]").onchange=e=>{
    if(!e.target.reportValidity())return;
    const field=q(".preview-card").querySelectorAll("[data-seconds]")[i];field.value=e.target.value;field.dispatchEvent(new Event("change"));
  };
  if(team){
    box.querySelectorAll("[data-task]").forEach(a=>a.oninput=()=>{
      ((p.handoff??=[])[i]??={})[a.dataset.task]=a.value;
      if(a.dataset.task==="status"){
        renderBench(q);void state.desk?.flush();
      }
    });
    one("[data-export]").onclick=()=>{
      const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([lines().join("\n\n")],{type:"text/plain;charset=utf-8"}));
      a.download="镜头交接单.txt";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
    };
  }
}

function setupDesk(settings){
  state.desk?.stop();
  const root=view.querySelector(".creation-guide"),q=s=>root.querySelector(s),owner=state.user;
  const note=q("#draft-state"),pick=q("#trial-shot"),list=q("#trial-list");
  const keys=["attach-world43","archived-source","rework","pace","extent","delivery-tone","portrait-size","media-scene","coach-note","coach-memory","coach-round","coach-context","coach-old-context","coach-before","coach-sec","join-tail","auto-analyze","vision-model","previous-summary","series-check","local-check","review-shots","batch-count","drama-plan","episode-reserve","project-budget","studio-mode","segments","subtitles","videogen","dialogue","voice","create-video-model","create-visual-style","create-aspect-ratio","lead","speech-mode","speaker-choice","vision-name","series-title","series-bible","series-ending","episode-no","shot-price","shot-budget"];
  let draft=state.workingDraft,versions=draft?.trials||[],last="",timer,poll,disposed=false,chain=Promise.resolve(true);
  const active=()=>!disposed&&root.isConnected&&owner===state.user;
  if(owner&&state.permissions.includes("settings")&&settings.script.apiKeySet&&settings.videoGen.channel==="airongce-seedance"){
    const bar=q("#one-check"),btn=bar.querySelector("button"),status=bar.querySelector("span");
    bar.hidden=false;
    btn.onclick=async()=>{
      btn.disabled=true;status.textContent="正在读取 ONE 模型列表…";
      try{
        const {models}=await api("/api/settings/capabilities",{method:"POST",body:{}});
        status.textContent=Object.entries(models).map(([name,value])=>name+" "+value).join(" · ")+"（仅检查列表）";
      }catch(e){status.textContent=e.message}
      finally{btn.disabled=false}
    };
    btn.click();
  }
  const blank=()=>({id:crypto.randomUUID?.()||"xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,c=>{const n=crypto.getRandomValues(new Uint8Array(1))[0]&15;return (c==="x"?n:n&3|8).toString(16)}),revision:0,trials:[]});
  const recoveryPrefix=owner?.id?"studio-recovery:"+owner.id+":":"";
  const recoveryKey=recoveryPrefix+blank().id;
  function backup(snap){
    if(!recoveryPrefix||!snap)return false;
    try{
      localStorage.setItem(recoveryKey,JSON.stringify({snap,at:new Date().toISOString()}));
      return true;
    }catch{return false}
  }
  function recoveries(){
    const panel=q("#local-recovery");
    if(!panel||!recoveryPrefix)return;
    panel.replaceChildren();
    try{
      for(const key of Object.keys(localStorage).filter(k=>k.startsWith(recoveryPrefix)&&k!==recoveryKey)){
        const raw=localStorage.getItem(key);
        let row;
        try{row=JSON.parse(raw)}catch{continue}
        if(!row?.snap)continue;
        const line=document.createElement("div");
        line.className="desk-row recovery-row";
        line.innerHTML=`<span>本机待恢复 · ${esc(row.snap.topic||row.snap.story?.slice(0,24)||"草稿")} · ${formatDate(row.at)}</span>
          <button class="btn btn-sm" type="button">恢复为副本</button><button class="btn btn-sm" type="button">移除备份</button>`;
        const [restore,discard]=line.querySelectorAll("button");
        restore.onclick=async()=>{
          if(!await flush()||!active())return toast("请先保存当前草稿","error");
          if(localStorage.getItem(key)!==raw)return recoveries();
          const copy={...row.snap,id:blank().id,revision:0};
          restore.disabled=true;
          try{
            const result=await api("/api/drafts/"+copy.id,{method:"PUT",body:copy});
            if(!active()||!result.revision)return;
            if(localStorage.getItem(key)===raw)localStorage.removeItem(key);
            state.desk.stop();state.desk=null;state.openDraft={...copy,revision:result.revision};
            await renderCreate();
          }catch(e){toast("恢复失败，本机副本已保留 · "+e.message,"error")}
          finally{restore.disabled=false}
        };
        discard.onclick=()=>{
          if(confirm("确认移除此本机备份？已保存的项目不受影响。")&&localStorage.getItem(key)===raw)localStorage.removeItem(key);
          recoveries();
        };
        panel.append(line);
      }
    }catch{panel.textContent="当前浏览器无法访问本机备份"}
  }
  function snapshot(){
    if(!active()||state.formatIndex==null)return;
    const values=readCreateForm();
    if(!values.topic&&!values.story&&!q("#archived-source").value&&!q("#coach-note").value&&!q("#coach-memory").value&&!q("#coach-round").value&&!state.scriptPreview&&!q("#lead").value&&!q("#series-title").value&&!q("#series-bible").value&&!q("#series-ending").value)return;
    const fields={duration:values.durationAuto?"auto":String(values.targetDurationSec)};
    if(state.formatIndex===0){
      fields.lookId=q("#look-status").dataset.id||"";
      fields.previous=q("#last-film").dataset.restore||q("#last-film").value;
      fields.materials=q("#project-library").dataset.materials||"";
    }
    for(const key of keys){
      const field=q("#"+key);
      if(field)fields[key]=field.type==="checkbox"?field.checked:field.value;
    }
    const preview=state.scriptPreview;
    let saved=null;
    if(preview){
      const {script,topic,story,durationMode,targetDurationSec,segmentsMode,maxSegments,visualStyle,leadId,price,budget,imageOnly,edited}=preview;
      saved={variants:preview.variants,handoff:preview.handoff,charges:preview.charges,crew:preview.crew,flow:preview.flow,rates:preview.rates,pins:preview.pins,mediaKey:preview.mediaKey,mapView:preview.mapView,mapLayout:preview.mapLayout,soundPlan:preview.soundPlan,script,topic,story,durationMode,targetDurationSec,segmentsMode,maxSegments,visualStyle,leadId,price,budget,imageOnly,edited};
    }
    return {format:state.formatIndex,topic:values.topic,story:values.story,cast:values.castIds||[],fields,preview:saved,trials:versions.map(({id,index,model,use})=>({id,index,model,use}))};
  }
  function flush(){
    clearTimeout(timer);
    const snap=snapshot();
    if(!snap)return chain;
    const content=JSON.stringify(snap);
    if(last===content)return chain;
    last=content;
    const backed=backup(snap);
    const target=draft??=blank();
    Object.assign(target,JSON.parse(content));state.workingDraft=target;
    note.textContent="正在保存…";
    chain=chain.then(async()=>{
      if(owner!==state.user)return false;
      try{
        const result=await api("/api/drafts/"+target.id,{method:"PUT",body:{...JSON.parse(content),id:target.id,revision:target.revision}});
        if(!result.revision)throw Error("草稿未保存");
        target.revision=result.revision;
        if(active()&&target===draft&&last===content){
          note.textContent="已自动保存 · "+new Date().toLocaleTimeString();
          q("#retry-save").hidden=true;
          if(backed)try{localStorage.removeItem(recoveryKey)}catch{}
        }
        return true;
      }catch(err){
        if(active()&&target===draft&&last===content){
          last="";note.textContent=(backed?"已暂存本机，服务端保存失败":"尚未保存，请勿关闭网页")+" · "+err.message;
          q("#retry-save").hidden=false;
        }
        return false;
      }
    });
    return chain;
  }
  function schedule(){
    if(!active()||state.formatIndex==null)return;
    clearTimeout(timer);timer=setTimeout(flush,650);
  }
  function estimate(index,ignoreReuse=false){
    const rows=state.scriptPreview?.script?.segments||[];
    const reuse={},trial=Number.isInteger(index);
    if(!trial&&!ignoreReuse)for(const t of versions)if(t.use&&rows[t.index])reuse[t.index]=t.id;
    const used=Object.keys(reuse).length;
    const values=readCreateForm();
    const current=state.settings||settings;
    const voice=state.formatIndex>=4?q("#speech-mode").value==="voice"&&state.formatIndex!==5:
      !state.scriptPreview?.imageOnly&&(state.scriptPreview?.soundPlan?.enabled||current.tts.enabled);
    const seconds=pictureSeconds(rows,values,current,voice,index,reuse);
    return {reuse,used,seconds,checking:versions.some(t=>t.use&&t.pending),count:trial?1:rows.length-used,cost:(Number(state.scriptPreview?.price)||0)*seconds};
  }
  function costs(){
    if(!active()||!state.scriptPreview)return;
    const v=readCreateForm(),e=estimate(),single=estimate(Number(pick.value));
    const enabled=v.videoGenEnabled,p=state.scriptPreview;
    const {blocking,advice,actions}=productionChecks(p,v,e,state.settings||settings,state.cast||[]);
    const conflicts=pinConflicts(p);
    if(conflicts.length)actions.push(["pin",conflicts[0],"检查锁定"]);
    if(conflicts.length)blocking.push("锁定镜号 "+conflicts.map(n=>n+1).join("、")+" 已变化，请到分镜工作台还原或解锁。");
    const review=sequenceWarnings(p.script.segments,state.cast||[]).flatMap((items,i)=>items.length?[i+1]:[]);
    if(review.length)advice.push("分镜工作台有 "+review.length+" 镜需核对设定，镜号 "+review.slice(0,10).join("、")+(review.length>10?"…":""));
    const rows=p.script.segments;
    const plan=q("#reuse-plan");
    plan.hidden=!versions.length||!enabled;
    if(!plan.hidden){
      plan.querySelector("summary").textContent="成片镜头清单 · 复用 "+e.used+" 镜 · 新生成 "+e.count+" 镜";
      q("#reuse-rows").innerHTML=rows.map((s,i)=>`<button type="button" class="btn btn-sm" data-plan-shot="${i}" data-reused="${!!e.reuse[i]}">镜 ${i+1} · ${e.reuse[i]?"复用":"新生成"}</button>`).join("");
      q("#check-trials").disabled=!e.used||e.checking;
    }
    const voice=p.imageOnly||state.formatIndex===5?"无声":state.formatIndex>=4?q("#speech-mode").value==="voice"?"独立配音":"同期声":
      p.soundPlan?.enabled||settings.tts.enabled?"独立配音":enabled?"视频原声":"素材合成";
    const amount=enabled?(Number(p.price)>0?"¥"+e.cost.toFixed(2):"未填单价"):"无需生成画面";
    const cards=[["画面",enabled?v.videoModel||settings.videoGen.model||"AI 视频":"素材库"],["分镜",rows.length+" 镜 · "+v.aspectRatio],
      ["参考图",rows.filter(s=>s.boardId||s.boardCastId).length+" 镜已绑定"],["声音",voice],
      ["预计画面费用",amount+(Number(p.budget)>0?" / ¥"+Number(p.budget).toFixed(2):"")]];
    const detailsOpen=q("#check-more")?.open??false;
    const first=q("#review-fix");
    first.hidden=!blocking.length;
    first.textContent=blocking.length?"下一步 · "+actions[0][2]:"";
    q("#create-btn").hidden=!!blocking.length;
    q("#review-cost").hidden=!enabled;
    q("#review-cost").textContent=Number(p.price)>0?"画面估价 "+amount:"估算画面费用";
    q("#preparation").innerHTML=`<div class="desk-row"><strong>制作前检查</strong><span class="check-badge ${blocking.length?"attention":""}">${blocking.length?blocking.length+" 项待处理":"本地检查通过"}</span>
      <small>${rows.length} 镜 · ${esc(v.aspectRatio)} · ${esc(voice)} · ${esc(amount)}</small></div>
      ${blocking.map((text,n)=>`<div class="review-issue"><span role="alert">${esc(text)}</span><button type="button" class="btn btn-sm" data-index="${actions[n][1]}" data-resolve="${actions[n][0]}">${actions[n][2]} →</button></div>`).join("")}
      <details id="check-more" ${detailsOpen?"open":""}><summary>查看制作设置${advice.length?" · "+advice.length+" 条建议":""}</summary>
      <div class="check-grid">${cards.map(([label,text])=>`<div><small>${label}</small><b>${esc(text)}</b></div>`).join("")}</div>
      ${advice.map(text=>`<p class="hint">${esc(text)}</p>`).join("")}<small>估价只含新生成画面。配音等可能额外计费，实际费用以 ONE 为准。</small></details>`;
    const cost=q("#shot-cost");
    if(cost)cost.textContent=enabled?"预计新增 "+e.seconds+" 秒画面 · "+amount+"（不含配音等费用）":"当前使用素材合成";
    q("#trial-create").disabled=!enabled||!state.permissions.includes("jobs")||!pick.value||
      Boolean(versions.some(t=>t.index===Number(pick.value)&&t.pending));
    q("#trial-create").textContent="试拍约 "+single.seconds+" 秒"+(single.cost?" · ¥"+single.cost.toFixed(2):"");
    q("#desk-estimate").textContent=enabled?
      "成片预计新生成 "+e.count+" 镜 · 约 "+e.seconds+" 秒 · 复用 "+e.used+" 镜"+(e.cost?" · 预计 ¥"+e.cost.toFixed(2):"")+"。仅估算画面，配音与实际费用以 ONE 账单为准。":
      "当前使用素材合成。连接 ONE 并开启 AI 画面可单独试拍。";
  }
  function showTrials(){
    clearTimeout(poll);
    const selected=Number(pick.value);
    const pending=versions.filter(t=>t.pending).length;
    q("#take-count").textContent=versions.length?versions.length+" 条记录"+(pending?" · "+pending+" 条处理中":""):"可选 · 先看一镜效果";
    const markup=versions.filter(t=>t.index===selected).map((t,i)=>
      `<article><strong>镜 ${selected+1} · 版本 ${i+1} ${esc(t.model||"")}</strong> <a href="#/jobs/${attr(t.id)}">任务详情</a>
      ${t.url?`<video controls playsinline preload="metadata" src="${attr(t.url)}"></video><label><input type="checkbox" data-use-trial="${attr(t.id)}" ${t.use?"checked":""}> 成片复用此画面</label>`:`<p>${esc(t.message||"查询试片中…")}</p>`}</article>`).join("");
    costs();
    if(list.takes!==markup){
      list.takes=markup;list.innerHTML=markup;compareTakes(list);
    }
    pick.dispatchEvent(new Event("takesupdated"));
    if(versions.some(t=>t.pending))poll=setTimeout(queryTrials,4500);
  }
  async function queryTrials(){
    const batch=versions;
    for(const t of batch.filter(t=>t.pending)){
      try{
        const job=await api("/api/videos/"+encodeURIComponent(t.id));
        if(!active()||batch!==versions)return;
        if(job.state==="succeeded"){t.url=job.videoUrl;t.pending=false}
        else if(job.state==="failed"){t.message=job.error||"试拍失败";t.pending=false;t.use=false}
        else t.message=job.progress?.message||"制作中…";
      }catch(e){t.message=e.message;if(e.status===404||e.status===403){t.pending=false;t.use=false}}
    }
    if(active()&&batch===versions)showTrials();
  }
  function refresh(){
    if(!active()||!state.scriptPreview)return;
    renderBench(q);
    const current=pick.value;
    pick.replaceChildren(...state.scriptPreview.script.segments.map((s,i)=>new Option("镜 "+(i+1)+" · "+(s.shot||s.narration||"").slice(0,15),String(i))));
    if(current&&Number(current)<pick.options.length)pick.value=current;
    showTrials();schedule();
  }
  const onHide=()=>{if(document.hidden)void flush()};
  const onExit=()=>{
    const snap=snapshot();
    if(snap&&JSON.stringify(snap)!==last)backup(snap);
  };
  window.addEventListener("pagehide",onExit);
  recoveries();
  const requests=new Map();
  state.desk={flush,refresh,estimate,costs,
    invalidateTrials(indices){for(const t of versions)if(indices.includes(t.index))t.use=false},
    reviewTrials(selected,failures){
      const bad=new Map(failures.map(f=>[f.index,f.reason]));
      const lines=Object.keys(selected).map(k=>`<li>镜 ${Number(k)+1} · ${esc(bad.get(Number(k))||"可复用")}</li>`).join("");
      assetDialog("试片核对结果",`<ul>${lines}</ul><p>${bad.size?"取消复用会增加新生成镜头，历史试片仍保留。请返回确认新估价。":"当前选择均通过检查，提交时会再次核对。"}</p>`,bad.size?"取消不匹配的复用":"返回分镜",async()=>{
        if(!bad.size)return;
        if(!active()||JSON.stringify(selected)!==JSON.stringify(estimate().reuse))throw Error("选择已变化，请重新核对");
        for(const t of versions)if(bad.has(t.index)&&selected[t.index]===t.id)t.use=false;
        showTrials();schedule();
      });
    },
    async submission(body){
      const content=JSON.stringify(body);
      let key="";
      if(owner?.id&&crypto.subtle){
        const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(content));
        key="studio-submit:"+owner.id+":"+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
      }
      let id=requests.get(content);
      if(key)try{id=id||sessionStorage.getItem(key)}catch{}
      id=id||blank().id;
      requests.set(content,id);
      if(key)try{sessionStorage.setItem(key,id)}catch{}
      return {id,done(){
        requests.delete(content);
        if(key)try{if(sessionStorage.getItem(key)===id)sessionStorage.removeItem(key)}catch{}
      }};
    },
    registerTrial(job,index,model){
      if(!active())return;
      if(!versions.some(t=>t.id===job.id))versions.push({id:job.id,index,model,use:false,pending:true});
      q("#trial-tools").open=true;pick.value=String(index);showTrials();void flush();
    },
    newDraft(resetSeries=true){
      if(resetSeries){
      for(const field of root.querySelectorAll("#media-controls select"))field.selectedIndex=0;
      q("#media-scene").value="";q("#archived-source").value="";q("#restore-source").hidden=true;
      q("#plan-coach").resetCoach();
      setLook();
      for(const id of ["series-title","series-bible","series-ending","drama-plan","previous-summary","episode-reserve","project-budget","vision-model"])q("#"+id).value="";
      for(const id of ["attach-world43","join-tail","auto-analyze","series-check"])q("#"+id).checked=false;
      q("#episode-no").value="1";q("#batch-count").value="3";
      q("#last-film").value="";delete q("#last-film").dataset.restore;
      q("#project-library").restoreSelection();delete q("#project-library").dataset.materials;
      }
      draft=null;state.workingDraft=null;versions=[];last="";clearTimeout(poll);note.textContent="新草稿";
    },
    stop(){disposed=true;clearTimeout(timer);clearTimeout(poll);window.removeEventListener("pagehide",onExit);document.removeEventListener("visibilitychange",onHide)}
  };
  document.addEventListener("visibilitychange",onHide);
  root.addEventListener("input",()=>{schedule();costs()});
  root.addEventListener("change",()=>{schedule();queueMicrotask(costs)});
  root.addEventListener("click",e=>{
    if(e.target.closest("[data-go='1']"))void flush().then(()=>showDraftList(q("#recent-drafts")));
    if(e.target.closest("[data-value],[data-cast-id],#cast-select-none,#cast-select-all"))schedule();
  });
  q("#project-room").onclick=()=>projectRoom(state.desk);
  q("#director-chat").onclick=()=>directScene();
  root.onkeydown=e=>{
    if(e.isComposing||!(e.ctrlKey||e.metaKey)||e.altKey)return;
    if(e.key.toLowerCase()==="s"&&!q("#draft-actions").hidden){
      e.preventDefault();void flush().then(ok=>toast(ok&&draft?"已保存":"请先填写内容或检查保存状态"));
    }
    if(e.key==="Enter"&&!q("#review-step").hidden){e.preventDefault();rehearseBoard()}
  };
  q("#project-room").title="Ctrl / ⌘ + S 保存，Ctrl / ⌘ + Enter 免费预演";
  q("#crew-room").onclick=crewRoom;
  q("#arena").onclick=()=>arena(q,estimate,versions,flush);
  q("#create-video-model").addEventListener("change",()=>{
    const p=state.scriptPreview,model=q("#create-video-model").value;
    if(!p)return;
    for(const t of versions)if(t.model&&t.model!==model)t.use=false;
    if(p.rates)q("#shot-price").value=p.price=p.rates[model]||"";
    showTrials();schedule();
  });
  q("#production-map").onclick=()=>openProductionMap();
  q("#seam-director").onclick=seamDirector;
  q("#continuity41").onclick=continuityPanel;
  q("#sound41").onclick=e=>recommendSound(e.currentTarget);
  bindCoach(q,active,flush,blank,snapshot);
  bindProducer(q,active,flush,blank);
  bindPlanTools(q,active,flush,()=>state.desk.newDraft(false),snapshot,blank);
  q("#retry-save").onclick=()=>void flush();
  q("#save-copy").onclick=()=>{draft=blank();last="";void flush()};
  pick.onchange=showTrials;
  q("#reuse-rows").onclick=e=>{
    const b=e.target.closest("[data-plan-shot]");if(!b)return;
    pick.value=b.dataset.planShot;showTrials();pick.focus();
  };
  q("#check-trials").onclick=async e=>{
    const button=e.currentTarget;button.disabled=true;
    try{await createVideo(undefined,true)}finally{if(active()&&state.scriptPreview)costs()}
  };
  list.onchange=e=>{
    const box=e.target.closest("[data-use-trial]");if(!box)return;
    const trial=versions.find(t=>t.id===box.dataset.useTrial);
    if(box.checked&&trial?.model&&trial.model!==q("#create-video-model").value){
      box.checked=false;return toast("请先切换到试拍模型 "+trial.model,"error");
    }
    for(const t of versions)if(t.index===Number(pick.value))t.use=t.id===box.dataset.useTrial&&box.checked;
    showTrials();schedule();
  };
  q("#trial-create").onclick=async e=>{
    e.currentTarget.disabled=true;
    try{await createVideo(Number(pick.value))}finally{costs()}
  };
  q("#play-board").onclick=()=>rehearseBoard();
  q("#shot-room").onclick=()=>shotRoom();
  q("#review-cost").onclick=()=>q("#desk-cost").click();
  q("#review-fix").onclick=()=>q("#preparation [data-resolve]")?.click();
  q("#preparation").onclick=e=>{
    const button=e.target.closest("[data-resolve]");if(!button)return;
    const action=button.dataset.resolve,i=Number(button.dataset.index);
    const locate=el=>{
      if(!el)return;
      for(let p=el.parentElement;p;p=p.parentElement)if(p.tagName==="DETAILS")p.open=true;
      el.scrollIntoView({block:"center"});el.focus({preventScroll:true});
    };
    if(action==="price")return q("#desk-cost").click();
    if(action==="sound"){soundReport(state.scriptPreview);return locate(q("#sound-report button"))}
    if(action==="key")return q("#quick-key")?locate(q("#quick-key")):toast("请在设置中连接个人 ONE 密钥");
    if(action==="wait"){q("#trial-tools").open=true;return locate(pick)}
    if(action==="back")return q(".guide-submit [data-go]").click();
    if(action==="pin"||state.scriptPreview.pins?.[i])return shotRoom(i);
    const segment=q('.script-segment[data-seg="'+i+'"]');
    if(action==="image")return segment?.querySelector('[data-design="choose"]')?.click();
    const key=state.scriptPreview.script.segments[i].motionOnly?"shot":"narration";
    if(!q("#simple-review").hidden)return locate(q('[data-simple="'+key+'"][data-index="'+i+'"]'));
    const empty=[...segment.querySelectorAll("[data-line]")].find(el=>!el.value.trim());
    locate(empty||segment.querySelector('[data-preview="'+key+'"]'));
  };
  q("#desk-cost").onclick=()=>{
    const d=state.scriptPreview;
    assetDialog("画面费用估算",`<label>每秒单价（元）<input class="input" name="rate" required type="number" min="0.001" step=".001" value="${attr(d.price||"")}"></label>
      <label>本次画面预算（元，可选）<input class="input" type="number" name="cap" min="0.01" step=".01" value="${attr(d.budget||"")}"></label>
      <p>请按 ONE 渠道填写。仅作提交前估算，不是扣费上限。</p>`,"应用估价",form=>{
      d.price=form.get("rate");d.budget=form.get("cap");if(d.rates)d.rates[q("#create-video-model").value]=d.price;q("#shot-price").value=d.price;q("#shot-budget").value=d.budget;
      refreshPreviewDurations();costs();schedule();
    });
  };
  q("#idea-next").onclick=async()=>{
    const text=q("#idea-start").value.trim();
    if(!text)return q("#idea-start").focus();
    const i=ideaFormat(text);
    if(!await flush())return toast("请先另存当前草稿","error");
    if(state.formatIndex===i&&(state.createTopic||state.createStory)&&!confirm("用新想法开始独立草稿？"))return;
    if(state.formatIndex===i){state.desk.newDraft();state.formatIndex=null;state.scriptPreview=null;state.scriptChat=null;q("#story").value="";state.createStory=""}
    await q('[data-format="'+i+'"]').onclick();
    if(state.formatIndex!==i)return;
    const field=q(i>=5?"#story":"#topic");
    field.value=text;field.dispatchEvent(new Event("input",{bubbles:true}));
    const seconds=text.match(/(120|90|60|45|30|15|5)\s*秒/);
    if(seconds)q('#duration [data-value="'+seconds[1]+'"]')?.click();
  };
  q("#picture-start").onclick=()=>{
    if(!state.permissions.includes("materials"))return toast("需要素材库权限","error");
    assetDialog("图片转视频",`<label>选择图片<input name="image" type="file" accept="image/png,image/jpeg,image/webp" required></label>
      <label>让画面如何运动？<textarea name="move" class="textarea" maxlength="300" required>镜头缓慢推进，保持主体外观稳定，背景轻微变化</textarea></label>
      <label>画幅<select class="select" name="ratio"><option>9:16</option><option>16:9</option></select></label>
      <p>图片将保存到个人素材库。先免费预演，确认后调用 ONE 生成约 5 秒无声视频。</p>`,"生成预览",async f=>{
      const file=f.get("image"),move=f.get("move").trim();
      if(!file.size||!/^image\/(jpeg|png|webp)$/.test(file.type)||file.size>10*1024*1024||!move)throw Error("请选择 10 MB 内的图片并填写动作");
      if(q("#videogen").disabled)throw Error("请先在创作页连接 ONE 视频模型");
      if(!await flush())throw Error("请先保存当前草稿");
      const {material}=await uploadMaterial(file,{title:file.name.slice(0,40)});
      if(!active())return;
      state.desk.newDraft();state.formatIndex=null;state.scriptPreview=null;state.scriptChat=null;
      q('[data-format="3"]').click();q("#videogen").checked=true;
      q("#create-aspect-ratio").value=f.get("ratio");
      for(const [id,value] of [["topic",file.name.slice(0,80)],["story",move]]){
        q("#"+id).value=value;q("#"+id).dispatchEvent(new Event("input",{bubbles:true}));
      }
      q('#duration [data-value="5"]').click();
      showDraft(readCreateForm(),[{id:1,shot:move,narration:move,keywords:[],motionOnly:true,boardId:material.id,durationHintSec:5}]);
      state.scriptPreview.imageOnly=true;refresh();
    });
  };
  if(draft&&draft.format===state.formatIndex){
    for(const id of keys){
      const field=q("#"+id),value=draft.fields[id];
      if(!field||value==null||field.disabled)continue;
      if(field.type==="checkbox")field.checked=!!value;
      else if(field.tagName!=="SELECT"||Array.from(field.options).some(o=>o.value===value))field.value=value;
    }
    if(draft.format===0){
      setLook(draft.fields.lookId);
      const last=q("#last-film");
      if(draft.fields.previous){
        last.value=draft.fields.previous;
        if(!last.value)last.dataset.restore=draft.fields.previous;
      }
      if(draft.fields.materials){
        try{
          const ids=JSON.parse(draft.fields.materials);
          if(Array.isArray(ids)){
            q("#project-library").restoreSelection(ids);
            q("#project-library").dataset.materials=draft.fields.materials;
          }
        }catch{toast("请重新选择项目素材","error")}
      }
    }
    const duration=Array.from(q("#duration").querySelectorAll("button")).find(b=>b.dataset.value===draft.fields.duration);
    duration?.click();
    versions=versions.map(({id,index,model,use})=>({id,index,model,use,pending:true}));
    if(state.scriptPreview&&[4,5].includes(state.formatIndex))state.scriptPreview.reference=undefined;
    q("#plan-coach").restoreCoach();
    root.dispatchEvent(new Event("restore-draft"));
    if(draft.format===0&&draft.fields["drama-plan"]&&!state.scriptPreview){
      q(".guide-series").open=true;q(".drama-tools").open=true;
      q("#drama-plan").scrollIntoView({block:"center"});
    }
    if(versions.length)void queryTrials();
    note.textContent=q("#archived-source").value?"已恢复草稿 · 可读取归档视频":"已恢复草稿";
  }
  void showDraftList(q("#recent-drafts"));
}

// 本地分析背景音乐的短时能量上升沿，保留明显的瞬态峰值。
function musicPeaks(samples,rate){
  const step=Math.max(1,Math.round(rate*.02)),peaks=[];
  let avg=0,last=0,peak=0;
  for(let i=0;i<samples.length;i+=step){
    let sum=0;
    for(let j=i;j<Math.min(samples.length,i+step);j++)sum+=samples[j]**2;
    const energy=Math.sqrt(sum/step),rise=energy-last;
    if(energy>avg*1.35&&rise>.008){
      const time=i/rate,prev=peaks.at(-1);
      if(!prev||time-prev.time>.19)peaks.push({time,rise});
      else if(rise>prev.rise)Object.assign(prev,{time,rise});
      peak=Math.max(peak,rise);
    }
    avg=.85*avg+.15*energy;last=energy;
  }
  return peaks.filter(p=>p.rise>=peak*.12).map(p=>p.time);
}

function snapMusic(clips,peaks,period){
  let cursor=0,changed=0;
  const edits=clips.map((clip,i)=>{
    const c={...clip},target=cursor+c.end-c.start;
    if(i<clips.length-1&&period>0){
      const loop=Math.floor(target/period);
      const beat=peaks.filter(t=>t<=target-loop*period).at(-1)??(peaks.at(-1)??0)-period;
      const trim=target-(loop*period+beat);
      if(peaks.length&&trim>=.015&&trim<=.35&&c.end-c.start-trim>=.5){
        c.end=Number((c.end-trim).toFixed(3));changed++;
      }
    }
    cursor+=c.end-c.start;
    return c;
  });
  return {edits,changed,seconds:cursor};
}

function bindPlanTools(q,active,flush,newDraft,snapshot,blank){
  const names=["痛点解决","使用场景","反差开场"];
  function apply(p,segments){
    p.script.segments=segments;p.edited=true;
    renderPreview(p);refreshPreviewDurations();guideReview();
    void flush();
  }
  q("#fill-boards").onclick=()=>{
    const p=state.scriptPreview,rows=p.script.segments;
    const pending=rows.map((s,i)=>({s,i})).filter(({s,i})=>!p.pins?.[i]&&!s.boardId&&!s.boardCastId).slice(0,12);
    if(!pending.length)return toast("没有需要补图的未锁定镜头");
    const dialog=assetDialog("批量补齐分镜图",`<p>每个勾选镜头会向个人 ONE 图片模型提交一次场景、运镜与角色设定，可能计费。每批最多 12 镜。已绑定的图片保留。</p>
      <div class="director-options">${pending.map(({s,i})=>`<label><input type="checkbox" name="index" value="${i}" checked> 镜 ${i+1} · ${esc(s.scene||s.shot||s.narration)}</label>`).join("")}</div>
      <p role="status">关闭窗口将停止后续请求，已提交的图片仍可能计费。</p>`,"确认生成所选图片",async f=>{
      const chosen=f.getAll("index").map(Number);
      if(!chosen.length)throw Error("请至少选一镜");
      if(!await flush())throw Error("请先保存草稿");
      for(const i of chosen){
        if(!dialog.open||!active()||p!==state.scriptPreview)return;
        const shot=rows[i];
        if(shot.boardId||shot.boardCastId)continue;
        dialog.querySelector("[role=status]").textContent="生成镜 "+(i+1)+" 的分镜图…";
        const cast=state.cast.filter(a=>shot.cast?.includes(a.name)).map(a=>a.name+" "+a.description);
        const prompt=["电影单幅分镜，保持人物、场景和道具一致，无文字和拼贴",p.visualStyle,shot.scene,shot.shot,shot.narration,...cast].filter(Boolean).join("。").slice(0,5000);
        const image=await api("/api/storyboards",{method:"POST",body:{prompt,title:p.topic.slice(0,80)+" · 镜 "+(i+1)}});
        if(!active()||p!==state.scriptPreview||!dialog.open||rows[i]!==shot)return;
        shot.boardId=image.id;p.edited=true;
        renderPreview(p);guideReview();
        dialog.querySelector('[value="'+i+'"]').disabled=true;
        if(!await flush())throw Error("图片已生成，请先保存草稿再继续");
      }
    });
  };
  q("#lock-actor").onclick=()=>{
    const p=state.scriptPreview;
    const actors=state.cast.filter(a=>a.imageUrl&&a.kind==="character");
    if(!actors.length)return toast("请先在角色库添加带照片的人物","error");
    const rows=p.script.segments;
    const d=assetDialog("跨镜统一人物",`<label>统一参考图<select name="actor" class="select">${actors.map(a=>`<option value="${attr(a.id)}">${esc(a.name)}</option>`).join("")}</select></label>
      <p class="hint">仅勾选人物出场镜头。会替换所选镜头的首帧，已有首帧默认保留。相同参考图有助于稳定外观，效果取决于视频模型。</p>
      <div class="director-options">${rows.map((s,i)=>`<label><input name="index" type="checkbox" value="${i}" ${p.pins?.[i]?"disabled":s.boardId||s.boardCastId?"":"checked"}> 镜 ${i+1} · ${esc((s.shot||s.narration||"").slice(0,45))}</label>`).join("")}</div>`,"应用人物参考",async form=>{
        const ids=form.getAll("index").map(Number),id=form.get("actor");
        if(!ids.length)throw Error("请选择人物出场的镜头");
        if(!await flush()||!active()||p!==state.scriptPreview)throw Error("请确认草稿已保存");
        newDraft();
        state.castIds=[...new Set([...(state.castIds||[]),id])];updateCastPickerSelection();
        apply(p,rows.map((s,i)=>ids.includes(i)?{...s,boardId:undefined,boardCastId:id}:s));
      });
    d.querySelector("select").focus();
  };
  for(const action of ["director","campaign"]){
    const button=q("#"+action);
    button.onclick=async()=>{
      const p=state.scriptPreview,rows=p.script.segments,ads=action==="campaign";
      if(rows.length>12)return toast("每次支持 1 至 12 镜，请分段制作","error");
      if(ads&&rows.some(s=>s.lines?.length))return toast("广告变体仅支持旁白分镜，避免覆盖多人对白","error");
      const before=JSON.stringify(rows);
      if(!confirm("将主题和当前分镜文字发给个人 ONE 脚本模型，可能计费。仅生成策划方案，继续吗？"))return;
      button.disabled=true;
      const old=button.textContent;button.textContent="正在策划…";
      try{
        const {plans}=await api("/api/continuity",{method:"POST",body:{action,topic:p.topic,
          shots:rows.map(s=>({shot:s.shot||"",scene:s.scene||"",narration:s.lines?.length?s.lines.map(l=>l.text).join(" "):s.narration||""}))}});
        const valid=()=>active()&&p===state.scriptPreview&&before===JSON.stringify(p.script.segments);
        if(!valid())return toast("分镜已改变，未覆盖当前编辑","error");
        const savedPlans=new Set();
        const dialog=assetDialog(ads?"广告三版对比":"导演运镜建议",`<p class="hint">保留原草稿与首帧。新方案将另存，需重新确认试片。</p>
          ${ads?'<label><input type="checkbox" name="all" checked> 其他两版也保存到项目中心，仅保存分镜</label>':""}
          <div class="director-options">${plans.map((plan,j)=>`<article><label><input name="plan" type="radio" value="${j}" ${j?"":"checked"}> ${ads?names[j]:"应用运镜，保留台词"}</label>
          ${plan.map((s,i)=>`<p><b>镜 ${i+1}</b> ${esc(s.shot)}<br>${esc(s.narration||rows[i].narration||"")}</p>`).join("")}</article>`).join("")}</div>`,"另存选中方案",async form=>{
            if(!await flush()||!valid())throw Error("请先保存当前分镜");
            const index=Number(form.get("plan"));
            if(ads&&form.has("all")){
              for(const [j,plan] of plans.entries()){
                if(j===index||savedPlans.has(j))continue;
                if(!valid())throw Error("草稿已切换，停止保存");
                const copy=structuredClone(snapshot());
                copy.preview.script.title=(names[j]+" · "+p.script.title).slice(0,80);
                copy.preview.script.segments=rows.map((s,i)=>p.pins?.[i]?s:{...s,...plan[i]});
                const target=blank();
                const result=await api("/api/drafts/"+target.id,{method:"PUT",body:{...copy,...target}});
                if(!result.revision)throw Error("另存失败，请重试");
                savedPlans.add(j);
              }
            }
            if(!valid())throw Error("当前分镜已变化");
            newDraft();
            if(ads)p.script.title=(names[index]+" · "+p.script.title).slice(0,80);
            apply(p,rows.map((s,i)=>p.pins?.[i]?s:{...s,...plans[index][i]}));
          });
        dialog.classList.add("director-modal");
      }catch(e){toast(e.message,"error")}
      finally{button.textContent=old;button.disabled=false}
    };
  }
}

function directorOutline(kind,seconds){
  const beats=[
    ["引发冲突","推动人物做选择","留下悬念"],
    ["点出用户需求","实拍演示已核实的卖点","展示商品与行动引导"],
    ["提出问题","分步骤讲解并举例","总结可执行的方法"],
    ["交代核心主题","展示关键过程","回扣主题"]
  ][kind]||["交代主题","展开内容","总结"];
  const count=seconds/5;
  return beats.map((label,i)=>{
    const first=Math.floor(i*count/3)+1,last=Math.floor((i+1)*count/3);
    return "镜 "+first+(first===last?"":"–"+last)+" · "+label;
  });
}

function mergeActorCards(bible,memory){
  const key=line=>line.split("｜")[0];
  const cards=memory.split("\n").filter(line=>line.startsWith("【角色】")&&line.includes("｜"));
  if(!cards.length)throw Error("请先在 AI 导演的项目记忆中添加角色卡");
  const updates=new Map(cards.map(line=>[key(line),line]));
  const next=bible.split("\n").map(line=>{
    if(!updates.has(key(line)))return line;
    const value=updates.get(key(line));updates.delete(key(line));return value;
  });
  const result=[...next,...updates.values()].join("\n").trim();
  if(result.length>4000)throw Error("合并后超过 4000 字，请精简跨集设定");
  return result;
}

function editActorMemory(memory,cast){
  const fields=["姓名","外貌与服装","声音和语气","人物关系","本集变化"];
  const lines=memory.value.split("\n");
  const cards=lines.map((line,index)=>({line,index})).filter(c=>c.line.startsWith("【角色】"));
  const d=assetDialog("角色记忆卡",`
    <label>已有设定<select class="select" data-old><option value="">新增角色</option>${cards.map(c=>`<option value="${c.index}">${esc(c.line.split("｜")[0].slice(4))}</option>`).join("")}</select></label>
    <label>从角色库填入姓名与外貌<select class="select" data-actor><option value="">手动填写</option>${cast.map((a,i)=>`<option value="${i}">${esc(a.name)}</option>`).join("")}</select></label>
    ${fields.map((name,i)=>`<label>${name}<input class="input" name="f${i}" maxlength="${i?180:50}" ${i?"":"required"}></label>`).join("")}
    <p class="hint">写入项目记忆，下集可从草稿复制。声音描述用于策划，不会绑定音色或克隆声音。</p>`,"写入项目记忆",f=>{
      if(!memory.isConnected||lines.join("\n")!==memory.value)throw Error("草稿已变化，请重新打开");
      const parts=fields.map((label,i)=>String(f.get("f"+i)).trim().replaceAll("｜","|"));
      if(!parts[0])throw Error("请填写姓名");
      const line="【角色】"+parts.map((v,i)=>i?fields[i]+"："+v:v).join("｜");
      const index=d.querySelector("[data-old]").value;
      if(cards.some(c=>String(c.index)!==index&&c.line.split("｜")[0]==="【角色】"+parts[0]))throw Error("已有同名设定，请选择已有角色编辑");
      const next=lines.slice();
      if(index==="")next.push(line);else next[Number(index)]=line;
      const result=next.join("\n").trim();
      if(result.length>1500)throw Error("项目记忆超出 1500 字，请精简");
      memory.value=result;memory.dispatchEvent(new Event("input",{bubbles:true}));
    });
  const inputs=[...d.querySelectorAll("input")];
  d.querySelector("[data-old]").onchange=e=>{
    const parts=(lines[e.target.value]||"").slice(4).split("｜");
    inputs.forEach((el,i)=>el.value=(parts[i]||"").slice(i?fields[i].length+1:0));
    d.querySelector("[data-actor]").value="";
  };
  d.querySelector("[data-actor]").onchange=e=>{
    const actor=cast[e.target.value];if(!actor)return;
    inputs[0].value=actor.name.slice(0,50);inputs[1].value=(actor.description||"").slice(0,180);
  };
}

function directorPanel(){
  return `<details id="plan-coach">
    <summary>AI 导演 · 多轮策划</summary>
    <div class="coach-body">
      <p class="hint">先填上方主题。导演会参考正文和你确认的设定，逐轮修改单条视频的分镜。原稿保留。</p>
      <label>项目记忆<textarea id="coach-memory" class="textarea" rows="3" maxlength="1500" placeholder="例如，小满始终穿白衬衫。钟表店在上海，结尾保留信件的悬念。"></textarea></label>
      <div class="desk-row"><button class="btn btn-sm" type="button" id="actor-memory">角色记忆卡</button><button class="btn btn-sm" type="button" id="coach-import">从其他草稿复制记忆</button>
      <select class="select" id="coach-library" hidden aria-label="选择记忆来源"></select></div>
      <label>策划时长<select id="coach-sec" class="select"><option value="15">15 秒 · 3 镜</option><option value="30">30 秒 · 6 镜</option><option value="60">60 秒 · 12 镜</option></select></label>
      <input type="hidden" id="coach-round"><input type="hidden" id="coach-before"><input type="hidden" id="coach-context"><input type="hidden" id="coach-old-context">
      <div id="coach-result"></div>
      <button class="btn btn-sm" type="button" id="auto-plan">按类型规划制作步骤</button><div id="outline"></div>
      <label>给导演的要求<textarea id="coach-note" class="textarea" rows="2" maxlength="600" placeholder="开头先展示冲突，只修改第 1 镜，其他镜头保持不变。"></textarea></label>
      <small>每轮向个人 ONE 脚本模型发送主题、正文、项目记忆、近期要求与上一版方案，可能计费。不会提交视频任务。</small>
      <div class="desk-row"><button class="btn btn-primary" type="button" id="coach-run">生成方案</button>
      <button class="btn" type="button" id="coach-adopt" hidden>采纳并另存分镜</button></div>
      <div id="coach-status" role="status"></div>
    </div>
  </details>`;
}

function bindCoach(q,active,flush,blank,snapshot){
  const panel=q("#plan-coach"),run=q("#coach-run"),adopt=q("#coach-adopt"),status=q("#coach-status");
  const memory=q("#coach-memory"),note=q("#coach-note"),seconds=q("#coach-sec"),list=q("#coach-library");
  const oldContext=q("#coach-old-context"),current=q("#coach-round"),before=q("#coach-before"),context=q("#coach-context");
  let epoch=0,busy=false;
  const read=el=>{try{return JSON.parse(el.value)}catch{return null}};
  const brief=()=>{
    const v=readCreateForm();
    return {topic:v.topic,story:v.story,memory:memory.value.trim(),seconds:Number(seconds.value),ratio:v.aspectRatio,kind:formats()[state.formatIndex]?.name};
  };
  const valid=()=>active()&&state.formatIndex<4&&state.formatIndex!=null;
  const changed=()=>context.value!==JSON.stringify(brief());
  function paint(){
    const last=read(current),old=read(before);
    const rows=last?.rows;
    const ready=Array.isArray(rows)&&rows.length>0&&rows.every(r=>r&&typeof r.shot==="string")&&Array.isArray(last.notes);
    adopt.hidden=!ready;
    run.textContent=ready?"修改方案":"生成方案";
    q("#coach-result").innerHTML=ready?`
      <div class="coach-log">${last.notes.map(s=>`<p>${esc(s)}</p>`).join("")}</div>
      <strong>第 ${Number(last.round)} 版 · ${rows.length} 镜 · ${rows.length*5} 秒 · ${esc(last.ratio)}</strong>
      <ol>${rows.map((r,i)=>{
        const prev=old?.rows?.[i],diff=prev&&JSON.stringify(prev)!==JSON.stringify(r);
        return `<li><b>镜 ${i+1} · 5 秒 ${diff?" · 有修改":old&&!prev?" · 新增":""}</b><p>${esc(r.narration)}</p>
          <small>${esc(r.scene)} · ${esc(r.shot)}</small>
          ${diff?`<details><summary>查看上一版</summary>${esc(prev.narration)} · ${esc(prev.scene)} · ${esc(prev.shot)}</details>`:""}</li>`;
      }).join("")}</ol>
      ${old?.rows?.length>rows.length?`<small>比上一版减少 ${old.rows.length-rows.length} 镜。</small>`:""}
      <button class="btn btn-sm" id="coach-back" type="button" ${old?"":"hidden"}>切换到上一版</button>`:"";
    const back=q("#coach-back");
    if(back)back.onclick=()=>{
      if(busy)return;
      [context.value,oldContext.value]=[oldContext.value,context.value];
      [current.value,before.value]=[before.value,current.value];
      paint();void flush();
    };
    sync();
  }
  function sync(){
    if(!current.value||busy)return;
    const stale=changed()||!!note.value.trim();
    adopt.disabled=stale;
    status.textContent=stale?"有未应用的修改，请更新方案或还原输入。":"采纳会新建分镜草稿。确认制作前可继续编辑。";
  }
  for(const id of ["topic","story","coach-memory","coach-note","coach-sec","create-aspect-ratio"]){
    q("#"+id).addEventListener("input",sync);
    q("#"+id).addEventListener("change",sync);
  }
  panel.addEventListener("toggle",()=>{
    if(panel.open&&!current.value&&!seconds.dataset.init){
      const n=readCreateForm().targetDurationSec;
      seconds.value=String(n<=15?15:n<=30?30:n<=60?60:15);
      seconds.dataset.init="1";
    }
  });
  q("#sync-actors").onclick=()=>{
    if(!valid()||busy||state.formatIndex!==0)return;
    const bible=q("#series-bible");
    try{
      const updated=mergeActorCards(bible.value,memory.value);
      if(updated===bible.value)return toast("角色设定已同步");
      if(!confirm("以下内容将写入跨集设定，同名角色卡会更新。请核对本集变化是否适用于后续集数。\n"+updated))return;
      bible.value=updated;bible.dispatchEvent(new Event("input",{bubbles:true}));
      toast("已更新跨集设定，请保存本集快照以便下集接续");
    }catch(e){toast(e.message,"error")}
  };
  q("#actor-memory").onclick=()=>{if(valid()&&!busy)editActorMemory(memory,state.cast||[])};
  for(const el of [seconds,q("#topic"),q("#create-aspect-ratio")])el.addEventListener("input",()=>q("#outline").replaceChildren());
  q("#auto-plan").onclick=()=>{
    if(!valid()||busy)return;
    const b=brief();
    if(!b.topic)return status.textContent="请先输入主题";
    const beats=directorOutline(state.formatIndex,b.seconds);
    const instruction="按以下节奏安排画面与台词："+beats.join("；")+"。";
    if(!note.value.includes(instruction)){
      const remaining=note.value.split("\n").filter(line=>!line.startsWith("按以下节奏安排画面与台词：镜 ")).join("\n");
      if(remaining.length+instruction.length+1>600)return status.textContent="请先精简导演要求";
      note.value=(remaining+"\n"+instruction).trim();
      note.dispatchEvent(new Event("input",{bubbles:true}));
    }
    q("#outline").innerHTML=`<ol><li>生成 ${b.seconds/5} 镜方案 · ${esc(b.ratio)} · ${b.seconds} 秒</li>
      <li>采纳后核对${state.formatIndex===1?"商品实拍图和卖点":state.formatIndex===0?"角色外貌和连戏设定":"素材和解说"}</li>
      <li>预演后试拍镜 1、${Math.ceil(b.seconds/10)}、${b.seconds/5}，比选后确认成片</li>
      <li>完成后进入任务详情，质检并制作封面</li></ol>`;
    status.textContent="已写入导演要求，请核对后生成方案。";
  };
  q("#coach-import").onclick=async()=>{
    const token=epoch;
    try{
      const drafts=await api("/api/drafts");
      if(!valid()||token!==epoch)return;
      list.replaceChildren(new Option("选择已有草稿",""),...drafts.filter(d=>d.hasMemory).map(d=>new Option(d.title||"未命名草稿",d.id)));
      list.hidden=list.length===1;
      status.textContent=list.hidden?"暂无已保存项目记忆的草稿。":"选择草稿后可预览并确认复制。";
    }catch(e){if(valid())status.textContent=e.message}
  };
  list.onchange=async()=>{
    const token=epoch,id=list.value;
    if(!id)return;
    try{
      const draft=await api("/api/drafts/"+encodeURIComponent(id));
      if(!valid()||token!==epoch||list.value!==id)return;
      const text=draft.fields["coach-memory"];
      if(typeof text==="string"&&text&&confirm("将以下设定复制到当前草稿，替换当前记忆？\n"+text)){
        memory.value=text;memory.dispatchEvent(new Event("input",{bubbles:true}));
      }
      list.value="";
    }catch(e){if(valid())status.textContent=e.message}
  };
  async function execute(apply){
    if(!valid()||busy)return;
    const token=epoch,b=brief(),last=read(current),instruction=note.value.trim();
    const alive=()=>valid()&&token===epoch;
    if(!b.topic)return status.textContent="请先填写视频主题。";
    if(apply&&(!last||changed()||instruction))return sync();
    if(!apply){
      if(last&&!instruction&&!changed())return status.textContent="写下修改要求后再提交，避免重复计费。";
      if(!state.settings.script.apiKeySet)return status.textContent="请先连接个人 ONE 脚本模型。";
      if(!confirm("本轮将向个人 ONE 发送策划内容，调用一次脚本模型，可能计费。继续？"))return;
    }else if(!confirm("另存 "+last.rows.length+" 镜，目标 "+b.seconds+" 秒，画幅 "+b.ratio+"。不复制原分镜、试拍及配音方案，不生成视频。继续？"))return;
    panel.setAttribute("aria-busy","true");
    busy=true;run.disabled=adopt.disabled=true;
    status.textContent=apply?"正在保存分镜…":"导演正在策划，请稍候…";
    try{
      if(!await flush())throw Error("草稿保存失败，请重试保存。");
      if(!alive())return;
      const key=JSON.stringify(b);
      if(key!==JSON.stringify(brief())||instruction!==note.value.trim())throw Error("输入已变化，请重新确认。");
      if(apply){
        const snap=snapshot(),v=readCreateForm();
        const segments=last.rows.map((r,i)=>({...r,id:i+1,keywords:[],durationHintSec:5,estimatedDurationSec:5}));
        const fields={...snap.fields,duration:String(b.seconds),segments:String(segments.length),dialogue:false};
        const preview={topic:b.topic,story:b.story,visualStyle:v.visualStyle,durationMode:"fixed",targetDurationSec:b.seconds,
          segmentsMode:"fixed",maxSegments:segments.length,estimatedDurationSec:b.seconds,edited:true,
          script:{title:b.topic.slice(0,80),provider:"edited",summary:"",segments}};
        const copy={...snap,...blank(),fields,preview};
        const saved=await api("/api/drafts/"+copy.id,{method:"PUT",body:copy});
        if(!alive())return;
        if(!saved.revision)throw Error("未能保存新草稿。");
        if(JSON.stringify(snapshot())!==JSON.stringify(snap))throw Error("原稿有新修改，已保留当前页面。新分镜请从最近草稿打开。");
        state.desk.stop();state.desk=null;state.openDraft={...copy,revision:saved.revision};
        await renderCreate();return;
      }
      const notes=[...(last?.notes||[]),instruction||(last?"按最新设定重新策划":"根据主题和正文制定方案")].slice(-6);
      const result=await api("/api/continuity",{method:"POST",body:{action:"produce",topic:b.topic,kind:b.kind,seconds:b.seconds,ratio:b.ratio,
        language:"中文",assets:false,product:false,coach:{story:b.story,memory:b.memory,notes,previous:last?.rows||[]}}});
      if(!alive())return;
      const rows=result.script.segments.map(({narration,scene,shot})=>({narration,scene,shot}));
      if(rows.length!==b.seconds/5||rows.some(r=>!r.shot||!r.scene||!r.narration))throw Error("导演未返回完整分镜。");
      before.value=current.value;current.value=JSON.stringify({rows,notes,round:(last?.round||0)+1,ratio:b.ratio});
      oldContext.value=context.value;context.value=key;
      if(note.value.trim()===instruction)note.value="";
      busy=false;paint();
      if(!await flush()&&alive())status.textContent="方案未保存，请重试保存，不必再次调用模型。";
    }catch(e){if(alive())status.textContent=e.message}
    finally{if(alive()){panel.removeAttribute("aria-busy");busy=false;run.disabled=false;adopt.disabled=changed()||!!note.value.trim()}}
  }
  run.onclick=()=>execute(false);
  adopt.onclick=()=>execute(true);
  panel.resetCoach=()=>{
    q("#outline").replaceChildren();panel.removeAttribute("aria-busy");epoch++;busy=false;panel.open=false;list.hidden=true;run.disabled=false;
    for(const field of [current,before,context,oldContext,memory,note])field.value="";
    delete seconds.dataset.init;seconds.value="15";status.textContent="";paint();
  };
  panel.restoreCoach=()=>{
    seconds.dataset.init="1";paint();panel.open=!!current.value||!!memory.value||!!note.value;
  };
}

function bindProducer(q,active,flush,blank){
  q("#produce-start").onclick=()=>{
    const idea=q("#idea-start").value.trim();
    const initial=q("#produce-start").dataset.format!=null?Number(q("#produce-start").dataset.format):/广告|商品|带货|推广/.test(idea)?1:/讲解|科普|教程/.test(idea)?2:/短剧|故事|剧情/.test(idea)?0:3;
    let previousPlan,previousKey;const uploaded=new Map();
    const dialog=assetDialog("自动制片",`
      <div class="production-steps">1　提出创意　 →　 2　审核分镜或大纲　 →　 3　确认制作</div>
      <label>想拍什么？<textarea class="textarea" required name="topic" maxlength="200" placeholder="例如，一条展示折叠水杯收纳方式的通勤广告">${esc(idea)}</textarea></label>
      <div class="producer-grid">
        <label>视频类型<select class="select" name="kind">${formats().slice(0,4).map((f,i)=>`<option value="${i}" ${i===initial?"selected":""}>${f.name}</option>`).join("")}</select></label>
        <label>画幅<select class="select" name="ratio"><option>9:16</option><option ${idea.includes("横屏")?"selected":""}>16:9</option></select></label>
        <label>每条时长<select class="select" name="seconds">${[15,30,60].map(n=>`<option value="${n}" ${idea.includes(n+"秒")?"selected":""}>${n} 秒</option>`).join("")}</select></label>
        <label data-single>旁白文稿<select class="select" name="language"><option>中文</option><option>英语</option><option>日语</option></select></label>
        <label data-series>集数<input class="input" name="episodes" type="number" min="1" max="30" value="1"></label>
        <label>画面单价（元/秒）<input class="input" type="number" name="rate" min=".001" step=".001" placeholder="选填"></label>
        <label>画面预算（元）<input class="input" type="number" name="budget" min=".01" step=".01" placeholder="选填"></label>
      </div>
      <details open><summary>补充创作细节（选填）</summary>
      <label>拍给谁看？<input name="audience" class="input" maxlength="80"></label>
      <label><span data-question></span><input name="brief42" class="input" maxlength="250"></label></details>
      <div data-product><label>电商模板<select class="select" name="adStyle"><option>痛点开场、使用演示、卖点总结</option><option>开箱体验、细节特写、生活场景</option><option>品牌氛围、材质展示、产品定格</option></select></label>
      <div class="producer-grid">${["正面","侧面","背面","细节"].map((label,i)=>`<label>${label}实拍图<input type="file" name="${i?"angle"+i:"photo"}" accept="image/jpeg,image/png,image/webp"></label>`).join("")}</div>
      <small>选填。照片存至素材库，按顺序循环绑定首帧，每镜使用一个角度。请在创意中写明卖点。</small></div>
      <label data-assets><input name="assets" type="checkbox"> 让 ONE 从角色库前 30 项名称与描述中匹配人物和道具</label>
      <strong class="estimate-line"></strong>
      <p class="hint">先调用一次个人 ONE 模型生成策划，可能计费。画面估价不含脚本和配音，实际费用以 ONE 账单为准。外语文稿需核对模型发音。</p>
      <div role="status" class="produce-progress"></div>`,"生成策划",async f=>{
        const kind=Number(f.get("kind")),topic=f.get("topic").trim(),ratio=f.get("ratio"),seconds=Number(f.get("seconds"));
        const count=kind===0?Number(f.get("episodes")):1,series=count>1;
        const rate=f.get("rate"),budget=f.get("budget"),photo=kind===1?f.get("photo"):null;
        const photos=kind===1?[photo,...[1,2,3].map(i=>f.get("angle"+i))].map((file,i)=>({file,angle:["正面","侧面","背面","细节"][i]})).filter(a=>a.file?.size):[];
        const product=photos.length>0;
        if(photos.length>seconds/5)throw Error("图片数量多于镜头，请减少图片或增加时长");
        if(!topic)throw Error("请填写创意");
        if(!state.settings?.script?.apiKeySet||q("#videogen").disabled)throw Error("请先连接个人 ONE 脚本和视频模型");
        if(photos.some(({file})=>!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>10*1024*1024))throw Error("请选择 10 MB 内的商品图片");
        if(budget&&(!rate||Math.round(Number(rate)*seconds*count*100)>Math.round(Number(budget)*100)))throw Error("请填写单价并确认预估未超预算");
        if(!await flush()||!active())throw Error("请先保存当前草稿");
        const status=dialog.querySelector(".produce-progress");
        const alive=()=>active()&&dialog.isConnected&&dialog.open;
        status.textContent="ONE 正在编排分镜与场景，请稍候…";
        const notes=[f.get("audience").trim()&&"受众："+f.get("audience").trim(),f.get("brief42").trim()&&form.querySelector("[data-question]").textContent+" "+f.get("brief42").trim()].filter(Boolean);
        const memory=notes.join("；");
        const body=series?{action:"outline",idea:topic+(memory?"，"+memory:"")+"，每集约 "+seconds+" 秒",count}:
          {action:"produce",topic,...(memory?{coach:{story:topic,memory,notes,previous:[]}}:{}),kind:formats()[kind].name,seconds,ratio,language:f.get("language"),product,...(kind===1?{template:f.get("adStyle"),angles:photos.map(a=>a.angle)}:{}),assets:f.has("assets")};
        const key=JSON.stringify(body);
        if(previousKey!==key){
          if(!confirm("将创意与补充要求发送给个人 ONE 生成策划，可能产生费用。继续？"))throw Error("已取消，创意已保留");
          previousPlan=await api("/api/continuity",{method:"POST",body});
          previousKey=key;
        }
        const data=structuredClone(previousPlan);
        if(!alive())return;
        if(product){
          status.textContent="正在保存商品图片…";
          for(const {file,angle} of photos){
            if(!alive())return;
            if(!uploaded.has(file)){
              const {material}=await uploadMaterial(file,{title:angle+" · "+file.name.slice(0,40)});
              uploaded.set(file,material.id);
            }
          }
          if(!alive())return;
          data.script.segments.forEach((s,i)=>{
            const {file,angle}=photos[i%photos.length];
            s.boardId=uploaded.get(file);s.shot=angle+"参考图起镜，"+s.shot;
          });
        }
        const fields={duration:String(seconds),segments:String(seconds/5),videogen:true,"create-aspect-ratio":ratio,
          "coach-memory":memory,"studio-mode":q("#studio-mode").value,"local-check":true,"shot-price":rate,"shot-budget":budget};
        let preview=null;
        if(series)Object.assign(fields,{"series-check":true,"series-title":topic.slice(0,100),"batch-count":String(count),"drama-plan":data.items.join("\n"),
          "episode-reserve":rate?(Math.ceil(Number(rate)*seconds*100)/100).toFixed(2):"","project-budget":budget});
        else preview={script:data.script,topic,story:"",durationMode:"fixed",targetDurationSec:seconds,segmentsMode:"fixed",
          maxSegments:seconds/5,visualStyle:readCreateForm().visualStyle,price:rate,budget,edited:true};
        fields["create-visual-style"]=readCreateForm().visualStyle;
        const draft={...blank(),topic,story:"",format:kind,cast:data.castIds||[],fields,preview};
        status.textContent="正在保存策划…";
        const saved=await api("/api/drafts/"+draft.id,{method:"PUT",body:draft});
        if(!alive())return;
        draft.revision=saved.revision;
        state.desk.stop();state.desk=null;state.openDraft=draft;
        await renderCreate();
      });
    dialog.classList.add("producer-dialog");
    const form=dialog.querySelector("form"),field=n=>form.elements.namedItem(n);
    const sync=()=>{
      const kind=Number(field("kind").value),count=kind===0?Number(field("episodes").value):1;
      const total=count*Number(field("seconds").value),cost=Number(field("rate").value)*total;
      const question=form.querySelector("[data-question]");
      question.textContent=["主角遇到什么冲突，结尾想怎么反转？","真实卖点是什么，希望观众采取什么行动？","观众最想弄懂什么，有哪些必讲事实？","想呈现什么画面、情绪和结尾？"][kind];
      form.querySelector("[data-series]").hidden=kind!==0;
      field("episodes").disabled=kind!==0;
      form.querySelector("[data-single]").hidden=count>1;
      form.querySelector("[data-product]").hidden=kind!==1||!state.permissions.includes("materials");
      field("assets").disabled=count>1||!state.cast?.length||state.castDenied;
      form.querySelector("[data-assets]").hidden=field("assets").disabled;
      form.querySelector(".estimate-line").textContent=(count>1?count+" 集大纲":"约 "+total/5+" 镜")+" · 目标 "+total+" 秒"+(cost?" · 预计画面 ¥"+cost.toFixed(2):"");
    };
    const submit=form.onsubmit;
    form.onsubmit=async e=>{
      if(form.dataset.running){e.preventDefault();return}
      form.dataset.running="1";
      form.querySelector("[role=alert]").textContent="";
      try{await submit(e)}finally{
        delete form.dataset.running;
        form.querySelector(".produce-progress").textContent="";
      }
    };
    form.addEventListener("input",sync);sync();
  };
}

function packageFilm(job){
  const lines=job.segments?.map(s=>s.narration?.trim()).filter(Boolean)||[];
  const title=(job.topic||lines[0]||"我的作品").slice(0,32);
  const text=[lines[0],lines.at(-1)].filter((v,i,a)=>v&&a.indexOf(v)===i).join(" ").slice(0,180);
  const canPublish=!!document.getElementById("publish-text");
  const d=assetDialog("成片包装 · 本地制作",`
    <p class="hint">播放到合适的位置暂停，用当前帧生成封面。文案取自主题和首尾旁白，可自行改写。</p>
    <video controls playsinline preload="auto" src="${attr(job.videoUrl)}"></video>
    <label>封面标题<input class="input" name="title" maxlength="32" value="${attr(title)}" required></label>
    <label>发布文案<textarea class="textarea" name="copy" maxlength="500">${esc(text)}</textarea></label>
    <label>交付尺寸<select class="select" name="size"><option value="portrait">竖屏 · 9:16</option><option value="landscape">横屏 · 16:9</option><option value="square">方形 · 1:1</option></select></label>
    <canvas hidden></canvas><div class="desk-row"><button type="button" class="btn" data-frame>预览封面</button>
    <button type="button" class="btn" data-poster>下载 PNG</button><button type="button" class="btn" data-copy>下载文案</button></div>
    <small>封面居中裁切。应用后可在多尺寸交付导出视频，不会自动发布。</small>`,canPublish?"应用尺寸和发布文案":"应用交付尺寸",form=>{
      const root=document.getElementById("delivery");
      if(!root?.isConnected||root.dataset.job!==job.id)throw Error("任务已切换");
      root.querySelectorAll("input[type=checkbox]").forEach(c=>c.checked=c.value===form.get("size"));
      const input=document.getElementById("publish-text");
      if(input)input.value=[form.get("title"),form.get("copy")].filter(Boolean).join(" ").slice(0,55);
      input?.dispatchEvent(new Event("input",{bubbles:true}));
      const cover=document.getElementById("publish-cover");
      if(cover)cover.value=String(Math.floor(video.currentTime*10)/10);
      toast(input?"已应用尺寸与发布文案（最多 55 字）":"已选择交付尺寸，可点击批量导出");
    });
  d.classList.add("film-package");
  const q=s=>d.querySelector(s),video=q("video"),canvas=q("canvas"),error=q("[role=alert]");
  const download=(url,ext)=>{
    const a=document.createElement("a");a.href=url;a.download=job.id+"-"+q("[name=size]").value+"."+ext;a.click();
  };
  function draw(){
    video.pause();error.textContent="";
    if(video.readyState<2||video.seeking){error.textContent="请等待当前画面加载完毕";return false}
    const [w,h]={portrait:[720,1280],landscape:[1280,720],square:[1080,1080]}[q("[name=size]").value];
    canvas.width=w;canvas.height=h;canvas.hidden=false;
    const ctx=canvas.getContext("2d"),scale=Math.max(w/video.videoWidth,h/video.videoHeight);
    const vw=video.videoWidth*scale,vh=video.videoHeight*scale;
    ctx.drawImage(video,(w-vw)/2,(h-vh)/2,vw,vh);
    const gradient=ctx.createLinearGradient(0,h*.52,0,h);
    gradient.addColorStop(0,"transparent");gradient.addColorStop(1,"rgba(0,0,0,.86)");
    ctx.fillStyle=gradient;ctx.fillRect(0,h*.52,w,h*.48);
    ctx.fillStyle="white";ctx.font="bold "+Math.round(w*.054)+"px sans-serif";
    const chars=Array.from(q("[name=title]").value);
    for(let i=0;i<chars.length;i+=16)ctx.fillText(chars.slice(i,i+16).join(""),w*.06,h*.85+(i/16)*w*.066,w*.88);
    return true;
  }
  q("[data-frame]").onclick=draw;
  q("[data-poster]").onclick=()=>{if(draw())download(canvas.toDataURL("image/png"),"png")};
  q("[data-copy]").onclick=()=>download("data:text/plain;charset=utf-8,"+encodeURIComponent(q("[name=title]").value+"\n"+q("[name=copy]").value),"txt");
  d.oninput=video.onseeking=video.onplay=()=>canvas.hidden=true;
  d.addEventListener("close",()=>video.pause());
}

function bindDelivery(job){
  const root=document.getElementById("delivery");
  const sizes={portrait:"竖屏 720 × 1280",landscape:"横屏 1280 × 720",square:"方形 1080 × 1080"};
  root.innerHTML=`<strong>多尺寸交付</strong><p class="hint">从当前主成片本地转码，保留原声。智能裁切分析运动和边缘，统一取景，可能裁掉字幕和边缘人物。</p>
    <select class="select" aria-label="构图方式"><option value="">完整画面 · 补黑边</option><option value="-smart">智能构图 · 裁切铺满</option></select>
    <div class="desk-row">${Object.entries(sizes).map(([k,label])=>`<label><input type="checkbox" value="${k}" checked> ${label}</label>`).join("")}
    <button class="btn" type="button">批量导出</button></div><div role="status" class="desk-row"></div>`;
  const btn=root.querySelector("button"),out=root.querySelector("[role=status]");
  root.dataset.job=job.id;
  if(job.videoUrl){
    const pack=document.createElement("button");pack.className="btn";pack.type="button";pack.textContent="制作封面和发布文案";
    pack.onclick=()=>packageFilm(job);root.insertBefore(pack,out);
    if(job.edit?.status!=="running"){
      const bundle=document.createElement("a");bundle.className="btn btn-primary";
      bundle.href="/api/videos/"+encodeURIComponent(job.id)+"/package";bundle.download=job.id+".zip";
      bundle.textContent="下载交付包 ZIP";root.insertBefore(bundle,out);
      const detail=document.createElement("p");detail.className="hint";detail.textContent="包含主成片、脚本、旁白文案、已有字幕和海报。先批量导出，当前版本的多尺寸视频也会加入 ZIP。";root.insertBefore(detail,out);
    }
  }
  btn.onclick=async()=>{
    const list=Array.from(root.querySelectorAll("input:checked"),c=>c.value);
    if(!list.length)return toast("请选择交付尺寸","error");
    const mode=root.querySelector("select").value;
    btn.disabled=true;out.replaceChildren();
    try{
      for(const k of list){
        if(!root.isConnected)return;
        btn.textContent="导出中 · "+sizes[k];
        const url="/api/videos/"+job.id+"/delivery/"+k+mode;
        try{
          await api(url,{method:"POST"});
          const link=document.createElement("a");
          link.href=url;link.download=job.id+"-"+k+mode+".mp4";link.textContent=(mode?"下载智能裁切 ":"下载 ")+sizes[k];
          const check=document.createElement("button");check.type="button";check.className="btn btn-sm";check.textContent="检查"+sizes[k]+"画面";
          check.onclick=()=>visualReview(job,k+mode,sizes[k]);
          out.append(link,check);
        }catch(e){const msg=document.createElement("span");msg.textContent=sizes[k]+" · "+e.message;out.append(msg)}
      }
    }finally{btn.disabled=false;btn.textContent="批量导出"}
  };
}

/* 4.1 制片画布。布局使用世界坐标，视口独立平移、缩放。 */
function quoteModels(models,seconds,cap){
  return models.map(m=>{
    const cost=m.rate>0?Math.ceil(m.rate*seconds*100)/100:null;
    return {...m,cost,fits:cost!==null&&(!cap||cost<=cap)};
  }).sort((a,b)=>Number(b.fits)-Number(a.fits)||(a.cost??Infinity)-(b.cost??Infinity));
}

function recommend42(rows,policy,frame,current){
  const valid=rows.filter(r=>!r.disabled&&r.fits&&(!frame||r.name==="seedance2.0-mini"));
  if(policy==="cheap")return valid.sort((a,b)=>a.cost-b.cost)[0];
  const name={fast:"seedance2.0-mini",quality:"seedance2.5",standard:frame?"seedance2.0-mini":current}[policy];
  return valid.find(r=>r.name===name);
}

function arena(q,estimate,versions,flush){
  const p=state.scriptPreview,desk=state.desk,select=q("#create-video-model"),pick=q("#trial-shot");
  const models=[...select.options].filter(o=>o.value&&!o.disabled);
  if(!models.length)return toast("请先在设置中连接 ONE 并启用视频模型","error");
  const valid=()=>state.desk===desk&&state.scriptPreview===p;
  const dialog=assetDialog("预算导演与模型竞技场",`
    <details><summary>账单记录与参考报价</summary><div data-ledger></div>
      <small>单笔费用按返回币种展示。仅明确以人民币结算的账单可按实际计费秒数回填参考价。</small></details>
    <p class="hint">手填渠道单价，按未复用的镜头估算画面费用。建议仅比较已填价格的模型，不含配音、试拍和历史支出。实际收费以 ONE 为准。</p>
    <label>本次成片画面预算（元）<input name="cap" class="input" type="number" min=".01" step=".01" value="${attr(p.budget||"")}"></label>
    <div data-catalog>当前渠道配置的模型</div>
    ${models.map((o,i)=>`<div class="model-option"><label><input type="radio" name="model" value="${i}" required ${o.selected?"checked":""}> ${esc(o.value)}</label>
    <input type="number" class="input" min=".001" step=".001" aria-label="${attr(o.value)} 每秒单价" placeholder="元 / 秒" name="rate${i}" value="${attr(p.rates?.[o.value]??(o.selected?p.price:"")??"")}"><small></small></div>`).join("")}
    <label>选型偏好<select class="select" data-policy><option value="cheap">经济 · 最低估价</option><option value="fast">快速 · Mini 试拍</option><option value="standard">标准 · 沿用项目配置</option><option value="quality">高画质 · 2.5 高清候选</option><option value="manual">自定义</option></select></label>
    <small>以已填单价筛选。速度未经实测，选型不会自动更改分辨率。本地首帧仅推荐 Mini。</small>
    <p data-tip></p><button type="button" class="btn" data-low>选用预算内最低估价</button>
    <label>试拍镜头<select class="select" name="take">${[...pick.options].map(o=>`<option value="${attr(o.value)}" ${o.selected?"selected":""}>${esc(o.textContent)}</option>`).join("")}</select></label>
    <p data-take-info></p><div data-takes></div>
    <p class="hint">试拍会另行计费，提交前还需确认。切换模型后可试拍同一镜，同步对比历史版本。</p>
    ${state.permissions.includes("settings")?`<details><summary>查询 ONE 单笔账单</summary><input class="input" placeholder="ONE 的 X-Request-Id，非本地任务 ID" data-id><button type="button" class="btn" data-query>查询</button><p data-charge></p></details>`:""}`,"应用模型与预算",async (form,submitter)=>{
      const trial=submitter?.hasAttribute("data-shoot");
      const index=Number(form.get("take"));
      if(trial&&blocked(index))throw Error(blocked(index));
      if(!valid()||!form.has("model"))throw Error("请选择当前草稿可用的模型");
      const chosen=models[Number(form.get("model"))],rate=form.get("rate"+form.get("model"));
      if(!chosen||!rate)throw Error("请选择模型并填写其每秒单价");
      if(chosen.value!==select.value&&versions.some(t=>t.use)&&!confirm("切换模型会取消当前试片复用，保留历史试片。继续？"))throw Error("已取消");
      if(chosen.value!==select.value)for(const t of versions)t.use=false;
      p.rates=Object.fromEntries(models.map((o,i)=>[o.value,form.get("rate"+i)]));
      pick.value=String(index);
      p.price=rate;p.budget=form.get("cap");select.value=chosen.value;
      q("#shot-price").value=rate;q("#shot-budget").value=p.budget;
      select.dispatchEvent(new Event("change",{bubbles:true}));
      refreshPreviewDurations();desk.refresh();
      if(!await flush())throw Error("已应用，未能保存草稿，请重试保存");
      if(trial&&valid()&&dialog.open){
        if(blocked(index)||q("#trial-create").disabled||Number(pick.value)!==index)throw Error("暂时无法试拍，请检查制作条件");
        dialog.close();q("#trial-create").click();
      }
    });
  const find=s=>dialog.querySelector(s),entries=[...dialog.querySelectorAll(".model-option")];
  function blocked(i){
    if(!state.permissions.includes("jobs"))return "当前账号没有制作权限";
    if(!readCreateForm().videoGenEnabled)return "请先开启 AI 画面";
    if(versions.some(t=>t.index===i&&t.pending))return "本镜试拍正在处理，请等待完成";
    return "";
  }
  find("form").insertAdjacentHTML("beforeend",'<button class="btn" type="submit" data-shoot>应用并确认试拍</button>');
  function showTakes(){
    const index=Number(find("[name=take]").value),list=find("[data-takes]");
    list.innerHTML=versions.filter(t=>t.index===index&&t.url).map(t=>
      `<article><b>${esc(t.model||"历史版本")}</b><video controls playsinline preload="metadata" src="${attr(t.url)}"></video></article>`).join("");
    compareTakes(list);
  }
  find("[name=take]").onchange=showTakes;showTakes();
  function calculate(){
    const index=Number(find("[name=take]").value),reason=blocked(index);
    const seconds=estimate(index).seconds;
    const rate=Number(find("[name=rate"+find("[name=model]:checked")?.value+"]")?.value);
    const cap=Number(find("[name=cap]").value),over=cap>0&&seconds*rate>cap;
    find("[data-shoot]").disabled=!!reason||!rate||over;
    find("[data-take-info]").textContent=reason||("本镜约 "+seconds+" 秒 · "+(rate?"预计画面费用 ¥"+(seconds*rate).toFixed(2):"请填写所选模型单价"));
    if(over&&!reason)find("[data-take-info]").textContent+=" · 本次试拍超预算";
    const current=estimate().seconds,full=estimate(undefined,true).seconds;
    const quote=models.map((o,i)=>{
      const seconds=o.value===select.value?current:full;
      const row=quoteModels([{i,rate:Number(find("[name=rate"+i+"]").value)}],seconds,cap)[0];
      entries[i].querySelector("small").textContent=seconds+" 秒 · "+(row.cost===null?"未估价":"¥"+row.cost.toFixed(2)+(row.fits?"":" · 超预算"));
      return row;
    });
    const policy=find("[data-policy]").value;
    const best=recommend42(quote.map(r=>({...r,name:models[r.i].value,disabled:entries[r.i].querySelector("input").disabled})),policy,p.script.segments.some(frameUrl),select.value);
    find("[data-low]").textContent="选用推荐模型";
    find("[data-low]").hidden=policy==="manual";
    find("[data-low]").disabled=!best;
    find("[data-tip]").textContent=policy==="manual"?"自行选择模型并填写报价":best?"建议 · "+models[best.i].value+" · ¥"+best.cost.toFixed(2):"暂无匹配报价，请检查单价、预算、首帧和渠道可用性";
    find("[data-low]").onclick=()=>{if(best){entries[best.i].querySelector("input").checked=true;calculate()}};
  }
  let ready=versions.filter(t=>t.url).map(t=>t.id).join(",");
  const update=()=>{
    if(!valid()||!dialog.open)return;
    const next=versions.filter(t=>t.url).map(t=>t.id).join(",");
    if(next!==ready){ready=next;showTakes()}
    calculate();
  };
  pick.addEventListener("takesupdated",update);
  dialog.addEventListener("close",()=>pick.removeEventListener("takesupdated",update),{once:true});
  dialog.oninput=calculate;calculate();
  const ledger=find("[data-ledger]");
  function drawLedger(){
    ledger.replaceChildren();
    for(const bill of Array.isArray(p.charges)?p.charges:[]){
      const line=document.createElement("p");
      line.textContent=bill.model+" · "+bill.amount+" "+bill.currency+" · "+bill.id;
      ledger.append(line);
      const i=models.findIndex(o=>o.value===bill.model);
      if(i>=0&&["CNY","RMB"].includes(bill.currency)&&Number(bill.amount)>0){
        const button=document.createElement("button");button.type="button";button.className="btn btn-sm";button.textContent="折算每秒参考价";
        button.onclick=()=>{
          const duration=Number(prompt("请输入该笔账单实际计费秒数"));
          if(!(duration>0))return;
          find("[name=rate"+i+"]").value=(bill.amount/duration).toFixed(3);calculate();
        };
        line.append(button);
      }
    }
    if(!ledger.children.length)ledger.textContent="尚未记录可核对的账单";
  }
  drawLedger();
  if(find("[data-query]"))find("[data-query]").onclick=async()=>{
    const out=find("[data-charge]");out.textContent="查询中…";
    try{
      const id=find("[data-id]").value.trim();
      const row=await api("/api/settings/charge",{method:"POST",body:{id}});
      if(!valid())return;
      const amount=row.total_cost??row.cost;
      if(amount!=null&&amount!==""&&Number.isFinite(Number(amount))){
        p.charges=[{id,model:row.model||"未知模型",currency:row.currency||"币种未知",amount:Number(amount)},...(Array.isArray(p.charges)?p.charges:[]).filter(b=>b.id!==id)].slice(0,100);
        drawLedger();ledger.parentElement.open=true;
        if(!await flush())toast("账单尚未保存，请重试保存");
      }
      out.textContent=Object.entries(row).map(([k,v])=>k+" · "+v).join(" ｜ ");
    }catch(e){out.textContent=e.message}
  };
  api("/api/settings/capabilities",{method:"POST",body:{}}).then(({available})=>{
    if(!valid()||!dialog.open||!Array.isArray(available))return;
    const visible=new Set(available);
    for(const [i,o] of models.entries())if(!visible.has(o.value)){
      const input=entries[i].querySelector("input");input.disabled=true;input.checked=false;
      input.parentElement.append(" · 未列出");
    }
    find("[data-catalog]").textContent="ONE 目录与工作台兼容模型的交集 · "+models.filter(o=>visible.has(o.value)).length+" 款";
    calculate();
  }).catch(e=>find("[data-catalog]").textContent="仅显示本地配置 · "+e.message);
}

function crewMerge(rows,proposal,role,pins,selected){
  if(rows.length!==proposal.length)throw Error("返回镜数不一致，未覆盖原稿");
  return rows.map((s,i)=>{
    const change=proposal[i];
    if(pins?.[i]||(selected&&!selected.has(i)))return s;
    if(role==="编剧"&&!s.lines?.length&&!s.motionOnly&&change.narration)return {...s,narration:change.narration};
    if(role==="美术"&&change.scene)return {...s,scene:change.scene};
    if(role==="摄影"&&change.shot)return {...s,shot:change.shot};
    return s;
  });
}

function crewRoom(){
  const p=state.scriptPreview,desk=state.desk;
  if(!p||state.previewStale)return toast("请先更新分镜");
  const roles=[
    ["编剧","优化旁白与叙事节奏，保持镜头顺序，原意和人物对白不变。"],
    ["美术","逐镜补全场景、光线和服装连续性。保留已有连戏约束。"],
    ["摄影","逐镜调整景别、机位、主体动作和运镜，尊重已有设定。"],
    ["场记","只回复人物、服装、时间与道具的连续性风险，不返回脚本。"]
  ];
  const d=document.createElement("dialog");d.className="asset-dialog crew-room";
  document.body.append(d);
  const live=()=>state.scriptPreview===p&&desk===state.desk;
  // Draft validation may reorder object keys when restoring a session.
  const signature=()=>JSON.stringify([p.script.segments,p.pins||{}],(_,v)=>
    v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  const fresh=()=>({step:0,history:[],signature:signature()});
  let c=p.crew??=fresh(),busy=false;
  function paint(){
    const [role,goal]=roles[c.step]||[],outdated=c.signature!==signature();
    const report=sequenceWarnings(p.script.segments,state.cast||[]);
    const candidate=c.candidate;
    d.innerHTML=`<div class="desk-row"><strong>智能剧组 · 分步审批</strong><button class="btn" data-close>返回</button></div>
      <p>每次只调用一位成员，采纳或跳过后交给下一位。保留锁定镜头、首帧和多人对白。</p>
      <div class="crew-path">${roles.map(([name],i)=>`<span class="${i===c.step?"current":""}">${i<c.step?"✓ ":""}${name}</span>`).join(" → ")} → 监制</div>
      ${c.history.map(h=>`<details><summary>${esc(h.role)} · ${esc(h.action)}</summary>${esc(h.reply)}</details>`).join("")}
      ${outdated?"<p>分镜已另行修改，请重新开始审核。</p>":role?`
        <h3>${role}</h3><p>${goal}</p>
        ${candidate?`<p>${esc(candidate.reply)}</p><ol>${candidate.rows.map((s,i)=>{
          const key=role==="编剧"?"narration":role==="美术"?"scene":"shot";
          const old=p.script.segments[i][key];
          return s[key]===old?"":`<li><label><input type="checkbox" data-accept="${i}" checked> 采纳镜 ${i+1}</label><br><del>${esc(old||"空")}</del><br>${esc(s[key])}</li>`;
        }).join("")|| (role==="场记"?"":"没有可替换的内容，可跳过本步")}</ol><button class="btn btn-primary" data-approve>${role==="场记"?"已复核":"采纳并继续"}</button>`:""}
        <textarea class="textarea" maxlength="450" placeholder="给本轮成员的补充要求"></textarea>
        <div class="desk-row"><button class="btn" data-run>${candidate?"重新提案":"请求提案"} · ONE</button><button class="btn" data-skip>跳过此步</button></div>`:
        `<h3>监制复核 · 本地检查</h3>${report.map((r,i)=>r.length?`<p>镜 ${i+1} · ${esc(r.join("、"))}</p>`:"").join("")||"未检出本地设定冲突"}
        <p>预计生成 ${desk.estimate().count} 镜 · ${desk.estimate().seconds} 秒。返回制作前检查确认费用。</p><button class="btn" data-watch>预演成片</button>`}
      <p role="status"></p><button class="btn btn-sm" data-reset>重新编排审核</button>`;
  }
  d.onclick=async e=>{
    const btn=e.target.closest("button");if(!btn||busy)return;
    if(!live())return d.close();
    const a=btn.dataset;
    if("close" in a)return d.close();
    if("watch" in a)return rehearseBoard();
    const [role,goal]=roles[c.step]||[];
    if("reset" in a){
      if(!confirm("保留当前分镜，清空剧组审批记录？"))return;
      c=p.crew=fresh();
    }else if(c.signature!==signature())return paint();
    else if("run" in a){
      if(!confirm("向个人 ONE 发送当前分镜、正文及项目记忆，调用一次脚本模型，可能计费。继续？"))return;
      busy=true;d.querySelectorAll("button").forEach(b=>b.disabled=true);
      const status=d.querySelector("[role=status]");status.textContent=role+"正在处理…";
      try{
        if(!await desk.flush()||!live())throw Error("请先保存当前草稿");
        const script=p.script;
        const data=await api("/api/scripts/refine",{method:"POST",body:{topic:p.topic,story:p.story,script,cast:p.cast||[],
          settings:{durationMode:p.durationMode||"fixed",targetDurationSec:p.targetDurationSec||15,segmentsMode:"fixed",maxSegments:script.segments.length,visualStyle:p.visualStyle,dialogue:script.segments.some(s=>s.lines?.length)},
          messages:[{role:"user",content:(role+"任务："+goal+(role==="场记"?"":"返回完整分镜，不改变镜头数和顺序。")+d.querySelector("textarea").value+" 项目设定："+document.getElementById("coach-memory").value).slice(0,1990)}]}});
        if(!live()||signature()!==c.signature)throw Error("分镜已改变，请重新审核");
        if(!data.script&&role!=="场记")throw Error(data.reply||"没有可用的分镜建议");
        c.candidate={reply:data.reply||"请复核提案",rows:crewMerge(script.segments,data.script?.segments||script.segments,role,p.pins)};
      }catch(err){status.textContent=err.message;return}
      finally{busy=false;d.querySelectorAll("button").forEach(b=>b.disabled=false)}
    }else{
      const accept="approve" in a;
      const selected=new Set([...d.querySelectorAll("[data-accept]:checked")].map(el=>Number(el.dataset.accept)));
      if(accept&&role!=="场记"){
        if(!selected.size)return d.querySelector("[role=status]").textContent="请勾选要保留的修改，或跳过此步";
        p.script.segments=crewMerge(p.script.segments,c.candidate.rows,role,p.pins,selected);p.edited=true;
        renderPreview(p);refreshPreviewDurations();guideReview();
      }
      c.history.push({role,action:accept?(selected.size?"已采纳镜 "+[...selected].map(i=>i+1).join("、"):"已复核"):"已跳过",reply:c.candidate?.reply||""});
      delete c.candidate;c.step++;c.signature=signature();
    }
    paint();
    if(!await desk.flush())d.querySelector("[role=status]").textContent="保存失败，返回后请重试保存。";
  };
  d.oncancel=e=>{if(busy)e.preventDefault()};
  d.onclose=()=>d.remove();paint();d.showModal();
}

function openProductionMap(history=[],future=[]){
  const p=state.scriptPreview,rows=p.script.segments,desk=state.desk;
  const dialog=document.createElement("dialog");
  dialog.className="production-map";
  dialog.innerHTML=`<header class="desk-row"><strong>制片画布</strong><button class="btn" data-map="add">＋ 批量节点</button>
    <button class="btn" data-map="minus">−</button><output></output><button class="btn" data-map="plus">＋</button>
    <button class="btn" data-map="fit">全览</button><button class="btn" data-map="reset">整齐排列</button>
    <button class="btn" data-map="undo" ${history.length?"":"disabled"}>撤销</button>
    <button class="btn" data-map="redo" ${future.length?"":"disabled"}>重做</button>
    <select class="select" aria-label="定位镜头">${rows.map((s,i)=>`<option value="${i}">镜 ${i+1}</option>`).join("")}</select>
    <button class="btn btn-primary" data-map="save">保存并返回</button></header>
    <div class="map-window"><div class="map-world"><svg width="1" height="1" aria-hidden="true"></svg></div></div>
    <footer>拖动画布或卡片，滚轮缩放。点镜头可修改内容，拖动只改变布局。<span role="status"></span></footer>`;
  document.body.append(dialog);
  const q=s=>dialog.querySelector(s),area=q(".map-window"),world=q(".map-world"),svg=q("svg");
  const nodes=[],edges=[],actors=new Map(),scenes=new Map();
  const valid=()=>desk===state.desk&&p===state.scriptPreview;
  const layout=p.mapLayout||{};
  let x=26,y=36,z=.82,drag;
  if(Array.isArray(p.mapView)&&p.mapView.length===3&&p.mapView.every(Number.isFinite)&&p.mapView[2]>=.01&&p.mapView[2]<=2)
    [x,y,z]=p.mapView;
  const snapshot=()=>({flow:structuredClone(p.flow||[]),layout:Object.fromEntries(nodes.map(n=>[n.id,[n.a,n.b]])),rows:structuredClone(rows)});
  function remember(){
    history.push(snapshot());if(history.length>30)history.shift();future.length=0;
    q('[data-map="undo"]').disabled=false;q('[data-map="redo"]').disabled=true;
  }
  function reopen(){
    if(!valid())return;
    dialog.close();dialog.remove();openProductionMap(history,future);
  }
  function commit(){
    p.edited=true;renderPreview(p);refreshPreviewDurations();guideReview();
    void desk.flush();reopen();
  }
  function node(id,type,label,content,left,top,img){
    const el=document.createElement("article");
    el.className="map-node "+type;
    el.innerHTML=`<b>${esc(label)}</b>${img?`<img alt="" src="${attr(img)}">`:""}<p>${esc(content)}</p>`;
    const idx=nodes.length;
    el.dataset.node=String(idx);
    if(type==="shot")el.insertAdjacentHTML("beforeend",'<button class="btn btn-sm">编辑分镜</button>');
    world.append(el);
    const pos=layout[id];
    nodes.push({id,el,left,top,a:Number.isFinite(pos?.[0])?pos[0]:left,b:Number.isFinite(pos?.[1])?pos[1]:top});
    return idx;
  }
  const main=node("topic","topic","剧本 · "+rows.length+" 镜",p.topic,0,0);
  const related=rows.map((s,i)=>{
    const scene=(s.scene||"未指定场景").split("【连戏】")[0];
    if(!scenes.has(scene))scenes.set(scene,node("scene"+i,"scene","场景 "+(scenes.size+1),scene,280,scenes.size*162));
    const names=[...new Set([...(s.cast||[]),...(s.lines||[]).map(l=>l.speaker),state.cast.find(a=>a.id===s.boardCastId)?.name].filter(Boolean))];
    const links=names.map(name=>{
      const asset=state.cast.find(a=>a.name===name);
      if(!actors.has(name))actors.set(name,node("actor"+actors.size,"actor",name,asset?.description||"剧本人物",870,actors.size*240,asset?.imageUrl));
      return actors.get(name);
    });
    const index=node("shot"+i,"shot","镜 "+(i+1)+" · "+(s.durationHintSec||estimatePreviewSegmentDuration(s))+" 秒",[s.shot,s.narration].filter(Boolean).join(" · "),565,i*275,frameUrl(s));
    edges.push([scenes.get(scene),index],...links.map(a=>[index,a]));
    if(p.pins?.[i]){const b=nodes[index].el.querySelector("button");b.textContent="已锁定";b.disabled=true}
    nodes[index].el.querySelector("button").onclick=()=>{
      assetDialog("编辑镜 "+(i+1),`<label>场景和连戏设定<textarea class="textarea" maxlength="300" name="scene">${esc(s.scene||"")}</textarea></label>
        <label>动作与运镜<textarea class="textarea" maxlength="300" name="shot">${esc(s.shot||"")}</textarea></label>
        ${s.lines?.length||s.motionOnly?"":`<label>旁白<textarea class="textarea" maxlength="800" name="speech" required>${esc(s.narration)}</textarea></label>`}`,"保存分镜",async f=>{
        if(!valid())throw Error("草稿已切换");
        if(f.has("speech")&&!f.get("speech").trim())throw Error("请填写旁白");
        if(s.motionOnly&&!f.get("shot").trim())throw Error("请填写动作描述");
        remember();
        s.scene=f.get("scene").trim();s.shot=f.get("shot").trim();
        if(f.has("speech"))s.narration=f.get("speech").trim();
        saveLayout();commit();
      });
    };
    const card=nodes[index].el;
    card.insertAdjacentHTML("beforeend",'<button class="btn btn-sm" data-preview-shot>预演</button><button class="btn btn-sm" data-compare-shot>比选</button>');
    card.querySelector("[data-preview-shot]").onclick=()=>rehearseBoard(i);
    card.querySelector("[data-compare-shot]").onclick=()=>{
      if(!valid())return;
      const pick=document.getElementById("trial-shot");
      pick.value=String(i);pick.dispatchEvent(new Event("change"));
      document.getElementById("arena").click();
    };
    return index;
  });
  const flow=p.flow??=[];
  function editLink(item){
    assetDialog("批量分镜节点",`
      <label>替换字段<select class="select" name="field"><option value="scene">场景和连戏设定</option><option value="shot" ${item?.field==="shot"?"selected":""}>动作与运镜</option></select></label>
      <textarea class="textarea" name="text" required maxlength="300" placeholder="填写完整内容，执行时替换对应字段">${esc(item?.text||"")}</textarea>
      <fieldset><legend>连接镜头，锁定镜头执行时跳过</legend>${rows.map((s,i)=>`<label><input type="checkbox" name="target" value="${i}" ${item?.targets.includes(i)?"checked":""}> 镜 ${i+1} · ${esc((s.shot||s.scene||"").slice(0,28))}</label>`).join("")}</fieldset>`,"保存连线",async f=>{
      if(!valid())throw Error("草稿已切换");
      const text=f.get("text").trim(),targets=f.getAll("target").map(Number);
      if(!text||!targets.length)throw Error("请填写内容并选择镜头");
      if(!item&&flow.length>=120)throw Error("每份草稿最多保存 120 个节点");
      remember();saveLayout();
      const next={text,targets,field:f.get("field")};
      if(item)Object.assign(item,next);
      else{
        const id="link"+crypto.randomUUID();
        flow.push({...next,id,log:[]});
        p.mapLayout[id]=[0,180*flow.length];
        p.mapView=[30,40-180*flow.length*.85,.85];
      }
      commit();
    });
  }
  flow.forEach((item,j)=>{
    const field=item.field==="shot"?"shot":"scene";
    const idx=node(item.id,"custom",field==="shot"?"运镜指令":"场景指令",item.text,0,180*(j+1));
    for(const i of item.targets)if(Number.isInteger(i)&&rows[i])edges.push([idx,related[i]]);
    const el=nodes[idx].el;
    el.insertAdjacentHTML("beforeend",`<button class="btn btn-sm">连线</button><button class="btn btn-sm">执行</button><button class="btn btn-sm">删除</button><small>执行记录 ${item.log.length} · ${esc(item.log.at(-1)||"尚未执行")}</small>`);
    const [edit,run,remove]=el.querySelectorAll("button");
    edit.onclick=()=>editLink(item);
    run.onclick=()=>{
      const targets=item.targets.filter(i=>Number.isInteger(i)&&rows[i]&&!p.pins?.[i]);
      if(!targets.length)return q('[role="status"]').textContent="请连接未锁定镜头";
      const list=targets.map(i=>i+1).join("、");
      if(!valid()||!confirm("替换镜 "+list+" 的"+(field==="shot"?"动作与运镜":"场景和连戏设定")+"？锁定镜头已排除。\n"+item.text))return;
      remember();saveLayout();
      for(const i of targets)rows[i][field]=item.text;
      item.log.push(new Date().toLocaleString()+" 镜 "+list+" · "+item.text);
      item.log=item.log.slice(-10);commit();
    };
    el.querySelector("small").onclick=()=>alert(item.log.join("\n")||"尚未执行");
    remove.onclick=()=>{
      if(!valid()||!confirm("删除此节点和连线？保留已应用的分镜内容。"))return;
      remember();saveLayout();flow.splice(j,1);commit();
    };
  });
  for(const id of scenes.values())edges.push([main,id]);
  const paths=edges.map(()=>svg.appendChild(document.createElementNS("http://www.w3.org/2000/svg","path")));
  function draw(){
    for(const n of nodes)n.el.style.transform="translate("+n.a+"px,"+n.b+"px)";
    edges.forEach(([from,to],i)=>{
      const a=nodes[from],b=nodes[to],sx=a.a+220,tx=b.a,mid=(sx+tx)/2;
      paths[i].setAttribute("d",`M${sx} ${a.b+44} C${mid} ${a.b+44},${mid} ${b.b+44},${tx} ${b.b+44}`);
    });
  }
  function viewMap(){
    p.mapView=[x,y,z];
    world.style.transform=`translate(${x}px,${y}px) scale(${z})`;
    q("output").textContent=Math.round(z*100)+"%";
    area.style.backgroundPosition=x+"px "+y+"px";
  }
  function saveLayout(){
    p.mapLayout=Object.fromEntries(nodes.map(n=>[n.id,[Math.round(n.a),Math.round(n.b)]]));
  }
  function zoom(delta,cx=area.clientWidth/2,cy=area.clientHeight/2){
    const next=Math.max(.12,Math.min(2,z*delta));
    x=cx-(cx-x)*next/z;y=cy-(cy-y)*next/z;z=next;viewMap();
  }
  area.onwheel=e=>{e.preventDefault();const r=area.getBoundingClientRect();zoom(e.deltaY>0?.9:1.1,e.clientX-r.left,e.clientY-r.top)};
  area.onpointerdown=e=>{
    if(e.target.closest("button")||e.button!==0)return;
    const n=nodes[e.target.closest("article")?.dataset.node];
    drag={n,a:n?n.a:x,b:n?n.b:y,c:e.clientX,d:e.clientY};
    area.setPointerCapture(e.pointerId);
  };
  area.onpointermove=e=>{
    if(!drag)return;
    const {n,a,b,c,d}=drag;
    if(n){if(!drag.changed){remember();drag.changed=true}n.a=a+(e.clientX-c)/z;n.b=b+(e.clientY-d)/z;draw()}
    else{x=a+e.clientX-c;y=b+e.clientY-d;viewMap()}
  };
  area.onlostpointercapture=()=>{if(drag?.n&&valid()){saveLayout();void desk.flush()}drag=null};
  q("select").onchange=()=>{const n=nodes[related[Number(q("select").value)]];z=Math.max(.82,z);x=area.clientWidth/2-(n.a+110)*z;y=60-n.b*z;viewMap()};
  q("header").onclick=async e=>{
    const k=e.target.dataset.map;
    if(!valid())return dialog.close();
    if(k==="add")return editLink();
    if(k==="undo"||k==="redo"){
      const src=k==="undo"?history:future,dest=k==="undo"?future:history;
      if(!src.length)return;
      dest.push(snapshot());const snap=src.pop();
      p.flow=snap.flow;p.mapLayout=snap.layout;p.script.segments=snap.rows;commit();return;
    }
    if(k==="fit"){
      const left=Math.min(...nodes.map(n=>n.a)),top=Math.min(...nodes.map(n=>n.b));
      const w=Math.max(...nodes.map(n=>n.a+220))-left,h=Math.max(...nodes.map(n=>n.b+n.el.offsetHeight))-top;
      z=Math.max(.01,Math.min(1.2,(area.clientWidth-40)/w,(area.clientHeight-40)/Math.max(1,h)));
      x=(area.clientWidth-w*z)/2-left*z;y=(area.clientHeight-h*z)/2-top*z;viewMap();
    }
    if(k==="save"){
      saveLayout();
      if(!await desk.flush()){q('[role="status"]').textContent="保存失败，请按 Esc 返回并另存草稿";return}
      dialog.close();
    }
    if(k==="plus"||k==="minus")zoom(k==="plus"?1.2:1/1.2);
    if(k==="reset"){remember();for(const n of nodes){n.a=n.left;n.b=n.top}x=26;y=36;z=.82;draw();viewMap();saveLayout();void desk.flush()}
  };
  dialog.oncancel=()=>{if(valid()){saveLayout();void desk.flush()}};
  dialog.onclose=()=>dialog.remove();
  dialog.showModal();draw();viewMap();
}

function continuityPanel(){
  const p=state.scriptPreview,rows=p.script.segments;
  const key="【连戏】";
  assetDialog("人物、服装与场景连续性",`
    <label>统一场景与光线<input class="input" name="stage" maxlength="90" placeholder="例如，老车站，傍晚暖光从右侧照入"></label>
    <label>统一人物、服装和道具<input class="input" name="look" maxlength="100" placeholder="例如，小林穿米色风衣，左手拿红伞"></label>
    <p class="hint">勾选同一场戏的镜头。更新选中镜头的连戏要求，保留原场景文字和首帧。两栏留空可清除要求。</p>
    <div class="director-options">${rows.map((s,i)=>`<label><input type="checkbox" name="shots" value="${i}" ${p.pins?.[i]?"disabled":"checked"}>镜 ${i+1} · ${esc(s.scene||"未指定场景")} · ${esc(state.cast.find(a=>a.id===s.boardCastId)?.name||s.cast?.join("、")||"未指定人物")}</label>`).join("")}</div>`,"应用到选中镜头",async f=>{
      const selected=f.getAll("shots").map(Number);
      if(!selected.length||p!==state.scriptPreview)throw Error("请选择当前分镜");
      const text=[f.get("stage").trim(),f.get("look").trim()].filter(Boolean).join("，");
      if(selected.some(i=>p.pins?.[i]))throw Error("请先解锁");
      const updates=selected.map(i=>(rows[i].scene||"").split(key)[0]+(text?key+text:""));
      if(updates.some(s=>s.length>300))throw Error("合并后场景超过 300 字，请精简");
      selected.forEach((i,j)=>rows[i].scene=updates[j]);
      p.edited=true;renderPreview(p);guideReview();await state.desk.flush();
    });
}

function castStudio(asset){
  if(!asset.description?.trim())return toast("先在角色库补充外观描述","error");
  const portrait=asset.kind==="character";
  const options=portrait?["角色三视图","单人定妆照"]:["商品三视图","商品主图"];
  const d=assetDialog(asset.name+" · 形象设计",`
    <label>图片用途<select class="select" name="type"><option value="0">${options[0]}</option><option value="1">${options[1]}</option></select></label>
    <label>外观设定<textarea class="textarea" name="look" maxlength="1800" required>${esc(asset.description)}</textarea></label>
    <p class="hint">按文字设定调用一次 ONE 生图，可能计费。图片另存到素材库。原参考图保持不变，单张图可确认后替换。</p>`,"生成并预览",async f=>{
    const choice=Number(f.get("type"));
    const base=portrait?"同一位原创人物，保持脸型、五官、体型、发型、服装、配饰一致，全身完整入镜":"同一件商品，保持材质、结构、配色和比例一致";
    const prompt=[base,choice?"正面单主体，专业棚拍，清晰细节，禁止拼图":"横向等宽三栏，从左到右分别为正面、严格侧面、背面，统一比例与水平基准线","中性纯色背景，光照均匀，无文字，无水印",f.get("look")].join("。");
    const {id}=await api("/api/storyboards",{method:"POST",body:{title:asset.name+" · "+options[choice],prompt}});
    if(!d.open)return;
    const url="/api/materials/"+encodeURIComponent(id)+"/file";
    assetDialog(options[choice],`<img class="sheet-preview" src="${attr(url)}" alt="生成预览"><a href="${attr(url)}" download>下载图片</a>
      <p>已保存到素材库。${choice?"替换将更新角色库中的当前参考图。":"三视图供造型比对，建议使用单张图作为视频首帧。"}</p>`,choice?"替换当前参考图":"完成",async()=>{
      if(!choice)return;
      if(!confirm("确认用该图替换 "+asset.name+" 的参考图？"))return;
      const response=await fetch(url);
      if(!response.ok)throw Error("无法读取生成图片");
      const blob=await response.blob();
      await replaceCastImage(asset.id,new File([blob],"studio."+(blob.type==="image/jpeg"?"jpg":"png"),{type:blob.type}));
      if(state.route.name==="cast")await renderCast();
    });
  });
}

function soundScenes(rows){
  return rows.map((s,i)=>(i+1+" · "+[s.scene,s.shot,s.narration].filter(Boolean).join("，")).slice(0,400));
}
// Compare the exact content sent to ONE. Reorder by object identity even for identical shots.
function soundSources(rows){
  return rows.map(s=>JSON.stringify([s.scene,s.shot,s.narration,s.durationHintSec]));
}
function soundOutdated(p){
  return JSON.stringify(p.soundPlan?.sources)!==JSON.stringify(soundSources(p.script.segments));
}
function syncShotOrder(p,previous){
  const rows=p.script.segments,plan=p.soundPlan;
  if(p.variants)p.variants=rows.map(s=>p.variants[previous.indexOf(s)]||[]);
  if(p.handoff)p.handoff=rows.map(s=>p.handoff[previous.indexOf(s)]||{});
  const positions=new Map(rows.map((s,i)=>[s,i+1]));
  for(const item of p.flow||[])item.targets=item.targets.map(i=>positions.get(previous[i])-1).filter(i=>i>=0);
  if(plan){
    plan.effects=plan.effects.flatMap(e=>{
      const index=positions.get(previous[e.index-1]);
      return index?[{...e,index}]:[];
    }).sort((a,b)=>a.index-b.index);
    if(plan.sources)plan.sources=rows.map(s=>plan.sources[previous.indexOf(s)]??null);
  }
  if(p.mapLayout){
    const layout={...p.mapLayout};
    for(const key of Object.keys(layout))if(/^shot\d+$/.test(key))delete layout[key];
    rows.forEach((s,i)=>{
      const point=p.mapLayout["shot"+previous.indexOf(s)];
      if(point)layout["shot"+i]=point;
    });
    p.mapLayout=layout;
  }
}
function soundReport(p){
  const box=document.getElementById("sound-report");
  if(!box)return;
  const plan=p.soundPlan;
  box.hidden=!plan;
  if(!plan||!Array.isArray(plan.effects))return;
  const stale=soundOutdated(p);
  box.innerHTML=`${stale?'<p role="alert">分镜内容已改变，请核对以下建议。可重新策划，或免费沿用现有方案。</p>':""}<strong>${esc(plan.voiceLabel||"声音建议")} · ${Number(plan.bpm)} BPM</strong>
    <p>${esc(plan.music)}</p>${plan.effects.map(e=>`<div>镜 ${Number(e.index)} · ${esc(e.cue)}</div>`).join("")}
    <label><input type="checkbox" ${plan.enabled?"checked":""} ${plan.voiceId?"":"disabled"}> 使用推荐的 ONE 独立配音（可能另行计费）</label>
    <small>音乐和音效为选材建议，可在成片剪辑中添加。</small>
    <div class="desk-row">${stale?'<button class="btn btn-sm" type="button" data-sound="keep">已核对，沿用方案</button>':""}
    <button class="btn btn-sm" type="button" data-sound="drop">移除声音方案</button></div>`;
  box.onclick=e=>{
    const action=e.target.dataset.sound;
    if(!action||p!==state.scriptPreview)return;
    if(action==="keep"){
      plan.sources=soundSources(p.script.segments);
      plan.effects=plan.effects.filter(c=>c.index<=p.script.segments.length);
    }else delete p.soundPlan;
    soundReport(p);state.desk.costs();void state.desk.flush();
  };
  box.querySelector("input").onchange=e=>{plan.enabled=e.target.checked;void state.desk.flush()};
}
async function recommendSound(button){
  const p=state.scriptPreview,settings=state.settings;
  const canVoice=settings.tts.provider==="airongce"&&settings.tts.apiKeySet;
  const choices=canVoice?Array.from(document.querySelectorAll("#voice-options option"),o=>[o.value,o.textContent||o.value]).filter(v=>v[0]&&v[1].length<=120).slice(0,30):[];
  if(canVoice&&!choices.length)choices.push(...AIRONGCE_TTS_VOICES);
  if(!confirm("将分镜文字和可选音色名称发送至 ONE 进行一次声音策划，可能计费。继续吗？"))return;
  button.disabled=true;
  try{
    const scenes=soundScenes(p.script.segments);
    const plan=await api("/api/continuity",{method:"POST",body:{action:"sound",voices:choices.map(v=>v[1]),scenes}});
    if(!button.isConnected||state.scriptPreview!==p||JSON.stringify(scenes)!==JSON.stringify(soundScenes(p.script.segments)))return;
    const [voiceId,voiceLabel]=choices[plan.voice-1]||[];
    p.soundPlan={...plan,voiceId,voiceLabel,enabled:false,sources:soundSources(p.script.segments)};
    soundReport(p);await state.desk.flush();
  }catch(e){toast(e.message,"error")}finally{button.disabled=false}
}

function revisionChat(job){
  const root=document.getElementById("revision-chat");
  if(!root||!state.permissions.includes("create")||!job.segments?.length)return;
  root.hidden=false;
  root.innerHTML=`<strong>对话改片</strong><p class="hint">每次修改一个镜头，保留原声并归档原片。先核对方案，再确认重绘。</p>
    <div class="chat-log" aria-live="polite"></div><form class="desk-row">
    <select class="select" aria-label="修改目标"><option value="0">AI 定位镜头</option>${job.segments.map((s,i)=>`<option value="${i+1}">镜 ${i+1} · ${esc((s.narration||s.shot||"").slice(0,16))}</option>`).join("")}</select>
    <input class="input" maxlength="500" required aria-label="修改要求" placeholder="把第三个镜头改成夜景，保留人物和衣服">
    <button class="btn">分析修改</button></form>
    <fieldset class="desk-row"><legend>返修时尽量保持 · 将写入重绘指令</legend>
      ${["人物五官与发型","服装与配饰","场景与光线","原有机位和运镜"].map(v=>`<label><input type="checkbox" data-keep value="${v}"> ${v}</label>`).join("")}</fieldset><small>已知镜号时可直接选择，跳过 AI 分析费用。</small><div class="revision-plan"></div>`;
  const form=root.querySelector("form"),field=form.querySelector("input"),log=root.querySelector(".chat-log"),box=root.querySelector(".revision-plan");
  directorPrompts(form,field,{"角色漂移":"恢复人物原有五官、发型与服装，保持动作和背景","画面闪烁":"稳定曝光和背景，消除闪烁，保留原运镜","商品变形":"保持商品轮廓、比例、材质和标识与参考画面一致"});
  const mode=form.querySelector("select"),button=form.querySelector("button");
  let context="";
  mode.onchange=()=>{button.textContent=Number(mode.value)?"预览修改":"分析修改"};
  if(job.edit?.status==="running"){form.inert=true;button.disabled=true;button.textContent="正在返修"}
  function message(text){const line=document.createElement("p");line.textContent=text;log.append(line);log.scrollTop=log.scrollHeight}
  form.onsubmit=async e=>{
    e.preventDefault();
    const text=field.value.trim();
    if(!text||job.edit?.status==="running")return toast("请确认任务可编辑并填写要求","error");
    const manual=Number(mode.value);
    if(button.disabled)return;
    if(!manual&&!confirm("将分镜文字和本次要求提交给 ONE 脚本模型，可能计费。暂不重绘，继续吗？"))return;
    const existing=box.querySelector("textarea");
    if(existing)context="上一版镜 "+box.dataset.index+"："+existing.value.slice(-450);
    button.disabled=mode.disabled=field.disabled=true;
    box.inert=true;message("你 · "+text);
    try{
      const result=manual?{index:manual,prompt:text}:await api("/api/continuity",{method:"POST",body:{action:"revision",scenes:soundScenes(job.segments),instruction:(context+"\n"+text).slice(-1000)}});
      if(!root.isConnected)return;
      field.value="";box.replaceChildren();
      const {index}=result;
      const keep=[...root.querySelectorAll("[data-keep]:checked")].map(c=>c.value);
      const prompt=result.prompt+(index&&keep.length?"。保持"+keep.join("、")+"不变。":"");
      context=(index?"上次方案为镜 "+index+" "+prompt:"原要求 "+text+"，待澄清 "+prompt).slice(-460);
      message((manual?"手动指定 · ":"导演 · ")+context);
      if(!index)return;
      const segment=job.segments[index-1];
      box.dataset.index=String(index);
      const start=Number(segment.startSec)||0,end=start+Number(segment.durationSec||0);
      box.innerHTML=`${job.videoUrl&&end>start?`<video playsinline controls preload="metadata" src="${attr(job.videoUrl)}"></video><small>原片 · ${start.toFixed(1)} 至 ${end.toFixed(1)} 秒</small>`:""}
        <label>镜 ${index} · ${esc(segment.narration||segment.shot||"")}<textarea class="textarea" maxlength="1000">${esc(prompt)}</textarea></label>
        <button class="btn btn-primary">确认重绘镜 ${index}</button>`;
      const original=box.querySelector("video");
      if(original){
        original.onloadedmetadata=()=>{original.currentTime=start};
        original.onplay=()=>{if(original.currentTime<start||original.currentTime>=end)original.currentTime=start};
        original.ontimeupdate=()=>{if(original.currentTime>=end&&!original.paused)original.pause()};
      }
      const submit=box.querySelector("button");
      submit.onclick=async()=>{
        const edit=box.querySelector("textarea").value.trim();
        if(edit.length>1000)return toast("请将重绘指令精简到 1000 字以内","error");
        if(submit.disabled||button.disabled||!edit||!confirm("调用当前视频模型重绘镜 "+index+"，可能产生费用。确认提交？"))return;
        submit.disabled=button.disabled=true;
        try{
          const updated=await api("/api/videos/"+job.id+"/edit",{method:"POST",body:{expectedEdit:job.edit?.startedAt||"",segmentIndex:index,prompt:edit,shotPrompt:segment.shotPrompt||segment.narration,shot:segment.shot}});
          if(root.isConnected){state.job=updated;renderJobView()}
        }catch(err){
          message(err.message);
          if(err.code==="EDIT_CHANGED"||err.code==="JOB_EDIT_RUNNING"){
            message("请刷新后核对最新画面，未重复提交。");
          }else submit.disabled=button.disabled=false;
        }
      };
    }catch(err){message(err.message)}finally{box.inert=false;button.disabled=mode.disabled=field.disabled=false}
  };
}

function filterTasks(jobs,query,kind){
  const text=query.trim().toLowerCase();
  return jobs.filter(j=>(!kind||kind===(j.options?.trial?"trial":"full"))&&
    (!text||[j.topic,j.id].some(value=>String(value||"").toLowerCase().includes(text))));
}

function progressBoard(jobs){
  const root=document.getElementById("progress-board");
  if(!root)return;
  const groups=[["queued","排队"],["running","制作与返修"],["paused","已暂停"],["succeeded","已完成"],["failed","需处理"]];
  const status=j=>j.edit?.status==="running"?"running":j.edit?.status==="failed"?"failed":j.state;
  const picked=root.dataset.filter||"";
  const query=document.getElementById("job-query")?.value||"",kind=document.getElementById("job-kind")?.value||"";
  const reset=document.getElementById("clear-filter");
  if(reset)reset.hidden=!(picked||query||kind||root.dataset.qc);
  jobs=filterTasks(jobs,query,kind);
  const list=document.getElementById("job-list");
  const focus=document.activeElement;
  const phase=root.contains(focus)?focus?.dataset?.phase:null,href=list.contains(focus)?focus.getAttribute("href"):null;
  const summary=groups.map(([key,label])=>{
    const entries=jobs.filter(j=>status(j)===key);
    return `<button type="button" data-phase="${key}" aria-pressed="${key===picked}"><span>${label}</span><strong>${entries.length}</strong>
      <small>${esc(entries[0]?.topic||"暂无任务")}</small></button>`;
  }).join("");
  if(root.lastSummary!==summary){root.innerHTML=summary;root.lastSummary=summary}
  const filtered=qcFilters(jobs,root);
  const selected=picked?filtered.filter(j=>status(j)===picked):filtered;
  const cards=selected.length?jobListHtml(selected):picked||query||kind||root.dataset.qc?'<p class="hint">没有匹配的任务，试试清空筛选。</p>':jobListHtml([]);
  if(list.lastCards!==cards){list.innerHTML=cards;list.lastCards=cards}
  if(phase)root.querySelector('[data-phase="'+phase+'"]')?.focus({preventScroll:true});
  if(href)[...list.querySelectorAll("a")].find(a=>a.getAttribute("href")===href)?.focus({preventScroll:true});
  root.onclick=e=>{
    const phase=e.target.closest("button")?.dataset.phase;
    if(phase){root.dataset.qc="";root.dataset.filter=picked===phase?"":phase;progressBoard(state.jobs)}
  };
}

function studioSteps(current){
  const creating=current<=3;
  return `<nav class="creation-steps flow-steps" aria-label="创作进度">${["创意","策划","分镜","制作","交付"].map((label,i)=>{
    const n=i+1;
    const clickable=creating&&n<=3;
    return `<button type="button" ${clickable?'data-go="'+n+'"':"disabled"} class="${n<current?"complete":""}" aria-current="${current===n?"step":"false"}"><b>${n}</b>${label}</button>`;
  }).join("")}</nav>`;
}

function productionChecks(p,v,estimate,settings,cast){
  const rows=p.script.segments,blocking=[],advice=[],actions=[];
  const issue=(action,label,shots,text)=>{
    actions.push([action,shots?Number(shots.split("、")[0])-1:0,label]);blocking.push(text);
  };
  const numbers=predicate=>rows.flatMap((s,i)=>predicate(s)?[i+1]:[]).join("、");
  const blank=numbers(s=>s.motionOnly?!s.shot?.trim():s.lines?.length?s.lines.some(l=>!l.speaker?.trim()||!l.text?.trim()):!s.narration?.trim());
  const broken=numbers(s=>s.boardCastId&&(!cast.some(a=>a.id===s.boardCastId&&a.imageUrl)||v.castIds&&!v.castIds.includes(s.boardCastId)));
  const unbound=numbers(s=>s.motionOnly&&!s.boardCastId&&!s.boardId);
  const noFrame=numbers(s=>!s.boardId&&!s.boardCastId&&s.cast?.length);
  if(!rows.length)issue("back","返回填写","","请添加分镜");
  if(blank)issue("edit","补全内容",blank,"补全镜 "+blank+" 的台词或动作");
  if(broken)issue("image","更换参考图",broken,"重新选择镜 "+broken+" 的角色参考图");
  if(unbound)issue("image","选择首帧",unbound,"镜 "+unbound+" 需要动作参考图");
  if(v.videoGenEnabled&&!settings.videoGen.apiKeySet)issue("key","连接密钥","","请连接视频模型");
  if(estimate.checking)issue("wait","查看试拍","","正在核对试片，请稍候");
  if(p.soundPlan&&soundOutdated(p))issue("sound","核对声音","","分镜已修改，请核对声音方案");
  if(v.videoGenEnabled&&Number(p.budget)>0&&!(Number(p.price)>0))issue("price","填写单价","","请填写画面单价");
  else if(v.videoGenEnabled&&Number(p.budget)>0&&estimate.cost>Number(p.budget)+1e-8)issue("price","调整预算","","预计画面费用超出预算，请调整镜头或预算");
  if(noFrame&&v.videoGenEnabled)advice.push("镜 "+noFrame+" 有人物设定但没有首帧，可绑定参考图");
  const long=numbers(s=>!s.motionOnly&&estimatePreviewSegmentDuration(s)>10);
  if(long)advice.push("镜 "+long+" 的台词预计超过 10 秒，建议拆分");
  return {blocking,advice,actions};
}

function pictureSeconds(rows,values,settings,voice,trialIndex,reuse={}){
  const nativeTarget=values.durationAuto?Math.max(5,Math.round(rows.reduce((n,s)=>n+estimatePreviewSegmentDuration(s),0))):values.targetDurationSec;
  const min=Number(settings.videoGen.clipDurationSec)||5;
  const trial=Number.isInteger(trialIndex);
  return rows.reduce((sum,s,i)=>{
    if(reuse[i]||trial&&i!==trialIndex)return sum;
    const hint=voice?estimatePreviewSegmentDuration(s):trial?Math.max(4,s.seam?.beat||s.durationHintSec||5):s.seam?.beat||s.durationHintSec||Math.ceil(nativeTarget/rows.length);
    return sum+Math.min(10,Math.max(min,Math.ceil(hint)));
  },0);
}

function seamDirector(){
  const p=state.scriptPreview,desk=state.desk,rows=p?.script.segments;
  if(!rows||rows.length<2)return toast("至少需要两个镜头才能检查衔接");
  const snapshot=()=>JSON.stringify([p.script.segments,p.pins]);
  const before=snapshot();
  const valid=()=>state.scriptPreview===p&&desk===state.desk&&before===snapshot()&&!p.savingFrame;
  const source=rows.map(s=>({
    seam:s.seam,scene:s.scene||"",shot:s.shot||"",
    cast:[...new Set([...(s.cast||[]),...(s.lines||[]).map(l=>l.speaker),state.cast?.find(c=>c.id===s.boardCastId)?.name].filter(Boolean))].join("、"),
    text:s.lines?.length?s.lines.map(l=>l.speaker+"："+l.text).join(" "):s.narration||""
  }));
  const modes={action:"动作接续",cut:"同场切机位",transition:"时空转场"};
  const links=source.map((s,i)=>{
    if(!i)return null;
    const prev=source[i-1],place=x=>x.scene.split("【连戏】")[0].trim();
    const unclear=!place(s)||!place(prev),move=!unclear&&place(s)!==place(prev);
    const issue=move?"场景描述发生变化，确认是否需要交代地点或时间。":unclear?"场景未写全，请检查空间关系。":
      prev.cast!==s.cast?"出场人物变化，核对视线、进出方向和站位。":"核对动作有没有重复，持物手和光源是否一致。";
    const initial={camera:"",axis:"free",beat:"",actors:"",space:"",mode:move?"transition":"cut",out:(prev.shot||prev.text||prev.scene).slice(0,160),
      into:move?"用新环境全景交代地点，再切到本镜动作。":"承接上一镜的情绪与视线，保持服装、道具位置和光线方向。"};
    return {...initial,...rows[i].seam,issue,apply:false,bridge:"",voice:"",add:false};
  });
  let start=1;
  const d=assetDialog("AI 连戏导演工作台",`<p class="hint">先免费逐对核对，勾选后写入分镜。动作接续在整片生成时尝试使用上镜末帧，优先保留角色和指定首帧。单镜试拍只用文字衔接。</p>
    <div class="desk-row"><button type="button" class="btn" data-back>上一组</button><b data-range></b><button type="button" class="btn" data-more>下一组</button>
    <button type="button" class="btn" data-analyze>ONE 分析本组</button></div>
    <div class="desk-row"><button type="button" class="btn btn-sm" data-rhythm>免费编排景别与节奏</button>
    <button type="button" class="btn btn-sm" data-bridge>选用本组 AI 补镜</button>
    <button type="button" class="btn btn-sm" data-select>勾选本组建议</button></div>
    <p class="hint">节奏秒数用于制作估时，保留完整配音。补镜先加入分镜，确认整片制作后一起生成。</p>
    <strong data-stats></strong><p role="status" data-progress></p><div data-links></div>`,"应用所选衔接",async()=>{
    if(!valid())throw Error("分镜或锁定状态已变化，请关闭后重查");
    const chosen=links.flatMap((l,i)=>l?.apply?[i]:[]);
    if(!chosen.length)throw Error("请勾选需要应用的衔接");
    const added=chosen.filter(i=>links[i].add);
    if(rows.length+added.length>120)throw Error("补镜后不能超过 120 镜");
    for(const i of chosen){
      const l=links[i];
      if(p.pins?.[i]||l.add&&Object.keys(p.pins||{}).some(k=>Number(k)>=i))throw Error("请先解锁受影响的镜头");
      if(l.beat&&(!Number.isInteger(+l.beat)||+l.beat<2||+l.beat>10))throw Error("节奏请输入 2 至 10 的整数秒");
      if(l.add&&!l.mode)throw Error("补镜时请指定衔接方式");
      if(l.add&&(!l.bridge.trim()||!l.voice.trim()))throw Error("补镜需要填写画面与旁白");
      if(l.mode&&(!l.out.trim()||!l.into.trim()))throw Error("请填完镜 "+(i+1)+" 的出入镜状态");
    }
    if(added.length&&!confirm("将新增 "+added.length+" 镜，后续制作会增加时长和费用。请重新核对角色、声音和预算。继续？"))throw Error("未添加补镜");
    const previous=rows.slice();
    for(const i of chosen.reverse()){
      const l=links[i],s=rows[i];
      if(l.mode)s.seam={mode:l.mode,out:l.add?l.bridge.trim():l.out.trim(),into:l.into.trim(),actors:l.actors.trim(),space:l.space.trim(),camera:l.camera.trim(),axis:l.axis,...(l.beat?{beat:+l.beat}:{})};
      else delete s.seam;
      if(l.add)rows.splice(i,0,{...(s.cast?.length?{cast:[...s.cast]}:{}),...(s.boardCastId?{boardCastId:s.boardCastId}:{}),shot:l.bridge.trim(),narration:l.voice.trim(),keywords:[],durationHintSec:3,seam:{mode:"transition",beat:3,camera:"过渡镜头，简洁交代变化",out:l.out.trim(),into:l.bridge.trim()}});
    }
    if(added.length){
      syncShotOrder(p,previous);
      rows.forEach((s,i)=>s.id=i+1);
    }
    desk.invalidateTrials(previous.flatMap((s,i)=>chosen.includes(i)||s!==rows[i]?[i]:[]));
    p.edited=true;renderPreview(p);guideReview();
    const saved=await desk.flush();
    toast(saved?"已更新衔接，请预演后再制作":"已应用到当前页面，草稿保存失败，请重试保存",saved?"success":"error");
  });
  d.classList.add("seam-director");
  const q=s=>d.querySelector(s),end=()=>Math.min(start+7,rows.length-1);
  const clash=i=>{
    const a=links[i-1],b=links[i];
    return a&&a.mode&&b.mode&&b.mode!=="transition"&&!b.add&&a.axis!=="free"&&b.axis!=="free"&&a.axis!==b.axis&&source[i-1].cast===source[i].cast;
  };
  function stats(){
    const selected=links.filter(l=>l?.apply);
    const risk=links.flatMap((l,i)=>l&&clash(i)?[i+1]:[]);
    q("[data-stats]").textContent="共 "+(rows.length-1)+" 个切点 · 勾选 "+selected.length+" 处 · 待补 "+selected.filter(l=>l.add).length+" 镜"+(risk.length?" · 请核对镜 "+risk.join("、")+" 的主角换侧":"");
  }
  function draw(){
    stats();
    q("[data-back]").disabled=start===1;q("[data-more]").disabled=end()===rows.length-1;
    q("[data-range]").textContent="镜 "+start+" – "+(end()+1)+" / "+rows.length;
    q("[data-links]").innerHTML=links.slice(start,end()+1).map((l,j)=>{
      const i=start+j,a=source[i-1],b=source[i],locked=p.pins?.[i];
      const brief=s=>esc([s.scene,s.cast,s.shot,s.text].filter(Boolean).join(" · ").slice(0,220));
      return `<fieldset data-id="${i}" ${locked?"disabled":""}><legend>镜 ${i} → ${i+1} · ${locked?"已锁定":l.ai?"ONE 建议":rows[i].seam?"已设定":"本地提示"}</legend>
        <div class="seam-pair"><div>${brief(a)}</div><div>${brief(b)}</div></div>
        <p>${esc(l.issue)}</p>
        <div class="desk-row"><label><input type="checkbox" name="apply" ${l.apply?"checked":""}> 应用此处</label>
        <select class="select" aria-label="衔接方式" name="mode">${Object.entries({...modes,"":"清除设定"}).map(([k,v])=>`<option value="${k}" ${l.mode===k?"selected":""}>${v}</option>`).join("")}</select></div>
        <div class="seam-pair"><label>上镜结束<textarea class="textarea" name="out" maxlength="160">${esc(l.out)}</textarea></label><label>本镜开场<textarea class="textarea" name="into" maxlength="160">${esc(l.into)}</textarea></label></div>
        <div class="desk-row"><label>主角位置<select class="select" name="axis">${[["free","不限定"],["left","居左看右"],["right","居右看左"]].map(([k,v])=>`<option value="${k}" ${l.axis===k?"selected":""}>${v}</option>`).join("")}</select></label>
        <label>节奏（秒）<input class="input" style="width:90px" name="beat" type="number" min="2" max="10" step="1" placeholder="自动" value="${attr(l.beat)}"></label></div>
        <label>景别与运镜<input name="camera" class="input" maxlength="100" placeholder="例如，侧面中景跟拍" value="${attr(l.camera)}"></label>
        <details ${l.actors||l.space?"open":""}><summary>人物状态与场景方位${l.carried?" · 已沿用":""}</summary>
        <div class="seam-pair"><label>本镜人物状态<textarea class="textarea" name="actors" maxlength="160" placeholder="小林右手持伞，左肩背包，神情焦急">${esc(l.actors)}</textarea></label>
        <label>本场空间与光线<textarea class="textarea" name="space" maxlength="160" placeholder="小林在左朝右看，门在右侧，窗光从左照入">${esc(l.space)}</textarea></label></div>
        <button type="button" class="btn btn-sm" data-carry>沿用到后续同场镜头</button>
        <small>仅填空白，同场同出演名单才复制人物状态。遇到换场、补镜或锁定时停止。</small></details>
        ${l.bridge?`<small>补镜建议 · ${esc(l.bridge)}</small>`:""}
        ${state.formatIndex<4&&!rows[i].motionOnly&&!rows[i].presenter?`<details ${l.add?"open":""}><summary>插入过渡镜头</summary><label><input type="checkbox" name="add" ${l.add?"checked":""}> 新增一镜，作为本镜前的过渡</label>
        <input class="input" name="bridge" maxlength="160" value="${attr(l.bridge)}" placeholder="过渡画面，例如医院入口全景">
        <input class="input" name="voice" maxlength="160" value="${attr(l.voice)}" placeholder="补镜旁白"></details>`:""}</fieldset>`;
    }).join("");
  }
  q("[data-links]").onclick=e=>{
    if(!e.target.closest("[data-carry]"))return;
    const i=+e.target.closest("fieldset").dataset.id,l=links[i],status=q("[data-progress]");
    const scene=source[i].scene.split("【连戏】")[0].trim();
    if(!scene||(!l.space.trim()&&!l.actors.trim()&&l.axis==="free")){
      status.textContent="请先填写场景名称及人物状态或方位。";return;
    }
    const targets=[];
    let sameCast=!!source[i].cast;
    for(let n=i+1;n<rows.length;n++){
      const next=links[n];
      if(p.pins?.[n]||next.add||!next.mode||next.mode==="transition"||source[n].scene.split("【连戏】")[0].trim()!==scene)break;
      sameCast=sameCast&&source[n].cast===source[i].cast;
      const update={};
      if(sameCast&&next.axis==="free"&&l.axis!=="free")update.axis=l.axis;
      if(!next.space.trim()&&l.space.trim())update.space=l.space.trim();
      if(sameCast&&!next.actors.trim()&&l.actors.trim())update.actors=l.actors.trim();
      if(Object.keys(update).length)targets.push({n,update});
      if(next.actors.trim()&&next.actors.trim()!==l.actors.trim())sameCast=false;
      if(next.space.trim()&&next.space.trim()!==l.space.trim())break;
    }
    if(!targets.length){status.textContent="没有可沿用的空白项，请检查场景、角色和已有设定。";return}
    const list=targets.map(t=>t.n+1).join("、");
    if(!confirm("填入镜 "+list+" 的空白设定并勾选这些衔接？应用前仍可修改。"))return;
    for(const {n,update} of targets)Object.assign(links[n],update,{apply:true,dirty:true,carried:true});
    l.apply=l.dirty=true;
    draw();status.textContent="已填入镜 "+list+"，请核对后应用。";
  };
  q("[data-links]").oninput=e=>{
    const f=e.target.closest("fieldset"),k=e.target.name;
    if(!f||!k)return;
    const l=links[+f.dataset.id];
    l[k]=e.target.type==="checkbox"?e.target.checked:e.target.value;
    if(k!=="apply")f.querySelector('[name="apply"]').checked=l.apply=true;
    l.dirty=true;stats();
  };
  for(const key of ["rhythm","bridge","select"])q("[data-"+key+"]").onclick=()=>{
    let changes=0;
    for(let i=start;i<=end();i++){
      const l=links[i],row=rows[i];
      if(p.pins?.[i]||!l.mode)continue;
      if(key==="rhythm"){
        if(l.camera&&l.beat)continue;
        const talk=!!row.lines?.length;
        l.camera ||= l.mode==="transition"?"全景交代环境，稳定机位":l.mode==="action"?"中景顺动作跟拍，保持移动方向":talk?"过肩近景，保持对话视线":i%2?"近景捕捉表情或主体细节":"中景交代人物与周围关系";
        l.beat ||= Math.min(10,Math.max(l.mode==="transition"?3:4,Math.ceil(estimatePreviewSegmentDuration(row))));
      }
      if(key==="bridge"){
        if(!l.ai||!l.bridge.trim()||!l.voice.trim()||state.formatIndex>=4||row.motionOnly||row.presenter||Object.keys(p.pins||{}).some(k=>+k>=i))continue;
        l.add=true;
      }
      l.apply=true;changes++;
    }
    draw();q("[data-progress]").textContent=changes?"已勾选 "+changes+" 处，请核对后应用。":key==="bridge"?"没有可用的完整补镜建议。请先分析，或展开过渡镜头手动填写画面和旁白。":"没有可调整的镜头。";
  };
  q("[data-more]").onclick=()=>{start+=8;draw()};
  q("[data-back]").onclick=()=>{start-=8;draw()};
  q("[data-analyze]").onclick=async()=>{
    if(!valid())return toast("分镜已改变，请重开连戏导演","error");
    if(!confirm("将本组分镜文字和角色名发送至个人 ONE 分析，可能计费。保留手动编辑和已勾选项，不生成视频。继续？"))return;
    const first=start,last=end(),status=q("[data-progress]");
    q("[data-analyze]").disabled=true;status.textContent="正在分析镜 "+first+" – "+(last+1)+"…";
    try{
      const result=await api("/api/continuity",{method:"POST",body:{action:"seams",shots:source.slice(first-1,last+1).map((s,j)=>{
        const l=links[first-1+j];
        return {...s,seam:l?.mode&&(l.dirty||l.apply)&&l.out.trim()&&l.into.trim()?{mode:l.mode,out:l.out,into:l.into,actors:l.actors,space:l.space,axis:l.axis,camera:l.camera,...(l.beat?{beat:+l.beat}:{})}:s.seam};
      })}});
      if(!d.open||!valid())throw Error("分镜已改变，已忽略分析结果");
      result.links.forEach((r,j)=>{
        const i=first+j,l=links[i];
        if(!p.pins?.[i]&&!l.dirty&&!l.apply)Object.assign(l,r,{actors:l.actors||r.actors||"",space:l.space||r.space||"",ai:true});
      });
      draw();status.textContent="镜 "+first+" – "+(last+1)+" 分析完成，请勾选要采纳的建议。";
    }catch(e){status.textContent=e.message}
    finally{q("[data-analyze]").disabled=false}
  };
  draw();
}

async function visualReview(job,target,title){
  const can=state.permissions.includes("create"),main=target==="main",candidate=target.startsWith("take:");
  const dialog=assetDialog("画面一致性 · "+title,`
    <div class="desk-row"><button class="btn btn-sm" type="button" data-local34>重新本地检查</button>
    ${can?'<input class="input" aria-label="视觉模型" placeholder="ONE 视觉模型 ID，默认脚本模型" data-model34><button class="btn btn-sm" type="button" data-ai34>AI 逐段核对</button>':""}</div>
    <p class="hint">本地逐段检测黑场、静帧、亮度变化、镜序和参考图记录。AI 抽查每段首、中、尾画面，结合可用定妆快照核对人物、服饰、动作、轴线、场景和字幕。</p>
    <div role="status" data-status34></div><div data-report34></div>`,"完成",()=>{});
  dialog.classList.add("director-modal");
  const q=s=>dialog.querySelector(s),status=q("[data-status34]"),view=q("[data-report34]");
  let report,busy=false;
  const call=(action,batch=0)=>api("/api/videos/"+encodeURIComponent(job.id)+"/consistency",{
    method:"POST",body:{target,action,batch,revision:report?.revision,model:q("[data-model34]")?.value||undefined}
  });
  function draw(){
    const rows=report.local?.rows||[],checks=Object.values(report.ai||{}),results=new Map(checks.flatMap(x=>x.rows).map(x=>[x.position,x]));
    const flags=rows.filter(r=>r.flags.length||results.get(r.position)?.issue||results.get(r.position)?.fix);
    view.innerHTML=`<p>${esc(report.note)} <small>版本 ${esc(report.revision.slice(0,8))}</small></p>
      <strong>本地已查 ${rows.length}/${report.count} 段 · AI 已查 ${results.size}/${report.count} 段 · 待核对 ${flags.length} 段</strong>
      ${report.local?`<p class="hint">本地检查 ${formatDate(report.local.at)} · 共读取 ${rows.reduce((n,r)=>n+r.frames,0)} 帧</p>`:""}
      ${checks.map(x=>`<small>段 ${x.rows[0].position}–${x.rows.at(-1).position} · ${esc(x.model)} · ${x.portraits} 张角色快照 · ${formatDate(x.at)}</small><br>`).join("")}
      ${rows.map((r,i)=>{
        const ai=results.get(r.position),issues=[...r.flags,ai?.issue].filter(Boolean);
        const fix=ai?.fix||(/仅有背景/.test(issues.join(""))?"恢复本镜剧本中的演员、动作和场景，沿用原定妆图。":"");
        return `<article class="qc-row" data-issue="${!!issues.length||!!fix}">
        <div class="desk-row"><b>第 ${r.position} 段 ${r.source?"· 原镜 "+r.source:""}</b><small>${candidate?"":r.at.toFixed(2)+" 秒起 · "}${r.duration.toFixed(2)} 秒</small>
        <button class="btn btn-sm" type="button" data-grid34="${i}">对照首中尾</button><button class="btn btn-sm" type="button" data-play34="${i}">${i&&!candidate?"回看切点":"回看画面"}</button>
        ${can&&main&&(issues.length||fix)?`<button class="btn btn-sm" type="button" data-fix34="${i}">带建议去返修</button>`:""}</div>
        <p>${esc(issues.join(" · ")||(ai?"抽查未见异常":"本地未发现异常，人物外观待核对"))}</p>
        ${fix?`<small>建议 · ${esc(fix)}</small>`:""}<div data-player34></div></article>`;
      }).join("")}`;
  }
  async function run(mode){
    if(busy)return;
    busy=true;
    dialog.querySelectorAll("[data-ai34],[data-local34],[data-model34]").forEach(b=>b.disabled=true);
    try{
      if(!report){status.textContent="正在读取本版检查记录…";report=await call("read")}
      if(!dialog.open)return;
      if(mode==="local"||!report.local){
        status.textContent="正在本机解码检查各段画面，请稍候…";
        report=await call("local");
      }
      draw();status.textContent="";
      if(mode==="ai"){
        const batches=Array.from({length:report.total},(_,i)=>i);
        const missing=batches.filter(i=>!report.ai?.[i]);
        const plan=missing.length?missing:batches;
        if(!confirm("将向个人 ONE 发送本版分镜文字、画面抽帧和每批最多 4 张已保存的定妆图。共 "+plan.length+" 次视觉分析，可能计费。关闭窗口会停止后续批次。继续？"))return;
        for(const batch of plan){
          if(!dialog.open)return;
          status.textContent="正在检查第 "+(batch+1)+" / "+report.total+" 批，已完成批次会保存。";
          report=await call("ai",batch);
          draw();
        }
        status.textContent="本版检查完成。";
      }
    }catch(err){status.textContent=err.message+" 请关闭后重新打开以读取最新结果。"}
    finally{busy=false;dialog.querySelectorAll("[data-ai34],[data-local34],[data-model34]").forEach(b=>b.disabled=false)}
  }
  q("[data-local34]").onclick=()=>run("local");
  if(can)q("[data-ai34]").onclick=()=>run("ai");
  view.onclick=e=>{
    const b=e.target.closest("button");if(!b||busy)return;
    const index=Number(b.dataset.play34??b.dataset.fix34??b.dataset.grid34),r=report.local.rows[index];
    if(!r)return;
    if(b.hasAttribute("data-fix34")){
      if(job.segments[r.source-1]?.source==="background"&&!confirm("该镜头只有背景。若此前模型请求超时，请先核对任务和账单。重绘沿用原音轨，无声镜头需另行配音。进入编辑？"))return;
      const ai=Object.values(report.ai||{}).flatMap(x=>x.rows).find(x=>x.position===r.position);
      dialog.close();openSegmentEdit(job,r.source,"画面",ai?.fix||ai?.issue||"按原分镜恢复人物与场景，沿用角色图并衔接前后镜。");return;
    }
    const base="/api/videos/"+encodeURIComponent(job.id);
    const take=job.takes?.find(t=>target==="take:"+t.id);
    const url=main?job.videoUrl:candidate?base+"/post/"+r.source+(take?.index===r.source?"/take/"+take.id:"/clip"):
      base+(target.endsWith(".mp4")?"/versions/":"/delivery/")+target;
    view.querySelectorAll("video").forEach(v=>{v.pause();v.remove()});
    view.querySelectorAll(".grid34").forEach(v=>v.remove());
    if(b.hasAttribute("data-grid34")){
      const grid=document.createElement("div");grid.className="grid34";
      const edge=Math.min(.24,r.duration/4);
      for(const [label,offset] of [["开头",edge],["中间",r.duration/2],["结尾",r.duration-edge]]){
        const cell=document.createElement("div"),frame=document.createElement("video");
        frame.muted=true;frame.playsInline=true;frame.preload="metadata";
        frame.onloadedmetadata=()=>{frame.currentTime=Math.min(frame.duration-.01,r.at+offset)};
        frame.src=url+(url.includes("?")?"&":"?")+"review="+report.revision+"#t="+(r.at+offset).toFixed(3);
        cell.append(frame,label);grid.append(cell);
      }
      b.closest("article").querySelector("[data-player34]").append(grid);return;
    }
    const player=document.createElement("video");player.controls=true;player.playsInline=true;
    player.style.cssText="width:100%;max-height:42vh;background:#111";
    player.src=url+(url.includes("?")?"&":"?")+"review="+report.revision;
    const from=Math.max(0,r.at-Math.min(1.2,report.local.rows[index-1]?.duration||0));
    player.onloadedmetadata=()=>{player.currentTime=from;void player.play().catch(()=>{})};
    player.ontimeupdate=()=>{if(player.currentTime>=r.at+r.duration+.5)player.pause()};
    b.closest("article").querySelector("[data-player34]").append(player);
  };
  dialog.addEventListener("close",()=>view.querySelectorAll("video").forEach(v=>v.pause()));
  await run("read");
}

function productionControls(job){
  const box=document.getElementById("production35"),c=job.control;
  if(!box||!c||!state.permissions.includes("create"))return;
  if(job.state==="running"&&!c.closed){
    box.hidden=false;
    if(!box.querySelector("[data-pause35]")){
      box.innerHTML=`<div class="desk-row"><button type="button" class="btn btn-primary" data-pause35>暂停后续分镜</button><span role="status">已提交的镜头会继续完成，仍可能计费。</span></div>`;
      const button=box.querySelector("button"),notice=box.querySelector("span");
      button.onclick=async()=>{
        button.disabled=true;notice.textContent="正在请求暂停…";
        try{
          await api("/api/videos/"+job.id+"/pause",{method:"POST",body:{}});
          notice.textContent="已收到暂停请求，等待当前步骤结束。不会再提交下一镜。";
        }catch(err){button.disabled=false;notice.textContent=err.message+" 请刷新确认任务状态。"}
      };
    }
    if(c.step&&!c.requested&&!box.querySelector("button").disabled)box.querySelector("span").textContent="逐镜确认已开启，本镜完成后自动暂停。";
    if(c.requested){box.querySelector("button").disabled=true;box.querySelector("span").textContent="暂停请求已生效，正在等待当前步骤完成。"}
    return;
  }
  if(job.state!=="paused"){box.hidden=true;return}
  const rows=job.options?.script?.segments;
  if(!rows?.length)return;
  box.hidden=false;
  const key="production35:"+state.user?.id+":"+job.id+":"+c.revision;
  let draft={};
  try{draft=JSON.parse(localStorage.getItem(key)||"{}")||{}}catch{}
  const ready=new Set(c.ready);
  box.innerHTML=`<strong>已暂停 · 已生成 ${ready.size} 镜</strong>
    <p class="hint">先预览原始镜头。已完成的镜头默认保留，勾选重做或填写调整要求后才会重新计费。仅调整画面，保留原剧本、角色绑定与配音。复用试片保持不变。</p>
    <div class="pause-shots">${rows.map((s,i)=>{
      const n=i+1,done=ready.has(n),reuse=job.options.reuse?.[i],note=draft[n]?.note??c.changes[n]?.note??"";
      return `<details data-shot35="${n}" ${draft[n]||n===c.ready.at(-1)?"open":""}><summary>镜 ${n} · ${reuse?"复用试片":done?"已生成":"待生成"} · ${esc((s.shot||s.narration||"").slice(0,42))}</summary>
      <p>${esc([s.scene,s.shot,s.narration].filter(Boolean).join(" · "))}</p>
      ${done?`<video controls playsinline preload="none" src="/api/videos/${attr(job.id)}/footage/${n}?v=${c.revision}"></video>
      <label><input type="checkbox" ${draft[n]?.redo?"checked":""}> 重新生成镜 ${n}</label>`:""}
      ${reuse?"":`<textarea class="textarea" maxlength="600" aria-label="镜 ${n} 画面调整" placeholder="例如，人物保持原服饰，改为侧面跟拍，延续上一镜动作">${esc(note)}</textarea>`}</details>`;
    }).join("")}</div>
    <p role="status"></p><div class="desk-row"><button class="btn" type="button" data-step35>只生成一镜再暂停</button><button type="button" class="btn btn-primary" data-all35>继续制作</button></div>`;
  const status=box.querySelector("[role=status]"),step=box.querySelector("[data-step35]"),all=box.querySelector("[data-all35]");
  function collect(){
    const changes=[],todo=[];
    for(const el of box.querySelectorAll("[data-shot35]")){
      const index=+el.dataset.shot35,field=el.querySelector("textarea");
      if(!field)continue;
      const note=field.value.trim(),redo=!!el.querySelector("input")?.checked;
      if(redo||!ready.has(index)&&note!==(c.changes[index]?.note||""))changes.push({index,note,redo});
      if(redo||!ready.has(index))todo.push(index);
    }
    return {changes,todo};
  }
  function refresh(){
    const {changes,todo}=collect();
    const redo=changes.filter(x=>x.redo).length;
    status.textContent="保留 "+(ready.size-redo)+" 镜 · 重做 "+redo+" 镜 · 待生成 "+(todo.length-redo)+" 镜";
    step.hidden=!todo.length;
    step.textContent="只生成镜 "+(todo[0]||"")+" 再暂停";
    all.textContent=todo.length?"继续制作剩余 "+todo.length+" 镜":"确认并合成";
    try{localStorage.setItem(key,JSON.stringify(Object.fromEntries(changes.map(x=>[x.index,x]))))}catch{status.textContent+=" · 当前浏览器无法暂存修改"}
  }
  box.oninput=e=>{
    const el=e.target.closest("[data-shot35]");if(!el)return;
    const checkbox=el.querySelector("input"),field=el.querySelector("textarea");
    if(checkbox&&e.target===field)checkbox.checked=field.value.trim()!==(c.changes[el.dataset.shot35]?.note||"");
    if(checkbox&&e.target===checkbox&&!checkbox.checked)field.value=c.changes[el.dataset.shot35]?.note||"";
    refresh();
  };
  async function proceed(single){
    const {changes,todo}=collect();
    const list=single?todo.slice(0,1):todo;
    if(!confirm((list.length?"将按顺序生成镜 "+list.join("、")+"，模型调用可能计费。":"已完成镜头将直接用于合成。")+(single?"生成一镜后再次暂停。":"后续口型同步等步骤可能计费。")+"确认继续？"))return;
    const inputs=box.querySelectorAll("button,input,textarea");
    inputs.forEach(el=>el.disabled=true);
    try{
      await api("/api/videos/"+job.id+"/continue",{method:"POST",body:{revision:c.revision,step:single,changes}});
      try{localStorage.removeItem(key)}catch{}
      if(box.isConnected)await renderJob(job.id);
    }catch(err){inputs.forEach(el=>el.disabled=false);status.textContent=err.message+" 请刷新核对后再继续。"}
  }
  step.onclick=()=>proceed(true);all.onclick=()=>proceed(false);refresh();
}
