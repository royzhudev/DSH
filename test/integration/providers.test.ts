import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { WebSocketServer } from "ws";
import { runPipeline } from "../../src/pipeline.js";
import { silentLogger } from "../../src/logger.js";
import { generateSilentAudio, probeMedia } from "../../src/media/ffmpeg.js";
import { makeTempDir, makeTestConfig } from "../helpers.js";

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
}

test(
  "OpenAI 兼容的脚本与配音 HTTP 接口可完整跑通",
  { timeout: 180_000 },
  async (t) => {
    const dir = await makeTempDir();
    const audioFile = path.join(dir, "mock-tts.mp3");
    await generateSilentAudio(audioFile, 1.5);
    const audioBuffer = await fs.readFile(audioFile);
    const probe = await probeMedia(audioFile);
    assert.ok((probe.durationSec ?? 0) > 1);

    let chatCalls = 0;
    let speechCalls = 0;
    const mockServer = http.createServer((req, res) => {
      if (req.url === "/v1/chat/completions") {
        chatCalls += 1;
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          const parsed = JSON.parse(body) as { model?: string; messages?: unknown[] };
          assert.equal(parsed.model, "mock-chat");
          assert.ok(Array.isArray(parsed.messages));
          const content = JSON.stringify({
            title: "模拟模型脚本",
            summary: "由本地 mock 服务生成",
            segments: [
              { narration: "第一段模拟口播。", keywords: ["城市"] },
              { narration: "第二段模拟口播。", keywords: ["夜景"] },
              { narration: "第三段模拟口播。", keywords: ["灯光"] },
            ],
          });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content } }] }));
        });
        return;
      }
      if (req.url === "/v1/audio/speech") {
        speechCalls += 1;
        req.resume();
        req.on("end", () => {
          res.writeHead(200, { "content-type": "audio/mpeg" });
          res.end(audioBuffer);
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const port = await listen(mockServer);
    t.after(async () => {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
      mockServer.closeAllConnections?.();
      await fs.rm(dir, { recursive: true, force: true });
    });

    const config = makeTestConfig(dir, {
      script: {
        provider: "openai",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "test-key",
        model: "mock-chat",
        fallbackToOffline: false,
      },
      tts: {
        enabled: true,
        provider: "openai",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "test-key",
        model: "mock-tts",
        voice: "alloy",
        fallback: "error",
      },
    });

    const result = await runPipeline({ topic: "城市夜景", config, logger: silentLogger });
    assert.equal(chatCalls, 1);
    assert.equal(speechCalls, result.segments.length);
    assert.equal(result.script.provider, "openai");
    assert.equal(result.script.title, "模拟模型脚本");
    assert.ok(result.segments.every((segment) => segment.ttsProvider === "openai"));
    assert.ok(result.durationSec > 3);
  },
);
test("OpenAI 配音：按角色传 speed 与 instructions 表演提示", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.6);
  const audioBuffer = await fs.readFile(audio);
  let received: Record<string, unknown> = {};
  const server = http.createServer();
  server.on("request", (req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      received = JSON.parse(raw || "{}") as Record<string, unknown>;
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(audioBuffer);
    });
  });
  const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    resolve(typeof address === "object" && address ? address.port : 0);
  }));
  try {
    const { OpenAiTtsProvider } = await import("../../src/tts/openai.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "openai",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "test-key",
        model: "gpt-4o-mini-tts",
        voice: "onyx",
        rate: 0.94,
      },
    });
    const provider = new OpenAiTtsProvider(config.tts, config.cacheDir, silentLogger);
    await provider.synthesize({
      text: "合同里写着我陪。",
      cacheKey: "openai-style-test",
      rate: 0.94,
      instructions: "像短剧演员一样自然地说台词，不要朗读腔。",
    });
    assert.equal(received.voice, "onyx");
    assert.equal(received.speed, 0.94);
    assert.ok(String(received.instructions).includes("不要朗读腔"));
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("ElevenLabs 配音：按角色传 voice_id 与表演参数，返回可用的音频", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.6);
  const audioBuffer = await fs.readFile(audio);
  let path_ = "";
  let key = "";
  let body: Record<string, unknown> = {};
  const server = http.createServer();
  server.on("request", (req, res) => {
    path_ = req.url ?? "";
    key = String(req.headers["xi-api-key"] ?? "");
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      body = JSON.parse(raw || "{}") as Record<string, unknown>;
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(audioBuffer);
    });
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  try {
    const { ElevenLabsTtsProvider } = await import("../../src/tts/elevenlabs.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "elevenlabs",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "test-key",
        model: "eleven_multilingual_v2",
        voice: "voice-abc",
        rate: 1,
      },
    });
    const provider = new ElevenLabsTtsProvider(config.tts, config.cacheDir, silentLogger);
    const result = await provider.synthesize({
      text: "合同里写着我陪。",
      cacheKey: "elevenlabs-test",
      instructions: "自然一点",
    });
    assert.equal(result.provider, "elevenlabs");
    assert.ok(result.durationSec > 0.2);
    assert.equal(path_, "/v1/text-to-speech/voice-abc");
    assert.equal(key, "test-key");
    assert.equal(body.model_id, "eleven_multilingual_v2");
    assert.equal(body.text, "合同里写着我陪。");
    const settings = body.voice_settings as Record<string, unknown>;
    assert.equal(settings.style, 0.45);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("阿里百炼 qwen-tts：HTTP 合成按音色传参并下载音频", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.6);
  const audioBuffer = await fs.readFile(audio);
  let received: Record<string, unknown> = {};
  let base = "";
  const server = http.createServer((req, res) => {
    if (req.url === "/audio/sample.mp3") {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(audioBuffer);
      return;
    }
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      received = JSON.parse(raw || "{}") as Record<string, unknown>;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ output: { audio: { url: `${base}/audio/sample.mp3` } } }));
    });
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  base = `http://127.0.0.1:${port}`;
  try {
    const { BailianTtsProvider } = await import("../../src/tts/bailian.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "bailian",
        baseUrl: base,
        apiKey: "test-key",
        model: "qwen-tts",
        voice: "Cherry",
        rate: 1,
      },
    });
    const provider = new BailianTtsProvider(config.tts, config.cacheDir, silentLogger);
    const result = await provider.synthesize({ text: "合同里写着我陪。", cacheKey: "bailian-http-test" });
    assert.equal(result.provider, "bailian");
    assert.ok(result.durationSec > 0.2);
    assert.equal(received.model, "qwen-tts");
    const input = received.input as Record<string, unknown>;
    assert.equal(input.voice, "Cherry");
    assert.equal(input.text, "合同里写着我陪。");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("阿里百炼 qwen3-tts-flash：走 qwen 系列多模态 HTTP，而不是第三方 input.audio", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.6);
  const audioBuffer = await fs.readFile(audio);
  let received: Record<string, unknown> = {};
  let requestPath = "";
  let base = "";
  const server = http.createServer((req, res) => {
    if (req.url === "/audio/sample.mp3") {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(audioBuffer);
      return;
    }
    requestPath = req.url ?? "";
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      received = JSON.parse(raw || "{}") as Record<string, unknown>;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ output: { audio: { url: `${base}/audio/sample.mp3` } } }));
    });
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  base = `http://127.0.0.1:${port}`;
  try {
    const { BailianTtsProvider } = await import("../../src/tts/bailian.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "bailian",
        baseUrl: base,
        apiKey: "test-key",
        model: "qwen3-tts-flash",
        voice: "Cherry",
        rate: 1,
      },
    });
    const provider = new BailianTtsProvider(config.tts, config.cacheDir, silentLogger);
    const result = await provider.synthesize({ text: "你站住！", cacheKey: "bailian-qwen3-test" });
    assert.ok(result.durationSec > 0.2);
    assert.equal(requestPath, "/api/v1/services/aigc/multimodal-generation/generation");
    assert.equal(received.model, "qwen3-tts-flash");
    const input = received.input as Record<string, unknown>;
    assert.equal(input.voice, "Cherry");
    assert.equal(input.text, "你站住！");
    assert.equal((received as { input?: { audio?: unknown } }).input?.audio, undefined);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("阿里百炼 cosyvoice-v3：WebSocket 流式合成并校验任务参数", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.6);
  const audioBuffer = await fs.readFile(audio);
  const seen: { auth?: string; runTask?: Record<string, unknown>; text?: string } = {};
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: "/api-ws/v1/inference" });
  wss.on("connection", (socket, req) => {
    seen.auth = String(req.headers.authorization ?? "");
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as {
        header: { action: string };
        payload: Record<string, unknown>;
      };
      if (message.header.action === "run-task") {
        seen.runTask = message.payload;
        socket.send(JSON.stringify({ header: { event: "task-started", task_id: "t1" } }));
      } else if (message.header.action === "continue-task") {
        seen.text = String((message.payload.input as { text?: string }).text ?? "");
      } else if (message.header.action === "finish-task") {
        socket.send(audioBuffer, { binary: true });
        socket.send(JSON.stringify({ header: { event: "task-finished", task_id: "t1" } }));
      }
    });
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  try {
    const { BailianTtsProvider } = await import("../../src/tts/bailian.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "bailian",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "test-key",
        model: "cosyvoice-v3",
        voice: "cosyvoice-v3-clone-abc",
        rate: 1,
      },
    });
    const provider = new BailianTtsProvider(config.tts, config.cacheDir, silentLogger);
    const result = await provider.synthesize({ text: "你站住！", cacheKey: "bailian-ws-test" });
    assert.equal(result.provider, "bailian");
    assert.ok(result.durationSec > 0.2);
    assert.equal(seen.auth, "Bearer test-key");
    const params = seen.runTask?.parameters as Record<string, unknown>;
    assert.equal(seen.runTask?.model, "cosyvoice-v3");
    assert.equal(params.voice, "cosyvoice-v3-clone-abc");
    assert.equal(seen.text, "你站住！");
  } finally {
    wss.close();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("阿里百炼第三方模型：MiniMax/speech-2.8-turbo 走原生多模态接口", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.6);
  const audioBuffer = await fs.readFile(audio);
  let received: Record<string, unknown> = {};
  let requestPath = "";
  let base = "";
  const server = http.createServer((req, res) => {
    if (req.url === "/audio/sample.mp3") {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(audioBuffer);
      return;
    }
    requestPath = req.url ?? "";
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      received = JSON.parse(raw || "{}") as Record<string, unknown>;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ output: { audio: { url: `${base}/audio/sample.mp3` } } }));
    });
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  base = `http://127.0.0.1:${port}`;
  try {
    const { BailianTtsProvider } = await import("../../src/tts/bailian.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "bailian",
        baseUrl: base,
        apiKey: "bailian-key",
        model: "MiniMax/speech-2.8-turbo",
        voice: "male-qn-qingse",
        rate: 1,
      },
    });
    const provider = new BailianTtsProvider(config.tts, config.cacheDir, silentLogger);
    const result = await provider.synthesize({ text: "你站住！", cacheKey: "bailian-minimax-test" });
    assert.equal(result.provider, "bailian");
    assert.ok(result.durationSec > 0.2);
    // 必须走百炼原生多模态接口，不能再拼 compatible-mode/v1/audio/speech。
    assert.equal(requestPath, "/api/v1/services/aigc/multimodal-generation/generation");
    assert.equal(received.model, "MiniMax/speech-2.8-turbo");
    // MiniMax 官方入参是 text + voice_setting.voice_id（不再套 input.audio）。
    const input = received.input as { text?: string; voice_setting?: { voice_id?: string } };
    assert.equal(input.text, "你站住！");
    assert.equal(input.voice_setting?.voice_id, "male-qn-qingse");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("阿里百炼 MiniMax/speech-2.8-hd：兼容 output.audio 为 base64 字符串的返回", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.6);
  const audioBuffer = await fs.readFile(audio);
  let received: Record<string, unknown> = {};
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      received = JSON.parse(raw || "{}") as Record<string, unknown>;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ output: { audio: audioBuffer.toString("base64") } }));
    });
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  try {
    const { BailianTtsProvider } = await import("../../src/tts/bailian.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "bailian",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "bailian-key",
        model: "MiniMax/speech-2.8-hd",
        voice: "male-qn-qingse",
        rate: 1,
      },
    });
    const provider = new BailianTtsProvider(config.tts, config.cacheDir, silentLogger);
    const result = await provider.synthesize({ text: "这是 HD 语音", cacheKey: "bailian-minimax-hd-b64" });
    assert.ok(result.durationSec > 0.2);
    const input = received.input as { text?: string; voice_setting?: { voice_id?: string } };
    assert.equal(input.text, "这是 HD 语音");
    assert.equal(input.voice_setting?.voice_id, "male-qn-qingse");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("阿里百炼 MiniMax/speech-2.8-hd：兼容 data.audio 十六进制音频与 base_resp", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.6);
  const audioBuffer = await fs.readFile(audio);
  const server = http.createServer(async (req, res) => {
    for await (const _chunk of req) {
      // 读完请求体
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        output: {
          data: { audio: audioBuffer.toString("hex"), status: 2 },
          extra_info: { audio_format: "mp3", audio_sample_rate: 24000 },
          base_resp: { status_code: 0, status_msg: "success" },
        },
        usage: { characters: 6 },
      }),
    );
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  try {
    const { BailianTtsProvider } = await import("../../src/tts/bailian.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "bailian",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "bailian-key",
        model: "MiniMax/speech-2.8-hd",
        voice: "female-shaonv",
        rate: 1,
      },
    });
    const provider = new BailianTtsProvider(config.tts, config.cacheDir, silentLogger);
    const result = await provider.synthesize({ text: "十六进制音频", cacheKey: "bailian-minimax-hd-hex" });
    assert.ok(result.durationSec > 0.2);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("阿里百炼 MiniMax/speech-2.8-hd：SSE 分段音频拼接", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.8);
  const audioBuffer = await fs.readFile(audio);
  const middle = Math.floor(audioBuffer.length / 2);
  const first = audioBuffer.subarray(0, middle).toString("base64");
  const second = audioBuffer.subarray(middle).toString("base64");
  const server = http.createServer(async (req, res) => {
    for await (const _chunk of req) {
      // 读完请求体
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      `data: ${JSON.stringify({ output: { audio: { data: first } } })}\n\n` +
        `data: ${JSON.stringify({ output: { audio: { data: second } } })}\n\n` +
        "data: [DONE]\n\n",
    );
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  try {
    const { BailianTtsProvider } = await import("../../src/tts/bailian.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "bailian",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "bailian-key",
        model: "MiniMax/speech-2.8-hd",
        voice: "male-qn-qingse",
        rate: 1,
      },
    });
    const provider = new BailianTtsProvider(config.tts, config.cacheDir, silentLogger);
    const result = await provider.synthesize({ text: "流式音频", cacheKey: "bailian-minimax-hd-sse" });
    assert.ok(result.durationSec > 0.2);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("阿里百炼 MiniMax/speech-2.8-hd：200 但没有音频时带出模型错误信息", async () => {
  const dir = await makeTempDir();
  const server = http.createServer(async (req, res) => {
    for await (const _chunk of req) {
      // 读完请求体
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        output: { base_resp: { status_code: 2013, status_msg: "invalid params, empty field" } },
        request_id: "test-request",
      }),
    );
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  try {
    const { BailianTtsProvider } = await import("../../src/tts/bailian.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "bailian",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "bailian-key",
        model: "MiniMax/speech-2.8-hd",
        voice: "male-qn-qingse",
        rate: 1,
      },
    });
    const provider = new BailianTtsProvider(config.tts, config.cacheDir, silentLogger);
    await assert.rejects(
      () => provider.synthesize({ text: "空音频", cacheKey: "bailian-minimax-hd-empty" }),
      /invalid params, empty field/,
    );
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("阿里百炼：接口地址填完整 multimodal 地址时不再重复拼接", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.6);
  const audioBuffer = await fs.readFile(audio);
  let requestPath = "";
  let base = "";
  const server = http.createServer(async (req, res) => {
    if (req.url === "/audio/sample.mp3") {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(audioBuffer);
      return;
    }
    requestPath = req.url ?? "";
    for await (const _chunk of req) {
      // 读完请求体
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ output: { audio: { url: `${base}/audio/sample.mp3` } } }));
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  base = `http://127.0.0.1:${port}`;
  try {
    const { BailianTtsProvider } = await import("../../src/tts/bailian.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "bailian",
        baseUrl: `${base}/api/v1/services/aigc/multimodal-generation/generation`,
        apiKey: "bailian-key",
        model: "MiniMax/speech-2.8-turbo",
        voice: "male-qn-qingse",
        rate: 1,
      },
    });
    const provider = new BailianTtsProvider(config.tts, config.cacheDir, silentLogger);
    const result = await provider.synthesize({ text: "完整地址", cacheKey: "bailian-full-url-test" });
    assert.ok(result.durationSec > 0.2);
    assert.equal(requestPath, "/api/v1/services/aigc/multimodal-generation/generation");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("AIRONGCE 配音：固定 /audio/speech，补 language_type，返回可用音频", async () => {
  const dir = await makeTempDir();
  const audio = path.join(dir, "sample.mp3");
  await generateSilentAudio(audio, 0.6);
  const audioBuffer = await fs.readFile(audio);
  let path_ = "";
  let key = "";
  let body: Record<string, unknown> = {};
  const server = http.createServer();
  server.on("request", (req, res) => {
    path_ = req.url ?? "";
    key = String(req.headers.authorization ?? "");
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      body = JSON.parse(raw || "{}") as Record<string, unknown>;
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(audioBuffer);
    });
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  try {
    const { AirongceTtsProvider } = await import("../../src/tts/airongce.js");
    const config = makeTestConfig(dir, {
      tts: {
        provider: "airongce",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "sk-airongce",
        model: "qwen-audio-3.1-tts-plus",
        voice: "longanlingxin_v3.1",
        rate: 1,
        fallback: "error",
      },
    });
    // makeTestConfig 会按正式配置把地址固定到 AIRONGCE；单元测试改用本地 mock 地址。
    const provider = new AirongceTtsProvider(
      { ...config.tts, baseUrl: `http://127.0.0.1:${port}/v1` },
      config.cacheDir,
      silentLogger,
    );
    const result = await provider.synthesize({
      text: "这是 AIRONGCE 声音大模型的测试台词。",
      cacheKey: "airongce-tts-test",
    });
    assert.equal(provider.name, "airongce");
    assert.equal(path_, "/v1/audio/speech");
    assert.equal(key, "Bearer sk-airongce");
    assert.equal(body.model, "qwen-audio-3.1-tts-plus");
    assert.equal(body.voice, "longanlingxin_v3.1");
    assert.equal(body.input, "这是 AIRONGCE 声音大模型的测试台词。");
    assert.equal(body.language_type, "Auto");
    assert.equal(body.response_format, "mp3");
    assert.equal(result.provider, "airongce");
    assert.equal((await fs.stat(result.audioPath)).size > 0, true);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
