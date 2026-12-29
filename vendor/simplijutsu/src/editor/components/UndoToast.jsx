import React from 'react';
import { Check, X } from 'lucide-react';
import Button from './Button.jsx';

export const UNDO_MS = 6000;

// Shown after a take is deleted. After `durationMs` it calls onExpire (the host then deletes
// the generation for good); Undo calls onUndo and cancels the timer. The timer pauses while
// the toast is hovered or focused and resumes with the time that was left. The close button
// ends the wait at once (the delete goes through).
export default function UndoToast({ message, onUndo, onExpire, durationMs = UNDO_MS, t }) {
  const expire = React.useRef(onExpire);
  expire.current = onExpire;
  const remaining = React.useRef(durationMs);
  const startedAt = React.useRef(0);
  const timer = React.useRef(null);

  const start = React.useCallback(() => {
    if (timer.current) return;
    startedAt.current = Date.now();
    timer.current = setTimeout(() => { timer.current = null; expire.current?.(); }, remaining.current);
  }, []);
  const pause = React.useCallback(() => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current));
  }, []);

  React.useEffect(() => {
    remaining.current = durationMs;
    start();
    return () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  }, [durationMs, start]);

  return (
    <div
      className="sj-toast"
      role="status"
      aria-live="polite"
      onMouseEnter={pause}
      onMouseLeave={start}
      onFocus={pause}
      onBlur={start}
    >
      <Check className="sj-toast__icon" size={16} aria-hidden="true" />
      <span className="sj-toast__msg">{message}</span>
      <Button kind="quiet" className="sj-toast__undo" onClick={onUndo}>{t('toast.undo', 'Undo')}</Button>
      <Button kind="icon" icon={<X size={14} aria-hidden="true" />} ariaLabel={t('toast.close', 'Close')} onClick={() => onExpire?.()} />
    </div>
  );
}
