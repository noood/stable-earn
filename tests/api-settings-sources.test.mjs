import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

test("Bybit EU has public product APR and manual holdings, without a useless Earn key entry", () => {
  const load = moduleLoader({ "cloudflare:workers": { env: {} } });
  const { credentialAccounts, credentialAccount, manualDataAccounts } = load("@/lib/credentials");
  const { accounts } = load("@/lib/seed-data");
  assert.equal(credentialAccount("binance-global").label, "Binance Global");
  assert.equal(credentialAccount("bybit-global").label, "Bybit Global");
  assert.equal(accounts.find((account) => account.id === "binance-global").name, "Binance Global");
  assert.equal(accounts.find((account) => account.id === "bybit-global").name, "Bybit Global");
  assert.deepEqual(
    accounts.map(({ id, name }) => [id, name]),
    [
      ["binance-global", "Binance Global"],
      ["binance-bahrain", "Binance Bahrain"],
      ["bybit-global", "Bybit Global"],
      ["bybit-eu", "Bybit EU"],
      ["bitget-global", "Bitget"],
      ["bitget-wallet-morph", "Bitget Wallet"],
      ["kraken", "Kraken"],
      ["coinbase-lending-base", "Coinbase Lending"],
      ["okx-global", "OKX"],
      ["mexc-ph", "MEXC PH"],
      ["mexc-uk", "MEXC UK"],
    ],
  );
  assert.deepEqual(Array.from(manualDataAccounts, (source) => source.id), ["bybit-eu", "mexc-ph", "mexc-uk"]);
  const eu = manualDataAccounts.find((source) => source.id === "bybit-eu");
  assert.equal(credentialAccount("bybit-eu"), null);
  assert.equal(eu.statusLabel, "手动维护");
  assert.match(eu.syncDescription, /产品 APR 由公开 API 提供（活期包括 USDT、USDC 和 BTC；定期包括四种资产）/);
  assert.match(eu.syncDescription, /持仓需手动维护/);
  assert.match(credentialAccount("binance-global").syncDescription, /四种资产的活期、定期产品、APR 与持仓/);
  assert.match(credentialAccount("bitget-global").syncDescription, /四种资产的活期、定期产品、APR 与持仓/);
  assert.equal(credentialAccount("bybit-global").syncDescription, "自动同步持仓；产品 APR 由公开 API 提供（活期包括 USDT、USDC 和 BTC；定期包括四种资产）");
  assert.equal(credentialAccount("kraken").syncDescription, "自动同步活期、定期产品、APY 与持仓（活期包括 USDT、USDC 和 BTC；定期包括 USDT 和 USDC）");
  assert.match(credentialAccount("okx-global").syncDescription, /自动同步 USDT、USDC 和 BTC 的活期持仓/);
  assert.match(credentialAccount("okx-global").syncDescription, /产品类型、APR 与额度手动维护/);
  const sources = [...credentialAccounts, ...manualDataAccounts];
  assert.equal(new Set(sources.map((source) => source.id)).size, sources.length);
  assert.ok(sources.every((source) => accounts.some((account) => account.id === source.id)));
});

test("API check button state retains a generated download after the temporary success feedback", () => {
  const load = moduleLoader();
  const { apiCheckSuccessFeedbackMs, initialApiCheckUiState, transitionApiCheckUiState } = load("@/lib/api-check-ui-state");
  assert.equal(apiCheckSuccessFeedbackMs, 3000);
  const loading = transitionApiCheckUiState(initialApiCheckUiState, { type: "start" });
  assert.deepEqual(loading, { phase: "checking", downloadable: false, error: null });
  const completed = transitionApiCheckUiState(loading, { type: "report_generated" });
  assert.deepEqual(completed, { phase: "complete", downloadable: true, error: null });
  const afterFeedback = transitionApiCheckUiState(completed, { type: "feedback_elapsed" });
  assert.deepEqual(afterFeedback, { phase: "idle", downloadable: true, error: null });
  const restarted = transitionApiCheckUiState(afterFeedback, { type: "start" });
  assert.deepEqual(restarted, { phase: "checking", downloadable: false, error: null });
});

test("API check total failure does not expose a success state or a JSON download", () => {
  const load = moduleLoader();
  const { initialApiCheckUiState, transitionApiCheckUiState } = load("@/lib/api-check-ui-state");
  const loading = transitionApiCheckUiState(initialApiCheckUiState, { type: "start" });
  const failed = transitionApiCheckUiState(loading, { type: "failed", error: "报告生成失败" });
  assert.deepEqual(failed, { phase: "error", downloadable: false, error: "报告生成失败" });
});

test("a finished report with individual warnings remains downloadable without a success icon", () => {
  const { apiCheckWarning, initialApiCheckUiState, transitionApiCheckUiState } = moduleLoader()("@/lib/api-check-ui-state");
  const checks = ["not_configured", "not_checked", "unsupported", "not_applicable", "empty", "returned", "checked"]
    .map((status) => ({ result: { status } }));
  assert.equal(apiCheckWarning({ checks }), undefined);
  const partial = { platform: "Kraken", item: "holding", result: { status: "partial" } };
  const warning = apiCheckWarning({ checks: [...checks, partial, partial] });
  assert.equal(warning, "Kraken 持仓数据未通过完整性校验。");
  const loading = transitionApiCheckUiState(initialApiCheckUiState, { type: "start" });
  const finished = transitionApiCheckUiState(loading, { type: "report_generated", warning });
  assert.deepEqual(finished, { phase: "idle", downloadable: true, error: null, warning });
  assert.deepEqual(transitionApiCheckUiState(finished, { type: "start" }), loading);
  const additionalChecks = [{ platform: "Bitget", productType: "cashplus", result: { status: "partial" } }];
  assert.equal(apiCheckWarning({ checks, additionalChecks }), "Bitget 现金宝数据不完整。");
  assert.equal(apiCheckWarning({ checks: [partial], additionalChecks }), "部分检测项异常，请查看报告。");
  assert.equal(apiCheckWarning({ checks: [{ platform: "OKX", item: "holding", result: { status: "error" } }] }), "OKX 持仓请求失败。");
});

test("interrupted API reports do not present success or expose a JSON download", () => {
  const load = moduleLoader();
  const { initialApiCheckUiState, transitionApiCheckUiState } = load("@/lib/api-check-ui-state");
  const loading = transitionApiCheckUiState(initialApiCheckUiState, { type: "start" });
  const limited = transitionApiCheckUiState(loading, { type: "partial_report" });

  assert.deepEqual(limited, { phase: "idle", downloadable: false, error: null });
});

test("API retry-after accepts seconds and uses a safe fallback when absent or invalid", () => {
  const load = moduleLoader();
  const { parseRetryAfterSeconds } = load("@/lib/api-check-ui-state");
  assert.equal(parseRetryAfterSeconds("292"), 292);
  assert.equal(parseRetryAfterSeconds(null), 60);
  assert.equal(parseRetryAfterSeconds("not a retry date"), 60);
});
