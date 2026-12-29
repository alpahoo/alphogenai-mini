// The Remove background switch's words, from the host's background removal state
// (useBackgroundRemoval). Pure: the panel asks these and words nothing itself.

/**
 * A download size as the switch says it: whole MB below a GB ("973 MB"), else GB with
 * one decimal ("1.2 GB"). Null when the size is not known.
 * @param {number|null} bytes
 */
export function downloadSizeText(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1e9) return `${Math.round(bytes / 1e6)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

/**
 * Whether the panel shows the switch: the mode sends its pictures cut out and the host
 * offers background removal (an older SimpliGen does not, and has no member at all).
 * @param {{removesBackground?: boolean}} mode
 * @param {{offered?: boolean}|null|undefined} removal
 */
export function showsRemoveBackground(mode, removal) {
  return Boolean(mode?.removesBackground && removal?.offered === true);
}

/**
 * The switch's label as a copy key, its English and its variables. Installed: the plain
 * label. Downloading: how far, in whole percent, rounded down so it never reads 100
 * before the model is there. Otherwise the one-time download and its size, when known.
 * @param {{installed: boolean, bytes: number|null, progress: number|null}} removal
 * @returns {{key: string, fallback: string, vars: object|undefined}}
 */
export function removeBackgroundLabel(removal) {
  if (!removal?.installed && Number.isFinite(removal?.progress)) {
    const percent = Math.min(100, Math.max(0, Math.floor(removal.progress * 100)));
    return { key: 'panel.removeBackgroundDownloading', fallback: 'Remove background, downloading {{percent}}%', vars: { percent } };
  }
  const size = removal?.installed ? null : downloadSizeText(removal?.bytes);
  if (size) return { key: 'panel.removeBackgroundSize', fallback: 'Remove background, {{size}} one-time download', vars: { size } };
  return { key: 'panel.removeBackground', fallback: 'Remove background', vars: undefined };
}
