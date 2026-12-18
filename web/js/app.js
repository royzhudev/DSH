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
  succeeded: "已完成",
  failed: "失败",
};

const STATUS_CLASS = {
  queued: "pill-soft",
  running: "pill-info",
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
  editTimer: null,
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
  document.title = `${title} · 融策 AI STUDIO 3.1`;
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
  if (state.editTimer) {
    clearInterval(state.editTimer);
    state.editTimer = null;
  }
}

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, "");
  const parts = raw.split("/").filter(Boolean);
  if (parts[0] === "jobs" && parts[1]) return { name: "job", id: parts[1] };
  if (["operations","projects", "jobs", "cast", "materials", "publish", "settings", "account"].includes(parts[0])) return { name: parts[0] };
  return { name: "create" };
}

async function render() {
  clearPoll();
  view.oninput = null;
  view.onchange = null;
  if (!state.user) return;
  const route = parseRoute();
  state.route = route;
  if(route.name==="operations"&&state.user.role!=="admin"){location.hash="#/create";return}
  const menu = route.name==="operations"?"settings":["projects","job"].includes(route.name) ? "jobs" : route.name;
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
  try {
    if (route.name === "create") await renderCreate();
    else if (route.name === "projects") await renderProjects();
    else if (route.name === "jobs") await renderJobs();
    else if (route.name === "job") await renderJob(route.id);
    else if (route.name === "cast") await renderCast();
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
      <span class="brand-text"><strong>融策 AI STUDIO 3.1</strong><small>AI VIDEO STUDIO</small></span>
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
    link.hidden = !state.permissions.includes(link.dataset.nav==="projects"?"jobs":link.dataset.nav);
  }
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
  Object.assign(state,{formatIndex:undefined,scriptPreview:null,scriptChat:null,createTopic:"",createStory:"",castIds:null,cast:[],job:null,jobs:[],createDialogue:false,previewStale:false});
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
  const active = jobs.filter((job) => job.state === "queued" || job.state === "running").length;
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
  if (pill) {
    pill.textContent = `${script.provider === "offline" ? "离线模板" : script.provider} · ${script.segments.length} 段`;
    pill.className = "pill pill-brand";
  }
  body.innerHTML = `<div class="script-preview">
    <p class="preview-edit-hint">${icon("wand", 14)} 下面的标题、摘要、旁白/台词、场景、镜头和关键词都可以直接点击修改；开始生成视频会按修改后的脚本执行。</p>
    <details class="guide-extra"><summary>画面估价与预算（可选）</summary><div class="estimate-strip"><label>画面估算单价（元/秒） <input class="input" type="number" min="0" step="0.01" id="shot-price" placeholder="按渠道填写" value="${attr(data.price??'')}"></label>
      <label>画面预算（元） <input class="input" type="number" min="0" id="shot-budget" placeholder="可选" value="${attr(data.budget??'')}"></label>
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
  bindDirector(body.querySelector("#director-tools"));
  body.querySelector("#board-bar").onclick=e=>{
    const button=e.target.closest("[data-frame]");
    if(button)body.querySelectorAll(".script-segment")[Number(button.dataset.frame)]?.scrollIntoView({block:"center"});
  };
  refreshPreviewDurations();
  for(const [key,id] of [["price","shot-price"],["budget","shot-budget"]]){
    const field=document.getElementById(id);
    field.oninput=()=>{data[key]=field.value;refreshPreviewDurations()};
  }
  body.querySelectorAll("[data-clip-action]").forEach(button=>button.onclick=()=>{
    const i=Number(button.closest(".script-segment").dataset.seg), list=script.segments;
    const action=Number(button.dataset.clipAction);
    if(action<2){
      const j=i+(action===0?-1:1);
      if(!list[j])return;
      [list[i],list[j]]=[list[j],list[i]];
    }else if(action===2){
      if(list.length>=120)return toast("每次最多 120 镜","error");
      list.splice(i+1,0,structuredClone(list[i]));
    }else{
      if(list.length<=1||!confirm("删除第 "+(i+1)+" 镜？"))return;
      list.splice(i,1);
    }
    list.forEach((shot,index)=>shot.id=index+1);
    data.edited=true;
    renderPreview(data);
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
    preview.topic !== values.topic || (preview.story??"")!==values.story ||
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
  preview.edited = true;
  const bar=document.getElementById("board-bar");
  if(bar)bar.innerHTML=boardStrip(preview.script);
  refreshPreviewDurations();
}

const NORMAL_SPEECH_CHARS_PER_SEC = 4.2;

/** 和 src/script/duration.ts 保持同一套正常语速估算，编辑台词后即时刷新。 */
function estimatePreviewSegmentDuration(segment) {
  if(segment.motionOnly&&segment.durationHintSec)return segment.durationHintSec;
  const text = (segment.lines?.length ? segment.lines.map((line) => line.text).join(" ") : segment.narration) ?? "";
  const chars = text.replace(/[\s，。！？、；：,.!?;:"'“”‘’（）()【】《》〈〉…—~\-]/g, "").length;
  const sentences = (text.match(/[。！？!?；;]/g) ?? []).length;
  const pauses = Math.min(3, Math.max(0, sentences - 1) * 0.18) + 0.2;
  const turns = segment.lines?.length ? Math.max(0, segment.lines.length - 1) : 0;
  return Math.round((Math.max(1.5, chars / NORMAL_SPEECH_CHARS_PER_SEC + pauses) + turns * 0.14) * 10) / 10;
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
  if(cost){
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
  setPage("创作", "开始创作");
  const settings = await ensureSettings();
  let cast = [];
  let castDenied = false;
  try {
    cast = (await api("/api/cast")).cast ?? [];
  } catch (error) {
    // 没有角色库权限时仍然可以创作，服务端会使用全部角色设定。
    castDenied = error.status === 403;
  }
  if (state.route.name !== "create") return;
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

  if(state.route.name!=="create")return;
  view.innerHTML = `
    <div class="creation-guide">
      <nav class="creation-steps" aria-label="创作步骤">
        ${["选视频类型","写内容","确认分镜并生成"].map((name,i)=>`<button type="button" data-go="${i+1}"><b>${i+1}</b>${name}</button>`).join("")}
      </nav>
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
      <section id="choose-format">
        <div class="format-grid">${formats().map((f,i)=>`<button type="button" class="format-choice" data-format="${i}">
          <span class="format-icon">${icon(f.icon,28)}</span>
          <strong>${f.name}</strong><span>${f.desc}</span><small>${["上传参考视频","视频 + 角色照","角色照 + 口播稿"][i-4]||f.time+" 秒起步"} ${icon("arrow-right",16)}</small></button>`).join("")}</div>
        <p class="guide-return">已经开始制作？ <a href="#/projects">继续剧集项目</a> · <a href="#/jobs">查看任务与成片</a></p>
      </section>
      <section class="card form-card" hidden>
        <div class="card-body">
          <div id="mode-inputs" hidden></div>
          <div class="guide-example"><span></span><button type="button" class="btn btn-sm" id="try-example">填入示例</button></div>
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
            <textarea class="textarea" id="story" maxlength="6000" rows="5" placeholder="粘贴剧本或故事大纲，例如：
林小满在老城区开了一家钟表店，某天一位客人送来一块旧怀表……">${esc(state.createStory)}</textarea>
            <div class="hint-row"><span>已有脚本？每行写一个镜头，可直接按行拆镜</span><span id="story-count">${state.createStory.length} / 6000</span></div>
          </div>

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
            <button class="btn btn-ghost" type="button" data-go="1">上一步</button>
            <button class="btn" id="restart-analysis" type="button" hidden>重新拆镜</button>
            <button class="btn btn-primary" id="reference-run" type="button" hidden></button>
            <button class="btn btn-ghost" id="line-board" type="button">按行拆镜</button>
            <button class="btn btn-primary" id="preview-btn" type="button">生成分镜 ${icon("arrow-right",16)}</button>
          </div>
        </div>
      </section>
      <section id="review-step" hidden>
      <section id="simple-review" class="card" hidden></section>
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
        <button class="btn btn-primary" id="create-btn" type="button">${icon("play",16)} 开始生成视频</button>
      </footer>
      </section>
    </div>`;

  if (state.scriptPreview) renderPreview(state.scriptPreview);

  bindSeries();
  bindGuide(settings);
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

  document.getElementById("line-board").onclick=()=>{
    const values=readCreateForm();
    const lines=(values.story||"").split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    if(!values.topic||!lines.length)return toast("请填写主题和剧本，每行一个镜头","error");
    if(lines.length>120||lines.some(line=>line.length>800))return toast("最多 120 镜，每行最多 800 字","error");
    if(state.scriptPreview?.savingFrame)return toast("请等待首帧上传完成","error");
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
    state.scriptPreview={leadId,reference,topic:values.topic,story:values.story,visualStyle:values.visualStyle,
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
    const data = await api("/api/scripts/generate", {
      method: "POST",
      body: {
        topic: values.topic,
        story: values.story || undefined,
        castIds: values.castIds,
        ...(values.durationAuto ? { durationMode: "auto" } : { targetDurationSec: values.targetDurationSec }),
        ...(values.segmentsAuto ? { segmentsMode: "auto" } : { maxSegments: values.maxSegments }),
        visualStyle: values.visualStyle,
        ...(values.dialogue ? { dialogue: true } : {}),
      },
    });
    if(!button.isConnected||state.formatIndex!==originalFormat||JSON.stringify(values)!==JSON.stringify(readCreateForm()))return toast("内容已变更，请重新生成分镜","error");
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

async function createVideo() {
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
  const speechMode=state.formatIndex===5?"motion":document.getElementById("speech-mode")?.value;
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
    if(values.videoGenEnabled && preview.budget && (!(Number(preview.price)>0) || preview.cost>Number(preview.budget))){
      toast("请填写画面单价并确认估算未超过预算","error");return;
    }
    body.script = state.scriptPreview.script;
    const missing=body.script.segments.find(s=>s.boardCastId&&values.castIds&&!values.castIds.includes(s.boardCastId));
    if(missing)return toast("请重新勾选镜 "+missing.id+" 的参考角色，或更换分镜图","error");
  }
  if(special){
    if(!values.videoGenEnabled){document.getElementById("quick-key")?.focus();return toast("请先连接 ONE 视频模型","error")}
    if(!body.script?.segments.length)return toast("请先确认内容","error");
    if(speechMode==="motion"){
      body.subtitlesEnabled=false;
      if(body.script.segments.some(s=>!s.shot?.trim()||!s.boardCastId))return toast("请为每个动作保留人物照片和动作描述","error");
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
  if(values.videoGenEnabled && !confirm("将使用 "+(body.videoModel||settings.videoGen.model)+" 生成最多 "+(body.script?.segments.length??values.maxSegments??AUTO_SEGMENTS_MAX)+" 段视频。"+(special&&speechMode==="voice"?"另调用 ONE 独立配音。":"")+"费用由你的 ONE 账号承担，继续吗？"))return;
  const button = document.getElementById("create-btn");
  if(button.disabled)return;
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span> 正在检查并创建…`;
  try {
    const job = await api("/api/videos", { method: "POST", body });
    toast("任务已创建，正在生成", "success");
    location.hash = `#/jobs/${job.id}`;
  } catch (error) {
    toast(error.message, "error");
    button.disabled = false;
    button.innerHTML = `${icon("play", 16)} 开始生成视频`;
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
        <span class="job-topic">${esc(job.topic)}</span>
        ${statusBadge(job.state)}
      </div>
      <div class="job-meta-row">
        <span>${formatDate(job.createdAt)}</span>
        ${job.durationSec ? `<span>${formatDuration(job.durationSec)}</span>` : ""}
        <span>${esc(job.progress?.message ?? "")}</span>
      </div>
      <div class="progress mt-8"><div class="progress-bar ${barClass}" style="width:${percent}%"></div></div>
    </div>
    <span class="job-card-side">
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
  const active = jobs.some((job) => job.state === "queued" || job.state === "running");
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
    <div class="mt-16" id="job-list">${jobListHtml(jobs)}</div>`;

  document.getElementById("refresh-jobs").addEventListener("click", () => {
    void refreshJobList();
  });
  if (active) {
    state.pollTimer = setInterval(() => {
      void refreshJobList();
    }, 3000);
  }
}

async function refreshJobList() {
  try {
    const data = await api("/api/videos");
    const jobs = data.jobs ?? [];
    state.jobs = jobs;
    updateJobBadge(jobs);
    const list = document.getElementById("job-list");
    if (list) list.innerHTML = jobListHtml(jobs);
    const count = document.getElementById("job-count");
    if (count) {
      const active = jobs.some((job) => job.state === "queued" || job.state === "running");
      count.textContent = `共 ${jobs.length} 个任务${active ? " · 有任务正在生成" : ""}`;
      if (!active) clearPoll();
    }
  } catch (error) {
    clearPoll();
    toast(error.message, "error");
  }
}

function progressBarHtml(job) {
  const percent = job.state === "succeeded" ? 100 : Number(job.progress?.percent) || 0;
  const barClass = job.state === "succeeded" ? "done" : job.state === "failed" ? "failed" : "";
  return `<div class="progress"><div class="progress-bar ${barClass}" id="job-progress-bar" style="width:${percent}%"></div></div>`;
}

function stagesHtml(job) {
  const current = STAGE_INDEX[job.progress?.stage] ?? 0;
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
  if (edit.status === "running") {
    return `<div class="segment-edit-status running" id="segment-edit-status">${icon("wand", 15)}<span>正在重绘分镜 ${esc(edit.segmentIndex)}：${esc(summary)}。完成后成片和播放器会自动刷新，请不要关闭页面。</span></div>`;
  }
  if (edit.status === "failed") {
    return `<div class="segment-edit-status failed" id="segment-edit-status">${icon("alert", 15)}<span>分镜 ${esc(edit.segmentIndex)} 重绘失败：${esc(edit.error ?? "未知错误")}。可以修改描述后重试。</span></div>`;
  }
  return `<div class="segment-edit-status" id="segment-edit-status">${icon("check", 15)}<span>分镜 ${esc(edit.segmentIndex)} 已按新提示词重绘：${esc(summary)}。成片已重新拼接，原台词音轨保持不变。</span></div>`;
}

function segmentEditDialogHtml() {
  return `<dialog class="user-dialog" id="segment-edit-dialog">
    <form id="segment-edit-form" novalidate>
      <div class="dialog-head">
        <div>
          <div class="card-title">编辑分镜</div>
          <div class="card-sub" id="segment-edit-sub">修改画面提示词、景别与运镜，画面模型只重绘这一镜</div>
        </div>
        <button class="icon-btn" type="button" id="close-segment-edit-dialog" aria-label="关闭">${icon("x", 16)}</button>
      </div>
      <div class="dialog-body">
        <input type="hidden" id="segment-edit-index" value="" />
        <div class="field">
          <label for="segment-edit-shot-prompt">画面提示词</label>
          <textarea class="textarea" id="segment-edit-shot-prompt" rows="6" maxlength="1500" placeholder="描述这一镜的场景、人物动作、构图、光线和风格"></textarea>
          <span class="hint">生成时实际使用的提示词；可改场景、人物、道具、光线与画风。</span>
        </div>
        <div class="field">
          <label for="segment-edit-shot">景别与运镜</label>
          <input class="input" id="segment-edit-shot" maxlength="300" placeholder="例如：中景，缓慢推镜" />
        </div>
        <div class="field">
          <label for="segment-edit-prompt">补充修改要求 <span class="optional">可选</span></label>
          <textarea class="textarea" id="segment-edit-prompt" rows="3" maxlength="1000" placeholder="例如：把男生手里的纸杯换成红色礼盒；保持人物、动作和镜头不变"></textarea>
          <span class="hint">写清「改什么、保留什么」效果更稳；单镜需 2–10 秒。</span>
        </div>
        <p class="hint" id="segment-edit-subtitle"></p>
        <div class="settings-note">${icon("info", 16)}<span>编辑只改画面，原分镜的台词音轨和字幕时间轴会保留；成片会自动重新拼接。光影或文字区域改动过大时可能出现轻微伪影。模型处理通常需要几分钟，请留在本页等待。</span></div>
        <div class="dialog-error" id="segment-edit-error" hidden></div>
      </div>
      <div class="dialog-actions">
        <button class="btn btn-ghost" type="button" id="cancel-segment-edit">取消</button>
        <button class="btn btn-primary" type="submit" id="save-segment-edit">${icon("wand", 15)} 开始重绘</button>
      </div>
    </form>
  </dialog>`;
}

function scriptSectionHtml(job) {
  if (!job.segments?.length) return "";
  const cast = job.cast ?? [];
  // 局部修改依赖百炼视频编辑模型；Seedance 聚合渠道下按钮不可用，避免点了才报错。
  const videoChannel = state.settings?.videoGenChannels?.find(
    (item) => item.channel === state.settings?.videoGen?.channel,
  );
  const videoRegenReady =
    state.settings?.videoGen?.provider === "http" && Boolean(state.settings?.videoGen?.apiKeySet);
  const videoEditReady =
    videoRegenReady || Boolean(videoChannel?.editSupported && state.settings?.videoGen?.apiKeySet);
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
                ${
                  (segment.cast ?? []).length
                    ? `<div class="keywords">${segment.cast.map((item) => `<span class="tag tag-brand">${esc(item.name)}</span>`).join("")}</div>`
                    : ""
                }
                <div class="keywords">${(segment.keywords ?? []).map((keyword) => `<span class="tag">${esc(keyword)}</span>`).join("")}</div>
              </div>
              <div class="visual">
                <strong>画面来源</strong>
                ${esc(visual)}
                ${segment.edited ? `<div><span class="pill pill-brand">已重绘</span></div>` : ""}
                <div class="material-meta">${formatDuration(segment.durationSec)}</div>
                ${
                  job.state === "succeeded" && segment.renderedFile && videoEditReady
                    ? `<button class="btn btn-ghost btn-sm segment-edit-btn mt-8" type="button" data-seg="${esc(segment.index)}" ${job.edit?.status === "running" ? "disabled" : ""}>${icon("wand", 14)} 编辑分镜</button>`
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

function jobErrorHtml(job) {
  if (!job.error) return "";
  const stage = job.errorStage ? STAGE_LABEL[job.errorStage] : "";
  return `<div class="error-box mt-12">
    ${stage ? `<strong>失败于：${esc(stage)}</strong><br />` : ""}
    ${esc(job.error)}
  </div>`;
}

function renderJobView() {
  const job = state.job;
  if (!job) return;
  const succeeded = job.state === "succeeded";
  const placeholderIcon = job.state === "failed" ? icon("alert", 34) : "";
  const player = succeeded && job.videoUrl
    ? `<div class="video-frame"><video controls playsinline preload="auto" ${job.posterUrl ? `poster="${attr(job.posterUrl)}"` : ""} src="${attr(job.videoUrl)}"></video></div>`
    : `<div class="video-frame"><div class="video-placeholder">
        ${job.state === "failed" ? placeholderIcon : `<span class="spinner"></span>`}
        <strong>${job.state === "failed" ? "生成失败" : STATUS_TEXT[job.state] ?? "处理中"}</strong>
        ${job.state==="failed" ? '<button class="btn primary" id="resume-production">核对并继续制作</button>' : ''}
        <p id="job-placeholder-message">${esc(job.progress?.message ?? "")}</p>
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
    <a class="back-link" href="#/jobs">${icon("arrow-left", 14)} 返回任务列表</a>
    <div class="job-layout">
      <section class="card player-card">
        ${player}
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
    ${succeeded ? '<section class="card series-panel" id="quality"></section><section class="card" id="cut-workspace"></section>' : ""}
    ${scriptSectionHtml(job)}
    ${succeeded ? bgmCardHtml(job) : ""}
    ${succeeded ? segmentEditDialogHtml() : ""}`;

  if(succeeded){bindCut(job);bindQuality(job)}
  document.querySelectorAll(".segment-edit-btn").forEach((button) => {
    button.addEventListener("click", () => {
      openSegmentEdit(job, Number(button.dataset.seg));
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

function openSegmentEdit(job, index) {
  const segment = job.segments?.find((item) => Number(item.index) === index);
  const dialog = document.getElementById("segment-edit-dialog");
  if (!segment || !dialog) return;
  document.getElementById("segment-edit-index").value = String(index);
  document.getElementById("segment-edit-prompt").value = "";
  const shotPrompt = document.getElementById("segment-edit-shot-prompt");
  if (shotPrompt) shotPrompt.value = segment.shotPrompt ?? "";
  const shot = document.getElementById("segment-edit-shot");
  if (shot) shot.value = segment.shot ?? "";
  const sub = document.getElementById("segment-edit-sub");
  if (sub) sub.textContent = `分镜 ${index} · ${segment.narration || "无旁白"}`;
  const subtitle = document.getElementById("segment-edit-subtitle");
  if (subtitle) subtitle.textContent = `字幕/配音：${segment.narration || "无"}（已烧录，重绘时保留）`;
  const error = document.getElementById("segment-edit-error");
  if (error) error.hidden = true;
  dialog.showModal();
  document.getElementById("segment-edit-prompt")?.focus();
}

function closeSegmentEdit() {
  document.getElementById("segment-edit-dialog")?.close();
}

async function submitSegmentEdit(job) {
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
  const prompt = [
    extra,
    shotPrompt ? `画面提示词：${shotPrompt}` : "",
    shot ? `景别与运镜：${shot}` : "",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);
  const button = document.getElementById("save-segment-edit");
  if (button) {
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> 提交中…`;
  }
  try {
    const updated = await api(`/api/videos/${job.id}/edit`, {
      method: "POST",
      body: {
        segmentIndex: index,
        prompt,
        ...(shotPrompt ? { shotPrompt } : {}),
        ...(shot ? { shot } : {}),
      },
    });
    state.job = updated;
    closeSegmentEdit();
    renderJobView();
    startEditPolling(job.id);
    toast("已提交重绘，正在处理这一镜", "success");
  } catch (err) {
    if (error) {
      error.textContent = err.message;
      error.hidden = false;
    }
    if (button) {
      button.disabled = false;
      button.innerHTML = `${icon("wand", 15)} 开始重绘`;
    }
  }
}

