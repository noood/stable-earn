"use client";

import { useEffect, useId, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { POPOVER_HOVER_CLOSE_DELAY_MS, POPOVER_HOVER_OPEN_DELAY_MS, TEXT_TOOLTIP_HOVER_OPEN_DELAY_MS } from "@/app/components/popover-timing";
import { isRestoringFocus, restoreFocus } from "@/app/components/focus-restore";
import { useAnchoredPopover } from "@/app/components/use-anchored-popover";
import { useDismissiblePopover } from "@/app/components/use-dismissible-popover";
import { usePopoverPresence } from "@/app/components/use-transition-presence";
import { useWindowRefocus } from "@/app/components/use-window-refocus";

type InfoTooltipProps =
  | { trigger: "text"; label: string; labelContent?: ReactNode; focusable?: boolean; children: string; preferredSide?: "above"; popoverClassName?: string; action?: { label: string; onActivate: () => void } }
  | { trigger?: "icon"; label: string; children: ReactNode }
  | {
      trigger: "action";
      label: string;
      icon: ReactNode;
      className: string;
      disabled?: boolean;
      busy?: boolean;
      opensDialog?: boolean;
      onActivate?: () => void;
      children: string;
    };

export function InfoTooltip(props: InfoTooltipProps) {
  const { trigger, children } = props;
  const action = trigger === "text" ? props.action : undefined;
  const actionRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const triggerRef = useRef<HTMLElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchActivation = useRef(false);
  const keyboardFocus = useRef(false);
  const windowRefocus = useWindowRefocus();
  const [open, setOpen] = useState(false);
  const { present, dismissImmediately } = usePopoverPresence(open, setOpen, tooltipRef);
  const position = useAnchoredPopover(open, dismissImmediately, triggerRef, tooltipRef,
    trigger === "action" ? "end" : "start", false, trigger === "text" ? props.preferredSide : undefined);
  const hoverOpenDelay = trigger === "text" ? TEXT_TOOLTIP_HOVER_OPEN_DELAY_MS : POPOVER_HOVER_OPEN_DELAY_MS;
  useDismissiblePopover(open, setOpen, triggerRef, tooltipRef, { closeOnScroll: false });

  function cancelClose() {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }

  function cancelHoverOpen() {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }

  function show() {
    cancelClose();
    cancelHoverOpen();
    setOpen(true);
  }

  function scheduleHoverOpen(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === "touch" || event.buttons !== 0) return;
    cancelClose();
    if (!open && hoverTimer.current === null) hoverTimer.current = setTimeout(show, hoverOpenDelay);
  }

  function close() {
    cancelClose();
    cancelHoverOpen();
    setOpen(false);
  }

  function blur(event: FocusEvent<HTMLElement>) {
    // A tooltip that keyboard focus was showing comes back when the tab or window is active again.
    windowRefocus.blur(event.currentTarget, keyboardFocus.current && open);
    close();
  }

  function focus(event: FocusEvent<HTMLElement>) {
    // Focus handed back by a closing dialog is not a new interaction; keep how it was opened.
    if (isRestoringFocus()) return;
    const restore = windowRefocus.focus();
    if (restore !== null) {
      // The browser re-focuses the element when the tab or window becomes active again. A mouse-focused
      // trigger (after a click or a closed dialog) stays quiet.
      if (restore) show();
      return;
    }
    keyboardFocus.current = event.currentTarget.matches(":focus-visible");
    if (touchActivation.current && !keyboardFocus.current) return;
    show();
  }

  function scheduleClose() {
    cancelHoverOpen();
    cancelClose();
    // Leave time to move from the trigger into its explanation.
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      if (action && tooltipRef.current?.contains(document.activeElement)) return;
      if (trigger === "text" || !keyboardFocus.current || document.activeElement !== triggerRef.current) setOpen(false);
    }, POPOVER_HOVER_CLOSE_DELAY_MS);
  }

  useEffect(() => () => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
  }, []);

  const anchor = {
    ref: (element: HTMLElement | null) => { triggerRef.current = element; },
    "aria-describedby": open ? id : undefined,
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      keyboardFocus.current = false;
      touchActivation.current = event.pointerType === "touch";
      cancelHoverOpen();
    },
    onPointerCancel: () => { touchActivation.current = false; },
    onPointerLeave: (event: PointerEvent<HTMLElement>) => { if (event.pointerType !== "touch") scheduleClose(); },
    onKeyDown: () => { keyboardFocus.current = true; },
  };

  return <>
    {trigger === "text" && action
      ? <button {...anchor} type="button" className="text-tooltip-trigger text-tooltip-button"
          aria-describedby={undefined} aria-haspopup="dialog" aria-controls={open ? id : undefined} aria-expanded={open}
          onPointerEnter={scheduleHoverOpen}
          onBlur={(event) => {
            if (!tooltipRef.current?.contains(event.relatedTarget)) close();
          }}
          onClick={() => { if (open && touchActivation.current) close(); else show(); }}
          onKeyDown={(event) => {
            if (event.key === "Tab" && !event.shiftKey && open && actionRef.current) {
              event.preventDefault();
              actionRef.current.focus();
            }
          }}>{props.label}</button>
      : trigger === "text"
      ? <span {...anchor} className="text-tooltip-trigger" aria-description={children}
          tabIndex={props.focusable ? 0 : undefined}
          onPointerEnter={scheduleHoverOpen}
          onFocus={props.focusable ? focus : undefined}
          onBlur={props.focusable ? blur : undefined}
          onClick={(event) => {
            if (!touchActivation.current) return;
            touchActivation.current = false;
            event.preventDefault();
            if (open) close();
            else show();
          }}>{props.labelContent ?? props.label}</span>
      : trigger === "action"
        ? <button {...anchor} type="button" className={props.className}
            aria-label={props.label} aria-disabled={props.disabled} aria-busy={props.busy} aria-haspopup={props.opensDialog ? "dialog" : undefined}
            onPointerEnter={props.opensDialog ? undefined : scheduleHoverOpen}
            onPointerMove={props.opensDialog ? scheduleHoverOpen : undefined}
            onFocus={focus}
            onBlur={blur}
            onClick={() => {
              close();
              if (props.disabled || !props.onActivate) return;
              // A dialog can return focus and uncover a stationary pointer without a new tooltip interaction.
              if (props.opensDialog) dismissImmediately();
              props.onActivate();
            }}>{props.icon}</button>
      : <button {...anchor} type="button" className="icon-button info-tooltip-trigger" aria-label={props.label} onPointerEnter={scheduleHoverOpen} onFocus={focus} onBlur={blur} onClick={show}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" /><path d="M10 9v5M10 6v.1" /></svg>
        </button>}
    {present && createPortal(
      <div
        ref={tooltipRef}
        id={id}
        role={action ? "dialog" : "tooltip"}
        aria-label={action ? props.label : undefined}
        className={`surface-popover anchored-popover popover-motion info-tooltip${trigger === "text" || trigger === "action" ? " info-tooltip-compact" : ""}${trigger === "text" && props.popoverClassName ? ` ${props.popoverClassName}` : ""}`}
        data-open={open}
        inert={!open}
        aria-hidden={open ? undefined : true}
        style={{ top: position.top, left: position.left }}
        onPointerEnter={(event) => { if (event.pointerType !== "touch") cancelClose(); }}
        onPointerLeave={anchor.onPointerLeave}
      >
        {children}
        {action && <button ref={actionRef} type="button" className="button button-text button-text-inline-action"
          aria-haspopup="dialog"
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Tab") {
              if (triggerRef.current) restoreFocus(triggerRef.current);
              close();
              if (event.key === "Escape" || event.shiftKey) event.preventDefault();
            }
          }}
          onBlur={() => close()}
          onClick={() => {
            if (triggerRef.current) restoreFocus(triggerRef.current);
            dismissImmediately();
            action.onActivate();
          }}>{action.label}</button>}
      </div>,
      document.body,
    )}
  </>;
}
