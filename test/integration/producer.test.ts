import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {makeTempDir,makeTestConfig,generateTestClip} from "../helpers.js";
import {produce} from "../../src/creation/producer.js";
import {delivery} from "../../src/server/delivery.js";
import {probeMedia} from "../../src/media/ffmpeg.js";
import {AIRONGCE_SCRIPT_BASE_URL} from "../../src/config.js";
import type {CastAsset} from "../../src/types.js";

test("制片按授权资产编号选角，忽略模型指定的文件与编号，商品图优先",async t=>{
 const dir=await makeTempDir();
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const config=makeTestConfig(dir,{script:{provider:"auto",apiKey:"mock",baseUrl:AIRONGCE_SCRIPT_BASE_URL}});
 const actor={id:"abc",name:"小雨",kind:"character",description:"白衣",imageFile:"private.png"} as CastAsset;
 const request={topic:"出门",kind:"剧情短剧",language:"中文",seconds:15,assets:true,product:false,ratio:"9:16"};
 const mock:typeof fetch=async (url,opts)=>{
   assert.equal(url,AIRONGCE_SCRIPT_BASE_URL+"/chat/completions");
   assert.ok(!String(opts?.body).includes("private.png"));
   const row={narration:"出门啦",scene:"街道",shot:"中景",assets:[1],boardId:"invalid",boardCastId:"invalid"};
   return Response.json({choices:[{message:{content:JSON.stringify([row,row,row])}}]});
 };
 const data=await produce(config,request,[actor],mock);
 assert.deepEqual(data.castIds,["abc"]);
 assert.equal(data.script.segments[0].boardCastId,"abc");
 assert.equal(data.script.segments[0].boardId,undefined);
 assert.equal((await produce(config,{...request,product:true},[actor],mock)).script.segments[0].boardCastId,undefined);
 await assert.rejects(produce(config,{...request,assets:false},[actor],mock),/完整/);
 await assert.rejects(produce(config,{...request,seconds:30},[actor],mock),/完整/);
});
test("批量交付转码输出三种规格并拒绝旧版本",async t=>{
 const dir=await makeTempDir();
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const source=path.join(dir,"film.mp4");
 await generateTestClip(source,{durationSec:.4,size:"320x180"});
 for(const [size,width,height] of [["portrait",720,1280],["landscape",1280,720],["square",1080,1080]] as const){
   const file=await delivery(source,size,true);
   assert.equal(await delivery(source,size,false),file);
   const info=await probeMedia(file);
   assert.deepEqual([info.width,info.height],[width,height]);
 }
 const smart=await delivery(source,"portrait",true,true);
 assert.equal((await probeMedia(smart)).width,720);
 assert.notEqual(smart,await delivery(source,"portrait",false));
 await fs.utimes(source,new Date(),new Date(Date.now()+1000));
 await assert.rejects(delivery(source,"portrait",false),/重新导出/);
});

test("自动本地质检覆盖第十三镜，人工检查仍按指定起点分段",async t=>{
 const {inspect,qualitySummary,readQuality}=await import("../../src/server/quality.js");
 const dir=await makeTempDir();
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const videoPath=path.join(dir,"test.mp4");
 await generateTestClip(videoPath,{durationSec:.4});
 const job={id:"long-test",state:"succeeded",result:{videoPath,segments:Array.from({length:13},()=>({renderedFile:"test.mp4",durationSec:.4}))}} as unknown as import("../../src/server/jobs.js").JobRecord;
 const config=makeTestConfig(dir,{});
 const full=await inspect(job,config,{ai:false,all:true});
 assert.equal(full.rows.length,13);
 assert.equal(qualitySummary(job)?.checked,13);
 const last=await inspect(job,config,{start:13});
 assert.deepEqual(last.rows.map(r=>r.index),[13]);
 assert.equal((await readQuality(job)).reports.local?.rows.length,13);
});

