import { createApp, h, nextTick, ref, type App } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import PetViewer from "./PetViewer.vue";
import type { PetClip } from "../composables/usePetLoader";

const mocks = vi.hoisted(() => ({
  exporting: false,
}));

function createMockPlayer() {
  return {
    setOnViewportChange: vi.fn(),
    setOnFrameChange: vi.fn(),
    mount: vi.fn().mockResolvedValue(undefined),
    enablePan: vi.fn(),
    setSequence: vi.fn(),
    setLoop: vi.fn(),
    setSpeed: vi.fn(),
    subscribe: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    fitToView: vi.fn(),
    destroy: vi.fn(),
  };
}

vi.mock("@seer-pet-anim/swf-renderer", () => ({
  SwfPlayer: vi.fn(() => createMockPlayer()),
}));
vi.mock("@seer-pet-anim/spine-renderer", () => ({
  SpinePlayer: vi.fn(() => createMockPlayer()),
}));
vi.mock("@seer-pet-anim/swf-bundle", () => ({
  ensureSwfClipAtlas: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../composables/useAnimationExport", () => ({
  useAnimationExport: () => ({
    exporting: ref(mocks.exporting),
    exportError: ref<string | null>(null),
    exportNotice: ref<string | null>(null),
    exportMaxSide: ref(4096),
    exportProgressLabel: ref(""),
    mp4UnavailableReason: ref(""),
    exportBlocked: ref(false),
    canCancelExport: ref(false),
    cancelExport: vi.fn(),
    exportFormat: ref("webp"),
    exportScale: ref(1),
    exportBackground: ref(false),
    runExport: vi.fn().mockResolvedValue(undefined),
  }),
}));

const samplePet: PetClip = {
  type: "spine",
  clip: {
    petId: 1001,
    animations: ["await", "attack"],
  } as unknown as Extract<PetClip, { type: "spine" }>["clip"],
};

let app: App | null = null;
let host: HTMLDivElement | null = null;

async function mountViewer(isMobile: boolean) {
  host = document.createElement("div");
  document.body.append(host);
  app = createApp({
    render: () =>
      h(PetViewer, {
        pet: samplePet,
        toolbarPosition: "bottom",
        isMobile,
      }),
  });
  app.mount(host);
  await nextTick();
  return host;
}

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  mocks.exporting = false;
  vi.clearAllMocks();
});

describe("PetViewer mobile export UI", () => {
  it("moves both animation and SWF export into the mobile ExportModal triggered by the floating button", async () => {
    const container = await mountViewer(true);

    const canvasStage = container.querySelector(".canvas-stage");
    const fab = canvasStage?.querySelector<HTMLButtonElement>(
      "button.mobile-export-fab",
    );
    expect(fab).not.toBeNull();
    expect(fab?.getAttribute("aria-label")).toBe("导出");

    const controls = container.querySelector("aside.controls");
    expect(controls).not.toBeNull();
    expect(controls?.querySelector("button.export-open-btn")).toBeNull();
    expect(controls?.querySelector('form[aria-label="SWF 导出"]')).toBeNull();
    const controlsExportBtns = Array.from(
      controls?.querySelectorAll("button") ?? [],
    ).filter((btn) => btn.textContent?.includes("导出"));
    expect(controlsExportBtns).toHaveLength(0);

    // Collapsing the mobile controls menu keeps the floating export button visible
    // and does not duplicate an export button inside the collapsed bar.
    const collapseBtn = controls?.querySelector<HTMLButtonElement>(
      'button[aria-label="收起控制栏"]',
    );
    expect(collapseBtn).not.toBeNull();
    collapseBtn!.click();
    await nextTick();

    const collapsedBar = controls?.querySelector(".controls-collapsed-bar");
    expect(collapsedBar).not.toBeNull();
    expect(
      Array.from(collapsedBar?.querySelectorAll("button") ?? []).some((btn) =>
        btn.textContent?.includes("导出"),
      ),
    ).toBe(false);
    expect(
      canvasStage?.querySelector("button.mobile-export-fab"),
    ).not.toBeNull();

    // Clicking the floating button opens the ExportModal with animation + SWF tabs.
    fab!.click();
    await nextTick();
    const modal = document.body.querySelector('.export-modal[role="dialog"]');
    expect(modal).not.toBeNull();
    expect(modal?.querySelector("#export-modal-title")?.textContent).toBe(
      "导出",
    );

    const tabs = Array.from(
      modal?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [],
    );
    expect(tabs.map((t) => t.textContent?.trim())).toEqual([
      "导出动画",
      "导出 SWF",
    ]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(
      modal?.querySelector<HTMLElement>(".export-swf-panel")?.style.display,
    ).toBe("none");

    // Switching to the SWF tab reveals SWF export controls inside the modal.
    tabs[1]!.click();
    await nextTick();
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(
      modal?.querySelector<HTMLElement>(".export-swf-panel")?.style.display,
    ).not.toBe("none");
    expect(modal?.querySelector('form[aria-label="SWF 导出"]')).not.toBeNull();
    expect(
      Array.from(
        modal?.querySelectorAll(".export-modal-footer button") ?? [],
      ).map((b) => b.textContent?.trim()),
    ).toEqual(["关闭"]);
  });

  it("keeps desktop export controls and SWF export inside the controls panel", async () => {
    const container = await mountViewer(false);

    expect(container.querySelector("button.mobile-export-fab")).toBeNull();
    expect(
      container.querySelector("aside.controls .export-group"),
    ).not.toBeNull();
    expect(
      container.querySelector('aside.controls form[aria-label="SWF 导出"]'),
    ).not.toBeNull();
  });
});
