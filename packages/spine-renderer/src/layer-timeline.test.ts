import { describe, expect, it } from "vitest";
import {
  AlphaTimeline,
  Animation,
  BoneData,
  Color,
  RegionAttachment,
  Skeleton,
  SkeletonData,
  Skin,
  SlotData,
  TextureAtlasRegion,
  TranslateTimeline,
} from "@esotericsoftware/spine-core";
import {
  applySpineSequencePose,
  buildSpineSequencePlans,
  type SpineLayerRef,
} from "./layer-timeline.js";
import { computeVisibleSkeletonBounds } from "./visible-bounds.js";

function makeRegion(name: string, x: number, y: number, w: number, h: number) {
  const att = new RegionAttachment(name);
  const region = new TextureAtlasRegion();
  region.x = 0;
  region.y = 0;
  region.width = w;
  region.height = h;
  region.originalWidth = w;
  region.originalHeight = h;
  region.degrees = 0;
  region.u = 0;
  region.v = 0;
  region.u2 = 1;
  region.v2 = 1;
  att.setRegion(region);
  att.x = x;
  att.y = y;
  att.width = w;
  att.height = h;
  att.updateOffset();
  return att;
}

function makeSkeletonWithRects(
  slotsSpec: Array<{
    name: string;
    x: number;
    y: number;
    w: number;
    h: number;
    alpha?: number;
  }>,
  animations: Animation[] = [],
): Skeleton {
  const data = new SkeletonData();
  const root = new BoneData(0, "root", null);
  data.bones.push(root);
  for (let i = 0; i < slotsSpec.length; i++) {
    const spec = slotsSpec[i]!;
    const bone = new BoneData(i + 1, `bone_${spec.name}`, root);
    data.bones.push(bone);
    const slot = new SlotData(i, spec.name, bone);
    slot.color.set(1, 1, 1, spec.alpha ?? 1);
    slot.attachmentName = spec.name;
    data.slots.push(slot);
  }
  const skin = new Skin("default");
  for (let i = 0; i < slotsSpec.length; i++) {
    const spec = slotsSpec[i]!;
    const att = makeRegion(spec.name, spec.x, spec.y, spec.w, spec.h);
    skin.setAttachment(i, spec.name, att);
  }
  data.defaultSkin = skin;
  data.skins.push(skin);
  data.animations = animations;
  const skel = new Skeleton(data);
  skel.setToSetupPose();
  skel.updateWorldTransform();
  return skel;
}

function makeAlphaTimeline(
  slotIndex: number,
  frames: Array<[number, number]>,
): AlphaTimeline {
  const tl = new AlphaTimeline(frames.length, 0, slotIndex);
  frames.forEach(([t, a], i) => tl.setFrame(i, t, a));
  return tl;
}

function makeTranslateTimeline(
  boneIndex: number,
  frames: Array<[number, number, number]>,
): TranslateTimeline {
  const tl = new TranslateTimeline(frames.length, 0, boneIndex);
  frames.forEach(([t, x, y], i) => tl.setFrame(i, t, x, y));
  return tl;
}

describe("computeVisibleSkeletonBounds", () => {
  it("ignores alpha=0 slots so hidden starters do not expand bounds", () => {
    const skel = makeSkeletonWithRects([
      { name: "visible", x: 0, y: 0, w: 20, h: 40, alpha: 1 },
      { name: "hidden", x: 500, y: -300, w: 100, h: 100, alpha: 0 },
    ]);

    const bounds = computeVisibleSkeletonBounds([skel]);
    expect(bounds).not.toBeNull();
    expect(bounds!.minX).toBeCloseTo(-10, 4);
    expect(bounds!.minY).toBeCloseTo(-20, 4);
    expect(bounds!.maxX).toBeCloseTo(10, 4);
    expect(bounds!.maxY).toBeCloseTo(20, 4);
  });

  it("returns null when all slots are fully transparent", () => {
    const skel = makeSkeletonWithRects([
      { name: "hidden1", x: 0, y: 0, w: 20, h: 20, alpha: 0 },
      { name: "hidden2", x: 50, y: 50, w: 20, h: 20, alpha: 0 },
    ]);
    expect(computeVisibleSkeletonBounds([skel])).toBeNull();
  });

  it("skips attachments whose own color alpha is 0", () => {
    const skel = makeSkeletonWithRects([
      { name: "main", x: 0, y: 0, w: 10, h: 10, alpha: 1 },
    ]);
    const att = skel.slots[0]!.getAttachment() as RegionAttachment;
    att.color.setFromColor(new Color(1, 1, 1, 0));
    expect(computeVisibleSkeletonBounds([skel])).toBeNull();
  });
});

