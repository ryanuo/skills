#!/usr/bin/env node
/**
 * 每月同步脚本：DNS 子域名 → UptimeRobot 监控 → status 页静态描述 JSON
 *
 * 流程：
 *   1. 拉取 Cloudflare DNS 记录，筛出 A/AAAA/CNAME 类型的子域名
 *   2. 以「静态描述 JSON」（server/data/descriptions.source.json，人工维护）作为准入门槛：只有配了描述的子域名才会被监控和展示
 *   3. 拉取 UptimeRobot 现有监控（只读 Key 即可），计算差集
 *   4. 对差集创建监控（需要写权限 Key；缺失时打印清单，不自动创建）
 *   5. 重新生成 status 页用的静态描述 JSON（server/data/monitor-descriptions.json），供 /api/status 读取
 *
 * 用法：
 *   CLOUDFLARE_API_TOKEN=xxx UR_API_KEY=xxx node scripts/sync-monitors.mjs --dry-run
 *   CLOUDFLARE_API_TOKEN=xxx UR_API_KEY=xxx UR_WRITE_API_KEY=xxx node scripts/sync-monitors.mjs
 *
 * 环境变量：
 *   CLOUDFLARE_API_TOKEN  Cloudflare API Token（DNS 编辑权限）
 *   UR_API_KEY            UptimeRobot API Key（只读，拉取监控列表）
 *   UR_WRITE_API_KEY      UptimeRobot Main API Key（可选，创建监控；只读 Key 会 401）
 *   CF_ZONE               Cloudflare zone（默认 ryanuo.cc）
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const CF_API = 'https://api.cloudflare.com/client/v4'
const UR_API = 'https://api.uptimerobot.com/v3'

// status 仓库位置（默认本机路径，可用环境变量覆盖，方便 skill 在其他机器运行）
const STATUS_REPO = process.env.STATUS_REPO || '/Users/ryanuo/dev/github/ryanuo/status'

// 本地运行时自动加载 .env（GitHub Actions 无此文件，自动跳过；已设置的环境变量优先）
try {
  const envRaw = readFileSync(resolve(STATUS_REPO, '.env'), 'utf-8')
  for (const line of envRaw.split('\n')) {
    const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/)
    if (!match) continue
    const [, key, value] = match
    if (process.env[key] === undefined)
      process.env[key] = value.replace(/^["']|["']$/g, '')
  }
}
catch {
  // .env 不存在（如 CI），直接使用已注入的环境变量
}

const DRY_RUN = process.argv.includes('--dry-run')
const CF_TOKEN = process.env.CLOUDFLARE_API_TOKEN
const UR_KEY = process.env.UR_API_KEY
const UR_WRITE_KEY = process.env.UR_WRITE_API_KEY

const SOURCE_FILE = resolve(STATUS_REPO, 'server/data/descriptions.source.json')
const OUT_FILE = resolve(STATUS_REPO, 'server/data/monitor-descriptions.json')
const ZONE = process.env.CF_ZONE || 'ryanuo.cc'

// 不做 HTTP 监控的子域名（内网/隧道类服务，公网探测会误报）
const EXCLUDED = new Set(['board.ryanuo.cc'])

if (!CF_TOKEN || !UR_KEY) {
  console.error('缺少 CLOUDFLARE_API_TOKEN 或 UR_API_KEY')
  process.exit(1)
}

async function cf(path) {
  const res = await fetch(`${CF_API}${path}`, { headers: { Authorization: `Bearer ${CF_TOKEN}` } })
  const body = await res.json()
  if (!res.ok || body.success === false)
    throw new Error(`Cloudflare API ${res.status}: ${JSON.stringify(body.errors || body)}`)
  return body
}

async function ur(path, options = {}) {
  const res = await fetch(`${UR_API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${UR_WRITE_KEY || UR_KEY}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok)
    throw new Error(`UptimeRobot API ${res.status}: ${JSON.stringify(body.message || body.errors || body)}`)
  return body
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname.toLowerCase()
  }
  catch {
    return ''
  }
}

console.log(`模式：${DRY_RUN ? 'DRY-RUN（不创建监控）' : '正式执行'}`)

// 1. 静态描述数据（人工维护的准入清单，只保留域名与描述）
//    监控描述只取 A/AAAA/CNAME 记录的 comment；MX/TXT 的 comment 仅用于 DNS 面板，不参与监控匹配
const descData = JSON.parse(readFileSync(SOURCE_FILE, 'utf-8'))
const descriptions = Object.fromEntries(
  descData.records
    .filter(r => ['A', 'AAAA', 'CNAME'].includes(r.type))
    .map(r => [r.name.toLowerCase(), r.comment]),
)
// 可选：monitor_descriptions 用于补充/覆盖监控描述（如 apex 域）
Object.assign(descriptions, descData.monitor_descriptions || {})
console.log(`描述清单：${Object.keys(descriptions).length} 条（${SOURCE_FILE}）`)

// 2. Cloudflare DNS 记录（分页拉全）
const zoneRes = await cf(`/zones?name=${ZONE}`)
const zoneInfo = zoneRes.result?.[0]
if (!zoneInfo) {
  console.error(`未找到 zone：${ZONE}`)
  process.exit(1)
}
const dnsRecords = []
for (let page = 1; page <= 5; page++) {
  const res = await cf(`/zones/${zoneInfo.id}/dns_records?per_page=200&page=${page}`)
  dnsRecords.push(...res.result)
  if (page >= res.result_info.total_pages) break
}
const dnsNames = new Set(
  dnsRecords
    .filter(r => ['A', 'AAAA', 'CNAME'].includes(r.type) && !EXCLUDED.has(r.name.toLowerCase()))
    .map(r => r.name.toLowerCase()),
)
console.log(`DNS 记录：${dnsRecords.length} 条，可监控子域名：${dnsNames.size} 个`)

// 3. 准入清单 = 有描述 且 DNS 中存在
const desired = Object.keys(descriptions).filter(name => dnsNames.has(name)).sort()
const notInDns = Object.keys(descriptions).filter(name => !dnsNames.has(name))
notInDns.forEach(n => console.warn(`[提示] ${n} 有描述但 DNS 中无 A/AAAA/CNAME 记录，暂不纳入监控`))
console.log(`准入监控子域名：${desired.length} 个`)

// 4. UptimeRobot 现有监控
const urMonitors = []
let cursor
do {
  const qs = new URLSearchParams({ limit: '100' })
  if (cursor) qs.set('cursor', cursor)
  const res = await ur(`/monitors?${qs}`)
  urMonitors.push(...res.data)
  cursor = res.nextLink ? new URL(res.nextLink).searchParams.get('cursor') : null
} while (cursor)
const existingHosts = new Set(urMonitors.map(m => hostnameOf(m.url)).filter(Boolean))
console.log(`UptimeRobot 监控：${urMonitors.length} 个`)

// 5. 差集：需要新建监控
const missing = desired.filter(h => !existingHosts.has(h))
console.log(`\n需要新增监控：${missing.length} 个`)
for (const host of missing)
  console.log(`  - https://${host}  # ${descriptions[host]}`)

if (missing.length && !UR_WRITE_KEY) {
  console.warn(`\n当前 UR_WRITE_API_KEY 未提供（或只读 Key 无写权限），跳过自动创建。`)
  console.warn('在 UptimeRobot 手动添加，或提供 Main API Key 后重跑本脚本。')
}

if (!DRY_RUN && missing.length) {
  for (const host of missing) {
    try {
      const res = await ur('/monitors', {
        method: 'POST',
        body: JSON.stringify({ type: 'HTTP', url: `https://${host}`, friendlyName: host, interval: 300, timeout: 30, followRedirections: true }),
      })
      console.log(`[成功] 已创建监控 ${host}（id=${res.data?.id ?? '未知'}）`)
    }
    catch (e) {
      console.warn(`[失败] 创建 ${host} 失败：${e.message}`)
    }
  }
}

// 6. 生成 status 页静态描述 JSON（域名 → 描述；无描述的现有监控留空字符串）
const merged = {}
for (const host of desired)
  merged[host] = descriptions[host]
for (const host of existingHosts) {
  // 已存在的监控（含 apex 域）按描述映射取值，无配置则留空
  if (descriptions[host]) merged[host] = descriptions[host]
  else if (!merged[host]) merged[host] = ''
}
const output = {
  updated_at: new Date().toISOString(),
  source: 'server/data/descriptions.source.json',
  descriptions: merged,
}
mkdirSync(dirname(OUT_FILE), { recursive: true })
writeFileSync(OUT_FILE, `${JSON.stringify(output, null, 2)}\n`)
console.log(`\n静态描述 JSON 已写入：${OUT_FILE}（${Object.keys(merged).length} 条）`)
console.log('完成。')
