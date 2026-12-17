import fs from "node:fs";
import path from "node:path";
import {randomUUID,createHash} from "node:crypto";
import {z} from "zod";
import {AppError,toErrorMessage} from "../errors.js";
import type {AppConfig,JobOptions,Script} from "../types.js";
import {isAiVideoEnabled,AIRONGCE_SCRIPT_BASE_URL,AIRONGCE_VIDEO_BASE_URL} from "../config.js";
import {analyze,assetPath,frozen,sample} from "../continuity.js";
import {episodes} from "./studio.js";
import {isPublicHost} from "./publicMedia.js";
import {jobFingerprint,buildJobConfig,validateOptions,type JobManager} from "./jobs.js";
import type {Logger} from "../logger.js";

const money=z.number().int().positive().max(100000000);
const input=z.object({
  requestId:z.string().uuid(),series:z.string().trim().min(1).max(100),
  first:z.number().int().min(1).max(9999),items:z.array(z.string().trim().min(1).max(800)).min(1).max(30),
  notes:z.string().max(4000).default(""),context:z.string().max(1500).default(""),
  lookId:z.string().uuid().optional(),previous:z.string().max(100).default(""),
  join:z.boolean().default(false),vision:z.boolean().default(false),model:z.string().max(160).default(""),
  budget:money,reserve:money
});
type Project=z.infer<typeof input>&{
  fingerprint:string;id:string;owner:string;created:string;state:"active"|"paused"|"failed"|"done"|"cancelled";
  options:JobOptions;base?:string;route:string;plan:string;jobIds:string[];completed:number;
  error?:string;analyzing?:boolean;archived:number;
};
function reject(message:string,status=400):never{throw new AppError(message,{status,code:"PROJECT"})}
function routing(config:AppConfig,options:JobOptions){
  const c=buildJobConfig(config,options);
  if(!c.script.apiKey||c.script.provider==="offline"||c.script.baseUrl!==AIRONGCE_SCRIPT_BASE_URL)
    reject("请先配置 ONE 在线脚本模型");
  if(options.videoGenEnabled && (!isAiVideoEnabled(c.videoGen)||c.videoGen.channel!=="airongce-seedance"||c.videoGen.baseUrl.replace(/\/$/,"")!==AIRONGCE_VIDEO_BASE_URL))
    reject("请配置 ONE 视频渠道与密钥");
  return [c.script.model,options.videoGenEnabled?c.videoGen.model:"素材",c.tts.enabled?c.tts.provider:"原声"].join(" / ");
}
export class ProjectQueue{
  private rows=new Map<string,Project>();
  private busy=new Set<string>();
  private timer?:NodeJS.Timeout;
  private closed=false;
  constructor(private dir:string,private jobs:JobManager,private resolve:(id:string)=>Promise<AppConfig>,
    private logger:Logger,private env:NodeJS.ProcessEnv){}
  start(){
    if(this.closed)return;
    fs.mkdirSync(this.dir,{recursive:true});
    for(const name of fs.readdirSync(this.dir)){
      if(!name.endsWith(".json"))continue;
      try{
        const row:Project=JSON.parse(fs.readFileSync(path.join(this.dir,name),"utf8"));
        if(row.id+".json"!==name)continue;
        if(row.analyzing){row.state="failed";row.error="上次视觉分析结果未知，请核对后再继续";}
        this.rows.set(row.id,row);
      }catch{this.logger.warn("项目文件读取失败："+name)}
    }
    this.timer=setInterval(()=>this.tick(),1200);
    this.timer.unref();
    this.tick();
  }
  close(){this.closed=true;clearInterval(this.timer)}
  private save(row:Project){
    const file=path.join(this.dir,row.id+".json");
    fs.writeFileSync(file+".tmp",JSON.stringify(row),{mode:0o600,flush:true});
    fs.renameSync(file+".tmp",file);
    this.rows.set(row.id,row);
  }
  private view(p:Project){
    const {owner,base,plan,options,fingerprint,...data}=p;
    const jobs=p.jobIds.map(id=>this.jobs.get(id)).map(j=>j&&{id:j.id,state:j.state,progress:j.progress});
    return {...data,assets:{castIds:options.castIds,materialIds:options.materialIds},jobs,reserved:p.jobIds.length*p.reserve,total:p.items.length*p.reserve};
  }
  list(owner:string){
    return [...this.rows.values()].filter(p=>p.owner===owner).reverse().map(p=>this.view(p));
  }
  create(owner:string,config:AppConfig,body:unknown,options:JobOptions,base?:string){
    const result=input.safeParse(body);
    if(!result.success)reject("请核对剧名、分集、每集预留金额和总预算");
    const data=result.data;
    if(!data.join&&!data.lookId&&!options.videoGenEnabled)base=undefined;
    if(data.first+data.items.length>10000)reject("集数超出范围");
    delete options.script;delete options.story;
    options.videoGenEnabled=options.videoGenEnabled===true;
    validateOptions(options,config);
    const plan=createHash("sha256").update(JSON.stringify([data,options])).digest("hex");
    const prior=[...this.rows.values()].find(p=>p.owner===owner&&p.requestId===data.requestId);
    if(prior){
      if(prior.plan!==plan)reject("提交编号已被其他计划使用",409);
      return this.view(prior);
    }
    const route=routing(config,options);
    const perShot=Number(this.env.DSH_PER_SHOT_CENTS||0);
    if(!Number.isSafeInteger(perShot)||perShot<0)reject("平台镜头预留配置无效");
    const shots=buildJobConfig(config,options).script.maxSegments;
    const min=Number(this.env.DSH_MIN_EPISODE_CENTS||1)+(options.videoGenEnabled?Math.ceil(shots)*perShot:0);
    if(!Number.isSafeInteger(min)||min<1||data.reserve<min)reject("每集预留低于平台配置下限（分）："+min);
    if(data.reserve*data.items.length>data.budget)reject("整批预留超过项目预算，未提交");
    if(data.join||data.lookId){
      base=config.videoGen.publicBaseUrl?.trim()||base;
      if(!options.videoGenEnabled||!base?.startsWith("https://")||!isPublicHost(new URL(base).host))reject("接续和锁定需要 ONE 视频及公网 HTTPS 素材地址");
    }
    if(data.join&&data.first>1&&!data.previous)reject("请指定上一集");
    if(data.previous){
      const prev=this.jobs.get(data.previous);
      if(!prev||prev.userId!==owner||prev.state!=="succeeded")reject("上一集不可用");
    }
    if([...this.rows.values()].some(p=>p.owner===owner&&p.series===data.series&&p.state==="active"))reject("该剧已有活动计划，请到项目中心查看",409);
    const p:Project={...data,owner,options,route,fingerprint:jobFingerprint(buildJobConfig(config,options)),base,plan,id:randomUUID(),state:"active",created:new Date().toISOString(),jobIds:[],completed:0,archived:0};
    this.save(p);
    return this.view(p);
  }
  assets(owner:string,id:string,castIds:string[],materialIds:string[]){
    const p=this.rows.get(id);
    if(!p||p.owner!==owner)reject("项目不存在",404);
    if(p.state==="active")reject("请先暂停项目再修改资产",409);
    if(p.lookId&&JSON.stringify(p.options.castIds??[])!==JSON.stringify(castIds))reject("定妆锁定的项目不能替换角色",409);
    p.options={...p.options,castIds,materialIds};
    this.save(p);return this.view(p);
  }
  control(owner:string,id:string,action:unknown){
    const p=this.rows.get(id);
    if(!p||p.owner!==owner)reject("项目不存在",404);
    if(p.state==="done"||p.state==="cancelled")reject("项目已结束",409);
    if(action==="pause")p.state="paused";
    else if(action==="cancel")p.state="cancelled";
    else if(action==="resume"){
      if(p.state==="active"||this.busy.has(p.owner)||[...this.rows.values()].some(other=>other.owner===owner&&other.series===p.series&&other.state==="active"))reject("正在处理，请稍后再试",409);
      const current=p.jobIds[p.completed];
      if(current&&this.jobs.get(current)?.state==="failed")reject("请在任务详情核对失败分镜并续作后再继续",409);
      p.state="active";delete p.error;delete p.analyzing;
    }else reject("无效操作");
    this.save(p);return this.view(p);
  }
  private tick(){
    if(this.closed)return;
    for(const p of this.rows.values()){
      if(p.state!=="active"||this.busy.has(p.owner))continue;
      this.busy.add(p.owner);
      void this.step(p).catch(err=>{
        if(p.state==="active"){p.state="failed";p.error=toErrorMessage(err).slice(0,400)}
        try{this.save(p)}catch{this.logger.error("项目状态保存失败",err)}
      }).finally(()=>this.busy.delete(p.owner));
    }
  }
  private async step(p:Project){
    const i=p.completed,episode=p.first+i;
    if(i>=p.items.length){p.state="done";this.save(p);return}
    const jobId=p.jobIds[i];
    const job=jobId?this.jobs.get(jobId):this.jobs.list(p.owner).find(j=>j.options.projectId===p.id&&j.options.episode===episode);
    if(jobId&&!job)reject("任务记录丢失，已停止自动提交");
    if(job){
      if(job.userId!==p.owner)reject("任务归属不符");
      if(!jobId){p.jobIds.push(job.id);this.save(p)}
      if(job.state==="failed")reject(job.error||"制作中断，请检查任务记录");
      if(job.state!=="succeeded"||!job.result)return;
      const config=await this.resolve(p.owner);
      const script:Script=JSON.parse(await fs.promises.readFile(job.result.scriptPath,"utf8"));
      const last=script.segments.at(-1)!;
      let ending=[p.items[i],last.scene,last.narration,...(last.lines||[]).map(l=>l.text)].filter(Boolean).join(" ").slice(-1000);
      const root=this.env.DSH_ARCHIVE_DIR;
      if(root&&p.archived<=i){
        if(!path.isAbsolute(root)||!fs.statSync(root).isDirectory())reject("归档挂载目录不可用");
        const dst=path.join(root,p.owner,p.id);
        await fs.promises.mkdir(dst,{recursive:true});
        const dest=path.join(dst,episode+".mp4");
        await fs.promises.copyFile(job.result.videoPath,dest+".tmp");
        await fs.promises.rename(dest+".tmp",dest);
        p.archived=i+1;this.save(p);
      }
      if(this.closed||p.state!=="active")return;
      if(p.vision&&i+1<p.items.length){
        if(jobFingerprint(buildJobConfig(config,p.options))!==p.fingerprint)reject("前情分析前发现模型或密钥变化，已暂停");
        p.analyzing=true;this.save(p);
        ending=await analyze(config,job.result.videoPath,p.model);
        delete p.analyzing;
      }
      await episodes(config.outputDir,{series:p.series,episode,script,ending,bible:p.notes,story:job.options.story,topic:job.topic,
        visualStyle:p.options.visualStyle||"live-action",dialogue:!!p.options.dialogue,castIds:p.options.castIds,lookId:p.lookId});
      p.context=ending;p.previous=job.id;p.completed++;
      if(p.completed===p.items.length&&p.state==="active")p.state="done";
      this.save(p);return;
    }
    if(this.jobs.list(p.owner).some(j=>j.state==="queued"||j.state==="running"))return;
    const config=await this.resolve(p.owner);
    if(routing(config,p.options)!==p.route||jobFingerprint(buildJobConfig(config,p.options))!==p.fingerprint)reject("模型配置已变化，请恢复项目原配置");
    if((i+1)*p.reserve>p.budget)reject("下一集超过项目预算");
    const options:JobOptions={...p.options,projectId:p.id,episode,lookId:p.lookId,
      story:["固定设定："+p.notes,"前情："+p.context.slice(-1000),"本集剧情："+p.items[i]].join("\n")};
    if(p.lookId)await frozen(config.castDir,p.lookId);
    if(p.join&&p.previous){
      const source=this.jobs.get(p.previous);
      if(source?.userId!==p.owner||!source.result)reject("上集成片缺失");
      options.tailId=randomUUID();
      await sample(source.result.videoPath,assetPath(config.castDir,options.tailId,"tail.jpg"),null);
    }
    if(this.closed||p.state!=="active")return;
    const next=this.jobs.create(p.owner,config,p.series+" · 第"+episode+"集",options,p.base);
    p.jobIds.push(next.id);this.save(p);
  }
}
