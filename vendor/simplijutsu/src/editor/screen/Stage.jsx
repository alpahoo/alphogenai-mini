import React from 'react';
import { Download, RefreshCw, Star, Trash2 } from 'lucide-react';
import SendToMenu from '../components/SendToMenu.jsx';
import { overallPercent } from '../model/passSegments.mjs';
import Button from '../components/Button.jsx';
import Segmented from '../components/Segmented.jsx';
import ClipBar from '../components/ClipBar.jsx';
import CompareView from '../components/CompareView.jsx';
import PassProgress from '../components/PassProgress.jsx';
import PlayerControls from '../components/PlayerControls.jsx';
import { usePlayback } from '../components/usePlayback.mjs';
import StageBanner from '../components/StageBanner.jsx';
import TakesStrip from '../components/TakesStrip.jsx';
import TrimTimeline from '../components/TrimTimeline.jsx';
import { MODES } from '../model/modes.mjs';
import { fillFor } from '../model/timeline.mjs';
import { runSeconds } from '../model/clipMath.mjs';
import { cutsInSelection, offersCloud, sizeFor, stageProblem } from '../model/selectors.mjs';
import { smallestSize } from '../model/problemBanner.mjs';
import ProblemBanner from './ProblemBanner.jsx';

/**
 * The clip's frame strip from the host (an optional member: a host without one shows
 * the timeline without frames). One frame per second of clip, 24 to 120 of them,
 * drawn at twice the track's height so they stay sharp.
 */
function useClipStrip(host, path, seconds) {
  const [strip, setStrip] = React.useState(null);
  React.useEffect(() => {
    setStrip(null);
    if (!path || typeof host.clipStrip !== 'function') return undefined;
    let alive = true;
    const count = Math.max(24, Math.min(120, Math.ceil(seconds || 0)));
    Promise.resolve(host.clipStrip(path, { count, height: 112 }))
      .then((s) => { if (alive) setStrip(s ?? null); })
      .catch(() => { if (alive) setStrip(null); });
    return () => { alive = false; };
  }, [host, path, seconds]);
  return strip;
}

/** A run the host has not reported yet reads as waiting in the queue. */
const waitingRun = (where) => ({
  status: 'queued', where, pass: 0, passes: 1, chunkProgress: 0, elapsedMs: 0,
  phaseLabel: '', resultPath: null, error: null, cancellable: false,
});

function CompareToggle({ view, onChange, t }) {
  const options = [
    { id: 'slider', label: t('compare.switchCompare', 'Compare') },
    { id: 'take', label: t('compare.takeOnly', 'Take only') },
  ];
  return <Segmented options={options} value={view} onChange={onChange} ariaLabel={t('compare.view', 'Player view')} size={26} tone="video" />;
}

function TakeActions({ take, name, destinations, onKeep, onDownload, onRunAgain, onDelete, runAgainDisabled, t }) {
  const where = take.where === 'cloud' ? t('take.cloud', 'Cloud') : t('take.local', 'This PC');
  return (
    <>
    <div className="sj-takeinfo">
      <span className="sj-takeinfo__name">{name}</span>
      <span className="sj-takeinfo__facts">{take.seconds > 0 ? t('takes.facts', '{{where}} · {{seconds}} s', { where, seconds: Math.round(take.seconds) }) : where}</span>
    </div>
    <div className="sj-actionbar" role="group" aria-label={t('takes.actions', 'Selected take')}>
      <Button
        kind="secondary"
        className={`sj-keep${take.kept ? ' is-active' : ''}`}
        icon={<Star size={13} fill={take.kept ? 'currentColor' : 'none'} aria-hidden="true" />}
        ariaPressed={take.kept}
        onClick={onKeep}
      >
        {take.kept ? t('takes.kept', 'Kept') : t('takes.keep', 'Keep')}
      </Button>
      <Button kind="secondary" icon={<RefreshCw size={13} aria-hidden="true" />} disabled={runAgainDisabled} onClick={onRunAgain}>
        {t('takes.runAgain', 'New variation')}
      </Button>
      <span className="sj-actionbar__divider" aria-hidden="true" />
      <Button kind="quiet" icon={<Download size={13} aria-hidden="true" />} onClick={onDownload}>
        {t('takes.download', 'Download')}
      </Button>
      <SendToMenu items={destinations} t={t} />
      <Button kind="icon" className="sj-btn--danger" icon={<Trash2 size={13} aria-hidden="true" />} ariaLabel={t('takes.delete', 'Delete this take')} onClick={onDelete} />
    </div>
    </>
  );
}

