export interface HappyWanInput {
  prompt: string;
  imageUrls: string[];
  audioUrls: string[];
  seconds: number;
  aspectRatio: "16:9" | "9:16";
}

export interface HappyWanTask {
  requestId: string;
  statusUrl: string;
  responseUrl: string;
}

export type HappyWanPoll =
  | { status: "processing" }
  | { status: "ready"; videoUrl: string; billedCents?: number }
  | { status: "failed"; error: string };

/** `charged: "no"` = the provider refused it. `"unknown"` = it may be running: never resubmit blindly. */
export class HappyWanSubmitError extends Error {
  constructor(message: string, readonly charged: "no" | "unknown") { super(message); }
}

/** Kie.ai and MuAPI name references without a space: "Image 1" → "Image1", "Images 1, 2 and 3" → "Image1, Image2 and Image3". */
export function compactReferenceNames(prompt: string): string {
  return prompt
    .replace(/\bImages ((?:\d+)(?:(?:, | and )\d+)*)/g, (_, list: string) => list.replace(/\d+/g, (n) => `Image${n}`))
    .replace(/\b(Image|Audio|Video) (\d+)\b/g, "$1$2");
}

/**
 * Kie.ai and MuAPI do not document where their files live, so any public https host is
 * accepted. The server downloads this address: never a private one.
 */
export function isPublicHttps(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return false;
  if (/^[\d.]+$/.test(host) || host.startsWith("[")) return false; // raw IP addresses
  return host.includes(".");
}
