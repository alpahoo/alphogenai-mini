import React from 'react';
import './tokens.css';
import './editor.css';
import ClipDropZone from './components/ClipDropZone.jsx';
import ConsentDialog from './components/ConsentDialog.jsx';
import ModeCards from './components/ModeCards.jsx';
import UndoToast from './components/UndoToast.jsx';
import { MODES, MODE_ORDER } from './model/modes.mjs';
import { canRun, missingInputs, reasonLine, recipeWait, runAgainPlan, runInputFor, attentionKeys } from './model/selectors.mjs';
import { isTooShortClip } from './model/studioReducer.mjs';
import { noticeStateAfterError, detailsOf } from './model/hostErrors.mjs';
import { announcementFor, leftMsFor, useIncomingClip, useStudioSession, useTakeDeletion } from './useStudioSession.mjs';
import InputPanel from './screen/InputPanel.jsx';
import Stage from './screen/Stage.jsx';

const MODE_LIST = MODE_ORDER.map((id) => MODES[id]);
const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), [tabindex]:not([tabindex="-1"])';

// The reasons the selectors name, in words. Literal keys, one per reason.
function reasonText(key, t) {
  switch (key) {
    case 'reason.addClip': return t('reason.addClip', 'Add a clip to start');
    case 'reason.consent': return t('reason.consent', 'Confirm the permission for this clip first');
    case 'reason.tooShort': return t('reason.tooShort', 'This clip is too short: clips need at least 4 s');
    case 'reason.running': return t('reason.running', 'A run is going');
    case 'reason.describeWho': return t('reason.describeWho', 'Say which person to replace, by how they look');
    case 'modes.people.missingPicture': return t(key, 'Add a picture of the new character');
    case 'modes.things.missingPicture': return t(key, 'Add a picture of the new thing');
    case 'modes.restyle.missingPicture': return t(key, 'Add a picture of the new look');
    case 'modes.motion.missingPicture': return t(key, 'Add a picture of your character');
    case 'modes.people.missingSentence': return t(key, 'Say which person to replace, by how they look');
    case 'modes.things.missingSentence': return t(key, 'Say which thing to replace, by how it looks');
    case 'modes.restyle.missingSentence': return t(key, 'Describe the finished scene');
    case 'modes.motion.missingSentence': return t(key, 'Say where they are');
    default: return null;
  }
}

// Notices the screen raises itself (a host call that threw). Never the host's message.
function noticeText(kind, t) {
  switch (kind) {
    case 'runStart': return t('run.couldNotStart', 'The run could not start. Try again, or check the Downloads and the engine.');
    case 'clipRead': return t('clip.couldNotRead', 'This clip could not be read. Try an MP4 or MOV file.');
    case 'picture': return t('picture.couldNotAdd', 'This picture could not be added. Try a PNG, JPG or WebP file.');
    case 'cancelFailed': return t('run.couldNotStop', 'The run could not be stopped. Try the Queue.');
    case 'removeBackgroundFailed': return t('notice.removeBackgroundFailed', 'The background could not be removed. Turn off Remove background to use the picture as it is.');
    case 'removeBackgroundDownloadStopped': return t('notice.removeBackgroundDownloadStopped', 'The background removal download stopped. Run again to try once more, or turn off Remove background.');
    case 'busy': return t('notice.busy', 'SimpliGen is still busy with another clip action. Wait a moment, then try again.');
    case 'notInstalled': return t('notice.notInstalled', 'The models for this mode are not installed yet. Install them first, then run again.');
    case 'noLocalPath': return t('notice.noLocalPath', 'This mode cannot run on this PC.');
    case 'pluginUpdated': return t('notice.pluginUpdated', 'SimpliJutsu was just updated. Press Run again.');
    case 'storageFull': return t('notice.storageFull', "SimpliJutsu's file area is full. Remove old results, then try again.");
    case 'mediaFailed': return t('notice.mediaFailed', 'SimpliGen could not read or cut this clip. Try another file.');
    case 'tooMany': return t('notice.tooMany', 'That was too many requests at once. Wait a moment, then try again.');
    case 'needsClick': return t('notice.needsClick', 'SimpliGen needs a click for that. Press the button yourself to continue.');
    case 'tooLarge': return t('notice.tooLarge', 'This file is too large. Try a smaller one.');
    case 'hostTimeout': return t('notice.hostTimeout', 'SimpliGen did not answer in time. Try again in a moment.');
    default: return null;
  }
}

