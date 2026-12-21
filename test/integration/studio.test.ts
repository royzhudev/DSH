import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {startServer} from "../../src/server/server.js";
import {silentLogger} from "../../src/logger.js";
import {makeTestConfig,makeTempDir,setupTestAdmin,withCookie} from "../helpers.js";
import {analyze,freezeCast,frozen,outline} from "../../src/continuity.js";
import {archiveVideo} from "../../src/server/studio.js";
import {probeMedia} from "../../src/media/ffmpeg.js";

test("剧集快照、统一配置、任务成片、裁剪和历史归档", {timeout:120000}, async t=>{
 const dir=await makeTempDir();
 const config=makeTestConfig(dir,{server:{port:0}});
 const fetchImpl:typeof fetch=async(url,init)=>{
    const input=JSON.parse(String(init?.body));
    if(String(url).endsWith("/audio/speech")){
      const file=path.join(dir,"speech.mp3");
      const {runFfmpeg}=await import("../../src/media/ffmpeg.js");
      await runFfmpeg(["-y","-f","lavfi","-i","sine=frequency=330:duration=0.5",file]);
      return new Response(new Uint8Array(await fs.readFile(file)),{headers:{"content-type":"audio/mpeg"}});
    }
    if(input.messages?.length===2)return Response.json({choices:[{message:{content:JSON.stringify({items:[{index:1,type:"字幕",instruction:"精简文案"}]})}}]});
    if(input.messages){
      assert.equal(input.messages[0].content.length,5);
      return Response.json({choices:[{message:{content:JSON.stringify({rows:[{index:1,issue:"服装变化",fix:"恢复红色外套"}]})}}]});
    }
    assert.equal(input.prompt,"日落港口");
    const {runFfmpeg}=await import("../../src/media/ffmpeg.js");
    const frame=path.join(dir,"mock.png");
    await runFfmpeg(["-y","-f","lavfi","-i","color=blue:s=320x320","-frames:v","1",frame]);
    return Response.json({data:[{b64_json:(await fs.readFile(frame)).toString("base64")}]});
 };
 const app=await startServer(config,silentLogger,{fetchImpl});
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true})});
 const admin=await setupTestAdmin(app.url);
 const request=withCookie(admin.cookie);
 const post=(url:string,body:unknown,method="POST")=>request(app.url+url,{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
 const get=async (url:string)=>(await request(app.url+url)).json() as Promise<any>;
 const script={title:"港口",summary:"",segments:[{narration:"那年夏天",keywords:[]},{narration:"我们又见面了",keywords:[]}]};
 const draft={series:"海边",episode:1,bible:"白衣",ending:"码头",story:"重逢",topic:"重逢",visualStyle:"live-action",dialogue:false,script};
 for(const episode of [1,2])assert.equal((await post("/api/episodes",{...draft,episode})).status,200);
 assert.equal((await get("/api/episodes")).length,2);
 const submission={requestId:crypto.randomUUID(),topic:"港口",script,localCheck:true,soundPlan:{music:"钢琴",bpm:90,effects:[{index:2,cue:"海浪"}]},plannedCents:123,videoGenEnabled:false,ttsProvider:"silent",targetDurationSec:5,maxSegments:2};
 const [created,retry]=await Promise.all([post("/api/videos",submission),post("/api/videos",submission)]);
 const job=await created.json() as any;
 assert.equal(created.status,202,JSON.stringify(job));
 assert.equal((await retry.json() as any).id,job.id);
 assert.equal((await post("/api/videos",{...submission,topic:"更改主题"})).status,409);
 assert.equal((await get("/api/videos")).jobs.length,1);
 const base="/api/videos/"+job.id;
 let done=job;
 for(let n=0;n<400&&["running","queued"].includes(done.state);n++){await delay(200);done=await get(base)}
 assert.equal(done.state,"succeeded",done.error);
 assert.equal(done.options.plannedCents,123);
 assert.equal(done.options.soundPlan.effects[0].cue,"海浪");
 assert.equal((await post(base+"/delivery/portrait-smart",{})).status,200);
 assert.equal((await get(base+"/quality")).rows.length,2);
 const output=base+"/delivery/landscape";
 assert.equal((await post(output,{})).status,200);
 const download=await request(app.url+output);
 assert.equal(download.headers.get("content-type"),"video/mp4");
 const landscape=path.join(dir,"landscape.mp4");
 await fs.writeFile(landscape,Buffer.from(await download.arrayBuffer()));
 const media=await probeMedia(landscape);
 assert.equal(media.width,1280);
 assert.equal(media.hasAudio,true);
 assert.equal((await (await post("/api/videos",submission)).json() as any).id,job.id);
 const ops=await get("/api/operations");
 const account=ops.rows[0];
 const entry={userId:account.id,plan:"体验",limit:1,ref:"receipt1",amount:3000,note:"手动入账"};
 assert.equal((await post("/api/operations",entry)).status,200);
 assert.equal((await post("/api/operations",entry)).status,409);
 assert.equal((await get("/api/operations")).net,3000);
 assert.equal((await post("/api/videos",{topic:"超额",videoGenEnabled:false,ttsProvider:"silent"})).status,429);
 const qc=await post(base+"/quality",{ai:false});
 assert.equal(qc.status,200,await qc.text());
 assert.equal((await get(base+"/quality")).rows.length,2);
 const form=new FormData();
 const {runFfmpeg}=await import("../../src/media/ffmpeg.js");
 const tone=path.join(dir,"tone.wav");
 await runFfmpeg(["-y","-f","lavfi","-i","sine=frequency=440:duration=2",tone]);
 form.append("file",new Blob([new Uint8Array(await fs.readFile(tone))]),"tone.wav");
 const bgm=await (await request(app.url+"/api/bgm",{method:"POST",body:form})).json() as any;
 const url=base+"/versions";
 const edit=await post(url,{music:0,audio:[{id:bgm.bgm.id,name:"音效",start:0.2,end:1.5,volume:.5,offset:0,fadeIn:.2,fadeOut:.3}],captions:[{start:0,end:1,text:"海边"}],clips:[{index:1,start:0,end:0.8,volume:0},{index:0,start:0.1,end:1,volume:1}]});
 assert.equal(edit.status,201,await edit.text());
 const [version]=await get(url);
 assert.equal(version.edit.captions[0].text,"海边");
 assert.equal(version.edit.audio[0].start,.2);
 assert.equal(version.edit.audio[0].fadeOut,.3);
 const review=base+"/consistency";
 const inspectVersion=async(target:string)=>{
   const res=await post(review,{target,action:"local"});
   const body=await res.json() as any;
   assert.equal(res.status,200,JSON.stringify(body));
   assert.ok(body.local.rows.every((r:any)=>r.frames>0));
   return body;
 };
 const exported=await inspectVersion(version.name);
 assert.deepEqual(exported.local.rows.map((r:any)=>r.source),[2,1]);
 assert.match(exported.local.rows[1].flags.join(","),/镜序变化/);
 const portrait=await inspectVersion("portrait-smart");
 assert.notEqual(portrait.revision,exported.revision);
 assert.equal((await post(review,{action:"local",target:"../movie.mp4"})).status,400);
 const video=path.join(dir,"cut.mp4");
 await fs.writeFile(video,Buffer.from(await (await request(app.url+url+"/"+version.name)).arrayBuffer()));
 const mock:typeof fetch=async(url,init)=>{
   assert.equal(String(url),"https://one.airongce.com/v1/chat/completions");
   const messages=JSON.parse(String(init?.body)).messages;
   const vision=messages.length===1;
   if(vision){
     assert.equal(messages[0].content.length,6);
     for(const frame of messages[0].content.slice(1))assert.match(frame.image_url.url,/^data:image\/jpeg;base64,\/9j/);
   }
   return Response.json({choices:[{message:{content:vision?"白衣":JSON.stringify(Array.from({length:30},(_,i)=>"剧情"+i))}}]});
 };
 const local=structuredClone(config);local.script.apiKey="mock";
 assert.equal(await analyze(local,video,"mock",mock),"白衣");
 assert.equal((await outline(local,"故事",30,mock)).length,30);
 await assert.rejects(outline(local,"故事",31,mock));
 await fs.writeFile(path.join(dir,"actor.jpg"),"original");
 const id=await freezeCast(dir,[{id:"a",name:"林",description:"白衣",kind:"character",imageFile:"actor.jpg",createdAt:"",updatedAt:""}],"白衣");
 await fs.writeFile(path.join(dir,"actor.jpg"),"changed");
 const look=await frozen(dir,id);
 assert.equal(await fs.readFile(path.join(dir,look.assets[0]!.imageFile!),"utf8"),"original");
 const info=await probeMedia(video);
 assert.ok(info.hasAudio&&info.hasVideo&&Math.abs(info.durationSec!-1.7)<0.2);
 await archiveVideo(path.join(config.outputDir,"users",admin.user.id,job.id,"video.mp4"));
 assert.equal((await get(url)).length,2);
 const apiKey="sk-local-mock-test";
 const update=await post("/api/settings",{script:{provider:"auto",apiKey},imageGen:{provider:"airongce",apiKey},videoGen:{channel:"airongce-seedance",provider:"http",apiKey},tts:{provider:"airongce",apiKey}},"PUT");
 const data=await update.json() as any;
 assert.equal(update.status,200,JSON.stringify(data.error));
 for(const key of ["script","imageGen","videoGen","tts"])assert.ok(data.settings[key].apiKeySet,key);
 const ai=await post(base+"/quality",{ai:true,model:"test"});
 const report=await ai.json() as any;
 assert.equal(ai.status,200,JSON.stringify(report));
 assert.equal(report.rows[0].fix,"恢复红色外套");
 assert.equal((await get(base+"/quality")).reports.ai.rows[0].fix,"恢复红色外套");
 assert.equal((await get("/api/videos")).jobs.find((j:{id:string})=>j.id===job.id).quality.mode,"ai");
 const endpoint=base+"/post/1";
 const current=await get(base);
 for(const resource of ["clip","voice","clean"])assert.equal((await request(app.url+endpoint+"/"+resource)).status,200);
 const plan=await post(base+"/post/0",{action:"plan",request:"修改字幕"});
 assert.equal((await plan.json() as any).items[0].index,1);
 const sub=await post(endpoint,{action:"captions",expectedEdit:"",burn:true,cues:[{text:"海边重逢",startSec:0,endSec:1}]});
 const preview=await sub.json() as any;
 assert.equal(sub.status,200,JSON.stringify(preview.error));
 assert.equal(preview.segments[0].renderedFile,current.segments[0].renderedFile);
 assert.equal(preview.quality.stale,false);
 assert.equal((await request(app.url+endpoint+"/take/"+preview.takes[0].id)).status,200);
 assert.equal((await post(endpoint,{action:"apply",expectedEdit:"",id:preview.takes[0].id})).status,409);
 const adopt=await post(endpoint,{action:"apply",expectedEdit:preview.edit.startedAt,id:preview.takes[0].id});
 const applied=await adopt.json() as any;
 assert.equal(adopt.status,200,JSON.stringify(applied.error));
 assert.ok(applied.quality.stale);
 assert.equal(applied.segments[0].cues[0].text,"海边重逢");
 assert.equal(applied.segments[1].renderedFile,current.segments[1].renderedFile);
 const recheck=await post(base+"/quality",{start:1,single:true,ai:false});
 assert.equal((await recheck.json() as any).rows.length,1);
 const compared=await get(base+"/quality");
 assert.equal(compared.before.local.rows.length,2);
 assert.equal(compared.reports.local.rows.length,1);
 const dub=await post(endpoint,{action:"dub",expectedEdit:applied.edit.startedAt,burn:true,lines:[{text:"新台词",voice:"test",rate:1}]});
 const dubbed=await dub.json() as any;
 assert.equal(dub.status,200,JSON.stringify(dubbed.error));
 const restored=await post(endpoint,{action:"apply",expectedEdit:dubbed.edit.startedAt,id:applied.takes[1].id});
 assert.equal((await restored.json() as any).segments[0].renderedFile,current.segments[0].renderedFile);
 const board=await post("/api/storyboards",{prompt:"日落港口"});
 const image=await board.json() as any;
 assert.equal(board.status,201,JSON.stringify(image));
 assert.equal((await request(app.url+"/api/materials/"+image.id+"/file")).status,200);
 const stored=await post("/api/episodes",{...draft,script:{...script,segments:[{...script.segments[0],boardId:image.id}]}});
 assert.equal((await stored.json() as any).script.segments[0].boardId,image.id);
});

