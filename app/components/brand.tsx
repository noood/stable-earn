import { useId } from "react";
import { BRAND_ILLUSTRATION, BRAND_LOCKUP, BRAND_MARK, BRAND_WORDMARK } from "./brand-geometry";

// 品牌图形的统一出口：纯图形、纯文字、图形加文字。颜色由 globals.css 的 brand-* 类
// 引用 token，页面不要自行写色值或复制路径。使用规则见 docs/BRAND.md。

type BrandProps = {
  /** 渲染高度，单位 px；宽度按图形比例推算。 */
  height?: number;
  className?: string;
};

function useMaskId() {
  // React 生成的 id 可能含非 CSS 标识符字符，url(#…) 引用前先清理。
  return `brand-cut-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

/** 六边形在实心币上挖出的缝。 */
function CutMask({ id }: { id: string }) {
  const { mask } = BRAND_MARK;
  return (
    <mask id={id} maskUnits="userSpaceOnUse" x={mask.x} y={mask.y} width={mask.width} height={mask.height}>
      <rect x={mask.x} y={mask.y} width={mask.width} height={mask.height} fill="white" />
      <path d={BRAND_MARK.cut} fill="black" stroke="black" strokeWidth={BRAND_MARK.cutStroke} strokeLinejoin="round" />
    </mask>
  );
}

function MarkShapes({ maskId }: { maskId: string }) {
  const { coin } = BRAND_MARK;
  return (
    <>
      <CutMask id={maskId} />
      <circle className="brand-mark-coin" cx={coin.cx} cy={coin.cy} r={coin.r} mask={`url(#${maskId})`} />
      <path className="brand-mark-ring" d={BRAND_MARK.hexagon} fill="none" strokeWidth={BRAND_MARK.hexagonStroke} strokeLinejoin="round" />
    </>
  );
}

// 大写字母高度不超过此值（px）时改用加粗的上扬斜线，否则 2px 左右的斜线在浅色底上几乎看不见。
const SMALL_CAP_PX = 14;

function WordmarkShapes({ small }: { small: boolean }) {
  return (
    <>
      <path className="brand-wordmark-accent" d={small ? BRAND_WORDMARK.riseSmall : BRAND_WORDMARK.rise} />
      <path className="brand-wordmark-ink" d={BRAND_WORDMARK.letters} />
      <path className="brand-wordmark-ink" d={BRAND_WORDMARK.edge} />
    </>
  );
}

function isSmall(height: number, geometryHeight: number) {
  return (height * BRAND_WORDMARK.capHeight) / geometryHeight <= SMALL_CAP_PX;
}

function size(height: number, ratio: number) {
  return { height, width: Math.round(height * ratio * 100) / 100 };
}

/** 纯图形标志：实心币加六边形币。装饰用，旁边已有品牌文字时不朗读。 */
export function BrandMark({ height = 24, className }: BrandProps) {
  const maskId = useMaskId();
  return (
    <svg className={className} viewBox={BRAND_MARK.viewBox} {...size(height, BRAND_MARK.width / BRAND_MARK.height)} aria-hidden="true" focusable="false">
      <MarkShapes maskId={maskId} />
    </svg>
  );
}

/** 空态与失败态插图：点阵实心币加虚线六边形。装饰用；失败态只换颜色，图形不变。 */
export function BrandIllustration({ tone = "empty", height = 52, className }: BrandProps & { tone?: "empty" | "failure" }) {
  const maskId = useMaskId();
  const toneClass = tone === "failure" ? " brand-illustration-failure" : "";
  return (
    <svg className={`brand-illustration${toneClass}${className ? ` ${className}` : ""}`} viewBox={BRAND_MARK.viewBox} {...size(height, BRAND_MARK.width / BRAND_MARK.height)} aria-hidden="true" focusable="false">
      <CutMask id={maskId} />
      <g mask={`url(#${maskId})`}>
        {BRAND_ILLUSTRATION.dots.map(([cx, cy]) => <circle key={`${cx} ${cy}`} cx={cx} cy={cy} r={BRAND_ILLUSTRATION.dotRadius} />)}
      </g>
      <path className="brand-illustration-ring" d={BRAND_ILLUSTRATION.hexagon} fill="none" strokeWidth={BRAND_MARK.hexagonStroke} strokeLinejoin="round" />
    </svg>
  );
}

/** 纯文字字标：Geist 半粗体字母轮廓，E 的中横为上扬斜线（小尺寸加粗）。文字取当前文字色。 */
export function BrandWordmark({ height = 18, className }: BrandProps) {
  const small = isSmall(height, BRAND_WORDMARK.height);
  return (
    <svg className={className} viewBox={BRAND_WORDMARK.viewBox} {...size(height, BRAND_WORDMARK.width / BRAND_WORDMARK.height)} role="img" aria-label="Stable Earn" focusable="false">
      <WordmarkShapes small={small} />
    </svg>
  );
}

/** 图形加文字的横排组合，导航共用，默认高 18px。可访问名称为“Stable Earn”，文字取当前文字色。 */
export function BrandLockup({ height = 18, className }: BrandProps) {
  const maskId = useMaskId();
  const small = isSmall(height, BRAND_LOCKUP.height);
  return (
    <span className={`brand-lockup${className ? ` ${className}` : ""}`} data-brand="lockup">
      <svg viewBox={BRAND_LOCKUP.viewBox} {...size(height, BRAND_LOCKUP.width / BRAND_LOCKUP.height)} aria-hidden="true" focusable="false">
        <g transform={BRAND_LOCKUP.markTransform}><MarkShapes maskId={maskId} /></g>
        <g transform={BRAND_LOCKUP.wordmarkTransform}><WordmarkShapes small={small} /></g>
      </svg>
      <span className="sr-only">Stable Earn</span>
    </span>
  );
}
