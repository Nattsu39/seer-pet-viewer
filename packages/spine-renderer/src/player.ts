import {
  PlaybackClock,
  type AnimationSequence,
  type PlaybackEvent,
  type PlayResult,
} from "@seer-pet-anim/anim-export/playback";
import {
  AtlasAttachmentLoader,
  Skeleton,
  SkeletonBinary,
  TextureAtlas,
  Vector2,
} from "@esotericsoftware/spine-core";
import {
  GLTexture,
  ManagedWebGLRenderingContext,
  ResizeMode,
  SceneRenderer,
  Shader,
  Vector3,
} from "@esotericsoftware/spine-webgl";
import type { SpineClipData } from "@seer-pet-anim/spine-bundle";
import {
  parseAtlasUsesPma,
  SPINE_PREVIEW_FPS,
} from "@seer-pet-anim/spine-bundle";
import {
  planBattleViewportExport,
  planReferenceExport,
  resolveReferenceSequence,
  streamCapturedFrames,
  throwIfAborted,
  yieldCaptureTask,
} from "@seer-pet-anim/anim-export/capture";
import type {
  BattleCaptureOptions,
  CaptureOptions,
  ExportViewport,
  BattleViewportLayout,
} from "@seer-pet-anim/anim-export";
import {
  normalizeAtlasPagesAndRegions,
  recomputeSkeletonAttachmentUvs,
  type PagePixelSize,
} from "./atlas-uv.js";
import {
  computeSpineBattleExportCamera,
  computeSpineFixedCamera,
  type FixedPlacementTransform,
} from "./battle-camera.js";
import { computeSpineNativePixelsPerUnit } from "./export-dimensions.js";
import {
  applySpineSequencePose,
  buildSpineSequencePlans,
  collectSequencePlanMarkers,
  type SpineLayerMode,
  type SpineLayerRef,
  type SpineSequencePlan,
} from "./layer-timeline.js";
import {
  computeFallbackSkeletonBounds,
  computeVisibleSkeletonBounds,
  mergeSpineBounds,
  type SpineBounds,
} from "./visible-bounds.js";

export interface SpinePlayerOptions {
  clock?: "auto" | "manual";
  signal?: AbortSignal;
  backgroundColor?: number;
  /**
   * fixed：跳过 fitToView 的全部触发点，取景完全由调用方通过
   * `setFixedTransform()` 设定（战斗布局等绝对定位场景）。
   */
  mode?: "fit" | "fixed";
  /**
   * 画布背景透明（clear alpha 0），用于多层画布叠加的组合场景
   * （战斗布局左右两侧各一层）；背景色由宿主容器提供。
   */
  transparent?: boolean;
  /** 含伴生骨架时的初始图层模式（默认 companion-front：副层叠在主层之上） */
  layerMode?: SpineLayerMode;
}

export interface SpineCaptureOptions extends CaptureOptions {
  viewport?: ExportViewport;
  sequence: string;
  scale: number;
  background: number | "transparent";
  /** 战斗视口：以战斗布局中心为锚取景，覆盖默认的单宠参考布局（不紧裁剪） */
  battle?: BattleCaptureOptions;
}

export interface SpineCapturedFrame {
  index: number;
  pixels: Uint8Array;
  width: number;
  height: number;
}

interface MountedSpineLayer extends SpineLayerRef {
  atlas: TextureAtlas;
  usesPma: boolean;
}

function hexToGlColor(hex: number): [number, number, number, number] {
  const r = ((hex >> 16) & 0xff) / 255;
  const g = ((hex >> 8) & 0xff) / 255;
  const b = (hex & 0xff) / 255;
  return [r, g, b, 1];
}

const SPINE_MEDIUM_PRECISION = "precision mediump float;";
const SPINE_HIGH_PRECISION = `#ifdef GL_FRAGMENT_PRECISION_HIGH
					precision highp float;
				#else
					precision mediump float;
				#endif`;

/**
 * spine-webgl 4.0 的片元着色器写死 mediump，移动端 fp16 下大图集 UV 插值
 * 精度不够会抖动/发糊；支持 highp 时改用 highp，老设备保持 mediump。
 */
