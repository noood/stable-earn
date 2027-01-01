# 数据源设置

在私人页右上角的更多菜单中打开“数据源设置”。产品信息、APR 和持仓可以来自不同渠道；接入一项数据不代表其他字段也能自动获取。

## 平台与配置方式

| 平台 | 需要配置 | 产品与 APR | 持仓 |
| --- | --- | --- | --- |
| Binance Global / Bahrain | 交易所只读 Key、Secret | API 同步 | API 同步 |
| Bybit Global | 交易所只读 Key、Secret（用于持仓） | 已接入范围使用公开 API | API 同步 |
| Bybit EU | 无需 API Key | 已接入范围使用公开 API | 手动维护 |
| Bitget | 交易所只读 Key、Secret、Passphrase | API 同步 | API 同步 |
| Kraken | 交易所只读 Key、Secret，权限仅 Query Funds | 活期 USDT、USDC、BTC；定期 USDT、USDC 的期限、APY 报价及额度 | API 同步对应范围内的持仓 |
| OKX | 交易所只读 Key、Secret、Passphrase | 手动维护类型、APR、首档额度 | API 同步 USDT、USDC、BTC 活期余额 |
| MEXC PH / MEXC UK | 无 | 手动维护 | 手动维护 |
| Bitget Wallet | Morph 链钱包公开地址 | 预设为活期理财；手动维护整体 APR、首档额度 | 链上同步 Gauntlet USDC 金库持仓 |
| Coinbase Lending | Base 链钱包公开地址 | 显示 Coinbase Core 和 Coinbase High Yield；APR 手动维护，出借额度共用 | 同一地址分别同步两个金库的 USDC 持仓 |

表中“API 同步”表示项目已有接入，不保证每个平台、币种、产品都有完整数据。交易所逐项覆盖、权限和核验依据见[平台 API 能力矩阵](PLATFORM-CAPABILITIES.md)；字段缺失及缓存行为统一见[数据规则](DATA-STATES.md)。

Bitget 活期和定期在同一轮同步中共用每种币的产品列表。两种期限的持仓仍分别读取和校验。

## 配置 API

在对应平台行点击“添加”，填写只读凭证并选择“加密保存”；已配置的平台通过更多菜单更新或移除。Key 必须关闭交易、转账、申购、赎回和提现权限，完整凭证不会返回浏览器，详见[安全策略](../SECURITY.md)。

需要人工维护的资料，在“编辑持仓”中填写；也可通过“添加产品”维护手动产品。

## 钱包地址

在钱包来源行点击“添加”，填写实际持有理财份额的钱包公开地址。Bitget Wallet 使用 Morph，Coinbase Lending 使用 Base。金库合约地址由项目配置，填写的地址应是持有份额的钱包地址。钱包配置只需公开地址。

Bitget Wallet 支持 Morph（链 ID `2818`）的 Gauntlet USDC 金库：`0x9131eb40bd0bdce73c72755f1bb2cf39a9453341`。同步的是该金库份额对应的当前 USDC 估值，不扫描钱包的全部链上资产。

- 配置钱包后才接入该产品；它不是默认产品。
- 产品类型固定显示“活期理财”。在“编辑持仓”中填写整体 APR（含奖励）和首档额度。持仓由链上同步，保持只读。
- 首档额度使用共用的“限额 / 不限额”菜单；限额需填正数，空白是待填写。应按平台显示的收益适用范围选择，官方申购及奖励上限尚未通过接口验证。
- 更换或移除钱包会清除旧钱包的当前持仓与同步缓存，保留产品资料、手动设置和历史；具体边界见[钱包数据规则](DATA-STATES.md#bitget-wallet--morph)。

链上事实及自动收益率来源的验证依据另存于[调研资料](research/BITGET-WALLET-MORPH-USDC.md)，其中的历史利率不作为当前配置。

Coinbase Lending 在 Base（链 ID `8453`）分别读取 Core 和 High Yield，通过合约份额换算当前 USDC。每个金库的 APR 在“编辑持仓”分别填写。两个金库共用 [Coinbase 的 500 万 USDC 账户出借上限](https://help.coinbase.com/en/coinbase/trading-and-funding/loan/lending-usdc)，试算按两笔已知持仓估算剩余额度。Coinbase 的本地 View 密钥用于账户接口检测；日常 Lending 同步使用 Base 钱包地址。

## 刷新与接口检查

手动刷新和自动更新的运行规则见[数据规则](DATA-STATES.md#同步与时间)。

在“API 检测”区点击“检测”，可检查已知交易所接口的可用性。如果已保存的凭证无法读取，页面会列出对应平台，检测不会开始。检测过程中请求失败会停止后续请求，并给出处理建议。修复后再次点击“检测”会重新检查所有适用接口。只有完成检测后才能下载 JSON 报告，持仓检查仅显示请求状态。遇到平台限流时，按按钮上的倒计时等待后重试。排查单个平台或币种时，按[诊断说明](DIAGNOSTICS.md)选择对应入口。

配置 Bitget 后，同一份 JSON 的 `additionalChecks` 会列出现金宝 APR 和申购币种。若显示“当前账户模式不适用”，仍可查看普通活期和定期的检测结果。现金宝只做检测，不同步持仓，也不参与收益计算。详见[Bitget 检测说明](DIAGNOSTICS.md#bitget-通用检测)。
