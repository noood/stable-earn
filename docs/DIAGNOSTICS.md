# 诊断入口与一次性探针

本文是项目诊断能力的单一索引。它区分页面启动诊断、平台能力检查器和专项只读探针，避免把它们误认为同一种工具或稳定的公开 API。

## 使用边界

- `/private` 页面返回静态页面外壳，不在页面路由本身验证应用登录；用户数据 API 会验证应用身份。部署环境可再用 Cloudflare Access 保护页面和 API，配置要求见[部署说明](DEPLOYMENT.md)。
- 下表的专项探针会使用当前用户已保存的交易所只读凭证调用交易所接口。不要为了探针创建带交易/提现权限的密钥。
- API 检测和专项探针都不写入产品、持仓、缓存或历史数据。能力检查器只在检测到平台限流时记录用户冷却时间。
- 探针是维护/排查入口，不承诺为长期稳定 API；路径会随对应代码版本部署而存在。不要向用户文档或外部服务宣传这些路由。
- 手动探针可能触发交易所限流。每次排查只运行所需的最窄范围，不要为了单个币种运行全平台检查。

## 入口总览

| 类型 | 入口 | 作用与范围 | 调用和副作用 |
| --- | --- | --- | --- |
| 页面启动诊断 | 私有页面 URL 加 `?diagnostics=1`；已有查询参数时用 `&diagnostics=1` | 测量页面启动、账户读取与每日刷新，展示浏览器及服务端计时、资源和可用 D1 指标；含义与限制见[页面启动指标](#页面启动指标与限制)。不提供上游响应正文或交易所子请求明细 | 仅诊断模式返回状态与计时；浏览器内临时显示，不保存或上报面板内容，不改变刷新和页面状态 |
| 平台能力检查器 | “数据源设置 → API 检测”；`POST /private/api/diagnostics/platform-capabilities` | 检查已知接口的产品、APR 和持仓读取能力 | Bybit 公开产品接口无需凭证，账户接口只使用已配置的凭证。限流时保存用户的冷却时间。报告不写入产品或持仓 |
| 本地 Kraken 和 Coinbase 检测 | [限定检测范围](#本地-kraken-和-coinbase-检测)，沿用平台能力检查器 | 仅限本地开发环境，复查 Kraken 字段与 Coinbase 账户接口 |
| Bitget 单产品诊断 | `GET` 或 `POST /private/api/diagnostics/bitget-products`，必填币种和产品 ID | 核对[产品筛选、利率档位和申购额度](#bitget-单产品诊断) | 不读持仓。每次最多两次只读请求，当前 Worker 实例内每用户冷却 30 秒 |
| Binance 定期产品专项探针 | `GET` 或 `POST /private/api/diagnostics/binance-locked-products` | 检查已配置 Binance Global/Bahrain 账号的定期产品 APR、额度和申购状态；不会请求持仓 | 每个已配置账号最多一次产品列表请求；当前 Worker 实例内每用户 30 秒冷却，不保证跨实例或实例重启后仍生效 |
| Binance 活期档位专项探针 | `GET` 或 `POST /private/api/diagnostics/binance-usdc-tiers?asset=USDC` | 检查指定币种的活期 APR 档位。支持 USDC、USDT、BTC，默认 USDC | 每个已配置 Binance 账号最多一次公开产品列表请求，不读持仓或写业务数据。当前 Worker 实例内，同一用户正在检查其他币种时返回 429，开始检查后的 30 秒内也限制再次发起。跨实例和重启后无法保证此限制 |

所有专项探针都要求应用登录。表中三个支持 GET 的入口还要确认请求来自当前应用，避免其他页面借用登录状态消耗交易所请求额度。请在已登录的同源页面发起请求。GET 需要与目标地址同源的 `Origin`，或在没有该头时提供 `Sec-Fetch-Site: same-origin`。如果带有 `Sec-Fetch-Site`，其值必须为 `same-origin`。地址栏直接打开、同站其他子域名发起、来源缺失或互相矛盾的请求都会被拒绝。POST 始终需要匹配的 `Origin`。

## API 检测遇到错误时

1. 先在服务端读取并校验已保存的凭证。检查范围内已配置账户的凭证无法读取或缺少必填项时，返回 409 并列出相关平台。此时不会向交易所发送请求，包括公开产品请求。
2. 凭证可读后，最多同时发送 3 个只读请求，单次最多 40 个。确认网络请求失败、平台拒绝访问或响应无法解析时，停止发出后续请求，已发出的请求可能仍会完成。页面显示平台、可确认的原因和处理建议，不返回原始错误或凭证。触发平台限流时保留冷却倒计时。
3. 未配置、不支持、没有产品或没有持仓均不触发停止。检测完成后可以下载 JSON。正常时按钮显示对勾 3 秒，再恢复「检测」。报告中有部分返回或请求错误时，按钮直接恢复「检测」，下载入口旁用红字说明异常。检查时间和请求统计保留在 JSON 中。
4. 检测中止后不提供报告下载，重试会重新检查全部适用接口。

以上规则适用于全量和指定范围的 API 检测。现金宝的账户模式限制见下文。日常同步和单产品诊断按各自的规则处理。

## 如何选择

1. 页面打不开、启动卡住或 UI 显示初始化错误：先用页面启动诊断；它只能说明浏览器到应用接口的状态，不能证明上游交易所实际返回了什么。
2. 要确认项目内已知 API 能力或多平台同步状态：从设置页运行平台能力检查器。它范围较广，只有确实需要跨平台盘点时才运行。
3. 排查单个平台或币种时，优先缩小通用检测范围。只有需要核对具体产品的筛选过程或额外查询申购详情时，才使用 Bitget 单产品诊断。
4. 要判断线上上游响应内容：以应用明确记录且脱敏的诊断字段为证据；Worker 请求日志中的 URL、HTTP 状态或 `outcome=ok` 本身不能说明产品数据字段是否正确。

## Kraken 日常同步排查

按提示条时间在 Cloudflare Workers Logs 中定位同一轮 `sync_platforms` 应用事件，并用 `runId` 关联 `platform: kraken` 的 `exchange_http`。请求路径区分 `GetApiKeyInfo`（API 访问校验）、`Earn/Strategies`（产品信息）和 `Earn/Allocations`（持仓）。`exchange_http` 可用于核对传输失败、超时或 HTTP 状态。`outcome: subrequest_limit_exceeded` 表示 Worker 本次调用的子请求预算已经用尽。

应用事件 `kraken_earn_read_incomplete` 记录失败阶段的请求路径、状态、可用的 HTTP 状态及预定义的校验原因。持仓匹配或金额校验的分类来自 `issues`。事件不包含凭证、响应原文、持仓 ID 或金额。旧版本的 `sync_platforms` 只记录 Kraken 整体状态，`exchange_http` 的 Kraken 路径也可能只显示为 `other_endpoint`。这些记录无法还原上游业务错误或记录校验失败原因。

## 钱包持仓同步排查

在 Workers Logs 中按同一轮的 `runId` 查找 `wallet_rpc_error`。该事件覆盖 Bitget Wallet 和 Coinbase Lending，记录链 ID、RPC 主机名、可识别的金库名称、操作、错误类型和可用的 HTTP 状态。用 `outcome` 区分 Worker 子请求限额、超时、HTTP 错误及无效 RPC 响应。地址、调用参数、响应原文和持仓金额不写入日志。备用节点即使随后读取成功，仍可看到主节点的失败事件，以整轮同步结果判断持仓是否已更新。

## 本地 Kraken 和 Coinbase 检测

1. 启动本地开发服务，确认已单独配置本机的 `CREDENTIAL_ENCRYPTION_KEY`。打开 `/private?settings=api&earnChecks=1`，弹窗只显示 Kraken 和 Coinbase。不要在公开预览或他人部署的服务填写密钥。
2. Kraken 只勾选 **Query Funds**。Coinbase 只勾选 **View**，签名算法选 **ECDSA**，填写完整的 API Key Name 和 Private Key。也可以把 Coinbase 下载的密钥 JSON 粘贴到第一栏。凭证加密保存到本地 D1，移除配置不会撤销交易所密钥。
3. 点击「检测」，调用 `POST /private/api/diagnostics/platform-capabilities?scope=earn`。只查已配置的平台，按 Kraken、Coinbase 的顺序执行。需要单独复测时，把页面参数改为 `earnChecks=kraken` 或 `earnChecks=coinbase`。请求会附上对应的 `accountId`，只读取该平台的凭证。凭证或请求失败时停止，限流沿用现有冷却时间。完成后可以下载 `platform-api-check-*.json`，不要分享创建密钥时下载的文件。

| 平台 | 只读查询 | 报告能确认的范围 |
| --- | --- | --- |
| Kraken | [GetApiKeyInfo](https://docs.kraken.com/api-reference/account-data/get-api-key-info)、[Strategies](https://docs.kraken.com/api-reference/earn/list-earn-strategies)、[Allocations](https://docs.kraken.com/api-reference/earn/list-earn-allocations) | 仅允许 `query-funds`。产品保留估算利率区间。持仓校验区分分页未完成、产品策略未匹配、币种不一致和金额字段无效，单独标记未匹配的零余额历史记录。期限和锁定利率候选只记录预先限定的字段名和数据类型。 |
| Coinbase | [Key Permissions](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/data-api/get-api-key-permissions)、[Accounts](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/accounts/list-accounts)、[Portfolios 和 Breakdown](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/portfolios/get-portfolio-breakdown) | 检查 View 已开启且 Trade、Transfer 已关闭，只查密钥对应的投资组合。记录 USDC 奖励资格、利率或借贷分类字段能否识别。普通余额不能证明计息金额。 |

此范围单独生成 `checks`。默认交易所检测包含 Kraken 的 16 项，共 128 项。单查 Kraken 日常同步范围可调用 `POST /private/api/diagnostics/platform-capabilities?accountId=kraken`。接口调用成功不代表账户有持仓，没看到某个字段也不能断定平台不支持。报告不含密钥、账户标识、持仓 ID、持仓数量或金额。检测只读。Kraken 的密钥与本机日常同步共用，修改或移除沿用普通交易所配置规则。

Kraken 的 Strategies 文档列出 `timed`，未定义该类型响应中的期限字段。付款周期和赎回等待期不用于推断产品期限。Allocations 默认包含已清零的历史记录；实测发现这些记录可能无法关联当前的产品策略。检测使用官方的 `hide_zero_allocations: true` 查询当前持仓，仍会报告接口返回的未匹配记录。

Kraken 报告的 `userCapStatus` 区分字段缺省、明确空值、无法解析、零和正值。定期持仓检测注明本次是否观察到可匹配的实仓样本，以便判断是否能验证持仓期限和锁定利率。

2027-01-01 实测中，USDT 和 USDC 各六条定期策略返回了 `lock_type.duration_months`，为 3、6、12、18、24、36 个月，与 Kraken 页面报价逐档相符。12 条策略均省略 `user_cap`，最低金额均为 0.01 美元等值。按 Kraken 文档，字段缺省表示接口未设用户申购上限。本次未观察到可匹配的定期实仓，实际锁定利率与到期时间仍待核对。

Coinbase 的 [Advanced Trade API 规范](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/advanced-trade-spec.yaml)列出 DeFi 账户分类，但未提供专用的 USDC Rewards 或零售借贷详情接口。[Coinbase App 的交易历史](https://docs.cdp.coinbase.com/coinbase-app/track-apis/transactions#list-transactions)支持 View 权限，`earn_payout` 只提供历史入账线索，无法确认当前利率、计息本金或独立借贷持仓。[CDP 的 Morpho 示例](https://docs.cdp.coinbase.com/get-started/demo-apps/app-examples/morpho-integration)查询链上钱包的金库份额。当前 Coinbase 检测仍使用 Advanced Trade 的账户和投资组合接口。

2027-01-01 另用同一个只读凭证复查 [Coinbase App 账户列表](https://docs.cdp.coinbase.com/coinbase-app/track-apis/accounts#list-accounts)（`fetch_all=true`）。完整读完当前凭证可见的列表，未观察到 USDC 自托管钱包分类或可验证的 Base 借贷钱包地址。该试查不保留在日常检测中。

同日依据 [Steakhouse 合作金库清单](https://www.steakhouse.financial/docs/products/vault-products/partnership-vaults/) 核对 Coinbase 的两款 Base 借贷金库。Core 是 Steakhouse USDC（Morpho v1，`0xbeeF010f9cb27031ad51e3333f9aF9C6B1228183`），High Yield 是 Steakhouse High Yield USDC Edition（Morpho v2，`0xbeeff2490FEffa212faC2f6553682C219E6a8845`）。在 Base 区块 77999331 实测，两款均以 Base 原生 USDC 为底层资产，同一个公开链上地址在两个金库均读到正份额并成功换算为 USDC。该公开样本不用于判断用户自己的钱包配置或持仓。

## Bitget 通用检测

页面只保留「数据源设置 → API 检测 → 检测」。内部排查时，在同一个 `POST /private/api/diagnostics/platform-capabilities` 地址后加查询参数。以下示例都要求登录和同源请求。

| 要查什么 | 查询参数 | Bitget 请求范围 |
| --- | --- | --- |
| 所有平台 | 不加参数 | 四种币的 Savings 产品、活期与定期持仓、现金宝 |
| 只查 Bitget | `?accountId=bitget-global` | 同上，只读取 Bitget 的凭证 |
| 只查 USDGO | `?accountId=bitget-global&asset=USDGO` | 一次该币产品列表，活期和定期持仓各一组分页，不查现金宝 |
| 只查现金宝 | `?accountId=bitget-global&productType=cashplus` | 一次申购信息，不查 Savings 或持仓 |

币种支持 USDT、USDC、USDGO、BTC。每个币种只查一次 Savings 产品列表，按返回的期限区分活期和定期。持仓接口按期限返回整个账户的分页，各币种共用同一次读取。报告中的持仓项仅给出接口状态，不展示是否有持仓、持仓数量、持仓产品 ID 或金额。无效参数返回 400，不会扩大查询范围。同一用户在当前实例中同时请求相同范围时共用一次检查，范围不同时返回 409。

### 如何读报告

- `checks` 记录普通活期和定期，默认全量 128 项，单查 Bitget 或 Kraken 16 项，单查一种币 4 项。产品的 `empty` 表示这次没返回该币该期限的产品。持仓的 `checked` 只说明接口调用成功。
- 产品行的 `aprStatus`、`capacityStatus` 和 `tierStructureStatus` 分别表示利率、额度和档位结构是否可用。若某档利率缺失，保留可读的区间和其他档位，缺失档不填 `apy`。明确返回的 0% 保留为 `0`。
- `additionalChecks` 单列现金宝（`productType: "cashplus"`），不计入上述项数。只查现金宝时 `checks` 为空。现金宝仅探测，不加入日常同步或收益计算。
- 现金宝使用 [Bitget UTA 申购信息](https://www.bitget.com/docs/catalog/earn/cashplus#get-cash-subscribe-info) 的 `GET /api/v3/earn/cashplus/subscribe-info`，需要统一账户管理读取权限。`result.aprPercent` 以百分数表示，`4.5` 表示 4.5%。`result.coins` 只列申购币种，不把收益来源币种加入列表。申购列表为空记为 `empty`，列表缺失、币种无效或有币种却缺少可读 APR 时记为 `partial`。
- 现金宝在其他检查完成后执行，共用 40 次请求上限。仅该接口返回 Bitget `40084`（HTTP 400 或 200）时，记录 `not_applicable`（当前账户模式不适用），保留错误码并允许下载。凭证、权限、网络错误和平台限流仍按通用规则处理。未配置时不请求，记录 `not_configured`。

## Bitget 单产品诊断

仅供内部排查。用 `GET` 或 `POST /private/api/diagnostics/bitget-products?asset=USDC&productId=123`，把示例参数换成目标币种和 Bitget 原始数字 ID（1–24 位）。若定期产品的报告 ID 为 `123@7d`，传 `123`。四种币与通用检测相同。

1. 通过 `GET /api/v2/earn/savings/product` 读取该币种的 `available_and_held` 列表。`product_not_in_response` 只说明本次列表没有这个 ID，无法据此断定产品下架。`product_in_response` 时检查匹配币种、期限、VIP、下线状态及利率档位。
2. `selection` 和 `selectedWithoutHoldings` 说明不考虑持仓时适配器如何筛选。下线或 VIP 专属产品可能被排除。实际页面还受持仓、缓存和[目录门槛](DATA-STATES.md#目录与身份)影响。诊断不读取这些账户数据。
3. 需要核对申购额度时在同一次请求加 `&capacity=1`。只有目标币种和产品 ID 唯一匹配、期限身份有效时，才按实际活期或定期追加一次 `GET /api/v2/earn/savings/subscribe-info`。同一 ID 对应多条时返回 `ambiguous_product`，不猜测期限。申购详情失败时保留列表检查结果，单独看 `capacity.status`。不自动抽样。
4. `singleMinAmount` 和 `singleMaxAmount` 是单笔申购限制。`remainingAmount` 的适用范围未确认，不当作高息额度或持仓，详见[额度规则](API-APR-CAPACITY-RULES.md)。

## 私人页服务端读取日志

私人产品缓存 GET 和持仓 GET 执行达到 5 秒时，分别尽力写入 `product_cache_read_slow` 或 `holdings_read_slow`。日志包含仍在执行的阶段、已完成阶段的结果与耗时，以及已取得的允许记录的数据库指标。后续阶段与指标用同一 `requestId` 写入对应的 `_phase` 和 `_metric` 事件，返回响应或抛错时写入 `_finished`。5 秒是记录时点，请求继续运行。普通快速成功的读取不写入这些应用日志。

### 排查数据库初始化

1. 在 Cloudflare Workers Observability 的 Workers 日志数据集中，按异常时间筛选 `event = "product_cache_read_slow"`、`event = "holdings_read_slow"` 或 `event = "database_init_failed"`。按应用日志里的 `requestId` 查看同一次读取的后续记录。产品和持仓是两个请求，各有自己的 ID。
2. 在 `active` 列表中，`database_init_marker` 表示仍在读取和检查版本标记，`database_init_schema` 表示仍在运行初始化或检查批量结果。`database_init_wait` 是包住这两步的总阶段。如果等待的是 `snapshot_query` 或 `holdings_snapshot`，关注业务快照读取。
3. 版本检查或结构初始化抛错时，即使不到 5 秒也会记录 `database_init_failed`。`unsupported_schema_version` 表示版本标记不受支持，`schema_initialization_incomplete` 表示初始化批量结果未通过校验。`type_error`、`other` 等分类只能提供排查线索。首次建库时缺少版本表会进入结构初始化。

日志只包含固定阶段、耗时、状态、允许记录的数据库指标和随机关联 ID。异常原文和账号、钱包、凭证、持仓、请求参数、响应正文均不写入这些应用日志。Cloudflare 自动生成的请求事件仍可能包含请求元数据。

### 快照指标与日志限制

缓存快照使用同一条查询返回结果及 D1 可提供的元信息，不增加一次查询。仅在 D1 实际返回时记录 `snapshot_sql`（末次尝试的 SQL 执行耗时）、`snapshot_d1`（D1 duration）及 `snapshot_attempts`（总尝试数）；历史摘要对应 `history_summary_sql`、`history_summary_d1`、`history_summary_attempts`。缺失的数值保持缺失，不假定为零或一次。数据库调用总体耗时是 `snapshot_query` / `history_summary`，包含等待和结果接收，不等于 SQL 执行耗时。自动重试时 SQL 耗时只对应最后一次，不能用相减的差值断言为网络耗时；请求一直未返回时拿不到它的最终 D1 指标。慢日志不会输出记录条数或查询数据。

阶段 `ok` 表示操作未抛错，`response` 表示处理函数生成了响应。判断业务结果和浏览器接收情况仍需各自的证据。只有慢记录时，可以定位到当时仍在等待的阶段。确认数据库内部或连接故障需要进一步证据。运行时调度、采样、缓冲和请求取消都可能造成缺失日志。请求未到达 Worker 时也不会留下这些记录。

## 刷新请求日志

私人产品路由的每日/手动刷新会记录脱敏的 `refresh_requested`、`refresh_skipped`、`refresh_dispatched` 事件，并与 `sync_started` / `sync_finished` 使用同一 `runId`；每日刷新另外记录 `daily_refresh_committed`。诊断面板中的“每日刷新请求”来自本次接口返回的处理状态，不再把普通缓存轮询称为每日刷新。当天已有最终结果时，接口只返回“今日刷新尝试已处理，本次只读取缓存”；这不能证明本次请求重新同步了数据。跳过事件说明是运行锁、后台计划重试窗口、或当天已提交；完成事件只记录上海日期和成功、部分成功或已保存失败，不记录持仓金额、产品行、凭证或 API 响应。若看到请求/派发记录但没有完成记录，只能说明这次流程没有留下最终提交证据；日志本身不能确定 Worker 被取消的具体原因。

按 `runId` 查看 `sync_group_saved`。首次打开和手动刷新各有 `http` 与 `background` 两组，使用两次 HTTP 请求。计划刷新使用 `binance`、`exchanges` 与 `wallets` 三个队列组。`transport` 区分 HTTP 和队列，`durationMs` 记录读取到暂存完成的时间，队列组另有入队到消费开始的 `queueWaitMs`。重新投递的等待时间包含此前的执行和退避。以最早的 `refresh_requested` 和最终的 `sync_finished` 的时间差衡量页面触发刷新的后台总耗时，页面取得结果的时间另计。按 `runId` 查找 `exchange_http` 事件，可核对可见的上游访问次数和重试，日志采样、重定向和其他子请求会影响与 Worker 总额度的对照。

## 页面启动指标与限制

线上页面异常时，登录后可在私有页面 URL 后添加 `?diagnostics=1`（已有查询参数时改用 `&diagnostics=1`）。启动诊断分别记录 HTML 请求/首字节/下载结束、客户端模块执行与挂载、仪表盘模块实际加载起止、首次渲染与 DOM 提交、初始化任务和下一帧的时点，并记录导航类型及启动期间是否进入后台；有后台标记的样本不能直接代表正常前台加载速度。

“骨架屏移除（DOM提交）”记录指标和表格退出骨架的首次提交，并说明当时展示保存数据、无成功数据终态还是读取失败界面；它不是浏览器精确像素绘制事件。“顶部更新提示结束（DOM提交）”单独记录更新提示退出的时点。“首次打开流程结束”记录个人数据、缓存及每日刷新请求这段流程全部结束，不能用它代替缓存首次显示或骨架移除的时间。有可用历史数据时，骨架可以先结束，顶部仍连续显示更新中。

每日刷新请求会显示已执行并保存完整/部分结果、失败、中断、等待已有刷新/计划窗口，或今天已有刷新尝试因而本次只读缓存；首次缓存已确认完成时显示“无需请求：服务端确认今日尝试已完成”，不伪造 HTTP 状态或请求耗时。普通缓存轮询单独标为“产品缓存轮询”。HTTP 200 不代表同步执行或数据变化。持仓和产品接口显示浏览器总耗时、从导航开始的请求起止时点及服务端总耗时；两者差值包含网络传输、浏览器调度和响应解析，不能单独当作网络时间。持仓 GET 将批量读取及其结果转换标为“批量读取个人数据快照”；缓存 GET 将合并查询标为“读取缓存、设置与刷新状态”，与到期检查的计时可以重叠；每日入口继续细分登录校验、数据库准备、刷新设置、运行锁、缓存读取、当日记录检查、手动产品到期检查和变更记录读取。实际执行同步时只记录整段同步耗时，不细分交易所请求。分段起止从该接口开始计，不能直接把重叠分段相加；“其余处理”是总时间扣除已计时区间并集的剩余时间。

页面启动诊断仅输出固定步骤名、数值和处理状态，不显示响应正文、账户数据或密钥，不改变同步判定与页面状态。不带参数时面板隐藏，接口不返回诊断结果或计时头。面板不保存或上报诊断内容，检查后移除参数即可。服务端读取日志独立记录，无需打开面板。

历史诊断在同一次产品响应内记录“历史摘要调用总耗时”；旧客户端记录“读取旧版历史缓存”及是否命中，未命中时另记“重建旧版历史缓存”“历史合并去重排序”。批量重建不伪造最近历史与未读提醒各自独立的调用往返时间。调用总耗时包含 D1 调用等待、往返及结果接收，不等于 SQL 执行耗时；D1 提供时另列实际结果中的 `timings.sql_duration_ms`、`duration`、返回条数、扫描行数及 `total_attempts`。摘要返回条数是产品数，不是事件总数。D1 的独立 SQL 耗时只反映末次执行尝试；存在自动重试时，不能用调用总耗时减去末次 SQL 耗时直接推断网络耗时。未提供的 SQL 耗时和尝试次数明确显示缺失，不填 0ms 或默认一次；`duration` 单独标为 D1 duration，不冒充缺失的独立 SQL 指标。

登录诊断保留原有 JWT 签名、签发方、受众和有效期验证及公钥缓存规则，仅观察解析签名公钥的耗时、解析前缓存/请求状态，以及本请求实际发起的公钥网络请求至响应头的耗时。网络至响应头不包含后续正文读取和公钥解析；它们属于公钥解析总耗时。等待其他请求的公钥结果时，不把其他请求的网络计时复制过来。服务端诊断上下文按请求隔离；慢缓存读取日志可能包含这些固定阶段名和耗时，不包含公钥、令牌或身份信息。

浏览器资源诊断只展示同源关键脚本/样式的固定分类标签、导航后的请求起止、可用的首字节等待/下载时间和传输/压缩正文大小，不输出资源 URL 或查询参数。零传输量不单独证明命中缓存；下载区间不等于脚本执行区间。Long Tasks API 支持时，缓冲观察 ≥50ms 的主线程长任务，在首次打开流程结束后冻结启动窗口的数量、区间和累计时间；任务跨越窗口时截断区间，最长展示 5 条。不支持该 API 时明确显示“不支持”，不能当作零阻塞。诊断自身有少量观察与面板更新开销，长任务也不能单独归因于某个脚本；这些数据用于定位，不是完整 CPU 性能剖析。

脚本角色通过当次构建生成的启动资源映射识别，与私人页预加载共用；映射只含固定角色和公开脚本地址，文件名改为纯 hash 后仍可匹配。它随静态页面传入，不增加浏览器映射请求。面板的入口、启动阶段、冻结窗口及隐私边界不变。构建实现见 `scripts/startup-assets.mjs`，运行时类型及标签见 `lib/startup-assets.ts`。

## 代码与测试索引

- 页面诊断：`app/components/startup-diagnostics.tsx`；`e2e/private-shell.spec.mjs`
- 服务端读取与数据库初始化诊断：`lib/startup-timing.ts`、`lib/db.ts`；`tests/startup-timing.test.mjs`、`tests/database-init-diagnostics.test.mjs`
- 平台能力检查器：`lib/platform-capability-probe.ts`、`app/private/api/diagnostics/platform-capabilities/route.ts`；`tests/platform-capability-probe.test.mjs`、`tests/platform-capability-probe-route.test.mjs`
- Bitget 单产品诊断与通用检测共用 `lib/integrations/bitget.ts`。单产品入口见 `app/private/api/diagnostics/bitget-products/route.ts`，测试见 `tests/bitget-product-evidence.test.mjs` 和 `tests/bitget-probe.test.mjs`。
- Binance 定期产品：`app/private/api/diagnostics/binance-locked-products/route.ts`；`tests/binance-locked-product-diagnostic-route.test.mjs`
- Binance 活期档位：`app/private/api/diagnostics/binance-usdc-tiers/route.ts`；`tests/binance-usdc-tier-diagnostic-route.test.mjs`

添加、改名或删除诊断入口时，同步更新本索引和对应测试；若专项探针不再使用，应在同一变更中审查并移除其路由、实现和测试，避免留下无法解释的入口。
