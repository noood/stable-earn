# 第三方依赖许可证盘点

锁文件统计于 2027-01-02 核对，共 633 个依赖包条目（不含根项目）。Worker 产物盘点使用 Vite 的 `build.license` 模块报告和 `npm ls --omit=dev sharp caniuse-lite`。更新依赖或改变分发方式时，应重新核对锁文件和构建产物。

## 项目自身许可

项目代码采用 PolyForm Noncommercial License 1.0.0，见根目录 `LICENSE`；`package.json` 与 lockfile 均声明 `PolyForm-Noncommercial-1.0.0`。这限制项目代码的商业使用，但不替代、也不改变依赖各自的许可证。分发时必须保留随依赖提供的版权和许可声明，不可用项目许可证覆盖依赖许可证。

## 静态品牌资源

- `public/bitcoin.svg` 使用 Wikimedia Commons 的 [Bitcoin.svg](https://commons.wikimedia.org/wiki/File:Bitcoin.svg)。Commons 将该图标标记为公有领域（简单图形/文字，不满足版权原创性门槛）；页面同时提醒 Bitcoin 标志可能在部分司法辖区受商标保护。项目仅将其用作 BTC 资产标识，不表示与 Bitcoin Foundation 或其他组织存在关联。
- `app/components/dashboard/usd-flag.png` 是收益试算的 USD 图标，使用 [Flagcdn 的美国国旗 PNG](https://flagcdn.com/w80/us.png)。美国国旗图案见 [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Flag_of_the_United_States.svg)。
- `public/GitHub_Lockup_Black_Clearspace.svg` 是页脚指向项目源码仓库的 GitHub 组合标识。使用时参考 [GitHub 官方品牌规范](https://brand.github.com/foundations/logo)和[GitHub Logo Policy](https://docs.github.com/en/site-policy/other-site-policies/github-logo-policy)；该标识用于指示 GitHub 仓库，不表示 GitHub 认可本项目，也不表示项目许可证覆盖 GitHub 的名称或商标。
- `public/usdgo.svg` 是 USDGO 标识，页面将其用作资产图标。用户于 2026-10-21 确认来源为 [USDGO 官网](https://www.usdgo.com/)；具体原始素材 URL 尚未核实。已从官网页脚打开并读取 [Terms and Conditions](https://static.usdgo.com/static/assets/pdf/terms.pdf)（标注 January 2026）：第 4 条仅授予个人、信息用途的网站访问使用许可，未经同意不得修改、复制、抓取或制作网站衍生内容，相关标识权利属于 OSL Group 或其许可方。该条款不是对本项目再分发图标的明确授权；仅注明来源不能补足授权。公开分发前应取得适用许可，或经用户同意改用不复制官方标识的通用占位图形/资产文字；不能仅换个下载网站就认为权利问题已解决。这是发布风险处理建议，不是对具体使用是否构成侵权的法律定性。

### 平台图标

平台图标及其来源如下，文件存放在 `public/platforms/`。应用使用 132×132 WebP，供现有 40px 徽标在高像素密度屏幕显示；不重绘标识。Bitget 使用官方品牌包的平面黑色图形与包内青色底色（`#00F0FF`），Bybit EU 使用用户指定的 Google Play 方形图；均不带 App Store 的高光或圆角效果。外层圆角统一由页面样式控制。

| 本地文件 | 标识 | 来源 |
|---|---|---|
| `binance.webp` | Binance（Global / Bahrain 共用） | [Binance GitHub](https://github.com/binance)组织头像 |
| `bybit.webp` | Bybit Global | [用户指定的 Google Drive 素材](https://drive.google.com/file/d/1hZ0JStfERhW1XbNl_eb3vYaMnQ8eztHu/view)，`Bybit_Logotype_250x250_Darkmode-Duo.png` |
| `bybit-eu.webp` | Bybit EU | [用户指定的 Google Play 图片](https://play-lh.googleusercontent.com/DkPOKimrbh3RtDUj69dNGDtiAdXbw60SsZMwuEfIzKMaOT0Gq8uEqlZtrjVZXFIx_w2Cfme2uZY8qqHN4-aYng=w480-h960-rw) |
| `bitget.webp` | Bitget | [官方品牌素材公告](https://www.bitget.com/support/articles/12560603882517)中的 [Bitget Brand Logos](https://www.bitget.com/cdnstatic/files/bg-logo-v1.zip)，`PNG/Icon/icon_black.png` |
| `bitget-wallet.webp` | Bitget Wallet | [官方 Logo 素材仓库](https://github.com/bitgetwallet/download/blob/main/logo/png/Bitget%20Wallet-Logomark.png) |
| `kraken.webp` | Kraken | [Kraken 的美国 App Store 应用图标](https://apps.apple.com/us/app/kraken-buy-crypto-stocks/id1481947260) |
| `coinbase.webp` | Coinbase、Coinbase Lending 共用 | [Coinbase 的美国 App Store 应用图标](https://apps.apple.com/us/app/coinbase-buy-crypto-stocks/id886427730) |
| `okx.webp` | OKX | [OKX GitHub](https://github.com/okx)组织头像 |
| `mexc.webp` | MEXC PH / MEXC UK | [官方品牌规范](https://www.mexc.com/brand-guidelines)的 [MEXC Blue 图形标识](https://static.mocortech.com/image-host/index/logo-mark-blue.be49f05b5908.webp)；保留比例，居中留白后在 40px 方框中显示约 25px 宽 |

各图标仅用于平台身份识别，不表示合作或背书；版权及商标权归各自权利人，不适用本项目的 PolyForm 许可证。项目选择保留这些标识；适用于本项目再分发的授权条款仍**待确认**，作为已知许可风险维护，不将官方来源或可下载素材等同于获得授权。

- Coinbase 的[媒体素材页](https://www.coinbase.com/press)提供官方字标，并限制页面内容和商标的使用。[Coinbase Design System](https://github.com/coinbase/cds/blob/master/LICENSE) 采用 Apache 2.0，其[第 6 条](https://www.apache.org/licenses/LICENSE-2.0)对商标使用仅保留说明作品来源及复制 `NOTICE` 所需的例外。这两处均未核实到可随本项目源码或构建产物再分发 Coinbase 标识的授权。
- Kraken 的[媒体素材页](https://www.kraken.com/press/kraken-images)要求联系 `press@kraken.com` 获取 Logo。[全球条款](https://www.kraken.com/legal/global-terms)第 8 条将商标纳入平台内容，并要求其他用途事先取得许可。尚未核实到覆盖本项目再分发的公开授权。

MEXC 品牌页另明确要求品牌素材不得改动，活动、宣传材料或公告等使用需事先批准，且限制品牌素材用于描述官方关系、不得暗示其背书；页面下载入口不构成对本项目的授权。

## 实际打包的 JavaScript 与许可材料

Vite 原生许可报告依据构建产物中的模块来源列出实际打包的依赖。当前客户端报告含下表前 10 个包，SSR 含其中除 `scheduler` 外的 9 个包，RSC 服务端报告含 6 个包（其中 `jose` 不在客户端）；三者去重合计 11 个包。各包自身元数据均为 MIT；这不代表包内复制的第三方代码也可忽略其独立声明。

| 实际打包的包 | 版本 | 已找到的许可全文/版权记录 |
|---|---|---|
| `@unpic/core` | 1.0.3 | 安装包缺全文；对应源码标签的根 README 明确给出项目级 MIT 及 © Matt Kane 2023，同标签 `packages/react/LICENSE` 提供相符的 MIT 全文；可据此补齐项目级归属，不能声称安装包本身已附全文 |
| `@unpic/react` | 1.0.2 | 安装包 `LICENSE`，2023 Matt Kane |
| `@vitejs/plugin-rsc` | 0.5.41 | 安装包未附插件自身的许可全文。npm `gitHead` 对应提交的根 `LICENSE` 与本地补充材料一致，2019–present Yuxi (Evan) You and Vite contributors |
| `ipaddr.js` | 2.5.0 | 安装包 `LICENSE`，2011–2017 whitequark |
| `react`、`react-dom`、`react-server-dom-webpack` | 各 19.3.1 | 各包 `LICENSE`，Meta Platforms, Inc. and affiliates |
| `scheduler` | 0.28.0 | 安装包 `LICENSE`，Meta Platforms, Inc. and affiliates |
| `unpic` | 4.2.2 | 安装包及 npm `gitHead` 对应源码树未找到独立 LICENSE；元数据声明 MIT，完整版权文本仍待确认 |
| `vinext` | 1.4.9 | 安装包 `LICENSE`，2026 Cloudflare, Inc.；另有 `THIRD_PARTY_LICENSES.md` |
| `jose`（仅 RSC 服务端） | 6.2.18 | 安装包 `LICENSE.md`，2018 Filip Skokan |

版本对应证据：[`@unpic/core` 包元数据](https://github.com/ascorbic/unpic-img/blob/%40unpic/core%401.0.3/packages/core/package.json)、[同标签项目 README 的许可声明](https://github.com/ascorbic/unpic-img/blob/%40unpic/core%401.0.3/README.md#license)、[同标签 MIT 全文](https://github.com/ascorbic/unpic-img/blob/%40unpic/core%401.0.3/packages/react/LICENSE)、[Vite 插件对应提交的 LICENSE](https://github.com/vitejs/vite-plugin-react/blob/286987da22d22b0a84f543dd529dd61c695a5ee6/LICENSE)、[`unpic` 对应源码提交](https://github.com/ascorbic/unpic/tree/eefd6174338cc1377f8f238b84af94f48acd6da4)。

[MIT 条款](https://opensource.org/license/mit)要求随软件副本或实质部分保留版权和许可声明；浏览器收到的打包代码也应纳入声明材料处理，不能仅在依赖元数据写 `MIT`。标准构建通过 `scripts/third-party-notices.mjs` 将各环境的实际包许可、已核实的版本绑定补充材料、Vinext 附带的第三方声明及字体 OFL 合并成 `third-party-notices.txt`。客户端文件随静态资源发布，可通过站点的 `/third-party-notices.txt` 读取；服务端与 SSR 产物也各保留本环境文件，服务端专用 `jose` 不混入客户端清单。`.vite/third-party-licenses.json` 保留原始包来源报告，不代替补齐后的文本文件。文件仅供读取，不新增页面提示或首屏请求。

`vinext@1.4.9/THIRD_PARTY_LICENSES.md` 另列出 `ua-parser-js` 的 MIT 声明、从 dotenv 16.3.1 改编解析器的 BSD 风格声明，以及 `iconv-lite@0.4.24` 和 `safer-buffer@2.1.2` 的 MIT 声明。构建会完整附带此文件的内容，不能只保留 Vinext 自身的 MIT；这些随包提供的声明也不能直接当成本项目新增 npm 依赖的清单。

`licenses/unpic-img-MIT.txt` 与 `licenses/vite-plugin-react-MIT.txt` 保存上述已核对的上游全文；它们只用于代码中绑定的包版本及 MIT 标识，不自动套用到升级版本。Vite 原生报告只读取包许可文件，因此额外保留 Vinext 的 `THIRD_PARTY_LICENSES.md`，并附加 `licenses/geist-OFL.txt`。新增包缺少标识/全文、或已核对包升级后仍缺全文时，构建报错，要求重新核对，不静默省略。`unpic@4.2.2` 是明确保留的待确认例外：输出其原始 MIT 元数据和缺口说明，不借用 `@unpic/core` 的版权文本，也不声称整体许可材料已齐全。此例外仅限该版本及 MIT 标识。

补齐 `unpic` 声明需要能对应到 4.2.2 版本的上游版权文本。

## 本地分发字体

`app/layout.tsx` 使用 Geist 与 Geist Mono。当前构建含 11 个 WOFF2 文件（Geist 5 个、Geist Mono 6 个）。解析其 WOFF2/OpenType `name` 表确认版本分别为 1.800 和 1.701；各文件保留了 2024 The Geist Project Authors 版权及 `https://openfontlicense.org` 链接，但没有许可全文字段（name ID 13），也没有 WOFF2 扩展元数据块。

Google Fonts 的 [Geist OFL](https://github.com/google/fonts/blob/main/ofl/geist/OFL.txt) 与 [Geist Mono OFL](https://github.com/google/fonts/blob/main/ofl/geistmono/OFL.txt)均为 SIL OFL 1.1，版权主体与字体内部记录相符。[OFL 第 2 条](https://openfontlicense.org/open-font-license-official-text/)要求分发时附带版权与许可，可使用单独文件或易于读取的嵌入元数据。现有字体已含版权与链接，但不能把链接视为已附带许可全文；已在 `licenses/geist-OFL.txt` 保留两者相同的版权及 OFL 全文，并自动合入上述可访问的许可文件。没有修改字体或将应用代码改为 OFL；未来更换字体时需复核并更新这份补充材料。

品牌字标（`public/brand/` 的 SVG 与 `app/components/brand-geometry.ts`）的字母轮廓取自 Geist 半粗体并转为矢量路径，渲染时不加载字体文件。OFL 允许用字体制作图形，字标不单独分发字体，上述版权与许可材料沿用；更换字标字体时一并复核。

## Lockfile 许可证分布

| 许可证元数据 | 包数 | 初步处理 |
|---|---:|---|
| MIT | 508 | 通常保留版权与许可证文本 |
| Apache-2.0 | 45 | 保留许可证及 NOTICE（若上游提供） |
| MPL-2.0 | 16 | 当前均标记为开发依赖；分发相关文件或修改时保留 MPL 条款和声明 |
| ISC | 19 | 保留许可文本和版权声明 |
| BSD-2-Clause / BSD-3-Clause | 14 | 保留许可文本和免责声明 |
| LGPL-3.0-or-later 及组合声明 | 14 | 主要是 sharp 的平台绑定/libvips 预编译包；检查是否进入目标平台分发物，以及相应 LGPL 义务 |
| 其他（0BSD、BlueOak、CC-BY、CC0、MIT OR Apache-2.0） | 17 | 按具体包保留归属与许可条件 |

每个锁文件包条目计一次，组合许可证按其表达式归入对应行。

## 需要重点注意的依赖路径

- 当前 lockfile 将 `sharp` 固定为 `0.35.5`；其平台可选依赖 `@img/sharp-libvips-*` 声明 `LGPL-3.0-or-later`。本次本地 Worker 构建产物中未找到 Sharp/libvips 文件或原生二进制；Server bundle 中出现的 `sharp` 字样属于 Next 图片优化配置，不能据此或仅凭文件名扫描断言该依赖绝不会被运行时加载。若改为 Node 服务、改变 Next 图片优化路径或将 `node_modules` 随发布物分发，须重新核实 LGPL 的动态替换、许可文本和源代码义务。
- `caniuse-lite@1.0.30001810` 声明 `CC-BY-4.0`，由 Next/Browserslist 工具链引用。本次构建产物中未发现其数据文件；若将数据本身或含数据的产物再分发，应按 CC-BY 要求提供归属。
- `MPL-2.0` 项目均在当前 lockfile 中标记为开发依赖。当前没有对这些包做本地修改；如果修改并分发受 MPL 覆盖的文件，应按 MPL 公开该文件的源代码并保留声明。
- 2026-11-27 本地 Worker 构建复核了 Vite 模块来源报告和产物文件，并验证了 `/third-party-notices.txt` 可访问。以上结果适用于该 Worker 构建。切换到 Node 主机或改变分发方式时需重新核对。

## 结论与待办

当前待确认项是 `unpic@4.2.2` 的完整版权文本，以及 USDGO 和平台图标的再分发授权。
