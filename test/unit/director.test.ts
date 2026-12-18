import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {direct} from "../../src/creation/director.js";
import {referenceStructure} from "../../src/reference.js";
import {AIRONGCE_SCRIPT_BASE_URL} from "../../src/config.js";
import type {AppConfig} from "../../src/types.js";

const config={script:{apiKey:"mock",model:"test",baseUrl:AIRONGCE_SCRIPT_BASE_URL}} as AppConfig;
const data={action:"director",topic:"杯子",shots:[{shot:"桌面",scene:"",narration:"喝水"}]};
function answer(value:unknown):typeof fetch{
  return async(url,init)=>{
    assert.equal(String(url),AIRONGCE_SCRIPT_BASE_URL+"/chat/completions");
    assert.equal((init?.headers as any).Authorization,"Bearer mock");
    return Response.json({choices:[{message:{content:JSON.stringify(value)}}]});
  };
}
test("运镜建议仅更新画面，忽略模型返回的台词和角色编号",async()=>{
  assert.deepEqual(await direct(config,data,answer([[{shot:"慢推",narration:"替换",boardCastId:"other"}]])),[[{shot:"慢推"}]]);
  await assert.rejects(direct(config,data,answer([[]])),/完整/);
});
test("广告必须为三版独立策划",async()=>{
  const ads={...data,action:"campaign"};
  const variants=["痛点","生活","反差"].map(shot=>[{shot,narration:"喝水"}]);
  assert.deepEqual(await direct(config,ads,answer(variants)),variants);
  await assert.rejects(direct(config,ads,answer(Array(3).fill(variants[0]))),/完整/);
});
test("结构拆解要求三段观察和改编建议",async()=>{
  const body={topic:"咖啡",duration:12,frames:Array(10).fill("data:image/jpeg;base64,/9j/AA==")};
  const sections=Array(3).fill({observation:"近景",suggestion:"切到杯口"});
  assert.deepEqual(await referenceStructure(config,body,answer(sections)),sections);
  await assert.rejects(referenceStructure(config,body,answer([])),/三段/);
});
test("合成节拍检测与循环卡点保留原片、最后一镜和静音段",()=>{
  const js=readFileSync("web/js/app.js","utf8");
  const {musicPeaks,snapMusic}=new Function(js.slice(js.indexOf("function musicPeaks("),js.indexOf("function bindPlanTools("))+";return {musicPeaks,snapMusic}")();
  const samples=new Float32Array(2000);
  assert.deepEqual(musicPeaks(samples,1000),[]);
  for(const i of [0,500,1000,1500])samples.fill(.9,i,i+50);
  const peaks=musicPeaks(samples,1000);
  assert.deepEqual(peaks,[0,.5,1,1.5]);
  const clips=Array(4).fill({start:0,end:1.15});
  const result=snapMusic(clips,peaks,2);
  assert.equal(result.changed,3);
  assert.equal(result.seconds,4.15);
  assert.equal(clips[0].end,1.15);
  assert.equal(snapMusic(clips,[],2).changed,0);
});
