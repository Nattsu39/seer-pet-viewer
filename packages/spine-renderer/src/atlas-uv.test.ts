import { describe, expect, it } from "vitest";
import {
  FakeTexture,
  MeshAttachment,
  RegionAttachment,
  SkeletonData,
  Skin,
  TextureAtlas,
  TextureAtlasRegion,
} from "@esotericsoftware/spine-core";
import {
  normalizeAtlasPagesAndRegions,
  recomputeMeshAttachmentUvs,
  recomputeRegionAttachmentUvs,
  recomputeSkeletonAttachmentUvs,
} from "./atlas-uv.js";

const SAMPLE_ATLAS = [
  "1400901_6.png",
  "size:1730,1513",
  "filter:Linear,Linear",
  "pma:true",
  "R_quncheng",
  "bounds:2,1011,531,500",
  "offsets:9,12,546,516",
  "R_rot90",
  "bounds:100,200,300,400",
  "offsets:10,20,330,440",
  "rotate:90",
  "R_weapon_1",
  "bounds:2,168,1603,993",
  "offsets:5,18,1637,1030",
  "rotate:180",
  "YU2_l_yu_img1",
  "bounds:2,634,877,1017",
  "offsets:11,9,893,1041",
  "rotate:270",
].join("\n");

function buildTrimmedCornerRegionUVs(region: TextureAtlasRegion): number[] {
  const left = region.offsetX / region.originalWidth;
  const right = (region.offsetX + region.width) / region.originalWidth;
  const top =
    (region.originalHeight - region.offsetY - region.height) /
    region.originalHeight;
  const bottom =
    (region.originalHeight - region.offsetY) / region.originalHeight;
  // BL, TL, TR, BR
  return [left, bottom, left, top, right, top, right, bottom];
}

