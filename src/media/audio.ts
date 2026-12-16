import type { Logger } from "../logger.js";
import { probeMedia, runFfmpeg } from "./ffmpeg.js";

export interface BackgroundMusicMixOptions {
  videoFile: string;
  bgmFile: string;
  outputFile: string;
  /** 背景音乐相对于人声的音量，0–1；建议 0.15–0.3。 */
  volume: number;
  logger?: Logger;
}

/**
 * 把背景音乐循环/裁剪到成片时长，再与原有音轨混合。视频流直接复制，不重新编码；
 * 原成片没有人声轨时只输出背景音乐，避免 amix 因缺少输入失败。
 */
export async function mixBackgroundMusic(options: BackgroundMusicMixOptions): Promise<void> {
  const volume = Math.max(0, Math.min(1, options.volume));
  const probe = await probeMedia(options.videoFile);
  const duration = probe.durationSec ?? 0;
  const fade = duration > 2.5
    ? `,afade=t=in:st=0:d=0.6,afade=t=out:st=${Math.max(0, duration - 1).toFixed(3)}:d=1`
    : "";
  const music = `[1:a]volume=${volume.toFixed(3)},aformat=channel_layouts=stereo${fade}[music]`;
  const filter = probe.hasAudio
    ? `${music};[0:a]aformat=channel_layouts=stereo[voice];[voice][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`
    : `${music.replace("[music]", "[a]")}`;

  const args = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    options.videoFile,
    "-stream_loop",
    "-1",
    "-i",
    options.bgmFile,
    "-filter_complex",
    filter,
    "-map",
    "0:v:0",
    "-map",
    "[a]",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "44100",
    "-ac",
    "2",
    "-shortest",
    "-movflags",
    "+faststart",
    options.outputFile,
  ];
  options.logger?.info(
    `混入背景音乐（音量 ${Math.round(volume * 100)}%，成片 ${duration.toFixed(1)}s）→ ${options.outputFile}`,
  );
  await runFfmpeg(args, { timeoutMs: 15 * 60 * 1000 });
}
