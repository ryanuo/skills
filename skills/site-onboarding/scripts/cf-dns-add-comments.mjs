#!/usr/bin/env node
/**
 * Cloudflare DNS 记录批量添加描述（comment）与标签（tags）
 * 数据源：ryanuo.cc.descriptions.json
 * 用法：
 *   CLOUDFLARE_API_TOKEN=xxx node cf-dns-add-comments.mjs            # 正式写入
 *   CLOUDFLARE_API_TOKEN=xxx node cf-dns-add-comments.mjs --dry-run  # 只预览，不写入
 * 说明：
 *   - 幂等：已存在相同 comment/tags 的记录跳过；
 *   - 安全：只 PATCH 已有记录，不会创建或删除任何记录；
 *   - 记录通过 name+type+content 三重匹配，避免误改。
 */
import { readFileSync } from 'node:fs'

const API = 'https://api.cloudflare.com/client/v4'
const TOKEN = process.env.CLOUDFLARE_API_TOKEN
const DRY_RUN = process.argv.includes('--dry-run')
// 数据源路径默认指向本机描述文件，可用 DNS_DESC_FILE 环境变量覆盖
const DATA_FILE = process.env.DNS_DESC_FILE || '/Users/ryanuo/Pictures/DNS/ryanuo.cc.descriptions.json'

if (!TOKEN) {
  console.error('缺少 CLOUDFLARE_API_TOKEN，请先在 https://dash.cloudflare.com/profile/api-tokens 创建 DNS 编辑权限的 Token。')
  process.exit(1)
}

const data = JSON.parse(readFileSync(DATA_FILE, 'utf-8'))
const { zone, records } = data

async function cf(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  })
  const body = await res.json()
  if (!res.ok || body.success === false) {
    const err = new Error(`Cloudflare API ${res.status}: ${JSON.stringify(body.errors || body)}`)
    err.status = res.status
    throw err
  }
  return body
}

// 归一化匹配：去首尾空白、统一双引号、MX 忽略优先级前缀，避免导出格式差异导致漏配
function normalizeContent(content) {
  let c = String(content ?? '').trim().replace(/\s+/g, ' ')
  const stripped = c.replace(/^"|"$/g, '')
  c = stripped.includes(' ') ? stripped.split(' ').slice(1).join(' ') : stripped
  return `"${c}"`
}

function matchKey(r) {
  return `${r.name}|${r.type}|${normalizeContent(r.content)}`
}

console.log(`模式：${DRY_RUN ? 'DRY-RUN（仅预览）' : '正式写入'}`)

// 1. 找到 zone id
const zoneRes = await cf(`/zones?name=${zone}`)
const zoneInfo = zoneRes.result?.[0]
if (!zoneInfo) {
  console.error(`未找到 zone：${zone}（请确认 Token 有该域名的访问权限）`)
  process.exit(1)
}
console.log(`Zone：${zone}（id=${zoneInfo.id}）`)

// 2. 拉取现有记录
const listRes = await cf(`/zones/${zoneInfo.id}/dns_records?per_page=200`)
const existing = new Map(listRes.result.map(r => [matchKey(r), r]))
console.log(`现有 DNS 记录：${listRes.result.length} 条\n`)

// 3. 逐条匹配并写入
let updated = 0, skipped = 0, missing = 0
for (const item of records) {
  const key = matchKey(item)
  const record = existing.get(key)
  if (!record) {
    console.log(`[跳过] 未匹配到现有记录：${item.name} ${item.type} -> ${item.content}`)
    missing++
    continue
  }
  const sameComment = (record.comment || '').trim() === item.comment.trim()
  const sameTags = JSON.stringify(record.tags || []) === JSON.stringify(item.tags || [])
  // 标签因套餐降级未能写入时，comment 已一致即视为完成，重跑幂等跳过
  if (sameComment && (sameTags || (record.tags || []).length === 0)) {
    console.log(`[跳过] 描述已一致：${item.name} —— ${item.comment}`)
    skipped++
    continue
  }
  if (DRY_RUN) {
    console.log(`[预览] ${item.name} ${item.type}：comment="${item.comment}" tags=${JSON.stringify(item.tags)}（当前 comment="${record.comment || ''}" tags=${JSON.stringify(record.tags || [])}）`)
    continue
  }
  // 标签是付费功能：账号无标签配额时（9300）自动降级为仅写 comment
  let patch
  try {
    patch = await cf(`/zones/${zoneInfo.id}/dns_records/${record.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ comment: item.comment, tags: item.tags }),
    })
  }
  catch (err) {
    if (err.status === 400 && err.message.includes('9300')) {
      console.warn(`[降级] ${item.name} ${item.type}：当前套餐不支持 DNS 标签，仅写入 comment`)
      patch = await cf(`/zones/${zoneInfo.id}/dns_records/${record.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ comment: item.comment }),
      })
    }
    else {
      throw err
    }
  }
  if (patch.success) {
    updated++
    console.log(`[成功] ${item.name} ${item.type}：已写入 "${item.comment}"`)
  }
}

console.log(`\n完成：成功 ${updated}，跳过 ${skipped}，未匹配 ${missing}（dry-run 时成功数为预览数）`)
