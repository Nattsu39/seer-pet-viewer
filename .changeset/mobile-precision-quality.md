---
"@seer-pet-anim/swf-renderer": minor
"@seer-pet-anim/spine-renderer": patch
---

提升移动端精灵动画清晰度：

- SWF 渲染器不再按图集尺寸（>2048）退回 mediump 采样，改为在设备支持片元 highp 时全部使用 highp；仅 WebGL1 无 highp 设备回退 legacy mediump，并移除不再需要的 `SWF_HIGH_PRECISION_ATLAS_MAX_SIDE` 与 `useHighPrecisionAtlasSampling` 导出。片元精度不占纹理显存，不会加剧 OOM。
- Spine 渲染器将 spine-webgl 内置片元着色器的 mediump 改为支持时使用 highp，改善移动端大图集 UV 插值精度。
- 查看器移除“移动端大图集可能模糊”的提示，因为大图集已不再使用低精度采样。
