<script setup lang="ts">
import { computed, ref, watch } from "vue";
import SwfExportControls from "./SwfExportControls.vue";
import type { PetClip } from "../composables/usePetLoader";
import type {
  ExportScale,
  ViewerExportFormat,
} from "../composables/useAnimationExport";
import { useVisualViewportBottomInset } from "../composables/useVisualViewportBottomInset";

const props = defineProps<{
  open: boolean;
  pet?: PetClip;
  exporting: boolean;
  exportError: string | null;
  exportNotice: string | null;
  exportMaxSide: number;
  exportProgressLabel: string;
  exportFormat: ViewerExportFormat;
  exportScale: ExportScale;
  exportBackground: boolean;
  mp4UnavailableReason: string;
  canCancelExport: boolean;
  exportBlocked: boolean;
}>();

const emit = defineEmits<{
  close: [];
  export: [];
  "cancel-export": [];
  "update:exportFormat": [value: ViewerExportFormat];
  "update:exportScale": [value: ExportScale];
  "update:exportBackground": [value: boolean];
}>();

const activeTab = ref<"animation" | "swf">("animation");
const swfExporting = ref(false);
const busy = computed(() => props.exporting || swfExporting.value);

watch(
  () => props.open,
  (open) => {
    if (!open) swfExporting.value = false;
  },
);

watch(
  () => props.pet,
  () => {
    activeTab.value = "animation";
    swfExporting.value = false;
  },
);

const { bottomInset } = useVisualViewportBottomInset();
const modalStyle = computed(
  () =>
    ({
      "--vv-bottom-inset": `${bottomInset.value}px`,
    }) as Record<string, string>,
);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="export-modal-backdrop"
      @click="!busy && emit('close')"
    >
      <div
        class="export-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        :style="modalStyle"
        @click.stop
      >
        <header class="export-modal-header">
          <h2 id="export-modal-title">{{ pet ? "导出" : "导出动画" }}</h2>
          <button
            type="button"
            class="export-modal-close"
            aria-label="关闭"
            :disabled="busy"
            @click="emit('close')"
          >
            ×
          </button>
        </header>

        <div
          v-if="pet"
          class="export-modal-tabs"
          role="tablist"
          aria-label="导出类型"
        >
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'animation'"
            :class="{ active: activeTab === 'animation' }"
            :disabled="busy"
            @click="activeTab = 'animation'"
          >
            导出动画
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'swf'"
            :class="{ active: activeTab === 'swf' }"
            :disabled="busy"
            @click="activeTab = 'swf'"
          >
            导出 SWF
          </button>
        </div>

        <div class="export-modal-body">
          <div
            v-show="!pet || activeTab === 'animation'"
            class="export-tab-panel"
          >
            <label class="export-field">
              <span>格式</span>
              <select
                :value="exportFormat"
                :disabled="busy"
                @change="
                  emit(
                    'update:exportFormat',
                    ($event.target as HTMLSelectElement)
                      .value as ViewerExportFormat,
                  )
                "
              >
                <option value="webp">WebP</option>
                <option value="gif">GIF</option>
                <option value="mp4" :disabled="!!mp4UnavailableReason">
                  MP4
                </option>
                <option value="png-sequence">PNG（序列帧）</option>
              </select>
            </label>
            <label class="export-field">
              <span>缩放</span>
              <select
                :value="exportScale"
                :disabled="busy"
                @change="
                  emit(
                    'update:exportScale',
                    Number(
                      ($event.target as HTMLSelectElement).value,
                    ) as ExportScale,
                  )
                "
              >
                <option :value="0.25">0.25×</option>
                <option :value="0.5">0.5×</option>
                <option :value="1">1×</option>
                <option :value="2">2×</option>
                <option :value="3">3×</option>
              </select>
            </label>
            <label v-if="exportFormat !== 'mp4'" class="export-check">
              <input
                type="checkbox"
                :checked="exportBackground"
                :disabled="busy"
                @change="
                  emit(
                    'update:exportBackground',
                    ($event.target as HTMLInputElement).checked,
                  )
                "
              />
              <span>导出当前背景色</span>
            </label>
            <small
              >导出画幅最长边上限
              {{ exportMaxSide }}px；超出部分会裁剪，精灵倍率不变。</small
            >
            <p v-if="exportNotice" class="export-modal-notice" role="status">
              {{ exportNotice }}
            </p>
            <p v-if="exportError" class="export-modal-error">
              {{ exportError }}
            </p>
          </div>

          <div
            v-if="pet"
            v-show="activeTab === 'swf'"
            class="export-tab-panel export-swf-panel"
          >
            <SwfExportControls
              :pet="pet"
              :disabled="exporting"
              @exporting-change="swfExporting = $event"
            />
          </div>
        </div>

        <footer class="export-modal-footer">
          <button
            type="button"
            :disabled="busy && !canCancelExport"
            @click="canCancelExport ? emit('cancel-export') : emit('close')"
          >
            {{ canCancelExport ? "取消导出" : "关闭" }}
          </button>
          <button
            v-if="!pet || activeTab === 'animation'"
            type="button"
            class="primary"
            :disabled="busy || exportBlocked"
            @click="emit('export')"
          >
            {{ exporting ? exportProgressLabel || "导出中…" : "开始导出" }}
          </button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.export-modal-notice {
  margin: 0;
  font-size: 0.85rem;
  line-height: 1.5;
}
.export-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 0;
  background: rgba(0, 0, 0, 0.45);
}

.export-modal {
  width: 100%;
  max-height: min(85dvh, 520px);
  border-radius: 16px 16px 0 0;
  border: 1px solid var(--border);
  border-bottom: none;
  background: var(--panel);
  display: flex;
  flex-direction: column;
  padding-bottom: max(
    20px,
    calc(env(safe-area-inset-bottom, 0px) + var(--vv-bottom-inset, 0px) + 12px)
  );
}

.export-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.export-modal-header h2 {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
}

.export-modal-close {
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

.export-modal-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding: 12px 16px 0;
  flex-shrink: 0;
}

.export-modal-tabs button {
  min-height: 40px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--muted);
  font-size: 0.88rem;
}

.export-modal-tabs button.active {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.export-modal-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  overflow-y: auto;
}

.export-tab-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.export-swf-panel :deep(.swf-export) {
  flex-direction: column;
  align-items: stretch;
  gap: 12px;
  padding: 0;
  border: none;
  background: transparent;
}

.export-swf-panel :deep(.swf-export .title) {
  display: none;
}

.export-swf-panel :deep(.swf-export label) {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  font-size: 0.88rem;
}

.export-swf-panel :deep(.swf-export input) {
  width: 100%;
  min-height: 44px;
  padding: 8px 12px;
  border-radius: 8px;
}

.export-swf-panel :deep(.swf-export button[type="submit"]) {
  width: 100%;
  min-height: 44px;
}

.export-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.88rem;
  color: var(--muted);
}

.export-field select {
  min-height: 44px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
}

.export-check {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  font-size: 0.9rem;
  color: var(--text);
}

.export-modal-error {
  margin: 0;
  font-size: 0.85rem;
  color: var(--error);
}

.export-modal-footer {
  display: flex;
  gap: 10px;
  padding: 12px 16px 0;
  flex-shrink: 0;
}

.export-modal-footer button {
  flex: 1;
  min-height: 44px;
}
</style>
