export const ANIMATION_LABELS: Record<string, string> = {
  standby: "待机",
  await: "待机",
  attack: "物攻",
  sa: "特攻",
  cp: "属性",
  hited: "受击",
  appear: "出场",
  transform: "变身",
  hidemove: "第五技能",
};

export function getAnimationLabel(key: string): string {
  const exact = ANIMATION_LABELS[key];
  if (exact) return exact;
  const numbered = key.match(/^([a-z]+)(\d+)$/i);
  if (numbered) {
    const base = ANIMATION_LABELS[numbered[1]!.toLowerCase()];
    if (base) return `${base} ${numbered[2]}`;
  }
  return key;
}
