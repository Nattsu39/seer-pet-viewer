import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildPetAnimIndex } from "./pet-index-builder.mjs";

const HASH_A = "5d175cadba40e4c10e195be0fc1610bd";
const HASH_B = "9fb8a418bc83bee3364708ec101f26a5";
const HASH_C = "11111111111111111111111111111111";
const HASH_D = "22222222222222222222222222222222";

describe("buildPetAnimIndex companion spine bundles", () => {
  it("attaches pskilltimeline_spines_{id}_base onto the single primary entry", () => {
    const manifest = {
      packageVersion: "20261231190350",
      assets: [],
      bundles: [
        {
          bundleName: "pskilltimeline_spines_1400901",
          fileHash: HASH_A,
          fileSize: 9824772n,
        },
        {
          bundleName: "pskilltimeline_spines_1400901_base",
          fileHash: HASH_B,
          fileSize: 3150955n,
        },
        {
          bundleName: "pskilltimeline_spines_1400901_fx",
          fileHash: HASH_C,
          fileSize: 6_000_000n,
        },
        {
          bundleName: "pskilltimeline_videos_1400901",
          fileHash: HASH_D,
          fileSize: 17525648n,
        },
      ],
    };

    const index = buildPetAnimIndex(manifest, {
      mirroredNames: new Set([
        "pskilltimeline_spines_1400901",
        "pskilltimeline_spines_1400901_fx",
      ]),
    });

    assert.equal(index.entries.length, 1);
    const entry = index.entries[0];
    assert.equal(entry.id, 1400901);
    assert.equal(entry.kind, "spine");
    assert.equal(entry.name, "pskilltimeline_spines_1400901");
    assert.equal(entry.mirrored, true);
    assert.deepEqual(entry.companionBundles, [
      {
        suffix: "base",
        name: "pskilltimeline_spines_1400901_base",
        path: HASH_B,
        fileSize: 3150955,
      },
      {
        suffix: "fx",
        name: "pskilltimeline_spines_1400901_fx",
        path: HASH_C,
        fileSize: 6_000_000,
        mirrored: true,
      },
    ]);
  });
});
