<script setup lang="ts">
import Mp4ExportNotice from "./Mp4ExportNotice.vue";
import {
  ref,
  reactive,
  toRefs,
  watch,
  onBeforeUnmount,
  computed,
  nextTick,
} from "vue";
import ExportModal from "./ExportModal.vue";
import SwfExportControls from "./SwfExportControls.vue";
import { useHistoryOverlay } from "../composables/useHistoryOverlay";
import { SwfPlayer } from "@seer-pet-anim/swf-renderer";
import { ensureSwfClipAtlas } from "@seer-pet-anim/swf-bundle";
import {
  playPreviewOnce,
  togglePreviewPlayback,
  type PreviewPlaybackPlayer,
  type PreviewPlaybackState,
} from "../lib/preview-playback";
import {
  SpinePlayer,
  type SpineLayerMode,
} from "@seer-pet-anim/spine-renderer";
import type { SwfClipData } from "@seer-pet-anim/swf-bundle";
import { getEffectiveSwfMaxTextureSize } from "../lib/swf-texture";
import type { SpineClipData } from "@seer-pet-anim/spine-bundle";
import type { FrameCaptureSource } from "@seer-pet-anim/anim-export";
import type { PetClip } from "../composables/usePetLoader";
import type { ToolbarPosition } from "../composables/useViewerSettings";
import {
  getCanvasBackgroundColor,
  useViewerSettings,
} from "../composables/useViewerSettings";
import { useAnimationExport } from "../composables/useAnimationExport";
import { useVisualViewportBottomInset } from "../composables/useVisualViewportBottomInset";
import { getAnimationLabel } from "../lib/animation-labels";
import { installSwfBaselineHarness } from "../lib/swf-baseline-harness";

const props = withDefaults(
  defineProps<{
    pet: PetClip;
    toolbarPosition?: ToolbarPosition;
    isMobile?: boolean;
  }>(),
  { toolbarPosition: "bottom", isMobile: false },
);

const emit = defineEmits<{
  frameChange: [frame: number, total: number];
  fpsUpdate: [fps: number];
}>();

const {
  canvasBackgroundColor,
  hasCustomCanvasBackground,
  resetCanvasBackgroundColor,
} = useViewerSettings();
const {
  exporting,
  exportError,
  exportNotice,
  exportMaxSide,
  exportProgressLabel,
  mp4UnavailableReason,
  exportBlocked,
  canCancelExport,
  cancelExport,
  exportFormat,
  exportScale,
  exportBackground,
  runExport,
} = useAnimationExport();

const canvasHost = ref<HTMLElement | null>(null);
const swfPlayer = ref<SwfPlayer | null>(null);
const spinePlayer = ref<SpinePlayer | null>(null);
const playback = reactive<PreviewPlaybackState>({
  sequence: "",
  playing: true,
  playbackEnded: false,
  mountError: null,
});
const { sequence: currentSequence, playing } = toRefs(playback);
const loop = ref(true);
const speed = ref(1);
const spineLayerMode = ref<SpineLayerMode>("companion-front");
const currentFrame = ref(0);
const frameCount = ref(0);
const viewportX = ref("0.00");
const viewportY = ref("0.00");
const viewportZoom = ref("1.00");
const controlsCollapsed = ref(false);
const showExportModal = ref(false);
const { openOverlay: openExportModal, closeOverlay: closeExportModal } =
  useHistoryOverlay(showExportModal, "export-modal");
const { bottomInset } = useVisualViewportBottomInset();

const mobileControlsStyle = computed(() => {
  if (!props.isMobile) return undefined;
  return {
    "--vv-bottom-inset": `${bottomInset.value}px`,
  } as Record<string, string>;
});

const hasSpineCompanions = computed(
  () =>
    props.pet.type === "spine" && (props.pet.clip.companions?.length ?? 0) > 0,
);

const companionAnimations = computed(() => {
  if (props.pet.type !== "spine" || !props.pet.clip.companions?.length) {
    return new Set<string>();
  }
  return new Set(
    props.pet.clip.companions.flatMap((item) => item.clip.animations),
  );
});

const sequenceOptions = computed(() => {
  if (props.pet.type === "swf") {
    return props.pet.clip.sequences.map((s) => ({
      value: s.name,
      label: getAnimationLabel(s.name),
      frames: s.frames.length,
      companion: false,
    }));
  }
  const companionSet = companionAnimations.value;
  return props.pet.clip.animations.map((name) => ({
    value: name,
    label: getAnimationLabel(name),
    frames: 0,
    companion: companionSet.has(name),
  }));
});

