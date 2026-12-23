"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

/** Keep portal panels anchored, inside the viewport, and hidden when their trigger is clipped. */
export function useAnchoredPopover<TTrigger extends HTMLElement, TPanel extends HTMLElement>(
  open: boolean,
  onAnchorHidden: () => void,
  triggerRef: RefObject<TTrigger | null>,
  panelRef: RefObject<TPanel | null>,
  align: "start" | "end" = "start",
  anchorToParent = false,
  preferredSide: "above" | "below" = "below",
) {
  const [position, setPosition] = useState({ top: 0, left: 0, side: "below" as "above" | "below" });

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!open || !trigger || !panel) return;

    const anchorElement = (anchorToParent && trigger.parentElement) || trigger;
    const updatePosition = () => {
      const anchor = anchorElement.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      const rootStyle = getComputedStyle(document.documentElement);
      const gutter = spacingPixels(rootStyle, "--space-3");
      const gap = spacingPixels(rootStyle, "--space-2");
      const preferredLeft = align === "end" ? anchor.right - bounds.width : anchor.left;
      const left = Math.max(gutter, Math.min(preferredLeft, window.innerWidth - bounds.width - gutter));
      const fitsBelow = window.innerHeight - anchor.bottom >= bounds.height + gap;
      const fitsAbove = anchor.top >= bounds.height + gap + gutter;
      const side = fitsAbove && (preferredSide === "above" || !fitsBelow) ? "above" : "below";
      const preferredTop = side === "below" ? anchor.bottom + gap : anchor.top - bounds.height - gap;
      const top = Math.max(gutter, Math.min(preferredTop, window.innerHeight - bounds.height - gutter));
      setPosition((current) => current.top === top && current.left === left && current.side === side ? current : { top, left, side });
    };

    updatePosition();
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    const sizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updatePosition);
    sizeObserver?.observe(panel);
    if (anchorElement !== trigger) sizeObserver?.observe(anchorElement);
    const visibilityObserver = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => {
      if (entry && (!entry.isIntersecting || entry.intersectionRect.width <= 0 || entry.intersectionRect.height <= 0)) onAnchorHidden();
    });
    visibilityObserver?.observe(trigger);

    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
      sizeObserver?.disconnect();
      visibilityObserver?.disconnect();
    };
  }, [align, anchorToParent, onAnchorHidden, open, panelRef, preferredSide, triggerRef]);

  return position;
}

function spacingPixels(style: CSSStyleDeclaration, name: string) {
  const value = style.getPropertyValue(name).trim();
  return parseFloat(value) * (value.endsWith("rem") ? parseFloat(style.fontSize) : 1);
}
