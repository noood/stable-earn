# 产品身份与 ID 规则

这份文档是产品身份、数据库行 ID 和平台外部 ID 的唯一说明。交易所/手动身份实现在 `lib/product-identity.ts`，链上身份由对应适配器声明，数据库目录统一由 `lib/product-catalog.ts` 匹配。

## 三种 ID，各自只做一件事

| 名称 | 作用 | 是否用于展示/匹配 | 是否允许随 APR 变化 |
|---|---|---:|---:|
| `externalProductId` | 平台 API 的稳定产品身份值；通常是原始 ID，若平台复用原始 ID，则附加官方两端都有的稳定区分字段 | 用于识别平台产品 | 否 |
| `identityKey` | 应用层的稳定产品身份 | 是，API 和持仓统一靠它匹配 | 否 |
| `product_id` | D1 中的持久化行 ID，也是各表外键 | 是，用于数据库关联 | 否 |

`identityKey` 和 `product_id` 不要求相等。前者回答“这是不是同一个平台产品”，后者回答“数据库里引用哪一行”。新 API 行 ID 由稳定 identity key 确定；已有 `product_id` 是持久化外键，不能因为命名不统一就直接重命名。产品指纹已删除，不再作为匹配信息、数据库字段或行 ID 输入。

## `identityKey` 格式

### API 产品

```text
<accountId>:<ASSET>:<productType>:<externalProductId>
```

例如：

```text
bybit-global:USDT:flexible:1
bybit-global:USDC:flexible:2
bybit-global:USDT:fixed:4@7d
bitget-global:USDT:flexible:bg-usdt-standard
```

`accountId` 已经包含平台和区域，例如 `binance-global`、`binance-bahrain`、`bybit-eu`。`ASSET` 使用大写；`productType` 只能是 `flexible` 或 `fixed`。

通常，`externalProductId` 是交易所原始产品 ID。若同一原始 ID 在产品列表中对应多个不同产品，而且产品接口与持仓接口都提供稳定的区分字段，则身份值必须合并这两个字段。例如 Bybit 定期产品的两个接口都有 `productId` 和 `duration`；线上样本中 `productId=4` 同时对应 7 天和 90 天，因此应用层用 `4@7d` 与 `4@90d` 分开识别和配对持仓。

### 链上产品

链上产品使用“平台账户 + 链 ID + 金库合约地址”作为稳定身份；链相同、合约不同仍是不同产品，同一合约地址出现在不同链上也不合并。当前 BGW 身份由 `lib/integrations/bitget-wallet.ts` 声明：

```text
bitget-wallet-morph:2818:0x9131eb40bd0bdce73c72755f1bb2cf39a9453341
```

`externalProductId` 为“链 ID:合约地址”，Coinbase Lending 的 Core 和 High Yield 分别用 `coinbase-lending-base:USDC:flexible:8453:<金库合约地址>` 标识。用户钱包地址属于账户配置，不参与产品身份。APR、奖励活动及用户申购时间不进入身份；不同用户的持仓和手动设置仍由用户范围隔离。钱包更换时的清理范围见 [Bitget Wallet](DATA-STATES.md#bitget-wallet--morph)和 [Coinbase Lending](DATA-STATES.md#coinbase-lending--base) 数据规则。

### 手动产品

```text
<accountId>:<ASSET>:<productType>:manual:<slug>
```

例如：

```text
mexc-uk:USDT:flexible:manual:my-savings
okx-global:BTC:flexible:manual:btc-campaign
```

手动产品的 `slug` 会转成小写、短横线格式。APR、额度、资格、买入日、申购窗口和奖励活动都不是身份的一部分。

## `product_id` 格式和生命周期

- 新 API 产品：`api-<稳定名称>-<稳定哈希>`。
- 新手动产品：`manual-<UUID>`。
- 旧产品：保留原来的 ID，即使旧 ID 以平台缩写、API 或历史模板名称开头。
- `product_identity_aliases` 保存旧 ID 或旧身份到当前 `product_id` 的兼容映射。
- 外部产品 ID 变化时，通常代表平台创建了新产品身份；新产品使用新的 `identityKey`，数据库可以新增一行。旧行仍按[活跃目录与归档规则](DATA-STATES.md#目录与身份)判断，不因 ID 变化直接归档或删除；持仓或产品资料未知时不能据此判定低于门槛。

数据库行 ID 不因为 APR、额度、资格或时间窗口变化而改变。数据库行被持仓、明细持仓、覆盖设置、隐藏记录和同步快照引用，因此物理重命名必须是单独的迁移任务，不能在普通同步中进行。

当完整产品记录确实没有返回类型、用户因此选择活期/定期/限时活期时，这个选择保存在人工覆盖设置中，不改写已有 `identityKey` 或 `product_id`；类型不是用来重建现有产品身份的理由。

## 明确禁止的做法

- 不再引入平台内部“产品族 ID”作为统一身份。
- 不把 `canonicalProductId` 当作新的业务概念；它只是旧版本兼容名称。
- 不把 APR、额度、资格、订阅窗口或买入/赎回时间拼进身份。只有当平台复用原始产品 ID、且产品和持仓接口都返回同一稳定区分字段时，才把该字段纳入组合身份。
- 不把未知持仓当成零持仓，也不因单次 API 缺失就新建重复产品。
- 不用手动填写的展示名称替代平台真实产品 ID。

## 规则来源索引

| 规则 | 唯一代码来源 | 配套文档 |
|---|---|---|
| API/手动 `identityKey` | `lib/product-identity.ts` | 本文 |
| 链上 `identityKey` | 对应链上适配器（当前为 `lib/integrations/bitget-wallet.ts`） | 本文 |
| 数据库目录匹配与归档 | `lib/product-catalog.ts` | `docs/DATA-STATES.md` |
| 平台 × 区域 × 资产 × 产品类型 API 能力 | `lib/platform-capabilities.ts` | `docs/PLATFORM-CAPABILITIES.md`、`docs/DATA-STATES.md` |
| API 字段是否支持 | `lib/api-capabilities.ts` | `docs/DATA-STATES.md` |
| 产品是否进入展示目录 | `lib/opportunity-policy.ts` | `docs/DATA-STATES.md` |
| 缓存、失败和持仓状态 | `lib/product-status.ts`、`lib/sync-cache.ts` | `docs/DATA-STATES.md` |
| 颜色、间距和组件 | `app/globals.css` | `docs/DESIGN-SYSTEM.md` |
