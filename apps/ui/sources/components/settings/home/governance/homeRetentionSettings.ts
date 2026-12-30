import type { HomeSettingEntryV1, HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';
import { INACTIVE_SESSION_RETENTION_MODES } from '@happier-dev/protocol/retention/serverRetentionPolicyV2';

import {
    SERVER_RETENTION_DOMAIN_METADATA,
    getServerRetentionDomainMetadata,
    type ServerRetentionDomainMetadata,
} from '@/sync/domains/server/retention/serverRetentionDomainMetadata';

import { isHomeSettingWritable, parseHomeSettingText } from './homeSettingDeclaration';

/**
 * The Data page's reading of the registry's retention family (plan §3.6).
 *
 * Everything here comes from `home.settings.get`: the global switch and dry-run flag
 * (`family: 'retention'`), and per domain a mode key and a days key (`family: 'retention.user' |
 * 'retention.system'`, `group` = the domain id). The Home says which group a domain is in; the app's
 * retention metadata owner names it and orders it.
 */
export const HOME_RETENTION_ENABLED_KEY = 'HAPPIER_SERVER_RETENTION__ENABLED';
export const HOME_RETENTION_DRY_RUN_KEY = 'HAPPIER_SERVER_RETENTION__DRY_RUN';

export const HOME_RETENTION_KEEP = 'keep_forever';

type HomeRetentionDeleteMode = 'delete_older_than' | (typeof INACTIVE_SESSION_RETENTION_MODES)[number];

export type HomeRetentionDomain = Readonly<{
    id: string;
    group: 'user' | 'system';
    mode: HomeSettingEntryV1;
    days: HomeSettingEntryV1 | null;
    /** The Home's current effective deleting value. */
    deleteMode: HomeRetentionDeleteMode | null;
    metadata: ServerRetentionDomainMetadata | null;
}>;

export type HomeRetentionSettings = Readonly<{
    enabled: HomeSettingEntryV1 | null;
    dryRun: HomeSettingEntryV1 | null;
    user: readonly HomeRetentionDomain[];
    system: readonly HomeRetentionDomain[];
}>;

function domainOrder(id: string): number {
    const index = SERVER_RETENTION_DOMAIN_METADATA.findIndex((entry) => entry.key === id);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

function isHomeRetentionDeleteMode(value: unknown): value is HomeRetentionDeleteMode {
    return value === 'delete_older_than' || INACTIVE_SESSION_RETENTION_MODES.some(mode => mode === value);
}

export function readHomeRetentionDeleteModes(domain: HomeRetentionDomain): HomeRetentionDeleteMode[] {
    return (domain.mode.declaration?.bounds?.values ?? []).filter(isHomeRetentionDeleteMode);
}

export function selectHomeRetentionSettings(settings: HomeSettingsProjectionV1): HomeRetentionSettings {
    let enabled: HomeSettingEntryV1 | null = null;
    let dryRun: HomeSettingEntryV1 | null = null;
    const byDomain = new Map<string, { group: 'user' | 'system'; mode?: HomeSettingEntryV1; days?: HomeSettingEntryV1 }>();
    for (const entry of settings.entries) {
        if (entry.key === HOME_RETENTION_ENABLED_KEY) enabled = entry;
        else if (entry.key === HOME_RETENTION_DRY_RUN_KEY) dryRun = entry;
        const declaration = entry.declaration;
        if (!declaration || declaration.section !== 'data' || !declaration.group) continue;
        const group = declaration.family === 'retention.user' ? 'user' : declaration.family === 'retention.system' ? 'system' : null;
        if (!group) continue;
        const domain = byDomain.get(declaration.group) ?? { group };
        if (declaration.type === 'enum') domain.mode = entry;
        else if (declaration.type === 'int') domain.days = entry;
        byDomain.set(declaration.group, domain);
    }
    const domains: HomeRetentionDomain[] = [];
    for (const [id, domain] of byDomain) {
        if (!domain.mode) continue;
        const mode = domain.mode;
        domains.push(Object.freeze({
            id,
            group: domain.group,
            mode,
            days: domain.days ?? null,
            deleteMode: isHomeRetentionDeleteMode(mode.value) ? mode.value : null,
            metadata: getServerRetentionDomainMetadata(id),
        }));
    }
    domains.sort((a, b) => domainOrder(a.id) - domainOrder(b.id));
    return Object.freeze({
        enabled,
        dryRun,
        user: domains.filter((domain) => domain.group === 'user'),
        system: domains.filter((domain) => domain.group === 'system'),
    });
}

/** The effective rules used by a preview, independent of unrelated settings and draft edits. */
export function homeRetentionPreviewRules(retention: HomeRetentionSettings): string {
    return JSON.stringify([
        retention.enabled?.value,
        retention.dryRun?.value,
        ...[...retention.user, ...retention.system].map(domain => [
            domain.id, domain.mode.value, domain.deleteMode ? homeRetentionDomainDays(domain) : null,
        ]),
    ]);
}

export function homeRetentionDomainDays(domain: HomeRetentionDomain): number | null {
    const value = domain.days?.value;
    return typeof value === 'number' ? value : null;
}

/** Whether the owner can change this domain: both of its keys are Home-editable and unfixed. */
export function isHomeRetentionDomainWritable(domain: HomeRetentionDomain): boolean {
    return isHomeSettingWritable(domain.mode) && (domain.days === null || isHomeSettingWritable(domain.days));
}

export type HomeRetentionChoice =
    | Readonly<{ mode: 'keep' }>
    | Readonly<{ mode: HomeRetentionDeleteMode; daysText: string }>;

export type HomeRetentionWrite =
    | Readonly<{ ok: true; values: Readonly<Record<string, unknown>>; changed: boolean }>
    | Readonly<{ ok: false; error: 'daysRequired' | 'daysInvalid' }>;

/**
 * The write a domain choice asks for. A deleting mode always travels with its days, because the
 * Home refuses one without the other; keeping forever writes the mode alone.
 */
export function buildHomeRetentionWrite(domain: HomeRetentionDomain, choice: HomeRetentionChoice): HomeRetentionWrite {
    if (choice.mode === 'keep') {
        const changed = domain.deleteMode !== null;
        return Object.freeze({ ok: true, values: changed ? { [domain.mode.key]: HOME_RETENTION_KEEP } : {}, changed });
    }
    if (!domain.mode.declaration?.bounds?.values?.includes(choice.mode) || !domain.days) {
        return Object.freeze({ ok: false, error: 'daysInvalid' });
    }
    const parsed = parseHomeSettingText(domain.days, choice.daysText);
    if (!parsed.ok) return Object.freeze({ ok: false, error: parsed.reason === 'required' ? 'daysRequired' : 'daysInvalid' });
    const changed = choice.mode !== domain.deleteMode || parsed.value !== domain.days.value;
    return Object.freeze({
        ok: true,
        values: changed ? { [domain.mode.key]: choice.mode, [domain.days.key]: parsed.value } : {},
        changed,
    });
}
