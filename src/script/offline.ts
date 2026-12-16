import type { Script, ScriptProvider, ScriptRequest } from "../types.js";
import { truncate } from "../util/text.js";

const FALLBACK_TAGS = ["生活", "城市", "光影", "细节", "故事"];

/**
 * 离线脚本模板：没有配置大模型密钥时也能跑通完整链路。
 * 关键词优先使用素材库标签，提高素材命中率。
 */
export class OfflineScriptProvider implements ScriptProvider {
  readonly name = "offline";

  async generate(request: ScriptRequest): Promise<Script> {
    const topic = request.topic.trim();
    const tags = request.availableTags.length > 0 ? request.availableTags : FALLBACK_TAGS;
    const keywordsAt = (index: number): string[] => {
      const first = tags[index % tags.length]!;
      const second = tags[(index + 1) % tags.length]!;
      return first === second ? [first] : [first, second];
    };

    const narration = [
      `你有没有想过，${topic}到底藏着怎样的故事？`,
      `先从一个最普通的场景说起：${topic}，其实每天都在我们身边发生。`,
      `真正打动人的，往往是那些容易被忽略的细节。`,
      `想看懂${topic}，不妨从光线、声音和人的表情开始观察。`,
      `关于${topic}，你最先想到的是什么？评论区聊聊。`,
      `如果把镜头拉远一点，${topic}里的故事会呈现出另一种节奏。`,
      `每一个看似普通的瞬间，都藏着值得被记录的细节。`,
      `当音乐响起，画面里的人和物开始有了自己的呼吸。`,
      `我们总在寻找答案，但真正动人的往往是过程本身。`,
      `故事讲到这里，${topic}留给你的，又是什么？`,
    ];

    // 创作页支持 1–10 个分镜；离线模板至少能完整覆盖到 10 段。
    const maxSegments = Math.max(1, Math.min(10, request.maxSegments));
    // 自动模式没有固定镜头数：离线兜底按主题和剧本长度粗略决定，避免总生成同一数量。
    const count = request.segmentsAuto
      ? Math.max(
          1,
          Math.min(
            maxSegments,
            2 +
              Math.ceil(topic.length / 80) +
              Math.ceil((request.story?.trim().length ?? 0) / 160) +
              (request.dialogue ? 1 : 0),
          ),
        )
      : maxSegments;
    const cast = request.cast ?? [];
    const dialogue = request.dialogue === true;
    const speakers = cast.filter((item) => item.kind === "character").map((item) => item.name);
    const speakerPair = speakers.length >= 2 ? [speakers[0]!, speakers[1]!] : ["我", "你"];
    const dialogueLines = [
      [`你听说了吗？关于${topic}的那件事。`, "当然，我就在现场。"],
      ["当时到底发生了什么？", "比你想象的复杂。"],
      ["那你为什么不解释？", "解释有用吗？"],
      ["所以真相到底是什么？", "等你想明白，就懂了。"],
      ["这事还没完吧？", "这才刚开始。"],
    ];
    const castAt = (index: number): string[] => {
      if (cast.length === 0) return [];
      if (cast.length === 1) return [cast[0]!.name];
      // 轮转出场，让同一人物/道具在多个镜头里重复出现，方便检查一致性。
      return [cast[index % cast.length]!.name, cast[(index + 1) % cast.length]!.name].filter(
        (name, position, list) => list.indexOf(name) === position,
      );
    };
    const segments = narration.slice(0, count).map((text, index) => {
      const names = castAt(index);
      const base = {
        id: index + 1,
        keywords: keywordsAt(index),
        durationHintSec: 6,
        scene: `${topic} · 场景 ${Math.floor(index / 2) + 1}`,
        shot: names.length
          ? `中景，${names.join("与")}自然互动，镜头稳定，画面延续上一镜`
          : `中景，${topic}，镜头稳定`,
        ...(names.length > 0 ? { cast: names } : {}),
      };
      if (!dialogue) return { ...base, narration: text };
      const template = dialogueLines[index % dialogueLines.length]!;
      const lines = template.map((line, position) => ({
        speaker: speakerPair[position % speakerPair.length]!,
        text: line,
      }));
      return {
        ...base,
        narration: lines.map((line) => `${line.speaker}：${line.text}`).join(" "),
        lines,
        cast: [...new Set([...(base.cast ?? []), ...speakerPair])],
      };
    });

    return {
      title: truncate(
        dialogue
          ? `${topic}｜人物对话版`
          : `${topic}｜${request.durationAuto ? "自然时长" : `${request.targetDurationSec} 秒看懂`}`,
        60,
      ),
      summary: `围绕「${topic}」的 ${count} 段式${dialogue ? "人物对话" : "短视频"}脚本（离线模板生成）。`,
      segments,
      provider: this.name,
      ...(dialogue ? { mode: "dialogue" as const } : {}),
    };
  }
}