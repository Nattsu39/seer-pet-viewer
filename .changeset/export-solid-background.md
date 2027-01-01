---
"@seer-pet-anim/anim-export": patch
"@seer-pet-anim/swf-renderer": patch
---

修复自定义纯色背景导出（含战斗布局导出）时的背景渲染与 WebP 编码问题：

- `@seer-pet-anim/swf-renderer` 离屏导出时显式传递 `clearColor`，并改用数值保存与还原 Pixi 背景色，确保透明画布预览下使用自定义纯色背景导出生效且不污染预览画布。
- `@seer-pet-anim/anim-export` 的 `encodeAnimatedWebp` 始终按 RGBA 布局输入编码器，修复全不透明纯色背景帧编码异常的问题。
