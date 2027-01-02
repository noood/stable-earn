"use client";

import Image from "next/image";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { LoadingIcon } from "../loading-icon";
import { BrandIllustration, BrandLockup } from "../brand";
import { readMotionDuration } from "../css-time";
import { InfoTooltip } from "../info-tooltip";
import { assets, type Asset } from "@/lib/domain";
import { ProductTableBody } from "./product-table-body";

export const remainingHighYieldLabel = "剩余高息额度";

export function DashboardPageFrame({
  asset,
  onAssetChange,
  menu,
  children,
}: {
  asset: Asset | null;
  onAssetChange?: (asset: Asset) => void;
  menu?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="min-h-screen">
      <DashboardNavigation asset={asset} onAssetChange={onAssetChange} menu={menu} />
      {children}
    </main>
  );
}

export function DashboardNavigation({
  asset,
  onAssetChange,
  menu,
}: {
  asset: Asset | null;
  onAssetChange?: (asset: Asset) => void;
  menu?: ReactNode;
}) {
  const navRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const updateSurface = () => nav.toggleAttribute("data-scrolled", window.scrollY > 0);
    updateSurface();
    window.addEventListener("scroll", updateSurface, { passive: true });
    window.addEventListener("pageshow", updateSurface);
    return () => {
      window.removeEventListener("scroll", updateSurface);
      window.removeEventListener("pageshow", updateSurface);
    };
  }, []);

  return (
    <nav ref={navRef} className="top-nav sticky top-0 z-20" aria-label="主导航">
      <div className="page-width mx-auto">
        <div className="flex min-h-14 flex-wrap items-center gap-x-4 px-(--space-1) sm:min-h-18 sm:flex-nowrap sm:gap-x-8">
          <div className="flex shrink-0 items-center py-2"><BrandLockup /></div>
          <div className="asset-switch-row order-3 h-11 w-full min-w-0 self-stretch sm:order-none sm:h-14 sm:w-auto sm:self-center">
            <AssetSwitch asset={asset} onChange={onAssetChange} />
          </div>
          {menu ?? <NavigationMenuPlaceholder />}
        </div>
      </div>
    </nav>
  );
}

export function NavigationMoreIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="10" r="1.5" />
      <circle cx="10" cy="10" r="1.5" />
      <circle cx="16.5" cy="10" r="1.5" />
    </svg>
  );
}

export function NavigationMenuPlaceholder({ calculatorUnavailable = "数据首次加载中" }: { calculatorUnavailable?: string } = {}) {
  return <div className="nav-actions nav-actions-private">
    <button type="button" className="icon-button nav-icon-button" aria-label="手动刷新" disabled><NavigationRefreshIcon /></button>
    <NavigationCalculatorButton disabledReason={calculatorUnavailable} />
    <button type="button" className="icon-button nav-icon-button action-menu-trigger" aria-label="更多操作，页面功能加载中" disabled><NavigationMoreIcon /></button>
  </div>;
}

export function NavigationCalculatorButton({ disabledReason, editing, onOpen }: {
  disabledReason?: string; editing?: boolean; onOpen?: () => void;
}) {
  return <InfoTooltip
    trigger="action"
    label="收益试算"
    className="icon-button nav-icon-button"
    opensDialog
    disabled={Boolean(disabledReason)}
    onActivate={onOpen}
    icon={<svg className="nav-calculator-icon" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <path d="M8.5 7.5h7m-7 4.5h1m5 0h1m-7 4.5h1m5 0h1" />
    </svg>}
  >{disabledReason ? `收益试算 · ${disabledReason}` : editing ? "收益试算 · 使用当前草稿" : "根据剩余额度规划新资金分配"}</InfoTooltip>;
}

export function NavigationRefreshIcon({ loading = false }: { loading?: boolean }) {
  if (loading) return <LoadingIcon className="nav-refresh-icon" />;
  return <svg className="nav-refresh-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M20 4v5h-5M4 20v-5h5M20 9A8.5 8.5 0 0 0 5 7M4 15a8.5 8.5 0 0 0 15 2" transform="rotate(90 12 12)" />
  </svg>;
}

