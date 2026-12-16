import React from 'react';
import { Info } from 'lucide-react';
import { useDisclaimer } from '../context/DisclaimerContext';
import {
  DISCLAIMER_SHORT_CARD_LINK_LABEL,
  DISCLAIMER_SHORT_CARD_TEXT,
  DISCLAIMER_SHORT_CARD_TITLE,
} from '../utils/disclaimerCatalog';

/**
 * Horizontal Full-Width Home Page Disclaimer Card (Sections 2 & 3)
 *
 * Placed between the 3 top statistical KPI cards and the Map + Resistance Legend grid.
 * Remains permanently visible even after the user approves the disclaimer.
 */
export const DisclaimerHomeCard: React.FC = () => {
  const { openDisclaimerModal } = useDisclaimer();

  return (
    <section
      aria-label={DISCLAIMER_SHORT_CARD_TITLE}
      dir="rtl"
      data-testid="disclaimer-home-card"
      className="w-full bg-white border border-slate-200 rounded-2xl md:rounded-[24px] px-5 py-4 md:px-6 md:py-4 shadow-sm"
    >
      <div className="flex items-start gap-3.5">
        <div className="p-2 bg-blue-50 text-blue-600 rounded-xl shrink-0 mt-0.5">
          <Info className="w-5 h-5" aria-hidden="true" />
        </div>

        <div className="flex-1 min-w-0 text-right">
          <h3 className="text-sm font-extrabold text-slate-800 mb-1">
            {DISCLAIMER_SHORT_CARD_TITLE}
          </h3>
          <p className="text-[13px] md:text-[14px] text-slate-600 leading-relaxed">
            {DISCLAIMER_SHORT_CARD_TEXT}{' '}
            <button
              type="button"
              onClick={() => openDisclaimerModal()}
              data-testid="disclaimer-home-card-open-link"
              className="text-[13px] md:text-[14px] font-bold text-blue-600 hover:text-blue-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded px-0.5 inline"
            >
              {DISCLAIMER_SHORT_CARD_LINK_LABEL}
            </button>
          </p>
        </div>
      </div>
    </section>
  );
};
