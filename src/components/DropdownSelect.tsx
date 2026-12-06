import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface DropdownOption {
  value: string;
  label: string;
}

interface DropdownSelectProps {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  prefix?: string;
  ariaLabel?: string;
  variant?: 'frosted' | 'surface';
  size?: 'sm' | 'md';
  align?: 'left' | 'right';
  className?: string;
}

export const DropdownSelect: React.FC<DropdownSelectProps> = ({
  value,
  options,
  onChange,
  prefix,
  ariaLabel,
  size = 'md',
  align = 'left',
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const handlePointer = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const heightClass = size === 'sm' ? 'h-9 px-3.5 text-[12.5px]' : 'h-10 px-4 text-[13px]';

  return (
    <div ref={rootRef} className={`relative inline-block ${className}`}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`btn-tactile ${heightClass} rounded-full bg-white hover:bg-[#F7F7F8] border border-[#E4E4E7] hover:border-[#D4D4D8] text-[#18181B] font-medium flex items-center justify-between gap-2.5 cursor-pointer whitespace-nowrap w-full`}
      >
        <span className="truncate">
          {prefix ? `${prefix}${selected?.label ?? ''}` : (selected?.label ?? '')}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[#71717A] shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className={`animate-panel-pop absolute top-[calc(100%+6px)] ${
            align === 'right' ? 'right-0 origin-top-right' : 'left-0 origin-top-left'
          } min-w-full w-max max-w-[260px] rounded-2xl bg-white border border-[#E5E7EB] shadow-[0_12px_32px_-8px_rgba(15,23,42,0.14)] p-1.5 z-50`}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full px-3 py-2 rounded-xl text-[12.5px] flex items-center justify-between gap-3 text-left cursor-pointer transition-colors ${
                  isSelected
                    ? 'bg-[#F4F4F5] text-[#0D0D0D] font-semibold'
                    : 'text-[#52525B] hover:bg-[#F7F7F8] hover:text-[#0D0D0D]'
                }`}
              >
                <span className="truncate">{opt.label}</span>
                {isSelected && <Check className="w-3.5 h-3.5 text-[#0D0D0D] shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
