// @vitest-environment jsdom
import { afterAll, expect, it, vi } from 'vitest';
import Module, { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Clipboard from 'expo-clipboard';
import { Linking } from 'react-native';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DECISION_ACTION_IDS, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKSPACE_ACTION_IDS } from '@happier-dev/protocol/actions/workspaceActionIdsV1';
import { CLIPBOARD_ACTION_IDS } from '@happier-dev/protocol/actions/clipboardActionIdsV1';
import { EXTERNAL_LINK_ACTION_IDS } from '@happier-dev/protocol/actions/externalLinkActionIdsV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import * as demoStorage from './demoStorage';

const retainedStorage = window.localStorage;
retainedStorage.setItem('persisted-account-sentinel', 'retained');
vi.stubEnv('EXPO_PUBLIC_HAPPIER_DEMO_BUILD', '1');
// The RN test shim reads an already loaded CJS cache entry for Metro's
// synchronous require. Give it the real exports from the Vitest module graph.
const requireCache = createRequire(import.meta.url).cache;
const storageFilename = resolve(dirname(fileURLToPath(import.meta.url)), 'demoStorage.ts');
const previousStorageModule = requireCache[storageFilename];
const storageModule = new Module(storageFilename);
storageModule.exports = demoStorage;
storageModule.loaded = true;
requireCache[storageFilename] = storageModule;
try {
    await import('@/boot/installDemoStorageAtEntry');
} finally {
    if (previousStorageModule) requireCache[storageFilename] = previousStorageModule;
    else delete requireCache[storageFilename];
    vi.unstubAllEnvs();
}

