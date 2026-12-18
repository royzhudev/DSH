import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

/** 截取一个顶层 async function 的函数体，防止跨页面的事件绑定混进来。 */
function functionBody(source: string, name: string): string {
  let start = source.indexOf(`async function ${name}(`);
  if (start === -1) start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `找不到函数 ${name}`);
  const brace = source.indexOf("{", start);
  let depth = 0;
  for (let i = brace; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(brace + 1, i);
    }
  }
  throw new Error(`函数 ${name} 没有闭合`);
}

test("网页渲染：素材库和发布页不混入其他页面的事件绑定", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  const materials = functionBody(source, "renderMaterials");
  assert.doesNotMatch(materials, /voicePreview|previewCastVoice|cast-edit-voice/);
  assert.match(materials, /upload-btn/);

  const publish = functionBody(source, "renderPublish");
  assert.doesNotMatch(publish, /openSegmentEdit|submitSegmentEdit|startEditPolling|segment-edit-form/);
  assert.match(publish, /connect-douyin/);
});

test("创作页分镜数量包含 7–10 个分镜选项和自动", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  const create = functionBody(source, "renderCreate");
  assert.match(create, /\[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 16, 20, 24, 28, 32, 44, 60, 90, 100, 120, Number\(settings\.script\.maxSegments\) \|\| 6\]/);
  assert.match(create, /<option value="auto">自动（按剧情决定，最多 \$\{AUTO_SEGMENTS_MAX\} 个）<\/option>/);
  assert.match(source, /segmentsAuto: document\.getElementById\("segments"\)\?\.value === "auto"/);
  assert.match(source, /segmentsMode: "auto"/);
});

test("创作页目标时长：15 秒默认选中，包含自动和 5/90/120 秒", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  const create = functionBody(source, "renderCreate");
  assert.match(create, /const target = 15;/);
  assert.match(create, /data-value="auto"/);
  assert.match(create, /\[5, 15, 30, 45, 60, 90, 120\]/);
  assert.match(create, /value === target \? "active" : ""/);
  assert.match(source, /durationAuto: activeDuration\?\.dataset\.value === "auto"/);
  assert.match(source, /targetDurationSec: activeDuration\?\.dataset\.value === "auto" \? undefined/);
  assert.match(source, /durationMode: "auto"/);

  const styles = await fs.readFile(path.join(process.cwd(), "web/styles.css"), "utf8");
  assert.match(styles, /\.segmented button\.active\s*\{[^}]*background:\s*var\(--brand\)/s);
  assert.match(styles, /\.seg-duration\s*\{/);
});

test("创作页品控下方有 AI 对话优化框，并带上当前脚本与品控", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  const preview = functionBody(source, "renderPreview");
  assert.match(preview, /renderCreationReview\(data\.review\)[\s\S]*renderScriptChat\(script\)/);
  const chat = functionBody(source, "renderScriptChat");
  assert.match(chat, /AI 优化分镜/);
  assert.match(chat, /当前主题、剧本、分镜和品控/);
  assert.match(chat, /data-chat-apply/);
  const send = functionBody(source, "sendScriptChat");
  assert.match(send, /\/api\/scripts\/refine/);
  assert.match(send, /script: preview\.script/);
  assert.match(send, /messages: chat\.messages/);
  const apply = functionBody(source, "applyScriptChat");
  assert.match(apply, /preview\.script = structuredClone\(message\.script\)/);
  assert.match(apply, /renderPreview\(preview\)/);
});

test("创作页画面风格覆盖真人、2D、3D、定格并显示内置数量", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  assert.match(source, /const styleGroups = \["真人", "2D", "3D", "定格"\]/);
  assert.match(source, /内置 \$\{videoStyles\.length\} 种/);
  assert.match(source, /覆盖真人 \/ 2D \/ 3D \/ 定格/);

});

