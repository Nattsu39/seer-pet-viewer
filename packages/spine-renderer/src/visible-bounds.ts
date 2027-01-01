import {
  MeshAttachment,
  RegionAttachment,
  Utils,
  Vector2,
  type Skeleton,
} from "@esotericsoftware/spine-core";

export interface SpineBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const MIN_VISIBLE_ALPHA = 1e-4;

/**
 * 计算多个骨架当前姿态下「实际可见」附件的包围盒。
 * 与 spine-core 内置 Skeleton.getBounds() 不同，会跳过 alpha 为 0 的隐藏 slot，
 * 避免 setup pose 中挂着但未出场的角色/特效（如 1400901_base 中的其他主宠）拉偏取景和导出裁剪。
 */
export function computeVisibleSkeletonBounds(
  skeletons: readonly Skeleton[],
  temp: number[] = new Array<number>(8),
): SpineBounds | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const skeleton of skeletons) {
    const skelAlpha = skeleton.color.a;
    if (skelAlpha <= MIN_VISIBLE_ALPHA) continue;

    const drawOrder = skeleton.drawOrder;
    for (let i = 0, n = drawOrder.length; i < n; i++) {
      const slot = drawOrder[i]!;
      if (!slot.bone.active) continue;
      if (skelAlpha * slot.color.a <= MIN_VISIBLE_ALPHA) continue;

      const attachment = slot.getAttachment();
      let verticesLength = 0;
      let vertices: number[] | null = null;
      if (attachment instanceof RegionAttachment) {
        if (attachment.color.a <= MIN_VISIBLE_ALPHA) continue;
        verticesLength = 8;
        vertices = Utils.setArraySize(temp, verticesLength, 0);
        attachment.computeWorldVertices(slot.bone, vertices, 0, 2);
      } else if (attachment instanceof MeshAttachment) {
        if (attachment.color.a <= MIN_VISIBLE_ALPHA) continue;
        verticesLength = attachment.worldVerticesLength;
        vertices = Utils.setArraySize(temp, verticesLength, 0);
        attachment.computeWorldVertices(
          slot,
          0,
          verticesLength,
          vertices,
          0,
          2,
        );
      }

      if (vertices) {
        for (let ii = 0; ii < verticesLength; ii += 2) {
          const x = vertices[ii]!;
          const y = vertices[ii + 1]!;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return null;
  }
  return { minX, minY, maxX, maxY };
}

/** 回退包围盒：当某帧全透明时使用 spine-core 全量 getBounds 联合范围 */
export function computeFallbackSkeletonBounds(
  skeletons: readonly Skeleton[],
  temp: number[] = new Array<number>(8),
): SpineBounds | null {
  const offset = new Vector2();
  const size = new Vector2();
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const skeleton of skeletons) {
    skeleton.getBounds(offset, size, temp);
    if (!Number.isFinite(offset.x) || !Number.isFinite(size.x)) continue;
    if (offset.x < minX) minX = offset.x;
    if (offset.y < minY) minY = offset.y;
    if (offset.x + size.x > maxX) maxX = offset.x + size.x;
    if (offset.y + size.y > maxY) maxY = offset.y + size.y;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return null;
  }
  return { minX, minY, maxX, maxY };
}

export function mergeSpineBounds(
  a: SpineBounds | null,
  b: SpineBounds | null,
): SpineBounds | null {
  if (!a) return b;
  if (!b) return a;
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}