export function DashboardFooter() {
  return <footer className="site-footer text-muted type-caption"><p>数据仅用于监控与比较，不构成投资建议。实际到账以平台账户为准。</p><a className="github-footer-link" href="https://github.com/noood/stable-earn" target="_blank" rel="noreferrer" aria-label="GitHub 源码仓库" title="GitHub 源码仓库"><Image src="/GitHub_Lockup_Black_Clearspace.svg" width={448} height={127} alt="" aria-hidden="true" /></a></footer>;
}

export function DashboardSyncNotice({ children, busy, alert = false, icon }: {
  children: ReactNode;
  busy?: boolean;
  alert?: boolean;
  icon: "clock" | "bell" | "loading";
}) {
  const noticeRef = useRef<HTMLDivElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const notice = noticeRef.current;
    const copy = copyRef.current;
    if (!notice || !copy) return;
    const motion = matchMedia("(prefers-reduced-motion: no-preference)");
    let previousSize: DOMRectReadOnly | undefined;
    let heightAnimation: Animation | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const previous = previousSize;
      previousSize = entry.contentRect;
      if (!motion.matches || previous?.width !== width) {
        heightAnimation?.cancel();
        return;
      }
      if (previous.height === height) return;
      const inFlightHeight = heightAnimation?.playState === "running" ? notice.getBoundingClientRect().height : null;
      heightAnimation?.cancel();
      const naturalHeight = notice.getBoundingClientRect().height;
      const startHeight = inFlightHeight ?? naturalHeight + previous.height - height;
      heightAnimation = notice.animate([
        { height: `${startHeight}px`, overflow: "clip" },
        { height: `${naturalHeight}px`, overflow: "clip" },
      ], {
        duration: readMotionDuration(getComputedStyle(notice), "--motion-panel"),
        easing: "ease-out",
      });
    });
    observer.observe(copy);
    const cancelMotion = () => heightAnimation?.cancel();
    motion.addEventListener("change", cancelMotion);
    return () => {
      observer.disconnect();
      motion.removeEventListener("change", cancelMotion);
      cancelMotion();
    };
  }, []);

  return (
    <div ref={noticeRef} className="sync-notice type-caption" role={alert ? "alert" : undefined} aria-live={alert ? "assertive" : "polite"} aria-busy={busy}>
      <div ref={copyRef} className="sync-notice-copy">
        {icon === "loading" ? <LoadingIcon className="sync-notice-icon" data-icon="loading" /> : (
          <svg className="sync-notice-icon" data-icon={icon} viewBox="0 0 24 24" aria-hidden="true">
            {icon === "bell"
              ? <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9ZM10.3 20a2 2 0 0 0 3.4 0" />
              : <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>}
          </svg>
        )}
        {children}
      </div>
    </div>
  );
}

function ProductTableHeader() {
  return <thead><tr><th>平台与产品类型</th><th>产品信息</th><th>持仓与额度使用</th><th>有效利率</th><th>变更</th></tr></thead>;
}

export function DashboardProductTableSection({
  title,
  subtitle,
  actions,
  children,
  notice,
  editing = false,
  rowMotionScope,
  sectionBusy,
  tableBusy,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions: ReactNode;
  children: ReactNode;
  notice?: ReactNode;
  editing?: boolean;
  rowMotionScope?: string;
  sectionBusy?: boolean;
  tableBusy?: boolean;
}) {
  return <section className={`card product-table-card overflow-hidden${editing ? " card-editing" : ""}`} aria-busy={sectionBusy}>
    <div className="table-toolbar">
      <div className="table-toolbar-copy">{title}{subtitle}</div>
      <div className="table-toolbar-actions">{actions}</div>
    </div>
    {notice}
    <div className="product-table-scroll"><table role="table" className="product-table type-body" aria-busy={tableBusy}>
      <ProductTableHeader />
      <ProductTableBody editing={editing} motionScope={rowMotionScope}>{children}</ProductTableBody>
    </table></div>
  </section>;
}

