import React from 'react';
import { MODE_ORDER, MODES } from '../model/modes.mjs';
import Segmented from './Segmented.jsx';

// The modes as one radio group. `disabled` while a run is in progress.
export default function ModeSwitch({ mode, onChange, disabled = false, t }) {
  const options = MODE_ORDER.map((id) => ({ id, label: t(MODES[id].labelKey, MODES[id].fallbackLabel) }));
  return (
    <Segmented
      className="sj-modeswitch"
      options={options}
      value={mode}
      onChange={onChange}
      disabled={disabled}
      size={30}
      ariaLabel={t('modeSwitch.label', 'What do you want to do?')}
    />
  );
}