function startEditPolling(id) {
  if (state.editTimer) clearInterval(state.editTimer);
  state.editTimer = setInterval(() => {
    void pollEdit(id);
  }, 2500);
}

async function pollEdit(id) {
  try {
    const job = await api(`/api/videos/${id}`);
    if (state.route.name !== "job" || state.route.id !== id) {
      clearInterval(state.editTimer);
      state.editTimer = null;
      return;
    }
    state.job = job;
    if (job.edit?.status === "running") {
      const status = document.getElementById("segment-edit-status");
      if (status) {
        status.innerHTML = `${icon("wand", 15)}<span>正在重绘分镜 ${esc(job.edit.segmentIndex)}：${esc((job.edit.shotPrompt ?? job.edit.prompt).slice(0, 80))}。完成后成片和播放器会自动刷新，请不要关闭页面。</span>`;
      }
      return;
    }
    clearInterval(state.editTimer);
    state.editTimer = null;
    renderJobView();
    void refreshJobBadge();
    if (job.edit?.status === "succeeded") toast("重绘完成，成片已重新拼接", "success");
    else if (job.edit?.status === "failed") toast(job.edit.error || "重绘失败", "error");
  } catch (err) {
    clearInterval(state.editTimer);
    state.editTimer = null;
    toast(err.message, "error");
  }
}

