'use strict';
/**
 * 验证本仓补丁：OAuth 探测能否对内网明文 MCP 服务生效。
 *
 * 用法（在 DSH Desktop 的 Electron runtime 下跑，才能解析仓库依赖）：
 *   set ELECTRON_RUN_AS_NODE=1
 *   "D:\Programs\DeepSeek Harness\DeepSeek Harness.exe" verify-patch.mjs http://192.168.180.140/mcp
 *
 * 期望输出：
 *   allow=true  => ok=true  pendingAuthorization=true
 *   allow=false => ok=false （上游默认的拒绝，符合预期）
 */
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const target = process.argv[2] || 'http://192.168.180.140/mcp';

const { prepareCustomConnections, customOAuthDescriptor } = await import(
  pathToFileURL(join(here, 'lib', 'custom-oauth.js')).href
);

function record(allow) {
  return {
    key: 'json-verify',
    name: 'verify',
    transport: 'streamable-http',
    url: target,
    serverName: 'verify',
    headers: {},
    auth: undefined,
    authDetection: 'auto',
    allowInsecurePrivateNetwork: allow,
  };
}

const allowed = await prepareCustomConnections([record(true)], { timeoutMs: 15000 });
console.log(`allow=true  => ok=${allowed.ok} pendingAuthorization=${allowed.records[0].pendingAuthorization}`);
if (allowed.records[0].oauthDiscovery) {
  console.log(`   discovery=${JSON.stringify(allowed.records[0].oauthDiscovery)}`);
  console.log(`   descriptor.allowInsecurePrivateNetwork=${customOAuthDescriptor(allowed.records[0]).allowInsecurePrivateNetwork}`);
}
if (allowed.message) console.log(`   message=${allowed.message}`);

const denied = await prepareCustomConnections([record(false)], { timeoutMs: 15000 });
console.log(`allow=false => ok=${denied.ok} message=${String(denied.message).slice(0, 100)}`);

process.exitCode = allowed.ok && allowed.records[0].pendingAuthorization ? 0 : 1;