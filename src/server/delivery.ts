import path from "node:path";
import fs from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {runFfmpeg,probeMedia} from "../media/ffmpeg.js";
import {AppError} from "../errors.js";

const sizes={portrait:[720,1280],landscape:[1280,720],square:[1080,1080]} as const;
const running=new Set<string>();
export async function delivery(source:string,size:string,create:boolean,smart=false){
  if(!Object.hasOwn(sizes,size))throw new AppError("未知交付规格",{status:400});
  const [w,h]=sizes[size as keyof typeof sizes];
  const file=path.join(path.dirname(source),"delivery-"+size+(smart?"-smart":"")+".mp4");
  const stat=await fs.stat(source);
  const current=await fs.stat(file).catch(()=>null);
  if(current&&current.mtimeMs>=stat.mtimeMs&&current.size>0)return file;
  if(!create)throw new AppError("请重新导出当前版本",{status:404});
  if(running.has(source))throw new AppError("该成片正在导出，请稍后重试",{status:409});
  running.add(source);
  const temp=file+"."+randomUUID()+".mp4";
  try{
    const filter=smart?await cropFilter(source,w,h,temp+".gray"):

      `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
    await runFfmpeg(["-i",source,"-vf",filter,
      "-c:v","libx264","-preset","veryfast","-pix_fmt","yuv420p","-c:a","aac","-movflags","+faststart",temp]);
    if((await fs.stat(source)).mtimeMs!==stat.mtimeMs)throw new AppError("成片已更新，请重新导出",{status:409});
    await fs.rename(temp,file);
    return file;
  }finally{running.delete(source);await fs.rm(temp,{force:true})}
}

// Score candidate windows by edges and temporal changes. Keep one stable crop per film.
export function focusOffset(pixels:Uint8Array,horizontal:boolean,fraction:number){
  const side=horizontal?64:36,span=Math.max(1,Math.round(side*fraction));
  const energy=Array<number>(side).fill(0);
  for(let base=0;base+2304<=pixels.length;base+=2304){
    for(let y=1;y<35;y++)for(let x=1;x<63;x++){
      const i=base+y*64+x,v=pixels[i]!;
      const score=Math.abs(v-pixels[i-1]!)+Math.abs(v-pixels[i-64]!)+(base?Math.abs(v-pixels[i-2304]!):0);
      energy[horizontal?x:y]!+=score;
    }
  }
  let best=-1,offset=.5;
  for(let i=0;i<=side-span;i++){
    const pos=i/Math.max(1,side-span);
    const score=energy.slice(i,i+span).reduce((a,b)=>a+b,0)*(1-.12*Math.abs(pos-.5));
    if(score>best&&score>0){best=score;offset=pos}
  }
  return offset;
}
async function cropFilter(source:string,w:number,h:number,tmp:string){
  const media=await probeMedia(source);
  const ratio=(media.width||w)/(media.height||h),scale=ratio/(w/h);
  const horizontal=scale>1;
  let pos=.5;
  if(Math.abs(scale-1)>.01){
    try{
      const interval=Math.max(.1,(media.durationSec||10)/24);
      await runFfmpeg(["-i",source,"-vf","fps=1/"+interval+",scale=64:36,format=gray","-frames:v","24","-f","rawvideo",tmp]);
      pos=focusOffset(await fs.readFile(tmp),horizontal,Math.min(scale,1/scale));
    }finally{await fs.rm(tmp,{force:true})}
  }
  return `scale=${w}:${h}:force_original_aspect_ratio=increase:force_divisible_by=2,crop=${w}:${h}:(iw-ow)*${horizontal?pos:.5}:(ih-oh)*${horizontal?.5:pos},setsar=1`;
}
