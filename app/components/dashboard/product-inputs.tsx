"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CheckIcon } from "@/app/components/ui";
import { InfoTooltip } from "@/app/components/info-tooltip";
import { useDismissiblePopover } from "@/app/components/use-dismissible-popover";
import { useAnchoredPopover } from "@/app/components/use-anchored-popover";
import { usePopoverPresence } from "@/app/components/use-transition-presence";
import type { Asset } from "@/lib/domain";
import { plainDecimalText } from "@/lib/input-number-text";

type InlineSelectProps = {
  ariaLabel: string;
  value: string;
  options: Array<{ value: string; label: string; icon?: ReactNode; description?: string }>;
  disabled: boolean;
  className?: string;
  menuClassName?: string;
  emptyValueLabel?: string;
  iconOnly?: boolean;
  anchorToParent?: boolean;
  onChange: (value: string) => void;
};

export function InlineSelect({ ariaLabel, value, options, disabled, className = "", menuClassName = "", emptyValueLabel, iconOnly = false, anchorToParent = false, onChange }: InlineSelectProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const { present, dismissImmediately } = usePopoverPresence(open, setOpen, menuRef);
  const position = useAnchoredPopover(open, dismissImmediately, buttonRef, menuRef, iconOnly ? "end" : "start", anchorToParent);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = options[selectedIndex];
  const selectedLabel = selected?.label ?? (value === "" ? emptyValueLabel ?? "" : value);
  const activeOption = options[activeIndex];
  useDismissiblePopover(open, setOpen, buttonRef, menuRef, { closeOnScroll: false });

  function openMenu() {
    if (disabled || options.length === 0) return;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }

  function selectOption(index: number) {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    setOpen(false);
    buttonRef.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        openMenu();
      }
      return;
    }

    if (event.key === "Tab") {
      setOpen(false);
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((current) => (current + direction + options.length) % options.length);
      return;
    }

    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActiveIndex(event.key === "Home" ? 0 : Math.max(0, options.length - 1));
      return;
    }

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectOption(activeIndex);
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        className={`inline-select-trigger${iconOnly ? " inline-select-trigger-icon" : ""} ${className}`}
        aria-label={ariaLabel}
        aria-describedby={iconOnly ? `${menuId}-value` : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-activedescendant={open && activeOption ? `${menuId}-option-${activeIndex}` : undefined}
        disabled={disabled}
        onClick={() => open ? setOpen(false) : openMenu()}
        onKeyDown={handleKeyDown}
      >
        {!iconOnly && <span className={selected?.icon ? "inline-select-label-with-icon" : undefined}>{selected?.icon}{selectedLabel}</span>}
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
      </button>
      {iconOnly && <span id={`${menuId}-value`} className="sr-only">{selectedLabel}</span>}
      {present && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          className={`surface-popover anchored-popover inline-select-menu popover-motion popover-slide ${menuClassName}`}
          data-open={open}
          data-side={position.side}
          inert={!open}
          aria-hidden={open ? undefined : true}
          role="listbox"
          aria-label={ariaLabel}
          style={{ top: position.top, left: position.left }}
          onKeyDown={handleKeyDown}
        >
          {options.map((option, index) => <div
            key={option.value}
            id={`${menuId}-option-${index}`}
            role="option"
            aria-selected={option.value === value}
            aria-describedby={option.description ? `${menuId}-description-${index}` : undefined}
            data-active={index === activeIndex}
            onMouseDown={(event) => event.preventDefault()}
            onPointerMove={(event) => {
              if (event.pointerType !== "touch" && event.buttons === 0) setActiveIndex(index);
            }}
            onClick={(event) => {
              if (!event.defaultPrevented && event.target instanceof Node && event.currentTarget.contains(event.target)) selectOption(index);
            }}
          >
            <span className={option.icon ? "inline-select-label-with-icon" : undefined}>
              {option.icon}
              {open && option.description ? <InfoTooltip trigger="text" label={option.label} preferredSide="above" popoverClassName="inline-select-option-tooltip">{option.description}</InfoTooltip> : option.label}
            </span>
            <span className="inline-select-check" aria-hidden="true">{option.value === value && <CheckIcon />}</span>
            {option.description && <span id={`${menuId}-description-${index}`} hidden>{option.description}</span>}
          </div>)}
        </div>,
        document.body,
      )}
    </>
  );
}

const limitModeOptions = [{ value: "limited", label: "限额" }, { value: "unlimited", label: "不限额" }];

export function ManualLimitInput({ value, unlimited, placeholder, disabled, onChange }: { value: number | null; unlimited: boolean; placeholder?: number; disabled: boolean; onChange: (value: number | null, unlimited: boolean) => void }) {
  const modeControl = <InlineSelect ariaLabel="首档额度类型" value={unlimited ? "unlimited" : "limited"} options={limitModeOptions} iconOnly disabled={disabled} onChange={(mode) => {
    if ((mode === "unlimited") !== unlimited) onChange(null, mode === "unlimited");
  }} />;
  return <ManualNumberInput label="首档额度" value={value} readOnlyValue={unlimited ? "不限额" : undefined} placeholder={placeholder} trailingControl={modeControl} disabled={disabled} maxDecimals={8} onChange={(nextValue) => onChange(nextValue !== null && nextValue > 0 ? nextValue : null, false)} />;
}

