import {
  MeshAttachment,
  RegionAttachment,
  TextureAtlas,
  TextureAtlasRegion,
  Utils,
  type SkeletonData,
} from "@esotericsoftware/spine-core";

export interface PagePixelSize {
  width: number;
  height: number;
}

/**
 * 保持 atlas 页的逻辑尺寸，并修正 `@esotericsoftware/spine-core@4.0.31` 的两处解析缺口：
 * 1. 当 Unity 将非 2 次幂原图重采样为 2 次幂 Texture2D（如 1730×1513 → 2048×1024）时，
 *    不能用位图尺寸覆盖 atlas 声明的逻辑 `size:`，否则区域与网格 UV 会整体偏移/拉伸；
 *    仅在 atlas 缺失 `size:` 时回退到位图尺寸。
 * 2. `TextureAtlas` 仅对 `rotate:90` 交换了宽高的 `u2/v2`，遗漏了 `rotate:270`。
 */
export function normalizeAtlasPagesAndRegions(
  atlas: TextureAtlas,
  fallbackSizes?: ReadonlyMap<string, PagePixelSize>,
): void {
  for (const page of atlas.pages) {
    if (page.width <= 0 || page.height <= 0) {
      const fallback = fallbackSizes?.get(page.name);
      if (fallback && fallback.width > 0 && fallback.height > 0) {
        page.width = fallback.width;
        page.height = fallback.height;
      }
    }
  }

  for (const region of atlas.regions) {
    const page = region.page;
    if (!page || page.width <= 0 || page.height <= 0) continue;
    const isQuarterTurn = region.degrees === 90 || region.degrees === 270;
    const packedWidth = isQuarterTurn ? region.height : region.width;
    const packedHeight = isQuarterTurn ? region.width : region.height;
    region.u = region.x / page.width;
    region.v = region.y / page.height;
    region.u2 = (region.x + packedWidth) / page.width;
    region.v2 = (region.y + packedHeight) / page.height;
  }
}

/**
 * 使用 `region.page.width/height`（逻辑 atlas 尺寸）重算 `MeshAttachment.uvs`。
 * `@esotericsoftware/spine-core@4.0.31` 的 `MeshAttachment.updateUVs()` 错误地用
 * `region.page.texture.getImage().width/height`（实际 GPU 位图尺寸）除以逻辑偏移量，
 * 当纹理被 Unity 重采样为 2 次幂时会造成严重 UV 错位和越界。
 */
export function recomputeMeshAttachmentUvs(mesh: MeshAttachment): void {
  const regionUVs = mesh.regionUVs;
  if (!regionUVs) return;
  if (!mesh.uvs || mesh.uvs.length !== regionUVs.length) {
    mesh.uvs = Utils.newFloatArray(regionUVs.length);
  }
  const uvs = mesh.uvs;
  const n = uvs.length;
  if (!mesh.region) {
    for (let i = 0; i < n; i += 2) {
      uvs[i] = regionUVs[i]!;
      uvs[i + 1] = regionUVs[i + 1]!;
    }
    return;
  }

  let u = mesh.region.u;
  let v = mesh.region.v;
  let width = 0;
  let height = 0;

  if (mesh.region instanceof TextureAtlasRegion) {
    const region = mesh.region;
    const page = region.page;
    const fallbackImage = page.texture?.getImage();
    const textureWidth =
      page.width > 0 ? page.width : (fallbackImage?.width ?? 0);
    const textureHeight =
      page.height > 0 ? page.height : (fallbackImage?.height ?? 0);
    if (textureWidth <= 0 || textureHeight <= 0) return;

    switch (region.degrees) {
      case 90:
        u -=
          (region.originalHeight - region.offsetY - region.height) /
          textureWidth;
        v -=
          (region.originalWidth - region.offsetX - region.width) /
          textureHeight;
        width = region.originalHeight / textureWidth;
        height = region.originalWidth / textureHeight;
        for (let i = 0; i < n; i += 2) {
          uvs[i] = u + regionUVs[i + 1]! * width;
          uvs[i + 1] = v + (1 - regionUVs[i]!) * height;
        }
        return;
      case 180:
        u -=
          (region.originalWidth - region.offsetX - region.width) / textureWidth;
        v -= region.offsetY / textureHeight;
        width = region.originalWidth / textureWidth;
        height = region.originalHeight / textureHeight;
        for (let i = 0; i < n; i += 2) {
          uvs[i] = u + (1 - regionUVs[i]!) * width;
          uvs[i + 1] = v + (1 - regionUVs[i + 1]!) * height;
        }
        return;
      case 270:
        u -= region.offsetY / textureWidth;
        v -= region.offsetX / textureHeight;
        width = region.originalHeight / textureWidth;
        height = region.originalWidth / textureHeight;
        for (let i = 0; i < n; i += 2) {
          uvs[i] = u + (1 - regionUVs[i + 1]!) * width;
          uvs[i + 1] = v + regionUVs[i]! * height;
        }
        return;
      default:
        u -= region.offsetX / textureWidth;
        v -=
          (region.originalHeight - region.offsetY - region.height) /
          textureHeight;
        width = region.originalWidth / textureWidth;
        height = region.originalHeight / textureHeight;
        break;
    }
  } else {
    width = mesh.region.u2 - u;
    height = mesh.region.v2 - v;
  }

  for (let i = 0; i < n; i += 2) {
    uvs[i] = u + regionUVs[i]! * width;
    uvs[i + 1] = v + regionUVs[i + 1]! * height;
  }
}

/**
 * 重算 `RegionAttachment.uvs`，补齐 `@esotericsoftware/spine-core@4.0.31` 缺失的
 * `rotate:180` 与 `rotate:270` 分支。
 */
export function recomputeRegionAttachmentUvs(
  attachment: RegionAttachment,
): void {
  const region = attachment.region;
  if (!region) return;
  const uvs = attachment.uvs;
  const { u, v, u2, v2 } = region;
  switch (region.degrees) {
    case 90:
      uvs[0] = u2;
      uvs[1] = v2;
      uvs[2] = u;
      uvs[3] = v2;
      uvs[4] = u;
      uvs[5] = v;
      uvs[6] = u2;
      uvs[7] = v;
      return;
    case 180:
      uvs[0] = u2;
      uvs[1] = v;
      uvs[2] = u2;
      uvs[3] = v2;
      uvs[4] = u;
      uvs[5] = v2;
      uvs[6] = u;
      uvs[7] = v;
      return;
    case 270:
      uvs[0] = u;
      uvs[1] = v;
      uvs[2] = u2;
      uvs[3] = v;
      uvs[4] = u2;
      uvs[5] = v2;
      uvs[6] = u;
      uvs[7] = v2;
      return;
    default:
      uvs[0] = u;
      uvs[1] = v2;
      uvs[2] = u;
      uvs[3] = v;
      uvs[4] = u2;
      uvs[5] = v;
      uvs[6] = u2;
      uvs[7] = v2;
  }
}

/** 遍历骨架全部皮肤附件，按逻辑 atlas 尺寸与完整旋转角度重算 UV */
export function recomputeSkeletonAttachmentUvs(
  skeletonData: SkeletonData,
): void {
  const visited = new Set<object>();
  for (const skin of skeletonData.skins) {
    for (const entry of skin.getAttachments()) {
      const attachment = entry.attachment;
      if (!attachment || visited.has(attachment)) continue;
      visited.add(attachment);
      if (attachment instanceof MeshAttachment) {
        recomputeMeshAttachmentUvs(attachment);
      } else if (attachment instanceof RegionAttachment) {
        recomputeRegionAttachmentUvs(attachment);
      }
    }
  }
}
