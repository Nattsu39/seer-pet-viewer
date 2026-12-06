<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useViewerSettings } from "../composables/useViewerSettings";
import { lockBodyScroll, unlockBodyScroll } from "../lib/bodyScrollLock";

const props = defineProps<{
  petLoaded: boolean;
  sharedMaterialBundleName: string;
  /** 战斗布局模式下工具栏位置无效果，禁用切换按钮 */
  toolbarToggleDisabled?: boolean;
}>();

const emit = defineEmits<{
  cycleTheme: [];
  toggleToolbarPosition: [];
  fileInput: [e: Event];
  spineClipInput: [e: Event];
  materialInput: [e: Event];
  reset: [];
}>();

const {
  themePreference,
  themeLabel,
  nextThemeLabel,
  toolbarLabel,
  nextToolbarLabel,
  isMobile,
  autoImportSharedMaterials,
} = useViewerSettings();

const showInfoMenu = ref(false);
const showMobileMenu = ref(false);
const infoMenuRef = ref<HTMLElement | null>(null);
const titleViewportRef = ref<HTMLElement | null>(null);
const titleTextRef = ref<HTMLElement | null>(null);
const titleOverflowPx = ref(0);
let titleResizeObserver: ResizeObserver | null = null;

const titleScrollStyle = computed(() => {
  if (!isMobile.value || titleOverflowPx.value <= 0) return undefined;
  const duration = Math.max(
    4,
    Number((titleOverflowPx.value / 24 + 2.4).toFixed(2)),
  );
  return {
    "--title-scroll-distance": `-${titleOverflowPx.value}px`,
    "--title-scroll-duration": `${duration}s`,
  } as Record<string, string>;
});

function updateTitleOverflow() {
  if (!isMobile.value || !titleViewportRef.value || !titleTextRef.value) {
    titleOverflowPx.value = 0;
    return;
  }
  const overflow = Math.ceil(
    titleTextRef.value.scrollWidth - titleViewportRef.value.clientWidth,
  );
  titleOverflowPx.value = Math.max(0, overflow);
}

function toggleInfoMenu(e: MouseEvent) {
  e.stopPropagation();
  showInfoMenu.value = !showInfoMenu.value;
  showMobileMenu.value = false;
}

function toggleMobileMenu(e: MouseEvent) {
  e.stopPropagation();
  showMobileMenu.value = !showMobileMenu.value;
  showInfoMenu.value = false;
}

function onDocClick(e: MouseEvent) {
  const target = e.target as Node;
  if (
    showInfoMenu.value &&
    infoMenuRef.value &&
    !infoMenuRef.value.contains(target)
  ) {
    showInfoMenu.value = false;
  }
}

function closeMobileMenu() {
  showMobileMenu.value = false;
}

watch(showMobileMenu, (open) => {
  if (open) lockBodyScroll();
  else unlockBodyScroll();
});

watch([isMobile, () => props.petLoaded], () => {
  void nextTick(updateTitleOverflow);
});

onMounted(() => {
  document.addEventListener("click", onDocClick);
  updateTitleOverflow();
  if (typeof ResizeObserver !== "undefined") {
    titleResizeObserver = new ResizeObserver(updateTitleOverflow);
    if (titleViewportRef.value) {
      titleResizeObserver.observe(titleViewportRef.value);
    }
    if (titleTextRef.value) {
      titleResizeObserver.observe(titleTextRef.value);
    }
  }
});
onUnmounted(() => {
  document.removeEventListener("click", onDocClick);
  titleResizeObserver?.disconnect();
  titleResizeObserver = null;
  if (showMobileMenu.value) unlockBodyScroll();
});
</script>

