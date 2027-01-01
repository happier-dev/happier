import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol';
import { ExternalActionRequestEnvelopeV1Schema, getActionSpec } from '@happier-dev/protocol/actions';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { matchWorkspaceDestinationRoute } from '@/components/appShell/workspace/workspaceRoutes';
import { buildSessionOrganizationSnapshotFromLegacyTestSettings } from '@/components/sessions/shell/sessionOrganizationProjectionTestFixture';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { createSessionAccessFixture, createSessionFixture, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createPlainSessionByIdResponseFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse, createEmptyAccountMigrationCensusHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { rememberLastUsedBackendSelection } from '@/sync/domains/state/newSessionTargetUiState';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';

import { buildSessionFolderWorkHref } from './sessionFolderWorkRoute';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installSessionSubagentCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key, params) => key === 'sessionWork.folder.noLead' || key.startsWith('session.participants.bulk.summary')
                || key === 'sessionWork.folder.summaryUnconfirmed' ? `${key}(${params?.count})`
                : key === 'stepIn.show.ledBy' ? `${key}(${params?.count}, ${params?.lead})`
                : key === 'sessionWork.folder.leadInstruction' ? 'Lead these from here. They keep what they have.'
                : key === 'errors.errorWithCode' ? `${params?.message} (${params?.code})`
                : key === 'sessionWork.row.reportsTo' ? `${key}(${params?.lead})` : key,
        });
    },
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
const { back, params, push, readRow, machineRpc } = vi.hoisted(() => ({
    params: {} as { serverId?: string; folderId?: string }, push: vi.fn(), back: vi.fn(), readRow: vi.fn(), machineRpc: vi.fn(),
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => `/session-folder/${params.folderId}`, params: () => params, router: { push, back } }).module;
});
vi.mock('@/components/ui/popover/Popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal<typeof import('@/components/ui/popover/Popover')>);
});
vi.mock('@/utils/sessions/sessionUtils', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/sessions/sessionUtils')>();
    return { ...actual, getSessionWorkContextParts: (...args: Parameters<typeof actual.getSessionWorkContextParts>) => {
        readRow(args[0].id);
        return actual.getSessionWorkContextParts(...args);
    } };
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const { createExistingSessionDirectoryPreflightResult } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    return createServerScopedMachineRpcBoundaryMock(async ({ method, payload }) => {
        machineRpc(method);
        if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
            return createExistingSessionDirectoryPreflightResult(payload);
        }
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
                codex: { id: 'codex', title: 'Codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
            } } };
        }
        throw new Error(`Unexpected Machine RPC: ${method}`);
    });
});
installDisconnectedServerSocketBoundary();
afterEach(standardCleanup);

const { Modal } = await import('@/modal');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
const { WorkspaceRouteBody } = await import('@/app/(app)/session-folder/[folderId]');

