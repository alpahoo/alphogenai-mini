import React from 'react';
import TakeCard from './TakeCard.jsx';

// The row of takes. `credit` is the licence line ("Made with MiniMax H3") for modes that
// require it; it stays visible on the right of the header. `running` is the run in
// progress, { part, parts, progress, where } or null: it shows as one more tile at the end.
// `inert` draws the tiles as plain boxes (while a run is on). The selected tile scrolls into view; many takes scroll sideways.
export default function TakesStrip({ takes, selectedId, onSelect, credit = null, running = null, inert = false, t }) {
  const rowRef = React.useRef(null);

  React.useEffect(() => {
    const el = rowRef.current?.querySelector('.sj-take.is-selected');
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [selectedId, takes.length]);

  const runningTake = running ? {
    id: '__running',
    running: true,
    label: t('takes.label', 'Take {{n}}', { n: takes.length + 1 }),
    progress: running.progress,
    partLabel: running.parts > 1
      ? t('progress.part', 'Part {{part}} of {{parts}}', { part: running.part, parts: running.parts })
      : t('take.running', 'Making'),
  } : null;

  return (
    <div className="sj-takes">
      <div className="sj-takes__head">
        <span className="sj-takes__lead">
          <span className="sj-takes__title">{t('takes.title', 'Takes')}</span>
          <span className="sj-takes__count">{takes.length}</span>
        </span>
        {credit ? <span className="sj-takes__credit">{credit}</span> : null}
      </div>
      <div className="sj-takes__row" role="list" ref={rowRef}>
        {takes.map((take) => (
          <div role="listitem" key={take.id} className="sj-takes__item">
            <TakeCard take={take} selected={take.id === selectedId} inert={inert} where={take.where} onSelect={onSelect} t={t} />
          </div>
        ))}
        {runningTake ? (
          <div role="listitem" key={runningTake.id} className="sj-takes__item">
            <TakeCard take={runningTake} where={running.where} t={t} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
