import React from 'react';
import StageBanner from '../components/StageBanner.jsx';
import { bannerPlan } from '../model/problemBanner.mjs';

export { OOM_TRIM_SECONDS } from '../model/problemBanner.mjs';

// Maps the state's `problem` to the one StageBanner (the decision lives in
// model/problemBanner.mjs). Each way out is a callback; "Run in the cloud" shows only
// when `onRunCloud` is given (the recipe offers Cloud and the host has a cloud slot),
// "Use 480p" only when `smaller` names a smaller size.
export default function ProblemBanner({
  problem, clip, smaller = null, onTrimLongest, onTrimSeconds, onUseSize, onRunCloud = null,
  onKeepCuts, onOtherClip, onTryAgain, onDismiss, onCopy = null, t,
}) {
  const plan = bannerPlan({ problem, clip, smaller, cloud: Boolean(onRunCloud) });
  if (!plan) return null;

  const handlers = {
    trimLongest: onTrimLongest,
    keepCuts: onKeepCuts,
    otherClip: onOtherClip,
    useSize: onUseSize ? () => onUseSize(smaller) : null,
    trimTen: onTrimSeconds ? () => onTrimSeconds(plan.actions.find((a) => a.id === 'trimTen').vars.seconds) : null,
    runCloud: onRunCloud,
    tryAgain: onTryAgain ? () => onTryAgain(problem) : null,
  };

  return (
    <StageBanner
      tone={plan.tone}
      title={t(plan.title.key, plan.title.fallback, plan.title.vars)}
      body={plan.body ? t(plan.body.key, plan.body.fallback, plan.body.vars) : null}
      actions={plan.actions
        .filter((a) => typeof handlers[a.id] === 'function')
        .map((a) => ({ id: a.id, label: t(a.key, a.fallback, a.vars), onClick: handlers[a.id], primary: a.primary }))}
      onDismiss={plan.dismissible ? onDismiss : null}
      dismissLabel={t('banner.dismiss', 'Dismiss')}
      details={plan.details ?? null}
      onCopy={onCopy}
      t={t}
    />
  );
}
