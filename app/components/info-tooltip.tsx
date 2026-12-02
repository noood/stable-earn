"use client";

import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { POPOVER_HOVER_OPEN_DELAY_MS } from "@/app/components/popover-timing";
import { useAnchoredPopover } from "@/app/components/use-anchored-popover";
import { useDismissiblePopover } from "@/app/components/use-dismissible-popover";
import { usePopoverPresence } from "@/app/components/use-transition-presence";

type InfoTooltipProps =
  | { trigger: "text"; label: string; children: string }
  | { trigger?: "icon"; label: string; children: ReactNode }
  | {
      trigger: "action";
      label: string;
      icon: ReactNode;
      className: string;
      disabled?: boolean;
      busy?: boolean;
      onActivate?: () => void;
      children: string;
    };

export function InfoTooltip(props: InfoTooltipProps) {
  const { trigger, children } = props;
  const id = useId();
  const triggerRef = useRef<HTMLElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchActivation = useRef(false);
  const [open, setOpen] = useState(false);
  const { present, dismissImmediately } = usePopoverPresence(open, setOpen, tooltipRef);
  const position = useAnchoredPopover(open, dismissImmediately, triggerRef, tooltipRef, trigger === "action" ? "end" : "start");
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
    if (!open && hoverTimer.current === null) hoverTimer.current = setTimeout(show, POPOVER_HOVER_OPEN_DELAY_MS);
  }

  function close() {
    cancelClose();
    cancelHoverOpen();
    setOpen(false);
  }

  function scheduleClose() {
    cancelHoverOpen();
    cancelClose();
    // Leave time to move from the trigger into its explanation.
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      if (trigger === "text" || document.activeElement !== triggerRef.current) setOpen(false);
    }, trigger === "text" ? 40 : 150);
  }

  useEffect(() => () => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
  }, []);

  const anchor = {
    ref: (element: HTMLElement | null) => { triggerRef.current = element; },
    "aria-describedby": open ? id : undefined,
  };

  return <>
    {trigger === "text"
      ? <span {...anchor} className="text-tooltip-trigger" aria-description={children}
          onPointerEnter={scheduleHoverOpen}
          onPointerLeave={(event) => { if (event.pointerType !== "touch") scheduleClose(); }}
          onPointerDown={(event) => { touchActivation.current = event.pointerType === "touch"; }}
          onPointerCancel={() => { touchActivation.current = false; }}
          onClick={() => {
            if (!touchActivation.current) return;
            touchActivation.current = false;
            if (open) close();
            else show();
          }}>{props.label}</span>
      : trigger === "action"
        ? <button {...anchor} type="button" className={props.className}
            aria-label={props.label} aria-disabled={props.disabled} aria-busy={props.busy}
            onPointerEnter={scheduleHoverOpen}
            onPointerLeave={scheduleClose} onFocus={show} onBlur={close}
            onClick={() => { close(); if (!props.disabled) props.onActivate?.(); }}>{props.icon}</button>
      : <button {...anchor} type="button" className="icon-button info-tooltip-trigger" aria-label={props.label} onPointerEnter={scheduleHoverOpen} onPointerLeave={scheduleClose} onFocus={show} onBlur={close} onClick={show}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" /><path d="M10 9v5M10 6v.1" /></svg>
        </button>}
    {present && createPortal(
      <div
        ref={tooltipRef}
        id={id}
        role="tooltip"
        className={`surface-popover anchored-popover popover-motion info-tooltip${trigger === "text" || trigger === "action" ? " info-tooltip-compact" : ""}`}
        data-open={open}
        inert={!open}
        aria-hidden={open ? undefined : true}
        style={{ top: position.top, left: position.left }}
        onMouseEnter={cancelClose}
        onMouseLeave={scheduleClose}
      >
        {children}
      </div>,
      document.body,
    )}
  </>;
}
