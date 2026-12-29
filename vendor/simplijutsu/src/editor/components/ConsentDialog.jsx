import React from 'react';
import { Film } from 'lucide-react';
import Button from './Button.jsx';
import Checkbox from './Checkbox.jsx';
import { nextTrapIndex } from '../model/focusCycle.mjs';

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

// Asked for every clip. Esc and the scrim do nothing: "Use another clip" is the only exit.
// Focus starts on the checkbox and is trapped inside the dialog.
export default function ConsentDialog({ clipName = null, onConfirm, onOtherClip, t }) {
  const [checked, setChecked] = React.useState(false);
  const boxRef = React.useRef(null);
  const dialogRef = React.useRef(null);
  const titleId = React.useId();

  React.useEffect(() => {
    const previous = document.activeElement;
    boxRef.current?.focus();
    const onFocusIn = (e) => {
      if (dialogRef.current && !dialogRef.current.contains(e.target)) boxRef.current?.focus();
    };
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      if (previous && typeof previous.focus === 'function') previous.focus();
    };
  }, []);

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return; }
    if (e.key !== 'Tab') return;
    const items = [...dialogRef.current.querySelectorAll(FOCUSABLE)];
    const next = nextTrapIndex(items.length, items.indexOf(document.activeElement), e.shiftKey);
    if (next === null) return;
    e.preventDefault();
    items[next].focus();
  };

  return (
    <div className="sj-scrim">
      <div ref={dialogRef} className="sj-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown}>
        <h2 id={titleId} className="sj-dialog__title">{t('consent.title', 'Before you start')}</h2>
        {clipName ? (
          <p className="sj-dialog__clip" title={clipName}>
            <Film size={13} aria-hidden="true" />
            <span>{clipName}</span>
          </p>
        ) : null}
        <p className="sj-dialog__lead">{t('consent.lead', 'SimpliJutsu changes who or what is in a video.')}</p>
        {/* The rules are what the box below agrees to (wording approved by Raynold, 2026-12-12). */}
        <ul className="sj-dialog__rules">
          <li className="sj-dialog__rule">{t('consent.rules.rights', 'Only use clips and pictures you made or have the right to use.')}</li>
          <li className="sj-dialog__rule">{t('consent.rules.adults', 'A real person may only be shown if they are an adult who agreed to it.')}</li>
          <li className="sj-dialog__rule">{t('consent.rules.noDeception', 'Never use the result to make people believe a real person did something they did not do.')}</li>
        </ul>
        <Checkbox ref={boxRef} className="sj-dialog__check" checked={checked} onChange={setChecked}>
          {t('consent.check', 'I understand and agree.')}
        </Checkbox>
        <div className="sj-dialog__actions">
          <Button kind="quiet" onClick={onOtherClip}>{t('consent.other', 'Use another clip')}</Button>
          <Button kind="main" disabled={!checked} onClick={onConfirm}>{t('consent.confirm', 'Confirm')}</Button>
        </div>
      </div>
    </div>
  );
}