document.addEventListener("click",async event=>{
  const button=event.target.closest?.("#resume-production");
  if(!button||button.disabled||!state.job)return;
  const id=state.job.id;
  if(!confirm("继续使用原脚本，复用已保存的视频，已提交的镜头只查询原任务。未生成的画面、配音和口型同步可能产生费用。确认继续？"))return;
  button.disabled=true;
  try{
    await api(`/api/videos/${id}/resume`,{method:"POST",body:{}});
    if(state.route.id===id) await renderJob(id);
  }catch(e){toast(e.message,"error");button.disabled=false;}
});
async function renderJob(id) {
  setPage("任务", "任务详情");
  view.innerHTML = loadingView("正在读取任务…");
  const [job, publishData, douyin] = await Promise.all([
    api(`/api/videos/${id}`),
    api(`/api/videos/${id}/publish`).catch(() => ({ publishes: [] })),
    api("/api/douyin/status").catch(() => null),
  ]);
  if (state.route.name !== "job" || state.route.id !== id) return;
  state.job = job;
  state.publishes = publishData.publishes ?? [];
  state.douyin = douyin;
  renderJobView();
  if (job.state === "queued" || job.state === "running") {
    state.pollTimer = setInterval(() => {
      void pollJob(id);
    }, 1500);
  }
}

