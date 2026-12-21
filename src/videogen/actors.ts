import fs from "node:fs/promises";
import path from "node:path";
import { supportsLocalBoard, videoGenChannelOption } from "../config.js";
import { runFfmpeg } from "../media/ffmpeg.js";
import type { AppConfig, VideoGenReferenceImage, VideoGenRequest } from "../types.js";

export async function actorInput(v: AppConfig["videoGen"], refs: VideoGenReferenceImage[], dir: string) {
  const input: Pick<VideoGenRequest,"references"|"image"> = {};
  const actors = refs.filter(r=>r.role==="character");
  if (!actors.length) return {input, instruction:""};
  const one = v.channel==="airongce-seedance";
  const limit = one ? (/h3/i.test(v.model) ? 9 : 4) : Infinity;
  if (actors.length > limit) throw new Error("出场角色超过模型参考图上限，请拆分镜头或更换模型");
  for (const r of actors) {
    if (!r.file || !(await fs.stat(r.file).catch(()=>null))?.size)
      throw new Error(r.name+" 缺少角色图，请补回原定妆图再生成");
  }
  const needsUrl = videoGenChannelOption(v.channel)?.referenceImagesSupported===false;
  const usable = (r:VideoGenReferenceImage)=>!needsUrl || /^https:\/\//i.test(r.url??"");
  let order = "按参考图顺序";
  if (actors.every(usable)) {
    input.references = [...actors,...refs.filter(r=>r.role!=="character" && usable(r))].slice(0,limit);
  } else {
    if (!supportsLocalBoard(v)) throw new Error("角色参考图需要公网 HTTPS 素材地址，请配置后重试或使用 ONE Mini");
    if (actors.length===1) input.image=actors[0]!.file;
    else {
      await fs.mkdir(dir,{recursive:true});
      input.image=path.join(dir,"actors.jpg");
      const tiles=actors.map((_,i)=>`[${i}:v]scale=384:512:force_original_aspect_ratio=decrease,pad=384:512:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuvj420p[t${i}]`);
      const layout=actors.length===4?"0_0|384_0|0_512|384_512":"0_0|384_0|768_0";
      tiles.push(actors.map((_,i)=>`[t${i}]`).join("")+`xstack=inputs=${actors.length}:layout=${layout.split("|").slice(0,actors.length).join("|")}[out]`);
      await runFfmpeg(["-loglevel","error",...actors.flatMap(r=>["-i",r.file]),"-filter_complex",tiles.join(";"),"-map","[out]","-frames:v","1","-q:v","2","-y",input.image]);
      order="定妆图从左到右、从上到下，仅参考人物外观，画面不要拼贴或分屏";
    }
  }
  const names=actors.map((r,i)=>`${i+1}号为${r.name}`).join("，");
  return {input,instruction:`${order}，${names}。保持各自五官与脸型，妆发服饰遵循本场剧本并保持连贯，参考图排序不代表人物站位，禁止换人或互换身份，只展示本镜出场人物。`};
}
