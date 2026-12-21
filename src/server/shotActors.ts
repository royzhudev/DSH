import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { shotPath } from "./post.js";
import type { PipelineResult, VideoGenReferenceImage } from "../types.js";

export async function shotActors(result:PipelineResult,index:number,root:string,sign:(file:string)=>string|undefined) {
  const segment=result.segments[index-1]!, script=result.script.segments[index-1]!;
  const cast=(result.cast??[]).filter(c=>c.kind==="character");
  const ids=new Set(segment.cast?.filter(c=>c.kind==="character").map(c=>c.id));
  if(script.boardCastId && !result.cast?.some(c=>c.id===script.boardCastId && c.kind==="prop")) ids.add(script.boardCastId);
  const names=[...script.cast??[],...(script.lines??[]).map(l=>l.speaker)];
  for(const name of names){
    const matches=cast.filter(c=>c.name.trim().toLowerCase()===name.trim().toLowerCase());
    if(matches.length>1 && !matches.some(c=>ids.has(c.id))) throw new Error(name+" 有多个同名角色，请明确分镜角色");
    if(matches.length===1) ids.add(matches[0]!.id);
  }
  const refs:VideoGenReferenceImage[]=[];
  const descriptions:string[]=[];
  const dir=path.dirname(result.videoPath);
  for(const id of [...ids].sort((a,b)=>cast.findIndex(c=>c.id===a)-cast.findIndex(c=>c.id===b))){
    const actor=cast.find(c=>c.id===id);
    if(!actor) throw new Error("原分镜角色记录缺失，请检查角色绑定");
    let rel=result.portraits?.[id];
    let file:string;
    try {
      if(!rel){
        const source=await fs.realpath(path.resolve(root,actor.imageFile??""));
        if(!source.startsWith(await fs.realpath(root)+path.sep)||!/[.](png|webp|jpe?g)$/i.test(source)) throw new Error();
        rel="sources/"+randomUUID()+path.extname(source);
        await fs.mkdir(path.join(dir,"sources"),{recursive:true});
        await fs.copyFile(source,path.join(dir,rel));
        (result.portraits??={})[id]=rel;
      }
      file=await shotPath(result,rel);
      if(!/[.](png|webp|jpe?g)$/i.test(file)) throw new Error();
    } catch { throw new Error(actor.name+" 的原定妆图不可用，请恢复原图后重试"); }
    const copy=path.join(root,"storyboards",path.basename(dir),"post-"+path.basename(file));
    const url=sign(copy);
    if(url){
      await fs.mkdir(path.dirname(copy),{recursive:true});
      await fs.copyFile(file,copy);
    }
    refs.push({name:actor.name,role:"character",file,url});
    if(actor.description) descriptions.push(actor.name+"："+actor.description);
  }
  if(!ids.size && script.boardId) {
    const folder=path.join(root,"storyboards",path.basename(dir));
    const name=(await fs.readdir(folder).catch(()=>[])).find(n=>n.split(".")[0]===String(index-1) && /[.](png|webp|jpe?g)$/i.test(n));
    if(!name) throw new Error("本镜原分镜图不可用，请恢复原图后重试");
    const file=path.join(folder,name);
    return {refs,descriptions,board:{image:file,imageUrl:sign(file)}};
  }
  return {refs,descriptions};
}