function upgradeSpineBatcherPrecision(
  renderer: SceneRenderer,
  context: ManagedWebGLRenderingContext,
): void {
  const holder = renderer as unknown as { batcherShader?: Shader };
  const current = holder.batcherShader;
  if (!current) return;

  const fragment = current.getFragmentSource();
  if (!fragment.includes(SPINE_MEDIUM_PRECISION)) return;

  const upgraded = new Shader(
    context,
    current.getVertexShaderSource(),
    fragment.replace(SPINE_MEDIUM_PRECISION, SPINE_HIGH_PRECISION),
  );
  current.dispose();
  holder.batcherShader = upgraded;
}

export class SpinePlayer {
  private canvas!: HTMLCanvasElement;
  private context!: ManagedWebGLRenderingContext;
  private renderer!: SceneRenderer;
  private layers: MountedSpineLayer[] = [];
  private sequencePlans: SpineSequencePlan[] = [];
  private currentPlan: SpineSequencePlan | null = null;
  private activeLayerIndices: number[] = [];
  private layerMode: SpineLayerMode = "companion-front";
  private clip: SpineClipData | null = null;
  private glTextures: GLTexture[] = [];

  private clock = new PlaybackClock();
  private captureClock: PlaybackClock | null = null;
  private manual = false;
  private destroyed = false;
  private playing = false;
  private loop = true;
  private frameIndex = 0;
  private frameCount = 0;
  private backgroundColor = 0x1a1a2e;

  private rafId = 0;
  private lastTime = 0;
  private onFrameChange?: (frame: number, total: number) => void;
  private onViewportChange?: (state: {
    x: number;
    y: number;
    zoom: number;
  }) => void;

  private fitZoom = 1;
  private userZoom = 1;
  private cameraX = 0;
  private cameraY = 0;
  private mountMode: "fit" | "fixed" = "fit";
  private transparentBackground = false;
  private fixedTransform: FixedPlacementTransform | null = null;
  private boundsOffset = new Vector2();
  private boundsSize = new Vector2();
  private boundsTemp: number[] = new Array<number>(8);
  private resizeObserver: ResizeObserver | null = null;
  private readonly screenScratch = new Vector3();
  private readonly screenScratch2 = new Vector3();
  private exportSuspended = false;
  private resizeAfterExport = false;

