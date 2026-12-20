import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startServer } from "../../src/server/server.js";
import { AIRONGCE_SCRIPT_BASE_URL, AIRONGCE_SCRIPT_DEFAULT_MODEL } from "../../src/config.js";
import { generateSilentAudio, runFfmpeg } from "../../src/media/ffmpeg.js";
import { silentLogger } from "../../src/logger.js";
import {
  generateTestClip,
  generateTestImage,
  makeTempDir,
  makeTestConfig,
  setupTestAdmin,
  withCookie,
} from "../helpers.js";

const WEB_DIR = path.resolve(fileURLToPath(new URL("../../web", import.meta.url)));

interface DouyinMock {
  url: string;
  calls: Array<{ path: string; query: URLSearchParams; contentType: string }>;
  close(): Promise<void>;
}

async function startDouyinMock(): Promise<DouyinMock> {
  const calls: DouyinMock["calls"] = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    calls.push({
      path: url.pathname,
      query: url.searchParams,
      contentType: String(req.headers["content-type"] ?? ""),
    });
    const send = (value: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/oauth/client_token/") {
      send({ data: { access_token: "client-token-1", expires_in: 7200, error_code: 0 } });
      return;
    }
    if (url.pathname === "/oauth/access_token/" || url.pathname === "/oauth/refresh_token/") {
      send({
        data: {
          access_token: "access-1",
          refresh_token: "refresh-1",
          open_id: "open-1",
          scope: "user_info,video.create",
          expires_in: 3600,
          refresh_expires_in: 7200,
          error_code: 0,
        },
      });
      return;
    }
    if (url.pathname === "/oauth/userinfo/") {
      send({ data: { nickname: "测试抖音号", avatar: "", error_code: 0 } });
      return;
    }
    if (url.pathname === "/api/douyin/v1/video/upload_video/") {
      send({ data: { error_code: 0, video: { video_id: "video-1" } } });
      return;
    }
    if (url.pathname === "/api/douyin/v1/video/create_video/") {
      send({ data: { error_code: 0, item_id: "item-1" } });
      return;
    }
    send({ data: { error_code: 404, description: "not found" } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

interface VideoGenMock {
  url: string;
  calls: Array<{ method: string; path: string; body: string; authorization: string }>;
  close(): Promise<void>;
}

async function startVideoGenMock(clipPath: string): Promise<VideoGenMock> {
  const calls: VideoGenMock["calls"] = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    calls.push({
      method: req.method ?? "GET",
      path: url.pathname,
      body: Buffer.concat(chunks).toString("utf8"),
      authorization: String(req.headers.authorization ?? ""),
    });
    const send = (value: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "POST" && url.pathname === "/v1/videos/generations") {
      send({ task_id: "task-1" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/videos/generations/task-1") {
      // 聚合平台常见的嵌套结构：状态与成片地址都在 data.output 下。
      send({ code: 0, message: "ok", data: { task_id: "task-1", status: "completed", output: { video_url: "/files/clip.mp4" } } });
      return;
    }
    if (req.method === "GET" && url.pathname === "/files/clip.mp4") {
      const buffer = await fs.readFile(clipPath);
      res.writeHead(200, { "content-type": "video/mp4", "content-length": buffer.length });
      res.end(buffer);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

function jsonRequest(
  requestImpl: typeof fetch,
  url: string,
  body: unknown,
  method = "POST",
): Promise<Response> {
  return requestImpl(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test(
  "网页与 API：静态资源、设置、素材、脚本预览、任务与抖音发布",
  { timeout: 240_000 },
  async (t) => {
    const dir = await makeTempDir();
    const douyin = await startDouyinMock();
    const videoGenClip = path.join(dir, "source", "settings-test-source.mp4");
    await generateTestClip(videoGenClip, { durationSec: 1, size: "160x160" });
    const videoGen = await startVideoGenMock(videoGenClip);
    const config = makeTestConfig(dir, {
      server: { port: 0 },
      douyin: {
        clientKey: "client-key",
        clientSecret: "client-secret",
        redirectUri: "http://127.0.0.1:8787/api/douyin/callback",
        scope: "user_info,video.create",
        apiBaseUrl: douyin.url,
      },
    });
    const app = await startServer(config, silentLogger, { cwd: dir, env: {}, webDir: WEB_DIR });
    t.after(async () => {
      await app.close();
      await douyin.close();
      await videoGen.close();
      await fs.rm(dir, { recursive: true, force: true });
    });

    const session = await setupTestAdmin(app.url);
    const request = withCookie(session.cookie);

    const home = await request(`${app.url}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type") ?? "", /text\/html/);
    const homeHtml = await home.text();
    assert.match(homeHtml, /视频创作智能体/);
    // 首页引用的前端资源必须带内容版本号，否则成员可能长期缓存旧界面。
    assert.match(homeHtml, /\/js\/app\.js\?v=[0-9a-f]{10}/);
    assert.match(homeHtml, /\/styles\.css\?v=[0-9a-f]{10}/);
    assert.doesNotMatch(homeHtml, /v=20261119/);

    const css = await request(`${app.url}/styles.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") ?? "", /text\/css/);
    const script = await request(`${app.url}/js/app.js`);
    assert.equal(script.status, 200);
    const scriptText = await script.text();
    assert.match(scriptText, /renderCreate/);
    assert.match(scriptText, /renderAuth/);
    assert.match(scriptText, /usersCardHtml/);
    assert.match(scriptText, /data-test="videogen"/);
    assert.match(scriptText, /data-resume="videogen"/);
    assert.match(scriptText, /videogen-test-task/);
    assert.match(scriptText, /videogen-channel/);
    assert.match(scriptText, /videogen-auto-fields/);
    assert.match(scriptText, /id="videogen-auto-base-url"/);
    assert.match(scriptText, /id="videogen-auto-protocol"/);
    assert.match(scriptText, /id="videogen-resolution"/);
    assert.doesNotMatch(scriptText, /id="videogen-auto-base-url"[^>]*readonly/);
    assert.match(scriptText, /videogen-channel-model/);
    assert.match(scriptText, /videogen-model-select-wrap/);
    assert.match(scriptText, /videogen-public-base-url/);
    assert.match(scriptText, /data-test="douyin"/);
    assert.match(scriptText, /segment-edit-dialog/);
    assert.match(scriptText, /bgm-card/);
    assert.match(scriptText, /id="bgm-file"/);
    assert.match(scriptText, /id="bgm-apply"/);
    assert.match(scriptText, /id="segment-edit-shot-prompt"/);
    assert.match(scriptText, /id="segment-edit-shot"/);
    assert.match(scriptText, /imagegen-model-fetch/);
    assert.match(scriptText, /imagegen-model/);
    assert.match(scriptText, /imagegen-model-hint/);
    assert.match(scriptText, /data-test="imagegen"/);
    assert.match(scriptText, /id="test-imagegen-result"/);
    assert.doesNotMatch(scriptText, /id="imagegen-provider"/);
    assert.match(scriptText, /\/api\/settings\/imagegen\/models/);
    // 角色库的“按外观生成参考图”要认 AIRONGCE，不能只认旧百炼供应商。
    assert.match(scriptText, /imageGenReady =\s*\(state\.settings\?\.imageGen\?\.provider === "airongce"/);
    assert.match(scriptText, /script-model-fetch/);
    assert.match(scriptText, /\/api\/settings\/script\/models/);
    // 脚本供应商收敛为 AIRONGCE，设置页不再提供供应商下拉框。
    assert.doesNotMatch(scriptText, /id="script-provider"/);
    assert.match(scriptText, /\/api\/videos\/\$\{job\.id\}\/edit/);
    const createStart = scriptText.indexOf("async function renderCreate()");
    const createEnd = scriptText.indexOf("function readCreateForm()", createStart);
    assert.ok(createStart >= 0 && createEnd > createStart, "应能定位创作页渲染函数");
    const createSource = scriptText.slice(createStart, createEnd);
    assert.match(createSource, /制作设定/);
    assert.match(createSource, /id="create-video-model"/);
    assert.match(createSource, /id="create-aspect-ratio"/);
    assert.match(createSource, /id="create-visual-style"/);
    assert.match(createSource, /9:16 竖屏/);
    assert.match(createSource, /16:9 横屏/);
    // 设置页不再显示账号密码卡，且配音卡整体位于口型同步卡之后。
    const settingsStart = scriptText.indexOf("async function renderSettings()");
    const collectStart = scriptText.indexOf("function collectSettings()", settingsStart);
    assert.ok(settingsStart >= 0 && collectStart > settingsStart, "应能定位设置页渲染函数");
    const settingsSource = scriptText.slice(settingsStart, collectStart);
    assert.doesNotMatch(settingsSource, /accountCardHtml\(\)/, "设置页不应再渲染账号与密码卡");
    const lipsyncIndex = settingsSource.indexOf("口型同步（对白）");
    const ttsIndex = settingsSource.search(/card-title">配音/);
    assert.ok(lipsyncIndex >= 0, "设置页应保留口型同步卡");
    assert.ok(ttsIndex > lipsyncIndex, "配音卡应位于口型同步卡下方");
    assert.match(settingsSource, /配音 <span class="optional">可不启用<\/span>/);
    assert.match(settingsSource, /口型同步（对白） <span class="optional">可不启用<\/span>/);
    assert.match(settingsSource, /AIRONGCE 声音大模型/);
    assert.match(settingsSource, /tts-airongce-model/);
    assert.match(settingsSource, /tts-airongce-note/);
    assert.match(settingsSource, /tts-airongce-model-field/);
    assert.match(settingsSource, /您可以点击 <a[^>]*href="https:\/\/one\.airongce\.com"[^>]*>one\.airongce\.com<\/a>，注册后获取 API-KEY/);

    const apiIndex = (await (await request(`${app.url}/api`)).json()) as { name: string; endpoints: unknown };
    assert.equal(apiIndex.name, "video-agent");
    assert.ok(apiIndex.endpoints);

    const settingsResponse = await request(`${app.url}/api/settings`);
    const initial = (await settingsResponse.json()) as {
      settings: {
        script: { apiKeySet: boolean; provider: string; model: string; baseUrl: string };
        videoGen: { channel: string; model: string; protocol: string };
        videoGenChannels: Array<{
          channel: string;
          label: string;
          models?: Array<{ id: string; label: string }>;
          fields?: { model: string; protocol: string };
        }>;
        imageGen: { model: string; baseUrl: string; provider: string };
        imageGenModels: Array<{ id: string; label: string; supportsNegativePrompt: boolean }>;
        videoStyles: Array<{ id: string; group: string; label: string }>;
      };
    };
    assert.equal(initial.settings.script.apiKeySet, false);
    assert.equal(initial.settings.script.provider, "offline");
    assert.equal(initial.settings.script.baseUrl, AIRONGCE_SCRIPT_BASE_URL);
    assert.equal(initial.settings.script.model, AIRONGCE_SCRIPT_DEFAULT_MODEL);
    assert.equal(initial.settings.videoGen.channel, "airongce-seedance");
    assert.equal(initial.settings.videoGen.model, "seedance2.0-mini");
    assert.deepEqual(
      initial.settings.videoGenChannels.map((item) => item.channel),
      ["airongce-seedance"],
    );
    assert.equal(initial.settings.imageGen.provider, "airongce");
    assert.equal(initial.settings.imageGen.baseUrl, "https://one.airongce.com/v1");
    assert.equal(initial.settings.imageGen.model, "wan2.7-image");
    assert.deepEqual(
      initial.settings.imageGenModels.map((item) => item.id).sort(),
      ["wan2.7-image", "wan2.7-image-pro"],
    );
    assert.ok(initial.settings.videoStyles.some((item) => item.id === "live-action"));
    assert.ok(initial.settings.videoStyles.some((item) => item.group === "2D"));
    assert.ok(initial.settings.videoStyles.some((item) => item.group === "3D"));
    assert.ok(initial.settings.videoStyles.some((item) => item.group === "定格"));
    const airongceChannel = initial.settings.videoGenChannels.find(
      (item) => item.channel === "airongce-seedance",
    );
    assert.equal(airongceChannel?.fields?.model, "seedance2.0-mini");
    assert.equal(airongceChannel?.fields?.protocol, "airongce");
    assert.equal(airongceChannel?.models?.length, 3);
    assert.equal(
      airongceChannel?.models?.some((item) => item.id === "MiniMax-H3:tokease"),
      false,
      "已下线的词易兼容选项不应再暴露",
    );

    const putResponse = await jsonRequest(request, `${app.url}/api/settings`, {
      script: { provider: "offline", model: "ui-model" },
      tts: { enabled: false, provider: "silent" },
      imageGen: {
        provider: "airongce",
        model: "wan2.7-image",
        size: "2K",
        apiKey: "sk-image-abcdef",
      },
      lipsync: { enabled: false, provider: "dashscope" },
    }, "PUT");
    assert.equal(putResponse.status, 200, await putResponse.clone().text());
    const updated = (await putResponse.json()) as {
      settings: {
        script: { model: string };
        tts: { provider: string; enabled: boolean };
        imageGen: { provider: string; model: string; size: string; apiKeySet: boolean };
        lipsync: { enabled: boolean; provider: string };
      };
    };
    assert.equal(updated.settings.script.model, "ui-model");
    assert.equal(updated.settings.tts.provider, "silent");
    assert.equal(updated.settings.tts.enabled, false);
    assert.equal(updated.settings.imageGen.provider, "airongce");
    assert.equal(updated.settings.imageGen.model, "wan2.7-image");
    assert.equal(updated.settings.imageGen.size, "2K");
    assert.equal(updated.settings.imageGen.apiKeySet, true);
    assert.equal(updated.settings.lipsync.enabled, false);
    assert.equal(updated.settings.lipsync.provider, "dashscope");
    // 个人设置写入用户自己的工作区，不再改动平台级 config。
    const savedUserSettings = JSON.parse(
      await fs.readFile(path.join(dir, "data", "users", session.user.id, "settings.json"), "utf8"),
    ) as { script?: { model?: string } };
    assert.equal(savedUserSettings.script?.model, "ui-model");

    const secretPut = await jsonRequest(request, `${app.url}/api/settings`, {
      script: { apiKey: "sk-test-abcdef" },
    }, "PUT");
    assert.equal(secretPut.status, 200);
    const settingsText = await (await request(`${app.url}/api/settings`)).text();
    assert.equal(settingsText.includes("sk-test-abcdef"), false);
    assert.equal(settingsText.includes('"apiKeySet": true'), true);

    const invalid = await jsonRequest(request, `${app.url}/api/settings`, {
      videoGen: { provider: "bogus" },
    }, "PUT");
    assert.equal(invalid.status, 400);

    const scriptTest = await jsonRequest(request, `${app.url}/api/settings/test`, { kind: "script" });
    assert.equal(scriptTest.status, 200);
    assert.equal(((await scriptTest.json()) as { provider: string }).provider, "offline");
    const ttsTest = await jsonRequest(request, `${app.url}/api/settings/test`, { kind: "tts" });
    assert.equal(ttsTest.status, 200);
    const ttsResult = (await ttsTest.json()) as { provider: string; durationSec: number };
    assert.equal(ttsResult.provider, "silent");
    assert.equal(ttsResult.durationSec >= 0, true);

    const disabledVideoGen = await jsonRequest(request, `${app.url}/api/settings/test`, { kind: "videogen" });
    assert.equal(disabledVideoGen.status, 400);

    // 只传渠道与 Key：服务端应自动写入 One API Lumi 的地址、模型与路径。
    const channelPut = await jsonRequest(request, `${app.url}/api/settings`, {
      videoGen: { channel: "aggregator-seedance2", apiKey: "sk-lumi" },
    }, "PUT");
    assert.equal(channelPut.status, 200, await channelPut.clone().text());
    const channelSettings = (await channelPut.json()) as {
      settings: {
        videoGen: { channel: string; baseUrl: string; model: string; protocol: string; submitPath: string };
      };
    };
    assert.equal(channelSettings.settings.videoGen.channel, "aggregator-seedance2");
    assert.equal(channelSettings.settings.videoGen.baseUrl, "https://nexus.cytain.com");
    assert.equal(channelSettings.settings.videoGen.model, "doubao-seedance-2-5-260628");
    assert.equal(channelSettings.settings.videoGen.protocol, "seedance");
    assert.equal(channelSettings.settings.videoGen.submitPath, "/api/v3/contents/generations/tasks");

    // AIRONGCE 的地址/协议/路径固定；请求里带的手填值会被忽略。
    const overridePut = await jsonRequest(request, `${app.url}/api/settings`, {
      videoGen: {
        channel: "airongce-seedance",
        baseUrl: "https://gateway.example.com/airongce",
        protocol: "generic",
      },
    }, "PUT");
    assert.equal(overridePut.status, 200, await overridePut.clone().text());
    const overrideSettings = (await overridePut.json()) as {
      settings: {
        videoGen: { channel: string; baseUrl: string; protocol: string; submitPath: string };
      };
    };
    assert.equal(overrideSettings.settings.videoGen.channel, "airongce-seedance");
    assert.equal(overrideSettings.settings.videoGen.baseUrl, "https://one.airongce.com");
    assert.equal(overrideSettings.settings.videoGen.protocol, "airongce");
    assert.equal(overrideSettings.settings.videoGen.submitPath, "/v1/videos");

    const videoGenPut = await jsonRequest(request, `${app.url}/api/settings`, {
      videoGen: {
        channel: "custom",
        provider: "http",
        protocol: "generic",
        baseUrl: videoGen.url,
        model: "test-model",
        apiKey: "videogen-key",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
        pollIntervalMs: 200,
        timeoutMs: 5000,
        clipDurationSec: 2,
      },
    }, "PUT");
    assert.equal(videoGenPut.status, 200, await videoGenPut.clone().text());
    const videoGenTest = await jsonRequest(request, `${app.url}/api/settings/test`, {
      kind: "videogen",
      prompt: "一只橘猫在窗台上看雨",
      durationSec: 3,
    });
    assert.equal(videoGenTest.status, 200, await videoGenTest.clone().text());
    const videoGenResult = (await videoGenTest.json()) as {
      provider: string;
      model: string;
      prompt: string;
      durationSec: number;
      videoUrl: string;
    };
    assert.equal(videoGenResult.provider, "http");
    assert.equal(videoGenResult.model, "test-model");
    assert.equal(videoGenResult.prompt, "一只橘猫在窗台上看雨");
    assert.equal(videoGenResult.durationSec > 0.5, true);
    assert.match(videoGenResult.videoUrl, /^\/api\/settings\/test\/video\/[a-zA-Z0-9_-]+\.mp4$/);
    const submitCall = videoGen.calls.find((call) => call.method === "POST");
    assert.ok(submitCall);
    assert.equal(submitCall.authorization, "Bearer videogen-key");
    const submitBody = JSON.parse(submitCall.body) as { prompt: string; duration_sec: number };
    assert.equal(submitBody.prompt, "一只橘猫在窗台上看雨");
    assert.equal(submitBody.duration_sec, 3);

    const testVideo = await request(`${app.url}${videoGenResult.videoUrl}`);
    assert.equal(testVideo.status, 200);
    assert.equal(testVideo.headers.get("content-type"), "video/mp4");
    assert.equal((await testVideo.arrayBuffer()).byteLength > 0, true);
    const anonymousVideo = await fetch(`${app.url}${videoGenResult.videoUrl}`);
    assert.equal(anonymousVideo.status, 401);

    const badDuration = await jsonRequest(request, `${app.url}/api/settings/test`, {
      kind: "videogen",
      durationSec: 4,
    });
    assert.equal(badDuration.status, 400);

    // 测试完成后关闭 AI 画面，避免影响后面的完整任务流程。
    const videoGenReset = await jsonRequest(request, `${app.url}/api/settings`, {
      videoGen: { channel: "none", provider: "none" },
    }, "PUT");
    assert.equal(videoGenReset.status, 200, await videoGenReset.clone().text());

    const douyinTest = await jsonRequest(request, `${app.url}/api/settings/test`, { kind: "douyin" });
    assert.equal(douyinTest.status, 200, await douyinTest.clone().text());
    const douyinTestResult = (await douyinTest.json()) as { expiresInSec: number; authorized: boolean };
    assert.equal(douyinTestResult.expiresInSec, 7200);
    assert.equal(douyinTestResult.authorized, false);
    assert.equal(douyin.calls.some((call) => call.path === "/oauth/client_token/"), true);

    const clip = path.join(dir, "source", "city-night.mp4");
    await generateTestClip(clip, { durationSec: 1.5, size: "160x160" });
    const form = new FormData();
    form.append("file", new Blob([await fs.readFile(clip)], { type: "video/mp4" }), "city-night.mp4");
    form.append("tags", "城市,夜景");
    form.append("title", "城市夜景空镜");
    const uploadResponse = await request(`${app.url}/api/materials`, { method: "POST", body: form });
    assert.equal(uploadResponse.status, 201, await uploadResponse.clone().text());
    const uploaded = (await uploadResponse.json()) as {
      material: { id: string; tags: string[]; url: string };
    };
    assert.equal(uploaded.material.tags.includes("城市"), true);
    assert.equal(uploaded.material.tags.some((tag) => /^[0-9a-f]{6}$/.test(tag)), false);

    const imagePath = path.join(dir, "source", "城市夜景.jpg");
    await generateTestImage(imagePath);
    const imageForm = new FormData();
    imageForm.append("file", new Blob([await fs.readFile(imagePath)], { type: "image/jpeg" }), "城市夜景.jpg");
    imageForm.append("title", "城市夜景海报");
    const imageUpload = await request(`${app.url}/api/materials`, { method: "POST", body: imageForm });
    assert.equal(imageUpload.status, 201, await imageUpload.clone().text());
    const imageMaterial = (await imageUpload.json()) as { material: { tags: string[] } };
    assert.equal(imageMaterial.material.tags.includes("城市夜景"), true);
    assert.equal(imageMaterial.material.tags.some((tag) => tag.includes("å")), false);

    const bgmPath = path.join(dir, "source", "bgm.mp3");
    await runFfmpeg([
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "sine=frequency=660:duration=1",
      "-c:a", "libmp3lame", bgmPath,
    ]);
    const bgmForm = new FormData();
    bgmForm.append("file", new Blob([await fs.readFile(bgmPath)], { type: "audio/mpeg" }), "片头音乐.mp3");
    const bgmUpload = await request(`${app.url}/api/bgm`, { method: "POST", body: bgmForm });
    assert.equal(bgmUpload.status, 201, await bgmUpload.clone().text());
    const uploadedBgm = (await bgmUpload.json()) as { bgm: { id: string; name: string; url: string } };
    assert.match(uploadedBgm.bgm.id, /^[0-9a-f-]+\.mp3$/);
    assert.equal(uploadedBgm.bgm.name, "片头音乐.mp3");
    const bgmFile = await request(`${app.url}${uploadedBgm.bgm.url}`);
    assert.equal(bgmFile.status, 200);
    assert.equal(bgmFile.headers.get("content-type"), "audio/mpeg");

    const fileResponse = await request(`${app.url}${uploaded.material.url}`, {
      headers: { range: "bytes=0-99" },
    });
    assert.equal(fileResponse.status, 206);
    assert.equal(fileResponse.headers.get("content-type"), "video/mp4");
    assert.equal((await fileResponse.arrayBuffer()).byteLength, 100);

    const previewResponse = await jsonRequest(request, `${app.url}/api/scripts/generate`, {
      topic: "城市夜景",
      maxSegments: 2,
      visualStyle: "2d-anime",
      durationMode: "auto",
      segmentsMode: "auto",
    });
    assert.equal(previewResponse.status, 200);
    const preview = (await previewResponse.json()) as {
      script: {
        segments: Array<{ narration: string; keywords: string[]; estimatedDurationSec?: number }>;
        estimatedDurationSec?: number;
      };
      provider: string;
      durationMode: string;
      segmentsMode: string;
      maxSegments: number;
      estimatedDurationSec: number;
      review: { score: number; items: Array<{ id: string; level: string; title: string }> };
    };
    assert.equal(preview.provider, "offline");
    assert.equal(preview.durationMode, "auto");
    assert.equal(preview.segmentsMode, "auto");
    assert.equal(preview.maxSegments, 10);
    assert.ok(preview.estimatedDurationSec > 0);
    assert.ok(preview.script.segments.every((segment) => (segment.estimatedDurationSec ?? 0) > 0));
    assert.ok(preview.script.segments.length >= 2 && preview.script.segments.length <= 10);
    // 创作品控随预览一起返回，页面不用再请求一次
    assert.equal(typeof preview.review.score, "number");
    assert.deepEqual(
      preview.review.items.map((item) => item.id),
      ["topic", "hook", "dialogue", "shots", "pace", "consistency", "publish-compliance", "publish-cover"],
    );

    const createResponse = await jsonRequest(request, `${app.url}/api/videos`, {
      topic: "城市夜景",
      targetDurationSec: 10,
      maxSegments: 2,
      ttsProvider: "silent",
      subtitlesEnabled: true,
    });
    assert.equal(createResponse.status, 202, await createResponse.clone().text());
    const created = (await createResponse.json()) as { id: string };
    let job: {
      id: string;
      state: string;
      error?: string;
      videoUrl?: string;
      posterUrl?: string;
      script?: { title: string };
      segments?: Array<{ source: string; material: unknown }>;
    } = created as never;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      job = (await (await request(`${app.url}/api/videos/${created.id}`)).json()) as typeof job;
      if (job.state === "succeeded" || job.state === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.equal(job.state, "succeeded", job.error);
    assert.ok(job.script?.title);
    assert.equal(job.segments?.length, 2);
    assert.equal(job.segments?.[0]?.source, "material");
    assert.ok(job.segments?.[0]?.material);

    const pack=await request(app.url+"/api/videos/"+job.id+"/package");
    assert.equal(pack.status,200);
    assert.equal(Buffer.from(await pack.arrayBuffer()).subarray(0,2).toString(),"PK");
    const shots=await request(app.url+"/api/videos/"+job.id+"/footage");
    assert.deepEqual(await shots.json(),{clips:[]});
    const relative=(await fs.readdir(dir,{recursive:true})).find(name=>name.endsWith(path.join(job.id,"job.json")));
    assert.ok(relative);
    const generated=path.join(dir,path.dirname(relative),"generated");
    await fs.mkdir(generated,{recursive:true});
    const sampleClip=path.join(generated,"example.mp4");
    await fs.writeFile(sampleClip,"sample");
    await fs.writeFile(path.join(generated,"shot-1.json"),JSON.stringify({clip:{file:sampleClip}}));
    const footage=app.url+"/api/videos/"+job.id+"/footage";
    assert.equal(await (await request(footage+"/1")).text(),"sample");
    assert.equal((await fetch(footage+"/1")).status,401);
    const staleEdit = await jsonRequest(request, `${app.url}/api/videos/${job.id}/edit`, {
      expectedEdit:"previous",segmentIndex:1,prompt:"夜景",
    });
    assert.equal(staleEdit.status,409);
    assert.equal((await staleEdit.json() as any).error.code,"EDIT_CHANGED");
    const editNoPrompt = await jsonRequest(request, `${app.url}/api/videos/${job.id}/edit`, {
      segmentIndex: 1,
      prompt: "   ",
    });
    assert.equal(editNoPrompt.status, 400);
    const editNoSegment = await jsonRequest(request, `${app.url}/api/videos/${job.id}/edit`, {
      segmentIndex: 99,
      prompt: "把背景换成夜景",
    });
    assert.equal(editNoSegment.status, 404);
    const editUnknownJob = await jsonRequest(request, `${app.url}/api/videos/not-a-job/edit`, {
      segmentIndex: 1,
      prompt: "把背景换成夜景",
    });
    assert.equal(editUnknownJob.status, 404);

    const videoRange = await request(`${app.url}${job.videoUrl}`, { headers: { range: "bytes=0-99" } });
    assert.equal(videoRange.status, 206);
    assert.equal((await videoRange.arrayBuffer()).byteLength, 100);

    assert.ok(job.posterUrl);
    const poster = await request(`${app.url}${job.posterUrl}`);
    assert.equal(poster.status, 200);
    assert.equal(poster.headers.get("content-type"), "image/jpeg");
    assert.equal((await poster.arrayBuffer()).byteLength > 500, true);

    const douyinStatus = (await (await request(`${app.url}/api/douyin/status`)).json()) as {
      configured: boolean;
      authorized: boolean;
    };
    assert.equal(douyinStatus.configured, true);
    assert.equal(douyinStatus.authorized, false);

    const authorize = (await (await request(`${app.url}/api/douyin/authorize`)).json()) as { url: string };
    const state = new URL(authorize.url).searchParams.get("state");
    assert.ok(state);
    const callback = await request(`${app.url}/api/douyin/callback?code=code-1&state=${state}`, {
      redirect: "manual",
    });
    assert.equal(callback.status, 302);
    assert.match(callback.headers.get("location") ?? "", /douyin=connected/);

    const authorized = (await (await request(`${app.url}/api/douyin/status`)).json()) as {
      authorized: boolean;
      token?: { nickname?: string };
    };
    assert.equal(authorized.authorized, true);
    assert.equal(authorized.token?.nickname, "测试抖音号");

    const publishResponse = await jsonRequest(request, `${app.url}/api/videos/${job.id}/publish`, {
      text: "城市夜景测试",
      coverTsp: 1000,
    });
    assert.equal(publishResponse.status, 201, await publishResponse.clone().text());
    const published = (await publishResponse.json()) as { publish: { itemId: string; videoId: string } };
    assert.equal(published.publish.itemId, "item-1");
    assert.equal(published.publish.videoId, "video-1");

    const publishes = (await (await request(`${app.url}/api/publishes`)).json()) as {
      publishes: Array<{ itemId: string }>;
    };
    assert.equal(publishes.publishes.length, 1);
    assert.equal(publishes.publishes[0]!.itemId, "item-1");

    await request(`${app.url}/api/douyin/disconnect`, { method: "POST" });
    const publishAgain = await jsonRequest(request, `${app.url}/api/videos/${job.id}/publish`, {
      text: "再次发布",
    });
    assert.equal(publishAgain.status, 401);
  },
);

interface SlowVideoGenMock {
  url: string;
  state: { done: boolean; submits: number; polls: number };
  close(): Promise<void>;
}

/** 第一次查询一直“生成中”，用于验证超时后复用任务而不是重新提交。 */
async function startSlowVideoGenMock(clipPath: string): Promise<SlowVideoGenMock> {
  const state = { done: false, submits: 0, polls: 0 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const send = (value: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "POST" && url.pathname === "/v1/videos/generations") {
      state.submits += 1;
      send({ task_id: "task-slow" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/videos/generations/task-slow") {
      state.polls += 1;
      send(
        state.done
          ? { data: { status: "succeeded", video_url: "/files/clip.mp4" } }
          : { data: { status: "running" } },
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/files/clip.mp4") {
      const buffer = await fs.readFile(clipPath);
      res.writeHead(200, { "content-type": "video/mp4", "content-length": buffer.length });
      res.end(buffer);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

test(
  "网页与 API：AI 画面测试超时后复用已提交任务，不重复扣费",
  { timeout: 120_000 },
  async (t) => {
    const dir = await makeTempDir();
    const clip = path.join(dir, "source", "slow-source.mp4");
    await generateTestClip(clip, { durationSec: 1, size: "160x160" });
    const mock = await startSlowVideoGenMock(clip);
    const config = makeTestConfig(dir, {
      server: { port: 0 },
      videoGen: {
        provider: "http",
        baseUrl: mock.url,
        model: "slow-model",
        apiKey: "slow-key",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
        pollIntervalMs: 200,
        timeoutMs: 5_000,
        clipDurationSec: 3,
      },
    });
    const app = await startServer(config, silentLogger, { cwd: dir, env: {}, webDir: WEB_DIR });
    t.after(async () => {
      await app.close();
      await mock.close();
      await fs.rm(dir, { recursive: true, force: true });
    });

    const session = await setupTestAdmin(app.url);
    const request = withCookie(session.cookie);
    const payload = { kind: "videogen", prompt: "一只慢动作的猫", durationSec: 3 };

    const first = await jsonRequest(request, `${app.url}/api/settings/test`, payload);
    assert.equal(first.status, 200, await first.clone().text());
    const firstResult = (await first.json()) as {
      ok: boolean;
      pending: boolean;
      submitted: boolean;
      taskId: string | null;
      message: string;
    };
    assert.equal(firstResult.ok, true);
    assert.equal(firstResult.pending, true);
    assert.equal(firstResult.submitted, true);
    assert.equal(firstResult.taskId, "task-slow");
    assert.match(firstResult.message, /已提交/);
    assert.equal(mock.state.submits, 1);

    // 同样的描述与时长再点一次：复用原任务，不产生第二次提交（也就不会重复扣费）。
    const resumed = await jsonRequest(request, `${app.url}/api/settings/test`, payload);
    assert.equal(resumed.status, 200, await resumed.clone().text());
    const resumedPending = (await resumed.json()) as { pending: boolean; reused: boolean; taskId: string };
    assert.equal(resumedPending.pending, true);
    assert.equal(resumedPending.reused, true);
    assert.equal(mock.state.submits, 1);

    // 任务在平台侧完成后再点一次：返回同一条任务的成片。
    mock.state.done = true;
    const done = await jsonRequest(request, `${app.url}/api/settings/test`, payload);
    assert.equal(done.status, 200, await done.clone().text());
    const doneResult = (await done.json()) as {
      pending?: boolean;
      reused: boolean;
      videoUrl: string;
      durationSec: number;
    };
    assert.equal(doneResult.pending, undefined);
    assert.equal(doneResult.reused, true);
    assert.match(doneResult.videoUrl, /^\/api\/settings\/test\/video\//);
    assert.equal(doneResult.durationSec > 0.5, true);
    assert.equal(mock.state.submits, 1);

    const video = await request(`${app.url}${doneResult.videoUrl}`);
    assert.equal(video.status, 200);
    assert.equal(video.headers.get("content-type"), "video/mp4");

    // 也可以直接按任务 ID 取回（用于平台侧已生成、但本地记录丢失的场景）。
    const byId = await jsonRequest(request, `${app.url}/api/settings/test`, {
      kind: "videogen",
      resumeTaskId: "task-slow",
    });
    assert.equal(byId.status, 200, await byId.clone().text());
    const byIdResult = (await byId.json()) as { reused: boolean; videoUrl: string; pending?: boolean };
    assert.equal(byIdResult.pending, undefined);
    assert.equal(byIdResult.reused, true);
    assert.match(byIdResult.videoUrl, /^\/api\/settings\/test\/video\//);
    assert.equal(mock.state.submits, 1);
  },
);

test(
  "网页与 API：同一个测试并发点两次只提交一次生成任务",
  { timeout: 120_000 },
  async (t) => {
    const dir = await makeTempDir();
    const clip = path.join(dir, "source", "slow-source.mp4");
    await generateTestClip(clip, { durationSec: 1, size: "160x160" });
    const mock = await startSlowVideoGenMock(clip);
    const config = makeTestConfig(dir, {
      server: { port: 0 },
      videoGen: {
        provider: "http",
        baseUrl: mock.url,
        model: "slow-model",
        apiKey: "slow-key",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
        pollIntervalMs: 200,
        timeoutMs: 5_000,
        clipDurationSec: 3,
      },
    });
    const app = await startServer(config, silentLogger, { cwd: dir, env: {}, webDir: WEB_DIR });
    t.after(async () => {
      await app.close();
      await mock.close();
      await fs.rm(dir, { recursive: true, force: true });
    });

    const session = await setupTestAdmin(app.url);
    const request = withCookie(session.cookie);
    const payload = { kind: "videogen", prompt: "一只慢动作的猫", durationSec: 3 };

    // 模拟双击 / 两个标签页同时点测试：两个请求在同一时刻发出。
    const [first, second] = await Promise.all([
      jsonRequest(request, `${app.url}/api/settings/test`, payload),
      jsonRequest(request, `${app.url}/api/settings/test`, payload),
    ]);
    assert.equal(first.status, 200, await first.clone().text());
    assert.equal(second.status, 200, await second.clone().text());
    const a = (await first.json()) as { pending: boolean; taskId: string | null };
    const b = (await second.json()) as { pending: boolean; taskId: string | null };
    assert.equal(a.pending, true);
    assert.equal(b.pending, true);
    assert.equal(a.taskId, "task-slow");
    assert.equal(b.taskId, "task-slow");
    // 关键：只有一个 POST，第二次请求共用第一次的结果，没有重复扣费。
    assert.equal(mock.state.submits, 1);
  },
);


test(
  "角色库：按角色音色试听，返回音频并带上角色设定",
  { timeout: 120_000 },
  async (t) => {
    const dir = await makeTempDir();
    const sample = path.join(dir, "sample.mp3");
    await generateSilentAudio(sample, 0.8);
    const audioBuffer = await fs.readFile(sample);
    let received: Record<string, unknown> = {};
    const mock = http.createServer();
    mock.on("request", (req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        received = JSON.parse(raw || "{}") as Record<string, unknown>;
        res.writeHead(200, { "content-type": "audio/mpeg" });
        res.end(audioBuffer);
      });
    });
    const port = await new Promise<number>((resolve) =>
      mock.listen(0, "127.0.0.1", () => {
        const address = mock.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      }),
    );
    const config = makeTestConfig(dir, {
      server: { port: 0 },
      tts: {
        provider: "openai",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "test-key",
        model: "gpt-4o-mini-tts",
        voice: "alloy",
        rate: 1,
      },
    });
    const app = await startServer(config, silentLogger, { cwd: dir, env: {}, webDir: WEB_DIR });
    t.after(async () => {
      await app.close();
      mock.closeAllConnections?.();
      await new Promise<void>((resolve) => mock.close(() => resolve()));
      await fs.rm(dir, { recursive: true, force: true });
    });
    const session = await setupTestAdmin(app.url);
    const request = withCookie(session.cookie);
    const response = await jsonRequest(request, `${app.url}/api/cast/voice-preview`, {
      voice: "onyx",
      name: "黄乐",
      description: "45 岁男性，酒吧老板，说话沉稳",
    });
    assert.equal(response.status, 200, await response.clone().text());
    assert.match(String(response.headers.get("content-type")), /audio\/mpeg/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length > 500, "试听应返回可播放的音频");
    assert.equal(received.voice, "onyx");
    assert.ok(String(received.input).includes("黄乐"));
    assert.ok(String(received.instructions).includes("男声"));

    // 没填音色时给出明确提示，而不是报 500。
    const missing = await jsonRequest(request, `${app.url}/api/cast/voice-preview`, { name: "黄乐" });
    assert.equal(missing.status, 400);
  },
);

test(
  "配音音色列表：按供应商/模型返回，并修正跨供应商的旧音色",
  { timeout: 120_000 },
  async (t) => {
    const dir = await makeTempDir();
    const sample = path.join(dir, "sample.mp3");
    await generateSilentAudio(sample, 0.6);
    const audioBuffer = await fs.readFile(sample);
    const mock = http.createServer(async (req, res) => {
      for await (const _chunk of req) {
        // 读完请求体再响应
      }
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(audioBuffer);
    });
    const port = await new Promise<number>((resolve) =>
      mock.listen(0, "127.0.0.1", () => {
        const address = mock.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      }),
    );
    const config = makeTestConfig(dir, {
      server: { port: 0 },
      tts: {
        provider: "bailian",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "bailian-key",
        model: "MiniMax/speech-2.8-turbo",
        voice: "female-shaonv",
        rate: 1,
      },
    });
    const app = await startServer(config, silentLogger, { cwd: dir, env: {}, webDir: WEB_DIR });
    t.after(async () => {
      await app.close();
      mock.closeAllConnections?.();
      await new Promise<void>((resolve) => mock.close(() => resolve()));
      await fs.rm(dir, { recursive: true, force: true });
    });
    const session = await setupTestAdmin(app.url);
    const request = withCookie(session.cookie);

    const catalog = (await (await request(`${app.url}/api/tts/voices`)).json()) as {
      catalog: { provider: string; model: string; voices: Array<{ value: string }> };
    };
    assert.equal(catalog.catalog.provider, "bailian");
    assert.equal(catalog.catalog.model, "MiniMax/speech-2.8-turbo");
    assert.ok(catalog.catalog.voices.some((item) => item.value === "female-shaonv"));

    const qwen = (await (
      await request(`${app.url}/api/tts/voices?provider=bailian&model=qwen-tts`)
    ).json()) as { catalog: { voices: Array<{ value: string }> } };
    assert.ok(qwen.catalog.voices.some((item) => item.value === "Cherry"));

    const qwen3 = (await (
      await request(`${app.url}/api/tts/voices?provider=bailian&model=qwen3-tts-flash`)
    ).json()) as { catalog: { voices: Array<{ value: string }>; hint: string } };
    assert.ok(qwen3.catalog.voices.some((item) => item.value === "Cherry"));
    assert.doesNotMatch(qwen3.catalog.hint, /第三方/);

    const airongce = (await (
      await request(`${app.url}/api/tts/voices?provider=airongce&model=qwen-audio-3.1-tts-plus`)
    ).json()) as {
      catalog: { provider: string; model: string; voices: Array<{ value: string }>; hint: string; allowCustom: boolean };
    };
    assert.equal(airongce.catalog.provider, "airongce");
    assert.equal(airongce.catalog.model, "qwen-audio-3.1-tts-plus");
    assert.ok(airongce.catalog.voices.some((item) => item.value === "longanlingxin_v3.1"));
    assert.match(airongce.catalog.hint, /AIRONGCE/);
    assert.equal(airongce.catalog.allowCustom, true);

    // 旧角色还存着 Edge 音色：试听时按当前百炼音色替换，并告知实际使用的音色。
    const preview = await jsonRequest(request, `${app.url}/api/cast/voice-preview`, {
      voice: "zh-CN-XiaoxiaoNeural",
      name: "黄乐",
    });
    assert.equal(preview.status, 200, await preview.clone().text());
    assert.equal(decodeURIComponent(String(preview.headers.get("x-preview-voice"))), "male-qn-qingse");
    assert.equal(preview.headers.get("x-preview-provider"), "bailian");
  },
);

test(
  "配音试听：页面残留别的模型音色时自动换成当前模型音色",
  { timeout: 120_000 },
  async (t) => {
    const dir = await makeTempDir();
    const sample = path.join(dir, "sample.mp3");
    await generateSilentAudio(sample, 0.6);
    const audioBuffer = await fs.readFile(sample);
    let base = "";
    let sawVoice = "";
    const mock = http.createServer(async (req, res) => {
      if (req.url === "/audio/sample.mp3") {
        res.writeHead(200, { "content-type": "audio/mpeg" });
        res.end(audioBuffer);
        return;
      }
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const parsed = JSON.parse(raw || "{}") as { input?: { voice?: string } };
      sawVoice = parsed.input?.voice ?? "";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ output: { audio: { url: `${base}/audio/sample.mp3` } } }));
    });
    const port = await new Promise<number>((resolve) =>
      mock.listen(0, "127.0.0.1", () => {
        const address = mock.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      }),
    );
    base = `http://127.0.0.1:${port}`;
    const config = makeTestConfig(dir, {
      server: { port: 0 },
      tts: {
        provider: "bailian",
        baseUrl: base,
        apiKey: "bailian-key",
        model: "qwen-tts",
        voice: "Cherry",
        rate: 1,
      },
    });
    const app = await startServer(config, silentLogger, { cwd: dir, env: {}, webDir: WEB_DIR });
    t.after(async () => {
      await app.close();
      mock.closeAllConnections?.();
      await new Promise<void>((resolve) => mock.close(() => resolve()));
      await fs.rm(dir, { recursive: true, force: true });
    });
    const session = await setupTestAdmin(app.url);
    const request = withCookie(session.cookie);

    // 角色库可能还显示着上一个模型（MiniMax）的音色，选择后应自动换成当前 qwen-tts 的音色。
    const preview = await jsonRequest(request, `${app.url}/api/cast/voice-preview`, {
      voice: "male-qn-qingse",
      name: "黄乐",
    });
    assert.equal(preview.status, 200, await preview.clone().text());
    assert.equal(decodeURIComponent(String(preview.headers.get("x-preview-voice"))), "Cherry");
    assert.equal(sawVoice, "Cherry");
  },
);

test(
  "配音试听：Edge 供应商收到非 Edge 音色时返回明确原因",
  { timeout: 120_000 },
  async (t) => {
    const dir = await makeTempDir();
    const config = makeTestConfig(dir, {
      server: { port: 0 },
      tts: { provider: "edge", voice: "zh-CN-XiaoxiaoNeural" },
    });
    const app = await startServer(config, silentLogger, { cwd: dir, env: {}, webDir: WEB_DIR });
    t.after(async () => {
      await app.close();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const session = await setupTestAdmin(app.url);
    const request = withCookie(session.cookie);
    const response = await jsonRequest(request, `${app.url}/api/cast/voice-preview`, { voice: "Cherry" });
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error?: { message?: string } };
    assert.match(String(body.error?.message), /Edge TTS/);
  },
);

