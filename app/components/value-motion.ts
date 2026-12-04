import { useLayoutEffect, type RefObject } from "react";
import { formatAmount } from "@/lib/domain";
import { readMotionDuration } from "./css-time";

export type MetricMotion = { from: string; id: number };

function numericValue(text: string) {
  if (!/^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/.test(text)) return null;
  const value = Number(text.replace(/[,%]/g, ""));
  return Number.isFinite(value) ? value : null;
}

function flashAttention(element: HTMLElement, step: number) {
  element.dataset.attentionHighlight = String(step);
  const preference = matchMedia("(prefers-reduced-motion: no-preference)");
  const style = getComputedStyle(element);
  const animation = preference.matches ? element.animate([
    { backgroundColor: "color-mix(in srgb, var(--danger-surface) 25%, var(--surface))" },
    { backgroundColor: style.backgroundColor },
  ], {
    duration: readMotionDuration(style, "--motion-value-highlight"),
    easing: "ease-out",
  }) : null;

  const cancel = () => animation?.cancel();
  preference.addEventListener("change", cancel);
  return () => {
    preference.removeEventListener("change", cancel);
    cancel();
    delete element.dataset.attentionHighlight;
  };
}

export function useAttentionHighlight(ref: RefObject<HTMLElement | null>, step?: number) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (element && step !== undefined) return flashAttention(element, step);
  }, [ref, step]);
}

export function useMetricMotion(
  metricRef: RefObject<HTMLDivElement | null>,
  valueRef: RefObject<HTMLSpanElement | null>,
  value: string,
  motion: MetricMotion | undefined,
) {
  const { from, id } = motion ?? {};

  useLayoutEffect(() => {
    const metric = metricRef.current;
    const displayedValue = valueRef.current;
    if (!metric || !displayedValue || id === undefined || from === undefined) return;
    const start = numericValue(from);
    const end = numericValue(value);
    const preference = matchMedia("(prefers-reduced-motion: no-preference)");
    if (!preference.matches || start === null || end === null || start === end) {
      displayedValue.textContent = value;
      return;
    }

    const format = value.endsWith("%") ? (amount: number) => `${amount.toFixed(2)}%` : formatAmount;
    const duration = readMotionDuration(getComputedStyle(metric), "--motion-value-roll");
    const clock = displayedValue.animate([], { duration, easing: "steps(8, end)", fill: "both" });
    let progress = 0;
    let frameId: number | undefined;

    const finish = () => {
      if (frameId !== undefined) cancelAnimationFrame(frameId);
      frameId = undefined;
      clock.cancel();
      displayedValue.textContent = value;
      delete metric.dataset.valueRolling;
    };

    const update = () => {
      if (clock.playState === "finished") {
        finish();
        return;
      }
      const nextProgress = clock.effect?.getComputedTiming().progress ?? 0;
      if (nextProgress !== progress) {
        progress = nextProgress;
        const nextText = format(start + (end - start) * progress);
        if (displayedValue.textContent !== nextText) displayedValue.textContent = nextText;
      }
      frameId = requestAnimationFrame(update);
    };

    function respectMotionPreference() {
      if (!preference.matches && frameId !== undefined) finish();
    }

    metric.dataset.valueRolling = String(id);
    displayedValue.textContent = format(start);
    frameId = requestAnimationFrame(update);
    preference.addEventListener("change", respectMotionPreference);

    return () => {
      preference.removeEventListener("change", respectMotionPreference);
      if (frameId !== undefined) cancelAnimationFrame(frameId);
      clock.cancel();
      delete metric.dataset.valueRolling;
    };
  }, [from, id, metricRef, value, valueRef]);
}
