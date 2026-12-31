import { describe, expect, it } from "vitest";
import { findPetIndexEntry, parsePetDeepLink } from "./pet-deep-link";
import { getAnimationLabel } from "./animation-labels";
import type { PetAnimIndexEntry } from "./pet-anim-index";

describe("pet-deep-link with split Spine bundles", () => {
  const entries: PetAnimIndexEntry[] = [
    {
      id: 1400901,
      kind: "spine",
      name: "pskilltimeline_spines_1400901",
      path: "5d175cadba40e4c10e195be0fc1610bd",
      fileSize: 9824772,
      mirrored: true,
      companionBundles: [
        {
          suffix: "base",
          name: "pskilltimeline_spines_1400901_base",
          path: "9fb8a418bc83bee3364708ec101f26a5",
          fileSize: 3150955,
        },
      ],
    },
  ];

  it("parses primary and companion spine bundle names to the same entry", () => {
    const primary = parsePetDeepLink("?pet=pskilltimeline_spines_1400901");
    const companion = parsePetDeepLink(
      "?pet=pskilltimeline_spines_1400901_base",
    );
    expect(primary).toEqual({
      petId: 1400901,
      kind: "spine",
    });
    expect(companion).toEqual({
      petId: 1400901,
      kind: "spine",
    });
    expect(findPetIndexEntry(entries, companion!)?.name).toBe(
      "pskilltimeline_spines_1400901",
    );
  });
});

describe("getAnimationLabel", () => {
  it("formats numbered animation variants like attack1, cp1, sa1", () => {
    expect(getAnimationLabel("attack")).toBe("物攻");
    expect(getAnimationLabel("attack1")).toBe("物攻 1");
    expect(getAnimationLabel("cp1")).toBe("属性 1");
    expect(getAnimationLabel("sa1")).toBe("特攻 1");
    expect(getAnimationLabel("transform2")).toBe("变身 2");
    expect(getAnimationLabel("kong")).toBe("kong");
  });
});
