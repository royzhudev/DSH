/** 画面风格：写进 AI 画面提示词，决定真人/2D/3D/定格以及更细的题材质感。 */
export interface VideoStyleOption {
  id: string;
  group: "真人" | "2D" | "3D" | "定格";
  label: string;
  /** 追加到每个分镜提示词的风格描述。 */
  prompt: string;
}

/**
 * 创作页可选的画面风格。真人档覆盖常见短剧题材与电影色调，2D/3D 提供细分画风，
 * 定格档提供手办/粘土/积木/毛绒等逐帧质感；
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
    id: "live-action-urban-romance",
    group: "真人",
    label: "真人都市爱情",
    prompt: "都市爱情短剧，现代公寓与写字楼场景，柔光浅景深，时尚造型，自然肤色。",
  },
  {
    id: "live-action-costume-idol",
    group: "真人",
    label: "真人古装偶像",
    prompt: "古装偶像剧，精致妆发与飘逸服饰，柔光唯美，园林或宫殿场景。",
  },
  {
    id: "live-action-modern-city",
    group: "真人",
    label: "真人现代都市",
    prompt: "现代都市剧，玻璃幕墙与城市街景，冷灰蓝调，干净利落的通勤造型。",
  },
  {
    id: "live-action-sweet",
    group: "真人",
    label: "真人甜宠短剧",
    prompt: "甜宠短剧，暖色柔光，近景互动，明亮生活化场景，轻松浪漫氛围。",
  },
  {
    id: "live-action-revenge",
    group: "真人",
    label: "真人复仇爽剧",
    prompt: "复仇爽剧，高对比冷色，强戏剧光，压迫构图，凌厉剪辑感。",
  },
  {
    id: "live-action-rich-family",
    group: "真人",
    label: "真人豪门家族",
    prompt: "豪门家族剧，奢华内景，金黑低饱和配色，精致礼服，冷峻权力感。",
  },
  {
    id: "live-action-family",
    group: "真人",
    label: "真人萌宝亲情",
    prompt: "萌宝亲情短剧，自然暖光，生活化家庭场景，柔软色调，真实亲子互动。",
  },
  {
    id: "live-action-workplace",
    group: "真人",
    label: "真人职场逆袭",
    prompt: "职场逆袭短剧，现代写字楼，干净利落构图，冷静专业的光影。",
  },
  {
    id: "live-action-rural",
    group: "真人",
    label: "真人乡村现实",
    prompt: "乡村现实题材，自然光，土地与旧屋色调，生活化表演，朴素真实。",
  },
  {
    id: "live-action-period",
    group: "真人",
    label: "真人年代情感",
    prompt: "年代情感剧，旧街道与旧家具，暖黄胶片色调，年代服装与妆发。",
  },
  {
    id: "live-action-female-growth",
    group: "真人",
    label: "真人女性成长",
    prompt: "女性成长题材，自然肤质，柔和侧光，克制饱和度，细腻情绪近景。",
  },
  {
    id: "live-action-new-chinese",
    group: "真人",
    label: "真人新中式国潮",
    prompt: "新中式国潮，东方配色与现代剪裁，木质与留白，克制高级的电影光。",
  },
  {
    id: "live-action-hk-neon",
    group: "真人",
    label: "真人港风霓虹",
    prompt: "港风霓虹，雨夜街道，红蓝招牌反光，胶片颗粒，复古港片构图。",
  },
  {
    id: "live-action-korean",
    group: "真人",
    label: "真人韩系柔光",
    prompt: "韩系柔光，低饱和干净背景，柔和肤色，简约时尚造型。",
  },
  {
    id: "live-action-jp-fresh",
    group: "真人",
    label: "真人日系清新",
    prompt: "日系清新，自然光与空气感，低饱和，生活化街道与室内。",
  },
  {
    id: "live-action-cyberpunk",
    group: "真人",
    label: "真人赛博朋克",
    prompt: "赛博朋克，霓虹雨夜，青紫冷光与全息广告，未来都市，高反差。",
  },
  {
    id: "live-action-bw",
    group: "真人",
    label: "真人黑白胶片",
    prompt: "黑白胶片，高反差，粗颗粒，戏剧性侧光，经典电影构图。",
  },
  {
    id: "live-action-warm-orange",
    group: "真人",
    label: "真人美式暖橙",
    prompt: "美式暖橙色调，夕阳金橙光，复古镜头，温暖怀旧的电影质感。",
  },
  {
    id: "live-action-teal-orange",
    group: "真人",
    label: "真人蓝橙色调",
    prompt: "电影蓝橙色调，冷暗部与暖肤色对比，宽银幕构图，商业大片光。",
  },
  {
    id: "live-action-war-retro",
    group: "真人",
    label: "真人美式复古战争",
    prompt: "美式复古战争片，低饱和土色，胶片颗粒，烟尘与硬光，纪实战争氛围。",
  },
  {
    id: "live-action-vertical-pop",
    group: "真人",
    label: "真人竖屏高饱和",
    prompt: "竖屏短剧，高饱和色彩，强反差，近景强情绪，快节奏商业质感。",
  },
  {
    id: "live-action-handheld",
    group: "真人",
    label: "真人手持纪实",
    prompt: "手持跟拍纪实，自然光，轻微晃动，真实环境声氛围，新闻纪录片质感。",
  },
  {
    id: "live-action-commercial",
    group: "真人",
    label: "真人广告大片",
    prompt: "高端广告大片，精修光影，干净背景，高速摄影质感，时尚商业构图。",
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
    id: "2d-shonen",
    group: "2D",
    label: "2D 热血动画",
    prompt: "2D 热血动画，硬朗线稿，夸张动作与速度线，高对比赛璐璐上色。",
  },
  {
    id: "2d-supernatural-city",
    group: "2D",
    label: "2D 灵怪都市",
    prompt: "2D 灵怪都市动画，现代街景与妖怪元素，冷暖对比，神秘阴影。",
  },
  {
    id: "2d-ghibli",
    group: "2D",
    label: "2D 吉卜力动画",
    prompt: "手绘动画电影质感，柔和自然背景，细腻生活化场景，温暖治愈色调。",
  },
  {
    id: "2d-chibi",
    group: "2D",
    label: "2D Q版",
    prompt: "2D Q 版动画，圆润大头比例，简洁线条，明亮纯色，可爱表情。",
  },
  {
    id: "2d-dark-death",
    group: "2D",
    label: "2D 暗黑死神",
    prompt: "暗黑日式动画，冷峻高对比，哥特式阴影，紧张压迫的构图。",
  },
  {
    id: "2d-retro-animation",
    group: "2D",
    label: "2D 复古动画",
    prompt: "复古赛璐璐动画，轻微胶片噪点，经典手绘线稿，怀旧配色。",
  },
  {
    id: "2d-american-animation",
    group: "2D",
    label: "2D 美式动画",
    prompt: "美式电视动画，粗犷线条，夸张表情，明快平涂色彩。",
  },
  {
    id: "2d-retro-girl",
    group: "2D",
    label: "2D 复古少女",
    prompt: "复古少女漫画，柔和网点，纤细线条，梦幻渐变与装饰性背景。",
  },
  {
    id: "2d-toriyama",
    group: "2D",
    label: "2D 鸟山明",
    prompt: "热血少年漫画，硬朗线条，夸张动作，速度线与高对比上色。",
  },
  {
    id: "2d-doraemon",
    group: "2D",
    label: "2D 哆啦A梦",
    prompt: "圆润可爱的儿童动画，简洁线条，明亮纯色，日常生活场景。",
  },
  {
    id: "2d-jp-detective",
    group: "2D",
    label: "2D 日式侦探",
    prompt: "日式侦探动画，冷色调，强阴影，推理解谜氛围，城市夜景。",
  },
  {
    id: "2d-basketball",
    group: "2D",
    label: "2D 篮球高手",
    prompt: "热血运动动画，速度线，动感构图，球场灯光，汗水与冲刺感。",
  },
  {
    id: "2d-tezuka",
    group: "2D",
    label: "2D 手冢治虫",
    prompt: "经典日式手绘动画，大眼睛角色，简洁线稿，复古赛璐璐上色。",
  },
  {
    id: "2d-thick-line",
    group: "2D",
    label: "2D 粗线条",
    prompt: "2D 粗线条漫画，醒目轮廓，平涂色块，强烈黑白对比。",
  },
  {
    id: "2d-pixel",
    group: "2D",
    label: "2D 像素",
    prompt: "像素艺术动画，有限色板，清晰像素边缘，复古游戏画面感。",
  },
  {
    id: "2d-gongbi",
    group: "2D",
    label: "2D 工笔风",
    prompt: "中国工笔重彩，细腻线描，宣纸与矿物色，典雅东方构图。",
  },
  {
    id: "2d-stick",
    group: "2D",
    label: "2D 简笔画",
    prompt: "极简简笔画，单色线条，留白背景，轻松幽默的表达。",
  },
  {
    id: "2d-watercolor",
    group: "2D",
    label: "2D 水彩",
    prompt: "水彩动画，透明晕染，柔和边缘，清新淡雅配色。",
  },
  {
    id: "2d-american-comic",
    group: "2D",
    label: "2D 美式漫画",
    prompt: "美式漫画，粗黑轮廓，网点阴影，强对比，英雄分镜构图。",
  },
  {
    id: "2d-shoujo",
    group: "2D",
    label: "2D 少女漫画",
    prompt: "少女漫画，纤细线条，闪亮眼神，花卉装饰，柔和粉色氛围。",
  },
  {
    id: "2d-horror",
    group: "2D",
    label: "2D 恐怖惊悚",
    prompt: "日式恐怖动画，低饱和，扭曲阴影，不安构图，诡异静谧。",
  },
  {
    id: "2d-picture-book",
    group: "2D",
    label: "2D 绘本",
    prompt: "儿童绘本插画，柔和粉彩，手绘纸纹，温暖童话场景。",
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
  {
    id: "3d-xuanhuan",
    group: "3D",
    label: "3D 玄幻",
    prompt: "3D 玄幻 CG，东方奇幻场景，法术光效，宏大建筑，史诗构图。",
  },
  {
    id: "3d-chibi",
    group: "3D",
    label: "3D Q版",
    prompt: "3D Q 版角色，圆润造型，明亮材质，可爱表情，卡通渲染。",
  },
  {
    id: "3d-american",
    group: "3D",
    label: "3D 美式",
    prompt: "3D 美式动画电影，夸张角色比例，细腻材质，明亮商业布光。",
  },
  {
    id: "3d-faceted",
    group: "3D",
    label: "3D 块面",
    prompt: "3D 低多边形块面风格，几何切面，硬朗光影，设计感构图。",
  },
  {
    id: "3d-voxel",
    group: "3D",
    label: "3D 方块世界",
    prompt: "3D 体素方块世界，等距视角，明快色彩，积木式场景。",
  },
  {
    id: "3d-mobile-game",
    group: "3D",
    label: "3D 手游",
    prompt: "3D 手游 CG，精致角色，华丽技能光效，明亮饱和，宣传片构图。",
  },
  {
    id: "stop-motion",
    group: "定格",
    label: "定格动画",
    prompt: "定格动画，逐帧拍摄质感，真实材质，轻微手作痕迹，柔和棚拍光。",
  },
  {
    id: "stop-motion-figure",
    group: "定格",
    label: "手办定格动画",
    prompt: "手办定格动画，可动人偶与微缩场景，塑料与涂装质感，逐帧运动。",
  },
  {
    id: "stop-motion-clay",
    group: "定格",
    label: "粘土定格动画",
    prompt: "粘土定格动画，柔软粘土材质，手捏纹理，温暖棚拍光，逐帧动画。",
  },
  {
    id: "stop-motion-brick",
    group: "定格",
    label: "积木定格动画",
    prompt: "积木定格动画，拼插积木角色与场景，清晰塑料质感，逐帧运动。",
  },
  {
    id: "stop-motion-plush",
    group: "定格",
    label: "毛绒定格动画",
    prompt: "毛绒定格动画，毛绒玩偶角色，柔软织物纹理，温暖灯光，逐帧拍摄。",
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