const restoreBrowserLocks = installBrowserStorageLockBoundary();
afterAll(restoreBrowserLocks);
const { bootDemoRuntime } = await import('./demoBoot');
const { storage } = await import('@/sync/domains/state/storage');
const syncRuntime = await import('@/sync/sync');
const { readDemoActionDispatch, dispatchDemoRpc } = await import('@/sync/runtime/demoDispatchSlots');
const { readCurrentServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
    await import('@/sync/domains/scope/serverCredentialAccountScope');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const defaultActions = await import('@/sync/ops/actions/defaultActionExecutor');
const { runtimeFetch } = await import('@/utils/system/runtimeFetch');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { sessionRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc');
const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { machineLanguageIntelligenceApplyAction } = await import('@/sync/ops/machineLanguageIntelligence');
const { createServerRequestWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
const { captureManualSessionLaunchLifetime } = await import('@/sync/ops/actions/sessionSpawnNewAction');
const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
const { ONBOARDING_SHOWCASE_MANIFEST } = await import('@/onboarding/showcase/manifest');
const { getShowcaseSeenVersion } = await import('@/onboarding/showcase/storage');
const { recordAppRailArrival } = await import('@/sync/domains/state/appRailArrivalsUiState');
const { readAccountEncryptionModeReadiness } = await import('@/sync/api/account/apiAccountEncryptionMode');
const { getSessionListQueryHomeAvailability } = await import('@/sync/domains/session/listing/sessionListQueryRuntime');
const { isArtifactInventoryLoaded, PROMPT_LIBRARY_ARTIFACT_KINDS } = await import('@/sync/domains/artifacts/artifactInventory');
const { readRunWindowPage } = await import('@/components/workflows/library/workflowLibraryReads');

it('starts Demo through its storage entry and serves a ready Home through the Action front door', async () => {
    expect(window.localStorage.getItem('persisted-account-sentinel')).toBeNull();
    expect(retainedStorage.getItem('persisted-account-sentinel')).toBe('retained');
    let now = Date.now();
    let nextTimer = 0;
    const timers = new Map<number, { at: number; callback: () => void }>();
    const advance = (elapsed: number) => {
        const target = now + elapsed;
        for (;;) {
            const next = [...timers].sort(([, a], [, b]) => a.at - b.at)[0];
            if (!next || next[1].at > target) break;
            const [id, timer] = next;
            now = timer.at;
            timers.delete(id);
            timer.callback();
        }
        now = target;
    };
    const clock = {
        now: () => now,
        setTimeout: (callback: () => void, delay: number) => {
            const id = ++nextTimer;
            timers.set(id, { at: now + delay, callback });
            return id as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimeout: (id: ReturnType<typeof setTimeout>) => { timers.delete(Number(id)); },
    };
    expect(readDemoActionDispatch()).toBeNull();
    expect(dispatchDemoRpc({ target: { kind: 'machine', id: 'machine' }, method: 'unhandled', payload: {} })).toBeNull();
    const { story, scope } = await bootDemoRuntime(new URL(location.href), clock);
    const { sync } = syncRuntime;
    expect(storage.getState().isDataReady).toBe(true);
    expect(isArtifactInventoryLoaded(storage.getState(), PROMPT_LIBRARY_ARTIFACT_KINDS)).toBe(true);
    expect(storage.getState()).toMatchObject({ settingsScope: scope, settingsVersion: expect.any(Number) });
    expect(storage.getState().sessionOrganizationSnapshotVersionByServerId[scope.serverId]).toBe(story.organization.version);
    expect(getShowcaseSeenVersion()).toBe(ONBOARDING_SHOWCASE_MANIFEST.showcaseVersion);
    expect(recordAppRailArrival(scope, 'deployments')).toBe(false);
    expect(recordAppRailArrival(scope, 'app-rail-machines')).toBe(false);
    expect(recordAppRailArrival(scope, 'monitoring')).toBe(false);
    expect(storage.getState().ordinarySessionListMembershipByServerId[scope.serverId]).toEqual(
        expect.arrayContaining(story.sessions.map(session => session.id)),
    );
    expect(getActiveServerSnapshot()).toMatchObject({ serverId: scope.serverId, serverUrl: location.origin });
    expect(getActiveServerSnapshot()).toMatchObject(getAppliedActiveServerSnapshot());
    expect(readCurrentServerCredentialAccountScopeLifetime(scope.serverId)?.scope).toEqual(scope);
    const accountLifetime = readCurrentServerCredentialAccountScopeLifetime(scope.serverId)!;
    await expect(readRunWindowPage('automationAttention', undefined, undefined, undefined, undefined, accountLifetime))
        .resolves.toMatchObject({ automationRuns: [], nextCursor: null });
    expect(getSessionListQueryHomeAvailability(scope.serverId)).toBe('online');
    expect(getSessionListQueryHomeAvailability('unrelated-home')).toBe('offline');
    expect(storage.getState().socketStatus).toBe('disconnected');
    // The in-process backend is the Home's endpoint, so reads gated on endpoint admission are issued.
    expect(storage.getState().endpointStatus).toBe('online');
    expect(sync.getCredentials()).toBeNull();
    await expect(sync.resumeSync('app-foreground')).resolves.toBeUndefined();
    expect(await sync.isInitialAccountReadPending(scope)).toBe(false);
    expect(sync.readOrdinarySessionListCoverage().coverage).toBe('complete');
    expect(sync.getSessionTargetWindowState(story.featuredSessionId).isWindowMode).toBe(false);
    const unusedCredentials = { token: 'unused' };
    expect(syncRuntime.syncHydrateLocalState(unusedCredentials)).toBeUndefined();
    await expect(syncRuntime.syncCreate(unusedCredentials)).rejects.toMatchObject({ code: 'demo_unavailable' });
    await expect(syncRuntime.syncRestore(unusedCredentials)).resolves.toBeUndefined();
    await expect(syncRuntime.syncSwitchServer(null)).rejects.toMatchObject({ code: 'demo_unavailable' });
    await expect(sync.fetchArtifactWithBody('unhandled')).rejects.toMatchObject({ code: 'demo_unavailable' });
    await expect(captureLazyActionAccountContext(scope.serverId)).rejects.toMatchObject({ code: 'demo_unavailable' });
    await expect(resolveServerCredentialAccountScope(scope.serverId)).resolves.toMatchObject({
        kind: 'bound', scope, lifetime: { scope },
    });
    const launch = await captureManualSessionLaunchLifetime(scope.serverId, new AbortController().signal);
    expect(launch.lifetime.scope).toEqual(scope);
    expect(launch.account).toBeUndefined();
    await expect(runtimeFetch('/health')).resolves.toMatchObject({ status: 200 });
    const request = createServerRequestWithServerScope({ serverId: scope.serverId,
        activeRequest: async () => { throw new Error('Demo request reached the live transport'); },
    });
    await expect(request('/health')).resolves.toMatchObject({ status: 200 });
    const features = FeaturesResponseSchema.parse(await (await runtimeFetch('/v1/features')).json());
    expect(readServerEnabledBit(features, 'workflows')).toBe(true);
    expect(readServerEnabledBit(features, 'voice')).toBe(false);
    for (const url of ['/v1/unimplemented', 'https://external.invalid/health']) {
        const refusal = await runtimeFetch(url);
        expect(refusal.ok).toBe(false);
        expect(await refusal.json()).toMatchObject({ ok: false, errorCode: 'demo_unavailable' });
    }

    const id = story.featuredSessionId;
    const session = () => storage.getState().sessions[id];
    const transcript = () => Object.values(storage.getState().sessionMessages[id].messagesById);
    const streamedRecord = story.featuredTurn[1];
    const streamText = () => transcript().find(message => message.localId === streamedRecord.localId);
    const requestId = story.pendingApproval.id;
    expect(session().agentState?.requests?.[requestId]).toBeUndefined();
    advance(1_200);
    expect(streamText()).toMatchObject({ kind: 'agent-text', text: 'I’ll stack the li' });
    advance(11_299);
    expect(streamText()).toMatchObject({ kind: 'agent-text', text: expect.stringContaining('while you scroll.') });
    expect(session().agentState?.requests?.[requestId]).toBeUndefined();
    advance(1);
    expect(session().agentState?.requests?.[requestId]?.tool).toBe('Bash');
    expect(timers.size).toBe(0);
    expect(transcript()).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'user-text', localId: story.featuredTurn[0].localId }),
        expect.objectContaining({ kind: 'tool-call', tool: expect.objectContaining({ name: 'Edit' }) }),
    ]));
    expect(transcript().filter(message => message.localId === story.featuredTurn[1].localId)).toHaveLength(1);

    const [, permissionAction] = DECISION_ACTION_IDS;
    const executor = defaultActions.createDefaultActionExecutor();
    const context = { surface: 'ui' as const, serverId: scope.serverId };
    const machineId = story.machines[0].id;
    const status = await executor.execute('session.status.get', { sessionId: id, readiness: true }, context);
    expect(status.ok && getActionSpec('session.status.get').outputSchema?.safeParse(status.result).success).toBe(true);
    expect(status).toMatchObject({ ok: true, result: { readiness: {
        status: 'ready', machine: { machineId }, agent: { agentId: 'claude' },
    } } });
    const refusal = { ok: false, errorCode: 'demo_unavailable' };
    await expect(machineRpcWithServerScope({ machineId, serverId: scope.serverId, method: 'demo.unknown', payload: {} }))
        .resolves.toMatchObject(refusal);
    await expect(apiSocket.machineRPC(machineId, 'demo.unknown', {})).resolves.toMatchObject(refusal);
    await expect(apiSocket.sessionRPC(id, 'demo.unknown', {})).resolves.toMatchObject(refusal);
    // The refusal is no method's result: it passes the shared Demo RPC seam without reaching a method decoder.
    await expect(dispatchDemoRpc({ target: { kind: 'machine', id: machineId }, method: 'demo.unknown', payload: {} },
        () => { throw new Error('decoded a refusal'); })).resolves.toMatchObject(refusal);
    await expect(machineLanguageIntelligenceApplyAction(machineId, {
        rootPath: '/repo', path: 'src/retry.ts', operation: { kind: 'rename', files: [{
            path: 'src/retry.ts', expectedHash: 'a'.repeat(64), edits: [{
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, text: 'retry',
            }],
        }] },
    }, { serverId: scope.serverId })).resolves.toMatchObject({ ok: false, errorCode: 'demo_unavailable' });
    const artifactId = story.artifacts[0].id;
    const signal = new AbortController().signal;
    const artifact = await defaultActions.readArtifactViewThroughAction(artifactId, scope, signal);
    expect(artifact?.artifact.body).toBeTruthy();
    const bodyVersion = artifact!.artifact.bodyVersion!;
    await expect(defaultActions.readArtifactViewThroughAction(artifactId, scope, signal, { bodyVersion }))
        .resolves.toMatchObject({ artifact: artifact!.artifact, latest: artifact!.artifact, savedAt: artifact!.artifact.updatedAt });
    await expect(defaultActions.readArtifactViewThroughAction(artifactId, scope, signal, { bodyVersion: bodyVersion + 1 }))
        .rejects.toMatchObject({ code: 'artifact_revision_unavailable' });
    const externalLink = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const copy = vi.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
    const tabsOpen = WORKSPACE_ACTION_IDS.find(id => id === 'workspace.tabs.open')!;
    const opened: unknown[] = [];
    const unmountWorkspace = registerMountedWorkspaceAction(async request => {
        expect(request.actionId).toBe(tabsOpen);
        expect(request.context?.authority).toBe('present_user');
        opened.push(request.input);
        return { ok: true };
    });
    try {
        const url = 'https://happier.dev/';
        await expect(executor.execute(EXTERNAL_LINK_ACTION_IDS[0], { url }, context))
            .resolves.toEqual({ ok: true, result: { status: 'opened' } });
        expect(externalLink).toHaveBeenCalledWith(url);
        await expect(executor.execute(CLIPBOARD_ACTION_IDS[0], { text: 'Northstar' }, context))
            .resolves.toEqual({ ok: true, result: { status: 'copied' } });
        expect(copy).toHaveBeenCalledWith('Northstar');
        const href = `/session/${id}`;
        await expect(executor.execute(tabsOpen, { href }, context)).resolves.toMatchObject({ ok: true });
        expect(opened).toEqual([expect.objectContaining({ href })]);
        await expect(executor.execute('desktop.windows.open', {}, context)).resolves.toMatchObject({
            ok: false, errorCode: 'demo_unavailable',
        });
    } finally {
        unmountWorkspace();
        copy.mockRestore();
        externalLink.mockRestore();
    }
    const pools = await executor.execute('machines.pools.list', {}, context);
    expect(pools.ok && getActionSpec('machines.pools.list').outputSchema?.safeParse(pools.result).success).toBe(true);
    expect(pools).toMatchObject({ ok: true, result: { pools: story.machinePools } });
    await expect(executor.execute('machines.pools.list', { projection: 'eligibility', memberMachineIds: [] }, context))
        .resolves.toMatchObject({ ok: true, result: { pools: [], memberEligibility: [] } });
    const prepared = await executor.prepare(permissionAction, { sessionId: id, requestId, decision: 'allow' }, context);
    expect(prepared.kind).toBe('ready');
    expect(session().agentState?.requests?.[requestId]).toBeDefined();
    if (prepared.kind !== 'ready') throw new Error('Permission preparation did not reach the demo facade');
    const result = await prepared.invocation.run();
    ActionExecuteResultSchema.parse(result);
    expect(result.ok && getActionSpec(permissionAction).outputSchema?.safeParse(result.result).success).toBe(true);
    expect(prepared.invocation.run()).toBe(prepared.invocation.run());
    expect(session().agentState?.requests?.[requestId]).toBeUndefined();
    expect(session().agentState?.completedRequests?.[requestId]?.status).toBe('approved');
    advance(10_000);
    expect(session().latestTurnStatus).toBe('completed');
    const example = story.featuredTurn[0].content.v;
    if (example.role !== 'user' || example.content.type !== 'text') throw new Error('Expected the story prompt');
    const exampleText = example.content.text;
    const replay = await executor.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
        sessionId: id, message: exampleText, localId: 'demo-replay',
    }, context);
    expect(replay).toMatchObject({ ok: true, result: { localId: 'demo-replay' } });
    advance(1_200);
    expect(transcript().find(message => message.kind === 'agent-text' && message.text === 'I’ll stack the li'))
        .toMatchObject({ kind: 'agent-text', text: 'I’ll stack the li' });
    advance(11_300);
    const replayRequest = Object.keys(session().agentState?.requests ?? {})[0];
    expect(replayRequest).toBeDefined();
    expect(replayRequest).not.toBe(requestId);
    expect(session().agentState?.requests?.[replayRequest]?.tool).toBe('Bash');
    expect(session().agentState?.completedRequests?.[requestId]?.status).toBe('approved');
    await expect(executor.execute(permissionAction, { sessionId: id, requestId: replayRequest, decision: 'deny' }, context))
        .resolves.toMatchObject({ ok: true });
    advance(450);
    expect(session().agentState?.completedRequests?.[replayRequest]?.status).toBe('denied');
    expect(timers.size).toBe(0);
    expect(transcript().filter(message => message.kind === 'user-text' && message.text === exampleText)).toHaveLength(2);
    const reply = await executor.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId: id, message: 'A different question', localId: 'demo-local' }, context);
    expect(reply.ok && getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1).outputSchema?.safeParse(reply.result).success).toBe(true);
    const stopped = await executor.executeConfirmed(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId: id }, context);
    expect(stopped.ok && getActionSpec(SESSION_TURN_CANCEL_ACTION_ID_V1).outputSchema?.safeParse(stopped.result).success).toBe(true);
    expect(timers.size).toBe(0);
    await expect(sessionRpcWithServerScope({ sessionId: id, serverId: scope.serverId, method: 'demo.unknown', payload: {} }))
        .resolves.toMatchObject({ ok: false, errorCode: 'demo_unavailable' });

    // A new browser document starts with no previous Session records or versions.
    const clearSessions = () => story.sessions.forEach(({ id }) => storage.getState().deleteSession(id));
    clearSessions();
    const still = await bootDemoRuntime(new URL('?capture', location.href), clock);
    expect(storage.getState().sessions[still.story.featuredSessionId].agentState?.requests?.[requestId]?.tool).toBe('Bash');
    expect(timers.size).toBe(0);
    const stillExecutor = defaultActions.createDefaultActionExecutor();
    await expect(stillExecutor.execute(permissionAction, { sessionId: id, requestId, decision: 'deny' }, context))
        .resolves.toMatchObject({ ok: true });
    expect(session().agentState?.completedRequests?.[requestId]?.status).toBe('denied');
    expect(session().latestTurnStatus).toBe('completed');
    expect(timers.size).toBe(0);

    clearSessions();
    await bootDemoRuntime(new URL(location.href), clock);
    const earlyExecutor = defaultActions.createDefaultActionExecutor();
    const pendingAmbient = story.ambient.map(step => storage.getState().sessions[step.session.id].updatedAt);
    expect(session().agentState?.requests?.[requestId]).toBeUndefined();
    await expect(earlyExecutor.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
        sessionId: id, message: 'Interrupt the arrival', localId: 'demo-early',
    }, context)).resolves.toMatchObject({ ok: true, result: { localId: 'demo-early' } });
    expect(session().agentState?.completedRequests?.[requestId]?.status).toBe('canceled');
    expect(session().latestTurnStatus).toBe('completed');
    expect(transcript()).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'user-text', localId: story.featuredTurn[0].localId }),
        expect.objectContaining({ kind: 'user-text', text: 'Interrupt the arrival' }),
    ]));
    advance(6_999);
    expect(story.ambient.map(step => storage.getState().sessions[step.session.id].updatedAt)).toEqual(pendingAmbient);
    advance(1);
    expect(storage.getState().sessions[story.ambient[0].session.id].updatedAt).not.toBe(pendingAmbient[0]);
    advance(4_000);
    expect(storage.getState().sessions[story.ambient[1].session.id].updatedAt).not.toBe(pendingAmbient[1]);
    expect(timers.size).toBe(0);
});

