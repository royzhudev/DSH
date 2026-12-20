import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const code=readFileSync("web/js/app.js","utf8");
const {compareDrafts,assistantChanges}=new Function(
 code.slice(code.indexOf("function compareDrafts("),code.indexOf("async function projectRoom("))+
 code.slice(code.indexOf("function assistantChanges("),code.indexOf("function directScene("))+
 "return {compareDrafts,assistantChanges}")();
test("历史分镜按镜号对比新增、删除和修改",()=>{
 const draft=(shots:string[])=>({preview:{script:{segments:shots.map(shot=>({shot}))}}});
 assert.deepEqual(compareDrafts(draft(["a","b"]),draft(["c"])),[["镜 1","a","c"],["镜 2","b","无此镜"]]);
});
test("导演提案限制范围并保留原始对白及首帧",()=>{
 const rows=[{shot:"a"},{shot:"b",lines:[{}]},{shot:"c"}],proposal=rows.map(()=>({shot:"d",narration:"new",boardId:"x"}));
 assert.deepEqual(assistantChanges(rows,proposal,{0:true},1),[{i:1,key:"shot",old:"b",value:"d"}]);
 assert.deepEqual(assistantChanges(rows,proposal,{0:true},0),[]);
 assert.throws(()=>assistantChanges(rows,[],{},-1));
});
