import '@/testkit/http/vendorNetworkGuard';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { spawnTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { clearExecutionRunConnectedServicesCleanupReceipt } from '@/daemon/executionRunRegistry';
import { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { resolveConnectedServiceMaterializedRootDir } from '../materialize/resolveConnectedServiceMaterializedRootDir';
import { createConnectedAccountRequestAuthSubjectRegistry } from '../requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { deriveConnectedServiceRunMaterializeToken, isValidConnectedServiceRunMaterializeToken } from './capabilityToken';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { reloadConfiguration } from '@/configuration';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveConnectedServiceAuthForSpawn } from '../resolveConnectedServiceAuthForSpawn';
import { createBuiltInQualifiedNativeRefreshHarness } from '../refresh/ConnectedServiceRefreshCoordinator.qualifiedRefresh.testkit';
import { createExecutionRunConnectedServicesBridge } from './executionRunMaterialization';
import { classifyConnectedServiceRuntimeFailureForTarget } from '../catalogHooks';
import { recoverConnectedServiceRuntimeFailure } from '../runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from '../runtimeAuth/temporaryThrottleRetryScheduler';
import { computeConnectedServiceAccessTokenFingerprint } from '../refresh/credentialFreshness/tokenFingerprint';

const path = '/connected-service-run/refresh-runtime-auth';
const controlToken = 'master';
const scopedToken = deriveConnectedServiceRunMaterializeToken(controlToken);
const serviceId = 'happier.agent.codex/openai-codex';
const bindings = { v: 2 as const, bindingsByServiceId: { [serviceId]: {
    source: 'connected' as const, selection: 'group' as const, groupId: 'pool', profileId: 'backup',
} } };

function oauthResponse(accessToken = 'access-new') {
    return new Response(JSON.stringify({ access_token: accessToken, refresh_token: 'refresh-new',
        id_token: 'id-new', expires_in: 3600 }),
    { status: 200, headers: { 'content-type': 'application/json' } });
}

async function harness() {
    const directory = await mkdtemp(join(tmpdir(), 'happier-run-auth-http-'));
    const home = join(directory, 'home');
    const baseDir = join(home, 'materialized');
    const environment = createEnvKeyScope(['HAPPIER_HOME_DIR', 'CODEX_HOME']);
    environment.patch({ HAPPIER_HOME_DIR: home, CODEX_HOME: undefined });
    reloadConfiguration();
    let qualified: Awaited<ReturnType<typeof createBuiltInQualifiedNativeRefreshHarness>> | null = null;
    let runner: ReturnType<typeof spawnTestProcess> | null = null;
    let bridge: ReturnType<typeof createExecutionRunConnectedServicesBridge> | null = null;
    let app: ReturnType<typeof createDaemonControlApp> | null = null;
    let request: Parameters<NonNullable<ReturnType<typeof createExecutionRunConnectedServicesBridge>['refreshRuntimeAuth']>>[0] | null = null;
    let retiringContribution: Promise<void> | null = null;
    let activationSequence = 0;
    let activeRunId: string | null = null;
    let nativeHome: string | null = null;
    const close = async () => {
        await app?.close();
        if (bridge && request) await bridge.release(request);
        if (runner?.pid) {
            runner.kill();
            if (!await waitForProcessExit(runner.pid)) throw new Error('Run fixture process did not exit');
        }
        await qualified?.dispose();
        await retiringContribution;
        environment.restore();
        reloadConfiguration();
        await rm(directory, { recursive: true, force: true });
    };
    try {
        const registry = new ConnectedServiceRuntimeRegistry();
        const temporaryThrottleScheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
            store: null,
            nowMs: Date.now,
            resume: async () => { throw new Error('A replacement credential should continue without waiting'); },
        });
        // The parent Session's runner is another process; it answers over local RPC.
        const registerSessionTranscriptSecrets = vi.fn(async (_input: Readonly<{ sessionId: string; values: readonly string[] }>) => {});
        const h = await createBuiltInQualifiedNativeRefreshHarness({ controller: pluginReloadController, happyHomeDir: home, runtimeRegistry: registry,
            registerSessionTranscriptSecrets });
        qualified = h;
        // OS/process, qualified-account HTTP/storage and OAuth are the genuine boundaries.
        // Plugin admission, purpose selection, materialization and refresh all remain real.
        runner = spawnTestProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
        await once(runner, 'spawn');
        const runnerPid = runner.pid;
        if (!runnerPid) throw new Error('Run fixture process has no OS identity');
        const tracked = new Map<number, { happySessionId: string | null }>([[runnerPid, { happySessionId: 'runner-session' }]]);
        bridge = createExecutionRunConnectedServicesBridge({
            resolveAuthForSpawn: (input) => resolveConnectedServiceAuthForSpawn({ ...input,
                activateQualifiedPurposeBindings: snapshot => input.activateQualifiedPurposeBindings(snapshot),
                credentials: h.credentials, api: h.api, baseDir, activeServerDir: join(home, 'active'),
                qualifiedConnectedAccountApi: h.qualifiedApi, credentialRefreshService: h.coordinator,
                nowMs: () => h.now, processEnv: { NODE_ENV: 'test' } }),
            registerRunTargets: (registration) => { registry.registerRunTarget({ ...registration, pid: registration.runnerPid }); },
            unregisterRunTargets: (runKey) => { registry.unregisterRunKey(runKey); },
            getRunRuntimeTarget: (runKey) => registry.getRunTargetByRunKey(runKey),
            isRunRecoveryTargetCurrent: (runKey, target, requestedService) =>
                registry.isRunRecoveryTargetCurrent(runKey, target, requestedService),
            classifyRuntimeFailure: classifyConnectedServiceRuntimeFailureForTarget,
            recoverRuntimeFailure: ({ runId, interruptedOriginId, ...failure }) => recoverConnectedServiceRuntimeFailure({
                ...failure, scope: { kind: 'run', runId },
                switchCoordinator: null, temporaryThrottleScheduler, nowMs: Date.now,
                continuation: { interruptedOriginId, resumePromptMode: 'standard', customResumePrompt: null,
                    recoveryKind: failure.classification.kind },
            }),
            adoptRunCredentialRevision: (input) => registry.adoptExactCredentialRevisionForRun(input),
            resolveRunCredentialRevisionTarget: (input) => registry.resolveExactRunCredentialRevisionTarget(input),
            resolveDaemonAuthBridge: async (requestedService) => ({ serviceId: requestedService,
                async refresh(request, context) {
                    if (!context || !request.expectedCredentialRevision || !request.refreshAttemptId) {
                        return { status: 'unavailable', reason: 'missing_authority' };
                    }
                    const selected = context.target.connectedServiceSelections.find((selection) => selection.serviceId === requestedService);
                    if (!selected) return { status: 'unavailable', reason: 'missing_selection' };
                    return await h.coordinator.refreshConnectedServiceCredentialForRuntimeAuthBridge({
                        target: context.target, authority: context.authority, isCurrent: context.isCurrent,
                        acceptSettledCredentialRevision: context.acceptSettledCredentialRevision,
                        serviceId: requestedService, profileId: selected.kind === 'profile' ? selected.profileId : selected.activeProfileId,
                        refreshAttemptId: request.refreshAttemptId, expectedCredentialRevision: request.expectedCredentialRevision,
                        refusedCredential: request.refusedCredential,
                    });
                },
            }),
            resolveRunMaterializedRoot: ({ runKey, agentId }) => resolveConnectedServiceMaterializedRootDir({ baseDir, materializationKey: runKey, agentId }),
            createAdoptedRootCleanup: () => null,
            captureRunnerIdentity: (input) => {
                const identity = tracked.get(input.runnerPid);
                if (!identity || input.runnerPid !== runnerPid) return null;
                if (identity.happySessionId === null && input.runId !== activeRunId) return null;
                return { identity, parentSessionId: identity.happySessionId,
                    isCurrent: () => tracked.get(input.runnerPid) === identity && runner?.exitCode === null };
            },
            acquireAgentPurposeContributions: async ({ agentId }) => {
                const lease = await h.controller.acquireRuntimeRegistry();
                await lease.registry.acquireAgentCatalogEntry?.(agentId);
                return { contributions: lease.registry.contributes,
                    resolveAgentContributionIdentity: async () => {
                        const identity = lease.registry.contributes.agentDefinitionsById.get(agentId)?.identity;
                        const sourceCustody = identity && lease.registry.readPluginSourceCustody?.(identity.pluginId);
                        return identity && sourceCustody ? { ...identity, sourceCustody } : null;
                    },
                    isCurrent: () => h.controller.isRuntimeRegistryCurrent(lease.registry), release: lease.release };
            },
            purposeBindingOwner: { activatePurposeBindings: async input => ({ lease: await h.purposeRuntime.activatePurposeBindings(input) }) },
            requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(),
            resolveRequestAuthHttpPort: () => 42427,
            createRedactionLease: () => createProviderRedactionLease({ values: [] }),
            clearTerminalCleanupReceipt: clearExecutionRunConnectedServicesCleanupReceipt,
        });
        const capturedBridge = bridge;
        const capturedApp = createDaemonControlApp({ getChildren: () => [], machineId: 'machine', controlToken,
            stopSession: async () => ({ status: 'not_found' }),
            spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
            requestShutdown: () => {}, onHappySessionWebhook: () => {},
            verifyRunMaterializeToken: (token) => isValidConnectedServiceRunMaterializeToken(token, controlToken),
            refreshConnectedServiceRuntimeAuthForExecutionRun: (input) => capturedBridge.refreshRuntimeAuth(input),
            recoverConnectedServiceRuntimeFailureForExecutionRun: (input, signal) => capturedBridge.recoverRuntimeFailure(input, signal),
        });
        app = capturedApp;
        return { ...h, bridge: capturedBridge, close, registerSessionTranscriptSecrets,
            readRunTarget: () => activeRunId ? registry.getRunTargetByRunKey(activeRunId) : null,
            get request() {
                if (!request) throw new Error('Run fixture activation is not current');
                return request;
            },
            get nativeHome() {
                if (!request || !nativeHome) throw new Error('Run fixture native home is unavailable');
                return nativeHome;
            },
            async activate(parentSessionId: string | null = 'runner-session') {
                const runId = `run-${++activationSequence}`;
                activeRunId = runId;
                tracked.set(runnerPid, { happySessionId: parentSessionId });
                const materialized = await capturedBridge.materialize({ activationId: randomUUID(), runId, runnerPid, agentId: 'codex', connectedServices: bindings, cwd: directory });
                if (!materialized.ok) throw new Error(materialized.errorMessage);
                nativeHome = materialized.env.CODEX_HOME ?? null;
                const group = await h.qualifiedApi.readGroup();
                const credential = await h.readCredential();
                request = { runId, runnerPid, activationId: materialized.activationId, serviceId,
                    refreshAttemptId: `refresh-${activationSequence}`, expectedCredentialRevision: credential.credentialRevision,
                    selection: { kind: 'group', serviceId, groupId: 'pool', activeProfileId: group.activeConnectedAccountId!,
                        fallbackProfileId: 'backup', generation: group.generation } };
            },
            async releaseActivation() {
                if (request) await capturedBridge.release(request);
                request = null;
                nativeHome = null;
                tracked.set(runnerPid, { happySessionId: 'runner-session' });
                if ((await h.qualifiedApi.readGroup()).activeConnectedAccountId !== 'work') h.switchGroupAccount('work');
            },
            post: (payload: unknown = request, token = scopedToken) => capturedApp.inject({ method: 'POST', url: path,
                headers: { 'x-happier-daemon-token': token, 'content-type': 'application/json' }, payload: JSON.stringify(payload) }),
            postFailure: (payload: unknown, token = scopedToken) => capturedApp.inject({ method: 'POST', url: '/connected-service-run/recover-runtime-failure',
                headers: { 'x-happier-daemon-token': token, 'content-type': 'application/json' }, payload: JSON.stringify(payload) }),
            retireRunner: () => { tracked.delete(runnerPid); },
            retireContribution: () => { retiringContribution = h.controller.shutdown(); },
        };
    } catch (error) { await close(); throw error; }
}

