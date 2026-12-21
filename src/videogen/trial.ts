import path from "node:path";
import fs from "node:fs/promises";
import {createHash} from "node:crypto";
import type {AppConfig,CastAsset,GeneratedClip,ScriptSegment} from "../types.js";
import {ReconcileRequired} from "./checkpoint.js";

export interface TrialPlan {index:number; total:number; seconds:number; previousShot?:string}
export async function trialKey(config:AppConfig,topic:string,style:string|undefined,segment:ScriptSegment,
  index:number,cast:CastAsset[],board?:string){
  const v=config.videoGen;
  const hash=createHash("sha256").update(JSON.stringify([topic,style,index,{...segment,id:0,estimatedDurationSec:undefined},
    v.model,v.ratio,v.resolution,v.clipDurationSec,config.tts.enabled,config.tts.enabled?config.tts.voice:null,
    cast.map(c=>[c.id,c.name,c.description,c.updatedAt])]));
  if(v.channel==="airongce-seedance" && cast.some(c=>c.kind==="character")) hash.update("actor-references-v1");
  if(board)hash.update(await fs.readFile(board));
  return hash.digest("hex");
}
export async function saveTrial(dir:string,key:string,clip:GeneratedClip){
  await fs.copyFile(clip.file,path.join(dir,"trial.mp4"));
  const {model,provider,durationSec}=clip;
  await fs.writeFile(path.join(dir,"trial.json"),JSON.stringify({model,provider,durationSec,key}));
}
export async function checkTrial(root:string,id:string,key:string,index:number){
  if(!/^[\w-]+$/.test(id))throw new ReconcileRequired("试片编号无效");
  const dir=path.join(root,id);
  const info=await fs.readFile(path.join(dir,"trial.json"),"utf8").then(JSON.parse).catch(()=>null);
  if(!info||info.key!==key)throw new ReconcileRequired("镜 "+(index+1)+" 的试片与当前设置不一致，请取消复用或重新试拍");
  const source=path.join(dir,"trial.mp4");
  const stat=await fs.stat(source).catch(()=>null);
  if(!stat?.isFile()||!stat.size)throw new ReconcileRequired("镜 "+(index+1)+" 的试片文件不可用");
  return {source,info};
}
export async function reuseTrial(root:string,id:string,key:string,dest:string,index:number):Promise<GeneratedClip>{
  const {source,info}=await checkTrial(root,id,key,index);
  const file=path.join(dest,"reuse-"+index+".mp4");
  await fs.copyFile(source,file);
  return {file,provider:info.provider,model:info.model,durationSec:info.durationSec};
}
