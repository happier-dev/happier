import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const USAGE_LIMIT_RECOVERY_SETTINGS_V1_ACCOUNT_KEY = 'usageLimitRecoverySettingsV1';

const storedUsageLimitRecoverySettingsV1 = lazyZodSchema(() => z.strictObject({
    v: z._default(z.literal(1), 1),
    mode: z._default(z.enum(['ask', 'auto_wait']), 'ask'),
    promptMode: z._default(z.literal('standard'), 'standard'),
    resumePromptMode: z._default(z.enum(['standard', 'off', 'custom']), 'standard'),
    /**
     * Account-level custom resume prompt text; only meaningful when
     * `resumePromptMode === 'custom'`. Empty/missing text fails safe to the
     * standard prompt (never silently off).
     */
    customResumePrompt: z.optional(z.string().check(z.trim())),
}));

export const UsageLimitRecoverySettingsV1Schema = lazyZodSchema(() => z.catch(storedUsageLimitRecoverySettingsV1, {
    v: 1,
    mode: 'ask',
    promptMode: 'standard',
    resumePromptMode: 'standard',
}));

export type UsageLimitRecoverySettingsV1 = z.infer<typeof UsageLimitRecoverySettingsV1Schema>;

export const DEFAULT_USAGE_LIMIT_RECOVERY_SETTINGS_V1: UsageLimitRecoverySettingsV1 = UsageLimitRecoverySettingsV1Schema.parse({});

/** Recover Me from a saved mode before the legacy Account record is filled with defaults. */
export function readStoredUsageLimitRecoveryModeV1(raw: unknown): UsageLimitRecoverySettingsV1['mode'] | null | undefined {
    if (raw === null || typeof raw !== 'object' || !Object.hasOwn(raw, 'mode')) return undefined;
    const parsed = storedUsageLimitRecoverySettingsV1.safeParse(raw);
    if (!parsed.success) return null;
    // The full Ask value could have been materialized by an unrelated legacy prompt edit.
    if (parsed.data.mode === 'ask' && Object.hasOwn(raw, 'v') && Object.hasOwn(raw, 'promptMode')
        && Object.hasOwn(raw, 'resumePromptMode')) return undefined;
    return parsed.data.mode;
}
