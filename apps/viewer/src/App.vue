<script setup lang="ts">
import { defineAsyncComponent, onMounted, onUnmounted, ref, watch } from "vue";
import AppHeader from "./components/AppHeader.vue";
import PetPicker from "./components/PetPicker.vue";
import PetLoadNotice from "./components/PetLoadNotice.vue";
import { usePetLoader } from "./composables/usePetLoader";
import { usePetAnimIndex } from "./composables/usePetAnimIndex";
import { useViewerSettings } from "./composables/useViewerSettings";
import { findPetIndexEntry, parsePetDeepLink } from "./lib/pet-deep-link";
import { isViewerWarningLink } from "./lib/viewer-warning";
import type { PetAnimIndex, PetAnimIndexEntry } from "./lib/pet-anim-index";
import { isRemoteBundleEnabled } from "./lib/remote-bundle";
import { disposePetClip } from "./lib/dispose-pet-clip";

const PetViewer = defineAsyncComponent(
  () => import("./components/PetViewer.vue"),
);
const BattleLayoutView = defineAsyncComponent(
  () => import("./components/BattleLayoutView.vue"),
);

const viewMode = ref<"single" | "battle">("single");
const battleView = ref<InstanceType<typeof BattleLayoutView> | null>(null);

const {
  effectiveToolbarPosition,
  isMobile,
  autoImportSharedMaterials,
  cycleTheme,
  toggleToolbarPosition,
} = useViewerSettings();

const { ensureIndexLoaded } = usePetAnimIndex();

const singleLoader = usePetLoader({
  autoImportSharedMaterials: () => autoImportSharedMaterials.value,
});
const {
  loading,
  error,
  loadingMessage,
  pet,
  parseMs,
  warnings,
  warningsVisible,
  materialCount,
  sharedMaterialBundleName,
  loadBundleFromRemote,
  dismissWarnings,
} = singleLoader;

// 单宠数据跨布局保留；再次挂载播放器时仍需要序列和图集源。
watch(
  pet,
  (current, previous) => {
    if (!previous) return;
    if (
      current?.type === "swf" &&
      previous.type === "swf" &&
      current.clip.atlas === previous.clip.atlas
    )
      return;
    disposePetClip(previous);
  },
  { flush: "post" },
);
onUnmounted(() => {
  if (pet.value) disposePetClip(pet.value);
});

const dragOver = ref(false);
const fps = ref(0);
const frameInfo = ref("-");
const deepLinkQuery = ref("");
const showStatusDetails = ref(false);

async function tryOpenPetFromQuery() {
  if (!isRemoteBundleEnabled()) return;

  const link = parsePetDeepLink(window.location.search);
  if (!link) return;

  deepLinkQuery.value = String(link.petId);

  try {
    const index = await ensureIndexLoaded();
    if (!index) return;
    const entry = findPetIndexEntry(index.entries, link);
    if (!entry) {
      error.value = `索引中未找到精灵 #${link.petId}，请尝试搜索其他 ID 或导入本地文件`;
      return;
    }
    await loadBundleFromRemote(entry, index.sharedBundles);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

onMounted(() => {
  void tryOpenPetFromQuery();
});

function onDrop(e: DragEvent) {
  dragOver.value = false;
  e.preventDefault();
  const files = e.dataTransfer?.files;
  if (!files?.length) return;
  handleFiles(files);
}

async function handleFiles(files: FileList) {
  const loader = getImportLoader();
  if (!loader) return;
  const arr = Array.from(files);
  const meta = arr.find((f) => f.name === "meta.json");
  if (meta) {
    const metaJson = JSON.parse(await meta.text()) as { kind?: string };
    if (metaJson.kind === "spine") {
      await loader.loadSpineClipDir(arr);
      return;
    }
    if (arr.some((f) => f.name === "atlas.png")) {
      await loader.loadSwfClipDir(arr);
      return;
    }
  }
  const bundles = arr.filter((f) => !f.name.endsWith(".json"));
  if (bundles.length)
    await loader.loadBundleFile(bundles.length === 1 ? bundles[0]! : bundles);
}

function getImportLoader() {
  return viewMode.value === "battle"
    ? battleView.value?.getImportLoader()
    : singleLoader;
}

function onReset() {
  if (viewMode.value === "battle") battleView.value?.resetSelectedSide();
  else singleLoader.reset();
}

function onFileInput(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files?.length) handleFiles(input.files);
  input.value = "";
}

function onSpineClipInput(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files?.length)
    void getImportLoader()?.loadSpineClipDir(input.files);
  input.value = "";
}

