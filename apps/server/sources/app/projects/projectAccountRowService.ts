import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
    PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1,
    PROJECT_ACCOUNT_ROW_DEFAULT_LIST_KINDS_V1,
    ProjectAccountRowChangeHintV1Schema,
    ProjectAccountRowMutationRequestV1Schema,
    assertProjectAccountRowContentForModeV1,
    assertProjectAccountRowPayloadBindingV1,
    buildProjectAccountRowPhysicalKeyV1,
    parseProjectAccountRowPhysicalKeyV1,
    type ProjectAccountRowContentV1,
    type ProjectAccountRowFailureV1,
    type ProjectAccountRowKeyV1,
    type ProjectAccountRowListRequestV1,
    type ProjectAccountRowListResponseV1,
    type ProjectAccountRowMutationRequestV1,
    type ProjectAccountRowMutationResponseV1,
    type ProjectAccountRowReadResponseV1,
    type ProjectAccountRowV1,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { markAccountChanged, markAccountChangesBatch } from '@/app/changes/markAccountChanged';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import {
    listReservedAccountScopedKvRowsInTx,
    mutateReservedAccountScopedKvRowsInTx,
    readReservedAccountScopedKvRowInSnapshot,
    readReservedAccountScopedKvRowsWithModeInTx,
    type ReservedAccountScopedKvRowDomain,
} from '@/app/kv/reservedAccountScopedKvRow';
import { inTx, transactionResult, type Tx } from '@/storage/inTx';
import { readUserKvMutationConflict } from '@/app/kv/kvMutate';
import { retireSessionProjectGrantsForRemovedRowsInTx } from '@/app/session/secretGrants/sessionProjectGrantRecord';
import { projectAccountRowFromStorage, projectAccountRowStorageDomain, readProjectAccountRowCiphertext } from './projectAccountRowStorage';

/** Publishes only the changed row identity/revision through the incumbent change stream. */
export async function markProjectAccountRowChangedInTx(tx: Tx, input: Readonly<{ accountId: string; key: ProjectAccountRowKeyV1; revision: number }>): ReturnType<typeof markAccountChanged> {
    return await markAccountChanged(tx, {
        accountId: input.accountId, kind: 'account', entityId: buildProjectAccountRowPhysicalKeyV1(input.key),
        hint: ProjectAccountRowChangeHintV1Schema.parse({ projectAccountRow: true, key: input.key, revision: input.revision }),
    });
}

/** Batches multi-row Project Account change publication into one canonical AccountChange batch. */
export async function markProjectAccountRowsChangedBatchInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; rows: readonly Readonly<{ key: ProjectAccountRowKeyV1; revision: number }>[] }>,
): Promise<void> {
    const published = input.rows.filter(row => row.key.kind !== 'project-keyword-lists');
    if (published.length === 0) return;
    await markAccountChangesBatch(tx, published.map(row => ({
        accountIds: [input.accountId],
        entityId: buildProjectAccountRowPhysicalKeyV1(row.key),
        hint: ProjectAccountRowChangeHintV1Schema.parse({ projectAccountRow: true, key: row.key, revision: row.revision }),
    })));
}

export async function readProjectAccountRowInTx(tx: Tx, input: Readonly<{ accountId: string; key: ProjectAccountRowKeyV1; includeAuthoringSession?: true }>): Promise<ProjectAccountRowReadResponseV1> {
    const result = await readReservedAccountScopedKvRowInSnapshot(tx, {
        accountId: input.accountId, physicalKey: buildProjectAccountRowPhysicalKeyV1(input.key), domain: projectAccountRowStorageDomain(input.key),
    });
    if (result.status !== 'present') return result;
    return { status: 'present', row: projectAccountRowFromStorage({ ...input, revision: result.revision, envelope: result.envelope }) };
}

type ProjectAccountRowListInput = Readonly<{ accountId: string }> & ProjectAccountRowListRequestV1;
type ProjectAccountRowListWithValidator = (ProjectAccountRowListResponseV1 & Readonly<{ validator?: string }>)
    | Readonly<{ status: 'not-modified'; validator: string }>;
