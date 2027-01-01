---
"@seer-pet-anim/swf-rebuild": minor
---

支持嵌套及重叠交集的模板遮罩（stencil mask，深度 1~255）导出。通过将内层遮罩封装为单帧 `DefineSprite` 并支持非 LIFO 重叠区间的拆封与重开，解决此前仅支持单层遮罩导致复杂遮罩动画导出失败的问题。