const currentSequenceLabel = computed(() => {
  const option = sequenceOptions.value.find(
    (s) => s.value === currentSequence.value,
  );
  return option?.label ?? currentSequence.value;
});

let fpsFrames = 0;
let fpsLast = performance.now();

type PlayerControls = PreviewPlaybackPlayer & {
  play(): void;
  pause(): void;
  setLoop(loop: boolean): void;
  setSpeed(speed: number): void;
  fitToView(): void;
  getViewportPosition(): { x: number; y: number };
  setViewportPosition(x: number, y: number): void;
  getZoom(): number;
  setZoom(zoom: number): void;
};

function activePlayer(): PlayerControls | null {
  return props.pet.type === "swf"
    ? (swfPlayer.value as PlayerControls | null)
    : (spinePlayer.value as PlayerControls | null);
}

function syncFrameCount(seqName = currentSequence.value) {
  if (props.pet.type === "swf") {
    const seq = props.pet.clip.sequences.find((s) => s.name === seqName);
    frameCount.value = seq?.frames.length ?? 0;
    return;
  }
  frameCount.value = frameCount.value || 1;
}

function syncPlayerBackground() {
  const bg = getCanvasBackgroundColor();
  swfPlayer.value?.setBackgroundColor(bg);
  spinePlayer.value?.setBackgroundColor(bg);
}

function syncViewportState(state: { x: number; y: number; zoom: number }) {
  viewportX.value = state.x.toFixed(2);
  viewportY.value = state.y.toFixed(2);
  viewportZoom.value = state.zoom.toFixed(2);
}

function trackPlayback(p: SwfPlayer | SpinePlayer) {
  playback.playbackEnded = false;
  playback.mountError = null;
  p.subscribe((event) => {
    if (event.type === "complete") {
      playback.playbackEnded = true;
      playing.value = false;
    }
  });
}

async function initSwfPlayer(
  clip: SwfClipData,
  bundleBuffer?: ArrayBuffer | null,
  sharedAssets?: ArrayBuffer,
) {
  spinePlayer.value?.destroy();
  spinePlayer.value = null;

  currentSequence.value = clip.sequences[0]?.name ?? "standby";
  syncFrameCount();
  currentFrame.value = 0;

  await ensureSwfClipAtlas(clip, bundleBuffer, sharedAssets);

  const p = new SwfPlayer();
  p.setOnViewportChange(syncViewportState);
  p.setOnFrameChange((frame, total) => {
    currentFrame.value = frame;
    frameCount.value = total;
    emit("frameChange", frame, total);
    fpsFrames++;
    const now = performance.now();
    if (now - fpsLast >= 1000) {
      emit("fpsUpdate", fpsFrames);
      fpsFrames = 0;
      fpsLast = now;
    }
  });
  await p.mount(canvasHost.value!, clip, {
    backgroundColor: getCanvasBackgroundColor(),
    maxTextureSize: getEffectiveSwfMaxTextureSize(),
    releaseAtlasAfterSplit: bundleBuffer != null,
    releaseAtlasAfterUpload: bundleBuffer != null,
  });
  p.enablePan();
  p.setSequence(currentSequence.value);
  p.setLoop(loop.value);
  p.setSpeed(speed.value);
  trackPlayback(p);
  if (playing.value) p.play();
  swfPlayer.value = p;
  if (import.meta.env.DEV) {
    installSwfBaselineHarness({
      getPlayer: () => swfPlayer.value,
      getClip: () => (props.pet.type === "swf" ? props.pet.clip : null),
    });
  }
}

async function initSpinePlayer(clip: SpineClipData) {
  swfPlayer.value?.destroy();
  swfPlayer.value = null;

  const defaultAnim =
    clip.animations.find((a) => a === "await" || a === "standby") ??
    clip.animations[0] ??
    "await";
  currentSequence.value = defaultAnim;
  currentFrame.value = 0;

  spineLayerMode.value = "companion-front";
  const p = new SpinePlayer();
  p.setOnViewportChange(syncViewportState);
  p.setOnFrameChange((frame, total) => {
    currentFrame.value = frame;
    frameCount.value = total;
    emit("frameChange", frame, total);
    fpsFrames++;
    const now = performance.now();
    if (now - fpsLast >= 1000) {
      emit("fpsUpdate", fpsFrames);
      fpsFrames = 0;
      fpsLast = now;
    }
  });
  await p.mount(canvasHost.value!, clip, {
    backgroundColor: getCanvasBackgroundColor(),
    layerMode: spineLayerMode.value,
  });
  p.enablePan();
  p.setSequence(currentSequence.value);
  p.setLoop(loop.value);
  p.setSpeed(speed.value);
  trackPlayback(p);
  if (playing.value) p.play();
  spinePlayer.value = p;
}

