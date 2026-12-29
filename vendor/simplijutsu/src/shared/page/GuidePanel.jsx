import React from 'react';
import { X } from 'lucide-react';
import { guideBlocks } from './guideBlocks.mjs';

// The prompting guide for the mode on screen (host.openGuide), drawn over the right of
// the studio. Its text is the guide's Markdown (guides/*.md, inlined by the bundler);
// guideBlocks.mjs reads it. Escape or the close button closes it.

function Inline({ parts }) {
  return parts.map((part, i) => (part.code
    ? <code key={i} className="sj-guide__code">{part.text}</code>
    : <React.Fragment key={i}>{part.text}</React.Fragment>));
}

function Block({ block }) {
  switch (block.type) {
    case 'h1': return <h1 className="sj-guide__title"><Inline parts={block.parts} /></h1>;
    case 'h2': return <h2 className="sj-guide__heading"><Inline parts={block.parts} /></h2>;
    case 'h3': return <h3 className="sj-guide__sub"><Inline parts={block.parts} /></h3>;
    case 'ul':
      return (
        <ul className="sj-guide__list">
          {block.items.map((item, i) => <li key={i}><Inline parts={item} /></li>)}
        </ul>
      );
    default: return <p className="sj-guide__text"><Inline parts={block.parts} /></p>;
  }
}

/**
 * @param {{text: string, onClose: () => void, t: Function}} props
 */
export default function GuidePanel({ text, onClose, t }) {
  const blocks = React.useMemo(() => guideBlocks(text), [text]);
  const closeRef = React.useRef(null);

  React.useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <aside className="sj-guide" role="dialog" aria-modal="false" aria-label={t('sentence.guide', 'Guide')}>
      <div className="sj-guide__bar">
        <button
          ref={closeRef}
          type="button"
          className="sj-guide__close"
          aria-label={t('toast.close', 'Close')}
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="sj-guide__body">
        {blocks.map((block, i) => <Block key={i} block={block} />)}
      </div>
    </aside>
  );
}
