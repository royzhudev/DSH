import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { buildShotPrompt } from "../../src/cast/prompt.js";
import { HttpVideoGenProvider, VideoGenPendingError } from "../../src/videogen/http.js";
import { createVideoGenProvider } from "../../src/videogen/index.js";
import { AppError } from "../../src/errors.js";
import { silentLogger } from "../../src/logger.js";
import { probeMedia, runFfmpeg } from "../../src/media/ffmpeg.js";
import { generateTestClip, generateTestImage, makeTempDir, makeTestConfig } from "../helpers.js";

interface MockVideoServer {
  url: string;
  requests: Array<Record<string, unknown>>;
  close(): Promise<void>;
}

async function startVideoMock(): Promise<MockVideoServer> {
  const requests: Array<Record<string, unknown>> = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString("utf8");
    const send = (value: unknown) => {
      res.writeHead(200, { "content-type": "application/json", "x-request-id":req.method==="POST"?"submit-id":"poll-id" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "POST" && url.pathname === "/v1/videos/generations") {
      const parsed = JSON.parse(body) as { prompt: string };
      requests.push(parsed as Record<string, unknown>);
      if (parsed.prompt.includes("fail")) {
        send({ id: "task-fail" });
        return;
      }
      if (parsed.prompt.includes("immediate")) {
        send({ data: { video_url: "/files/clip.mp4" } });
        return;
      }
      if (parsed.prompt.includes("slow")) {
        send({ task_id: "task-slow" });
        return;
      }
      send({ task_id: "task-1" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/videos/generations/task-1") {
      send({ data: { status: "succeeded", video_url: "/files/clip.mp4" } });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/videos/generations/task-slow") {
      send(
        process.env.VIDEOGEN_SLOW_DONE === "1"
          ? { data: { status: "succeeded", video_url: "/files/clip.mp4" } }
          : { data: { status: "running" } },
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/videos/generations/task-fail") {
      send({ status: "failed", error: "生成失败" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/files/clip.mp4") {
      const file = process.env.VIDEOGEN_TEST_CLIP;
      if (!file) {
        res.writeHead(500);
        res.end();
        return;
      }
      const buffer = await fs.readFile(file);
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
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

test("HTTP 文生视频：提交、轮询、下载与 ffprobe 校验", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  process.env.VIDEOGEN_TEST_CLIP = clip;
  const mock = await startVideoMock();
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        baseUrl: mock.url,
        model: "video-model",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
        clipDurationSec: 3,
        fallbackToMaterials: true,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger);
    const generated = await provider.generate({ prompt: "城市夜景", durationSec: 3 }, path.join(dir, "gen"));
    assert.equal(generated.billingId,"submit-id");
    assert.equal(generated.provider, "http");
    assert.equal(generated.model, "video-model");
    assert.equal(generated.durationSec > 0.5, true);
    assert.equal(await fs.stat(generated.file).then((stat) => stat.isFile()), true);
    const probe = await probeMedia(generated.file);
    assert.equal(probe.width, 160);

    const immediate = await provider.generate(
      { prompt: "immediate 城市夜景", durationSec: 3 },
      path.join(dir, "gen"),
    );
    assert.equal(immediate.durationSec > 0.5, true);

    await assert.rejects(
      provider.generate({ prompt: "fail 城市夜景", durationSec: 3 }, path.join(dir, "gen")),
      (error: unknown) => error instanceof AppError && error.code === "VIDEOGEN_TASK_FAILED",
    );

    // 超时后必须给出任务 ID 让调用方复用，而不是当成生成失败。
    const impatient = new HttpVideoGenProvider(
      { ...config.videoGen, timeoutMs: 700, pollIntervalMs: 100 },
      silentLogger,
    );
    await assert.rejects(
      impatient.generate({ prompt: "slow 城市夜景", durationSec: 3 }, path.join(dir, "gen")),
      (error: unknown) =>
        error instanceof VideoGenPendingError &&
        error.submitted === true &&
        error.taskId === "task-slow",
    );

    // 复用同一个任务继续查询，不再提交新的（付费）生成请求。
    process.env.VIDEOGEN_SLOW_DONE = "1";
    const resumed = await impatient.resume("task-slow", path.join(dir, "gen"));
    assert.equal(resumed.provider, "http");
    assert.equal(resumed.durationSec > 0.5, true);
    delete process.env.VIDEOGEN_SLOW_DONE;

    const disabled = makeTestConfig(dir, { videoGen: { provider: "none" } });
    assert.equal(createVideoGenProvider(disabled, silentLogger), null);
  } finally {
    delete process.env.VIDEOGEN_TEST_CLIP;
    await mock.close();
  }
});

test("HTTP 视频：本机 ffprobe 不可用时立即报错，不伪装成待出片", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  // 模拟旧版 ffprobe-static 在 arm64 上路径不存在、或系统 ffprobe 输出异常的情况：
  // 视频已下载成功，但本机无法解析。此时不能再返回 pending，否则页面会无限续查并反复下载。
  const fakeProbe = path.join(dir, "fake-ffprobe.sh");
  await fs.writeFile(fakeProbe, "#!/bin/sh\necho 'not json'\n", { mode: 0o755 });
  const outputDir = path.join(dir, "gen");
  const previousProbe = process.env.FFPROBE_PATH;
  process.env.FFPROBE_PATH = fakeProbe;
  process.env.VIDEOGEN_TEST_CLIP = clip;
  const mock = await startVideoMock();
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        baseUrl: mock.url,
        model: "video-model",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
        clipDurationSec: 3,
        fallbackToMaterials: true,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger);
    await assert.rejects(
      provider.generate({ prompt: "immediate 城市夜景", durationSec: 1 }, outputDir),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error instanceof VideoGenPendingError, false);
        assert.equal(error.code, "VIDEOGEN_INVALID_VIDEO");
        assert.match(error.message, /本机无法读取视频信息/);
        return true;
      },
    );
    // 已下载的半成品要清掉，不能在缓存里越堆越多。
    assert.deepEqual(await fs.readdir(outputDir).catch(() => []), []);
  } finally {
    delete process.env.VIDEOGEN_TEST_CLIP;
    if (previousProbe === undefined) delete process.env.FFPROBE_PATH;
    else process.env.FFPROBE_PATH = previousProbe;
    await mock.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 图生视频：提交首帧与角色参考图 data URL", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  process.env.VIDEOGEN_TEST_CLIP = clip;
  const mock = await startVideoMock();
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        baseUrl: mock.url,
        model: "video-model",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
        clipDurationSec: 3,
        fallbackToMaterials: true,
      },
    });
    const hero = path.join(dir, "cast", "hero.png");
    await fs.mkdir(path.dirname(hero), { recursive: true });
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=0x884466:s=64x64", "-frames:v", "1", hero]);

    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger);
    const generated = await provider.generate(
      {
        prompt: "林小满走进钟表店",
        durationSec: 3,
        image: hero,
        references: [{ role: "character", name: "林小满", file: hero }],
      },
      path.join(dir, "gen"),
    );
    assert.equal(generated.durationSec > 0.5, true);

    const submitted = mock.requests.at(-1);
    assert.ok(submitted, "没有捕获到提交请求");
    assert.equal(submitted.prompt, "林小满走进钟表店");
    assert.match(String(submitted.image), /^data:image\/png;base64,/);
    const references = submitted.reference_images as Array<Record<string, unknown>>;
    assert.equal(references.length, 1);
    assert.equal(references[0]!.role, "character");
    assert.equal(references[0]!.name, "林小满");
    assert.match(String(references[0]!.image), /^data:image\/png;base64,/);

    await assert.rejects(
      provider.generate(
        {
          prompt: "参考图缺失",
          durationSec: 3,
          references: [{ role: "character", name: "林小满", file: path.join(dir, "missing.png") }],
        },
        path.join(dir, "gen"),
      ),
      (error: unknown) => error instanceof AppError && error.code === "VIDEOGEN_REFERENCE_INVALID",
    );
  } finally {
    delete process.env.VIDEOGEN_TEST_CLIP;
    await mock.close();
  }
});