  async mount(
    parent: HTMLElement,
    clip: SpineClipData,
    options: SpinePlayerOptions = {},
  ): Promise<void> {
    if (this.clip || this.destroyed)
      throw new Error("Use a fresh player for mounting");
    try {
      await this.mountInternal(parent, clip, options);
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  private mountLayer(
    clip: SpineClipData,
    kind: "primary" | "companion",
    id: string,
  ): MountedSpineLayer {
    const usesPma = parseAtlasUsesPma(clip.atlasText);
    GLTexture.DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = usesPma;

    const atlas = new TextureAtlas(clip.atlasText);
    const bitmapSizes = new Map<string, PagePixelSize>();
    for (const page of atlas.pages) {
      const bitmap = clip.textures.get(page.name);
      if (!bitmap || bitmap.width <= 0 || bitmap.height <= 0) {
        throw new Error(`缺少纹理页: ${page.name}`);
      }
      bitmapSizes.set(page.name, {
        width: bitmap.width,
        height: bitmap.height,
      });
    }
    normalizeAtlasPagesAndRegions(atlas, bitmapSizes);
    for (const page of atlas.pages) {
      const bitmap = clip.textures.get(page.name)!;
      const glTex = new GLTexture(this.context, bitmap);
      glTex.setFilters(page.minFilter, page.magFilter);
      page.setTexture(glTex);
      this.glTextures.push(glTex);
    }

    const attachmentLoader = new AtlasAttachmentLoader(atlas);
    const binary = new SkeletonBinary(attachmentLoader);
    binary.scale = clip.scale;
    const skeletonData = binary.readSkeletonData(clip.skeletonBytes);
    recomputeSkeletonAttachmentUvs(skeletonData);
    const skeleton = new Skeleton(skeletonData);
    skeleton.setToSetupPose();

    return { kind, id, skeleton, atlas, usesPma };
  }

  private async mountInternal(
    parent: HTMLElement,
    clip: SpineClipData,
    options: SpinePlayerOptions = {},
  ): Promise<void> {
    options.signal?.throwIfAborted();
    if (this.destroyed)
      throw new Error("Player destroyed; create a new instance");
    this.manual = options.clock === "manual";
    this.clip = clip;
    this.backgroundColor = options.backgroundColor ?? 0x1a1a2e;
    this.mountMode = options.mode ?? "fit";
    this.transparentBackground = options.transparent ?? false;
    this.layerMode = options.layerMode ?? "companion-front";

    this.canvas = document.createElement("canvas");
    this.canvas.style.display = "block";
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.touchAction = "none";
    parent.appendChild(this.canvas);

    this.context = new ManagedWebGLRenderingContext(this.canvas, {
      alpha: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    this.renderer = new SceneRenderer(this.canvas, this.context);
    upgradeSpineBatcherPrecision(this.renderer, this.context);

    const primaryLayer = this.mountLayer(clip, "primary", "primary");
    this.layers = [primaryLayer];
    for (const companion of clip.companions ?? []) {
      this.layers.push(
        this.mountLayer(companion.clip, "companion", companion.id),
      );
    }
    this.renderer.skeletonRenderer.premultipliedAlpha = primaryLayer.usesPma;
    this.sequencePlans = buildSpineSequencePlans(this.layers);

    const defaultAnim =
      clip.animations.find((a) => a === "await" || a === "standby") ??
      this.sequencePlans.find((p) => p.name === "await" || p.name === "standby")
        ?.name ??
      clip.animations[0] ??
      this.sequencePlans[0]?.name;
    if (defaultAnim) {
      this.setSequence(defaultAnim);
    }

    if (this.destroyed || options.signal?.aborted)
      throw new DOMException("Mount aborted", "AbortError");
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(parent);
    this.resize();
    this.lastTime = performance.now();
    if (!this.manual) this.tick();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.captureClock?.destroy();
    this.clock.destroy();
    this.playing = false;
    this.onFrameChange = undefined;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver?.disconnect();
    this.renderer?.dispose();
    for (const tex of this.glTextures) tex.dispose();
    this.glTextures = [];
    // Page textures were disposed above; atlas.dispose would dispose them twice.
    this.layers = [];
    this.sequencePlans = [];
    this.currentPlan = null;
    this.activeLayerIndices = [];
    this.canvas?.remove();
    this.context?.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.onViewportChange = undefined;
    // Drop disposed scene references, including borrowed atlas bitmaps on attachments.
    this.renderer = undefined!;
    this.context = undefined!;
    this.canvas = undefined!;
    this.clip = null;
  }

  hasCompanionLayers(): boolean {
    return this.layers.length > 1;
  }

  getLayerMode(): SpineLayerMode {
    return this.layerMode;
  }

  setLayerMode(mode: SpineLayerMode): void {
    if (this.layerMode === mode) return;
    this.layerMode = mode;
    if (!this.clip || this.destroyed || !this.currentPlan) return;
    this.applyPose(this.clock.time);
    this.updateBounds();
    this.fitToView();
    if (!this.manual && !this.exportSuspended) {
      this.render();
    }
  }

  setOnFrameChange(cb: (frame: number, total: number) => void): void {
    this.onFrameChange = cb;
  }

  setOnViewportChange(
    cb: (state: { x: number; y: number; zoom: number }) => void,
  ): void {
    this.onViewportChange = cb;
  }

  setBackgroundColor(color: number): void {
    if (this.captureClock) return;
    this.backgroundColor = color;
  }

  setSequence(name: string): void {
    if (this.captureClock) return;
    this.selectSequence(name);
  }

  private findPlan(name: string): SpineSequencePlan | undefined {
    return this.sequencePlans.find((plan) => plan.name === name);
  }

  private selectSequence(name: string): boolean {
    if (!this.clip || this.destroyed) return false;
    const plan = this.findPlan(name);
    if (!plan) return false;

    const wasPlaying = this.playing;
    if (
      this.clock.select(
        this.getSequences().find((item) => item.name === name)!,
      ) === null
    )
      return false;
    this.clock.playing = wasPlaying;
    this.currentPlan = plan;
    this.frameCount = Math.max(1, Math.ceil(plan.duration * SPINE_PREVIEW_FPS));
    this.frameIndex = 0;
    this.applyPose(0);
    this.updateBounds();
    this.fitToView();
    this.emitFrame();
    return !this.destroyed;
  }

  play(): void {
    this.clock.playing = true;
    this.playing = true;
    this.lastTime = performance.now();
  }

  pause(): void {
    this.clock.playing = false;
    this.playing = false;
  }

  setLoop(loop: boolean): void {
    this.clock.loop = loop;
    this.loop = loop;
  }

  setSpeed(speed: number): void {
    this.clock.setSpeed(speed);
  }

  gotoFrame(frame: number): void {
    if (!this.frameCount) return;
    this.frameIndex = Math.max(0, Math.min(frame, this.frameCount - 1));
    this.clock.seek(this.frameIndex / SPINE_PREVIEW_FPS);
    this.applyPose(this.clock.time);
    if (!this.manual) this.render();
    this.emitFrame();
  }

  getSequences(): AnimationSequence[] {
    return this.sequencePlans.map((plan) => ({
      name: plan.name,
      duration: plan.duration,
      playable: Number.isFinite(plan.duration) && plan.duration >= 0,
      markers: collectSequencePlanMarkers(plan),
    }));
  }

  playSequence(name: string, options: { loop?: boolean } = {}): PlayResult {
    if (this.destroyed) return { ok: false, reason: "destroyed" };
    const seq = this.getSequences().find((item) => item.name === name);
    if (!seq) return { ok: false, reason: "missing" };
    if (!seq.playable) return { ok: false, reason: "unplayable" };
    if (!this.selectSequence(name))
      return {
        ok: false,
        reason: this.destroyed ? "destroyed" : "interrupted",
      };
    this.setLoop(options.loop ?? false);
    this.play();
    return { ok: true, playbackId: this.clock.playbackId };
  }

  subscribe(listener: (event: PlaybackEvent) => void): () => void {
    return this.clock.subscribe(listener);
  }

  cancel(): void {
    this.captureClock?.cancel();
    this.clock.cancel();
    this.playing = this.clock.playing;
  }

  getTime(): number {
    return this.clock.time;
  }

  seek(seconds: number): void {
    this.clock.seek(seconds);
    this.sampleClock();
  }

  advance(seconds: number): void {
    const time = this.clock.time,
      id = this.clock.playbackId;
    this.clock.advance(seconds);
    this.playing = this.clock.playing;
    if (
      !this.destroyed &&
      !this.exportSuspended &&
      (time !== this.clock.time || id !== this.clock.playbackId)
    )
      this.sampleClock();
  }

  private sampleClock(): void {
    if (!this.clip || !this.currentPlan) return;
    this.applyPose(this.clock.time);
    this.frameIndex = Math.min(
      this.frameCount - 1,
      Math.floor(this.clock.time * SPINE_PREVIEW_FPS),
    );
    this.emitFrame();
  }

  draw(): void {
    if (!this.destroyed && !this.exportSuspended && this.clip) this.render();
  }

  getSequenceFrameCount(name: string): number {
    const plan = this.findPlan(name);
    if (!plan) return 0;
    return Math.max(1, Math.ceil(plan.duration * SPINE_PREVIEW_FPS));
  }

  getExportFps(): number {
    return SPINE_PREVIEW_FPS;
  }

  async *captureFrames(
    options: SpineCaptureOptions,
  ): AsyncGenerator<SpineCapturedFrame> {
    if (!this.clip || this.layers.length === 0) return;
    const plan = this.findPlan(options.sequence);
    if (!plan) return;

    if (this.captureClock) throw new Error("Capture already in progress");
    const wasPlaying = this.playing;
    const savedSequence = this.currentPlan?.name;
    const savedFrame = this.frameIndex;
    const savedBg = this.backgroundColor;
    const savedUserZoom = this.userZoom;
    const savedCameraX = this.cameraX;
    const savedCameraY = this.cameraY;
    const savedCanvasW = this.canvas.width;
    const savedCanvasH = this.canvas.height;
    const savedScaleXs = this.layers.map((layer) => layer.skeleton.scaleX);

    const playbackClock = this.clock;
    this.captureClock = playbackClock;
    this.clock = new PlaybackClock();
    try {
      this.exportSuspended = true;
      this.pause();

      let refScale = 1;
      let refBounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
      if (options.battle) {
        // 战斗视口：锚点为战斗布局中心，不需要参考序列归一
        if (savedSequence !== options.sequence) {
          this.selectSequence(options.sequence);
        }
      } else {
        const refName = resolveReferenceSequence(
          this.sequencePlans.map((item) => item.name),
        );
        const refFrameTotal = this.getSequenceFrameCount(refName);
        if (refFrameTotal <= 0) return;

        if (savedSequence !== refName) {
          this.selectSequence(refName);
        }
        // 必须在切到目标序列前步进参考序列求包围盒
        refBounds = await this.computeSequenceBounds(
          refFrameTotal,
          options.signal,
        );
        refScale = computeSpineNativePixelsPerUnit(this.clip.scale);
        if (options.sequence !== refName) {
          this.selectSequence(options.sequence);
        }
      }

      const frameTotal = this.frameCount;
      let bounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
      let layout: {
        width: number;
        height: number;
        pixelsPerUnitX: number;
        pixelsPerUnitY: number;
      };
      let battleLayout: BattleViewportLayout | null = null;
      let keepViewport = !!options.viewport;
      if (options.battle) {
        // 战斗视口固定设计帧尺寸，与序列包围盒无关，无需逐帧扫包围盒
        battleLayout = planBattleViewportExport(options.battle, options.scale);
        layout = battleLayout;
      } else {
        bounds = options.viewport
          ? refBounds
          : await this.computeSequenceBounds(frameTotal, options.signal);
        const referenceLayout = planReferenceExport(
          bounds,
          refScale,
          options.scale,
          options.maxSide,
          undefined,
          options.viewport,
        );
        layout = referenceLayout;
        if (referenceLayout.crop) {
          bounds = refBounds;
          keepViewport = true;
          options.onViewportCrop?.(referenceLayout.crop);
        }
      }
      const transparent = options.background === "transparent";

      if (transparent) {
        this.backgroundColor = 0x000000;
        this.renderWithAlphaClear = true;
      } else if (typeof options.background === "number") {
        this.backgroundColor = options.background;
        this.renderWithAlphaClear = false;
      }

      this.syncExportViewport(layout.width, layout.height);
      if (battleLayout) {
        this.applyBattleExportCamera(battleLayout);
        const scaleX = battleLayout.pixelsPerUnitX < 0 ? -1 : 1;
        for (const layer of this.layers) {
          layer.skeleton.scaleX = scaleX;
        }
      } else {
        this.applyExportCamera(bounds, layout.pixelsPerUnitX);
      }

      const renderFrame = (i: number) => {
        this.frameIndex = i;
        this.applyPose(i / SPINE_PREVIEW_FPS, false);
        this.renderExport();
        return {
          pixels: this.readExportPixels(layout.width, layout.height),
          width: layout.width,
          height: layout.height,
        };
      };
      yield* streamCapturedFrames(
        frameTotal,
        renderFrame,
        !battleLayout && !keepViewport,
        options.signal,
      );
    } finally {
      try {
        if (!this.destroyed) {
          this.renderWithAlphaClear = false;
          this.backgroundColor = savedBg;
          this.canvas.width = savedCanvasW;
          this.canvas.height = savedCanvasH;
          const parent = this.canvas.parentElement;
          if (this.resizeAfterExport && parent) {
            const resolution = window.devicePixelRatio || 1;
            this.canvas.width = Math.max(
              1,
              Math.floor(parent.clientWidth * resolution),
            );
            this.canvas.height = Math.max(
              1,
              Math.floor(parent.clientHeight * resolution),
            );
          }
          this.renderer.resize(ResizeMode.Expand);
          for (let i = 0; i < this.layers.length; i++) {
            this.layers[i]!.skeleton.scaleX = savedScaleXs[i] ?? 1;
          }
          this.userZoom = savedUserZoom;
          this.cameraX = savedCameraX;
          this.cameraY = savedCameraY;
          if (this.mountMode === "fixed" && this.fixedTransform) {
            this.applyFixedCamera();
          } else {
            this.updateCamera(false);
          }
          if (savedSequence && savedSequence !== this.currentPlan?.name) {
            this.selectSequence(savedSequence);
          }
          this.frameIndex = savedFrame;
          this.applyPose(this.frameIndex / SPINE_PREVIEW_FPS);
          this.render();
          if (wasPlaying) this.play();
        }
      } finally {
        this.exportSuspended = false;
        this.resizeAfterExport = false;
        this.clock = playbackClock;
        this.captureClock = null;
        this.playing = !this.destroyed && playbackClock.playing;
        if (!this.destroyed) this.sampleClock();
      }
    }
  }

  private renderWithAlphaClear = false;

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  fitToView(): void {
    if (this.exportSuspended) return;
    if (this.mountMode === "fixed") return;
    this.userZoom = 1;
    this.updateCamera(true);
    this.emitViewportChange();
  }

  getViewportPosition(): { x: number; y: number } {
    return { x: this.cameraX, y: this.cameraY };
  }

  /**
   * fixed 模式专用：设定内容原点的画布像素位置与像素密度
   * （scale.x 为负表示镜像；相机各向同性，幅值以 |scale.x| 为准）。
   */
  setFixedTransform(
    position: { x: number; y: number },
    scale: { x: number; y: number },
  ): void {
    if (this.mountMode !== "fixed" || !this.renderer) return;
    this.fixedTransform = {
      position: { ...position },
      scale: { ...scale },
    };
    if (this.exportSuspended) return;
    const scaleX = scale.x < 0 ? -1 : 1;
    for (const layer of this.layers) {
      layer.skeleton.scaleX = scaleX;
      layer.skeleton.updateWorldTransform();
    }
    if (!this.manual) this.render();
  }

  setViewportPosition(x: number, y: number): void {
    if (this.exportSuspended) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.cameraX = x;
    this.cameraY = y;
    this.updateCamera(false);
    this.emitViewportChange();
  }

  getZoom(): number {
    return 1 / this.userZoom;
  }

  setZoom(zoom: number): void {
    if (this.exportSuspended) return;
    if (!Number.isFinite(zoom)) return;
    const clampedZoom = Math.max(0.1, Math.min(zoom, 16));
    this.userZoom = 1 / clampedZoom;
    this.updateCamera(false);
    this.emitViewportChange();
  }

  private emitViewportChange(): void {
    if (this.exportSuspended) return;
    this.onViewportChange?.({
      ...this.getViewportPosition(),
      zoom: this.getZoom(),
    });
  }

  enablePan(): void {
    const canvas = this.getCanvas();
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let dragCameraX = 0;
    let dragCameraY = 0;
    let pinching = false;
    let initialPinchDistance = 0;
    let initialZoom = 1;

    const endDrag = () => {
      dragging = false;
    };

    canvas.addEventListener("pointerdown", (e: PointerEvent) => {
      if (this.exportSuspended || pinching || e.button !== 0) return;
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
      startX = e.clientX;
      startY = e.clientY;
      dragCameraX = this.cameraX;
      dragCameraY = this.cameraY;
    });
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("lostpointercapture", endDrag);
    canvas.addEventListener("pointermove", (e: PointerEvent) => {
      if (this.exportSuspended || !dragging || pinching) return;
      const delta = this.screenDeltaToWorld(
        e.clientX - startX,
        e.clientY - startY,
      );
      this.cameraX = dragCameraX - delta.x;
      this.cameraY = dragCameraY - delta.y;
      this.updateCamera(false);
      this.emitViewportChange();
    });
    canvas.addEventListener(
      "wheel",
      (e: WheelEvent) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 0.9 : 1.1;
        this.setZoom(this.getZoom() * factor);
      },
      { passive: false },
    );

    canvas.addEventListener(
      "touchstart",
      (e: TouchEvent) => {
        if (e.touches.length === 2) {
          pinching = true;
          initialPinchDistance = getTouchDistance(e.touches[0], e.touches[1]);
          initialZoom = this.getZoom();
        }
      },
      { passive: false },
    );

    canvas.addEventListener(
      "touchmove",
      (e: TouchEvent) => {
        if (!pinching || e.touches.length !== 2) return;
        e.preventDefault();
        const currentDistance = getTouchDistance(e.touches[0], e.touches[1]);
        const scale = currentDistance / initialPinchDistance;
        this.setZoom(initialZoom * scale);
      },
      { passive: false },
    );

    canvas.addEventListener("touchend", () => {
      pinching = false;
    });

    function getTouchDistance(t1: Touch, t2: Touch): number {
      const dx = t1.clientX - t2.clientX;
      const dy = t1.clientY - t2.clientY;
      return Math.sqrt(dx * dx + dy * dy);
    }
  }

  private screenDeltaToWorld(dx: number, dy: number): { x: number; y: number } {
    const { camera } = this.renderer;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w <= 0 || h <= 0) return { x: 0, y: 0 };

    camera.update();
    const origin = this.screenScratch.set(0, 0, 0);
    const offset = this.screenScratch2.set(dx, dy, 0);
    camera.screenToWorld(origin, w, h);
    camera.screenToWorld(offset, w, h);
    return { x: offset.x - origin.x, y: offset.y - origin.y };
  }

  private activeSkeletons(): Skeleton[] {
    const out: Skeleton[] = [];
    for (const index of this.activeLayerIndices) {
      const layer = this.layers[index];
      if (layer) out.push(layer.skeleton);
    }
    return out;
  }

  private applyPose(time: number, loop = this.loop): void {
    if (!this.currentPlan) return;
    this.activeLayerIndices = applySpineSequencePose(
      this.layers,
      this.currentPlan,
      time,
      this.layerMode,
      loop,
    );
  }

  private updateBounds(): void {
    const plan = this.currentPlan;
    if (!plan) return;
    const currentTime = this.clock.time;
    const skeletonsAtCurrent = this.activeSkeletons();
    let bounds: SpineBounds | null = computeVisibleSkeletonBounds(
      skeletonsAtCurrent,
      this.boundsTemp,
    );

    // 若首帧全透明（如 appear / 独立 _base）或含伴生叠加层（召唤体在后半段显现），
    // 在整段序列上均匀采样并合并可见包围盒，避免取景裁切或零尺寸。
    const needsMultiSample =
      bounds === null ||
      (plan.hasCompanion && this.activeLayerIndices.length > 1);
    if (needsMultiSample && plan.duration > 0) {
      const sampleSteps = 16;
      for (let i = 0; i <= sampleSteps; i++) {
        const sampleTime = (plan.duration * i) / sampleSteps;
        this.applyPose(sampleTime, false);
        bounds = mergeSpineBounds(
          bounds,
          computeVisibleSkeletonBounds(this.activeSkeletons(), this.boundsTemp),
        );
      }
      this.applyPose(currentTime);
    }

    if (!bounds) {
      bounds = computeFallbackSkeletonBounds(
        this.activeSkeletons(),
        this.boundsTemp,
      );
    }
    if (!bounds) {
      this.boundsOffset.set(0, 0);
      this.boundsSize.set(1, 1);
      return;
    }
    this.boundsOffset.set(bounds.minX, bounds.minY);
    this.boundsSize.set(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  }

  private updateCamera(resetPosition: boolean): void {
    if (!this.renderer) return;
    const { camera } = this.renderer;
    const pad = 40;
    const bw = this.boundsSize.x || 1;
    const bh = this.boundsSize.y || 1;
    const availW = Math.max(1, camera.viewportWidth - pad * 2);
    const availH = Math.max(1, camera.viewportHeight - pad * 2);
    this.fitZoom = Math.max(bw / availW, bh / availH) * 1.05;
    camera.zoom = this.fitZoom * this.userZoom;

    const cx = this.boundsOffset.x + bw / 2;
    const cy = this.boundsOffset.y + bh / 2;
    if (resetPosition) {
      this.cameraX = cx;
      this.cameraY = cy;
    }
    camera.position.x = this.cameraX;
    camera.position.y = this.cameraY;
    camera.update();
  }

  private resize(): void {
    if (this.exportSuspended) {
      this.resizeAfterExport = true;
      return;
    }
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.floor(parent.clientWidth * dpr));
    const h = Math.max(1, Math.floor(parent.clientHeight * dpr));
    this.canvas.width = w;
    this.canvas.height = h;
    this.renderer.resize(ResizeMode.Expand);
    this.fitToView();
  }

  private emitFrame(): void {
    this.onFrameChange?.(this.frameIndex, this.frameCount);
  }

  private tick = (): void => {
    this.rafId = requestAnimationFrame(this.tick);
    const now = performance.now();
    const delta = (now - this.lastTime) / 1000;
    this.lastTime = now;

    this.advance(delta);

    if (!this.exportSuspended) {
      this.render();
    }
  };

  private async computeSequenceBounds(
    frameTotal: number,
    signal?: AbortSignal,
  ): Promise<SpineBounds> {
    let bounds: SpineBounds | null = null;
    for (let i = 0; i < frameTotal; i++) {
      throwIfAborted(signal);
      if (signal && i % 8 === 0) await yieldCaptureTask(signal);
      this.applyPose(i / SPINE_PREVIEW_FPS, false);
      bounds = mergeSpineBounds(
        bounds,
        computeVisibleSkeletonBounds(this.activeSkeletons(), this.boundsTemp),
      );
    }
    if (!bounds) {
      bounds = computeFallbackSkeletonBounds(
        this.activeSkeletons(),
        this.boundsTemp,
      );
    }
    return bounds ?? { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  }

  private applyExportCamera(bounds: SpineBounds, pixelsPerUnit: number): void {
    const { camera } = this.renderer;
    const bw = bounds.maxX - bounds.minX || 1;
    const bh = bounds.maxY - bounds.minY || 1;
    this.fitZoom = 1 / pixelsPerUnit;
    camera.zoom = this.fitZoom;
    this.cameraX = bounds.minX + bw / 2;
    this.cameraY = bounds.minY + bh / 2;
    camera.position.x = this.cameraX;
    camera.position.y = this.cameraY;
    camera.update();
  }

  /** 导出时固定 backing-store 尺寸；勿用 SceneRenderer.resize（会按 CSS client 尺寸覆盖 canvas） */
  private syncExportViewport(width: number, height: number): void {
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const gl = this.context.gl;
    gl.viewport(0, 0, width, height);
    this.renderer.camera.setViewport(width, height);
  }

  private drawActiveLayers(): void {
    this.renderer.begin();
    for (const index of this.activeLayerIndices) {
      const layer = this.layers[index];
      if (!layer) continue;
      this.renderer.skeletonRenderer.premultipliedAlpha = layer.usesPma;
      this.renderer.drawSkeleton(layer.skeleton, layer.usesPma);
    }
    this.renderer.end();
  }

  private renderExport(): void {
    this.syncExportViewport(this.canvas.width, this.canvas.height);
    const gl = this.context.gl;
    if (this.renderWithAlphaClear) {
      gl.clearColor(0, 0, 0, 0);
    } else {
      const [r, g, b, a] = hexToGlColor(this.backgroundColor);
      gl.clearColor(r, g, b, a);
    }
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.drawActiveLayers();
  }

  private readExportPixels(width: number, height: number): Uint8Array {
    const gl = this.context.gl;
    const raw = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    const rowBytes = width * 4;
    const out = new Uint8Array(raw.length);
    for (let y = 0; y < height; y++) {
      const srcRow = (height - 1 - y) * rowBytes;
      out.set(raw.subarray(srcRow, srcRow + rowBytes), y * rowBytes);
    }
    for (let i = 0; i < out.length; i += 4) {
      const a = out[i + 3]! / 255;
      if (a <= 0) {
        out[i] = 0;
        out[i + 1] = 0;
        out[i + 2] = 0;
        continue;
      }
      if (a >= 1) continue;
      out[i] = Math.min(255, Math.round(out[i]! / a));
      out[i + 1] = Math.min(255, Math.round(out[i + 1]! / a));
      out[i + 2] = Math.min(255, Math.round(out[i + 2]! / a));
    }
    return out;
  }

  private render(): void {
    this.renderer.resize(ResizeMode.Expand);
    if (this.mountMode === "fixed" && this.fixedTransform) {
      this.applyFixedCamera();
    } else {
      this.updateCamera(false);
    }

    const gl = this.context.gl;
    if (this.transparentBackground || this.renderWithAlphaClear) {
      // premultiplied 上下文的透明清屏只能是 (0,0,0,0)；带颜色 RGB 的
      // (r,g,b,0) 是非法预乘态，浏览器会合成出白色不透明画布
      gl.clearColor(0, 0, 0, 0);
    } else {
      const [r, g, b] = hexToGlColor(this.backgroundColor);
      gl.clearColor(r, g, b, 1);
    }
    gl.clear(gl.COLOR_BUFFER_BIT);

    this.drawActiveLayers();
  }

  /** fixed 模式：按当前画布尺寸重算相机（position 为 CSS 像素，pixelRatio 换算到 backing store） */
  private applyFixedCamera(): void {
    if (!this.renderer || !this.fixedTransform) return;
    const clientW = this.canvas.clientWidth || this.canvas.width;
    const pixelRatio = this.canvas.width / clientW;
    const params = computeSpineFixedCamera(
      this.fixedTransform,
      this.canvas.width,
      this.canvas.height,
      pixelRatio,
    );
    const { camera } = this.renderer;
    camera.zoom = params.zoom;
    camera.position.x = params.x;
    camera.position.y = params.y;
    camera.update();
  }

  private applyBattleExportCamera(layout: BattleViewportLayout): void {
    const params = computeSpineBattleExportCamera(layout);
    const { camera } = this.renderer;
    camera.zoom = params.zoom;
    camera.position.x = params.x;
    camera.position.y = params.y;
    camera.update();
  }
}