function updateJobProgress(job) {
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

async function pollJob(id) {
  try {
    const job = await api(`/api/videos/${id}`);
    if (state.route.name !== "job" || state.route.id !== id) {
      clearPoll();
      return;
    }
    state.job = job;
    if (job.state === "succeeded" || job.state === "failed") {
      clearPoll();
      const publishData = await api(`/api/videos/${id}/publish`).catch(() => ({ publishes: [] }));
      state.publishes = publishData.publishes ?? [];
      renderJobView();
      void refreshJobBadge();
      if (job.state === "succeeded") toast("成片已生成，可以播放或发布", "success");
      else toast(job.error || "任务失败", "error");
      return;
    }
    updateJobProgress(job);
  } catch (error) {
    clearPoll();
    toast(error.message, "error");
  }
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
            <span class="hint">One API Lumi / AIRONGCE 只能读取公网图片（AIRONGCE 必须是 HTTPS）。通过公网域名/IP 访问本控制台时会自动使用当前地址，一般不用填；填了则优先使用这里配置的地址。仅本机访问且留空时，含参考图的镜头会按纯文字生成。</span>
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
  document.getElementById("new-video-btn")?.addEventListener("click",e=>{
    e.preventDefault();
    if((state.createTopic||state.createStory||state.scriptPreview)&&!confirm("新建视频将清空当前创作草稿，继续吗？"))return;
    Object.assign(state,{formatIndex:undefined,scriptPreview:null,scriptChat:null,createTopic:"",createStory:"",castIds:null,createDialogue:false,previewStale:false});
    if(location.hash==="#/create")void render();else location.hash="#/create";
  });
  // 预览编辑用文档级委托：预览区域会被重新渲染，绑在旧容器上的监听会丢。
  document.addEventListener("input", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) && !(input instanceof HTMLTextAreaElement)) return;
    if (input.dataset.preview && input.closest("#preview-body")) updatePreviewFromInput(input);
  });
  window.addEventListener("hashchange", () => {
    if (state.user) void render();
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
    byId("series-bible").value=r.bible;byId("series-ending").value=next?"":r.ending;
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

function bindCut(job){
  const root=document.getElementById("cut-workspace");
  if(!root)return;
  const base="/api/videos/"+job.id+"/versions";
  const segments=job.segments||[];
  const initial=()=>segments.map((s,index)=>({index,start:0,end:s.durationSec,volume:1}));
  let audio=[],captions=[],history=[],future=[],playback="";
  let clips=initial(),music=job.bgm?.volume??0,versions=[];
  const editable=segments.length&&segments.every(s=>s.renderedFile);
  function draw(){
    root.innerHTML=`<div class="card-body"><div class="studio-row"><strong>剪辑与版本</strong>
      <span class="hint">独立导出，原片保留。字幕跟随已渲染镜头。</span></div>
      ${editable?`<div class="track-panel">
      <div class="studio-row"><strong>多轨时间轴</strong>
      <button data-cut="undo" class="btn btn-sm" ${history.length?"":"disabled"}>撤销</button>
      <button data-cut="redo" class="btn btn-sm" ${future.length?"":"disabled"}>重做</button>
      <button data-cut="caption" class="btn btn-sm">＋ 字幕</button>
      <label class="btn btn-sm">＋ 配音 / 音效<input type="file" accept="audio/*" hidden id="track-file"></label>
      <button data-cut="save" class="btn btn-sm">保存草稿</button>
      <button data-cut="load" class="btn btn-sm">载入草稿</button></div>
      <div class="cut-ruler"></div><div class="track-bars"></div>
      <div class="track-edit">${audio.map((t,i)=>trackEditor(t,i,"audio")).join("")}${captions.map((t,i)=>trackEditor(t,i,"captions")).join("")}</div></div><div class="cut-table">
      ${clips.map((c,i)=>`<div class="cut-row" data-pos="${i}">
      <button class="btn btn-ghost" data-cut="seek">▶ 镜 ${c.index+1}</button>
      <span class="truncate">${esc(segments[c.index].narration)}</span>
      <label>入点 <input type="number" min="0" step="0.1" data-prop="start" value="${c.start}"></label>
      <label>出点 <input type="number" min="0" step="0.1" data-prop="end" value="${c.end}"></label>
      <label>原声 <input type="range" min="0" max="2" step="0.05" data-prop="volume" value="${c.volume}"></label>
      <span><button class="btn btn-sm" data-cut="split">分割</button><button class="btn btn-sm" data-cut="up">上移</button><button class="btn btn-sm" data-cut="down">下移</button>
      <button class="btn btn-sm" data-cut="drop">移除</button></span></div>`).join("")}</div>
      <div class="studio-row">${job.bgm?`<label>背景音乐 · ${esc(job.bgm.name)} <input id="mix-gain" type="range" min="0" max="1" step=".01" value="${music}"></label>`:""}
      <button data-cut="reset" class="btn btn-ghost">重置剪辑</button>
      <button data-cut="export" class="btn btn-primary">导出新版本</button><span id="cut-time"></span></div>`:'<p>当前任务无可用分镜文件。</p>'}
      <div id="version-player"></div><div id="version-links"></div></div>`;
    ruler();links();
    const field=root.querySelector("#track-file");
    if(field)field.onchange=async()=>{
      if(!field.files[0]||audio.length>=16)return;
      try{
        field.disabled=true;
        const a=await uploadBgmFile(field.files[0]);
        remember();audio.push({id:a.id,name:a.name,start:0,end:duration(),offset:0,volume:.65});draw();
      }catch(err){toast(err.message,"error")}finally{field.disabled=false}
    };
  }
  const duration=()=>Number(clips.reduce((n,c)=>n+c.end-c.start,0).toFixed(3));
  const snapshot=()=>structuredClone({clips,audio,captions,music});
  const restore=o=>{clips=structuredClone(o.clips);audio=structuredClone(o.audio||[]);captions=structuredClone(o.captions||[]);music=o.music};
  function remember(){history.push(snapshot());if(history.length>50)history.shift();future=[]}
  const draftKey="cut3:"+state.user.id+":"+job.id;
  function ruler(){
    if(!editable)return;
    const rail=root.querySelector(".cut-ruler");rail.replaceChildren();
    let length=0;
    let drag;
    for(const [position,c] of clips.entries()){
      const block=document.createElement("span");
      block.textContent=String(c.index+1);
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
      const t=[...audio,...captions][Number(b.dataset.lane)],x=e.clientX,origin=t.start,len=t.end-t.start,w=b.parentElement.clientWidth;
      remember();b.setPointerCapture(e.pointerId);
      b.onpointermove=ev=>{
        t.start=Math.max(0,Math.min(length-len,origin+(ev.clientX-x)*length/w));
        t.start=Number(t.start.toFixed(2));t.end=Number((t.start+len).toFixed(2));b.style.left=100*t.start/length+"%";
      };
      b.onlostpointercapture=()=>draw();
    });
    root.querySelector("#cut-time").textContent="预计 "+length.toFixed(1)+" 秒";
  }
  function links(){
    root.querySelector("#version-player").innerHTML=playback?`<h4>已导出版本预览</h4><video controls playsinline preload="metadata" style="background:#151c31;border-radius:14px;width:100%;max-height:60vh" src="${base}/${attr(playback)}"></video>`:"";
    root.querySelector("#version-links").innerHTML=versions.map((r,i)=>`<div class="studio-row">
      <strong>${r.edit?"剪辑版":"修改前原片"}</strong>${new Date(Number(r.name.split("-")[0])).toLocaleString()}
      <button class="btn btn-sm" data-cut="preview" data-id="${i}">回放此版</button>
      <a class="btn btn-sm" href="${base}/${attr(r.name)}" download>下载 MP4</a>
      ${r.edit&&editable?'<button class="btn btn-sm" data-cut="restore" data-id="'+i+'">载入剪辑参数</button>':""}</div>`).join("");
  }
  root.onfocusin=e=>{if(e.target.matches("input:not([type=file])"))remember()};
  root.oninput=e=>{
    const line=e.target.closest("[data-track]");
    if(line){
      const t=(line.dataset.track==="audio"?audio:captions)[Number(line.dataset.n)];
      t[e.target.name]=e.target.name==="text"?e.target.value:Number(e.target.value);
      ruler();return;
    }
    if(e.target.id==="mix-gain")music=Number(e.target.value);
    const prop=e.target.dataset.prop;
    if(prop){clips[Number(e.target.closest("[data-pos]").dataset.pos)][prop]=Number(e.target.value);ruler()}
  };
  root.onclick=async e=>{
    const button=e.target.closest("[data-cut]");
    if(!button)return;
    const k=button.dataset.cut,i=Number(button.closest("[data-pos]")?.dataset.pos);
    if(k==="preview"){
      playback=versions[Number(button.dataset.id)].name;links();
      const video=root.querySelector("#version-player video");video.scrollIntoView({block:"center"});void video.play().catch(()=>{});return;
    }
    if(k==="save"){try{localStorage.setItem(draftKey,JSON.stringify(snapshot()));toast("已保存到本机","success")}catch{toast("本机存储不可用","error")}return}
    if(k==="load"){
      const raw=localStorage.getItem(draftKey);if(!raw)return toast("暂无本机草稿","error");
      const o=JSON.parse(raw);if(!o.clips.every(c=>segments[c.index]))return toast("素材已变化","error");
      remember();restore(o);draw();return;
    }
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
      if(clips.some(c=>c.start<0||c.end-c.start<.1||c.end>segments[c.index].durationSec+.05))return toast("请核对入点、出点和镜头总时长","error");
      root.querySelectorAll("button,input").forEach(b=>b.disabled=true);
      root.querySelector(".track-panel").inert=true;
      button.textContent="正在合成…";
      try{const exported=await api(base,{method:"POST",body:snapshot()});playback=exported.name;versions=await api(base);toast("新版本已保存","success")}
      catch(err){toast(err.message,"error")}
    }
    if(k==="restore"){const edit=versions[Number(button.dataset.id)].edit;restore(edit)}
    if(k==="reset"){audio=[];captions=[];clips=initial();music=job.bgm?.volume??0}
    if(k==="split"){
      const c=clips[i];
      if(clips.length>=120)return toast("最多 120 段","error");
      const val=prompt("输入原镜头内的分割时间（秒）",((c.start+c.end)/2).toFixed(2));
      if(val===null)return;
      const n=Number(val);
      if(!Number.isFinite(n)||n-c.start<.1||c.end-n<.1)return toast("请在镜头入点和出点之间分割","error");
      clips.splice(i,1,{...c,end:n},{...c,start:n});
    }
    if(k==="drop"&&clips.length>1)clips.splice(i,1);
    if(k==="up"||k==="down"){const j=i+(k==="up"?-1:1);if(clips[j])[clips[i],clips[j]]=[clips[j],clips[i]]}
    draw();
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
  api("/api/videos").then(({jobs})=>jobs.filter(j=>j.state==="succeeded").forEach(add)).catch(()=>last.options[0].text="无成片读取权限");
  last.onchange=()=>summary.value="";
  $("clear-look").onclick=()=>setLook();
  $("apply-summary").onclick=()=>{
    const story=$("story"),text="前情："+summary.value.trim()+"\n"+story.value;
    if(!summary.value.trim()||text.length>6000)return toast("请填写前情并确保合计不超过 6000 字","error");
    story.value=text;story.dispatchEvent(new Event("input"));
  };
  let materialIds;
  const libraryButton=$("project-library");
  libraryButton.onclick=async()=>{
    try{
      const {materials}=await api("/api/materials");
      assetDialog("项目匹配范围",assetChoices(materials,"material",materialIds||[]),"确定",f=>{
        materialIds=f.getAll("material");libraryButton.textContent=materialIds.length?"已选 "+materialIds.length+" 项":"全部素材";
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
        const body={series,first,items,materialIds,notes,model,context,previous,join,vision,lookId,reserve,budget,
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
      view.innerHTML=`<section class="page-head"><p class="eyebrow">STUDIO 3.1</p><h2>项目中心</h2>
        <p>共 ${rows.length} 个制作计划 · ${rows.filter(p=>p.state==="active").length} 个进行中。暂停或取消只影响后续集数，已提交的任务会继续。</p>
        <a class="btn btn-primary" href="#/create">新建剧集</a></section>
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
  const input=(name,label,max=86400)=>`<label>${label}<input type="number" min="0" max="${max}" name="${name}" value="${attr(t[name])}" step=".01"></label>`;
  return `<div class="studio-row" data-track="${type}" data-n="${i}">
    ${type==="audio"?`<strong>${esc(t.name)}</strong><audio controls preload="none" src="/api/bgm/${encodeURIComponent(t.id)}"></audio>${input("offset","源入点")}${input("volume","音量",2)}`:`<input class="input" name="text" value="${attr(t.text)}" maxlength="300" aria-label="字幕文本">`}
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
    try{await callback(new FormData(e.target));dialog.close()}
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
    const update=()=>{data.edited=true;if(state.scriptPreview===data)renderPreview(data)};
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
    list.splice(Number(to),0,list.splice(Number(from),1)[0]);
    list.forEach((s,i)=>s.id=i+1);data.edited=true;renderPreview(data);
  };
}
function bindQuality(job){
  const root=document.getElementById("quality");
  if(!job.segments?.length)return;
  const base="/api/videos/"+job.id;
  root.innerHTML=`<div class="card-body"><strong>成片质检与单镜返修</strong>
    <p class="hint">每次从起始镜号检查最多 12 镜。本地检测黑场、静帧和静音，视觉模型每镜抽取中间帧。请复核疑似异常。</p>
    <div class="studio-row"><label>起始镜号 <input type="number" min="1" max="${job.segments.length}" value="1"></label>
    <input class="input" placeholder="视觉模型 ID，默认脚本模型">
    <button class="btn" data-scan="local">本地检测</button><button class="btn btn-primary" data-scan="ai">AI 质检</button><button class="btn" data-scan="auto">质检并自动返修一镜</button></div>
    <div class="qc-report"></div></div>`;
  const report=root.querySelector(".qc-report");
  function show(r){
    if(!r.rows)return;
    if(job.edit?.finishedAt&&job.edit.finishedAt>r.at){
      report.textContent="成片修改后，请重新质检。";return;
    }
    report.innerHTML=`<p>${formatDate(r.at)} · ${esc(r.model||"本地")} · 视频${r.video?"正常":"缺失"} / 音轨${r.audio?"存在":"缺失"}</p>`+
      r.rows.map(row=>`<div class="studio-row"><b>镜 ${row.index}</b>
        <span>${esc([...row.flags,row.issue].filter(Boolean).join(" · ")||"未检出异常")}</span>
        ${row.fix||row.flags.length||row.issue?`<input class="input" aria-label="修复指令" value="${attr(row.fix||row.issue||"修复黑场或异常静帧，保留人物与场景")}">
        <button class="btn btn-sm" data-repair="${row.index}">返修画面</button>`:""}</div>`).join("");
  }
  async function repair(index,prompt){
    const seg=job.segments[index-1];
    const updated=await api(base+"/edit",{method:"POST",body:{segmentIndex:index,prompt,shotPrompt:seg.shotPrompt||seg.narration,shot:seg.shot}});
    if(root.isConnected){state.job=updated;renderJobView();startEditPolling(job.id)}
  }
  let touched=false;
  api(base+"/quality").then(r=>{if(!touched)show(r)}).catch(err=>toast(err.message,"error"));
  root.onclick=async e=>{
    const b=e.target.closest("button");if(!b||b.disabled)return;
    touched=true;
    try{
      if(job.edit?.status==="running")return toast("正在返修，请等待完成","error");
      if(b.dataset.repair){
        if(!confirm("将调用一次视频模型重绘此镜，可能计费。原声保留，修改前成片将归档。继续？"))return;
        b.disabled=true;
        await repair(Number(b.dataset.repair),b.previousElementSibling.value);
        return;
      }
      const auto=b.dataset.scan==="auto",ai=auto||b.dataset.scan==="ai";
      if(ai&&!confirm("将向 ONE 发送最多 12 张分镜抽帧和脚本片段进行一次视觉分析。"+(auto?"自动重绘第一个有视觉修复建议的镜头，最多再提交一次视频生成，原声保留、原片归档。":"")+"可能计费，继续？"))return;
      root.querySelectorAll("button").forEach(c=>c.disabled=true);
      report.textContent="正在检查画面和音轨…";
      const result=await api(base+"/quality",{method:"POST",body:{ai,start:Number(root.querySelector("input").value),model:root.querySelector(".input").value}});
      show(result);
      if(auto&&root.isConnected){
        const first=result.rows.find(r=>r.issue&&r.fix);
        if(first)await repair(first.index,first.fix);
        else toast("没有需要自动重绘的镜头","success");
      }
    }catch(err){report.insertAdjacentHTML("afterbegin","<p>"+esc(err.message)+"</p>")}
    finally{root.querySelectorAll("button").forEach(c=>c.disabled=false)}
  };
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
  const form=q(".form-card"),review=q("#review-step"),series=q(".guide-series");
  const topic=q("#topic"),story=q("#story"),title=q("h2"),help=q(".guide-title p");
  let online=settings.script.provider!=="offline"&&settings.script.apiKeySet;
  const mode=()=>formats()[state.formatIndex]||formats()[3];
  const run=q("#reference-run"),file=q("#sample-file"),lead=q("#lead"),vision=q("#vision-name");
  const start=q("#sample-start"),end=q("#sample-end"),strip=q("#sample-strip"),status=q("#sample-status");
  let revision=0,sampleVersion=0,pending,cache;
  const inputs=q("#mode-inputs"),example=q(".guide-example");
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
    root.classList.toggle("guided-media",special);
    example.hidden=special&&!presenter;
    topicBox.hidden=special&&index!==4;
    storyBox.querySelector(".hint-row span").textContent=presenter?"按标点自动分段，换行可手动分段":special?"可留空，按参考画面创作":"已有脚本？每行写一个镜头，可直接按行拆镜";
    if(special){
      drawActors();
      inputs.append(q("#reference-video"),actorBox,topicBox,storyBox,example,q("#sound-field"));
      q("#sound-field").hidden=motion;
      q("label[for=lead]").textContent=presenter?"谁来讲？":motion?"让谁来做这个动作？":"替换出镜人物（可选）";
      lead.options[0].textContent=index===4?"不指定人物，按分镜生成":"从角色库选择人物";
      q("label[for=sample-file]").textContent=(motion?"动作视频":"参考视频")+" · MP4，最多 512 MB";
      q("label[for=topic]").textContent="想改成什么内容？（可选）";
      topic.placeholder="留空则参考原片，或填写新主题，例如改拍一支咖啡广告";
      q("label[for=story]").textContent=presenter?"口播稿":motion?"动作要求（可选）":"保留或调整哪些细节？（可选）";
      q(".guide-example span").textContent="没有现成口播稿？";
      q("#try-example").textContent="试填一段";
      q("#reference-video").hidden=presenter;
      q("#dialogue").checked=false;
    }else{
      series.before(example,topicBox,storyBox);
      q("#try-example").textContent="填入示例";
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
  const draftMatches=()=>state.scriptPreview&&!state.previewStale&&
    (state.formatIndex===6||state.scriptPreview.reference?.version===sampleVersion)&&
    (state.scriptPreview.leadId||"")===lead.value;
  function simpleReview(){
    const draft=state.scriptPreview,rows=draft.script.segments,index=state.formatIndex;
    const motion=index===5,presenter=index===6,actor=actorForLead();
    const audio=motion?"无声动作":speech.value==="voice"?speaker.selectedOptions[0]?.textContent:"视频同期声";
    simple.innerHTML=`<div class="review-facts"><strong>${esc(actor?.name||mode().name)}</strong><span>${esc(readCreateForm().aspectRatio)} · ${esc(audio)} · ${rows.length} 段</span></div>
      <p class="hint">${motion?"按顺序核对动作。描述只用来指导画面，不会读出来。":presenter?"直接修改每段要说的话。生成后请试听人声。":"核对画面和台词。若要指定样片首帧，请展开专业分镜编辑。"}</p>
      ${rows.map((shot,i)=>`<div class="simple-shot">
        <div>${frameUrl(shot)?`<img src="${attr(frameUrl(shot))}" alt="首帧">`:""}<b>第 ${i+1} 段</b></div>
        <div>${presenter?"":`<label>${motion?"动作":"画面与运镜"}<textarea class="textarea" data-simple="shot" data-index="${i}" maxlength="300" rows="2">${esc(shot.shot||"")}</textarea></label>`}
        ${motion?"":`<label>${presenter?"口播内容":"台词"}<textarea class="textarea" data-simple="narration" data-index="${i}" maxlength="800" rows="2">${esc(shot.narration)}</textarea></label>`}</div></div>`).join("")}`;
    simple.oninput=e=>{
      const el=e.target,key=el.dataset.simple,i=Number(el.dataset.index);
      if(!key)return;
      const field=full.querySelector('[data-preview="'+key+'"][data-seg="'+i+'"]');
      if(field){field.value=el.value;updatePreviewFromInput(field)}
      if(presenter){
        rows[i].durationHintSec=Math.min(10,Math.ceil(estimatePreviewSegmentDuration(rows[i])+.6));
        full.querySelectorAll("[data-seconds]")[i].value=String(rows[i].durationHintSec);
      }
    };
  }
  function showEditor(){
    const special=state.formatIndex>=4;
    if(special&&state.scriptPreview.script.segments.some(s=>s.lines?.length))advanced=true;
    simple.hidden=!special||advanced;
    full.hidden=special&&!advanced;
    expand.hidden=!special;
    expand.textContent=advanced?"返回简洁预览":"展开专业分镜编辑";
    if(!simple.hidden)simpleReview();
    if(special){
      q("#create-btn").textContent=state.formatIndex===5?"生成无声动作视频":state.formatIndex===6?"生成口播视频":"生成改编视频";
    }else q("#create-btn").textContent="开始生成视频";
  }
  expand.onclick=()=>{advanced=!advanced;showEditor()};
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
  const resetSample=()=>{
    sampleVersion++;
    pending=cache=null;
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
        status.textContent="原片 "+sample.total.toFixed(1)+" 秒 · 选段 "+sample.duration.toFixed(1)+" 秒 · 仅本地预览";
        return sample;
      }).catch(error=>{
        if(token===sampleVersion){pending=null;status.textContent=error.message}
        return null;
      });
    return pending;
  }
  q("#sample-refresh").onclick=()=>previewFrames();
  file.onchange=()=>{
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
    if(state.scriptPreview?.edited&&!confirm("重新拆镜将覆盖当前修改。仅换角色请使用「仅替换原主角」。继续？"))return;
    run.disabled=true;
    try{
      let shots,reference;
      if(index===6)shots=presenterShots(values.story);
      else{
        const model=vision.value.trim(),token=sampleVersion;
        run.textContent="提取参考帧…";
        const sample=await previewFrames();
        if(!sample||!run.isConnected||version!==revision||index!==state.formatIndex||token!==sampleVersion)return;
        reference=sample;reference.version=token;
        const key=JSON.stringify([model,index,values.topic,values.story]);
        if(cache?.key===key)shots=cache.shots;
        else{
          if(!confirm("将选段的 10 张图片与创作要求发给 ONE 分析，可能计费。继续？"))return;
          run.textContent="ONE 正在分析…";
          shots=(await api("/api/continuity",{method:"POST",body:{action:"reference",mode:index===5?"motion":"remix",
            model,topic:values.topic,story:values.story,frames:sample.frames,duration:sample.duration}})).segments;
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
        ...(index===5?{motionOnly:true,durationHintSec:Math.min(10,Math.max(4,Math.round(reference.duration/shots.length)))}:{}),
        ...(actor?{boardCastId:actor.id,cast:[actor.name]}:{}),
        estimatedDurationSec:estimatePreviewSegmentDuration(shot)})),actor?.id,reference);
    }catch(e){toast(e.message,"error")}
    finally{run.disabled=false;summary()}
  };
  const summary=()=>{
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
        (!presenter&&state.scriptPreview.reference?.version!==sampleVersion)||
        !state.scriptPreview.script.segments.some(s=>s.boardCastId===prior);
      const info=q("#lead-info");
      info.replaceChildren();
      if(actor)info.append("已选 "+actor.name);
      else if(lead.options.length===1)info.append(state.castDenied?"请联系管理员开通角色库权限。":"可在下方上传人物照。");
      if(presenter){
        try{
          const shots=presenterShots(v.story);
          info.append(" · "+shots.length+" 镜 · 预计 "+Math.ceil(shots.reduce((sum,shot)=>sum+estimatePreviewSegmentDuration(shot),0))+" 秒");
        }catch(e){info.append(" "+e.message)}
      }
      const cached=!presenter&&cache?.key===JSON.stringify([vision.value.trim(),state.formatIndex,v.topic,v.story]);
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
  function go(step,focus=true){
    if(step===2&&state.formatIndex==null)return;
    if(step===3&&focus&&state.formatIndex>=4&&state.scriptPreview&&!draftMatches()&&!state.previewStale){
      if(!replace.hidden){replace.click();return}
      return toast("请先应用刚修改的素材，再查看预览","error");
    }
    if(step===3&&(!state.scriptPreview||state.previewStale))return toast("请先根据当前内容生成分镜","error");
    const f=mode(),special=state.formatIndex>=4;
    if(step!==2&&playerUrl)player.pause();
    if(step===3){
      showEditor();
      if(special&&!readCreateForm().videoGenEnabled)q("#quick-key")?.focus();
    }
    const labels=step===1||!special?["写内容","确认分镜并生成"]:state.formatIndex===6?["选人物、写口播","确认口播"]:state.formatIndex===5?["选视频和人物","确认动作"]:["上传样片","确认改编"];
    labels.forEach((label,i)=>q('.creation-steps [data-go="'+(i+2)+'"]').lastChild.textContent=label);
    q("#choose-format").hidden=step!==1;
    form.hidden=step!==2;review.hidden=step!==3;
    series.hidden=state.formatIndex!==0;
    q("#snapshot-shortcut").hidden=series.hidden;
    q("label[for=topic]").textContent=f.label;
    q("label[for=story]").textContent=f.story+(state.formatIndex===6?"":"（可选）");
    topic.placeholder=f.topic;story.placeholder=f.example;
    q(".guide-example span").textContent="示例 · "+f.topic;
    layout();
    title.textContent=step===1?"今天想做什么视频？":step===2?f.name+(special?"":" · 写下你的想法"):special?labels[1]:"确认分镜，准备生成";
    help.textContent=step===1?"有现成素材？选择视频复刻、动作复刻或口播数字人。也可以从文字开始创作。":step===2?f.tip:
      "核对 "+state.scriptPreview.script.segments.length+" 个镜头，点击「开始生成视频」。完成后在「任务」中播放、剪辑或下载。";
    root.querySelectorAll(".creation-steps button").forEach((b,i)=>{
      b.disabled=i===1?state.formatIndex==null:i===2?!state.scriptPreview||state.previewStale:false;
      b.setAttribute("aria-current",i+1===step?"step":"false");
      b.classList.toggle("complete",i+1<step);
    });
    summary();
    if(focus){title.focus({preventScroll:true});root.scrollIntoView({block:"start"})}
  }
  q("#try-example").onclick=()=>{
    if((topic.value.trim()||story.value.trim())&&!confirm("用示例替换当前主题和脚本？"))return;
    topic.value=mode().topic;story.value=mode().example;
    for(const field of [topic,story])field.dispatchEvent(new Event("input",{bubbles:true}));
    story.focus();
  };
  root.querySelectorAll("[data-format]").forEach(b=>b.onclick=()=>{
    const index=Number(b.dataset.format);
    if(index!==state.formatIndex){
      if(state.formatIndex!=null&&(file.files[0]||lead.value||topic.value||story.value||state.scriptPreview)&&!confirm("切换类型将清空当前主题和未保存的分镜，继续吗？"))return;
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
      series.open=false;q(".guide-options").open=false;
      setPreviewStale(false);
    }
    go(2);
  });
  root.querySelectorAll("[data-go]").forEach(b=>b.onclick=()=>{
    if(run.disabled)return toast("正在分析，请等待结果，避免重复提交");
    go(Number(b.dataset.go));
  });
  review.addEventListener("review",()=>go(3));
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
    const frames=[];
    for(let i=0;i<10;i++){
      const seek=wait("seeked");
      video.currentTime=offset+duration*(i+.5)/10;await seek;
      canvas.getContext("2d").drawImage(video,0,0,canvas.width,canvas.height);
      const frame=canvas.toDataURL("image/jpeg",.72);
      frames.push(frame.length<=90000?frame:canvas.toDataURL("image/jpeg",.4));
    }
    return {frames,duration,offset,total};
  }finally{video.removeAttribute("src");video.load();URL.revokeObjectURL(url)}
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
