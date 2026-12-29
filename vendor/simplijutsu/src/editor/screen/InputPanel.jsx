import React from 'react';
import { AlertCircle, Cpu, Info, Lock } from 'lucide-react';
import Button from '../components/Button.jsx';
import Checkbox from '../components/Checkbox.jsx';
import ModeSwitch from '../components/ModeSwitch.jsx';
import PictureSlot from '../components/PictureSlot.jsx';
import SentenceField from '../components/SentenceField.jsx';
import StepHeader from '../components/StepHeader.jsx';
import SettingsFold from '../components/SettingsFold.jsx';
import RunEstimate from '../components/RunEstimate.jsx';
import { MODES } from '../model/modes.mjs';
import { missingInputs, stepStates } from '../model/selectors.mjs';
import { removeBackgroundLabel, showsRemoveBackground } from '../model/backgroundRemoval.mjs';
import { partSeconds } from '../model/clipMath.mjs';
import { thumbFor } from '../model/scrollThumb.mjs';

function qualityLabel(id, t) {
  if (id === 'full') return t('quality.full', 'Full quality');
  return id;
}

// The footer while a run is going: one disabled main button with its part and the note
// that leaving the studio is fine (Cancel lives on the player).
function RunningFoot({ runState, t }) {
  let label = t('run.running', 'Running');
  if (runState?.status === 'queued') label = t('running.queued', 'Waiting in the queue');
  else if (runState?.passes > 1 && runState.pass >= 1) {
    label = t('run.runningPart', 'Running, part {{part}} of {{parts}}', { part: runState.pass, parts: runState.passes });
  }
  return (
    <>
      <Button kind="main" loading>{label}</Button>
      <p className="sj-caption sj-foot__note">{t('run.leaveNote', 'You can leave the studio while it runs.')}</p>
    </>
  );
}

// A scroll area with a hidden scrollbar: an overlay thumb shows while it scrolls.
function useOverlayScroll() {
  const [state, setState] = React.useState({ scrolling: false, thumb: null });
  const timer = React.useRef(null);
  React.useEffect(() => () => clearTimeout(timer.current), []);
  const onScroll = React.useCallback((e) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    setState({ scrolling: true, thumb: thumbFor(scrollTop, scrollHeight, clientHeight) });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState((prev) => ({ ...prev, scrolling: false })), 700);
  }, []);
  return [state, onScroll];
}

