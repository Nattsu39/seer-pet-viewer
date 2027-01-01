# @seer-pet-anim/swf-rebuild

## 0.3.0

### Minor Changes

- f0bc1a5: 补齐 SWF 混合模式导出支持，新增 `Layer`、`Multiply`、`Darken`、`Difference`、`Invert` 材质映射，并更新 grab 模式导出差异提示。
- f0bc1a5: 支持嵌套及重叠交集的模板遮罩（stencil mask，深度 1~255）导出。通过将内层遮罩封装为单帧 `DefineSprite` 并支持非 LIFO 重叠区间的拆封与重开，解决此前仅支持单层遮罩导致复杂遮罩动画导出失败的问题。

## 0.2.1

### Patch Changes

- 0d3089b: 修复普通序列的源内容帧带缩放或旋转时 SWF 导出失败的问题。只对需要保留的包装层变换要求纯平移，避免重复应用已展开到 bundle 顶点中的变换。

  支持不同序列在不同位置引用同一个待机子级，保留父层和子级的相对位移，修复 `ppets_290004950` 等资源的导出错误。

## 0.2.0

### Minor Changes

- fa3abf5: 支持 Lighten 材质
