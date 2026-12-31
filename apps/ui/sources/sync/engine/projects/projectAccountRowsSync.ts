import {
    ProjectAccountRowPayloadV1Schema, ProjectAccountOrganizationV1Schema, ProjectAccountWorkspaceRefV1Schema,
    buildProjectAccountRowPhysicalKeyV1, parseProjectAccountRowPhysicalKeyV1, isProjectAccountDemandOnlyRowKindV1,
    type ProjectAccountRowListRequestV1,
    type ProjectAccountRowListResponseV1, type ProjectAccountRowReadResponseV1,
    type ProjectAccountRowMutationRequestV1, type ProjectAccountRowMutationResponseV1,
    type ProjectAccountRowPayloadV1, type ProjectAccountRowV1, type ProjectAccountRowKeyV1,
    type ProjectAccountOrganizationV1, type ProjectAccountAuthoringSessionV1,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { assertProjectAccountSnapshotTransition, parseProjectAccountSnapshotV1, type ProjectAccountSnapshotV1 } from '@happier-dev/protocol/projects/projectAccountSnapshotV1';
import type { ProjectAccountRowCipherV1, ProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { isManagedWorkspaceRefV2, type WorkspaceAddressV1, type WorkspaceAddressV2, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ProjectRepositoryObservationV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { resolveWorkspaceRefByAddress, resolveWorkspaceRefById, resolveWorkspaceRefByScope, resolveWorkspaceRefRemoval, upsertWorkspaceRefByScope,
    workspaceRefResolutionContextV1, type WorkspaceRefAccountMutation, type WorkspaceRefAccountMutationResult } from '@/sync/domains/workspaces/workspaceRefs';
import { projectWorkspaceRefV1, resolveWorkspaceGroupingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { materializeWorkspaceSyncEndpointsV1, type WorkspaceSyncEndpointSelectionV1 } from '@happier-dev/protocol/workspaces/workspaceRefMaterializationV1';
import { randomUUID } from '@/platform/randomUUID';
import { areAccountSettingsJsonValuesEqual } from '@/sync/domains/settings/accountSettingsStructuralEquality';
import type { ProjectAccountRowsSnapshot, ProjectAccountRowsMaterialization } from '@/sync/store/domains/projectAccountRows';
import { NO_PINNED_ENVIRONMENTS } from '@/sync/domains/workspaces/projectAccountRows';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { isTransientConnectivityError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { projectKeywordListRowsV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { ProjectSessionDefaultsV1Schema, type ProjectSessionDefaultsV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';
import { replaceStoredSessionDefaultsV1 } from '@happier-dev/protocol/teams';

export type ProjectAccountRowsTransport = Readonly<{
    read(key: ProjectAccountRowKeyV1, options?: Readonly<{ signal?: AbortSignal }>): Promise<ProjectAccountRowReadResponseV1>;
    list(options?: Readonly<{ signal?: AbortSignal; validator?: string; selection?: Pick<ProjectAccountRowListRequestV1, 'kinds' | 'serverId'> }>): Promise<
        (ProjectAccountRowListResponseV1 & { validator?: string }) | { status: 'not-modified' }
    >;
    mutate(input: ProjectAccountRowMutationRequestV1, options?: Readonly<{ signal?: AbortSignal }>): Promise<ProjectAccountRowMutationResponseV1>;
}>;
type HandoffWorkspaceEndpointSelection = Required<Pick<WorkspaceSyncEndpointSelectionV1,
    'serverId' | 'sourceMachineId' | 'sourceRootPath' | 'sourceWorkspaceRefId' | 'targetMachineId' | 'targetRootPath' | 'targetWorkspaceRefId'>>;
type OpenedRow = Readonly<{ row: ProjectAccountRowV1; payload: ProjectAccountRowPayloadV1 | null }>;
function failure(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
function isOrganizationPayload(payload: ProjectAccountRowPayloadV1): payload is Extract<ProjectAccountRowPayloadV1, { key: { kind: 'project-organization' } }> {
    return payload.key.kind === 'project-organization';
}

/** One Account/Home-owned materialization of the reserved physical rows. */
export function createProjectAccountRowsSync(options: (Readonly<{
    cipher: ProjectAccountRowReaderV1;
    resolveWriteCipher(signal?: AbortSignal): Promise<ProjectAccountRowCipherV1>;
}> | Readonly<{ cipher: ProjectAccountRowCipherV1; resolveWriteCipher?: never }>) & Readonly<{
    scope: ServerAccountScope; transport: ProjectAccountRowsTransport;
    isCurrent(): boolean; apply(snapshot: ProjectAccountRowsSnapshot, source: 'census' | 'projection', materialization?: ProjectAccountRowsMaterialization): void;
    onCensusRevalidated?(): void;
    onRefreshFailure?(error: unknown): void;
    readRecency?(ref: WorkspaceRefV1): number | undefined;
    writeRecency?(ref: WorkspaceRefV1, timestamp: number): Promise<void>;
    readLegacyLabel?(key: string): string | undefined;
    retireLegacyLabel?(key: string, label: string): Promise<void>;
}>) {
    let opened = new Map<string, OpenedRow>();
    // Last disclosed snapshot once a census admitted the topology; exact change hints keep it current.
    let held: ProjectAccountRowsSnapshot | null = null;
    let censused = false;
    const materializationWaiters = new Set<(error?: unknown, physicalKey?: string) => void>();
    function notifyMaterialization(error?: unknown, physicalKey?: string) {
        for (const waiter of materializationWaiters) waiter(error, physicalKey);
    }
    function disclose(snapshot: ProjectAccountRowsSnapshot, source: 'census' | 'projection', materialization?: ProjectAccountRowsMaterialization) {
        held = snapshot; if (source === 'census') censused = true;
        options.apply(snapshot, source, materialization);
    }
    let censusValidator: string | undefined;
    let refreshInFlight: { controller: AbortController; task: Promise<ProjectAccountRowsSnapshot> } | null = null;
    let readRecency = options.readRecency;
    function assertCurrent() { if (!options.isCurrent()) throw failure('project_account_scope_retired'); }
    function project(rows: Iterable<OpenedRow>): ProjectAccountRowsSnapshot {
        const workspaceRefs: WorkspaceRefV1[] = [];
        const relationships: ProjectAccountRowsSnapshot['relationships'][number][] = [];
        const organizations: ProjectAccountRowsSnapshot['organizations'][number][] = [];
        const revisionsByPhysicalKey: Record<string, number> = {};
        const authoringSessionsByPhysicalKey: Record<string, ProjectAccountAuthoringSessionV1> = {};
        let pinnedEnvironmentIds: readonly string[] = NO_PINNED_ENVIRONMENTS;
        for (const { row, payload } of rows) {
            const identity = buildProjectAccountRowPhysicalKeyV1(row.key);
            if (identity in revisionsByPhysicalKey) throw failure('project_account_duplicate_row');
            revisionsByPhysicalKey[identity] = row.revision;
            if (!payload) {
                if (row.key.kind === 'relationship-graph') throw failure('project_account_graph_deleted');
                continue;
            }
            if (payload.key.kind === 'workspace-ref' && 'id' in payload.value) {
                if (row.authoringSession) authoringSessionsByPhysicalKey[identity] = row.authoringSession;
                const recent = readRecency?.(payload.value);
                workspaceRefs.push(recent === undefined ? payload.value : { ...payload.value, lastOpenedAtMs: recent });
            } else if (payload.key.kind === 'relationship-graph' && 'relationships' in payload.value) relationships.push(...payload.value.relationships);
            else if (isOrganizationPayload(payload)) {
                organizations.push({ key: payload.key, revision: row.revision, value: payload.value });
            } else if (payload.key.kind === 'services-organization' && 'pinnedEnvironmentIds' in payload.value) {
                // The opened payload is reused while its content is unchanged, so the pins keep their identity.
                pinnedEnvironmentIds = payload.value.pinnedEnvironmentIds;
            } else throw failure('project_account_row_invalid');
        }
        const snapshot = parseProjectAccountSnapshotV1({ workspaceRefs, relationships });
        return { ...snapshot, scope: options.scope, status: 'ready', coverage: 'complete', organizations, pinnedEnvironmentIds, revisionsByPhysicalKey, authoringSessionsByPhysicalKey };
    }
    function openContent(key: ProjectAccountRowKeyV1, content: ProjectAccountRowV1['content'], prior?: OpenedRow,
        reader: ProjectAccountRowReaderV1 = options.cipher) {
        if (content === null) return null;
        if (prior && areAccountSettingsJsonValuesEqual(prior.row.content, content)) return prior.payload;
        return reader.open(key, content);
    }
    function observe(rows: readonly ProjectAccountRowV1[], source: 'census' | 'projection' = 'projection',
        materialization?: ProjectAccountRowsMaterialization, reader?: ProjectAccountRowReaderV1,
        preopened?: ReadonlyMap<ProjectAccountRowV1, ProjectAccountRowPayloadV1>): ProjectAccountRowsSnapshot {
        assertCurrent();
        const merged = new Map(opened);
        for (const key of materialization?.absentPhysicalKeys ?? []) merged.delete(key);
        const seen = new Set<string>();
        for (const row of rows) {
            const key = buildProjectAccountRowPhysicalKeyV1(row.key);
            if (seen.has(key)) throw failure('project_account_duplicate_row');
            seen.add(key);
            const prior = merged.get(key);
            if (!prior || row.revision >= prior.row.revision) {
                const payload = preopened?.get(row) ?? openContent(row.key, row.content, prior, reader);
                // Legacy-shaped structural acknowledgements omit this server-owned leaf.
                // The relation changes only through its record operation, or checkout deletion.
                const authoringSession = row.content !== null ? row.authoringSession ?? prior?.row.authoringSession : undefined;
                merged.set(key, { row: authoringSession ? { ...row, authoringSession } : row, payload });
            }
        }
        const snapshot = project(merged.values()); // Validate the complete admitted topology before disclosing any row.
        assertCurrent(); opened = merged; disclose(snapshot, source, materialization);
        if (source === 'census') notifyMaterialization();
        else {
            for (const key of seen) notifyMaterialization(undefined, key);
            for (const key of materialization?.absentPhysicalKeys ?? []) notifyMaterialization(undefined, key);
        }
        return snapshot;
    }
    async function observeStored(rows: readonly ProjectAccountRowV1[], source: 'census' | 'projection',
        signal?: AbortSignal, materialization?: ProjectAccountRowsMaterialization): Promise<ProjectAccountRowsSnapshot> {
        if (!options.cipher.openStoredRows) return observe(rows, source, materialization);
        const pending = rows.flatMap(row => {
            const prior = rowFor(row.key);
            return row.content === null || (prior && (prior.row.revision > row.revision
                || areAccountSettingsJsonValuesEqual(prior.row.content, row.content))) ? [] : [{ row, key: row.key, content: row.content }];
        });
        if (pending.length === 0) return observe(rows, source, materialization);
        const absences = materialization?.absentPhysicalKeys.map(key => ({ key, prior: opened.get(key) }));
        const payloads = await options.cipher.openStoredRows(pending);
        assertCurrent(); signal?.throwIfAborted();
        return observe(rows, source, materialization && absences ? {
            ...materialization, absentPhysicalKeys: absences.filter(absence => opened.get(absence.key) === absence.prior).map(absence => absence.key),
        } : materialization, undefined, new Map(pending.map(({ row }, index) => [row, payloads[index]!] as const)));
    }
    async function refresh(signal?: AbortSignal, { fresh = false }: { fresh?: boolean } = {}): Promise<ProjectAccountRowsSnapshot> {
        signal?.throwIfAborted();
        assertCurrent();
        const older = refreshInFlight;
        if (older && !fresh) return await older.task;
        const controller = new AbortController();
        const cancellation = mergeAbortSignals([controller.signal, signal]);
        const task = Promise.resolve().then(async () => {
            cancellation.signal.throwIfAborted();
            const result = await options.transport.list({ signal: cancellation.signal, validator: censusValidator });
            assertCurrent(); cancellation.signal.throwIfAborted();
            if (result.status === 'not-modified' && held && censusValidator) {
                options.onCensusRevalidated?.();
                notifyMaterialization();
                return held;
            }
            if (result.status !== 'listed') throw failure(`project_account_rows_${result.status}`);
            const snapshot = await observeStored(result.rows, 'census', cancellation.signal);
            censusValidator = result.validator;
            return snapshot;
        });
        refreshInFlight = { controller, task };
        // A pre-base census cannot prove a reconnect checkpoint. Stop its read
        // and withhold publication even if the transport still returns a body.
        older?.controller.abort();
        try { return await task; }
        catch (error: unknown) {
            if (controller.signal.aborted) throw error;
            // A transient read leaves the same admitted census in place. Its validator
            // stays usable until a successful replacement or authoritative failure.
            if (!isTransientConnectivityError(error)) censusValidator = undefined;
            notifyMaterialization(error);
            if (options.isCurrent()) options.onRefreshFailure?.(error);
            throw error;
        } finally {
            cancellation.dispose();
            if (refreshInFlight?.task === task) refreshInFlight = null;
        }
    }
    /** Read the hint-maintained rows, or take one census if the caller needs to confirm a cached miss. */
    async function read(signal?: AbortSignal, acceptHeld?: (snapshot: ProjectAccountRowsSnapshot) => boolean): Promise<ProjectAccountRowsSnapshot> {
        signal?.throwIfAborted(); assertCurrent();
        return censused && held && (!acceptHeld || acceptHeld(held)) ? held : await refresh(signal);
    }
    /** An Open ACK commits a ref; its existing change hint completes the app's materialization. */
    async function waitForWorkspaceRef(address: WorkspaceAddressV2, signal?: AbortSignal): Promise<WorkspaceRefV1> {
        await read(signal);
        signal?.throwIfAborted(); assertCurrent();
        const key = { kind: 'workspace-ref' as const, serverId: address.serverId, id: address.workspaceId };
        const physicalKey = buildProjectAccountRowPhysicalKeyV1(key);
        return await new Promise<WorkspaceRefV1>((resolve, reject) => {
            const finish = (error?: unknown, ref?: WorkspaceRefV1) => {
                materializationWaiters.delete(observeMaterialization);
                signal?.removeEventListener('abort', abort);
                if (error !== undefined) reject(error); else resolve(ref!);
            };
            const abort = () => finish(signal?.reason ?? failure('cancelled'));
            const observeMaterialization = (error?: unknown, changedKey?: string) => {
                if (changedKey !== undefined && changedKey !== physicalKey) return;
                try {
                    assertCurrent(); signal?.throwIfAborted();
                    if (error !== undefined) { finish(error); return; }
                    const resolved = resolveWorkspaceRefByAddress(held?.workspaceRefs ?? [], address);
                    if (resolved.kind === 'resolved') { finish(undefined, resolved.ref); return; }
                    if (changedKey === physicalKey || rowFor(key)?.row.content === null)
                        finish(failure('workspace_ref_not_found'));
                } catch (error: unknown) { finish(error); }
            };
            materializationWaiters.add(observeMaterialization);
            signal?.addEventListener('abort', abort, { once: true });
            observeMaterialization();
            if (!materializationWaiters.has(observeMaterialization)) return;
            // The Open producer commits the row before returning its ACK, but its pushed hint
            // can remain queued behind reconnect resume. Recover the committed row through
            // the existing exact-read owner; an absent or unavailable read retains the normal
            // pushed materialization waiter registered above.
            void options.transport.read(key, { signal }).then(async committed => {
                if (committed.status !== 'present') return;
                try {
                    await observeStored([committed.row], 'projection', signal);
                    const resolved = resolveWorkspaceRefByAddress(held?.workspaceRefs ?? [], address);
                    if (resolved.kind === 'resolved') finish(undefined, resolved.ref);
                } catch (error: unknown) {
                    finish(error);
                }
            }, () => {
                // The pushed materialization remains the recovery path for transient reads.
            });
        });
    }
    /** Exact change hints patch the admitted census; failed keys never become checkpoint proof. */
    async function refreshKeys(physicalKeys: readonly string[], signal?: AbortSignal): Promise<ReadonlySet<string>> {
        assertCurrent(); signal?.throwIfAborted();
        const results = await Promise.allSettled([...new Set(physicalKeys)].map(async physicalKey => {
            try {
                const key = parseProjectAccountRowPhysicalKeyV1(physicalKey);
                if (!key) throw failure('project_account_row_invalid');
                // Demanded defaults readers consume the same hint independently; the census never opens their bodies.
                if (isProjectAccountDemandOnlyRowKindV1(key.kind)) return { physicalKey, demandOnly: true as const };
                const result = await options.transport.read(key, { signal });
                if (result.status === 'present') return { physicalKey, row: result.row };
                if (result.status === 'deleted') return { physicalKey, row: { key, revision: result.revision, content: null } };
                if (result.status === 'absent') return { physicalKey, row: null };
                throw failure(`project_account_rows_${result.status}`);
            } catch (error: unknown) {
                notifyMaterialization(error, physicalKey);
                throw error;
            }
        }));
        assertCurrent(); signal?.throwIfAborted();
        const completed = new Set<string>();
        const rows: ProjectAccountRowV1[] = [];
        const absentPhysicalKeys: string[] = [];
        let failed = false;
        for (const result of results) {
            if (result.status === 'rejected') {
                failed = true;
                options.onRefreshFailure?.(result.reason);
            } else {
                completed.add(result.value.physicalKey);
                if ('demandOnly' in result.value) continue;
                if (result.value.row) rows.push(result.value.row);
                else absentPhysicalKeys.push(result.value.physicalKey);
            }
        }
        // An auth/mode failure can retire the owner through its existing failure callback.
        assertCurrent();
        if (rows.length === 0 && absentPhysicalKeys.length === 0) return completed;
        try {
            await observeStored(rows, 'projection', signal, { absentPhysicalKeys, refreshSucceeded: !failed });
        } catch (error: unknown) {
            notifyMaterialization(error);
            if (options.isCurrent()) options.onRefreshFailure?.(error);
            throw error;
        }
        return completed;
    }
    function rowFor(key: ProjectAccountRowKeyV1) { return opened.get(buildProjectAccountRowPhysicalKeyV1(key)); }
    type Mutation = Readonly<{ key: ProjectAccountRowKeyV1; expectedRevision: number | 'absent'; payload: ProjectAccountRowPayloadV1 | null }>;
    type OpenedRequest = Omit<ProjectAccountRowMutationRequestV1, 'mutations'> & { mutations: Mutation[] };
    function mutation(payload: ProjectAccountRowPayloadV1 | null, key: ProjectAccountRowKeyV1,
        expectedRevision: number | 'absent' = rowFor(key)?.row.revision ?? 'absent') {
        return { key, expectedRevision, payload };
    }
    async function sealRequest(request: OpenedRequest, signal?: AbortSignal) {
        const cipher = request.mutations.some(intent => intent.payload !== null)
            ? options.resolveWriteCipher ? await options.resolveWriteCipher(signal) : options.cipher
            : undefined;
        assertCurrent(); signal?.throwIfAborted();
        const sealed: ProjectAccountRowMutationRequestV1 = { ...request, mutations: request.mutations.map(({ key, expectedRevision, payload }) => ({
            key, expectedRevision, content: payload === null ? null : cipher!.seal(ProjectAccountRowPayloadV1Schema.parse(payload)),
        })) };
        return { request: sealed, cipher };
    }
    function assertAcknowledgement(request: ProjectAccountRowMutationRequestV1, result: Extract<ProjectAccountRowMutationResponseV1, { status: 'updated' }>) {
        if (result.rows.length !== request.mutations.length) throw failure('project_account_row_acknowledgement_invalid');
        const acknowledgedByPhysicalKey = new Map<string, ProjectAccountRowV1>();
        for (const row of result.rows) {
            const physicalKey = buildProjectAccountRowPhysicalKeyV1(row.key);
            if (acknowledgedByPhysicalKey.has(physicalKey)) throw failure('project_account_row_acknowledgement_invalid');
            acknowledgedByPhysicalKey.set(physicalKey, row);
        }
        for (const intent of request.mutations) {
            const acknowledged = acknowledgedByPhysicalKey.get(buildProjectAccountRowPhysicalKeyV1(intent.key));
            if (!acknowledged || acknowledged.revision !== (intent.expectedRevision === 'absent' ? 0 : intent.expectedRevision + 1)
                || !areAccountSettingsJsonValuesEqual(acknowledged.content, intent.content)) throw failure('project_account_row_acknowledgement_invalid');
        }
    }
    async function commit(openedRequest: OpenedRequest, signal?: AbortSignal): Promise<'updated' | 'conflict'> {
        const { request, cipher } = await sealRequest(openedRequest, signal);
        const result = await options.transport.mutate(request, { signal }); assertCurrent();
        if (result.status === 'conflict') return 'conflict';
        if (result.status !== 'updated') throw failure(`project_account_rows_${result.status}`);
        assertAcknowledgement(request, result);
        observe(result.rows, 'projection', undefined, cipher);
        return 'updated';
    }
    /** Action demand reads open only the selected private row. Hints maintain the inventory projection. */
    async function readSelectedRow(key: Extract<ProjectAccountRowKeyV1, { serverId: string }>, signal?: AbortSignal) {
        if (!areServerProfileIdentifiersEquivalent(key.serverId, options.scope.serverId)) throw failure('project_account_scope_mismatch');
        assertCurrent(); signal?.throwIfAborted();
        const result = await options.transport.read(key, { signal });
        assertCurrent(); signal?.throwIfAborted();
        if (result.status === 'absent') return null;
        if (result.status === 'deleted') return { revision: result.revision, payload: null };
        if (result.status !== 'present') throw failure(`project_account_rows_${result.status}`);
        const content = result.row.content;
        const prior = rowFor(key);
        const payload = options.cipher.openStoredRows && content !== null
            && (!prior || !areAccountSettingsJsonValuesEqual(prior.row.content, content))
            ? (await options.cipher.openStoredRows([{ key, content }]))[0]!
            : openContent(key, content, prior);
        assertCurrent(); signal?.throwIfAborted();
        return { revision: result.row.revision, payload };
    }
    async function readWorkspaceRef(address: WorkspaceAddressV2, signal?: AbortSignal): Promise<WorkspaceRefV1 | null> {
        const row = await readSelectedRow({ kind: 'workspace-ref', serverId: address.serverId, id: address.workspaceId }, signal);
        const payload = row?.payload;
        if (payload?.key.kind !== 'workspace-ref' || !('id' in payload.value)) return null;
        const resolved = resolveWorkspaceRefByAddress([payload.value], address);
        return resolved.kind === 'resolved' ? resolved.ref : null;
    }
    async function readKeywordLists(signal?: AbortSignal) {
        assertCurrent(); signal?.throwIfAborted();
        const result = await options.transport.list({ signal, selection: { kinds: ['project-keyword-lists'] } });
        assertCurrent(); signal?.throwIfAborted();
        if (result.status !== 'listed') throw failure(`project_account_rows_${result.status}`);
        const rows = result.rows.flatMap(row => row.content === null ? [] : [{ ...row, content: row.content }]);
        const openedRows = options.cipher.openStoredRows
            ? await options.cipher.openStoredRows(rows)
            : rows.map(row => openContent(row.key, row.content, rowFor(row.key)));
        assertCurrent(); signal?.throwIfAborted();
        return projectKeywordListRowsV1(rows.map((row, index) => ({ revision: row.revision, payload: openedRows[index]! })));
    }
    async function readSessionDefaults(project: Readonly<{ serverId: string; projectKey: string }>, signal?: AbortSignal) {
        const row = await readSelectedRow({ kind: 'project-session-defaults', ...project }, signal);
        if (!row) return null;
        return { revision: row.revision, defaults: row.payload ? ProjectSessionDefaultsV1Schema.parse(row.payload.value) : null };
    }
    /** Use the opened revision for compatibility and the caller's selected revision for CAS. */
    async function mutateSessionDefaults(input: Readonly<{
        serverId: string; projectKey: string; expectedRevision: number | 'absent'; defaults: ProjectSessionDefaultsV1 | null; signal?: AbortSignal;
    }>) {
        if (!areServerProfileIdentifiersEquivalent(input.serverId, options.scope.serverId)) throw failure('project_account_scope_mismatch');
        assertCurrent(); input.signal?.throwIfAborted();
        const key = { kind: 'project-session-defaults' as const, serverId: input.serverId, projectKey: input.projectKey };
        const admitted = input.defaults === null ? null : ProjectSessionDefaultsV1Schema.parse(input.defaults);
        const previous = input.expectedRevision === 'absent' || admitted?.settings !== undefined
            ? null : await readSelectedRow(key, input.signal);
        if (previous && previous.revision !== input.expectedRevision) {
            return { status: 'conflict' as const, revision: previous.revision };
        }
        const retained = replaceStoredSessionDefaultsV1(previous?.payload?.value, admitted, ProjectSessionDefaultsV1Schema.shape);
        const value = retained === null ? null : ProjectSessionDefaultsV1Schema.parse(retained);
        const { request } = await sealRequest({
            mutations: [mutation(value === null ? null : { key, value }, key, input.expectedRevision)],
            expectedRefs: [], topologyChange: false,
        }, input.signal);
        const result = await options.transport.mutate(request, { signal: input.signal });
        if (result.status === 'conflict') return { status: 'conflict' as const, revision: result.revision };
        if (result.status !== 'updated') throw failure(`project_account_rows_${result.status}`);
        assertAcknowledgement(request, result);
        // The verified ACK is the captured write's receipt even if navigation retired this owner.
        return { status: 'updated' as const, revision: result.rows[0]!.revision, value };
    }
    async function mutateKeywordLists(input: Readonly<{
        serverId: string; projectKey: string; expectedRevision: number | 'absent'; keywordListIds: string[]; signal?: AbortSignal;
    }>) {
        if (!areServerProfileIdentifiersEquivalent(input.serverId, options.scope.serverId)) throw failure('project_account_scope_mismatch');
        const key = { kind: 'project-keyword-lists' as const, serverId: input.serverId, projectKey: input.projectKey };
        const { request } = await sealRequest({
            mutations: [mutation({ key, value: { keywordListIds: input.keywordListIds } }, key, input.expectedRevision)],
            expectedRefs: [], topologyChange: false,
        }, input.signal);
        const result = await options.transport.mutate(request, { signal: input.signal });
        if (result.status === 'conflict') return { status: 'conflict' as const, revision: result.revision };
        if (result.status !== 'updated') throw failure(`project_account_rows_${result.status}`);
        assertAcknowledgement(request, result);
        return { status: 'updated' as const, revision: result.rows[0]!.revision };
    }
    async function readOrganizationRow(project: Readonly<{ serverId: string; projectKey: string }>, signal?: AbortSignal) {
        const key = { kind: 'project-organization' as const, serverId: project.serverId, projectKey: project.projectKey };
        const row = await readSelectedRow(key, signal);
        const payload = row?.payload;
        return { key, row, organization: payload && isOrganizationPayload(payload) ? payload.value : {} };
    }

    /** Functional intents use the fresh row; explicit caller revisions never retry a stale decision. */
    async function mutateOrganizationAtRevision(input: Readonly<{
        serverId: string; projectKey: string; expectedRevision?: number | 'absent'; signal?: AbortSignal;
        mutate(value: ProjectAccountOrganizationV1): ProjectAccountOrganizationV1 | Promise<ProjectAccountOrganizationV1>;
    }>) {
        const { key, row: previous, organization: before } = await readOrganizationRow(input, input.signal);
        const observed = previous?.revision ?? 'absent';
        if (input.expectedRevision !== undefined && observed !== input.expectedRevision) return { status: 'conflict' as const, revision: observed === 'absent' ? -1 : observed };
        const value = ProjectAccountOrganizationV1Schema.parse(await input.mutate(before));
        assertCurrent(); input.signal?.throwIfAborted();
        if (previous?.payload && areAccountSettingsJsonValuesEqual(before, value)) {
            return { status: 'updated' as const, revision: previous.revision, value: before };
        }
        const { request, cipher } = await sealRequest({
            mutations: [mutation({ key, value }, key, observed)], expectedRefs: [], topologyChange: false,
        }, input.signal);
        const result = await options.transport.mutate(request, { signal: input.signal });
        if (result.status === 'conflict') return { status: 'conflict' as const, revision: result.revision };
        if (result.status !== 'updated') throw failure(`project_account_rows_${result.status}`);
        assertAcknowledgement(request, result);
        const row = result.rows.find(row => buildProjectAccountRowPhysicalKeyV1(row.key) === buildProjectAccountRowPhysicalKeyV1(key));
        if (!row?.content) throw failure('project_account_row_acknowledgement_invalid');
        // The acknowledgement matches the exact locally sealed intent above. Its
        // parsed value is also the receipt when a newer projection already won.
        // An accepted effect receipt remains true after navigation; only the current Home gets its projection.
        if (options.isCurrent()) {
            observe(result.rows, 'projection', undefined, cipher);
        }
        return { status: 'updated' as const, revision: row.revision, value };
    }
    async function mutateWorkspaceMetadata(input: Readonly<{
        serverId: string; workspaceId: string; label?: string | null; pinned?: boolean; projectKey?: string; signal?: AbortSignal;
    }>) {
        if (!areServerProfileIdentifiersEquivalent(input.serverId, options.scope.serverId)) throw failure('project_account_scope_mismatch');
        while (true) {
            const before = await refresh(input.signal);
            const resolved = resolveWorkspaceRefById(before.workspaceRefs, input.workspaceId, input.serverId);
            if (resolved.kind !== 'resolved') throw failure(`workspace_ref_${resolved.kind}`);
            const ref = resolved.ref;
            const key = { kind: 'workspace-ref' as const, serverId: ref.serverId, id: ref.id };
            // The person's grouping (owner 11-08): the one owner decides the explicit key; nothing else is rewritten.
            const grouping = input.projectKey === undefined ? null
                : resolveWorkspaceGroupingV1(before.workspaceRefs, ref, input.projectKey, workspaceRefResolutionContextV1());
            if (grouping && !grouping.ok) throw failure(grouping.code);
            const labeled = input.label === undefined ? ref : { ...ref, label: input.label?.trim() || null };
            const nextRef = grouping ? { ...labeled, projectKey: grouping.projectKey } : labeled;
            const organizationKey = { kind: 'project-organization' as const, ...projectWorkspaceRefV1(nextRef) };
            const previous = rowFor(organizationKey)?.payload;
            const organization = previous && isOrganizationPayload(previous) ? previous.value : {};
            const nextOrganization = input.pinned === undefined ? organization : { ...organization, pinned: input.pinned };
            const request: OpenedRequest = { mutations: [], expectedRefs: [], topologyChange: false };
            if (nextRef.label !== ref.label || nextRef.projectKey !== ref.projectKey) {
                const { lastOpenedAtMs: _recency, ...structural } = nextRef;
                request.mutations.push(mutation({ key, value: ProjectAccountWorkspaceRefV1Schema.parse(structural) }, key));
            }
            if (!areAccountSettingsJsonValuesEqual(organization, nextOrganization)) {
                request.mutations.push(mutation({ key: organizationKey, value: ProjectAccountOrganizationV1Schema.parse(nextOrganization) }, organizationKey));
            }
            if (request.mutations.length === 0) return { workspaceRef: nextRef, organization: nextOrganization };
            assertProjectAccountSnapshotTransition(before, { ...before, workspaceRefs: before.workspaceRefs.map(item => item === ref ? nextRef : item) });
            input.signal?.throwIfAborted();
            if (await commit(request, input.signal) === 'conflict') continue;
            return { workspaceRef: nextRef, organization: nextOrganization };
        }
    }
    /** Pin or unpin a service on this Home: its one Services organization row, newest pin first; a no-op writes nothing. */
    async function setEnvironmentPinned(input: Readonly<{ serverId: string; environmentId: string; pinned: boolean; signal?: AbortSignal }>) {
        if (!areServerProfileIdentifiersEquivalent(input.serverId, options.scope.serverId)) throw failure('project_account_scope_mismatch');
        const key = { kind: 'services-organization' as const, serverId: options.scope.serverId };
        while (true) {
            await refresh(input.signal);
            const payload = rowFor(key)?.payload;
            const before = payload && 'pinnedEnvironmentIds' in payload.value ? payload.value.pinnedEnvironmentIds : NO_PINNED_ENVIRONMENTS;
            if (before.includes(input.environmentId) === input.pinned) return { pinnedEnvironmentIds: before };
            const next = input.pinned ? [input.environmentId, ...before] : before.filter(id => id !== input.environmentId);
            const request = { mutations: [mutation({ key, value: { pinnedEnvironmentIds: next } }, key)], expectedRefs: [], topologyChange: false } satisfies OpenedRequest;
            if (await commit(request, input.signal) === 'conflict') continue;
            return { pinnedEnvironmentIds: next };
        }
    }
    /** Accepted Source/SCM observations patch only the exact checkout already owned by this Account. */
    async function recordWorkspaceFacts(
        address: WorkspaceAddressV2, facts: Pick<WorkspaceRefV1, 'source' | 'repositoryIdentity'> & Readonly<{
            repositoryObservation?: ProjectRepositoryObservationV1;
        }>, signal?: AbortSignal,
    ): Promise<Readonly<{ ok: true; workspaceRefId: string }> | Extract<WorkspaceRefAccountMutationResult, { ok: false }>> {
        if (!areServerProfileIdentifiersEquivalent(address.serverId, options.scope.serverId)) throw failure('project_account_scope_mismatch');
        while (true) {
            const before = await refresh(signal);
            const resolved = resolveWorkspaceRefByAddress(before.workspaceRefs, address);
            if (resolved.kind === 'missing') return { ok: false, code: 'workspace_ref_not_found' };
            if (resolved.kind === 'ambiguous') return { ok: false, code: 'workspace_ref_ambiguous' };
            if (resolved.kind === 'invalid') return { ok: false, code: 'workspace_ref_invalid' };
            const existing = resolved.ref;
            const { repositoryObservation, ...identityFacts } = facts;
            let acceptedFacts: Pick<WorkspaceRefV1, 'source' | 'repositoryIdentity' | 'repositoryObservation'> = identityFacts;
            if (repositoryObservation) {
                if (!existing.source) return { ok: true, workspaceRefId: existing.id };
                const previous = existing.repositoryObservation;
                const sameSource = previous?.source.sourceId === existing.source.sourceId && previous.source.revision === existing.source.revision;
                if (sameSource && (repositoryObservation.coverage === 'partial' || previous.observedAtMs >= repositoryObservation.observedAtMs)) {
                    return { ok: true, workspaceRefId: existing.id };
                }
                acceptedFacts = { ...identityFacts, repositoryObservation: { ...repositoryObservation, source: existing.source } };
            }
            // Navigation never overwrites a retained identity. A new ordinary SCM
            // observation can fill a missing one; changed-identity decisions stay upstream.
            if (facts.repositoryIdentity && existing.repositoryIdentity) return { ok: true, workspaceRefId: existing.id };
            const { lastOpenedAtMs: _recency, ...accepted } = existing;
            const structural = ProjectAccountWorkspaceRefV1Schema.parse({ ...accepted, ...acceptedFacts });
            if (areAccountSettingsJsonValuesEqual(accepted, structural)) return { ok: true, workspaceRefId: existing.id };
            assertProjectAccountSnapshotTransition(before, { ...before,
                workspaceRefs: before.workspaceRefs.map(ref => ref === existing ? { ...ref, ...acceptedFacts } : ref),
            });
            const key = { kind: 'workspace-ref' as const, serverId: existing.serverId, id: existing.id };
            const request = { mutations: [mutation({ key, value: structural }, key)], expectedRefs: [], topologyChange: false } satisfies OpenedRequest;
            if (await commit(request, signal) === 'conflict') continue;
            return { ok: true, workspaceRefId: existing.id };
        }
    }
    async function forgetRefs(select: (snapshot: ProjectAccountRowsSnapshot) =>
        Readonly<{ ok: true; refs: readonly WorkspaceRefV1[] }> | Extract<WorkspaceRefAccountMutationResult, { ok: false }>,
    signal?: AbortSignal): Promise<WorkspaceRefAccountMutationResult> {
        while (true) {
            const before = await refresh(signal);
            const selected = select(before);
            if (!selected.ok) return selected;
            if (selected.refs.length === 0) return { ok: true };
            let workspaceRefs = before.workspaceRefs;
            const mutations = [];
            for (const ref of selected.refs) {
                const removed = resolveWorkspaceRefRemoval(workspaceRefs, {
                    serverId: ref.serverId, workspaceRefId: ref.id, relationships: before.relationships,
                });
                if (!removed.ok) return removed;
                workspaceRefs = removed.workspaceRefs;
                mutations.push(mutation(null, { kind: 'workspace-ref', serverId: ref.serverId, id: ref.id }));
            }
            assertProjectAccountSnapshotTransition(before, { workspaceRefs, relationships: before.relationships });
            const graph = { kind: 'relationship-graph' as const };
            mutations.push(mutation({ key: graph, value: { relationships: [...before.relationships] } }, graph));
            if (await commit({ mutations, expectedRefs: [], topologyChange: true }, signal) !== 'conflict') return { ok: true };
        }
    }
    function forgetManagedAttachment(input: Readonly<{ serverId: string; managedId: string }>, signal?: AbortSignal) {
        if (!areServerProfileIdentifiersEquivalent(input.serverId, options.scope.serverId)) throw failure('project_account_scope_mismatch');
        return forgetRefs(snapshot => ({ ok: true, refs: snapshot.workspaceRefs.filter(ref =>
            isManagedWorkspaceRefV2(ref) && ref.managedId === input.managedId
            && areServerProfileIdentifiersEquivalent(ref.serverId, input.serverId)) }), signal);
    }
    async function commitHandoffWorkspaceEndpoints(selection: HandoffWorkspaceEndpointSelection, signal?: AbortSignal) {
        if (!areServerProfileIdentifiersEquivalent(selection.serverId, options.scope.serverId)) throw failure('project_account_scope_mismatch');
        while (true) {
            signal?.throwIfAborted();
            const before = await refresh(signal);
            const pair = materializeWorkspaceSyncEndpointsV1(before.workspaceRefs, selection, { nowMs: Date.now, createId: randomUUID });
            assertProjectAccountSnapshotTransition(before, { workspaceRefs: pair.workspaceRefs, relationships: before.relationships });
            const priorById = new Map(before.workspaceRefs.filter(ref => ref.serverId === selection.serverId).map(ref => [ref.id, ref]));
            const selectedById = new Map([pair.source, pair.target].map(ref => [ref.id, ref]));
            const request: OpenedRequest = { mutations: [], expectedRefs: [], topologyChange: false };
            const structural = ({ lastOpenedAtMs: _recency, ...ref }: WorkspaceRefV1) => ProjectAccountWorkspaceRefV1Schema.parse(ref);
            for (const ref of selectedById.values()) {
                const key = { kind: 'workspace-ref' as const, serverId: ref.serverId, id: ref.id };
                const prior = priorById.get(ref.id);
                const value = structural(ref);
                const intent = mutation({ key, value }, key);
                if (prior && areAccountSettingsJsonValuesEqual(structural(prior), value)) {
                    request.expectedRefs.push({ key, expectedRevision: intent.expectedRevision });
                    continue;
                }
                request.mutations.push(intent);
                if (!prior) request.topologyChange = true;
            }
            if (request.topologyChange) {
                const key = { kind: 'relationship-graph' as const };
                request.mutations.push(mutation({ key, value: { relationships: [...before.relationships] } }, key));
            }
            if (request.mutations.length === 0 || await commit(request, signal) === 'updated') {
                return { source: pair.source, target: pair.target };
            }
        }
    }

    /** Folders and links change together in one Account mutation; a concurrent edit re-runs the change on fresh rows. */
    async function mutateSnapshot(change: (snapshot: ProjectAccountSnapshotV1) => ProjectAccountSnapshotV1, signal?: AbortSignal): Promise<void> {
        const structural = ({ lastOpenedAtMs: _recency, ...ref }: WorkspaceRefV1) => ProjectAccountWorkspaceRefV1Schema.parse(ref);
        const keyFor = (ref: WorkspaceRefV1) => ({ kind: 'workspace-ref' as const, serverId: ref.serverId, id: ref.id });
        const byKey = (refs: readonly WorkspaceRefV1[]) => new Map(refs.map(ref => [buildProjectAccountRowPhysicalKeyV1(keyFor(ref)), ref]));
        while (true) {
            const current = await refresh(signal);
            const before = { workspaceRefs: current.workspaceRefs.map(structural), relationships: current.relationships };
            const next = change(before);
            assertProjectAccountSnapshotTransition(before, next);
            const request: OpenedRequest = { mutations: [], expectedRefs: [],
                topologyChange: !areAccountSettingsJsonValuesEqual(before.relationships, next.relationships) };
            const priorRefs = byKey(before.workspaceRefs);
            const nextRefs = byKey(next.workspaceRefs);
            for (const [identity, ref] of new Map([...priorRefs, ...nextRefs])) {
                const key = keyFor(ref);
                const prior = priorRefs.get(identity);
                const value = nextRefs.get(identity);
                if (prior && value && areAccountSettingsJsonValuesEqual(prior, value)) {
                    if (request.topologyChange && next.relationships.some(link => !before.relationships.includes(link)
                        && (link.alphaWorkspaceRefId === ref.id || link.betaWorkspaceRefId === ref.id))) {
                        request.expectedRefs.push({ key, expectedRevision: rowFor(key)?.row.revision ?? 'absent' });
                    }
                    continue;
                }
                request.mutations.push(mutation(value ? { key, value: structural(value) } : null, key));
                if (!prior || !value) request.topologyChange = true;
            }
            if (request.topologyChange) {
                const key = { kind: 'relationship-graph' as const };
                request.mutations.push(mutation({ key, value: { relationships: [...next.relationships] } }, key));
            }
            if (request.mutations.length === 0 || await commit(request, signal) === 'updated') return;
        }
    }

    async function mutateRef(intent: WorkspaceRefAccountMutation, signal?: AbortSignal): Promise<WorkspaceRefAccountMutationResult> {
        const home = intent.kind === 'upsert' || intent.kind === 'migrate_label' ? intent.scope.serverId : intent.serverId;
        if (!areServerProfileIdentifiersEquivalent(home, options.scope.serverId)) throw failure('project_account_scope_mismatch');
        if (intent.kind === 'remove') {
            return await forgetRefs(before => {
                const result = resolveWorkspaceRefById(before.workspaceRefs, intent.workspaceRefId, intent.serverId);
                if (result.kind === 'ambiguous') return { ok: false, code: 'workspace_ref_ambiguous' };
                if (result.kind === 'invalid') return { ok: false, code: 'workspace_ref_invalid' };
                return { ok: true, refs: result.kind === 'resolved' ? [result.ref] : [] };
            }, signal);
        }
        while (true) {
            const before = await refresh(signal);
            const resolution = intent.kind === 'upsert' || intent.kind === 'migrate_label'
                ? resolveWorkspaceRefByScope(before.workspaceRefs, intent.scope)
                : resolveWorkspaceRefById(before.workspaceRefs, intent.workspaceRefId, intent.serverId);
            if (resolution.kind === 'ambiguous') return { ok: false, code: 'workspace_ref_ambiguous' };
            if (resolution.kind === 'invalid') return { ok: false, code: 'workspace_ref_invalid' };
            const existing = resolution.kind === 'resolved' ? resolution.ref : null;
            if (intent.kind === 'set_pinned' || intent.kind === 'set_label') {
                if (!existing) return { ok: false, code: 'workspace_ref_not_found' };
                await mutateWorkspaceMetadata({ serverId: existing.serverId, workspaceId: existing.id,
                    ...(intent.kind === 'set_pinned' ? { pinned: intent.pinned } : { label: intent.label }), signal });
                return { ok: true };
            }
            if (intent.kind === 'migrate_label' && (options.readLegacyLabel?.(intent.legacyKey) !== intent.label || existing?.label)) return { ok: true, workspaceRefId: existing?.id, migrated: false };
            const patch = intent.kind === 'migrate_label' ? { label: intent.label } : intent.patch;
            const { lastOpenedAtMs, ...structuralPatch } = patch;
            const rememberedOpen = lastOpenedAtMs ?? undefined;
            const nextRefs = upsertWorkspaceRefByScope(before.workspaceRefs, { scope: intent.scope, nowMs: intent.nowMs, patch: structuralPatch });
            const resolved = resolveWorkspaceRefByScope(nextRefs, intent.scope);
            if (resolved.kind !== 'resolved') return { ok: false, code: 'workspace_ref_not_found' };
            assertProjectAccountSnapshotTransition(before, { workspaceRefs: nextRefs, relationships: before.relationships });
            const ref = resolved.ref;
            const key = { kind: 'workspace-ref' as const, serverId: ref.serverId, id: ref.id };
            const structural = ProjectAccountWorkspaceRefV1Schema.parse((({ lastOpenedAtMs: _recency, ...value }) => value)(ref));
            const topologyChange = !existing;
            const request: OpenedRequest = { mutations: [mutation({ key, value: structural }, key)], expectedRefs: [], topologyChange };
            if (topologyChange) {
                const graph = { kind: 'relationship-graph' as const };
                request.mutations.push(mutation({ key: graph, value: { relationships: [...before.relationships] } }, graph));
                // The ref mutation already carries its CAS. The unchanged graph CAS
                // fences concurrent links without contending on unrelated labels.
            } else if (existing && areAccountSettingsJsonValuesEqual(ProjectAccountWorkspaceRefV1Schema.parse((({ lastOpenedAtMs: _recency, ...value }) => value)(existing)), structural)) {
                if (rememberedOpen !== undefined) { await options.writeRecency?.(existing, rememberedOpen); disclose(project(opened.values()), 'projection'); }
                return { ok: true, workspaceRefId: existing.id };
            }
            if (await commit(request, signal) === 'conflict') continue; // Re-read rows and re-admit this intent at the same semantic owner.
            if (rememberedOpen !== undefined) { await options.writeRecency?.(ref, rememberedOpen); disclose(project(opened.values()), 'projection'); }
            if (intent.kind === 'migrate_label') { await options.retireLegacyLabel?.(intent.legacyKey, intent.label); return { ok: true, workspaceRefId: ref.id, migrated: true }; }
            return { ok: true, workspaceRefId: ref.id };
        }
    }
    return { read, refresh, refreshKeys, readWorkspaceRef, readSessionDefaults, mutateSessionDefaults, readKeywordLists, mutateKeywordLists, waitForWorkspaceRef, mutateRef, mutateSnapshot, commitHandoffWorkspaceEndpoints, mutateWorkspaceMetadata, forgetManagedAttachment,
        recordWorkspaceSource: (address: WorkspaceAddressV2, source: NonNullable<WorkspaceRefV1['source']>, signal?: AbortSignal) =>
            recordWorkspaceFacts(address, { source }, signal),
        recordWorkspaceRepositoryIdentity: (address: WorkspaceAddressV2, repositoryIdentity: NonNullable<WorkspaceRefV1['repositoryIdentity']>, signal?: AbortSignal) =>
            recordWorkspaceFacts(address, { repositoryIdentity }, signal),
        recordWorkspaceRepositoryObservation: (address: WorkspaceAddressV1, repositoryObservation: ProjectRepositoryObservationV1, signal?: AbortSignal) =>
            recordWorkspaceFacts(address, { repositoryObservation }, signal),
        readOrganization: async (project: Readonly<{ serverId: string; projectKey: string }>, signal?: AbortSignal) => {
            const { row, organization } = await readOrganizationRow(project, signal);
            return { revision: row?.revision ?? -1, organization };
        },
        mutateOrganizationAtRevision,
        setEnvironmentPinned,
        refreshRecency: (reader?: typeof options.readRecency) => {
            assertCurrent();
            if (reader) readRecency = reader;
            disclose(project(opened.values()), 'projection');
        } };
}
