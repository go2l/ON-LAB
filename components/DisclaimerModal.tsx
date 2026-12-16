import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  FileText,
  LogOut,
  X,
} from 'lucide-react';
import { useDisclaimer } from '../context/DisclaimerContext';
import { useAuth } from '../context/AuthContext';
import {
  DISCLAIMER_CHECKBOX_LABEL,
  DISCLAIMER_CONFIRM_BUTTON_LABEL,
} from '../utils/disclaimerCatalog';
import { DisclaimerVersionChangedError } from '../utils/disclaimerService';

/**
 * Shared Accessible RTL Disclaimer Modal (Sections 4, 5, 7)
 *
 * Modes:
 * 1. Mandatory First-Entry / New-Version Approval (`requiresMandatoryAcceptance === true`):
 *    - Displays full verbatim disclaimer text before approval.
 *    - Cannot be closed via backdrop click, Escape key, or close button.
 *    - Checkbox starts unchecked and is never auto-checked.
 *    - Confirm button disabled until checkbox is checked and during server save.
 *    - Displays clear error message with retry on failure; never succeeds before Firebase write completes.
 *    - Provides an explicit option to sign out (registered user) or leave the site (any visitor).
 * 2. Regular Read-Only View (`isViewModalOpen === true`):
 *    - Triggered from Home page card, Footer link on all pages, Lab results screens, or Admin history.
 *    - Closes cleanly without page reload, filter reset, or draft loss.
 */
