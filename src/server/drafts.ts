import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {AppError} from "../errors.js";

const draft=z.object({
  id:z.string().uuid(),revision:z.number().int().nonnegative(),
  format:z.number().int().min(0).max(6),topic:z.string().max(200),story:z.string().max(6000),
  fields:z.record(z.string(),z.union([z.string().max(24100),z.boolean()])),
  cast:z.array(z.string().max(100)).max(200),preview:z.object({
    script:z.object({
      segments:z.array(z.object({
        shot:z.string().optional(),narration:z.string().optional()
      }).passthrough()).max(120)
    }).passthrough()
  }).passthrough().nullable(),
  trials:z.array(z.object({id:z.string().regex(/^[\w-]{1,90}$/),index:z.number().int().min(0).max(119),use:z.boolean()})).max(120)
});
const locks=new Set<string>();
export async function drafts(root:string,method:string,id?:string,body?:unknown){
  const dir=path.join(root,".drafts");
  await fs.mkdir(dir,{recursive:true});
  const read=async(file:string)=>JSON.parse(await fs.readFile(file,"utf8"));
  if(!id&&method==="GET"){
    const rows=[];
    for(const name of await fs.readdir(dir)){
      if(!/^[a-f0-9-]{36}\.json$/.test(name))continue;
      const d=await read(path.join(dir,name)).catch(()=>null);
      if(d)rows.push({id:d.id,hasMemory:!!d.fields?.["coach-memory"]?.trim?.(),format:d.format,title:typeof d.preview?.script?.title==="string"&&d.preview.script.title||d.topic||d.story.slice(0,40),updated:d.updated,count:d.preview?.script?.segments?.length||0});
    }
    return rows.sort((a,b)=>b.updated.localeCompare(a.updated));
  }
  if(!id||!z.string().uuid().safeParse(id).success)throw new AppError("草稿编号无效",{status:400});
  const file=path.join(dir,id+".json");
  if(locks.has(file))throw new AppError("草稿正在保存，请稍后重试",{status:409});
  locks.add(file);
  try{
    const old=await read(file).catch(e=>{if(e.code!=="ENOENT")throw e;return null});
    if(method==="GET"){
      if(!old)throw new AppError("草稿已不存在",{status:404});
      return old;
    }
    if(method!=="PUT")throw new AppError("不支持的草稿操作",{status:405});
    const input=draft.safeParse(body);
    if(!input.success||input.data.id!==id)throw new AppError("草稿内容无效",{status:400});
    if(input.data.revision!==(old?.revision??0))throw new AppError("其他页面已更新草稿，请另存为新草稿",{status:409});
    const row={...input.data,updated:new Date().toISOString(),revision:input.data.revision+1};
    const temp=file+"."+randomUUID();
    await fs.writeFile(temp,JSON.stringify(row),{mode:0o600});
    await fs.rename(temp,file);
    return {revision:row.revision,updated:row.updated};
  }finally{locks.delete(file)}
}
