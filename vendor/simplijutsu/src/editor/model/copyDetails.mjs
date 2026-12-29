// How the Details text reaches the clipboard. Pure; the caller passes the means.
// The first means is called at once (SimpliGen only copies from a fresh click, so nothing may
// be awaited before it), the next only when the one before failed.

/**
 * @param {string} text
 * @param {{hostCopy?: ((text: string) => Promise<unknown>) | null,
 *   clipboardWrite?: ((text: string) => Promise<unknown>) | null}} means
 * @returns {Promise<'copied' | 'selected'>}  'selected': neither copied, the caller selects the text
 */
export function copyDetails(text, { hostCopy = null, clipboardWrite = null } = {}) {
  const attempt = (fn) => {
    if (typeof fn !== 'function') return Promise.reject(new Error('unavailable'));
    try {
      return Promise.resolve(fn(text));
    } catch (err) {
      return Promise.reject(err);
    }
  };
  return attempt(hostCopy)
    .catch(() => attempt(clipboardWrite))
    .then(() => 'copied', () => 'selected');
}
