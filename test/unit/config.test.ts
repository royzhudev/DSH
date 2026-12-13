import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { loadConfig, resolveScriptProvider, summarizeConfig } from "../../src/config.js";
import { AppError } from "../../src/errors.js";
import { makeTempDir } from "../helpers.js";

test("loadConfig 合并配置文件、环境变量和命令行覆盖", async () => {
  const dir = await makeTempDir();
  await fs.writeFile(
    path.join(dir, "video-agent.config.json"),
    JSON.stringify({ video: { width: 720 }, tts: { voice: "zh-CN-YunxiNeural" } }),
    "utf8",
  );
  const config = loadConfig({
    cwd: dir,
    env: { VIDEO_HEIGHT: "1000", TTS_PROVIDER: "silent" },
    overrides: { outputDir: "./custom-output" },
  });
  assert.equal(config.video.width, 720);
  assert.equal(config.video.height, 1000);
  assert.equal(config.tts.voice, "zh-CN-YunxiNeural");
  assert.equal(config.tts.provider, "silent");
  assert.equal(config.outputDir, path.join(dir, "custom-output"));
  assert.equal(config.libraryDir, path.join(dir, "materials"));
});

test("tts.enabled 默认关闭，可在配置文件里打开", async () => {
  const dir = await makeTempDir();
  const defaults = loadConfig({ cwd: dir, env: {} });
  assert.equal(defaults.tts.enabled, false);
  await fs.writeFile(
    path.join(dir, "video-agent.config.json"),
    JSON.stringify({ tts: { enabled: true, provider: "silent" } }),
    "utf8",
  );
  const config = loadConfig({ cwd: dir, env: {} });
  assert.equal(config.tts.enabled, true);
});

test("lipsync.enabled 默认关闭，可在配置文件里打开", async () => {
  const dir = await makeTempDir();
  const defaults = loadConfig({ cwd: dir, env: {} });
  assert.equal(defaults.lipsync.enabled, false);
  await fs.writeFile(
    path.join(dir, "video-agent.config.json"),
    JSON.stringify({ lipsync: { enabled: true, provider: "dashscope", apiKey: "sk-test" } }),
    "utf8",
  );
  const config = loadConfig({ cwd: dir, env: {} });
  assert.equal(config.lipsync.enabled, true);
});

test("loadConfig 拒绝不存在的显式配置文件", async () => {
  const dir = await makeTempDir();
  assert.throws(
    () => loadConfig({ cwd: dir, env: {}, configPath: "./missing.json" }),
    (error: unknown) => error instanceof AppError && error.code === "CONFIG_NOT_FOUND",
  );
});

test("AIRONGCE 配音固定接口地址和默认声音模型，只凭 Key 就能用", async () => {
  const dir = await makeTempDir();
  const config = loadConfig({
    cwd: dir,
    env: {
      TTS_PROVIDER: "airongce",
      TTS_API_KEY: "sk-airongce",
      TTS_BASE_URL: "https://example.com/other",
      TTS_MODEL: "tts-1",
      TTS_VOICE: "zh-CN-XiaoxiaoNeural",
    },
  });
  assert.equal(config.tts.provider, "airongce");
  assert.equal(config.tts.baseUrl, "https://one.airongce.com/v1");
  assert.equal(config.tts.model, "qwen-audio-3.1-tts-plus");
  assert.equal(config.tts.voice, "longanlingxin_v3.1");
});

test("AIRONGCE 配音缺少 Key 时给出明确错误", async () => {
  const dir = await makeTempDir();
  assert.throws(
    () => loadConfig({ cwd: dir, env: { TTS_ENABLED: "true", TTS_PROVIDER: "airongce" } }),
    (error: unknown) => error instanceof AppError && error.code === "CONFIG_MISSING_API_KEY",
  );
});

test("loadConfig 拒绝未知供应商", async () => {
  const dir = await makeTempDir();
  assert.throws(
    () => loadConfig({ cwd: dir, env: { TTS_PROVIDER: "unknown" } }),
    (error: unknown) => error instanceof AppError && error.code === "CONFIG_INVALID",
  );
});

