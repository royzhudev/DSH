import { AIRONGCE_SCRIPT_BASE_URL, AIRONGCE_SCRIPT_DEFAULT_MODEL } from "../config.js";
import { AppError } from "../errors.js";
import { DEFAULT_AIRONGCE_IMAGE_MODEL } from "../imagegen/models.js";
import { DEFAULT_AIRONGCE_TTS_MODEL } from "../tts/airongce.js";

export async function readModels(value:unknown, send=fetch) {
  const apiKey=typeof value==="string"?value.trim():"";
  if(!apiKey||apiKey.length>512||/\s/.test(apiKey))
    throw new AppError("请填写完整的个人 ONE 密钥",{status:400});
  let catalog:unknown;
  try {
    const res=await send(AIRONGCE_SCRIPT_BASE_URL+"/models",{
      headers:{authorization:"Bearer "+apiKey},redirect:"error",signal:AbortSignal.timeout(20000)
    });
    if(!res.ok)throw new AppError(res.status===401||res.status===403?"密钥无效或没有模型权限":"ONE 模型列表暂时不可用，请稍后重试",{status:400});
    catalog=await res.json();
  } catch (e) {
    if(e instanceof AppError)throw e;
    throw new AppError("未能读取 ONE 模型列表，原设置未变，请重试",{status:502});
  }
  const rows=(catalog as {data?:unknown})?.data;
  const ids=new Set<string>(Array.isArray(rows)?rows.map(row=>row?.id).filter(id=>typeof id==="string"):[]);
  return {ids,apiKey};
}

export async function connectOne(value:unknown, send=fetch) {
  const {ids,apiKey}=await readModels(value,send);
  const video="seedance2.0-mini",vision="qwen3-vl-plus";
  if(!ids.has(video))throw new AppError("此密钥未开通 seedance2.0-mini，无法直接使用本地角色图。请调整 ONE 模型权限或在设置中手动选用其他模型。",{status:400});
  const script=[AIRONGCE_SCRIPT_DEFAULT_MODEL,vision,"qwen3.5-flash","deepseek-v4-pro"].find(id=>ids.has(id));
  if(!script)throw new AppError("未找到支持的脚本模型，请在设置中手动配置",{status:400});
  return {
    missing:[vision,DEFAULT_AIRONGCE_IMAGE_MODEL,DEFAULT_AIRONGCE_TTS_MODEL].filter(id=>!ids.has(id)),
    patch:{
      script:{provider:"auto",model:script,apiKey},
      videoGen:{provider:"http",channel:"airongce-seedance",model:video,apiKey,fallbackToMaterials:false},
      imageGen:{provider:"airongce",model:DEFAULT_AIRONGCE_IMAGE_MODEL,apiKey},
      tts:{provider:"airongce",model:DEFAULT_AIRONGCE_TTS_MODEL,apiKey,enabled:false}
    }
  };
}
