import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const root = resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(resolve(root, file), "utf8");
const { BRAND_ILLUSTRATION, BRAND_LOCKUP, BRAND_MARK, BRAND_WORDMARK } = moduleLoader()("@/app/components/brand-geometry.ts");

const assets = [
  "public/brand/mark.svg",
  "public/brand/mark-on-dark.svg",
  "public/brand/wordmark.svg",
  "public/brand/wordmark-on-dark.svg",
  "public/brand/lockup.svg",
  "public/brand/lockup-on-dark.svg",
  "public/brand/apple-touch-icon.svg",
  "public/favicon.svg",
  "public/apple-touch-icon.png",
];

test("every brand source asset exists", () => {
  for (const file of assets) assert.ok(existsSync(resolve(root, file)), `${file} is missing`);
});

test("component geometry matches the SVG sources in public/brand", () => {
  const mark = read("public/brand/mark.svg");
  assert.ok(mark.includes(`d="${BRAND_MARK.hexagon}"`), "mark.svg hexagon differs from brand-geometry.ts");
  assert.ok(mark.includes(`d="${BRAND_MARK.cut}"`), "mark.svg cut differs from brand-geometry.ts");
  for (const file of ["wordmark.svg", "lockup.svg"]) {
    const svg = read(`public/brand/${file}`);
    assert.ok(svg.includes(`d="${BRAND_WORDMARK.letters}"`), `${file} letters differ from brand-geometry.ts`);
    assert.ok(svg.includes(`d="${BRAND_WORDMARK.edge}"`), `${file} E differs from brand-geometry.ts`);
    assert.ok(svg.includes(`d="${BRAND_WORDMARK.rise}"`), `${file} E rise differs from brand-geometry.ts`);
  }
  const lockup = read("public/brand/lockup.svg");
  assert.ok(lockup.includes(`viewBox="${BRAND_LOCKUP.viewBox}"`), "lockup.svg viewBox differs from brand-geometry.ts");
  assert.ok(lockup.includes(`transform="${BRAND_LOCKUP.markTransform}"`), "lockup.svg mark transform differs from brand-geometry.ts");
  assert.ok(lockup.includes(`transform="${BRAND_LOCKUP.wordmarkTransform}"`), "lockup.svg wordmark transform differs from brand-geometry.ts");
  assert.ok(mark.includes(`viewBox="${BRAND_MARK.viewBox}"`), "mark.svg viewBox differs from brand-geometry.ts");
  assert.ok(read("public/brand/wordmark.svg").includes(`viewBox="${BRAND_WORDMARK.viewBox}"`), "wordmark.svg viewBox differs from brand-geometry.ts");
});

test("the state illustration stays derived from the mark", () => {
  const { coin } = BRAND_MARK;
  const points = (path) => [...path.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((match) => [Number(match[1]), Number(match[2])]);
  for (const [x, y] of BRAND_ILLUSTRATION.dots) {
    assert.ok(Math.hypot(x - coin.cx, y - coin.cy) + BRAND_ILLUSTRATION.dotRadius <= coin.r, `dot ${x} ${y} leaves the coin`);
  }
  // 每段虚线是一个完整的角：中间点是标志六边形的顶点。
  const corners = BRAND_ILLUSTRATION.hexagon.split(/(?=M)/).map(points);
  assert.deepEqual(corners.map((corner) => corner[1]).sort(), points(BRAND_MARK.hexagon).sort());
  // 每条边只在中点留一段缺口。
  corners.forEach((corner, index) => {
    const end = corner[2];
    const start = corners[(index + 1) % corners.length][0];
    assert.ok(Math.abs(Math.hypot(start[0] - end[0], start[1] - end[1]) - 2.4) < 0.05);
  });
});

test("the small-size wordmark has a heavier rise than the standard one", () => {
  assert.ok(BRAND_WORDMARK.riseSmall && BRAND_WORDMARK.riseSmall !== BRAND_WORDMARK.rise);
  const span = (path) => { const ys = path.match(/-\d+/g).map(Number); return Math.max(...ys) - Math.min(...ys); };
  assert.ok(span(BRAND_WORDMARK.riseSmall) > span(BRAND_WORDMARK.rise), "riseSmall must reach a larger vertical span");
  assert.match(read("app/components/brand.tsx"), /BRAND_WORDMARK\.riseSmall/);
});

test("light and dark variants differ only in color", () => {
  const strip = (svg) => svg.replace(/#[0-9a-f]{6}/gi, "#");
  assert.equal(strip(read("public/brand/mark.svg")), strip(read("public/brand/mark-on-dark.svg")));
  assert.equal(strip(read("public/brand/wordmark.svg")), strip(read("public/brand/wordmark-on-dark.svg")));
  assert.equal(strip(read("public/brand/lockup.svg")), strip(read("public/brand/lockup-on-dark.svg")));
  assert.notEqual(read("public/brand/mark.svg"), read("public/brand/mark-on-dark.svg"));
});

test("brand colors in the SVG sources come from the project tokens", () => {
  const css = read("app/globals.css");
  const token = (name) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))[1].toLowerCase();
  const canvasChannels = css.match(/--canvas-rgb:\s*([\d,\s]+);/)[1].split(",").map(Number);
  const canvas = `#${canvasChannels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  assert.ok(read("public/brand/apple-touch-icon.svg").includes(`<rect width="180" height="180" fill="${canvas}"/>`));
  const allowed = new Set([
    token("brand"), token("brand-line"), token("surface-highlight-strong"),
    canvas,
    "#eef3ef", // 深色底上的字标文字色，对应 docs/BRAND.md 的“深色底”
    "#ffffff", "#000000", // 蒙版的显示与掏空，不是可见颜色
  ]);
  for (const file of assets.filter((name) => name.endsWith(".svg"))) {
    const colors = [...read(file).matchAll(/#[0-9a-f]{6}\b/gi)].map((match) => match[0].toLowerCase());
    for (const color of colors) assert.ok(allowed.has(color), `${file} uses ${color}, which is not a brand token`);
  }
});

test("the component takes colors from tokens, not literals", () => {
  const component = read("app/components/brand.tsx");
  assert.doesNotMatch(component, /#[0-9a-f]{3,8}\b/i, "brand.tsx must not hard-code colors");
  const css = read("app/globals.css");
  for (const rule of [
    /\.brand-mark-coin\s*\{\s*fill:\s*var\(--brand\)/,
    /\.brand-mark-ring\s*\{\s*stroke:\s*var\(--brand-line\)/,
    /\.brand-wordmark-accent\s*\{\s*fill:\s*var\(--brand-line\)/,
    /\.brand-wordmark-ink\s*\{\s*fill:\s*currentColor/,
  ]) assert.match(css, rule);
});

test("navigation uses the shared brand component instead of plain text", () => {
  const frame = read("app/components/dashboard/dashboard-frame.tsx");
  assert.match(frame, /<Brand(Lockup|Wordmark)\b/);
  assert.doesNotMatch(frame, /<p[^>]*>Stable Earn<\/p>/);
  const layout = read("app/layout.tsx");
  assert.match(layout, /\/favicon\.svg/);
  assert.match(layout, /\/apple-touch-icon\.png/);
});

test("the favicon follows the browser color scheme", () => {
  const favicon = read("public/favicon.svg");
  assert.match(favicon, /prefers-color-scheme:\s*dark/);
  assert.doesNotMatch(favicon, /<text/, "the favicon must not depend on a font");
});
