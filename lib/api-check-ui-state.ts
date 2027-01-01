export const apiCheckSuccessFeedbackMs = 3000;

export type ApiCheckUiState = {
  phase: "idle" | "checking" | "complete" | "error";
  downloadable: boolean;
  error: string | null;
  warning?: string;
};

export type ApiCheckUiEvent =
  | { type: "start" }
  | { type: "report_generated"; warning?: string }
  | { type: "partial_report" }
  | { type: "feedback_elapsed" }
  | { type: "rate_limited" }
  | { type: "failed"; error: string };

export const initialApiCheckUiState: ApiCheckUiState = {
  phase: "idle",
  downloadable: false,
  error: null,
};

export function transitionApiCheckUiState(state: ApiCheckUiState, event: ApiCheckUiEvent): ApiCheckUiState {
  switch (event.type) {
    case "start":
      return { phase: "checking", downloadable: false, error: null };
    case "report_generated":
      if (state.phase !== "checking") return state;
      // An individual check can be incomplete even when the report is ready.
      return event.warning
        ? { phase: "idle", downloadable: true, error: null, warning: event.warning }
        : { phase: "complete", downloadable: true, error: null };
    case "partial_report":
      return { phase: "idle", downloadable: false, error: null };
    case "feedback_elapsed":
      return state.phase === "complete"
        ? { phase: "idle", downloadable: true, error: null }
        : state;
    case "rate_limited":
      return { phase: "idle", downloadable: false, error: null };
    case "failed":
      return { phase: "error", downloadable: false, error: event.error };
  }
}

export function apiCheckWarning({ checks, additionalChecks }: { checks: unknown[]; additionalChecks?: unknown }) {
  const entries: unknown[] = Array.isArray(additionalChecks) ? [...checks, ...additionalChecks] : checks;
  const issues = new Set<string>();
  for (const check of entries) {
    if (!check || typeof check !== "object" || !("result" in check)) continue;
    const { result } = check;
    if (!result || typeof result !== "object" || !("status" in result)) continue;
    if (result.status !== "partial" && result.status !== "error") continue;
    const platform = "platform" in check && typeof check.platform === "string" ? check.platform : "";
    const item = "item" in check ? check.item : "";
    const field = "productType" in check && check.productType === "cashplus" ? "现金宝"
      : item === "holding" ? "持仓" : item === "product_apr" ? "产品" : "";
    const subject = [platform, field].filter(Boolean).join(" ") || "部分接口";
    if (result.status === "error") issues.add(`${subject}请求失败。`);
    else if (item === "holding") issues.add(`${subject}数据未通过完整性校验。`);
    else issues.add(`${subject}数据不完整。`);
  }
  return issues.size > 1 ? "部分检测项异常，请查看报告。" : issues.values().next().value;
}

export function parseRetryAfterSeconds(value: string | null) {
  if (value === null) return 60;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : 60;
}

export function formatRetryWait(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}
