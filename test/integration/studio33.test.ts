import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {makeTempDir,makeTestConfig,generateTestClip,setupTestAdmin,withCookie} from "../helpers.js";
import {runPipeline} from "../../src/pipeline.js";
import {normalizeDraftScript} from "../../src/script/draft.js";
import {startServer} from "../../src/server/server.js";
import {silentLogger} from "../../src/logger.js";
import type {VideoGenRequest} from "../../src/types.js";

test("单镜试拍复用原始画面，修改时停止，不重复调用",async t=>{
 const dir=await makeTempDir();
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const config=makeTestConfig(dir,{tts:{enabled:false,provider:"silent"},videoGen:{provider:"http",apiKey:"mock",channel:"airongce-seedance"}});
 const clip=path.join(dir,"sample.mp4");
 await generateTestClip(clip,{durationSec:2});
 const requests:VideoGenRequest[]=[];
 const provider={name:"mock",model:"demo",async generate(request:VideoGenRequest){
   requests.push(request);return {file:clip,provider:"mock",model:"demo",durationSec:2};
 }};
 const script=normalizeDraftScript({title:"夏日",summary:"",segments:["站在海边","望向远处"].map(narration=>({narration,shot:narration,keywords:[]}))});
 const opts={config,topic:"夏日",videoGenProvider:provider,script};
 const trial=await runPipeline({...opts,script:{...script,segments:[script.segments[1]]},trial:{index:1,total:2,seconds:5}});
 assert.equal(requests.length,1);
 assert.match(requests[0].prompt,/2\/2/);
 const reuse={"1":trial.jobId};
 const full=await runPipeline({...opts,reuse});
 assert.equal(requests.length,2);
 assert.equal(full.segments.length,2);
 assert.equal(full.segments[1].source,"generated");
 script.segments[1].shot="换一个镜头";
 await assert.rejects(runPipeline({...opts,reuse}),/试片与当前设置不一致/);
 assert.equal(requests.length,2);
});

test("工作区草稿存取、更新冲突、未登录访问与无效试片拦截",async t=>{
 const dir=await makeTempDir();
 const app=await startServer(makeTestConfig(dir,{server:{port:0}}),silentLogger);
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true})});
 const request=withCookie((await setupTestAdmin(app.url)).cookie);
 const id=randomUUID(),base=app.url+"/api/drafts",url=base+"/"+id;
 const row={id,revision:0,format:6,fields:{lead:"actor"},cast:[],topic:"节目",story:"欢迎",preview:null,trials:[]};
 const put=(body:unknown)=>request(url,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
 assert.equal((await fetch(url)).status,401);
 assert.equal((await put(row)).status,200);
 assert.equal((await put(row)).status,409);
 assert.equal((await put({...row,revision:1,story:"新内容"})).status,200);
 assert.equal(((await (await request(url)).json()) as any).story,"新内容");
 assert.equal(((await (await request(base)).json()) as any)[0].title,"节目");
 const invalid=await request(app.url+"/api/videos",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({topic:"无效试拍",trialIndex:0})});
 assert.equal(invalid.status,400);
});