// The right column: clip bar, banners, the player (the hero, keeping the clip's shape) and
// the trim timeline or, once there are takes, the compare controls and the takes strip.
export default function Stage({
  state,
  dispatch,
  recipe,
  recipes,
  runState,
  leftMs,
  host,
  slots,
  notice,
  noticeDetails = null,
  noticeTone = 'error',
  onDismissNotice,
  onReplaceClip,
  onOtherClip,
  onFocusRun,
  onRunAgain,
  starting = false,
  onCancelRun,
  onDeleteTake,
  runDisabled,
  t,
}) {
  const { clip, trim, screen } = state;
  const videoRef = React.useRef(null);
  const strip = useClipStrip(host, clip.path, clip.seconds);
  const mode = MODES[state.mode];
  const running = screen === 'running';
  const selected = state.takes.find((tk) => tk.id === state.selectedTakeId) ?? null;
  const takesView = screen === 'takes' && selected != null;
  const clipUrl = host.mediaUrl(clip.path);
  const clipPlayback = usePlayback(videoRef, `${clip.path}|${takesView}`);
  const ratio = clip.width > 0 && clip.height > 0 ? clip.width / clip.height : 16 / 9;
  // Part ticks follow the seconds the run will make (whole seconds, the mode's range).
  const passes = recipe ? recipe.passesFor(runSeconds(trim, mode.range)) : 1;
  // The out of memory banner offers Cloud only where Cloud runs this recipe.
  const runCloud = offersCloud(recipe, Boolean(slots.runCloud)) ? () => onFocusRun('cloud') : null;
  // A smaller size is offered on a memory stop only when the recipe has one below the chosen size.
  const smaller = recipe ? smallestSize(recipe.sizes, sizeFor(state, recipe)) : null;
  const locked = running || screen === 'consent' || starting;

  // The licence line follows the takes on screen: any take from a recipe with a credit.
  const creditName = state.takes
    .map((tk) => recipes.find((r) => r.mode === tk.mode)?.credit)
    .find(Boolean);
  const credit = creditName ? t('credit.madeWith', 'Made with {{name}}', { name: creditName }) : null;

  const takeItems = state.takes.map((tk, i) => ({
    id: tk.id,
    videoUrl: host.mediaUrl(tk.path),
    label: t('takes.label', 'Take {{n}}', { n: i + 1 }),
    kept: tk.kept,
    where: tk.where,
  }));

  // The run in progress, as a tile at the end of the strip: its part and overall progress.
  const liveRun = running ? (runState ?? waitingRun(state.run?.where)) : null;
  const runningTile = liveRun ? { part: Math.max(1, liveRun.pass), parts: liveRun.passes, progress: overallPercent(liveRun), where: liveRun.where } : null;

  let player;
  if (takesView) {
    player = (
      <CompareView
        before={clipUrl}
        after={host.mediaUrl(selected.path)}
        position={state.compare.position}
        onPositionChange={(position) => dispatch({ type: 'COMPARE_SET', position })}
        mode={state.compare.view}
        aspect={`${clip.width || 16} / ${clip.height || 9}`}
        beforeStart={selected.clipStart ?? 0}
        takeName={takeItems.find((item) => item.id === selected.id)?.label}
        toolbar={<CompareToggle view={state.compare.view} onChange={(view) => dispatch({ type: 'COMPARE_VIEW_SET', view })} t={t} />}
        t={t}
      />
    );
  } else {
    const dimmed = running || screen === 'consent';
    player = (
      <>
        <video
          key={clip.path}
          ref={videoRef}
          className={`sj-player__video${dimmed ? ' is-dimmed' : ''}`}
          src={clipUrl}
          playsInline
          preload="metadata"
          aria-label={t('player.clip', 'Your clip')}
        />
        {dimmed ? null : <PlayerControls playback={clipPlayback} t={t} />}
        {running ? (
          <div className="sj-player__overlay">
            <PassProgress
              run={runState ?? waitingRun(state.run?.where)}
              onCancel={onCancelRun}
              leftMs={leftMs}
              t={t}
            />
          </div>
        ) : null}
      </>
    );
  }

  return (
    <section className="sj-stage" aria-label={t('stage.label', 'Clip')}>
      <div className="sj-stage__bar">
        <ClipBar
          clip={clip}
          recipe={{ sound: recipe?.sound ?? mode.sound }}
          cutsInSelection={cutsInSelection(state)}
          onReplace={onReplaceClip}
          t={t}
        />
      </div>

      <div className="sj-stage__col">
        {notice ? (
          <StageBanner
            tone={noticeTone === 'error' ? 'error' : 'warning'}
            title={notice}
            onDismiss={onDismissNotice}
            dismissLabel={t('banner.dismiss', 'Dismiss')}
            details={noticeDetails}
            onCopy={host.copyText}
            t={t}
          />
        ) : null}
        <ProblemBanner
          problem={stageProblem(state)}
          clip={clip}
          smaller={smaller}
          onUseSize={(size) => dispatch({ type: 'SIZE_SET', size: size.index })}
          onTryAgain={(problem) => onRunAgain({ where: problem.where ?? 'local' })}
          onTrimLongest={() => dispatch({ type: 'TRIM_TO_LONGEST_SHOT' })}
          onKeepCuts={() => dispatch({ type: 'KEEP_CUTS' })}
          onTrimSeconds={(seconds) => dispatch({ type: 'TRIM_TO_SECONDS', seconds })}
          onRunCloud={runCloud}
          onOtherClip={onOtherClip}
          onDismiss={() => dispatch({ type: 'PROBLEM_DISMISSED' })}
          onCopy={host.copyText}
          t={t}
        />

        <div className="sj-player-fit">
          <div className="sj-player" style={{ '--sj-ratio': ratio }}>{player}</div>
        </div>

        {takesView ? (
          <div className="sj-stage__takes">
            <div className="sj-stage__takebar">
              <TakeActions
                take={selected}
                name={takeItems.find((item) => item.id === selected.id)?.label}
                destinations={slots.takeDestinations ? slots.takeDestinations({ take: selected }) : []}
                onKeep={() => dispatch({ type: 'TAKE_KEPT_TOGGLED', id: selected.id })}
                onDownload={() => host.downloadTake(selected)}
                onRunAgain={() => onRunAgain(selected)}
                onDelete={() => onDeleteTake(selected.id)}
                runAgainDisabled={runDisabled}
                t={t}
              />
            </div>
            <TakesStrip
              takes={takeItems}
              selectedId={state.selectedTakeId}
              onSelect={(id) => dispatch({ type: 'TAKE_SELECTED', id })}
              credit={credit}
              running={runningTile}
              t={t}
            />
          </div>
        ) : (
          <TrimTimeline
            length={clip.seconds}
            trim={trim}
            limits={mode.range}
            passes={passes}
            cuts={clip.cuts}
            fills={running && runState ? fillFor(runState) : null}
            locked={locked}
            running={running}
            videoRef={videoRef}
            mediaKey={clip.path}
            strip={strip}
            snap={state.settings.snap}
            onSnapToggle={() => dispatch({ type: 'SNAP_TOGGLED' })}
            onTrimChange={(next) => dispatch({ type: 'TRIM_SET', trim: next })}
            t={t}
          />
        )}
        {running && takeItems.length > 0 ? (
          <TakesStrip
            takes={takeItems}
            selectedId={state.selectedTakeId}
            inert
            credit={credit}
            running={runningTile}
            t={t}
          />
        ) : null}
      </div>
    </section>
  );
}