<template>
  <header class="header">
    <div class="header-brand">
      <div class="header-title-row">
        <h1
          ref="titleViewportRef"
          class="header-title"
          :class="{ scrolling: isMobile && titleOverflowPx > 0 }"
          :style="titleScrollStyle"
        >
          <span ref="titleTextRef" class="header-title-text"
            >坚果的赛尔号精灵动画查看器</span
          >
        </h1>
        <div ref="infoMenuRef" class="info-menu">
          <button
            type="button"
            class="info-btn"
            aria-label="关于与联系方式"
            :aria-expanded="showInfoMenu"
            @click="toggleInfoMenu"
          >
            i
          </button>
          <div
            v-if="showInfoMenu"
            class="info-popover"
            role="dialog"
            aria-label="关于与联系方式"
          >
            <a
              href="https://github.com/Nattsu39/seer-pet-viewer"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub项目链接
            </a>
            <a
              href="https://space.bilibili.com/31797289"
              target="_blank"
              rel="noopener noreferrer"
            >
              作者的B站主页
            </a>
            <a href="mailto:nattsu39@outlook.com">联系方式（邮箱）</a>
          </div>
        </div>
      </div>
    </div>

    <div class="header-actions">
      <button
        type="button"
        class="header-btn btn-setting theme-icon-btn"
        :aria-label="`切换主题（当前：${themeLabel}，下次：${nextThemeLabel}）`"
        :title="`切换主题（当前：${themeLabel}，下次：${nextThemeLabel}）`"
        :data-theme-preference="themePreference"
        @click="emit('cycleTheme')"
      >
        <svg
          v-if="themePreference === 'light'"
          class="theme-icon"
          viewBox="0 0 20 20"
          fill="none"
          aria-hidden="true"
        >
          <circle
            cx="10"
            cy="10"
            r="3.75"
            stroke="currentColor"
            stroke-width="1.75"
          />
          <path
            d="M10 2.25v2m0 11.5v2M2.25 10h2m11.5 0h2M4.52 4.52l1.41 1.41m8.14 8.14 1.41 1.41M15.48 4.52l-1.41 1.41m-8.14 8.14-1.41 1.41"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
          />
        </svg>
        <svg
          v-else-if="themePreference === 'dark'"
          class="theme-icon"
          viewBox="0 0 20 20"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M16.25 12.2A6.5 6.5 0 0 1 7.8 3.75a6.5 6.5 0 1 0 8.45 8.45Z"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <svg
          v-else
          class="theme-icon"
          viewBox="0 0 20 20"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="2.75"
            y="3.75"
            width="14.5"
            height="10"
            rx="1.75"
            stroke="currentColor"
            stroke-width="1.75"
          />
          <path
            d="M7.25 16.5h5.5M10 13.75v2.75"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
          />
        </svg>
      </button>

      <button
        v-if="!isMobile"
        type="button"
        class="header-btn btn-setting"
        :disabled="toolbarToggleDisabled"
        :title="
          toolbarToggleDisabled
            ? '工具栏位置仅单宠查看模式可用'
            : `切换工具栏位置（当前：${toolbarLabel}，下次：${nextToolbarLabel}）`
        "
        @click="emit('toggleToolbarPosition')"
      >
        工具栏：{{ toolbarLabel }}
      </button>

      <template v-if="!isMobile">
        <label class="btn primary">
          导入 Bundle
          <input
            type="file"
            hidden
            multiple
            @change="emit('fileInput', $event)"
          />
        </label>
        <label class="btn">
          导入 .swfclip
          <input
            type="file"
            hidden
            multiple
            webkitdirectory
            @change="emit('fileInput', $event)"
          />
        </label>
        <label class="btn">
          导入 .spineclip
          <input
            type="file"
            hidden
            multiple
            webkitdirectory
            @change="emit('spineClipInput', $event)"
          />
        </label>
        <label
          class="btn"
          :title="`导入 FlashTools 共享 SWF 材质：${sharedMaterialBundleName}`"
        >
          导入共享材质
          <input
            type="file"
            hidden
            accept=".bundle"
            @change="emit('materialInput', $event)"
          />
        </label>
        <label class="import-option">
          <input v-model="autoImportSharedMaterials" type="checkbox" />
          自动导入共享材质
        </label>
        <button v-if="petLoaded" class="header-btn" @click="emit('reset')">
          关闭
        </button>
      </template>

      <template v-else>
        <button
          v-if="petLoaded"
          type="button"
          class="header-btn btn-setting"
          @click="emit('reset')"
        >
          关闭
        </button>
        <button
          type="button"
          class="header-btn btn-setting"
          aria-label="打开菜单"
          :aria-expanded="showMobileMenu"
          @click="toggleMobileMenu"
        >
          菜单
        </button>
      </template>
    </div>
  </header>

  <Teleport to="body">
    <div
      v-if="isMobile && showMobileMenu"
      class="mobile-menu-backdrop"
      @click="closeMobileMenu"
    >
      <div
        class="mobile-menu-sheet"
        role="menu"
        aria-label="导入菜单"
        @click.stop
      >
        <div class="mobile-menu-sheet-header">
          <span>导入资源</span>
          <button
            type="button"
            class="mobile-menu-close"
            aria-label="关闭菜单"
            @click="closeMobileMenu"
          >
            ×
          </button>
        </div>
        <label class="mobile-menu-item primary">
          导入 Bundle
          <input
            type="file"
            hidden
            multiple
            @change="
              emit('fileInput', $event);
              closeMobileMenu();
            "
          />
        </label>
        <label class="mobile-menu-item">
          导入 .swfclip
          <input
            type="file"
            hidden
            multiple
            webkitdirectory
            @change="
              emit('fileInput', $event);
              closeMobileMenu();
            "
          />
        </label>
        <label class="mobile-menu-item">
          导入 .spineclip
          <input
            type="file"
            hidden
            multiple
            webkitdirectory
            @change="
              emit('spineClipInput', $event);
              closeMobileMenu();
            "
          />
        </label>
        <label
          class="mobile-menu-item"
          :title="`导入 FlashTools 共享 SWF 材质：${sharedMaterialBundleName}`"
        >
          导入共享材质
          <input
            type="file"
            hidden
            accept=".bundle"
            @change="
              emit('materialInput', $event);
              closeMobileMenu();
            "
          />
        </label>
        <label class="mobile-menu-option">
          <input v-model="autoImportSharedMaterials" type="checkbox" />
          自动导入共享材质
        </label>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
  padding-top: max(12px, env(safe-area-inset-top));
  padding-left: max(20px, env(safe-area-inset-left));
  padding-right: max(20px, env(safe-area-inset-right));
  border-bottom: 1px solid var(--border);
  background: var(--panel);
  flex-shrink: 0;
  gap: 12px;
  flex-wrap: wrap;
}