test("openai 脚本供应商缺少密钥时给出明确错误", async () => {
  const dir = await makeTempDir();
  assert.throws(
    () => loadConfig({ cwd: dir, env: { SCRIPT_PROVIDER: "openai" } }),
    (error: unknown) => error instanceof AppError && error.code === "CONFIG_MISSING_API_KEY",
  );
});

test("auto 模式根据密钥选择大模型或离线模板", async () => {
  const dir = await makeTempDir();
  const noKey = loadConfig({ cwd: dir, env: {} });
  assert.equal(resolveScriptProvider(noKey), "offline");
  const withKey = loadConfig({ cwd: dir, env: { SCRIPT_API_KEY: "sk-test" } });
  assert.equal(resolveScriptProvider(withKey), "openai");
  const summary = summarizeConfig(withKey);
  assert.equal(summary.scriptProvider, "openai");
  assert.equal(summary.scriptModel, withKey.script.model);
});

test("视频尺寸会被校正为偶数", async () => {
  const dir = await makeTempDir();
  const config = loadConfig({
    cwd: dir,
    env: {},
    overrides: { video: { width: 721, height: 1081 } },
  });
  assert.equal(config.video.width, 722);
  assert.equal(config.video.height, 1082);
});

test("loadConfig 把阿里百炼的视频配置纠正为异步协议", async () => {
  const dir = await makeTempDir();
  await fs.writeFile(
    path.join(dir, "video-agent.config.json"),
    JSON.stringify({
      videoGen: {
        provider: "http",
        // 用户手选过“通用 HTTP 契约”，服务地址却是阿里百炼：这种组合必然被平台拒绝。
        protocol: "generic",
        baseUrl: "  https://dashscope.aliyuncs.com  ",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
      },
    }),
    "utf8",
  );
  const config = loadConfig({ cwd: dir, env: {} });
  assert.equal(config.videoGen.baseUrl, "https://dashscope.aliyuncs.com");
  assert.equal(config.videoGen.protocol, "dashscope");
  assert.equal(
    config.videoGen.submitPath,
    "/api/v1/services/aigc/video-generation/video-synthesis",
  );
  assert.equal(config.videoGen.pollPath, "/api/v1/tasks/{id}");
});

test("loadConfig 给只填域名的百炼地址补上 https://", async () => {
  const dir = await makeTempDir();
  const config = loadConfig({
    cwd: dir,
    env: {},
    overrides: {
      videoGen: { provider: "http", protocol: "generic", baseUrl: "dashscope.aliyuncs.com" },
    },
  });
  assert.equal(config.videoGen.baseUrl, "https://dashscope.aliyuncs.com");
  assert.equal(config.videoGen.protocol, "dashscope");
});

test("loadConfig 收回被当成服务地址的百炼完整接口地址", async () => {
  const dir = await makeTempDir();
  const config = loadConfig({
    cwd: dir,
    env: {},
    overrides: {
      videoGen: {
        provider: "http",
        baseUrl:
          "https://dashscope.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis",
        protocol: "auto",
      },
    },
  });
  assert.equal(config.videoGen.baseUrl, "https://dashscope.aliyuncs.com");
  assert.equal(config.videoGen.protocol, "auto");
});

test("loadConfig 不改动非阿里百炼地址上的通用协议", async () => {
  const dir = await makeTempDir();
  const config = loadConfig({
    cwd: dir,
    env: {},
    overrides: {
      videoGen: {
        provider: "http",
        protocol: "generic",
        baseUrl: "https://gateway.example.com",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
      },
    },
  });
  assert.equal(config.videoGen.protocol, "generic");
  assert.equal(config.videoGen.submitPath, "/v1/videos/generations");
});

test("loadConfig 把角色参考图地址默认到百炼，不沿用画面聚合平台", async () => {
  const dir = await makeTempDir();
  const config = loadConfig({
    cwd: dir,
    env: {},
    overrides: {
      videoGen: { provider: "http", protocol: "seedance", baseUrl: "https://nexus.cytain.com" },
      imageGen: { provider: "bailian", baseUrl: "" },
    },
  });
  // 旧设置里 imageGen.baseUrl 为空；它曾回退到 videoGen.baseUrl，导致百炼 Key 被发到聚合平台后 401。
  assert.equal(config.videoGen.baseUrl, "https://nexus.cytain.com");
  assert.equal(config.imageGen.baseUrl, "https://dashscope.aliyuncs.com");
  assert.equal(config.imageGen.provider, "bailian");
});

