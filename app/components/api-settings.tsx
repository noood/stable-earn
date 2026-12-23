"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type InputHTMLAttributes } from "react";
import { AccountBadge, ActionButton, CheckIcon, FeedbackPanel, ModalFrame, SectionIntro } from "@/app/components/ui";
import { useDismissibleDetails } from "@/app/components/use-dismissible-details";
import { useTransitionPresence } from "@/app/components/use-transition-presence";
import { LoadingIcon } from "./loading-icon";
import type { Account } from "@/lib/domain";
import { accounts } from "@/lib/seed-data";
import { apiCheckSuccessFeedbackMs, formatRetryWait, initialApiCheckUiState, parseRetryAfterSeconds, transitionApiCheckUiState } from "@/lib/api-check-ui-state";
import { normalizeWalletAddress } from "@/lib/wallet-address";

type ApiCredentialSource = {
  id: string;
  label: string;
  configured: boolean;
  requiresPassphrase: boolean;
  syncDescription: string;
};
type ManualDataSource = {
  id: string;
  label: string;
  statusLabel?: string;
  syncDescription: string;
};
type ApiConfigResult = { sources: ApiCredentialSource[]; manualSources: ManualDataSource[] };
type CapabilityReport = {
  generatedAt: string;
  dataChangesCommitted: false;
  includesHoldingAmounts: false;
  checks: unknown[];
  requestSafety?: {
    requestsStarted: number;
    requestLimit: number;
    concurrencyLimit: number;
    stopReason: "request_limit" | "rate_limited" | null;
    rateLimitedPlatform?: string;
    retryAfterSeconds?: number;
  };
  [key: string]: unknown;
};

type CredentialFeedback = { location: "form" | "list"; text: string; error?: boolean };
type CashPlusFeedback = { phase: "checking" } | { phase: "done"; text: string; error: boolean };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readObject(response: Response) {
  const body: unknown = await response.json().catch(() => null);
  return isObject(body) ? body : null;
}

async function submitSettings(url: string, options: RequestInit, failure: string) {
  const response = await fetch(url, options).catch(() => null);
  if (!response) throw new Error(failure);
  const body = await readObject(response);
  if (!response.ok) throw new Error(typeof body?.error === "string" && body.error.trim() ? body.error : failure);
  return body;
}

function isSource(value: unknown): value is ManualDataSource {
  return isObject(value) && typeof value.id === "string" && typeof value.label === "string"
    && typeof value.syncDescription === "string" && (value.statusLabel === undefined || typeof value.statusLabel === "string");
}

function isApiConfig(body: Record<string, unknown> | null): body is ApiConfigResult {
  return Array.isArray(body?.sources) && Array.isArray(body.manualSources) && body.manualSources.every(isSource)
    && body.sources.every((source: unknown) => isObject(source) && typeof source.configured === "boolean"
      && typeof source.requiresPassphrase === "boolean" && isSource(source));
}

function isCount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isCapabilityReport(body: Record<string, unknown> | null): body is CapabilityReport {
  if (!body || typeof body.generatedAt !== "string" || !Number.isFinite(Date.parse(body.generatedAt))
    || !isCount(body.checkedScopeCount) || !isCount(body.checkedItemCount)
    || body.dataChangesCommitted !== false || body.includesHoldingAmounts !== false || !Array.isArray(body.checks)) return false;
  const safety = body.requestSafety;
  if (safety === undefined) return true;
  if (!isObject(safety) || !isCount(safety.requestsStarted) || !isCount(safety.requestLimit) || !isCount(safety.concurrencyLimit)) return false;
  const reason = safety.stopReason;
  return (reason === null || reason === "request_limit" || reason === "rate_limited")
    && (safety.rateLimitedPlatform === undefined || typeof safety.rateLimitedPlatform === "string")
    && (safety.retryAfterSeconds === undefined || isCount(safety.retryAfterSeconds));
}

function isLocalRateLimitDemoUrl() {
  if (process.env.NODE_ENV === "production" || typeof window === "undefined") return false;
  const localHost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  return localHost && new URLSearchParams(window.location.search).get("apiCheckScenario") === "rate-limited";
}

