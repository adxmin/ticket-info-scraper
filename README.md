## 共享飞书同步（新增）

多台电脑必须把油猴脚本配置到同一个可访问的同步服务地址和密钥。飞书应用凭据与 SQLite 去重数据库只运行在服务端；不要让每台电脑分别启动服务，否则无法保证跨服务实例不重复。建议把服务部署在内网服务器或受访问控制的云主机上，通过 HTTPS/VPN 暴露，不要把未加密的端口直接开放到公网。

### 服务端准备

1. 安装 Node.js 22.13+（推荐 Node.js 24），在本目录运行 `npm install`。
2. 在飞书开放平台创建企业自建应用，启用电子表格相关权限并发布应用；将应用加入测试表格的协作者，授予可编辑权限。应用凭据只放在服务端环境变量中。
3. 设置环境变量后启动服务：

```powershell
$env:FEISHU_APP_ID = "应用 App ID"
$env:FEISHU_APP_SECRET = "应用 App Secret"
$env:FEISHU_WIKI_NODE_TOKEN = "Wiki 链接中的节点 Token"
$env:FEISHU_SHEET_TITLE = "明细登记表"
$env:SYNC_API_KEY = "至少 24 位的随机密钥"
$env:SYNC_DB_PATH = "D:\ticket-sync\ticket-sync.sqlite"
$env:HOST = "0.0.0.0"
$env:PORT = "8787"
npm run start:sync
```

服务需要长期运行，并确保 `SYNC_DB_PATH` 位于持久化磁盘。只运行一个服务实例；数据库文件不要放在临时目录或多台服务器各自的本地磁盘。健康检查地址为 `/health`。

### 油猴端配置

1. 各电脑安装更新后的 `工单信息获取.user.js`（v4.83）。
2. 在脚本设置中填写同一个服务地址（例如 `https://sync.example.com`）和与 `SYNC_API_KEY` 完全相同的同步密钥。
3. 抓取已完结工单后点击「同步飞书」。同一天同一工单号已存在时会跳过，并显示新增与重复跳过数量。不同日期的同一工单允许作为新记录。

目标工作表第一行需包含：`日期`、`工单号`、`是否接通`、`解决方案`、`问题类型`、`是否解决`、`是否软件问题`、`预测时间`、`名字`、`派单人`、`备注`。图片同步时需另有连续命名的 `图片1`、`图片2` 等列。确认应用已获表格编辑权限。服务端最多扫描 20,000 行，达到上限会停止而不会继续写入，以避免覆盖。

同步采用“先在 SQLite 预留记录，再按指定行写入表格”的方式；并发客户端请求在共享服务中排队，唯一键为日期和工单号，写入响应异常时下次同步会恢复到预留行。

---
# 工单信息获取工具

