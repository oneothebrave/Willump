# StackChan 固件

目标设备 M5StackChan ESP32-S3，320×240 横屏、16MB Flash、Quad PSRAM。
当前源码版本为 `2026.12.05-r1`，默认环境为 `willump-runtime`；真机版本以串口验收为准。
USB 用于烧录/串口，日常状态通过 Wi-Fi WebSocket 获取；电脑端运行 `npm start` 和 `agy`（备用来源支持 Codex CLI）。
相关行为说明见 [设计规范](../../docs/design/expression-design.md)、[头部说明](../../docs/head-motion.md)、
[问号动画](../../docs/permission-question-animation.md)、[审批提示音](../../docs/approval-audio.md) 与
[Turn 完成音效](../../docs/completion-audio.md)。

## 正式行为

威朗普 willump-led-v3，联网六态加离线叉眼笑脸。点击切换表情页和调试页。
网络在独立 core 0 任务中运行，UI 不等待同步 TCP 重连；快照通过单槽覆盖队列传递。
姿态相机同样运行在独立任务中，但默认保持断电。只有 Mac 上运行 `npm run posture:monitor`
并由 `BRIDGE_HOST:8790/health` 返回专用响应后，才给相机上电并每两秒上传一帧；接收端停止、
Wi-Fi 断开、帧无效或上传失败后立即反初始化、断电并退避十秒。帧只传给固定本机地址，
接收端在内存中交给本地 MediaPipe，不写入图片文件。

| 状态 | 表现 |
| --- | --- |
| idle | 青蓝弧眼、方块笑嘴，偶尔侧看和眨眼，联网时保持抬头 |
| thinking | 短横眼、矩形嘴空心/实心开合，联网时保持抬头 20° |
| running | 两侧竖板上下移动，小球触板后反向 |
| waiting | 金色问号下落、触地回弹与波纹，1.35 秒后保持最后一帧；新审批播放一次现有问号音效 |
| done | 招牌笑眼、宽笑嘴，左眼眨一次；新 turn 完成播放一次 iOS 确认“叮咚”，联网时保持抬头，表情保持到新事件 |
| error | 红底尖括号眼、短横嘴，轻摇一次，联网时保持抬头 |
| offline | 青蓝叉眼和弧形笑嘴，固定显示，头部回平 |

editing/tool 使用执行造型，searching/speaking 使用思考，sleepy/sleep 使用空闲。
不进入芯片深睡眠。扬声器播放审批与 turn 完成提示音，麦克风保持关闭。
几何和调色板见 [设计规范](../../docs/design/expression-design.md)。

所有 Agent 状态按最近接受的事件展示，没有完成计时或静默超时。
调试页大字与 Last 使用同一真实状态，断线时展示 offline。
最近 32 个完成 ID 去重；重复完成不会覆盖后续状态。
重连首个完成快照仍展示 done，不会替换为 idle；新实时完成可重置左眼庆祝。

头部策略只控制 ID 2，水平基准本机为 591、联网时为 655（约 20°）。
收到合法 hello 后立即请求抬头；开机未收到第一次 hello 时保持当前姿态。
已有合法连接后，后台关闭或断线稳定 350ms 才回平；移动时长 900ms。
空闲、等待、完成等事件不再控制头部。无有效校准不运动。
限位、最多 3 次故障重试和串口命令见 [头部说明](../../docs/head-motion.md)。

收到 `device.command` 的 `poweroff` 后，网络回调只做校验、去重、入队和 ACK；硬件动作留在主循环。
关机时先停止三个音频通道并显示短提示，再在头部就绪且校准有效时命令 ID 2 回到已保存水平并最多
等待约 1 秒；无论移动是否成功，只对 ID 2 关闭扭矩并把 PY32 IO0 舵机 VM 拉低，最后调用
`M5.Power.powerOff()`。头部不可用、未校准或通信失败时只记录并继续，不重试、不阻塞关机，也不
改写原厂校准、已保存水平或自动模式偏好。ACK 表示命令已校验并排队，不表示已经断电。

## 配置与协议

版本 1 接收 `bridge.hello`、`agent.event`（`origin` 支持 `agy`、`codex`、`mock`）和 `device.command`，并在合法 hello 后发送
`device.hello`、在命令入队后发送 `device.command.ack`；13 个事件和 TypeScript 映射一致。
命令 ID 上限 64 字节，重复 ID 可以再次 ACK，但只执行一次；命令不会缓存或在重连后重放。
连接 `ws://<电脑局域网IP或.local主机名>:8787/status`，不能填写 127.0.0.1 或 0.0.0.0。
本机已配网设备的 `BRIDGE_HOST` 为 `larrys-mac-mini.local`。当前 ESP32-S3 网络库已启用 mDNS 查询，
WebSocket 重连时通过主机名解析地址；电脑与机器人需处于允许 mDNS 的同一局域网。
启动串口日志会打印目标主机名和端口，便于核对实际烧录的配置。
Wi-Fi 每 15 秒重试，WebSocket 每 3 秒重连并检测心跳；须收到合法 hello 才接收事件。
网络掉线覆盖为 offline，不当成 Agent error。

`include/config.local.h` 是当前设备唯一的本地配置源；不要从 `.tmp` 历史副本烧录。
若文件不存在，复制 config.example.h 并在本地填写配置。已有文件不覆盖。
当前设备的 `BRIDGE_HOST` 必须使用稳定的 `.local` 主机名；统一入口会拒绝 DHCP IPv4。
USE_SAVED_WIFI=true 优先复用设备配置；无保存配置时调试页显示
Wi-Fi not configured，改为 false 并本地填写 SSID/password。不要提交凭据或固件二进制。
常规烧录不擦除独立 indicator-head NVS，也不改原厂舵机零点。