test("loadConfig 给只填域名的角色参考图地址补上 https://", async () => {
  const dir = await makeTempDir();
  const config = loadConfig({
    cwd: dir,
    env: {},
    overrides: { imageGen: { baseUrl: "dashscope.aliyuncs.com" } },
  });
  assert.equal(config.imageGen.baseUrl, "https://dashscope.aliyuncs.com");
});

test("loadConfig 接受大小写混写的供应商名并统一成小写", async () => {
  const dir = await makeTempDir();
  // 设置页把选项标签（BAILIAN）原样存进配置 / 设置文件时，创建任务不应该被判为非法供应商。
  await fs.writeFile(
    path.join(dir, "video-agent.config.json"),
    JSON.stringify({
      script: { provider: "OFFLINE" },
      tts: { provider: " BAILIAN ", fallback: "SILENT" },
      videoGen: { provider: "HTTP", protocol: "DASHSCOPE", baseUrl: "https://dashscope.aliyuncs.com" },
    }),
    "utf8",
  );
  const config = loadConfig({ cwd: dir, env: {} });
  assert.equal(config.script.provider, "offline");
  assert.equal(config.tts.provider, "bailian");
  assert.equal(config.tts.fallback, "silent");
  assert.equal(config.videoGen.provider, "http");
  assert.equal(config.videoGen.protocol, "dashscope");
});

test("loadConfig 仍然拒绝大小写归一化后依然未知的供应商", async () => {
  const dir = await makeTempDir();
  assert.throws(
    () => loadConfig({ cwd: dir, env: { TTS_PROVIDER: "NOTAPROVIDER" } }),
    (error: unknown) => error instanceof AppError && error.code === "CONFIG_INVALID",
  );
});

test("loadConfig 旧版没有 channel 的自定义画面地址仍按 custom 解释", async () => {
  const dir = await makeTempDir();
  await fs.mkdir(path.join(dir, "data"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "data", "settings.json"),
    JSON.stringify({
      videoGen: {
        provider: "http",
        protocol: "generic",
        baseUrl: "https://gateway.example.com",
        model: "custom-video-model",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
        apiKey: "custom-key",
      },
    }),
    "utf8",
  );
  const config = loadConfig({ cwd: dir, env: {} });
  assert.equal(config.videoGen.channel, "custom");
  assert.equal(config.videoGen.baseUrl, "https://gateway.example.com");
  assert.equal(config.videoGen.model, "custom-video-model");
});

test("loadConfig 默认画面渠道是 AIRONGCE", async () => {
  const dir = await makeTempDir();
  const config = loadConfig({ cwd: dir, env: {} });
  assert.equal(config.videoGen.channel, "airongce-seedance");
  assert.equal(config.videoGen.model, "seedance2.0-mini");
  assert.equal(config.videoGen.protocol, "airongce");
  assert.equal(config.videoGen.baseUrl, "https://one.airongce.com");
});

test("loadConfig 把旧版 AIRONGCE HTTP 地址迁到 HTTPS，并识别新域名", async () => {
  const dir = await makeTempDir();
  await fs.mkdir(path.join(dir, "data"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "data", "settings.json"),
    JSON.stringify({
      videoGen: {
        channel: "airongce-seedance",
        provider: "http",
        protocol: "airongce",
        baseUrl: "http://175.6.32.68:8081",
        model: "seedance2.0-fast",
        submitPath: "/custom/videos",
        pollPath: "/custom/videos/{id}",
        resultPath: "legacy.url",
        apiKey: "sk-airongce",
      },
    }),
    "utf8",
  );
  const config = loadConfig({ cwd: dir, env: {} });
  assert.equal(config.videoGen.channel, "airongce-seedance");
  assert.equal(config.videoGen.baseUrl, "https://one.airongce.com");
  assert.equal(config.videoGen.model, "seedance2.0-mini", "已下线的 fast 模型要回退到 mini");
  assert.equal(config.videoGen.submitPath, "/v1/videos");
  assert.equal(config.videoGen.pollPath, "/v1/videos/{id}");
  assert.equal(config.videoGen.resultPath, "");

  // 只填新域名和模型（没有显式 channel）时也要能推断为 AIRONGCE 渠道。
  await fs.writeFile(
    path.join(dir, "data", "settings.json"),
    JSON.stringify({
      videoGen: {
        provider: "http",
        protocol: "auto",
        baseUrl: "https://one.airongce.com/",
        model: "seedance2.5",
        submitPath: "/v1/videos",
        pollPath: "/v1/videos/{id}",
        apiKey: "sk-airongce",
      },
    }),
    "utf8",
  );
  const inferred = loadConfig({ cwd: dir, env: {} });
  assert.equal(inferred.videoGen.channel, "airongce-seedance");
  assert.equal(inferred.videoGen.baseUrl, "https://one.airongce.com");
});