export const DisclaimerModal: React.FC = () => {
  const {
    requiresMandatoryAcceptance,
    isViewModalOpen,
    modalDisclaimer,
    versionUpdateNotice,
    closeDisclaimerModal,
    acceptDisplayedDisclaimer,
    declineAndLogout,
  } = useDisclaimer();
  const { user } = useAuth();

  const isOpen = requiresMandatoryAcceptance || isViewModalOpen;
  const isMandatoryMode = requiresMandatoryAcceptance;

  const [isChecked, setIsChecked] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Reset checkbox & errors whenever modal opens, user changes, or displayed version changes
  useEffect(() => {
    setIsChecked(false);
    setSubmitError(null);
    setIsSubmitting(false);
    if (bodyScrollRef.current) {
      bodyScrollRef.current.scrollTop = 0;
    }
  }, [isOpen, isMandatoryMode, modalDisclaimer.version, user?.uid]);

  // Prevent background page scroll and manage keyboard navigation (Escape & Focus Trap)
  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const prevBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Focus dialog container or first interactive control for screen readers & keyboard users
    const focusTimer = window.setTimeout(() => {
      dialogRef.current?.focus();
    }, 30);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!isMandatoryMode) {
          closeDisclaimerModal();
        }
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;

        if (e.shiftKey) {
          if (active === first || active === dialogRef.current) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (active === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);

    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevBodyOverflow;
      document.removeEventListener('keydown', handleKeyDown, true);
      if (!isMandatoryMode && previousFocusRef.current) {
        try {
          previousFocusRef.current.focus();
        } catch {
          // ignore
        }
      }
    };
  }, [isOpen, isMandatoryMode, closeDisclaimerModal]);

  if (!isOpen) {
    return null;
  }

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (!isMandatoryMode) {
      closeDisclaimerModal();
    }
  };

  const handleAccept = async () => {
    if (!isChecked || isSubmitting) return;
    setSubmitError(null);
    setIsSubmitting(true);

    try {
      await acceptDisplayedDisclaimer(modalDisclaimer.version);
    } catch (err: any) {
      if (err instanceof DisclaimerVersionChangedError) {
        setIsChecked(false);
        setSubmitError(null);
      } else {
        setSubmitError(
          err?.message ||
            'שמירת האישור נכשלה. נא לבדוק את החיבור ולנסות שוב.'
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLeaveSite = () => {
    window.location.href = 'about:blank';
  };

  return (
    <div
      className="fixed inset-0 z-[10050] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 animate-fade-in"
      dir="rtl"
      onClick={handleBackdropClick}
      data-testid="disclaimer-modal-backdrop"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="disclaimer-modal-title"
        aria-describedby="disclaimer-modal-body"
        tabIndex={-1}
        className="bg-white rounded-2xl md:rounded-3xl shadow-2xl border border-slate-200 w-full max-w-[800px] max-h-[85vh] flex flex-col overflow-hidden text-right outline-none"
        data-testid="disclaimer-modal-dialog"
      >
        {/* Header */}
        <div className="px-5 py-4 sm:px-8 sm:py-5 border-b border-slate-200 flex items-start justify-between gap-4 shrink-0 bg-white">
          <div className="flex items-start gap-3">
            <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl shrink-0 mt-0.5">
              <FileText className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="disclaimer-modal-title"
                className="text-lg sm:text-xl font-extrabold text-slate-800 leading-snug"
              >
                {modalDisclaimer.title}
              </h2>
              <div className="flex flex-wrap items-center gap-2 mt-1">
                <span className="text-xs font-semibold text-slate-500">
                  ON-LAB-IL • גרסה {modalDisclaimer.version}
                </span>
                {modalDisclaimer.status === 'historical' && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200">
                    גרסה היסטורית (לקריאה בלבד)
                  </span>
                )}
                {isMandatoryMode && user?.email && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-100">
                    משתמש מחובר: {user.email}
                  </span>
                )}
              </div>
            </div>
          </div>

          {!isMandatoryMode && (
            <button
              type="button"
              onClick={closeDisclaimerModal}
              aria-label="סגירת חלונית ההבהרה"
              data-testid="disclaimer-modal-close-x"
              className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-xl transition-colors shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Scrollable Full Verbatim Disclaimer Text */}
        <div
          id="disclaimer-modal-body"
          ref={bodyScrollRef}
          tabIndex={0}
          className="flex-1 overflow-y-auto px-5 py-5 sm:px-8 sm:py-6 space-y-4 text-[15px] sm:text-[16px] text-slate-700 leading-7 sm:leading-[1.85] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-200"
          data-testid="disclaimer-modal-body"
        >
          {modalDisclaimer.paragraphs.map((paragraph, index) => (
            <p key={index} className="text-right">
              {paragraph}
            </p>
          ))}
        </div>

        {/* Footer: View Mode vs Mandatory Approval Mode */}
        <div className="px-5 py-4 sm:px-8 sm:py-5 border-t border-slate-200 bg-slate-50/90 shrink-0">
          {!isMandatoryMode ? (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={closeDisclaimerModal}
                data-testid="disclaimer-modal-close-btn"
                className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm rounded-xl transition-colors shadow-sm"
              >
                סגירה
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {versionUpdateNotice && (
                <div
                  role="alert"
                  className="bg-blue-50 border border-blue-200 text-blue-800 px-4 py-3 rounded-xl text-xs sm:text-sm font-bold flex items-center gap-2.5"
                  data-testid="disclaimer-version-changed-alert"
                >
                  <AlertCircle className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>{versionUpdateNotice}</span>
                </div>
              )}

              {submitError && (
                <div
                  role="alert"
                  className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-between gap-3"
                  data-testid="disclaimer-submit-error"
                >
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                    <span>{submitError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleAccept}
                    disabled={!isChecked || isSubmitting}
                    className="px-3 py-1 bg-white border border-red-200 hover:bg-red-100 text-red-700 rounded-lg text-xs font-extrabold shrink-0 disabled:opacity-50"
                  >
                    נסה שוב
                  </button>
                </div>
              )}

              <label
                htmlFor="disclaimer-accept-checkbox"
                className="flex items-start gap-3 cursor-pointer select-none p-3 rounded-xl bg-white border border-slate-200 hover:border-blue-300 transition-colors"
              >
                <input
                  id="disclaimer-accept-checkbox"
                  type="checkbox"
                  checked={isChecked}
                  disabled={isSubmitting}
                  onChange={(e) => setIsChecked(e.target.checked)}
                  data-testid="disclaimer-accept-checkbox"
                  className="mt-1 w-4 h-4 sm:w-5 sm:h-5 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-500 cursor-pointer shrink-0 accent-blue-600"
                />
                <span className="text-sm sm:text-[15px] font-bold text-slate-800 leading-snug">
                  {DISCLAIMER_CHECKBOX_LABEL}
                </span>
              </label>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={!isChecked || isSubmitting}
                  onClick={handleAccept}
                  data-testid="disclaimer-accept-submit"
                  className="w-full sm:w-auto flex-1 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white font-extrabold py-3 px-6 rounded-xl transition-all shadow-sm flex items-center justify-center gap-2 text-sm sm:text-base"
                >
                  {isSubmitting ? (
                    <>
                      <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>שומר אישור...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                      <span>{DISCLAIMER_CONFIRM_BUTTON_LABEL}</span>
                    </>
                  )}
                </button>

                <div className="flex items-center justify-center sm:justify-end gap-3 text-xs">
                  {user ? (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={declineAndLogout}
                      data-testid="disclaimer-decline-logout"
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 rounded-lg font-semibold transition-colors"
                    >
                      <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>התנתקות</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleLeaveSite}
                      data-testid="disclaimer-decline-leave"
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 rounded-lg font-semibold transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>יציאה מהאתר</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