// A cancel that did not stop the run is quiet: the run simply goes on.
const QUIET_NOTICES = new Set(['cancelFailed']);

/**
 * A notice state ({ key, code?, message? }) in words with its banner tone and the details
 * to offer under it (null for an error without a code), or null.
 */
export function noticeFor(notice, t) {
  const key = notice?.key;
  const text = key ? noticeText(key, t) : null;
  if (!text) return null;
  return { tone: QUIET_NOTICES.has(key) ? 'info' : 'error', text, details: detailsOf(notice) };
}

/** The words for a recipeWait key. */
function recipeWaitText(key, t) {
  switch (key) {
    case 'reason.noRecipe': return t('reason.noRecipe', 'This mode is not available yet. Try again later.');
    case 'reason.checkingModels': return t('reason.checkingModels', 'Checking the model files. The first time can take a few minutes.');
    default: return t('reason.loadingRecipes', 'Getting the studio ready');
  }
}

/**
 * The SimpliJutsu Studio: one screen from a dropped clip to a kept take. Everything it
 * touches outside itself is the host contract (`host`, see hostContract.mjs) and the
 * host's slots (`slots`); the state is the studio reducer's.
 * @param {{host: import('./hostContract.mjs').Host, slots?: import('./hostContract.mjs').Slots}} props
 */
