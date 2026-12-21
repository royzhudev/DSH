import {runFfmpeg} from "../../src/media/ffmpeg.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {reviewSeams} from "../../src/creation/seams.js";
import {normalizeDraftScript} from "../../src/script/draft.js";
import {runPipeline} from "../../src/pipeline.js";
import {silentLogger} from "../../src/logger.js";
import type {VideoGenRequest} from "../../src/types.js";
import {generateTestClip,makeTempDir,makeTestConfig} from "../helpers.js";

const seam={mode:"action",out:"右手举起伞",into:"向右迈步",actors:"小林左肩背包",space:"窗光从左侧照入",axis:"left",camera:"侧面跟拍",beat:3};
test("连戏导演拒绝不完整或错位的模型回复",async t=>{
  const dir=await makeTempDir();
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=makeTestConfig(dir,{script:{apiKey:"mock",baseUrl:"https://one.airongce.com/v1"}});
  const shots=[1,2].map(i=>({shot:String(i),scene:"街道",cast:"小林",text:"下雨"}));
  const respond=(to:number)=>async()=>Response.json({choices:[{message:{content:JSON.stringify([{...seam,to,issue:"持物手",bridge:""}])}}]});
  assert.equal((await reviewSeams(config,shots,respond(2)))[0]?.into,seam.into);
  await assert.rejects(reviewSeams(config,shots,respond(3)),/不完整/);
  assert.throws(()=>normalizeDraftScript({title:"雨",segments:[{narration:"雨"},{narration:"雨",seam:{...seam,mode:"x"}}]}),/连戏/);
});
test("整片制作接续可见末帧，时空转场不复用，说明不写进旁白",async t=>{
  const dir=await makeTempDir();
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=makeTestConfig(dir,{tts:{enabled:true,provider:"silent"},videoGen:{
    provider:"http",apiKey:"mock",channel:"airongce-seedance",baseUrl:"https://one.airongce.com",model:"seedance2.0-mini",protocol:"airongce",submitPath:"/v1/videos"}});
  const file=path.join(dir,"video.mp4");
  await generateTestClip(file,{durationSec:2,color:"white",size:"360x640"});
  const script=normalizeDraftScript({title:"回家",summary:"",segments:[
    {narration:"开始下雨了"},{narration:"他走了",seam},{narration:"第二天",seam:{...seam,mode:"transition"}}]});
  const requests:VideoGenRequest[]=[];
  const result=await runPipeline({config,logger:silentLogger,topic:"回家",script,videoGenProvider:{
    name:"mock",model:"test",async generate(request){
      requests.push(request);return {file,durationSec:2,model:"test",provider:"mock"};
    }
  }});
  assert.ok((await fs.stat(requests[1]!.image!)).size>0);
  assert.match(requests[1]!.prompt,/向右迈步/);
  assert.match(requests[1]!.prompt,/小林左肩背包.*窗光从左侧照入/);
  const firstLuma=async(i:number)=>{
    const clip=path.resolve(path.dirname(result.videoPath),result.segments[i]!.cleanFile!);
    const probe=await runFfmpeg(["-v","error","-i",clip,"-vf","signalstats,metadata=print:file=-","-frames:v","1","-f","null","-"]);
    return Number(probe.stdout.match(/YAVG=([0-9.]+)/)?.[1]);
  };
  assert.ok(await firstLuma(1)>180,"接续镜头开头应保持明亮");
  assert.ok(await firstLuma(2)<40,"时空转场保留淡入");
  assert.equal(requests[2]!.image,undefined);
  assert.match(requests[2]!.prompt,/时空转场/);
  assert.equal(result.segments[1]?.narration,"他走了");
  assert.match(requests[1]!.prompt,/主角在画面左侧.*侧面跟拍/);
  assert.ok(result.segments[1]!.durationSec>=3);
  const {inspect,readQuality}=await import("../../src/server/quality.js");
  const job={result,id:"review-test",state:"succeeded"} as import("../../src/server/jobs.js").JobRecord;
  config.script.apiKey="mock";
  const mock=async()=>Response.json({choices:[{message:{content:JSON.stringify({rows:[{index:2,issue:"越轴",fix:"恢复站位"}]})}}]});
  await inspect(job,config,{ai:true,seams:true,start:1},mock);
  await inspect(job,config,{ai:true,seams:true,start:2},async()=>Response.json({choices:[{message:{content:'{"rows":[]}'}}]}));
  const report=(await readQuality(job)).reports.seams!;
  assert.equal(report.rows.filter(r=>r.pair).length,2);
  assert.equal(report.rows[1]?.issue,"越轴");
  const {consistency}=await import("../../src/server/consistency.js");
  const {takeOf}=await import("../../src/server/post.js");
  const take=takeOf(result,2,"返修候选");
  take.segment.source="background";
  result.takes=[take];
  const target="take:"+take.id;
  const local=await consistency(job,config,{target,action:"local"});
  assert.deepEqual(local.local.rows.map((r:any)=>r.source),[1,2,3]);
  assert.match(local.local.rows[1].flags.join(""),/仅有背景/);
  const revision=local.revision;
  const review={target,revision,action:"ai"};
  const response=async()=>Response.json({choices:[{message:{content:JSON.stringify({rows:[1,2,3].map(position=>({position,issue:position===2?"服饰变化":"",fix:""}))})}}]});
  const checked=await consistency(job,config,review,response);
  assert.equal(checked.ai[0].rows[1].issue,"服饰变化");
  await assert.rejects(consistency(job,config,review,mock),/漏段/);
  assert.equal((await consistency(job,config,{target,action:"read"})).ai[0].rows[1].issue,"服饰变化");
  result.script.segments[2]!.scene="新场景";
  await assert.rejects(consistency(job,config,review,response),/画面已更新/);
  assert.equal((await consistency(job,config,{target:"main",action:"read"})).ai,undefined);
});

test("末帧全黑时向前搜索，整段黑场时拒绝接力",async t=>{
  const {relayFrame}=await import("../../src/creation/relay.js");
  const dir=await makeTempDir();
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const clip=path.join(dir,"tail.mp4"),jpg=path.join(dir,"frame.jpg");
  await runFfmpeg(["-v","error","-f","lavfi","-i","color=white:s=160x160:d=1","-vf","drawbox=color=black:t=fill:enable='gte(t,0.75)'",clip]);
  assert.ok(await relayFrame(clip,jpg,1));
  const black=path.join(dir,"black.mp4");
  await generateTestClip(black,{color:"black"});
  assert.equal(await relayFrame(black,jpg,1),false);
  await assert.rejects(fs.stat(jpg));
});

test("相同切点仅在片头静音时建议试剪",async t=>{
  const {repeatedLead}=await import("../../src/creation/relay.js");
  const dir=await makeTempDir();
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=async(name:string,color:string,audio:string)=>{
    const target=path.join(dir,name+".mp4");
    await runFfmpeg(["-v","error","-f","lavfi","-i","color="+color+":s=160x160:d=1","-f","lavfi","-i",audio,"-t","1",target]);
    return target;
  };
  const a=await file("a","white","anullsrc");
  assert.equal(await repeatedLead(a,a),true);
  assert.equal(await repeatedLead(a,await file("b","white","sine")),false);
  assert.equal(await repeatedLead(a,await file("c","blue","anullsrc")),false);
});