test("导演助手按次传递改稿，场记反馈不覆盖原稿，取消时不请求", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "web/js/app.js"), "utf8");
  const script = { title: "原稿", segments: [{}] };
  const chat = { pending: false, messages: [] as Array<{script?:unknown}> };
  const state = { route:{name:"create"}, scriptChat:chat, scriptPreview:{script},
    settings:{script:{apiKeySet:true}} };
  const calls:string[] = [];
  const api = async (_url:string, options:{body:{script:typeof script}}) => {
    calls.push(options.body.script.title);
    return { reply:"完成", script:{...script,title:"稿"+calls.length} };
  };
  const run = new Function("state","ensureScriptChat","api","renderPreview","document","confirm",
    "return (async()=>{"+functionBody(source,"runTeam")+"})()");
  const invoke = (allow:boolean) => run(state,()=>chat,api,()=>{}, {getElementById:()=>null},()=>allow);
  await invoke(false);
  assert.equal(calls.length,0);
  await invoke(true);
  assert.deepEqual(calls,["原稿","稿1","稿2"]);
  assert.equal(chat.messages.filter(m=>m.script).length,2);
  assert.equal(chat.pending,false);
  assert.equal(state.scriptPreview.script.title,"原稿");
});

test("30 集由浏览器一次提交，丢失响应后重试复用请求编号",async()=>{
  const source=await fs.readFile("web/js/app.js","utf8");
  const fields:Record<string,any>={};
  const document={getElementById(id:string){
    return fields[id]??={dataset:{},value:"",isConnected:true,closest:()=>({querySelectorAll:()=>[]}),
      add(){},append(){},replaceChildren(){}};
  }};
  const get=document.getElementById;
  get("batch-count").value="30";get("episode-no").value="1";get("series-title").value="海上";
  get("drama-plan").value=Array(30).fill("新剧情").join("\n");
  get("episode-reserve").value="5";get("project-budget").value="149";
  const calls:any[]=[];
  const api=async(url:string,opts:any)=>{
    if(!opts)return {jobs:[]};
    calls.push([url,opts.body]);
    if(calls.length===1)throw Error("断线");
    return {series:"海上"};
  };
  const location={hash:""};
  new Function("document","api","state","ensureSettings","readCreateForm","confirm","location",functionBody(source,"bindDrama"))(
    document,api,{},()=>({script:{apiKeySet:true},tts:{}}),()=>({videoGenEnabled:true,maxSegments:3}),()=>true,location);
  await get("run-drama").onclick();
  assert.equal(calls.length,0);
  get("project-budget").value="150";
  await get("run-drama").onclick();await get("run-drama").onclick();
  assert.equal(calls.length,2,get("drama-status").textContent);
  assert.equal(calls[0][0],"/api/projects");
  assert.equal(calls[0][1].items.length,30);
  assert.equal(calls[0][1].requestId,calls[1][1].requestId);
  assert.equal(location.hash,"#/projects");
});

test("参考视频只在选段内取十帧，越界时也释放本地 URL",async()=>{
  const source=await fs.readFile("web/js/app.js","utf8");
  const times:number[]=[];
  let releases=0;
  const video={
    duration:700,videoWidth:640,videoHeight:480,
    onloadeddata:null as null|(()=>void),onseeked:null as null|(()=>void),
    load(){this.onloadeddata?.()},removeAttribute(){},
    set currentTime(t:number){times.push(t);this.onseeked?.()}
  };
  const canvas={getContext:()=>({drawImage(){}}),toDataURL:()=>"jpeg"};
  const sample=new Function("document","URL","file","offset","end",
    "return (async()=>{"+functionBody(source,"sampleReference")+"})()");
  const run=(start:number,end:number)=>sample({createElement:(tag:string)=>tag==="video"?video:canvas},
    {createObjectURL:()=>"blob:sample",revokeObjectURL:()=>releases++},{name:"demo.mp4",size:1024},start,end);
  const result=await run(620,640);
  assert.equal(result.duration,20);
  assert.deepEqual(times,[621,623,625,627,629,631,633,635,637,639]);
  await assert.rejects(run(620,710),/有效区间/);
  await assert.rejects(run(0,700),/有效区间/);
  assert.equal(releases,3);
});
