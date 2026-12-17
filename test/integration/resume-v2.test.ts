import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { silentLogger } from "../../src/logger.js";
import { JobManager } from "../../src/server/jobs.js";
import { scopedConfigFor } from "../../src/server/workspaces.js";
import { makeTempDir, makeTestConfig } from "../helpers.js";

test("重启后同一任务只入队一次，沿用已有脚本导出 MP4",async()=>{
  const config=makeTestConfig(await makeTempDir());
  const id="20261217-110000-deadbeef";
  const dir=path.join(config.outputDir,"users","u1",id);
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,"job.json"),JSON.stringify({
    id,version:1,topic:"短剧",options:{maxSegments:1,ttsProvider:"silent",targetDurationSec:5},
    state:"running",progress:{stage:"script",percent:15,message:"脚本完成"},createdAt:new Date().toISOString()
  }));
  const jobs=new JobManager(config,silentLogger,undefined,undefined,{
    configFor:userId=>scopedConfigFor(config,userId)
  });
  await assert.rejects(jobs.resumeJob(id),/旧任务/);
  await fs.writeFile(path.join(dir,"checkpoint-v2.json"),JSON.stringify({jobId:id}));
  await fs.writeFile(path.join(dir,"script.json"),JSON.stringify({title:"保留标题",summary:"",segments:[{id:1,narration:"风来了。",keywords:[]}]}));
  const results=await Promise.allSettled([jobs.resumeJob(id),jobs.resumeJob(id)]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  for(let i=0;i<600&&["running","queued"].includes(jobs.get(id)!.state);i++) await delay(100);
  const done=jobs.get(id)!;
  assert.equal(done.state,"succeeded",done.error);
  assert.equal(done.result?.script.title,"保留标题");
  assert.ok((await fs.stat(done.result!.videoPath)).size>0);
});
