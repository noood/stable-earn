/**
 * Plain decimal text for an editable number field. String(0.0000005) is "5e-7", which the
 * field's own input pattern rejects, so format with a fixed number of decimals and trim the zeros.
 */
export function plainDecimalText(value: number, maxDecimals: number) {
  if (!Number.isFinite(value)) return "";
  const text = value.toFixed(maxDecimals);
  return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}
