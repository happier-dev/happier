import { z } from 'zod/mini';
import { DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_V1, DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_V1, DATABASE_PLUGIN_ID_V1, type DatabaseConnectionSharePrincipalV1 } from '@happier-dev/database-protocol';
import {
    DATABASE_CONNECTION_COLLECTION_ID_V1, DatabaseSourcePlacementResultV1Schema, isDatabaseQueryAnalyticsViewV1, openAnalyticsViewArtifact,
    SAVED_DATABASE_QUERY_COLLECTION_ID_V1, SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1, type SavedDatabaseQueryRefV1,
} from '@happier-dev/database-protocol/v1';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { DatabaseConnectionRefV1Schema } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import { PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1 } from '@happier-dev/protocol/plugins/data/collectionSharingActionIdsV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { createActivePluginCollectionClientForContractRef } from '@/sync/api/plugins/data/activePluginCollectionClient';
import { ensureAddressedPluginAccountAvailability, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { readShareGroupGuests, readSharePrincipalNames } from '../sharePrincipalNames';
import { sharePrincipalKey } from '../sharePrincipalPresentation';

/** A database chart reads through two other things, each shared on its own: its saved query and the query's connection. */
export type ChartSharePartName = 'query' | 'database';

type Part = Readonly<{
    ownerAccountId: string;
    own: boolean;
    /** What the presser calls it. Only for an own part. */
    name?: string;
    /** Set for somebody else's part, when their name can be read. */
    ownerName?: string;
    /** Whom the part's owner gave read access. Empty for somebody else's part: only its owner lists them. */
    grants: readonly PrincipalRefV1[];
}>;

export type ChartShareReading = Readonly<{
    savedQuery: SavedDatabaseQueryRefV1;
    query: Part;
    /** Null while somebody else's query doesn't say which database it reads. */
    database: (Part & Readonly<{
        connectionId: string;
        /** A file on a computer has no login that could be shared. */
        file: boolean;
        /** A read-only login exists, for the Teams in `grants`. */
        hasTeamLogin: boolean;
        /** The computer that makes the read-only login; null when the connection names none. */
        computer: Readonly<{ machineId: string; installationId: string }> | null;
    }>) | null;
}>;

type Operation = Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal?: AbortSignal }>;

const QueryRowSchema = z.object({ body: z.object({ label: z.string(), connectionRef: DatabaseConnectionRefV1Schema }) });
const ConnectionRowSchema = z.object({ label: z.string(), engine: z.string(), teamReadSecretRef: z.optional(z.unknown()) });

async function openDatabaseCollection(collectionId: string, { accountLifetime, signal }: Operation) {
    const admission = readPluginAccountAvailability(accountLifetime.scope)
        .readCurrentCollectionContract({ pluginId: DATABASE_PLUGIN_ID_V1, collectionId });
    if (admission.kind !== 'available') throw new Error('collection_unavailable');
    const collection = await createActivePluginCollectionClientForContractRef({ ref: admission.ref, accountLifetime, signal });
    if (collection.status !== 'ready') throw new Error('collection_unavailable');
    return { ref: admission.ref, client: collection.client };
}

/** The Home's answer for a row nobody shared with the presser. Any other refusal or a failed request is not an answer about the row. */
function saysNotShared(error: unknown): boolean {
    if (!isPluginError(error) || error.code !== 'collection_unavailable') return false;
    const { details } = error;
    return typeof details === 'object' && details !== null && 'outcome' in details && details.outcome === 'refused';
}

/** One row with what its owner already shared: null for a row that is gone, `value: null` for one the presser can't read. */
async function readPart(collectionId: string, ownerAccountId: string, rowId: string, operation: Operation) {
    const { accountLifetime, signal } = operation;
    const { client } = await openDatabaseCollection(collectionId, operation);
    if (ownerAccountId !== accountLifetime.scope.accountId) {
        const names = readSharePrincipalNames([{ kind: 'account', accountId: ownerAccountId }], accountLifetime.scope, signal);
        const value = await client.sharing.get({ ownerAccountId, rowId }, { signal }).then(row => row?.value ?? null, (error: unknown) => {
            if (saysNotShared(error)) return null;
            throw error;
        });
        const ownerName = (await names).get(sharePrincipalKey({ kind: 'account', accountId: ownerAccountId }));
        return { value, part: { ownerAccountId, own: false, grants: [], ...(ownerName ? { ownerName } : {}) } };
    }
    const stored = await client.get(rowId, { signal });
    if (stored.status !== 'ready') throw new Error('collection_unavailable');
    if (!stored.row) return null;
    const { grants } = await client.sharing.listGrants(rowId, { signal });
    return { value: stored.row.value, part: { ownerAccountId, own: true, grants: grants.map(grant => grant.principal) } };
}