async function executeDemoAction(id: Parameters<ReturnType<typeof defaultActions.createDefaultActionExecutor>['execute']>[0],
    input: unknown, scope: { serverId: string; accountId: string }) {
    const executor = defaultActions.createDefaultActionExecutor();
    const envelope = ActionExecuteResultSchema.parse(await executor.execute(id, input,
        { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId }));
    if (!envelope.ok) throw new Error(envelope.errorCode ?? envelope.error);
    const schema = getActionSpec(id).outputSchema;
    if (!schema) throw new Error(`Missing result schema for ${id}`);
    return schema.parse(envelope.result);
}

it('settles the Session Account trigger read with an empty snapshot', async () => {
    await bootDemoRuntime(new URL('?capture', location.href));
    const { useWorkflowTriggerSets } = await import('@/components/workflows/triggers/useWorkflowTriggerSets');
    const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
    const scheduled = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }));
    try {
        await expect.poll(() => scheduled.getCurrent()).toMatchObject({ status: 'ready', sets: [] });
        expect(storage.getState().workflowTriggerSetIdsByQuery.account_all).toEqual([]);
    } finally {
        await scheduled.unmount();
    }
});

it('settles Account-mode readiness after a demo credentials refusal without backoff', async () => {
    const { scope } = await bootDemoRuntime(new URL('/?capture', location.origin));
    vi.useFakeTimers();
    try {
        const settled = vi.fn();
        let current = true;
        const mode = readAccountEncryptionModeReadiness(async () => {
            const account = await captureLazyActionAccountContext(scope.serverId);
            try { return await account.resolveAccountMode(); }
            finally { account.dispose(); }
        }, () => current);
        const outcome = mode.catch(settled);
        await vi.advanceTimersByTimeAsync(0);
        current = false;
        const firstOutcome = settled.mock.calls[0]?.[0];
        await vi.runOnlyPendingTimersAsync();
        await outcome;
        expect(firstOutcome).toMatchObject({ code: 'demo_unavailable' });
    } finally {
        vi.useRealTimers();
    }
});

