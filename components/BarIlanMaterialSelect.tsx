import React, { useState, useRef, useEffect, useMemo } from 'react';
import { ChevronDown, Search, Edit3, X, Check, List } from 'lucide-react';
import {
  BAR_ILAN_ACTIVE_INGREDIENTS,
  BAR_ILAN_DEFAULT_DOSAGES_PPM,
  resolveBarIlanPresetMaterial,
} from '../utils/labs';
import { getFracCode, getFracLabelForMaterial } from '../utils/frac';
import { FracBadge } from './FracBadge';

interface BarIlanMaterialSelectProps {
  value: string;
  isManualMode: boolean;
  onSelectPreset: (material: string) => void;
  onActivateManualMode: (initialManualText: string) => void;
  onSwitchBackToList: () => void;
  onManualTextChange: (material: string) => void;
  onClearPresetSelection: () => void;
  onPendingInputChange?: (hasUnconfirmedSearch: boolean) => void;
}

export const BarIlanMaterialSelect: React.FC<BarIlanMaterialSelectProps> = ({
  value,
  isManualMode,
  onSelectPreset,
  onActivateManualMode,
  onSwitchBackToList,
  onManualTextChange,
  onClearPresetSelection,
  onPendingInputChange,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const manualInputRef = useRef<HTMLInputElement>(null);

  const filteredOptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [...BAR_ILAN_ACTIVE_INGREDIENTS];
    return BAR_ILAN_ACTIVE_INGREDIENTS.filter((item) => {
      if (item.toLowerCase().includes(q)) return true;
      const fracCode = getFracCode(item)?.toLowerCase() || '';
      const fracLabel = getFracLabelForMaterial(item)?.toLowerCase() || '';
      return fracCode.includes(q) || fracLabel.includes(q);
    });
  }, [searchQuery]);

  useEffect(() => {
    if (!isOpen) {
      setSearchQuery('');
      onPendingInputChange?.(false);
    }
  }, [value, isOpen]);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        if (isOpen) {
          const q = searchQuery.trim();
          if (q) {
            const exactMatch =
              BAR_ILAN_ACTIVE_INGREDIENTS.find(
                (item) => item.toLowerCase() === q.toLowerCase()
              ) || resolveBarIlanPresetMaterial(q);
            if (exactMatch) {
              onSelectPreset(exactMatch);
              setSearchQuery('');
              onPendingInputChange?.(false);
            }
          }
          setIsOpen(false);
        }
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen, searchQuery, onSelectPreset, onPendingInputChange]);

  const handleSelectOption = (option: string) => {
    onSelectPreset(option);
    setSearchQuery('');
    onPendingInputChange?.(false);
    setIsOpen(false);
  };

  const handleManualClick = () => {
    const typedText = searchQuery.trim();
    const initialManualText =
      typedText && !(BAR_ILAN_ACTIVE_INGREDIENTS as readonly string[]).includes(typedText)
        ? typedText
        : '';
    setIsOpen(false);
    setSearchQuery('');
    onPendingInputChange?.(false);
    onActivateManualMode(initialManualText);
    setTimeout(() => {
      manualInputRef.current?.focus();
    }, 0);
  };

  const handleBackToListClick = () => {
    onSwitchBackToList();
    setSearchQuery('');
    onPendingInputChange?.(false);
    setIsOpen(true);
    setTimeout(() => {
      searchInputRef.current?.focus();
    }, 0);
  };

  if (isManualMode) {
    return (
      <div className="space-y-1.5" ref={containerRef}>
        <div className="relative">
          <input
            ref={manualInputRef}
            type="text"
            value={value}
            onChange={(e) => onManualTextChange(e.target.value)}
            dir="auto"
            className="w-full rounded-xl py-3 pr-3.5 pl-9 text-sm font-semibold text-slate-800 bg-amber-50/40 border border-amber-300 focus:bg-white focus:border-amber-500 focus:ring-2 focus:ring-amber-100 outline-none transition-all placeholder:text-slate-400"
            placeholder="הקלד שם חומר פעיל..."
            data-testid="bar-ilan-manual-material-input"
          />
          {value && (
            <button
              type="button"
              onClick={() => {
                onManualTextChange('');
                manualInputRef.current?.focus();
              }}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
              title="נקה שדה"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <div className="flex items-center justify-between px-1 gap-2 flex-wrap">
          <span className="text-[11px] font-bold text-amber-700 flex items-center gap-1.5">
            <Edit3 className="w-3 h-3" />
            <span>הזנת חומר ידנית</span>
            <FracBadge material={value} size="xs" />
          </span>
          <button
            type="button"
            onClick={handleBackToListClick}
            className="text-[11px] font-bold text-blue-600 hover:text-blue-800 underline flex items-center gap-1"
          >
            <List className="w-3 h-3" />
            בחירה מהרשימה
          </button>
        </div>
      </div>
    );
  }

  const displayInputValue = isOpen ? searchQuery : value;
  const hasLatinText = Boolean(displayInputValue || (isOpen && value));

  return (
    <div className="relative" ref={containerRef}>
      <div className="relative">
        <input
          ref={searchInputRef}
          type="text"
          value={displayInputValue}
          onFocus={() => {
            setSearchQuery('');
            setIsOpen(true);
          }}
          onClick={() => {
            if (!isOpen) {
              setSearchQuery('');
              setIsOpen(true);
            }
          }}
          onChange={(e) => {
            const next = e.target.value;
            setSearchQuery(next);
            if (!isOpen) setIsOpen(true);
            const exact =
              BAR_ILAN_ACTIVE_INGREDIENTS.find(
                (item) => item.toLowerCase() === next.trim().toLowerCase()
              ) || resolveBarIlanPresetMaterial(next.trim());
            onPendingInputChange?.(Boolean(next.trim()) && !exact);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setIsOpen(false);
              setSearchQuery('');
              onPendingInputChange?.(false);
            } else if (e.key === 'Enter' && isOpen) {
              e.preventDefault();
              if (filteredOptions.length === 1) {
                handleSelectOption(filteredOptions[0]);
              }
            }
          }}
          placeholder={value ? value : 'חפש או בחר חומר פעיל...'}
          dir={hasLatinText ? 'ltr' : 'rtl'}
          className={`w-full bg-slate-50 border border-slate-200 rounded-xl py-3 text-sm text-slate-800 focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none transition-all placeholder:text-slate-400 ${
            hasLatinText
              ? 'pl-14 pr-3.5 text-left font-bold'
              : 'pr-3.5 pl-14 text-right font-medium'
          } ${
            isOpen && value && !searchQuery
              ? 'placeholder:text-slate-700 placeholder:font-bold'
              : ''
          }`}
          data-testid="bar-ilan-searchable-material-input"
        />

        <div className="absolute left-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
          {value && !isOpen && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClearPresetSelection();
                setSearchQuery('');
                onPendingInputChange?.(false);
              }}
              className="p-1 text-slate-400 hover:text-slate-600 rounded-md hover:bg-slate-200/60"
              title="נקה בחירה"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (isOpen) {
                setIsOpen(false);
                setSearchQuery('');
                onPendingInputChange?.(false);
              } else {
                setSearchQuery('');
                setIsOpen(true);
                searchInputRef.current?.focus();
              }
            }}
            className="p-1 text-slate-400 hover:text-blue-600 rounded-md hover:bg-slate-200/60"
            title="פתח רשימת חומרים"
          >
            {isOpen ? (
              <Search className="w-4 h-4 text-blue-500" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>

      {isOpen && (
        <div
          className="absolute right-0 min-w-full w-max max-w-[calc(100vw-3rem)] mt-1.5 bg-white border border-slate-200 rounded-2xl shadow-2xl z-40 overflow-hidden animate-fade-in"
          data-testid="bar-ilan-material-dropdown"
        >
          <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
            {filteredOptions.length > 0 ? (
              filteredOptions.map((option) => {
                const isSelected =
                  value === option || resolveBarIlanPresetMaterial(value) === option;
                const defaultPpm = BAR_ILAN_DEFAULT_DOSAGES_PPM[option];
                return (
                  <button
                    key={option}
                    type="button"
                    onClick={() => handleSelectOption(option)}
                    dir="ltr"
                    className={`w-full px-4 py-2.5 text-left text-sm font-bold flex items-center justify-between gap-3 transition-colors ${
                      isSelected
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span className="flex items-center gap-2 flex-wrap min-w-0">
                      <span className="whitespace-nowrap">{option}</span>
                      <FracBadge material={option} size="xs" />
                    </span>
                    <span className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 whitespace-nowrap">
                        {defaultPpm} PPM
                      </span>
                      {isSelected && <Check className="w-4 h-4 text-blue-600" />}
                    </span>
                  </button>
                );
              })
            ) : (
              <div className="px-4 py-3.5 text-xs text-slate-400 text-center font-medium">
                לא נמצא חומר תואם ברשימה הקבועה
              </div>
            )}
          </div>

          {/* Explicit Manual Entry Option */}
          <div className="border-t border-slate-200 bg-slate-50 p-2">
            <button
              type="button"
              onClick={handleManualClick}
              data-testid="bar-ilan-manual-option-btn"
              className="w-full px-3.5 py-2.5 rounded-xl text-xs font-black text-indigo-700 hover:bg-indigo-50 border border-indigo-100 hover:border-indigo-200 bg-white transition-all flex items-center justify-center gap-2 shadow-sm"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>הזנת חומר ידנית</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
