import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source=readFileSync("web/js/app.js","utf8");
const {alignClipEffects,productionChecks,pictureSeconds,studioSteps}=new Function(
  source.slice(source.indexOf("function alignClipEffects("),source.indexOf("function bindCut("))+
  source.slice(source.indexOf("const NORMAL_SPEECH_CHARS_PER_SEC"),source.indexOf("function refreshPreviewDurations("))+
  source.slice(source.indexOf("function studioSteps("))+
  ";return {alignClipEffects,productionChecks,pictureSeconds,studioSteps}"
)();

test("剪辑音效移动、裁切、移除和独立时间轨",()=>{
  const a={index:0,start:1,end:5},b={index:1,start:0,end:3};
  const track={follow:1,start:4,end:7},free={start:1,end:2};
  const audio=[track,free];
  alignClipEffects([b,a],audio);
  assert.deepEqual(track,{follow:1,start:0,end:3});
  alignClipEffects([a,{...b,end:1.5}],audio);
  assert.deepEqual(track,{follow:1,start:4,end:5.5});
  assert.deepEqual(alignClipEffects([a],audio),[{start:1,end:2}]);
});

test("五步向导、空镜、参考图和预算检查",()=>{
  assert.equal(studioSteps(1).match(/<button/g).length,5);
  assert.match(studioSteps(5),/aria-current="step"><b>5<\/b>交付/);
  const p={script:{segments:[{narration:"",boardCastId:"absent"}]},price:1,budget:1};
  const result=productionChecks(p,{videoGenEnabled:true},{cost:5},{videoGen:{apiKeySet:true}},[]);
  assert.match(result.blocking.join(","),/补全镜 1.*角色参考图.*超出预算/);
});

test("同期声按总时长分摊，估价扣除选用试片并考虑模型最低秒数",()=>{
  const rows=[{narration:"早安"},{narration:"你好"}],values={targetDurationSec:15};
  const settings={videoGen:{clipDurationSec:6}};
  assert.equal(pictureSeconds(rows,values,settings,false),16);
  assert.equal(pictureSeconds(rows,values,settings,false,undefined,{1:"trial"}),8);
  assert.equal(pictureSeconds(rows,values,settings,false,0),6);
  assert.equal(pictureSeconds(rows,values,settings,true),12);
});

test("制作检查按优先级定位首个缺失内容和首帧，修正后恢复制作",()=>{
  const rows=[{narration:"开场"},{narration:""},{motionOnly:true,shot:"抬手",boardId:""}];
  const check=()=>productionChecks({script:{segments:rows}},{videoGenEnabled:false},{},{},[]);
  assert.deepEqual(check().actions,[["edit",1,"补全内容"],["image",2,"选择首帧"]]);
  rows[1]!.narration="转场";
  rows[2]!.boardId="frame";
  assert.deepEqual(check().actions,[]);
});
