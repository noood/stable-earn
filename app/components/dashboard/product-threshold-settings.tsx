"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ActionButton, ModalFrame, SectionIntro } from "@/app/components/ui";
import { readLocalPreviewProductThreshold, saveLocalPreviewProductThreshold } from "@/lib/local-preview-storage";
import { minimumOpportunityApr } from "@/lib/opportunity-policy";
import { isProductThreshold } from "@/lib/product-threshold";

const title = "利率门槛设置";
const endpoint = "/private/api/product-threshold";

export function ProductThresholdSettings({ open, onClose, savedThreshold, onRead, onSaved, readingAccount, activeThreshold, localPreview, readOnly }: {
  open: boolean;
  onClose: () => void;
  savedThreshold?: number;
  onRead: (threshold: number) => void;
  onSaved: (threshold: number) => void;
  readingAccount: boolean;
  activeThreshold: number;
  localPreview: boolean;
  readOnly: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const readController = useRef<AbortController | null>(null);
  const inputId = useId();
  const unitId = useId();

  useEffect(() => {
    if (!open || readOnly || readingAccount) return;
    const controller = new AbortController();
    readController.current = controller;
    async function load() {
      try {
        const threshold = localPreview
          ? readLocalPreviewProductThreshold()
          : await fetch(endpoint, { cache: "no-store", signal: controller.signal }).then(async (response) => {
            if (!response.ok) throw new Error("settings unavailable");
            const data = await response.json() as { productThreshold?: unknown };
            return data.productThreshold;
          });
        if (!isProductThreshold(threshold)) throw new Error("invalid threshold");
        if (!controller.signal.aborted) onRead(threshold);
      } catch {
        if (!controller.signal.aborted) setLoadFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [loadAttempt, localPreview, onRead, open, readOnly, readingAccount]);

  const saved = readOnly ? minimumOpportunityApr : savedThreshold;
  const draftText = draft ?? (saved === undefined ? "" : String(saved));
  const value = draftText === "" ? undefined : Number(draftText);
  const valid = isProductThreshold(value);
  const loading = saved === undefined && !loadFailed;
  const pending = saved !== undefined && saved !== activeThreshold;
  const error = saveError ? "保存失败，请重试。" : saved === undefined && loadFailed ? "暂时无法读取利率门槛。" : "";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || saved === undefined || saving || readOnly || value === saved) return;
    readController.current?.abort();
    setSaving(true);
    setSaveError(false);
    try {
      if (localPreview) saveLocalPreviewProductThreshold(value);
      else {
        const response = await fetch(endpoint, {
          method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ productThreshold: value }),
        });
        if (!response.ok) throw new Error("settings save failed");
      }
      onSaved(value);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  }

  return <ModalFrame compact open={open} ariaLabel={title} title={title} onClose={onClose} busy={saving}>
    <form className="space-y-3" onSubmit={submit}>
      <div>
        <SectionIntro title={<label htmlFor={inputId}>最低年化利率（APR）</label>} />
        <div className="settings-input relative flex items-center gap-2" aria-busy={loading || undefined}>
          <input id={inputId} className="min-w-0 flex-1 bg-transparent type-label" type="number" min="0" step="any" inputMode="decimal"
            aria-describedby={unitId}
            value={draftText}
            disabled={saved === undefined || saving || Boolean(readOnly)}
            onChange={(event) => setDraft(event.currentTarget.value)} />
          {loading && <span className="skeleton-block pointer-events-none absolute start-3 top-1/2 h-4 w-8 -translate-y-1/2" aria-hidden="true" />}
          <span id={unitId} className="text-secondary type-label">%</span>
        </div>
      </div>
      <div className="space-y-2 text-secondary type-caption">
        <p>此门槛用于持仓表格的产品展示、变更历史提醒、计算剩余高息额度、以及新资金分配计算器的默认筛选等。平台默认显示 APR，APY 会被换算成 APR 显示。</p>
        <p>只有高于门槛的 API 活期或定期产品才会出现在持仓表格中；手动添加的产品不受该限制，有持仓的产品(USDC/USDT/UDSGO&gt;0.01，BTC 不限最小持仓）不受该限制。</p>
      </div>
      {pending && <p className="type-caption text-muted" role="status">已保存 {saved}%，目前显示按 {activeThreshold}% 筛选的数据。新门槛将在数据刷新后生效。</p>}
      {error && <p className="type-caption text-danger" role="alert">{error}</p>}
      <div className="modal-actions">
        <ActionButton type="button" variant="secondary" onClick={onClose} disabled={saving}>{readOnly ? "关闭" : "取消"}</ActionButton>
        {saved === undefined && loadFailed ? <ActionButton type="button" onClick={() => {
          setLoadFailed(false);
          setLoadAttempt((attempt) => attempt + 1);
        }}>重试</ActionButton>
          : !readOnly && <ActionButton type="submit" disabled={saving || !valid || saved === value}>{saving ? "保存中…" : "保存"}</ActionButton>}
      </div>
    </form>
  </ModalFrame>;
}
