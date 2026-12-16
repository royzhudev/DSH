import path from "node:path";
import fsp from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { ensureDir } from "./util/fs.js";

/** 背景音乐支持的音频扩展名；上传后仍交给 ffmpeg 解码，浏览器只用于试听。 */
export const BGM_EXTENSIONS = [".mp3", ".wav", ".m4a", ".aac", ".ogg"] as const;

const BGM_CONTENT_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
};

export interface SavedBgm {
  id: string;
  name: string;
  file: string;
}

export function bgmDir(libraryDir: string): string {
  return path.join(libraryDir, "bgm");
}

export function bgmExtension(filename: string): string | undefined {
  const ext = path.extname(filename).toLowerCase();
  return (BGM_EXTENSIONS as readonly string[]).includes(ext) ? ext : undefined;
}

export function isBgmId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp3|wav|m4a|aac|ogg)$/i.test(value)
  );
}

export function bgmFilePath(libraryDir: string, id: string): string {
  if (!isBgmId(id)) throw new Error("背景音乐文件标识无效");
  return path.join(bgmDir(libraryDir), id);
}

export function bgmContentType(id: string): string {
  return BGM_CONTENT_TYPES[path.extname(id).toLowerCase()] ?? "application/octet-stream";
}

/** 把上传的临时文件落到素材库的 bgm 子目录，返回随机 id 与可展示的原始文件名。 */
export async function saveBgm(
  libraryDir: string,
  tempFile: string,
  originalName: string,
): Promise<SavedBgm> {
  const ext = bgmExtension(originalName);
  if (!ext) throw new Error("不支持的背景音乐格式");
  const dir = bgmDir(libraryDir);
  await ensureDir(dir);
  const id = `${randomUUID()}${ext}`;
  await fsp.copyFile(tempFile, path.join(dir, id));
  const name = path.basename(originalName).replace(/[\u0000-\u001f]/g, "").slice(0, 120) || `背景音乐${ext}`;
  return { id, name, file: path.join(dir, id) };
}
