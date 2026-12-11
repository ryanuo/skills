# site-onboarding · 新站点上线登记

为新增网站 / 子域名做一站式上线登记：DNS → Vercel 部署 → UptimeRobot 监控 → 作品集，一条流程串完。

## 什么时候用

用户说“把 xxx 加进去”“给这个域名上监控并挂到作品集”等，需要把一个新站点完整登记上线时。

## 全流程（按序执行）

1. **加 DNS**：在 Cloudflare 给子域名加记录，写入描述（comment）。
2. **部署 Vercel**：网页项目部署到 Vercel，**CNAME 必须关闭代理（proxied=false）**。
3. **加监控**：在 UptimeRobot 为该域名建监控。
4. **登记作品集**：写入 `Oubuild/.github` 的 `profile/data.yaml`。
   - **登记前强制检查 `og:image`**：没有就先到对应仓库补 OG 图、部署生效后再登记。
   - **纯服务器 / 非网页**：跳过作品集登记，只做前面几步。

## 使用步骤

1. 准备好三个凭证（从 status 仓库 `.env` 读取，或直接 export）：
   - `CLOUDFLARE_API_TOKEN`、`UR_API_KEY`（只读）、`UR_WRITE_API_KEY`（建监控用）
2. **加 DNS**：编辑描述源文件，加一条记录，然后：
   ```bash
   cd skills/site-onboarding/scripts
   CLOUDFLARE_API_TOKEN=xxx node cf-dns-add-comments.mjs --dry-run
   CLOUDFLARE_API_TOKEN=xxx node cf-dns-add-comments.mjs
   ```
3. **部署 + 加监控**：
   ```bash
   CLOUDFLARE_API_TOKEN=xxx UR_API_KEY=xxx UR_WRITE_API_KEY=xxx \
     node sync-monitors.mjs --dry-run
   CLOUDFLARE_API_TOKEN=xxx UR_API_KEY=xxx UR_WRITE_API_KEY=xxx \
     node sync-monitors.mjs
   ```
4. **登记作品集**：先 `curl -sL https://<子域名>/ | rg og:image`，有就加条目，没有先补 OG 图。

## 脚本说明

| 脚本 | 作用 |
| --- | --- |
| `cf-dns-add-comments.mjs` | Cloudflare DNS 描述写入，幂等，只 PATCH 不增删 |
| `sync-monitors.mjs` | DNS 子域名 → UptimeRobot 建监控 → 生成描述 JSON |
| `descriptions.source.example.json` | 描述源文件模板，人工维护 |

## 规则要点

- 描述按「域名 + 托管平台」推断，**标注为推断，勿当官方说明**。
- Vercel 托管的 CNAME 一律 `proxied=false`。
- 内网 / 隧道类子域名不建公网监控（`board.ryanuo.cc` 已排除）。
- 作品集登记以网页有 `og:image` 为前提；非网页跳过。
- 任何一步失败都停下报告，不要带病进入下一步。
