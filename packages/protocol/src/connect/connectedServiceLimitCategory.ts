import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

const connectedServiceLimitCategoryCanonicalValues = [
    'usage_limit',
    'rate_limit',
    'capacity',
    'temporary_throttle',
    'auth_invalid',
    'plan_invalid',
    'validation_failed',
    'disabled',
    'unknown',
] as const;

/** Why an Agent runtime could not use its connected account. The plugin SDK publishes this list. */
export const AGENT_CONNECTED_ACCOUNT_RUNTIME_AUTH_FAILURE_KINDS = [
    'usage_limit',
    'rate_limit',
    'temporary_throttle',
    'capacity',
    'dependency_failure',
    'auth_expired',
    'account_changed',
    'refresh_failed',
    'permission_denied',
    'plan',
    'validation',
    'account_disabled',
    'unknown',
] as const;

const connectedServiceLimitCategoryLegacyAliasValues = [
    'quota',
    'auth',
    'plan',
    'validation',
    'account_disabled',
] as const;

export const ConnectedServiceLimitCategoryCanonicalV1Schema = lazyZodSchema(() => z.enum(
    connectedServiceLimitCategoryCanonicalValues,
));
const ConnectedServiceLimitCategoryLegacyAliasSchema = lazyZodSchema(() => z.enum(connectedServiceLimitCategoryLegacyAliasValues));

export type ConnectedServiceLimitCategoryV1 = z.infer<typeof ConnectedServiceLimitCategoryCanonicalV1Schema>;
export type ConnectedServiceLimitCategoryLegacyAliasV1 = z.infer<typeof ConnectedServiceLimitCategoryLegacyAliasSchema>;
export type ConnectedServiceLimitCategoryInputV1 =
    | ConnectedServiceLimitCategoryV1
    | ConnectedServiceLimitCategoryLegacyAliasV1;

export function normalizeConnectedServiceLimitCategoryV1(
    value: ConnectedServiceLimitCategoryInputV1,
): ConnectedServiceLimitCategoryV1 {
    switch (value) {
        case 'quota':
            return 'usage_limit';
        case 'auth':
            return 'auth_invalid';
        case 'plan':
            return 'plan_invalid';
        case 'validation':
            return 'validation_failed';
        case 'account_disabled':
            return 'disabled';
        default:
            return value;
    }
}

export function readConnectedServiceLimitCategoryV1(value: unknown): ConnectedServiceLimitCategoryV1 | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = ConnectedServiceLimitCategoryV1Schema.safeParse(trimmed);
    return parsed.success ? parsed.data : null;
}

export const ConnectedServiceLimitCategoryV1Schema = lazyZodSchema(() => z.pipe(z
    .union([
        ConnectedServiceLimitCategoryCanonicalV1Schema,
        ConnectedServiceLimitCategoryLegacyAliasSchema,
    ]), z.transform(normalizeConnectedServiceLimitCategoryV1)));
