import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpineClipData } from "@seer-pet-anim/spine-bundle";
import type { PetAnimIndex, PetAnimIndexEntry } from "../lib/pet-anim-index";

vi.mock("../lib/bundle-metadata", () => ({
  readBundleMetadata: vi.fn(),
}));

vi.mock("../lib/pet-anim-index", async () => {
  const actual = await vi.importActual<typeof import("../lib/pet-anim-index")>(
    "../lib/pet-anim-index",
  );
  return {
    ...actual,
    loadPetAnimIndex: vi.fn(),
  };
});

vi.mock("../lib/remote-bundle", async () => {
  const actual = await vi.importActual<typeof import("../lib/remote-bundle")>(
    "../lib/remote-bundle",
  );
  return {
    ...actual,
    fetchBundleFromIndex: vi.fn(),
    isRemoteBundleEnabled: vi.fn(() => true),
  };
});

vi.mock("@seer-pet-anim/spine-bundle", async () => {
  const actual = await vi.importActual<
    typeof import("@seer-pet-anim/spine-bundle")
  >("@seer-pet-anim/spine-bundle");
  return {
    ...actual,
    parseSpineBundleInWorker: vi.fn(),
  };
});

import { parseSpineBundleInWorker } from "@seer-pet-anim/spine-bundle";
import { readBundleMetadata } from "../lib/bundle-metadata";
import { loadPetAnimIndex } from "../lib/pet-anim-index";
import {
  fetchBundleFromIndex,
  isRemoteBundleEnabled,
} from "../lib/remote-bundle";
import { usePetLoader } from "./usePetLoader";

const ENTRY_1400901: PetAnimIndexEntry = {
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
};

const INDEX_FIXTURE: PetAnimIndex = {
  version: "20261231190350",
  updatedAt: "2026-12-31T00:00:00.000Z",
  sharedBundles: [],
  entries: [ENTRY_1400901],
};

