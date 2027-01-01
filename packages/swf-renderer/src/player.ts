import {
  PlaybackClock,
  type AnimationSequence,
  type PlaybackEvent,
  type PlayResult,
} from "@seer-pet-anim/anim-export/playback";
import {
  Application,
  Container,
  Geometry,
  Mesh,
  RenderTexture,
  Shader,
  Texture,
  WebGLRenderer,
  type Ticker,
} from "pixi.js";
import {
  planBattleViewportExport,
  planReferenceExport,
  resolveReferenceSequence,
  streamCapturedFrames,
} from "@seer-pet-anim/anim-export/capture";
import type {
  BattleCaptureOptions,
  CaptureOptions,
  BattleViewportLayout,
  ExportViewport,
} from "@seer-pet-anim/anim-export";
import { computeSwfBattleExportRootTransform } from "./battle-transform.js";
import { readRenderTexturePixels } from "./read-render-texture-pixels.js";
import type {
  SwfClipData,
  SwfFrame,
  SwfSequence,
  SwfSubMesh,
} from "@seer-pet-anim/swf-bundle";
import {
  computeSequenceVertexBounds,
  resolveSwfPixelsPerUnit,
  insetQuadUvs,
  insetTileSliceQuadUvs,
  isSwfContentLayer,
  sliceQuadAcrossTiles,
} from "@seer-pet-anim/swf-bundle";
import {
  materialToPixiBlend,
  needsGrabPass,
  needsPmaShaderOutput,
  needsStencilTest,
  isMaskClearer,
  isMaskWriter,
} from "./blend.js";
import { grabModeId } from "./shaders.js";
import {
  createSwfShader,
  supportsHighPrecisionFragmentShader,
  updateSwfShaderResources,
} from "./swf-shader.js";
import { GrabCapture, type SwfGrabStats } from "./grab-capture.js";
import {
  getEmbeddingDiagnostics,
  getGrabHostDiagnostics,
  hasGrabMaterials,
  type SwfEmbeddingContext,
} from "./embedding.js";
import {
  destroyAtlasLayout,
  prepareAtlasTiles,
  releaseAtlasLayoutPixels,
  type AtlasUploader,
  type SwfAtlasLayout,
} from "./atlas-layout.js";

export interface SwfPlayerOptions {
  /** Manual mode never starts a ticker; call advance(seconds), then draw(). */
  clock?: "auto" | "manual";
  signal?: AbortSignal;
  backgroundColor?: number;
  tint?: [number, number, number, number];
  /** 测试用：覆盖 WebGL MAX_TEXTURE_SIZE（例如强制 4096 验证分块） */
  maxTextureSize?: number;
  /**
   * 图集分块后释放 clip.atlas 原始大图（需保留 bundle 以便 remount 时恢复）。
   * 预转换 swfclip 目录加载时应为 false。
   */
  releaseAtlasAfterSplit?: boolean;
  /**
   * 纹理上传 GPU 后释放 CPU 侧图集位图（8192 图集省约 256 MiB 常驻）。
   * 代价：放弃 WebGL context-loss 自动恢复，remount 前需要 `ensureSwfClipAtlas()`
   * 从 bundle 恢复图集，因此同样只在仍持有 bundle buffer 时启用。
   */
  releaseAtlasAfterUpload?: boolean;
  /**
   * fixed：跳过 fitToView 的全部触发点，根变换完全由调用方通过
   * `setFixedTransform()` 设定（战斗布局等绝对定位场景）。
   */
  mode?: "fit" | "fixed";
  /**
   * 画布背景透明（backgroundAlpha 0），用于多层画布叠加的组合场景
   * （战斗布局左右两侧各一层）；背景色由宿主容器提供。
   */
  transparent?: boolean;
}

export interface SwfCaptureOptions extends CaptureOptions {
  viewport?: ExportViewport;
  sequence: string;
  scale: number;
  background: number | "transparent";
  /** 与 pet_export.py RENDER_FX_LAYERS 对应，默认不渲染 add 特效层 */
  renderFxLayers?: boolean;
  /** 战斗视口：以战斗布局中心为锚取景，覆盖默认的单宠参考布局（不紧裁剪） */
  battle?: BattleCaptureOptions;
}

export interface SwfCapturedFrame {
  index: number;
  pixels: Uint8Array;
  width: number;
  height: number;
}

type MeshRole = "content" | "mask";

type TileShaderSet = {
  normal: Shader;
  pma: Shader;
  grab: Shader;
  mask: Shader;
};

export class SwfPlayer {
  private app!: Application;
  private clock = new PlaybackClock();
  private captureClock: PlaybackClock | null = null;
  private manual = false;
  private externalRenderer: WebGLRenderer | null = null;
  private mounting = false;
  private rejectMount?: () => void;
  private get renderer() {
    return this.externalRenderer ?? this.app?.renderer;
  }
  private destroyed = false;
  private root = new Container();
  private stage = new Container();
  private texture!: Texture;
  private atlasLayout: SwfAtlasLayout | null = null;
  private clip: SwfClipData | null = null;
  private sequence: SwfSequence | null = null;
  private frameIndex = 0;
  private playing = false;
  private tint: [number, number, number, number] = [1, 1, 1, 1];
  private grabCapture = new GrabCapture();
  private meshes: Mesh<Geometry, Shader>[] = [];
  private shaders: {
    normal: Shader | null;
    pma: Shader | null;
    grab: Shader | null;
    mask: Shader | null;
  } = {
    normal: null,
    pma: null,
    grab: null,
    mask: null,
  };
  /** 分块图集时每个 tile 独立 shader，避免共享 uniform 导致采错纹理 */
  private tileShaders: TileShaderSet[] | null = null;
  private highPrecisionSampling = true;
  private bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  private fitScale = 1;
  private userZoom = 1;
  private mountMode: "fit" | "fixed" = "fit";
  private transparentBackground = false;
  /**
   * Pixi 的 resizeTo 只监听 window resize；宿主元素自身尺寸变化
   * （如战斗布局缩放 stage 盒子）需要自行观察并触发 app.resize()
   */
  private hostResizeObserver: ResizeObserver | null = null;
  private onFrameChange?: (frame: number, total: number) => void;
  private onViewportChange?: (state: {
    x: number;
    y: number;
    zoom: number;
  }) => void;
  private readonly handleTick = (ticker: Ticker): void => {
    this.advance(ticker.deltaMS / 1000);
  };
  private readonly handleRendererResize = (): void => {
    if (this.mountMode !== "fixed") this.fitToView();
  };

