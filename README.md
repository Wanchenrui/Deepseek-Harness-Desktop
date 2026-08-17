# DeepSeek Harness Power Desktop

中文 · [English](README.en.md)

基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 官方 Web UI 的 Electron 桌面壳。

本分支是在 ChisaAlter 桌面版基础上构建的功率软件开发桌面：默认集成可扩展的「功率工作台」，同时加固 Web 渲染器、IPC、固定 profile、进程清理与下载权限边界。完整边界见 [SECURITY.md](SECURITY.md)。

不重做聊天界面：Electron 只负责窗口、托盘、工作区、API Key 和启动编排，并始终以 `dsh --profile power` 启动官方 Web UI。第三方思考强度、识图模型兜底、主题和背景图这类地方补了一点。深度 GUI 爱好者，欢迎各种需求、建议和 PR。

<p align="center">
  <img src="assets/screenshot-home.png" alt="DeepSeek Harness Power Desktop" width="920" />
</p>
目前已开发功能：
1.支持第三方模型设置思考强度。
2.支持配置专门的识图模型，可以在主模型不能识图的时候（对就是你DeepSeek），调用识图模型来进行识图。
3.支持自定义主题和背景图：浅/深两套色、毛玻璃、像素化、玻璃透明度都可以调。
4.支持只读插件目录：浏览 GitHub [`dsh-plugin`](https://github.com/topics/dsh-plugin) 话题并按分类筛选；Power 产品不提供插件安装 / 卸载。
5.支持功率软件工作台：会话概况、功率域导航、验证阶梯和安全边界分区均通过 Slot 插件扩展，不把设备写操作放进 UI。

也欢迎有需求的朋友来提需求，或者提 PR。





## 特性

- **无边框窗口 + 自绘标题栏**：可以拖动、双击最大化，最小化 / 最大化 / 关闭按钮齐全，标题栏背景跟随主题
- **自动启动 Harness**：启动时检测 `127.0.0.1:3080`；只有 PID、命令行和监听端口都与桌面记录吻合时才清理自有残留，其他程序占用时自动跳到空闲端口
- **三重启动链**：优先跑 `vendor/deepseek-harness` 构建产物 → 本机 `dsh` → `npx @deepseek-ai/dsh`；三条路径均固定启动 `power` profile
- **工作区自动注册**：启动时通过 RPC 把规范工作区目录注册进 Harness，不用手动建；工作区若与随附/源码安装根相等、包含它或被它包含，会在创建目录和启动 Harness 前被拒绝
- **设置就是 Harness 设置**（`Ctrl+,`）：模型、固定插件配置、关于和检测更新都在官方设置里
- **托盘常驻**：显示窗口、设置、重启 Harness、退出
- **自动更新**：有新版本时设置按钮旁出现绿色"有新版本"按钮，点击即可在线更新；设置 → 关于里也可手动检查 GitHub Releases
- **API Key 独立存放**：`config.json` 与 `credentials.json` 分开，Key 仅注入 dsh 进程；Web UI 只能看到“是否已配置”，不能读取原值
- **第三方思考强度**：自定义 / 第三方模型可勾 Low / Medium / High / Very High / Extreme，输入栏里就能切推理等级
- **识图模型兜底**：主模型（比如 DeepSeek）不支持图片时，先由专门的识图模型看图，再把描述交给主模型
- **主题与背景图**：设置 → 外观里选内置主题或自己做一套；可铺背景图，毛玻璃、像素化、玻璃透明度都能调
- **只读插件目录**：在设置 → 插件 →「插件市场」里，和插件配置、插件列表并排。菜单 / 托盘 / 标题栏 / `Ctrl+Shift+M` 会打开这一页。目录只浏览 GitHub [`dsh-plugin`](https://github.com/topics/dsh-plugin) 话题；预加载层不暴露安装 / 卸载方法，IPC 端也固定拒绝这两类请求。

### 第三方思考强度

设置 → 模型 → 编辑自定义提供方，给模型勾上思考强度。保存后，输入栏的模型菜单会出现「推理等级」。

<p align="center">
  <img src="assets/screenshot-thinking-settings.png" alt="设置里为第三方模型勾选思考强度" width="920" />
</p>

<p align="center">
  <img src="assets/screenshot-thinking-chat.png" alt="输入栏选择推理等级" width="920" />
</p>

### 识图模型

设置 → 模型 → 识图模型，选一个支持图片输入的模型。主模型不能识图时，会先调用它识别图片内容，再把描述交给主模型。

<p align="center">
  <img src="assets/screenshot-vision-settings.png" alt="设置里配置识图模型" width="920" />
</p>

<p align="center">
  <img src="assets/screenshot-vision-chat.png" alt="主模型不能识图时由识图模型先看图" width="920" />
</p>

### 主题与背景

设置 → 外观。浅色 / 深色 / 跟随系统分开选；主题库里每张卡都有浅、深两半，点哪半用哪半。可以创建、复制、编辑、导入导出自己的主题，强调色会铺到发送按钮、用户气泡和侧栏选中项。

背景图铺在整个界面后面，设好之后可以调毛玻璃、像素化和玻璃透明度：数值越低，侧栏、对话框和输入框越通透。

<p align="center">
  <img src="assets/screenshot-theme-library.png" alt="外观页的主题库：内置主题和自定义主题" width="920" />
</p>

<p align="center">
  <img src="assets/screenshot-theme-wallpaper-settings.png" alt="背景图、毛玻璃、像素化和玻璃透明度" width="920" />
</p>

<p align="center">
  <img src="assets/screenshot-theme-wallpaper-chat.png" alt="铺了背景图之后的对话界面" width="920" />
</p>

## 安装

只想用的话，去 [Releases](https://github.com/Wanchenrui/Deepseek-Harness-Desktop/releases) 下载最新的 NSIS 安装包（`DeepSeek-Harness-Power-Desktop-Setup-x.y.z.exe`），装完不需要本机 Node 环境。

目前只提供 Windows x64 安装包；macOS / Linux 请从源码运行，官方打包暂未提供。

## 从源码跑

Windows 10+，Node 22.19+ / 24+，pnpm 11。

```powershell
git clone https://github.com/Wanchenrui/Deepseek-Harness-Desktop.git
cd Deepseek-Harness-Desktop
npm install
npm run setup:harness
npm start
```

Harness 源码已随仓库自带（`vendor/deepseek-harness`），第一次 `setup:harness` 装依赖并完整构建，比较慢；之后 `npm start` 就行。本机没有 Electron 的话，把 `ELECTRON_PATH` 指到 `electron.exe`。

### 日常使用

| 操作 | 方式 |
| --- | --- |
| 设置 | `Ctrl+,` 或托盘菜单 |
| 插件市场 | 设置 → 插件 →「插件市场」；`Ctrl+Shift+M`、托盘或标题栏也会打开这一页 |
| 重启 Harness | `Ctrl+Shift+R` |
| 重新加载界面 | `Ctrl+R` |
| 开发者工具 | `Ctrl+Shift+I` |
| 关闭窗口 | 默认最小化到托盘（可在设置里改） |

## 工作原理

官方源码固定在 `vendor/deepseek-harness`，启动时运行 `dsh --profile power --host 127.0.0.1 --port 3080`。集成源码、本机 `dsh` 与 `npx` 三条启动路径使用同一固定 profile；开发环境默认使用 Documents 下的独立工作区。在创建目录、提取运行时、spawn 或 RPC 注册之前，Desktop 会规范解析工作区，并拒绝它与源码树、随附 Harness、打包 resources 或提取运行时在任一方向上重叠。服务就绪后窗口加载 Web UI，并注册同一条已经验证的规范路径。

第三方 / 自定义供应商走 pi-ai 适配。模型上可以勾思考强度（low / medium / high / xhigh / max），写进 `reasoningEfforts`，输入栏里就能选。主模型不支持图片时，可指定识图模型先看图再交给主模型。外观页的主题家族、背景图和玻璃透明度写在 `$DSH_HOME/settings.yaml` 的 `ui-theme` 分节。官方默认体验基本不动，只在这类地方补了一点。

改界面就改 `vendor/deepseek-harness`，那个目录里 `pnpm run build`，再重启桌面端。Harness 还是开发者预览，随时可能变。

### 二次开发与上游同步

`vendor/deepseek-harness` 是 [git subtree](https://git-scm.com/book/en/v2/Git-Tools-Advanced-Merging#_subtree_merge)：

- **二次开发**：直接改 `vendor/deepseek-harness` 里的文件，和本仓库其他代码一起正常提交即可，不需要维护补丁文件。
- **拉取官方更新**：`npm run sync:harness`（等价于 `git subtree pull --squash`）。git 会做三方合并——上游改动和本地定制自动融合，只有双方改了同一处才需要手动解决冲突，解决后 `git add` + `git commit` 完成合并。同步后跑 `npm run setup:harness` 重新构建。
- **查看本地定制**：`git log --oneline -- vendor/deepseek-harness` 里非 `Sync/Squashed` 的提交就是二次开发历史；每次上游快照的提交信息里都带 `git-subtree-split`（上游 commit SHA），可用来对比。

## 打包与发布

本地打包：

```powershell
npm run dist
```

产物在 `dist/`：NSIS 安装包（`DeepSeek-Harness-Power-Desktop-Setup-x.y.z.exe`）。`afterPack` 会依据冻结的共享锁文件，把仓库内的 Power Desktop 运行时 manifest 物化为注入式、hoisted 的生产依赖树；闭包只能由当前打包进程在系统临时目录中新建，`DSH_DEPLOY_DIR` 等外部闭包注入会被拒绝。组装前后会以精确字节核对当前 manifest、共享锁文件、CLI 与 Web 构建产物；缺少根 peer、存在未处理的生命周期脚本、虚拟 store 包条目或文件系统链接时也会直接失败，同时冲突版本仍保留在嵌套 `node_modules` 中。随后它会叠加已构建的 CLI 与 Web 前端，为完整运行时文件树写入不含内容哈希的路径/大小清单，显式校验当前平台的 ripgrep 可执行包，再把运行时归档为单个 tar，并随附 Node.js 与 pnpm，因此安装后不依赖本机 Node 环境。打包后的启动过程只接受这个随附的 Node 可执行文件；旧 `config.nodeBin` 会被忽略，随附文件缺失时直接失败。首次启动会把归档解压到版本目录旁的唯一临时目录，验证无链接结构、bundle patch、运行时导出、CLI/Web、全树清单与生产依赖闭包，写入绑定当前安装包随机发布标识的完成标记后再原子发布；同版本重打包、中断或磁盘满都不会让旧闭包或半成品目录被后续启动接受。完整打包要求随附 Harness 中已有 `apps/cli/lib/bin.js` 和 `apps/web/dist/index.html`。

### CI 打包（推荐）

运行时 deploy 与最高压缩级别的安装包构建仍会占用较多磁盘和 CPU。正式发布建议用 GitHub Actions（`.github/workflows/release.yml`）做可重复构建：

- **手动构建**：Actions 页 → Build Windows Installer → Run workflow，安装包在 artifacts 里下载
- **自动发布**：推送 `v*` 标签（如 `v0.1.0`）自动构建并发布 GitHub Release

发布到 GitHub Releases 后，应用内「检查更新」就能发现并下载新版本。

## 微信群

<div>

![Deepseek-Harness-Desktop 交流群](assets/wechat-group.png)

扫码进群，聊用法、踩坑和需求。

</div>

## 社区鸣谢

- [Linux.do](https://linux.do)

## 许可证

[MIT](LICENSE)
