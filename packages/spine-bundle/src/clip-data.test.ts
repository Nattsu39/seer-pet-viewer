import { describe, expect, it, vi } from "vitest";
import { attachSpineCompanions, closeSpineClipData } from "./clip-data.js";
import type { SpineClipData } from "./types.js";

function makeFakeBitmap(width = 16, height = 16): ImageBitmap {
  return {
    width,
    height,
    close: vi.fn(),
  } as unknown as ImageBitmap;
}

function makeClip(overrides: Partial<SpineClipData> = {}): SpineClipData {
  return {
    petId: 1400901,
    name: "1400901_SkeletonData",
    skeletonBytes: new Uint8Array([1, 2, 3]),
    atlasText: "1400901.png\nsize:16,16\npma:true\n",
    textures: new Map([["1400901.png", makeFakeBitmap()]]),
    animations: ["appear", "attack", "await", "hited"],
    scale: 0.01,
    defaultMix: 0.2,
    ...overrides,
  };
}

describe("attachSpineCompanions", () => {
  it("merges companion animations without duplicates and preserves order", () => {
    const primary = makeClip();
    const base = makeClip({
      name: "base_SkeletonData",
      animations: ["attack", "attack1", "cp1", "sa1"],
    });
    const combined = attachSpineCompanions(primary, [
      { id: "base", clip: base },
    ]);

    expect(combined.animations).toEqual([
      "appear",
      "attack",
      "await",
      "hited",
      "attack1",
      "cp1",
      "sa1",
    ]);
    expect(combined.companions).toHaveLength(1);
    expect(combined.companions?.[0]?.id).toBe("base");
  });

  it("fills petId from companion when primary has petId 0", () => {
    const primary = makeClip({ petId: 0 });
    const base = makeClip({ petId: 1400901, animations: ["cp1"] });
    const combined = attachSpineCompanions(primary, [
      { id: "base", clip: base },
    ]);
    expect(combined.petId).toBe(1400901);
  });
});

describe("closeSpineClipData", () => {
  it("recursively closes textures on both primary and companion clips", () => {
    const primaryTex = makeFakeBitmap();
    const companionTex = makeFakeBitmap();
    const primary = makeClip({
      textures: new Map([["main.png", primaryTex]]),
    });
    const base = makeClip({
      textures: new Map([["base.png", companionTex]]),
      animations: ["cp1"],
    });
    const combined = attachSpineCompanions(primary, [
      { id: "base", clip: base },
    ]);

    closeSpineClipData(combined);

    expect(primaryTex.close).toHaveBeenCalledOnce();
    expect(companionTex.close).toHaveBeenCalledOnce();
    expect(combined.textures.size).toBe(0);
    expect(base.textures.size).toBe(0);
    expect(combined.companions).toBeUndefined();
  });
});
