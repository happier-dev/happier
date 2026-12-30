import { assertAuthoringMemoryValueForKeyV1, buildProjectLastOpenedMemoryKeyV1, parseProjectLastOpenedMemoryKeyV1, ProjectLastOpenedMemoryValueV1Schema, AuthoringMemoryEngineSelectionsV1Schema, StoredAuthoringMemoryEngineSelectionsV1Schema, type ProjectLastOpenedMemoryAnchorV1, type AuthoringMemoryContentV1, type AuthoringMemoryValueV1 } from '@happier-dev/protocol/account/authoringMemory';
import { RecentMachinePathsSchema, LastUsedProfileSchema } from '@happier-dev/protocol/account/authoringMemory';
import type { AccountEncryptionReadUsage } from '@/sync/api/account/apiAccountEncryptionMode';
import { AuthoringMemoryValueUnknownError, type AuthoringMemoryCipher } from '@/sync/encryption/authoringMemoryEncryption';
import {
    normalizeRememberedEngineSelectionScopeKey,
    type RememberedEngineSelectionsByScopeV1,
} from '@/sync/domains/session/authoring/rememberedEngineSelections';
import { mergeCurrentRememberedEngineSelectionsIntoRaw } from '@/sync/domains/settings/sessionAuthoringSelectionPersistence';
import { areAccountSettingsJsonValuesEqual } from '@/sync/domains/settings/accountSettingsStructuralEquality';
import type { AuthoringMemory } from '@/sync/store/domains/authoringMemory';
import { buildWorkflowProjectMemoryKeyV1, parseWorkflowProjectMemoryKeyV1 } from '@happier-dev/protocol/account/authoringMemory';
import { WorkflowTriggerProjectV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

export type AuthoringMemoryRow = Readonly<{ key: string; revision: number; content: AuthoringMemoryContentV1 | null }>;
export type AuthoringMemoryTransport = Readonly<{
    list(): Promise<Readonly<{ rows: readonly AuthoringMemoryRow[] }>>;
    read(key: string): Promise<
        | Readonly<{ status: 'absent' }>
        | Readonly<{ status: 'deleted'; revision: number }>
        | Readonly<{ status: 'present'; revision: number; content: AuthoringMemoryContentV1 }>
    >;
    mutate(key: string, expectedRevision: number | 'absent', content: AuthoringMemoryContentV1 | null): Promise<
        | Readonly<{ status: 'updated'; revision: number; cursor: number }>
        | Readonly<{ status: 'conflict'; revision: number }>
    >;
}>;
type MemoryDelta = Partial<Pick<AuthoringMemory, 'recentMachinePaths' | 'lastUsedProfile' | 'lastEngineSelectionsByScopeV1' | 'workflowProjectTargetsByDefinitionId'>>;
export type AuthoringMemoryDelta = Partial<Pick<AuthoringMemory, 'lastUsedProfile'>> & Readonly<{
    recentMachinePath?: AuthoringMemory['recentMachinePaths'][number];
    workflowProjectTargetsByDefinitionId?: Readonly<Record<string, WorkflowTriggerProjectV1 | null>>;
    lastUsedProfileReplacement?: Readonly<{ base: string | null; proposed: string | null }>;
    rememberedEngineSelectionReplacement?: Readonly<{
        base: RememberedEngineSelectionsByScopeV1;
        proposed: RememberedEngineSelectionsByScopeV1;
    }>;
}>;

export function createAuthoringMemorySync(options: Readonly<{
    transport: AuthoringMemoryTransport;
    resolveCipher(usage: AccountEncryptionReadUsage): Promise<AuthoringMemoryCipher>;
    isCurrent(): boolean;
    apply(delta: MemoryDelta): void;
    onProjectLastOpenedChanged?(anchor: ProjectLastOpenedMemoryAnchorV1, timestamp: number | undefined): void;
}>) {
    const values = new Map<string, AuthoringMemoryValueV1>();
    const revisions = new Map<string, number>();
    const refreshes = new Map<string, Promise<void>>();
    let bootstrapInFlight: Promise<void> | null = null;
    let bootstrapped = false;
    let writes: Promise<void> = Promise.resolve();
    function assertCurrent() {
        if (!options.isCurrent()) throw new Error('Authoring memory Account/Home scope retired');
    }
    function engineRow(key: string, value: AuthoringMemoryValueV1) {
        const row = StoredAuthoringMemoryEngineSelectionsV1Schema.parse(value);
        const scope = key.slice('engineSelection:'.length);
        for (const rawScope of Object.keys(row.selectionsByScope)) {
            if ((normalizeRememberedEngineSelectionScopeKey(rawScope.trim()) ?? rawScope) !== scope) {
                throw new Error('Authoring memory selection row scope mismatch');
            }
        }
        return row.selectionsByScope;
    }
    /** A value this App can't read is one forgotten choice; every other choice stays. A row it can't open still stops the read. */
    async function openRow(cipher: AuthoringMemoryCipher, key: string, content: AuthoringMemoryContentV1): Promise<AuthoringMemoryValueV1 | undefined> {
        let value: AuthoringMemoryValueV1;
        try { value = await cipher.open(key, content); }
        catch (error) {
            if (error instanceof AuthoringMemoryValueUnknownError) return undefined;
            throw error;
        }
        try {
            if (key === 'recentMachinePaths') RecentMachinePathsSchema.parse(value);
            else if (key === 'lastUsedProfile') LastUsedProfileSchema.parse(value);
            else if (key.startsWith('engineSelection:')) engineRow(key, value);
            return value;
        } catch { return undefined; }
    }
    function engineProjection() {
        return Object.fromEntries([...values]
            .filter(([key]) => key.startsWith('engineSelection:'))
            .flatMap(([key, value]) => Object.entries(engineRow(key, value))));
    }
    function workflowProjectProjection() {
        return Object.fromEntries([...values].flatMap(([key, value]) => {
            const id = parseWorkflowProjectMemoryKeyV1(key);
            return id === null ? [] : [[id, WorkflowTriggerProjectV1Schema.parse(value)] as const];
        }));
    }
    function applyKey(key: string, value: AuthoringMemoryValueV1 | undefined) {
        assertCurrent();
        if (key === 'recentMachinePaths') options.apply({ recentMachinePaths: RecentMachinePathsSchema.parse(value ?? []) });
        else if (key === 'lastUsedProfile') options.apply({ lastUsedProfile: LastUsedProfileSchema.parse(value ?? null) });
        else if (key.startsWith('engineSelection:')) {
            options.apply({ lastEngineSelectionsByScopeV1: engineProjection() });
        } else if (parseWorkflowProjectMemoryKeyV1(key) !== null) {
            options.apply({ workflowProjectTargetsByDefinitionId: workflowProjectProjection() });
        } else {
            const anchor = parseProjectLastOpenedMemoryKeyV1(key);
            if (anchor) options.onProjectLastOpenedChanged?.(anchor, value === undefined ? undefined : ProjectLastOpenedMemoryValueV1Schema.parse(value));
        }
    }
    function observe(key: string, revision: number, value: AuthoringMemoryValueV1 | undefined) {
        assertCurrent();
        if ((revisions.get(key) ?? -1) >= revision) return;
        revisions.set(key, revision);
        if (value === undefined) values.delete(key); else values.set(key, value);
        applyKey(key, value);
    }
    async function refresh(key: string): Promise<void> {
        assertCurrent();
        const existing = refreshes.get(key);
        if (existing) return await existing;
        const task = (async () => {
            const row = await options.transport.read(key);
            assertCurrent();
            if (row.status === 'present' && (revisions.get(key) ?? -1) < row.revision) {
                const cipher = await options.resolveCipher('identity');
                assertCurrent();
                observe(key, row.revision, await openRow(cipher, key, row.content));
            } else if (row.status === 'deleted') observe(key, row.revision, undefined);
            else if (row.status === 'absent') { values.delete(key); revisions.delete(key); applyKey(key, undefined); }
        })();
        refreshes.set(key, task);
        try { await task; } finally { if (refreshes.get(key) === task) refreshes.delete(key); }
    }
    async function bootstrap(): Promise<void> {
        assertCurrent();
        if (bootstrapped) return;
        if (!bootstrapInFlight) bootstrapInFlight = (async () => {
            const snapshot = await options.transport.list();
            assertCurrent();
            // Decode all rows before publishing any snapshot, so a locked row
            // cannot turn an unreadable Account into a partial default projection.
            const cipher = await options.resolveCipher('identity');
            assertCurrent();
            const opened = await Promise.all(snapshot.rows.map(async row => {
                return { row, value: row.content === null ? undefined : await openRow(cipher, row.key, row.content) };
            }));
            assertCurrent();
            for (const { row, value } of opened) {
                if ((revisions.get(row.key) ?? -1) > row.revision) continue;
                revisions.set(row.key, row.revision);
                if (value === undefined) values.delete(row.key); else values.set(row.key, value);
            }
            options.apply({
                recentMachinePaths: RecentMachinePathsSchema.parse(values.get('recentMachinePaths') ?? []),
                lastUsedProfile: LastUsedProfileSchema.parse(values.get('lastUsedProfile') ?? null),
                lastEngineSelectionsByScopeV1: engineProjection(),
                workflowProjectTargetsByDefinitionId: workflowProjectProjection(),
            });
            for (const [key, value] of values) {
                if (parseProjectLastOpenedMemoryKeyV1(key)) applyKey(key, value);
            }
            bootstrapped = true;
        })();
        try { await bootstrapInFlight; } finally { bootstrapInFlight = null; }
    }
    async function write(key: string, select: (winner: AuthoringMemoryValueV1 | undefined) => AuthoringMemoryValueV1 | undefined) {
        while (true) {
            await refresh(key);
            const winner = values.get(key);
            const proposed = select(winner);
            if (areAccountSettingsJsonValuesEqual(winner, proposed)) return;
            const expectedRevision = revisions.get(key) ?? 'absent';
            const content = proposed === undefined ? null : (await options.resolveCipher('fresh-authority')).seal(key, proposed);
            assertCurrent();
            const result = await options.transport.mutate(key, expectedRevision, content);
            assertCurrent();
            if (result.status === 'updated') { observe(key, result.revision, proposed); return; }
            // Reconcile against the next canonical CAS winner, with no second retry budget.
        }
    }
    async function applyDelta(delta: AuthoringMemoryDelta): Promise<void> {
        assertCurrent();
        const task = writes.then(async () => {
            await bootstrap();
            const selectedPath = delta.recentMachinePath;
            if (selectedPath) await write('recentMachinePaths', (winner) => {
                const paths = RecentMachinePathsSchema.parse(winner ?? []);
                return [selectedPath, ...paths.filter(({ machineId, path }) => (
                    machineId !== selectedPath.machineId || path !== selectedPath.path
                ))].slice(0, 10);
            });
            if (delta.lastUsedProfile !== undefined) await write('lastUsedProfile', () => delta.lastUsedProfile!);
            for (const [id, project] of Object.entries(delta.workflowProjectTargetsByDefinitionId ?? {})) {
                const key = buildWorkflowProjectMemoryKeyV1(id);
                await write(key, () => project === null ? undefined : assertAuthoringMemoryValueForKeyV1(key, project));
            }
            if (delta.lastUsedProfileReplacement) {
                const intent = delta.lastUsedProfileReplacement;
                await write('lastUsedProfile', (winner) => (winner ?? null) === intent.base ? intent.proposed : winner);
            }
            const intent = delta.rememberedEngineSelectionReplacement;
            if (!intent) return;
            for (const scope of new Set([...Object.keys(intent.base), ...Object.keys(intent.proposed)])) {
                if (normalizeRememberedEngineSelectionScopeKey(scope) !== scope) continue;
                if (areAccountSettingsJsonValuesEqual(intent.base[scope], intent.proposed[scope])) continue;
                const key = `engineSelection:${scope}`;
                await write(key, (winner) => {
                    const merged = mergeCurrentRememberedEngineSelectionsIntoRaw({
                        rawSelections: winner === undefined ? {} : engineRow(key, winner),
                        currentSelections: intent.base[scope] === undefined ? {} : { [scope]: intent.base[scope] },
                        nextSelections: intent.proposed[scope] === undefined ? {} : { [scope]: intent.proposed[scope] },
                    });
                    return Object.keys(merged).length === 0 ? undefined
                        : AuthoringMemoryEngineSelectionsV1Schema.parse({ v: 1, selectionsByScope: merged });
                });
            }
        });
        writes = task.catch(() => {});
        await task;
    }
    function readProjectLastOpened(anchor: ProjectLastOpenedMemoryAnchorV1): number | undefined {
        assertCurrent();
        const value = values.get(buildProjectLastOpenedMemoryKeyV1(anchor));
        return value === undefined ? undefined : ProjectLastOpenedMemoryValueV1Schema.parse(value);
    }
    async function writeProjectLastOpened(anchor: ProjectLastOpenedMemoryAnchorV1, timestamp: number): Promise<void> {
        const key = buildProjectLastOpenedMemoryKeyV1(anchor);
        const value = ProjectLastOpenedMemoryValueV1Schema.parse(timestamp);
        assertCurrent();
        const task = writes.then(async () => {
            await bootstrap();
            await write(key, () => value);
        });
        writes = task.catch(() => {});
        await task;
    }
    return { bootstrap, refresh, applyDelta, readProjectLastOpened, writeProjectLastOpened, assertCurrent };
}