import {generateTestClip} from "../helpers.js";
import {assetPath,sample} from "../../src/continuity.js";
import {runPipeline} from "../../src/pipeline.js";
import {normalizeDraftScript} from "../../src/script/draft.js";
import type {VideoGenRequest} from "../../src/types.js";
import {randomUUID} from "node:crypto";

test("接续首镜只发尾帧，后续镜头使用定妆版本",async t=>{
 const dir=await makeTempDir();
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const config=makeTestConfig(dir,{tts:{enabled:true,provider:"silent"},videoGen:{provider:"http",apiKey:"test",channel:"airongce-seedance"}});
 const file=path.join(dir,"clip.mp4");
 await generateTestClip(file,{durationSec:2});
 const tailId=randomUUID();
 await sample(file,assetPath(config.castDir,tailId,"tail.jpg"),null);
 await sample(file,path.join(config.castDir,"photo.jpg"),0);
 const lookId=await freezeCast(config.castDir,[{name:"林",kind:"character",description:"红衣",imageFile:"photo.jpg",id:"a",createdAt:"",updatedAt:""}],"红衣");
 const requests:VideoGenRequest[]=[];
 const script=normalizeDraftScript({title:"海岸",summary:"",segments:["看海","转身"].map(narration=>({narration,cast:["林"],keywords:[]}))});
 await runPipeline({config,logger:silentLogger,topic:"海岸",script,lookId,tailId,
   publicMediaUrl:f=>"https://example.com/"+path.basename(f),
   videoGenProvider:{name:"mock",model:"test",async generate(request){
     requests.push(request);return {file,durationSec:2,model:"test",provider:"mock"};
   }}});
 assert.equal(requests[0]?.imageUrl,"https://example.com/tail.jpg");
 assert.equal(requests[0]?.references,undefined);
 assert.equal(requests[1]?.references?.[0]?.url,"https://example.com/0.jpg");
 assert.match(requests[1]!.prompt,/红衣/);
});

