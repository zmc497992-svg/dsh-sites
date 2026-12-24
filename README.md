# dsh-sites

DeepSeek Harness（DSH）的本地网页预览与批注修改插件。

在右侧「站点」面板中新建、打开或导入本地网站，实时预览 HTML / Vite 项目、本机开发服务和远程网页；可对页面元素添加批注并生成修改草稿交给 AI 修改源文件。

## 功能

- 新建网站，或打开工作区内的 HTML 文件、项目目录、ZIP 和 `http://localhost:port/` 本地服务
- 支持远程 `http://` / `https://` 网页预览（拒绝 `file:`、`javascript:`、带账号密码的 URL）
- Vite 项目预览前需显式确认，才会运行项目构建配置
- 文件变更通过 SSE 推送自动刷新预览，无需轮询
- 批注模式：点选页面元素、在预览右上角浮层填写修改要求，生成草稿放入对话，由 AI 修改源文件
- 欢迎页展示「最近打开」与「工作区网页」；支持移除最近记录、删除工作区 HTML 文件（确认后执行）
- ZIP 导入不限输入大小，保留路径安全、CRC、符号链接与解压展开上限保护
- 回复底部 Website 卡片，点击后在右侧打开站点预览
- 会话重启后自动恢复当前会话，预览宽度可切换，支持全屏与外置浏览器打开

## 安装

构建产物在压缩包根目录：`index.js`、`client.js`、`cordis.patch.yml`、`package.json`。

1. 在 DeepSeek Harness 中启用插件（或在 DSH profile 中安装本包）后重启 DSH：
   ```bash
   dsh plugin --profile desktop add ./dsh-sites-0.7.5.tgz
   ```
2. 重启 DeepSeek Harness。
3. 打开右侧栏，在站点页新建或选择网站。

需要 DeepSeek Harness `^0.3.0-rc.4`。

## 使用

### 预览网站

在欢迎页输入工作区内的相对路径（如 `demo.html`、`my-site/web`）、本地服务地址（`http://127.0.0.1:8080/`）或外部链接，点击「打开项目」；也可以拖入 ZIP，或直接点击「最近打开」「工作区网页」中的条目。

### 批注并修改

1. 打开由插件托管的 HTML / Vite 预览。
2. 切到「批注」标签，点选页面中需要修改的元素。
3. 在预览右上角浮层填写修改要求并「添加批注」。
4. 点击「放入对话草稿」，检查后发送；AI 会按批注修改工作区源文件并列出修改项。

### 工作区文件

- 「最近打开」右侧 `×` 只移除历史记录。
- 「工作区网页」右侧 `×` 在确认后删除对应 `.html/.htm` 文件；仅允许工作区内普通网页文件。
- 删除正在预览的页面时需先返回站点列表。

## 开发

需要 Node.js 24。

```bash
npm install
npm run check       # TypeScript 类型检查
npm test            # 单元测试
npm run build       # 构建 index.js / client.js
npm pack            # 生成 npm tgz
```

测试脚本：

- `node scripts/browser.mjs`：Edge UI 回归（预览、批注、远程预览、删除、自动刷新）
- `node scripts/cards.mjs`：Website 卡片回归
- `node scripts/test-package.mjs`：隔离 DSH 环境验证

## 目录

```
src/
  index.ts           Host 入口与 RPC 路由
  host/              预览服务、ZIP 导入、本地/远程 URL、会话状态
  client/            站点面板、Website 卡片、会话面板逻辑与样式
  preview/bridge.ts  批注点选桥接脚本
scripts/             构建与浏览器回归脚本
tests/               单元测试
```

## 安全说明

- 预览服务仅监听 `127.0.0.1` 随机端口，校验 Host，禁止 Service-Worker。
- Vite 构建会运行项目配置，因此首次打开 Vite 项目需要确认。
- 远程网页以 iframe 直接加载，部分站点可能通过 `X-Frame-Options` 或 CSP 禁止嵌入。
- 批注草稿包含提示词注入防护声明；草稿不会自动发送。

## License

MIT