it('publishes the story features through the canonical Home snapshot at boot', async () => {
    const { scope } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { readKnownServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const snapshot = readKnownServerFeaturesSnapshot({ serverId: scope.serverId });
    if (snapshot?.status !== 'ready') throw new Error('Demo Home features are unavailable');
    expect(readServerEnabledBit(snapshot.features, 'sessions.conversations')).toBe(true);
    expect(readServerEnabledBit(snapshot.features, 'terminal.embeddedPty')).toBe(true);
    expect(readServerEnabledBit(snapshot.features, 'machines.pools')).toBe(true);
    expect(readServerEnabledBit(snapshot.features, 'voice')).toBe(false);
});

it('publishes the four My work rows and answers the strict applied-Home lens', async () => {
    const { scope, story } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { readKnownServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const snapshot = readKnownServerFeaturesSnapshot({ serverId: scope.serverId });
    expect(snapshot?.status === 'ready' && readServerEnabledBit(snapshot.features, 'sessions.filteredListing')).toBe(true);
    expect(storage.getState().ordinarySessionListMembershipByServerId[scope.serverId]?.slice().sort())
        .toEqual(story.sessions.map(session => session.id).sort());
    const { fetchSessionListQueryPageForHome } = await import('@/sync/domains/session/listing/sessionListQueryRuntime');
    const query = {
        v: 1, scope: 'my_work', storage: 'active', includeInactive: true, attention: 'any',
        audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
    } as const;
    const read = (body: import('@happier-dev/protocol/sessions/listing/query').SessionListQueryV1, cursor?: string) =>
        fetchSessionListQueryPageForHome(scope.serverId, {
            source: { kind: 'query', body, allowV1Fallback: false }, membership: 'query',
            hydration: 'required', cursor, signal: new AbortController().signal,
        });
    expect(await read(query)).toMatchObject({
        current: true, hasNext: false, sessionIds: expect.arrayContaining(story.sessions.map(session => session.id)),
    });
    expect((await read({ ...query, attention: 'needs_my_attention' })).sessionIds.slice().sort())
        .toEqual([story.featuredSessionId, story.sessions[1].id].sort());
    const first = await read({ ...query, limit: 2 });
    expect(first.hasNext).toBe(true);
    const second = await read({ ...query, limit: 2 }, first.nextCursor!);
    expect(second.hasNext).toBe(false);
    expect([...first.sessionIds, ...second.sessionIds].sort()).toEqual(story.sessions.map(session => session.id).sort());
    await expect(read({ ...query, tagIds: { include: ['unseeded-tag'], exclude: [] } }))
        .rejects.toMatchObject({ code: 'demo_unavailable' });
});

it('lets a New Session start without waiting for settings', async () => {
    const { scope } = await bootDemoRuntime(new URL('?capture', location.href));
    expect(storage.getState().settingsScope).toEqual(scope);
    expect(syncRuntime.sync.waitForOpeningAccountSettings(scope)).toBeUndefined();
});

it('settles Session deep-link hydration from the demo store without retries', async () => {
    const { story, scope } = await bootDemoRuntime(new URL('?capture', location.href));
    const id = story.featuredSessionId;
    const { sync } = syncRuntime;
    await expect(sync.ensureSessionVisibleForMessageRoute(id, { serverId: scope.serverId, forceRefresh: true }))
        .resolves.toEqual({ kind: 'available', sessionId: id, serverId: scope.serverId });
    expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true);
    await expect(sync.ensureSessionVisibleForMessageRoute('other-session', { serverId: scope.serverId }))
        .resolves.toMatchObject({ kind: 'missing', cause: 'not_found' });
    await expect(sync.ensureSessionVisibleForMessageRoute(id, { serverId: 'other-home' }))
        .resolves.toMatchObject({ kind: 'missing', cause: 'not_found' });
});

it('keeps recorded Machine vitals readable without a live watch', async () => {
    const { scope, story } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const machine = { serverId: scope.serverId, machineId: story.machines[0].id, expectedAccountId: scope.accountId, view: 'overview' } as const;
    const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
    const { watchMachineVitalsViaMachineRpc } = await import('@/sync/domains/machines/resources/machineRpc');
    const relay = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineLiveStreamRelaySocket');
    const connect = vi.spyOn(relay, 'resolveServerScopedMachineLiveStreamRelaySocket');
    const release = machineResourceStore.demand(machine);
    try {
        // The Demo refuses the live watch, so the mounted reader settles from its one recorded read.
        await vi.waitFor(() => expect(machineResourceStore.getState(machine)).toMatchObject({
            status: 'ready', snapshot: { state: 'unavailable', sample: story.vitals.sample },
        }));
        expect(await watchMachineVitalsViaMachineRpc(machine)).toMatchObject({ ok: false, errorCode: 'demo_unavailable' });
        await machineResourceStore.retry(machine);
        expect(machineResourceStore.getState(machine)).toMatchObject({
            status: 'ready', snapshot: { state: 'unavailable', sample: story.vitals.sample },
        });
        expect(connect).not.toHaveBeenCalled();
    } finally {
        release();
        connect.mockRestore();
    }
});

it('serves F7 Action reads with their protocol results through the credential-free executor', async () => {
    const { scope, story } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const executor = defaultActions.createDefaultActionExecutor();
    async function read(actionId: Parameters<typeof executor.execute>[0], input: unknown) {
        const result = await executor.execute(actionId, input, { serverId: scope.serverId, surface: 'ui' });
        expect(result, actionId).toMatchObject({ ok: true });
        if (!result.ok) throw new Error(result.errorCode);
        const schema = getActionSpec(actionId).outputSchema;
        if (!schema) throw new Error(`Missing result schema for ${actionId}`);
        schema.parse(result.result);
        return result.result;
    }
    const machine = { serverId: scope.serverId, machineId: story.machines[0].id };
    await read('machines.vitals.get', machine);
    await read('machines.vitals.history.get', { ...machine, range: '1h' });
    expect(await read('machines.pools.list', {})).toMatchObject({ pools: story.machinePools });
    expect(await read('machines.pools.list', { projection: 'eligibility' })).toEqual({ pools: [], memberEligibility: [] });
    expect(await read('projects.list', { serverId: scope.serverId })).toMatchObject({ items: expect.arrayContaining([
        expect.objectContaining({ rootPath: story.checkout.root, sourceId: story.projects.sources[0].id, listed: true }),
    ]), coverage: 'complete' });
    expect(await read('projects.sources.list', { serverId: scope.serverId })).toMatchObject({ sources: story.projects.sources });
    expect(await read('projects.sources.read', { serverId: scope.serverId, sourceId: story.projects.sources[0].id }))
        .toMatchObject({ source: story.projects.sources[0] });
    const plugin = story.plugins.items[0];
    expect(await read('registries.sources.list', { kind: 'plugin' })).toEqual({ sources: [story.plugins.source] });
    const { getPromptLibraryCatalogValue } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
    const { selectRegistrySources } = await import('@/registries/registrySourceSelection');
    const record = getPromptLibraryCatalogValue(scope, 'registry-sources').value;
    const selection = selectRegistrySources({ kind: 'plugin', record, recordLoading: false, pluginSources: [], pluginsResolving: false });
    expect(await read('registries.items.list', { kind: 'plugin', sourceIds: selection.matching.map(source => source.id) }))
        .toMatchObject({ pages: [{ items: story.plugins.items.map(item => item.summary) }] });
    expect(await read('registries.items.read', { kind: 'plugin', sourceId: plugin.summary.sourceId, itemId: plugin.summary.itemId }))
        .toEqual({ item: plugin });
    const teamId = story.team.summary.id;
    expect(await read('teams.list', { v: 1, scope: 'member', archived: 'active' })).toMatchObject({ items: [story.team.summary] });
    const team = { v: 1, teamId };
    expect(await read('teams.get', team)).toEqual(story.team.summary);
    expect(await read('teams.members.list', { ...team, filter: 'all' })).toMatchObject({ items: story.team.members });
    expect(await read('teams.members.get', { ...team, membershipId: story.team.members[0].id })).toEqual(story.team.members[0]);
    expect(await read('teams.identity.connections.list', team)).toMatchObject({ items: story.team.connections });
    expect(await read('teams.directory.sources.list', team)).toEqual({ items: [], nextCursor: null });
    expect(await read('artifact.get', { artifactId: story.artifacts[0].id })).toMatchObject({
        artifact: { artifactId: story.artifacts[0].id, header: expect.any(Object), body: expect.any(String) },
    });
    expect(await read('artifact.get', { artifactId: 'missing' })).toEqual({ artifact: null });
    expect(await executor.execute('artifact.get', { artifactId: 'missing', revision: { bodyVersion: 1 } },
        { serverId: scope.serverId, surface: 'ui' })).toMatchObject({ ok: false, errorCode: 'not_found' });
    expect(await read('boards.list', {})).toEqual({ boards: [story.board] });
    await read('home.hub.layout.get', {});
    const { environment } = story.deployment.environment;
    const deploymentTarget = { serverId: scope.serverId, environmentId: environment.id };
    expect(await read('deployments.environments.list', { serverId: scope.serverId })).toMatchObject({ items: [environment] });
    expect(await read('deployments.environments.get', deploymentTarget)).toEqual(story.deployment.environment);
    const receipt = story.deployment.receipt;
    expect(await read('deployments.receipts.list', deploymentTarget)).toMatchObject({ items: [receipt.deployment] });
    expect(await read('deployments.receipts.get', { ...deploymentTarget, deploymentId: receipt.deployment.id })).toEqual(receipt);
    expect(await read('deployments.domains.list', deploymentTarget)).toMatchObject({ domains: [] });
    const lifetime = readCurrentServerCredentialAccountScopeLifetime(scope.serverId);
    if (!lifetime) throw new Error('Expected a bound demo lifetime');
    const { projectDeploymentReceiptFactsV1 } = await import('@happier-dev/deployments');
    const stageLog = projectDeploymentReceiptFactsV1({ deployment: receipt.deployment, content: story.deployment.receiptContent })
        .steps.find(step => step.id === 'build')?.stageLogs[0];
    if (!stageLog) throw new Error('Expected the receipt to link to its retained build log');
    const first = story.deployment.logPages[0];
    if (first.logs.kind !== 'page' || !first.logs.page.nextCursor) throw new Error('Expected paged logs');
    const logs = { ...stageLog.reference, serverId: scope.serverId };
    expect(await read('deployments.logs.read', logs)).toEqual(first);
    expect(await read('deployments.logs.read', { ...logs, cursor: first.logs.page.nextCursor })).toEqual(story.deployment.logPages[1]);
    expect(await read('deployments.logs.read', { ...deploymentTarget, deploymentId: first.deploymentId, kind: 'runtime' }))
        .toEqual(story.deployment.logPages[2]);

    const { machineCapabilitiesDetect } = await import('@/sync/ops/capabilities');
    const { MARKETPLACE_CAPABILITY_ID } = await import('@/components/settings/plugins/model/pluginMarketplaceModel');
    const { machineContributionRegistryProjectionDescribe } = await import('@/sync/ops/machineContributionRegistryProjection');
    const machineId = story.plugins.machineId;
    expect(await machineCapabilitiesDetect(machineId, { requests: [{ id: MARKETPLACE_CAPABILITY_ID }] }, scope)).toMatchObject({
        supported: true, response: { results: { [MARKETPLACE_CAPABILITY_ID]: { ok: true, data: story.plugins.capability } } },
    });
    expect(await machineContributionRegistryProjectionDescribe(machineId, { serverId: scope.serverId, accountLifetime: lifetime }))
        .toMatchObject({ supported: true, projection: { ...story.plugins.contributions.projection,
            agentsById: { claude: { identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
                capabilities: { sessions: { open: ['create'] } } } } } });
    const { readMachineAgentsForScope, refreshMachineAgents } = await import('@/agents/machineAgents/useMachineAgents');
    await refreshMachineAgents({ ...scope, machineId, accountLifetime: lifetime, agentId: 'claude' });
    expect(readMachineAgentsForScope(lifetime, machineId)).toMatchObject({
        status: 'ready', agents: [
            { agentId: 'claude', installed: true, state: 'ready' },
            // The Demo's own ACP definition, listed beside the installed Agent.
            { definitionId: 'northstar-review', installed: false },
        ],
    });
    const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
    const { usePluginsAdministrationTarget } = await import('@/components/settings/plugins/model/usePluginsAdministrationTarget');
    const installed = await renderHook(() => usePluginsAdministrationTarget({ projectionRefreshKey: 0 }));
    try {
        await vi.waitFor(() => expect(installed.getCurrent()).toMatchObject({
            executionTarget: { machine: { id: machineId } },
            installedPlugins: expect.arrayContaining([expect.objectContaining({
                pluginId: plugin.summary.itemId, version: '1.0.0', install: { mode: 'installed', manifestVersion: '1' },
            })]),
        }));
    } finally { await installed.unmount(); }
    const { AccountProfileResponseSchema } = await import('@happier-dev/protocol/account/profile');
    const request = createServerRequestWithServerScope({ serverId: scope.serverId,
        activeRequest: async () => { throw new Error('Settings metadata reached the live transport'); },
    });
    const profile = await (await request('/v1/account/profile')).json();
    expect(AccountProfileResponseSchema.parse(profile)).toEqual(profile);
    expect(profile).toMatchObject(story.profile);
    await expect(request('/v1/account/profile', { method: 'PATCH' })).rejects.toMatchObject({ code: 'demo_unavailable' });
});

it('serves the Demo saved widget Artifact page through the released reader', async () => {
    const { scope } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { fetchArtifactListPage } = await import('@/sync/api/artifacts/apiArtifacts');
    const request = createServerRequestWithServerScope({ serverId: scope.serverId,
        activeRequest: async () => { throw new Error('Demo saved views reached the live transport'); },
    });
    await expect(fetchArtifactListPage({ token: '' }, {
        coarseKind: 'widget_area_layout', limit: 500, request, retry: 'none',
    })).resolves.toEqual({ items: [], hasUnclassified: false });

    const list = '/v1/artifacts?kind=widget_area_layout';
    for (const [url, options] of [
        ['/v1/artifacts', undefined],
        ['/v1/artifacts?kind=widget_definition', undefined],
        [list + '&kind=widget_definition', undefined],
        [list, { method: 'POST' }],
    ] satisfies [string, RequestInit | undefined][]) {
        const response = await runtimeFetch(url, options);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ errorCode: 'demo_unavailable' });
    }
});

