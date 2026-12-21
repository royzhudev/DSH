import fs from "node:fs/promises";
import {sample} from "../continuity.js";
import {runFfmpeg} from "../media/ffmpeg.js";

// Search backwards within the visible part only. Never use the tail of an unused take.
export async function relayFrame(source:string,file:string,visible:number){
  for(const offset of [0.12,0.35,0.7]){
    try{
      await sample(source,file,Math.max(0,visible-offset));
      const {stdout}=await runFfmpeg(["-v","error","-i",file,"-vf","scale=128:-2,signalstats,metadata=print:file=-","-frames:v","1","-f","null","-"]);
      const level=Number(stdout.match(/YAVG=([\d.]+)/)?.[1]);
      if(level>25)return true;
    }catch{ /* Try an earlier frame if the decoder cannot seek this close to the end. */ }
    if(offset>=visible)break;
  }
  await fs.rm(file,{force:true});
  return false;
}

// Conservative trim suggestion: the first 200 ms must match the previous final
// frame across the entire window, and the incoming soundtrack must be silent.
export async function repeatedLead(previous:string,current:string){
  const {stdout,stderr}=await runFfmpeg(["-hide_banner","-sseof","-0.5","-i",previous,"-t","0.25","-i",current,
    "-filter_complex","[0:v]reverse,trim=end_frame=1,setpts=PTS-STARTPTS,scale=160:90,format=yuv420p[p];"+
    "[1:v]setpts=PTS-STARTPTS,scale=160:90,format=yuv420p[c];"+
    "[c][p]blend=all_mode=difference:repeatlast=1,signalstats,metadata=print:file=-[diff]",
    "-map","[diff]","-map","1:a:0","-af","volumedetect","-f","null","-"]);
  const db=Number(stderr.match(/max_volume: (-?[\d.]+) dB/)?.[1]);
  const differences=[...stdout.matchAll(/YAVG=([\d.]+)/g)].map(m=>Number(m[1]));
  return db<=-48&&differences.length>=3&&differences.every(n=>n<2);
}
