# @seer-pet-anim/anim-export

## 0.4.0

### Minor Changes

- f0bc1a5: 支持导出动画为 MP4，并为导出捕获新增取消支持与状态保护：

  - `@seer-pet-anim/anim-export` 新增 `format: "mp4"` 导出（基于浏览器原生 WebCodecs H.264 编码与 `mediabunny` 封装），导出 `checkMp4Support` 与 `Mp4Support`、`ImageExportFormat` 类型。
  - `CaptureOptions` 新增 `signal?: AbortSignal`，`ExportProgress.phase` 扩展支持 `"prepare"`、`"mux"` 与 `"complete"` 阶段；中途取消时安全终止并清理资源，避免返回不完整文件。
  - `SpinePlayer` 与 `SwfPlayer` 的 `captureFrames` 支持 `AbortSignal` 取消，导出期间锁定播放、序列切换与视口交互，并在导出结束或实例销毁后安全恢复状态。

### Patch Changes

- f0bc1a5: 修复自定义纯色背景导出（含战斗布局导出）时的背景渲染与 WebP 编码问题：

  - `@seer-pet-anim/swf-renderer` 离屏导出时显式传递 `clearColor`，并改用数值保存与还原 Pixi 背景色，确保透明画布预览下使用自定义纯色背景导出生效且不污染预览画布。
  - `@seer-pet-anim/anim-export` 的 `encodeAnimatedWebp` 始终按 RGBA 布局输入编码器，修复全不透明纯色背景帧编码异常的问题。

- @seer-pet-anim/battle-layout@0.4.0

## 0.3.2

### Patch Changes

- @seer-pet-anim/battle-layout@0.3.2

## 0.3.1

### Patch Changes

- 3ebc729: 修复 SWF 导出的 PNG 序列在叠加背景时，半透明区域颜色变暗的问题。导出时将 WebGL 读回的预乘 Alpha 像素还原为直通 Alpha，避免图片合成时重复应用透明度。

  共享反预乘函数支持 `Uint8Array` 和 `Uint8ClampedArray`，并通过 `capture` 子路径导出，供 SWF 导出管线复用。

- @seer-pet-anim/battle-layout@0.3.1

## 0.3.0

### Patch Changes

- @seer-pet-anim/battle-layout@0.3.0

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

- @seer-pet-anim/battle-layout@0.2.0
