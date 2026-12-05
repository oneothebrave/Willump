# 审批提示音

StackChan 内置 1W 扬声器，使用 M5Unified 的 `M5.Speaker` 播放提示音。
硬件与接口参考 [官方扬声器文档](https://docs.m5stack.com/en/arduino/stackchan/speaker)。

收到 `PermissionRequest → approval.requested` 并进入 `waiting` 时，播放[问号落地动画](permission-question-animation.md)，同时在 M5Unified 虚拟通道 0 播放一次《英雄联盟》的 Enemy Missing（问号／敌人消失）音效。完成状态使用独立的[Turn 完成音效](completion-audio.md)。

- 同一次连续等待只响一次，重复事件不会反复播放。
- 断线、重启后的历史等待快照只恢复表情，不补播旧提醒。
- 退出等待或断线时，取消尚未结束的提示音。
- 启动、普通工作状态和完成状态不播放审批音；完成状态使用独立的完成音效。

主音量为 `128/255`，状态提示音通道音量为 `128/255`（定义位于 `firmware/stackchan/src/willump_runtime.cpp`），音效约 `0.705` 秒。提示音策略位于 `firmware/stackchan/include/event_chime.h`。音效使用 22,050 Hz、16-bit 单声道 WAV，
直接嵌入固件，无需 SD 卡或在线下载；来源、摘要及转换方法见 [音效说明](../firmware/stackchan/assets/README.md)。
音量和音色的实际效果需在机器旁听取确认。

UI 循环调用一次 `M5.Speaker.playWav`，由 M5Unified 的后台音频任务播放，没有为播放加入
阻塞等待。网络任务只传递提醒代数，不操作扬声器。
