# 本地补丁说明（基于 dsh-mcp-connector 0.2.125）

本仓库是 `dsh-mcp-connector@0.2.125` 的本地分叉，只做一件事：

> 让 **内网明文 HTTP 的 MCP 服务**（例如 `http://192.168.180.140/mcp`）在用户**显式确认**后，
> 能正常走插件的 OAuth 一键授权流程。

仓库地址：GitHub <https://github.com/yanyifei-coder/dsh-mcp-connector> ·
Gitee 镜像 <https://gitee.com/yanyifei_wz/dsh-mcp-connector>

上游默认把「非回环明文 http」硬拒，而且拒绝点不止一处；同时上游的 OAuth 探测逻辑
在两条互相覆盖的分支上把这件事做成了「看起来像网络失败」的静默返回 `null`。
本补丁把拒绝收窄到「未获确认时仍旧拒绝」，而不是整体放开。

## 行为边界（重要）

| 场景 | 补丁后行为 |
|---|---|
| `https://` 任意主机 | 放行（与上游一致） |
| `http://127.0.0.1` / `localhost` / `::1` | 放行（与上游一致） |
| `http://<私网 IP 字面量>`（192.168/10/172.16-31 …）+ 连接显式 `allowInsecurePrivateNetwork: true` | **放行**（本补丁新增） |
| 同上但没有显式确认 | 拒绝，`INSECURE_PRIVATE_NETWORK_REQUIRES_CONFIRMATION` |
| `http://` 公网域名或公网 IP | 始终拒绝 |
| 链路本地 `169.254.0.0/16`（含云元数据地址） | 始终拒绝 |
| `0.0.0.0` | 始终拒绝 |

放行开关只来自**连接记录自身**的 `allowInsecurePrivateNetwork` 字段（JSON 导入时按条目设置），
不会因为某个插件的全局开关而给所有连接放开。

## 改动清单（5 个文件）

### 1. `lib/custom-oauth.js`

| 位置 | 上游 | 本补丁 |
|---|---|---|
| `discoverCustomOAuth` 入口校验 | `assertSafeUrl(record.url)` | `assertConnectionUrl(record.url, { allowInsecurePrivateNetwork })` |
| 资源 URL 校验 | `assertSafeUrl(resourceUrl)` | 同上（同一个开关） |
| 发现调用 | `discoverProtectedResource(url, ms)`<br>`discoverServerMetadata(issuer, ms)` | 追加第三个参数 `{ allowInsecurePrivateNetwork }` |
| `prepareCustomConnections` 的 `eligible` | `... && !record.allowInsecurePrivateNetwork` | **删除该取反条件**（原来只要勾了「允许私网明文」，OAuth 探测就被直接跳过） |
| `customOAuthDescriptor` | — | 透出 `allowInsecurePrivateNetwork`，让授权/刷新阶段复用 |

### 2. `lib/oauth.js`

新增内部守卫函数，替代原来散落的 `assertSafeUrl`：

```js
function assertOAuthUrl(rawUrl, { allowInsecurePrivateNetwork = false } = {}) {
  if (allowInsecurePrivateNetwork !== true) return assertSafeUrl(rawUrl);
  return assertConnectionUrl(rawUrl, { allowInsecurePrivateNetwork: true });
}
```

然后把开关沿调用链传下去：

| 函数 | 改动 |
|---|---|
| `fetchJson(url, options, timeoutMs, guardOptions)` | 用 `assertOAuthUrl(url, guardOptions)`；**这是最关键的修复**——上游在 `discoverProtectedResource` 里改成 `assertOAuthUrl` 后，`fetchJson` 内部仍会再拒一次 |
| `probeResourceMetadataFromChallenge(url, ms, options)` | 不再把 `assertSafeUrl` 抛的异常吞成 `null` |
| `discoverProtectedResource(url, ms, options)` | 透传 options 给 `fetchJson` |
| `fetchServerMetadata(issuer, suffix, ms, options)` | 透传 options |
| `discoverServerMetadata(issuer, ms, options)` | issuer、端点、revocation 全用 `assertOAuthUrl` |
| `registerClient(endpoint, { ..., allowInsecurePrivateNetwork })` | DCR 请求放行 |
| `exchangeCode(endpoint, { ..., allowInsecurePrivateNetwork })` | token 换取放行 |
| `refreshAccessToken(endpoint, { ..., allowInsecurePrivateNetwork })` | refresh 放行 |
| `revokeRefreshToken(endpoint, { ..., allowInsecurePrivateNetwork })` | revoke 放行 |

### 3. `lib/connectors/oauth-connector.js`

`oauthAuthorize({ ..., allowInsecurePrivateNetwork })` 增加参数与内部 `guard`，
把同一个开关传到 resource / server-metadata / DCR / exchange 四处。

### 4. `lib/index.js`

未改动。`authorizeCustom(key)` 已经调用 `customOAuthDescriptor(record)`，
开关随描述符自动流入 `oauthAuthorize`。

### 5. `package.json`

版本 `0.2.126-local.1`；`repository` / `homepage` / `bugs` 改为占位符 `https://gitee.com/yanyifei_wz/dsh-mcp-connector`，发布前替换。

## 验证记录

在 DSH Desktop 的 Electron runtime（`ELECTRON_RUN_AS_NODE=1`）里对真实服务跑通：

```
challenge        => {"url":"http://192.168.180.140/.well-known/oauth-protected-resource"}
protectedResource => resource=http://192.168.180.140/mcp authServers=["http://192.168.180.140"]
serverMetadata   => register=.../oauth/register token=.../oauth/token pkce=["S256"]
DCR              => client_id=mcp-xxxx
prepareCustomConnections(allow=true)  => ok=true  pendingAuthorization=true
prepareCustomConnections(allow=false) => ok=false （仍是上游的拒绝，符合预期）
```

守卫语义单测（`lib/util.js` 的 `assertConnectionUrl`）：

```
ALLOW  private+allow
DENY   private+deny        (INSECURE_PRIVATE_NETWORK_REQUIRES_CONFIRMATION)
ALLOW  loopback
ALLOW  https
DENY   public http
DENY   metadata 169.254.169.254
```

## 使用时怎么配

导入 JSON 时**每条内网服务都要自带确认字段**：

```json
{
  "mcpServers": {
    "hqt": {
      "type": "streamable-http",
      "url": "http://192.168.180.140/mcp",
      "allowInsecurePrivateNetwork": true
    }
  }
}
```

不要手工写 `Authorization` 头（会被当成静态凭据，不再触发 OAuth 探测）。
保存后连接进入「待身份验证」，在面板里点授权即可。

## 升级上游时如何重放

上游发新版时，本补丁会冲突。重放顺序：

1. 先看 `lib/util.js` 是否还有 `assertConnectionUrl`（上游已有，无需改）；
2. 按上面「改动清单」逐条对照 diff，重点保证：`fetchJson` 收到 guardOptions、
   `eligible` 不含 `!record.allowInsecurePrivateNetwork`、`index.js` 的
   `authorizeCustom` 把描述符原样传给 `oauthAuthorize`；
3. 跑本文末尾的验证脚本，`prepareCustomConnections(allow=true)` 必须返回
   `pendingAuthorization: true`。

## 安全说明

- 明文 HTTP 会让 `authToken` / `headers` 在局域网内可被嗅探。本补丁只在你对该连接显式
  写下 `allowInsecurePrivateNetwork: true` 时放行，且只对**私网 IP 字面量**生效。
- 不要在公网暴露此类端点；如可能，优先让服务端上 TLS。