const projectRowValidatorPrefix = 'W/"project-rows-v1-';

/** A complete selected census; selected invalid retained content refuses rather than disappearing. */
export function listProjectAccountRowsInTx(tx: Tx, input: ProjectAccountRowListInput): Promise<ProjectAccountRowListResponseV1>;
export function listProjectAccountRowsInTx(tx: Tx, input: ProjectAccountRowListInput, withValidator: true): Promise<ProjectAccountRowListWithValidator>;
export async function listProjectAccountRowsInTx(tx: Tx, input: ProjectAccountRowListInput, withValidator?: true): Promise<ProjectAccountRowListWithValidator> {
    const kinds: readonly ProjectAccountRowKeyV1['kind'][] = [...new Set(input.kinds ?? PROJECT_ACCOUNT_ROW_DEFAULT_LIST_KINDS_V1)];
    const physicalPrefixes = kinds.map(kind => {
        if (kind === 'relationship-graph') return buildProjectAccountRowPhysicalKeyV1({ kind });
        // One services row per Home: its key ends at the Home id.
        if (kind === 'services-organization') return input.serverId
            ? buildProjectAccountRowPhysicalKeyV1({ kind, serverId: input.serverId }) : `${PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1}services/`;
        const families = { 'workspace-ref': 'ref', 'project-session-defaults': 'session-defaults',
            'project-organization': 'organization', 'project-keyword-lists': 'keyword-lists' } as const;
        const family = families[kind];
        return `${PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1}${family}/${input.serverId ? `${encodeURIComponent(input.serverId)}/` : ''}`;
    });
    const result = await listReservedAccountScopedKvRowsInTx(tx, {
        accountId: input.accountId, physicalPrefix: PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1, domain: projectAccountRowStorageDomain(),
        physicalPrefixes,
        ...(withValidator ? { conditional: {
            ...(input.validator ? { current: input.validator } : {}),
            validator: (mode, revisions) => `${projectRowValidatorPrefix}${createHash('sha256').update(JSON.stringify([
                'row-revisions', input.accountId, [...kinds].sort(), input.serverId ?? null, input.includeAuthoringSession === true, mode,
                revisions.map(row => [row.key, row.version, row.id, row.updatedAt.getTime()]),
            ])).digest('hex')}"`,
            unchanged: (validator: string) => ({ status: 'not-modified' as const, validator }),
        } } : {}),
    });
    if (result.status !== 'listed') return result;
    const rows: ProjectAccountRowV1[] = [];
    for (const row of result.rows) {
        const key = parseProjectAccountRowPhysicalKeyV1(row.physicalKey);
        if (!key) return { status: 'invalid-stored-content' };
        if (key.kind !== 'workspace-ref' && row.envelope?.authoringSession) return { status: 'invalid-stored-content' };
        if (row.envelope?.t === 'plain') {
            try { assertProjectAccountRowPayloadBindingV1(key, row.envelope.v); }
            catch { return { status: 'invalid-stored-content' }; }
        }
        if (!kinds.includes(key.kind)) continue;
        if (input.serverId && key.kind !== 'relationship-graph' && key.serverId !== input.serverId) continue;
        rows.push(projectAccountRowFromStorage({ key, revision: row.revision, envelope: row.envelope,
            includeAuthoringSession: input.includeAuthoringSession }));
    }
    return { status: 'listed', rows, coverage: 'complete', ...(result.validator ? { validator: result.validator } : {}) };
}

class ProjectAccountRowTransactionAbort extends Error {
    constructor(readonly result: ProjectAccountRowFailureV1) { super(result.status); }
}
function abort(result: ProjectAccountRowFailureV1): never { throw new ProjectAccountRowTransactionAbort(result); }
type ReadyRow = Extract<ProjectAccountRowReadResponseV1, { status: 'present' | 'deleted' | 'absent' }>;
function revisionOf(row: ReadyRow): number { return row.status === 'present' ? row.row.revision : row.status === 'deleted' ? row.revision : -1; }
function plainRefAddress(content: ProjectAccountRowContentV1 | null) {
    if (content?.t !== 'plain' || !('rootPath' in content.v.value)) return null;
    return workspaceAddressFromRefV2(content.v.value);
}

