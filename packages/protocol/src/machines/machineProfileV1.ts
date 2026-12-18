import { z } from 'zod';

import { lazySchema } from '../lazySchema.js';

/**
 * Per-machine product profile, synced as part of account settings so that the
 * daemon and every client resolve the same privacy mode, notification
 * presentation and quick prompts for a machine.
 *
 * Machine ids are account-issued opaque identifiers. Profiles intentionally
 * ignore unknown keys so a newer client can add fields without resetting the
 * profile on an older reader (which would silently drop strict local-only).
 */
export const MACHINE_APPEARANCE_TINTS = ['blue', 'amber', 'violet', 'green', 'rose'] as const;
export type MachineAppearanceTint = (typeof MACHINE_APPEARANCE_TINTS)[number];

export const MACHINE_NOTIFICATION_VIBRATION_PATTERNS = ['short', 'double_long', 'none'] as const;
export type MachineNotificationVibrationPattern = (typeof MACHINE_NOTIFICATION_VIBRATION_PATTERNS)[number];

export const MACHINE_NOTIFICATION_SOUNDS = ['default', 'none'] as const;
export type MachineNotificationSound = (typeof MACHINE_NOTIFICATION_SOUNDS)[number];

export const MACHINE_PRIVACY_MODES = ['standard', 'strict_local_only'] as const;
export type MachinePrivacyMode = (typeof MACHINE_PRIVACY_MODES)[number];

export const MACHINE_COMPLETION_QUICK_PROMPT_LIMIT = 3;
export const MACHINE_COMPLETION_QUICK_PROMPT_MAX_CHARS = 200;

/** Deliberately readable accents; each maps to an in-app tint and notification LED color. */
export const MACHINE_APPEARANCE_TINT_HEX: Readonly<Record<MachineAppearanceTint, string>> = {
  blue: '#2563EB',
  amber: '#D97706',
  violet: '#7C3AED',
  green: '#059669',
  rose: '#E11D48',
};

export const MachineNotificationAppearanceV1Schema = lazySchema(() => z.object({
  tint: z.enum(MACHINE_APPEARANCE_TINTS).default('blue').catch('blue'),
  vibrationPattern: z.enum(MACHINE_NOTIFICATION_VIBRATION_PATTERNS).default('short').catch('short'),
  sound: z.enum(MACHINE_NOTIFICATION_SOUNDS).default('default').catch('default'),
}).passthrough().default({
  tint: 'blue',
  vibrationPattern: 'short',
  sound: 'default',
}));

export type MachineNotificationAppearanceV1 = z.infer<typeof MachineNotificationAppearanceV1Schema>;

export const MachineProfileV1Schema = lazySchema(() => z.object({
  v: z.literal(1).default(1),
  // An invalid value must not downgrade a machine that opted into strict
  // local-only into leaking message text; missing keeps the compatible default.
  privacyMode: z.enum(MACHINE_PRIVACY_MODES).default('standard').catch('strict_local_only'),
  appearance: MachineNotificationAppearanceV1Schema,
  requireLongPressToSend: z.boolean().default(false),
  // Telemetry is opt-in: a machine publishes no heartbeat facts until the
  // person explicitly enables sharing for it.
  shareMachineTelemetry: z.boolean().default(false),
  completionQuickPrompts: z
    .array(z.string().trim().min(1).max(MACHINE_COMPLETION_QUICK_PROMPT_MAX_CHARS))
    .max(MACHINE_COMPLETION_QUICK_PROMPT_LIMIT)
    .default([])
    .catch([]),
}).passthrough());

export type MachineProfileV1 = z.infer<typeof MachineProfileV1Schema>;

export const DEFAULT_MACHINE_PROFILE_V1: MachineProfileV1 = MachineProfileV1Schema.parse({});

export const MachineProfilesV1Schema = lazySchema(() => z
  .record(z.string(), MachineProfileV1Schema.catch(DEFAULT_MACHINE_PROFILE_V1))
  .default({})
  .catch({}));

export type MachineProfilesV1 = z.infer<typeof MachineProfilesV1Schema>;

function normalizeMachineId(machineId: string | null | undefined): string {
  return typeof machineId === 'string' ? machineId.trim() : '';
}

/** Resolve one machine's profile, falling back to safe defaults for unknown machines. */
export function resolveMachineProfileV1(
  profiles: unknown,
  machineId: string | null | undefined,
): MachineProfileV1 {
  const id = normalizeMachineId(machineId);
  if (!id || typeof profiles !== 'object' || profiles === null || Array.isArray(profiles)) {
    return DEFAULT_MACHINE_PROFILE_V1;
  }
  const candidate = (profiles as Record<string, unknown>)[id];
  if (candidate === undefined) return DEFAULT_MACHINE_PROFILE_V1;
  const parsed = MachineProfileV1Schema.safeParse(candidate);
  return parsed.success ? parsed.data : DEFAULT_MACHINE_PROFILE_V1;
}

export function resolveMachineAppearanceColor(tint: MachineAppearanceTint): string {
  return MACHINE_APPEARANCE_TINT_HEX[tint];
}

/**
 * Android channel ids are stable per vibration/sound presentation. Clients
 * create every combination at startup, so a profile change selects an existing
 * channel without mutating an immutable Android channel.
 */
export function resolveMachineNotificationChannelId(
  profile: Pick<MachineProfileV1, 'appearance'>,
): string {
  return `happier.machineNotifications.v1.${profile.appearance.vibrationPattern}.${profile.appearance.sound}`;
}

/**
 * Every channel a machine profile can select. Android channels are immutable,
 * so the app creates this complete set once and profiles only choose among it.
 */
export function listMachineNotificationChannelDefinitions(): ReadonlyArray<
  Readonly<{
    channelId: string;
    vibrationPatternMs: readonly number[] | null;
    sound: 'default' | null;
  }>
> {
  const definitions: Array<Readonly<{
    channelId: string;
    vibrationPatternMs: readonly number[] | null;
    sound: 'default' | null;
  }>> = [];
  for (const vibrationPattern of MACHINE_NOTIFICATION_VIBRATION_PATTERNS) {
    for (const sound of MACHINE_NOTIFICATION_SOUNDS) {
      definitions.push({
        channelId: resolveMachineNotificationChannelId({ appearance: { tint: 'blue', vibrationPattern, sound } }),
        vibrationPatternMs: resolveMachineNotificationVibrationPatternMs(vibrationPattern),
        sound: resolveMachineNotificationSound(sound),
      });
    }
  }
  return definitions;
}

export function resolveMachineNotificationVibrationPatternMs(
  pattern: MachineNotificationVibrationPattern,
): readonly number[] | null {
  if (pattern === 'none') return null;
  if (pattern === 'double_long') return [0, 450, 250, 450];
  return [0, 200];
}

export function resolveMachineNotificationSound(
  sound: MachineNotificationSound,
): 'default' | null {
  return sound === 'none' ? null : 'default';
}

export function isStrictLocalOnlyMachineProfile(profile: Pick<MachineProfileV1, 'privacyMode'>): boolean {
  return profile.privacyMode === 'strict_local_only';
}
