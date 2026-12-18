import test from "node:test";
import assert from "node:assert/strict";
import {referenceShots} from "../../src/reference.js";
import type {AppConfig} from "../../src/types.js";

const config={script:{apiKey:"test",model:"vision"}} as AppConfig;
const data={duration:15,frames:Array(10).fill("data:image/jpeg;base64,/9j/AA=="),topic:"示例",mode:"motion"};
test("ONE 参考分镜只保留文字，忽略模型提供的资产编号",async()=>{
  const segments=await referenceShots(config,data,async(url,init)=>{
    assert.equal(new URL(String(url)).hostname,"one.airongce.com");
    assert.equal(JSON.parse(String(init?.body)).messages[0].content.length,11);
    const content=JSON.stringify([{narration:"你好",scene:"室内",shot:"挥手",boardCastId:"foreign"}]);
    return Response.json({choices:[{message:{content}}]});
  });
  assert.equal(segments[0].shot,"挥手");
  assert.equal(segments[0].boardCastId,undefined);
});
test("拒绝外部链接和缺失镜头的分析结果",async()=>{
  await assert.rejects(referenceShots(config,{...data,frames:Array(10).fill("https://example.com")},async()=>assert.fail()),/参考帧/);
  await assert.rejects(referenceShots(config,{...data,mode:"remix"},async()=>Response.json({})),/有效分镜/);
});
test("默认选用已验证的多图模型，脚本模型保持原配置",async()=>{
  await referenceShots(config,data,async(_,init)=>{
    assert.equal(JSON.parse(String(init?.body)).model,"qwen3-vl-plus");
    return Response.json({choices:[{message:{content:JSON.stringify([{scene:"户外",shot:"挥手",narration:"你好"}])}}]});
  });
  assert.equal(config.script.model,"vision");
});