  async mount(
    parent: HTMLElement,
    clip: SwfClipData,
    options: SwfPlayerOptions = {},
  ): Promise<void> {
    if (this.mounting || this.clip || this.destroyed)
      throw new Error("Use a fresh player for mounting");
    options.signal?.throwIfAborted();
    this.mounting = true;
    return this.withMountCancellation(options.signal, () =>
      this.mountStandalone(parent, clip, options),
    );
  }

  private async mountStandalone(
    parent: HTMLElement,
    clip: SwfClipData,
    options: SwfPlayerOptions = {},
  ): Promise<void> {
    options.signal?.throwIfAborted();
    this.manual = options.clock === "manual";
    this.clip = clip;
    this.tint = options.tint ?? [1, 1, 1, 1];
    this.mountMode = options.mode ?? "fit";
    this.transparentBackground = options.transparent ?? false;

    const app = new Application();
    await app.init({
      autoStart: !this.manual,
      resizeTo: parent,
      // premultiplied 上下文下清屏色必须是 (0,0,0,0)：带主题色 RGB 的 (r,g,b,0)
      // 是非法预乘态，浏览器会合成出白色不透明画布，盖住下层内容
      background: options.transparent
        ? 0x000000
        : (options.backgroundColor ?? 0x1a1a2e),
      backgroundAlpha: options.transparent ? 0 : 1,
      antialias: true,
      preferWebGLVersion: 2,
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
      preference: "webgl",
      useBackBuffer: hasGrabMaterials(clip) && !options.transparent,
    });
    if (this.destroyed) {
      app.destroy(true, { children: true });
      throw new DOMException("Mount aborted", "AbortError");
    }
    this.app = app;
    if (hasGrabMaterials(clip)) {
      const diagnostics = SwfPlayer.getEmbeddingDiagnostics(clip, {
        renderer: app.renderer,
      });
      if (diagnostics.length) throw new Error(diagnostics.join("; "));
    }
    parent.appendChild(this.app.canvas);
    this.hostResizeObserver = new ResizeObserver(() => this.app?.resize());
    this.hostResizeObserver.observe(parent);

    await this.initializeGraphics(this.app.stage, clip, options);
    this.fitToView();
    this.renderer.on("resize", this.handleRendererResize);
    if (!this.manual) this.app.ticker.add(this.handleTick);
  }

  /** Attach to a borrowed WebGL renderer. Host owns rendering, ordering and masks.
   * Grab materials capture the current render target at their draw boundary.
   */
  async mountInto(
    parent: Container,
    renderer: WebGLRenderer,
    clip: SwfClipData,
    options: Omit<SwfPlayerOptions, "clock" | "mode"> = {},
  ): Promise<void> {
    if (this.mounting || this.clip || this.destroyed)
      throw new Error("Use a fresh player for mounting");
    options.signal?.throwIfAborted();
    const diagnostics = SwfPlayer.getEmbeddingDiagnostics(clip, {
      renderer,
      parent,
    });
    if (diagnostics.length) throw new Error(diagnostics.join("; "));
    if (!(renderer instanceof WebGLRenderer))
      throw new Error("A compatible Pixi WebGLRenderer is required");
    this.mounting = true;
    this.externalRenderer = renderer;
    this.manual = true;
    this.mountMode = "fixed";
    this.clip = clip;
    this.tint = options.tint ?? [1, 1, 1, 1];
    await this.withMountCancellation(options.signal, () =>
      this.initializeGraphics(parent, clip, options),
    );
  }
  static getEmbeddingDiagnostics(
    clip: SwfClipData,
    context: SwfEmbeddingContext = {},
  ): string[] {
    return getEmbeddingDiagnostics(clip, context);
  }
  getContainer(): Container {
    return this.root;
  }
  getGrabStats(): SwfGrabStats {
    return this.grabCapture.getStats();
  }