describe("atlas-uv", () => {
  it("keeps logical NPOT page size and fixes rotate:270 region u2/v2", () => {
    const atlas = new TextureAtlas(SAMPLE_ATLAS);
    normalizeAtlasPagesAndRegions(
      atlas,
      new Map([["1400901_6.png", { width: 2048, height: 1024 }]]),
    );

    const page = atlas.pages[0]!;
    expect(page.width).toBe(1730);
    expect(page.height).toBe(1513);

    const rot270 = atlas.findRegion("YU2_l_yu_img1")!;
    expect(rot270.degrees).toBe(270);
    expect(rot270.u).toBeCloseTo(2 / 1730, 6);
    expect(rot270.v).toBeCloseTo(634 / 1513, 6);
    expect(rot270.u2).toBeCloseTo((2 + 1017) / 1730, 6);
    expect(rot270.v2).toBeCloseTo((634 + 877) / 1513, 6);
  });

  it("falls back to bitmap pixel size when atlas page omits size:", () => {
    const atlas = new TextureAtlas(
      ["page.png", "filter:Linear,Linear", "item", "bounds:10,20,30,40"].join(
        "\n",
      ),
    );
    normalizeAtlasPagesAndRegions(
      atlas,
      new Map([["page.png", { width: 100, height: 200 }]]),
    );
    const page = atlas.pages[0]!;
    expect(page.width).toBe(100);
    expect(page.height).toBe(200);
    const region = atlas.findRegion("item")!;
    expect(region.u).toBeCloseTo(0.1, 6);
    expect(region.v).toBeCloseTo(0.1, 6);
    expect(region.u2).toBeCloseTo(0.4, 6);
    expect(region.v2).toBeCloseTo(0.3, 6);
  });

  it("recomputes MeshAttachment UVs using logical atlas size instead of resampled POT bitmap size", () => {
    const atlas = new TextureAtlas(SAMPLE_ATLAS);
    normalizeAtlasPagesAndRegions(
      atlas,
      new Map([["1400901_6.png", { width: 2048, height: 1024 }]]),
    );
    // Simulate Unity POT texture (2048x1024) attached to NPOT atlas page (1730x1513)
    atlas.pages[0]!.setTexture(new FakeTexture({ width: 2048, height: 1024 }));

    for (const regionName of [
      "R_quncheng",
      "R_rot90",
      "R_weapon_1",
      "YU2_l_yu_img1",
    ]) {
      const region = atlas.findRegion(regionName)!;
      const mesh = new MeshAttachment(regionName);
      mesh.region = region;
      mesh.regionUVs = buildTrimmedCornerRegionUVs(region);

      // spine-core's updateUVs() uses image.width/height (2048x1024) -> broken UVs
      mesh.updateUVs();
      const brokenMaxV = Math.max(
        mesh.uvs[1]!,
        mesh.uvs[3]!,
        mesh.uvs[5]!,
        mesh.uvs[7]!,
      );
      expect(Math.abs(brokenMaxV - region.v2)).toBeGreaterThan(0.05);

      // Our recompute maps trimmed corners onto the exact region [u,u2] x [v,v2]
      recomputeMeshAttachmentUvs(mesh);
      const us = [mesh.uvs[0]!, mesh.uvs[2]!, mesh.uvs[4]!, mesh.uvs[6]!];
      const vs = [mesh.uvs[1]!, mesh.uvs[3]!, mesh.uvs[5]!, mesh.uvs[7]!];
      expect(Math.min(...us)).toBeCloseTo(region.u, 6);
      expect(Math.max(...us)).toBeCloseTo(region.u2, 6);
      expect(Math.min(...vs)).toBeCloseTo(region.v, 6);
      expect(Math.max(...vs)).toBeCloseTo(region.v2, 6);

      // And matches RegionAttachment UV corner ordering for all 4 orientations
      const quad = new RegionAttachment(regionName);
      quad.setRegion(region);
      recomputeRegionAttachmentUvs(quad);
      for (let i = 0; i < 8; i++) {
        expect(mesh.uvs[i]).toBeCloseTo(quad.uvs[i]!, 6);
      }
    }
  });

  it("recomputes both MeshAttachment and RegionAttachment across SkeletonData skins", () => {
    const atlas = new TextureAtlas(SAMPLE_ATLAS);
    normalizeAtlasPagesAndRegions(
      atlas,
      new Map([["1400901_6.png", { width: 2048, height: 1024 }]]),
    );
    atlas.pages[0]!.setTexture(new FakeTexture({ width: 2048, height: 1024 }));

    const rot270 = atlas.findRegion("YU2_l_yu_img1")!;
    const mesh = new MeshAttachment("YU2_l_yu_img1");
    mesh.region = rot270;
    mesh.regionUVs = buildTrimmedCornerRegionUVs(rot270);
    mesh.updateUVs();

    const quad = new RegionAttachment("YU2_quad");
    quad.setRegion(rot270);

    const skin = new Skin("default");
    skin.setAttachment(0, mesh.name, mesh);
    skin.setAttachment(1, quad.name, quad);
    const data = new SkeletonData();
    data.skins.push(skin);

    recomputeSkeletonAttachmentUvs(data);

    for (let i = 0; i < 8; i++) {
      expect(mesh.uvs[i]).toBeCloseTo(quad.uvs[i]!, 6);
    }
    expect(quad.uvs[0]).toBeCloseTo(rot270.u, 6);
    expect(quad.uvs[1]).toBeCloseTo(rot270.v, 6);
    expect(quad.uvs[2]).toBeCloseTo(rot270.u2, 6);
    expect(quad.uvs[3]).toBeCloseTo(rot270.v, 6);
    expect(quad.uvs[4]).toBeCloseTo(rot270.u2, 6);
    expect(quad.uvs[5]).toBeCloseTo(rot270.v2, 6);
    expect(quad.uvs[6]).toBeCloseTo(rot270.u, 6);
    expect(quad.uvs[7]).toBeCloseTo(rot270.v2, 6);
  });
});
