"use client";

import { useEffect, useRef, type ButtonHTMLAttributes, type ComponentPropsWithoutRef, type ReactNode } from "react";
import type { Account } from "@/lib/domain";
import { rateAprTone } from "@/lib/product-rate-presentation";
import { restoreFocus } from "./focus-restore";
import { InfoTooltip } from "./info-tooltip";
import { useTransitionPresence } from "./use-transition-presence";
import { useMetricMotion, type MetricMotion } from "./value-motion";
import { useMetricLayoutMotion } from "./use-metric-layout-motion";

type ActionButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "text" | "text-inline";
  size?: "default" | "small";
};

export function ActionButton({ variant = "primary", size = "default", className = "", ...props }: ActionButtonProps) {
  const variantClass = variant === "text-inline" ? "button-text button-text-inline-action" : `button-${variant}`;
  return <button {...props} className={`button ${variantClass} ${size === "small" ? "button-small" : ""} ${className}`} />;
}

export function CheckIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 14 14" aria-hidden="true" focusable="false"><path d="m2.5 7.25 2.8 2.8 6.2-6.1" /></svg>;
}

export function Checkbox({ children, ...props }: Omit<ComponentPropsWithoutRef<"input">, "children" | "type"> & { children: ReactNode }) {
  return <label className="checkbox">
    <span className="checkbox-control">
      <input {...props} type="checkbox" />
      <CheckIcon />
    </span>
    {children}
  </label>;
}

export function AccountBadge({ account }: { account: Pick<Account, "name" | "logo"> }) {
  // A platform this build does not know yet has no logo; show its initial instead of a broken image.
  if (!account.logo) return <span className="account-badge account-badge-unknown" aria-hidden="true" title={account.name}>{account.name.slice(0, 1).toUpperCase()}</span>;
  // Small local brand assets need no image optimizer; the adjacent text names the account.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="account-badge" src={account.logo} alt="" aria-hidden="true" title={account.name} width={40} height={40} decoding="async" />;
}

export function ProductAprChip({ value, valuePrefix, apr, productThreshold, conversion }: { value: string; valuePrefix?: string; apr?: number; productThreshold: number; conversion?: string }) {
  const tone = rateAprTone(apr, productThreshold);
  const toneClass = tone === "missing" ? "status-chip-muted" : tone === "base" ? "status-chip-highlight" : `status-chip-apr-${tone}`;
  return <span className={`status-chip ${toneClass}`}>{valuePrefix && <span className="font-normal">{valuePrefix} </span>}
    {conversion ? <InfoTooltip trigger="text" label={value} focusable>{conversion}</InfoTooltip> : value}
  </span>;
}

export function MetricsPanel(props: Pick<ComponentPropsWithoutRef<"section">, "children" | "aria-busy" | "aria-label">) {
  const panelRef = useRef<HTMLElement>(null);
  useMetricLayoutMotion(panelRef, props["aria-busy"] === true || props["aria-busy"] === "true");
  return <section ref={panelRef} className="metrics-panel card mb-4 overflow-hidden" {...props} />;
}

type MetricLabelProps = { label: string; description?: string };

function MetricLabel({ label, description }: MetricLabelProps) {
  return <p className="text-muted type-caption">{description ? <InfoTooltip trigger="text" label={label} preferredSide="above">{description}</InfoTooltip> : label}</p>;
}

export function Metric({ label, description, value, valueDetail, valueDescription, highlight = false, valueTone = "default", motion }: MetricLabelProps & {
  value: string;
  valueDetail?: string;
  valueDescription?: string;
  highlight?: boolean;
  valueTone?: "default" | "danger";
  motion?: MetricMotion;
}) {
  const metricRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef<HTMLSpanElement>(null);
  useMetricMotion(metricRef, valueRef, value, motion);
  const metricNumber = motion
    ? <output aria-live="off" aria-label={value}><span ref={valueRef} className="metric-value-display" aria-hidden="true">{value}</span></output>
    : value;
  const metricValue = <p className={`metric-value type-metric ${valueTone === "danger" ? "text-danger" : ""}`}>
    {valueDescription ? <InfoTooltip trigger="text" label={value} labelContent={metricNumber} focusable>{valueDescription}</InfoTooltip> : metricNumber}
  </p>;
  return <div ref={metricRef} className={`metric-item ${highlight ? "metric-item-highlight" : ""}`}>
    <MetricLabel label={label} description={description} />
    {valueDetail ? <div className="metric-value-row">
      {metricValue}
      <span className="metric-value-detail text-muted type-caption" title={valueDetail}>{valueDetail}</span>
    </div> : metricValue}
  </div>;
}

export function MetricSkeleton({ highlight = false, label, description }: Partial<MetricLabelProps> & { highlight?: boolean }) {
  return <div className={`metric-item ${highlight ? "metric-item-highlight" : ""}`}>
    {label ? <MetricLabel label={label} description={description} /> : <span className="skeleton-block skeleton-label" aria-hidden="true" />}
    <span className="skeleton-block skeleton-value" aria-hidden="true" />
  </div>;
}

