import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source=readFileSync("web/js/app.js","utf8");
const {filterTasks,recoveryTip,stageSummary}=new Function(
  'const STAGE_LABEL={visual:"准备画面"},STATUS_TEXT={queued:"排队中"};'+
  source.slice(source.indexOf("function stageSummary("),source.indexOf("function jobErrorHtml("))+
  source.slice(source.indexOf("function recoveryTip("),source.indexOf("function bindScreening("))+
  source.slice(source.indexOf("function filterTasks("),source.indexOf("function progressBoard("))+
  "return {filterTasks,recoveryTip,stageSummary}")();

test("按主题、编号和试片类型组合筛选，包括首镜",()=>{
  const rows=[{topic:"山海",id:"A-1",options:{trial:{index:0}}},{topic:"山海",id:"A-2"}];
  assert.deepEqual(filterTasks(rows,"山","trial"),[rows[0]]);
  assert.deepEqual(filterTasks(rows," a-2 ","full"),[rows[1]]);
  assert.deepEqual(filterTasks(rows,"a-1","full"),[]);
  assert.deepEqual(filterTasks(rows,"",""),rows);
});

test("进度展示和失败提示区分配置与网络",()=>{
  assert.equal(stageSummary({state:"queued"}),"排队中 · 0%");
  assert.equal(stageSummary({progress:{stage:"visual",percent:43}}),"准备画面 · 43%");
  assert.match(recoveryTip({error:"超时"}),/网络/);
  assert.match(recoveryTip({error:"401"}),/模型权限/);
  assert.match(recoveryTip({error:"账号额度不足"}),/余额/);
});
