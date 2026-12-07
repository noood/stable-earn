import { useLayoutEffect, useRef, type RefObject } from "react";
import { formatAmount } from "@/lib/domain";
import { readMotionDuration } from "./css-time";
import { animateMetricValue, type MetricAnimationKind, type MetricAnimationSnapshot } from "./metric-animation";

export type MetricMotion = {
  from: string;
  id: number;
  kind?: MetricAnimationKind;
  duration?: number;
  easing?: string;
  updatesPerSecond?: number;
};

function numericValue(text: string) {
  if (!/^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/.test(text)) return null;
  const value = Number(text.replace(/[,%]/g, ""));
  return Number.isFinite(value) ? value : null;
}

export function flashAttention(element: HTMLElement, step: number) {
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

export function useMetricMotion(
  metricRef: RefObject<HTMLDivElement | null>,
  valueRef: RefObject<HTMLSpanElement | null>,
  value: string,
  motion: MetricMotion | undefined,
) {
  const { from, id, kind = "wheel", duration: customDuration, easing: customEasing, updatesPerSecond = 30 } = motion ?? {};
  const previous = useRef<MetricAnimationSnapshot | undefined>(undefined);

  useLayoutEffect(() => {
    const metric = metricRef.current;
    const displayedValue = valueRef.current;
    if (!metric || !displayedValue) return;
    const interrupted = previous.current;
    previous.current = undefined;
    if (id === undefined || from === undefined) {
      displayedValue.textContent = value;
      return;
    }
    const start = numericValue(from);
    const end = numericValue(value);
    const preference = matchMedia("(prefers-reduced-motion: no-preference)");
    const style = getComputedStyle(metric);
    const duration = customDuration !== undefined && Number.isFinite(customDuration) && customDuration >= 0
      ? customDuration : readMotionDuration(style, kind === "wheel" ? "--motion-value-roll" : "--motion-value-count");
    if (!preference.matches || start === null || end === null || start === end || duration === 0) {
      displayedValue.textContent = value;
      return;
    }

    const format = value.endsWith("%") ? (amount: number) => `${amount.toFixed(2)}%` : formatAmount;
    metric.dataset.valueRolling = String(id);
    const animation = animateMetricValue(displayedValue, {
      kind, from: start, to: end, format, duration,
      easing: customEasing && CSS.supports("animation-timing-function", customEasing)
        ? customEasing : style.getPropertyValue(kind === "wheel" ? "--motion-value-roll-easing" : "--motion-value-count-easing").trim(),
      updatesPerSecond: Number.isFinite(updatesPerSecond) ? Math.max(1, Math.min(120, updatesPerSecond)) : 30,
      previous: interrupted,
    }, () => { delete metric.dataset.valueRolling; });

    function respectMotionPreference() {
      if (!preference.matches) animation.finish();
    }

    preference.addEventListener("change", respectMotionPreference);

    return () => {
      preference.removeEventListener("change", respectMotionPreference);
      previous.current = animation.snapshot();
      animation.cancel();
      delete metric.dataset.valueRolling;
    };
  }, [from, id, kind, customDuration, customEasing, updatesPerSecond, metricRef, value, valueRef]);
}