test("HTTP 视频：识别聚合平台常见的嵌套与数组返回结构", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  const bytes = await fs.readFile(clip);
  try {
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    const run = async (pollPayload: unknown, resultPath = "") => {
      const config = makeTestConfig(dir);
      config.videoGen = {
        ...config.videoGen,
        provider: "http",
        baseUrl: "http://videogen.test",
        model: "happyhorse-1.1-t2v",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
        pollIntervalMs: 40,
        timeoutMs: 5_000,
        clipDurationSec: 3,
        resultPath,
        fallbackToMaterials: true,
      };
      let submits = 0;
      const fetchImpl: typeof fetch = async (input, init) => {
        const url = String(input);
        if (init?.method === "POST") {
          submits += 1;
          return json({ code: 0, data: { task_id: "task_nested" } });
        }
        if (url.includes("/v1/videos/generations/task_nested")) return json(pollPayload);
        if (url.endsWith("/files/clip.mp4")) return new Response(bytes, { status: 200 });
        return new Response("{}", { status: 404 });
      };
      const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, { fetchImpl });
      const generated = await provider.generate({ prompt: "城市夜景", durationSec: 3 }, path.join(dir, "gen"));
      return { generated, submits };
    };

    // 聚合平台风格：{code:0, data:{status:"completed", output:{video_url}}}
    const nested = await run({
      code: 0,
      message: "ok",
      data: { task_id: "task_nested", status: "completed", output: { video_url: "/files/clip.mp4" } },
    });
    assert.equal(nested.generated.durationSec > 0.5, true);
    assert.equal(nested.submits, 1);

    // 更深的嵌套与数组：data.task.result.videos[0].file_url
    const deep = await run({
      data: { task: { status: "succeeded", result: { videos: [{ file_url: "/files/clip.mp4" }] } } },
    });
    assert.equal(deep.generated.durationSec > 0.5, true);

    // 状态与地址都嵌在 data.result 下
    const inResult = await run({
      data: { result: { status: "SUCCESS", url: "/files/clip.mp4" } },
    });
    assert.equal(inResult.generated.durationSec > 0.5, true);

    // 封面/缩略图不会被误当成成片
    const withThumb = await run({
      data: {
        status: "completed",
        cover: { url: "/files/cover.jpg" },
        output: { video_url: "/files/clip.mp4" },
      },
    });
    assert.equal(withThumb.generated.durationSec > 0.5, true);

    // 结构完全自定义时，用「视频地址字段」点号路径兜底
    const custom = await run({ data: { weird: { addr: "/files/clip.mp4" } } }, "data.weird.addr");
    assert.equal(custom.generated.durationSec > 0.5, true);

    // 点号路径支持数组下标
    const indexed = await run(
      { content: { clips: [{ file: { link: "/files/clip.mp4" } }] } },
      "content.clips[0].file.link",
    );
    assert.equal(indexed.generated.durationSec > 0.5, true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 视频：任务完成却没解析到地址时，提示可配置视频地址字段", async () => {
  const dir = await makeTempDir();
  try {
    const config = makeTestConfig(dir);
    config.videoGen = {
      ...config.videoGen,
      channel: "custom",
      protocol: "generic",
      provider: "http",
      baseUrl: "http://videogen.test",
      model: "video-model",
      submitPath: "/v1/videos/generations",
      pollPath: "/v1/videos/generations/{id}",
      pollIntervalMs: 40,
      timeoutMs: 5_000,
      resultPath: "data.addr",
      fallbackToMaterials: true,
    };
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (init?.method === "POST") return json({ task_id: "task-nourl" });
      if (url.includes("/v1/videos/generations/task-nourl")) {
        return json({ data: { status: "completed", weird: { somewhere: "/files/opaque-clip" } } });
      }
      return new Response("{}", { status: 404 });
    };
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, { fetchImpl });
    const error = await provider
      .generate({ prompt: "城市夜景", durationSec: 3 }, path.join(dir, "gen"))
      .then(
        () => null,
        (caught: unknown) => caught,
      );
    assert.ok(error instanceof AppError);
    assert.equal(error.code, "VIDEOGEN_INVALID_RESPONSE");
    assert.match(error.message, /没有可识别的视频地址/);
    assert.match(error.message, /视频地址字段/);
    // 响应结构摘要要出现，便于用户回报真实字段名。
    assert.match(error.message, /completed/);
    assert.match(error.message, /somewhere/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 视频：阿里百炼 DashScope 协议提交与轮询", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  const bytes = await fs.readFile(clip);
  try {
    const config = makeTestConfig(dir);
    config.videoGen = {
      ...config.videoGen,
      provider: "http",
      protocol: "auto",
      baseUrl: "https://dashscope.aliyuncs.com",
      model: "wan3.0-video",
      apiKey: "sk-bailian",
      submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
      pollPath: "/api/v1/tasks/{id}",
      pollIntervalMs: 40,
      timeoutMs: 5_000,
      clipDurationSec: 5,
      resultPath: "",
      fallbackToMaterials: true,
    };
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    const seen: Array<{ url: string; method: string; headers: Record<string, string>; body: string }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      seen.push({
        url,
        method: init?.method ?? "GET",
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ""),
      });
      if (init?.method === "POST") {
        return json({ output: { task_id: "task-dashscope", task_status: "PENDING" }, request_id: "req-1" });
      }
      if (url.includes("/api/v1/tasks/task-dashscope")) {
        return json({
          output: {
            task_id: "task-dashscope",
            task_status: "SUCCEEDED",
            video_url: "https://dashscope.aliyuncs.com/files/clip.mp4",
          },
          request_id: "req-1",
        });
      }
      if (url.endsWith("/files/clip.mp4")) return new Response(bytes, { status: 200 });
      return new Response("{}", { status: 404 });
    };
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, { fetchImpl });
    const generated = await provider.generate({ prompt: "一只橘猫在窗台上看雨", durationSec: 5 }, path.join(dir, "gen"));
    assert.equal(generated.durationSec > 0.5, true);

    // 提交协议：DashScope 异步头 + {model, input, parameters} 结构
    const submit = seen.find((item) => item.method === "POST");
    assert.ok(submit);
    assert.equal(submit.headers["X-DashScope-Async"], "enable");
    assert.equal(submit.headers.authorization, "Bearer sk-bailian");
    const body = JSON.parse(submit.body) as {
      model: string;
      input: { prompt: string };
      parameters: { duration: number; resolution?: string; ratio?: string; size?: string };
    };
    assert.equal(body.model, "wan3.0-video");
    assert.equal(body.input.prompt, "一只橘猫在窗台上看雨");
    assert.equal(body.parameters.duration, 5);
    // 万相 3.0 用 resolution + ratio，不再传 size
    assert.equal(body.parameters.resolution, "720P");
    assert.equal(body.parameters.ratio, "9:16");
    assert.equal(body.parameters.size, undefined);
    // 轮询只发一次，任务 ID 取自 output.task_id，状态取自 output.task_status
    const polls = seen.filter((item) => item.url.includes("/api/v1/tasks/"));
    assert.equal(polls.length, 1);
    // 任务查询是同步接口，不能带异步头
    assert.equal(polls[0]!.headers["X-DashScope-Async"], undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 文生视频：兼容聚合平台把成片地址放在数组/嵌套字段里", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  const shapes: Record<string, unknown> = {
    "task-array": { data: [{ status: "succeeded", url: "/files/clip.mp4" }] },
    "task-output": { status: "completed", output: { video_url: "/files/clip.mp4" } },
    "task-deep": { data: { task: { state: "SUCCESS", result: { videos: [{ url: "/files/clip.mp4" }] } } } },
    "task-thumb": { data: { status: "succeeded", thumbnail: "https://example.com/cover.jpg" } },
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const send = (value: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "POST" && url.pathname === "/v1/videos/generations") {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { prompt: string };
      send({ task_id: parsed.prompt });
      return;
    }
    const pollMatch = /^\/v1\/videos\/generations\/([a-z-]+)$/.exec(url.pathname);
    if (req.method === "GET" && pollMatch) {
      send(shapes[pollMatch[1]!] ?? { status: "running" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/files/clip.mp4") {
      const buffer = await fs.readFile(clip);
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
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        baseUrl: `http://127.0.0.1:${port}`,
        model: "aggregator-model",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
        clipDurationSec: 5,
        fallbackToMaterials: true,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger);
    for (const taskId of ["task-array", "task-output", "task-deep"]) {
      const generated = await provider.generate(
        { prompt: taskId, durationSec: 5 },
        path.join(dir, "gen"),
      );
      assert.equal(generated.durationSec > 0.5, true, `应能从 ${taskId} 取回成片`);
    }

    // 只有图片地址时不能把封面当成视频，也不能假装成功。
    await assert.rejects(
      provider.generate({ prompt: "task-thumb", durationSec: 5 }, path.join(dir, "gen")),
      (error: unknown) => error instanceof AppError && error.code === "VIDEOGEN_INVALID_RESPONSE",
    );
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }
});

