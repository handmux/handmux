import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import type { ReactNode } from 'react';
import { useBackButton } from '../hooks/useBackButton.js';
import { ChevronDownIcon } from './icons.jsx';

// Our own themed dropdown — a native <select> can't be styled consistently across iOS/Android, and
// its wheel picker clashes with the app's dark modal. A field-styled trigger opens a themed menu;
// it closes on picking an option or on a pointerdown anywhere outside. Pointer-friendly (tap targets,
// no hover dependency). options: [{ value, label }]. value selects the shown/checked option.
export interface DropdownOption {
  value: string;
  label: ReactNode;
}

export interface DropdownProps {
  value: string;
  disabled?: boolean;
  options: readonly DropdownOption[];
  onChange?: (value: string) => void;
  ariaLabel: string;
  inlineLabel?: boolean;
}

export default function Dropdown({ value, options, onChange, ariaLabel, inlineLabel = false, disabled = false }: DropdownProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const selected = options.find((o) => o.value === value) || options[0];

  // Close when a tap/click lands outside the dropdown (capture phase so it beats other handlers).
  useEffect(() => {
    if (!open) return undefined;
    const onDocDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDocDown, true);
    return () => document.removeEventListener('pointerdown', onDocDown, true);
  }, [open]);
  useBackButton(open, () => setOpen(false));
  useLayoutEffect(() => {
    const field = rootRef.current;
    const menu = menuRef.current;
    const body = field?.closest('.bind-sheet-form-body');
    if (!open || !inlineLabel || !field || !menu || !body) return;
    // Fit the floating list inside the sheet's scrollport, including during keyboard resize.
    const place = () => {
      const bounds = body.getBoundingClientRect();
      const rect = field.getBoundingClientRect();
      const above = rect.top - bounds.top - 6;
      const below = bounds.bottom - rect.bottom - 6;
      const up = below < menu.scrollHeight && above > below;
      menu.style.top = up ? 'auto' : '';
      menu.style.bottom = up ? 'calc(100% + 6px)' : '';
      menu.style.maxHeight = Math.max(0, Math.floor(up ? above : below)) + 'px';
    };
    place();
    // Reveal the current choice once. scrollIntoView would also move the form.
    const current = menu.querySelector<HTMLElement>('[aria-selected="true"]');
    if (current && current.offsetTop + current.offsetHeight > menu.clientHeight) {
      menu.scrollTop = current.offsetTop - (menu.clientHeight - current.offsetHeight) / 2;
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(body);
    body.addEventListener('scroll', place);
    return () => {
      observer?.disconnect();
      body.removeEventListener('scroll', place);
    };
  }, [open, inlineLabel, options.length]);

  return (
    <div className="dd" ref={rootRef}>
      <button
        type="button"
        className="field dd-trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((o) => !o)}
      >
        {inlineLabel && <span className="dd-row-label">{ariaLabel}</span>}
        <span className="dd-value">{selected?.label}</span>
        <span className={`dd-caret${open ? ' open' : ''}`}><ChevronDownIcon /></span>
      </button>
      {open && (
        <div className="dd-menu" ref={menuRef} role="listbox">
          {options.map((o) => (
            <button
              type="button"
              key={o.value || '__none__'}
              role="option"
              disabled={disabled}
              aria-selected={o.value === value}
              className={`dd-option${o.value === value ? ' is-selected' : ''}`}
              onClick={() => { onChange?.(o.value); setOpen(false); }}
            >
              <span className="dd-option-label">{o.label}</span>
              {o.value === value && <span className="dd-check" aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