.header-brand {
  display: flex;
  align-items: center;
  min-width: 0;
  flex: 1;
}

.header-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.header-title {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 600;
  min-width: 0;
}

.header-title-text {
  display: inline-block;
}

.info-menu {
  position: relative;
  flex-shrink: 0;
}

.info-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35rem;
  height: 1.35rem;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--muted);
  font-size: 0.75rem;
  font-weight: 600;
  font-style: italic;
  line-height: 1;
  cursor: pointer;
  transition:
    color 0.15s,
    border-color 0.15s,
    background 0.15s;
}

.info-btn:hover,
.info-btn[aria-expanded="true"] {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--accent-soft);
}

.info-popover {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 100;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 180px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
}

.info-popover a {
  padding: 6px 10px;
  border-radius: 4px;
  color: var(--text);
  text-decoration: none;
  font-size: 0.85rem;
  white-space: nowrap;
}

.info-popover a:hover {
  color: var(--accent);
  background: var(--accent-soft);
}

.header-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  flex-shrink: 0;
}

.header-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.btn-setting {
  font-size: 0.85rem;
  white-space: nowrap;
}

.btn {
  display: inline-flex;
  align-items: center;
  padding: 6px 14px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--panel);
  cursor: pointer;
  font-size: 0.9rem;
}

.btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.mobile-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 150;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
}

.mobile-menu-sheet {
  width: 100%;
  max-height: min(70dvh, 420px);
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  padding-bottom: max(16px, env(safe-area-inset-bottom));
  border-radius: 16px 16px 0 0;
  border: 1px solid var(--border);
  border-bottom: none;
  background: var(--panel);
  overflow-y: auto;
}

.mobile-menu-sheet-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
  font-weight: 600;
  font-size: 0.95rem;
}

.mobile-menu-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  font-size: 1.4rem;
  line-height: 1;
  border-radius: 8px;
}

.mobile-menu-item {
  display: flex;
  align-items: center;
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text);
  font-size: 0.9rem;
  cursor: pointer;
}

.mobile-menu-item.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.import-option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.85rem;
  color: var(--muted);
  cursor: pointer;
  white-space: nowrap;
}

.mobile-menu-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  font-size: 0.88rem;
  color: var(--text);
  cursor: pointer;
}

.header-btn.theme-icon-btn {
  width: 34px;
  height: 34px;
  min-width: 34px;
  min-height: 34px;
  padding: 0;
}

.theme-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

@keyframes header-title-scroll {
  0%,
  15% {
    transform: translateX(0);
  }
  45%,
  65% {
    transform: translateX(var(--title-scroll-distance, 0px));
  }
  95%,
  100% {
    transform: translateX(0);
  }
}

@media (max-width: 768px) {
  .header {
    padding: 10px 12px;
    padding-top: max(10px, env(safe-area-inset-top));
    padding-left: max(12px, env(safe-area-inset-left));
    padding-right: max(12px, env(safe-area-inset-right));
    flex-wrap: nowrap;
    gap: 8px;
  }

  .header-title-row {
    width: 100%;
  }

  .header-title {
    flex: 0 1 auto;
    max-width: 100%;
    overflow: hidden;
    white-space: nowrap;
    font-size: 0.95rem;
    line-height: 1.3;
  }

  .header-title.scrolling .header-title-text {
    animation: header-title-scroll var(--title-scroll-duration, 6s) ease-in-out
      infinite;
    will-change: transform;
  }

  .header-actions {
    flex-wrap: nowrap;
    gap: 6px;
  }

  .header-btn.btn-setting {
    min-height: 40px;
    padding: 8px 12px;
  }

  .header-btn.theme-icon-btn {
    width: 40px;
    height: 40px;
    min-width: 40px;
    min-height: 40px;
    padding: 0;
  }
}

@media (max-width: 768px) and (prefers-reduced-motion: reduce) {
  .header-title.scrolling {
    overflow-x: auto;
    scrollbar-width: none;
  }

  .header-title.scrolling::-webkit-scrollbar {
    display: none;
  }

  .header-title.scrolling .header-title-text {
    animation: none;
  }
}
</style>