it('lists stock views and presents the Demo saved widget refusal through the mounted layout binding', async () => {
    const { scope } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { createUsageWidgetPresets, USAGE_WIDGET_PRESET_IDS } = await import('@happier-dev/protocol/widgets');
    const { act, renderHook } = await import('@/dev/testkit/hooks/renderHook');
    const { useCorePageWidgetAreaBinding } = await import('@/components/widgets/area/useCorePageWidgetAreaBinding');
    const { useWidgetAreaLayouts } = await import('@/components/projects/overview/useProjectDashboards');
    const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
    const { t } = await import('@/text');
    const surface = { ...scope, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } } satisfies import('@happier-dev/protocol/widgets').WidgetSurfaceRefV1;
    const context = {};
    const presets = createUsageWidgetPresets();
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding({
            serverId: scope.serverId, pageId: 'usage', area: 'main', presets, context,
        });
        return { binding, layouts: useWidgetAreaLayouts({ surface, execute: binding.executeLayoutAction }) };
    });
    try {
        const { binding, layouts } = hook.getCurrent();
        const layout = await binding.port?.execute({ actionId: 'widgets.item.list' });
        expect.soft(layout).toMatchObject({ ok: true, result: { canEdit: true } });
        await act(async () => { await layouts.reload(); });
        const { state, readFailure } = hook.getCurrent().layouts;
        expect.soft(state.status).toBe('ready');
        expect.soft(readFailure).toBeUndefined();
        expect.soft(state.dashboards).toEqual(USAGE_WIDGET_PRESET_IDS.map(layoutId => expect.objectContaining({
            surface: expect.objectContaining({ owner: { ...surface.owner, layoutId } }),
            isPreset: true, revision: null,
        })));

        await act(async () => {
            await expect(hook.getCurrent().layouts.create('My Demo view', binding.surface ?? undefined))
                .resolves.toMatchObject({ ok: false, errorCode: 'demo_unavailable' });
        });
        expect(readPresentationNotice()).toMatchObject({
            message: t('common.demo.notInDemo'), severity: 'info', action: { label: t('common.demo.getHappier') },
        });
        expect(hook.getCurrent().layouts.state.dashboards).toEqual(state.dashboards);
    } finally {
        retirePresentationNotice('demo_unavailable');
        retirePresentationNotice('widget-area-layout:outcome');
        await hook.unmount();
    }
});

