import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {makeTempDir} from "../helpers.js";
import {generateOnce} from "../../src/videogen/checkpoint.js";
import {normalizeDraftScript} from "../../src/script/draft.js";
import type {VideoGenProvider} from "../../src/types.js";

test("续作查询原任务，已完成镜头不再请求，未知结果停止", async()=>{
 const dir=await makeTempDir();
 let sent=0, polled=0;
 const req={prompt:"城市",durationSec:4};
 const provider:VideoGenProvider={name:"test",model:"test",
 async generate(_req,_dir,_signal,onTask){sent++; if(sent===1)await onTask?.("T1"); throw Error("timeout")},
 async resume(id){assert.equal(id,"T1");polled++;const file=dir+"/result.mp4";await fs.writeFile(file,"mock");return {file,durationSec:4,provider:"test",model:"test"}}
 };
 await assert.rejects(generateOnce(provider,req,dir,1),/原任务/);
 await generateOnce(provider,req,dir,1);
 await generateOnce(provider,req,dir,1);
 await assert.rejects(generateOnce(provider,{...req,prompt:"改变"},dir,1),/变化/);
 await assert.rejects(generateOnce(provider,req,dir,2));
 await assert.rejects(generateOnce(provider,req,dir,2),/未知/);
 assert.equal(sent,2);assert.equal(polled,1);
});
test("120 镜草稿可以保存，超限拒绝",()=>{
 const segments=Array.from({length:120},(_,i)=>({narration:String(i),keywords:["花"]}));
 assert.equal(normalizeDraftScript({title:"a",summary:"",segments}).segments.length,120);
 assert.throws(()=>normalizeDraftScript({title:"a",summary:"",segments:[...segments,...segments]}));
});