test("HTTP 视频：平台报错时给出可执行的提示", async () => {
  const dir = await makeTempDir();
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        baseUrl: "https://dashscope.aliyuncs.com",
        model: "wan3.0-video",
        apiKey: "sk-test",
        submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
        pollPath: "/api/v1/tasks/{id}",
        timeoutMs: 5_000,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ code: "InvalidParameter", message: "duration is invalid", request_id: "r1" }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
    });
    await assert.rejects(
      provider.generate({ prompt: "城市夜景", durationSec: 3 }, path.join(dir, "gen")),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.match(error.message, /HTTP 400/);
        assert.match(error.message, /InvalidParameter/);
        assert.match(error.message, /duration is invalid/);
        assert.match(error.message, /5 秒/);
        return true;
      },
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 视频：百炼地址即使协议误设为通用，也按异步接口发送", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  const bytes = await fs.readFile(clip);
  try {
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    const runCase = async (overrides: Record<string, string>) => {
      const config = makeTestConfig(dir, {
        videoGen: {
          provider: "http",
          protocol: "generic",
          baseUrl: "https://dashscope.aliyuncs.com",
          model: "wan3.0-video",
          apiKey: "sk-test",
          submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
          pollPath: "/api/v1/tasks/{id}",
          pollIntervalMs: 200,
          timeoutMs: 5_000,
          ...overrides,
        },
      });
      const seen: Array<{ headers: Record<string, string>; body: string }> = [];
      const fetchImpl: typeof fetch = async (input, init) => {
        const url = String(input);
        if (init?.method === "POST") {
          seen.push({
            headers: (init?.headers ?? {}) as Record<string, string>,
            body: String(init?.body ?? ""),
          });
          return json({ output: { task_id: "task-sync-check", task_status: "PENDING" } });
        }
        if (url.includes("/api/v1/tasks/task-sync-check")) {
          return json({
            output: { task_status: "SUCCEEDED", video_url: "https://dashscope.aliyuncs.com/files/clip.mp4" },
          });
        }
        if (url.endsWith("/files/clip.mp4")) return new Response(bytes, { status: 200 });
        return new Response("{}", { status: 404 });
      };
      const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, { fetchImpl });
      await provider.generate({ prompt: "城市夜景", durationSec: 5 }, path.join(dir, "gen"));
      return seen[0];
    };

    // 协议写错成“通用”，但地址是百炼：仍要带 X-DashScope-Async 与 {model,input,parameters}
    const byHost = await runCase({});
    assert.equal(byHost.headers["X-DashScope-Async"], "enable");
    const hostBody = JSON.parse(byHost.body) as { input?: { prompt?: string } };
    assert.equal(hostBody.input?.prompt, "城市夜景");

    // 自定义域名 + 百炼提交路径：同样按异步发送
    const byPath = await runCase({
      baseUrl: "https://video-gateway.example.com",
      submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
    });
    assert.equal(byPath.headers["X-DashScope-Async"], "enable");
    const pathBody = JSON.parse(byPath.body) as { input?: { prompt?: string } };
    assert.equal(pathBody.input?.prompt, "城市夜景");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 视频：同步调用被拒时提示需要异步头", async () => {
  const dir = await makeTempDir();
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        baseUrl: "https://dashscope.aliyuncs.com",
        model: "wan3.0-video",
        apiKey: "sk-test",
        submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
        pollPath: "/api/v1/tasks/{id}",
        timeoutMs: 5_000,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            code: "AccessDenied",
            message: "current user api does not support synchronous calls",
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        ),
    });
    await assert.rejects(
      provider.generate({ prompt: "城市夜景", durationSec: 5 }, path.join(dir, "gen")),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.match(error.message, /X-DashScope-Async/);
        assert.match(error.message, /异步/);
        // 同步调用被拒不是密钥问题，不该给“API Key 无效”的错误建议
        assert.doesNotMatch(error.message, /API Key 无效/);
        return true;
      },
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 文生视频：平台只支持同步时自动去掉异步头重试", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  const posts: Array<{ async: string | undefined; body: string }> = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (req.method === "POST") {
      posts.push({
        async: req.headers["x-dashscope-async"] as string | undefined,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (req.headers["x-dashscope-async"]) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            code: "AccessDenied",
            message: "current user api does not support asynchronous calls",
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ output: { video_url: "/files/clip.mp4" } }));
      return;
    }
    if (url.pathname === "/files/clip.mp4") {
      const buffer = await fs.readFile(clip);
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
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        baseUrl: `http://127.0.0.1:${port}`,
        model: "wan-sync-only",
        apiKey: "sk-test",
        // 路径是百炼视频接口 → 默认带异步头，但平台说只支持同步。
        submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
        pollPath: "/api/v1/tasks/{id}",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
        clipDurationSec: 5,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger);
    const generated = await provider.generate({ prompt: "同步出片", durationSec: 5 }, path.join(dir, "gen"));
    assert.equal(generated.durationSec > 0.5, true);
    assert.equal(posts.length, 2);
    assert.equal(posts[0]!.async, "enable");
    assert.equal(posts[1]!.async, undefined);
    // 两次都按百炼的 {model, input, parameters} 组装，只是请求头不同。
    const body = JSON.parse(posts[1]!.body) as { model: string; input: { prompt: string } };
    assert.equal(body.model, "wan-sync-only");
    assert.equal(body.input.prompt, "同步出片");
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }
});

