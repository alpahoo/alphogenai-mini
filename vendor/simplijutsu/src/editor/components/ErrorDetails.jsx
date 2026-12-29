import React from 'react';
import Button from './Button.jsx';
import { detailsText } from '../model/hostErrors.mjs';
import { copyDetails } from '../model/copyDetails.mjs';

// The "Details" toggle under a notice: SimpliGen's code and its fixed English sentence, with a
// Copy button for a support request. Copy asks SimpliGen first (`onCopy`, a plugin page may
// not use the clipboard itself), then the clipboard; when both are refused the text is
// selected instead, so Ctrl+C works. `details` is { code, message } or null (nothing drawn).
export default function ErrorDetails({ details, onCopy = null, t }) {
  const [open, setOpen] = React.useState(false);
  const [copied, setCopied] = React.useState(null);
  const textRef = React.useRef(null);
  const text = detailsText(details);

  // A new error closes the toggle and forgets the copy.
  React.useEffect(() => { setOpen(false); setCopied(null); }, [text]);
  // "Copied" is a moment, not a state to leave behind.
  React.useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!details) return null;

  const select = () => {
    const node = textRef.current;
    const selection = typeof window !== 'undefined' ? window.getSelection?.() : null;
    if (!node || !selection) return;
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
  };

  // Synchronous up to the host call: SimpliGen copies only from a fresh click.
  const copy = () => {
    copyDetails(text, {
      hostCopy: typeof onCopy === 'function' ? onCopy : null,
      clipboardWrite: typeof navigator !== 'undefined' && navigator.clipboard?.writeText ? (v) => navigator.clipboard.writeText(v) : null,
    }).then((result) => {
      if (result === 'selected') select();
      setCopied(result);
    });
  };

  return (
    <div className="sj-details">
      <Button kind="quiet" ariaExpanded={open} onClick={() => setOpen((v) => !v)}>
        {t('notice.details', 'Details')}
      </Button>
      {open ? (
        <div className="sj-details__body">
          <pre className="sj-details__text" ref={textRef} tabIndex={0}>{text}</pre>
          <Button kind="quiet" onClick={copy}>
            {copied === 'copied' ? t('notice.copied', 'Copied')
              : copied === 'selected' ? t('notice.selected', 'Selected, press Ctrl+C')
              : t('notice.copy', 'Copy')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
