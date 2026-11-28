# Developing dsh-lovart-mcp

维护者文档。用户向说明见 `README.md`。

## 结构

- `lib/index.js` — 插件入口：OAuth 授权/刷新、MCP 挂载、工具注册、面板接线。
- `lib/panel.mjs` — 面板的同源 JSON 接口（`/lovart-panel/api`）。
- `lib/net.mjs` — 带代理（CONNECT + TLS）的 HTTP 客户端；Node 的 fetch 不读 `HTTPS_PROXY`。
- `lib/proxy.mjs` — stdio ↔ Streamable HTTP 的 JSON-RPC 代理子进程。
- `lib/pricing.mjs` — 积分/美元报价表、Relax 规则、付费操作闸门。
- `lib/vault.mjs` — 凭据包 AES-256-GCM 封装。
- `client.js` — 浏览器侧面板（`plugins.bundle.config` 槽位）。

## 为什么走 stdio 代理

Lovart 网关对 MCP 的 SSE `GET` 返回 400，而 `@modelcontextprotocol/client@2.2.0` 只把 405 当作「无 SSE」正常结束，其它状态抛 `SdkHttpError(ClientHttpFailedToOpenStream)` 并无限重连，于是 `streamable-http` 实例一直 `connecting`。

`probe` 是另一条一次性路径，所以它当时能连上，容易误判。解法是给每个账号挂一个 stdio 子进程（`lib/proxy.mjs`），由它只做 POST，不打开 SSE GET。

## 面板数据通路

`ctx.webServer.register({ kind: 'prefix', path: '/lovart-panel/api', handler })`，`req/res` 是 Node http 对象；先过 `connection.requestRejection(req)`。槽位 `plugins.bundle.config` 是 keyed，key 必须等于包名 `dsh-lovart-mcp`，否则注册不进 occupants。

## 测试

```bash
node --check lib/index.js
node --test test/plugin.test.mjs test/vault.test.mjs test/panel.test.mjs test/net.test.mjs test/pricing-extra.test.mjs
```

## 发布

```bash
npm version patch --no-git-tag-version
npm pack --silent
npm publish --access public
```

npm token 需要 Packages 读写权限（开了 2FA 的账号要勾 Bypass 2FA）。发布后 `npm view dsh-lovart-mcp version` 复核，npm 会先挂 `0.0.0-stage` 占位，随后转正。

## 上插件市场

1. GitHub 仓库声明 `dsh.bundle`、带 `dsh-plugin` topic，且创建满 1 天。
2. 往 awesome-dsh-plugin 提 PR，新增 `data/plugins/<owner>__<repo>.yml`（`lovart_release` 工具可以生成）。
3. 合并后 `dshmarket` 与 Discover 索引（`https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`）自动收录。
## 图标

`assets/icon.png`（512×512）与 `assets/icon-256.png` 由 Lovart 生成（Nano Banana 2，1K，Relax 通道不扣积分），原图在 Lovart 项目 `2xb7w5mi6pds`。
生成的 JPEG 把透明棋盘格烤进了背景，`make-icon.py` 用颜色剔除 + 内缩圆角遮罩重做成带透明角的 PNG；换图标时替换源图后重跑该脚本。
`package.json` 的 `icon` 指向 `assets/icon.png`。