describe('execution Run runtime auth refresh HTTP authority', () => {
    // The real singleton controller has one lifecycle. Re-importing the entire CLI graph
    // per case retains multiple module generations; isolate actual Run activations instead.
    let h: Awaited<ReturnType<typeof harness>>;
    beforeAll(async () => { h = await harness(); });
    afterEach(async () => { try { await h?.releaseActivation(); } finally { vi.unstubAllGlobals(); } });
    afterAll(async () => { await h?.close(); });

    it.each(['runner-session', null])('rejects a foreign failure report through the retained Run activation (parent %s)', async (parentSessionId) => {
        await h.activate(parentSessionId);
        const selection = h.request.selection;
        if (selection.kind !== 'group') throw new Error('Expected the retained group selection');
        const failure = { runId: h.request.runId, runnerPid: h.request.runnerPid, activationId: h.request.activationId,
            nativeResumeId: 'native-checkpoint', interruptedOriginId: 'turn', classification: {
                kind: 'capacity', serviceId: selection.serviceId, profileId: 'other-account', groupId: selection.groupId,
                groupGeneration: selection.generation, expectedCredentialRevision: h.request.expectedCredentialRevision,
                limitCategory: 'capacity', quotaScope: 'provider', resetsAtMs: null, retryAfterMs: null,
                providerLimitId: null, action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
            } };
        expect((await h.postFailure(failure, controlToken)).statusCode).toBe(401);
        expect((await h.postFailure({ ...failure, parentSessionId: 'invented' })).statusCode).toBe(400);
        const response = await h.postFailure(failure);
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ status: 'failed', reason: 'runtime_recovery_source_unavailable' });
    });
    it.each(['runner-session', null])('continues a refused native Run with the already-applied sign-in (parent %s)', async (parentSessionId) => {
        const renewedAccessToken = parentSessionId ? 'renewed-attached-access' : 'renewed-detached-access';
        const fetch = vi.fn()
            .mockResolvedValueOnce(oauthResponse(renewedAccessToken))
            .mockResolvedValueOnce(new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } }));
        vi.stubGlobal('fetch', fetch);
        await h.activate(parentSessionId);
        const { runId, runnerPid, activationId, selection } = h.request;
        if (selection.kind !== 'group') throw new Error('Expected the retained group selection');
        const installed = JSON.parse(await readFile(join(h.nativeHome, 'auth.json'), 'utf8'));
        const failingAccessTokenFingerprint = computeConnectedServiceAccessTokenFingerprint(installed.tokens.access_token);
        expect((await h.post()).json()).toMatchObject({ result: { status: 'refreshed' } });
        const renewedCredential = await h.readCredential();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(renewedCredential.credentialRevision).not.toBe(h.request.expectedCredentialRevision);
        expect(JSON.parse(await readFile(join(h.nativeHome, 'auth.json'), 'utf8')).tokens.access_token === renewedAccessToken).toBe(true);
        expect(h.readRunTarget()?.connectedServiceSelections[0]?.credentialRevision).toBe(renewedCredential.credentialRevision);

        const result = await h.postFailure({ runId, runnerPid, activationId,
            nativeResumeId: 'native-checkpoint', interruptedOriginId: `provider-refused-turn:${runId}`,
            diagnostic: { code: 'codex_provider_authentication_required', severity: 'error', message: 'OAuth token has been invalidated',
                details: { runtimeAuthClassification: {
                    kind: 'auth_expired', serviceId: selection.serviceId, profileId: selection.activeProfileId,
                    groupId: selection.groupId, groupGeneration: selection.generation, failingAccessTokenFingerprint,
                    source: 'structured_provider_error',
                } },
            },
        });

        expect(result.statusCode).toBe(200);
        expect(fetch, result.body).toHaveBeenCalledTimes(1);
        expect(result.json(), result.body).toMatchObject({ status: 'continue', rematerialize: false, input: expect.any(String) });
        expect((await h.readCredential()).credentialRevision).toBe(renewedCredential.credentialRevision);
        expect(h.readRunTarget()?.connectedServiceSelections).toContainEqual(expect.objectContaining({
            kind: 'group', serviceId: selection.serviceId, groupId: selection.groupId, activeProfileId: selection.activeProfileId,
            generation: selection.generation, credentialRevision: renewedCredential.credentialRevision,
        }));
        expect(JSON.parse(await readFile(join(h.nativeHome, 'auth.json'), 'utf8')))
            .toMatchObject({ tokens: { access_token: renewedAccessToken } });
    });
    it.each(['runner-session', null])('uses real Run scope and rejects master control authority (parent %s)', async (parentSessionId) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(oauthResponse()).mockResolvedValueOnce(oauthResponse('access-next')));
        await h.activate(parentSessionId);
        expect((await h.post(h.request, 'master')).statusCode).toBe(401);
        const response = await h.post();
        expect(response.statusCode).toBe(200);
        const refreshedRevision = (await h.readCredential()).credentialRevision;
        expect(refreshedRevision).not.toBe(h.request.expectedCredentialRevision);
        expect(response.json()).toMatchObject({ ok: true, result: { status: 'refreshed', result: {
            credentialRevision: refreshedRevision,
        } } });
        expect(response.body).not.toContain('refresh-new');
        if (parentSessionId) {
            expect(h.registerSessionTranscriptSecrets).toHaveBeenCalledWith({
                sessionId: parentSessionId, values: expect.arrayContaining(['access-new']),
            });
        }
        // Codex adopts this returned revision and sends it for its next distinct attempt.
        // The unchanged registry environment is a launch projection, not credential authority.
        const next = await h.post({ ...h.request, refreshAttemptId: `${h.request.refreshAttemptId}-next`, expectedCredentialRevision: refreshedRevision });
        const nextRevision = (await h.readCredential()).credentialRevision;
        expect(nextRevision).not.toBe(refreshedRevision);
        expect(next.json()).toMatchObject({ ok: true, result: { status: 'refreshed', result: {
            credentialRevision: nextRevision,
        } } });
        expect(next.body).not.toContain('refresh-new');
    });

    it('rejects stale activation, wrong runner, mismatched member/revision and unknown authority fields', async () => {
        const fetch = vi.fn(async () => oauthResponse());
        vi.stubGlobal('fetch', fetch);
        await h.activate();
        for (const patch of [
            { activationId: '00000000-0000-4000-8000-000000000000' }, { runnerPid: h.request.runnerPid + 1 },
            { selection: { ...h.request.selection, activeProfileId: 'other' } }, { selection: { ...h.request.selection, generation: h.request.selection.kind === 'group' ? h.request.selection.generation + 1 : 0 } },
            { expectedCredentialRevision: h.request.expectedCredentialRevision === h.thirdRevision ? h.firstRevision : h.thirdRevision }, { serviceId: 'claude-subscription' },
        ]) {
            const response = await h.post({ ...h.request, ...patch });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        }
        expect((await h.post({ ...h.request, sessionId: 'invented-session' })).statusCode).toBe(400);
        expect(fetch).not.toHaveBeenCalled();
    });

    it('retains the settlements of distinct concurrent attempt IDs for the same exact Run', async () => {
        let started!: () => void;
        const entered = new Promise<void>((resolve) => { started = resolve; });
        let settle!: (response: Response) => void;
        const providerResponse = new Promise<Response>((resolve) => { settle = resolve; });
        const fetch = vi.fn(() => { started(); return providerResponse; });
        vi.stubGlobal('fetch', fetch);
        await h.activate();
        const firstRequest = { ...h.request, refreshAttemptId: h.request.refreshAttemptId + '-first' };
        const secondRequest = { ...h.request, refreshAttemptId: h.request.refreshAttemptId + '-second' };
        const first = h.post(firstRequest);
        await entered;
        const second = h.post(secondRequest);
        const staleReplay = { ...firstRequest, expectedCredentialRevision: h.thirdRevision };
        try {
            expect((await h.post(staleReplay)).json()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        } finally {
            settle(oauthResponse('concurrent-access'));
        }
        const [firstReply, secondReply] = await Promise.all([first, second]);
        expect(firstReply.json()).toMatchObject({ result: { status: 'refreshed' } });
        expect(secondReply.json()).toEqual(firstReply.json());
        expect((await h.post(staleReplay)).json()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        expect((await h.post(firstRequest)).json()).toEqual(firstReply.json());
        expect((await h.post(secondRequest)).json()).toEqual(secondReply.json());
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(JSON.parse(await readFile(join(h.nativeHome, 'auth.json'), 'utf8')))
            .toMatchObject({ tokens: { access_token: 'concurrent-access', refresh_token: '' } });
    });

    it.each(['same', 'new'] as const)('renews again under a %s attempt ID once a passing failure is over', async retry => {
        const fetch = vi.fn()
            .mockResolvedValueOnce(new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } }))
            .mockResolvedValueOnce(oauthResponse('after-failure-access'));
        vi.stubGlobal('fetch', fetch);
        await h.activate();
        expect((await h.post()).json()).toMatchObject({ ok: true, result: { status: 'failed',
            reason: 'connected_service_credential_refresh_unavailable' } });
        const retryRequest = retry === 'same' ? h.request
            : { ...h.request, refreshAttemptId: h.request.refreshAttemptId + '-retry' };
        expect((await h.post(retryRequest)).json()).toMatchObject({ ok: true, result: { status: 'refreshed',
            result: { accessToken: 'after-failure-access' } } });
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('does not rematerialize or disclose provider material after another credential writer wins the CAS', async () => {
        let started!: () => void;
        const entered = new Promise<void>((resolve) => { started = resolve; });
        let settle!: (response: Response) => void;
        const providerResponse = new Promise<Response>((resolve) => { settle = resolve; });
        vi.stubGlobal('fetch', vi.fn(() => { started(); return providerResponse; }));
        await h.activate();
        const before = await readFile(join(h.nativeHome, 'auth.json'), 'utf8');
        const pending = h.post();
        await entered;
        const current = await h.readCredential();
        await h.mutateCredential({ token: 'happier-token', mutation: { ref: h.account, authenticationModeId: 'oauth',
            expectedCredentialRevision: current.credentialRevision, expectedConfigurationRevision: null,
            content: current.content, metadata: current.metadata } });
        settle(oauthResponse('losing-private-access'));
        const response = await pending;
        expect(response.json().result.status).not.toBe('refreshed');
        expect(response.body).not.toContain('losing-private-access');
        await expect(readFile(join(h.nativeHome, 'auth.json'), 'utf8')).resolves.toBe(before);
    });

    // Contribution shutdown is terminal for the suite-owned real singleton and runs last.
    it.each(['runner', 'release', 'group', 'contribution'] as const)('refuses credentials after %s authority is retired while refresh is pending', async (retirement) => {
        let started!: () => void;
        const entered = new Promise<void>((resolve) => { started = resolve; });
        let settle!: (result: Response) => void;
        vi.stubGlobal('fetch', vi.fn(() => { started(); return new Promise<Response>((resolve) => { settle = resolve; }); }));
        await h.activate();
        try {
            const responsePromise = h.post();
            await entered;
            if (retirement === 'runner') h.retireRunner();
            if (retirement === 'contribution') h.retireContribution();
            if (retirement === 'release') await h.bridge.release(h.request);
            if (retirement === 'group') h.switchGroupAccount('backup');
            settle(oauthResponse());
            const response = await responsePromise;
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
            expect(response.body).not.toContain('access-new');
            if (retirement === 'group') expect((await h.post()).json()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        } finally { settle?.(oauthResponse()); }
    });
});
