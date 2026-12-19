import { describe, expect, it } from 'vitest';
import {
    AccountProfileSchema,
    ConnectedAccountUiProjectionEntryV1Schema,
    type QualifiedConnectedAccountPurposeBindingsV1,
} from '@happier-dev/protocol';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { createHomeHubArtifactPortV1 } from '@happier-dev/protocol/home/homeHubArtifactV1';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import type { WidgetInputBindingsV1, WidgetSizeDeclarationV1 } from '@happier-dev/protocol/widgets';
import { createWorkBoardArtifactBoundary } from '../../../../../packages/protocol/src/boards/workBoardArtifactV1.testkit';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCliWidgetAreaActionDepsV1 } from './widgetAreaActionDeps';
import { createCliWidgetInputActionDepsV1 } from './widgetInputActionDeps';

const abortableDelay = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason);
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal!.reason);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });

const DISCOVERY_IDENTITY = { pluginId: 'acme.parallel-discovery', localId: 'widget' } as const;

function createDiscoveryDescriptor(sessionInputPath: string) {
    return {
        surface: DISCOVERY_IDENTITY,
        availability: 'available' as const,
        sessionInputPath,
        sizeDeclaration: { sizes: ['tall'], defaultSize: 'tall' } satisfies WidgetSizeDeclarationV1,
        inputs: {
            fields: [
                { path: 'primary', title: 'Primary', widget: 'select' as const },
                { path: 'secondary', title: 'Secondary', widget: 'select' as const },
                { path: 'tertiary', title: 'Tertiary', widget: 'select' as const },
                { path: 'quaternary', title: 'Quaternary', widget: 'select' as const },
                { path: 'denied', title: 'Denied', widget: 'select' as const },
                { path: 'foreign', title: 'Foreign', widget: 'select' as const },
            ],
        },
        inputSchema: {
            type: 'object' as const,
            properties: {
                primary: { type: 'object' as const },
                secondary: { type: 'object' as const },
                tertiary: { type: 'object' as const },
                quaternary: { type: 'object' as const },
                denied: { type: 'object' as const },
                foreign: { type: 'object' as const },
            },
            required: ['primary'],
            additionalProperties: false,
        },
    };
}

function createConnectedAccountFixture() {
    const surface = { pluginId: 'acme.metrics', localId: 'widget' } as const;
    const consumer = { pluginId: surface.pluginId, localId: 'metrics' } as const;
    const service = { pluginId: surface.pluginId, localId: 'cloud' } as const;
    const selected = { service, accountId: 'acct-connection' } as const;
    const candidate = {
        surface,
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' } satisfies WidgetSizeDeclarationV1,
        availability: 'available' as const,
        resources: [consumer],
        connectedAccountDescriptors: [ConnectedAccountUiProjectionEntryV1Schema.parse({
            id: service.localId,
            pluginId: service.pluginId,
            serviceId: service.localId,
            provenance: 'external',
            sourceKind: 'installed',
            title: 'Cloud',
            capabilities: [],
            diagnostics: [],
            availability: { state: 'available', reason: 'resolved' },
            authentication: {
                defaultModeId: 'token',
                modes: [{ id: 'token', kind: 'oauthDeviceCode', outcomeReconciliation: 'none' }],
            },
        })],
        resourceDeclarations: [{
            id: consumer.localId,
            pluginId: consumer.pluginId,
            resourceKind: 'config' as const,
            scope: 'global' as const,
            connectedAccountPurposes: [{ purpose: 'read', serviceRefs: [service] }],
        }],
        connectedAccountPurposeBindings: [{ path: 'connection', purpose: 'read', consumer }],
        inputs: {
            fields: [{
                path: 'connection',
                title: 'Connection',
                widget: 'select' as const,
                connectedAccountOptions: true as const,
            }],
        },
        inputSchema: {
            type: 'object' as const,
            properties: {
                connection: {
                    type: 'object' as const,
                    properties: {
                        service: {
                            type: 'object' as const,
                            properties: {
                                pluginId: { type: 'string' as const },
                                localId: { type: 'string' as const },
                            },
                            required: ['pluginId', 'localId'],
                            additionalProperties: false,
                        },
                        accountId: { type: 'string' as const },
                    },
                    required: ['service', 'accountId'],
                    additionalProperties: false,
                },
            },
            additionalProperties: false,
        },
    };
    const profile = AccountProfileSchema.parse({
        id: 'viewer',
        connectedAccountsV4: [{
            ref: selected,
            status: 'connected',
            authenticationModeId: 'token',
            configurationReady: true,
            configurationRevision: null,
            revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
            scopes: [],
        }],
    });
    const purposeBindings: QualifiedConnectedAccountPurposeBindingsV1 = {
        v: 1,
        bindings: [{ purpose: { consumer, purpose: 'read' }, target: { kind: 'account', account: selected } }],
    };
    return { surface, consumer, service, selected, candidate, profile, purposeBindings };
}