从 [planet.zhuanspirit.com](https://planet.zhuanspirit.com/#/home/todayWork) 抓取当日工单数据，支持两种模式：

- **油猴脚本** (v2.0)：浏览器内直接使用，双标签页切换（待处理/已完结）
- **Node.js 脚本** (v3.1)：命令行批量抓取已完结工单，支持多账号

支持多账号，每个账号独立登录、独立保存。

## 油猴脚本 (v2.0)

### 安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/) 浏览器扩展
2. 点击 Tampermonkey 图标 → 添加新脚本
3. 将 `工单信息获取.user.js` 全部内容粘贴进去，保存 (Ctrl+S)
4. 打开 planet.zhuanspirit.com，右下角出现蓝色浮动按钮

### 使用

1. 点击浮动按钮打开面板
2. **待处理工单** 标签页（默认）：工单号、追加说明、节点倒计时
   - 倒计时颜色：红色=已超时，橙色=不足1小时
3. **已完结工单** 标签页：工单ID、解决方法
4. 点击「刷新」重新抓取当前标签页数据
5. 支持「复制」「CSV」「JSON」导出

### 原理

脚本拦截 `searchTicket` API 请求，捕获请求参数。点击抓取时修改参数（status=2 或 3）直接调用 API。

## 工作原理

v3.1 采用 **API 响应拦截** 方式，不再逐页抓取 DOM：

1. 启动 Edge 浏览器（持久化 Cookie），打开今日工作页面
2. 拦截 `searchTicket` API 的请求和响应
3. 点击「已结案」筛选按钮，触发带 `status=3` 过滤的 API 调用
4. 直接从 API JSON 响应中提取 `ticketId` 和 `fieldContents`（解决方法）
5. 按 `endTime` 客户端过滤当日工单，支持自动分页拉取
6. 无需逐个打开工单详情页，整轮抓取约 8 秒完成

如果点击筛选未触发新 API 调用，会自动降级为直接 `fetch` 调用 API。

## v3.1 更新内容

修复了 v3.0 中导致数据不准确的四个问题：

1. **按 `endTime` 过滤当日工单** — 之前检查的是 `createTime`，导致前天创建、今天完结的工单被遗漏。现在检查 `endTime`（实际完结时间）。
2. **使用本地时区** — 之前用 UTC `toISOString` 生成日期，凌晨 0-8 点会漏抓。改用 `Asia/Shanghai` 时区的 `YYYY-MM-DD`。
3. **API 响应按当日过滤** — 之前解析响应时 `filterToday=false`，会把多天数据全部收入。改为 `true`，只保留当日完结的工单。
4. **分页参数保持数字类型** — 之前 `setPage` 把 `pageNum` 和 `status` 转成了字符串，导致 API 返回异常。修复为保留数字类型。

## 前提条件

- Node.js 18+ (已安装 v24)
- Microsoft Edge 浏览器 (Windows 自带)
- Playwright (已安装)

## 快速开始

### 1. 首次登录 (每个账号只需一次)

```powershell
node scraper.js --account zhouqingyi
```

会打开 Edge 浏览器，手动登录后回到终端按 Enter。

### 2. 后续抓取 (无需再登录)

```powershell
node scraper.js --account zhouqingyi --headless
```

登录状态保存在 `profiles/zhouqingyi/` 目录中，下次自动复用。

### 3. 批量抓取多个账号

`run_all.ps1` 默认账号为 `zhouqingyi`，可直接运行：

```powershell
# 默认账号 (zhouqingyi)
.\run_all.ps1 -Headless

# 指定多个账号
.\run_all.ps1 -Accounts "zhouqingyi","user2" -Headless
```

## 命令行参数

| 参数 | 说明 | 示例 |
|------|------|------|
| `--account <名称>` | 账号名 | `--account zhouqingyi` |
| `--headless` | 无头模式 (登录后可用) | `--headless` |
| `--max <N>` | 限制抓取条数 | `--max 5` |
| `--debug` | 保存API响应 | `--debug` |

## 输出文件

结果保存在 `output/` 目录：

```
output/
  zhouqingyi_2026-09-05.json    # JSON 格式
  zhouqingyi_2026-09-05.csv     # CSV 格式 (Excel 可直接打开)
```

CSV 列：`工单ID, 解决方法`

## 多账号原理

每个 `--account` 对应一个独立的浏览器配置文件 (`profiles/<账号名>/`)，
各自保存登录 Cookie，互不干扰。不同账号看到的是各自处理的工单。

## 目录结构

```
工单信息获取/
  工单信息获取.user.js  # 油猴脚本 (v2.0，双标签页)
  scraper.js          # 主程序 (v3.1 API模式)
  run_all.ps1         # 批量运行脚本
  package.json
  node_modules/       # Playwright 依赖
  profiles/           # 浏览器配置 (登录状态)
    zhouqingyi/
  output/             # 抓取结果
    zhouqingyi_2026-09-05.json
    zhouqingyi_2026-09-05.csv
```

## 常见问题

**Q: 首次运行提示"未登录"？**
A: 不要加 `--headless`，需要打开浏览器手动登录。登录后按 Enter 继续。

**Q: 登录过期了怎么办？**
A: 删除 `profiles/<账号名>/` 目录，重新运行首次登录命令。

**Q: 抓取结果为空？**
A: 加 `--debug` 参数运行，检查 `output/api_debug_*.json` 中的 API 响应。

**Q: Chrome 浏览器可以用吗？**
A: 可以，把 `scraper.js` 中的 `channel: 'msedge'` 改为 `channel: 'chrome'`。