/** The plugin owns which computer a connection belongs to; no answer means it has to be shared from its own page. */
async function readConnectionComputer(savedQuery: SavedDatabaseQueryRefV1, { accountLifetime, signal }: Operation) {
    const [{ executeCapturedScopeContributedAction }, { createFrontDoorActionExecute }] = await Promise.all([
        import('@/components/appShell/currentUiContext/contributedActionInvocation'),
        import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
    ]);
    const result = await executeCapturedScopeContributedAction({
        action: SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1, input: savedQuery, signal,
        context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: accountLifetime.scope.serverId, runtimeAccountId: accountLifetime.scope.accountId },
        requiredDangerLevel: 'safe',
    }, { execute: createFrontDoorActionExecute() }, accountLifetime);
    const placement = result.ok ? DatabaseSourcePlacementResultV1Schema.safeParse(result.result) : null;
    return placement?.success ? placement.data : null;
}

/** What a chart reads through and who has it. Null for a chart without a saved query, or whose query or database is gone. */
export async function readChartShareParts(artifactId: string, operation: Operation): Promise<ChartShareReading | null> {
    const { artifact } = await callWorkflowAction({
        actionId: 'artifact.get', input: { artifactId }, parseResult: ArtifactActionOutputSchemasV1['artifact.get'].parse, ...operation,
    });
    if (!artifact) return null;
    const view = openAnalyticsViewArtifact(artifact);
    if (!isDatabaseQueryAnalyticsViewV1(view)) return null;
    const { savedQuery } = view.source;
    await ensureAddressedPluginAccountAvailability(operation.accountLifetime, DATABASE_PLUGIN_ID_V1);
    const query = await readPart(SAVED_DATABASE_QUERY_COLLECTION_ID_V1, savedQuery.ownerAccountId, savedQuery.rowId, operation);
    if (!query) return null;
    if (query.value === null) return { savedQuery, query: query.part, database: null };
    const { connectionRef, label } = QueryRowSchema.parse(query.value).body;
    const named = (part: Part, name: string | undefined) => part.own && name?.trim() ? { ...part, name: name.trim() } : part;
    const connection = await readPart(DATABASE_CONNECTION_COLLECTION_ID_V1, connectionRef.ownerAccountId, connectionRef.connectionId, operation);
    if (!connection) return null;
    const row = connection.value === null ? null : ConnectionRowSchema.parse(connection.value);
    const file = row?.engine === 'sqlite';
    return { savedQuery, query: named(query.part, label), database: {
        ...named(connection.part, row?.label), connectionId: connectionRef.connectionId, file, hasTeamLogin: row?.teamReadSecretRef !== undefined,
        computer: connection.part.own && !file ? await readConnectionComputer(savedQuery, operation) : null,
    } };
}

function covers(grants: readonly PrincipalRefV1[], viewer: PrincipalRefV1, guests: ReadonlyMap<string, boolean | undefined>): boolean {
    const key = sharePrincipalKey(viewer);
    return grants.some(grant => sharePrincipalKey(grant) === key
        || (grant.kind === 'team' && viewer.kind === 'group' && grant.teamId === viewer.teamId && guests.get(key) === false));
}

export type ChartSharePartNeed = Readonly<{
    /** Who sees the chart and still can't read this part. */
    missing: readonly PrincipalRefV1[];
    /** Whom the presser can give it with one press. */
    shareable: readonly PrincipalRefV1[];
    /** Why the rest of `missing` isn't in `shareable`. */
    obstacle: 'owner' | 'file' | 'teamsOnly' | 'ownPage' | null;
    /** Who lost the chart in this window and still has this part. */
    stays: readonly PrincipalRefV1[];
}>;
export type ChartShareNeeds = Readonly<Record<ChartSharePartName, ChartSharePartNeed>>;

const NOTHING: ChartSharePartNeed = { missing: [], shareable: [], obstacle: null, stays: [] };

