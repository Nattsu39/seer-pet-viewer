---
"@seer-pet-anim/swf-bundle": minor
---

支持解析依赖外部共享图集资源包（`petanimpackage_share_assets_swf_<id>.bundle`）的 SWF 动画：

- `parseBundleCore`、`parseBundleInWorker`、`reparseSwfClipInWorker`、`extractAtlasBitmapInWorker`、`extractAtlasBitmapFromBundle` 与 `ensureSwfClipAtlas` 新增可选的 `sharedAssets` 参数，用于加载外部引用的 `Sprite` 与 `Texture2D` 图集。
- 当 SWF 动画引用外部图集但未提供共享资源包，或共享资源包与目标 `Sprite` 不匹配时，返回明确报错。
