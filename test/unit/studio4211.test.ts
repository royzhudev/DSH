import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const code=readFileSync("web/js/app.js","utf8");
const block=(a:string,b:string)=>code.slice(code.indexOf("function "+a+"("),code.indexOf("function "+b+"("));
const {parseScript43,diffWorld43,variant43,syncShotOrder,cutMap43,cutIssues43,ripple43,importCut43,edl43}=new Function(
  block("cutMap43","exchange43")+block("parseScript43","variants43")+block("syncShotOrder","soundReport")+
  "return {parseScript43,diffWorld43,variant43,syncShotOrder,cutMap43,cutIssues43,ripple43,importCut43,edl43}"
)();
const segments=[{durationSec:5,startSec:0},{durationSec:6,startSec:5}];
const edit={clips:[{index:1,start:1,end:6,volume:1},{index:0,start:0,end:5,volume:1}],
  audio:[{name:"风",id:"a",start:1,end:9,offset:2,volume:1,follow:1}],
  captions:[{text:"跨区",start:0,end:10},{text:"消失",start:3,end:5},{text:"后移",start:8,end:9}],music:0};

test("场景、动作和对白分离，提示缺失的末尾旁白",()=>{
  const p=parseScript43("# 店内\n动作：推近\n小满：开门。\n旁白：天亮了。\nEXT. GARDEN\n@JANE\nHello\n动作：拉远");
  assert.deepEqual(p.people,["小满","JANE"]);
  assert.equal(p.rows[0].shot,"推近");
  assert.equal(p.rows[1].scene,"店内");
  assert.equal(p.rows[1].lines,undefined);
  assert.equal(p.rows[2].lines[0].text,"Hello");
  assert.ok(p.pending);
});
test("跨集差异忽略空白和重复行，保留增删方向",()=>{
  assert.deepEqual(diffWorld43("门外\n白衣\n白衣"," 白衣 \n屋内"),["上集有，本集未保留 · 门外","本集新增 · 屋内"]);
});
test("候选独立保存，调序跟随镜头，复制不带版本",()=>{
  const a={cast:["甲"],boardId:"pic"},b={};
  const version=variant43(a);
  a.cast.push("乙");
  assert.deepEqual(version.cast,["甲"]);
  const p={script:{segments:[b,a,{...a}]},variants:[[version],[]]};
  syncShotOrder(p,[a,b]);assert.deepEqual(p.variants,[[],[version],[]]);
  assert.equal(variant43(JSON.parse(JSON.stringify(version))).boardCastId,undefined);
});
test("跨镜删除调整音源偏移与字幕，不修改原工程",()=>{
  const out=ripple43(edit,2,7);
  assert.deepEqual(out.clips.map((c:any)=>[c.index,c.start,c.end]),[[1,1,3],[0,2,5]]);
  assert.deepEqual(out.audio.map((a:any)=>[a.start,a.end,a.offset,a.follow]),[[1,2,2,undefined],[2,4,8,undefined]]);
  assert.deepEqual(out.captions.map((c:any)=>[c.start,c.end]),[[0,5],[3,4]]);
  assert.deepEqual(cutIssues43(out,segments),[]);
  assert.equal(edit.audio[0].follow,1);
});
test("拒绝全删、过短片段和音轨越界",()=>{
  assert.throws(()=>ripple43(edit,0,10));
  assert.throws(()=>ripple43(edit,.05,3));
  assert.ok(cutIssues43({...edit,audio:[{...edit.audio[0],end:11}]},segments).length);
});
test("工程恢复要求同任务同分镜且过滤额外字段",()=>{
  const payload={schema:"dsh-cut-1",job:"abc",signature:"v",edit:{...edit,extra:1}};
  assert.deepEqual(importCut43(payload,"abc","v",segments),edit);
  assert.throws(()=>importCut43(payload,"def","v",segments));
  assert.throws(()=>importCut43(payload,"abc","other",segments));
  assert.throws(()=>importCut43({...payload,edit:{...edit,clips:[null]}},"abc","v",segments));
});
test("EDL 恢复原片源时码，记录时码连续",()=>{
  assert.deepEqual(cutMap43(edit.clips,segments).map((r:any)=>r.source),[6,0]);
  const edl=edl43(edit,segments,25);
  assert.match(edl,/00:00:06:00 00:00:11:00 00:00:00:00 00:00:05:00/);
  assert.match(edl,/00:00:00:00 00:00:05:00 00:00:05:00 00:00:10:00/);
  assert.throws(()=>edl43(edit,segments,29.97));
});