export function ManualAprInput({ value, placeholder, note, explanation, disabled, onChange }: { value: number | null; placeholder?: number; note?: string; explanation?: ReactNode; disabled: boolean; onChange: (value: number | null) => void }) {
  return <ManualNumberInput label="APR" value={value} placeholder={placeholder} suffix="%" note={note} explanation={explanation} disabled={disabled} maxDecimals={4} onChange={onChange} />;
}

export function ManualTermInput({ label = "期限", value, disabled, onChange }: { label?: string; value: number | null; disabled: boolean; onChange: (value: number | null) => void }) {
  return <ManualNumberInput label={label} value={value} placeholder="填写" suffix="天" disabled={disabled} maxDecimals={2} onChange={(termDays) => onChange(termDays !== null && termDays > 0 ? termDays : null)} />;
}

function ManualNumberInput({ label, value, readOnlyValue, placeholder, suffix, note, explanation, trailingControl, disabled, maxDecimals, onChange }: { label: string; value: number | null; readOnlyValue?: string; placeholder?: number | string; suffix?: string; note?: string; explanation?: ReactNode; trailingControl?: ReactNode; disabled: boolean; maxDecimals: number; onChange: (value: number | null) => void }) {
  const inputId = useId();
  const [displayValue, setDisplayValue] = useState(value === null ? "" : plainDecimalText(value, maxDecimals));
  const [previousReadOnlyValue, setPreviousReadOnlyValue] = useState(readOnlyValue);
  if (previousReadOnlyValue !== readOnlyValue) {
    setPreviousReadOnlyValue(readOnlyValue);
    setDisplayValue(value === null ? "" : plainDecimalText(value, maxDecimals));
  }

  function updateValue(nextValue: string) {
    const normalized = nextValue.replace(",", ".");
    if (!new RegExp(`^\\d*(?:\\.\\d{0,${maxDecimals}})?$`).test(normalized)) return;
    const nextNumber = normalized === "" ? null : Math.max(0, Number(normalized) || 0);
    setDisplayValue(normalized);
    onChange(nextNumber);
  }

  const placeholderText = typeof placeholder === "number" ? placeholder.toFixed(2) : placeholder ?? "0.00";
  return <div className="manual-field"><span className="manual-field-label"><label htmlFor={inputId}>{label}</label>{explanation && <InfoTooltip label={`${label}说明`}>{explanation}</InfoTooltip>}</span><span className={`manual-field-control ${disabled ? "manual-field-control-disabled" : ""}`}><input id={inputId} type="text" inputMode={readOnlyValue === undefined ? "decimal" : undefined} placeholder={placeholderText} value={readOnlyValue ?? displayValue} readOnly={readOnlyValue !== undefined} onFocus={(event) => event.currentTarget.select()} onChange={(event) => updateValue(event.target.value)} onBlur={() => setDisplayValue(value === null ? "" : String(value))} disabled={disabled} aria-label={label} />{suffix && <span>{suffix}</span>}{trailingControl}</span>{note && <span className="manual-field-note manual-field-note-control">{note}</span>}</div>;
}

export function HoldingInput({ value, asset, disabled, onChange, maxDecimals = 8, leadingControl, trailingContent, id, ariaLabel = `${asset} 产品持仓`, describedBy, valueLabel }: {
  value: number; asset: Asset | "USD"; disabled: boolean; onChange: (value: number) => void;
  maxDecimals?: number; leadingControl?: ReactNode; trailingContent?: ReactNode; id?: string; ariaLabel?: string; describedBy?: string; valueLabel?: string;
}) {
  const [displayValue, setDisplayValue] = useState(value > 0 ? plainDecimalText(value, maxDecimals) : "");
  const [previous, setPrevious] = useState({ value, asset });
  if (previous.value !== value || previous.asset !== asset) {
    setPrevious({ value, asset });
    if (previous.asset !== asset || Number(displayValue) !== value) setDisplayValue(value > 0 ? plainDecimalText(value, maxDecimals) : "");
  }

  function updateValue(nextValue: string) {
    const normalized = nextValue.replace(",", ".");
    const amount = Number(normalized) || 0;
    if (!new RegExp(`^\\d*(?:\\.\\d{0,${maxDecimals}})?$`).test(normalized) || !Number.isFinite(amount)) return;
    setDisplayValue(normalized);
    onChange(amount);
  }

  const Wrapper = leadingControl ? "div" : "label";
  return <Wrapper className={`holding-editor holding-editor-editable ${disabled ? "holding-editor-disabled" : ""}`}>
    {leadingControl ?? <span aria-hidden="true" className="text-muted type-micro pointer-events-none font-normal">{asset}</span>}
    <input id={id} type="text" inputMode="decimal" placeholder="0.00" value={valueLabel ?? displayValue} onFocus={(event) => event.currentTarget.select()} onChange={(event) => updateValue(event.target.value)} onBlur={() => setDisplayValue(value > 0 ? plainDecimalText(value, maxDecimals) : "")} disabled={disabled} aria-label={ariaLabel} aria-describedby={describedBy} className="type-body min-w-0 flex-1 bg-transparent text-left font-semibold tabular-nums outline-none" />
    {trailingContent}
  </Wrapper>;
}
