/**
 * Voice samples, prepared in the browser: any recording it can read (phone memo,
 * MP3, video) becomes a short mono WAV, the one format every seller accepts.
 * It also keeps the upload under the 4.5 MB limit of the server.
 */
export const VOICE_SAMPLE_SECONDS = 15;

/** 16-bit mono WAV. */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(out.buffer);
  const tag = (at: number, text: string) => { for (let i = 0; i < text.length; i++) out[at + i] = text.charCodeAt(i); };
  tag(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); tag(36, "data"); view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, s)) * 32767), true));
  return out;
}

/** Mono mix that starts where the sound starts, cut to `maxSeconds`. Null when the recording is silent. */
export function cutSample(channels: Float32Array[], sampleRate: number, maxSeconds = VOICE_SAMPLE_SECONDS): Float32Array | null {
  const length = channels[0]?.length ?? 0;
  const mono = new Float32Array(length);
  for (const channel of channels) for (let i = 0; i < length; i++) mono[i] += channel[i] / channels.length;
  const first = mono.findIndex((s) => Math.abs(s) > 0.01);
  if (first < 0) return null;
  const start = Math.max(0, first - Math.round(sampleRate * 0.1));
  return mono.slice(start, start + Math.round(sampleRate * maxSeconds));
}

/** Browser only. */
export async function voiceSampleFrom(file: File): Promise<{ file: File; seconds: number }> {
  const context = new AudioContext();
  try {
    const audio = await context.decodeAudioData(await file.arrayBuffer()).catch(() => null);
    if (!audio) throw new Error("This recording cannot be read. Try an MP3, M4A or WAV file.");
    const sample = cutSample(Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c)), audio.sampleRate);
    if (!sample) throw new Error("This recording is silent.");
    const name = `${file.name.replace(/\.[^.]+$/, "") || "voice"}.wav`;
    return {
      file: new File([encodeWav(sample, audio.sampleRate)], name, { type: "audio/wav" }),
      seconds: Math.round((sample.length / audio.sampleRate) * 10) / 10,
    };
  } finally { await context.close(); }
}
