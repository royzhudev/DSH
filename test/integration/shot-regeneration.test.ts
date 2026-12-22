import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { JobManager } from "../../src/server/jobs.js";
import { silentLogger } from "../../src/logger.js";
import { probeMedia, runFfmpeg } from "../../src/media/ffmpeg.js";
import type { VideoGenProvider } from "../../src/types.js";
import { generateTestClip, makeTempDir, makeTestConfig } from "../helpers.js";

test("AIRONGCE 等非百炼渠道：按新提示词重绘单镜并保留原音轨/字幕", { timeout: 180_000 }, async () => {
  const dir = await makeTempDir();
  const config = makeTestConfig(dir, {
    video: { fps: 15, width: 360, height: 640 },
    videoGen: { channel: "none", provider: "none" },
  });
  const generatedClip = path.join(dir, "generated.mp4");
  await generateTestClip(generatedClip, { durationSec: 1.5, size: "360x640" });
  const images:(string|undefined)[]=[];
  const requests: string[] = [];
  const models:string[]=[];
  const provider: VideoGenProvider = {
    name: "fake",
    model: "fake-model",
    generate: async (request, outputDir) => {
      requests.push(request.prompt); images.push(request.image);
      await fs.mkdir(outputDir, { recursive: true });
      return { file: generatedClip, durationSec: 1.5, provider: "fake", model: "fake-model" };
    },
  };
  const jobs = new JobManager(config, silentLogger, undefined, undefined, {
    skipRestore: true,
    videoGenFactory: cfg => {models.push(cfg.videoGen.model);return provider},
  });
  try {
    const record = jobs.create("test-user", config, "重绘测试", {
      targetDurationSec: 5,
      maxSegments: 1,
      ttsProvider: "silent",
    });
    for (let i = 0; i < 240 && record.state !== "succeeded" && record.state !== "failed"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(record.state, "succeeded", record.error);
    assert.ok((record.result!.segments[0]!.cues?.length ?? 0) > 0);

    // 任务创建后模拟用户切到 AIRONGCE；重绘走通用画面生成，而不是百炼视频编辑接口。
    record.config.videoGen = {
      ...record.config.videoGen,
      channel: "airongce-seedance",
      provider: "http",
      apiKey: "test-key",
      model: "seedance2.0-mini",
      protocol:"airongce",baseUrl:"https://one.airongce.com",submitPath:"/v1/videos",
      clipDurationSec: 2,
    };
    jobs.startVideoEdit(
      record.id,
      1,
      "画面提示词：雨夜街头，红色霓虹灯，女生撑透明伞回头\n景别与运镜：近景，缓慢推镜",
      "雨夜街头，红色霓虹灯，女生撑透明伞回头",
      "近景，缓慢推镜",
    );
    for (let i = 0; i < 240 && record.edit?.status === "running"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(record.edit?.status, "succeeded", record.edit?.error);
    assert.equal(requests.length, 1);
    assert.match(requests[0] ?? "", /雨夜街头/);
    const segment = record.result!.segments[0]!;
    assert.equal(segment.edited, true);
    assert.equal(segment.shot, "近景，缓慢推镜");
    assert.equal(segment.shotPrompt, "雨夜街头，红色霓虹灯，女生撑透明伞回头");
    assert.match(segment.renderedFile ?? "", /^edits\/regen-/);
    const before=segment.renderedFile;
    record.config.videoGen.model="other";
    const longPrompt="雨夜街头".repeat(401)+"保留透明伞";
    jobs.startVideoEdit(record.id,1,"白天",longPrompt,undefined,true,true);
    for(let i=0;i<240&&String(record.edit?.status)==="running";i++)await new Promise(r=>setTimeout(r,100));
    assert.equal(record.edit?.status,"succeeded",record.edit?.error);
    assert.equal(record.result!.segments[0].renderedFile,before);
    assert.equal(models[1],"seedance2.0-mini");
    assert.equal(record.config.videoGen.model,"other");
    assert.ok(requests[1]?.includes(longPrompt));
    assert.match(requests[1]!,/白天/);
    assert.match(requests[1]!,/近景，缓慢推镜/);
    assert.match(record.result!.takes?.at(-1)?.segment.shotPrompt??"",/白天/);
    record.config.videoGen.model="seedance2.0-mini";
    assert.equal(record.result!.takes?.at(-1)?.segment.editPrompt,"白天");
    assert.ok(record.result!.takes?.at(-1)?.segment.cleanFile);
    // 模拟没有定妆快照的旧成片，返修后再删除库图，验证候选仍使用快照。
    const root=record.config.castDir;
    await fs.mkdir(root,{recursive:true});
    await runFfmpeg(["-i",generatedClip,"-frames:v","1",path.join(root,"look.jpg")]);
    record.result!.cast=["甲","乙","丙","丁","戊"].map(name=>({id:name,name,description:"红衣",kind:"character",imageFile:"look.jpg"}));
    segment.cast=record.result!.cast.slice(0,4);
    async function redraw(candidate:boolean){
      jobs.startVideoEdit(record.id,1,"优化光线",undefined,undefined,candidate);
      for(let i=0;i<240&&record.edit?.status==="running";i++)await new Promise(r=>setTimeout(r,100));
      return record.edit?.status;
    }
    assert.equal(await redraw(false),"succeeded",record.edit?.error);
    assert.match(requests[2]!,/1号为甲.*4号为丁/);
    assert.doesNotMatch(requests[2]!,/戊/);
    assert.ok((await probeMedia(images[2]!)).hasVideo);
    await fs.unlink(path.join(root,"look.jpg"));
    assert.equal(await redraw(true),"succeeded",record.edit?.error);
    assert.equal(record.result!.takes?.at(-1)?.segment.imageToVideo,true);
    await fs.unlink(path.join(path.dirname(record.result!.videoPath),record.result!.portraits!["甲"]!));
    assert.equal(await redraw(true),"failed");
    assert.match(record.edit?.error??"",/甲.*定妆图/);
    assert.equal(requests.length,4);
    const video = await probeMedia(record.result!.videoPath);
    assert.equal(video.hasVideo, true);
    assert.equal(video.hasAudio, true);
    assert.ok(Math.abs((video.durationSec ?? 0) - (record.result!.durationSec ?? 0)) < 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("ONE 多图参考保留绑定次序，不静默截断角色或降级为文本",async()=>{
  const {actorInput}=await import("../../src/videogen/actors.js");
  const dir=await makeTempDir();
  try {
    const v=makeTestConfig(dir).videoGen;
    Object.assign(v,{channel:"airongce-seedance",model:"seedance2.5"});
    const file=path.join(dir,"test.jpg");
    await fs.writeFile(file,"fixture");
    const refs=["甲","乙","丙","丁","戊"].map(name=>({role:"character" as const,name,file,url:"https://example.org/"+name}));
    const {input}=await actorInput(v,refs.slice(0,4),dir);
    assert.deepEqual(input.references,refs.slice(0,4));
    assert.equal(input.image,undefined);
    await assert.rejects(actorInput(v,refs,dir),/上限/);
    await assert.rejects(actorInput(v,[{...refs[0]!,url:undefined}],dir),/HTTPS/);
  } finally {
    await fs.rm(dir,{recursive:true,force:true});
  }
});
