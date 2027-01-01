"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type InputHTMLAttributes } from "react";
import { AccountBadge, ActionButton, CheckIcon, FeedbackPanel, ModalFrame, SectionIntro } from "@/app/components/ui";
import { useDismissibleDetails } from "@/app/components/use-dismissible-details";
import { useTransitionPresence } from "@/app/components/use-transition-presence";
import { LoadingIcon } from "./loading-icon";
import type { Account } from "@/lib/domain";
import { accounts } from "@/lib/seed-data";
import { apiCheckSuccessFeedbackMs, apiCheckWarning, formatRetryWait, initialApiCheckUiState, parseRetryAfterSeconds, transitionApiCheckUiState } from "@/lib/api-check-ui-state";
import { earnCheckAccounts, walletSettingsUrl, walletSources, type WalletSource } from "@/lib/platform-display";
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
  const [earnCheckScope] = useState(() => {
    if (process.env.NODE_ENV !== "development" || typeof window === "undefined"
      || !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)) return null;
    const scope = new URLSearchParams(window.location.search).get("earnChecks");
    return scope === "1" ? scope : earnCheckAccounts.find((account) => account.id === scope)?.id ?? null;
  });
  const earnChecks = earnCheckScope !== null;
  const earnCheckPlatform = earnCheckAccounts.find((account) => account.id === earnCheckScope);
  const [status, setStatus] = useState<ApiConfigResult | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<ApiCredentialSource | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [apiCheckState, setApiCheckState] = useState(initialApiCheckUiState);
  const [capabilityReport, setCapabilityReport] = useState<CapabilityReport | null>(null);
  const [rateLimitDetected, setRateLimitDetected] = useState(false);
  const [retryWaitSeconds, setRetryWaitSeconds] = useState(0);
  const [localRateLimitDemoEnabled, setLocalRateLimitDemoEnabled] = useState(false);
  const [message, setMessage] = useState<CredentialFeedback | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [walletAddresses, setWalletAddresses] = useState<Partial<Record<WalletSource["id"], string | null>>>({});
  const [walletDraft, setWalletDraft] = useState("");
  const [editingWallet, setEditingWallet] = useState<WalletSource | null>(null);
  const [pendingWalletRemoval, setPendingWalletRemoval] = useState<WalletSource | null>(null);
  const [removalOpen, setRemovalOpen] = useState(false);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletLoadErrors, setWalletLoadErrors] = useState<WalletSource["id"][]>([]);
  const [walletMessage, setWalletMessage] = useState<string | null>(null);
  const [walletMessageError, setWalletMessageError] = useState(false);
  const walletRequestGeneration = useRef({ "bitget-wallet-morph": 0, "coinbase-lending-base": 0 });
  const statusRequestGeneration = useRef(0);
  const capabilityCompletionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadStatus = useCallback(async () => {
    const generation = ++statusRequestGeneration.current;
    setStatusError(false);
    try {
      const response = await fetch(earnChecks ? "/private/api/credentials?scope=earn" : "/private/api/credentials", { cache: "no-store" });
      const result = await readObject(response);
      if (!response.ok || !isApiConfig(result)) throw new Error("status unavailable");
      if (earnCheckPlatform) result.sources = result.sources.filter((source) => source.id === earnCheckPlatform.id);
      if (generation === statusRequestGeneration.current) setStatus(result);
    } catch {
      if (generation === statusRequestGeneration.current) setStatusError(true);
    }
  }, [earnChecks, earnCheckPlatform]);

  useEffect(() => {
    if (open) void loadStatus();
    return () => { statusRequestGeneration.current += 1; };
  }, [open, loadStatus]);

  useEffect(() => {
    setLocalRateLimitDemoEnabled(isLocalRateLimitDemoUrl());
  }, []);

  const loadWallet = useCallback(async (source: WalletSource) => {
    const generation = ++walletRequestGeneration.current[source.id];
    setWalletLoadErrors((errors) => errors.filter((id) => id !== source.id));
    try {
      const response = await fetch(walletSettingsUrl(source), { cache: "no-store" });
      if (!response.ok) throw new Error("wallet unavailable");
      const result = await response.json() as { address: string | null };
      if (result.address !== null && !normalizeWalletAddress(result.address)) throw new Error("invalid wallet");
      if (generation === walletRequestGeneration.current[source.id]) {
        setWalletAddresses((addresses) => ({ ...addresses, [source.id]: result.address }));
      }
    } catch {
      if (generation === walletRequestGeneration.current[source.id]) setWalletLoadErrors((errors) => [...errors, source.id]);
    }
  }, []);

  useEffect(() => {
    const generations = walletRequestGeneration.current;
    if (open && !earnChecks) {
      for (const source of walletSources) void loadWallet(source);
    }
    return () => {
      for (const { id } of walletSources) generations[id] += 1;
    };
  }, [open, earnChecks, loadWallet]);

  async function changeWallet(source: WalletSource, remove = false) {
    const address = remove ? null : normalizeWalletAddress(walletDraft);
    if (!remove && !address) return;
    walletRequestGeneration.current[source.id] += 1;
    setWalletBusy(true);
    setWalletMessage(null);
    if (remove) setRemovalError(null);
    setWalletMessageError(false);
    const failure = remove ? "钱包移除失败，请稍后重试。" : "钱包保存失败，请稍后重试。";
    try {
      const result = await submitSettings(walletSettingsUrl(source), {
        method: remove ? "DELETE" : "PUT",
        ...(remove ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address }) }),
      }, failure);
      if (result?.address !== address) throw new Error(remove ? "未能确认钱包地址已移除，请稍后重试。" : "未能确认钱包地址已保存，请稍后重试。");
      setWalletAddresses((addresses) => ({ ...addresses, [source.id]: address }));
      setWalletDraft("");
      setEditingWallet(null);
      if (remove) setRemovalOpen(false);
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
    setWalletAddresses({});
    setWalletLoadErrors([]);
    setEditingWallet(null);
    setPendingWalletRemoval(null);
    setWalletDraft("");
    setWalletMessage(null);
    setApiKey("");
    setApiSecret("");
    setPassphrase("");
    setSelectedId(null);
    setMessage(null);
  }, []);

  const selected = status?.sources.find((source) => source.id === selectedId) ?? null;

  function clearForm() {
    setApiKey("");
    setApiSecret("");
    setPassphrase("");
  }

  function confirmConfigured(accountId: string, configured: boolean) {
    if (earnChecks) {
      setCapabilityReport(null);
      setApiCheckState(initialApiCheckUiState);
    }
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
    setPendingWalletRemoval(null);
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
      if (earnChecks && accountId === "coinbase") return;
      const [, refreshed] = await Promise.all([loadStatus(), onCredentialsRemoved().catch(() => false)]);
      if (!refreshed) setMessage({ location: "list", error: true, text: `${label} 的 API 配置已移除，页面数据读取失败，请刷新页面。` });
    } catch (error) {
      setRemovalError(error instanceof Error ? error.message : "移除失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }

  async function probeCapabilities() {
    if (retryWaitSeconds > 0) return;
    setMessage((current) => current?.location === "list" && !current.error ? null : current);
    if (capabilityCompletionTimer.current) clearTimeout(capabilityCompletionTimer.current);
    capabilityCompletionTimer.current = null;
    setApiCheckState((current) => transitionApiCheckUiState(current, { type: "start" }));
    setCapabilityReport(null);
    setRateLimitDetected(false);
    setRetryWaitSeconds(0);
    try {
      let result: CapabilityReport;
      if (localRateLimitDemoEnabled && !earnChecks) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        result = {
          generatedAt: new Date().toISOString(),
          dataChangesCommitted: false,
          cooldownRecorded: true,
          includesHoldingAmounts: false,
          checkedScopeCount: 64,
          checkedItemCount: 128,
          checks: [],
          requestSafety: { requestsStarted: 8, requestLimit: 40, concurrencyLimit: 3, stopReason: "rate_limited", retryAfterSeconds: 292 },
        };
      } else {
        const endpoint = "/private/api/diagnostics/platform-capabilities";
        const query = earnChecks ? "?scope=earn" + (earnCheckPlatform ? "&accountId=" + earnCheckPlatform.id : "") : "";
        const response = await fetch(endpoint + query, {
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
      if (result.requestSafety?.stopReason != null) {
        setApiCheckState((current) => transitionApiCheckUiState(current, { type: "partial_report" }));
        return;
      }
      const warning = apiCheckWarning(result);
      setApiCheckState((current) => transitionApiCheckUiState(current, { type: "report_generated", warning }));
      if (!warning) {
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
  const modalBusy = busy || walletBusy || probingCapabilities;
  const retryWaitLabel = formatRetryWait(retryWaitSeconds);
  const safety = capabilityReport?.requestSafety;
  const canDownload = capabilityReport && apiCheckState.downloadable && !rateLimitDetected && safety?.stopReason == null;
  const checkIssue = rateLimitDetected
    ? `${safety?.rateLimitedPlatform ?? "平台"}限制了请求，${retryWaitSeconds > 0 ? "请在倒计时结束后重试。" : "现在可以重新检测。"}`
    : safety?.stopReason === "request_limit"
      ? "已达到单次请求上限，检测已停止。"
      : apiCheckState.error ?? apiCheckState.warning;

  const removalDialog = pendingWalletRemoval ? (
    <ModalFrame key="remove-wallet" compact open={open && removalOpen} ariaLabel="移除钱包地址" title="移除钱包地址" onClose={cancelRemoval} onAfterClose={finishRemoval} busy={walletBusy}>
      <p className="text-secondary type-body">移除后，{pendingWalletRemoval.label} 的产品会从列表中移除，已同步的当前持仓会清除；产品资料与变更记录保留。重新添加钱包并成功同步后可恢复展示。</p>
      {removalError && <SettingsError className="mt-4">{removalError}</SettingsError>}
      <div className="modal-actions">
        <ActionButton variant="secondary" disabled={walletBusy} onClick={cancelRemoval}>取消</ActionButton>
        <ActionButton variant="danger" disabled={walletBusy} onClick={() => void changeWallet(pendingWalletRemoval, true)}>{walletBusy ? "正在移除…" : "确认移除钱包"}</ActionButton>
      </div>
    </ModalFrame>
  ) : pendingRemoval ? (
    <ModalFrame key="remove-api" compact open={open && removalOpen} ariaLabel={pendingRemoval.id === "coinbase" ? "移除本地 API 配置" : "移除 API 配置及产品"} title={pendingRemoval.id === "coinbase" ? "移除本地 API 配置" : "移除 API 配置及产品"} onClose={cancelRemoval} onAfterClose={finishRemoval} busy={busy}>
      <p className="text-secondary type-body">{pendingRemoval.id === "coinbase" ? `将从本机删除 ${pendingRemoval.label} 的检测密钥。交易所中的密钥仍然有效。` : "移除后，该账户关联的所有 API 产品都会从列表中移除。已保存的持仓、产品资料和变更记录会保留；同步缓存会清除，之后重新配置并成功同步即可恢复产品。"}</p>
      {removalError && <SettingsError className="mt-4">{removalError}</SettingsError>}
      <div className="modal-actions">
        <ActionButton variant="secondary" disabled={busy} onClick={cancelRemoval}>取消</ActionButton>
        <ActionButton variant="danger" disabled={busy} onClick={() => void remove(pendingRemoval.id, pendingRemoval.label)}>{busy ? "正在移除…" : pendingRemoval.id === "coinbase" ? "确认移除" : "移除配置及产品"}</ActionButton>
      </div>
    </ModalFrame>
  ) : null;

  return <>
    <ModalFrame ariaLabel="数据源设置" title="数据源设置" open={open} inactive={Boolean(pendingRemoval || pendingWalletRemoval)} onClose={onClose} onAfterClose={resetClosedSettings} busy={modalBusy} bodyClassName="api-settings-body space-y-8">
      <section>
        <SectionIntro title="配置 API" description={earnChecks ? "Kraken 使用本机的同步密钥，Coinbase 密钥用于只读检测。" : "Key 和 Secret 由服务器加密保存；完整密钥不会返回浏览器。"} />
        {statusError && <SettingsError className="mb-3">配置状态读取失败。{" "}<ActionButton variant="text-inline" disabled={modalBusy} onClick={() => void loadStatus()}>重试</ActionButton></SettingsError>}
        <div className="api-connection-list">
          {status?.sources.map((source) => {
            const coinbase = source.id === "coinbase";
            const account = accounts.find((item) => item.id === (coinbase ? "coinbase-lending-base" : source.id));
            const isSelected = selected?.id === source.id;
            const statusLabel = source.configured ? "已配置" : "未配置";
            const statusClass = source.configured ? "status-chip-highlight" : "status-chip-muted";
            const openEditor = () => {
              setSelectedId(source.id);
              clearForm();
              setMessage(null);
            };

            return (
              <SourceRow key={source.id} account={account ?? { name: source.label, logo: "" }} label={source.label} statusLabel={statusLabel} statusClass={statusClass} description={source.syncDescription} actions={<>
                {!source.configured && <ActionButton variant="secondary" disabled={modalBusy || isSelected} onClick={openEditor}>添加</ActionButton>}
                {source.configured && <SourceRowMenu label={source.label} updateLabel="更新 API 配置" removeLabel="移除 API 配置" disabled={modalBusy || isSelected} onUpdate={openEditor} onRemove={() => { setRemovalError(null); setMessage(null); setPendingRemoval(source); setRemovalOpen(true); }} />}
              </>}>
                <SourceEditor open={isSelected}>
                  <form className="api-credential-form mt-4 space-y-4" onSubmit={(event) => { event.preventDefault(); if (isSelected && !modalBusy) void save(); }} autoComplete="off">
                    <div>
                      <h4 className="type-body font-semibold">配置 {source.label}</h4>
                      <p className="text-muted type-caption mt-1">{coinbase ? "填写完整的 API Key Name 和 ECDSA 私钥，保留私钥的首尾标记。可将下载的 JSON 直接粘贴到第一栏。" : source.id === "kraken" ? "Kraken API 密钥只勾选 Query Funds。" : "只填写只读密钥；交易、转账、申购、赎回和提现权限必须关闭。"}</p>
                    </div>
                    <SettingsField label={coinbase ? "API Key Name" : "API Key"} type="password" value={isSelected ? apiKey : ""} onChange={setApiKey}
                      onPaste={coinbase ? (event) => {
                        const text = event.clipboardData.getData("text").trim();
                        if (!text.startsWith("{")) return;
                        event.preventDefault();
                        const key = parseCoinbaseKey(text);
                        if (!key) {
                          clearForm();
                          setMessage({ location: "form", error: true, text: "无法读取密钥文件，请分别粘贴 API Key Name 和 Private Key。" });
                          return;
                        }
                        setApiKey(key.name);
                        setApiSecret(key.privateKey);
                        setMessage(null);
                      } : undefined} disabled={modalBusy} />
                    <SettingsField label={earnChecks ? "Private Key" : "API Secret"} type="password" value={isSelected ? apiSecret : ""} onChange={setApiSecret} disabled={modalBusy} />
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
          }) ?? (statusError ? null : <SourceListSkeleton label="正在读取配置状态" rows={earnCheckPlatform ? 1 : earnChecks ? 2 : 6} />)}
          {(status?.manualSources ?? []).map((source) => {
            const account = accounts.find((item) => item.id === source.id);
            return <SourceRow key={source.id} account={account} label={source.label} statusLabel={source.statusLabel ?? "手动维护"} statusClass="status-chip-muted" description={source.syncDescription} />;
          })}
        </div>
        {message?.location === "list" && (message.error
          ? <SettingsError className="mt-3">{message.text}</SettingsError>
          : <FeedbackPanel className="mt-3">{message.text}</FeedbackPanel>)}
      </section>
      {!earnChecks && <section>
        <SectionIntro title="钱包地址" description="通过钱包地址同步链上理财持仓。" />
        <div className="api-connection-list">{walletSources.map((source) => {
          const address = walletAddresses[source.id];
          const editing = editingWallet?.id === source.id;
          if (walletLoadErrors.includes(source.id)) return <SettingsError key={source.id} className="py-4">
            {source.label} 钱包配置读取失败。{" "}<ActionButton variant="text-inline" disabled={modalBusy} onClick={() => void loadWallet(source)}>重试读取钱包</ActionButton>
          </SettingsError>;
          if (address === undefined) return <SourceListSkeleton key={source.id} label={source.id === "bitget-wallet-morph" ? "正在读取钱包配置" : "正在读取 Coinbase Lending 钱包配置"} rows={1} showAction />;
          const openEditor = () => {
            setWalletDraft(address ?? "");
            setEditingWallet(source);
            setWalletMessage(null);
          };
          return <SourceRow key={source.id} account={accounts.find((account) => account.id === source.id)} label={source.label}
            statusLabel={address ? "已配置" : "未配置"} statusClass={address ? "status-chip-highlight" : "status-chip-muted"}
            description={source.description} actions={address
              ? <SourceRowMenu label={source.label} updateLabel="修改钱包" removeLabel="移除钱包" disabled={modalBusy || Boolean(editingWallet)} onUpdate={openEditor} onRemove={() => { setRemovalError(null); setWalletMessage(null); setPendingWalletRemoval(source); setRemovalOpen(true); }} />
              : <ActionButton variant="secondary" disabled={modalBusy || Boolean(editingWallet)} onClick={openEditor}>添加</ActionButton>}>
            <SourceEditor open={editing}>
              <form className="api-credential-form mt-4 space-y-4" onSubmit={(event) => { event.preventDefault(); if (editing && !modalBusy) void changeWallet(source); }} autoComplete="off">
                <SettingsField label="钱包地址" value={editing ? walletDraft : ""} onChange={setWalletDraft} disabled={modalBusy} maxLength={42} placeholder="0x…" />
                {editing && walletDraft && !normalizeWalletAddress(walletDraft) && <p className="text-danger type-caption">请填写 0x 开头、40 位十六进制字符的钱包地址。</p>}
                {editing && walletMessage && walletMessageError && <SettingsError>{walletMessage}</SettingsError>}
                <div className="flex justify-end gap-2"><ActionButton type="button" variant="secondary" disabled={modalBusy} onClick={() => { setEditingWallet(null); setWalletDraft(""); setWalletMessage(null); }}>取消</ActionButton><ActionButton type="submit" disabled={modalBusy || !normalizeWalletAddress(walletDraft)}>{walletBusy ? "正在保存…" : "保存"}</ActionButton></div>
              </form>
            </SourceEditor>
          </SourceRow>;
        })}</div>
        {walletMessage && !editingWallet && (walletMessageError
          ? <SettingsError className="mt-3">{walletMessage}</SettingsError>
          : <FeedbackPanel className="mt-3">{walletMessage}</FeedbackPanel>)}
      </section>}
      <section>
        <div className="api-settings-split-row">
          <SectionIntro title="API 检测" description={earnChecks ? `仅检测已配置的 ${earnCheckPlatform?.label ?? "Kraken 和 Coinbase"}。不会写入产品或持仓，报告不含密钥和持仓金额。` : "检查交易所接口是否可用、能获取哪些数据，并生成检测报告。"} />
          <div className="api-check-actions">
            <ActionButton
              variant="secondary"
              className="api-check-button"
              aria-label={probingCapabilities ? "正在检测 API" : retryWaitSeconds > 0 ? `等待 ${retryWaitLabel} 后可检测` : apiCheckState.phase === "complete" ? "检测完成" : undefined}
              disabled={modalBusy || retryWaitSeconds > 0 || (earnChecks && (Boolean(selected) || !status?.sources.some((source) => source.configured)))}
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
          </div>
        </div>
        {(canDownload || checkIssue) && <FeedbackPanel className="mt-3" role={checkIssue && !canDownload && !rateLimitDetected ? "alert" : "status"}>
          <span className={checkIssue ? "text-danger font-semibold" : "text-muted"}>{checkIssue ?? "检测完成。"}</span>
          {canDownload && <>{" "}<ActionButton variant="text-inline" onClick={downloadCapabilityReport}>下载 JSON</ActionButton></>}
        </FeedbackPanel>}
      </section>
    </ModalFrame>
    {removalDialog}
  </>;
}

function parseCoinbaseKey(text: string) {
  try {
    const data: unknown = JSON.parse(text);
    if (isObject(data) && typeof data.name === "string" && typeof data.privateKey === "string") {
      return { name: data.name.trim(), privateKey: data.privateKey.trim() };
    }
  } catch {
    // Never include clipboard data or parsing exceptions in the error message.
  }
  return null;
}

type SourceSummaryProps = { account?: Pick<Account, "name" | "logo">; label: string; statusLabel: string; statusClass: string; description: string };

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

function SourceRowMenu({ label, updateLabel, removeLabel, disabled, onUpdate, onRemove }: { label: string; updateLabel: string; removeLabel: string; disabled: boolean; onUpdate: () => void; onRemove: () => void }) {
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
        <button type="button" disabled={disabled} onClick={() => select(onRemove)} className="menu-item menu-item-compact menu-item-danger">{removeLabel}</button>
      </div>
    </details>
  );
}

function SettingsError({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <p className={`type-caption text-danger font-semibold ${className}`} role="alert">{children}</p>;
}

function SettingsField({ label, value, onChange, type = "text", ...inputProps }: { label: string; value: string; onChange: (value: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "className">) {
  return <label className="block"><span className="text-secondary type-caption mb-2 block font-normal">{label}</span><input {...inputProps} type={type} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={type === "password" ? "new-password" : "off"} autoCapitalize="none" spellCheck={false} className="settings-input type-body" /></label>;
}