async function initPlayer() {
  if (!canvasHost.value) return;
  swfPlayer.value?.destroy();
  spinePlayer.value?.destroy();
  swfPlayer.value = null;
  spinePlayer.value = null;

  if (props.pet.type === "swf") {
    await initSwfPlayer(
      props.pet.clip,
      props.pet.bundleBuffer,
      props.pet.sharedAssets,
    );
  } else {
    await initSpinePlayer(props.pet.clip);
  }
}

watch(
  [() => props.pet, canvasHost],
  ([pet, host]) => {
    if (!pet || !host) return;
    void initPlayer();
  },
  { flush: "post", immediate: true },
);

watch([canvasBackgroundColor, exporting], ([, busy]) => {
  if (!busy) syncPlayerBackground();
});

watch(currentSequence, (name) => {
  syncFrameCount(name);
  playback.playbackEnded = false;
  playback.mountError = null;
  if (props.pet.type === "swf") {
    swfPlayer.value?.setSequence(name);
  } else {
    spinePlayer.value?.setSequence(name);
  }
  activePlayer()?.setLoop(loop.value);
  if (playing.value) activePlayer()?.play();
});

watch(playing, (v) => (v ? activePlayer()?.play() : activePlayer()?.pause()));
watch(loop, (v) => activePlayer()?.setLoop(v));
watch(speed, (v) => activePlayer()?.setSpeed(v));
watch(spineLayerMode, (mode) => spinePlayer.value?.setLayerMode(mode));

function togglePlay() {
  const player = activePlayer();
  if (player) togglePreviewPlayback(player, playback, loop.value);
}

function playOnce() {
  const player = activePlayer();
  if (player) playPreviewOnce(player, playback);
}

function stepFrame(delta: number) {
  if (props.pet.type === "swf") {
    swfPlayer.value?.gotoFrame(currentFrame.value + delta);
  } else {
    spinePlayer.value?.gotoFrame(currentFrame.value + delta);
  }
}

function onSeek(e: Event) {
  const v = Number((e.target as HTMLInputElement).value);
  if (props.pet.type === "swf") {
    swfPlayer.value?.gotoFrame(v);
  } else {
    spinePlayer.value?.gotoFrame(v);
  }
}

function fitView() {
  if (exporting.value) return;
  activePlayer()?.fitToView();
}

function applyViewportState() {
  if (exporting.value) return;
  const x = Number(viewportX.value);
  const y = Number(viewportY.value);
  const zoom = Number(viewportZoom.value);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(zoom) ||
    zoom < 0.1 ||
    zoom > 16
  ) {
    const player = activePlayer();
    const current = player?.getViewportPosition();
    if (player && current) {
      syncViewportState({ ...current, zoom: player.getZoom() });
    }
    return;
  }
  const player = activePlayer();
  player?.setViewportPosition(x, y);
  player?.setZoom(zoom);
}

let fitViewFrame = 0;
let hostResizeObserver: ResizeObserver | null = null;

function teardownViewer(): void {
  hostResizeObserver?.disconnect();
  hostResizeObserver = null;
  cancelAnimationFrame(fitViewFrame);
  fitViewFrame = 0;
  swfPlayer.value?.destroy();
  spinePlayer.value?.destroy();
  swfPlayer.value = null;
  spinePlayer.value = null;
}

function scheduleFitView() {
  cancelAnimationFrame(fitViewFrame);
  fitViewFrame = requestAnimationFrame(() => {
    fitViewFrame = requestAnimationFrame(() => {
      if (!exporting.value) activePlayer()?.fitToView();
    });
  });
}

watch(
  () => controlsCollapsed.value,
  () => {
    if (!props.isMobile) return;
    void nextTick(() => scheduleFitView());
  },
);

watch(
  canvasHost,
  (host) => {
    hostResizeObserver?.disconnect();
    hostResizeObserver = null;
    if (!host) return;

    let lastW = 0;
    let lastH = 0;
    hostResizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      if (
        Math.abs(rect.width - lastW) < 0.5 &&
        Math.abs(rect.height - lastH) < 0.5
      ) {
        return;
      }
      lastW = rect.width;
      lastH = rect.height;
      scheduleFitView();
    });
    hostResizeObserver.observe(host);
  },
  { flush: "post" },
);

function toggleControlsCollapsed() {
  controlsCollapsed.value = !controlsCollapsed.value;
}

function captureSource(): FrameCaptureSource | null {
  if (props.pet.type === "swf") return swfPlayer.value;
  return spinePlayer.value;
}

