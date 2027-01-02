import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { RoleActionInputSchemasV1, RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { applySessionRoleEditToMetadata } from '@happier-dev/protocol/prompts/roles/sessionRoleEditV1';
import { isRoleActionIdV1 } from '@happier-dev/protocol/prompts/roles/roleActionIdsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildCrewArtifactHeaderV1 } from '@happier-dev/protocol/sessions';
import type { Metadata } from '@happier-dev/session-core/state';

import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createArtifactListHttpResponse, createArtifactReadBatchHttpResponse, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';
import { parseDecryptedSessionMetadata } from '@/sync/engine/sessions/parsePlainSessionPayload';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/** Observe remote Session RPC effects beneath the real Action, catalog and policy owners. */
const shared = vi.hoisted(() => ({
    rpc: vi.fn(),
    calls: [] as Array<{ method: string; payload: unknown; serverId: string; sessionId: string }>,
    /** Writes the host refuses (a typed `{ ok: false }`), for the keep-the-draft contract. */
    refused: new Set<string>(),
    alerts: [] as unknown[][],
    /** Session metadata writes reaching the socket transport (the Approval reviewer's write path). */
    metadataUpdates: [] as unknown[],
}));

// The platform is a host boundary: keyboard-only reveal is a web contract.
vi.mock('react-native', async () => {
    return vi.importActual<typeof import('@/dev/reactNativeStub')>('@/dev/reactNativeStub');
});

// The modal host is the presentation boundary: a refused write is reported there.
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alertAsync: async (...args) => { shared.alerts.push(args); } } }).module;
});

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', async importOriginal => {
    const { createServerScopedSessionRpcModuleMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    shared.rpc.mockImplementation(async ({ method, payload, serverId, sessionId }: Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc')['sessionRpcWithServerScope']>[0]) => {
            if (!serverId) throw new Error('Session RPC requires its exact Home');
            if (!isRoleActionIdV1(method)) throw new Error(`Unexpected Session RPC: ${method}`);
            const input = RoleActionInputSchemasV1[method].parse(payload);
            shared.calls.push({ method, payload: input, serverId, sessionId });
            if (shared.refused.has(method)) return { ok: false, errorCode: 'action_failed', error: 'refused' };
            return RoleActionOutputSchemasV1[method].parse({ updated: true });
    });
    return createServerScopedSessionRpcModuleMock({ importOriginal, overrides: { sessionRpcWithServerScope: shared.rpc } });
});

// The Session metadata socket emit is the transport boundary under the real Action and metadata writer.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/emitSessionMetadataUpdateWithServerScope', () => ({
    emitSessionMetadataUpdateWithServerScope: async (params: any) => {
        if (shared.refused.has('metadata')) throw new Error('refused');
        shared.metadataUpdates.push(params);
        const session = Object.values((await import('@/sync/domains/state/storageStore')).storage.getState().sessions).find((candidate: any) => candidate.id === params.sessionId) as any;
        return { result: 'success', metadataLayoutVersion: 1, version: (session?.metadataVersion ?? 0) + 1, agentStateVersion: (session?.agentStateVersion ?? 0) + 1 };
    },
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    // Counted copy keeps its count so a summary can be read back ("roles.session.countChanged:2").
    return createTextModuleMock({
        translate: (key: string, params?: Record<string, unknown>) => (
            params && 'count' in params ? `${key}:${String(params.count)}` : params && 'value' in params && key.startsWith('roles.session.approvalReviewer') ? `${key}:${String(params.value)}` : key
        ),
    });
});

installDisconnectedServerSocketBoundary();
const { SessionApprovalReviewerRow } = await import('./SessionApprovalReviewerRow');
const { roleActions } = await import('@/sync/ops/roles/roleActions');
const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
const { SessionNotesSection } = await import('./SessionNotesSection');
const { useSessionWorkMenuActions } = await import('../sessionWorkMenuActions');
const { SessionHandsOffRow, SessionRoleValueRow } = await import('@/components/roles/session/sessionRole');
const { RolesRailDetailView } = await import('@/components/roles/rail/RolesRailDetail');
const { storage } = await import('@/sync/domains/state/storageStore');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
let previousState = storage.getState();
let previousSnapshot = getAppliedActiveServerSnapshot();
let previousAvailable = isAppliedActiveServerRuntimeAvailable();
let connection: Awaited<ReturnType<typeof serveSessionActionHome>> | undefined;

function setMetadata(metadata: Partial<Metadata> | null, metadataLayoutVersion = 1) {
    const sessionMetadata = metadata ? { path: '/repo', host: 'test-machine', ...metadata } : null;
    const sharedMetadata = sessionMetadata ? parseDecryptedSessionMetadata(projectSessionSharedMetadataV1({ metadata: sessionMetadata }), 1) : null;
    storage.setState({ sessions: {
        lead: createSessionFixture({ id: 'lead', serverId: connection!.serverId, metadataLayoutVersion,
            metadata: metadataLayoutVersion === 0 ? sessionMetadata : sharedMetadata,
            ...(metadataLayoutVersion === 1 ? { ownerMetadataView: sessionMetadata } : {}) }),
        worker: createSessionFixture({ id: 'worker', serverId: connection!.serverId, metadataLayoutVersion,
            metadata: metadataLayoutVersion === 0 ? sessionMetadata : sharedMetadata,
            ...(metadataLayoutVersion === 1 ? { ownerMetadataView: sessionMetadata } : {}) }),
    } });
}

/** The composite that declared a testID (not the host it painted), for reading its declared props. */
function declared(screen: { findAll: (predicate: (node: any) => boolean) => any[] }, testID: string, prop: string) {
    return screen.findAll((node: any) => node.props?.testID === testID && node.props?.[prop] !== undefined)[0] ?? null;
}

