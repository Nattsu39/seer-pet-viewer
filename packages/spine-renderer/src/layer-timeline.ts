import {
  EventTimeline,
  MixBlend,
  MixDirection,
  type Animation,
  type Event as SpineEvent,
  type Skeleton,
} from "@esotericsoftware/spine-core";
import type { AnimationMarker } from "@seer-pet-anim/anim-export/playback";
import { computeVisibleSkeletonBounds } from "./visible-bounds.js";

/**
 * 伴生骨架叠加显示模式：
 * - `companion-front`：主骨架在下，伴生骨架叠在上方（默认）
 * - `primary-front`：伴生骨架在下，主骨架叠在上方
 * - `companion-only`：播放伴生动作时仅渲染伴生骨架（隐藏主骨架）
 */
export type SpineLayerMode =
  "companion-front" | "primary-front" | "companion-only";

export interface SpineLayerRef {
  kind: "primary" | "companion";
  id: string;
  skeleton: Skeleton;
}

export interface CompanionAnimationBinding {
  layerIndex: number;
  anim: Animation;
}

export interface SpineSequencePlan {
  name: string;
  duration: number;
  /** 是否包含伴生骨架动画 */
  hasCompanion: boolean;
  /** 是否由伴生骨架独占定义（主骨架不含同名动画，如 attack1/cp1/sa1） */
  isCompanionSequence: boolean;
  /** 主骨架同名动画（存在时直接驱动） */
  primaryDirect: Animation | null;
  /** 伴生动作触发时主骨架协同起手动画（如 attack） */
  primaryLeadIn: Animation | null;
  /** 协同起手结束后主骨架衔接的循环待机动画（await/standby） */
  primaryIdle: Animation | null;
  companionAnims: CompanionAnimationBinding[];
}

const NO_EVENTS = null as unknown as SpineEvent[];

function applyAnimationAt(
  skeleton: Skeleton,
  anim: Animation,
  time: number,
  loop: boolean,
): void {
  skeleton.setToSetupPose();
  anim.apply(
    skeleton,
    time,
    time,
    loop,
    NO_EVENTS,
    1,
    MixBlend.first,
    MixDirection.mixIn,
  );
  skeleton.updateWorldTransform();
}

/** 检测动画在第 0 秒是否全透明/无可见附件（如 1400901_base 前 2.6s 留白等待主包起手） */
function hasLeadingInvisibleFrame(
  skeleton: Skeleton,
  anim: Animation,
): boolean {
  applyAnimationAt(skeleton, anim, 0, false);
  const visible = computeVisibleSkeletonBounds([skeleton]) !== null;
  skeleton.setToSetupPose();
  skeleton.updateWorldTransform();
  return !visible;
}

function resolvePrimaryLeadIn(
  name: string,
  primary: Skeleton,
  companionAnims: readonly CompanionAnimationBinding[],
  layers: readonly SpineLayerRef[],
): Animation | null {
  const baseName = name.replace(/\d+$/, "");
  if (baseName && baseName !== name) {
    const matched = primary.data.findAnimation(baseName);
    if (matched) return matched;
  }

  const primaryAttack = primary.data.findAnimation("attack");
  if (!primaryAttack) return null;

  const hasDelayedEntry = companionAnims.some(({ layerIndex, anim }) =>
    hasLeadingInvisibleFrame(layers[layerIndex]!.skeleton, anim),
  );
  return hasDelayedEntry ? primaryAttack : null;
}

