import React from 'react';
import { ChevronDown } from 'lucide-react';
import Button from './Button.jsx';
import { nextMenuIndex } from '../model/menuKeys.mjs';

// Where a take can go, drawn from the host's destinations ([{ id, label, onSelect }]).
// None draws nothing. One is a quiet button with its own label (the free app's Show in
// folder). Several are a quiet "Send to" button that opens a menu: ArrowDown and ArrowUp
// move between the items, Enter or Space selects, Escape closes and returns focus to the
// button, a click outside closes.
export default function SendToMenu({ items, t }) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef(null);
  const buttonRef = React.useRef(null);
  const itemRefs = React.useRef([]);
  const menuId = React.useId();
  const list = Array.isArray(items) ? items : [];

  const close = React.useCallback((restoreFocus) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  React.useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (!rootRef.current?.contains(e.target)) close(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, close]);

  // A menu opened from the keyboard or the mouse puts focus on its first item.
  React.useEffect(() => { if (open) itemRefs.current[0]?.focus(); }, [open]);

  // Items that disappear (another take selected) close the menu.
  React.useEffect(() => { if (open && list.length < 2) setOpen(false); }, [open, list.length]);

  if (list.length === 0) return null;
  if (list.length === 1) {
    const only = list[0];
    return <Button kind="quiet" onClick={only.onSelect}>{only.label}</Button>;
  }

  const onMenuKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === 'Tab') { close(false); return; }
    const focused = itemRefs.current.findIndex((el) => el === document.activeElement);
    const next = nextMenuIndex(list.length, focused, e.key);
    if (next != null) { e.preventDefault(); itemRefs.current[next]?.focus(); }
  };

  const choose = (item) => {
    close(true);
    item.onSelect();
  };

  return (
    <div className="sj-sendto" ref={rootRef}>
      <Button
        kind="quiet"
        iconAfter={<ChevronDown size={13} aria-hidden="true" />}
        onClick={() => setOpen((v) => !v)}
        ariaHasPopup="menu"
        ariaExpanded={open}
        ariaControls={open ? menuId : undefined}
        className="sj-sendto__button"
      >
        {t('takes.sendTo', 'Send to')}
      </Button>
      {open ? (
        <div id={menuId} className="sj-sendto__menu" role="menu" aria-label={t('takes.sendTo', 'Send to')} onKeyDown={onMenuKey}>
          {list.map((item, i) => (
            <button
              key={item.id}
              ref={(el) => { itemRefs.current[i] = el; }}
              type="button"
              role="menuitem"
              className="sj-sendto__item"
              onClick={() => choose(item)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
