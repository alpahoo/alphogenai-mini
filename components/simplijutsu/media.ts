/** Reading clips in the browser, so the page answers before anything is sent. */
const mediaFailed = () => Object.assign(new Error("This file could not be read"), { code: "media_failed" });
const HAS_AUDIO_MAX_BYTES = 80 * 1024 * 1024;

function openVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true; video.preload = "auto"; video.crossOrigin = "anonymous";
    video.onloadeddata = () => video.videoWidth > 0 && Number.isFinite(video.duration) ? resolve(video) : reject(mediaFailed());
    video.onerror = () => reject(mediaFailed());
    video.src = url;
  });
}
const close = (video: HTMLVideoElement) => { video.removeAttribute("src"); video.load(); };

/** Whether the clip has sound. A clip too large to decode here is taken as having some. */
async function hasSound(file: File): Promise<boolean> {
  if (file.size > HAS_AUDIO_MAX_BYTES) return true;
  try { return (await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(await file.arrayBuffer())).length > 0; }
  catch { return false; }
}

export async function readClip(file: File, url: string) {
  const video = await openVideo(url);
  const shape = { seconds: video.duration, width: video.videoWidth, height: video.videoHeight };
  close(video);
  return { ...shape, hasAudio: await hasSound(file) };
}

/** The clip's frames side by side in one picture, for the timeline. Null when they cannot be made. */
export async function clipStrip(url: string, { count, height }: { count: number; height: number }) {
  let video: HTMLVideoElement | null = null;
  try {
    video = await openVideo(url);
    const tileHeight = Math.round(height);
    const tileWidth = Math.max(1, Math.round(tileHeight * video.videoWidth / video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = tileWidth * count; canvas.height = tileHeight;
    const context = canvas.getContext("2d");
    if (!context) return null;
    for (let i = 0; i < count; i += 1) {
      const current = video;
      await new Promise<void>((resolve, reject) => {
        current.onseeked = () => resolve(); current.onerror = () => reject(mediaFailed());
        current.currentTime = (i + 0.5) / count * current.duration;
      });
      context.drawImage(current, i * tileWidth, 0, tileWidth, tileHeight);
    }
    return { url: canvas.toDataURL("image/jpeg", 0.7), count, tileWidth, tileHeight };
  } catch { return null; }
  finally { if (video) close(video); }
}

/** A file input, clicked at once (inside the person's click); null when cancelled. */
export function chooseFile(accept: string): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement("input");
    input.type = "file"; input.accept = accept; input.style.display = "none";
    const finish = (file: File | null) => { input.remove(); resolve(file); };
    input.addEventListener("change", () => finish(input.files?.[0] ?? null));
    input.addEventListener("cancel", () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}
