import React from 'react';
import { AlertTriangle, AlertCircle, X } from 'lucide-react';
import Button from './Button.jsx';
import ErrorDetails from './ErrorDetails.jsx';

const ICONS = { warning: AlertTriangle, error: AlertCircle };

// The one problem banner (spec, Banner). tone: 'warning' (fixable, role="status") or
// 'error' (the run broke, role="alert"). actions: [{ id, label, onClick, primary }], the
// primary one first. `onDismiss` adds the x button (named by `dismissLabel`); a banner
// that has its own answer, like hard cuts, passes none. Status is said in words, never
// colour alone. `details` ({ code, message }, with the translator `t`) adds the Details toggle.
export default function StageBanner({ tone = 'warning', title, body = null, actions = [], onDismiss = null, dismissLabel = 'Dismiss', details = null, onCopy = null, t = null }) {
  const kind = tone === 'error' ? 'error' : 'warning';
  const Icon = ICONS[kind];
  return (
    <div className={`sj-banner sj-banner--${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon size={18} className="sj-banner__icon" aria-hidden="true" />
      <div className="sj-banner__text">
        <p className="sj-banner__title">{title}</p>
        {body ? <p className="sj-banner__body">{body}</p> : null}
        {details && t ? <ErrorDetails details={details} onCopy={onCopy} t={t} /> : null}
      </div>
      {actions.length ? (
        <div className="sj-banner__actions">
          {actions.map((a) => (
            <Button key={a.id ?? a.label} kind={a.primary ? 'secondary' : 'quiet'} className={a.primary ? 'sj-banner__main' : ''} onClick={a.onClick}>
              {a.label}
            </Button>
          ))}
        </div>
      ) : null}
      {onDismiss ? (
        <Button kind="icon" ariaLabel={dismissLabel} onClick={onDismiss} icon={<X size={16} aria-hidden="true" />} />
      ) : null}
    </div>
  );
}
