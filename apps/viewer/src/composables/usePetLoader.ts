import { disposePetClip } from "../lib/dispose-pet-clip";
import { readBundleMetadata } from "../lib/bundle-metadata";
import { ref, watch } from "vue";
import type { SwfClipData } from "@seer-pet-anim/swf-bundle";
import {
  parseBundleInWorker,
  reparseSwfClipInWorker,
  loadSwfClipPackage,
  MaterialResolver,
  SHARED_SWF_MATERIAL_BUNDLE_NAME,
  type SwfClipJson,
} from "@seer-pet-anim/swf-bundle";
import type {
  BundleKind,
  SpineClipData,
  SpineCompanionClip,
} from "@seer-pet-anim/spine-bundle";
import {
  attachSpineCompanions,
  closeSpineClipData,
  parseSpineBundleInWorker,
  loadSpineClipPackage,
  type SpineClipJson,
} from "@seer-pet-anim/spine-bundle";
import { downloadBlob } from "@seer-pet-anim/anim-export";
import type {
  PetAnimCompanionBundle,
  PetAnimIndex,
  PetAnimIndexEntry,
  PetAnimSharedBundle,
} from "../lib/pet-anim-index";
import { loadPetAnimIndex } from "../lib/pet-anim-index";
import {
  CdnFileTooLargeError,
  fetchBundleFromIndex,
  fetchBundleFromNewseerProxy,
  isRemoteBundleAllowed,
  isRemoteBundleEnabled,
  REMOTE_BUNDLE_MAX_BYTES,
  remoteBundleBlockedMessage,
  remoteBundleDownloadFilename,
  type DownloadProgress,
  type RemoteBundleRef,
} from "../lib/remote-bundle";
import { withSwfRuntimeWarnings } from "../lib/swf-texture";
import type { ViewerWarning } from "../lib/viewer-warning";

export interface RemoteLoadContext {
  entry: PetAnimIndexEntry;
  sharedBundles: PetAnimSharedBundle[];
  failedBundle?: RemoteBundleRef;
}

function formatRemoteLoadError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function petLabel(entry: PetAnimIndexEntry): string {
  return `#${entry.id}（${entry.name}）`;
}

export type PetClip =
  | {
      type: "swf";
      clip: SwfClipData;
      bundleFileName?: string;
      sharedAssets?: ArrayBuffer;
      bundleBuffer?: ArrayBuffer | null;
      sharedMaterialBuffer?: ArrayBuffer | null;
    }
  | { type: "spine"; clip: SpineClipData };

const SHARED_MATERIAL_BASE_NAME = SHARED_SWF_MATERIAL_BUNDLE_NAME.replace(
  /\.bundle$/,
  "",
);

const SWF_ATLAS_NAME = /^petanimpackage_share_assets_swf_\d+(?:\.bundle)?$/i;
const SPINE_PRIMARY_NAME = /^pskilltimeline_spines_(\d+)(?:\.bundle)?$/i;
const SPINE_COMPANION_NAME =
  /^pskilltimeline_spines_(\d+)_([a-z0-9_]+)(?:\.bundle)?$/i;

const MULTI_FILE_IMPORT_ERROR =
  "请选择一个精灵动画包，可同时选择它依赖的 SWF 共享图集或同精灵 Spine 伴生包";

interface SpineCompanionBufferSource {
  id: string;
  fileName: string;
  buffer: ArrayBuffer;
}

type IndexSpineMatch =
  | { role: "primary"; entry: PetAnimIndexEntry }
  | {
      role: "companion";
      entry: PetAnimIndexEntry;
      companion: PetAnimCompanionBundle;
    };

function findSpineEntryByFileName(
  index: PetAnimIndex | null,
  fileName: string,
): IndexSpineMatch | null {
  if (!index) return null;
  const base = fileName.replace(/\.bundle$/i, "");
  for (const entry of index.entries) {
    if (entry.kind !== "spine") continue;
    if (entry.name === base || entry.path === base) {
      return { role: "primary", entry };
    }
    const companion = entry.companionBundles?.find(
      (item) => item.name === base || item.path === base,
    );
    if (companion) {
      return { role: "companion", entry, companion };
    }
  }
  return null;
}