/**
 * The Account's private semantic owner submits its admitted graph and reached-ref
 * census. The server enforces their revisions, representation and transaction;
 * E2EE root-change intent remains client-owned because the server cannot open it.
 */
export async function mutateProjectAccountRows(input: Readonly<{ accountId: string; request: ProjectAccountRowMutationRequestV1 }>): Promise<ProjectAccountRowMutationResponseV1> {
    const parsed = ProjectAccountRowMutationRequestV1Schema.safeParse(input.request);
    if (!parsed.success) return { status: 'invalid-request' };
    try {
        return await inTx(async tx => {
            const request = parsed.data;
            const removedWorkspaceKeys = request.mutations.flatMap(mutation => mutation.key.kind === 'workspace-ref' && mutation.content === null
                ? [buildProjectAccountRowPhysicalKeyV1(mutation.key)] : []);
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, removedWorkspaceKeys.length ? "serializing" : "content");
            if (fence.status === 'account_not_found') abort({ status: 'account-not-found' });
            if (fence.status === 'account_inconsistent') abort({ status: 'account-inconsistent', reason: fence.reason });
            const mode = fence.account.currentness.encryptionMode;
            const keys = new Set<string>();
            const keyByPhysical = new Map<string, ProjectAccountRowKeyV1>();
            const domainByPhysical = new Map<string, ReturnType<typeof projectAccountRowStorageDomain>>();
            const readItems: Array<{ physicalKey: string; domain: ReturnType<typeof projectAccountRowStorageDomain> }> = [];
            const registerReadKey = (key: ProjectAccountRowKeyV1) => {
                const identity = buildProjectAccountRowPhysicalKeyV1(key);
                if (!domainByPhysical.has(identity)) {
                    const domain = projectAccountRowStorageDomain(key);
                    domainByPhysical.set(identity, domain);
                    keyByPhysical.set(identity, key);
                    readItems.push({ physicalKey: identity, domain });
                }
                return identity;
            };
            for (const mutation of request.mutations) registerReadKey(mutation.key);
            for (const expected of request.expectedRefs) registerReadKey(expected.key);
            const preloaded = await readReservedAccountScopedKvRowsWithModeInTx(tx, {
                accountId: input.accountId,
                mode,
                items: readItems,
            });
            const current = new Map<string, ReadyRow>();
            const read = (key: ProjectAccountRowKeyV1): ReadyRow => {
                const identity = buildProjectAccountRowPhysicalKeyV1(key);
                const cached = current.get(identity);
                if (cached) return cached;
                const raw = preloaded.get(identity);
                if (!raw) throw new Error('Preloaded Project Account row missing');
                const row: ProjectAccountRowReadResponseV1 = raw.status === 'present'
                    ? { status: 'present', row: projectAccountRowFromStorage({ key, includeAuthoringSession: true, revision: raw.revision, envelope: raw.envelope }) }
                    : raw;
                if (row.status !== 'present' && row.status !== 'absent' && row.status !== 'deleted') abort(row);
                current.set(identity, row);
                return row;
            };
            const checkRevision = (key: ProjectAccountRowKeyV1, row: ReadyRow, expected: number | 'absent') => {
                if (revisionOf(row) !== (expected === 'absent' ? -1 : expected)) abort({ status: 'conflict', key, revision: revisionOf(row) });
            };
            let needsGraph = request.topologyChange;
            let hasGraph = false;
            for (const mutation of request.mutations) {
                const identity = buildProjectAccountRowPhysicalKeyV1(mutation.key);
                if (keys.has(identity)) abort({ status: 'invalid-request' });
                keys.add(identity);
                if (mutation.key.kind === 'relationship-graph') {
                    if (mutation.content === null) abort({ status: 'graph-deletion-forbidden' });
                    hasGraph = true;
                }
                if (mutation.content !== null) {
                    try { assertProjectAccountRowContentForModeV1(mutation.content, mode); }
                    catch { abort({ status: 'account-mode-mismatch' }); }
                    if (mutation.content.t === 'plain') {
                        try { assertProjectAccountRowPayloadBindingV1(mutation.key, mutation.content.v); }
                        catch { abort({ status: 'invalid-stored-content' }); }
                    }
                }
                const row = read(mutation.key);
                checkRevision(mutation.key, row, mutation.expectedRevision);
                if (mutation.key.kind === 'workspace-ref') {
                    const previous = row.status === 'present' ? plainRefAddress(row.row.content) : null;
                    const next = plainRefAddress(mutation.content);
                    if (mutation.content === null || row.status !== 'present' || (previous && next
                        && !isDeepStrictEqual(previous, next))) needsGraph = true;
                }
            }
            if (needsGraph && !hasGraph) abort({ status: 'graph-required' });
            for (const expected of request.expectedRefs) checkRevision(expected.key, read(expected.key), expected.expectedRevision);
            if (request.mutations.length === 0) {
                return transactionResult(() => ({ status: 'updated' as const, rows: [], cursor: 0 }));
            }
            const batchResult = await mutateReservedAccountScopedKvRowsInTx(tx, {
                accountId: input.accountId,
                fence,
                mutations: request.mutations.map(mutation => {
                    const physicalKey = buildProjectAccountRowPhysicalKeyV1(mutation.key);
                    const previous = current.get(physicalKey);
                    const authoringSession = previous?.status === 'present' ? previous.row.authoringSession : undefined;
                    return {
                        physicalKey,
                        expectedRevision: mutation.expectedRevision,
                        envelope: mutation.content === null ? null : {
                            ...mutation.content, ...(authoringSession ? { authoringSession } : {}),
                        },
                        domain: {
                            ...domainByPhysical.get(physicalKey)!,
                            readAccountScopedCiphertext: readProjectAccountRowCiphertext,
                        } as ReservedAccountScopedKvRowDomain<unknown, unknown>,
                    };
                }),
                markChanged: async ({ tx: changeTx, physicalKey, revision }) => {
                    const key = keyByPhysical.get(physicalKey)!;
                    // This Action-only record has no live projection. Preceding Apps cannot consume its hint.
                    return key.kind === 'project-keyword-lists' ? null
                        : markProjectAccountRowChangedInTx(changeTx, { accountId: input.accountId, key, revision });
                },
            });
            if (batchResult.status === 'conflict') {
                const conflictKey = keyByPhysical.get(batchResult.physicalKey) ?? parseProjectAccountRowPhysicalKeyV1(batchResult.physicalKey);
                if (!conflictKey) throw new Error('Project Account row conflict missing physical key');
                abort({ status: 'conflict', key: conflictKey, revision: batchResult.revision });
            }
            if (batchResult.status !== 'updated') abort(batchResult);
            await retireSessionProjectGrantsForRemovedRowsInTx(tx, input.accountId, removedWorkspaceKeys);
            const revisionByPhysical = new Map(batchResult.rows.map(row => [row.physicalKey, row.revision] as const));
            const rows: ProjectAccountRowV1[] = request.mutations.map(mutation => ({
                key: mutation.key,
                revision: revisionByPhysical.get(buildProjectAccountRowPhysicalKeyV1(mutation.key))!,
                content: mutation.content,
            }));
            return transactionResult(() => ({
                status: 'updated' as const,
                rows,
                cursor: batchResult.resolveResult().rows.reduce((cursor, row) => Math.max(cursor, row.cursor), 0),
            }));
        });
    } catch (error) {
        if (error instanceof ProjectAccountRowTransactionAbort) return error.result;
        const conflict = await readUserKvMutationConflict(error);
        if (conflict) {
            const key = parseProjectAccountRowPhysicalKeyV1(conflict.key);
            if (key) return { status: 'conflict', key, revision: conflict.version };
        }
        throw error;
    }
}