it('provides complete Workflow membership facts for the default My work filter', async () => {
    const { scope } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const executor = defaultActions.createDefaultActionExecutor();
    const result = await executor.execute('workflow.run.list', { limit: 29 }, { ...scope, surface: 'ui' });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(result.errorCode);
    const { WorkflowRunListResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
    const { normalizeSessionListFilterV1 } = await import('@happier-dev/protocol/sessions/listFilter/sessionListFilterV1');
    const { matchWorkflowRunSessionListFilter } = await import('@/sync/domains/session/listing/sessionListWorkFilter');
    const { runs } = WorkflowRunListResultV1Schema.parse(result.result);
    expect(runs).toHaveLength(1);
    const myWork = normalizeSessionListFilterV1({
        homeServerIds: [scope.serverId], scope: 'my_work', show: ['sessions', 'runs'], startedBy: ['you'],
    });
    expect(matchWorkflowRunSessionListFilter(runs[0], scope.serverId, myWork, scope.accountId)).toBe('match');
});

it('settles the Session and ambient playback on boot when reduced motion is requested', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    const setTimeout = vi.fn<typeof globalThis.setTimeout>();
    try {
        const { story } = await bootDemoRuntime(new URL('/', location.origin), {
            now: Date.now, setTimeout, clearTimeout: globalThis.clearTimeout,
        });
        expect(storage.getState().sessions[story.featuredSessionId].agentState?.requests?.[story.pendingApproval.id]).toBeDefined();
        expect(setTimeout).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllGlobals();
    }
});

it('preserves the Workflow visibility refusal and still admits the featured definition', async () => {
    const { story } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
    const { useWorkflowRunVisibility } = await import('@/components/workflows/run/useWorkflowRunVisibility');
    const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');
    const hook = await renderHook(() => ({
        recorded: useWorkflowRunVisibility(story.workflow.id),
        unsupported: useWorkflowRunVisibility('unsupported-artifact'),
    }));
    await vi.waitFor(() => {
        expect(hook.getCurrent().recorded).toMatchObject({ status: 'ready' });
        const refused = hook.getCurrent().unsupported;
        expect(refused.status).toBe('failed');
        expect(resolveWorkflowProblemPresentation(refused.error)).toMatchObject({ code: 'demo_unavailable', repair: 'none' });
    });
    await hook.unmount();
});