/** 读取或更新失败的固定句式：红字说明原因，接可点的恢复动作。顶部提示与持仓表共用。 */
export function FailureMessage({ label, action }: { label: string; action: ReactNode }) {
  return <><span className="text-danger">{label}，</span>{action}。</>;
}

export function ProductTableEmptyState({ failure }: { failure?: { label: string; action: ReactNode } }) {
  return <div className="empty-product-state">
    <BrandIllustration tone={failure ? "failure" : "empty"} />
    <p className="text-muted type-label font-semibold">{failure ? <FailureMessage {...failure} /> : "高息理财尚未出现"}</p>
  </div>;
}

function scrollAssetStrip(strip: HTMLDivElement, target: number, transition: Animation | undefined) {
  if (!transition) {
    strip.scrollLeft = target;
    return;
  }

  const start = strip.scrollLeft;
  const update = () => {
    if (transition.playState === "finished" || transition.playState === "idle") {
      strip.scrollLeft = target;
      return;
    }
    const progress = transition.effect?.getComputedTiming().progress ?? 0;
    strip.scrollLeft = start + (target - start) * progress;
    frame = requestAnimationFrame(update);
  };

  let frame = requestAnimationFrame(update);
  return () => cancelAnimationFrame(frame);
}

function AssetSwitch({ asset, onChange }: { asset: Asset | null; onChange?: (asset: Asset) => void }) {
  const stripRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLSpanElement>(null);
  const selectedTab = useRef<HTMLButtonElement>(null);
  const previousAsset = useRef<Asset | null>(null);
  const scrollCleanup = useRef<(() => void) | undefined>(undefined);

  const stopScrolling = useCallback(() => {
    scrollCleanup.current?.();
    scrollCleanup.current = undefined;
  }, []);

  const positionSlider = useCallback((animate: boolean) => {
    stopScrolling();
    const strip = stripRef.current;
    const slider = sliderRef.current;
    const tab = selectedTab.current;
    if (!strip || !slider) return;
    if (!tab) {
      strip.removeAttribute("data-slider-ready");
      return;
    }

    const bounds = strip.getBoundingClientRect();
    const current = tab.getBoundingClientRect();
    // Measure within the scrolling strip so the slider moves with the tabs.
    const left = current.left - bounds.left + strip.scrollLeft;
    slider.dataset.animate = String(animate);
    slider.style.transform = `translateX(${left}px)`;
    slider.style.width = `${current.width}px`;
    strip.dataset.sliderReady = "true";

    const style = getComputedStyle(strip);
    const inset = parseFloat(style.paddingInlineStart);
    const visibleLeft = bounds.left + inset;
    const visibleRight = bounds.right - inset;
    // Round toward the clipped edge because WebKit truncates fractional scroll offsets.
    const offset = current.left < visibleLeft ? -Math.ceil(visibleLeft - current.left) : Math.max(0, Math.ceil(current.right - visibleRight));
    const target = Math.min(Math.max(0, strip.scrollLeft + offset), strip.scrollWidth - strip.clientWidth);
    if (offset && target !== strip.scrollLeft) {
      // Sample the pill's eased progress directly so it and the strip arrive together.
      const transition = animate
        ? slider.getAnimations().find((animation) => "transitionProperty" in animation && animation.transitionProperty === "transform")
        : undefined;
      scrollCleanup.current = scrollAssetStrip(strip, target, transition);
    }
  }, [stopScrolling]);

  useLayoutEffect(() => {
    positionSlider(previousAsset.current !== null && previousAsset.current !== asset);
    previousAsset.current = asset;
  }, [asset, positionSlider]);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const tabs = strip.querySelectorAll<HTMLButtonElement>(".asset-tab");
    const first = tabs[0];
    const last = tabs[tabs.length - 1];
    if (!first || !last) return;

    const updateFade = () => {
      const visibleLeft = strip.scrollLeft;
      const visibleRight = visibleLeft + strip.clientWidth;
      // Ignore fractional offsets and empty inset space outside the tabs.
      strip.toggleAttribute("data-fade-start", visibleLeft > first.offsetLeft + 1);
      strip.toggleAttribute("data-fade-end", visibleRight < last.offsetLeft + last.offsetWidth - 1);
    };
    const snapToSelected = () => {
      positionSlider(false);
      updateFade();
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(snapToSelected);
    updateFade();
    observer?.observe(strip);
    tabs.forEach((tab) => observer?.observe(tab));
    strip.addEventListener("scroll", updateFade, { passive: true });
    window.addEventListener("resize", snapToSelected);
    window.addEventListener("pageshow", snapToSelected);
    return () => {
      stopScrolling();
      observer?.disconnect();
      strip.removeEventListener("scroll", updateFade);
      window.removeEventListener("resize", snapToSelected);
      window.removeEventListener("pageshow", snapToSelected);
    };
  }, [positionSlider, stopScrolling]);

  return <div ref={stripRef} className="asset-switch inline-flex h-full w-fit max-w-full flex-nowrap items-stretch gap-1" onPointerDown={stopScrolling} onWheel={stopScrolling}>
    <span ref={sliderRef} className="asset-switch-slider" aria-hidden="true" />
    {assets.map((item) => <button key={item} ref={asset === item ? selectedTab : undefined} type="button" disabled={!onChange} onClick={() => onChange?.(item)} aria-current={asset === item ? "page" : undefined} className="asset-tab type-label flex shrink-0 items-center gap-2 font-semibold"><AssetIcon asset={item} /><span>{item}</span></button>)}
  </div>;
}