/** 为主骨架与全部伴生骨架构建统一的动作编排计划表 */
export function buildSpineSequencePlans(
  layers: readonly SpineLayerRef[],
): SpineSequencePlan[] {
  const primary = layers[0];
  if (!primary) return [];

  const primaryData = primary.skeleton.data;
  const primaryIdle =
    primaryData.findAnimation("await") ??
    primaryData.findAnimation("standby") ??
    null;

  const orderedNames: string[] = [];
  const seen = new Set<string>();
  for (const layer of layers) {
    for (const anim of layer.skeleton.data.animations) {
      if (seen.has(anim.name)) continue;
      seen.add(anim.name);
      orderedNames.push(anim.name);
    }
  }

  const plans: SpineSequencePlan[] = [];
  for (const name of orderedNames) {
    const primaryDirect = primaryData.findAnimation(name) ?? null;
    const companionAnims: CompanionAnimationBinding[] = [];
    for (let i = 1; i < layers.length; i++) {
      const anim = layers[i]!.skeleton.data.findAnimation(name);
      if (anim) {
        companionAnims.push({ layerIndex: i, anim });
      }
    }

    if (primaryDirect) {
      const duration = Math.max(
        primaryDirect.duration,
        ...companionAnims.map((item) => item.anim.duration),
      );
      plans.push({
        name,
        duration,
        hasCompanion: companionAnims.length > 0,
        isCompanionSequence: false,
        primaryDirect,
        primaryLeadIn: null,
        primaryIdle: null,
        companionAnims,
      });
      continue;
    }

    if (companionAnims.length === 0) continue;

    const primaryLeadIn = resolvePrimaryLeadIn(
      name,
      primary.skeleton,
      companionAnims,
      layers,
    );
    const duration = Math.max(
      ...companionAnims.map((item) => item.anim.duration),
      primaryLeadIn?.duration ?? 0,
    );
    plans.push({
      name,
      duration,
      hasCompanion: true,
      isCompanionSequence: true,
      primaryDirect: null,
      primaryLeadIn,
      primaryIdle,
      companionAnims,
    });
  }

  return plans;
}

function collectAnimationMarkers(anim: Animation | null): AnimationMarker[] {
  if (!anim) return [];
  return anim.timelines.flatMap((timeline) =>
    timeline instanceof EventTimeline
      ? timeline.events.map((event) => ({
          name: event.data.name,
          time: event.time,
          data: event,
        }))
      : [],
  );
}

export function collectSequencePlanMarkers(
  plan: SpineSequencePlan,
): AnimationMarker[] {
  const markers: AnimationMarker[] = [
    ...collectAnimationMarkers(plan.primaryDirect ?? plan.primaryLeadIn),
  ];
  for (const { anim } of plan.companionAnims) {
    markers.push(...collectAnimationMarkers(anim));
  }
  return markers.sort((a, b) => a.time - b.time);
}

function normalizeTime(time: number, duration: number, loop: boolean): number {
  if (duration <= 0) return 0;
  if (loop) {
    return ((time % duration) + duration) % duration;
  }
  return Math.max(0, Math.min(time, duration));
}

/**
 * 将指定时间点应用到当前序列涉及的所有骨架层，并返回按绘制顺序排列的激活层索引。
 */
export function applySpineSequencePose(
  layers: readonly SpineLayerRef[],
  plan: SpineSequencePlan,
  time: number,
  mode: SpineLayerMode,
  loop: boolean,
): number[] {
  const t = normalizeTime(time, plan.duration, loop);
  const showPrimary = !(plan.isCompanionSequence && mode === "companion-only");
  const primary = layers[0];

  if (showPrimary && primary) {
    if (plan.primaryDirect) {
      applyAnimationAt(primary.skeleton, plan.primaryDirect, t, false);
    } else if (plan.primaryLeadIn && t < plan.primaryLeadIn.duration) {
      applyAnimationAt(primary.skeleton, plan.primaryLeadIn, t, false);
    } else if (plan.primaryIdle) {
      const idleTime = plan.primaryLeadIn
        ? Math.max(0, t - plan.primaryLeadIn.duration)
        : t;
      applyAnimationAt(primary.skeleton, plan.primaryIdle, idleTime, true);
    } else if (plan.primaryLeadIn) {
      applyAnimationAt(
        primary.skeleton,
        plan.primaryLeadIn,
        plan.primaryLeadIn.duration,
        false,
      );
    } else {
      primary.skeleton.setToSetupPose();
      primary.skeleton.updateWorldTransform();
    }
  }

  const companionIndices: number[] = [];
  for (const { layerIndex, anim } of plan.companionAnims) {
    const layer = layers[layerIndex];
    if (!layer) continue;
    applyAnimationAt(layer.skeleton, anim, t, false);
    companionIndices.push(layerIndex);
  }

  if (!showPrimary) {
    return companionIndices;
  }
  if (mode === "primary-front" && companionIndices.length > 0) {
    return [...companionIndices, 0];
  }
  return [0, ...companionIndices];
}