it('applies F8 preferences, Board positions and a plain Session only in the demo lifetime', async () => {
    const { scope, story } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const call = (id: Parameters<typeof executeDemoAction>[0], input: unknown) => executeDemoAction(id, input, scope);
    const { buildWorkBoardItemKeyV1 } = await import('@happier-dev/protocol/boards/workBoardV1');
    const executor = defaultActions.createDefaultActionExecutor();
    const context = { serverId: scope.serverId, surface: 'ui' as const };

    expect(await call('settings.set', { anchor: 'appearance.themeMode', value: 'dark' })).toMatchObject({ value: 'dark' });
    expect(await call('settings.set', { anchor: 'appearance.newSessionDockedWidth', value: 520 })).toMatchObject({ value: 520 });
    expect(await call('settings.set', { anchor: 'appearance.density', value: 'compact' })).toMatchObject({ value: 'compact' });
    expect(await call('settings.set', { anchor: 'appearance.artifactsView', value: { presentation: 'folders' } })).toMatchObject({
        value: expect.objectContaining({ presentation: 'folders' }),
    });
    expect(storage.getState().localSettings).toMatchObject({ newSessionDockedWidthPx: 520, uiItemDensity: 'compact' });
    expect(storage.getState().settings.collectionDisplayPreferencesV1.artifact?.presentation).toBe('folders');
    const { settings, localSettings } = storage.getState();
    for (const anchor of ['homeAdministration.oidc.clientSecret', 'session.list.filters', 'actions.promptDocAgentEdits']) {
        expect(await executor.execute('settings.set', { anchor, value: 'fixture' }, context)).toMatchObject({ ok: false, errorCode: 'demo_unavailable' });
    }
    expect(storage.getState().settings).toBe(settings);
    expect(storage.getState().localSettings).toBe(localSettings);
    const layout = await call('home.hub.layout.get', {});
    expect(await executor.execute('home.hub.layout.update', {
        intent: { kind: 'visibility', sectionId: 'reviews', hidden: true },
    }, context)).toMatchObject({ ok: false, errorCode: 'demo_unavailable' });
    expect(await call('home.hub.layout.get', {})).toEqual(layout);

    const { board } = story;
    const item = board.source.picked?.[0];
    if (!item) throw new Error('Expected a story card');
    const positionsByItemRef = { [buildWorkBoardItemKeyV1(item)]: { x: 288, y: 144 } };
    expect(await call('boards.apply', { intent: { kind: 'set_positions', boardId: board.id, positionsByItemRef } }))
        .toMatchObject({ board: { id: board.id, positionsByItemRef } });
    expect(await call('boards.list', {})).toMatchObject({ boards: [{ id: board.id, positionsByItemRef }] });

    const { act, renderHook } = await import('@/dev/testkit/hooks/renderHook');
    const { useWorkBoard, useDispatchWorkBoardIntent } = await import('@/components/boards/model/useWorkBoards');
    const { useHomeHubArtifactLayout } = await import('@/components/hub/layout/useHomeHubArtifactLayout');
    const mounted = await renderHook(() => ({
        board: useWorkBoard(board.id), dispatchBoard: useDispatchWorkBoardIntent(), home: useHomeHubArtifactLayout(),
    }));
    try {
        await vi.waitFor(() => expect(mounted.getCurrent()).toMatchObject({
            board: { positionsByItemRef }, home: { status: 'ready', hasSnapshot: true },
        }));
        const defaultLayout = mounted.getCurrent().home.layout;
        const nextPositions = { [buildWorkBoardItemKeyV1(item)]: { x: 400, y: 160 } };
        await act(async () => {
            expect(await mounted.getCurrent().dispatchBoard({ kind: 'update', boardId: board.id, patch: { mode: 'canvas' } }))
                .toMatchObject({ status: 'applied' });
            expect(await mounted.getCurrent().dispatchBoard({ kind: 'set_positions', boardId: board.id, positionsByItemRef: nextPositions }))
                .toMatchObject({ status: 'applied' });
            await mounted.getCurrent().home.dispatch({ kind: 'visibility', sectionId: 'reviews', hidden: false });
        });
        expect(mounted.getCurrent().board).toMatchObject({ mode: 'canvas', positionsByItemRef: nextPositions });
        expect(mounted.getCurrent().home).toMatchObject({
            status: 'error', errorCode: 'demo_unavailable', hasSnapshot: true, layout: defaultLayout,
        });
    } finally { await mounted.unmount(); }

    const { prepareNewSessionSpaceMembership } = await import('@/components/sessions/new/organization/prepareNewSessionSpaceMembership');
    const { readCollectionSpaceDefaultV1 } = await import('@/components/settings/session/collectionSpaceDefaults');
    const space = readCollectionSpaceDefaultV1('sessionWork', storage.getState().settings);
    const spaceMembership = { spaceId: space.id, spaceSettingsTarget: scope };
    const placement = { folderId: null, tagIds: [] };
    // A Session started in the default Space names no membership, so the Demo starts it as it stands.
    expect(await prepareNewSessionSpaceMembership({ spaceMembership: null, organizationPlacement: placement, scope })).toEqual(placement);
    await expect(prepareNewSessionSpaceMembership({ spaceMembership, organizationPlacement: placement, scope }))
        .rejects.toThrow('demo_unavailable');
    await expect(prepareNewSessionSpaceMembership({ spaceMembership: { ...spaceMembership, spaceId: 'unsupported' },
        organizationPlacement: placement, scope })).rejects.toThrow('demo_unavailable');
    await expect(prepareNewSessionSpaceMembership({ spaceMembership: { ...spaceMembership,
        spaceSettingsTarget: { ...scope, accountId: 'another-account' } }, organizationPlacement: placement, scope }))
        .rejects.toThrow('demo_unavailable');
    const result = await call('session.spawn_new', {
        executionTarget: { serverId: scope.serverId, machineId: story.plugins.machineId },
        directory: { kind: 'path', path: story.checkout.root }, title: 'Demo session',
        organizationPlacement: { sectionId: placement.folderId, tagIds: placement.tagIds },
        initialInput: { text: 'Start a new demo change' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    });
    const spawn = SessionSpawnNewActionResultV1Schema.parse(result);
    expect(spawn).toMatchObject({ type: 'success', disposition: 'created' });
    if (spawn.type !== 'success') throw new Error('Expected a Session to open');
    expect(storage.getState().sessions[spawn.sessionId]).toMatchObject({ encryptionMode: 'plain' });
    await call(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId: spawn.sessionId, message: 'Tell me about the demo', localId: 'demo-spawn-prompt' });
    const transcript = Object.values(storage.getState().sessionMessages[spawn.sessionId].messagesById);
    expect(transcript).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'user-text', text: 'Start a new demo change' }),
        expect.objectContaining({ kind: 'user-text', text: 'Tell me about the demo' }),
        expect.objectContaining({ kind: 'agent-text', text: expect.stringContaining('recorded checkout turn') }),
    ]));
    await bootDemoRuntime(new URL('/?capture', location.origin));
    expect(await call('boards.list', {})).toMatchObject({ boards: [{ id: board.id, positionsByItemRef: {} }] });
});

