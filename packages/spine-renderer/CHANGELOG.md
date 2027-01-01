# @seer-pet-anim/spine-renderer

## 0.4.0

### Minor Changes

- f0bc1a5: 支持导出动画为 MP4，并为导出捕获新增取消支持与状态保护：

  - `@seer-pet-anim/anim-export` 新增 `format: "mp4"` 导出（基于浏览器原生 WebCodecs H.264 编码与 `mediabunny` 封装），导出 `checkMp4Support` 与 `Mp4Support`、`ImageExportFormat` 类型。
  - `CaptureOptions` 新增 `signal?: AbortSignal`，`ExportProgress.phase` 扩展支持 `"prepare"`、`"mux"` 与 `"complete"` 阶段；中途取消时安全终止并清理资源，避免返回不完整文件。
  - `SpinePlayer` 与 `SwfPlayer` 的 `captureFrames` 支持 `AbortSignal` 取消，导出期间锁定播放、序列切换与视口交互，并在导出结束或实例销毁后安全恢复状态。

- f0bc1a5: 支持拆分伴生 Spine 骨架包并修复非 2 次幂图集 UV 错位：

  - `@seer-pet-anim/spine-bundle` 在 `SpineClipData` 中新增可选 `companions` 字段，导出 `attachSpineCompanions` 与 `SpineCompanionClip` 类型用于合并同精灵拆分的伴生骨架及其动作列表，`closeSpineClipData` 同步递归释放伴生资源。
  - `@seer-pet-anim/spine-renderer` 支持主骨架与伴生骨架的多层联动渲染、伴生独占动作与主骨架协同起手/待机编排以及跨帧可见包围盒采样；导出 `SpineLayerMode` 类型，并在 `SpinePlayer` 新增 `hasCompanionLayers`、`getLayerMode` 与 `setLayerMode` 方法。
  - 修复 Unity 将非 2 次幂（NPOT）原图重采样为 2 次幂 `Texture2D` 后，Spine 图集区域与网格 UV 发生偏移或拉伸的问题，并补齐 `rotate:270` 图集区域的 UV 计算。

### Patch Changes

- 241f25b: 提升移动端精灵动画清晰度：

  - SWF 渲染器不再按图集尺寸（>2048）退回 mediump 采样，改为在设备支持片元 highp 时全部使用 highp；仅 WebGL1 无 highp 设备回退 legacy mediump，并移除不再需要的 `SWF_HIGH_PRECISION_ATLAS_MAX_SIDE` 与 `useHighPrecisionAtlasSampling` 导出。片元精度不占纹理显存，不会加剧 OOM。
  - Spine 渲染器将 spine-webgl 内置片元着色器的 mediump 改为支持时使用 highp，改善移动端大图集 UV 插值精度。
  - 查看器移除“移动端大图集可能模糊”的提示，因为大图集已不再使用低精度采样。

- Updated dependencies [f0bc1a5]
- Updated dependencies [f0bc1a5]
- Updated dependencies [f0bc1a5]
  - @seer-pet-anim/anim-export@0.4.0
  - @seer-pet-anim/spine-bundle@0.4.0

## 0.3.2

### Patch Changes

- Updated dependencies [51a828e]
  - @seer-pet-anim/spine-bundle@0.3.2
  - @seer-pet-anim/anim-export@0.3.2

## 0.3.1

### Patch Changes

- Updated dependencies [3ebc729]
  - @seer-pet-anim/anim-export@0.3.1
  - @seer-pet-anim/spine-bundle@0.3.1

## 0.3.0

### Patch Changes

- @seer-pet-anim/anim-export@0.3.0
  - @seer-pet-anim/spine-bundle@0.3.0

## 0.2.0

### Minor Changes

- 970fca0: 支持由接入方统一控制 SWF 和 Spine 动画，方便将精灵动画放进已有页面或场景中，同时保留原有的自动播放方式。

  - 新增手动推进时间、暂停、定位、单次播放和取消接口。可以查询每个序列的真实时长、是否可播放，以及素材自带的事件标记；选择不存在或不可播放的序列时，会明确返回失败原因。
  - 区分素材标记、自然播放完成和主动取消，并为每次播放分配编号，方便接入方识别事件属于哪次播放。定位时不会补发沿途事件，素材标记也不会被自动解释为技能结束。
  - SWF 可以挂到接入方已有的 Pixi WebGL 场景中，与其他对象一起排序、遮罩和绘制。销毁精灵时只清理它自己的资源，不销毁外部场景；多个实例使用同一份素材时，销毁其中一个不会破坏另一个。
  - 挂载和后台解析支持按请求取消。取消一只精灵的加载不会中断另一只；迟到的解析或图集裁切结果会被清理，后台解析线程出错时也会结束受影响的请求，避免一直等待。
  - 修复浏览器打包时 Buffer 初始化被移除的问题，并在构建前清理旧的 dist 文件，避免发布包混入过期产物。补充公开接口示例和接入说明。

  本体查看器也使用了这些能力：战斗布局中的两只精灵由同一个时钟推进；单宠查看和战斗布局均支持“播放一次”，结束后仍可使用普通“播放”。单宠的普通播放遵循“循环”设置，竖屏下的播放控制按钮保持等宽等高。

  接入时，SWF 渲染器与外部场景需要共用同一份兼容的 Pixi，依赖范围为 `^8.9.2`。需要读取背景的 grab 材质暂不支持嵌入外部场景，会明确报错；这类 SWF 和 Spine 仍使用独立画布。已验证安装打包产物后的生产构建；独立消费者的 Vite 开发模式仍有模块加载停滞问题，详见接入说明。

### Patch Changes

- Updated dependencies [970fca0]
  - @seer-pet-anim/anim-export@0.2.0
  - @seer-pet-anim/spine-bundle@0.2.0
