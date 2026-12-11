/**
 * Real length of an MP3 (MPEG Layer III), by walking its frames.
 *
 * The stored segment timings are a words-per-minute guess until the final
 * render. That guess is far too long in French, and here seconds are billed.
 */
const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const RATES_V1 = [44100, 48000, 32000];

export function mp3DurationSeconds(bytes: Uint8Array): number | null {
  let pos = 0;
  if (bytes.length > 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    pos = 10 + ((bytes[6] & 0x7f) << 21 | (bytes[7] & 0x7f) << 14 | (bytes[8] & 0x7f) << 7 | (bytes[9] & 0x7f));
  }
  let seconds = 0;
  let frames = 0;
  while (pos + 4 <= bytes.length) {
    const size = frameAt(bytes, pos);
    if (!size) { pos += 1; continue; }
    // Two frames in a row (or the end of the file) rule out a false sync inside the data.
    if (frames === 0 && pos + size.bytes + 4 <= bytes.length && !frameAt(bytes, pos + size.bytes)) { pos += 1; continue; }
    seconds += size.seconds;
    frames += 1;
    pos += size.bytes;
  }
  return frames >= 2 ? seconds : null;
}

function frameAt(b: Uint8Array, p: number): { bytes: number; seconds: number } | null {
  if (b[p] !== 0xff || (b[p + 1] & 0xe0) !== 0xe0) return null;
  const version = (b[p + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layer = (b[p + 1] >> 1) & 3; // 1 = Layer III
  if (version === 1 || layer !== 1) return null;
  const rateIndex = (b[p + 2] >> 2) & 3;
  const bitrate = (version === 3 ? BITRATES_V1 : BITRATES_V2)[b[p + 2] >> 4];
  if (rateIndex === 3 || !bitrate) return null;
  const rate = RATES_V1[rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const padding = (b[p + 2] >> 1) & 1;
  const samples = version === 3 ? 1152 : 576;
  return { bytes: Math.floor((samples / 8) * bitrate * 1000 / rate) + padding, seconds: samples / rate };
}
