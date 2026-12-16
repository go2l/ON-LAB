import React from 'react';
import { ExternalLink } from 'lucide-react';
import { FRAC_OFFICIAL_URL, FRAC_SOURCE_NOTE_TEXT } from '../utils/frac';

export interface FracSourceFootnoteProps {
  className?: string;
}

/**
 * Standardized attribution footnote displayed at the bottom of test result views (Section 9).
 * Strictly informational — never presents FRAC classification as a pesticide usage recommendation.
 */
export const FracSourceFootnote: React.FC<FracSourceFootnoteProps> = ({
  className = '',
}) => {
  return (
    <div
      dir="rtl"
      data-testid="frac-source-footnote"
      className={`text-[11px] text-slate-500 leading-relaxed flex flex-wrap items-center gap-x-1.5 gap-y-0.5 ${className}`.trim()}
    >
      <span className="font-semibold">{FRAC_SOURCE_NOTE_TEXT}</span>
      <a
        href={FRAC_OFFICIAL_URL}
        target="_blank"
        rel="noopener noreferrer"
        dir="ltr"
        className="inline-flex items-center gap-1 font-bold text-blue-600 hover:text-blue-700 hover:underline"
      >
        <span>frac.info</span>
        <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
      </a>
    </div>
  );
};
