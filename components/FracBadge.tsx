import React from 'react';
import { formatFracLabel, getFracCode } from '../utils/frac';

export interface FracBadgeProps {
  /** Active ingredient name or ID (resolved via central FRAC catalog) */
  material?: string | null;
  /** Pre-resolved FRAC code string (optional alternative to `material`) */
  fracCode?: string | null;
  /** Compact size variant relative to surrounding text */
  size?: 'xs' | 'sm';
  /** Neutral visual contrast variant ('inverted' is for dark/selected filter pills only) */
  variant?: 'default' | 'inverted';
  className?: string;
}

/**
 * Shared neutral FRAC group badge component.
 *
 * Design invariants (Section 3 & 6):
 * - Neutral light-gray styling (`slate`), strictly avoiding sensitivity/resistance colors.
 * - Smaller font relative to the active ingredient name, rounded corners, single-line LTR layout.
 * - Renders `null` when the active ingredient is not mapped in the official FRAC catalog.
 */
export const FracBadge: React.FC<FracBadgeProps> = ({
  material,
  fracCode,
  size = 'sm',
  variant = 'default',
  className = '',
}) => {
  const resolvedCode = fracCode ? String(fracCode).trim() : getFracCode(material);
  if (!resolvedCode) {
    return null;
  }

  const label = formatFracLabel(resolvedCode);

  const sizeClasses =
    size === 'xs'
      ? 'text-[10px] px-1.5 py-0.5 rounded'
      : 'text-[11px] px-2 py-0.5 rounded-md';

  const variantClasses =
    variant === 'inverted'
      ? 'bg-white/20 text-white border border-white/30'
      : 'bg-slate-100 text-slate-600 border border-slate-200';

  return (
    <span
      dir="ltr"
      data-testid="frac-badge"
      data-frac-code={resolvedCode}
      title={`קבוצת מנגנון פעולה: ${label}`}
      className={`inline-flex items-center justify-center font-bold leading-none whitespace-nowrap shrink-0 select-none ${sizeClasses} ${variantClasses} ${className}`.trim()}
    >
      {label}
    </span>
  );
};
