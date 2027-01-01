---
"@seer-pet-anim/spine-bundle": minor
"@seer-pet-anim/spine-renderer": minor
---

支持拆分伴生 Spine 骨架包并修复非 2 次幂图集 UV 错位：

- `@seer-pet-anim/spine-bundle` 在 `SpineClipData` 中新增可选 `companions` 字段，导出 `attachSpineCompanions` 与 `SpineCompanionClip` 类型用于合并同精灵拆分的伴生骨架及其动作列表，`closeSpineClipData` 同步递归释放伴生资源。
- `@seer-pet-anim/spine-renderer` 支持主骨架与伴生骨架的多层联动渲染、伴生独占动作与主骨架协同起手/待机编排以及跨帧可见包围盒采样；导出 `SpineLayerMode` 类型，并在 `SpinePlayer` 新增 `hasCompanionLayers`、`getLayerMode` 与 `setLayerMode` 方法。
- 修复 Unity 将非 2 次幂（NPOT）原图重采样为 2 次幂 `Texture2D` 后，Spine 图集区域与网格 UV 发生偏移或拉伸的问题，并补齐 `rotate:270` 图集区域的 UV 计算。
