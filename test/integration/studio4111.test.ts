import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {makeTempDir,makeTestConfig,setupTestAdmin,withCookie} from "../helpers.js";
import {startServer} from "../../src/server/server.js";
import {silentLogger} from "../../src/logger.js";
import {transcribe} from "../../src/server/transcribe.js";
import {translateCaptions} from "../../src/server/commerce.js";
import {runFfmpeg} from "../../src/media/ffmpeg.js";
import {normalizeDraftScript} from "../../src/script/draft.js";
import type {JobRecord} from "../../src/server/jobs.js";
import {AIRONGCE_SCRIPT_BASE_URL} from "../../src/config.js";

const source=await fs.readFile("web/js/app.js","utf8");
const {adVariants,scriptCues,removeCueRanges,parseCues,verifyCues,cueSrt}=new Function(
 source.slice(source.indexOf("function adVariants("),source.indexOf("async function renderCommerce("))+
 source.slice(source.indexOf("function scriptCues("),source.indexOf("function transcriptEditor("))+
 "return {adVariants,scriptCues,removeCueRanges,parseCues,verifyCues,cueSrt}")();

test("商品库身份校验、素材校验、版本冲突与三版分镜",async t=>{
 const dir=await makeTempDir();
 const app=await startServer(makeTestConfig(dir,{server:{port:0}}),silentLogger);
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true})});
 const request=withCookie((await setupTestAdmin(app.url)).cookie);
 const url=app.url+"/api/commerce";
 assert.equal((await fetch(url)).status,401);
 const form=new FormData();
 form.set("file",new Blob([new Uint8Array(await fs.readFile("web/examples/ad.jpg"))],{type:"image/jpeg"}),"cup.jpg");
 const upload=await request(app.url+"/api/materials",{method:"POST",body:form});
 const {material}=await upload.json() as any;
 const item={id:randomUUID(),brand:"融策",voice:"明亮",audience:"通勤族",name:"折叠杯",benefit:"便于收纳",cta:"了解详情",images:[material.id]};
 const put=(id:string)=>request(url,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({revision:0,item:{...item,images:[id]}})});
 assert.equal((await put("outside")).status,400);
 assert.equal((await put(material.id)).status,200);
 assert.equal((await put(material.id)).status,409);
 const saved=await (await request(url)).json() as any;
 assert.deepEqual(saved.items,[item]);
 const scripts=adVariants({...item,logo:"logoid"});
 assert.equal(scripts.length,3);
 for(const script of scripts){
   const parsed=normalizeDraftScript(script);
   assert.deepEqual(parsed.segments.map(s=>s.boardId),[material.id,material.id,"logoid"]);
   assert.equal(parsed.segments[1].narration,item.benefit);
 }
});
test("按句剪辑同步画面、声音偏移和字幕，支持 SRT 往返",()=>{
 const clips=[{index:0,start:0,end:6,volume:1}];
 const cues=scriptCues(clips,[{durationSec:6,narration:"甲。乙。丙。"}]);
 assert.deepEqual(verifyCues(parseCues(cueSrt(cues)),6),cues);
 assert.throws(()=>verifyCues([cues[1],cues[0]],6));
 const result=removeCueRanges({clips,audio:[{start:0,end:6,offset:1,follow:0}]},cues,new Set([1]));
 assert.deepEqual(result.clips.map((c:any)=>[c.start,c.end]),[[0,2],[4,6]]);
 assert.deepEqual(result.audio,[{start:0,end:2,offset:1},{start:2,end:4,offset:5}]);
 assert.deepEqual(result.captions[1],{start:2,end:4,text:"丙。"});
 assert.throws(()=>removeCueRanges({clips,audio:[]},cues,new Set([0,1,2])));
});
test("ONE 翻译按编号还原顺序，缺句拒绝应用",async t=>{
 const dir=await makeTempDir();t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const config=makeTestConfig(dir,{script:{apiKey:"mock",baseUrl:AIRONGCE_SCRIPT_BASE_URL,provider:"auto"}});
 const mock=(data:unknown):typeof fetch=>async url=>{
  assert.equal(url,AIRONGCE_SCRIPT_BASE_URL+"/chat/completions");
  return Response.json({choices:[{message:{content:JSON.stringify(data)}}]});
 };
 const body={language:"英语",lines:["你好","世界"]};
 assert.deepEqual((await translateCaptions(config,body,mock({2:"World",1:"Hello"}))).lines,["Hello","World"]);
 await assert.rejects(translateCaptions(config,body,mock({2:"World"})),/不完整/);
});
test("转写只发送选中剪辑的原声，检查时间戳和临时文件清理",async t=>{
 const dir=await makeTempDir();t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 await runFfmpeg(["-v","error","-f","lavfi","-i","sine=frequency=400:duration=3",path.join(dir,"tone.wav")]);
 const config=makeTestConfig(dir,{script:{apiKey:"mock",baseUrl:AIRONGCE_SCRIPT_BASE_URL,provider:"auto"}});
 const job={id:"job",state:"succeeded",result:{videoPath:path.join(dir,"result.mp4"),segments:[{renderedFile:"tone.wav",durationSec:3}]}} as JobRecord;
 const body={model:"whisper-1",clips:[{index:0,start:1,end:2,volume:1}]};
 const data=await transcribe(job,config,body,async(url,opts)=>{
   assert.equal(url,AIRONGCE_SCRIPT_BASE_URL+"/audio/transcriptions");
   const form=opts?.body as FormData;
   assert.equal(form.get("response_format"),"verbose_json");
   assert.ok((form.get("file") as Blob).size>5000);
   return Response.json({segments:[{start:0,end:1.03,text:" test "}]});
 });
 assert.deepEqual(data.cues,[{start:0,end:1,text:"test"}]);
 assert.deepEqual(await fs.readdir(dir),["tone.wav"]);
 await assert.rejects(transcribe(job,config,{...body,clips:[{...body.clips[0],index:5}]}),/区间/);
});

test("文字剪辑导出实际有声 MP4，保留两段字幕",async t=>{
 const {exportCut,versionDir}=await import("../../src/server/studio.js");
 const {probeMedia}=await import("../../src/media/ffmpeg.js");
 const dir=await makeTempDir();t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,"source.mp4");
 await runFfmpeg(["-v","error","-f","lavfi","-i","color=c=blue:s=640x360:r=25:d=3","-f","lavfi","-i","sine=frequency=400:duration=3","-c:v","libx264","-c:a","aac",file]);
 const job={id:"demo",state:"succeeded",config:makeTestConfig(dir,{}),result:{videoPath:file,segments:[{renderedFile:"source.mp4",durationSec:3}]}} as unknown as JobRecord;
 const edit={clips:[{index:0,start:0,end:3,volume:1}],music:0,audio:[]};
 const cues=[{start:0,end:1,text:"Hello"},{start:1,end:2,text:"Remove"},{start:2,end:3,text:"World"}];
 const result=await exportCut(job,removeCueRanges(edit,cues,new Set([1])),silentLogger);
 const out=path.join(versionDir(file),result.name);
 const info=await probeMedia(out);
 assert.ok(info.hasVideo&&info.hasAudio&&Math.abs((info.durationSec||0)-2)<.2);
 assert.deepEqual(JSON.parse(await fs.readFile(out+".json","utf8")).captions.map((x:any)=>x.text),["Hello","World"]);
});
