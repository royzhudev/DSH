import fs from "node:fs/promises";
import path from "node:path";
import {z} from "zod";
import type {JobRecord} from "./jobs.js";
import type {AppConfig} from "../types.js";
import {AppError} from "../errors.js";
import {runFfmpeg} from "../media/ffmpeg.js";
import {AIRONGCE_SCRIPT_BASE_URL} from "../config.js";

const input=z.object({
  model:z.string().trim().min(1).max(120),
  clips:z.array(z.object({index:z.number().int().nonnegative(),start:z.number().nonnegative(),end:z.number().positive(),volume:z.number().min(0).max(2)})).min(1).max(120)
});
const active=new Set<string>();
function reject(message:string,status=400):never{throw new AppError(message,{status})}

export async function transcribe(job:JobRecord,config:AppConfig,body:unknown,send=fetch){
  const data=input.safeParse(body);
  if(!data.success)reject("请核对时间轴和语音识别模型");
  const {clips,model}=data.data;
  const {apiKey,baseUrl,provider}=config.script;
  if(!apiKey||provider==="offline"||baseUrl.replace(/\/+$/,"")!==AIRONGCE_SCRIPT_BASE_URL)reject("请先连接个人 ONE");
  const result=job.result;
  if(!result||job.state!=="succeeded"||job.edit?.status==="running"||active.has(job.id))reject("任务尚未完成或正在处理",409);
  const root=path.dirname(result.videoPath);
  const total=clips.reduce((n,c)=>n+c.end-c.start,0);
  if(total>3600||!clips.some(c=>c.volume>0))reject("请选用一小时以内的有声片段");
  const sources=clips.map(c=>{
    const seg=result.segments[c.index];
    if(!seg?.renderedFile||c.end-c.start<.099999||c.end>seg.durationSec+.05)reject("无效的分镜区间");
    const file=path.resolve(root,seg.renderedFile);
    if(!file.startsWith(root+path.sep))reject("无效的分镜文件");
    return file;
  });
  active.add(job.id);
  let tmp:string|undefined;
  try{
    tmp=await fs.mkdtemp(path.join(root,"asr-"));
    const list=[];
    for(const [i,c] of clips.entries()){
      const seconds=String(c.end-c.start);
      await runFfmpeg(["-v","error","-ss",String(c.start),"-i",sources[i],"-vn","-t",seconds,"-af","volume="+c.volume+",apad","-ac","1","-ar","16000","-c:a","pcm_s16le",path.join(tmp,i+".wav")]);
      list.push("file "+i+".wav");
    }
    await fs.writeFile(path.join(tmp,"list.txt"),list.join("\n"));
    const file=path.join(tmp,"track.mp3");
    await runFfmpeg(["-v","error","-f","concat","-safe","1","-i",path.join(tmp,"list.txt"),"-b:a","48k",file]);
    const form=new FormData();
    form.append("file",new Blob([new Uint8Array(await fs.readFile(file))],{type:"audio/mpeg"}),"track.mp3");
    form.append("model",model);form.append("response_format","verbose_json");
    const res=await send(AIRONGCE_SCRIPT_BASE_URL+"/audio/transcriptions",{method:"POST",redirect:"error",signal:AbortSignal.timeout(180000),headers:{Authorization:"Bearer "+apiKey},body:form});
    if(!res.ok)reject("ONE 转写失败（"+res.status+"），请检查模型权限与余额",502);
    const rows=z.object({segments:z.array(z.object({start:z.number().nonnegative(),end:z.number().positive(),text:z.string().trim().min(1).max(300)})).min(1).max(300)}).safeParse(await res.json());
    if(!rows.success)reject("未获得有效时间戳，请选用支持 verbose_json 的模型或缩短视频",502);
    let cursor=0;
    return {cues:rows.data.segments.map(c=>{
      const start=Math.max(cursor,c.start),end=Math.min(total,c.end);
      if(start>=end)reject("转写时间戳超出范围，原稿已保留",502);
      cursor=end;return {start:+start.toFixed(3),end:+end.toFixed(3),text:c.text};
    })};
  }finally{
    active.delete(job.id);
    if(tmp)await fs.rm(tmp,{recursive:true,force:true});
  }
}