async function handleExport() {
  const source = captureSource();
  if (!source) return;
  await runExport(
    source,
    props.pet.clip.petId,
    currentSequence.value,
    getCanvasBackgroundColor(),
  );
  if (!exportError.value && !exportNotice.value && props.isMobile) {
    closeExportModal();
  }
}

function openMobileExport() {
  openExportModal();
}

onBeforeUnmount(() => {
  cancelExport();
  teardownViewer();
});

defineExpose({ fitView });
</script>

<template>
  <div class="viewer" :class="[toolbarPosition, { mobile: isMobile }]">
    <div class="canvas-stage">
      <div ref="canvasHost" class="canvas-host" />
      <button
        v-if="isMobile"
        type="button"
        class="mobile-export-fab"
        aria-label="导出"
        title="导出"
        :disabled="exporting"
        @click="openMobileExport"
      >
        <svg
          class="mobile-export-fab-icon"
          viewBox="0 0 20 20"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 14.5v1.25A1.25 1.25 0 0 0 5.25 17h9.5A1.25 1.25 0 0 0 16 15.75V14.5"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span>{{ exporting ? "导出中…" : "导出" }}</span>
      </button>
    </div>

    <aside
      class="controls"
      :class="{ collapsed: isMobile && controlsCollapsed }"
      :style="mobileControlsStyle"
    >
      <div v-if="isMobile && controlsCollapsed" class="controls-collapsed-bar">
        <div class="controls-collapsed-info">
          <span class="controls-collapsed-label">{{
            currentSequenceLabel
          }}</span>
          <span class="controls-collapsed-frame">
            {{ currentFrame + 1 }}/{{ frameCount }}
          </span>
          <button
            type="button"
            class="controls-collapsed-play primary"
            :disabled="exporting"
            @click="togglePlay"
          >
            {{ playing ? "暂停" : "播放" }}
          </button>
        </div>
        <div class="controls-collapsed-side">
          <button
            type="button"
            class="collapsed-action-btn"
            title="适应窗口"
            @click="fitView"
          >
            适应窗口
          </button>
          <button
            type="button"
            class="controls-collapse-btn compact"
            aria-label="展开控制栏"
            :aria-expanded="false"
            @click="toggleControlsCollapsed"
          >
            ▲
          </button>
        </div>
      </div>

      <div v-show="!isMobile || !controlsCollapsed" class="controls-body">
        <p v-if="playback.mountError" role="alert">{{ playback.mountError }}</p>
        <div class="controls-row controls-main">
          <div class="controls-main-top">
            <div class="seq-tabs">
              <button
                v-for="seq in sequenceOptions"
                :key="seq.value"
                :class="{ active: currentSequence === seq.value }"
                :title="
                  seq.companion
                    ? '来自伴生骨架包，自动与主骨架叠加播放'
                    : undefined
                "
                :disabled="exporting"
                @click="currentSequence = seq.value"
              >
                {{ seq.label }}
                <span v-if="pet.type === 'swf'" class="count">{{
                  seq.frames
                }}</span>
              </button>
            </div>
            <button
              v-if="isMobile"
              type="button"
              class="controls-collapse-btn compact"
              aria-label="收起控制栏"
              :aria-expanded="true"
              @click="toggleControlsCollapsed"
            >
              ▼
            </button>
          </div>

          <div class="transport">
            <button :disabled="exporting" @click="stepFrame(-1)">上一帧</button>
            <button class="primary" :disabled="exporting" @click="togglePlay">
              {{ playing ? "暂停" : "播放" }}
            </button>
            <button :disabled="exporting" @click="stepFrame(1)">下一帧</button>
            <button :disabled="exporting" @click="playOnce">播放一次</button>
            <label class="check">
              <input v-model="loop" type="checkbox" :disabled="exporting" />
              循环
            </label>
          </div>
        </div>

        <div class="controls-row controls-secondary">
          <div class="scrub">
            <input
              type="range"
              :min="0"
              :max="Math.max(0, frameCount - 1)"
              :value="currentFrame"
              :disabled="exporting"
              @input="onSeek"
            />
            <span>{{ currentFrame + 1 }} / {{ frameCount }}</span>
          </div>

          <div class="speed">
            <label>速度 {{ speed.toFixed(2) }}×</label>
            <input
              v-model.number="speed"
              :disabled="exporting"
              type="range"
              min="0.25"
              max="2"
              step="0.25"
            />
          </div>
        </div>

        <div class="controls-row controls-tertiary">
          <section class="control-group canvas-tools" aria-label="画布工具">
            <span class="group-title">画布</span>
            <button class="fit-btn" :disabled="exporting" @click="fitView">
              适应窗口
            </button>
            <div class="background-control">
              <label>
                <span>背景色</span>
                <input
                  v-model="canvasBackgroundColor"
                  :disabled="exporting"
                  type="color"
                  aria-label="选择画布背景色"
                  :title="canvasBackgroundColor"
                />
              </label>
              <code>{{ canvasBackgroundColor }}</code>
              <button
                v-if="hasCustomCanvasBackground"
                type="button"
                class="compact-btn"
                title="恢复当前主题的默认背景色"
                @click="resetCanvasBackgroundColor"
                :disabled="exporting"
              >
                重置
              </button>
            </div>
          </section>

          <form
            class="viewport-control control-group"
            aria-label="视口参数"
            @submit.prevent="applyViewportState"
          >
            <span class="group-title">视口</span>
            <label>
              <span>X</span>
              <input v-model="viewportX" type="number" step="0.01" />
            </label>
            <label>
              <span>Y</span>
              <input v-model="viewportY" type="number" step="0.01" />
            </label>
            <label class="zoom-field">
              <span>缩放</span>
              <input
                v-model="viewportZoom"
                type="number"
                min="0.1"
                max="16"
                step="0.01"
              />
            </label>
            <button type="submit" class="compact-btn">设置</button>
          </form>

          <section
            v-if="hasSpineCompanions"
            class="control-group layer-control"
            aria-label="伴生图层"
          >
            <span class="group-title">图层</span>
            <div
              class="layer-mode-buttons"
              role="group"
              aria-label="伴生叠加模式"
            >
              <button
                type="button"
                class="compact-btn"
                :class="{ active: spineLayerMode === 'companion-front' }"
                :disabled="exporting"
                title="伴生骨架叠加在主骨架前方"
                @click="spineLayerMode = 'companion-front'"
              >
                副层在前
              </button>
              <button
                type="button"
                class="compact-btn"
                :class="{ active: spineLayerMode === 'primary-front' }"
                :disabled="exporting"
                title="主骨架叠加在伴生骨架前方"
                @click="spineLayerMode = 'primary-front'"
              >
                主层在前
              </button>
              <button
                type="button"
                class="compact-btn"
                :class="{ active: spineLayerMode === 'companion-only' }"
                :disabled="exporting"
                title="播放伴生动作时仅显示伴生骨架"
                @click="spineLayerMode = 'companion-only'"
              >
                仅副层
              </button>
            </div>
          </section>

          <SwfExportControls
            v-else-if="!isMobile"
            :pet="pet"
            :disabled="exporting"
            :compact="toolbarPosition === 'bottom'"
          />

          <section
            v-if="!isMobile"
            class="export-group control-group"
            aria-label="导出设置"
            :title="`导出画幅最长边上限 ${exportMaxSide}px；超出部分会裁剪，精灵倍率不变。`"
          >
            <span class="group-title">导出</span>
            <label class="export-field">
              <span>格式</span>
              <select
                v-model="exportFormat"
                :disabled="exporting"
                aria-label="图像格式"
              >
                <option value="webp">WebP</option>
                <option value="gif">GIF</option>
                <option value="mp4" :disabled="!!mp4UnavailableReason">
                  MP4
                </option>
                <option value="png-sequence">PNG（序列帧）</option>
              </select>
            </label>
            <Mp4ExportNotice :reason="mp4UnavailableReason" />
            <button v-if="canCancelExport" type="button" @click="cancelExport">
              取消导出
            </button>
            <label class="export-field">
              <span>缩放</span>
              <select
                v-model.number="exportScale"
                :disabled="exporting"
                aria-label="图像缩放倍率"
              >
                <option :value="0.25">0.25×</option>
                <option :value="0.5">0.5×</option>
                <option :value="1">1×</option>
                <option :value="2">2×</option>
                <option :value="3">3×</option>
              </select>
            </label>
            <label
              v-if="exportFormat !== 'mp4'"
              class="export-background-check check"
            >
              <input
                v-model="exportBackground"
                type="checkbox"
                :disabled="exporting"
              />
              <span>背景色</span>
            </label>
            <button
              class="export-btn primary"
              :disabled="exporting || exportBlocked"
              @click="handleExport"
            >
              {{ exporting ? exportProgressLabel || "导出中…" : "导出动画" }}
            </button>
            <small
              >导出画幅最长边上限
              {{ exportMaxSide }}px；超出部分会裁剪，精灵倍率不变。</small
            >
          </section>
        </div>
        <p v-if="exportNotice && !isMobile" class="export-notice" role="status">
          {{ exportNotice }}
        </p>
        <p v-if="exportError && !isMobile" class="export-error">
          {{ exportError }}
        </p>
      </div>
    </aside>

    <ExportModal
      v-if="isMobile"
      :open="showExportModal"
      :pet="pet"
      :exporting="exporting"
      :export-error="exportError"
      :export-notice="exportNotice"
      :export-max-side="exportMaxSide"
      :export-progress-label="exportProgressLabel"
      :export-format="exportFormat"
      :export-scale="exportScale"
      :export-background="exportBackground"
      :mp4-unavailable-reason="mp4UnavailableReason"
      :can-cancel-export="canCancelExport"
      :export-blocked="exportBlocked"
      @cancel-export="cancelExport"
      @close="closeExportModal()"
      @export="handleExport"
      @update:export-format="exportFormat = $event"
      @update:export-scale="exportScale = $event"
      @update:export-background="exportBackground = $event"
    />
  </div>
