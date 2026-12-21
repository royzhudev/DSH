import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AppError } from "../errors.js";
import { runFfmpeg, probeMedia } from "../media/ffmpeg.js";
import {burnSegmentSubtitles} from "../render/segment.js";
import { mixBackgroundMusic } from "../media/audio.js";
import { bgmFilePath } from "../bgm.js";
import { normalizeDraftScript } from "../script/draft.js";
import type { JobRecord } from "./jobs.js";
import type { Logger } from "../logger.js";

const episode=z.object({
  lookId:z.string().uuid().optional(),series:z.string().trim().min(1).max(100), episode:z.number().int().min(1).max(9999),
  bible:z.string().max(4000), ending:z.string().max(2000),
  topic:z.string().trim().min(1).max(200),story:z.string().max(6000),
  castIds:z.array(z.string().max(128)).max(30).optional(),
  visualStyle:z.string().max(120),dialogue:z.boolean(),script:z.unknown()
});
function invalid(message:string):never {throw new AppError(message,{status:400,code:"STUDIO_INPUT"})}
export async function episodes(output:string,body?:unknown){
 const dir=path.join(output,".episodes");
 await fs.mkdir(dir,{recursive:true});
 if(body){
   const parsed=episode.safeParse(body);
   if(!parsed.success)invalid("请核对剧名、集数、主题及角色设定长度");
   const input=parsed.data;
   const item={...input,script:normalizeDraftScript(input.script),id:randomUUID(),created:new Date().toISOString()};
   const file=path.join(dir,item.id+".json");
   await fs.writeFile(file+".tmp",JSON.stringify(item),{mode:0o600});
   await fs.rename(file+".tmp",file);
   return item;
 }
 const versions=[];
 for(const name of await fs.readdir(dir)){
   if(!/^[a-f0-9-]+\.json$/.test(name))continue;
   const item=JSON.parse(await fs.readFile(path.join(dir,name),"utf8"));
   versions.push(item);
 }
 return versions.sort((a,b)=>b.created.localeCompare(a.created));
}
export function versionDir(video:string){return path.join(path.dirname(video),"versions")}
export async function archiveVideo(video:string){
 const dir=versionDir(video);
 await fs.mkdir(dir,{recursive:true});
 const dest=path.join(dir,Date.now()+"-original-"+randomUUID()+".mp4");
 await fs.copyFile(video,dest+".tmp");
 await fs.rename(dest+".tmp",dest);
}
const timing={start:z.number().min(0).max(86400),end:z.number().positive().max(86400)};
const cut=z.object({
  audio:z.array(z.object({...timing,fadeIn:z.number().min(0).max(10).optional(),fadeOut:z.number().min(0).max(10).optional(),follow:z.number().int().min(0).max(119).optional(),id:z.string().max(100),name:z.string().max(200),volume:z.number().min(0).max(2),offset:z.number().min(0).max(86400)})).max(16).default([]),
  captions:z.array(z.object({...timing,text:z.string().trim().min(1).max(300)})).max(300).default([]),
  music:z.number().min(0).max(1),clips:z.array(z.object({
 index:z.number().int().min(0),start:z.number().min(0),end:z.number().positive(),volume:z.number().min(0).max(2)
})).min(1).max(120)});
const rendering=new Set<string>();
export async function exportCut(job:JobRecord,body:unknown,logger:Logger){
 const result=job.result;
 const parsed=cut.safeParse(body);
 if(!result||job.state!=="succeeded"||!parsed.success)invalid("请检查剪辑范围和任务状态");
 const dir=versionDir(result.videoPath);
 if(rendering.has(dir))invalid("正在导出，请勿重复提交");
 rendering.add(dir);
 const work=path.join(dir,"work-"+randomUUID());
 try{
   await fs.mkdir(work,{recursive:true});
   const list:string[]=[];
   const sequence=[];
   const sourceRevision=result.mediaUpdatedAt;
   const {audio,captions,clips}=parsed.data;
   const total=clips.reduce((n,c)=>n+c.end-c.start,0);
   for(const x of [...audio,...captions])if(x.start>=x.end||x.end>total+0.05)invalid("轨道片段必须在成片时长内");
   for(const a of audio)await fs.access(bgmFilePath(job.config.libraryDir,a.id)).catch(()=>invalid("音轨文件不存在"));
   for(const c of parsed.data.clips){
     const s=result.segments[c.index];
     if(!s?.renderedFile||c.end>s.durationSec+0.05||c.end-c.start<0.1)invalid("镜头缺失或裁剪范围无效");
     const root=path.dirname(result.videoPath);
     const file=path.resolve(root,s.renderedFile);
     if(!file.startsWith(root+path.sep))invalid("分镜路径无效");
     const name=list.length+".mp4";
     await runFfmpeg(["-y","-v","error","-ss",String(c.start),"-i",file,"-t",String(c.end-c.start),
       "-map","0:v:0","-map","0:a:0","-af","volume="+c.volume,"-ar","48000","-ac","2","-c:a","aac",
       "-c:v","libx264","-crf","18","-preset","veryfast","-pix_fmt","yuv420p",path.join(work,name)]);
     const duration=(await probeMedia(path.join(work,name))).durationSec||c.end-c.start;
     sequence.push({duration,script:structuredClone(result.script.segments[c.index]),segment:{cast:s.cast,renderedSha256:s.renderedSha256,imageToVideo:s.imageToVideo,source:s.source}});
     list.push("file "+name);
   }
   const manifest=path.join(work,"clips.txt");
   await fs.writeFile(manifest,list.join("\n")+"\n");
   let out=path.join(work,"edit.mp4");
   await runFfmpeg(["-y","-v","error","-f","concat","-safe","1","-i",manifest,"-c","copy","-movflags","+faststart",out]);
   if(result.bgm&&parsed.data.music>0){
     const mixed=path.join(work,"mix.mp4");
     await mixBackgroundMusic({videoFile:out,bgmFile:bgmFilePath(job.config.libraryDir,result.bgm.id),volume:parsed.data.music,outputFile:mixed,logger});
     out=mixed;
   }
   if(audio.length){
     const mix=path.join(work,"tracks.mp4");
     const filters=await Promise.all(audio.map(async(a,i)=>{
       let duration=a.end-a.start;
       if(a.fadeIn||a.fadeOut){
         const source=await probeMedia(bgmFilePath(job.config.libraryDir,a.id));
         if(source.durationSec)duration=Math.min(duration,source.durationSec-a.offset);
         if(duration<=0)throw new AppError("音轨源入点超出素材时长",{status:400});
       }
       const start=Math.min(a.fadeIn??0,duration/2),end=Math.min(a.fadeOut??0,duration/2);
       return `[${i+1}:a]atrim=start=${a.offset}:duration=${duration},asetpts=PTS-STARTPTS,volume=${a.volume}`+
         (start?`,afade=t=in:st=0:d=${start}`:"")+(end?`,afade=t=out:st=${duration-end}:d=${end}`:"")+
         `,adelay=${Math.round(a.start*1000)}:all=1[t${i}]`;
     }));
     filters.push("[0:a]"+audio.map((_,i)=>"[t"+i+"]").join("")+"amix=inputs="+(audio.length+1)+":duration=first:normalize=0,alimiter=limit=0.95:level=false:latency=1[m]");
     await runFfmpeg(["-y","-v","error","-i",out,...audio.flatMap(a=>["-i",bgmFilePath(job.config.libraryDir,a.id)]),"-filter_complex",filters.join(";"),"-map","0:v","-map","[m]","-c:v","copy","-c:a","aac",mix]);
     out=mix;
   }
   if(captions.length){
     const cfg=structuredClone(job.config);
     const media=await probeMedia(out);
     cfg.video.width=media.width||cfg.video.width;cfg.video.height=media.height||cfg.video.height;
     cfg.subtitles.enabled=true;
     out=await burnSegmentSubtitles({file:out,index:1,config:cfg,logger,outputDir:work,
       cues:captions.map(c=>({text:c.text,startSec:c.start,endSec:c.end}))});
   }
   const info=await probeMedia(out);
   if(!info.hasVideo||!info.hasAudio)invalid("导出媒体检查失败");
   const name=Date.now()+"-cut-"+randomUUID()+".mp4";
   if(job.result!==result||job.edit?.status==="running"||sourceRevision!==result.mediaUpdatedAt)invalid("成片已变更，请重新导出");
   await fs.writeFile(path.join(dir,name+".shots.json"),JSON.stringify(sequence));
   await fs.writeFile(path.join(dir,name+".json"),JSON.stringify(parsed.data));
   await fs.rename(out,path.join(dir,name));
   return {name,duration:info.durationSec};
 }finally{rendering.delete(dir);await fs.rm(work,{recursive:true,force:true})}
}