test("loadConfig 把已下线的 MiniMax-H3 词易兼容选项迁到 MiniMax-H3", async () => {
  const dir = await makeTempDir();
  await fs.mkdir(path.join(dir, "data"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "data", "settings.json"),
    JSON.stringify({
      videoGen: {
        channel: "airongce-seedance",
        provider: "http",
        protocol: "airongce",
        baseUrl: "https://one.airongce.com",
        model: "MiniMax-H3:tokease",
        apiKey: "sk-airongce",
      },
    }),
    "utf8",
  );
  const config = loadConfig({ cwd: dir, env: {} });
  assert.equal(config.videoGen.model, "MiniMax-H3");
});

test("loadConfig 把 One API Lumi 的 /v1 前缀收回域名并迁移旧 Seedance 路径", async () => {
  const dir = await makeTempDir();
  await fs.mkdir(path.join(dir, "data"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "data", "settings.json"),
    JSON.stringify({
      videoGen: {
        channel: "aggregator-seedance2",
        provider: "http",
        protocol: "seedance",
        baseUrl: "https://nexus.cytain.com/v1",
        model: "doubao-seedance-2-5-260628",
        submitPath: "/v1/video/generations",
        pollPath: "/v1/video/generations/{id}",
        resultPath: "output.video_url",
        apiKey: "sk-lumi",
        pollIntervalMs: 3000,
        timeoutMs: 600000,
        clipDurationSec: 5,
      },
    }),
    "utf8",
  );
  const config = loadConfig({ cwd: dir, env: {} });
  assert.equal(config.videoGen.channel, "aggregator-seedance2");
  assert.equal(config.videoGen.baseUrl, "https://nexus.cytain.com");
  assert.equal(config.videoGen.protocol, "seedance");
  assert.equal(config.videoGen.submitPath, "/api/v3/contents/generations/tasks");
  assert.equal(config.videoGen.pollPath, "/api/v3/contents/generations/tasks/{id}");
  assert.equal(config.videoGen.resultPath, "content.video_url");
});

test("loadConfig 把旧版词易 Token 的 Seedance 设置迁到 One API Lumi", async () => {
  const dir = await makeTempDir();
  await fs.mkdir(path.join(dir, "data"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "data", "settings.json"),
    JSON.stringify({
      videoGen: {
        channel: "aggregator-seedance2",
        provider: "http",
        protocol: "seedance",
        baseUrl: "https://tokease.cn",
        model: "Seedance 2.0",
        apiKey: "sk-old",
        submitPath: "/v1/video/generations",
        pollPath: "/v1/video/generations/{id}",
        resultPath: "output.video_url",
      },
    }),
    "utf8",
  );
  const config = loadConfig({ cwd: dir, env: {} });
  assert.equal(config.videoGen.channel, "aggregator-seedance2");
  assert.equal(config.videoGen.baseUrl, "https://nexus.cytain.com");
  assert.equal(config.videoGen.model, "doubao-seedance-2-0-260128");
  assert.equal(config.videoGen.submitPath, "/api/v3/contents/generations/tasks");
  assert.equal(config.videoGen.pollPath, "/api/v3/contents/generations/tasks/{id}");
  assert.equal(config.videoGen.resultPath, "content.video_url");
  assert.equal(config.videoGen.apiKey, "sk-old");
});
