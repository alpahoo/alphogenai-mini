import React from 'react';

// The button weights of the cleanup design. Presentational only. The weight sets the
// size: main is 44 high, secondary and quiet are 34 high, icon is 34 square (give it an
// `ariaLabel`). `sub` is the second line of a two line run button. `iconAfter` sits
// after the label (a menu chevron). `ariaHasPopup`, `ariaExpanded` and `ariaControls`
// mark a button that opens a menu. `reason` renders as text under a disabled button
// (never only a tooltip).
export const BUTTON_KINDS = Object.freeze(['main', 'secondary', 'quiet', 'icon']);

export default function Button({
  kind = 'secondary',
  children,
  sub = null,
  icon = null,
  iconAfter = null,
  ariaHasPopup,
  ariaExpanded,
  ariaControls,
  ariaPressed,
  loading = false,
  disabled = false,
  reason = null,
  onClick,
  type = 'button',
  ariaLabel,
  className = '',
}) {
  const reasonId = React.useId();
  const off = disabled || loading;
  const cls = [
    'sj-btn',
    `sj-btn--${kind}`,
    sub ? 'sj-btn--two-line' : '',
    disabled ? 'is-disabled' : '',
    loading ? 'is-loading' : '',
    className,
  ].filter(Boolean).join(' ');

  const body = loading ? (
    <>
      <span className="sj-spinner sj-spinner--12" aria-hidden="true" />
      <span className="sj-btn__label">{children}</span>
    </>
  ) : (
    <>
      <span className="sj-btn__row">
        {icon}
        {children ? <span className="sj-btn__label">{children}</span> : null}
        {iconAfter}
      </span>
      {sub ? <span className="sj-btn__sub">{sub}</span> : null}
    </>
  );

  const control = (
    <button
      type={type}
      className={cls}
      disabled={off}
      aria-busy={loading || undefined}
      aria-label={ariaLabel}
      aria-haspopup={ariaHasPopup}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
      aria-pressed={ariaPressed}
      aria-describedby={reason ? reasonId : undefined}
      onClick={onClick}
    >
      {body}
    </button>
  );

  if (!reason) return control;
  return (
    <span className="sj-btn-wrap">
      {control}
      <span id={reasonId} className="sj-btn__reason">{reason}</span>
    </span>
  );
}