</template>

<style scoped>
.export-notice {
  margin: 8px 0;
  font-size: 0.85rem;
  line-height: 1.5;
}
.viewer {
  display: flex;
  flex: 1;
  min-height: 0;
  gap: 0;
}

.viewer.bottom {
  flex-direction: column;
}

.viewer.side {
  flex-direction: row;
}

.canvas-stage {
  flex: 1 1 0;
  min-width: 0;
  min-height: min(240px, 50%);
  position: relative;
  background: var(--canvas-bg);
}

.canvas-host {
  width: 100%;
  height: 100%;
  position: relative;
}

.canvas-host :deep(canvas) {
  display: block;
  width: 100% !important;
  height: 100% !important;
  object-fit: contain;
}

.mobile-export-fab {
  position: absolute;
  right: max(12px, env(safe-area-inset-right));
  bottom: 12px;
  z-index: 10;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 40px;
  padding: 8px 14px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  background: color-mix(in srgb, var(--panel) 65%, transparent);
  color: var(--text);
  font-size: 0.88rem;
  font-weight: 500;
  line-height: 1;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
  touch-action: manipulation;
  user-select: none;
  transition:
    background 0.15s,
    border-color 0.15s,
    color 0.15s,
    transform 0.12s;
}

.mobile-export-fab:hover:not(:disabled),
.mobile-export-fab:active:not(:disabled) {
  background: color-mix(in srgb, var(--panel) 85%, transparent);
  border-color: var(--accent);
  color: var(--accent);
}