function onMaterialInput(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) void getImportLoader()?.loadMaterialBundle(file);
  input.value = "";
}

function onRemoteSelect(entry: PetAnimIndexEntry, index: PetAnimIndex) {
  void loadBundleFromRemote(entry, index.sharedBundles);
}
</script>

<template>
  <div class="app">
    <AppHeader
      :pet-loaded="viewMode === 'battle' ? !!battleView?.hasSelectedPet : !!pet"
      :shared-material-bundle-name="sharedMaterialBundleName"
      :toolbar-toggle-disabled="viewMode === 'battle'"
      @cycle-theme="cycleTheme"
      @toggle-toolbar-position="toggleToolbarPosition"
      @file-input="onFileInput"
      @spine-clip-input="onSpineClipInput"
      @material-input="onMaterialInput"
      @reset="onReset"
    />

    <div class="mode-switch" role="tablist" aria-label="查看模式">
      <button
        type="button"
        role="tab"
        :aria-selected="viewMode === 'single'"
        :class="{ active: viewMode === 'single' }"
        @click="viewMode = 'single'"
      >
        单宠查看
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="viewMode === 'battle'"
        :class="{ active: viewMode === 'battle' }"
        @click="viewMode = 'battle'"
      >
        战斗布局
      </button>
    </div>

    <template v-if="viewMode === 'battle'">
      <Suspense>
        <BattleLayoutView ref="battleView" class="viewer-shell" />
        <template #fallback>
          <div class="loading-viewer">正在初始化战斗布局…</div>
        </template>
      </Suspense>
    </template>

    <div
      v-else-if="!pet"
      class="dropzone"
      :class="{ dragover: dragOver }"
      @dragover.prevent="dragOver = true"
      @dragleave="dragOver = false"
      @drop="onDrop"
    >
      <p v-if="loading && !isRemoteBundleEnabled()" class="loading-status">
        {{ loadingMessage || "正在解析…" }}
      </p>
      <template v-else>
        <PetLoadNotice :loader="singleLoader" />
        <PetPicker
          :loading="loading"
          :initial-query="deepLinkQuery"
          @select="onRemoteSelect"
        />
        <p class="drop-title">
          拖放 <code>ppets_*</code> 或
          <code>pskilltimeline_spines_*</code> bundle 到此处
        </p>
        <p class="drop-hint">
          或点击上方按钮选择文件；支持预转换 <code>.swfclip</code> /
          <code>.spineclip</code> 目录
        </p>
        <p class="drop-hint">
          SWF 精灵需额外导入共享材质
          <code>{{ sharedMaterialBundleName }}</code>
        </p>
        <p class="drop-hint">
          资源被拆分时，可同时选择或拖入主包和对应的
          <code>petanimpackage_share_assets_swf_{id}.bundle</code> 或
          <code>pskilltimeline_spines_{id}_base</code>。
        </p>
      </template>
    </div>

    <template v-else>
      <div class="status-bar" :class="{ mobile: isMobile }">
        <span>精灵 #{{ pet.clip.petId }}</span>
        <span>{{ pet.type === "swf" ? "SWF" : "Spine" }}</span>
        <span>{{ frameInfo }}</span>

        <template v-if="!isMobile">
          <span v-if="pet.type === 'swf'">
            {{ pet.clip.atlasWidth }}×{{ pet.clip.atlasHeight }}
          </span>
          <span v-else>{{ pet.clip.animations.length }} 个动画</span>
          <span v-if="pet.type === 'spine' && pet.clip.companions?.length">
            {{ pet.clip.companions.length + 1 }} 个骨架层
          </span>
          <span v-if="pet.type === 'swf'">{{ pet.clip.frameRate }} fps</span>
          <span v-if="materialCount > 0">共享材质 {{ materialCount }}</span>
          <span>解析 {{ parseMs }} ms</span>
          <span>渲染 {{ fps }} fps</span>
        </template>

        <template v-else>
          <button
            type="button"
            class="status-details-btn"
            :aria-expanded="showStatusDetails"
            @click="showStatusDetails = !showStatusDetails"
          >
            详情
          </button>
        </template>
      </div>

      <div v-if="isMobile && showStatusDetails" class="status-details">
        <span v-if="pet.type === 'swf'">
          {{ pet.clip.atlasWidth }}×{{ pet.clip.atlasHeight }}
        </span>
        <span v-else>{{ pet.clip.animations.length }} 个动画</span>
        <span v-if="pet.type === 'spine' && pet.clip.companions?.length">
          {{ pet.clip.companions.length + 1 }} 个骨架层
        </span>
        <span v-if="pet.type === 'swf'">{{ pet.clip.frameRate }} fps</span>
        <span v-if="materialCount > 0">共享材质 {{ materialCount }}</span>
        <span>解析 {{ parseMs }} ms</span>
        <span>渲染 {{ fps }} fps</span>
      </div>

      <div v-if="warnings.length && warningsVisible" class="warnings">
        <div class="warnings-content">
          <p v-for="(w, i) in warnings" :key="i">
            <template v-if="isViewerWarningLink(w)">
              {{ w.message }}
              <a :href="w.href" target="_blank" rel="noopener noreferrer">{{
                w.href
              }}</a>
            </template>
            <template v-else>{{ w }}</template>
          </p>
        </div>
        <button
          type="button"
          class="warnings-close"
          aria-label="关闭警告"
          @click="dismissWarnings"
        >
          ×
        </button>
      </div>

      <Suspense>
        <PetViewer
          class="viewer-shell"
          :pet="pet"
          :toolbar-position="effectiveToolbarPosition"
          :is-mobile="isMobile"
          @frame-change="(f, t) => (frameInfo = `帧 ${f + 1}/${t}`)"
          @fps-update="(v) => (fps = v)"
        />
        <template #fallback>
          <div class="loading-viewer">正在初始化渲染器…</div>
        </template>
      </Suspense>
    </template>
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  height: 100dvh;
  height: 100svh;
  overflow: hidden;
  min-height: 0;
}

