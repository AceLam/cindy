# 用 Host 网页连接另一台 Cindy

这条分支给独立运行的 Host 增加了远端设备模式。用原来的方式配对浏览器、登录账号，登录后选择一台电脑。任务、对话、项目文件和终端都来自选中的电脑。网页没有 Host 本地任务入口。

## 启用

需要使用本分支的 Host 和网页资源。原来的 Cindy 桌面端可继续使用，无需安装此分支。

用本分支打包的 Host 时，在启动服务的环境中设置 `CINDY_HOST_WEB_DEVICE_LINK=1`。以下示例假定 `HOST_CLI` 指向该版本的 `cindy-host` 可执行文件。已有独立 Host 的用户沿用原来的数据目录即可。新建目录时可参考 [Host 账号和密钥环准备](first-reply.md)。

```sh
export CINDY_HOST_DATA_DIR="$HOME/.local/share/cindy-server-profile"
CINDY_HOST_WEB_DEVICE_LINK=1 "$HOST_CLI" serve
```

服务启动后，在同一用户的另一个终端设置相同的 `HOST_CLI` 和 `CINDY_HOST_DATA_DIR`，运行以下命令打开配对页。

```sh
"$HOST_CLI" open
```

登录和目标 Cindy 相同的账号，使用相同区域。如果 Host 尚未启用 Agent-Net，登录后运行以下命令并刷新网页。新设备需要批准时，按账号的正常加入流程完成批准。

```sh
"$HOST_CLI" remote agent-net-on
"$HOST_CLI" remote status
```

在目标电脑的 Cindy 里启用 Agent-Net 和远程控制。终端和远程桌面还取决于该设备允许的能力。Host 本身可以关闭被控开关。不要和正在运行的桌面端共用一个配置目录。委托给守护进程接管网络连接的 Host 暂不支持此模式。

### 从源码运行

在仓库根目录按项目要求准备 Node、pnpm、Git LFS 和本机依赖。使用已拉取 LFS 资源的工作区。下面的命令准备 Agent-Net 运行文件和原有的登录、终端、桌面查看器等页面。开发时已有对应产物可跳过相应构建。

```sh
pnpm install --frozen-lockfile
pnpm --filter @cindy/agent-net prepare-core
pnpm --filter desktop exec vite build --config vite.renderer.config.ts
export CINDY_HOST_DATA_DIR="$HOME/.local/share/cindy-server-profile"
export CINDY_HOST_REGION=global
CINDY_HOST_WEB_DEVICE_LINK=1 pnpm start-host serve
```

中国区账号将区域设为 `cn`，并使用匹配的区域配置。在使用相同数据目录和区域的另一个终端运行 `pnpm host:open`。源码版的控制命令为 `pnpm start-host remote agent-net-on` 和 `pnpm start-host remote status`。

## 用法和断线处理

- 登录后只显示同账号其他电脑。点选在线且已授权的电脑，进入该设备的工作区。每个标签页同一时间只连接一台设备。
- “任务”可以查找进行中或已归档的任务，查看对话、发送文字、停止当前执行或用远端的模型和项目新建任务。消息以设备返回的记录为准，每页最多 50 条。可以向前翻页、向后翻页或回到最新。页面不会把远端对话另存为 Host 任务。
- “文件”从目标设备的项目开始，支持浏览、创建文件或文件夹、读写和下载文本。保存前重新读取文件并比对路径、修改时间和内容，保存后再次读取核对。两次请求之间仍有并发修改的可能。被截断或无法完整解码的内容只供查看。
- 主动点击“终端”或“远程桌面”后，网页才会在单独标签页加载对应的 Cindy 界面。浏览器需要允许新标签页。终端命令由目标电脑运行。远程桌面受目标系统权限、网络和浏览器媒体支持限制。
- 短暂断网时保留当前页面和草稿，暂停操作，按 1、2、4、8、16、30 秒的间隔重试，之后最长每 30 秒一次。可点击“立即重试”。连接恢复后重新验证原设备，重新订阅，读取远端现状。文件草稿遇到远端改动时会提示冲突。独立的终端和远程桌面会话可能需要重新打开。
- 发送或保存时断线，设备可能已经执行操作。网页不会自动重发消息、重写文件或重放终端输入，请先核对远端结果。切换设备、撤销访问或退出账号会清除当前工作区，包括未保存的草稿。已经送到设备的任务仍可能继续运行。

## 访问范围

仅限个人可信浏览器使用。原有的回环地址、浏览器配对、账号检查、同源限制和目标设备授权仍然有效。不要把服务端口、浏览器配对信息或令牌公开。跨机器访问时使用受保护的本机端口转发。

开启后，已配对浏览器可通过 Host 调用所选设备开放的通用 Device Link 操作，包括有写入效果的操作。对支持的远程技能变更，Host 核对实时操作标识后直接确认，不会再弹出本机确认窗口。请把已配对浏览器视为具备远端命令行权限。网页不会获得任意 Host 本地 IPC、目标设备未开放的系统功能或其他账号的权限。

未设置开关时继续使用原有网页。关闭服务并取消 `CINDY_HOST_WEB_DEVICE_LINK` 后重新启动即可恢复。整个过程不会迁移或删除已有的 Host 或桌面端消息。
