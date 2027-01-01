---
"@seer-pet-anim/anim-export": minor
"@seer-pet-anim/spine-renderer": minor
"@seer-pet-anim/swf-renderer": minor
---

支持导出动画为 MP4，并为导出捕获新增取消支持与状态保护：

- `@seer-pet-anim/anim-export` 新增 `format: "mp4"` 导出（基于浏览器原生 WebCodecs H.264 编码与 `mediabunny` 封装），导出 `checkMp4Support` 与 `Mp4Support`、`ImageExportFormat` 类型。
- `CaptureOptions` 新增 `signal?: AbortSignal`，`ExportProgress.phase` 扩展支持 `"prepare"`、`"mux"` 与 `"complete"` 阶段；中途取消时安全终止并清理资源，避免返回不完整文件。
- `SpinePlayer` 与 `SwfPlayer` 的 `captureFrames` 支持 `AbortSignal` 取消，导出期间锁定播放、序列切换与视口交互，并在导出结束或实例销毁后安全恢复状态。