it.each([
    'work controls', 'a new send beside a failure', 'another lead', 'Board menu', 'a question', 'starts a new lead and retries a refusal', 'shows the start failure before adoption', 'opens New Session without saved placement',
    'starts on the computer with the Project when nothing else is chosen', 'opens New Session when that computer is gone',
    'opens New Session when Home refuses the computer before starting',
    'gives the rest to the lead it already has', 'puts twenty Sessions under a lead with one press',
] as const)(
    'opens independent folder work and exercises %s', async (scenario) => {
    const phoneScenario = scenario !== 'work controls' && scenario !== 'a new send beside a failure';
    const computerGone = scenario === 'opens New Session when that computer is gone';
    const homeRefusedComputer = scenario === 'opens New Session when Home refuses the computer before starting';
    const inProject = computerGone || homeRefusedComputer || scenario === 'starts on the computer with the Project when nothing else is chosen';
    const hasLead = scenario === 'gives the rest to the lead it already has';
    const rejectsStart = scenario === 'shows the start failure before adoption';
    const leadsTwenty = scenario === 'puts twenty Sessions under a lead with one press';
    const leading = scenario === 'starts a new lead and retries a refusal' || rejectsStart || inProject || hasLead || leadsTwenty;
    const actionsSettingsV1 = { v: 1 as const, actions: {}, approvalWaivedSurfaces: {
        [SESSION_SPAWN_NEW_ACTION_ID_V1]: ['ui' as const],
        ...(leadsTwenty ? {} : { 'session.manager.set': ['ui' as const] }),
    } };
    const currentLeads = new Map<string, string>();
    const relationWrites: string[] = [];
    const births: unknown[] = [];
    const requestPaths: string[] = [];
    const folderId = 'folder-one';
    const title = 'Independent Sessions';
    const serverUrl = phoneScenario ? 'https://work-folder-lead.test' : 'https://work-folder.test';
    const serverIdentityId = phoneScenario ? 'srv_work_folder_lead' : 'srv_work_folder';
    const accountId = phoneScenario ? 'folder-lead-account' : 'folder-account';
    const machine = createMachineFixture({ id: 'lead-machine', active: true, activeAt: Date.now() });
    let refuse = !hasLead && !leadsTwenty;
    const projectRefs = () => [{ id: 'shop', serverId, projectKey: 'shop', machineId: computerGone ? 'gone' : machine.id, rootPath: '/work', createdAtMs: 1 }];
    const spawn = leading ? await createExternalActionAccountHttpBoundary({
        serverUrl, serverIdentityId, accountId, machineId: machine.id, machine,
        installationId: 'lead-installation', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, tokenEpoch: 0,
        requesterInvocation: 'optional',
        execute(input) {
            births.push(input);
            if (rejectsStart) return { type: 'error', code: 'spawn_failed', retryable: false };
            sessions.push(createSessionFixture({ id: 'new-lead', serverId, runtimePlacement: { kind: 'home' },
                metadata: { name: title, host: 'runner', path: '/work', flavor: 'codex' } }));
            publishMembers([...ids, 'new-lead'], 2);
            return { type: 'success', disposition: 'created', sessionId: 'new-lead',
                executionTarget: { serverId: serverIdentityId, machineId: machine.id },
                organizationPlacement: { sectionId: folderId, tagIds: [] },
                initialInput: { status: 'accepted', localId: 'lead-instruction' } };
        },
    }) : null;
    if (hasLead) currentLeads.set('member-0', 'outside');
    if (scenario === 'another lead') currentLeads.set('member-1', 'outside');
    const sent: { id: string; message: string }[] = [];
    const stopped: string[] = [];
    let mixedAttempt = false;
    let sessions: ReturnType<typeof createSessionFixture>[] = [];
    const home = await restoreServerAccountForTest({
        serverUrl, serverIdentityId, accountId,
        ...(leading ? { credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) } } : {}),
        request: createSessionReadBatchFetchBoundary(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (leading) requestPaths.push(path);
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json(leading
                ? { content: { t: 'plain', v: { actionsSettingsV1 } }, version: 2 } : { content: null, version: 0 });
            if (spawn) {
                if (path === '/v1/features' || path === '/v1/features/authenticated') {
                    return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } }));
                }
                if (homeRefusedComputer && path === `/v1/actions/${SESSION_SPAWN_NEW_ACTION_ID_V1}`) {
                    return Response.json({ error: 'invalid_request', code: 'target_unavailable' }, { status: 403 });
                }
                const response = await spawn.handle(new URL(String(url)), init);
                if (response) return response;
                const bootstrap = createEmptyAccountBootstrapHttpResponse(path, init) ?? createEmptyAccountMigrationCensusHttpResponse(path, init);
                if (bootstrap) return bootstrap;
            }
            if (inProject && path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: projectRefs() }));
            if (inProject && path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) return Response.json({ status: 'absent' });
            const eligibility = /^\/v1\/sessions\/(member-\d+)\/manager\/options$/.exec(path);
            if (leading && eligibility) {
                const sessionId = eligibility[1]!;
                return Response.json({ sessionId, currentManagerSessionId: currentLeads.get(sessionId) ?? null,
                    candidates: [refuse && sessionId === 'member-1' ? { sessionId: 'new-lead', allowed: false, reason: 'pairwise' }
                        : { sessionId: hasLead ? 'outside' : 'new-lead', allowed: true }] });
            }
            const write = /^\/v1\/sessions\/(member-\d+)\/manager$/.exec(path);
            if (leading && write) {
                const sessionId = write[1]!;
                const body = JSON.parse(String(init?.body));
                if (body.expectedManagerSessionId !== (currentLeads.get(sessionId) ?? null)) {
                    return Response.json({ ok: false, error: 'manager_cas_conflict' }, { status: 409 });
                }
                currentLeads.set(sessionId, body.managerSessionId);
                relationWrites.push(sessionId);
                return Response.json({ ok: true, sessionId, managerSessionId: body.managerSessionId, attachedAt: 1 });
            }
            const session = sessions.find(row => path === `/v2/sessions/${row.id}`);
            if (session) {
                const fixture = createPlainSessionByIdResponseFixture(session);
                return Response.json({ session: { ...fixture.session, runtimePlacement: session.runtimePlacement, latestTurnId: session.latestTurnId } });
            }
            const actionId = path === `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}` ? SESSION_MESSAGE_SEND_ACTION_ID_V1
                : path === `/v1/actions/${SESSION_STOP_ACTION_ID_V1}` ? SESSION_STOP_ACTION_ID_V1 : null;
            if (!actionId) return Response.json({}, { status: 404 });
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
            const input = getActionSpec(actionId).inputSchema.parse(envelope.input);
            if (typeof input.sessionId !== 'string') throw new Error('Expected one Session address at the Home');
            if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
                if (!('message' in input) || !input.localId) throw new Error('Expected a keyed message');
                sent.push({ id: input.sessionId, message: input.message });
                if (mixedAttempt && input.sessionId !== 'member-0') {
                    const result = input.sessionId === 'member-1'
                        ? { status: 'rejected', code: 'session_input_target_unavailable' }
                        : { status: 'outcomeUnknown', localId: input.localId, code: 'session_input_action_execution_failed' };
                    return Response.json({ v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result: SessionMessageSendResultV1Schema.parse(result) } });
                }
                return Response.json({ v: 1, actionId, requestId: envelope.requestId,
                    execution: { ok: true, result: { status: 'accepted', localId: input.localId } } });
            }
            stopped.push(input.sessionId);
            return Response.json({ v: 1, actionId, requestId: envelope.requestId,
                execution: { ok: true, result: { sessionId: input.sessionId, stopped: true } } });
        }),
    });
    const initial = storage.getState();
    const serverId = home.serverId;
    const now = Date.now();
    sessions = Array.from({ length: leadsTwenty ? 20 : phoneScenario ? 3 : 12 }, (_, index) => {
        const id = `member-${index}`;
        return createSessionFixture({
            id, serverId, createdAt: now - index, runtimePlacement: { kind: 'home' },
            ...(currentLeads.has(id) ? { manager: { sessionId: currentLeads.get(id)! } } : {}),
            metadata: { name: `Folder member ${index}`, host: 'runner', path: '/work', flavor: 'codex' },
            active: true, activeAt: now, presence: 'online', latestTurnId: id,
            latestTurnStatus: leading && id === 'member-2' ? 'completed' : 'in_progress', latestTurnStatusObservedAt: now,
            ...(scenario === 'a question' && index === 0 ? {
                viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'full' } }),
                agentState: { requests: { asks: { tool: 'AskUserQuestion', kind: 'user_action', createdAt: now, turnId: id,
                    questionV1: { mode: 'wait', type: 'decision', lasting: false },
                    arguments: { questions: [{ id: 'money', selection: 'single', required: true, question: 'Send the second payment back?', options: [
                        { id: 'yes', label: 'Send it back', description: 'The person gets it today' }, { id: 'no', label: 'Keep both', description: 'Both orders go out' },
                    ] }] } } } },
            } : {}),
        });
    });
    const ids = sessions.map(session => session.id);
    const outsider = createSessionFixture({ id: 'outside', serverId,
        metadata: { name: 'Existing coordinator', host: 'runner', path: '/work', flavor: 'codex' } });
    const hidden = createSessionFixture({ id: 'hidden', serverId, access: createSessionAccessFixture('view', { readTranscript: false }) });
    const inventory = [...sessions, outsider, hidden];
    const rows = Object.fromEntries(inventory.map(session => [session.id, buildSessionListRenderableFromSession(session)]));
    storage.setState({
        sessions: Object.fromEntries(inventory.map(session => [session.id, session])),
        sessionListRowsByServerId: { [serverId]: rows },
    });
    const otherFolderId = 'another-folder';
    const publishMembers = (members: readonly string[], version: number) => {
        const snapshot = buildSessionOrganizationSnapshotFromLegacyTestSettings({
            serverId, sessionFoldersV1: { folders: [
                { id: 'parent', workspace: inProject ? { t: 'workspaceRef', serverId, workspaceRefId: 'shop' } : leading ? { t: 'workspaceScope', serverId, machineId: machine.id, rootPath: '/work' } : null, parentId: null, name: 'Parent', createdAt: 1, updatedAt: 1 },
                { id: folderId, workspace: null, parentId: 'parent', name: title, createdAt: 1, updatedAt: 1 },
                { id: otherFolderId, workspace: null, parentId: 'parent', name: 'Other', createdAt: 1, updatedAt: 1 },
            ] },
            folderAssignmentsBySessionId: Object.fromEntries([...members.map(id => [id, folderId]), ['hidden', folderId], ['outside', hasLead ? folderId : otherFolderId]]),
        });
        storage.getState().applySessionOrganizationSnapshot(serverId, { ...snapshot, version }, { includeAllFolderAssignments: true });
    };
    await act(async () => {
        if (spawn) {
            await publishMachineInventoryForTest({ serverId, accountId }, [spawn.machineProjection]);
            rememberLastUsedBackendSelection({ serverId, accountId }, { lastUsedAgent: 'codex',
                lastUsedBackendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
            await storage.getState().activateSettingsScope({ serverId, accountId });
            if (inProject) applyProjectAccountRowsFixture(storage, { workspaceRefs: projectRefs() });
            storage.getState().applySettingsLocal({ actionsSettingsV1 });
        }
        publishMembers(ids, 1);
    });
    const render = (folder = folderId) => {
        const address = buildSessionFolderWorkHref(serverId, folder);
        const route = matchWorkspaceDestinationRoute(address);
        expect(route).toEqual({ routeKey: 'session-folder/[folderId]', params: { folderId: folder } });
        params.folderId = decodeURIComponent(new URL(address, 'https://app.test').pathname.split('/').at(-1)!);
        params.serverId = new URL(address, 'https://app.test').searchParams.get('serverId') ?? undefined;
        return renderScreen(<WorkspaceRouteBody />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={home.credentials}>{children}</InjectedAuthProvider>,
        });
    };
    let screen: Awaited<ReturnType<typeof render>> | undefined;
    const { Dimensions } = await import('react-native');
    const viewport = phoneScenario ? vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 }) : null;
    try {
        readRow.mockClear();
        screen = await render();
        const first = screen;
        await vi.waitFor(() => {
            expect(first.getTextContent()).toContain(title);
            const ready = leadsTwenty ? 'folder-work-lead'
                : phoneScenario ? 'session-work-wide-list' : 'session-work-board:column:working';
            expect(first.findByTestId(ready)).toBeTruthy();
        });
        if (scenario === 'starts on the computer with the Project when nothing else is chosen') {
            await first.pressByTestIdAsync('folder-work-lead');
            await vi.waitFor(() => expect(births, first.getTextContent()).toEqual([expect.objectContaining({
                executionTarget: expect.objectContaining({ machineId: machine.id }), directory: { kind: 'path', path: '/work' },
            })]));
            await vi.waitFor(() => expect(relationWrites.sort()).toEqual(['member-0', 'member-2']));
            return;
        }
        if (hasLead) {
            await first.pressByTestIdAsync('folder-work-lead');
            await vi.waitFor(() => {
                expect(relationWrites.sort(), first.getTextContent()).toEqual(['member-1', 'member-2']);
                expect(new Set(currentLeads.values())).toEqual(new Set(['outside']));
                expect(first.findByTestId('folder-work-lead-started')).toBeTruthy();
            });
            expect(births).toEqual([]);
            return;
        }
        if (scenario === 'opens New Session without saved placement' || computerGone || homeRefusedComputer) {
            await first.pressByTestIdAsync('folder-work-lead');
            await vi.waitFor(() => {
                expect(push, first.getTextContent()).toHaveBeenLastCalledWith({
                    pathname: '/new', params: expect.objectContaining({ sectionId: folderId, draftId: expect.any(String) }),
                });
                const draftId = push.mock.lastCall?.[0].params.draftId;
                expect(readNewSessionDraftFromRepository({ scope: { serverId, accountId }, draftId })?.input)
                    .toBe('Lead these from here. They keep what they have.');
            });
            if (homeRefusedComputer) expect(requestPaths).toContain(`/v1/actions/${SESSION_SPAWN_NEW_ACTION_ID_V1}`);
            expect(births).toEqual([]);
            expect(relationWrites).toEqual([]);
            expect(currentLeads.size).toBe(0);
            return;
        }
        if (rejectsStart) {
            await first.pressByTestIdAsync('folder-work-lead');
            await vi.waitFor(() => expect(first.getTextContent()).toContain('newSession.failedToStart'));
            expect(births).toHaveLength(1);
            expect(relationWrites).toEqual([]);
            expect(requestPaths.some(path => path.endsWith('/manager/options'))).toBe(false);
            expect(first.findByTestId('folder-work-lead')).toBeTruthy();
            return;
        }
        if (leadsTwenty) {
            const questions = vi.mocked(Modal.show).mock.calls.length;
            await first.pressByTestIdAsync('folder-work-lead');
            await vi.waitFor(() => {
                expect(births).toHaveLength(1);
                expect(vi.mocked(Modal.show)).toHaveBeenCalledTimes(questions);
                expect([...relationWrites].sort()).toEqual([...ids].sort());
                expect([...currentLeads.values()]).toEqual(Array.from({ length: 20 }, () => 'new-lead'));
                expect(first.getTextContent()).toContain('stepIn.show.ledBy(20, Codex)');
            });
            return;
        }
        if (leading) {
            await first.pressByTestIdAsync('folder-work-lead');
            await vi.waitFor(() => {
                expect(births, JSON.stringify({
                    screen: first.getTextContent(), routes: push.mock.calls.map(([route]) => route), requestPaths: [...new Set(requestPaths)], machineRpc: machineRpc.mock.calls, approval: vi.mocked(Modal.show).mock.lastCall?.[0]?.component?.name,
                })).toEqual([expect.objectContaining({ title, agentTarget: expect.objectContaining({ identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }), initialInput: expect.objectContaining({
                    text: 'Lead these from here. They keep what they have.',
                }), organizationPlacement: { sectionId: folderId, tagIds: [] } })]);
                expect(relationWrites.sort(), JSON.stringify({
                    screen: first.getTextContent(), requestPaths: [...new Set(requestPaths)],
                    leadRow: storage.getState().sessionListRowsByServerId[serverId]?.['new-lead']?.id,
                    leadSession: storage.getState().sessions['new-lead']?.serverId,
                    approval: vi.mocked(Modal.show).mock.lastCall?.[0]?.component?.name,
                })).toEqual(['member-0', 'member-2']);
                expect(first.getTextContent()).toContain('entityDragDrop.reasons.pairwise');
            });
            expect(first.findByTestId('folder-work-lead-started')).toBeNull();
            refuse = false;
            await first.pressByTestIdAsync('folder-work-lead');
            await vi.waitFor(() => {
                expect([...currentLeads]).toHaveLength(3);
                expect(new Set(currentLeads.values())).toEqual(new Set(['new-lead']));
                expect(first.findByTestId('folder-work-lead')).toBeNull();
                expect(first.getTextContent()).toContain('stepIn.show.ledBy(3, Codex)');
                expect(first.getTextContent()).toContain('Folder member 1');
                expect(first.findByTestId('folder-work-view:map')).toBeTruthy();
                expect(first.findByTestId('folder-work-view:flow')).toBeTruthy();
                // The words go to the lead now; asking who should get them is over.
                expect(first.findByTestId('folder-work-message.input')?.props.placeholder).toBe('sessionWork.computers.writeTo');
                expect(first.findByTestId('folder-work-to-all')).toBeNull();
                // It says that nobody started again, until somebody closes it.
                expect(first.findByTestId('folder-work-lead-started')).toBeTruthy();
            });
            await first.pressByTestIdAsync('folder-work-lead-started-close');
            // Every Session stands on the Map, and in Flow at the step it has reached.
            await first.pressByTestIdAsync('folder-work-view:map');
            expect(ids.map(id => first.findByTestId(`folder-work-map-session:session:${id}`) !== null)).toEqual([true, true, true]);
            expect(first.getTextContent()).toContain('workStatus.pieces.ready_for_review');
            expect(first.getTextContent()).not.toContain('workStatus.pieces.done');
            await first.pressByTestIdAsync('folder-work-view:flow');
            await act(async () => first.findByTestId('session-work-flow')?.props.onLayout({ nativeEvent: { layout: { width: 390, height: 600 } } }));
            expect(first.findByTestId('session-work-flow-part:step:working')).toBeTruthy();
            await first.pressByTestIdAsync('folder-work-view:list');
            expect(first.findByTestId('folder-work-lead-started')).toBeNull();
            expect(births).toHaveLength(1);
            expect(relationWrites.sort()).toEqual(['member-0', 'member-1', 'member-2']);
            await act(async () => first.changeTextByTestId('folder-work-message.input', 'Start with the dishwasher'));
            await pressTestInstanceAsync(first.findByTestId('folder-work-message.send')!);
            await vi.waitFor(() => expect(sent).toEqual([{ id: 'new-lead', message: 'Start with the dishwasher' }]));
            // Somebody takes every Session out from under it: the open page says so and offers a new lead.
            const reportTo = (manager: string | null) => act(async () => storage.setState(state => {
                const change = <T extends object>(rows: Record<string, T>) => Object.fromEntries(Object.entries(rows)
                    .map(([id, row]) => [id, ids.includes(id) ? { ...row, manager: manager ? { sessionId: manager } : null } : row]));
                return { sessions: change(state.sessions), sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
                    [serverId]: change(state.sessionListRowsByServerId[serverId] ?? {}) } };
            }));
            await reportTo('new-lead');
            expect(first.getTextContent()).toContain('stepIn.show.ledBy(3, Codex)');
            await reportTo(null);
            await vi.waitFor(() => expect(first.getTextContent()).toContain('sessionWork.folder.noLead(4)'));
            expect(first.getTextContent()).toContain('sessionWork.folder.letAgentLead');
            currentLeads.clear();
            await first.pressByTestIdAsync('folder-work-lead');
            await vi.waitFor(() => expect(births).toHaveLength(2));
            expect(births[1]).not.toMatchObject({ creationKey: (births[0] as { creationKey: string }).creationKey });
            return;
        }
        if (phoneScenario) {
            if (scenario === 'a question') {
                await vi.waitFor(() => expect(first.findByTestId('session-work-question:session:member-0')).toBeTruthy());
                await vi.waitFor(() => expect(first.findByTestId('session-work-answer:session:member-0.choice:1')).toBeTruthy());
                expect(first.getTextContent()).toContain('Send the second payment back?');
                // It is asked once: no row beside its card.
                expect(first.findByTestId('session-work-piece:session:member-0')).toBeNull();
                expect(first.findByTestId('session-work-piece:session:member-1')).toBeTruthy();
                return;
            }
            if (scenario === 'another lead') {
                expect(currentLeads.get('member-1')).toBe('outside');
                expect(first.getTextContent()).toContain('sessionWork.row.reportsTo(Existing coordinator)');
                await first.pressByTestIdAsync('session-work-more:session:member-1');
                const move = 'session-work-put-under:session:member-1';
                await vi.waitFor(() => expect(first.findByTestId(move)).toBeTruthy());
                await first.pressByTestIdAsync(move);
                await vi.waitFor(() => {
                    expect(vi.mocked(Modal.show).mock.lastCall?.[0]?.props).toMatchObject({ serverId, sessionId: 'member-1' });
                });
                return;
            }
            // The page heads itself, so its head is the way back to the list.
            await first.pressByTestIdAsync('folder-work-back');
            expect(back).toHaveBeenCalled();
            await first.pressByTestIdAsync('folder-work-view:board');
            // Supply native measurements so the renderer can mount the Board's visible cards.
            const measure = (node: ReturnType<typeof first.findHostByTestId> | undefined, width: number) => {
                node?.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width, height: 600 } } });
            };
            await act(async () => {
                measure(first.findHostByTestId('session-work-board'), 390);
                measure(first.findHostByTestId('session-work-board:stage'), 390);
                const column = first.findHostByTestId('session-work-board:column:working');
                measure(column?.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function').at(-1), 300);
            });
            await first.pressByTestIdAsync('session-work-more:session:member-1');
            await vi.waitFor(() => {
                expect(first.findByTestId('session-work-stop:session:member-1')).toBeTruthy();
                expect(first.getTextContent()).toContain('sessionInfo.archiveSession');
                expect(first.getTextContent()).toContain('sessionWork.folder.moveOut');
            });
            await first.pressByTestIdAsync('session-work-stop:session:member-1');
            await vi.waitFor(() => expect(stopped).toEqual(['member-1']));
            return;
        }
        expect([...new Set(readRow.mock.calls.map(([id]) => id))].sort()).toEqual([...ids].sort());
        readRow.mockClear();
        act(() => { storage.setState(state => ({ settings: { ...state.settings } })); });
        expect(readRow).not.toHaveBeenCalled();
        await pressTestInstanceAsync(first.findByTestId('folder-work-view:list')!);
        expect(first.findByTestId('session-work-wide-list')).toBeTruthy();
        await first.pressByTestIdAsync('session-work-piece-section-more:working');
        expect(ids.filter(id => first.findByTestId(`session-work-piece:session:${id}`))).toHaveLength(12);
        await pressTestInstanceAsync(first.findByTestId('session-work-piece:session:member-0')!);
        expect(push).toHaveBeenCalledWith(buildScopedSessionRouteHref({ serverId, sessionId: 'member-0' }));
        await first.pressByTestIdAsync('folder-work-to-all');
        expect(first.findByTestId('folder-work-to-all')).toBeNull();
        expect(first.findByTestId('folder-work-message.input')?.props.placeholder).toBe('sessionWork.folder.recipients');
        await first.pressByTestIdAsync('work-selection-end');
        await pressTestInstanceAsync(first.findByTestId('session-work-choose:session:member-0')!);
        expect(first.findByTestId('folder-work-message.input')?.props.placeholder).toBe('session.collaboration.discussion.controls.writeTo');
        await pressTestInstanceAsync(first.findByTestId('session-work-choose:session:member-1')!);
        expect(first.findByTestId('folder-work-message.input')?.props.placeholder).toBe('sessionWork.folder.recipients');
        await act(async () => first.changeTextByTestId('folder-work-message.input', 'Proceed independently'));
        await pressTestInstanceAsync(first.findByTestId('folder-work-message.send')!);
        await vi.waitFor(() => expect([...sent].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
            { id: 'member-0', message: 'Proceed independently' }, { id: 'member-1', message: 'Proceed independently' },
        ]));
        await vi.waitFor(() => expect(first.findByTestId('folder-work-message.input')?.props.value).toBe(''));
        await pressTestInstanceAsync(first.findByTestId('session-work-choose:session:member-2')!);
        const words = 'Keep exactly these words';
        sent.length = 0;
        mixedAttempt = true;
        await act(async () => first.changeTextByTestId('folder-work-message.input', words));
        await pressTestInstanceAsync(first.findByTestId('folder-work-message.send')!);
        await vi.waitFor(() => expect(first.getTextContent()).toContain('session.participants.bulk.summaryNotSent'));
        expect(first.findByTestId('folder-work-message.input')?.props.value).toBe(words);
        expect(first.getTextContent()).toContain('sessionWork.folder.summaryUnconfirmed');
        expect(first.findByTestId('folder-work-send-summary')?.props.children).toBe(
            'session.participants.bulk.summaryNotSent(1) · session.participants.bulk.summarySent(1) · sessionWork.folder.summaryUnconfirmed(1)',
        );
        mixedAttempt = false;
        if (scenario === 'a new send beside a failure') {
            const send = 'folder-work-message.send';
            expect(first.findHostByTestId(send)?.props.disabled).toBe(true);
            for (const id of ['member-0', 'member-1', 'member-2']) {
                await first.pressByTestIdAsync(`session-work-choose:session:${id}`);
            }
            await first.pressByTestIdAsync('session-work-choose:session:member-3');
            expect(first.findHostByTestId(send)?.props.disabled).toBe(false);
            expect(first.findByTestId('folder-work-send-retry')).toBeTruthy();
            await first.pressByTestIdAsync(send);
            await vi.waitFor(() => {
                expect(sent.at(-1)).toEqual({ id: 'member-3', message: words });
                expect(first.findByTestId('folder-work-send-summary')?.props.children).toBe(
                    'session.participants.bulk.summaryNotSent(1) · session.participants.bulk.summarySent(2) · sessionWork.folder.summaryUnconfirmed(1)',
                );
            });
            expect(first.findByTestId('folder-work-message.input')?.props.value).toBe(words);
            expect(first.findByTestId('folder-work-send-retry')).toBeTruthy();
            const details = first.findAllByProps({ accessibilityLabel: 'common.details' })
                .find(node => typeof node.props.onPress === 'function');
            await pressTestInstanceAsync(details, 'send details');
            expect(first.getTextContent()).toContain('Folder member 1 · session.participants.bulk.stateNotSent');
            const priorSends = sent.length;
            await first.pressByTestIdAsync('folder-work-send-retry');
            await vi.waitFor(() => expect(first.findByTestId('folder-work-message.input')?.props.value).toBe(''));
            expect(sent.slice(priorSends)).toEqual([{ id: 'member-1', message: words }]);
            return;
        }
        await first.pressByTestIdAsync('folder-work-send-retry');
        await vi.waitFor(() => expect(first.findByTestId('folder-work-message.input')?.props.value).toBe(''));
        expect(sent.map(({ id, message }) => [id, message]).sort()).toEqual([
            ['member-0', words], ['member-1', words], ['member-1', words], ['member-2', words],
        ]);
        expect(first.findByTestId('folder-work-send-retry')).toBeNull();
        await pressTestInstanceAsync(first.findByTestId('session-work-more:session:member-1')!);
        await vi.waitFor(() => expect(first.findByTestId('session-work-stop:session:member-1'), first.getTextContent()).toBeTruthy());
        await first.pressByTestIdAsync('session-work-stop:session:member-1');
        await vi.waitFor(() => expect(stopped).toEqual(['member-1']));

        await act(async () => storage.setState({
            sessionListRowsByServerId: { [serverId]: {
                ...rows, 'member-0': { ...rows['member-0']!, archivedAt: now },
            } },
        }));
        await act(async () => publishMembers(ids.filter(id => id !== 'member-1'), 2));
        expect(ids.filter(id => first.findByTestId(`session-work-piece:session:${id}`))).toEqual(ids.slice(2));
        await first.unmount();
        screen = await render();
        expect(screen.findByTestId('session-work-wide-list')).toBeTruthy();
        await pressTestInstanceAsync(screen.findByTestId('folder-work-view:board')!);
        expect(screen.findByTestId('session-work-board:column:working')).toBeTruthy();
        await screen.unmount();
        screen = await render(otherFolderId);
        expect(screen.findByTestId('session-work-wide-list')).toBeTruthy();
    } finally {
        viewport?.mockRestore();
        await screen?.unmount();
        storage.setState(initial, true);
        await home.dispose();
    }
}, 30_000);