function makeSpineClip(
  petId: number,
  name: string,
  animations: string[],
): SpineClipData {
  return {
    petId,
    name,
    skeletonBytes: new Uint8Array([1, 2]),
    atlasText: "a.png\nsize:8,8\npma:true\n",
    textures: new Map(),
    animations,
    scale: 0.01,
    defaultMix: 0.2,
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("usePetLoader split Spine companion support", () => {
  it("downloads and combines companion Spine bundles during remote load", async () => {
    vi.mocked(fetchBundleFromIndex).mockImplementation(async (item) => {
      if (item.name === ENTRY_1400901.name) return new ArrayBuffer(16);
      if (item.name === "pskilltimeline_spines_1400901_base")
        return new ArrayBuffer(8);
      throw new Error(`unexpected fetch: ${item.name}`);
    });
    vi.mocked(parseSpineBundleInWorker).mockImplementation(
      async (_buf, fileName) => {
        if (fileName.includes("_base")) {
          return makeSpineClip(1400901, "base_SkeletonData", [
            "attack1",
            "cp1",
            "sa1",
          ]);
        }
        return makeSpineClip(1400901, "1400901_SkeletonData", [
          "appear",
          "attack",
          "await",
          "hited",
        ]);
      },
    );

    const loader = usePetLoader();
    await loader.loadBundleFromRemote(ENTRY_1400901, []);

    expect(loader.error.value).toBeNull();
    expect(loader.pet.value?.type).toBe("spine");
    if (loader.pet.value?.type === "spine") {
      expect(loader.pet.value.clip.animations).toEqual([
        "appear",
        "attack",
        "await",
        "hited",
        "attack1",
        "cp1",
        "sa1",
      ]);
      expect(loader.pet.value.clip.companions).toHaveLength(1);
      expect(loader.pet.value.clip.companions?.[0]?.id).toBe("base");
    }
  });

  it("records failed companion bundle in remoteLoadContext when companion download fails", async () => {
    vi.mocked(fetchBundleFromIndex).mockImplementation(async (item) => {
      if (item.name === ENTRY_1400901.name) return new ArrayBuffer(16);
      throw new Error("下载失败（HTTP 502）");
    });

    const loader = usePetLoader();
    await loader.loadBundleFromRemote(ENTRY_1400901, []);

    expect(loader.pet.value).toBeNull();
    expect(loader.error.value).toContain("502");
    expect(loader.remoteLoadContext.value?.failedBundle?.name).toBe(
      "pskilltimeline_spines_1400901_base",
    );
  });

  it("supports importing primary and companion Spine files together locally (even by hash)", async () => {
    vi.mocked(loadPetAnimIndex).mockResolvedValue(INDEX_FIXTURE);
    vi.mocked(readBundleMetadata).mockResolvedValue("spine");
    vi.mocked(parseSpineBundleInWorker).mockImplementation(
      async (_buf, fileName) => {
        if (fileName === "9fb8a418bc83bee3364708ec101f26a5") {
          return makeSpineClip(0, "base_SkeletonData", [
            "attack1",
            "cp1",
            "sa1",
          ]);
        }
        return makeSpineClip(0, "1400901_SkeletonData", [
          "appear",
          "attack",
          "await",
          "hited",
        ]);
      },
    );

    const loader = usePetLoader();
    const baseFile = new File(
      [new Uint8Array(8)],
      "9fb8a418bc83bee3364708ec101f26a5",
    );
    const mainFile = new File(
      [new Uint8Array(16)],
      "5d175cadba40e4c10e195be0fc1610bd",
    );
    await loader.loadBundleFile([baseFile, mainFile]);

    expect(loader.error.value).toBeNull();
    expect(loader.pet.value?.type).toBe("spine");
    if (loader.pet.value?.type === "spine") {
      expect(loader.pet.value.clip.petId).toBe(1400901);
      expect(loader.pet.value.clip.companions?.[0]?.id).toBe("base");
      expect(loader.pet.value.clip.animations).toContain("cp1");
    }
  });

  it("gracefully degrades with a warning when local primary auto-fetch of companion fails", async () => {
    vi.mocked(loadPetAnimIndex).mockResolvedValue(INDEX_FIXTURE);
    vi.mocked(isRemoteBundleEnabled).mockReturnValue(true);
    vi.mocked(readBundleMetadata).mockResolvedValue("spine");
    vi.mocked(fetchBundleFromIndex).mockRejectedValue(
      new Error("网络连接失败"),
    );
    vi.mocked(parseSpineBundleInWorker).mockResolvedValue(
      makeSpineClip(1400901, "1400901_SkeletonData", [
        "appear",
        "attack",
        "await",
        "hited",
      ]),
    );

    const loader = usePetLoader();
    const mainFile = new File(
      [new Uint8Array(16)],
      "pskilltimeline_spines_1400901.bundle",
    );
    await loader.loadBundleFile(mainFile);

    expect(loader.error.value).toBeNull();
    expect(loader.pet.value?.type).toBe("spine");
    expect(
      loader.warnings.value.some(
        (w) =>
          typeof w === "string" &&
          w.includes("pskilltimeline_spines_1400901_base"),
      ),
    ).toBe(true);
  });

  it("resolves petId from index when importing a standalone companion bundle by hash", async () => {
    vi.mocked(loadPetAnimIndex).mockResolvedValue(INDEX_FIXTURE);
    vi.mocked(readBundleMetadata).mockResolvedValue("spine");
    vi.mocked(parseSpineBundleInWorker).mockResolvedValue(
      makeSpineClip(0, "base_SkeletonData", ["attack1", "cp1", "sa1"]),
    );

    const loader = usePetLoader();
    const baseFile = new File(
      [new Uint8Array(8)],
      "9fb8a418bc83bee3364708ec101f26a5",
    );
    await loader.loadBundleFile(baseFile);

    expect(loader.error.value).toBeNull();
    expect(loader.pet.value?.type).toBe("spine");
    if (loader.pet.value?.type === "spine") {
      expect(loader.pet.value.clip.petId).toBe(1400901);
    }
  });
});
