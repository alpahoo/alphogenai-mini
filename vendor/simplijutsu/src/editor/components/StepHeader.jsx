import React from 'react';
import { Check } from 'lucide-react';

export const STEP_STATES = Object.freeze(['todo', 'next', 'done', 'attention']);

// One step's header: a 20 px round marker, the step title and, on the right, quiet
// buttons (`actions`). The marker is decorative (aria-hidden): the step's state is said
// by the reason line and the amber messages. `titleId` is the id the step's section and
// field point at with aria-labelledby.
export default function StepHeader({ number, title, state = 'todo', actions = null, titleId }) {
  return (
    <div className="sj-step__head">
      <span className={`sj-marker is-${state}`} aria-hidden="true">
        {state === 'done' ? <Check size={12} strokeWidth={2.5} /> : state === 'attention' ? '!' : number}
      </span>
      <h2 className="sj-step__title" id={titleId}>{title}</h2>
      {actions ? <div className="sj-step__actions">{actions}</div> : null}
    </div>
  );
}
