// The estimate line in words. Pure, so node --test reads it without React.
import { formatMinutes } from './clipMath.mjs';

/**
 * `variant` is 'time' (the estimate: `minutes` is the total, `passes` the number of
 * parts, `gpuLabel` the card ("RTX 3060" or "12 GB card"), `partSeconds` the video
 * length of one part, clipMath.partSeconds), 'install' (the models are not on this PC),
 * 'setup' (the models are here but ComfyUI lacks a node pack or is too old) or 'empty' (no clip yet). A host that does not know the card gives no `gpuLabel`,
 * and the line then says "on this PC" (literal keys, one per line).
 * @param {{variant?: string, minutes?: number, passes?: number, gpuLabel?: string|null, partSeconds?: number}} est
 * @param {(key: string, fallback?: string, vars?: object) => string} t
 */
export function estimateText({ variant = 'time', minutes, passes = 1, gpuLabel, partSeconds }, t) {
  const parts = Math.max(1, Math.round(passes));
  const time = (min) => {
    const f = formatMinutes(min);
    return f.key === 'time.aboutMinutes'
      ? t(f.key, 'about {{min}} min', f.params)
      : t(f.key, 'about {{h}} h {{min}} min', f.params);
  };
  if (variant === 'empty') return t('estimate.empty', 'The estimate shows once a clip is in.');
  if (variant === 'setup') return t('comfy.estimateSetup', 'Add what is missing, listed below, to run on this PC.');
  if (variant === 'install') return t('estimate.install', 'Install the SimpliJutsu models to run on this PC.');
  if (parts === 1) {
    if (!gpuLabel) return t('estimate.oneHere', 'Made in one part, {{time}} on this PC', { time: time(minutes) });
    return t('estimate.one', 'Made in one part, {{time}} on your {{gpu}}', { time: time(minutes), gpu: gpuLabel });
  }
  const vars = { count: parts, seconds: partSeconds, time: time(minutes / parts) };
  if (!gpuLabel) {
    return t('estimate.manyHere', 'Made in {{count}} parts of about {{seconds}} s of video each, {{time}} per part on this PC', vars);
  }
  return t('estimate.many', 'Made in {{count}} parts of about {{seconds}} s of video each, {{time}} per part on your {{gpu}}', {
    ...vars,
    gpu: gpuLabel,
  });
}
