# 审批问号落地动画

用户确认的演示为 [`output/permission-question-demo.html`](../output/permission-question-demo.html)。
固件在 `waiting` 状态使用这组 41 帧动画，并配合《英雄联盟》问号音效（见[审批提示音](approval-audio.md)）。

## 显示与时序

- 进入 `waiting` 后以 30 fps 播放问号下落、触地回弹与地面波纹，共 1,350 ms。
- 动画结束后保持第 40 帧，直到审批状态结束；长时间等待不会循环或消失。
- 相同 waiting 状态内的普通通知不重新开始动画。
- 新审批只播放一次约 0.705 秒的问号音效；历史快照不补播声音。
- 屏幕为 320×240，问号帧为 118×203，左上角 (101,8)，保留底部连接点。

动画直接从 Flash 读取 RGB565，继续使用现有帧缓冲；没有加入逐帧图片解码、阻塞等待或网络下载。
素材来源、格式和重新生成命令见 [素材说明](../firmware/stackchan/assets/README.md)。
