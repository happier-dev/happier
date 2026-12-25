import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { HAPPIER_CLOUD_FREE_LIMITS_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { type ServerConfigEntry } from '@happier-dev/protocol/serverConfig/serverConfigEntry';
import { INACTIVE_SESSION_RETENTION_MODES } from '@happier-dev/protocol/retention/serverRetentionPolicyV2';

import type {
    DeleteOlderThanRetentionPolicy,
    RetentionAgePolicy,
    RetentionDomainPolicies,
    RetentionPolicy,
    SessionRetentionPolicy,
} from './retentionPolicyTypes';
import { FEATURE_ENV_KEYS } from '@/app/features/catalog/featureEnvSchema';
import { isCloudPlansCatalog } from '@/app/plans/plansConfig';
import { readRetentionDomainDefinitions } from '@/app/retention/config/retentionDomains';
import { RETENTION_SERVER_CONFIG as CONFIG } from '@/app/retention/config/retentionServerConfig';
import { isHappierCloudDeployment } from '@/app/serverUrls/effectiveServerUrls';

import { readRetentionStartsAt } from "../retentionNotice";

const KEEP_FOREVER_POLICY = Object.freeze({ mode: 'keep_forever' as const });
const EMPTY_ENV = Object.freeze({}) as NodeJS.ProcessEnv;

/**
 * Why a retention key cannot be read: `required` when a deleting mode has no days, `invalid`
 * when the text does not parse. Thrown by the strict reader below.
 */
export class RetentionPolicyEnvError extends Error {
    constructor(readonly key: string, readonly reason: 'required' | 'invalid', message: string) {
        super(message);
        this.name = 'RetentionPolicyEnvError';
    }
}

/**
 * Retention keys are parsed strictly: an operator typo stops the server instead of silently
 * deleting on a different schedule. The key and its default come from the registry entry.
 */
function readPositiveIntConfig(env: NodeJS.ProcessEnv, entry: ServerConfigEntry & { default: number }): number {
    return parsePositiveInt({ env, key: entry.key, fallback: entry.default });
}

function parsePositiveInt(params: {
    env: NodeJS.ProcessEnv;
    key: string;
    fallback?: number;
}): number {
    const raw = String(params.env[params.key] ?? '').trim();
    if (!raw) {
        if (typeof params.fallback === 'number') return params.fallback;
        throw new RetentionPolicyEnvError(params.key, 'required', `${params.key} must be set`);
    }
    if (!/^\d+$/.test(raw)) {
        throw new RetentionPolicyEnvError(params.key, 'invalid', `${params.key} must be a positive integer`);
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new RetentionPolicyEnvError(params.key, 'invalid', `${params.key} must be a positive integer`);
    }
    return value;
}

function readAgePolicy(params: {
    env: NodeJS.ProcessEnv;
    modeKey: string;
    daysKey: string;
    defaultPolicy: RetentionAgePolicy;
}): RetentionAgePolicy {
    const mode = String(params.env[params.modeKey] ?? '').trim().toLowerCase() || params.defaultPolicy.mode;
    if (mode === 'keep_forever') return KEEP_FOREVER_POLICY;
    if (mode !== 'delete_older_than') {
        throw new RetentionPolicyEnvError(params.modeKey, 'invalid', `${params.modeKey} must be keep_forever or delete_older_than`);
    }
    return Object.freeze({
        mode: 'delete_older_than',
        days: parsePositiveInt({ env: params.env, key: params.daysKey,
            ...(params.defaultPolicy.mode === 'delete_older_than' ? { fallback: params.defaultPolicy.days } : {}) }),
    }) satisfies DeleteOlderThanRetentionPolicy;
}

function readSessionPolicy(params: {
    env: NodeJS.ProcessEnv; modeKey: string; durationKey: string; cloudDays?: number;
}): SessionRetentionPolicy {
    const value = String(params.env[params.modeKey] ?? '').trim().toLowerCase()
        // Happier Cloud ends only its own copy; deleting whole Sessions is always the operator's explicit choice.
        || (params.cloudDays === undefined ? 'keep_forever' : 'remove_cloud_copy');
    if (!value || value === 'keep_forever') return KEEP_FOREVER_POLICY;
    const mode = INACTIVE_SESSION_RETENTION_MODES.find(candidate => candidate === value);
    if (!mode) {
        throw new RetentionPolicyEnvError(params.modeKey, 'invalid', `${params.modeKey} must be one of keep_forever, ${INACTIVE_SESSION_RETENTION_MODES.join(', ')}`);
    }
    return Object.freeze({
        mode,
        inactivityDays: parsePositiveInt({
            env: params.env,
            key: params.durationKey,
            fallback: params.cloudDays,
        }),
    });
}

function readDomainPolicies(env: NodeJS.ProcessEnv): RetentionDomainPolicies {
    const cloudFree = isCloudPlansCatalog(env) ? HAPPIER_CLOUD_FREE_LIMITS_V1 : null;
    const cloudToolOutputDays = cloudFree?.toolOutputRetentionDays;
    const entries = readRetentionDomainDefinitions().map((definition) => {
        const config = definition.policyConfig;
        const sidechainDays = definition.id === 'sessionSidechainMessages' ? cloudFree?.subagentRetentionDays : null;
        const policy = config.kind === 'inactive'
            ? readSessionPolicy({ env, modeKey: config.modeKey, durationKey: config.durationKey,
                cloudDays: cloudFree?.sessionRetentionDays ?? undefined })
            : readAgePolicy({ env, modeKey: config.modeKey, daysKey: config.durationKey,
                defaultPolicy: sidechainDays == null ? config.defaultPolicy : { mode: 'delete_older_than', days: sidechainDays } });
        if (definition.id === 'toolOutputs' && cloudToolOutputDays != null) {
            // The Cloud catalog owns the base tier's expiry, which the sweep and disclosures share.
            return [definition.id, Object.freeze({ mode: 'delete_older_than', days: cloudToolOutputDays })] as const;
        }
        return [definition.id, policy] as const;
    });
    return Object.freeze(Object.fromEntries(entries)) as RetentionDomainPolicies;
}

/** What a domain's unset mode or days key means on the Cloud catalog; undefined for any other key or Home. */
export function readCloudRetentionDomainDefault(env: NodeJS.ProcessEnv, key: string): string | number | undefined {
    const domain = readRetentionDomainDefinitions()
        .find(({ policyConfig }) => policyConfig.modeKey === key || policyConfig.durationKey === key);
    if (!domain || !isCloudPlansCatalog(env)) return undefined;
    const policy = readDomainPolicies({ [FEATURE_ENV_KEYS.plansConfig]: 'cloud' })[domain.id];
    if (domain.policyConfig.modeKey === key) return policy.mode;
    if (policy.mode === 'keep_forever') return undefined;
    return policy.mode === 'delete_older_than' ? policy.days : policy.inactivityDays;
}

/** Cloud's audit-retention ceiling is shared by the sweep and Home's settings projection. */
export function withCloudAdministrationRetentionPolicy(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    if (!isHappierCloudDeployment(env)) return env;
    return {
        ...env,
        HAPPIER_SERVER_RETENTION__HOME_ADMINISTRATION_EVENTS__MODE: 'delete_older_than',
        HAPPIER_SERVER_RETENTION__HOME_ADMINISTRATION_EVENTS__DAYS: '365',
    };
}

export function readRetentionSwitches(env: NodeJS.ProcessEnv): Pick<RetentionPolicy, 'enabled' | 'dryRun' | 'dryRunByDefault'> {
    const cloudCatalog = isCloudPlansCatalog(env);
    const cloudAudit = isHappierCloudDeployment(env);
    const enabled = CONFIG.HAPPIER_SERVER_RETENTION__ENABLED;
    const dryRun = CONFIG.HAPPIER_SERVER_RETENTION__DRY_RUN;
    const configuredDryRun = readServerConfig(env, { ...dryRun, default: undefined });
    const defaultDryRun = !cloudCatalog && !cloudAudit && dryRun.default;
    return {
        enabled: readServerConfig(env, { ...enabled, default: cloudCatalog || enabled.default }),
        dryRun: configuredDryRun ?? defaultDryRun,
        ...(configuredDryRun === undefined && defaultDryRun ? { dryRunByDefault: true } : {}),
    };
}

export function readRetentionPolicyFromEnv(env: NodeJS.ProcessEnv): RetentionPolicy {
    const safeEnv = withCloudAdministrationRetentionPolicy(env ?? EMPTY_ENV);
    const cloud = isHappierCloudDeployment(safeEnv);

    const startsAt = readRetentionStartsAt(safeEnv);
    const noticeDays = readPositiveIntConfig(safeEnv, CONFIG.HAPPIER_SERVER_RETENTION__NOTICE_DAYS);
    return Object.freeze({
        ...(startsAt === undefined ? {} : { startsAt }),
        noticeDays,
        ...readRetentionSwitches(safeEnv),
        ...(cloud ? { cloudAdministrationAuditRetention: true as const } : {}),
        intervalMs: readPositiveIntConfig(safeEnv, CONFIG.HAPPIER_SERVER_RETENTION__INTERVAL_MS),
        batchSize: readPositiveIntConfig(safeEnv, CONFIG.HAPPIER_SERVER_RETENTION__BATCH_SIZE),
        maxDeletesPerRulePerRun: readPositiveIntConfig(safeEnv, CONFIG.HAPPIER_SERVER_RETENTION__MAX_DELETES_PER_RULE_PER_RUN),
        sweepTimeBudgetMs: readPositiveIntConfig(safeEnv, CONFIG.HAPPIER_SERVER_RETENTION__SWEEP_TIME_BUDGET_MS),
        maxCandidatesPerRulePerRun: readPositiveIntConfig(
            safeEnv,
            CONFIG.HAPPIER_SERVER_RETENTION__MAX_CANDIDATES_PER_RULE_PER_RUN,
        ),
        domains: readDomainPolicies(safeEnv),
    });
}

/**
 * A Home write must leave the retention policy readable (plan §3.6): each key is validated on its
 * own by the registry, but a deleting mode also needs its days, so the whole prospective overlay is
 * read once with the strict reader. `null` when it reads; otherwise the first key it refused.
 */
export function findRetentionPolicyEnvProblem(
    env: NodeJS.ProcessEnv,
    startsAtSavedAt?: Date,
): Readonly<{ key: string; reason: 'required' | 'invalid' }> | null {
    try {
        const policy = readRetentionPolicyFromEnv(env);
        if (startsAtSavedAt && policy.startsAt !== undefined
            && policy.startsAt < startsAtSavedAt.getTime() + policy.noticeDays! * 86_400_000) {
            return { key: CONFIG.HAPPIER_SERVER_RETENTION__STARTS_AT.key, reason: 'invalid' };
        }
        return null;
    } catch (error) {
        if (error instanceof RetentionPolicyEnvError) return { key: error.key, reason: error.reason };
        throw error;
    }
}
