import React from 'react';
import { Info } from 'lucide-react';
import { useDisclaimer } from '../context/DisclaimerContext';
import {
  DISCLAIMER_LAB_CONCENTRATIONS_CLARIFICATION,
  DISCLAIMER_SHORT_CARD_LINK_LABEL,
} from '../utils/disclaimerCatalog';

interface LabConcentrationNoticeProps {
  className?: string;
}

/**
 * Non-intrusive inline clarification bar for Lab Results screens displaying test concentrations (Section 17).
 * Allows opening the full disclaimer modal without navigating away or losing unsaved drafts.
 */
export const LabConcentrationNotice: React.FC<LabConcentrationNoticeProps> = ({
  className = '',
}) => {
  const { openDisclaimerModal } = useDisclaimer();

  return (
    <div
      dir="rtl"
      data-testid="lab-concentration-notice"
      className={`bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-right ${className}`}
    >
      <div className="flex items-start sm:items-center gap-2 text-xs md:text-[13px] text-slate-700">
        <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
        <span className="font-bold leading-relaxed">
          {DISCLAIMER_LAB_CONCENTRATIONS_CLARIFICATION}
        </span>
      </div>
      <button
        type="button"
        onClick={() => openDisclaimerModal()}
        data-testid="lab-concentration-open-disclaimer"
        className="text-xs font-bold text-blue-600 hover:text-blue-700 hover:underline shrink-0 self-start sm:self-auto"
      >
        {DISCLAIMER_SHORT_CARD_LINK_LABEL}
      </button>
    </div>
  );
};