/** The one answer to "what do the people who see this chart still need": the line, the button and the press all take it from here. */
export function resolveChartShareNeeds(reading: ChartShareReading, viewers: readonly PrincipalRefV1[],
    removed: readonly PrincipalRefV1[] = [], guests: ReadonlyMap<string, boolean | undefined> = new Map()): ChartShareNeeds {
    const need = (part: Part, decide: (missing: readonly PrincipalRefV1[]) => Pick<ChartSharePartNeed, 'shareable' | 'obstacle'>): ChartSharePartNeed => {
        const missing = viewers.filter(viewer => !(viewer.kind === 'account' && viewer.accountId === part.ownerAccountId) && !covers(part.grants, viewer, guests));
        return {
            missing, ...(missing.length === 0 ? { shareable: [], obstacle: null } : decide(missing)),
            stays: removed.filter(principal => !covers(viewers, principal, guests) && covers(part.grants, principal, guests)),
        };
    };
    const { query, database } = reading;
    return {
        query: need(query, missing => query.own ? { shareable: missing, obstacle: null } : { shareable: [], obstacle: 'owner' }),
        database: !database ? NOTHING : need(database, missing => {
            if (database.file) return { shareable: [], obstacle: 'file' };
            if (!database.own) return { shareable: [], obstacle: 'owner' };
            // A login that reaches nobody yet, or a grant without one, is repaired where the connection is.
            if (!database.computer || database.hasTeamLogin !== database.grants.length > 0) return { shareable: [], obstacle: 'ownPage' };
            const shareable = missing.filter(viewer => viewer.kind !== 'account');
            return { shareable, obstacle: shareable.length < missing.length ? 'teamsOnly' : null };
        }),
    };
}

/** What kept one part from being shared: the failed Action result, or what was thrown. */
export type ChartShareFailures = Readonly<Partial<Record<ChartSharePartName, unknown>>>;

/** Another editor can point the chart, and its owner the query, at something else at any time. */
function readsThroughTheSame(shown: ChartShareReading, now: ChartShareReading): boolean {
    return shown.savedQuery.ownerAccountId === now.savedQuery.ownerAccountId && shown.savedQuery.rowId === now.savedQuery.rowId
        && shown.database?.ownerAccountId === now.database?.ownerAccountId && shown.database?.connectionId === now.database?.connectionId;
}

/**
 * Shares what is missing now of what the window named, each part through its own existing Action, the query first.
 * Each part is read again first: once the chart reads through something the person wasn't shown, nothing more is
 * shared. A part that fails leaves the other as it is, and a second press finds only the rest.
 */
export async function shareMissingChartParts(artifactId: string, shown: ChartShareReading, viewers: readonly PrincipalRefV1[],
    shownNeeds: ChartShareNeeds, operation: Operation): Promise<ChartShareFailures> {
    const { accountLifetime, signal } = operation;
    const readShown = async () => {
        const [now, guests] = await Promise.all([
            readChartShareParts(artifactId, operation), readShareGroupGuests(viewers, accountLifetime.scope, signal),
        ]);
        if (!now || !readsThroughTheSame(shown, now)) return null;
        const needs = resolveChartShareNeeds(now, viewers, [], guests);
        const shareable = (part: ChartSharePartName) => {
            const shownKeys = new Set(shownNeeds[part].shareable.map(sharePrincipalKey));
            return needs[part].shareable.filter(principal => shownKeys.has(sharePrincipalKey(principal)));
        };
        return { now, query: shareable('query'), database: shareable('database') };
    };
    const execute = scopedHomeActionExecutor(accountLifetime.scope);
    const failures: Partial<Record<ChartSharePartName, unknown>> = {};
    let current = await readShown();
    if (!current) return failures;
    if (current.query.length > 0) {
        try {
            const { rowId } = current.now.savedQuery;
            const { ref, client } = await openDatabaseCollection(SAVED_DATABASE_QUERY_COLLECTION_ID_V1, operation);
            for (const principal of current.query) {
                const stored = await client.get(rowId, { signal }, true);
                if (stored.status !== 'ready' || !stored.row) { failures.query = { errorCode: 'collection_unavailable' }; break; }
                const result = await execute(PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1.setGrant,
                    { collectionRef: ref, rowId, principal, accessLevel: 'view', expectedRevision: stored.row.revision, preserveHigherAccess: true },
                    { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal });
                if (!result.ok) { failures.query = result; break; }
            }
        } catch (error) { failures.query = error; }
        if (current.database.length === 0) return failures;
        try { current = await readShown(); } catch (error) { failures.database = error; return failures; }
    }
    const database = current?.now.database;
    if (current && database?.computer && current.database.length > 0) {
        try {
            const readers = new Map([...database.grants, ...current.database].flatMap(principal =>
                principal.kind === 'account' ? [] : [[sharePrincipalKey(principal), principal] as const]));
            const principals: DatabaseConnectionSharePrincipalV1[] = [...readers.values()];
            const audience = principals.every(principal => principal.kind === 'team')
                ? { teamGrants: principals.map(principal => principal.teamId) } : { principals };
            const result = await execute(ACTION_INVOKE_ACTION_ID_V1, {
                action: DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_V1,
                input: { target: { ownerAccountId: database.ownerAccountId, connectionId: database.connectionId },
                    id: DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_V1.secretId, purpose: DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_V1.purpose,
                    audience },
            }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal,
                externalActionTarget: { kind: 'machine', machineId: database.computer.machineId } });
            if (!result.ok) failures.database = result;
        } catch (error) { failures.database = error; }
    }
    return failures;
}
