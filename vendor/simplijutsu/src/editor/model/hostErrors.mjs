// What the editor says after a host call failed. Pure.
import { BG_DOWNLOAD_FAILED, BG_FAILED, DROP_UNSUPPORTED, HOST_CODES } from '../hostContract.mjs';

// A code SimpliGen sends has a sentence of its own, so the person knows what to do. A code
// not listed here keeps the sentence of the kind of call that failed.
const BY_CODE = Object.freeze({
  [BG_FAILED]: 'removeBackgroundFailed',
  [BG_DOWNLOAD_FAILED]: 'removeBackgroundDownloadStopped',
  [HOST_CODES.BUSY]: 'busy',
  [HOST_CODES.NOT_INSTALLED]: 'notInstalled',
  [HOST_CODES.NO_LOCAL_PATH]: 'noLocalPath',
  [HOST_CODES.PLUGIN_UPDATED]: 'pluginUpdated',
  [HOST_CODES.STORAGE_FULL]: 'storageFull',
  [HOST_CODES.MEDIA_FAILED]: 'mediaFailed',
  [HOST_CODES.TOO_MANY]: 'tooMany',
  [HOST_CODES.NEEDS_CLICK]: 'needsClick',
  [HOST_CODES.TOO_LARGE]: 'tooLarge',
  [HOST_CODES.HOST_TIMEOUT]: 'hostTimeout',
});

const codeOf = (err) => {
  const code = err && typeof err === 'object' ? err.code : undefined;
  return typeof code === 'string' && code ? code : null;
};

/**
 * The notice to raise after a failed host call made while doing `kind` ('clipRead',
 * 'picture', 'runStart'), or null. A dropped file the host refused (DROP_UNSUPPORTED)
 * raises none: the host has already told the user how to choose the file instead. A code
 * with a sentence of its own (see BY_CODE) raises that notice.
 * @param {string} kind
 * @param {unknown} err
 */
export function noticeAfterError(kind, err) {
  const code = codeOf(err);
  if (code === DROP_UNSUPPORTED) return null;
  return (code && Object.hasOwn(BY_CODE, code)) ? BY_CODE[code] : kind;
}

/**
 * The notice state after a failed call: `{ key }`, plus `code` and `message` (SimpliGen's
 * fixed English sentence, safe to show) when the error carries a string code. A plain
 * error has no details. Null when no notice is raised.
 * @param {string} kind
 * @param {unknown} err
 * @returns {{key: string, code?: string, message?: string} | null}
 */
export function noticeStateAfterError(kind, err) {
  const key = noticeAfterError(kind, err);
  if (!key) return null;
  const code = codeOf(err);
  if (!code) return { key };
  const message = typeof err.message === 'string' ? err.message : '';
  return { key, code, message };
}

/**
 * The details a notice or failed run offers, as `{ code, message }`, or null. A failed
 * job's placeholder code ('failed' with no message) says nothing, so it has none.
 * @param {{code?: unknown, message?: unknown} | null | undefined} source
 */
export function detailsOf(source) {
  const code = source && typeof source.code === 'string' ? source.code : '';
  if (!code) return null;
  const message = typeof source.message === 'string' ? source.message : '';
  if (!message && code.toLowerCase() === 'failed') return null;
  return { code, message };
}

/** The text a person pastes into a support request. */
export function detailsText(details) {
  if (!details) return '';
  return details.message ? `${details.code}: ${details.message}` : details.code;
}