describe("buildSpineSequencePlans & applySpineSequencePose", () => {
  function createCompositeLayers(): SpineLayerRef[] {
    const primaryAwait = new Animation(
      "await",
      [
        makeTranslateTimeline(1, [
          [0, 10, 0],
          [8, 10, 0],
        ]),
      ],
      8,
    );
    const primaryAttack = new Animation(
      "attack",
      [
        makeTranslateTimeline(1, [
          [0, 100, 0],
          [3.67, 100, 0],
        ]),
      ],
      3.67,
    );
    const primary = makeSkeletonWithRects(
      [{ name: "hero", x: 0, y: 0, w: 20, h: 20, alpha: 1 }],
      [primaryAwait, primaryAttack],
    );

    const compAttack1 = new Animation(
      "attack1",
      [
        makeAlphaTimeline(0, [
          [0, 0],
          [2.57, 0],
          [2.6, 1],
          [5.27, 0],
        ]),
      ],
      5.27,
    );
    const compCp1 = new Animation(
      "cp1",
      [
        makeAlphaTimeline(1, [
          [0, 0],
          [2.6, 0],
          [2.63, 1],
          [6.1, 0],
        ]),
      ],
      6.1,
    );
    const compStandalone = new Animation(
      "custom_solo",
      [makeAlphaTimeline(0, [[0, 1]])],
      2,
    );
    const companion = makeSkeletonWithRects(
      [
        { name: "ls", x: -40, y: 0, w: 20, h: 20, alpha: 0 },
        { name: "bbh", x: 40, y: 0, w: 20, h: 20, alpha: 0 },
      ],
      [compAttack1, compCp1, compStandalone],
    );

    return [
      { kind: "primary", id: "primary", skeleton: primary },
      { kind: "companion", id: "base", skeleton: companion },
    ];
  }

  it("pairs attack1 (by base name) and cp1 (by delayed entry) with primary attack -> await", () => {
    const layers = createCompositeLayers();
    const plans = buildSpineSequencePlans(layers);

    expect(plans.map((p) => p.name)).toEqual([
      "await",
      "attack",
      "attack1",
      "cp1",
      "custom_solo",
    ]);

    const attack1Plan = plans.find((p) => p.name === "attack1")!;
    expect(attack1Plan.isCompanionSequence).toBe(true);
    expect(attack1Plan.primaryLeadIn?.name).toBe("attack");
    expect(attack1Plan.primaryIdle?.name).toBe("await");
    expect(attack1Plan.duration).toBeCloseTo(5.27, 2);

    const cp1Plan = plans.find((p) => p.name === "cp1")!;
    expect(cp1Plan.primaryLeadIn?.name).toBe("attack");
    expect(cp1Plan.primaryIdle?.name).toBe("await");
    expect(cp1Plan.duration).toBeCloseTo(6.1, 2);

    const soloPlan = plans.find((p) => p.name === "custom_solo")!;
    expect(soloPlan.primaryLeadIn).toBeNull();
    expect(soloPlan.primaryIdle?.name).toBe("await");
  });

  it("transitions primary from attack to await after lead-in duration and respects layer mode", () => {
    const layers = createCompositeLayers();
    const plans = buildSpineSequencePlans(layers);
    const cp1 = plans.find((p) => p.name === "cp1")!;

    // t = 1.0s: primary in attack (bone x=100), companion still transparent
    let order = applySpineSequencePose(
      layers,
      cp1,
      1.0,
      "companion-front",
      false,
    );
    expect(order).toEqual([0, 1]);
    expect(layers[0]!.skeleton.bones[1]!.x).toBeCloseTo(100);
    expect(layers[1]!.skeleton.slots[1]!.color.a).toBeCloseTo(0);

    // t = 4.0s: primary transitioned to await (bone x=10), companion visible
    order = applySpineSequencePose(layers, cp1, 4.0, "primary-front", false);
    expect(order).toEqual([1, 0]);
    expect(layers[0]!.skeleton.bones[1]!.x).toBeCloseTo(10);
    expect(layers[1]!.skeleton.slots[1]!.color.a).toBeGreaterThan(0.5);

    // companion-only hides primary for companion sequence
    order = applySpineSequencePose(layers, cp1, 4.0, "companion-only", false);
    expect(order).toEqual([1]);

    // primary-only sequence still draws primary even when mode is companion-only
    const awaitPlan = plans.find((p) => p.name === "await")!;
    order = applySpineSequencePose(
      layers,
      awaitPlan,
      1.0,
      "companion-only",
      true,
    );
    expect(order).toEqual([0]);
  });
});
