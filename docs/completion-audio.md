# Turn 完成音效

在新的 `turn.completed → done` 事件发生时，固件播放一次 iOS App Store Face ID 确认“叮咚”音效。
使用系统 `payment_success.caf` 转换的 WAV，约 1.407 秒；主音量 `128/255`、状态通道音量 `128/255`。
来源、固定提交和文件摘要见 [素材说明](../firmware/stackchan/assets/README.md)。

## 触发行为

- 仅新的 turn 完成事件触发；单个工具结束、失败、启动和普通思考状态不响。
- 复用完成表情的 `celebrationGeneration`，重复完成 ID 不会重复播放。
- 连续两个不同的 turn 完成都能分别触发，即使 UI 没有绘制中间的工作状态。
- 断线、重启后的历史完成快照只恢复完成表情，不补响旧提醒。
- 退出 done 或断线时取消尚未结束的完成音；重连不会把取消的声音重新排队。

完成音使用 M5Unified 虚拟通道 1，问号审批音使用通道 0。
各通道分别取消，避免从完成切到审批时，旧声音的停止操作误停新提示音。
UI 只排队播放一次 WAV，音频由后台任务输出，没有加入阻塞等待。

审批与完成共用 `firmware/stackchan/include/event_chime.h` 中的纯策略类，各自持有独立实例。
