import test from "node:test";
import assert from "node:assert/strict";
import {advise} from "../../src/creation/assistant.js";
import {focusOffset} from "../../src/server/delivery.js";
import {AIRONGCE_SCRIPT_BASE_URL} from "../../src/config.js";
import type {AppConfig} from "../../src/types.js";
const config={script:{apiKey:"mock",model:"test",baseUrl:AIRONGCE_SCRIPT_BASE_URL}} as AppConfig;
const data={action:"revision",scenes:["街头","店内"],instruction:"把第二镜改成夜景"};
function mock(value:unknown):typeof fetch{
  return async(url,init)=>{
    assert.equal(String(url),AIRONGCE_SCRIPT_BASE_URL+"/chat/completions");
    assert.equal((init?.headers as any).Authorization,"Bearer mock");
    return Response.json({choices:[{message:{content:JSON.stringify(value)}}]});
  };
}
test("改片只给出有效单镜方案或澄清问题",async()=>{
  assert.deepEqual(await advise(config,data,mock({index:2,prompt:"夜景",jobId:"ignored"})),{index:2,prompt:"夜景"});
  assert.deepEqual(await advise(config,data,mock({index:0,prompt:"哪一镜"})),{index:0,prompt:"哪一镜"});
  await assert.rejects(advise(config,data,mock({index:3,prompt:"夜景"})),/无效/);
});
test("声音方案核对音色和镜号",async()=>{
  const input={action:"sound",scenes:data.scenes,voices:["龙安灵心"]};
  const plan={voice:1,bpm:86,music:"弦乐",effects:[{index:1,cue:"雨声"}]};
  assert.deepEqual(await advise(config,input,mock(plan)),plan);
  await assert.rejects(advise(config,input,mock({...plan,voice:2})),/无效/);
  await assert.rejects(advise(config,input,mock({...plan,effects:[{index:4,cue:"风声"}]})),/无效/);
});
test("裁切焦点偏向细节区域，空白帧回退居中",()=>{
  const px=new Uint8Array(2304);
  assert.equal(focusOffset(px,true,.3),.5);
  for(let y=10;y<20;y++)px.fill(255,y*64+54,y*64+59);
  assert.ok(focusOffset(px,true,.3)>.8);
});

import {readFileSync} from "node:fs";
const app=readFileSync("web/js/app.js","utf8");
const {soundSources,soundOutdated,syncShotOrder}=new Function(
  app.slice(app.indexOf("function soundSources("),app.indexOf("function soundReport("))+
  ";return {soundSources,soundOutdated,syncShotOrder}"
)();
test("换序后音效与画布坐标跟随原镜头，删除镜头清除对应提示",()=>{
  const a={scene:"街道"},b={scene:"街道"},c={scene:"店内"};
  const rows=[a,b,c];
  const p={script:{segments:[b,c,a]},mapLayout:{shot0:[4,2],shot1:[6,8]},soundPlan:{
    sources:soundSources(rows),effects:[{index:2,cue:"车流"},{index:3,cue:"门铃"}]}};
  syncShotOrder(p,rows);
  assert.deepEqual(p.soundPlan.effects,[{index:1,cue:"车流"},{index:2,cue:"门铃"}]);
  assert.deepEqual(p.mapLayout,{shot2:[4,2],shot0:[6,8]});
  assert.equal(soundOutdated(p),false);
  p.script.segments=[c,a];
  syncShotOrder(p,[b,c,a]);
  assert.deepEqual(p.soundPlan.effects,[{index:1,cue:"门铃"}]);
  assert.equal(soundOutdated(p),false);
  c.scene="夜市";
  assert.equal(soundOutdated(p),true);
});
test("复制分镜不复制音效，旧草稿缺少来源时提示核对",()=>{
  const a={scene:"海边"};
  const p={script:{segments:[a,{...a}]},soundPlan:{effects:[{index:1,cue:"海浪"}],sources:soundSources([a])}};
  syncShotOrder(p,[a]);
  assert.equal(soundOutdated(p),true);
  assert.equal(p.soundPlan.effects.length,1);
  assert.equal(soundOutdated({...p,soundPlan:{effects:[]}}),true);
});
