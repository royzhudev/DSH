import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { VideoGenProvider, VideoGenRequest, GeneratedClip } from "../types.js";

interface ShotRecord { fingerprint: string; taskId?: string; clip?: GeneratedClip }
export class ReconcileRequired extends Error {}
export async function generateOnce(provider: VideoGenProvider, request: VideoGenRequest,
  dir: string, index: number, signal?: AbortSignal,beforeSubmit?:()=>void): Promise<GeneratedClip> {
  await fs.mkdir(dir, {recursive:true});
  const file=path.join(dir,`shot-${index}.json`);
  const fingerprint=createHash("sha256").update(JSON.stringify([
    provider.name,provider.model,request.prompt,request.durationSec,request.generateAudio,request.image
  ])).digest("hex");
  const save=async (record:ShotRecord)=>{
    const tmp=file+"."+randomUUID();
    await fs.writeFile(tmp,JSON.stringify(record),{mode:0o600});
    await fs.rename(tmp,file);
  };
  let old:ShotRecord|undefined;
  try {old=JSON.parse(await fs.readFile(file,"utf8")) as ShotRecord}
  catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT") throw new ReconcileRequired("分镜记录无法读取，已停止提交");}
  if(old && old.fingerprint!==fingerprint) throw new ReconcileRequired("分镜或模型已变化，请核对原任务后再制作");
  if(old?.clip){
    const stat=await fs.stat(old.clip.file).catch(()=>null);
    if(stat?.isFile() && stat.size>0) return old.clip;
  }
  let taskId=old?.taskId;
  if(old && (!taskId||!provider.resume)) throw new ReconcileRequired(`镜头 ${index} 提交结果未知，请核对服务商账单，未重复提交`);
  beforeSubmit?.();
  if(!old){
    await fs.writeFile(file,JSON.stringify({fingerprint}),{flag:"wx",mode:0o600});
    // A pause may arrive while the marker is being written. No submission has begun yet.
    try{beforeSubmit?.()}catch(err){await fs.unlink(file);throw err}
  }
  try {
    const clip=taskId ? await provider.resume!(taskId,dir,signal) :
      await provider.generate(request,dir,signal,async id=>{taskId=id;await save({fingerprint,taskId:id})});
    await save({fingerprint,taskId,clip});
    return clip;
  } catch(e) {
    if(taskId || old) throw new ReconcileRequired(`镜头 ${index} 已提交，续作仅查询原任务。 ${(e as Error).message}`);
    throw e;
  }
}