export function AssetIcon({ asset }: { asset: Asset }) {
  const [bitcoinIconFailed, setBitcoinIconFailed] = useState(false);
  const bitcoinIconRef = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const image = bitcoinIconRef.current;
    if (asset === "BTC" && image?.complete && image.naturalWidth === 0) setBitcoinIconFailed(true);
  }, [asset]);
  if (asset === "USDT") return <svg className="asset-icon" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="16" fill="#009393" /><path fill="#fff" d="M8 7h16v4h-6v2.2c5 .3 8.4 1.3 8.4 2.7s-3.4 2.5-8.4 2.8V25h-4v-6.3c-5-.3-8.4-1.4-8.4-2.8s3.4-2.4 8.4-2.7V11H8V7Zm8 9.1c3.4 0 6-.3 7.1-.7-1.1-.4-3.7-.7-7.1-.7s-6 .3-7.1.7c1.1.4 3.7.7 7.1.7Z" /></svg>;
  if (asset === "USDC") return <svg className="asset-icon" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="16" fill="#2775CA" /><path fill="#fff" d="M17.2 7.2v2c2 .3 3.4 1.5 3.8 3.3l-2.6.6c-.3-1.1-1.1-1.7-2.4-1.7-1.4 0-2.2.6-2.2 1.5 0 .8.6 1.2 2.7 1.7 3.2.7 4.7 1.9 4.7 4.3 0 2.2-1.5 3.7-4 4.1v2h-2.3v-2c-2.4-.4-3.9-1.8-4.2-4l2.7-.5c.2 1.4 1.2 2.2 2.7 2.2 1.5 0 2.4-.6 2.4-1.6 0-.9-.7-1.3-2.8-1.8-3.1-.7-4.6-1.9-4.6-4.2 0-2 1.4-3.5 3.8-3.9v-2h2.3Z" /><path d="M9.1 8.7a10 10 0 0 0 0 14.6M22.9 8.7a10 10 0 0 1 0 14.6" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" /></svg>;
  if (asset === "USDGO") {
    // Keep the icon local so the asset switcher does not depend on a remote CDN.
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="asset-icon asset-icon-image" src="/usdgo.svg" alt="" aria-hidden="true" />;
  }
  if (bitcoinIconFailed) return <span className="asset-icon bitcoin-icon-fallback" aria-hidden="true">₿</span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={bitcoinIconRef} className="asset-icon asset-icon-image" src="/bitcoin.svg" alt="" aria-hidden="true" onError={() => setBitcoinIconFailed(true)} />;
}
