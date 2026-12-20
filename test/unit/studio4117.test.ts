import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=readFileSync("web/js/app.js","utf8");
const {directorOutline,mergeActorCards}=new Function(
  source.slice(source.indexOf("function directorOutline("),source.indexOf("function editActorMemory("))+
  ";return {directorOutline,mergeActorCards}")();

test("短剧和广告按照时长分配镜头",()=>{
  assert.match(directorOutline(0,15)[2],/镜 3 · 留下悬念/);
  assert.match(directorOutline(1,30)[1],/镜 3–4 · 实拍演示/);
  assert.match(directorOutline(2,60)[2],/镜 9–12/);
});
test("同步角色卡保留其他人物和剧情，重复同步不产生副本",()=>{
  const bible="钟表店\n【角色】小南｜短发\n【角色】小北｜红衣";
  const updated="【角色】小南｜长发\n【角色】阿东｜蓝衣";
  const next=mergeActorCards(bible,"临时要求\n"+updated);
  assert.equal(next,"钟表店\n【角色】小南｜长发\n【角色】小北｜红衣\n【角色】阿东｜蓝衣");
  assert.equal(mergeActorCards(next,updated),next);
  assert.throws(()=>mergeActorCards(next,""),/角色卡/);
  assert.throws(()=>mergeActorCards("字".repeat(4000),updated),/4000/);
});