test("素材库为空也能直接使用本账号的角色图拆镜、存档与合成",async t=>{
 const dir=await makeTempDir();
 const config=makeTestConfig(dir,{tts:{provider:"silent",enabled:true},videoGen:{provider:"none",channel:"none",apiKey:""}});
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const {CastLibrary}=await import("../../src/cast/library.js");
 const clip=path.join(dir,"test.mp4"),image=path.join(dir,"photo.jpg");
 await generateTestClip(clip,{durationSec:2});
 await sample(clip,image,0);
 const actor=await new CastLibrary(config.castDir,silentLogger).add({name:"林",description:"蓝衣",kind:"character",imagePath:image});
 const script=normalizeDraftScript({title:"海岸",summary:"",segments:[{narration:"林在海边。",cast:["林"],boardCastId:actor.id,keywords:[]}]});
 assert.equal(script.segments[0]?.boardCastId,actor.id);
 const result=await runPipeline({config,topic:"海岸",script,logger:silentLogger,castIds:[actor.id]});
 assert.equal(result.segments[0]?.material?.id,actor.id);
 assert.ok((await probeMedia(result.videoPath)).hasVideo);
 await assert.rejects(runPipeline({config,topic:"海岸",script,logger:silentLogger,castIds:[]}),/参考图不可用/);
});

