export type MetricAnimationKind = "wheel" | "count";

export type MetricAnimationSnapshot = {
  kind: MetricAnimationKind;
  target: number;
  amount: number;
  digits: Map<number, number>;
};

type MetricAnimationOptions = {
  kind: MetricAnimationKind;
  from: number;
  to: number;
  format: (amount: number) => string;
  duration: number;
  easing: string;
  updatesPerSecond?: number;
  previous?: MetricAnimationSnapshot;
};

/** Animate only the visual text; the enclosing output already exposes the result. */
export function animateMetricValue(display: HTMLElement, options: MetricAnimationOptions, onFinish: () => void) {
  const { kind, from, to, format, duration, easing, previous, updatesPerSecond = 30 } = options;
  const resume = previous?.kind === kind && previous.target === from ? previous : undefined;
  const start = kind === "count" ? resume?.amount ?? from : from;
  const animations: Animation[] = [];
  const digits = new Map<number, { from: number; to: number; animation?: Animation }>();
  let visibleAmount = start;
  let frame: number | undefined;
  let stopped = false;

  const stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    for (const animation of animations) animation.cancel();
    display.textContent = format(to);
    delete display.dataset.rollingDigits;
  };
  const finish = () => {
    if (stopped) return;
    stopped = true;
    stop();
    onFinish();
  };

  if (kind === "wheel") {
    const doc = display.ownerDocument;
    const fragment = doc.createDocumentFragment();
    const fromDigits = format(from).match(/\d/g) ?? [];
    const targetText = format(to);
    let place = (targetText.match(/\d/g) ?? []).length;
    for (const char of targetText) {
      if (!/\d/.test(char)) {
        fragment.append(doc.createTextNode(char));
        continue;
      }
      place--;
      const fromDigit = resume?.digits.get(place) ?? Number(fromDigits[fromDigits.length - 1 - place] ?? "0");
      const toDigit = Number(char);
      const digit: { from: number; to: number; animation?: Animation } = { from: fromDigit, to: toDigit };
      digits.set(place, digit);
      if (Math.abs(fromDigit - toDigit) < .00001) {
        fragment.append(doc.createTextNode(char));
        continue;
      }
      const slot = doc.createElement("span");
      slot.className = "metric-digit";
      slot.dataset.place = String(place);
      slot.dataset.digit = char;
      const strip = doc.createElement("span");
      strip.className = "metric-digit-strip";
      for (const number of "0123456789") {
        const row = doc.createElement("span");
        row.textContent = number;
        strip.appendChild(row);
      }
      slot.appendChild(strip);
      fragment.append(slot);
      // Set the final position underneath the animation, so cancellation never reveals zero.
      strip.style.transform = `translateY(${-toDigit * 10}%)`;
      digit.animation = strip.animate([
        { transform: `translateY(${-fromDigit * 10}%)` },
        { transform: `translateY(${-toDigit * 10}%)` },
      ], { duration, easing, fill: "both" });
      animations.push(digit.animation);
    }
    display.dataset.rollingDigits = "true";
    display.replaceChildren(fragment);
  } else {
    display.textContent = format(start);
    const clock = display.animate([], { duration, easing, fill: "both" });
    animations.push(clock);
    let lastPaintAt = 0;
    const update = () => {
      if (stopped) return;
      const elapsed = Number(clock.currentTime ?? 0);
      if (clock.playState === "finished" || elapsed >= duration) { finish(); return; }
      // Time keeps moving; missed text updates are skipped rather than replayed.
      if (elapsed - lastPaintAt >= 1000 / updatesPerSecond - .5) {
        const progress = clock.effect?.getComputedTiming().progress ?? 0;
        const text = format(start + (to - start) * progress);
        if (display.textContent !== text) display.textContent = text;
        visibleAmount = Number(text.replace(/[,%]/g, ""));
        lastPaintAt = elapsed;
      }
      frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
  }

  // The wheel is compositor-driven; no per-frame text or layout work is needed.
  void Promise.all(animations.map((animation) => animation.finished)).then(finish, () => {});

  return {
    finish,
    snapshot(): MetricAnimationSnapshot | undefined {
      if (stopped) return;
      return {
        kind, target: to, amount: visibleAmount,
        digits: new Map([...digits].map(([place, digit]) => [place,
          digit.from + (digit.to - digit.from) * (digit.animation?.effect?.getComputedTiming().progress ?? 1),
        ])),
      };
    },
    cancel() { stopped = true; stop(); },
  };
}
