/** Existing list/publish and Artifact sharing Actions retain their incumbent ids. */
export const PROFILE_ACTION_IDS_V1 = [
  'session_presets.read', 'session_presets.search', 'session_presets.select',
  'session_presets.create', 'session_presets.edit', 'session_presets.save',
  'session_presets.duplicate', 'session_presets.enabled.set', 'session_presets.favorite.set',
  'session_presets.delete', 'session_presets.secrets.select', 'session_presets.legacy.preview',
  'session_presets.legacy.convert', 'session_presets.legacy.resolve_conflict', 'session_presets.draft.discard',
] as const;
export type ProfileActionIdV1 = typeof PROFILE_ACTION_IDS_V1[number];

export function isProfileActionIdV1(value: string): value is ProfileActionIdV1 {
  return (PROFILE_ACTION_IDS_V1 as readonly string[]).includes(value);
}
