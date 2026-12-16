/** 画面风格：写进 AI 画面提示词，决定真人/2D/3D 以及更细的题材质感。 */
export interface VideoStyleOption {
  id: string;
  group: "真人" | "2D" | "3D";
  label: string;
  /** 追加到每个分镜提示词的风格描述。 */
  prompt: string;
}

/**
 * 创作页可选的画面风格。真人档提供常见短剧题材，2D/3D 各提供基础画风；
 * 只影响画面提示词，不改变模型、时长或分辨率参数。
 */
export const VIDEO_STYLE_OPTIONS: readonly VideoStyleOption[] = [
  {
    id: "live-action",
    group: "真人",
    label: "真人写实",
    prompt: "真人实拍，写实电影质感，自然肤质与光影，真实服装和场景。",
  },
  {
    id: "live-action-ancient",
    group: "真人",
    label: "真人古装",
    prompt: "真人古装剧质感，古代服饰与妆发，实景布光，电影级画面。",
  },
  {
    id: "live-action-palace",
    group: "真人",
    label: "真人古装宫斗",
    prompt: "真人古装宫斗剧，精致宫装与发饰，宫殿场景，庄重而紧张的光影。",
  },
  {
    id: "live-action-wuxia",
    group: "真人",
    label: "真人港式武侠",
    prompt: "港式武侠电影，实拍动作场面，江湖场景，冷峻高对比光影。",
  },
  {
    id: "live-action-hollywood",
    group: "真人",
    label: "真人好莱坞大片",
    prompt: "好莱坞商业大片，实拍电影感，宽银幕构图，戏剧性光影与高制作质感。",
  },
  {
    id: "live-action-american-retro",
    group: "真人",
    label: "真人美式复古",
    prompt: "美式复古电影，胶片颗粒，暖色调，复古服装与美式场景。",
  },
  {
    id: "live-action-90s-hk",
    group: "真人",
    label: "真人90年代港片",
    prompt: "90 年代港片，胶片质感，霓虹街景，港风妆发与色调。",
  },
  {
    id: "live-action-90s-tv",
    group: "真人",
    label: "真人90年代剧",
    prompt: "90 年代电视剧，年代感场景与服装，柔和胶片色调。",
  },
  {
    id: "live-action-republic",
    group: "真人",
    label: "真人民国怀旧",
    prompt: "民国怀旧，旗袍或长衫，老建筑与旧街景，暖黄怀旧色调，胶片质感。",
  },
  {
    id: "live-action-suspense",
    group: "真人",
    label: "真人国产悬疑",
    prompt: "国产悬疑剧，冷色调，低照度，紧张压迫的构图与光影。",
  },
  {
    id: "live-action-jp-film",
    group: "真人",
    label: "真人日式青春胶片",
    prompt: "日式青春胶片，自然光，低饱和清新色调，生活化场景。",
  },
  {
    id: "live-action-xianxia",
    group: "真人",
    label: "真人仙侠玄幻",
    prompt: "真人仙侠玄幻，东方奇幻场景，飘逸服饰，仙气光效与云雾。",
  },
  {
    id: "2d-anime",
    group: "2D",
    label: "2D 动漫",
    prompt: "2D 动漫风格，清晰线稿与赛璐璐上色，动画电影构图。",
  },
  {
    id: "2d-guofeng",
    group: "2D",
    label: "2D 国风水墨",
    prompt: "2D 国风水墨或工笔风格，宣纸质感，东方配色。",
  },
  {
    id: "2d-jp",
    group: "2D",
    label: "2D 日漫",
    prompt: "2D 日式漫画或动画风格，细腻线稿，鲜明角色表情。",
  },
  {
    id: "2d-american",
    group: "2D",
    label: "2D 美漫",
    prompt: "2D 美式漫画风格，粗线条，强对比，分镜感构图。",
  },
  {
    id: "3d-cartoon",
    group: "3D",
    label: "3D 卡通",
    prompt: "3D 卡通渲染，圆润造型，明亮色彩，动画电影质感。",
  },
  {
    id: "3d-realistic",
    group: "3D",
    label: "3D 写实",
    prompt: "3D 写实渲染，真实材质与全局光照，电影级 CG。",
  },
  {
    id: "3d-guofeng",
    group: "3D",
    label: "3D 国风",
    prompt: "3D 国风 CG，东方建筑与服饰，写实材质与国风配色。",
  },
];

export const DEFAULT_VIDEO_STYLE = "live-action";

export function isVideoStyleId(value: unknown): boolean {
  return typeof value === "string" && VIDEO_STYLE_OPTIONS.some((option) => option.id === value);
}

/** 分镜提示词末尾的固定画风后缀；同时保证画面比例与成片画幅一致。 */
export function videoStyleSuffix(styleId: string | undefined, aspectRatio: string | undefined): string {
  const style =
    VIDEO_STYLE_OPTIONS.find((option) => option.id === styleId) ??
    VIDEO_STYLE_OPTIONS.find((option) => option.id === DEFAULT_VIDEO_STYLE)!;
  const orientation = aspectRatio === "16:9" ? "横屏 16:9" : "竖屏 9:16";
  return `${orientation}，${style.prompt}电影感构图，光线自然，镜头稳定，无文字水印。`;
}
