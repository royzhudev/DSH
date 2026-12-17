import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {silentLogger} from "../../src/logger.js";
import {JobManager} from "../../src/server/jobs.js";
import {ProjectQueue} from "../../src/server/projects.js";
import {scopedConfigFor} from "../../src/server/workspaces.js";
import {makeTempDir,makeTestConfig} from "../helpers.js";

test("后台计划：限额、隔离、幂等、停机恢复、自动制作与挂载归档",async t=>{
 const tmp=await makeTempDir(),root=path.join(tmp,"queue");
 const base=makeTestConfig(tmp,{script:{provider:"openai",apiKey:"mock-test",maxSegments:1},tts:{provider:"silent",enabled:true}});
 const configFor=(id:string)=>scopedConfigFor(base,id);
 const resolveConfig=async(id:string)=>configFor(id);
 const init=()=>{
   const jobs=new JobManager(base,silentLogger,undefined,undefined,{configFor,resolveConfig});
   const projects=new ProjectQueue(root,jobs,resolveConfig,silentLogger,{DSH_ARCHIVE_DIR:tmp});
   return {jobs,projects};
 };
 let {jobs,projects}=init();
 const orig=global.fetch;let calls=0;
 global.fetch=async url=>{
   assert.equal(String(url),"https://one.airongce.com/v1/chat/completions");
   calls++;
   const script={title:"港口",summary:"海边",segments:[{id:1,narration:"我们在码头见面。",keywords:["海"]}]};
   return Response.json({choices:[{message:{content:JSON.stringify(script)}}]});
 };
 t.after(async()=>{global.fetch=orig;projects.close();jobs.stop();await fs.rm(tmp,{recursive:true,force:true})});
 projects.start();
 const form={series:"海边",first:1,items:["出海","归来"],budget:200,reserve:100,requestId:randomUUID()};
 const create=(body:object)=>projects.create("u1",configFor("u1"),body,{videoGenEnabled:false,maxSegments:1,targetDurationSec:5});
 assert.throws(()=>create({...form,budget:199}),/预算/);
 const p=create(form);
 assert.equal(create(form).id,p.id);
 assert.equal(projects.list("u2").length,0);
 assert.throws(()=>projects.control("u2",p.id,"cancel"),/不存在/);
 assert.throws(()=>projects.assets("u1",p.id,[],[]),/暂停/);
 projects.control("u1",p.id,"pause");
 assert.throws(()=>projects.assets("u2",p.id,[],[]),/不存在/);
 projects.assets("u1",p.id,[],["image-a"]);
 projects.close();jobs.stop();
 ({jobs,projects}=init());projects.start();
 assert.equal(projects.list("u1")[0]?.state,"paused");
 assert.deepEqual(projects.list("u1")[0]?.assets.materialIds,["image-a"]);
 projects.control("u1",p.id,"resume");
 for(let n=0;n<500;n++){
   const row=projects.list("u1")[0]!;
   if(row.state!=="active")break;
   await delay(100);
 }
 const row=projects.list("u1")[0]!;
 assert.equal(row.state,"done",row.error);
 assert.equal(row.completed,2);assert.equal(row.archived,2);
 assert.equal(calls,2);
 assert.equal(jobs.list("u1").length,2);
 assert.ok((await fs.stat(path.join(tmp,"u1",p.id,"2.mp4"))).size>0);
 assert.ok(!JSON.stringify(row).includes("mock-test"));
});

test("重启恢复队列，隔离配置变动并保留同用户的串行顺序",async t=>{
 const tmp=await makeTempDir();
 const base=makeTestConfig(tmp,{tts:{provider:"silent",enabled:true}});
 const configFor=(id:string)=>scopedConfigFor(base,id);
 const first=new JobManager(base,silentLogger);
 first.stop();
 const add=(id:string)=>first.create(id,configFor(id),"离线任务",{targetDurationSec:5,maxSegments:1,videoGenEnabled:false});
 const a=add("a"),b=add("b"),c=add("a"),changed=add("c");
 const next=new JobManager(base,silentLogger,undefined,undefined,{configFor,concurrency:2,resolveConfig:async id=>{
   const config=configFor(id);if(id==="c")config.script.model="different";return config;
 }});
 t.after(async()=>{next.stop();await fs.rm(tmp,{recursive:true,force:true})});
 await next.recoverQueued();
 assert.equal(next.get(changed.id)?.state,"failed");
 assert.equal(next.get(b.id)?.state,"running");
 assert.deepEqual([next.get(a.id)?.state,next.get(c.id)?.state].sort(),["queued","running"]);
 for(let i=0;i<500&&next.list("a").concat(next.list("b")).some(x=>["running","queued"].includes(x.state));i++)await delay(100);
 for(const job of [a,b,c])assert.equal(next.get(job.id)?.state,"succeeded",next.get(job.id)?.error);
});

import {startServer} from "../../src/server/server.js";
import {setupTestAdmin,withCookie} from "../helpers.js";
test("项目 API 保护登录，预算不足不入队，暂停与取消通过接口生效",async t=>{
 const dir=await makeTempDir();
 const server=await startServer(makeTestConfig(dir,{server:{port:0}}),silentLogger,{cwd:dir,env:{}});
 t.after(async()=>{await server.close();await fs.rm(dir,{recursive:true,force:true})});
 const endpoint=server.url+"/api/projects";
 assert.equal((await fetch(endpoint)).status,401);
 const request=withCookie((await setupTestAdmin(server.url)).cookie);
 const post=(body:unknown)=>request(endpoint,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
 const settings=await request(server.url+"/api/settings",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({script:{apiKey:"mock-test",provider:"auto"}})});
 assert.equal(settings.status,200);
 server.jobs.stop();
 const body={series:"海边",requestId:randomUUID(),first:1,items:["第一集","第二集"],budget:100,reserve:100,videoGenEnabled:false};
 assert.equal((await post(body)).status,400);
 assert.deepEqual(await (await request(endpoint)).json(),[]);
 const response=await post({...body,budget:200});
 const data=await response.json() as any;
 assert.equal(response.status,202,JSON.stringify(data));
 for(const action of ["pause","cancel"]){
   const res=await post({id:data.id,action});assert.equal(res.status,200);
 }
 assert.equal((await post({id:data.id,action:"resume"})).status,409);
});
