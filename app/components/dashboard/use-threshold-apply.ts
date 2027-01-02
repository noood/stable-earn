"use client";

import { useEffect, useRef, useState } from "react";
import { readLocalPreviewProductThreshold } from "@/lib/local-preview-storage";
import { isProductThreshold } from "@/lib/product-threshold";

/** 读取账户里最新保存的利率门槛；本地预览读浏览器里的值。 */
export async function readSavedProductThreshold(localPreview: boolean, signal?: AbortSignal) {
  if (localPreview) return readLocalPreviewProductThreshold();
  const response = await fetch("/private/api/product-threshold", { cache: "no-store", signal });
  if (!response.ok) throw new Error("settings unavailable");
  const { productThreshold } = await response.json() as { productThreshold?: unknown };
  if (!isProductThreshold(productThreshold)) throw new Error("invalid threshold");
  return productThreshold;
}

/**
 * 已保存的利率门槛与当前数据使用的门槛不一致时自动应用一次，保存后立即发起的那次刷新也计入。
 * 之后仍不一致就按“未生效”展示，直到重新保存门槛或刷新浏览器。
 */
export function useThresholdApply({ saved, applied, updating, paused, blocked, refreshCount, isRefreshing, readSaved, onSavedRead, refresh }: {
  saved?: number;
  /** 当前数据使用的门槛；还没有数据时为 undefined，此时没有“未生效”可言。 */
  applied?: number;
  updating: boolean;
  /** 编辑或保存持仓等期间不发起刷新。 */
  paused: boolean;
  blocked: boolean;
  /** 每结束一次产品请求加一，让等待中的判断重新执行。 */
  refreshCount: number;
  isRefreshing: () => boolean;
  readSaved: () => Promise<number>;
  onSavedRead: (threshold: number) => void;
  refresh: () => void;
}) {
  const attemptedRef = useRef<number | undefined>(undefined);
  const [attempted, setAttempted] = useState<number>();
  /** 已向服务器确认过保存值的那一组“保存值/数据值”。 */
  const [verified, setVerified] = useState<string>();
  const pending = saved !== undefined && applied !== undefined && saved !== applied;
  const comparison = `${saved}/${applied}`;

  function attempt(threshold: number) {
    attemptedRef.current = threshold;
    setAttempted(threshold);
    refresh();
  }

  useEffect(() => {
    if (!pending || updating || paused || blocked) return;
    let cancelled = false;
    // 其他设备可能改过门槛，先以最新的保存值为准再比较，避免误报未生效。
    void readSaved().catch(() => saved).then((latest) => {
      if (cancelled || isRefreshing()) return;
      if (latest !== saved) {
        onSavedRead(latest);
        return;
      }
      setVerified(comparison);
      if (attemptedRef.current !== latest) attempt(latest);
    });
    return () => { cancelled = true; };
    // 回调每次渲染都会重建，只在比较条件变化或一次请求结束后重新判断。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, saved, applied, updating, paused, blocked, refreshCount]);

  const failed = pending && !updating && (blocked || (attempted === saved && verified === comparison));
  return {
    status: !pending ? undefined : failed ? "failed" as const : "applying" as const,
    /** 保存了新门槛：重新给一次自动应用机会，能刷新时立即刷新。 */
    onSave(threshold: number, canRefresh: boolean) {
      attemptedRef.current = undefined;
      setAttempted(undefined);
      // 刚写入成功的值不用再读一次。
      setVerified(`${threshold}/${applied}`);
      if (canRefresh) attempt(threshold);
    },
  };
}
