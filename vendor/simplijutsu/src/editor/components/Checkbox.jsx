import React from 'react';
import { Check } from 'lucide-react';

/**
 * A checkbox in the studio's look. The native input stays (keyboard, focus, screen
 * readers) with its own look taken away; the tick is drawn over it when checked.
 * onChange gets the new checked value.
 */
const Checkbox = React.forwardRef(function Checkbox({ checked, disabled = false, onChange, className = '', children }, ref) {
  return (
    <label className={`sj-check${disabled ? ' is-disabled' : ''}${className ? ` ${className}` : ''}`}>
      <span className="sj-check__box">
        <input
          ref={ref}
          type="checkbox"
          className="sj-check__input"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange?.(e.target.checked)}
        />
        <Check className="sj-check__mark" size={12} strokeWidth={3} aria-hidden="true" />
      </span>
      <span className="sj-check__label">{children}</span>
    </label>
  );
});

export default Checkbox;
