import { binary, type StreamKind } from "@plugscape/sdk";
import { asArray, asRecord, text, trim } from "./util.ts";

/** 新版 play 的画质打分：4K/2160 > 1080 > 720 > 480 > 360，其余 150。 */
export function qualityRank(quality: unknown): number {
  const value = trim(quality).toLowerCase();
  if (value.includes("4k") || value.includes("2160")) return 500;
  if (value.includes("1080")) return 400;
  if (value.includes("720")) return 300;
  if (value.includes("480")) return 200;
  if (value.includes("360")) return 100;
  return 150;
}

export function qualityDisplayName(item: Record<string, unknown>): string {
  const quality = trim(item.quality).toUpperCase();
  const label = trim(item.label);
  if (quality === "4K") return "4K";
  if (label && quality && !label.toUpperCase().includes(quality)) {
    return `${label} ${quality}`;
  }
  return label || quality || "默认";
}

/** 源脚本 detectStreamType 的扩展版，额外嗅探 flv。 */
export function detectStreamType(url: unknown): StreamKind {
  const value = text(url).toLowerCase();
  if (/\.m3u8(\?|$|#)/.test(value) || value.includes("m3u8")) return "hls";
  if (/\.mp4(\?|$|#)/.test(value)) return "mp4";
  if (/\.mpd(\?|$|#)/.test(value)) return "dash";
  if (/\.flv(\?|$|#)/.test(value)) return "flv";
  return "other";
}

/** 把 exchange 返回的 playlist.segments 拼成 data: HLS，行为与源 buildPlaylistDataUri 一致。 */
export async function buildPlaylistDataUri(playlist: unknown): Promise<string> {
  const pl = asRecord(playlist);
  const segments = asArray(pl.segments);
  if (segments.length === 0) return "";
  let maxDuration = 1;
  for (const raw of segments) {
    const segment = asRecord(raw);
    const duration = Number(segment.duration || 0);
    if (duration > maxDuration) maxDuration = Math.ceil(duration);
  }
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    `#EXT-X-TARGETDURATION:${maxDuration}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
  ];
  const key = asRecord(pl.key);
  if (key.uri) {
    let keyLine = `#EXT-X-KEY:METHOD=${text(key.method) || "AES-128"},URI="${text(key.uri)}"`;
    if (key.iv) keyLine += `,IV=${text(key.iv)}`;
    lines.push(keyLine);
  }
  for (const raw of segments) {
    const segment = asRecord(raw);
    if (!segment.url) continue;
    lines.push(`#EXTINF:${Number(segment.duration || 0).toFixed(3)},`);
    lines.push(text(segment.url));
  }
  lines.push("#EXT-X-ENDLIST");
  const encoded = await binary.transform(lines.join("\n"), [
    { op: "encodeText", encoding: "utf-8" },
    { op: "base64Encode" },
  ] as const);
  return `data:application/vnd.apple.mpegurl;base64,${encoded}`;
}

export function qualityMatchesDesired(
  item: Record<string, unknown>,
  desired: string,
): boolean {
  if (!desired) return false;
  const target = desired.toLowerCase();
  const display = qualityDisplayName(item).toLowerCase();
  return (
    display.includes(target) ||
    trim(item.quality).toLowerCase().includes(target)
  );
}