it('settles D2 class (ii) secondary reads once with the production readers', async () => {
    const { story, scope } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { act, renderHook } = await import('@/dev/testkit/hooks/renderHook');
    const { useMachineLastSeenSnapshotOnOpen } = await import('@/hooks/machine/useMachineLastSeenOnOpen');
    const { useWorkflowSections } = await import('@/components/workflows/library/useWorkflowSections');
    const { useActionOperationTaskQuestion } = await import('@/components/inbox/actionOperations/useActionOperationTaskQuestion');
    const { useScmDiffSummaryBinding } = await import('@/components/sessions/files/comparison/useScmDiffSummaryBinding');
    const { readWorkflowReferenceHeaderTitles } = await import('@/components/workflows/presentation/workflowReferenceHeaderTitles');
    const { readWorkflowDefinitionRevision } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const context = await import('@/sync/ops/actions/actionAccountContext');
    const lifetime = readCurrentServerCredentialAccountScopeLifetime(scope.serverId);
    if (!lifetime) throw new Error('Expected a bound demo lifetime');
    const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
    const machineId = story.plugins.machineId;
    const snapshot = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: 'prepare-demo-host', revision: 1,
        actionId: 'machines.presets.prepare', state: 'running', scope: { accountId: scope.accountId, machineId },
        title: 'Prepare demo host', createdAt: 1000, startedAt: 1100, cancellation: 'supported',
        domainRef: { kind: 'systemTask', id: 'trust-task', taskKind: 'remote.ssh.bootstrapMachine.v1',
            prompt: { kind: 'ssh.trustHost', message: 'Trust this demo host?', host: 'demo.invalid', keyType: 'ssh-ed25519',
                fingerprint: 'SHA256:demo', existingFingerprint: null } } });
    const operation = { serverId: scope.serverId, snapshot };
    const capture = vi.spyOn(context, 'captureLazyActionAccountContext');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        const hook = await renderHook(() => ({
            lastSeen: useMachineLastSeenSnapshotOnOpen([{ serverId: scope.serverId, machineId }]),
            workflowSections: useWorkflowSections(true, lifetime, [story.workflow.id]),
            question: useActionOperationTaskQuestion(operation),
            draft: useScmDiffSummaryBinding({ host: { sessionId: story.featuredSessionId }, serverId: scope.serverId,
                machine: { machineId, basePath: story.checkout.root }, machineReachable: true, canControl: true, canSend: true,
                launch: { canLaunchExecutionRuns: true }, comparison: { kind: 'workingTree' }, output: 'summary',
                restoration: { machineReachability: 'reachable', restoreState: 'ready', retryRestore: () => {} },
            }),
        }));
        expect(hook.getCurrent().lastSeen.size).toBe(0);
        expect(capture).toHaveBeenCalledTimes(2);
        await hook.rerender();
        await act(async () => {
            expect(await hook.getCurrent().question.respond({ trusted: true })).toBe(false);
            expect(await hook.getCurrent().draft.onStart(['summary'], { pullRequestDraft: {} })).toBeNull();
        });
        expect(hook.getCurrent().question).toMatchObject({ pending: false, failureCode: 'demo_unavailable' });
        expect(hook.getCurrent().draft).toMatchObject({ starting: false, error: expect.stringContaining('Demo unavailable') });
        await expect(readWorkflowReferenceHeaderTitles([story.workflow.id], lifetime)).rejects.toMatchObject({ code: 'demo_unavailable' });
        await expect(readWorkflowDefinitionRevision({ definitionId: story.workflow.id, accountLifetime: lifetime,
            signal: new AbortController().signal })).rejects.toMatchObject({ code: 'demo_unavailable' });
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        expect(capture).toHaveBeenCalledTimes(6);
        await hook.unmount();
    } finally {
        capture.mockRestore();
        vi.useRealTimers();
    }
});

it('keeps the Memory document readable while secondary grant enrichment settles empty', async () => {
    const { scope } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
    const { useMemoryDocument } = await import('@/components/memory/useMemoryDocument');
    const context = await import('@/sync/ops/actions/actionAccountContext');
    const capture = vi.spyOn(context, 'captureLazyActionAccountContext');
    const ref = { kind: 'doc', artifactId: 'demo-checkout-memory', serverId: scope.serverId } as const;
    const hook = await renderHook(() => useMemoryDocument({ ref, serverId: scope.serverId }));
    try {
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', view: {
            title: 'Northstar checkout notes', facts: [expect.objectContaining({ id: 'mobile-review-width' })], audience: null,
        } }));
        const value = hook.getCurrent().view;
        await hook.rerender();
        expect(hook.getCurrent().view).toBe(value);
        expect(capture).not.toHaveBeenCalled();
    } finally {
        capture.mockRestore();
        await hook.unmount();
    }
});

it('keeps a typed demo refusal through Action, Workflow, Permission and Plugin failure adapters', async () => {
    const { scope, story } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { demoUnavailableError, demoUnavailableResult } = await import('@/sync/runtime/demoUnavailable');
    const { presentActionExecutionResult } = await import('@/sync/ops/actions/alertActionExecutionFailure');
    const { resolveActionExecutionFailureMessage, resolveActionExecutionFailureTitle } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
    const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');
    const { readPermissionActionDisposition } = await import('@/components/tools/shell/permissions/permissionActionFailure');
    const { clientActionPreparationFailure } = await import('@/components/plugins/surfaces/actionFailure');
    const { resolveReasonCopy } = await import('@/sync/domains/surfaces/copy/resolveReasonCopy');
    const { machinePluginStructuredMessageActionExecute } = await import('@/sync/ops/machineContributionRegistryProjection');
    const { DaemonPluginStructuredMessageActionExecuteResponseSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
    const { t } = await import('@/text');
    const failed = demoUnavailableError('fixture');
    const title = t('common.demo.notInDemo');
    const reason = t('common.demo.notInDemoReason');
    expect(resolveActionExecutionFailureTitle(demoUnavailableResult(), 'generic')).toBe(title);
    expect(resolveActionExecutionFailureMessage(demoUnavailableResult(), 'generic')).toBe(reason);
    expect(resolveWorkflowProblemPresentation(failed)).toMatchObject({ code: 'demo_unavailable', title, message: reason, repair: 'none' });
    expect(readPermissionActionDisposition(failed)).toBe('demoUnavailable');
    expect(clientActionPreparationFailure(failed)).toMatchObject({ code: 'demo_unavailable' });
    expect(resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: 'demo_unavailable' })).toMatchObject({ title, body: reason, diagnosticCode: 'demo_unavailable' });
    const requestId = 'demo-plugin-action';
    expect(clientActionPreparationFailure({ ...demoUnavailableResult(), requestId, effectAttempted: false }))
        .toMatchObject({ code: 'demo_unavailable', requestId, effectAttempted: false });
    const [[qualifiedActionId, contribution]] = Object.entries(story.plugins.contributions.projection.actionsById);
    const invocation = await machinePluginStructuredMessageActionExecute(story.plugins.machineId, {
        qualifiedActionId, expectedContributorOccurrenceId: contribution.occurrenceId,
        executionSurface: 'ui', serverId: scope.serverId, requestId,
    });
    expect(invocation.supported).toBe(true);
    if (!invocation.supported) throw new Error('Expected a typed Plugin refusal');
    expect(DaemonPluginStructuredMessageActionExecuteResponseSchema.parse(invocation.result))
        .toMatchObject({ ok: false, code: 'demo_unavailable', requestId });
    presentActionExecutionResult(demoUnavailableResult());
    expect(readPresentationNotice()).toMatchObject({ message: title, action: { label: t('common.demo.getHappier') } });
    retirePresentationNotice('demo_unavailable');
});