.mobile-export-fab:active:not(:disabled) {
  transform: scale(0.96);
}

.mobile-export-fab-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.controls {
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow: auto;
}

.viewer.bottom .controls {
  flex: 0 1 auto;
  width: 100%;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
  max-height: min(40vh, 50%);
}

.viewer.side .controls {
  width: 280px;
  flex: 0 0 280px;
  padding: 16px;
  border-left: 1px solid var(--border);
  border-top: none;
}

.controls-row {
  display: flex;
  gap: 12px;
  align-items: center;
}

.viewer.bottom .controls-main {
  flex-wrap: wrap;
  align-items: flex-start;
}

.viewer.bottom .controls-secondary {
  flex-wrap: wrap;
}

.controls-tertiary {
  flex-wrap: wrap;
  align-items: stretch;
  gap: 8px;
}

.control-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 50px;
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--border) 78%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--bg) 42%, transparent);
}

.group-title {
  flex-shrink: 0;
  align-self: center;
  font-size: 0.76rem;
  font-weight: 650;
  color: var(--muted);
  letter-spacing: 0.04em;
  white-space: nowrap;
}

.canvas-tools {
  flex: 0 1 auto;
}

.viewer.bottom:not(.mobile) .controls {
  padding: 10px 14px;
}

.viewer.bottom:not(.mobile) .controls-body {
  gap: 8px;
}

.viewer.bottom:not(.mobile) .controls-main {
  flex-wrap: nowrap;
  align-items: center;
}

.viewer.bottom:not(.mobile) .controls-secondary {
  flex-wrap: nowrap;
  padding: 0 2px;
}

.viewer.bottom:not(.mobile) .controls-tertiary {
  display: grid;
  grid-template-columns:
    minmax(0, 1fr) minmax(0, 1.4fr)
    minmax(0, 1fr) minmax(0, 1.65fr);
}

.viewer.bottom:not(.mobile) .controls-tertiary .control-group {
  min-width: 0;
  min-height: 48px;
  padding: 6px 8px;
  gap: 6px;
  align-items: center;
}

.viewer.bottom:not(.mobile) .background-control code,
.viewer.bottom:not(.mobile) .background-control label > span,
.viewer.bottom:not(.mobile) .export-field > span,
.viewer.bottom:not(.mobile) .export-group small {
  display: none;
}

.viewer.bottom:not(.mobile) .export-group {
  flex-wrap: nowrap;
}