it.each([false, true])('opens an off-page member by the folder address (second Home: %s)', async (secondHome) => {
    const activeUrl = 'https://work-folder-page.test';
    const otherUrl = 'https://work-folder-other.test';
    const otherIdentity = 'srv_work_folder_other';
    const folderId = 'deep-folder';
    const requested: { origin: string; authorization: string | null }[] = [];
    const initial = storage.getState();
    const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
    const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const otherCredentials = { token: createAccountTokenForTests('folder-other-account') };
    let undoOther: (() => Promise<unknown>) | undefined;
    let otherId: string | undefined;
    let snapshot: ReturnType<typeof buildSessionOrganizationSnapshotFromLegacyTestSettings> | undefined;
    let offPage: ReturnType<typeof createSessionFixture> | undefined;
    const home = await restoreServerAccountForTest({
        serverUrl: activeUrl, serverIdentityId: 'srv_work_folder_page', accountId: 'folder-page-account',
        additionalRequestOrigins: [otherUrl],
        prepareHome: async () => {
            if (!secondHome) return;
            await upsertServerProfileOnly({ serverUrl: otherUrl, name: 'Other Folder Home' });
            otherId = (await setServerProfileIdentityForUrl(otherUrl, otherIdentity))?.id;
            if (!otherId) throw new Error('Second Home did not get its own profile');
            const receipt = await TokenStorage.setCredentialsForServerUrlWithRollback(
                otherUrl, { serverId: otherIdentity }, otherCredentials,
            );
            if (!receipt) throw new Error('Second Home credential was not stored');
            undoOther = () => receipt.rollback();
        },
        request: async (target, init) => {
            const url = new URL(String(target));
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (url.pathname === '/v2/session-organization' && url.origin === otherUrl && snapshot) return Response.json({ snapshot });
            if (url.pathname === '/v2/sessions/off-page' && offPage) {
                requested.push({ origin: url.origin, authorization: new Headers(init?.headers).get('authorization') });
                return Response.json(createPlainSessionByIdResponseFixture(offPage));
            }
            return null;
        },
    });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        const serverId = otherId ?? home.serverId;
        const make = (id: string, name: string) => createSessionFixture({
            id, serverId, createdAt: 1, metadata: { name, host: 'runner', path: '/work', flavor: 'codex' },
        });
        const onPage = make('on-page', 'Listed member');
        offPage = make('off-page', 'Off-page member');
        const hidden = { ...make('hidden-page', 'Private member'), access: createSessionAccessFixture('view', { readTranscript: false }) };
        snapshot = buildSessionOrganizationSnapshotFromLegacyTestSettings({
            serverId, sessionFoldersV1: { folders: [
                { id: 'parent', workspace: null, parentId: null, name: 'Parent', createdAt: 1, updatedAt: 1 },
                { id: folderId, workspace: null, parentId: 'parent', name: 'Deep folder', createdAt: 1, updatedAt: 1 },
            ] },
            folderAssignmentsBySessionId: { [onPage.id]: folderId, [offPage.id]: folderId, [hidden.id]: folderId },
        });
        await act(async () => {
            storage.setState({
                sessions: {},
                sessionListRowsByServerId: { [serverId]: {
                    [onPage.id]: buildSessionListRenderableFromSession(onPage),
                    [hidden.id]: buildSessionListRenderableFromSession(hidden),
                } },
            });
            if (!secondHome) storage.getState().applySessionOrganizationSnapshot(serverId, snapshot!, { includeAllFolderAssignments: true });
        });
        const address = new URL(buildSessionFolderWorkHref(serverId, folderId), 'https://app.test');
        params.folderId = decodeURIComponent(address.pathname.split('/').at(-1)!);
        params.serverId = address.searchParams.get('serverId') ?? undefined;
        screen = await renderScreen(<WorkspaceRouteBody />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={home.credentials}>{children}</InjectedAuthProvider>,
        });
        const folderScreen = screen;
        await vi.waitFor(() => expect(folderScreen.getTextContent()).toContain('Listed member'));
        await vi.waitFor(() => expect(folderScreen.getTextContent()).toContain('Off-page member'));
        expect(folderScreen.getTextContent()).not.toContain('Private member');
        expect(folderScreen.getTextContent()).toContain('sessionWork.folder.noLead(2)');
        expect(requested).toEqual([{ origin: secondHome ? otherUrl : activeUrl,
            authorization: `Bearer ${secondHome ? otherCredentials.token : home.credentials.token}` }]);
    } finally {
        await screen?.unmount();
        storage.setState(initial, true);
        await undoOther?.();
        await home.dispose();
    }
}, 30_000);