/** The Crew rows of the last Session metadata write. */
function savedCrewRows() {
    const update = shared.metadataUpdates.at(-1) as { patch: { ownerMetadata: { v: unknown } } } | undefined;
    return readSessionRolesV1(update?.patch.ownerMetadata.v)?.crew?.rows;
}

function writes() {
    return shared.calls.map(({ method, payload }) => ({ actionId: method, input: payload }));
}

async function prepareRolesHome() {
    previousState = storage.getState();
    previousSnapshot = getAppliedActiveServerSnapshot();
    previousAvailable = isAppliedActiveServerRuntimeAvailable();
    const promptCatalog = createPromptLibraryCatalogBoundary();
    // Session reads (the Approval reviewer's metadata write reads its latest tuple) take the batch wire.
    const sessionReads = createSessionReadBatchHttpBoundary(async request => {
        const path = request.path;
        if (path === '/v1/artifacts') return createArtifactListHttpResponse(request.url, []);
        if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
            return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } });
        }
        // List and exact reads must describe the same Home. An empty list
        // authoritatively withdraws these seeded Sessions during Action catch-up.
        if (path === '/v2/sessions' || path === '/v2/sessions/active') {
            return Response.json({ sessions: Object.values(storage.getState().sessions)
                .map(session => createPlainSessionByIdResponseFixture(session).session),
                nextCursor: null, hasNext: false });
        }
        if (path.startsWith('/v2/sessions/')) {
            const session = storage.getState().sessions[decodeURIComponent(path.slice('/v2/sessions/'.length))];
            if (session) return Response.json(createPlainSessionByIdResponseFixture(session));
        }
        return await promptCatalog.handle(path, { method: request.method,
            body: request.body === undefined ? undefined : JSON.stringify(request.body) }) ?? undefined;
    });
    const activeConnection = await serveSessionActionHome({
        homes: [
            { key: 'reviewer', serverUrl: 'https://session-reviewer.test', accountId: 'account-2', currentAccount: true },
            { key: 'roles', serverUrl: 'https://session-roles.test', accountId: 'account-1', currentAccount: true },
        ],
        route: request => sessionReads.handle(request),
    });
    connection = activeConnection;
    await activeConnection.restoreActiveConnection();
    await act(async () => {
        shared.calls = [];
        shared.refused = new Set();
        shared.alerts = [];
        shared.metadataUpdates = [];
        setMetadata({ work: { sessionRolesV1: {
            roleId: 'orchestrator',
            overrides: {
                builder: { roleId: 'builder', engine: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }), modelId: 'session-model' } },
                orchestrator: { roleId: 'orchestrator', workspaceWrites: 'deny' },
            },
            sessionRoles: {},
            notes: 'Keep the ledger backfill inside the API session.',
        } } });
    });
}

async function disposeRolesHome() {
    standardCleanup();
    if (connection) await disconnectActiveServerConnection();
    await connection?.dispose();
    connection = undefined;
    await act(async () => {
        retireActiveServerAccountScopeLifetime();
        storage.setState(previousState);
        publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable);
    });
}