test("动作复刻使用人物首帧，不朗读动作、不保留源片声音，独立配音不修改个人设置",async t=>{
  const dir=await makeTempDir();
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const {buildJobConfig}=await import("../../src/server/jobs.js");
  const {CastLibrary}=await import("../../src/cast/library.js");
  const {runFfmpeg}=await import("../../src/media/ffmpeg.js");
  const base=makeTestConfig(dir,{tts:{enabled:true,provider:"airongce",apiKey:"mock"},videoGen:{provider:"http",channel:"airongce-seedance",model:"seedance2.0-mini",apiKey:"mock"}});
  const config=buildJobConfig(base,{speechMode:"motion"});
  assert.equal(config.subtitles.enabled,false);
  assert.equal(config.tts.enabled,false);
  assert.equal(buildJobConfig(base,{speechMode:"native"}).tts.enabled,false);
  assert.equal(buildJobConfig(base,{speechMode:"voice"}).tts.fallback,"error");
  assert.equal(base.tts.enabled,true);
  const file=path.join(dir,"clip.mp4"),image=path.join(dir,"photo.jpg");
  await runFfmpeg(["-y","-f","lavfi","-i","color=blue:s=240x320:d=2","-f","lavfi","-i","sine=frequency=600:duration=2","-c:v","libx264","-c:a","aac",file]);
  await sample(file,image,0);
  const actor=await new CastLibrary(config.castDir,silentLogger).add({name:"小林",description:"蓝衣",kind:"character",imagePath:image});
  const script=normalizeDraftScript({title:"动作",summary:"",segments:[{narration:"抬手",shot:"左手慢慢抬起",cast:["小林"],boardCastId:actor.id,motionOnly:true,keywords:[]}]});
  const result=await runPipeline({config,logger:silentLogger,castIds:[actor.id],topic:"动作",script,videoGenProvider:{
    name:"mock",model:"test",async generate(request){
      assert.ok(request.image);
      assert.equal(request.generateAudio,false);
      assert.match(request.prompt,/左手慢慢抬起/);
      assert.doesNotMatch(request.prompt,/同期声/);
      return {file,durationSec:2,model:"test",provider:"mock"};
    }
  }});
  assert.equal(result.segments[0]?.audioSource,"silent");
  assert.equal(result.segments[0]?.subtitleCues,0);
  const pcm=path.join(dir,"track.raw");
  await runFfmpeg(["-y","-i",result.videoPath,"-vn","-f","s16le",pcm]);
  const audio=await fs.readFile(pcm);
  assert.ok(audio.length>1000&&audio.every(byte=>byte===0));
});