type SplitFilesResult =
  | { mode: "single"; file: File }
  | { mode: "swf-with-atlas"; file: File; atlasFile: File }
  | { mode: "multi-spine"; files: File[]; index: PetAnimIndex | null };

async function splitBundleFiles(files: File[]): Promise<SplitFilesResult> {
  if (files.length === 0) {
    throw new Error(MULTI_FILE_IMPORT_ERROR);
  }
  if (files.length === 1) {
    return { mode: "single", file: files[0]! };
  }

  let index: PetAnimIndex | null = null;
  const loadIndex = async () => {
    index ??= await loadPetAnimIndex().catch(() => null);
    return index;
  };

  let atlas = files.find((file) => SWF_ATLAS_NAME.test(file.name));
  if (!atlas && files.length === 2) {
    // 官方源下载的文件可能只保留了清单中的 hash。
    const loaded = await loadIndex();
    atlas = files.find((file) =>
      loaded?.sharedBundles.some(
        (item) => item.path === file.name && SWF_ATLAS_NAME.test(item.name),
      ),
    );
  }
  if (atlas) {
    const main = files.filter((file) => file !== atlas);
    if (main.length !== 1) {
      throw new Error(MULTI_FILE_IMPORT_ERROR);
    }
    return { mode: "swf-with-atlas", file: main[0]!, atlasFile: atlas };
  }

  await loadIndex();
  return { mode: "multi-spine", files, index };
}

