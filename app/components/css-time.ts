export function readMotionDuration(style: CSSStyleDeclaration, property: `--motion-${string}`) {
  const time = style.getPropertyValue(property).trim();
  const inMilliseconds = time.endsWith("ms");
  if (!inMilliseconds && !time.endsWith("s")) return 0;

  const value = Number(time.slice(0, inMilliseconds ? -2 : -1));
  return Number.isFinite(value) && value >= 0 ? value * (inMilliseconds ? 1 : 1_000) : 0;
}
