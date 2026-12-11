---
name: site-onboarding
description: "为新增网站/子域名做一站式上线登记：写入 Cloudflare DNS、部署 Vercel（CNAME 关闭代理）、UptimeRobot 加监控、并登记到 Oubuild/.github 作品集。登记作品集前强制检查 og:image，缺失则先到对应仓库补 OG 图再部署；纯服务器类无网页则跳过作品集登记。"
---

# 新站点上线登记工作流（site-onboarding）

当用户要求把一个新网站 / 子域名“加上去”（上线、登记、挂监控、进作品集）时，
按下面这条固定顺序执行，**不要跳步、不要合并**。每一步做完先验证再进下一步。

## 全流程（严格按序）

1. **加 DNS** —— 在 Cloudflare 给该子域名加 DNS 记录。
2. **部署到 Vercel** —— 若是网页项目，确保部署，**且 CNAME 记录必须关闭代理（proxied=false）**。
3. **加监控** —— 在 UptimeRobot 为该域名加监控。
4. **登记作品集** —— 写入 `Oubuild/.github`，但**先查 og:image**：
   - 有 `og:image` → 直接登记。
   - 没有 → 先定位该项目仓库，补 `og:image`（含生成分享图）→ 提交部署 → 线上确认生效 → 再登记作品集。
   - **不是网页（纯服务器 / 内网 / 隧道等）→ 跳过作品集登记**，只做前面步骤。

## 脚本位置（本 skill 自带，自包含）

```
skills/site-onboarding/scripts/
├── cf-dns-add-comments.mjs      # Cloudflare DNS 描述写入（幂等）
├── sync-monitors.mjs            # DNS → UptimeRobot 监控 → 描述 JSON 同步
└── descriptions.source.example.json  # 描述源文件模板（人只改这个）
```

## 环境与凭证

密钥从 status 仓库的 `.env` 读取（`/Users/ryanuo/dev/github/ryanuo/status/.env`），
`sync-monitors.mjs` 已内置无依赖的 `.env` 自动加载器；也可显式 `export`。

| 变量 | 用途 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare DNS 编辑权限 Token |
| `UR_API_KEY` | UptimeRobot 只读 Key（列监控） |
| `UR_WRITE_API_KEY` | UptimeRobot Main Key（建监控，只读会 401） |
| `STATUS_REPO` | status 仓库路径（默认 `/Users/ryanuo/dev/github/ryanuo/status`） |
| `DNS_DESC_FILE` | DNS 描述源文件（默认 `/Users/ryanuo/Pictures/DNS/ryanuo.cc.descriptions.json`） |

## 第 1 步：加 DNS

1. 编辑 DNS 描述源文件（默认 `/Users/ryanuo/Pictures/DNS/ryanuo.cc.descriptions.json`），
   新增一条记录。**仓库内只保留 `name` / `type` / `comment`（描述）；
   `content`（记录值）与 `tags` 可能含隐私或凭证（邮箱、站点验证令牌等），仅存于本机，绝不提交到仓库。**
   描述按「记录名 + 目标托管平台」推断，**标注为推断、可改，勿当官方说明**。
   可参考脱敏模板 `scripts/descriptions.source.example.json`。
2. 内容用 Cloudflare 原生格式：TXT 带字面双引号；MX 的 `content` 不含优先级前缀。
3. 运行描述写入脚本（幂等，只 PATCH 不增删、不建不删记录）：
   ```bash
   cd skills/site-onboarding/scripts
   CLOUDFLARE_API_TOKEN=xxx node cf-dns-add-comments.mjs --dry-run   # 先预览
   CLOUDFLARE_API_TOKEN=xxx node cf-dns-add-comments.mjs             # 正式写入
   ```
4. **Vercel 托管的站点，CNAME 必须 `proxied=false`**（Vercel 需直连其域名，开代理会解析失败）。
   若该记录尚未创建，先用 Cloudflare API 以 `proxied=false` 创建，再补描述。

## 第 2 步：Vercel 部署

- 项目已在 Vercel：推送 git 触发自动部署；否则用 `vercel` 关联并部署。
- 部署后回读线上，确认 `https://<子域名>/` 返回 200 且解析正确。

## 第 3 步：加监控（UptimeRobot）

```bash
cd skills/site-onboarding/scripts
CLOUDFLARE_API_TOKEN=xxx UR_API_KEY=xxx UR_WRITE_API_KEY=xxx \
  node sync-monitors.mjs --dry-run   # 先预览差集
CLOUDFLARE_API_TOKEN=xxx UR_API_KEY=xxx UR_WRITE_API_KEY=xxx \
  node sync-monitors.mjs             # 创建缺失监控并刷新描述 JSON
```

- 脚本筛 `A/AAAA/CNAME` 子域名、跳过内网/隧道类（`board.ryanuo.cc` 在 `EXCLUDED` 中）。
- `UR_WRITE_API_KEY` 缺失或为只读时，只打印需新增清单，不会创建。
- 生成的 `server/data/monitor-descriptions.json` 由 status 页 `/api/status` 读取，按域名匹配注入描述。

## 第 4 步：登记作品集（先看 og:image）

作品集仓库 `Oubuild/.github`，数据在 `profile/data.yaml` 的 `projects` 列表。

**前置检查（强制）**：`curl -sL https://<子域名>/ | rg "og:image"`。

- **有 `og:image`**：直接在 `profile/data.yaml` 新增条目，字段：
  `id / name.zh / name.en / repo / type / status / demo / description.zh / description.en / tags / year / featured / hidden`，提交推送。
- **没有 `og:image`**：
  1. 定位源码仓库（本机 `~/dev/github/` 下找，或按 DNS 目标推断托管平台）。
  2. 生成分享图：用 PIL 画 **1200×630** 的 `public/og-image.png`，配色贴合项目品牌色。
     无 SVG 栅格化工具时用 PIL 直接绘位图，不要依赖 SVG 转换。
  3. 全局 head 注入 OG/Twitter 标签：Nuxt 用 `nuxt.config.ts` 的 `app.head.meta`；
     Vite/Vue 用 `@unhead/vue` 的 `useHead` 放 `App.vue`。`og:image` 指向 `https://<子域名>/og-image.png`。
  4. 构建确认 HTML 输出 `<meta property="og:image">`，提交推送触发部署。
  5. 回读线上确认 `og:image` 标签与图片都 200 生效。
  6. 再登记作品集条目。
- **非网页（纯服务器 / 内网 / 隧道）**：**跳过本步**，不登记作品集，其余照做。

## 验证清单（每步都要过）

- [ ] DNS：线上或 Cloudflare API 确认记录存在，Vercel 托管记录 `proxied=false`。
- [ ] 部署：首页返回 200。
- [ ] 监控：UptimeRobot 列表或 status 页 `/api/status` 能查到该域名。
- [ ] 作品集（仅网页）：线上 `og:image` 标签 + 图片均 200，`data.yaml` 条目已提交。
- [ ] 任何一步失败都要停下报告，不要带病进入下一步。

## 注意事项

- 描述文案基于名称推断，登记前可改。
- **隐私红线**：提交到仓库的描述文件只保留 `name/type/comment`；`content`（记录值，如邮箱、验证令牌）与 `tags` 仅存本机，绝不提交。
- `server/data/monitor-descriptions.json` 是脚本产物，勿手改；人只改 `descriptions.source.json`。
- 提交前确认 git 身份（`git config user.name/email`）。
- GitHub API 未认证会限流；读作品集/仓库优先用 `git clone --depth 1` 而非 API。