export function usePetLoader(options?: {
  autoImportSharedMaterials?: () => boolean;
}) {
  const loading = ref(false);
  const error = ref<string | null>(null);
  const loadingMessage = ref<string | null>(null);
  const downloadProgress = ref<DownloadProgress | null>(null);
  const remoteLoadContext = ref<RemoteLoadContext | null>(null);
  const pet = ref<PetClip | null>(null);
  const parseMs = ref(0);
  const warnings = ref<ViewerWarning[]>([]);
  const warningsVisible = ref(true);
  const materialCount = ref(0);
  const materialResolver = new MaterialResolver();
  const downloadingBundle = ref(false);
  /** CDN 因单文件超过大小限制（403）导致无法下载 */
  const cdnFileTooLarge = ref(false);

  watch(warnings, () => {
    warningsVisible.value = true;
  });

  let loadController = new AbortController();
  function beginLoad() {
    loadController.abort();
    loadController = new AbortController();
    return loadController;
  }

  let sharedMaterialBuffer: ArrayBuffer | null = null;
  let sharedMaterialRemoteLoaded = false;

  function reportDownloadProgress(progress: DownloadProgress) {
    downloadProgress.value = progress;
  }

  function clearDownloadProgress() {
    downloadProgress.value = null;
  }

  function materialSnapshot() {
    const snapshot = materialResolver.snapshot();
    return Object.keys(snapshot).length > 0 ? snapshot : undefined;
  }

  function buildSwfWarnings(
    parseWarnings: string[],
    clip: SwfClipData,
  ): ViewerWarning[] {
    const out = withSwfRuntimeWarnings(
      parseWarnings,
      clip.atlasWidth,
      clip.atlasHeight,
      clip.petId,
    );
    if (materialCount.value > 0) {
      out.unshift(`已加载 ${materialCount.value} 个 SWF 共享材质`);
    } else if (parseWarnings.some((w) => w.includes("外部文件"))) {
      out.unshift(
        `缺少 SWF 共享材质包，请导入 ${SHARED_SWF_MATERIAL_BUNDLE_NAME}`,
      );
    }
    return out;
  }

  async function parseSpineWithCompanions(
    primaryBuffer: ArrayBuffer,
    primaryName: string,
    companionSources: readonly SpineCompanionBufferSource[],
    signal: AbortSignal,
    fallbackPetId = 0,
  ): Promise<SpineClipData> {
    const created: SpineClipData[] = [];
    try {
      const primary = await parseSpineBundleInWorker(
        primaryBuffer.slice(0),
        primaryName,
        { signal },
      );
      created.push(primary);
      signal.throwIfAborted();
      if (primary.petId === 0 && fallbackPetId > 0) {
        primary.petId = fallbackPetId;
      }

      const companions: SpineCompanionClip[] = [];
      for (const source of companionSources) {
        const companionClip = await parseSpineBundleInWorker(
          source.buffer.slice(0),
          source.fileName,
          { signal },
        );
        created.push(companionClip);
        signal.throwIfAborted();
        if (companionClip.petId === 0 && (primary.petId || fallbackPetId) > 0) {
          companionClip.petId = primary.petId || fallbackPetId;
        }
        companions.push({ id: source.id, clip: companionClip });
      }

      return attachSpineCompanions(primary, companions);
    } catch (error) {
      for (const clip of created) {
        closeSpineClipData(clip);
      }
      throw error;
    }
  }

  async function parseBundleBuffer(
    buffer: ArrayBuffer,
    fileName: string,
    signal: AbortSignal,
    sharedAssets?: ArrayBuffer,
    detectedKind?: BundleKind,
    companionSources: readonly SpineCompanionBufferSource[] = [],
    fallbackPetId = 0,
    extraWarnings: ViewerWarning[] = [],
  ) {
    const kind =
      detectedKind ?? (await readBundleMetadata("detect", buffer, signal));
    signal.throwIfAborted();
    if (kind === "video") {
      throw new Error("不支持的视频 bundle（VideoClip）");
    }
    if (kind === "unknown") {
      throw new Error("无法识别的 bundle 格式");
    }

    if (kind === "spine") {
      const clip = await parseSpineWithCompanions(
        buffer,
        fileName,
        companionSources,
        signal,
        fallbackPetId,
      );
      if (signal.aborted) {
        disposePetClip({ type: "spine", clip });
        signal.throwIfAborted();
      }
      pet.value = { type: "spine", clip };
      if (extraWarnings.length > 0) {
        warnings.value = extraWarnings;
      }
    } else {
      const clip = await parseBundleInWorker(
        buffer,
        fileName,
        materialSnapshot(),
        { signal, sharedAssets },
      );
      if (signal.aborted) {
        disposePetClip({ type: "swf", clip });
        signal.throwIfAborted();
      }
      pet.value = {
        type: "swf",
        clip,
        sharedAssets,
        bundleBuffer: buffer,
        bundleFileName: fileName,
        sharedMaterialBuffer,
      };
      warnings.value = buildSwfWarnings(clip.materialWarnings, clip);
    }
  }

  async function tryAutoImportSharedMaterials(signal: AbortSignal) {
    if (!options?.autoImportSharedMaterials?.()) return;
    if (!isRemoteBundleEnabled()) return;

    const index = await loadPetAnimIndex().catch(() => null);
    signal.throwIfAborted();
    if (!index) return;

    await ensureSharedMaterialLoaded(index.sharedBundles, signal);
    clearDownloadProgress();
    return index;
  }

  async function fetchSharedAtlas(
    name: string,
    sharedBundles: PetAnimSharedBundle[],
    signal: AbortSignal,
  ) {
    const atlas = sharedBundles.find((item) => item.name === name);
    if (!atlas) throw new Error(`索引中缺少 SWF 共享图集 ${name}.bundle`);
    loadingMessage.value = `正在下载 SWF 共享图集 ${name}…`;
    try {
      return await fetchBundleFromIndex(atlas, {
        onProgress: reportDownloadProgress,
        signal,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (remoteLoadContext.value) remoteLoadContext.value.failedBundle = atlas;
      throw error;
    }
  }

  async function fetchCompanionBundles(
    companions: readonly PetAnimCompanionBundle[],
    signal: AbortSignal,
  ): Promise<SpineCompanionBufferSource[]> {
    const results: SpineCompanionBufferSource[] = [];
    for (const companion of companions) {
      loadingMessage.value = `正在下载精灵伴生资源 ${companion.name}…`;
      try {
        const buffer = await fetchBundleFromIndex(companion, {
          onProgress: reportDownloadProgress,
          signal,
        });
        results.push({
          id: companion.suffix,
          fileName: `${companion.name}.bundle`,
          buffer,
        });
      } catch (error) {
        signal.throwIfAborted();
        if (remoteLoadContext.value) {
          remoteLoadContext.value.failedBundle = companion;
        }
        throw error;
      }
    }
    return results;
  }

  async function loadMultiSpineFiles(
    files: File[],
    index: PetAnimIndex | null,
    signal: AbortSignal,
  ): Promise<void> {
    const loaded = await Promise.all(
      files.map(async (file) => {
        const buffer = await file.arrayBuffer();
        const kind = await readBundleMetadata("detect", buffer, signal);
        return { file, buffer, kind };
      }),
    );
    signal.throwIfAborted();
    if (loaded.some((item) => item.kind !== "spine")) {
      throw new Error(MULTI_FILE_IMPORT_ERROR);
    }

    let primaryIndex = -1;
    let fallbackPetId = 0;
    const companionSuffixes = new Map<number, string>();
    const explicitPrimaries: number[] = [];

    for (const [i, item] of loaded.entries()) {
      const matched = findSpineEntryByFileName(index, item.file.name);
      if (matched) {
        fallbackPetId ||= matched.entry.id;
        if (matched.role === "primary") {
          explicitPrimaries.push(i);
        } else {
          companionSuffixes.set(i, matched.companion.suffix);
        }
        continue;
      }
      const primaryMatch = item.file.name.match(SPINE_PRIMARY_NAME);
      if (primaryMatch) {
        fallbackPetId ||= Number(primaryMatch[1]);
        explicitPrimaries.push(i);
        continue;
      }
      const companionMatch = item.file.name.match(SPINE_COMPANION_NAME);
      if (companionMatch) {
        fallbackPetId ||= Number(companionMatch[1]);
        companionSuffixes.set(i, companionMatch[2]!);
      }
    }

    if (explicitPrimaries.length > 1) {
      throw new Error("请只选择一个精灵的 Spine 主包及其伴生包");
    }

    if (explicitPrimaries.length === 1) {
      primaryIndex = explicitPrimaries[0]!;
      const primaryItem = loaded[primaryIndex]!;
      const companions: SpineCompanionBufferSource[] = loaded
        .map((item, i) => ({ item, i }))
        .filter(({ i }) => i !== primaryIndex)
        .map(({ item, i }) => ({
          id:
            companionSuffixes.get(i) ??
            item.file.name.replace(/\.bundle$/i, ""),
          fileName: item.file.name,
          buffer: item.buffer,
        }));
      loadingMessage.value = `正在解析 ${primaryItem.file.name}…`;
      await parseBundleBuffer(
        primaryItem.buffer,
        primaryItem.file.name,
        signal,
        undefined,
        "spine",
        companions,
        fallbackPetId,
      );
      return;
    }

    // 文件名和索引均无法区分主副包（例如重命名文件）：先解析全部包，再按待机动作判定主包
    loadingMessage.value = `正在解析 ${loaded.length} 个 Spine 资源包…`;
    const parsed: SpineClipData[] = [];
    try {
      for (const item of loaded) {
        const clip = await parseSpineBundleInWorker(
          item.buffer.slice(0),
          item.file.name,
          { signal },
        );
        parsed.push(clip);
        signal.throwIfAborted();
      }
      const detectedPrimary = parsed.findIndex((clip) =>
        clip.animations.some((name) => name === "await" || name === "standby"),
      );
      primaryIndex = detectedPrimary >= 0 ? detectedPrimary : 0;
      const primary = parsed[primaryIndex]!;
      if (primary.petId === 0 && fallbackPetId > 0) {
        primary.petId = fallbackPetId;
      }
      const companions: SpineCompanionClip[] = [];
      for (let i = 0; i < parsed.length; i++) {
        if (i === primaryIndex) continue;
        const clip = parsed[i]!;
        if (clip.petId === 0 && primary.petId > 0) {
          clip.petId = primary.petId;
        }
        companions.push({
          id:
            companionSuffixes.get(i) ??
            loaded[i]!.file.name.replace(/\.bundle$/i, ""),
          clip,
        });
      }
      const combined = attachSpineCompanions(primary, companions);
      if (signal.aborted) {
        disposePetClip({ type: "spine", clip: combined });
        signal.throwIfAborted();
      }
      pet.value = { type: "spine", clip: combined };
    } catch (error) {
      for (const clip of parsed) {
        closeSpineClipData(clip);
      }
      throw error;
    }
  }

  async function loadBundleFile(input: File | File[]) {
    const controller = beginLoad();
    loading.value = true;
    error.value = null;
    remoteLoadContext.value = null;
    warnings.value = [];
    const t0 = performance.now();
    try {
      const split = await splitBundleFiles(
        Array.isArray(input) ? input : [input],
      );
      if (split.mode === "multi-spine") {
        await loadMultiSpineFiles(split.files, split.index, controller.signal);
        parseMs.value = Math.round(performance.now() - t0);
        return;
      }

      const file = split.file;
      const atlasFile =
        split.mode === "swf-with-atlas" ? split.atlasFile : undefined;
      const buffer = await file.arrayBuffer();
      const kind = await readBundleMetadata(
        "detect",
        buffer,
        controller.signal,
      );
      let sharedAssets: ArrayBuffer | undefined;
      let companionSources: SpineCompanionBufferSource[] = [];
      let fallbackPetId = 0;
      const extraWarnings: ViewerWarning[] = [];

      if (kind === "swf") {
        const index = await tryAutoImportSharedMaterials(controller.signal);
        if (atlasFile) {
          sharedAssets = await atlasFile.arrayBuffer();
        } else if (index) {
          const name = file.name.replace(/\.bundle$/i, "");
          const entry = index.entries.find(
            (item) => item.name === name || item.path === name,
          );
          if (entry?.sharedAtlas) {
            sharedAssets = await fetchSharedAtlas(
              entry.sharedAtlas,
              index.sharedBundles,
              controller.signal,
            );
          }
        }
      } else if (kind === "spine") {
        const index = await loadPetAnimIndex().catch(() => null);
        controller.signal.throwIfAborted();
        const matched = findSpineEntryByFileName(index, file.name);
        if (matched) {
          fallbackPetId = matched.entry.id;
          if (
            matched.role === "primary" &&
            matched.entry.companionBundles?.length
          ) {
            if (isRemoteBundleEnabled()) {
              for (const companion of matched.entry.companionBundles) {
                try {
                  loadingMessage.value = `正在下载精灵伴生资源 ${companion.name}…`;
                  const companionBuffer = await fetchBundleFromIndex(
                    companion,
                    {
                      onProgress: reportDownloadProgress,
                      signal: controller.signal,
                    },
                  );
                  companionSources.push({
                    id: companion.suffix,
                    fileName: `${companion.name}.bundle`,
                    buffer: companionBuffer,
                  });
                } catch (companionError) {
                  controller.signal.throwIfAborted();
                  const reason = formatRemoteLoadError(companionError);
                  extraWarnings.push(
                    `未自动加载伴生资源 ${companion.name}（${reason}），可将该文件与主包一并拖入以完整播放协同动作`,
                  );
                }
              }
              clearDownloadProgress();
            } else {
              const names = matched.entry.companionBundles
                .map((item) => item.name)
                .join("、");
              extraWarnings.push(
                `该精灵包含拆分的伴生资源 ${names}，可将其与主包一并拖入以完整播放协同动作`,
              );
            }
          }
        }
      }
      controller.signal.throwIfAborted();
      loadingMessage.value = `正在解析 ${file.name}…`;
      await parseBundleBuffer(
        buffer,
        file.name,
        controller.signal,
        sharedAssets,
        kind,
        companionSources,
        fallbackPetId,
        extraWarnings,
      );
      parseMs.value = Math.round(performance.now() - t0);
    } catch (e) {
      if (controller.signal.aborted) return;
      error.value = e instanceof Error ? e.message : String(e);
      pet.value = null;
    } finally {
      if (loadController === controller) {
        loading.value = false;
        loadingMessage.value = null;
        clearDownloadProgress();
      }
    }
  }

  async function applyMaterialBundleBuffer(
    buffer: ArrayBuffer,
    signal: AbortSignal,
    reparse: boolean,
  ) {
    const {
      count,
      warnings: w,
      materials,
    } = await readBundleMetadata("materials", buffer, signal);
    signal.throwIfAborted();
    materialResolver.restore({ ...materialResolver.snapshot(), ...materials });
    sharedMaterialBuffer = buffer;
    materialCount.value = materialResolver.size;

    const current = pet.value;
    if (reparse && current?.type === "swf" && current.bundleBuffer) {
      // 重解析走 Worker：图集仍存活时连解码都跳过；已释放时峰值随 Worker 终止归还，
      // 不会像旧的主线程 reparse 那样留下永不回收的 wasm 线性内存（>500 MB）
      const clip = await reparseSwfClipInWorker(
        current.bundleBuffer,
        current.bundleFileName ?? "bundle",
        materialSnapshot(),
        current.clip.atlas,
        { signal, sharedAssets: current.sharedAssets },
      );
      signal.throwIfAborted();
      pet.value = {
        ...current,
        clip,
        sharedMaterialBuffer,
      };
      warnings.value = buildSwfWarnings(
        [
          `已导入 ${count} 个 SWF 共享材质，并已重新解析当前精灵`,
          ...w,
          ...clip.materialWarnings,
        ],
        clip,
      );
    } else {
      warnings.value = [
        `已导入 ${count} 个 SWF 共享材质，导入 ppets_* bundle 后将自动应用`,
        ...w,
      ];
    }
    return count;
  }

  async function ensureSharedMaterialLoaded(
    sharedBundles: PetAnimSharedBundle[],
    signal: AbortSignal,
  ) {
    if (materialCount.value > 0 || sharedMaterialRemoteLoaded) {
      return;
    }

    loadingMessage.value = "正在下载 SWF 共享材质…";
    const shared = sharedBundles.find(
      (b) => b.name === SHARED_MATERIAL_BASE_NAME,
    );
    if (!shared) {
      throw new Error(
        `索引中缺少共享材质包 ${SHARED_SWF_MATERIAL_BUNDLE_NAME}`,
      );
    }

    const buffer = await fetchBundleFromIndex(shared, {
      signal,
      onProgress: reportDownloadProgress,
    });
    await applyMaterialBundleBuffer(buffer, signal, false);
    sharedMaterialRemoteLoaded = true;
  }

  async function loadBundleFromRemote(
    entry: PetAnimIndexEntry,
    sharedBundles: PetAnimSharedBundle[],
  ) {
    if (!isRemoteBundleAllowed(entry)) {
      error.value = remoteBundleBlockedMessage(entry.fileSize);
      remoteLoadContext.value = { entry, sharedBundles };
      return;
    }

    const controller = beginLoad();
    loading.value = true;
    error.value = null;
    cdnFileTooLarge.value = false;
    warnings.value = [];
    remoteLoadContext.value = { entry, sharedBundles };
    clearDownloadProgress();
    const t0 = performance.now();
    try {
      let sharedAssets: ArrayBuffer | undefined;
      if (entry.kind === "swf") {
        await ensureSharedMaterialLoaded(sharedBundles, controller.signal);
        if (entry.sharedAtlas) {
          sharedAssets = await fetchSharedAtlas(
            entry.sharedAtlas,
            sharedBundles,
            controller.signal,
          );
        }
        clearDownloadProgress();
      }
      loadingMessage.value = `正在下载精灵 ${petLabel(entry)}…`;
      const buffer = await fetchBundleFromIndex(entry, {
        signal: controller.signal,
        onProgress: reportDownloadProgress,
      });
      clearDownloadProgress();
      let companionSources: SpineCompanionBufferSource[] = [];
      if (entry.kind === "spine" && entry.companionBundles?.length) {
        companionSources = await fetchCompanionBundles(
          entry.companionBundles,
          controller.signal,
        );
        clearDownloadProgress();
      }
      loadingMessage.value = `正在解析精灵 ${petLabel(entry)}…`;
      await parseBundleBuffer(
        buffer,
        `${entry.name}.bundle`,
        controller.signal,
        sharedAssets,
        entry.kind,
        companionSources,
        entry.id,
      );
      parseMs.value = Math.round(performance.now() - t0);
      remoteLoadContext.value = null;
    } catch (e) {
      if (controller.signal.aborted) return;
      error.value = formatRemoteLoadError(e);
      cdnFileTooLarge.value = e instanceof CdnFileTooLargeError;
      pet.value = null;
    } finally {
      if (loadController === controller) {
        loading.value = false;
        loadingMessage.value = null;
        clearDownloadProgress();
      }
    }
  }

  async function retryRemoteLoad() {
    const ctx = remoteLoadContext.value;
    if (!ctx) return;
    await loadBundleFromRemote(ctx.entry, ctx.sharedBundles);
  }

  function dismissError() {
    error.value = null;
    remoteLoadContext.value = null;
  }

  function dismissWarnings() {
    warningsVisible.value = false;
  }

  async function downloadNamedRemoteBundle() {
    const ctx = remoteLoadContext.value;
    if (!ctx) return;

    const entry = ctx.failedBundle ?? ctx.entry;
    downloadingBundle.value = true;
    cdnFileTooLarge.value = false;
    clearDownloadProgress();
    try {
      const buffer =
        entry.fileSize < REMOTE_BUNDLE_MAX_BYTES
          ? await fetchBundleFromNewseerProxy(entry, {
              onProgress: reportDownloadProgress,
            })
          : await fetchBundleFromIndex(entry, {
              onProgress: reportDownloadProgress,
            });
      const blob = new Blob([buffer], { type: "application/octet-stream" });
      downloadBlob(blob, remoteBundleDownloadFilename(entry));
    } catch (e) {
      error.value = formatRemoteLoadError(e);
      cdnFileTooLarge.value = e instanceof CdnFileTooLargeError;
    } finally {
      downloadingBundle.value = false;
      clearDownloadProgress();
    }
  }

  async function loadSwfClipDir(files: FileList | File[]) {
    const controller = beginLoad();
    loading.value = true;
    error.value = null;
    const t0 = performance.now();
    try {
      await tryAutoImportSharedMaterials(controller.signal);
      const list = Array.from(files);
      const metaFile = list.find((f) => f.name === "meta.json");
      const atlasFile = list.find((f) => f.name === "atlas.png");
      if (!metaFile || !atlasFile) {
        throw new Error("预转换包需包含 meta.json 与 atlas.png");
      }
      const meta = JSON.parse(await metaFile.text()) as SwfClipJson;
      const data = await loadSwfClipPackage(meta, atlasFile);
      if (controller.signal.aborted) {
        disposePetClip({ type: "swf", clip: data });
        controller.signal.throwIfAborted();
      }
      pet.value = { type: "swf", clip: data };
      warnings.value = buildSwfWarnings(data.materialWarnings, data);
      parseMs.value = Math.round(performance.now() - t0);
    } catch (e) {
      if (controller.signal.aborted) return;
      error.value = e instanceof Error ? e.message : String(e);
      pet.value = null;
    } finally {
      if (loadController === controller) {
        loading.value = false;
        loadingMessage.value = null;
        clearDownloadProgress();
      }
    }
  }

  async function loadSpineClipDir(files: FileList | File[]) {
    const controller = beginLoad();
    loading.value = true;
    error.value = null;
    const t0 = performance.now();
    try {
      const list = Array.from(files);
      const metaFile = list.find((f) => f.name === "meta.json");
      const skeletonFile = list.find(
        (f) => f.name === "skeleton.skel" || f.name.endsWith(".skel"),
      );
      const atlasFile = list.find(
        (f) => f.name === "atlas.atlas" || f.name.endsWith(".atlas"),
      );
      if (!metaFile || !skeletonFile || !atlasFile) {
        throw new Error(
          "Spine 预转换包需包含 meta.json、skeleton.skel 与 atlas.atlas",
        );
      }
      const meta = JSON.parse(await metaFile.text()) as SpineClipJson;
      const skeletonBytes = new Uint8Array(await skeletonFile.arrayBuffer());
      if (!meta.atlasText) {
        meta.atlasText = await atlasFile.text();
      }

      const textures = new Map<string, ImageBitmap>();
      for (const texMeta of meta.textures) {
        const file =
          list.find((f) => f.name === texMeta.name) ??
          list.find((f) => f.name.endsWith(`/${texMeta.name}`));
        if (!file) {
          throw new Error(`缺少纹理文件: ${texMeta.name}`);
        }
        textures.set(texMeta.name, await createImageBitmap(file));
      }

      const data = await loadSpineClipPackage(meta, skeletonBytes, textures);
      if (controller.signal.aborted) {
        disposePetClip({ type: "spine", clip: data });
        controller.signal.throwIfAborted();
      }
      pet.value = { type: "spine", clip: data };
      parseMs.value = Math.round(performance.now() - t0);
    } catch (e) {
      if (controller.signal.aborted) return;
      error.value = e instanceof Error ? e.message : String(e);
      pet.value = null;
    } finally {
      if (loadController === controller) {
        loading.value = false;
      }
    }
  }

  async function loadMaterialBundleFile(file: File) {
    const controller = beginLoad();
    loading.value = true;
    error.value = null;
    const t0 = performance.now();
    try {
      const buffer = await file.arrayBuffer();
      await applyMaterialBundleBuffer(buffer, controller.signal, true);
      parseMs.value = Math.round(performance.now() - t0);
    } catch (e) {
      if (controller.signal.aborted) return;
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (loadController === controller) loading.value = false;
    }
  }

  function reset() {
    pet.value = null;
    error.value = null;
    cdnFileTooLarge.value = false;
    remoteLoadContext.value = null;
    loadingMessage.value = null;
    clearDownloadProgress();
    warnings.value = [];
    warningsVisible.value = true;
    parseMs.value = 0;
    loadController.abort();
    loading.value = false;
  }

  return {
    loading,
    error,
    loadingMessage,
    downloadProgress,
    downloadingBundle,
    cdnFileTooLarge,
    remoteLoadContext,
    pet,
    parseMs,
    warnings,
    warningsVisible,
    materialCount,
    sharedMaterialBundleName: SHARED_SWF_MATERIAL_BUNDLE_NAME,
    loadBundleFile,
    loadBundleFromRemote,
    retryRemoteLoad,
    dismissError,
    dismissWarnings,
    downloadNamedRemoteBundle,
    loadSwfClipDir,
    loadSpineClipDir,
    loadMaterialBundle: loadMaterialBundleFile,
    reset,
  };
}
