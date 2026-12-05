# macOS 环境准备

以下命令在仓库根目录的 macOS 终端执行。

## 安装依赖、hooks 和检查

Node 安装完成后，优先执行准备脚本。它要求当前终端能找到 `node`、`npm`、`uv` 和 `codex`，
选择已有 Python 3.13，安装 npm 与固件依赖，完成测试、构建和契约检查后生成项目级 hooks：

```sh
cd /Users/larry/Documents/Projects/Willump
bash scripts/prepare-macos.sh
```

脚本不下载 Node 或 Python，不启动 bridge，也不烧录。任一步失败会停止，先处理对应报错再重跑。
脚本成功后，在本项目运行 `codex`，执行 `/hooks`，审核并信任通知定义。
定义审核与信任规则见 [OpenAI Docs](https://learn.chatgpt.com/docs/hooks)。

### 手动执行

也可以分步安装仓库锁定的依赖并检查：

```sh
cd /Users/larry/Documents/Projects/Willump
node --version
npm --version
uv python find 3.13 --no-python-downloads
codex --version
npm ci
npm test
npm run build
npm run test:contract
npm run hooks:install
codex
```

在该交互式 Codex CLI 内执行 `/hooks`，审核并信任本项目通知定义，然后退出 CLI。
项目已受信任、hooks 功能已启用或 `.codex/hooks.json` 存在，都不能代替定义审核。
本次使用项目级安装；更换 Node 路径或移动仓库后重新生成定义，检查旧路径条目。

`test:contract` 当前使用跨平台 Node 脚本，不需要 PowerShell。
Windows 专用测试在 macOS 上可能跳过，记录实际结果，不沿用旧电脑的通过数量。

## 日常 bridge 和真实事件

### willump 快捷命令

在已安装 Homebrew 的 macOS 上，一次安装：

```sh
cd /Users/larry/Documents/Projects/Willump
ln -s "$PWD/scripts/willump" "$(brew --prefix)/bin/willump"
```

Homebrew 的 `bin` 目录须已在终端 PATH 中。本机链接为 `/opt/homebrew/bin/willump`。
以后在任意目录运行：

```sh
willump
```

脚本会定位项目目录，再执行 `npm start`；保持终端运行，按 `Ctrl+C` 停止。
原有的后台健康检查、已运行实例复用和端口检查均沿用。
也可以运行 `willump --check` 检查状态，或 `willump --reset` 释放会话（等同于 `npm run session:reset`）。
若移动项目目录，需重新建立该软链接。

移除快捷命令：

```sh
rm "$(brew --prefix)/bin/willump"
```

### 使用 npm 启动

终端一保持运行：

```sh
cd /Users/larry/Documents/Projects/Willump
npm start
```

终端二在本项目正常运行 `codex`，终端三执行：

```sh
cd /Users/larry/Documents/Projects/Willump
npm run doctor
```

确认 bridge 和 hooks 接收端正常，来源为 `codex-cli-hooks`。在目标 CLI 输入一次只读提问，
再运行 `doctor` 确认接收计数与最近事件变化。状态端口默认监听 `0.0.0.0:8787`，
hooks 端口仅监听 `127.0.0.1:8788`；端口被旧服务占用时，在原终端停止旧服务。

macOS 不支持自动 CLI 进程退出检测，`cliObserver=unsupported` 是当前实现的预期结果。
意外退出或需要更换绑定会话时执行 `npm run session:reset`，再让目标 CLI 发起新活动。
macOS 也不能可靠识别交互 CLI 与 Desktop/app-server/exec；默认会绑定首个有效活动，
必要时用 `AGENT_INDICATOR_HOOK_SESSION_ID` 固定会话。正常 `SessionEnd` 仍可释放绑定。

## 当前已配网设备的构建与烧录

`firmware/stackchan/include/config.local.h` 是当前设备唯一的配置源；本地配置保存 Wi-Fi 凭据和
固定 `.local` 主机名（端口 `8787`），不会提交 Git。

```sh
npm run firmware:upload -- --check
npm run firmware:upload -- --port /dev/cu.usbmodemXXXX
```

统一入口拒绝 DHCP IPv4，烧录后核对串口版本、实际 bridge 地址以及后台 `devices` 数量。
迁移电脑时私下保留设备配置并重建工具缓存，配置和镜像不提交 Git。

## 固件工具与设备接入

准备脚本会创建固件虚拟环境；手动准备时使用以下命令。由 uv 选择已有 Python 3.13，
`--no-python-downloads` 禁止 uv 另行下载 Python：
Python 版本选择说明见 [uv 官方文档](https://docs.astral.sh/uv/concepts/python-versions/)。

```sh
uv --version
STACKCHAN_PYTHON="$(uv python find 3.13 --no-python-downloads)"
uv venv --python "$STACKCHAN_PYTHON" --no-python-downloads .tmp/hardware-venv
uv pip install --python .tmp/hardware-venv/bin/python esptool==5.4.0 platformio==6.2.0 pyserial
export PLATFORMIO_CORE_DIR="$PWD/.tmp/platformio"
.tmp/hardware-venv/bin/python -m platformio run -d firmware/stackchan -e willump-runtime
.tmp/hardware-venv/bin/python -m serial.tools.list_ports -v
```

不要迁移旧 Windows 虚拟环境。PlatformIO 使用项目内 `.tmp/platformio` 缓存；
之后每个执行固件命令的终端都需设置同样的 `PLATFORMIO_CORE_DIR`。
macOS USB 串口通常为 `/dev/cu.usbmodem…` 或 `/dev/cu.usbserial…`，以端口列表为准。

查看局域网地址或本机 `.local` 主机名：

```sh
ipconfig getifaddr en1
scutil --get LocalHostName
```

`BRIDGE_HOST` 使用本机固定的 `.local` 主机名（`LocalHostName` 加 `.local`），不包含 `ws://`、
端口或 `/status`；虚拟网卡地址 `198.18.0.1` 不用于机器人连接。在本地填写 2.4GHz Wi-Fi 凭据；
只有确认设备已保存有效配置时才使用 `USE_SAVED_WIFI=true`。电脑与机器人须可互访，防火墙允许
机器人访问 TCP 8787。

主机名、端口或配网配置变化后，使用上文 `npm run firmware:upload` 重新构建并烧录 `willump-runtime`；
固定主机名不变时，DHCP 分配的电脑 IP 变化无需重新烧录。普通迁移无需擦除全部 Flash，也无需重新校准
同一个机器人。配置、备份和固件二进制保留在本地，不提交 Git。

连接后仍需串口或屏幕确认设备收到真实事件；`clients=1` 可能只是浏览器。