describe('Session Role and notes controls', () => {
    beforeEach(prepareRolesHome);
    afterEach(disposeRolesHome);

    it('offers Use defaults and Apply to sessions under it from the Work ⋯ menu', async () => {
        const hook = await renderHook(() => useSessionWorkMenuActions({ sessionId: 'lead', hasReports: true }));
        expect(hook.getCurrent().map((item) => item.id)).toEqual(['roles.useDefaults', 'roles.applyToReports']);
        await act(async () => { hook.getCurrent()[0]!.onPress?.(); });
        await vi.waitFor(() => expect(writes()).toHaveLength(2));
        expect(writes()).toEqual([
            { actionId: 'session.roles.override.clear', input: { sessionId: 'lead', roleId: 'builder' } },
            { actionId: 'session.roles.override.clear', input: { sessionId: 'lead', roleId: 'orchestrator' } },
        ]);
    });

    it('has no ⋯ menu when there is nothing to reset and no sessions under it', async () => {
        setMetadata({ work: { sessionRolesV1: { roleId: 'orchestrator', overrides: {}, sessionRoles: {}, notes: '' } } });
        const hook = await renderHook(() => useSessionWorkMenuActions({ sessionId: 'lead', hasReports: false }));
        expect(hook.getCurrent()).toEqual([]);
    });

    it('sets only the live Role from Work when its default Agent is unavailable', async () => {
        await act(async () => {
            setMetadata({ work: { sessionRolesV1: {
                roleId: 'orchestrator',
                overrides: { builder: { roleId: 'builder', engine: {
                    agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'retired-agent' }),
                } } },
                sessionRoles: {},
                notes: '',
            } } });
        });
        const screen = await renderScreen(<SessionRoleValueRow sessionId="lead" serverId={connection!.serverId} />);
        await screen.pressByTestIdAsync('session-role.value');
        await vi.waitFor(() => {
            const { roles } = screen.root.findByType<typeof RolesRailDetailView>(RolesRailDetailView).props;
            const builder = roles.find(role => role.roleId === 'builder');
            expect(builder?.unavailable).toBe('engine');
            expect(screen.findByTestId('roles-rail-option:builder')).not.toBeNull();
        });
        await screen.pressByTestIdAsync('roles-rail-option:builder');
        await vi.waitFor(() => expect(writes()).toEqual([{
            actionId: 'session.role.set',
            input: { sessionId: 'lead', roleId: 'builder' },
        }]));
    });

    it('relaxes hands-off without overwriting a concurrent Role engine or second opinion edit', async () => {
        const actionId = 'session.roles.override.set';
        const agentTargetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' });
        await act(async () => {
            setMetadata({ work: { sessionRolesV1: {
                roleId: 'orchestrator', sessionRoles: {}, notes: '',
                overrides: { orchestrator: {
                    roleId: 'orchestrator', workspaceWrites: 'deny', secondOpinion: 'off',
                    engine: { agentTargetKey, modelId: 'old-model' },
                } },
            } } });
        });
        const write = shared.rpc.getMockImplementation()!;
        const latest = {
            sessionId: 'lead', roleId: 'orchestrator', secondOpinion: 'encouraged',
            engine: { agentTargetKey, modelId: 'current-model' },
        } as const;
        shared.rpc.mockImplementationOnce(async (request: Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc')['sessionRpcWithServerScope']>[0]) => {
            const result = await write(request);
            const input = RoleActionInputSchemasV1[actionId].parse(request.payload);
            const session = storage.getState().sessions[input.sessionId];
            if (!session?.ownerMetadataView) throw new Error('Expected the addressed owner metadata');
            const current = applySessionRoleEditToMetadata(session.ownerMetadataView, { actionId, input: latest });
            storage.getState().applySessions([{
                ...session,
                metadataVersion: session.metadataVersion + 1,
                ownerMetadataView: applySessionRoleEditToMetadata(current, { actionId, input }),
            }]);
            return result;
        });
        const screen = await renderScreen(<SessionHandsOffRow sessionId="lead" roleId="orchestrator" />);
        const toggle = screen.findByTestId('session-role.handsOff')!
            .findAll((node: any) => typeof node.props?.onValueChange === 'function')[0]!;
        expect(toggle.props.value).toBe(true);
        await act(async () => { await toggle.props.onValueChange(false); });
        expect(writes()).toEqual([{
            actionId: 'session.roles.override.set',
            input: { sessionId: 'lead', roleId: 'orchestrator', workspaceWrites: 'allow' },
        }]);
        const saved = readSessionRolesV1(storage.getState().sessions.lead?.ownerMetadataView)?.overrides.orchestrator;
        expect(saved).toMatchObject({
            engine: latest.engine, secondOpinion: latest.secondOpinion, workspaceWrites: 'allow',
        });
    });

    it('goes back to asking, never to free changes, when hands-off ends on a Role that asks', async () => {
        await act(async () => {
            setMetadata({ work: { sessionRolesV1: {
                roleId: 'careful',
                sessionRoles: { careful: { ...BUILT_IN_ROLES_V1.builder, roleId: 'careful', name: 'Careful builder', workspaceWrites: 'ask' } },
                overrides: { careful: { roleId: 'careful', workspaceWrites: 'deny' } }, notes: '',
            } } });
        });
        const screen = await renderScreen(<SessionHandsOffRow sessionId="lead" roleId="careful" />);
        const toggle = screen.findByTestId('session-role.handsOff')!
            .findAll((node: any) => typeof node.props?.onValueChange === 'function')[0]!;
        expect(toggle.props.value).toBe(true);
        await act(async () => { await toggle.props.onValueChange(false); });
        expect(writes()).toEqual([{
            actionId: 'session.roles.override.set',
            input: { sessionId: 'lead', roleId: 'careful', workspaceWrites: 'ask' },
        }]);
    });

    it('clamps the notes to three lines and offers More only when they overflow', async () => {
        const screen = await renderScreen(<SessionNotesSection sessionId="lead" />);
        const layout = (testID: string, height: number) => screen.findByTestId(testID)!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height } } });
        expect(screen.findByTestId('session-work-notes.text')!.props.numberOfLines).toBe(3);
        await act(async () => { layout('session-work-notes.text', 60); layout('session-work-notes.measure', 60); });
        expect(screen.findByTestId('session-work-notes.more')).toBeNull();
        await act(async () => { layout('session-work-notes.measure', 100); });
        await act(async () => { screen.findByTestId('session-work-notes.more')!.props.onPress(); });
        expect(screen.findByTestId('session-work-notes.text')!.props.numberOfLines).toBeUndefined();
        expect(screen.findByTestId('session-work-notes.more')).toBeNull();
    });

    it('edits the notes with ✎ and saves them through session.notes.set', async () => {
        const screen = await renderScreen(<SessionNotesSection sessionId="lead" />);
        await act(async () => { screen.findByTestId('session-work-notes.edit')!.props.onPress(); });
        await act(async () => { screen.findByTestId('session-work-notes.field')!.props.onChangeText('Run searches as background runs.'); });
        await act(async () => { screen.findByTestId('session-work-notes.save')!.props.onPress(); });
        expect(writes()).toEqual([{
            actionId: 'session.notes.set',
            input: { sessionId: 'lead', notes: 'Run searches as background runs.' },
        }]);
    });

    it('shows one row that starts the notes when there are none', async () => {
        setMetadata({ work: { sessionRolesV1: { roleId: 'orchestrator', overrides: {}, sessionRoles: {}, notes: '' } } });
        const screen = await renderScreen(<SessionNotesSection sessionId="lead" />);
        expect(screen.findByTestId('session-work-notes.text')).toBeNull();
        await act(async () => { screen.findByTestId('session-work-notes.add')!.props.onPress(); });
        expect(screen.findByTestId('session-work-notes.field')).toBeTruthy();
    });

    describe('Approval reviewer for this session', () => {
        const reviewerState = (screen: Awaited<ReturnType<typeof renderScreen>>) => ({
            subtitle: declared(screen, 'session-approval-reviewer', 'subtitle')!.props.subtitle,
            value: declared(screen, 'session-approval-reviewer', 'value')!.props.value,
        });
        const choose = async (screen: Awaited<ReturnType<typeof renderScreen>>, choice: 'default' | 'on' | 'off') => {
            await screen.pressByTestIdAsync(`session-approval-reviewer:${choice}`);
            await vi.waitFor(() => expect(shared.metadataUpdates).toHaveLength(1));
            // What the write stores (not its compare-and-set precondition).
            return (shared.metadataUpdates[0] as { patch: { ownerMetadata: { v: { runtime?: Record<string, unknown> } } } }).patch.ownerMetadata.v.runtime ?? {};
        };

        it.each([false, true])('follows the Account default (%s) until it is set here', async (accountDefault) => {
            await act(async () => { storage.setState({ settings: { ...storage.getState().settings, approvalReviewerEnabled: accountDefault } }); });
            const screen = await renderScreen(<SessionApprovalReviewerRow sessionId="lead" />);
            expect(reviewerState(screen)).toEqual({ subtitle: `roles.session.approvalReviewerFollowsDefault:${accountDefault ? 'common.on' : 'common.off'}`, value: 'default' });
        });

        it('reads the session\'s own choice over the Account default', async () => {
            await act(async () => {
                storage.setState({ settings: { ...storage.getState().settings, approvalReviewerEnabled: false } });
                setMetadata({ approvalReviewerEnabled: true, work: { sessionRolesV1: { roleId: 'orchestrator', overrides: {}, sessionRoles: {}, notes: '' } } });
            });
            const screen = await renderScreen(<SessionApprovalReviewerRow sessionId="lead" />);
            expect(reviewerState(screen)).toEqual({ subtitle: 'roles.session.approvalReviewerOverride:common.off', value: 'on' });
        });

        it('shows the addressed Home’s default and clears only its Session choice', async () => {
            const serverId = connection!.homes.reviewer!.id;
            const accountScope = { serverId, accountId: 'account-2' };
            await act(async () => {
                const state = storage.getState();
                saveAccountSettings(accountScope, { ...state.settings, approvalReviewerEnabled: true }, 1);
                const metadata = { path: '/repo', host: 'test-machine', approvalReviewerEnabled: false };
                storage.setState({
                    settings: { ...state.settings, approvalReviewerEnabled: false },
                    sessions: {
                        ...state.sessions,
                        addressed: createSessionFixture({ id: 'addressed', serverId, metadataLayoutVersion: 1,
                            metadata: parseDecryptedSessionMetadata(projectSessionSharedMetadataV1({ metadata }), 1),
                            ownerMetadataView: metadata }),
                    },
                });
            });
            const addressedSession = { sessionId: 'addressed', serverId, accountScope };
            const screen = await renderScreen(<SessionApprovalReviewerRow {...addressedSession} />);
            expect(reviewerState(screen)).toEqual({ subtitle: 'roles.session.approvalReviewerOverride:common.on', value: 'off' });
            expect(await choose(screen, 'default')).not.toHaveProperty('approvalReviewerEnabled');
            expect(shared.metadataUpdates).toEqual([expect.objectContaining({ sessionId: 'addressed', serverId })]);
            expect(getAppliedActiveServerSnapshot().serverId).toBe(connection!.serverId);
            expect(storage.getState().settings.approvalReviewerEnabled).toBe(false);
        });

        it('sets it for this session through session.approval_reviewer.set', async () => {
            shared.metadataUpdates = [];
            const screen = await renderScreen(<SessionApprovalReviewerRow sessionId="lead" />);
            expect(await choose(screen, 'on')).toMatchObject({ approvalReviewerEnabled: true });
            await vi.waitFor(() => {
                expect(Object.hasOwn(storage.getState().sessions, 'lead')).toBe(true);
                expect(storage.getState().sessions.lead.ownerMetadataView).toMatchObject({ approvalReviewerEnabled: true });
            });
            await vi.waitFor(() => expect(reviewerState(screen).value).toBe('on'));
        });

        it('returns a session to the Account default by clearing its own choice', async () => {
            await act(async () => {
                setMetadata({ approvalReviewerEnabled: true, work: { sessionRolesV1: { roleId: 'orchestrator', overrides: {}, sessionRoles: {}, notes: '' } } });
            });
            shared.metadataUpdates = [];
            const screen = await renderScreen(<SessionApprovalReviewerRow sessionId="lead" />);
            // The session stops carrying a value (never a copy of today's default), so later default changes apply.
            expect(await choose(screen, 'default')).not.toHaveProperty('approvalReviewerEnabled');
            await vi.waitFor(() => {
                const metadata = storage.getState().sessions.lead?.ownerMetadataView;
                expect(metadata).toBeTruthy();
                expect(metadata).not.toHaveProperty('approvalReviewerEnabled');
            });
            await vi.waitFor(() => expect(reviewerState(screen)).toEqual({ subtitle: 'roles.session.approvalReviewerFollowsDefault:common.off', value: 'default' }));
        });
    });

    it('makes the submitted note read-only until its save finishes', async () => {
        let finish!: () => void;
        const pending = new Promise<void>(resolve => { finish = resolve; });
        const write = shared.rpc.getMockImplementation()!;
        const started = vi.fn();
        shared.rpc.mockImplementationOnce(async (request: Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc')['sessionRpcWithServerScope']>[0]) => {
            started();
            await pending;
            const result = await write(request);
            const actionId = 'session.notes.set';
            const input = RoleActionInputSchemasV1[actionId].parse(request.payload);
            const session = storage.getState().sessions[input.sessionId];
            if (!session?.ownerMetadataView) throw new Error('Expected the addressed owner metadata');
            // Deliver the host's acknowledged metadata through the normal projection.
            storage.getState().applySessions([{
                ...session,
                metadataVersion: session.metadataVersion + 1,
                ownerMetadataView: applySessionRoleEditToMetadata(session.ownerMetadataView, { actionId, input }),
            }]);
            return result;
        });
        const screen = await renderScreen(<SessionNotesSection sessionId="worker" serverId={connection!.serverId} />);
        const field = () => screen.findByTestId('session-work-notes.field')!;
        await screen.pressByTestIdAsync('session-work-notes.edit');
        await act(async () => { field().props.onChangeText('The submitted draft.'); });
        try {
            await screen.pressByTestIdAsync('session-work-notes.save');
            await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
            expect(field().props.editable).toBe(false);
            expect(field().props.value).toBe('The submitted draft.');
            expect(screen.findByTestId('session-work-notes.save')!.props.accessibilityState.disabled).toBe(true);
            expect(screen.findByTestId('session-work-notes.cancel')!.props.accessibilityState.disabled).toBe(true);
        } finally {
            await act(async () => { finish(); });
        }
        await vi.waitFor(() => expect(screen.findByTestId('session-work-notes.field')).toBeNull());
        expect(writes()).toEqual([{
            actionId: 'session.notes.set',
            input: { sessionId: 'worker', notes: 'The submitted draft.' },
        }]);
        await screen.pressByTestIdAsync('session-work-notes.edit');
        expect(field().props.value).toBe('The submitted draft.');
        expect(field().props.editable).toBe(true);
    });

    it('keeps the notes editor and the draft open when the save is refused', async () => {
        shared.refused.add('session.notes.set');
        const screen = await renderScreen(<SessionNotesSection sessionId="lead" />);
        await act(async () => { screen.findByTestId('session-work-notes.edit')!.props.onPress(); });
        await act(async () => { screen.findByTestId('session-work-notes.field')!.props.onChangeText('Draft the user typed.'); });
        await act(async () => { await screen.findByTestId('session-work-notes.save')!.props.onPress(); });
        await vi.waitFor(() => expect(shared.alerts).toHaveLength(1));
        expect(screen.findByTestId('session-work-notes.field')!.props.value).toBe('Draft the user typed.');
        // Retrying after the host accepts closes the editor.
        shared.refused.clear();
        await act(async () => { await screen.findByTestId('session-work-notes.save')!.props.onPress(); });
        await vi.waitFor(() => expect(screen.findByTestId('session-work-notes.field')).toBeNull());
    });

    it('adds a Subagent to this Session from the panel, and keeps the form when the Session refuses', async () => {
        const { SessionCrewRowSheet } = await import('../SessionCrewRowSheet');
        const onClose = vi.fn();
        const scope = { serverId: connection!.serverId, accountId: storage.getState().settingsScope!.accountId };
        const screen = await renderScreen(<SessionCrewRowSheet sessionId="worker" scope={scope} as="subagent" usedRoleIds={[]}
            onClose={onClose} setChrome={() => {}} />);
        const add = () => screen.findAll(node => node.props.testID === 'session-crew-row.save' && node.props.disabled !== undefined)[0]!.props;
        expect(add().disabled).toBe(true);
        await act(async () => { screen.changeTextByTestId('session-crew-row.name', 'Scout'); });
        await act(async () => { screen.changeTextByTestId('session-crew-row.job', 'Read the diff'); });
        expect(add().disabled).toBe(false);

        shared.refused.add('metadata');
        await screen.pressByTestIdAsync('session-crew-row.save');
        await vi.waitFor(() => expect(shared.alerts).toHaveLength(1));
        expect(onClose).not.toHaveBeenCalled();
        shared.refused.clear();
        await screen.pressByTestIdAsync('session-crew-row.save');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        expect(savedCrewRows()).toEqual([{ rowId: expect.any(String), as: 'subagent', label: 'Scout', job: 'Read the diff' }]);
    });

    it('edits the directions that accompany a Role when starting a Crew member', async () => {
        const { SessionCrewRowSheet } = await import('../SessionCrewRowSheet');
        const { openCrewStartDocumentsV1 } = await import('@happier-dev/protocol/sessions/crews/openCrewStartDocumentsV1');
        const { BUILT_IN_ROLES_V1 } = await import('@happier-dev/protocol/prompts/roles/builtInRolesV1');
        const onClose = vi.fn();
        const scope = { serverId: connection!.serverId, accountId: storage.getState().settingsScope!.accountId };
        const form = { sessionId: 'worker', scope, as: 'subagent' as const, usedRoleIds: [], onClose, setChrome: () => {} };
        const instructions = 'List any skipped checks';
        const first = await renderScreen(<SessionCrewRowSheet {...form} />);
        await act(async () => {
            first.changeTextByTestId('session-crew-row.job', 'Review the changes');
            first.changeTextByTestId('session-crew-row.instructions', instructions);
        });
        await first.pressByTestIdAsync('session-crew-row.role.trigger');
        const selectRole = await vi.waitFor(() => {
            const menu = declared(first, 'session-crew-row.role', 'items');
            expect(menu?.props.items).toContainEqual(expect.objectContaining({ id: 'role:scout' }));
            return menu.props.onSelect;
        });
        await act(async () => { selectRole('role:scout'); });
        expect(first.findByTestId('session-crew-row.instructions')?.props.value).toBe(instructions);
        expect(first.getTextContent()).toContain('crews.alsoForSubagent');
        await first.pressByTestIdAsync('session-crew-row.save');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        await first.unmount();

        const [row] = savedCrewRows()!;
        expect(row).toMatchObject({ roleId: 'scout', instructions });
        const openCrewMember = () => openCrewStartDocumentsV1({
            kind: 'subagent', crewRowId: row!.rowId, parent: { sessionId: form.sessionId,
                crew: { source: { kind: 'account' }, rows: savedCrewRows()! } },
        }, {
            roles: { scout: { ...BUILT_IN_ROLES_V1.scout, roleId: 'scout' } },
            async openCrew() { throw new Error('Unexpected Crew artifact read'); },
            async openPreset() { throw new Error('Unexpected preset read'); },
        });
        await expect(openCrewMember()).resolves.toMatchObject({
            ok: true, role: { roleId: 'scout' }, startedCrewRow: { instructions },
        });

        const reopened = await renderScreen(<SessionCrewRowSheet {...form} row={row} />);
        expect(reopened.findByTestId('session-crew-row.instructions')?.props.value).toBe(instructions);
        await act(async () => { reopened.changeTextByTestId('session-crew-row.instructions', ''); });
        await reopened.pressByTestIdAsync('session-crew-row.save');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
        const start = await openCrewMember();
        expect(start).toMatchObject({ ok: true, role: { roleId: 'scout' }, startedCrewRow: { rowId: row!.rowId } });
        expect(start).not.toHaveProperty('startedCrewRow.instructions');
    });

    it.each(['session', 'subagent'] as const)('adds a %s to the member’s branch and offers it in the launch menu', async as => {
        const { SessionCrewRowSheet } = await import('../SessionCrewRowSheet');
        const { projectSessionCrewTree } = await import('../projectSessionCrewTree');
        const { SessionAgentsLaunchMenu } = await import('@/components/sessions/agents/launch/SessionAgentsLaunchMenu');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const branch = { rowId: 'builder', as: 'session' as const, label: 'Builder', job: 'Build it' };
        setMetadata({ work: { sessionRolesV1: {
            overrides: {}, sessionRoles: {}, notes: '', crew: { source: { kind: 'account' }, rows: [branch], branchRowId: branch.rowId },
        } } });
        const scope = { serverId: connection!.serverId, accountId: storage.getState().settingsScope!.accountId };
        const onClose = vi.fn();
        const screen = await renderScreen(<SessionCrewRowSheet sessionId="worker" scope={scope} as={as} usedRoleIds={[]}
            onClose={onClose} setChrome={() => {}} />);
        await act(async () => { screen.changeTextByTestId('session-crew-row.name', 'Checker'); });
        await act(async () => { screen.changeTextByTestId('session-crew-row.job', 'Check the diff'); });
        await screen.pressByTestIdAsync('session-crew-row.save');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        const rows = savedCrewRows()!;
        const { roots } = projectSessionCrewTree({
            rows, branchRowId: branch.rowId, rowIdByItemKey: new Map(),
            groups: { needsYou: [], working: [], recent: [], archived: [] },
        });
        expect(roots.map(node => node.row)).toEqual([
            { rowId: expect.any(String), as, label: 'Checker', job: 'Check the diff', parentRowId: branch.rowId },
        ]);
        const onStart = vi.fn();
        const launch = await renderScreen(<SessionAgentsLaunchMenu
            crew={{ title: 'Crew', serverId: scope.serverId, sessionAgentId: null, rows: roots.map(node => node.row), onStart }}
            launcher={{ unavailableReason: null, intents: ['delegate'], agentIds: [], openConversation: vi.fn(),
                openRun: vi.fn(), openDetails: vi.fn(), openStartDraft: vi.fn(), providerLaunch: null,
                startBuiltinWorkflow: vi.fn(), startPluginWorkflow: vi.fn(), startWorkflow: vi.fn() }} />);
        const menu = launch.root.findByType(DropdownMenu).props;
        const rowId = roots[0]!.row.rowId;
        expect(menu.items).toContainEqual(expect.objectContaining({ id: `crew-row:${rowId}`, title: 'Checker' }));
        await act(async () => { menu.onSelect(`crew-row:${rowId}`); });
        expect(onStart).toHaveBeenCalledExactlyOnceWith(rowId);
    });

    it('adds a row beneath someone who has not started', async () => {
        const { SessionCrewRowSheet } = await import('../SessionCrewRowSheet');
        const writer = { rowId: 'writer', as: 'session' as const, label: 'Writer', job: 'Write it' };
        setMetadata({ work: { sessionRolesV1: {
            overrides: {}, sessionRoles: {}, notes: '', crew: { source: { kind: 'account' }, rows: [writer] },
        } } });
        const scope = { serverId: connection!.serverId, accountId: storage.getState().settingsScope!.accountId };
        const onClose = vi.fn();
        const setChrome = vi.fn();
        const screen = await renderScreen(<SessionCrewRowSheet sessionId="worker" scope={scope} as="subagent" usedRoleIds={[]}
            under={{ name: 'Writer', rowId: 'writer' }} onClose={onClose} setChrome={setChrome} />);
        expect(setChrome).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'crews.addSubagentUnder' }));
        await act(async () => { screen.changeTextByTestId('session-crew-row.name', 'Fact checker'); });
        await screen.pressByTestIdAsync('session-crew-row.save');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        expect(savedCrewRows()).toEqual([writer, { rowId: expect.any(String), as: 'subagent', label: 'Fact checker', job: '', parentRowId: 'writer' }]);
    });

    it('keeps an explicit parent or an existing root when editing from a member’s Session', async () => {
        const scope = { serverId: connection!.serverId, accountId: storage.getState().settingsScope!.accountId };
        const member = { rowId: 'member', as: 'session' as const, label: 'Builder', job: 'Build it' };
        const sibling = { rowId: 'sibling', as: 'session' as const, label: 'Tester', job: 'Test it' };
        const root = { rowId: 'root', as: 'subagent' as const, label: 'Reporter', job: 'Report it' };
        const child = { rowId: 'child', as: 'subagent' as const, label: 'Checker', job: 'Check it', parentRowId: sibling.rowId };
        setMetadata({ work: { sessionRolesV1: {
            overrides: {}, sessionRoles: {}, notes: '', crew: {
                source: { kind: 'account' }, rows: [member, sibling, root], branchRowId: member.rowId,
            },
        } } });
        expect(await roleActions.setSessionCrewRow('worker', child, scope)).toMatchObject({ ok: true });
        expect(savedCrewRows()).toEqual([member, sibling, root, child]);

        const { parentRowId: _parent, ...childEdit } = child;
        expect(await roleActions.setSessionCrewRow('worker', { ...childEdit, job: 'Check the tests' }, scope)).toMatchObject({ ok: true });
        expect(await roleActions.setSessionCrewRow('worker', { ...root, job: 'Report the result' }, scope)).toMatchObject({ ok: true });
        expect(savedCrewRows()).toEqual([member, sibling, { ...root, job: 'Report the result' }, { ...child, job: 'Check the tests' }]);
    });

    it('changes a row that has not started, or removes it, in this Session', async () => {
        const { SessionCrewRowSheet } = await import('../SessionCrewRowSheet');
        const onClose = vi.fn();
        const scope = { serverId: connection!.serverId, accountId: storage.getState().settingsScope!.accountId };
        const row = { rowId: 'writer', as: 'subagent' as const, roleId: 'scout', title: 'Scout', job: 'Read the diff' };
        setMetadata({ work: { sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: '', crew: { source: { kind: 'account' }, rows: [row] } } } });
        const screen = await renderScreen(<SessionCrewRowSheet sessionId="worker" scope={scope} as="subagent" row={row} usedRoleIds={['scout']}
            onClose={onClose} setChrome={() => {}} />);
        await act(async () => { screen.changeTextByTestId('session-crew-row.job', 'Read the tests'); });
        await screen.pressByTestIdAsync('session-crew-row.save');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        expect(savedCrewRows()).toEqual([{ ...row, job: 'Read the tests' }]);
        await screen.pressByTestIdAsync('session-crew-row.remove');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
        expect(savedCrewRows()).toEqual([]);
    });

    it('says on the row, in the Agents panel and in its form, that its Role is gone', async () => {
        const { SessionCrewRowSheet } = await import('../SessionCrewRowSheet');
        const { SessionCrewTree } = await import('../SessionCrewTree');
        const { projectSessionCrewTree } = await import('../projectSessionCrewTree');
        const { snapshotSessionRolesAtSpawnV1 } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
        const { Item } = await import('@/components/ui/lists/Item');
        const { ExpandableItem } = await import('@/components/ui/lists/ExpandableItem');
        const { WorkSection } = await import('../WorkSection');
        const scope = { serverId: connection!.serverId, accountId: storage.getState().settingsScope!.accountId };
        const rows = [
            { rowId: 'critic', as: 'session' as const, roleId: '5d79f0bd-3aff-4148-a3cd-92ca08ab49fc', label: 'Critic', job: 'Attack the change' },
            { rowId: 'builder', as: 'session' as const, roleId: 'builder', label: 'Builder', job: 'Build it' },
        ];
        const onEditRow = vi.fn();
        const groups = { needsYou: [], working: [], recent: [], archived: [] };
        const inner = projectSessionCrewTree({ rows, rowIdByItemKey: new Map(), groups }).roots;
        const panel = await renderScreen(<SessionCrewTree onEditRow={onEditRow} inner={inner} groups={groups} title="Ship it" sessionId="worker" serverId={scope.serverId}
            presented reportsRead roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows } })}
            onPressWaiting={() => {}} onOpenItem={() => {}} readRun={() => null} renderArchivedAction={() => null} />);
        // The list came from no Crew, so its heading says where it does come from.
        expect(panel.findAllByType(WorkSection)[0]!.props.count).toBe('sessionWork.crewSetup.origins.account');
        await act(async () => { panel.findAllByType(ExpandableItem).find(row => row.props.testID === 'session-crew-pending')!.props.onExpandedChange(true); });
        const row = (rowId: string) => panel.findAllByType(Item).find(item => item.props.testID === `session-crew-pending-row:${rowId}`)!;
        await vi.waitFor(() => expect(panel.getTextContent()).toContain('crews.memberRoleGone'));
        expect(row('builder').props.bottomElement).toBeUndefined();
        await panel.pressByTestIdAsync('session-crew-pending-row:critic.problem.action');
        expect(onEditRow).toHaveBeenCalledWith(rows[0]);
        await panel.unmount();

        const form = await renderScreen(<SessionCrewRowSheet sessionId="worker" scope={scope} as="session" row={rows[0]} usedRoleIds={[]}
            onClose={() => {}} setChrome={() => {}} />);
        await vi.waitFor(() => expect(form.findByTestId('session-crew-row.roleProblem')).not.toBeNull());
        // The Role field names the Role, not the row that lost it.
        expect(declared(form, 'session-crew-row.role', 'selectedLabel')!.props.selectedLabel).toBe('roles.rail.title · boards.card.missing');
    });

    it('explains how to repair withdrawn Crew setups on pending rows', async () => {
        stubBrowserEventWindowForTests('https://app.happier.test');
        const { SessionCrewTree } = await import('../SessionCrewTree');
        const { projectSessionCrewTree } = await import('../projectSessionCrewTree');
        const { snapshotSessionRolesAtSpawnV1 } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
        const { ExpandableItem } = await import('@/components/ui/lists/ExpandableItem');
        const withdrawnIds = ['crew-research', 'crew-review'];
        const batches: string[][] = [];
        const restore = pushRuntimeFetchOverlay(next => async (input, init) => {
            if (new URL(String(input)).pathname !== '/v1/artifacts/read') return next(input, init);
            const body = JSON.parse(String(init?.body));
            const ids = body.artifactIds.filter((id: string) => withdrawnIds.includes(id));
            if (!ids.length) return next(input, init);
            batches.push(ids);
            return createArtifactReadBatchHttpResponse(body, artifactId => ({
                artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false,
            }));
        });
        onTestFinished(restore);
        const rows = withdrawnIds.map((crewId, index) => ({
            rowId: `row-${index}`, as: 'session' as const, label: `Row ${index}`, job: '',
            setup: { kind: 'crew' as const, crewId, crewName: `Crew ${index}` },
        }));
        const scope = { serverId: connection!.serverId, accountId: storage.getState().settingsScope!.accountId };
        const { CrewEditor } = await import('@/components/settings/crews/CrewEditor');
        const { CrewRowSetupField } = await import('@/components/settings/crews/CrewRowSetupField');
        const { useCrewRowEngines } = await import('@/components/settings/crews/useCrewRowEngines');
        const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: async () => ({
            ok: false as const, error: 'artifact_not_found', errorCode: 'artifact_not_found',
        }) };
        function Editor() {
            const engines = useCrewRowEngines({ scope, roleEntries: [] });
            return <CrewEditor {...engines} scope={scope} api={api} roleEntries={[]} rolesStatus="ready" depthLimit={4}
                initial={{ crew: { name: 'Delivery', members: rows }, saved: null }} SetupControl={CrewRowSetupField}
                onCreated={() => {}} onClose={() => {}} />;
        }
        const editor = await renderScreen(<Editor />);
        await vi.waitFor(() => expect(editor.getTextContent()).toContain('crews.memberCrewGone'));
        await editor.pressByTestIdAsync('crew.row.row-0.setupProblem.action');
        expect(editor.findByTestId('crew.row.row-0.setup')).not.toBeNull();
        expect(batches).toEqual([withdrawnIds]);
        await editor.unmount();
        batches.length = 0;

        const onEditRow = vi.fn();
        const groups = { needsYou: [], working: [], recent: [], archived: [] };
        const inner = projectSessionCrewTree({ rows, rowIdByItemKey: new Map(), groups }).roots;
        const panel = await renderScreen(<SessionCrewTree onEditRow={onEditRow} inner={inner} groups={groups} title="Ship it"
            sessionId="worker" serverId={connection!.serverId} presented reportsRead
            roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows } })}
            onPressWaiting={() => {}} onOpenItem={() => {}} readRun={() => null} renderArchivedAction={() => null} />);
        await act(async () => { panel.findAllByType(ExpandableItem).find(row => row.props.testID === 'session-crew-pending')!.props.onExpandedChange(true); });
        await vi.waitFor(() => expect(panel.getTextContent()).toContain('crews.memberCrewGone'));
        await panel.pressByTestIdAsync('session-crew-pending-row:row-0.problem.action');
        expect(onEditRow).toHaveBeenCalledWith(rows[0]);
        expect(batches).toEqual([withdrawnIds]);
    });

    it.each([true, false])('limits setup choices according to whether the row has children (%s)', async hasChildren => {
        const { SessionCrewRowSheet } = await import('../SessionCrewRowSheet');
        const scope = { serverId: connection!.serverId, accountId: storage.getState().settingsScope!.accountId };
        const row = { rowId: 'research', as: 'session' as const, label: 'Research', job: '' };
        const crew = { name: 'Delivery', lead: { rowId: 'lead', as: 'session' as const, label: 'Lead', job: '' }, members: [] };
        const stored = createPlainArtifactHttpFixture({ id: 'delivery', title: crew.name, sourceServerId: scope.serverId,
            ownerAccountId: scope.accountId, access: 'owner', isDecrypted: true, rawHeader: buildCrewArtifactHeaderV1(crew),
            body: JSON.stringify(crew), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 0, updatedAt: 0 }, scope.accountId);
        const listCrews = vi.fn((url: URL) => createArtifactListHttpResponse(url, [stored]));
        const restore = pushRuntimeFetchOverlay(next => async (input, init) => {
            const url = new URL(String(input));
            return url.pathname === '/v1/artifacts' && url.searchParams.get('kinds')?.includes('crew.v1')
                ? listCrews(url) : await next(input, init);
        });
        onTestFinished(restore);
        const screen = await renderScreen(<SessionCrewRowSheet hasChildren={hasChildren} sessionId="worker" scope={scope} as="session"
            row={row} usedRoleIds={[]} onClose={() => {}} setChrome={() => {}} />);
        await screen.pressByTestIdAsync('crew.row.research.setup.trigger');
        await vi.waitFor(() => expect(screen.findByTestId('crew.row.research.setup:own')).toBeTruthy());
        const crewOffered = () => Boolean(screen.findByTestId('crew.row.research.setup:crew:delivery'));
        if (!hasChildren) await vi.waitFor(() => expect(crewOffered()).toBe(true));
        else {
            expect(crewOffered()).toBe(false);
            expect(listCrews).not.toHaveBeenCalled();
        }
    });

    it('does not offer an empty notes form for an unavailable exact-Home Session', async () => {
        const notes = await renderScreen(<SessionNotesSection sessionId="worker" serverId="other-home" />);
        expect(Boolean(notes.findByTestId('session-work-notes.add'))).toBe(false);
        expect(Boolean(notes.findByTestId('session-work-notes.edit'))).toBe(false);
        expect(writes()).toEqual([]);
    });

    it.each(['owner', 'view'] as const)('does not borrow notes from the public carrier for %s access while the owner view is unavailable', async level => {
        const session = storage.getState().sessions.worker;
        await act(async () => { storage.setState({ sessions: { worker: {
            ...session, access: createSessionAccessFixture(level), metadata: session.ownerMetadataView ?? null, ownerMetadataView: null,
        } } }); });
        const notes = await renderScreen(<SessionNotesSection sessionId="worker" serverId={connection!.serverId} />);
        expect(notes.findByTestId('session-work-notes.add')).toBeNull();
        expect(notes.findByTestId('session-work-notes.edit')).toBeNull();
        expect(notes.findByTestId('session-work-notes.text')).toBeNull();
    });
    it('withdraws an open notes editor when its Home changes', async () => {
        const notes = await renderScreen(<SessionNotesSection sessionId="worker" serverId={connection!.serverId} />);
        await act(async () => { notes.findByTestId('session-work-notes.edit')!.props.onPress(); });
        expect(notes.findByTestId('session-work-notes.field')).toBeTruthy();
        await act(async () => { notes.update(<SessionNotesSection sessionId="worker" serverId="home-b" />); });
        expect(notes.findByTestId('session-work-notes.field')).toBeNull();
        expect(notes.findByTestId('session-work-notes.save')).toBeNull();
        expect(writes()).toEqual([]);
    });
});