.mode-switch {
  display: flex;
  gap: 6px;
  padding: 8px 20px 0;
  flex-shrink: 0;
}

.mode-switch button {
  padding: 6px 16px;
  min-height: 34px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--muted);
  font-size: 0.85rem;
  cursor: pointer;
}

.mode-switch button.active {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.dropzone {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  margin: 24px;
  padding: 16px;
  border: 2px dashed var(--border);
  border-radius: 12px;
  color: var(--muted);
  transition:
    border-color 0.15s,
    background 0.15s;
  min-height: 0;
}

.dropzone.dragover {
  border-color: var(--accent);
  background: var(--dropzone-active-bg);
}

.drop-title {
  font-size: 1.1rem;
  color: var(--text);
  margin: 0 0 8px;
}

.drop-hint {
  margin: 0;
  font-size: 0.9rem;
}

.loading-status {
  margin: 0 0 16px;
  color: var(--muted);
  font-size: 0.95rem;
}

.loading-viewer {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
}

.status-bar {
  display: flex;
  gap: 20px;
  padding: 8px 20px;
  font-size: 0.85rem;
  color: var(--muted);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
  flex-wrap: wrap;
  align-items: center;
}

.status-bar.mobile {
  gap: 12px;
  padding: 8px 12px;
}

.status-details-btn {
  margin-left: auto;
  padding: 4px 10px;
  font-size: 0.82rem;
  min-height: 32px;
}

.status-details {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 8px 12px;
  font-size: 0.82rem;
  color: var(--muted);
  border-bottom: 1px solid var(--border);
  background: var(--panel);
}

.warnings {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 12px 8px 20px;
  background: var(--warning-bg);
  border-bottom: 1px solid var(--warning-border);
  font-size: 0.82rem;
  color: var(--warning-text);
  flex-shrink: 0;
}

.warnings-content {
  flex: 1;
  min-width: 0;
}

.warnings-content p {
  margin: 2px 0;
}

.warnings-content a {
  color: inherit;
  text-decoration: underline;
  word-break: break-all;
}

.warnings-close {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  font-size: 1.2rem;
  line-height: 1;
  border-radius: 6px;
  border: 1px solid var(--warning-border);
  background: transparent;
  color: var(--warning-text);
  cursor: pointer;
}

.warnings-close:hover {
  background: color-mix(in srgb, var(--warning-border) 40%, transparent);
}

.viewer-shell {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 768px) {
  .dropzone {
    margin: 8px;
    padding: 12px;
    justify-content: flex-start;
  }

  .drop-title {
    font-size: 0.95rem;
  }

  .drop-hint {
    font-size: 0.82rem;
    text-align: center;
  }
}
</style>
