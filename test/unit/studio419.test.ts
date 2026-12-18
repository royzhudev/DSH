import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const code=readFileSync("web/js/app.js","utf8");
const {shotTimeline,sequenceWarnings,pinConflicts,motionSeconds}=new Function(
 code.slice(code.indexOf("function motionSeconds("),code.indexOf("function mediaKey("))+
 code.slice(code.indexOf("function shotTimeline("),code.indexOf("function rehearseBoard("))+
 "return {shotTimeline,sequenceWarnings,pinConflicts,motionSeconds}")();

test("镜号快照阻止修改、删除、调序，忽略时长估算刷新",()=>{
 const shot={id:1,scene:"室外",estimatedDurationSec:2};
 const p={pins:{0:shot},script:{segments:[{...shot,estimatedDurationSec:4}]}};
 assert.deepEqual(pinConflicts(p),[]);
 p.script.segments[0].scene="室内";
 assert.deepEqual(pinConflicts(p),[0]);
 p.script.segments=[];
 assert.deepEqual(pinConflicts(p),[0]);
});
test("连戏检测找出首帧与角色名单冲突以及跨镜参考变化",()=>{
 const shots=[{scene:"客厅【连戏】白衣",cast:["甲"],boardCastId:"a",shot:"近景"},
 {scene:"客厅",cast:["甲"],boardCastId:"b",shot:"中景"}];
 const warnings=sequenceWarnings(shots,[{id:"a",name:"甲",imageUrl:"x"},{id:"b",name:"乙",imageUrl:"y"}]);
 assert.deepEqual(warnings[0],[]);
 assert.equal(warnings[1].length,3);
});
test("预演保留长镜头，动作速度按可用提示范围限制",()=>{
 assert.deepEqual(shotTimeline([{durationHintSec:13},{durationHintSec:5}])[1],{start:13,end:18,duration:5});
 assert.equal(motionSeconds(6,1,"慢动作"),9);
 assert.equal(motionSeconds(8,1,"快节奏"),6);
 assert.equal(motionSeconds(20,1,"慢动作"),10);
 assert.equal(motionSeconds(2,2,"原速"),4);
});
