import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {lookupOneCharge} from "../../src/server/one.js";

const source=readFileSync("web/js/app.js","utf8");
const {quoteModels,crewMerge}=new Function(source.slice(source.indexOf("function quoteModels("),source.indexOf("function crewRoom("))+";return {quoteModels,crewMerge}")();

test("未填写的报价不能参与最低价推荐",()=>{
  const result=quoteModels([{rate:0},{rate:2},{rate:1}],10,10);
  assert.deepEqual(result.map((r:{fits:boolean})=>r.fits),[true,false,false]);
  assert.equal(result[0].cost,10);
});

test("剧组只修改职责字段并保留锁定镜头和对白",()=>{
  const rows=[{shot:"a"},{lines:[{}]},{shot:"b",boardId:"id"}];
  const proposals=rows.map(()=>({narration:"new",shot:"other"}));
  const next=crewMerge(rows,proposals,"编剧",{0:true});
  assert.deepEqual(next,[rows[0],rows[1],{...rows[2],narration:"new"}]);
  assert.throws(()=>crewMerge(rows,[],"摄影",{}));
});

test("账单限制查询参数和返回字段",async()=>{
  const send:typeof fetch=async(url,init)=>{
    assert.match(String(url),/\/v1\/generation\?id=req-1$/);
    assert.equal(new Headers(init?.headers).get("authorization"),"Bearer test");
    return Response.json({data:{cost:1,secret:"private",usage:{prompt:"private"}}});
  };
  assert.deepEqual(await lookupOneCharge("test","req-1",send),{cost:1});
  await assert.rejects(lookupOneCharge("test","bad&id=2",send),/请求编号/);
});

test("逐镜审批仅采纳勾选项，且不能覆盖锁定镜头",()=>{
  const original=[{scene:"a"},{scene:"b"},{scene:"c"}];
  const proposal=original.map(()=>({scene:"new",shot:"other"}));
  const actual=crewMerge(original,proposal,"美术",{2:true},new Set([0,2]));
  assert.deepEqual(actual,[{scene:"new"},{scene:"b"},{scene:"c"}]);
  assert.equal(original[0].scene,"a");
});
