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

/** 只返回账单展示所需字段，不透传密钥、上游原始响应或提示词。 */
export async function lookupOneCharge(key:string,id:unknown,send=fetch){
  if(typeof id!=="string"||!/^[A-Za-z0-9_.:-]{1,160}$/.test(id))
    throw new AppError("请填写有效的 ONE 请求编号",{status:400});
  const response=await send(AIRONGCE_SCRIPT_BASE_URL+"/generation?id="+encodeURIComponent(id),{
    headers:{authorization:"Bearer "+key},redirect:"error",signal:AbortSignal.timeout(20000)
  });
  if(!response.ok)throw new AppError("账单暂不可用，请检查编号、密钥与结算状态",{status:response.status===404?404:502});
  const payload=await response.json() as Record<string,unknown>;
  const row=(payload?.data??payload) as Record<string,unknown>;
  const fields=["id","request_id","model","created_at","total_cost","cost","usage","currency","status","tokens_prompt","tokens_completion"];
  const values=Object.fromEntries(fields.flatMap(k=>{
    const v=row?.[k];
    return typeof v==="number"||typeof v==="string"&&v.length<=180?[[k,v]]:[];
  }));
  if(!Object.keys(values).length)throw new AppError("尚未取得可显示的账单，请稍后重试",{status:502});
  return values;
}