// The left column: header, then (scrolling) the mode switch and two numbered steps, then
// settings, estimate and the run buttons (pinned footer). Reads the state, dispatches
// events, owns no rule. `attentionText` is { picture, sentence }: the amber messages a
// failed try shows (the selectors name the reason, the editor words it).
export default function InputPanel({
  state,
  dispatch,
  recipe,
  input,
  estimate,
  runState,
  slots,
  host,
  attaching,
  onAddPicture,
  onChoosePicture,
  onRun,
  runDisabled,
  reason,
  starting,
  announce,
  localRunRef,
  cloudRunRef,
  attentionText,
  t,
}) {
  const mode = MODES[state.mode];
  const inputs = state.inputs[state.mode];
  const running = state.screen === 'running';
  const locked = running || state.screen === 'consent' || !state.clip || Boolean(starting);
  const missing = state.attempted ? missingInputs(state) : [];
  const steps = stepStates(state);
  const [dragSlot, setDragSlot] = React.useState(null);
  const [{ scrolling, thumb }, onScroll] = useOverlayScroll();
  const picturesTitleId = React.useId();
  const sentenceTitleId = React.useId();
  // Called on every render (a hook); a host without background removal has no member.
  const removal = host.useBackgroundRemoval?.() ?? null;
  const removalLabel = showsRemoveBackground(mode, removal) ? removeBackgroundLabel(removal) : null;

  // My characters (the host decides where it applies) sits in the step 1 header, asked
  // for once, for the first slot that shows a person.
  const sourcesSlot = mode.slots.findIndex((slot) => slot.showsPerson);
  const sources = slots.pictureSources && sourcesSlot >= 0
    ? slots.pictureSources({
      mode: state.mode,
      slot: sourcesSlot,
      disabled: locked,
      onPick: (pic) => dispatch({ type: 'PICTURE_SET', slot: sourcesSlot, picture: pic }),
    })
    : null;

  const sizes = recipe ? recipe.sizes.map((s) => ({ id: s.index, label: s.label })) : [];
  const qualities = recipe?.qualities ? recipe.qualities.map((q) => ({ id: q.id, label: qualityLabel(q.id, t) })) : [];
  const passes = recipe && input ? recipe.passesFor(input.clip.seconds) : 1;
  const runLabel = t('run.local', 'Run on this PC');

  const localButton = slots.modelsArea && recipe && input
    ? slots.modelsArea({ recipe, input, onRunLocal: () => onRun('local'), runLabel, disabled: runDisabled, announce })
    : (
      <Button
        kind="main"
        icon={<Cpu size={16} aria-hidden="true" />}
        disabled={runDisabled}
        loading={starting === 'local'}
        onClick={() => onRun('local')}
      >
        {starting === 'local' ? t('run.starting', 'Starting') : runLabel}
      </Button>
    );
  const cloudButton = slots.runCloud && recipe && input
    ? slots.runCloud({ recipe, input, onRun: () => onRun('cloud'), disabled: runDisabled })
    : null;

  // The estimate line: no clip yet, models not on this PC, or the real estimate.
  let estimateLine = null;
  if (!state.clip) estimateLine = <RunEstimate variant="empty" t={t} />;
  else if (recipe && recipe.ready === false && recipe.checking !== true) estimateLine = <RunEstimate variant={recipe.blocker === 'setup' ? 'setup' : 'install'} t={t} />;
  else if (estimate && input) {
    estimateLine = (
      <RunEstimate minutes={estimate.minutes} passes={passes} partSeconds={partSeconds(input.clip.seconds, passes)} gpuLabel={estimate.gpuLabel} t={t} />
    );
  }

  const pictureAttention = missing.includes('picture');

  return (
    <aside className="sj-panel" aria-label={t('panel.label', 'Inputs')}>
      <header className="sj-panel__header">
        <h1 className="sj-panel__title">{t('header.title', 'SimpliJutsu')}</h1>
        <span className="sj-panel__tagline">{t('header.tagline', 'Change what is in a clip. Keep how it moves.')}</span>
      </header>
      <div className="sj-panel__scroll">
        <span
          className={`sj-panel__thumb${scrolling && thumb ? ' is-visible' : ''}`}
          style={thumb ? { top: thumb.top, height: thumb.height } : undefined}
          aria-hidden="true"
        />
        <div className="sj-panel__body" onScroll={onScroll}>
          {running ? (
            <p className="sj-panel__lock" role="status">
              <Lock size={13} aria-hidden="true" />
              <span>{t('panel.lockNote', 'Inputs are locked while this runs.')}</span>
            </p>
          ) : null}
          <div className={`sj-panel__inputs${locked ? ' is-locked' : ''}`}>
            <div className="sj-modeblock">
              <ModeSwitch mode={state.mode} onChange={(id) => dispatch({ type: 'MODE_CHANGED', mode: id })} disabled={locked} t={t} />
              <span className="sj-caption">
                {t('panel.clipRange', 'Clips of {{min}} to {{max}} s', { min: mode.range.min, max: mode.range.max })}
              </span>
            </div>

            <section className="sj-step" aria-labelledby={picturesTitleId}>
              <StepHeader
                number={1}
                title={t(mode.stepPicturesKey, mode.fallbacks.stepPictures)}
                state={steps.pictures}
                actions={sources}
                titleId={picturesTitleId}
              />
              <div className={`sj-slots${mode.slots.length === 1 ? ' is-single' : ''}`}>
                {mode.slots.map((slot, index) => {
                  const picture = inputs.pictures[index] ?? null;
                  return (
                    <PictureSlot
                      key={`${state.mode}-${slot.id}`}
                      label={t(slot.labelKey, slot.fallbackLabel)}
                      required={slot.required}
                      picture={picture ? { name: picture.name ?? '', previewUrl: host.mediaUrl(picture.path) } : null}
                      onChoose={() => onChoosePicture(index)}
                      onFile={(file) => onAddPicture(index, file)}
                      onRemove={() => dispatch({ type: 'PICTURE_REMOVED', slot: index })}
                      onDragOverChange={(over) => setDragSlot(over ? index : null)}
                      isDragOver={dragSlot === index}
                      isNext={steps.pictures === 'next'}
                      isAttention={pictureAttention && slot.required && !picture}
                      isChecking={attaching?.mode === state.mode && attaching.slot === index}
                      disabled={locked}
                      t={t}
                    />
                  );
                })}
              </div>
              {pictureAttention ? (
                <p className="sj-slots__hint sj-hint is-attention" role="status">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>{attentionText.picture}</span>
                </p>
              ) : (
                <p className="sj-slots__hint sj-hint">{t(mode.slotHintKey, mode.fallbacks.slotHint)}</p>
              )}
              {removalLabel ? (
                <Checkbox
                  checked={inputs.removeBackground !== false}
                  disabled={locked}
                  onChange={(on) => dispatch({ type: 'REMOVE_BACKGROUND_SET', on })}
                >
                  {t(removalLabel.key, removalLabel.fallback, removalLabel.vars)}
                </Checkbox>
              ) : null}
            </section>

            <section className="sj-step" aria-labelledby={sentenceTitleId}>
              <SentenceField
                mode={mode}
                value={inputs.sentence}
                onChange={(text) => dispatch({ type: 'SENTENCE_SET', text })}
                step={{ number: 2, title: t(mode.stepSentenceKey, mode.fallbacks.stepSentence), state: steps.sentence }}
                titleId={sentenceTitleId}
                message={attentionText.sentence}
                onGuide={recipe ? () => host.openGuide(recipe) : null}
                isAttention={missing.includes('sentence')}
                isNext={steps.sentence === 'next'}
                disabled={locked}
                t={t}
              />
              {mode.greenScreen ? (
                <Checkbox
                  checked={inputs.greenScreen}
                  disabled={locked}
                  onChange={(on) => dispatch({ type: 'GREEN_SCREEN_SET', on })}
                >
                  {t('panel.greenScreen', 'My clip is on a green screen')}
                </Checkbox>
              ) : null}
            </section>
          </div>
        </div>
      </div>

      <div className="sj-panel__foot">
        {recipe ? (
          <SettingsFold
            mode={mode}
            length={input ? t('settings.length', '{{seconds}} s', { seconds: input.clip.seconds }) : ''}
            size={input ? input.size : recipe.defaultSize}
            quality={input ? input.quality : (recipe.qualities?.find((q) => q.default)?.id ?? null)}
            sizes={sizes}
            qualities={qualities}
            open={state.settings.open}
            onToggle={() => dispatch({ type: 'SETTINGS_TOGGLED' })}
            onSizeChange={(size) => dispatch({ type: 'SIZE_SET', size })}
            onQualityChange={(quality) => dispatch({ type: 'QUALITY_SET', quality })}
            disabled={locked}
            t={t}
          />
        ) : null}
        {running ? <RunningFoot runState={runState} t={t} /> : (
          <>
            {estimateLine}
            <div className="sj-runrow">
              <div className="sj-runrow__slot" ref={localRunRef}>{localButton}</div>
              {cloudButton ? <div className="sj-runrow__slot" ref={cloudRunRef}>{cloudButton}</div> : null}
            </div>
            {reason ? (
              <p className={`sj-reason${reason.tone === 'warn' ? ' sj-reason--warn' : ''}`} role={reason.tone === 'warn' ? 'status' : undefined}>
                {reason.tone === 'warn' ? <AlertCircle size={13} aria-hidden="true" /> : <Info size={13} aria-hidden="true" />}
                <span>{reason.text}</span>
              </p>
            ) : null}
          </>
        )}
      </div>
    </aside>
  );
}