  private async withMountCancellation(
    signal: AbortSignal | undefined,
    work: () => Promise<void>,
  ): Promise<void> {
    let onAbort: (() => void) | undefined;
    try {
      const aborted = new Promise<never>((_, reject) => {
        this.rejectMount = () =>
          reject(new DOMException("Mount aborted", "AbortError"));
        onAbort = () => this.destroy();
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      await Promise.race([work(), aborted]);
    } catch (error) {
      this.destroy();
      throw error;
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      this.mounting = false;
      this.rejectMount = undefined;
    }
  }

  private async initializeGraphics(
    parent: Container,
    clip: SwfClipData,
    options: SwfPlayerOptions,
  ): Promise<void> {
    if (clip.atlas.width <= 0 || clip.atlas.height <= 0)
      throw new Error("SWF atlas released; restore it before mounting");
    // 超限图集按 MAX_TEXTURE_SIZE 分块上传，保留全分辨率
    const gl = (this.renderer as WebGLRenderer).gl;
    const maxTextureSize =
      options.maxTextureSize ??
      (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    this.highPrecisionSampling = supportsHighPrecisionFragmentShader(gl);

    const layout = await prepareAtlasTiles(
      clip.atlas,
      clip.atlasWidth,
      clip.atlasHeight,
      maxTextureSize,
      { releaseSource: options.releaseAtlasAfterSplit ?? false },
    );
    if (this.destroyed || options.signal?.aborted) {
      destroyAtlasLayout(layout);
      throw new DOMException("Mount aborted", "AbortError");
    }
    this.atlasLayout = layout;
    if (options.releaseAtlasAfterUpload) {
      releaseAtlasLayoutPixels(
        this.renderer as unknown as AtlasUploader,
        this.atlasLayout,
      );
    }
    const primaryTile = this.atlasLayout.tiles[0]!;
    this.texture = primaryTile.texture;

    this.root.addChild(this.stage);
    parent.addChild(this.root);
    if (hasGrabMaterials(clip)) {
      this.root.onRender = (renderer) => {
        const diagnostics = getGrabHostDiagnostics(this.root);
        if (diagnostics.length) throw new Error(diagnostics.join("; "));
        if (!(renderer instanceof WebGLRenderer))
          throw new Error("SWF grab requires WebGL2");
        const targets = renderer.renderTarget;
        if (
          targets.mipLevel !== 0 ||
          targets.layer !== 0 ||
          targets.renderTarget.colorTextures.length !== 1 ||
          !["rgba8unorm", "bgra8unorm"].includes(
            targets.renderTarget.colorTexture.format,
          )
        ) {
          throw new Error(
            "SWF grab requires a single RGBA8 color target at mip 0 / layer 0",
          );
        }
      };
    }

    if (this.atlasLayout.plan) {
      this.tileShaders = this.atlasLayout.tiles.map((entry) => ({
        normal: this.createShader(
          entry.texture,
          false,
          entry.tile.width,
          entry.tile.height,
        ),
        pma: this.createShader(
          entry.texture,
          false,
          entry.tile.width,
          entry.tile.height,
          false,
          null,
          true,
        ),
        grab: this.createShader(
          entry.texture,
          true,
          entry.tile.width,
          entry.tile.height,
        ),
        mask: this.createShader(
          entry.texture,
          false,
          entry.tile.width,
          entry.tile.height,
          true,
        ),
      }));
      this.shaders = this.tileShaders[0]!;
    } else {
      this.tileShaders = null;
      this.shaders.normal = this.createShader(
        this.texture,
        false,
        clip.atlasWidth,
        clip.atlasHeight,
      );
      this.shaders.pma = this.createShader(
        this.texture,
        false,
        clip.atlasWidth,
        clip.atlasHeight,
        false,
        null,
        true,
      );
      this.shaders.grab = this.createShader(
        this.texture,
        true,
        clip.atlasWidth,
        clip.atlasHeight,
      );
      this.shaders.mask = this.createShader(
        this.texture,
        false,
        clip.atlasWidth,
        clip.atlasHeight,
        true,
      );
    }
  }

  private createShader(
    texture: Texture,
    grab: boolean,
    atlasWidth: number,
    atlasHeight: number,
    mask = false,
    grabSource: Texture["source"] | null = null,
    pmaOutput = false,
  ): Shader {
    return createSwfShader(
      texture,
      grab,
      this.tint,
      atlasWidth,
      atlasHeight,
      mask,
      grabSource,
      pmaOutput,
      this.highPrecisionSampling,
    );
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.rejectMount?.();
    this.captureClock?.destroy();
    this.clock.destroy();
    this.playing = false;
    this.onFrameChange = undefined;
    if (this.tileShaders) {
      for (const set of this.tileShaders) {
        set.normal.destroy();
        set.pma.destroy();
        set.grab.destroy();
        set.mask.destroy();
      }
      this.tileShaders = null;
    } else {
      this.shaders.normal?.destroy();
      this.shaders.pma?.destroy();
      this.shaders.grab?.destroy();
      this.shaders.mask?.destroy();
    }
    this.shaders = { normal: null, pma: null, grab: null, mask: null };
    this.clearMeshes();
    this.grabCapture.destroy();
    destroyAtlasLayout(this.atlasLayout);
    this.atlasLayout = null;
    this.hostResizeObserver?.disconnect();
    this.hostResizeObserver = null;
    if (this.app) {
      this.app.ticker.remove(this.handleTick);
      this.renderer.off("resize", this.handleRendererResize);
      const canvas = this.app.canvas;
      canvas.parentElement?.removeChild(canvas);
      this.app.destroy(true, { children: true });
    }
    if (!this.root.destroyed) this.root.destroy({ children: true });
    this.externalRenderer = null;
    this.clip = null;
    this.sequence = null;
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
    if (!this.renderer) return;
    // 透明画布不接受背景色：v8 的 background.color setter 会把 alpha 重置为 1，
    // 且非零 RGB 配零 alpha 会破坏 (0,0,0,0) 的合法预乘清屏
    if (this.transparentBackground || this.externalRenderer) return;
    this.renderer.background.color = color;
  }

  setSequence(name: string): void {
    if (this.captureClock) return;
    this.selectSequence(name);
  }

  private selectSequence(name: string): boolean {
    if (!this.clip || this.destroyed) return false;
    const seq = this.clip.sequences.find((s) => s.name === name);
    if (!seq?.frames.length) return false;
    const wasPlaying = this.playing;
    if (
      this.clock.select(
        this.getSequences().find((item) => item.name === name)!,
      ) === null
    )
      return false;
    this.clock.playing = wasPlaying;
    this.sequence = seq;
    this.frameIndex = 0;
    this.renderCurrentFrame();
    this.fitToView();
    return !this.destroyed;
  }

  play(): void {
    this.clock.playing = true;
    this.playing = true;
  }

  pause(): void {
    this.clock.playing = false;
    this.playing = false;
  }

  setLoop(loop: boolean): void {
    this.clock.loop = loop;
  }

  setSpeed(speed: number): void {
    this.clock.setSpeed(speed);
  }

  gotoFrame(frame: number): void {
    if (!this.sequence) return;
    this.frameIndex = Math.max(
      0,
      Math.min(frame, this.sequence.frames.length - 1),
    );
    this.clock.seek(this.frameIndex / this.getExportFps());
    this.renderCurrentFrame();
  }

  getSequences(): AnimationSequence[] {
    return (
      this.clip?.sequences.map((seq) => ({
        name: seq.name,
        duration: seq.frames.length / this.getExportFps(),
        playable:
          seq.frames.length > 0 &&
          Number.isFinite(this.getExportFps()) &&
          this.getExportFps() > 0,
        markers: seq.frames.flatMap((frame, index) =>
          frame.labels.map((name) => ({
            name,
            time: index / this.getExportFps(),
          })),
        ),
      })) ?? []
    );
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
      (time !== this.clock.time || id !== this.clock.playbackId)
    )
      this.sampleClock();
  }
  private sampleClock(): void {
    if (!this.sequence?.frames.length) return;
    const next = Math.min(
      this.sequence.frames.length - 1,
      Math.floor(this.clock.time * this.getExportFps() + 1e-9),
    );
    if (next !== this.frameIndex) {
      this.frameIndex = next;
      this.renderCurrentFrame();
    }
  }
  draw(): void {
    if (!this.destroyed && !this.externalRenderer) this.app?.render();
  }

  getFrameIndex(): number {
    return this.frameIndex;
  }

  getFrameCount(): number {
    return this.sequence?.frames.length ?? 0;
  }

  getSequenceFrameCount(name: string): number {
    const seq = this.clip?.sequences.find((s) => s.name === name);
    return seq?.frames.length ?? 0;
  }

  getExportFps(): number {
    return this.clip?.frameRate ?? 24;
  }

  async *captureFrames(
    options: SwfCaptureOptions,
  ): AsyncGenerator<SwfCapturedFrame> {
    if (this.externalRenderer)
      throw new Error("Capture requires a standalone player");
    if (!this.clip || !this.app) return;
    const seq = this.clip.sequences.find((s) => s.name === options.sequence);
    if (!seq?.frames.length) return;

    if (this.captureClock) throw new Error("Capture already in progress");
    const wasPlaying = this.playing;
    const savedSequence = this.sequence?.name;
    const savedFrame = this.frameIndex;
    const savedUserZoom = this.userZoom;
    const savedRootPos = { x: this.root.position.x, y: this.root.position.y };
    const savedRootScale = { x: this.root.scale.x, y: this.root.scale.y };
    // Pixi's Color is mutable; preserve its value before changing export settings.
    const savedBgColor = this.renderer.background.color.toNumber();
    const savedBgAlpha = this.renderer.background.alpha;

    const playbackClock = this.clock;
    this.captureClock = playbackClock;
    this.clock = new PlaybackClock();
    try {
      this.pause();
      if (this.sequence?.name !== options.sequence) {
        this.selectSequence(options.sequence);
      }

      const renderFxLayers = options.renderFxLayers ?? true;

      let layoutBounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
      let layout: {
        width: number;
        height: number;
        pixelsPerUnitX: number;
        pixelsPerUnitY: number;
      };
      let battleLayout: BattleViewportLayout | null = null;
      let keepViewport = !!options.viewport;
      if (options.battle) {
        // 战斗视口固定设计帧尺寸，与序列包围盒无关，无需计算顶点包围盒
        battleLayout = planBattleViewportExport(options.battle, options.scale);
        layout = battleLayout;
      } else {
        const refName = resolveReferenceSequence(
          this.clip.sequences.map((s) => s.name),
        );
        const refSeq = this.clip.sequences.find((s) => s.name === refName);
        if (!refSeq?.frames.length) return;

        const refBounds = computeSequenceVertexBounds(refSeq);
        const refScale = resolveSwfPixelsPerUnit(this.clip.pixelsPerUnit);
        layoutBounds = options.viewport
          ? refBounds
          : computeSequenceVertexBounds(seq);
        const referenceLayout = planReferenceExport(
          layoutBounds,
          refScale,
          options.scale,
          options.maxSide,
          undefined,
          options.viewport,
        );
        layout = referenceLayout;
        if (referenceLayout.crop) {
          layoutBounds = refBounds;
          keepViewport = true;
          options.onViewportCrop?.(referenceLayout.crop);
        }
      }
      const transparent = options.background === "transparent";

      const exportRT = RenderTexture.create({
        width: layout.width,
        height: layout.height,
        resolution: 1,
      });
      if (transparent) {
        this.renderer.background.color = 0;
        this.renderer.background.alpha = 0;
      } else {
        this.renderer.background.alpha = 1;
        this.renderer.background.color = options.background;
      }

      const renderFrame = (i: number) => {
        try {
          this.frameIndex = i;
          if (battleLayout) {
            const t = computeSwfBattleExportRootTransform(battleLayout);
            this.root.scale.set(t.scaleX, t.scaleY);
            this.root.position.set(t.x, t.y);
          } else {
            this.applyExportTransform(
              layoutBounds,
              layout.width,
              layout.height,
              layout.pixelsPerUnitX,
              layout.pixelsPerUnitY,
            );
          }
          this.renderCurrentFrameMeshes({ renderFxLayers });
          this.renderer.render({
            container: this.app.stage,
            target: exportRT,
            clear: true,
            // Offscreen targets do not inherit the renderer's background color.
            clearColor: transparent
              ? [0, 0, 0, 0]
              : this.renderer.background.colorRgba,
          });
          return {
            pixels: readRenderTexturePixels(
              this.app,
              exportRT,
              layout.width,
              layout.height,
            ),
            width: layout.width,
            height: layout.height,
          };
        } catch (e) {
          throw new Error(
            `导出第 ${i + 1}/${seq.frames.length} 帧失败: ${e instanceof Error ? e.message : e}`,
            { cause: e },
          );
        }
      };
      try {
        yield* streamCapturedFrames(
          seq.frames.length,
          renderFrame,
          !battleLayout && !keepViewport,
          options.signal,
        );
      } finally {
        exportRT.destroy(true);
      }
    } finally {
      try {
        if (!this.destroyed) {
          this.renderer.background.color = savedBgColor;
          this.renderer.background.alpha = savedBgAlpha;
          if (savedSequence && savedSequence !== this.sequence?.name) {
            this.selectSequence(savedSequence);
          }
          this.frameIndex = savedFrame;
          this.renderCurrentFrame();
          this.userZoom = savedUserZoom;
          this.root.position.set(savedRootPos.x, savedRootPos.y);
          this.root.scale.set(savedRootScale.x, savedRootScale.y);
          if (this.mountMode === "fixed") {
            if (!this.manual && !this.destroyed) this.app?.render();
          } else {
            this.applyTransform(false);
          }
          if (wasPlaying) this.play();
        }
      } finally {
        this.clock = playbackClock;
        this.captureClock = null;
        this.playing = !this.destroyed && playbackClock.playing;
        if (!this.destroyed) this.sampleClock();
      }
    }
  }

  getCanvas(): HTMLCanvasElement {
    return (this.externalRenderer?.canvas ??
      this.app.canvas) as HTMLCanvasElement;
  }

  /** DEV：分块图集纹理与 shader 尺寸诊断 */
  getAtlasTileDebugInfo(): Array<{
    index: number;
    tile: { width: number; height: number };
    texture: { width: number; height: number };
    source: { width: number; height: number };
    frame: { width: number; height: number };
    mapCoord: number[];
  }> | null {
    if (!this.atlasLayout?.plan || !this.tileShaders) return null;
    return this.atlasLayout.tiles.map((entry) => {
      const m = entry.texture.textureMatrix.mapCoord;
      return {
        index: entry.tile.index,
        tile: { width: entry.tile.width, height: entry.tile.height },
        texture: {
          width: entry.texture.width,
          height: entry.texture.height,
        },
        source: {
          width: entry.texture.source.width,
          height: entry.texture.source.height,
        },
        frame: {
          width: entry.texture.frame.width,
          height: entry.texture.frame.height,
        },
        mapCoord: [m.a, m.b, m.c, m.d, m.tx, m.ty],
      };
    });
  }

  fitToView(): void {
    if (this.captureClock) return;
    if (this.destroyed || this.mountMode === "fixed" || !this.app) return;
    this.userZoom = 1;
    const pad = 40;
    const bw = this.bounds.maxX - this.bounds.minX || 1;
    const bh = this.bounds.maxY - this.bounds.minY || 1;
    const sx = (this.app.screen.width - pad * 2) / bw;
    const sy = (this.app.screen.height - pad * 2) / bh;
    this.fitScale = Math.min(sx, sy);
    this.applyTransform(true);
    this.emitViewportChange();
  }

  getViewportPosition(): { x: number; y: number } {
    if (!this.app) return { x: 0, y: 0 };
    const scale = this.fitScale * this.userZoom || 1;
    return {
      x: (this.app.screen.width / 2 - this.root.x) / scale,
      y: (this.root.y - this.app.screen.height / 2) / scale,
    };
  }

  /**
   * fixed 模式专用：直接设定根变换（画布像素坐标）。
   * scale.y 需为负值以维持预览的 y 翻转约定（顶点 y 向上、画布原点左上）。
   */
  setFixedTransform(
    position: { x: number; y: number },
    scale: { x: number; y: number },
  ): void {
    if (this.mountMode !== "fixed" || !this.renderer) return;
    this.root.position.set(position.x, position.y);
    this.root.scale.set(scale.x, scale.y);
    if (!this.manual) this.app.render();
  }

  setViewportPosition(x: number, y: number): void {
    if (this.captureClock) return;
    if (!this.app || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const scale = this.fitScale * this.userZoom || 1;
    this.root.position.set(
      this.app.screen.width / 2 - x * scale,
      this.app.screen.height / 2 + y * scale,
    );
    this.emitViewportChange();
  }

  private emitViewportChange(): void {
    this.onViewportChange?.({
      ...this.getViewportPosition(),
      zoom: this.getZoom(),
    });
  }

  private applyTransform(resetPosition = false): void {
    if (!this.app) return;
    const scale = this.fitScale * this.userZoom;
    this.root.scale.set(scale, -scale);
    if (!resetPosition) return;
    const cx = (this.bounds.minX + this.bounds.maxX) / 2;
    const cy = (this.bounds.minY + this.bounds.maxY) / 2;
    this.root.position.set(
      this.app.screen.width / 2 - cx * scale,
      this.app.screen.height / 2 + cy * scale,
    );
  }

  setZoom(zoom: number): void {
    if (this.captureClock) return;
    const viewport = this.getViewportPosition();
    this.userZoom = Math.max(0.1, Math.min(zoom, 16));
    this.applyTransform(false);
    this.setViewportPosition(viewport.x, viewport.y);
  }

  getZoom(): number {
    return this.userZoom;
  }

  enablePan(): void {
    const canvas = this.getCanvas();
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let pinching = false;
    let initialPinchDistance = 0;
    let initialZoom = 1;

    canvas.addEventListener("pointerdown", (e: PointerEvent) => {
      if (this.captureClock || pinching) return;
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    });
    canvas.addEventListener("pointerup", () => {
      dragging = false;
    });
    canvas.addEventListener("pointermove", (e: PointerEvent) => {
      if (this.captureClock || !dragging || pinching) return;
      this.root.x += e.clientX - lastX;
      this.root.y += e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      this.emitViewportChange();
    });
    canvas.addEventListener(
      "wheel",
      (e: WheelEvent) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 0.9 : 1.1;
        this.setZoom(this.userZoom * factor);
      },
      { passive: false },
    );

    // Mobile pinch-to-zoom
    canvas.addEventListener(
      "touchstart",
      (e: TouchEvent) => {
        if (e.touches.length === 2) {
          pinching = true;
          initialPinchDistance = getTouchDistance(e.touches[0], e.touches[1]);
          initialZoom = this.userZoom;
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

  private renderCurrentFrame(): void {
    this.renderCurrentFrameMeshes();
    this.onFrameChange?.(this.frameIndex, this.sequence!.frames.length);
    if (!this.manual && !this.destroyed) this.app?.render();
  }

  private renderCurrentFrameMeshes(options?: {
    renderFxLayers?: boolean;
  }): void {
    if (!this.sequence) return;
    const frame = this.sequence.frames[this.frameIndex];
    if (!frame) return;
    this.updateBounds(frame);
    this.clearMeshes();
    this.renderFrame(frame, options);
  }

  private updateBounds(frame: SwfFrame): void {
    const pos = frame.mesh.positions;
    if (pos.length < 2) return;
    let minX = pos[0]!;
    let maxX = pos[0]!;
    let minY = pos[1]!;
    let maxY = pos[1]!;
    for (let i = 0; i < pos.length; i += 2) {
      minX = Math.min(minX, pos[i]!);
      maxX = Math.max(maxX, pos[i]!);
      minY = Math.min(minY, pos[i + 1]!);
      maxY = Math.max(maxY, pos[i + 1]!);
    }
    this.bounds = { minX, minY, maxX, maxY };
  }

  private clearMeshes(): void {
    const geometries = new Set<Geometry>();
    for (const mesh of this.meshes) {
      if (mesh.geometry) geometries.add(mesh.geometry);
    }
    for (const child of [...this.stage.children]) {
      child.destroy({ children: true });
    }
    for (const geometry of geometries) {
      geometry.unload();
      geometry.destroy(true);
    }
    this.meshes = [];
  }

  private addSubMeshMeshesToStage(
    meshes: Mesh<Geometry, Shader>[],
    material: SwfSubMesh["material"],
    parent = this.stage,
  ): void {
    if (meshes.length === 0) return;
    if (needsGrabPass(material)) {
      parent.addChild(
        this.grabCapture.instruction([
          ...new Set(meshes.map((mesh) => mesh.shader!)),
        ]),
      );
    }
    if (meshes.length === 1) {
      parent.addChild(meshes[0]!);
      this.meshes.push(meshes[0]!);
      return;
    }
    const group = new Container();
    for (const mesh of meshes) {
      group.addChild(mesh);
      this.meshes.push(mesh);
    }
    parent.addChild(group);
  }

  private renderFrame(
    frame: SwfFrame,
    options?: { renderFxLayers?: boolean },
  ): void {
    const renderFx = options?.renderFxLayers ?? true;
    const subMeshes = frame.mesh.subMeshes;
    for (let i = 0; i < subMeshes.length;) {
      const subMesh = subMeshes[i]!;
      const material = subMesh.material;

      try {
        if (isMaskWriter(material)) {
          if (!renderFx && !isSwfContentLayer(subMesh)) {
            i++;
            while (
              i < subMeshes.length &&
              needsStencilTest(subMeshes[i]!.material)
            ) {
              i++;
            }
            if (i < subMeshes.length && isMaskClearer(subMeshes[i]!.material)) {
              i++;
            }
            continue;
          }

          const maskMeshes = this.buildSubMeshMeshes(frame, subMesh, "mask");
          i++;

          const clipped = new Container();
          while (
            i < subMeshes.length &&
            needsStencilTest(subMeshes[i]!.material)
          ) {
            const masked = subMeshes[i]!;
            this.addSubMeshMeshesToStage(
              this.buildSubMeshMeshes(frame, masked, "content"),
              masked.material,
              clipped,
            );
            i++;
          }

          if (i < subMeshes.length && isMaskClearer(subMeshes[i]!.material)) {
            i++;
          }

          if (clipped.children.length > 0 && maskMeshes.length > 0) {
            const maskRoot =
              maskMeshes.length === 1 ? maskMeshes[0]! : new Container();
            if (maskMeshes.length > 1) {
              for (const maskMesh of maskMeshes) maskRoot.addChild(maskMesh);
            }
            clipped.addChild(maskRoot);
            clipped.setMask({
              mask: maskRoot,
              inverse: false,
            });
            for (const maskMesh of maskMeshes) {
              this.meshes.push(maskMesh);
            }
            this.stage.addChild(clipped);
          }
          continue;
        }

        if (isMaskClearer(material) || needsStencilTest(material)) {
          i++;
          continue;
        }

        if (!renderFx && !isSwfContentLayer(subMesh)) {
          i++;
          continue;
        }

        const meshes = this.buildSubMeshMeshes(frame, subMesh, "content");
        this.addSubMeshMeshesToStage(meshes, material);
        i++;
      } catch (e) {
        throw new Error(
          `渲染 submesh ${i}（${material.shaderKind}）失败: ${e instanceof Error ? e.message : e}`,
          { cause: e },
        );
      }
    }
  }

  private buildSubMeshMeshes(
    frame: SwfFrame,
    subMesh: SwfSubMesh,
    role: MeshRole,
  ): Mesh<Geometry, Shader>[] {
    if (!this.atlasLayout?.plan) {
      return [this.buildBatchedSubMeshMesh(frame, subMesh, role)];
    }
    return this.buildTiledSubMeshMeshes(frame, subMesh, role);
  }

  private buildBatchedSubMeshMesh(
    frame: SwfFrame,
    subMesh: SwfSubMesh,
    role: MeshRole,
  ): Mesh<Geometry, Shader> {
    const material = subMesh.material;
    const mask = role === "mask";
    const grab = !mask && needsGrabPass(material);

    const start = subMesh.startVertex;
    const vertCount = (subMesh.indexCount / 6) * 4;
    const positions: number[] = [];
    const uvs: number[] = [];
    const mulColors: number[] = [];
    const addColors: number[] = [];

    for (let vi = start; vi < start + vertCount; vi++) {
      positions.push(
        frame.mesh.positions[vi * 2]!,
        frame.mesh.positions[vi * 2 + 1]!,
      );
      uvs.push(frame.mesh.uvs[vi * 2]!, frame.mesh.uvs[vi * 2 + 1]!);
      mulColors.push(
        frame.mesh.mulColors[vi * 4]!,
        frame.mesh.mulColors[vi * 4 + 1]!,
        frame.mesh.mulColors[vi * 4 + 2]!,
        frame.mesh.mulColors[vi * 4 + 3]!,
      );
      addColors.push(
        frame.mesh.addColors[vi * 4]!,
        frame.mesh.addColors[vi * 4 + 1]!,
        frame.mesh.addColors[vi * 4 + 2]!,
        frame.mesh.addColors[vi * 4 + 3]!,
      );
    }

    const indices: number[] = [];
    for (let j = 0; j < subMesh.indexCount; j++) {
      indices.push(frame.mesh.indices[subMesh.indexStart + j]! - start);
    }

    if (this.clip) {
      const quadCount = vertCount / 4;
      for (let q = 0; q < quadCount; q++) {
        insetQuadUvs(uvs, q * 8, this.clip.atlasWidth, this.clip.atlasHeight);
      }
    }

    return this.createMeshFromGeometry(
      material,
      role,
      positions,
      uvs,
      mulColors,
      addColors,
      indices,
      grab,
      vertCount,
      this.texture,
      this.clip!.atlasWidth,
      this.clip!.atlasHeight,
    );
  }

  private buildTiledSubMeshMeshes(
    frame: SwfFrame,
    subMesh: SwfSubMesh,
    role: MeshRole,
  ): Mesh<Geometry, Shader>[] {
    const plan = this.atlasLayout!.plan!;
    const layout = this.atlasLayout!;
    const logicalW = this.clip!.atlasWidth;
    const logicalH = this.clip!.atlasHeight;
    const material = subMesh.material;
    const mask = role === "mask";
    const grab = !mask && needsGrabPass(material);

    const start = subMesh.startVertex;
    const vertCount = (subMesh.indexCount / 6) * 4;
    const positions: number[] = [];
    const uvs: number[] = [];
    const mulColors: number[] = [];
    const addColors: number[] = [];

    for (let vi = start; vi < start + vertCount; vi++) {
      positions.push(
        frame.mesh.positions[vi * 2]!,
        frame.mesh.positions[vi * 2 + 1]!,
      );
      uvs.push(frame.mesh.uvs[vi * 2]!, frame.mesh.uvs[vi * 2 + 1]!);
      mulColors.push(
        frame.mesh.mulColors[vi * 4]!,
        frame.mesh.mulColors[vi * 4 + 1]!,
        frame.mesh.mulColors[vi * 4 + 2]!,
        frame.mesh.mulColors[vi * 4 + 3]!,
      );
      addColors.push(
        frame.mesh.addColors[vi * 4]!,
        frame.mesh.addColors[vi * 4 + 1]!,
        frame.mesh.addColors[vi * 4 + 2]!,
        frame.mesh.addColors[vi * 4 + 3]!,
      );
    }

    const quadCount = vertCount / 4;
    type TileBucket = {
      positions: number[];
      uvs: number[];
      mulColors: number[];
      addColors: number[];
      indices: number[];
    };

    const meshes: Mesh<Geometry, Shader>[] = [];
    let activeTileIndex: number | null = null;
    let bucket: TileBucket | null = null;

    const flushBucket = (): void => {
      if (
        activeTileIndex === null ||
        !bucket ||
        bucket.positions.length === 0
      ) {
        activeTileIndex = null;
        bucket = null;
        return;
      }
      const tileEntry = layout.tiles[activeTileIndex];
      if (!tileEntry) {
        activeTileIndex = null;
        bucket = null;
        return;
      }
      const batchVertCount = bucket.positions.length / 2;
      meshes.push(
        this.createMeshFromGeometry(
          material,
          role,
          bucket.positions,
          bucket.uvs,
          bucket.mulColors,
          bucket.addColors,
          bucket.indices,
          grab,
          batchVertCount,
          tileEntry.texture,
          tileEntry.tile.width,
          tileEntry.tile.height,
          activeTileIndex,
        ),
      );
      activeTileIndex = null;
      bucket = null;
    };

    const appendSlice = (
      slice: ReturnType<typeof sliceQuadAcrossTiles>[number],
    ): void => {
      const tileEntry = layout.tiles[slice.tileIndex];
      if (!tileEntry) return;

      if (slice.tileIndex !== activeTileIndex) {
        flushBucket();
        activeTileIndex = slice.tileIndex;
        bucket = {
          positions: [],
          uvs: [],
          mulColors: [],
          addColors: [],
          indices: [],
        };
      }

      const base = bucket!.positions.length / 2;
      const sliceUvs = [...slice.uvs];
      insetTileSliceQuadUvs(
        sliceUvs,
        0,
        tileEntry.tile,
        logicalW,
        logicalH,
        slice.clipPxMin,
        slice.clipPxMax,
        slice.clipPyMin,
        slice.clipPyMax,
      );
      bucket!.positions.push(...slice.positions);
      bucket!.uvs.push(...sliceUvs);
      bucket!.mulColors.push(...slice.mulColors);
      bucket!.addColors.push(...slice.addColors);
      bucket!.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    for (let q = 0; q < quadCount; q++) {
      const slices = sliceQuadAcrossTiles(
        positions,
        uvs,
        q * 8,
        logicalW,
        logicalH,
        plan,
        mulColors,
        addColors,
        q * 4,
        // Repeated coverage changes nonlinear grab and stencil results.
        { expandGeometryAtSeams: !grab && !mask },
      );
      for (const slice of slices) {
        appendSlice(slice);
      }
    }
    flushBucket();
    return meshes;
  }

  private createMeshFromGeometry(
    material: SwfSubMesh["material"],
    role: MeshRole,
    positions: number[],
    uvs: number[],
    mulColors: number[],
    addColors: number[],
    indices: number[],
    grab: boolean,
    vertCount: number,
    texture: Texture,
    atlasWidth: number,
    atlasHeight: number,
    tileIndex?: number,
  ): Mesh<Geometry, Shader> {
    const mask = role === "mask";
    const geometry = new Geometry({
      attributes: {
        aPosition: { buffer: new Float32Array(positions), size: 2 },
        aUV: { buffer: new Float32Array(uvs), size: 2 },
        aMulColor: { buffer: new Float32Array(mulColors), size: 4 },
        ...(!mask
          ? {
              aAddColor: {
                buffer: new Float32Array(addColors),
                size: 4,
              },
            }
          : {}),
        ...(grab
          ? {
              aGrabMode: {
                buffer: new Float32Array(vertCount).fill(
                  grabModeId(material.grabBlend),
                ),
                size: 1,
              },
            }
          : {}),
      },
      indexBuffer: new Uint16Array(indices),
    });

    const pmaOutput = !mask && !grab && needsPmaShaderOutput(material);
    const shader = this.resolveShader(role, grab, pmaOutput, tileIndex);

    if (!this.tileShaders) {
      updateSwfShaderResources(
        shader,
        texture,
        this.tint,
        atlasWidth,
        atlasHeight,
        mask,
      );
    }

    const mesh = new Mesh({
      geometry,
      shader,
      // The shader samples the straight-alpha atlas, but emits PMA for grab.
      // MeshPipe selects its blend state from this texture's alpha mode.
      texture: grab ? Texture.WHITE : texture,
    }) as Mesh<Geometry, Shader>;

    if (!mask) {
      mesh.blendMode = (
        grab ? "normal" : materialToPixiBlend(material).blendMode
      ) as never;
    }

    return mesh;
  }

  private resolveShader(
    role: MeshRole,
    grab: boolean,
    pmaOutput: boolean,
    tileIndex?: number,
  ): Shader {
    if (this.tileShaders && tileIndex !== undefined) {
      const set = this.tileShaders[tileIndex];
      if (!set) {
        throw new Error(`tile shader 不存在: ${tileIndex}`);
      }
      if (role === "mask") return set.mask;
      if (grab) return set.grab;
      if (pmaOutput) return set.pma;
      return set.normal;
    }
    if (role === "mask") return this.shaders.mask!;
    if (grab) return this.shaders.grab!;
    if (pmaOutput) return this.shaders.pma!;
    return this.shaders.normal!;
  }

  private applyExportTransform(
    bounds: { minX: number; minY: number; maxX: number; maxY: number },
    width: number,
    height: number,
    pixelsPerUnitX: number,
    pixelsPerUnitY: number,
  ): void {
    // 预览用负 Y 适配屏幕；导出到纹理时用正 Y，配合 readPixels 翻转后与预览朝向一致
    this.root.scale.set(pixelsPerUnitX, pixelsPerUnitY);
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    this.root.position.set(
      width / 2 - cx * pixelsPerUnitX,
      height / 2 - cy * pixelsPerUnitY,
    );
  }
}
