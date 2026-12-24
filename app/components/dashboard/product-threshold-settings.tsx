"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { ActionButton, ModalFrame, SectionIntro } from "@/app/components/ui";
import { readLocalPreviewProductThreshold, saveLocalPreviewProductThreshold } from "@/lib/local-preview-storage";
import { minimumOpportunityApr } from "@/lib/opportunity-policy";
import { isProductThreshold } from "@/lib/product-threshold";

const title = "产品门槛设置";
const endpoint = "/private/api/product-threshold";

export function ProductThresholdSettings({ open, onClose, onSaved, activeThreshold, localPreview, readOnly }: {
  open: boolean;
  onClose: () => void;
  onSaved: (threshold: number) => void;
  activeThreshold: number;
  localPreview: boolean;
  readOnly: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const inputId = useId();
  const unitId = useId();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function load() {
      setSaved(undefined);
      setDraft("");
      setError("");
      try {
        const threshold = readOnly ? minimumOpportunityApr : localPreview
          ? readLocalPreviewProductThreshold()
          : await fetch(endpoint, { cache: "no-store", signal: controller.signal }).then(async (response) => {
            if (!response.ok) throw new Error("settings unavailable");
            const data = await response.json() as { productThreshold?: unknown };
            return data.productThreshold;
          });
        if (!isProductThreshold(threshold)) throw new Error("invalid threshold");
        if (controller.signal.aborted) return;
        setSaved(threshold);
        setDraft(String(threshold));
      } catch {
        if (!controller.signal.aborted) setError("暂时无法读取产品门槛。");
      }
    }
    void load();
    return () => controller.abort();
  }, [loadAttempt, localPreview, open, readOnly]);

  const value = draft.trim() === "" ? undefined : Number(draft);
  const valid = isProductThreshold(value);
  const pending = saved !== undefined && saved !== activeThreshold;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || saved === undefined || saving || readOnly || value === saved) return;
    setSaving(true);
    setError("");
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
      setError("保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  }

  return <ModalFrame compact open={open} ariaLabel={title} title={title} onClose={onClose} busy={saving}>
    <form className="space-y-3" onSubmit={submit}>
      <div>
        <SectionIntro title={<label htmlFor={inputId}>最低 APR</label>} />
        <div className="settings-input flex items-center gap-2">
          <input id={inputId} className="min-w-0 flex-1 bg-transparent type-label" type="number" min="0" step="any" inputMode="decimal"
            aria-describedby={unitId}
            value={draft} placeholder={saved === undefined && !error ? "读取中…" : undefined}
            disabled={saved === undefined || saving || Boolean(readOnly)}
            onChange={(event) => setDraft(event.currentTarget.value)} />
          <span id={unitId} className="text-secondary type-label">%</span>
        </div>
      </div>
      <div className="space-y-2 text-secondary type-caption">
        <p>此门槛用于持仓表格的产品展示、变更历史提醒、计算剩余高息额度、以及新资金分配计算器的默认筛选等。</p>
        <p>只有高于门槛的 API 活期或定期产品才会出现在持仓表格中；手动添加的产品不受该限制，有持仓的产品(USDC/USDT/UDSGO&gt;0.01，BTC 不限最小持仓）不受该限制。</p>
      </div>
      {pending && <p className="type-caption text-muted" role="status">已保存 {saved}%，目前显示按 {activeThreshold}% 筛选的数据。新门槛将在数据刷新后生效。</p>}
      {error && <p className="type-caption text-danger" role="alert">{error}</p>}
      <div className="modal-actions">
        <ActionButton type="button" variant="secondary" onClick={onClose} disabled={saving}>{readOnly ? "关闭" : "取消"}</ActionButton>
        {saved === undefined && error ? <ActionButton type="button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>重试</ActionButton>
          : !readOnly && <ActionButton type="submit" disabled={saving || !valid || saved === value}>{saving ? "保存中…" : "保存"}</ActionButton>}
      </div>
    </form>
  </ModalFrame>;
}