export function TableCell({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <td className={`product-cell ${className}`}>{children}</td>;
}

function ProgressBar({ value, label }: { value: number; label: string }) {
  const normalizedValue = Math.max(0, Math.min(100, value));
  return <div className="progress-track" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(normalizedValue)}><div className="progress-fill" style={{ width: `${normalizedValue}%` }} /></div>;
}

export function HoldingSummary({ label, value, note, cacheNote, progress, progressLabel, noteTone = "default", muted = false, compact = false }: { label?: ReactNode; value?: ReactNode; note?: ReactNode; cacheNote?: ReactNode; progress?: number; progressLabel?: string; noteTone?: "default" | "danger"; muted?: boolean; compact?: boolean }) {
  return (
    <div className={`holding-summary ${muted ? "holding-summary-muted" : ""} ${compact ? "holding-summary-compact" : ""}`}>
      {(label !== undefined || value !== undefined) && <div className="holding-summary-head">
        <span className="tabular-nums">{label}</span>
        {value !== undefined && <span className="whitespace-nowrap tabular-nums">{value}</span>}
      </div>}
      {progress !== undefined && <ProgressBar value={progress} label={progressLabel ?? "额度使用进度"} />}
      {cacheNote !== undefined && <p className="holding-summary-note holding-summary-note-danger">{cacheNote}</p>}
      {note !== undefined && <p className={`holding-summary-note ${noteTone === "danger" ? "holding-summary-note-danger" : ""}`}>{note}</p>}
    </div>
  );
}

export function SectionIntro({ title, description, titleId, actions }: { title: ReactNode; description?: string; titleId?: string; actions?: ReactNode }) {
  const heading = <h3 id={titleId} className="type-body font-semibold">{title}</h3>;
  return <div className="mb-3">
    {actions ? <div className="section-intro-actions">{heading}{actions}</div> : heading}
    {description && <p className="text-muted type-caption mt-1">{description}</p>}
  </div>;
}

export function FeedbackPanel({ children, tone = "neutral", role = tone === "danger" ? "alert" : "status", className = "" }: {
  children: ReactNode;
  tone?: "neutral" | "danger";
  role?: "alert" | "status";
  className?: string;
}) {
  return <div className={`feedback-panel ${tone === "danger" ? "error-panel" : "muted-panel"} type-caption ${className}`} role={role}>{children}</div>;
}

function modalFocusableElements(panel: HTMLElement) {
  const controls = panel.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, summary, [tabindex]");
  return Array.from(controls).filter((element) => {
    if (element.tabIndex < 0 || element.matches(":disabled") || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    const closedMenu = element.closest("details:not([open])");
    if (closedMenu && !closedMenu.querySelector(":scope > summary")?.contains(element)) return false;
    return element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  });
}

export function ModalFrame({ ariaLabel, title, description, onClose, onAfterClose, busy = false, bodyClassName = "", open = true, inactive = false, compact = false, children }: {
  ariaLabel: string;
  title: string;
  description?: string;
  onClose: () => void;
  onAfterClose?: () => void;
  busy?: boolean;
  bodyClassName?: string;
  open?: boolean;
  inactive?: boolean;
  compact?: boolean;
  children: ReactNode;
}) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [present] = useTransitionPresence(open, backdropRef);

  useEffect(() => {
    if (!present) onAfterClose?.();
  }, [onAfterClose, present]);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (previousFocus?.isConnected) restoreFocus(previousFocus);
    };
  }, [open]);

  useEffect(() => {
    const panel = panelRef.current;
    if (open && !inactive && panel) (modalFocusableElements(panel)[0] ?? panel).focus();
  }, [ariaLabel, inactive, open]);

  useEffect(() => {
    const dialog = panelRef.current;
    if (!open || inactive || !dialog) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        if (!busy) {
          event.preventDefault();
          onClose();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = modalFocusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [busy, inactive, onClose, open]);

  if (!present) return null;
  return (
    <div
      ref={backdropRef}
      className="modal-backdrop modal-backdrop-motion"
      data-open={open}
      inert={!open || inactive}
      aria-hidden={inactive || undefined}
      role="presentation"
      onMouseDown={(event) => { if (!busy && !inactive && event.currentTarget === event.target) onClose(); }}
    >
      <section ref={panelRef} role="dialog" aria-modal="true" aria-label={ariaLabel} className={`modal-panel${compact ? " modal-panel-compact" : ""}`} tabIndex={-1}>
        <div className="modal-header">
          <div>
            <h2 className="type-label font-semibold tracking-[-.015em]">{title}</h2>
            {description && <p className="text-muted type-caption mt-1">{description}</p>}
          </div>
          <button type="button" className="icon-button modal-close" onClick={onClose} disabled={busy} aria-label="关闭">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4l12 12M16 4L4 16" /></svg>
          </button>
        </div>
        <div className={`modal-body ${bodyClassName}`}>{children}</div>
      </section>
    </div>
  );
}
