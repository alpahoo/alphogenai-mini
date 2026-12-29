import React from 'react';
import { AlertCircle } from 'lucide-react';
import Button from './Button.jsx';
import StepHeader from './StepHeader.jsx';

export const SENTENCE_MAX = 500;
export const SENTENCE_COUNTER_FROM = 400;
export const SENTENCE_ANNOUNCE_AT = Object.freeze([480, SENTENCE_MAX]);

// Step 2: the one sentence the model reads. `mode` is a mode object (MODES value).
// `step` is { number, title, state } for the header and `titleId` the id the textarea is
// labelled by. The counter shows inside the field from 400 and the field stops at 500.
// Example replaces the text through execCommand('insertText') on the focused field so
// Ctrl+Z restores it. Guide is a link (`guideHref`) or, when the host opens it itself, a
// button (`onGuide`). `message` is the amber line shown while `isAttention`.
export default function SentenceField({
  mode,
  value,
  onChange,
  step = { number: 2, title: '', state: 'todo' },
  titleId,
  message = '',
  guideHref = null,
  onGuide = null,
  isAttention = false,
  isNext = false,
  disabled = false,
  t,
}) {
  const ref = React.useRef(null);
  const uid = React.useId();
  const example = t(mode.exampleKey, mode.fallbacks.example);

  const useExample = () => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.select();
    let done = false;
    try { done = document.execCommand('insertText', false, example); } catch { done = false; }
    if (!done) onChange(example.slice(0, SENTENCE_MAX));
  };

  const showCounter = value.length >= SENTENCE_COUNTER_FROM;
  // Screen readers hear the length only at 480 and at the limit, never per keystroke.
  const announced = value.length >= SENTENCE_MAX ? SENTENCE_MAX : value.length >= SENTENCE_ANNOUNCE_AT[0] ? SENTENCE_ANNOUNCE_AT[0] : 0;
  const announcement = announced === SENTENCE_MAX
    ? t('sentence.limit', 'You reached the limit of {{max}} characters.', { max: SENTENCE_MAX })
    : announced
      ? t('sentence.nearLimit', 'Close to the limit of {{max}} characters.', { max: SENTENCE_MAX })
      : '';
  const announceKey = announced;

  const actions = (
    <>
      <Button kind="quiet" disabled={disabled} onClick={useExample}>{t('sentence.example', 'Example')}</Button>
      {guideHref ? (
        <a className="sj-btn sj-btn--quiet" href={guideHref} target="_blank" rel="noreferrer">{t('sentence.guide', 'Guide')}</a>
      ) : onGuide ? (
        <Button kind="quiet" onClick={onGuide}>{t('sentence.guide', 'Guide')}</Button>
      ) : null}
    </>
  );

  return (
    <div className={`sj-sentence${isAttention ? ' is-attention' : ''}${isNext && !isAttention ? ' is-next' : ''}${disabled ? ' is-disabled' : ''}`}>
      <StepHeader number={step.number} title={step.title} state={step.state} actions={actions} titleId={titleId} />
      <div className="sj-sentence__field">
        <textarea
          id={`${uid}-f`}
          ref={ref}
          className="sj-sentence__input"
          value={value}
          maxLength={SENTENCE_MAX}
          disabled={disabled}
          placeholder={t(mode.placeholderKey, mode.fallbacks.placeholder)}
          aria-labelledby={titleId}
          aria-invalid={isAttention || undefined}
          aria-describedby={`${uid}-m ${uid}-c`}
          onChange={(e) => onChange(e.target.value)}
        />
        {showCounter ? (
          <span id={`${uid}-c`} className="sj-sentence__count">{value.length} / {SENTENCE_MAX}</span>
        ) : <span id={`${uid}-c`} className="sj-visually-hidden" />}
      </div>
      {isAttention ? (
        <p id={`${uid}-m`} className="sj-hint is-attention" role="status">
          <AlertCircle size={13} aria-hidden="true" />
          <span>{message}</span>
        </p>
      ) : (
        <p id={`${uid}-m`} className="sj-hint">{t(mode.helpKey, mode.fallbacks.help)}</p>
      )}
      <span key={announceKey} className="sj-visually-hidden" role="status">{announcement}</span>
    </div>
  );
}
