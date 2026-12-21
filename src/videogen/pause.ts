import path from "node:path";
import type {Script} from "../types.js";

export interface ProductionControl {
  requested?:boolean;
  step?:boolean;
  closed?:boolean;
  revision:number;
  ready:number[];
  changes:Record<number,{note:string;version:number}>;
}
export class ProductionPaused extends Error {
  constructor(readonly script:Script){super("已暂停，等待确认分镜")}
}
export function checkpointDir(dir:string,control:ProductionControl|undefined,index:number){
  const version=control?.changes[index]?.version;
  return version?path.join(dir,"revision-"+version):dir;
}