.viewer.bottom:not(.mobile) .export-field:first-of-type {
  flex: 0 1 110px;
  min-width: 72px;
}

.viewer.bottom:not(.mobile) .export-field select {
  min-width: 0;
  width: 64px;
}

.viewer.bottom:not(.mobile) .export-field:first-of-type select {
  width: 100%;
}

.viewer.bottom:not(.mobile) .export-btn {
  padding-inline: 8px;
}

.viewer.bottom:not(.mobile) .viewport-control label {
  min-width: 0;
  flex: 1;
}

.viewer.bottom:not(.mobile) .viewport-control input[type="number"] {
  width: 60px;
  min-width: 0;
  flex: 1;
}

@media (min-width: 769px) and (max-width: 1279px) {
  .viewer.bottom:not(.mobile) .controls-tertiary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.viewer.side .controls-row {
  flex-direction: column;
  align-items: stretch;
}

.viewer.side .control-group {
  width: 100%;
}

.viewer.side .group-title {
  width: 100%;
}

.viewer.side .canvas-tools {
  flex-direction: column;
  align-items: stretch;
}

.viewer.side .canvas-tools .background-control {
  width: 100%;
  flex-wrap: wrap;
}

.viewer.side .viewport-control {
  flex-direction: column;
  align-items: stretch;
}

.viewer.side .viewport-control label {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  flex: none;
  width: 100%;
}

.viewer.side .viewport-control input[type="number"] {
  width: 100%;
  min-width: 0;
}

.viewer.side .viewport-control .compact-btn {
  width: 100%;
}

.seq-tabs {
  display: flex;
  gap: 6px;
}

.viewer.bottom .seq-tabs {
  flex: 1;
  min-width: 0;
  flex-wrap: wrap;
}

.viewer.side .seq-tabs {
  flex-direction: column;
}

.seq-tabs button {
  text-align: left;
  display: flex;
  justify-content: space-between;
  white-space: nowrap;
}

.viewer.bottom .seq-tabs button {
  flex: 0 1 auto;
}

.seq-tabs button.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.count {
  color: var(--muted);
  font-size: 0.85em;
  margin-left: 8px;
}

.transport {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.viewer.side .transport {
  width: 100%;
}

.check {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.9em;
  color: var(--muted);
}

.scrub {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.85em;
  color: var(--muted);
}

.viewer.bottom .scrub {
  flex: 1;
  min-width: 180px;
}

.viewer.side .scrub {
  width: 100%;
}

.scrub input {
  width: 100%;
}

.scrub input[type="range"],
.speed input[type="range"] {
  margin-inline: 0;
}

.speed {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.9em;
  min-width: 140px;
}

.viewer.side .speed {
  width: 100%;
}

.fit-btn {
  flex-shrink: 0;
}

.viewer.side .fit-btn {
  width: 100%;
}

.background-control,
.viewport-control {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  font-size: 0.85em;
  color: var(--muted);
}

.background-control label,
.viewport-control label {
  display: flex;
  align-items: center;
  gap: 4px;
}

.background-control input[type="color"] {
  width: 36px;
  height: 32px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  cursor: pointer;
}

.background-control code {
  color: var(--text);
  font-size: 0.9em;
}

.viewport-control input[type="number"] {
  width: 78px;
  min-height: 32px;
  padding: 4px 6px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
}

.zoom-field span {
  white-space: nowrap;
}

.compact-btn {
  min-height: 32px;
  padding: 4px 8px;
  white-space: nowrap;
}

.compact-btn.active {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.layer-control {
  flex-wrap: wrap;
}

.layer-mode-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.viewer.side .layer-control,
.viewer.mobile .layer-control {
  flex-direction: column;
  align-items: stretch;
}

.viewer.side .layer-mode-buttons,
.viewer.mobile .layer-mode-buttons {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  width: 100%;
}

.viewer.side .background-control,
.viewer.side .viewport-control {
  width: 100%;
  flex-wrap: wrap;
}

.viewer.side .viewport-control input[type="number"] {
  width: 100%;
}

.export-group {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: flex-end;
}

.viewer.side .export-group {
  width: 100%;
  flex-direction: column;
  align-items: stretch;
}

.export-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.85em;
  color: var(--muted);
}

.export-field select {
  min-width: 72px;
}

.export-group small {
  flex-basis: 100%;
  color: var(--muted);
  font-size: 0.8rem;
}

.viewer.side .export-field select {
  width: 100%;
}

.export-btn {
  flex-shrink: 0;
}

.export-background-check {
  min-height: 34px;
  white-space: nowrap;
}

.viewer.side .export-btn {
  width: 100%;
}

.export-error {
  margin: 0;
  font-size: 0.85em;
  color: var(--error);
  width: 100%;
}

.viewer.mobile {
  overflow: hidden;
}

.viewer.mobile .canvas-stage {
  flex: 1 1 0;
  min-height: 0;
}

.viewer.mobile .controls {
  flex: 0 1 auto;
  max-height: 50%;
  min-height: 0;
  overflow: hidden;
  padding-bottom: max(
    20px,
    calc(env(safe-area-inset-bottom, 0px) + var(--vv-bottom-inset, 0px) + 12px)
  );
}

.viewer.mobile .controls.collapsed {
  max-height: none;
  padding: 12px 16px;
  padding-bottom: max(
    20px,
    calc(env(safe-area-inset-bottom, 0px) + var(--vv-bottom-inset, 0px) + 12px)
  );
  overflow: visible;
}

.controls-collapsed-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.controls-collapsed-side {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  margin-left: auto;
}

.collapsed-action-btn {
  flex-shrink: 0;
  min-height: 36px;
  padding: 4px 8px;
  font-size: 0.78rem;
  white-space: nowrap;
}

.controls-collapsed-info {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  overflow: hidden;
}

.controls-main-top {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.viewer.bottom:not(.mobile) .controls-main-top {
  flex: 1;
  min-width: 0;
}

.viewer.side .controls-main-top {
  width: 100%;
}

.controls-main-top .seq-tabs {
  flex: 1;
  min-width: 0;
}

.controls-collapsed-label {
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.controls-collapsed-frame {
  font-size: 0.82rem;
  color: var(--muted);
  white-space: nowrap;
  flex-shrink: 0;
}

.controls-collapsed-play {
  flex-shrink: 0;
  min-height: 36px;
  padding: 4px 12px;
  font-size: 0.85rem;
}

.controls-collapse-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  min-width: 36px;
  padding: 4px 10px;
  font-size: 0.85rem;
  color: var(--muted);
  background: transparent;
  border-color: var(--border);
}

.controls-collapse-btn.compact {
  width: 36px;
  height: 36px;
  min-height: 36px;
  padding: 0;
  font-size: 0.75rem;
  line-height: 1;
}

.controls-collapse-btn:hover {
  color: var(--accent);
  border-color: var(--accent);
}

.controls-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}

.viewer.mobile .controls-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  scroll-padding-bottom: 8px;
}

.viewer.mobile .seq-tabs {
  flex-wrap: nowrap;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  padding-bottom: 4px;
}

.viewer.mobile .seq-tabs button {
  flex: 0 0 auto;
  min-height: 44px;
  padding: 8px 14px;
}

.viewer.mobile .transport {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  width: 100%;
}

.viewer.mobile .transport button {
  min-width: 0;
  min-height: 44px;
  padding: 6px 4px;
  font-size: 0.875rem;
  white-space: nowrap;
}

.viewer.mobile .transport .check {
  grid-column: 1 / -1;
}

.viewer.mobile .controls-row {
  flex-direction: column;
  align-items: stretch;
}

.viewer.mobile .controls-main-top {
  flex-direction: row;
}

.viewer.mobile .scrub,
.viewer.mobile .speed,
.viewer.mobile .fit-btn,
.viewer.mobile .background-control,
.viewer.mobile .viewport-control {
  width: 100%;
}

.viewer.mobile .fit-btn {
  min-height: 44px;
}

.viewer.mobile .background-control,
.viewer.mobile .viewport-control {
  min-height: 44px;
  flex-wrap: wrap;
}

.viewer.mobile .control-group {
  width: 100%;
}

.viewer.mobile .group-title {
  width: 100%;
}

.viewer.mobile .canvas-tools {
  flex-direction: column;
  align-items: stretch;
}

.viewer.mobile .canvas-tools .background-control {
  width: 100%;
  flex-wrap: wrap;
}

.viewer.mobile .viewport-control {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.2fr);
  align-items: center;
  gap: 8px 6px;
}

.viewer.mobile .viewport-control .group-title,
.viewer.mobile .viewport-control .compact-btn {
  grid-column: 1 / -1;
}

.viewer.mobile .viewport-control label {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  width: 100%;
  min-width: 0;
}

.viewer.mobile .viewport-control input[type="number"] {
  width: 100%;
  min-width: 0;
  min-height: 40px;
}

.viewer.mobile .viewport-control .compact-btn {
  width: 100%;
  min-height: 40px;
}

@media (max-width: 400px) {
  .collapsed-action-btn {
    padding: 4px 6px;
    font-size: 0.72rem;
  }

  .controls-collapsed-frame {
    display: none;
  }
}
</style>
