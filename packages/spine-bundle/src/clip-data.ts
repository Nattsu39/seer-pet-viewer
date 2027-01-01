import type {
  ParsedSpineBundle,
  SpineClipData,
  SpineClipJson,
  SpineCompanionClip,
} from "./types.js";
import { scaleSpineAtlasText } from "./atlas-scale.js";
import {
  atlasPixelsToBitmap,
  parseAtlasUsesPma,
  prepareSpineAtlasBitmap,
} from "./atlas.js";

function pageScale(
  originalWidth: number,
  originalHeight: number,
  width: number,
  height: number,
): number {
  if (originalWidth === width && originalHeight === height) return 1;
  return width / originalWidth;
}

export async function buildSpineClipData(
  meta: SpineClipJson,
  skeletonBytes: Uint8Array,
  textureBuffers: Array<{
    name: string;
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
  }>,
): Promise<SpineClipData> {
  const pma = parseAtlasUsesPma(meta.atlasText);
  const textures = new Map<string, ImageBitmap>();
  const pageScales = new Map<string, number>();
  try {
    for (const tex of textureBuffers) {
      const prepared = await atlasPixelsToBitmap(
        {
          width: tex.width,
          height: tex.height,
          rgba: tex.rgba,
        },
        { pma },
      );
      textures.set(tex.name, prepared.bitmap);
      pageScales.set(
        tex.name,
        pageScale(tex.width, tex.height, prepared.width, prepared.height),
      );
    }
  } catch (error) {
    for (const bitmap of textures.values()) bitmap.close();
    throw error;
  }

  return {
    petId: meta.petId,
    name: meta.name,
    skeletonBytes,
    atlasText: scaleSpineAtlasText(meta.atlasText, pageScales),
    textures,
    animations: meta.animations,
    scale: meta.scale,
    defaultMix: meta.defaultMix,
  };
}

export async function loadSpineClipPackage(
  meta: SpineClipJson,
  skeletonBytes: ArrayBuffer | Uint8Array,
  textureBitmaps: Map<string, ImageBitmap>,
): Promise<SpineClipData> {
  const pma = parseAtlasUsesPma(meta.atlasText);
  const textures = new Map<string, ImageBitmap>();
  const pageScales = new Map<string, number>();
  for (const [name, bitmap] of textureBitmaps) {
    const texMeta = meta.textures.find((t) => t.name === name);
    if (!texMeta) {
      throw new Error(`meta.json 缺少纹理尺寸: ${name}`);
    }
    const prepared = await prepareSpineAtlasBitmap(
      bitmap,
      texMeta.width,
      texMeta.height,
      pma,
    );
    textures.set(name, prepared.bitmap);
    pageScales.set(
      name,
      pageScale(texMeta.width, texMeta.height, prepared.width, prepared.height),
    );
  }
  const skeleton =
    skeletonBytes instanceof Uint8Array
      ? skeletonBytes
      : new Uint8Array(skeletonBytes);
  return {
    petId: meta.petId,
    name: meta.name,
    skeletonBytes: skeleton,
    atlasText: scaleSpineAtlasText(meta.atlasText, pageScales),
    textures,
    animations: meta.animations,
    scale: meta.scale,
    defaultMix: meta.defaultMix,
  };
}

/** 将同精灵的伴生 Spine 骨架挂载到主包，并合并去重动作列表 */
export function attachSpineCompanions(
  primary: SpineClipData,
  companions: SpineCompanionClip[],
): SpineClipData {
  if (companions.length === 0) return primary;
  const mergedCompanions = [...(primary.companions ?? []), ...companions];
  const animations: string[] = [];
  const seen = new Set<string>();
  const pushAnim = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    animations.push(name);
  };
  for (const name of primary.animations) pushAnim(name);
  for (const companion of mergedCompanions) {
    for (const name of companion.clip.animations) pushAnim(name);
  }
  const petId =
    primary.petId ||
    mergedCompanions.find((item) => item.clip.petId > 0)?.clip.petId ||
    0;
  return {
    ...primary,
    petId,
    animations,
    companions: mergedCompanions,
  };
}

export function closeSpineClipData(clip: SpineClipData): void {
  for (const bitmap of clip.textures.values()) {
    if (bitmap.width > 0 && bitmap.height > 0) {
      bitmap.close();
    }
  }
  clip.textures.clear();
  clip.skeletonBytes = new Uint8Array(0);
  if (clip.companions) {
    for (const companion of clip.companions) {
      closeSpineClipData(companion.clip);
    }
    clip.companions = undefined;
  }
}

export function parsedSpineToJson(data: ParsedSpineBundle): SpineClipJson {
  return {
    petId: data.petId,
    name: data.name,
    atlasText: data.atlasText,
    animations: data.animations,
    scale: data.scale,
    defaultMix: data.defaultMix,
    textures: data.texturePixels.map(({ name, width, height }) => ({
      name,
      width,
      height,
    })),
  };
}
