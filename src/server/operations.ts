import fs from "node:fs";
import path from "node:path";
import {z} from "zod";
import {AppError} from "../errors.js";
import type {JobManager,JobRecord} from "./jobs.js";
import type {UserView} from "./users.js";
import type {ProjectQueue} from "./projects.js";

const change=z.object({userId:z.string().min(1),plan:z.string().trim().min(1).max(40),limit:z.number().int().min(-1).max(1000000),
  note:z.string().trim().min(1).max(160),amount:z.number().int().min(-100000000).max(100000000),ref:z.string().trim().min(1).max(80)});
type Entry=z.infer<typeof change>&{by:string;at:string};
export class Operations{
  private entries:Entry[]=[];
  constructor(private file:string){
    if(fs.existsSync(file))this.entries=JSON.parse(fs.readFileSync(file,"utf8"));
  }
  update(body:unknown,by:string,users:UserView[]){
    const parsed=change.safeParse(body);
    if(!parsed.success||!users.some(u=>u.id===parsed.data.userId))throw new AppError("请核对用户、套餐、额度及流水信息",{status:400});
    if(this.entries.some(e=>e.ref===parsed.data.ref))throw new AppError("流水号已登记，请勿重复入账",{status:409});
    const entries=[...this.entries,{...parsed.data,by,at:new Date().toISOString()}];
    fs.mkdirSync(path.dirname(this.file),{recursive:true});
    fs.writeFileSync(this.file+".tmp",JSON.stringify(entries),{mode:0o600,flush:true});
    fs.renameSync(this.file+".tmp",this.file);
    this.entries=entries;
  }
  private usage(id:string,jobs:JobRecord[]){
    const rule=this.entries.slice().reverse().find(e=>e.userId===id);
    const month=new Date().toISOString().slice(0,7);
    const used=jobs.filter(j=>j.createdAt.startsWith(month)&&j.state!=="failed").length;
    return {plan:rule?.plan??"默认",limit:rule?.limit??-1,used};
  }
  check(id:string,jobs:JobRecord[]){
    const {used,limit}=this.usage(id,jobs);
    if(limit>=0&&used>=limit)throw new AppError("本月制作额度已用完，请联系管理员",{status:429,code:"PLAN_LIMIT"});
  }
  report(users:UserView[],jobs:JobManager,projects:ProjectQueue){
    const rows=users.map(u=>{
      const list=jobs.list(u.id),plans=projects.list(u.id);
      return {id:u.id,name:u.displayName,username:u.username,disabled:u.disabled,...this.usage(u.id,list),
        done:list.filter(j=>j.state==="succeeded").length,failed:list.filter(j=>j.state==="failed").length,
        pending:list.filter(j=>j.state==="running"||j.state==="queued").length,projects:plans.length,
        reserved:plans.reduce((n,p)=>n+p.reserved,0)};
    });
    return {rows,entries:this.entries.slice(-100).reverse(),net:this.entries.reduce((n,e)=>n+e.amount,0)};
  }
}
