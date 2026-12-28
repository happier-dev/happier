import {
    resolveHomeTargetSummary,
    type HomeConnectionStatusKey,
    type HomeConnectionSummary,
} from '@/components/navigation/connectionStatus/resolveHomeConnectionSummary';
import { resolveHomeDisplayAddress, resolveHomeDisplayLabel, resolveHomeDisplayName } from '@/components/settings/server/homeDisplayName';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import {
    areServerProfileIdentifiersEquivalent,
    isServerProfilePersonalHomeBootstrapCompleted,
    resolveServerProfileScopeId,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import type { ServerSelectionGroup } from '@/sync/domains/server/selection/serverSelectionTypes';
import { t } from '@/text';
import type { CollectionRowStatus } from '@/components/ui/lists/collection/CollectionStatusGlyph';

export const HOMES_COLLECTION_ROOT = SETTINGS_ROUTES.servers;
export const HOMES_DEVICE_ROUTE = `${HOMES_COLLECTION_ROOT}/device` as const;
/** Two segments below `groups`: a saved group's address has one, so no group id can take the draft's. */
export const HOMES_GROUP_NEW_ROUTE = `${HOMES_COLLECTION_ROOT}/groups/draft/new` as const;

export type HomeCollectionRow = Readonly<{
    /** The Home's scope id: its route segment and selection key. */
    id: string;
    profile: ServerProfile;
    title: string;
    /** The Home's canonical address (its identity mark); display readers use `resolveHomeDisplayAddress`. */
    serverUrl: string;
    current: boolean;
    deviceDefault: boolean;
    summary: HomeConnectionSummary;
    statusKey: HomeConnectionStatusKey;
    /** The Home needs the person (sign in again, or it cannot be reached). */
    needsAttention: boolean;
}>;

export type HomeCollectionGroupRow = Readonly<{
    id: string;
    group: ServerSelectionGroup;
    title: string;
    count: number;
    current: boolean;
}>;

export type HomeCollection = Readonly<{
    homes: readonly HomeCollectionRow[];
    groups: readonly HomeCollectionGroupRow[];
}>;

/** A Home's metadata: its location or address and use here. Its connection state is the status slot's. */
export function describeHomeRow(row: HomeCollectionRow): string {
    const facts: string[] = [];
    // A generic human title must not erase the identifier that distinguishes
    // unnamed Homes. Keep it in metadata even when there is also a status fact.
    if (!resolveHomeDisplayName(row.profile)) facts.push(resolveHomeDisplayAddress(row.profile));
    if (isServerProfilePersonalHomeBootstrapCompleted(row.profile)) facts.push(t('homesJourneys.livesOnThisComputer'));
    if (row.current) facts.push(t('addFlows.homesInUse'));
    if (facts.length === 0) facts.push(resolveHomeDisplayAddress(row.profile));
    return facts.join(' · ');
}

/**
 * What the Home's status slot says, from the one connection summary: a Home that needs sign-in, cannot be
 * reached or is reconnecting. A connected or not yet known Home is quiet.
 */
export function describeHomeStatus(row: HomeCollectionRow): Readonly<{ status: CollectionRowStatus; label: string }> | null {
    const label = t(row.summary.statusLabelKey);
    switch (row.summary.kind) {
        case 'sign_in': return { status: 'signIn', label };
        case 'unavailable': return { status: 'failed', label };
        case 'reconnecting': return { status: 'offline', label };
        case 'connected':
        case 'unknown': return null;
    }
}

/**
 * The Homes this device knows, as Settings → Homes lists them: the Home in use first, then the other
 * saved Homes in their saved order, then the groups of Homes. Each Home carries its connection
 * summary from the one summary owner, so the list and the Home's page say the same thing.
 */
export function buildHomeCollection(input: Readonly<{
    servers: readonly ServerProfile[];
    groups: readonly ServerSelectionGroup[];
    activeServerId: string;
    activeGroupId: string | null;
    deviceDefaultServerId: string | null;
    authStatusByServerId: Readonly<Record<string, 'signedIn' | 'signedOut' | 'unknown'>>;
    homeConnectionSummaryByServerId: Readonly<Record<string, HomeConnectionSummary>>;
}>): HomeCollection {
    const rows = input.servers.map((profile): HomeCollectionRow => {
        const id = resolveServerProfileScopeId(profile);
        const current = areServerProfileIdentifiersEquivalent(id, input.activeServerId)
            || areServerProfileIdentifiersEquivalent(profile.id, input.activeServerId);
        const authStatus = input.authStatusByServerId[id] ?? input.authStatusByServerId[profile.id] ?? 'unknown';
        const summary = input.homeConnectionSummaryByServerId[id]
            ?? input.homeConnectionSummaryByServerId[profile.id]
            ?? resolveHomeTargetSummary({ authStatus });
        return {
            id,
            profile,
            title: resolveHomeDisplayLabel(profile, profile.id, input.activeServerId),
            serverUrl: profile.canonicalServerUrl ?? profile.serverUrl,
            current,
            deviceDefault: input.deviceDefaultServerId != null
                && areServerProfileIdentifiersEquivalent(id, input.deviceDefaultServerId),
            summary,
            statusKey: summary.statusKey,
            needsAttention: summary.kind === 'sign_in' || summary.kind === 'unavailable',
        };
    });
    const current = rows.filter((row) => row.current);
    const others = rows.filter((row) => !row.current);
    return {
        homes: [...current, ...others],
        groups: input.groups.map((group) => ({
            id: group.id,
            group,
            title: group.name,
            count: group.serverIds.length,
            current: input.activeGroupId === group.id,
        })),
    };
}

export function homeCollectionHref(homeId: string): string {
    return `${HOMES_COLLECTION_ROOT}/${encodeURIComponent(homeId)}`;
}

export function homeGroupCollectionHref(groupId: string): string {
    return `${HOMES_COLLECTION_ROOT}/groups/${encodeURIComponent(groupId)}`;
}

/**
 * The rail row the route selects: `device` (the Homes page: how this device reaches its Homes),
 * `homeDraft` (a Home being added), `home:<id>`, `groupDraft` (a group being made) or `group:<id>`.
 */
export function resolveSelectedHomeCollectionKey(pathname: string): string | null {
    const normalized = pathname.replace(/\/+$/, '');
    if (normalized === HOMES_COLLECTION_ROOT || normalized === HOMES_DEVICE_ROUTE) return 'device';
    if (normalized === HOMES_GROUP_NEW_ROUTE) return 'groupDraft';
    if (!normalized.startsWith(`${HOMES_COLLECTION_ROOT}/`)) return null;
    const segments = normalized.slice(HOMES_COLLECTION_ROOT.length + 1).split('/').map(decodeSegment);
    if (segments[0] === 'add' && segments.length === 1) return 'homeDraft';
    if (segments[0] === 'device' && segments.length === 1) return 'device';
    if (segments[0] === 'groups') return segments[1] ? `group:${segments[1]}` : null;
    return segments.length === 1 && segments[0] ? `home:${segments[0]}` : null;
}

function decodeSegment(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}
