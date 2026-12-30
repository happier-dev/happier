import { isHomeGovernanceSettingKey, isHomeSignInPlatformSetting } from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';
import { type FeatureId } from '@happier-dev/protocol/features/catalog';
import type { HomeSettingEntryV1, HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';

import { homeFeatureTitle } from './homeFeatureLabels';
import { HOME_REACH_PAGE_SETTING_KEYS } from './homeReachSettings';
import { homeServerSettingRateLimitRoute, homeServerSettingTitle, homeServerSettingTitleKey } from './homeServerSettingLabels';

/**
 * What the Server settings page shows (plan §3.10, §3.14 r3), from the one `home.settings.get`
 * projection:
 *
 * - every Home-editable key no bespoke page owns — the `server` and `runtime` sections, plus the
 *   `reach` and `policies` keys the Reach and Policies pages do not edit. Features, Data and Email
 *   own their sections; the governance document owns its exact shared key partition; Sign-in
 *   providers owns the platform groups (AM-12); Reach owns its five keys; Overview the Home's name;
 * - grouped into the three open sections of the lab (API and network, Storage and files,
 *   Monitoring) and closed groups under "More", derived from each entry's `group`/`family` so a
 *   group this app does not know yet still renders (humanised, before "Other");
 * - every read-only (`bootstrap`) key, whatever its section, in "Read-only at startup": the values
 *   the deployment set are listed (lab `hcServer-A`'s short list), the unset ones fold into one row.
 *
 * Pending and ignored are the projection's own answers (`applied.pending`, `applied.ignoredReason`),
 * the same ones Runtime counts, so the two pages never disagree.
 */
export type HomeServerSettingsGroup = Readonly<{ id: string; entries: readonly HomeSettingEntryV1[] }>;

export type HomeServerSettingsLayout = Readonly<{
    primary: readonly HomeServerSettingsGroup[];
    more: readonly HomeServerSettingsGroup[];
    /** Startup keys the deployment set (or a saved secret): listed. */
    readOnly: readonly HomeSettingEntryV1[];
    /** Startup keys left unset: folded into one closed row. */
    readOnlyUnset: readonly HomeSettingEntryV1[];
    /** Every setting on this Home the running server has not applied yet (any page's). */
    pending: readonly HomeSettingEntryV1[];
    /** Every setting whose stored value the last start ignored (any page's). */
    ignored: readonly HomeSettingEntryV1[];
    /** Settings on this page with a Home override or a change pending restart. */
    changedCount: number;
}>;

const PRIMARY_GROUPS = ['api', 'storage', 'monitoring'] as const;

const MORE_ORDER = [
    'errorReporting',
    'process', 'ui', 'realtime', 'retentionCaps', 'rpc', 'rateLimits', 'authCaches', 'limits',
    'liveActivity', 'voice', 'connectedServices', 'localServices', 'plugins', 'reviews', 'bugReports',
    'releases', 'github', 'oauth', 'oidc', 'workos', 'signInRequests', 'offboarding', 'friends',
    'accountService', 'devices', 'diagnostics', 'addresses', 'reachInference',
] as const;

const OTHER_GROUP = 'other';

/** The process keys that belong with the network settings rather than the process internals. */
const API_PROCESS_KEYS: ReadonlySet<string> = new Set(['PORT', 'HAPPIER_SERVER_HOST', 'HAPPIER_API_CORS_MAX_AGE_SECONDS']);

/** Whether this page renders the entry as an editable row (a bespoke page owns the rest). */
export function isHomeServerSettingsEntry(entry: HomeSettingEntryV1): boolean {
    if (entry.editable !== 'home') return false;
    const declaration = entry.declaration;
    if (!declaration) return false;
    if (isHomeSignInPlatformSetting({ group: declaration.group, key: entry.key })) return false;
    switch (declaration.section) {
        case 'server':
        case 'runtime':
            return true;
        case 'reach':
            // Reach edits its addresses; Overview edits the Home's name (DR-08).
            return !HOME_REACH_PAGE_SETTING_KEYS.has(entry.key) && entry.key !== SERVER_CONFIG.HAPPIER_HOME_DISPLAY_NAME.key;
        case 'policies':
            return !isHomeGovernanceSettingKey(entry.key);
        case 'features':
        case 'data':
        case 'email':
            return false;
    }
}

export function homeServerSettingGroupOf(entry: HomeSettingEntryV1): string {
    const declaration = entry.declaration;
    if (!declaration) return OTHER_GROUP;
    if (declaration.family === 'rateLimits') return homeServerSettingRateLimitRoute(entry.key) ? 'rateLimits' : 'api';
    if (declaration.family?.startsWith('retention')) return 'retentionCaps';
    if (declaration.section === 'reach') return declaration.group === 'inference' ? 'reachInference' : 'addresses';
    switch (declaration.group) {
        case 'process':
            return API_PROCESS_KEYS.has(entry.key) ? 'api' : 'process';
        case 'storage':
        case 'database':
            return 'storage';
        case 'monitoring':
        case 'logging':
            return 'monitoring';
        case 'sockets':
        case 'presence':
            return 'realtime';
        case undefined:
            return OTHER_GROUP;
        default:
            return declaration.group;
    }
}

function moreRank(group: string): number {
    const index = (MORE_ORDER as readonly string[]).indexOf(group);
    if (index >= 0) return index;
    return group === OTHER_GROUP ? MORE_ORDER.length + 1 : MORE_ORDER.length;
}

export function isChangedHomeServerSetting(entry: HomeSettingEntryV1): boolean {
    return entry.source === 'home' || entry.applied?.pending === true;
}

/** The page's structure; rebuilt only when the projection changes. */
export function selectHomeServerSettings(settings: HomeSettingsProjectionV1, requestedKey?: string): HomeServerSettingsLayout {
    const byGroup = new Map<string, HomeSettingEntryV1[]>();
    const readOnly: HomeSettingEntryV1[] = [];
    const readOnlyUnset: HomeSettingEntryV1[] = [];
    let changedCount = 0;
    const entriesByKey = new Map(settings.entries.map((entry) => [entry.key, entry]));
    for (const entry of settings.entries) {
        const condition = entry.key === requestedKey ? undefined : entry.declaration?.appliesWhen;
        const controllingValue = condition ? entriesByKey.get(condition.key)?.value : undefined;
        // Unknown controller facts keep older projections usable. Defaults are not configured
        // values; explicit plain values and saved secrets must always stay reachable for repair.
        const configured = entry.secretSet === true
            || (entry.source !== 'default' && entry.value !== null && entry.value !== undefined);
        if (condition && !configured && entry.applied?.pending !== true && controllingValue !== null && controllingValue !== undefined
            && !condition.values.includes(String(controllingValue))) continue;
        if (entry.editable === 'bootstrap') {
            (configured ? readOnly : readOnlyUnset).push(entry);
            continue;
        }
        if (!isHomeServerSettingsEntry(entry)) continue;
        if (isChangedHomeServerSetting(entry)) changedCount += 1;
        const group = homeServerSettingGroupOf(entry);
        const list = byGroup.get(group) ?? [];
        list.push(entry);
        byGroup.set(group, list);
    }
    const primary: HomeServerSettingsGroup[] = [];
    for (const id of PRIMARY_GROUPS) {
        const entries = byGroup.get(id);
        if (entries) primary.push(Object.freeze({ id, entries }));
    }
    const more = [...byGroup.entries()]
        .filter(([id]) => !(PRIMARY_GROUPS as readonly string[]).includes(id))
        .sort(([left], [right]) => moreRank(left) - moreRank(right) || left.localeCompare(right))
        .map(([id, entries]) => Object.freeze({ id, entries }));
    return Object.freeze({
        primary,
        more,
        readOnly,
        readOnlyUnset,
        pending: settings.entries.filter((entry) => entry.applied?.pending === true),
        ignored: settings.entries.filter((entry) => entry.applied?.ignoredReason !== undefined),
        changedCount,
    });
}

/** A setting's name wherever it lives: its own label, else the feature it switches, else its key. */
export function homeSettingTitle(entry: HomeSettingEntryV1): string {
    const featureId = entry.declaration?.featureId;
    return featureId && homeServerSettingTitleKey(entry.key) === null ? homeFeatureTitle(featureId as FeatureId) : homeServerSettingTitle(entry.key);
}

export type HomeServerSettingsFilter = Readonly<{ query: string; changedOnly: boolean; requestedKey?: string }>;

/**
 * The rows a search or the "Changed" filter leave, in the same groups. A changed row is one this
 * Home stores a value for, or one still pending a restart; a match is on the setting's name or its
 * environment key.
 */
export function filterHomeServerSettings(
    layout: HomeServerSettingsLayout,
    filter: HomeServerSettingsFilter,
): HomeServerSettingsLayout {
    const query = filter.query.trim().toLowerCase();
    if (!query && !filter.changedOnly) return layout;
    const keep = (entry: HomeSettingEntryV1, editable: boolean): boolean => {
        if (entry.key === filter.requestedKey) return true;
        if (filter.changedOnly && (!editable || !isChangedHomeServerSetting(entry))) return false;
        if (!query) return true;
        return entry.key.toLowerCase().includes(query) || homeSettingTitle(entry).toLowerCase().includes(query);
    };
    const groups = (list: readonly HomeServerSettingsGroup[]) => list
        .map((group) => ({ id: group.id, entries: group.entries.filter((entry) => keep(entry, true)) }))
        .filter((group) => group.entries.length > 0);
    return Object.freeze({
        ...layout,
        primary: groups(layout.primary),
        more: groups(layout.more),
        readOnly: layout.readOnly.filter((entry) => keep(entry, false)),
        readOnlyUnset: layout.readOnlyUnset.filter((entry) => keep(entry, false)),
    });
}