export default function SimpliJutsuEditor({ host, slots = {} }) {
  const { t } = host;
  const [state, dispatch, runState] = useStudioSession(host);
  const { status: recipesStatus, recipes = [] } = host.useRecipes() ?? {};
  const recipe = recipes.find((r) => r.mode === state.mode) ?? null;
  const input = React.useMemo(() => (recipe && state.clip ? runInputFor(state, recipe) : null), [state, recipe]);
  const estimate = host.useEstimate(input, recipe);
  const deletion = useTakeDeletion(host, state, dispatch);
  const { commitPending } = deletion;

  const [starting, setStarting] = React.useState(null);
  const [notice, setNotice] = React.useState(null);
  const [reading, setReading] = React.useState(false);
  const [attaching, setAttaching] = React.useState(null);
  const [spoken, setSpoken] = React.useState({ n: 0, text: '' });

  const announce = React.useCallback((text) => {
    if (text) setSpoken((s) => ({ n: s.n + 1, text }));
  }, []);

  // The polite live region follows the run: each part done, the take ready, a failure.
  const lastRun = React.useRef(null);
  React.useEffect(() => {
    const said = announcementFor(lastRun.current, runState);
    lastRun.current = runState;
    if (said) announce(t(said.key, said.fallback, said.vars));
  }, [runState, announce, t]);

  const running = state.screen === 'running';
  const wait = recipeWait(recipe, recipesStatus);
  const runDisabled = Boolean(wait) || Boolean(starting) || !(state.screen === 'loaded' || state.screen === 'takes') || isTooShortClip(state);
  // A double click must not start two runs: the ref is set before the first await.
  const startingRef = React.useRef(false);
  const localRunRef = React.useRef(null);
  const cloudRunRef = React.useRef(null);

  const run = React.useCallback(async (where) => {
    if (!recipe || recipe.checking === true || startingRef.current) return;
    // Something missing: mark it amber, start nothing.
    if (missingInputs(state).length) {
      dispatch({ type: 'RUN_ATTEMPTED' });
      return;
    }
    if (!canRun(state)) return;
    startingRef.current = true;
    setStarting(where);
    try {
      const input = runInputFor(state, recipe);
      const { takeId } = await host.startRun(input, where);
      dispatch({ type: 'RUN_STARTED', takeId, where, clipStart: input.clip.start, passes: recipe.passesFor(input.clip.seconds) });
      setNotice(null);
    } catch (err) {
      // The error banner (role="alert") says it; the live region stays quiet.
      console.error('[simplijutsu] the run could not start', err);
      setNotice(noticeStateAfterError('runStart', err));
    } finally {
      startingRef.current = false;
      setStarting(null);
    }
  }, [recipe, state, host]);

  // "Run on Cloud" in a banner does not start a run: it takes the person to the
  // footer's cloud button, which carries sign-in and the price.
  const focusRun = React.useCallback((where) => {
    const box = (where === 'cloud' ? cloudRunRef : localRunRef).current;
    if (!box) return;
    const target = box.querySelector(FOCUSABLE);
    if (target) target.focus();
    else box.querySelector('*')?.scrollIntoView?.({ block: 'nearest' });
  }, []);

  // "Run again": a local take with its models ready starts at once; otherwise the
  // footer's button for it takes over (install, or the cloud price) (runAgainPlan).
  const runAgain = React.useCallback((take) => {
    const plan = runAgainPlan(take, recipe, Boolean(slots.runCloud));
    if (plan.start) run(plan.where);
    else focusRun(plan.where);
  }, [recipe, slots.runCloud, run, focusRun]);

  // A clip change drops the undo window, so a waiting delete goes through first.
  const changeClip = React.useCallback((event) => {
    commitPending();
    setNotice(null);
    dispatch(event);
  }, [commitPending]);

  const loadClip = React.useCallback(async (fileOrPath) => {
    setReading(true);
    setNotice(null);
    try {
      const clip = await host.probeClip(fileOrPath);
      changeClip({ type: 'CLIP_LOADED', clip });
    } catch (err) {
      console.error('[simplijutsu] the clip could not be read', err);
      setNotice(noticeStateAfterError('clipRead', err));
    } finally {
      setReading(false);
    }
  }, [host, changeClip]);

  // A clip the host hands over (Send to) loads the way a picked one does, once no run goes.
  useIncomingClip(host, loadClip, running || Boolean(starting));

  const pickClip = React.useCallback(async () => {
    if (running || startingRef.current) return;
    try {
      const picked = await host.pickClip();
      if (picked) await loadClip(picked);
    } catch (err) {
      console.error('[simplijutsu] choosing a clip failed', err);
      setNotice(noticeStateAfterError('clipRead', err));
    }
  }, [host, loadClip, running]);

  const chooseAnotherClip = React.useCallback(() => {
    changeClip({ type: 'CLIP_CLEARED' });
    pickClip();
  }, [changeClip, pickClip]);

  const addPicture = React.useCallback(async (slot, file) => {
    const mode = state.mode;
    setAttaching({ mode, slot });
    try {
      const picture = await host.attachPicture(file);
      dispatch({ type: 'PICTURE_SET', slot, picture });
      setNotice(null);
    } catch (err) {
      console.error('[simplijutsu] the picture could not be added', err);
      setNotice(noticeStateAfterError('picture', err));
    } finally {
      setAttaching(null);
    }
  }, [host, state.mode]);

  const choosePicture = React.useCallback(async (slot) => {
    try {
      const picture = await host.pickPicture();
      if (!picture) return;
      dispatch({ type: 'PICTURE_SET', slot, picture });
      setNotice(null);
    } catch (err) {
      console.error('[simplijutsu] the picture could not be added', err);
      setNotice(noticeStateAfterError('picture', err));
    }
  }, [host]);

  const cancelRun = React.useCallback(() => {
    const takeId = state.run?.takeId;
    if (!takeId) return;
    Promise.resolve()
      .then(() => host.cancelRun(takeId))
      .catch((err) => {
        // The run goes on; say so quietly and point at the Queue.
        console.error('[simplijutsu] cancelling the run failed', err);
        setNotice({ key: 'cancelFailed' });
      });
  }, [host, state.run]);

  const line = recipe ? reasonLine(state) : null;
  let reason = null;
  if (wait && state.clip) reason = { tone: 'quiet', text: recipeWaitText(wait, t) };
  else if (line) reason = { tone: line.tone, text: reasonText(line.key, t) };

  // The amber messages a failed try shows under the pictures and in the sentence field.
  const keys = attentionKeys(state);
  const attentionText = {
    picture: keys.picture ? reasonText(keys.picture, t) : '',
    sentence: keys.sentence ? reasonText(keys.sentence, t) : '',
  };

  const shownNotice = noticeFor(notice, t);
  const noticeLine = shownNotice?.text ?? null;

  // The inputs panel carries the page header; with no clip it is locked beside the drop zone.
  const body = (
    <>
      <InputPanel
        state={state}
        dispatch={dispatch}
        recipe={recipe}
        input={input}
        estimate={estimate}
        runState={runState}
        slots={slots}
        host={host}
        attaching={attaching}
        onAddPicture={addPicture}
        onChoosePicture={choosePicture}
        onRun={run}
        runDisabled={runDisabled}
        reason={reason}
        starting={starting}
        announce={announce}
        localRunRef={localRunRef}
        cloudRunRef={cloudRunRef}
        attentionText={attentionText}
        t={t}
      />
      {state.screen === 'empty' || !state.clip ? (
        <div className="sj-stage">
          <div className="sj-empty">
            <ClipDropZone onFile={loadClip} onChoose={pickClip} isReading={reading} error={noticeLine} details={shownNotice?.details ?? null} onCopy={host.copyText} t={t} />
            <div className="sj-empty__modes">
              <h2 className="sj-empty__title">{t('empty.whatYouCanMake', 'What you can make')}</h2>
              <ModeCards modes={MODE_LIST} onPick={(id) => dispatch({ type: 'MODE_CHANGED', mode: id })} preselected={state.mode} t={t} />
            </div>
          </div>
        </div>
      ) : (
      <Stage
        state={state}
        dispatch={dispatch}
        recipe={recipe}
        recipes={recipes}
        runState={runState}
        leftMs={leftMsFor(estimate, runState)}
        host={host}
        slots={slots}
        notice={noticeLine}
        noticeDetails={shownNotice?.details ?? null}
        noticeTone={shownNotice?.tone}
        onDismissNotice={() => setNotice(null)}
        onReplaceClip={pickClip}
        onOtherClip={chooseAnotherClip}
        onFocusRun={focusRun}
        onRunAgain={runAgain}
        starting={Boolean(starting)}
        onCancelRun={cancelRun}
        onDeleteTake={deletion.remove}
        runDisabled={runDisabled}
        t={t}
      />
      )}
    </>
  );

  const screen = (
    <div className="sj-studio">
      <div className="sj-body">{body}</div>
      {state.screen === 'consent' && state.clip ? (
        <ConsentDialog
          clipName={state.clip.name}
          onConfirm={() => dispatch({ type: 'CONSENT_CONFIRMED' })}
          onOtherClip={() => changeClip({ type: 'CLIP_CLEARED' })}
          t={t}
        />
      ) : null}
      {state.undo ? (
        <div className="sj-toast-host">
          <UndoToast
            key={state.undo.at}
            message={t('toast.deletedNamed', 'Take {{n}} deleted', { n: state.undo.index + 1 })}
            onUndo={deletion.undo}
            onExpire={deletion.expire}
            t={t}
          />
        </div>
      ) : null}
      <div className="sj-visually-hidden" role="status" aria-live="polite">
        <span key={spoken.n}>{spoken.text}</span>
      </div>
    </div>
  );

  return slots.shell ? slots.shell({ children: screen }) : screen;
}