test("HTTP 文生视频：平台要求异步时自动补上 X-DashScope-Async 重试", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  const posts: Array<string | undefined> = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (req.method === "POST") {
      posts.push(req.headers["x-dashscope-async"] as string | undefined);
      if (!req.headers["x-dashscope-async"]) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            code: "AccessDenied",
            message: "current user api does not support synchronous calls",
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ video_url: "/files/clip.mp4" }));
      return;
    }
    if (url.pathname === "/files/clip.mp4") {
      const buffer = await fs.readFile(clip);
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
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        baseUrl: `http://127.0.0.1:${port}`,
        // 通用协议本来不带异步头，平台却要求异步。
        protocol: "generic",
        model: "generic-model",
        apiKey: "sk-test",
        submitPath: "/v1/videos/generations",
        pollPath: "/v1/videos/generations/{id}",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
        clipDurationSec: 5,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger);
    const generated = await provider.generate({ prompt: "异步出片", durationSec: 5 }, path.join(dir, "gen"));
    assert.equal(generated.durationSec > 0.5, true);
    assert.equal(posts.length, 2);
    assert.equal(posts[0], undefined);
    assert.equal(posts[1], "enable");
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }
});


test("HTTP 视频：万相 3.0 的图生视频首帧走 media[type=first_frame]", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  const bytes = await fs.readFile(clip);
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        protocol: "dashscope",
        baseUrl: "https://dashscope.aliyuncs.com",
        model: "wan3.0-video",
        apiKey: "sk-test",
        submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
        pollPath: "/api/v1/tasks/{id}",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
      },
    });
    const hero = path.join(dir, "cast", "hero.png");
    await fs.mkdir(path.dirname(hero), { recursive: true });
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=0x884466:s=64x64", "-frames:v", "1", hero]);
    let body: Record<string, unknown> | undefined;
    const fetchImpl: typeof fetch = async (input, init) => {
      if ((init?.method ?? "GET") === "POST") {
        body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ output: { task_id: "task-wan3", task_status: "PENDING" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (String(input).endsWith("/files/clip.mp4")) return new Response(bytes, { status: 200 });
      return new Response(
        JSON.stringify({
          output: { task_status: "SUCCEEDED", video_url: "https://dashscope.aliyuncs.com/files/clip.mp4" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, { fetchImpl });
    await provider.generate({ prompt: "雨夜街道", durationSec: 5, image: hero }, path.join(dir, "gen"));

    const input = body?.input as { media?: Array<{ type: string; url: string }>; img_url?: string };
    const parameters = body?.parameters as { resolution?: string; ratio?: string; duration?: number };
    assert.equal(parameters.resolution, "720P");
    assert.equal(parameters.ratio, "9:16");
    assert.equal(parameters.duration, 5);
    assert.equal(input.media?.[0]?.type, "first_frame");
    assert.match(String(input.media?.[0]?.url), /^data:image\/png;base64,/);
    assert.equal(input.img_url, undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 视频：异步调用被拒时提示改回同步协议", async () => {
  const dir = await makeTempDir();
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        baseUrl: "https://dashscope.aliyuncs.com",
        model: "wan3.0-video",
        apiKey: "sk-test",
        submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
        pollPath: "/api/v1/tasks/{id}",
        timeoutMs: 5_000,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ code: "AccessDenied", message: "current user api does not support asynchronous calls" }),
          { status: 403, headers: { "content-type": "application/json" } },
        ),
    });
    await assert.rejects(
      provider.generate({ prompt: "城市夜景", durationSec: 5 }, path.join(dir, "gen")),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.match(error.message, /同步/);
        assert.doesNotMatch(error.message, /需要请求头 X-DashScope-Async: enable/);
        return true;
      },
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 视频：提交成功但查询被拒时，保留任务 ID 交给调用方续查", async () => {
  const dir = await makeTempDir();
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        protocol: "dashscope",
        baseUrl: "https://dashscope.aliyuncs.com",
        model: "wan3.0-video",
        apiKey: "sk-test",
        submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
        pollPath: "/api/v1/tasks/{id}",
        pollIntervalMs: 200,
        timeoutMs: 5_000,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, {
      fetchImpl: async (input, init) => {
        if ((init?.method ?? "GET") === "POST") {
          return new Response(
            JSON.stringify({ output: { task_id: "task-poll-denied", task_status: "PENDING" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({ code: "AccessDenied", message: "current user api does not support asynchronous calls" }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      },
    });
    await assert.rejects(
      provider.generate({ prompt: "城市夜景", durationSec: 5 }, path.join(dir, "gen")),
      (error: unknown) => {
        assert.ok(error instanceof VideoGenPendingError, `应保留任务，实际：${String(error)}`);
        assert.equal(error.taskId, "task-poll-denied");
        assert.equal(error.submitted, true);
        assert.match(error.message, /task-poll-denied/);
        return true;
      },
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 视频：万相 3.0 把角色库参考图放进 media[type=reference_image]", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  const bytes = await fs.readFile(clip);
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        protocol: "dashscope",
        baseUrl: "https://dashscope.aliyuncs.com",
        model: "wan3.0-video",
        apiKey: "sk-test",
        submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
        pollPath: "/api/v1/tasks/{id}",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
      },
    });
    const hero = path.join(dir, "cast", "hero.png");
    const extra = path.join(dir, "cast", "cafe.png");
    await fs.mkdir(path.dirname(hero), { recursive: true });
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=0x884466:s=64x64", "-frames:v", "1", hero]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=0x223344:s=64x64", "-frames:v", "1", extra]);
    let body: Record<string, unknown> | undefined;
    const fetchImpl: typeof fetch = async (input, init) => {
      if ((init?.method ?? "GET") === "POST") {
        body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ output: { task_id: "task-wan3-ref", task_status: "PENDING" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (String(input).endsWith("/files/clip.mp4")) return new Response(bytes, { status: 200 });
      return new Response(
        JSON.stringify({
          output: { task_status: "SUCCEEDED", video_url: "https://dashscope.aliyuncs.com/files/clip.mp4" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, { fetchImpl });
    await provider.generate(
      {
        prompt: "女主在咖啡馆说话",
        durationSec: 5,
        image: hero,
        references: [
          { role: "character", name: "女主", file: hero },
          { role: "prop", name: "咖啡馆", file: extra },
        ],
      },
      path.join(dir, "gen"),
    );

    const input = body?.input as {
      media?: Array<{ type: string; url: string }>;
      img_url?: string;
    };
    const media = input.media ?? [];
    assert.equal(media.length, 2, "两张角色/场景参考图都要传给平台");
    assert.equal(media.every((item) => item.type === "reference_image"), true);
    assert.match(String(media[0]?.url), /^data:image\/png;base64,/);
    // 首帧与参考图互斥：有参考图时不再单独传 first_frame，避免平台报错。
    assert.equal(media.some((item) => item.type === "first_frame"), false);
    assert.equal(input.img_url, undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP 视频：没有参考图时万相 3.0 仍用首帧，且参考图最多 10 张", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  const bytes = await fs.readFile(clip);
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        provider: "http",
        protocol: "dashscope",
        baseUrl: "https://dashscope.aliyuncs.com",
        model: "wan3.0-video",
        apiKey: "sk-test",
        submitPath: "/api/v1/services/aigc/video-generation/video-synthesis",
        pollPath: "/api/v1/tasks/{id}",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
      },
    });
    const hero = path.join(dir, "cast", "hero.png");
    await fs.mkdir(path.dirname(hero), { recursive: true });
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=0x884466:s=64x64", "-frames:v", "1", hero]);
    const bodies: Array<Record<string, unknown>> = [];
    let taskSeq = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      if ((init?.method ?? "GET") === "POST") {
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        taskSeq += 1;
        return new Response(
          JSON.stringify({ output: { task_id: `task-${taskSeq}`, task_status: "PENDING" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (String(input).endsWith("/files/clip.mp4")) return new Response(bytes, { status: 200 });
      return new Response(
        JSON.stringify({
          output: { task_status: "SUCCEEDED", video_url: "https://dashscope.aliyuncs.com/files/clip.mp4" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger, { fetchImpl });

    await provider.generate({ prompt: "无参考图", durationSec: 5, image: hero }, path.join(dir, "gen"));
    const first = (bodies[0]?.input as { media?: Array<{ type: string }> }).media ?? [];
    assert.equal(first[0]?.type, "first_frame");

    // 12 张参考图只发前 10 张（平台上限）。
    const many = Array.from({ length: 12 }, (_, index) => ({
      role: "character" as const,
      name: `角色${index + 1}`,
      file: hero,
    }));
    await provider.generate(
      { prompt: "参考图超限", durationSec: 5, references: many },
      path.join(dir, "gen"),
    );
    const second = (bodies[1]?.input as { media?: Array<{ type: string }> }).media ?? [];
    assert.equal(second.length, 10);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test("分镜提示词：包含本镜内容，并可按机位变化避免相邻分镜重复", () => {
  const segment = {
    id: 1,
    narration: "黄乐：这杯酒算我敬两位。",
    lines: [{ speaker: "黄乐", text: "这杯酒算我敬两位。" }],
    keywords: ["酒吧"],
    scene: "酒吧，夜晚",
    shot: "中景",
  };
  const base = buildShotPrompt({ topic: "酒吧误会", index: 2, total: 4, segment, cast: [] });
  assert.ok(base.includes("这杯酒算我敬两位"), "提示词必须带上本镜台词");
  const varied = buildShotPrompt({
    topic: "酒吧误会",
    index: 2,
    total: 4,
    segment,
    cast: [],
    variation: "近景，人物半身，背景虚化",
  });
  assert.notEqual(base, varied);
  assert.ok(varied.includes("近景"));
});

test("分镜提示词：长角色设定被截断时仍保留最前面的画风", () => {
  const cast = Array.from({ length: 10 }, (_, index) => ({
    id: `cast-${index}`,
    kind: "character" as const,
    name: `角色${index + 1}`,
    description: "很长的外观设定，".repeat(60),
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
  const prompt = buildShotPrompt({
    topic: "长提示词画风测试",
    index: 1,
    total: 6,
    segment: {
      id: 1,
      narration: "这一镜要检查画风是否还在。",
      keywords: ["测试"],
      scene: "很长的场景描述，".repeat(80),
      shot: "很长的镜头描述，".repeat(80),
    },
    cast,
    styleSuffix: "竖屏 9:16，2D 动漫风格，清晰线稿与赛璐璐上色。",
  });
  assert.equal(prompt.length, 1500, "提示词仍应遵守 1500 字上限");
  const styleIndex = prompt.indexOf("2D 动漫风格");
  assert.ok(styleIndex >= 0 && styleIndex < 120, "画风必须出现在提示词最前面");
  assert.match(prompt, /全片统一画面风格/);
  assert.match(prompt, /不要切换成其他画风/);
});

test("HTTP 视频：One API Lumi Seedance 用 content[] 提交纯文字任务并轮询成片", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  let submitBody: Record<string, unknown> | undefined;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const send = (value: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "POST" && url.pathname === "/api/v3/contents/generations/tasks") {
      submitBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      send({ id: "task-seedance", model: "doubao-seedance-2-5-260628" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/v3/contents/generations/tasks/task-seedance") {
      send({
        id: "task-seedance",
        status: "succeeded",
        content: { video_url: "/files/clip.mp4" },
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/files/clip.mp4") {
      const buffer = await fs.readFile(clip);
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
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        channel: "aggregator-seedance2",
        provider: "http",
        protocol: "seedance",
        baseUrl: `http://127.0.0.1:${port}`,
        model: "doubao-seedance-2-5-260628",
        apiKey: "sk-lumi",
        submitPath: "/api/v3/contents/generations/tasks",
        pollPath: "/api/v3/contents/generations/tasks/{id}",
        resultPath: "content.video_url",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
        clipDurationSec: 4,
        fallbackToMaterials: true,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger);
    const generated = await provider.generate(
      { prompt: "黄昏海岸线，电影级光影", durationSec: 3 },
      path.join(dir, "gen"),
    );
    assert.equal(generated.model, "doubao-seedance-2-5-260628");
    assert.equal(generated.durationSec > 0.5, true);
    assert.ok(submitBody, "应提交到 One API Lumi 任务接口");
    assert.equal(submitBody!.model, "doubao-seedance-2-5-260628");
    assert.deepEqual(submitBody!.content, [
      { type: "text", text: "黄昏海岸线，电影级光影" },
    ]);
    // 2.5 时长 4–30 秒，3 秒测试请求按 4 秒提交。
    assert.equal(submitBody!.duration, 4);
    assert.equal(submitBody!.resolution, "720p");
    assert.equal(submitBody!.ratio, "9:16");
    assert.equal("prompt" in submitBody!, false);
    assert.equal("images" in submitBody!, false);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }
});

test("HTTP 视频：One API Lumi Seedance 公网首帧走 first_frame 并自适应比例", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  let submitBody: Record<string, unknown> | undefined;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const send = (value: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "POST" && url.pathname === "/api/v3/contents/generations/tasks") {
      submitBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      send({ id: "task-frame" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/v3/contents/generations/tasks/task-frame") {
      send({ id: "task-frame", status: "succeeded", content: { video_url: "/files/clip.mp4" } });
      return;
    }
    if (req.method === "GET" && url.pathname === "/files/clip.mp4") {
      const buffer = await fs.readFile(clip);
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
  try {
    const config = makeTestConfig(dir, {
      videoGen: {
        channel: "aggregator-seedance2",
        provider: "http",
        protocol: "seedance",
        baseUrl: `http://127.0.0.1:${port}`,
        model: "doubao-seedance-2-5-260628",
        apiKey: "sk-lumi",
        submitPath: "/api/v3/contents/generations/tasks",
        pollPath: "/api/v3/contents/generations/tasks/{id}",
        resultPath: "content.video_url",
        pollIntervalMs: 200,
        timeoutMs: 10_000,
        clipDurationSec: 4,
        fallbackToMaterials: true,
      },
    });
    const provider = new HttpVideoGenProvider(config.videoGen, silentLogger);
    await provider.generate(
      {
        prompt: "从这张首帧开始缓慢推进",
        durationSec: 8,
        image: "https://cdn.example.com/first.png",
      },
      path.join(dir, "gen"),
    );
    assert.ok(submitBody);
    assert.equal(submitBody!.duration, 8);
    assert.equal(submitBody!.ratio, "adaptive");
    assert.deepEqual(submitBody!.content, [
      { type: "text", text: "从这张首帧开始缓慢推进" },
      {
        type: "image_url",
        image_url: { url: "https://cdn.example.com/first.png" },
        role: "first_frame",
      },
    ]);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }
});

test("HTTP 视频：One API Lumi Seedance 拒绝本地 data URL 参考图", async () => {
  const dir = await makeTempDir();
  const image = path.join(dir, "reference.png");
  await generateTestImage(image);
  const config = makeTestConfig(dir, {
    videoGen: {
      channel: "aggregator-seedance2",
      provider: "http",
      protocol: "seedance",
      baseUrl: "http://127.0.0.1:1",
      model: "doubao-seedance-2-0-260128",
      apiKey: "sk-lumi",
      submitPath: "/api/v3/contents/generations/tasks",
      pollPath: "/api/v3/contents/generations/tasks/{id}",
      pollIntervalMs: 200,
      timeoutMs: 10_000,
      clipDurationSec: 4,
      fallbackToMaterials: true,
    },
  });
  const provider = new HttpVideoGenProvider(config.videoGen, silentLogger);
  await assert.rejects(
    provider.generate({ prompt: "人物特写", durationSec: 5, image }, path.join(dir, "gen")),
    (error: unknown) =>
      error instanceof AppError && error.code === "VIDEOGEN_PUBLIC_MEDIA_REQUIRED",
  );
});

test("HTTP 视频：auto 协议识别 AIRONGCE 新旧地址", async () => {
  const dir = await makeTempDir();
  const base = makeTestConfig(dir).videoGen;
  const protocolOf = (baseUrl: string) =>
    (
      new HttpVideoGenProvider(
        { ...base, protocol: "auto", baseUrl, model: "seedance2.5" },
        silentLogger,
      ) as unknown as { protocol: () => string }
    ).protocol();
  assert.equal(protocolOf("https://one.airongce.com"), "airongce");
  assert.equal(protocolOf("https://one.airongce.com/"), "airongce");
  assert.equal(protocolOf("http://175.6.32.68:8081"), "airongce");
});

test("HTTP 视频：AIRONGCE 外部签名成片直链不携带 API 鉴权头", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "airongce-external.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  let externalAuthorization = "";
  let externalContentType = "";
  const external = http.createServer(async (req, res) => {
    externalAuthorization = String(req.headers.authorization ?? "");
    externalContentType = String(req.headers["content-type"] ?? "");
    res.writeHead(200, { "content-type": "video/mp4" });
    res.end(await fs.readFile(clip));
  });
  await new Promise<void>((resolve) => external.listen(0, "127.0.0.1", () => resolve()));
  const externalAddress = external.address();
  const externalPort = typeof externalAddress === "object" && externalAddress ? externalAddress.port : 0;
  const signedUrl = `http://127.0.0.1:${externalPort}/signed-result.mp4?signature=abc`;
  const api = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (value: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "POST" && url.pathname === "/v1/videos") {
      send({ id: "task-external", task_id: "task-external", status: "queued" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/videos/task-external") {
      send({
        id: "task-external",
        status: "completed",
        output: { video_url: signedUrl },
      });
      return;
    }
    send({ error: { message: "not found" } });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", () => resolve()));
  const apiAddress = api.address();
  const apiPort = typeof apiAddress === "object" && apiAddress ? apiAddress.port : 0;
  try {
    const settings = {
      ...makeTestConfig(dir).videoGen,
      channel: "airongce-seedance" as const,
      provider: "http" as const,
      protocol: "airongce" as const,
      baseUrl: `http://127.0.0.1:${apiPort}`,
      apiKey: "air-token",
      model: "seedance2.5",
      resolution: "720P",
      ratio: "16:9",
      submitPath: "/v1/videos",
      pollPath: "/v1/videos/{id}",
      pollIntervalMs: 50,
      timeoutMs: 5_000,
      clipDurationSec: 5,
      resultPath: "",
    };
    const generated = await new HttpVideoGenProvider(settings, silentLogger).generate(
      { prompt: "固定镜头，一棵树在微风中轻轻摇动", durationSec: 5 },
      path.join(dir, "gen"),
    );
    assert.equal(generated.durationSec > 0.5, true);
    assert.equal(externalAuthorization, "", "OSS 签名直链不能收到 Bearer 令牌，否则签名校验会 403");
    assert.equal(externalContentType, "", "签名直链也不能收到 application/json");
  } finally {
    await new Promise<void>((resolve) => external.close(() => resolve()));
    await new Promise<void>((resolve) => api.close(() => resolve()));
  }
});

test("HTTP 视频：AIRONGCE Seedance 扁平协议、任务查询与带鉴权下载", async () => {
  const dir = await makeTempDir();
  const clip = path.join(dir, "airongce-clip.mp4");
  await generateTestClip(clip, { durationSec: 1, size: "160x160" });
  process.env.VIDEOGEN_TEST_CLIP = clip;

  const submitted: Array<Record<string, unknown>> = [];
  const downloadedAuth: string[] = [];
  let polls = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (value: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "POST" && url.pathname === "/v1/videos") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      submitted.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      send({ id: "task-air", task_id: "task-air", status: "queued" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/videos/task-air") {
      polls += 1;
      // 平台生成期间偶发 5xx 时，客户端必须继续查询同一个任务，而不是判定超时。
      if (polls === 1) {
        send({ error: { message: "temporarily unavailable" } }, 503);
        return;
      }
      send({ id: "task-air", status: polls > 2 ? "SUCCESS" : "IN_PROGRESS" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/videos/task-air/content") {
      downloadedAuth.push(String(req.headers.authorization ?? ""));
      res.writeHead(200, { "content-type": "video/mp4" });
      res.end(await fs.readFile(clip));
      return;
    }
    send({ error: { message: "not found" } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  try {
    const settings = {
      ...makeTestConfig(dir).videoGen,
      channel: "airongce-seedance" as const,
      provider: "http" as const,
      protocol: "airongce" as const,
      baseUrl,
      apiKey: "air-token",
      model: "seedance2.5",
      resolution: "1080P",
      ratio: "9:16",
      submitPath: "/v1/videos",
      pollPath: "/v1/videos/{id}",
      pollIntervalMs: 50,
      timeoutMs: 5_000,
      clipDurationSec: 5,
      resultPath: "",
    };
    const provider = new HttpVideoGenProvider(settings, silentLogger);
    const generated = await provider.generate(
      {
        prompt: "把视频中的天空调整为黄昏",
        durationSec: 40,
        imageUrl: "https://cdn.example.com/first.png",
        generateAudio: true,
        references: [
          { role: "character", name: "林小满", file: "https://cdn.example.com/ref.png" },
        ],
      },
      path.join(dir, "gen"),
    );
    assert.equal(generated.provider, "http");
    assert.equal(generated.durationSec > 0.5, true);
    assert.equal(submitted.length, 1);
    const body = submitted[0]!;
    assert.equal(body.model, "seedance2.5");
    assert.equal(body.duration, 30, "2.5 最长 30 秒，超长请求要收敛到上限");
    assert.equal(body.resolution, "1080P");
    assert.equal(body.ratio, "9:16");
    assert.deepEqual(body.metadata, { generate_audio: true });
    const legacy = new HttpVideoGenProvider(
      { ...settings, resolution: "1280*720", ratio: "" },
      silentLogger,
    ) as unknown as {
      submitBody: (
        request: { prompt: string; durationSec: number },
        image: undefined,
        references: [],
      ) => Record<string, unknown>;
    };
    const legacyBody = legacy.submitBody({ prompt: "旧配置的镜头", durationSec: 5 }, undefined, []);
    assert.equal(legacyBody.resolution, "720P", "旧的像素尺寸要回退到文档里的 720P");
    assert.equal(legacyBody.ratio, "16:9", "未选比例时按文档默认 16:9");
    assert.deepEqual(legacyBody.metadata, { generate_audio: false }, "开启配音时不应要求 Seedance 生成音轨");
    const h3 = new HttpVideoGenProvider(
      { ...settings, model: "MiniMax-H3", ratio: "" },
      silentLogger,
    ) as unknown as {
      submitBody: (
        request: { prompt: string; durationSec: number },
        image: undefined,
        references: [],
      ) => Record<string, unknown>;
    };
    const h3Body = h3.submitBody({ prompt: "一段带环境声的镜头", durationSec: 12 }, undefined, []);
    assert.equal(h3Body.model, "MiniMax-H3");
    assert.equal(h3Body.resolution, "768P");
    assert.equal(h3Body.ratio, "16:9");
    assert.equal(h3Body.duration, 12);
    assert.equal("metadata" in h3Body, false);

    const multi = new HttpVideoGenProvider(settings, silentLogger) as unknown as {
      submitBody: (
        request: { prompt: string; durationSec: number },
        image: undefined,
        references: Array<{ role: string; name: string; image: string }>,
      ) => Record<string, unknown>;
    };
    const multiBody = multi.submitBody({ prompt: "三个人在会议室", durationSec: 5 }, undefined, [
      { role: "prop", name: "计算器", image: "https://cdn.example.com/prop.png" },
      { role: "character", name: "林小满", image: "https://cdn.example.com/lin.png" },
      { role: "character", name: "猪猪侠", image: "https://cdn.example.com/zhu.png" },
    ]);
    assert.deepEqual(multiBody.images, [
      "https://cdn.example.com/lin.png",
      "https://cdn.example.com/zhu.png",
      "https://cdn.example.com/prop.png",
    ], "Seedance 应按角色优先提交多张参考图");
    const overLimit = multi.submitBody({ prompt: "五个人在会议室", durationSec: 5 }, undefined, [
      { role: "character", name: "角色1", image: "https://cdn.example.com/1.png" },
      { role: "character", name: "角色2", image: "https://cdn.example.com/2.png" },
      { role: "character", name: "角色3", image: "https://cdn.example.com/3.png" },
      { role: "character", name: "角色4", image: "https://cdn.example.com/4.png" },
      { role: "character", name: "角色5", image: "https://cdn.example.com/5.png" },
    ]);
    assert.deepEqual(overLimit.images, [
      "https://cdn.example.com/1.png",
      "https://cdn.example.com/2.png",
      "https://cdn.example.com/3.png",
      "https://cdn.example.com/4.png",
    ], "Seedance 最多提交 4 张参考图");
    assert.equal("first_frame_url" in multiBody, false, "有参考图时不应再传首帧");

    const h3multi = new HttpVideoGenProvider(
      { ...settings, model: "MiniMax-H3", ratio: "" },
      silentLogger,
    ) as unknown as typeof multi;
    const h3multiBody = h3multi.submitBody({ prompt: "三个人在会议室", durationSec: 5 }, undefined, [
      { role: "character", name: "林小满", image: "https://cdn.example.com/lin.png" },
      { role: "character", name: "猪猪侠", image: "https://cdn.example.com/zhu.png" },
    ]);
    assert.deepEqual(h3multiBody.images, [
      "https://cdn.example.com/lin.png",
      "https://cdn.example.com/zhu.png",
    ], "H3 实测支持多张参考图");

    assert.deepEqual(body.images, ["https://cdn.example.com/ref.png"]);
    assert.equal("first_frame_url" in body, false, "有参考图时不应再传首帧");
    assert.equal(polls, 3, "首次查询 503 后应继续查询并成功");
    assert.equal(downloadedAuth.length, 1);
    assert.equal(downloadedAuth[0], "Bearer air-token");
    assert.equal(await fs.stat(generated.file).then((stat) => stat.size > 0), true);
    await assert.rejects(
      provider.generate(
        { prompt: "http 图片", durationSec: 5, imageUrl: "http://cdn.example.com/first.png" },
        path.join(dir, "gen-http"),
      ),
      (error: unknown) =>
        error instanceof AppError && error.code === "VIDEOGEN_PUBLIC_MEDIA_REQUIRED",
    );
  } finally {
    delete process.env.VIDEOGEN_TEST_CLIP;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }
});

test("ONE Mini 本地单首帧用 image，其他型号仍要求公网图片",async()=>{
  const dir=await makeTempDir();
  const file=path.join(dir,"robot.jpg");
  await generateTestImage(file);
  const settings={...makeTestConfig(dir).videoGen,channel:"airongce-seedance" as const,
    protocol:"airongce" as const,baseUrl:"https://one.airongce.com",submitPath:"/v1/videos",
    model:"seedance2.0-mini",apiKey:"mock",ratio:"16:9",resolution:"480P"};
  const bodies:Record<string,unknown>[]=[];
  const fetchImpl:typeof fetch=async(_url,init)=>{
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({error:{message:"test-stop"}},{status:400});
  };
  for(const model of ["seedance2.0-mini","seedance2.5"]){
    const provider=new HttpVideoGenProvider({...settings,model},silentLogger,{fetchImpl});
    await assert.rejects(provider.generate({prompt:"口播",image:file,durationSec:4,generateAudio:true},dir));
  }
  assert.equal(bodies.length,1);
  assert.match(String(bodies[0].image),/^data:image\/jpeg;base64,/);
  assert.equal(bodies[0].first_frame_url,undefined);
  assert.deepEqual(bodies[0].metadata,{generate_audio:true});
  assert.equal(bodies[0].ratio,"16:9");
});