describe('CLI widget input action parallel transport reads contract', () => {
    it('admits bare installed widget discovery through widgets.item.inputs.validate with concurrent overlap, preserved authority, exact counts, and ambiguity parity', async () => {
        const scope = { serverId: 'home', accountId: 'viewer' } as const;
        const project = { ...scope, owner: { kind: 'project' as const, projectId: 'proj-parallel' } };
        const boundary = createWorkBoardArtifactBoundary();
        const area = createCliWidgetAreaActionDepsV1({ scope, isCurrent: () => true, transport: boundary.forAccount(scope.accountId) });
        const primaryDescriptor = createDiscoveryDescriptor('primary');
        const secondaryDescriptor = createDiscoveryDescriptor('secondary');

        let measure = false;
        let activeValidate = 0;
        let peakValidate = 0;
        let activeCandidates = 0;
        let peakCandidates = 0;
        let ambiguousSecondary = false;
        const validateCalls = new Map<string, number>();
        const candidateCalls = new Map<string, number>();
        const validateLatencyBySession: Record<string, number> = {
            'sess-0': 18,
            'sess-1': 16,
            'sess-2': 14,
            'sess-3': 12,
            'sess-denied': 15,
        };
        const candidateLatencyMs = 60;

        let deps: ActionExecutorDeps = {
            ...createUnavailableActionTransportDeps(),
            ...area,
            widgetAccountScope: () => scope,
        };
        deps = {
            ...deps,
            ...createCliWidgetInputActionDepsV1({
                ...scope,
                getDeps: () => deps,
                validateSession: async (session, signal) => {
                    if (measure) {
                        validateCalls.set(session.sessionId, (validateCalls.get(session.sessionId) ?? 0) + 1);
                        activeValidate += 1;
                        peakValidate = Math.max(peakValidate, activeValidate);
                    }
                    try {
                        if (measure) await abortableDelay(validateLatencyBySession[session.sessionId] ?? 10, signal);
                        return session.sessionId !== 'sess-denied';
                    } finally {
                        if (measure) activeValidate -= 1;
                    }
                },
                readCandidates: async (signal, session) => {
                    const key = session?.sessionId ?? '<surface>';
                    if (measure) {
                        candidateCalls.set(key, (candidateCalls.get(key) ?? 0) + 1);
                    }
                    if (!session) return [];
                    if (measure) {
                        activeCandidates += 1;
                        peakCandidates = Math.max(peakCandidates, activeCandidates);
                    }
                    try {
                        if (measure) await abortableDelay(candidateLatencyMs, signal);
                        if (session.sessionId === 'sess-0') return [primaryDescriptor];
                        if (ambiguousSecondary && session.sessionId === 'sess-1') return [secondaryDescriptor];
                        return [];
                    } finally {
                        if (measure) activeCandidates -= 1;
                    }
                },
            }),
        };

        const executor = createActionExecutor(deps);
        const context = { surface: 'cli' as const, bypassApprovals: true };
        const initialInstance = {
            v: 1 as const,
            id: 'copy',
            definition: { kind: 'installed' as const, surface: DISCOVERY_IDENTITY },
            bindings: {
                primary: { kind: 'value' as const, value: { serverId: 'home', sessionId: 'sess-0' } },
            },
        };
        const added = await executor.execute('widgets.item.add', { surface: project, instance: initialInstance }, context);
        expect(added, JSON.stringify(added)).toMatchObject({ ok: true });

        const discoveryBindings: WidgetInputBindingsV1 = {
            primary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-0' } },
            secondary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-1' } },
            tertiary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-2' } },
            quaternary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-3' } },
            denied: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-denied' } },
            foreign: { kind: 'value', value: { serverId: 'foreign-home', sessionId: 'sess-foreign' } },
        };

        measure = true;
        const validated = await executor.execute('widgets.item.inputs.validate', {
            ref: { surface: project, instanceId: 'copy' },
            bindings: discoveryBindings,
        }, context);

        expect(validated).toMatchObject({
            ok: true,
            result: {
                status: 'ready',
                input: {
                    primary: { serverId: 'home', sessionId: 'sess-0' },
                    secondary: { serverId: 'home', sessionId: 'sess-1' },
                    tertiary: { serverId: 'home', sessionId: 'sess-2' },
                    quaternary: { serverId: 'home', sessionId: 'sess-3' },
                    denied: { serverId: 'home', sessionId: 'sess-denied' },
                    foreign: { serverId: 'foreign-home', sessionId: 'sess-foreign' },
                },
            },
        });
        // Real admitted overlap across all 5 home-admitted session bindings (4 eligible + 1 denied).
        expect(peakValidate).toBe(5);
        expect(peakCandidates).toBe(4);
        expect(activeValidate).toBe(0);
        expect(activeCandidates).toBe(0);
        // Matched exact call counts and zero leaked reads for foreign/denied bindings.
        expect(validateCalls.get('sess-foreign') ?? 0).toBe(0);
        expect(validateCalls.get('sess-denied')).toBe(1);
        expect(validateCalls.get('sess-0')).toBe(3);
        expect(validateCalls.get('sess-1')).toBe(1);
        expect(validateCalls.get('sess-2')).toBe(1);
        expect(validateCalls.get('sess-3')).toBe(1);
        expect(candidateCalls.get('sess-foreign') ?? 0).toBe(0);
        expect(candidateCalls.get('sess-denied') ?? 0).toBe(0);
        expect(candidateCalls.get('<surface>')).toBe(1);
        expect(candidateCalls.get('sess-0')).toBe(2);
        expect(candidateCalls.get('sess-1')).toBe(1);
        expect(candidateCalls.get('sess-2')).toBe(1);
        expect(candidateCalls.get('sess-3')).toBe(1);

        // Cross-account requester refuses before any session validation or candidate read.
        validateCalls.clear();
        candidateCalls.clear();
        const crossAccount = await executor.execute('widgets.item.inputs.validate', {
            ref: { surface: { ...project, accountId: 'other-account' }, instanceId: 'copy' },
            bindings: discoveryBindings,
        }, context);
        expect(crossAccount).toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
        expect(validateCalls.size).toBe(0);
        expect(candidateCalls.size).toBe(0);

        // Ambiguous discovery parity: two matching bindings refuse identically.
        ambiguousSecondary = true;
        const ambiguous = await executor.execute('widgets.item.inputs.validate', {
            ref: { surface: project, instanceId: 'copy' },
            bindings: discoveryBindings,
        }, context);
        expect(ambiguous).toMatchObject({ ok: true, result: { status: 'unavailable' } });
    });

    it('preserves declaration-order failure across out-of-order concurrent binding rejections in widgets.item.inputs.validate', async () => {
        const scope = { serverId: 'home', accountId: 'viewer' } as const;
        const project = { ...scope, owner: { kind: 'project' as const, projectId: 'proj-errors' } };
        const boundary = createWorkBoardArtifactBoundary();
        const area = createCliWidgetAreaActionDepsV1({ scope, isCurrent: () => true, transport: boundary.forAccount(scope.accountId) });
        const primaryDescriptor = createDiscoveryDescriptor('primary');

        const primaryValidateError = new RpcError('primary_session_unavailable', 'widget_read_denied');
        const quaternaryValidateError = new RpcError('quaternary_session_unavailable', 'widget_catalog_unavailable');
        const primaryCandidatesError = new RpcError('primary_candidates_unavailable', 'widget_read_denied');
        const quaternaryCandidatesError = new RpcError('quaternary_candidates_unavailable', 'widget_catalog_unavailable');

        let mode: 'setup' | 'fail-validate' | 'fail-candidates' = 'setup';
        let activeValidate = 0;
        let peakValidate = 0;
        let activeCandidates = 0;
        let peakCandidates = 0;

        let deps: ActionExecutorDeps = {
            ...createUnavailableActionTransportDeps(),
            ...area,
            widgetAccountScope: () => scope,
        };
        deps = {
            ...deps,
            ...createCliWidgetInputActionDepsV1({
                ...scope,
                getDeps: () => deps,
                validateSession: async (session, signal) => {
                    if (mode === 'setup') return true;
                    activeValidate += 1;
                    peakValidate = Math.max(peakValidate, activeValidate);
                    try {
                        if (mode === 'fail-validate') {
                            if (session.sessionId === 'sess-0') {
                                await abortableDelay(30, signal);
                                throw primaryValidateError;
                            }
                            if (session.sessionId === 'sess-3') {
                                await abortableDelay(5, signal);
                                throw quaternaryValidateError;
                            }
                            await abortableDelay(12, signal);
                            return true;
                        }
                        await abortableDelay(8, signal);
                        return true;
                    } finally {
                        activeValidate -= 1;
                    }
                },
                readCandidates: async (signal, session) => {
                    if (!session) return [];
                    if (mode === 'setup') return session.sessionId === 'sess-0' ? [primaryDescriptor] : [];
                    activeCandidates += 1;
                    peakCandidates = Math.max(peakCandidates, activeCandidates);
                    try {
                        if (mode === 'fail-candidates') {
                            if (session.sessionId === 'sess-0') {
                                await abortableDelay(30, signal);
                                throw primaryCandidatesError;
                            }
                            if (session.sessionId === 'sess-3') {
                                await abortableDelay(5, signal);
                                throw quaternaryCandidatesError;
                            }
                            await abortableDelay(12, signal);
                            return [];
                        }
                        return [];
                    } finally {
                        activeCandidates -= 1;
                    }
                },
            }),
        };

        const executor = createActionExecutor(deps);
        const context = { surface: 'cli' as const, bypassApprovals: true };
        const initialInstance = {
            v: 1 as const,
            id: 'copy',
            definition: { kind: 'installed' as const, surface: DISCOVERY_IDENTITY },
            bindings: { primary: { kind: 'value' as const, value: { serverId: 'home', sessionId: 'sess-0' } } },
        };
        expect(await executor.execute('widgets.item.add', { surface: project, instance: initialInstance }, context)).toMatchObject({ ok: true });

        const fourBindings: WidgetInputBindingsV1 = {
            primary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-0' } },
            secondary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-1' } },
            tertiary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-2' } },
            quaternary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-3' } },
        };

        // Case A: quaternary validateSession rejects at 5ms while primary rejects at 30ms.
        // Declaration-order primary failure must win and all in-flight reads must settle cleanly.
        mode = 'fail-validate';
        const validateFailure = await executor.execute('widgets.item.inputs.validate', {
            ref: { surface: project, instanceId: 'copy' },
            bindings: fourBindings,
        }, context);
        expect(validateFailure).toMatchObject({
            ok: false,
            errorCode: 'widget_read_denied',
            error: 'primary_session_unavailable',
        });
        expect(peakValidate).toBe(4);
        expect(activeValidate).toBe(0);
        await expect(deps.widgetInputs!.resolve({
            ref: { surface: project, instanceId: 'copy' },
            instance: { ...initialInstance, bindings: fourBindings },
            context,
        })).rejects.toBe(primaryValidateError);
        expect(activeValidate).toBe(0);

        // Case B: quaternary readCandidates rejects at 5ms while primary rejects at 30ms.
        mode = 'fail-candidates';
        peakCandidates = 0;
        const candidateFailure = await executor.execute('widgets.item.inputs.validate', {
            ref: { surface: project, instanceId: 'copy' },
            bindings: fourBindings,
        }, context);
        expect(candidateFailure).toMatchObject({
            ok: false,
            errorCode: 'widget_read_denied',
            error: 'primary_candidates_unavailable',
        });
        expect(peakCandidates).toBe(4);
        expect(activeCandidates).toBe(0);
    });

    it('preserves pre-aborted and mid-flight AbortSignal cancellation parity without leaked reads', async () => {
        const scope = { serverId: 'home', accountId: 'viewer' } as const;
        const project = { ...scope, owner: { kind: 'project' as const, projectId: 'proj-abort' } };
        const boundary = createWorkBoardArtifactBoundary();
        const area = createCliWidgetAreaActionDepsV1({ scope, isCurrent: () => true, transport: boundary.forAccount(scope.accountId) });
        const primaryDescriptor = createDiscoveryDescriptor('primary');

        let mode: 'setup' | 'pre-abort' | 'mid-abort' = 'setup';
        let midController: AbortController | null = null;
        let activeValidate = 0;
        let peakValidate = 0;
        let validateCalls = 0;
        let discoveryCandidateCalls = 0;
        let abortedObservers = 0;

        let deps: ActionExecutorDeps = {
            ...createUnavailableActionTransportDeps(),
            ...area,
            widgetAccountScope: () => scope,
        };
        deps = {
            ...deps,
            ...createCliWidgetInputActionDepsV1({
                ...scope,
                getDeps: () => deps,
                validateSession: async (session, signal) => {
                    if (mode === 'setup') return true;
                    validateCalls += 1;
                    activeValidate += 1;
                    peakValidate = Math.max(peakValidate, activeValidate);
                    try {
                        if (mode === 'mid-abort') {
                            if (session.sessionId === 'sess-1') {
                                await abortableDelay(6, signal);
                                midController?.abort(new Error('mid_aborted'));
                                signal?.throwIfAborted();
                            }
                            try {
                                await abortableDelay(40, signal);
                            } catch (error) {
                                if (signal?.aborted) abortedObservers += 1;
                                throw error;
                            }
                        }
                        signal?.throwIfAborted();
                        return true;
                    } finally {
                        activeValidate -= 1;
                    }
                },
                readCandidates: async (signal, session) => {
                    if (!session) return [];
                    if (mode === 'setup') return session.sessionId === 'sess-0' ? [primaryDescriptor] : [];
                    discoveryCandidateCalls += 1;
                    signal?.throwIfAborted();
                    return [];
                },
            }),
        };

        const executor = createActionExecutor(deps);
        const context = { surface: 'cli' as const, bypassApprovals: true };
        const initialInstance = {
            v: 1 as const,
            id: 'copy',
            definition: { kind: 'installed' as const, surface: DISCOVERY_IDENTITY },
            bindings: { primary: { kind: 'value' as const, value: { serverId: 'home', sessionId: 'sess-0' } } },
        };
        expect(await executor.execute('widgets.item.add', { surface: project, instance: initialInstance }, context)).toMatchObject({ ok: true });

        const fourBindings: WidgetInputBindingsV1 = {
            primary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-0' } },
            secondary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-1' } },
            tertiary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-2' } },
            quaternary: { kind: 'value', value: { serverId: 'home', sessionId: 'sess-3' } },
        };

        // Pre-aborted signal makes zero discovery reads.
        mode = 'pre-abort';
        const pre = new AbortController();
        pre.abort(new Error('pre_aborted'));
        const preResult = await executor.execute('widgets.item.inputs.validate', {
            ref: { surface: project, instanceId: 'copy' },
            bindings: fourBindings,
        }, { ...context, signal: pre.signal });
        expect(preResult).toMatchObject({ ok: false, errorCode: 'cancelled' });
        expect(validateCalls).toBe(0);
        expect(discoveryCandidateCalls).toBe(0);

        // Mid-flight abort cancels all overlapping validation reads cleanly with zero leaked candidate reads.
        mode = 'mid-abort';
        midController = new AbortController();
        const midResult = await executor.execute('widgets.item.inputs.validate', {
            ref: { surface: project, instanceId: 'copy' },
            bindings: fourBindings,
        }, { ...context, signal: midController.signal });
        expect(midResult).toMatchObject({ ok: false, errorCode: 'cancelled' });
        expect(peakValidate).toBe(4);
        expect(activeValidate).toBe(0);
        expect(abortedObservers).toBeGreaterThanOrEqual(3);
        expect(discoveryCandidateCalls).toBe(0);
    });

    it('overlaps action.options.resolve widgetConnectedAccountOptions reads with preserved authority, failure ordering, and cancellation', async () => {
        const scope = { serverId: 'home', accountId: 'viewer' } as const;
        const home = { ...scope, owner: { kind: 'home' as const } };
        const boundary = createWorkBoardArtifactBoundary();
        const transport = boundary.forAccount(scope.accountId);
        const fixture = createConnectedAccountFixture();

        let active = 0;
        let peak = 0;
        let candidateCalls = 0;
        let purposeCalls = 0;
        let profileId = 'viewer';
        let mode: 'ok' | 'out-of-order-error' | 'mid-abort' = 'ok';
        let midController: AbortController | null = null;
        let abortedObservers = 0;

        let deps: ActionExecutorDeps = {
            ...createUnavailableActionTransportDeps(),
            widgetAccountScope: () => scope,
            homeHubArtifacts: createHomeHubArtifactPortV1(transport, { accountId: scope.accountId }),
            widgetCatalog: {
                list: async () => [],
                readInstalledDescriptor: async () => fixture.candidate,
            },
        };
        deps = {
            ...deps,
            ...createCliWidgetInputActionDepsV1({
                ...scope,
                getDeps: () => deps,
                validateSession: async () => true,
                readCandidates: async (signal) => {
                    candidateCalls += 1;
                    active += 1;
                    peak = Math.max(peak, active);
                    try {
                        if (mode === 'out-of-order-error') {
                            await abortableDelay(28, signal);
                            throw new RpcError('candidates_read_failed', 'widget_catalog_unavailable');
                        }
                        if (mode === 'mid-abort') {
                            try {
                                await abortableDelay(40, signal);
                            } catch (error) {
                                if (signal?.aborted) abortedObservers += 1;
                                throw error;
                            }
                        }
                        await abortableDelay(25, signal);
                        return [fixture.candidate];
                    } finally {
                        active -= 1;
                    }
                },
                readViewerPurposeContext: async (signal) => {
                    purposeCalls += 1;
                    active += 1;
                    peak = Math.max(peak, active);
                    try {
                        if (mode === 'out-of-order-error') {
                            await abortableDelay(5, signal);
                            throw new RpcError('purpose_read_failed', 'widget_viewer_purpose_unavailable');
                        }
                        if (mode === 'mid-abort') {
                            await abortableDelay(6, signal);
                            midController?.abort(new Error('options_mid_aborted'));
                            signal?.throwIfAborted();
                        }
                        await abortableDelay(25, signal);
                        return {
                            profile: AccountProfileSchema.parse({ ...fixture.profile, id: profileId }),
                            purposeBindings: fixture.purposeBindings,
                        };
                    } finally {
                        active -= 1;
                    }
                },
            }),
        };

        const executor = createActionExecutor(deps);
        const consumer = {
            kind: 'widget' as const,
            surface: home,
            definition: { kind: 'installed' as const, surface: fixture.surface },
        };

        // Happy path through real action.options.resolve overlaps both reads with exact output & call counts.
        const resolved = await executor.execute('action.options.resolve', {
            consumer,
            fieldPath: 'connection',
        }, { surface: 'cli' });
        expect(resolved).toMatchObject({
            ok: true,
            result: {
                fieldPath: 'connection',
                options: [{ value: fixture.selected, label: 'acct-connection' }],
            },
        });
        expect(peak).toBe(2);
        expect(active).toBe(0);
        expect(candidateCalls).toBe(1);
        expect(purposeCalls).toBe(1);

        // Cross-account and sessionBoard surfaces refuse BEFORE any transport read.
        candidateCalls = 0;
        purposeCalls = 0;
        const crossAccount = await executor.execute('action.options.resolve', {
            consumer: { ...consumer, surface: { ...home, accountId: 'other-account' } },
            fieldPath: 'connection',
        }, { surface: 'cli' });
        expect(crossAccount).toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
        expect(candidateCalls).toBe(0);
        expect(purposeCalls).toBe(0);

        const sessionBoardRefused = await executor.execute('action.options.resolve', {
            consumer: { ...consumer, surface: { ...scope, owner: { kind: 'sessionBoard' as const, sessionId: 'A' } } },
            fieldPath: 'connection',
        }, { surface: 'cli' });
        expect(sessionBoardRefused).toMatchObject({ ok: false, errorCode: 'widgets_viewer_selection_unavailable' });
        expect(candidateCalls).toBe(0);
        expect(purposeCalls).toBe(0);

        // Mismatched profile account refuses identically.
        profileId = 'retired-account';
        const mismatchedProfile = await executor.execute('action.options.resolve', {
            consumer,
            fieldPath: 'connection',
        }, { surface: 'cli' });
        expect(mismatchedProfile).toMatchObject({ ok: false, errorCode: 'widget_connected_account_options_unavailable' });
        profileId = 'viewer';

        // Out-of-order rejection: readViewerPurposeContext fails at 5ms while readCandidates fails at 28ms.
        // Declaration-order readCandidates failure must win and all in-flight reads must settle.
        mode = 'out-of-order-error';
        peak = 0;
        const outOfOrder = await executor.execute('action.options.resolve', {
            consumer,
            fieldPath: 'connection',
        }, { surface: 'cli' });
        expect(outOfOrder).toMatchObject({
            ok: false,
            errorCode: 'widget_catalog_unavailable',
            error: 'candidates_read_failed',
        });
        expect(peak).toBe(2);
        expect(active).toBe(0);

        // Pre-aborted signal makes zero transport reads.
        mode = 'ok';
        candidateCalls = 0;
        purposeCalls = 0;
        const pre = new AbortController();
        pre.abort(new Error('options_pre_aborted'));
        const preAborted = await executor.execute('action.options.resolve', {
            consumer,
            fieldPath: 'connection',
        }, { surface: 'cli', signal: pre.signal });
        expect(preAborted).toMatchObject({ ok: false, errorCode: 'cancelled' });
        expect(candidateCalls).toBe(0);
        expect(purposeCalls).toBe(0);

        // Mid-flight abort cancels overlapping reads cleanly.
        mode = 'mid-abort';
        peak = 0;
        abortedObservers = 0;
        midController = new AbortController();
        const midAborted = await executor.execute('action.options.resolve', {
            consumer,
            fieldPath: 'connection',
        }, { surface: 'cli', signal: midController.signal });
        expect(midAborted).toMatchObject({ ok: false, errorCode: 'cancelled' });
        expect(peak).toBe(2);
        expect(active).toBe(0);
        expect(abortedObservers).toBe(1);
    });

    it('overlaps readProvidedContext and readViewerPurpose on session-targeted widgets with preserved authority and failure ordering', async () => {
        const scope = { serverId: 'home', accountId: 'viewer' } as const;
        const home = { ...scope, owner: { kind: 'home' as const } };
        const fixture = createConnectedAccountFixture();
        const sessionCandidate = {
            ...fixture.candidate,
            sessionInputPath: 'session',
            inputs: {
                fields: [
                    { path: 'session', title: 'Session', widget: 'json' as const, required: true },
                    ...fixture.candidate.inputs.fields,
                ],
            },
            inputSchema: {
                type: 'object' as const,
                properties: {
                    session: { type: 'object' as const },
                    ...fixture.candidate.inputSchema.properties,
                },
                required: ['session'],
                additionalProperties: false,
            },
        };
        const instance = {
            v: 1 as const,
            id: 'copy',
            definition: { kind: 'installed' as const, surface: fixture.surface },
            bindings: {
                session: { kind: 'context' as const, slot: 'session' },
                connection: { kind: 'viewer' as const, purpose: 'read' },
            },
        };

        let active = 0;
        let peak = 0;
        let surfaceReadCalls = 0;
        let purposeCalls = 0;
        let mode: 'ok' | 'out-of-order-error' = 'ok';
        const surfaceReadError = new Error('group_context_read_failed');
        const purposeReadError = new Error('viewer_purpose_read_failed');

        let deps: ActionExecutorDeps = {
            ...createUnavailableActionTransportDeps(),
            widgetAccountScope: () => scope,
            widgetSurfaceActions: {
                home: {
                    read: async (_surface, _context, signal) => {
                        surfaceReadCalls += 1;
                        active += 1;
                        peak = Math.max(peak, active);
                        try {
                            if (mode === 'out-of-order-error') {
                                await abortableDelay(28, signal);
                                throw surfaceReadError;
                            }
                            await abortableDelay(25, signal);
                            return {
                                surface: home,
                                canEdit: true,
                                instances: [{ instance }],
                                items: [{
                                    kind: 'group' as const,
                                    id: 'group',
                                    width: 'full' as const,
                                    frameStyle: 'card' as const,
                                    dividers: 'hairline' as const,
                                    children: [{ kind: 'widget' as const, instance }],
                                    context: {
                                        session: { kind: 'value' as const, value: { serverId: 'home', sessionId: 'sess-B' } },
                                    },
                                }],
                            };
                        } finally {
                            active -= 1;
                        }
                    },
                    apply: async () => { throw new Error('Resolution must not write a layout'); },
                },
            },
        };
        deps = {
            ...deps,
            ...createCliWidgetInputActionDepsV1({
                ...scope,
                getDeps: () => deps,
                validateSession: async session => session.sessionId === 'sess-B',
                readCandidates: async () => [sessionCandidate],
                readViewerPurposeContext: async (signal) => {
                    purposeCalls += 1;
                    active += 1;
                    peak = Math.max(peak, active);
                    try {
                        if (mode === 'out-of-order-error') {
                            await abortableDelay(5, signal);
                            throw purposeReadError;
                        }
                        await abortableDelay(25, signal);
                        return { profile: fixture.profile, purposeBindings: fixture.purposeBindings };
                    } finally {
                        active -= 1;
                    }
                },
            }),
        };

        const request = {
            ref: { surface: home, instanceId: instance.id },
            instance,
            context: { surface: 'cli' as const },
        };
        // readSizeDeclaration invokes readDescriptor directly without pre-populating request.groupBindings,
        // exercising the real concurrent readProvidedContext + readViewerPurpose overlap.
        const sizeDeclaration = await deps.widgetInputs!.readSizeDeclaration(request);
        expect(sizeDeclaration).toEqual({ sizes: ['medium'], defaultSize: 'medium' });
        expect(peak).toBe(2);
        expect(active).toBe(0);

        // End-to-end input resolution still yields the exact resolved Session + viewer connection values.
        const resolved = await deps.widgetInputs!.resolve(request);
        expect(resolved).toEqual({
            status: 'ready',
            input: {
                session: { serverId: 'home', sessionId: 'sess-B' },
                connection: fixture.selected,
            },
        });
        expect(active).toBe(0);

        // Cross-account refusal leaks zero surface or viewer purpose reads.
        surfaceReadCalls = 0;
        purposeCalls = 0;
        const crossAccount = await deps.widgetInputs!.readSizeDeclaration({
            ...request,
            ref: { surface: { ...home, accountId: 'other-account' }, instanceId: instance.id },
        });
        expect(crossAccount).toBeNull();
        expect(surfaceReadCalls).toBe(0);
        expect(purposeCalls).toBe(0);

        // Out-of-order rejection: readViewerPurpose rejects at 5ms while readProvidedContext rejects at 28ms.
        // Declaration-order readProvidedContext failure must win and all in-flight reads must settle.
        mode = 'out-of-order-error';
        peak = 0;
        await expect(deps.widgetInputs!.readSizeDeclaration(request)).rejects.toBe(surfaceReadError);
        expect(peak).toBe(2);
        expect(active).toBe(0);
    });
});
