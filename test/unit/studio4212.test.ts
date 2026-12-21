import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const s=readFileSync("web/js/app.js","utf8");
const qc=new Function(s.slice(s.indexOf("function qcName("),s.indexOf("function qcChip("))+"return qcState")();
test("自动检查时显示进度，AI 等待结果时不误报完成",()=>{
 const run={mode:"local",stage:"scanning",done:2,total:5};
 assert.match(qc({state:"running",quality:{run}})[1],/2\/5/);
 assert.match(qc({state:"succeeded",quality:{run:{...run,stage:"model",mode:"ai"}}})[1],/等待模型/);
});
test("质检结果、返修、失败和待复检分别展示",()=>{
 const job={state:"succeeded"},quality={at:"t",checked:1,total:5,issues:0};
 assert.equal(qc(job)[0],"none");
 assert.match(qc({...job,quality})[1],/1\/5/);
 assert.equal(qc({...job,quality:{...quality,issues:1}})[0],"issues");
 assert.equal(qc({...job,quality:{...quality,missing:true}})[0],"issues");
 assert.equal(qc({...job,quality:{...quality,stale:true}})[0],"stale");
 assert.equal(qc({...job,quality:{...quality,run:{stage:"failed"}}})[0],"failed");
 assert.equal(qc({...job,quality,edit:{status:"running"}})[0],"editing");
});
