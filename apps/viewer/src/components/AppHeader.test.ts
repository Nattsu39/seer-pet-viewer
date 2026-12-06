import { computed, createApp, h, nextTick, ref, type App } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import AppHeader from "./AppHeader.vue";
import type { ThemePreference } from "../composables/useViewerSettings";

const settingsState = vi.hoisted(() => ({
  isMobile: false,
  themePreference: "system" as ThemePreference,
}));

const isMobileRef = ref(false);
const themePreferenceRef = ref<ThemePreference>("system");
const autoImportSharedMaterialsRef = ref(true);

const THEME_LABELS: Record<ThemePreference, string> = {
  system: "跟随系统",
  light: "亮色",
  dark: "暗色",
};

const NEXT_THEME_LABELS: Record<ThemePreference, string> = {
  system: "亮色",
  light: "暗色",
  dark: "跟随系统",
};

vi.mock("../composables/useViewerSettings", () => ({
  useViewerSettings: () => ({
    themePreference: themePreferenceRef,
    themeLabel: computed(() => THEME_LABELS[themePreferenceRef.value]),
    nextThemeLabel: computed(() => NEXT_THEME_LABELS[themePreferenceRef.value]),
    toolbarLabel: computed(() => "底部"),
    nextToolbarLabel: computed(() => "侧边"),
    isMobile: isMobileRef,
    autoImportSharedMaterials: autoImportSharedMaterialsRef,
  }),
}));

let app: App | null = null;
let host: HTMLDivElement | null = null;
let resizeCallbacks: Array<() => void> = [];
const OriginalResizeObserver = globalThis.ResizeObserver;

class MockResizeObserver {
  private cb: () => void;
  constructor(cb: () => void) {
    this.cb = cb;
    resizeCallbacks.push(cb);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    resizeCallbacks = resizeCallbacks.filter((item) => item !== this.cb);
  }
}

async function mountHeader(options?: {
  isMobile?: boolean;
  themePreference?: ThemePreference;
  petLoaded?: boolean;
  onCycleTheme?: () => void;
}) {
  isMobileRef.value = options?.isMobile ?? settingsState.isMobile;
  themePreferenceRef.value =
    options?.themePreference ?? settingsState.themePreference;

  host = document.createElement("div");
  document.body.append(host);
  app = createApp({
    render: () =>
      h(AppHeader, {
        petLoaded: options?.petLoaded ?? false,
        sharedMaterialBundleName: "shared.bundle",
        onCycleTheme: options?.onCycleTheme,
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
  resizeCallbacks = [];
  globalThis.ResizeObserver = OriginalResizeObserver;
  vi.clearAllMocks();
});

describe("AppHeader", () => {
  it("enables H1 horizontal scroll state on mobile when the title overflows", async () => {
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;
    const container = await mountHeader({ isMobile: true });

    const heading = container.querySelector<HTMLElement>("h1.header-title")!;
    const textEl = heading.querySelector<HTMLElement>(".header-title-text")!;
    expect(heading.textContent?.trim()).toBe("坚果的赛尔号精灵动画查看器");
    expect(heading.classList.contains("scrolling")).toBe(false);

    Object.defineProperty(heading, "clientWidth", {
      value: 140,
      configurable: true,
    });
    Object.defineProperty(textEl, "scrollWidth", {
      value: 200,
      configurable: true,
    });
    for (const cb of resizeCallbacks) cb();
    await nextTick();

    expect(heading.classList.contains("scrolling")).toBe(true);
    expect(heading.style.getPropertyValue("--title-scroll-distance")).toBe(
      "-60px",
    );
    expect(heading.style.getPropertyValue("--title-scroll-duration")).toMatch(
      /s$/,
    );

    // When enough width becomes available, scrolling stops cleanly.
    Object.defineProperty(heading, "clientWidth", {
      value: 220,
      configurable: true,
    });
    for (const cb of resizeCallbacks) cb();
    await nextTick();
    expect(heading.classList.contains("scrolling")).toBe(false);
  });
});
