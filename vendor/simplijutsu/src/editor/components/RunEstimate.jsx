import React from 'react';
import { Clock } from 'lucide-react';
import { estimateText } from '../model/estimateText.mjs';

// What a run will take, with a clock icon. The words are estimateText's (variant
// 'time', 'install' or 'empty'; "on this PC" when the host does not know the card).
export default function RunEstimate({ variant = 'time', minutes, passes = 1, gpuLabel, partSeconds, t }) {
  const text = estimateText({ variant, minutes, passes, gpuLabel, partSeconds }, t);
  return (
    <p className="sj-estimate">
      <Clock size={13} aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}
