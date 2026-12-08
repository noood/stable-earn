"use client";

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { getTabStops } from "@/app/components/tab-stops";
import { useAnchoredPopover } from "@/app/components/use-anchored-popover";
import { useDismissiblePopover } from "@/app/components/use-dismissible-popover";
import { usePopoverPresence } from "@/app/components/use-transition-presence";
import { ActionButton } from "@/app/components/ui";
import { formatShortDate } from "@/lib/product-overrides";

export function PurchaseDateInput({ value, durationDays, disabled, onChange }: { value: string | null; durationDays: number; disabled: boolean; onChange: (value: string | null) => void }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  const focusActiveDay = useRef(false);
  const calendarId = useId();
  const dateLabelId = useId();
  const selectedDate = parseCalendarDate(value);
  const [open, setOpen] = useState(false);
  const [visibleMonth, setVisibleMonth] = useState(() => firstCalendarMonth(selectedDate ?? todayCalendarDate()));
  const [activeDay, setActiveDay] = useState<string | null>(null);
  const { present, dismissImmediately } = usePopoverPresence(open, setOpen, menuRef);
  const position = useAnchoredPopover(open, dismissImmediately, buttonRef, menuRef);
  const maturity = value ? new Date(`${value}T00:00:00Z`) : null;
  maturity?.setUTCDate(maturity.getUTCDate() + durationDays);
  useDismissiblePopover(open, setOpen, buttonRef, menuRef, { closeOnScroll: false });

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!open || !focusOnOpen.current || !menu) return;
    focusOnOpen.current = false;
    const firstFocus = menu.querySelector<HTMLElement>('[aria-selected="true"]')
      ?? menu.querySelector<HTMLElement>('[aria-current="date"]')
      ?? menu.querySelector("button");
    firstFocus?.focus({ preventScroll: true });
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !focusActiveDay.current) return;
    focusActiveDay.current = false;
    menuRef.current?.querySelector<HTMLElement>('[role="gridcell"][tabindex="0"]')?.focus({ preventScroll: true });
  }, [activeDay, open, visibleMonth]);

  function toggleCalendar(event: MouseEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (!open) {
      focusOnOpen.current = event.detail === 0;
      setVisibleMonth(firstCalendarMonth(selectedDate ?? todayCalendarDate()));
      setActiveDay(null);
    }
    setOpen((current) => !current);
  }

  function closeCalendar() {
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  }

  function chooseDate(date: string | null) {
    onChange(date);
    closeCalendar();
  }

  function moveActiveDay(to: Date) {
    focusActiveDay.current = true;
    setVisibleMonth(firstCalendarMonth(to));
    setActiveDay(calendarDateValue(to));
  }

  function handleCalendarKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeCalendar();
      return;
    }
    const target = event.target;
    if (target instanceof HTMLElement && target.dataset.day) {
      const from = parseCalendarDate(target.dataset.day);
      const to = from && calendarKeyTarget(from, event.key, event.shiftKey);
      if (from && to) {
        event.preventDefault();
        moveActiveDay(to);
        return;
      }
    }
    if (event.key !== "Tab") return;
    const menu = event.currentTarget;
    const tabStops = getTabStops(menu);
    const focused = document.activeElement;
    if (event.shiftKey && (focused === menu || focused === tabStops[0])) {
      event.preventDefault();
      closeCalendar();
    } else if (!event.shiftKey && (focused === menu || focused === tabStops[tabStops.length - 1])) {
      // The portal sits at the end of body: continue after the trigger instead of leaving the page.
      const pageTabStops = getTabStops(document.body).filter((element) => !menu.contains(element));
      const next = pageTabStops[pageTabStops.indexOf(buttonRef.current!) + 1];
      if (next) {
        event.preventDefault();
        next.focus();
      }
      setOpen(false);
    }
  }

  const calendarDays = calendarMonthDays(visibleMonth);
  const selectedValue = selectedDate ? calendarDateValue(selectedDate) : null;
  const todayValue = calendarDateValue(todayCalendarDate());
  const visibleMonthIndex = visibleMonth.getUTCMonth();
  const inVisibleMonth = (value: string | null) => value !== null && calendarDays.some((day) => calendarDateValue(day) === value && day.getUTCMonth() === visibleMonthIndex);
  // One tab stop in the grid; arrow keys move within it.
  const rovingDay = [activeDay, selectedValue, todayValue].find(inVisibleMonth) ?? calendarDateValue(visibleMonth);

  return (
    <div className="manual-field">
      <span className="manual-field-label">买入日</span>
      <button
        ref={buttonRef}
        type="button"
        className={`manual-date-trigger ${value ? "" : "manual-date-trigger-empty"}`}
        aria-label="买入日"
        aria-describedby={dateLabelId}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? calendarId : undefined}
        disabled={disabled}
        onClick={toggleCalendar}
      >
        <span id={dateLabelId}>{selectedDate ? calendarDateLabel(selectedDate) : "选择日期"}</span>
        <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4.5" width="14" height="12.5" rx="2" /><path d="M6.5 2.8v3.4M13.5 2.8v3.4M3 8h14" /></svg>
      </button>
      <span className="manual-field-note">
        {maturity && Number.isFinite(maturity.getTime())
          ? `按 ${durationDays} 天自动计算：${formatShortDate(maturity.toISOString())} 到期`
          : `填写后按 ${durationDays} 天自动计算到期日`}
      </span>
      {present && createPortal(
        <div
          ref={menuRef}
          id={calendarId}
          className="surface-popover anchored-popover calendar-popover popover-motion popover-slide"
          data-open={open}
          data-side={position.side}
          inert={!open}
          aria-hidden={open ? undefined : true}
          role="dialog"
          aria-label="选择买入日"
          style={{ top: position.top, left: position.left }}
          onKeyDown={handleCalendarKeyDown}
        >
          <div className="calendar-header">
            <button type="button" className="icon-button calendar-header-button" aria-label="上个月" disabled={disabled} onClick={() => setVisibleMonth((current) => shiftCalendarMonth(current, -1))}>‹</button>
            <p>{visibleMonth.getUTCFullYear()} 年 {visibleMonthIndex + 1} 月</p>
            <button type="button" className="icon-button calendar-header-button" aria-label="下个月" disabled={disabled} onClick={() => setVisibleMonth((current) => shiftCalendarMonth(current, 1))}>›</button>
          </div>
          <div className="calendar-weekdays" aria-hidden="true">{["一", "二", "三", "四", "五", "六", "日"].map((day) => <span key={day}>{day}</span>)}</div>
          <div className="calendar-days" role="grid" aria-label={`${visibleMonth.getUTCFullYear()} 年 ${visibleMonthIndex + 1} 月`}>
            {Array.from({ length: calendarDays.length / 7 }, (_, week) => <div key={week} role="row">
              {calendarDays.slice(week * 7, week * 7 + 7).map((day) => {
                const dayValue = calendarDateValue(day);
                return <button
                  key={dayValue}
                  type="button"
                  role="gridcell"
                  data-day={dayValue}
                  tabIndex={dayValue === rovingDay ? 0 : -1}
                  aria-label={calendarDayAriaLabel(day)}
                  aria-selected={dayValue === selectedValue}
                  aria-current={dayValue === todayValue ? "date" : undefined}
                  data-outside={day.getUTCMonth() !== visibleMonthIndex ? "true" : undefined}
                  disabled={disabled}
                  onClick={() => chooseDate(dayValue)}
                >{day.getUTCDate()}</button>;
              })}
            </div>)}
          </div>
          <div className="calendar-footer">
            <ActionButton type="button" variant="text" size="small" disabled={disabled || !value} onClick={() => chooseDate(null)}>清除</ActionButton>
            <ActionButton type="button" variant="text" size="small" disabled={disabled} onClick={() => chooseDate(todayValue)}>今天</ActionButton>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

export function parseCalendarDate(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

function todayCalendarDate() {
  const today = new Date();
  return new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
}

function firstCalendarMonth(date: Date) { return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)); }
function shiftCalendarMonth(date: Date, offset: number) { return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1)); }
/** Date a grid key moves to (Monday-first weeks), or null for keys the grid does not handle. */
function calendarKeyTarget(date: Date, key: string, shift: boolean) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const weekday = (date.getUTCDay() + 6) % 7;
  const shiftMonths = (months: number) => {
    const target = new Date(Date.UTC(year, month + months, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, lastDay)));
  };
  switch (key) {
    case "ArrowLeft": return new Date(Date.UTC(year, month, day - 1));
    case "ArrowRight": return new Date(Date.UTC(year, month, day + 1));
    case "ArrowUp": return new Date(Date.UTC(year, month, day - 7));
    case "ArrowDown": return new Date(Date.UTC(year, month, day + 7));
    case "Home": return new Date(Date.UTC(year, month, day - weekday));
    case "End": return new Date(Date.UTC(year, month, day + (6 - weekday)));
    case "PageUp": return shiftMonths(shift ? -12 : -1);
    case "PageDown": return shiftMonths(shift ? 12 : 1);
    default: return null;
  }
}
function calendarDateValue(date: Date) { return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`; }
function calendarDateLabel(date: Date) { return `${date.getUTCFullYear()} / ${String(date.getUTCMonth() + 1).padStart(2, "0")} / ${String(date.getUTCDate()).padStart(2, "0")}`; }
function calendarDayAriaLabel(date: Date) { return `${date.getUTCFullYear()} 年 ${date.getUTCMonth() + 1} 月 ${date.getUTCDate()} 日`; }
function calendarMonthDays(month: Date) {
  const firstWeekday = (month.getUTCDay() + 6) % 7;
  const start = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1 - firstWeekday));
  return Array.from({ length: 42 }, (_, index) => new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + index)));
}
