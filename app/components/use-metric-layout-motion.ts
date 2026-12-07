import { useLayoutEffect, useRef, type RefObject } from "react";
import { readMotionDuration } from "./css-time";

type Layout = { width: number; labels: string; rows: number[]; ready: boolean };

function readLayout(panel: HTMLElement, busy: boolean): Layout {
  const tracks = getComputedStyle(panel).gridTemplateRows.trim().split(/\s+/);
  return {
    width: panel.getBoundingClientRect().width,
    labels: [...panel.querySelectorAll(".metric-item > :first-child")].map((label) => label.textContent).join("\u001f"),
    rows: tracks.every((track) => /^\d+(?:\.\d+)?px$/.test(track)) ? tracks.map(parseFloat) : [],
    ready: !busy && !panel.querySelector(".skeleton-value"),
  };
}

/** Keep shared title/value tracks aligned while changed copy gains or loses a line. */
export function useMetricLayoutMotion(panelRef: RefObject<HTMLElement | null>, busy: boolean) {
  const previous = useRef<Layout | undefined>(undefined);
  const active = useRef<Animation | undefined>(undefined);

  // Measure after React changes the copy, before the browser paints the new layout.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const before = previous.current;
    const labels = [...panel.querySelectorAll(".metric-item > :first-child")].map((label) => label.textContent).join("\u001f");
    const width = panel.getBoundingClientRect().width;
    if (before && before.labels === labels && Math.abs(before.width - width) < .5 && before.ready === !busy) return;

    const visibleRows = active.current ? readLayout(panel, busy).rows : before?.rows;
    active.current?.cancel();
    active.current = undefined;
    delete panel.dataset.metricLayoutMoving;
    const next = readLayout(panel, busy);
    previous.current = next;
    if (!before?.ready || !next.ready || Math.abs(before.width - next.width) >= .5
      || !visibleRows?.length || visibleRows.length !== next.rows.length
      || visibleRows.every((height, index) => Math.abs(height - next.rows[index]) < .5)
      || !matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
    const duration = readMotionDuration(getComputedStyle(panel), "--motion-panel");
    if (!duration) return;

    panel.dataset.metricLayoutMoving = "true";
    const animation = panel.animate([
      { gridTemplateRows: visibleRows.map((height) => `${height}px`).join(" ") },
      { gridTemplateRows: next.rows.map((height) => `${height}px`).join(" ") },
    ], { duration, easing: "ease-out", fill: "both" });
    active.current = animation;
    void animation.finished.then(() => {
      if (active.current !== animation) return;
      active.current = undefined;
      animation.cancel();
      delete panel.dataset.metricLayoutMoving;
    }, () => {});
  });

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const preference = matchMedia("(prefers-reduced-motion: no-preference)");
    const settle = () => {
      active.current?.cancel();
      active.current = undefined;
      delete panel.dataset.metricLayoutMoving;
      previous.current = readLayout(panel, panel.getAttribute("aria-busy") === "true");
    };
    const observer = new ResizeObserver(() => {
      const width = panel.getBoundingClientRect().width;
      if (previous.current && Math.abs(width - previous.current.width) >= .5) settle();
      else if (!active.current) previous.current = readLayout(panel, panel.getAttribute("aria-busy") === "true");
    });
    observer.observe(panel);
    const respectPreference = () => { if (!preference.matches) settle(); };
    preference.addEventListener("change", respectPreference);
    return () => {
      observer.disconnect();
      preference.removeEventListener("change", respectPreference);
      active.current?.cancel();
      active.current = undefined;
      delete panel.dataset.metricLayoutMoving;
    };
  }, [panelRef]);
}
