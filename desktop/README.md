# paboot-desktop

paboot 的桌面客户端：Electron（主进程 + preload）+ React/Vite 渲染层。
它就是 daemon 的另一个瘦客户端——复用同一份协议与设计 token，不改变 daemon 的独立性。

桌面端内置「内阁」：工作区级的组阁、多轮会议与方案实现入口；协议与编排见
[../daemon/docs/panels.md](../daemon/docs/panels.md)。

设计文档：UI 设计见 [../docs/ui/desktop/design.md](../docs/ui/desktop/design.md)（已入库）；
技术方案见 `docs/local/electron_desktop_plan.md`（本机私有，未入库）。

内置皮肤（整套配色 + 可选氛围特效，可切换，默认「品牌」）：看 [docs/skins.md](docs/skins.md)——加一套皮肤只改几行代码。

## 运行

```bash
pnpm install          # 首次；会下载 Electron 二进制（约 100MB）
pnpm dev              # 起主进程 + 渲染层（HMR）
pnpm build            # 产出 out/{main,preload,renderer}
pnpm dist             # build + 打包当前平台安装包到 release/
pnpm dist:dir         # 只产出 release/<平台>-unpacked/，不打安装包（验证用）
pnpm typecheck        # 三份 tsconfig 都要过
pnpm test             # vitest：纯逻辑与守护测试
pnpm clean            # 删 out/ + release/
pnpm clean:all        # 再删 node_modules/（之后必须 pnpm install）
pnpm clean:cache      # 删全局 Electron 下载缓存（见下，影响别的项目）
```

三个命令分开是有意的，影响范围依次变大：

- `clean` 只删构建产物，**随时可跑**，不需要重新装依赖——日常最常用的就是这个。
- `clean:all` 连 `node_modules` 一起删，退回到刚 clone 的状态。跑完**必须先 `pnpm install`**，
  否则 `pnpm dev` 会再报一次 `Electron uninstall`（二进制没了）。重装很快：实测 **1.3 秒**
  （依赖都在 pnpm store 里，`postinstall` 会自己把 Electron 二进制装回来）。
- `clean:cache` 删的是 `~/.cache/electron` 和 `~/.cache/electron-builder`——**这是全机的**，
  同机器上别的 Electron 项目也会被清，下次打包要重新下 ~120MB，所以单独一条、不并进前两个。

`dev` / `build` 前会自动用 daemon **自己的** tsc 编译一次 daemon：协议类型走
`@noresign/paboot/protocol` 子路径导出，指向 **daemon 的 `dist/types/api.d.ts`**，
源码树里没有这个文件——不先编译 daemon，三份构建都会解析失败。
（直接调 `tsc` 而不是 `pnpm -C ../daemon build`：daemon 的 `packageManager`
锁在 pnpm 10，本机 corepack 跑的是 11，会直接报版本不匹配。）

## Windows

- 安装 Node >= 24.9。**Git for Windows 只在需要时安装**：Claude Code 的 Bash
  工具依赖它，命令类定时任务想在 Windows 上跑 POSIX 语法也需要它。
- 命令任务和环境捕获**默认走 `cmd.exe`**；只有显式设置
  `CLAUDE_CODE_GIT_BASH_PATH` 才使用 Git Bash（装了 Git 不会自动启用）。
- 本机 daemon 由应用内置（`extraResources`），启动时用 Electron 充当 Node，
  不需要另装 daemon。
- 「停止本机 daemon」在 Windows 上先走 HTTP 优雅停机
  （`POST /api/system/shutdown`），失败才 `taskkill /T /F`。
- 本机 PATH 由应用环境继承；若 CLI 只写在 Git Bash 的 rc 文件里，设置
  `CLAUDE_CODE_GIT_BASH_PATH` 后应用会通过 Git Bash 捕获登录环境。

更多平台差异见 [../daemon/docs/windows.md](../daemon/docs/windows.md)。

> Linux 虚拟机 / 远程桌面 / 没有可用 GL 驱动时，Chromium 的 GPU 进程会刷
> `Could not create a backing OpenGL context` 并退出。这是环境问题，通常应用会自动回退到
> 软件渲染；若窗口空白或日志碍事，用 `PABOOT_DISABLE_GPU=1 pnpm dev`（打包版加同样环境变量）
> 关闭硬件加速。

## 打包

配置在 `electron-builder.yml`：linux `AppImage`+`deb`、mac `dmg`+`zip`、win `nsis`。
产物落到 `release/`，命名 `paboot-<version>-<arch>.<ext>`。

```bash
pnpm dist          # 当前平台
pnpm dist:dir      # 只产出 release/<平台>-unpacked/，不打安装包（验证用）
pnpm dist:linux    # Linux：AppImage + deb
pnpm dist:mac      # macOS：dmg + zip（只能在 macOS 上打）
pnpm dist:windows  # Windows：nsis（在 Linux 上打需要 wine）
```

> ⚠️ **别直接跑 `pnpm exec electron-builder`**：daemon 的编译与打包都在 `prebuild` 里
> （`pnpm build` 会触发），绕过去就会把一个**过时或不存在**的 daemon 装进包里。
> 一律走上面这几个 `pnpm dist*`。

## 结构

```
src/shared/   主/渲染两侧共用：契约（type-only）、IPC 类型、路由、纯逻辑（SSE 解析 / 重连 /
              错误文案 / 格式化 / runtime 身份）
src/main/     连接与发现、daemon 代理、流式（RunStreamer + delta 合并）、窗口与自定义 scheme、
              托盘与系统通知、关窗行为
src/preload/  零依赖 contextBridge（tests/preload-sandbox.test.ts 钉死）
src/renderer/ zustand store + 纯 reducer + React UI
tests/        跨进程守护测试（preload 依赖、协议纯度）
```
