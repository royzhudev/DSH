import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const code=readFileSync("web/js/app.js","utf8");
const {quoteModels,recommend42,syncShotOrder}=new Function(
  code.slice(code.indexOf("function quoteModels("),code.indexOf("function arena("))+
  code.slice(code.indexOf("function syncShotOrder("),code.indexOf("function soundReport("))+
  "return {quoteModels,recommend42,syncShotOrder}")();

test("经济推荐排除未知报价、超预算和不可用渠道",()=>{
  const rows=quoteModels([{name:"a",rate:0},{name:"b",rate:2},{name:"c",rate:1,disabled:true},{name:"d",rate:1.5}],10,15);
  assert.equal(recommend42(rows,"cheap",false).name,"d");
  assert.equal(recommend42(rows,"standard",false,"b"),undefined);
  assert.equal(recommend42(rows,"manual",false),undefined);
});
test("有本地首帧时保留兼容模型，不擅自降级高清偏好",()=>{
  const rows=quoteModels([{name:"seedance2.0-mini",rate:2},{name:"seedance2.5",rate:1}],10,25);
  assert.equal(recommend42(rows,"cheap",true).name,"seedance2.0-mini");
  assert.equal(recommend42(rows,"quality",true),undefined);
  assert.equal(recommend42(rows,"quality",false).name,"seedance2.5");
  assert.equal(recommend42(rows,"fast",false).cost,20);
});
test("交接记录跟随镜头移动，复制不继承审核结果",()=>{
  const a={},b={},c={};
  const p={script:{segments:[b,{...b},a]},handoff:[{owner:"A"},{owner:"B",status:"已通过"},{owner:"C"}]};
  syncShotOrder(p,[a,b,c]);
  assert.deepEqual(p.handoff,[{owner:"B",status:"已通过"},{},{owner:"A"}]);
});