export function ApiSettings({ open, onClose, onCredentialsRemoved }: { open: boolean; onClose: () => void; onCredentialsRemoved: () => Promise<boolean> }) {
  const [status, setStatus] = useState<ApiConfigResult | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<ApiCredentialSource | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [apiCheckState, setApiCheckState] = useState(initialApiCheckUiState);
  const [cashPlusFeedback, setCashPlusFeedback] = useState<CashPlusFeedback | null>(null);
  const [capabilityReport, setCapabilityReport] = useState<CapabilityReport | null>(null);
  const [rateLimitDetected, setRateLimitDetected] = useState(false);
  const [retryWaitSeconds, setRetryWaitSeconds] = useState(0);
  const [localRateLimitDemoEnabled, setLocalRateLimitDemoEnabled] = useState(false);
  const [message, setMessage] = useState<CredentialFeedback | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [walletAddress, setWalletAddress] = useState<string | null | undefined>(undefined);
  const [walletDraft, setWalletDraft] = useState("");
  const [editingWallet, setEditingWallet] = useState(false);
  const [pendingWalletRemoval, setPendingWalletRemoval] = useState(false);
  const [removalOpen, setRemovalOpen] = useState(false);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletLoadError, setWalletLoadError] = useState(false);
  const [walletMessage, setWalletMessage] = useState<string | null>(null);
  const [walletMessageError, setWalletMessageError] = useState(false);
  const walletRequestGeneration = useRef(0);
  const statusRequestGeneration = useRef(0);
  const capabilityCompletionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function loadStatus() {
    const generation = ++statusRequestGeneration.current;
    setStatusError(false);
    try {
      const response = await fetch("/private/api/credentials", { cache: "no-store" });
      const result = await readObject(response);
      if (!response.ok || !isApiConfig(result)) throw new Error("status unavailable");
      if (generation === statusRequestGeneration.current) setStatus(result);
    } catch {
      if (generation === statusRequestGeneration.current) setStatusError(true);
    }
  }

  useEffect(() => {
    if (open) void loadStatus();
    return () => { statusRequestGeneration.current += 1; };
  }, [open]);

  useEffect(() => {
    setLocalRateLimitDemoEnabled(isLocalRateLimitDemoUrl());
  }, []);

  async function loadWallet() {
    const generation = ++walletRequestGeneration.current;
    setWalletLoadError(false);
    try {
      const response = await fetch("/private/api/wallet", { cache: "no-store" });
      if (!response.ok) throw new Error("wallet unavailable");
      const result = await response.json() as { address: string | null };
      if (result.address !== null && !normalizeWalletAddress(result.address)) throw new Error("invalid wallet");
      if (generation !== walletRequestGeneration.current) return;
      setWalletAddress(result.address);
      setWalletLoadError(false);
    } catch {
      if (generation !== walletRequestGeneration.current) return;
      setWalletLoadError(true);
    }
  }

  useEffect(() => {
    if (open) void loadWallet();
    else walletRequestGeneration.current += 1;
  }, [open]);

  async function changeWallet(remove = false) {
    const address = remove ? null : normalizeWalletAddress(walletDraft);
    if (!remove && !address) return;
    walletRequestGeneration.current += 1;
    setWalletBusy(true);
    setWalletMessage(null);
    if (remove) setRemovalError(null);
    setWalletMessageError(false);
    const failure = remove ? "钱包移除失败，请稍后重试。" : "钱包保存失败，请稍后重试。";
    try {
      const result = await submitSettings("/private/api/wallet", {
        method: remove ? "DELETE" : "PUT",
        ...(remove ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address }) }),
      }, failure);
      if (result?.address !== address) throw new Error(remove ? "未能确认钱包地址已移除，请稍后重试。" : "未能确认钱包地址已保存，请稍后重试。");
      setWalletAddress(address);
      setWalletDraft("");
      setEditingWallet(false);
      if (remove) setRemovalOpen(false);
      setWalletLoadError(false);
      setWalletMessage(remove ? "钱包地址已移除。" : "钱包地址已保存；下次刷新将读取此钱包的持仓。");
      if (!await onCredentialsRemoved().catch(() => false)) {
        setWalletMessage(remove ? "钱包已移除，页面数据读取失败，请刷新页面。" : "钱包已保存，页面数据读取失败，请刷新页面。");
        setWalletMessageError(true);
      }
    } catch (error) {
      const feedback = error instanceof Error ? error.message : failure;
      if (remove) setRemovalError(feedback);
      else {
        setWalletMessage(feedback);
        setWalletMessageError(true);
      }
    } finally {
      setWalletBusy(false);
    }
  }

  useEffect(() => () => {
    if (capabilityCompletionTimer.current) clearTimeout(capabilityCompletionTimer.current);
  }, []);

  useEffect(() => {
    if (retryWaitSeconds <= 0) return;
    const timer = setTimeout(() => setRetryWaitSeconds((remaining) => Math.max(0, remaining - 1)), 1000);
    return () => clearTimeout(timer);
  }, [retryWaitSeconds]);

  const resetClosedSettings = useCallback(() => {
    setWalletAddress(undefined);
    setWalletLoadError(false);
    setEditingWallet(false);
    setPendingWalletRemoval(false);
    setWalletDraft("");
    setWalletMessage(null);
    setApiKey("");
    setApiSecret("");
    setPassphrase("");
    setSelectedId(null);
    setMessage(null);
    setCashPlusFeedback(null);
  }, []);

  const selected = status?.sources.find((source) => source.id === selectedId) ?? null;

  function clearForm() {
    setApiKey("");
    setApiSecret("");
    setPassphrase("");
  }

  function confirmConfigured(accountId: string, configured: boolean) {
    if (accountId === "bitget-global") setCashPlusFeedback(null);
    setStatus((current) => current && {
      ...current,
      sources: current.sources.map((source) => source.id === accountId ? { ...source, configured } : source),
    });
  }

  async function save() {
    if (!selected) return;
    const failureMessage = "保存 API 配置失败，请稍后重试。";
    setBusy(true);
    setMessage(null);
    try {
      const result = await submitSettings("/private/api/credentials", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: selected.id, apiKey, apiSecret, passphrase }),
      }, failureMessage);
      if (result?.saved !== true || result.accountId !== selected.id) throw new Error("未能确认 API 配置已保存，请稍后重试。");
      confirmConfigured(selected.id, true);
      clearForm();
      setSelectedId(null);
      setMessage({ location: "list", text: `${selected.label} 已加密保存到当前邮箱。` });
      await loadStatus();
    } catch (error) {
      setMessage({ location: "form", text: error instanceof Error ? error.message : failureMessage });
    } finally {
      setBusy(false);
    }
  }

  function cancelRemoval() {
    setRemovalOpen(false);
  }

  const finishRemoval = useCallback(() => {
    setPendingRemoval(null);
    setPendingWalletRemoval(false);
    setRemovalError(null);
  }, []);

  async function remove(accountId: string, label: string) {
    setBusy(true);
    setMessage(null);
    setRemovalError(null);
    try {
      const result = await submitSettings(`/private/api/credentials?accountId=${encodeURIComponent(accountId)}`, { method: "DELETE" }, "移除失败，请稍后重试。");
      if (result?.deleted !== true || result.accountId !== accountId) throw new Error("未能确认 API 配置已移除，请稍后重试。");
      confirmConfigured(accountId, false);
      setRemovalOpen(false);
      setMessage({ location: "list", text: `${label} 的 API 配置已移除。` });
      const [, refreshed] = await Promise.all([loadStatus(), onCredentialsRemoved().catch(() => false)]);
      if (!refreshed) setMessage({ location: "list", error: true, text: `${label} 的 API 配置已移除，页面数据读取失败，请刷新页面。` });
    } catch (error) {
      setRemovalError(error instanceof Error ? error.message : "移除失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }

  async function checkCashPlus() {
    const failure = "现金宝检测失败，请稍后重试。";
    setCashPlusFeedback({ phase: "checking" });
    try {
      const result = await submitSettings("/private/api/diagnostics/bitget-products?mode=cashplus", {
        method: "POST", cache: "no-store",
      }, failure);
      if (result?.status === "request_failed") {
        const codes = [
          typeof result.httpStatus === "number" ? `HTTP ${result.httpStatus}` : null,
          typeof result.apiCode === "string" && /^\d{1,10}$/.test(result.apiCode) ? `Bitget ${result.apiCode}` : null,
        ].filter(Boolean).join("，");
        throw new Error(result.errorKind === "timeout" ? "现金宝 API 请求超时，请稍后重试。"
          : codes ? `现金宝 API 请求失败（${codes}）。` : "现金宝 API 请求失败，请稍后重试。");
      }

      const status = result?.status;
      if (status !== "returned" && status !== "empty" && status !== "partial") throw new Error(failure);
      const detail = [
        typeof result?.aprPercent === "number" ? `APR ${result.aprPercent.toFixed(2)}%` : null,
        Array.isArray(result?.coins) && result.coins.length > 0 ? `申购币种 ${result.coins.join("、")}` : null,
      ].filter(Boolean).join(" · ");
      const summary = status === "empty" ? "现金宝查询成功，未返回申购币种。"
        : status === "partial" ? "现金宝部分数据未返回。" : "现金宝检测成功。";
      setCashPlusFeedback({ phase: "done", text: detail ? `${summary}${detail}` : summary, error: status === "partial" });
    } catch (error) {
      setCashPlusFeedback({ phase: "done", text: error instanceof Error ? error.message : failure, error: true });
    }
  }

  async function probeCapabilities() {
    if (retryWaitSeconds > 0) return;
    if (capabilityCompletionTimer.current) clearTimeout(capabilityCompletionTimer.current);
    capabilityCompletionTimer.current = null;
    setApiCheckState((current) => transitionApiCheckUiState(current, { type: "start" }));
    setCapabilityReport(null);
    setRateLimitDetected(false);
    setRetryWaitSeconds(0);
    try {
      let result: CapabilityReport;
      if (localRateLimitDemoEnabled) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        result = {
          generatedAt: new Date().toISOString(),
          dataChangesCommitted: false,
          cooldownRecorded: true,
          includesHoldingAmounts: false,
          checkedScopeCount: 56,
          checkedItemCount: 112,
          checks: [],
          requestSafety: { requestsStarted: 8, requestLimit: 40, concurrencyLimit: 3, stopReason: "rate_limited", retryAfterSeconds: 292 },
        };
      } else {
        const response = await fetch("/private/api/diagnostics/platform-capabilities", {
          method: "POST",
          cache: "no-store",
        }).catch(() => null);
        if (!response) throw new Error("检查失败，请稍后重试。");
        if (response.status === 429) {
          setRateLimitDetected(true);
          setRetryWaitSeconds(parseRetryAfterSeconds(response.headers.get("Retry-After")));
          setApiCheckState((current) => transitionApiCheckUiState(current, { type: "rate_limited" }));
          return;
        }
        const responseBody = await readObject(response);
        if (!response.ok) throw new Error(typeof responseBody?.error === "string" && responseBody.error.trim() ? responseBody.error : "检查失败，请稍后重试。");
        if (!isCapabilityReport(responseBody)) throw new Error("未能读取检测报告，请稍后重试。");
        result = responseBody;
      }
      setCapabilityReport(result);
      if (result.requestSafety?.stopReason === "rate_limited") {
        setRateLimitDetected(true);
        setRetryWaitSeconds(Math.max(0, result.requestSafety.retryAfterSeconds ?? 60));
      }
      const partialReport = result.requestSafety?.stopReason != null;
      setApiCheckState((current) => transitionApiCheckUiState(current, { type: partialReport ? "partial_report" : "report_generated" }));
      if (!partialReport) {
        capabilityCompletionTimer.current = setTimeout(() => {
          setApiCheckState((current) => transitionApiCheckUiState(current, { type: "feedback_elapsed" }));
          capabilityCompletionTimer.current = null;
        }, apiCheckSuccessFeedbackMs);
      }
    } catch (error) {
      setCapabilityReport(null);
      setApiCheckState((current) => transitionApiCheckUiState(current, {
        type: "failed",
        error: error instanceof Error ? error.message : "检查失败，请稍后重试。",
      }));
    }
  }

  function downloadCapabilityReport() {
    if (!capabilityReport) return;
    const blob = new Blob([`${JSON.stringify(capabilityReport, null, 2)}\n`], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `platform-api-check-${new Date(capabilityReport.generatedAt).toISOString().replaceAll(":", "-")}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const probingCapabilities = apiCheckState.phase === "checking";
  const modalBusy = busy || walletBusy || probingCapabilities || cashPlusFeedback?.phase === "checking";
  const retryWaitLabel = formatRetryWait(retryWaitSeconds);

  const removalDialog = pendingWalletRemoval ? (
    <ModalFrame key="remove-wallet" compact open={open && removalOpen} ariaLabel="移除钱包地址" title="移除钱包地址" onClose={cancelRemoval} onAfterClose={finishRemoval} busy={walletBusy}>
      <p className="text-secondary type-body">移除后，Bitget Wallet / Morph 产品会从列表中移除，已同步的当前持仓会清除；产品资料与变更记录保留。重新添加钱包并成功同步后可恢复展示。</p>
      {removalError && <FeedbackPanel tone="danger" className="mt-4">{removalError}</FeedbackPanel>}
      <div className="modal-actions">
        <ActionButton variant="secondary" disabled={walletBusy} onClick={cancelRemoval}>取消</ActionButton>
        <ActionButton variant="danger" disabled={walletBusy} onClick={() => void changeWallet(true)}>{walletBusy ? "正在移除…" : "确认移除钱包"}</ActionButton>
      </div>
    </ModalFrame>
  ) : pendingRemoval ? (
    <ModalFrame key="remove-api" compact open={open && removalOpen} ariaLabel="移除 API 配置及产品" title="移除 API 配置及产品" onClose={cancelRemoval} onAfterClose={finishRemoval} busy={busy}>
      <p className="text-secondary type-body">移除后，该账户关联的所有 API 产品都会从列表中移除。已保存的持仓、产品资料和变更记录会保留；同步缓存会清除，之后重新配置并成功同步即可恢复产品。</p>
      {removalError && <FeedbackPanel tone="danger" className="mt-4">{removalError}</FeedbackPanel>}
      <div className="modal-actions">
        <ActionButton variant="secondary" disabled={busy} onClick={cancelRemoval}>取消</ActionButton>
        <ActionButton variant="danger" disabled={busy} onClick={() => void remove(pendingRemoval.id, pendingRemoval.label)}>{busy ? "正在移除…" : "移除配置及产品"}</ActionButton>
      </div>
    </ModalFrame>
  ) : null;

  return <>
    <ModalFrame ariaLabel="数据源设置" title="数据源设置" open={open} inactive={Boolean(pendingRemoval) || pendingWalletRemoval} onClose={onClose} onAfterClose={resetClosedSettings} busy={modalBusy} bodyClassName="api-settings-body space-y-8">
      <section>
        <SectionIntro title="配置 API" description="Key 和 Secret 由服务器加密保存；完整密钥不会返回浏览器。" />
        {statusError && <FeedbackPanel tone="danger" className="mb-3">配置状态读取失败，请重试。<ActionButton variant="text" size="small" disabled={modalBusy} onClick={() => void loadStatus()}>重试</ActionButton></FeedbackPanel>}
        <div className="api-connection-list">
          {status?.sources.map((source) => {
            const account = accounts.find((item) => item.id === source.id);
            const isSelected = selected?.id === source.id;
            const canCheckCashPlus = source.id === "bitget-global" && source.configured;
            const statusLabel = source.configured ? "已配置" : "未配置";
            const statusClass = source.configured ? "status-chip-highlight" : "status-chip-muted";
            const openEditor = () => {
              setSelectedId(source.id);
              clearForm();
              setMessage(null);
            };

            return (
              <SourceRow key={source.id} account={account} label={source.label} statusLabel={statusLabel} statusClass={statusClass} description={source.syncDescription} actions={<>
                {!source.configured && <ActionButton variant="secondary" disabled={modalBusy || isSelected} onClick={openEditor}>添加</ActionButton>}
                {source.configured && <SourceRowMenu label={source.label} updateLabel="更新 API 配置" removeLabel="移除 API 配置" disabled={modalBusy || isSelected} onUpdate={openEditor} onRemove={() => { setRemovalError(null); setMessage(null); setPendingRemoval(source); setRemovalOpen(true); }}
                  extraAction={canCheckCashPlus ? { label: "检查现金宝", run: () => void checkCashPlus() } : undefined} />}
              </>}>
                {canCheckCashPlus && cashPlusFeedback && <FeedbackPanel className="mt-3" tone={cashPlusFeedback.phase === "done" && cashPlusFeedback.error ? "danger" : "neutral"}>
                  {cashPlusFeedback.phase === "checking" ? "正在检查现金宝…" : cashPlusFeedback.text}
                </FeedbackPanel>}
                <SourceEditor open={isSelected}>
                  <form className="api-credential-form mt-4 space-y-4" onSubmit={(event) => { event.preventDefault(); if (isSelected && !modalBusy) void save(); }} autoComplete="off">
                    <div>
                      <h4 className="type-body font-semibold">配置 {source.label}</h4>
                      <p className="text-muted type-caption mt-1">只填写只读密钥；交易、转账、申购、赎回和提现权限必须关闭。</p>
                    </div>
                    <SettingsField label="API Key" type="password" value={isSelected ? apiKey : ""} onChange={setApiKey} disabled={modalBusy} />
                    <SettingsField label="API Secret" type="password" value={isSelected ? apiSecret : ""} onChange={setApiSecret} disabled={modalBusy} />
                    {source.requiresPassphrase && <SettingsField label="Passphrase" type="password" value={isSelected ? passphrase : ""} onChange={setPassphrase} disabled={modalBusy} />}
                    {isSelected && message?.location === "form" && <SettingsError>{message.text}</SettingsError>}
                    <div className="flex justify-end gap-2">
                      <ActionButton type="button" variant="secondary" disabled={modalBusy} onClick={() => { setSelectedId(null); clearForm(); setMessage(null); }}>取消</ActionButton>
                      <ActionButton type="submit" disabled={modalBusy || !apiKey.trim() || !apiSecret.trim() || (source.requiresPassphrase && !passphrase.trim())}>{busy ? "加密保存中…" : "加密保存"}</ActionButton>
                    </div>
                  </form>
                </SourceEditor>
              </SourceRow>
            );
          }) ?? (statusError ? null : <SourceListSkeleton label="正在读取配置状态" rows={6} />)}
          {(status?.manualSources ?? []).map((source) => {
            const account = accounts.find((item) => item.id === source.id);
            return <SourceRow key={source.id} account={account} label={source.label} statusLabel={source.statusLabel ?? "手动维护"} statusClass="status-chip-muted" description={source.syncDescription} />;
          })}
        </div>
        {message?.location === "list" && <FeedbackPanel tone={message.error ? "danger" : "neutral"} className="mt-3">{message.text}</FeedbackPanel>}
      </section>
      <section>
        <SectionIntro title="钱包地址" description="通过钱包地址同步链上理财持仓。" />
        {walletLoadError ? <FeedbackPanel tone="danger">钱包配置读取失败。<ActionButton variant="text" size="small" disabled={modalBusy} onClick={() => void loadWallet()}>重试读取钱包</ActionButton></FeedbackPanel>
          : walletAddress === undefined ? <div className="api-connection-list"><SourceListSkeleton label="正在读取钱包配置" rows={1} showAction /></div>
          : <div className="api-connection-list"><SourceRow account={accounts.find((account) => account.id === "bitget-wallet-morph")} label="Bitget Wallet" statusLabel={walletAddress ? "已配置" : "未配置"} statusClass={walletAddress ? "status-chip-highlight" : "status-chip-muted"} description="Morph 链" actions={walletAddress
            ? <SourceRowMenu label="Bitget Wallet" updateLabel="修改钱包" removeLabel="移除钱包" disabled={modalBusy || editingWallet} onUpdate={() => { setWalletDraft(walletAddress); setEditingWallet(true); setWalletMessage(null); }} onRemove={() => { setRemovalError(null); setWalletMessage(null); setPendingWalletRemoval(true); setRemovalOpen(true); }} />
            : <ActionButton variant="secondary" disabled={modalBusy || editingWallet} onClick={() => { setWalletDraft(""); setEditingWallet(true); setWalletMessage(null); }}>添加</ActionButton>}>
            <SourceEditor open={editingWallet}>
              <form className="api-credential-form mt-4 space-y-4" onSubmit={(event) => { event.preventDefault(); if (editingWallet && !modalBusy) void changeWallet(); }} autoComplete="off">
                <SettingsField label="钱包地址" value={walletDraft} onChange={setWalletDraft} disabled={modalBusy} maxLength={42} placeholder="0x…" />
                {walletDraft && !normalizeWalletAddress(walletDraft) && <p className="text-danger type-caption">请填写 0x 开头、40 位十六进制字符的钱包地址。</p>}
                {editingWallet && walletMessage && walletMessageError && <SettingsError>{walletMessage}</SettingsError>}
                <div className="flex justify-end gap-2"><ActionButton type="button" variant="secondary" disabled={modalBusy} onClick={() => { setEditingWallet(false); setWalletDraft(""); setWalletMessage(null); }}>取消</ActionButton><ActionButton type="submit" disabled={modalBusy || !normalizeWalletAddress(walletDraft)}>{walletBusy ? "正在保存…" : "保存"}</ActionButton></div>
              </form>
            </SourceEditor>
          </SourceRow></div>}
        {walletMessage && !editingWallet && <FeedbackPanel tone={walletMessageError ? "danger" : "neutral"} className="mt-3">{walletMessage}</FeedbackPanel>}
      </section>
      <section>
        <div className="api-settings-split-row">
          <SectionIntro title="API 检测" description="检查交易所接口是否可用、能获取哪些数据，并生成检测报告。" />
          <div className="api-check-actions">
            <ActionButton
              variant="secondary"
              className="api-check-button"
              aria-label={probingCapabilities ? "正在检测 API" : retryWaitSeconds > 0 ? `等待 ${retryWaitLabel} 后可检测` : apiCheckState.phase === "complete" ? "检测完成" : undefined}
              disabled={modalBusy || retryWaitSeconds > 0}
              onClick={() => void probeCapabilities()}
            >
              {probingCapabilities
                ? <LoadingIcon className="api-check-loading-icon" />
                : retryWaitSeconds > 0
                  ? retryWaitLabel
                : apiCheckState.phase === "complete"
                  ? <CheckIcon className="api-check-success-icon" />
                  : "检测"}
            </ActionButton>
            {capabilityReport
              && apiCheckState.downloadable
              && !rateLimitDetected
              && capabilityReport.requestSafety?.stopReason == null && <ActionButton variant="text" size="small" onClick={downloadCapabilityReport}>下载 JSON · {new Date(capabilityReport.generatedAt).toLocaleDateString("zh-CN")}</ActionButton>}
          </div>
        </div>
        {rateLimitDetected && <FeedbackPanel tone="danger" role="status" className="mt-3">
          {capabilityReport?.requestSafety
            ? `已发出 ${capabilityReport.requestSafety.requestsStarted} 次请求，${capabilityReport.requestSafety.rateLimitedPlatform ?? "平台"}限制了检查请求，已停止后续探测，本报告没有完整生成。`
            : "平台限制了检查请求，已停止后续探测，本次检查没有完整生成。"}{retryWaitSeconds > 0 ? "请等冷却时间结束后再次检测。" : "冷却时间已结束，可以重新检测。"}
        </FeedbackPanel>}
        {!rateLimitDetected && capabilityReport?.requestSafety && <p className="type-caption text-muted mt-3" role="status">
          {capabilityReport.requestSafety.stopReason === "request_limit"
            ? `已达到单次 ${capabilityReport.requestSafety.requestLimit} 次请求的保护上限，后续探测已停止；本报告可能不完整。`
            : `最多 ${capabilityReport.requestSafety.concurrencyLimit} 个只读请求同时进行；本次共发起 ${capabilityReport.requestSafety.requestsStarted} 个请求。`}
        </p>}
        {apiCheckState.error && <FeedbackPanel tone="danger" className="mt-3">{apiCheckState.error}</FeedbackPanel>}
      </section>
    </ModalFrame>
    {removalDialog}
  </>;
}

type SourceSummaryProps = { account?: Account; label: string; statusLabel: string; statusClass: string; description: string };

function SourceRow({ actions, children, ...summary }: SourceSummaryProps & { actions?: ReactNode; children?: ReactNode }) {
  return <div className="api-connection-row"><div className="flex items-center justify-between gap-6"><SourceSummary {...summary} />{actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}</div>{children}</div>;
}

function SourceEditor({ open, children }: { open: boolean; children: ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [present] = useTransitionPresence(open, panelRef);

  if (!present) return null;
  return <div ref={panelRef} className="api-source-editor" data-open={open} inert={!open} aria-hidden={open ? undefined : true}>
    <div className="api-source-editor-content">{children}</div>
  </div>;
}

function SourceSummary({ account, label, statusLabel, statusClass, description }: SourceSummaryProps) {
  return <div className="flex min-w-0 items-center gap-3">{account && <AccountBadge account={account} />}<div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="type-body font-semibold">{label}</span><span className={`status-chip status-chip-compact ${statusClass}`}>{statusLabel}</span></div><p className="text-secondary type-caption mt-1">{description}</p></div></div>;
}

function SourceListSkeleton({ label, rows, showAction = false }: { label: string; rows: number; showAction?: boolean }) {
  return <div role="status" aria-label={label} aria-busy="true">
    {Array.from({ length: rows }, (_, index) => <div key={index} className="api-connection-row api-settings-skeleton-row" aria-hidden="true">
      <span className="skeleton-block api-settings-skeleton-badge" />
      <span className="api-settings-skeleton-copy"><span className="skeleton-block" /><span className="skeleton-block" /></span>
      {showAction && <span className="skeleton-block api-settings-skeleton-action" />}
    </div>)}
  </div>;
}

function SourceRowMenu({ label, updateLabel, removeLabel, disabled, onUpdate, onRemove, extraAction }: { label: string; updateLabel: string; removeLabel: string; disabled: boolean; onUpdate: () => void; onRemove: () => void; extraAction?: { label: string; run: () => void } }) {
  const menuRef = useDismissibleDetails();

  function select(action: () => void) {
    // Hand focus back to the summary first, so closing the menu does not drop it to <body>
    // and a dialog opened by the action returns here.
    menuRef.current?.removeAttribute("open");
    menuRef.current?.querySelector("summary")?.focus();
    action();
  }

  return (
    <details ref={menuRef} className="api-row-menu relative">
      <summary className="icon-button api-row-menu-trigger list-none" aria-label={`${label} 更多操作`} aria-disabled={disabled} tabIndex={disabled ? -1 : 0} onClick={(event) => { if (disabled) event.preventDefault(); }}>
        <span aria-hidden="true">⋯</span>
      </summary>
      <div className="surface-popover api-row-menu-popover popover-motion popover-slide">
        <button type="button" disabled={disabled} onClick={() => select(onUpdate)} className="menu-item menu-item-compact">{updateLabel}</button>
        {extraAction && <button type="button" disabled={disabled} onClick={() => select(extraAction.run)} className="menu-item menu-item-compact">{extraAction.label}</button>}
        <button type="button" disabled={disabled} onClick={() => select(onRemove)} className="menu-item menu-item-compact menu-item-danger">{removeLabel}</button>
      </div>
    </details>
  );
}

function SettingsError({ children }: { children: string }) {
  return <p className="type-caption text-danger font-semibold" role="alert">{children}</p>;
}

function SettingsField({ label, value, onChange, type = "text", ...inputProps }: { label: string; value: string; onChange: (value: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "className">) {
  return <label className="block"><span className="text-secondary type-caption mb-2 block font-normal">{label}</span><input {...inputProps} type={type} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={type === "password" ? "new-password" : "off"} autoCapitalize="none" spellCheck={false} className="settings-input type-body" /></label>;
}