仅支持不分片文本帧；超过 8KB、非法 JSON/事件、空 ID 或 ID 超过 256 字节被拒绝。
不显示任意 detail 内容。调试页最多每秒 10 次，动画上限约 30fps，实际帧率受绘制耗时影响。
分配失败时保留 8-bit/文字页降级。

## 构建与烧录

工具虚拟环境安装方法见 [macOS 环境准备](../../docs/macos-setup.md)（Windows 可用 `.tmp/hardware-venv/Scripts/python.exe`）。

更换设备或需保留烧录前状态时，先核对芯片并备份原始 Flash 到 `.tmp/hardware-backups`；
备份含配网信息，不提交或上传，将下方示例端口替换为实际设备串口：

```sh
mkdir -p .tmp/hardware-backups
BACKUP_FILE=".tmp/hardware-backups/stackchan-before-$(date +%Y%m%d-%H%M%S).bin"
.tmp/hardware-venv/bin/python -m esptool --port /dev/cu.usbmodemXXXX flash-id
.tmp/hardware-venv/bin/python -m esptool --port /dev/cu.usbmodemXXXX --baud 460800 read-flash 0 ALL "$BACKUP_FILE"
shasum -a 256 "$BACKUP_FILE"
```

构建与烧录正式固件：

```sh
npm run firmware:upload -- --check
npm run firmware:upload -- --port /dev/cu.usbmodemXXXX
```

统一入口从项目固件目录构建，烧录后同时核对版本、实际 bridge 地址和后台注册设备数。
底层 PlatformIO 命令仅用于排障，不能替代这些验收。

串口版本、head level/target/raw/automatic/fault 可确认固件和姿态策略。
写入哈希校验不代替目视确认。screen-demo 只用于首轮屏幕 bring-up，须显式 -e screen-demo，
它显示标题、RGB 色块和 Uptime，不接日常状态。

camera-probe 只用于 CoreS3/StackChan 相机 bring-up：通过现有 `M5.In_I2C` 的 AW9523 P1_0
给 GC0308 上电，SCCB 复用 `I2C_NUM_1`，单次抓取 320×240 RGB565 帧。串口只输出尺寸、
格式、长度和校验和，屏幕显示 PASS 或 FAIL 后停止；不联网、不播放音频、不控制头部。
须显式指定 `-e camera-probe`，验证后恢复 willump-runtime。

camera-stream-probe 是独立的局域网传输验证：以每秒一次尝试向 `BRIDGE_HOST:8790/frame`
发送 10 帧经接收端确认的 320×240 RGB565 原始数据（最多尝试 20 次），Mac 端
`node scripts/camera-frame-receiver.mjs`
仅在内存中校验元数据、长度和校验和，不保存图像。该探针不包含 MediaPipe，也不与
willump-runtime 同时运行；HTTP 明文仅适用于可信局域网，验证后须恢复 willump-runtime。

正式 willump-runtime 的姿态任务复用同一帧协议，但不会在接收端未运行时拍摄。启动本地判断：

```sh
npm run posture:monitor
```

在修改判定规则前，可运行连续的个人标定诊断：

```sh
npm run posture:calibrate
```

根据终端提示依次采集正常、轻微前倾、低头、右转和左转。五组数据必须来自同一个相机会话；相机重启
会使本轮失败。报告写入被 Git 忽略的 `.tmp/mediapipe/posture-calibration.json`，只包含归一化
派生特征、稳健统计和类别重叠结论，不保存照片或原始关键点。此命令只生成标定报告，不会启动
提醒。

监控默认读取 `.tmp/mediapipe/posture-calibration.json`，只接受留出样本验证为可分的规则。实时判断
使用鼻部相对肩膀的横向位置作为经转头修正的前移分数，并用鼻部相对肩膀的高度排除低头；连续
三帧确认前倾后，
本地监控只向回环地址发送固定 `posture-reminder` 动作。bridge 再向已注册固件发送同名动作，
不包含照片、关键点、分类数据或任意语音文本。固件在独立音频通道播放一次内嵌的“请注意坐姿，
头不要前倾。”；同一轮持续前倾不会重复播放，恢复正常并再次进入前倾后才会再次提醒。停止监控
后，相机会在当前请求结束或超时后断电。

## 固件回归

logic-test 在 ESP32 上运行纯头部策略、动画关键帧、控制协议解析、去重和完成展示策略。
不初始化舵机、Wi-Fi、NVS。当前断言总数为 513，串口须输出
`LOGIC_TEST_RESULT checks=513 failures=0`；结束后恢复正式固件。

```sh
export PLATFORMIO_CORE_DIR="$PWD/.tmp/platformio"
.tmp/hardware-venv/bin/python -m platformio run -d firmware/stackchan -e logic-test -t upload --upload-port /dev/cu.usbmodemXXXX
.tmp/hardware-venv/bin/python scripts/read-device.py --port /dev/cu.usbmodemXXXX --seconds 5 --expect 'LOGIC_TEST_RESULT checks=513 failures=0'
npm run firmware:upload -- --port /dev/cu.usbmodemXXXX
.tmp/hardware-venv/bin/python scripts/read-device.py --port /dev/cu.usbmodemXXXX --seconds 5 --send v
```

事件驱动展示覆盖完成保持、新事件切换、去重、重连快照与完成期间头部保持；头部策略仍保持 20°限位。
本轮逻辑回归和串口实机验证不替代联网事件回放、真实模型调用、路由器断网、机械故障注入或完整 12 小时连续采样。

参考：[StackChan Core](https://docs.m5stack.com/en/core/StackChan_Core)、
[M5Unified](https://github.com/m5stack/M5Unified)、
[StackChan 官方资源](https://github.com/m5stack/StackChan)。
