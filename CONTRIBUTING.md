# 开发与贡献

安装和启动见 [README](README.md#本地运行)，生产部署和数据库迁移见[部署指南](docs/DEPLOYMENT.md)。

## 本地预览

默认预览使用虚构的产品、持仓和历史，不连接生产 D1。模拟入口仅在开发环境的 localhost 请求中启用；不要把 URL 参数当作生产预览开关。

`/` 是未登录时的公开演示；本地 `/private` 是包含更多产品和状态的私人页模拟体验，开发环境会提供模拟账号，无需真正登录。两者复用当前 Dashboard 组件，但样例范围不同：公开页以 USDT 样例为主，本地私人页还包含其他币种、钱包和异常状态。

| 场景 | 本地地址 |
| --- | --- |
| 公开演示页 | <http://localhost:3000> |
| 私人页模拟体验 | <http://localhost:3000/private> |
| 提示条文案和换行动效 | <http://localhost:3000/private?syncScenario=notice-motion> |
| USDT 手动刷新动效，点击「模拟刷新」查看指标滚动和未读红点所在行的高亮 | <http://localhost:3000/private?syncScenario=value-refresh> |
| 首屏指标滚动，点击「重播」再次查看 | <http://localhost:3000/private?syncScenario=metric-roll> |
| 页面内数字动效模拟器，可调整效果、时长、缓动、换字频率与金额 | <http://localhost:3000/?motionLab=1> |
| USDC 持仓（含 Bitget Wallet、Coinbase Core 与 High Yield、Kraken 定期） | <http://localhost:3000/private?asset=USDC> |
| 持仓表空态与试算无额度插图 | <http://localhost:3000/private?syncScenario=empty> |
| 整次更新失败且没有产品行 | <http://localhost:3000/private?syncScenario=initial-error> |
| 页面模块加载失败 | <http://localhost:3000/private?moduleScenario=error> |
| 产品与持仓读取失败 | <http://localhost:3000/private?syncScenario=both-read-error> |

普通 USDC 预览包含 Bitget Wallet、两个 Coinbase 金库及 Kraken 定期。USDT 预览可查看 Kraken 活期、Bybit 定期和 Bitget Savings 的模拟 APY 折算气泡。样例使用合成持仓，可直接测试。默认私人页里的“API 暂不可用”、缓存、资料缺失和部分历史读取失败也是演示用的模拟状态，不能据此判断真实交易所发生故障。

数字动效模拟器也可在本地私人页使用 `motionLab=1` 打开。参数只用于当前页面，点击「播放」作用于顶部指标；「还原页面」恢复实际展示值，切换币种或实际数据更新也会退出模拟金额。模拟器不发起同步、不保存持仓，生产环境不显示。数字滚轮默认 400 ms、`cubic-bezier(.1,.6,.4,1)`；连续计数默认 480 ms、约 30 次／秒、起步略缓。

### 模拟保存的范围

公开页编辑只影响当前页面。本地私人页的持仓、新增产品和移除记录在刷新后恢复为样例。APR、额度、类型、期限和买入日等设置保存在当前浏览器，刷新后可能继续沿用。

数据源设置通过开发环境的 D1 绑定保存钱包地址和交易所凭证。保存凭证需要配置加密密钥，体验预览可跳过这一步。点击「检测」会请求 Bybit 公开产品接口，如已配置凭证，还会检查相应的账户接口。专项探针的使用范围见[诊断说明](docs/DIAGNOSTICS.md)。

### 常见启动问题

| 看到的情况 | 如何处理 |
| --- | --- |
| 找不到 `node` 或 `npm` 命令，或提示 Node 版本不满足要求 | 安装 README 所列版本的 Node.js，重新打开终端后重试。Node.js 安装包包含 npm。 |
| 安装依赖失败 | 确认在包含 `package-lock.json` 的项目目录，且能连接 npm 软件源；按具体网络或权限错误处理，不用升级依赖或修改锁文件来绕过。 |
| `Missing required secrets: CREDENTIAL_ENCRYPTION_KEY` | 默认模拟预览不需要此密钥；如果随后已显示 `Local:` 且页面可用，可以继续体验。真实凭证的加密配置属于自托管流程，见部署指南。 |
| 3000 端口已占用 | 若是自己之前启动的服务，直接使用它或在原终端按 Ctrl+C 停止。若被其他程序占用，可运行 `npm run dev -- --port 3005`，使用终端显示的新地址；不要关闭不明进程。 |
| 关闭终端后网页无法打开 | 在项目文件夹重新运行 `npm run dev`，并保持终端运行。只关闭浏览器页面不会停止服务。 |

## 测试与检查

日常先跑与改动直接相关的快速检查；UI 或用户行为改动还要运行对应的本地 Playwright E2E：

```bash
npm run test:file -- tests/data-states.test.mjs
npx eslint lib/product-status.ts app/components/dashboard/product-row.tsx

# 首次运行浏览器测试前安装 Chromium 和 WebKit
npx playwright install chromium webkit
npm run test:e2e -- e2e/mobile-webkit.spec.mjs
npm run test:e2e -- --grep "known quota|known first tier"
```

- `npm test` 执行全部离线测试，覆盖同步状态、身份映射、历史分页及数据边界。
- Playwright 默认复用 localhost:3000；服务未运行时自行启动。测试使用单 worker，不同时启动多套测试访问这个共享服务。
- 浏览器测试覆盖加载、币种切换、编辑及键盘操作、历史、保存/移除和窄屏；账户写入由合成响应拦截，不连接生产账号或 D1。
- 生产部署前，在最终候选代码上完整运行一次 `npm run test:e2e`，并按[发布清单](docs/RELEASE-CHECKLIST.md)审阅结果。

PR 的 GitHub Actions 统一运行 `npm run check` 和安全审计，不运行 E2E。正常开发不必在本地重复整套 CI；修改 CI/测试基础设施、CI 不可用或需要完整本地复核时运行：

```bash
npm run check
npm run audit:security
```

`check` 包含 lint、类型检查、离线测试及生产构建。审计中，生产依赖失败会阻止该检查通过；开发工具告警会展示。只有将相应检查配置为 `main` 的必需状态，才会阻止不合格的 PR 合并。

移动端 WebKit 用例模拟 iPhone，覆盖触屏点按、导航横滑、变更记录、下拉菜单、日历和数据源设置。系统级点按高亮的实际观感仍需在 iPhone Safari 上确认。

以下命令验证生产构建的历史摘要、按需加载、数字滚轮、预览隔离、声明文件及移动端 WebKit 计算器交互。

```bash
npm run build
npx playwright test --config=playwright.production.config.mjs
```

它在 127.0.0.1:3001 临时启动生产构建，账户接口使用合成响应，不使用凭证或生产 D1；运行前确保端口空闲。常规开发预览的 E2E 仍使用 `npm run test:e2e`。

### 工具链兼容

当前使用 ESLint 9 和 TypeScript 5，准确版本见 [package.json](package.json)。ESLint 9 已停止维护，升级前需确认 Next 配套的 import、jsx-a11y、React 插件支持 ESLint 10。升级 TypeScript 前先核对 `typescript-eslint` 的支持范围。升级时用干净安装验证依赖树和检查命令。

Cloudflare Vite 插件和 Miniflare 在本地开发时都使用 `ws`。项目将这两条依赖统一到已修复的 `8.23.1`。升级工具链时，若两条路径都已采用修复版本，可移除覆盖并重新运行依赖审计和本地浏览器测试。相关告警见 [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)。

### 截图基线

仓库目前只维护 macOS（`darwin`）基线，覆盖桌面和 375px 窄屏。其他系统需先生成并人工审阅对应平台的基线，不跨系统比较；只有确认视觉变化符合预期后才更新。

本地预览可使用 `previewAt=2026-10-06T10:00:00.000Z` 固定模拟数据时间，浏览器测试另固定页面时钟。此参数在生产环境不启用。

## 代码组织

- `app/page.tsx` 与 `app/private/private-dashboard-client.tsx` 负责页面入口；共用 `app/components/dashboard/dashboard.tsx`。私人页面保留静态外壳及客户端延迟加载，不从公共页面入口反向导入。
- `scripts/startup-assets.mjs` 根据客户端模块图生成启动资源映射；私人页预加载、资源诊断和生产浏览器测试共用。产物位于 `dist/`，不提交到 Git；服务端嵌入的是本次构建数据，不在请求时读取本地文件。
- `app/components/dashboard/` 内的产品行、输入和日期控件负责展示及交互；Dashboard 统一协调加载、刷新、草稿和保存。子控件通过回调交接修改，不自行保存数据。
- `lib/private-sync/types.ts` 与 `status.ts` 维护同步内部类型、状态及文案；`snapshots.ts` 聚合平台读取，`payload.ts` 合并缓存与目录并准备保存方案，`service.ts` 统一执行刷新及提交。
- 产品 HTTP 接口保留鉴权、同源校验、请求参数、刷新门控和响应；`lib/scheduled-sync.ts` 负责队列调度，直接调用同步服务。读取和候选合并层不提交数据，保存顺序与运行锁由服务协调。

数据行为以 [数据规则](docs/DATA-STATES.md)为准，字段解析见 [APR 与额度规则](docs/API-APR-CAPACITY-RULES.md)，已核验接口见 [平台能力矩阵](docs/PLATFORM-CAPABILITIES.md)。模块整理不另定义业务规则。

链上持仓入口为[公开 RPC 适配器](lib/integrations/bitget-wallet.ts)、[钱包配置](lib/wallet-config.ts)和[产品声明](lib/bitget-wallet-product.ts)。对应的[浏览器测试](e2e/bitget-wallet.spec.mjs)、[适配器测试](tests/bitget-wallet.test.mjs)和[同步测试](tests/bitget-wallet-sync.test.mjs)分别覆盖交互、区块读取及失败回退。
