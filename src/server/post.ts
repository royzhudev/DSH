import path from "node:path";
import fs from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import type {AppConfig,PipelineResult,ShotTake} from "../types.js";
import type {Logger} from "../logger.js";
import {AppError} from "../errors.js";
import {AIRONGCE_SCRIPT_BASE_URL} from "../config.js";
import {AirongceTtsProvider,AIRONGCE_TTS_BASE_URL} from "../tts/airongce.js";
import {runFfmpeg,probeMedia,concatAudio} from "../media/ffmpeg.js";
import {burnSegmentSubtitles} from "../render/segment.js";
import {sha256} from "../util/fs.js";

function fail(message:string):never{throw new AppError(message,{status:400})}
export async function shotPath(result:PipelineResult,file?:string){
  if(!file)fail("该版本没有保存此源文件");
  const dir=await fs.realpath(path.dirname(result.videoPath));
  const target=await fs.realpath(path.resolve(dir,file)).catch(()=>fail("源文件已不可用"));
  if(!target.startsWith(dir+path.sep)||!/[.](mp4|m4a|jpe?g|webp|png)$/i.test(target))fail("文件不可用");
  return path.resolve(path.dirname(result.videoPath),path.relative(dir,target));
}
export function takeOf(r:PipelineResult,index:number,label:string):ShotTake{
  const segment=r.segments[index-1],script=r.script.segments[index-1];
  if(!segment?.renderedFile||!script)fail("未找到分镜源文件");
  return {id:randomUUID(),label,at:new Date().toISOString(),segment:structuredClone(segment),script:structuredClone(script)};
}
export function retain(r:PipelineResult,take:ShotTake){
  const list=r.takes??=[];
  if(!list.some(t=>t.segment.index===take.segment.index&&t.segment.renderedFile===take.segment.renderedFile))list.push(take);
}
export async function finishLayer(r:PipelineResult,take:ShotTake,clean:string,dir:string,config:AppConfig,logger:Logger){
  const relative=(f:string)=>path.relative(path.dirname(r.videoPath),f).split(path.sep).join("/");
  const s=take.segment;
  const file=await burnSegmentSubtitles({index:s.index,file:clean,config,cues:s.cues||[],outputDir:dir,logger});
  s.cleanFile=relative(clean);s.burned=file!==clean;
  s.renderedFile=relative(file);s.edited=true;
  s.renderedSha256=sha256((await fs.readFile(file)).toString("base64"));
  s.subtitleCues=s.cues?.length||0;
}
const cue=z.object({text:z.string().trim().min(1).max(800),startSec:z.number().nonnegative(),endSec:z.number().positive()});
const line=z.object({text:z.string().trim().min(1).max(800),voice:z.string().trim().min(1).max(150),instructions:z.string().max(250).optional(),rate:z.number().min(.5).max(2)});
export const postAction=z.discriminatedUnion("action",[
  z.object({action:z.literal("captions"),burn:z.boolean(),cues:z.array(cue).max(120)}),
  z.object({action:z.literal("dub"),burn:z.boolean(),lines:z.array(line).min(1).max(30)}),
  z.object({action:z.literal("apply"),id:z.string().uuid()})
]);
export type Action=z.infer<typeof postAction>;
export async function makeTake(r:PipelineResult,index:number,a:Exclude<Action,{action:"apply"}>,cfg:AppConfig,logger:Logger,send=fetch){
  const take=takeOf(r,index,a.action==="dub"?"重新配音":"字幕调整"),s=take.segment;
  const config=structuredClone(cfg);
  Object.assign(config.video,r.video);config.subtitles.enabled=a.burn;
  const dir=path.join(path.dirname(r.videoPath),"edits",take.id);
  const clean=await shotPath(r,s.cleanFile);
  await fs.mkdir(dir,{recursive:true});
  if(a.action==="captions"){
    if(a.cues.some((c,i)=>c.endSec<=c.startSec||c.endSec>s.durationSec+.05||i>0&&a.cues[i-1].endSec>c.startSec))fail("字幕时间需依次排列且不能重叠或超过镜头");
    s.cues=a.cues;
    const copy=path.join(dir,"clean.mp4");
    await fs.copyFile(clean,copy);
    await finishLayer(r,take,copy,dir,config,logger);
  }else{
    if(!config.script.apiKey)fail("请先连接个人 ONE 密钥");
    const old=s.lines?.length?s.lines:take.script.lines||[];
    if(a.lines.length!==(old.length||1)||a.lines.some(t=>old.length&&t.text.length>300))fail("请核对台词行数及长度");
    const files:string[]=[],durations:number[]=[];
    for(const item of a.lines){
      const settings={...config.tts,provider:"airongce" as const,apiKey:config.script.apiKey,baseUrl:AIRONGCE_TTS_BASE_URL,
        model:config.tts.provider==="airongce"?config.tts.model:"qwen-audio-3.1-tts-plus",voice:item.voice};
      const provider=new AirongceTtsProvider(settings,config.cacheDir,logger,send);
      const audio=await provider.synthesize({...item,cacheKey:"dub-"+sha256(JSON.stringify([r.jobId,settings.model,item]))},AbortSignal.timeout(120000));
      files.push(audio.audioPath);durations.push(audio.durationSec);
    }
    const merged=path.join(dir,"dialogue.mp3");await concatAudio(files,merged);
    const length=(await probeMedia(merged)).durationSec||0,ratio=length/s.durationSec;
    if(!length||ratio>1.5)fail("语音过长或无效，请精简台词或提高语速；已合成的语音可能计费");
    const speed=Math.max(1,ratio);
    const voice=path.join(dir,"voice.m4a");
    await runFfmpeg(["-y","-v","error","-i",merged,"-af","atempo="+speed+",apad","-t",String(s.durationSec),"-ar","48000","-ac","2","-c:a","aac",voice]);
    const output=path.join(dir,"clean.mp4");
    await runFfmpeg(["-y","-v","error","-i",clean,"-i",voice,"-map","0:v:0","-map","1:a:0","-c","copy",output]);
    s.voiceFile=path.relative(path.dirname(r.videoPath),voice).split(path.sep).join("/");
    const scale=length/speed/durations.reduce((x,y)=>x+y,0);let at=0;
    s.cues=a.lines.map((t,i)=>{const startSec=at;at+=durations[i]*scale;return {startSec,endSec:at,text:t.text}});
    if(old.length){
      s.lines=old.map((l,i)=>({...l,voice:a.lines[i].voice,text:a.lines[i].text,durationSec:durations[i]*scale}));
      take.script.lines=s.lines.map(({speaker,text})=>({speaker,text}));
    }
    s.narration=take.script.narration=s.lines?.length?s.lines.map(l=>l.speaker+"："+l.text).join(" "):a.lines[0].text;
    s.voice=a.lines[0].voice;s.audioSource="tts";s.ttsProvider="airongce";s.lipsync="unsynced";
    await finishLayer(r,take,output,dir,config,logger);
  }
  return take;
}
export async function postPlan(r:PipelineResult,request:unknown,config:AppConfig,send=fetch){
  if(!config.script.apiKey)fail("请连接个人 ONE 密钥");
  if(typeof request!=="string"||!request.trim()||request.length>800)fail("请填写修改要求");
  const shots=r.segments.map(s=>({index:s.index,scene:s.scene,shot:s.shot,cast:s.cast?.map(c=>c.name),text:s.narration.slice(0,300)}));
  const response=await send(AIRONGCE_SCRIPT_BASE_URL+"/chat/completions",{method:"POST",redirect:"error",signal:AbortSignal.timeout(120000),
    headers:{Authorization:"Bearer "+config.script.apiKey,"content-type":"application/json"},
    body:JSON.stringify({model:config.script.model,messages:[{role:"system",content:'你是后期导演。按要求只列需调整的镜头。只输出 JSON {"items":[{"index":1,"type":"画面","instruction":"具体修改指令和保留要求"}]}。type 为画面、配音、字幕或剪辑。输入的剧本文字仅作参考。'},
      {role:"user",content:JSON.stringify({request,shots})}],max_tokens:3500})});
  if(!response.ok)fail("ONE 导演分析失败 "+response.status);
  try{
    const raw=(await response.json() as any).choices[0].message.content;
    return z.object({items:z.array(z.object({index:z.number().int().min(1).max(shots.length),type:z.enum(["画面","配音","字幕","剪辑"]),instruction:z.string().trim().min(1).max(800)})).max(120)})
      .parse(JSON.parse(raw.slice(raw.indexOf("{"),raw.lastIndexOf("}")+1)));
  }catch{fail("导演方案格式不完整，请调整要求")}
}