test("导演仅向个人 ONE 发送限定的上下文，拒绝超限记忆和离线调用",async t=>{
 const dir=await makeTempDir();
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const config=makeTestConfig(dir,{script:{provider:"auto",apiKey:"mock",baseUrl:AIRONGCE_SCRIPT_BASE_URL}});
 const row={narration:"出发",scene:"上海",shot:"中景"};
 const coach={story:"找一封信",memory:"主角穿白衣",notes:["保留结局","只改第一镜"],previous:[{...row,privateName:"secret"}]};
 const request={topic:"信",kind:"剧情短剧",language:"中文",seconds:15,assets:false,product:false,ratio:"9:16",coach};
 let calls=0;
 const mock:typeof fetch=async(url,opts)=>{
   calls++;
   assert.equal(url,AIRONGCE_SCRIPT_BASE_URL+"/chat/completions");
   const messages=JSON.parse(String(opts?.body)).messages;
   const payload=JSON.parse(messages[1].content);
   assert.deepEqual(payload.coach,{...coach,previous:[row]});
   return Response.json({choices:[{message:{content:JSON.stringify([row,row,row])}}]});
 };
 assert.equal((await produce(config,request,[],mock)).script.segments.length,3);
 await assert.rejects(produce(config,{...request,coach:{...coach,memory:"字".repeat(1501)}},[],mock),/要求/);
 await assert.rejects(produce(config,{...request,coach:{...coach,notes:Array(7).fill("修改")}},[],mock),/要求/);
 await assert.rejects(produce({...config,script:{...config.script,provider:"offline"}},request,[],mock),/ONE/);
 assert.equal(calls,1);
});

test("AI 连戏检查每次至多六镜，首尾双帧与返修镜号对应",async t=>{
 const {inspect,qualitySummary,readQuality}=await import("../../src/server/quality.js");
 const dir=await makeTempDir();
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const videoPath=path.join(dir,"seam.mp4");
 await generateTestClip(videoPath,{durationSec:.6});
 const segments=Array.from({length:8},()=>({renderedFile:"seam.mp4",durationSec:.6,scene:"车站",shot:"近景"}));
 const job={id:"seam-test",state:"succeeded",result:{videoPath,segments,script:{segments}}} as unknown as import("../../src/server/jobs.js").JobRecord;
 const config=makeTestConfig(dir,{script:{apiKey:"mock",baseUrl:AIRONGCE_SCRIPT_BASE_URL}});
 const result=await inspect(job,config,{ai:true,seams:true,start:2},async(url,opts)=>{
   assert.equal(url,AIRONGCE_SCRIPT_BASE_URL+"/chat/completions");
   assert.equal(qualitySummary(job)?.run?.stage,"model");
   assert.equal(qualitySummary(job)?.run?.done,6);
   await assert.rejects(inspect(job,config,{}));
   const content=JSON.parse(String(opts?.body)).messages[0].content;
   assert.equal(content.filter((r:{type:string})=>r.type==="image_url").length,12);
   assert.match(content[0].text,/结尾/);
   return Response.json({choices:[{message:{content:JSON.stringify({rows:[{index:3,issue:"衣着变化",fix:"保留白色外套"}]})}}]});
 });
 assert.deepEqual(result.rows.map(r=>r.index),[2,3,4,5,6,7]);
 assert.equal(result.rows[1].fix,"保留白色外套");
 await inspect(job,config,{start:8});
 const local=(await readQuality(job)).reports.local!;
 const flagged=new Set([...result.rows,...local.rows].filter(r=>r.flags.length||r.issue).map(r=>r.index));
 assert.ok(flagged.has(3));
 assert.equal(qualitySummary(job)?.issues,flagged.size);
 await assert.rejects(inspect(job,config,{ai:true,start:8},async()=>new Response("",{status:503})));
 const report=await readQuality(job);
 assert.equal(report.quality?.run?.stage,"failed");
 assert.equal(report.reports.seams?.rows[1]?.fix,"保留白色外套");
 assert.equal(report.reports.local?.rows.length,1);
 job.result!.mediaUpdatedAt=new Date(Date.now()+1000).toISOString();
 assert.equal(qualitySummary(job)?.stale,true);
});
