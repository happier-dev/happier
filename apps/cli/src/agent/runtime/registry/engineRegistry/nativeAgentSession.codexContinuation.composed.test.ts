import { describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import tweetnacl from 'tweetnacl';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { withHostSessionRuntimeIdentityPublication } from '@/agent/runtime/identity/publication/withHostSession';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { openSessionDataEncryptionKeyForReseal } from '@/api/client/openSessionDataEncryptionKey';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { readSessionMetadataTupleWriterSnapshot } from '@/session/metadata/updateSessionMetadataWithRetry';
import { normalizeUsageLimitRecoveryOperationResult } from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createMutableApiSessionClientFixture, createSessionRuntimeManagedSubtreeRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { MessageQueue2 } from '../../modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '../../permissions/queuedPrompt';
import { runPermissionModePromptLoop } from '../../runPermissionModePromptLoop';
import { createSessionProviderInputConsumer } from '../../session/input/sessionProviderInputConsumer';
import { createSessionProviderInputConsumerSessionAdapter } from '../../waitForNextPermissionModeMessage';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/codex/src/manifest';
import { createCodexAgentRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/engine';
import { withCodexNativeAttachFixture } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support';
import { OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDITS_URL, OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDIT_CONSUME_URL } from '../../../../../../../packages/plugins/codex/src/agent/auth/services/quota/rateLimitResetCreditsClient';
import {
    createExternalContributionFixtures,
    createLease,
    createNativeAgentRuntimeSessionPlanFixture,
    createNativeSessionClientTestPort,
    createSessionHostServiceOwners,
} from './nativeAgentSession.composed.testkit';

// OS user-home discovery is a genuine boundary. Keep startup locks off the
// developer's live native-client lock while retaining the real lock owner.
const osBoundary = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async importOriginal => {
    const actual = await importOriginal<typeof import('node:os')>();
    return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: osBoundary.home || actual.userInfo().homedir }) };
});

describe('native Codex continuation startup settlement', () => {
    it.each(['ready', 'outcome_unknown', 'missing_window'] as const)(
        'preserves the live native reset outcome %s from the Session launch home', async (outcome) => {
        const lifetime = new AbortController();
        const resetsAt = Math.floor(Date.now() / 1_000) + 60;
        const agentId = 'codex';
        const sessionId = 'codex-native-credit';
        let debitCount = 0;
        const request: Parameters<typeof createPluginHttpFixture>[0]['request'] = async request => {
            expect(request.headers).toMatchObject({
                Authorization: 'Bearer fixture-live-token', 'ChatGPT-Account-Id': 'fixture-live-account',
            });
            let payload: unknown;
            if (request.url === OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDITS_URL && request.method === 'GET') {
                payload = { available_count: 1, credits: [{ id: 'fixture-credit', status: 'available' }] };
            } else if (request.url === OPENAI_CODEX_DEFAULT_RATE_LIMIT_RESET_CREDIT_CONSUME_URL && request.method === 'POST') {
                expect(JSON.parse(new TextDecoder().decode(request.body))).toEqual({
                    redeem_request_id: `fixture-live-account:${Math.round(resetsAt / 300)}:reset-credit`,
                });
                debitCount += 1;
                if (outcome === 'outcome_unknown') {
                    throw Object.assign(new Error('fake provider lost the debit response'), { code: 'ETIMEDOUT' });
                }
                payload = { code: 'reset', windows_reset: 1 };
            } else {
                throw new Error(`Unexpected provider request ${request.method} ${request.url}`);
            }
            return { status: 200, finalUrl: request.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(payload)) };
        };
        onTestFinished(() => { lifetime.abort(); osBoundary.home = ''; });
        const admitted = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
        onTestFinished(() => admitted.dispose());
        const catalogEntry = await admitted.registry.acquireAgentCatalogEntry?.(agentId);
        if (!catalogEntry) throw new Error('Current Codex catalog unavailable');
        await withCodexNativeAttachFixture(async fixture => {
            osBoundary.home = fixture.directory;
            await writeFile(join(fixture.directory, 'auth.json'), JSON.stringify({
                auth_mode: 'chatgpt', tokens: { access_token: 'fixture-live-token', account_id: 'fixture-live-account' },
            }));
            const contributions = createExternalContributionFixtures(agentId);
            const manifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
            if (!manifest.ok) throw new Error('Invalid Codex manifest');
            const declaration = manifest.manifest.contributes.agents[0];
            if (!declaration || !('primary' in declaration) || declaration.primary !== 'sessions') throw new Error('Missing Codex Session Agent');
            const plan = await createNativeAgentRuntimeSessionPlanFixture({
                generationSignal: lifetime.signal,
                runtime: await createCodexAgentRuntime({
                    plugin: { id: 'happier.agent.codex', version: '0.0.0' }, agent: { id: agentId }, signal: lifetime.signal,
                }),
                lease: { ...createLease(agentId), pluginId: 'happier.agent.codex' },
                backend: { ...contributions.backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId: 'happier.agent.codex' },
                agent: {
                    ...contributions.agent, catalogEntry, provenance: 'first_party',
                    source: { kind: 'bundled' }, pluginId: 'happier.agent.codex',
                    richDefinition: {
                        ...contributions.agent.richDefinition, provenance: 'first_party',
                        definition: { ...contributions.agent.richDefinition.definition, capabilities: declaration.capabilities },
                    },
                },
                sessionInput: buildPluginSessionBindingInput({
                    credentials: { token: 'fixture-token', encryption: null }, directory: fixture.directory,
                    resolveLateEnvironment: async () => ({ environmentVariables: fixture.launchEnvironment.values,
                        unsetEnvironmentVariables: ['OPENAI_API_KEY', 'CODEX_API_KEY'], sensitiveEnvironmentVariableNames: [] }),
                }),
                createSessionHostServiceOwners,
                createInvocationServices: async () => ({ ...createUnavailablePluginServices(), exec: fixture.exec,
                    http: createPluginHttpFixture({ request }), logger: { debug() {}, info() {}, error() {}, warn() {}, diagnostic() {} } }),
            });
            const session = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata({ path: fixture.directory }) });
            const permission = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Codex reset credit fixture]' });
            const created = await plan.config.createSessionRuntime({
                directory: fixture.directory, metadata: createTestMetadata({ path: fixture.directory }),
                machineId: 'fixture-machine', agentTargetKey: 'agent:happier.agent.codex/codex', session,
                transcriptSession: session, messageBuffer: new MessageBuffer(), mcpServers: {}, permissionHandler: permission,
                getPermissionMode: () => 'default', memoryRecallGuidanceEnabled: false,
                runnerProcessIdentity: null, startupModelSelection: null,
                runWithTerminalModelSelection: async effect => ({ status: 'completed',
                    value: await effect(null, async localEffect => ({ status: 'completed', value: await localEffect() })),
                }),
            });
            try {
                const result = await created.operations.consumeUsageLimitResetCredit!({ sessionId, issueFingerprint: 'live-limit' });
                const projected = normalizeUsageLimitRecoveryOperationResult(result, { sessionId });
                expect(projected).toMatchObject(outcome === 'ready'
                    ? { ok: true, status: 'ready' }
                    : outcome === 'outcome_unknown'
                        ? { ok: false, status: 'outcome_unknown', errorCode: 'outcome_unknown' }
                        : { ok: false, errorCode: 'codex_reset_credit_window_unavailable' });
                expect(debitCount).toBe(outcome === 'missing_window' ? 0 : 1);
            } finally {
                await created.operations.resetOrDisposeRuntime('session_closed');
                await permission.reset();
            }
        }, { rateLimitsRead: () => outcome === 'missing_window'
            ? { ordinaryUsageAllowed: false, rateLimits: { primary: { usedPercent: 100 } } }
            : { rateLimits: { primary: { usedPercent: debitCount === 0 ? 100 : 0, resetsAt } } } });
    });

    it('tells the daemon which conversation a runner without the Session owner opened', async () => {
        const lifetime = new AbortController();
        const agentId = 'codex';
        const sessionId = 'codex-scoped-start';
        const attestSessionOpen = vi.fn(async () => {});
        onTestFinished(() => { lifetime.abort(); osBoundary.home = ''; });
        await withCodexNativeAttachFixture(async fixture => {
            osBoundary.home = fixture.directory;
            const contributions = createExternalContributionFixtures(agentId);
            const manifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
            if (!manifest.ok) throw new Error('Invalid Codex manifest');
            const declaration = manifest.manifest.contributes.agents[0];
            if (!declaration || !('primary' in declaration) || declaration.primary !== 'sessions') throw new Error('Missing Codex Session Agent');
            const plan = await createNativeAgentRuntimeSessionPlanFixture({
                generationSignal: lifetime.signal, attestSessionOpen,
                runtime: await createCodexAgentRuntime({
                    plugin: { id: 'happier.agent.codex', version: '0.0.0' }, agent: { id: agentId }, signal: lifetime.signal,
                }),
                lease: { ...createLease(agentId), pluginId: 'happier.agent.codex' },
                backend: { ...contributions.backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId: 'happier.agent.codex' },
                agent: {
                    ...contributions.agent, provenance: 'first_party', source: { kind: 'bundled' }, pluginId: 'happier.agent.codex',
                    richDefinition: {
                        ...contributions.agent.richDefinition, provenance: 'first_party',
                        definition: { ...contributions.agent.richDefinition.definition, capabilities: declaration.capabilities },
                    },
                },
                sessionInput: buildPluginSessionBindingInput({
                    credentials: { token: 'fixture-token', encryption: null }, directory: fixture.directory,
                    resolveLateEnvironment: async () => ({ environmentVariables: fixture.launchEnvironment.values,
                        unsetEnvironmentVariables: [], sensitiveEnvironmentVariableNames: [] }),
                }),
                createSessionHostServiceOwners,
                createInvocationServices: async () => ({ ...createUnavailablePluginServices(), exec: fixture.exec,
                    logger: { debug() {}, info() {}, error() {}, warn() {}, diagnostic() {} } }),
            });
            const session = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata({ path: fixture.directory }),
                overrides: {
                    canWriteOwnerMetadata: () => false, hasOwnerMetadataAuthority: () => false,
                    readSessionTurnsProjection: async () => null,
                },
            });
            const permission = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Codex scoped Start fixture]' });
            const created = await plan.config.createSessionRuntime!({
                directory: fixture.directory, metadata: {}, machineId: 'fixture-machine', session,
                transcriptSession: session, messageBuffer: {}, mcpServers: {}, permissionHandler: permission,
                getPermissionMode: () => 'default', setThinking() {}, memoryRecallGuidanceEnabled: false,
            } as never);
            try {
                expect(fixture.requests.some(request => request.method === 'thread/start')).toBe(true);
                // The runner can't save the id on the Session, so the daemon's record is what a reopening uses.
                await vi.waitFor(() => expect(attestSessionOpen).toHaveBeenLastCalledWith(expect.objectContaining({
                    phase: 'commit', request: expect.objectContaining({ sessionId, kind: 'create' }),
                    providerSessionId: expect.any(String),
                })));
                // Nobody here can write the owner's part, so the runner must not wait for that.
                expect(attestSessionOpen).not.toHaveBeenCalledWith(expect.objectContaining({ awaitProviderSessionIdPersistence: true }));
            } finally {
                await created.operations.resetOrDisposeRuntime('session_closed');
                await permission.reset();
            }
        });
    });

    it('opens a protected encrypted Session without attempting an Account-owner tuple write', async () => {
        const lifetime = new AbortController();
        const sessionId = 'codex-protected-start';
        const rawOwnerWrite = vi.fn();
        const attestSessionOpen = vi.fn(async () => {});
        onTestFinished(() => { lifetime.abort(); osBoundary.home = ''; });
        await withCodexNativeAttachFixture(async fixture => {
            osBoundary.home = fixture.directory;
            const keyPair = tweetnacl.box.keyPair();
            const sessionEncryption = { type: 'dataKey' as const, publicKey: keyPair.publicKey, machineKey: keyPair.secretKey };
            const ownerCredentials = {
                token: 'fixture-token',
                encryption: { ...sessionEncryption, contentRoot: new Uint8Array(32).fill(89) },
            };
            const hostCredentials = bindRequesterSessionCredentialScope(
                { token: ownerCredentials.token, encryption: sessionEncryption },
                {
                    serverId: 'fixture-home', serverHttpBaseUrl: 'https://fixture-home.test',
                    requesterSession: { sessionId, attribution: {
                        serverId: 'fixture-home', accountId: 'fixture-account', machineId: 'fixture-machine', installationId: 'fixture-installation',
                    } },
                },
            );
            // Home lends the exact Session key to the host independently of the current
            // Account owner envelope. The BOX fixture uses the real key opener.
            const key = await createResourceDataKey({
                credentials: hostCredentials, mode: 'e2ee', suite: 'legacy', purpose: 'session',
            });
            if (key.mode !== 'e2ee') throw new Error('Expected encrypted Session key');
            const fields = buildSessionMetadataEnvelopeFields({
                credentials: ownerCredentials, accountEncryptionMode: 'e2ee',
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                storedContentMode: 'e2ee', encryptionKey: key.dataKey, encryptionVariant: 'dataKey',
                metadata: { path: fixture.directory, host: 'fixture-host' }, agentState: null,
            });
            const rawSession = {
                id: sessionId, encryptionMode: 'e2ee', metadataLayoutVersion: 1, metadataVersion: 1, agentStateVersion: 0,
                metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: null,
                dataEncryptionKey: key.dataEncryptionKey, share: null,
            };
            const protectedSession = { ...rawSession,
                effectiveAccess: createSessionRuntimeManagedSubtreeRecordFixture({ id: sessionId }).effectiveAccess,
            };
            const accountEncryptionCurrentness = {
                mode: 'e2ee' as const, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
                updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' as const },
            };
            await expect(openSessionDataEncryptionKeyForReseal({ credential: hostCredentials, session: protectedSession }))
                .resolves.toMatchObject({ sharedMetadata: { v: 1 } });
            await expect(readSessionMetadataTupleWriterSnapshot({ credentials: ownerCredentials, rawSession, accountEncryptionCurrentness }))
                .resolves.toMatchObject({ value: { metadata: { path: fixture.directory } } });

            const agentId = 'codex';
            const contributions = createExternalContributionFixtures(agentId);
            const manifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
            if (!manifest.ok) throw new Error('Invalid Codex manifest');
            const declaredAgent = manifest.manifest.contributes.agents[0];
            if (!declaredAgent || !('primary' in declaredAgent) || declaredAgent.primary !== 'sessions') throw new Error('Missing Codex Session Agent');
            const runtime = await createCodexAgentRuntime({
                plugin: { id: 'happier.agent.codex', version: '0.0.0' },
                agent: { id: agentId }, signal: lifetime.signal,
            });
            const plan = await createNativeAgentRuntimeSessionPlanFixture({
                generationSignal: lifetime.signal, runtime,
                lease: { ...createLease(agentId), pluginId: 'happier.agent.codex' },
                backend: { ...contributions.backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId: 'happier.agent.codex' },
                attestSessionOpen,
                agent: {
                    ...contributions.agent, provenance: 'first_party', source: { kind: 'bundled' }, pluginId: 'happier.agent.codex',
                    richDefinition: {
                        ...contributions.agent.richDefinition, provenance: 'first_party',
                        definition: { ...contributions.agent.richDefinition.definition, capabilities: declaredAgent.capabilities },
                    },
                },
                sessionInput: buildPluginSessionBindingInput({
                    credentials: hostCredentials, directory: fixture.directory,
                    resolveLateEnvironment: async () => ({
                        environmentVariables: fixture.launchEnvironment.values,
                        unsetEnvironmentVariables: [], sensitiveEnvironmentVariableNames: [],
                    }),
                }),
                createSessionHostServiceOwners,
                createInvocationServices: async () => ({ ...createUnavailablePluginServices(), exec: fixture.exec,
                    logger: { debug() {}, info() {}, error() {}, warn() {}, diagnostic() {} } }),
            });
            const session = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata({ path: fixture.directory }),
                overrides: {
                    canWriteOwnerMetadata: () => false,
                    readSessionTurnsProjection: async () => null,
                    updateMetadata: async () => {
                        rawOwnerWrite();
                        await readSessionMetadataTupleWriterSnapshot({ credentials: hostCredentials, rawSession: protectedSession, accountEncryptionCurrentness });
                    },
                },
            });
            const permission = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Codex protected Start fixture]' });
            const wrapped = withHostSessionRuntimeIdentityPublication({
                plan, identity: { runtimeDescriptor: null, runtimeCapabilities: null, runtimeFacets: null },
            });
            const opening = wrapped.config.createSessionRuntime!({
                directory: fixture.directory, metadata: {}, machineId: 'fixture-machine', session,
                transcriptSession: session, messageBuffer: {}, mcpServers: {}, permissionHandler: permission,
                getPermissionMode: () => 'default', setThinking() {}, memoryRecallGuidanceEnabled: false,
            } as never);
            try {
                const created = await opening;
                expect(fixture.requests.some(request => request.method === 'thread/start')).toBe(true);
                expect(created.runtimeDescriptorV1).toMatchObject({ agentId: 'codex', agent: { backendMode: 'appServer' } });
                expect(created.daemonOpenIdentityPublication).toBe('create');
                expect(attestSessionOpen).toHaveBeenCalledWith(expect.objectContaining({
                    phase: 'commit',
                    request: expect.objectContaining({ sessionId, kind: 'create' }),
                    openedRuntimeDescriptor: expect.objectContaining({ agentId }),
                }));
                expect(attestSessionOpen).toHaveBeenCalledWith(expect.objectContaining({
                    phase: 'commit',
                    request: expect.objectContaining({ sessionId, kind: 'create' }),
                    providerSessionId: expect.any(String),
                    awaitProviderSessionIdPersistence: true,
                }));
                expect(rawOwnerWrite).not.toHaveBeenCalled();
                await created.operations.resetOrDisposeRuntime('session_closed');
            } finally {
                lifetime.abort();
                await permission.reset();
            }
        });
    });

    it('revises a retained daemon thread through native developer history with prefix-free input', async () => {
        const lifetime = new AbortController();
        onTestFinished(() => { lifetime.abort(); osBoundary.home = ''; });
        await withCodexNativeAttachFixture(async fixture => {
            osBoundary.home = fixture.directory;
            const contributions = createExternalContributionFixtures('acme-codex-startup-fixture');
            const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
            if (!admitted.ok) throw new Error('Invalid Codex manifest');
            const declaredAgent = admitted.manifest.contributes.agents[0];
            if (!declaredAgent || !('primary' in declaredAgent) || declaredAgent.primary !== 'sessions') throw new Error('Missing Codex Session Agent');
            const runtime = await createCodexAgentRuntime({
                plugin: { id: 'happier.agent.codex', version: '0.0.0' },
                agent: { id: 'codex' }, signal: lifetime.signal,
            });
            const sessionInput = buildPluginSessionBindingInput({
                credentials: { token: 'fixture-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
                directory: fixture.directory, resume: 'retained-thread',
                resolveLateEnvironment: async () => ({ environmentVariables: fixture.launchEnvironment.values,
                    unsetEnvironmentVariables: [], sensitiveEnvironmentVariableNames: [] }),
            });
            const plan = await createNativeAgentRuntimeSessionPlanFixture({
                generationSignal: lifetime.signal, runtime, lease: createLease(contributions.agent.id),
                backend: contributions.backend,
                agent: { ...contributions.agent, richDefinition: {
                    ...contributions.agent.richDefinition, definition: {
                        ...contributions.agent.richDefinition.definition, capabilities: declaredAgent.capabilities,
                    },
                } },
                sessionInput: { ...sessionInput, bootstrap: { ...sessionInput.bootstrap,
                    runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {
                        backendMode: 'appServer', providerSessionId: 'retained-thread', appServerTransport: 'daemonProxy',
                    } },
                } },
                createSessionHostServiceOwners,
                createInvocationServices: async () => ({ ...createUnavailablePluginServices(), exec: fixture.exec,
                    logger: { debug() {}, info() {}, error() {}, warn() {}, diagnostic() {} } }),
            });
            const session = createMutableApiSessionClientFixture({ sessionId: 'codex-startup-session',
                metadata: createTestMetadata({ path: fixture.directory, permissionMode: 'default', permissionModeUpdatedAt: 0 }),
                overrides: { readSessionTurnsProjection: async () => null } });
            // Only the Session persistence boundary admits input; host/native logic stays real.
            session.reconcileSessionInputForProviderDispatch = async () => 'admitted';
            const permission = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Codex startup fixture]' });
            let currentPlan = 'PLAN_V3';
            const created = await plan.config.createSessionRuntime({
                directory: fixture.directory, metadata: {}, machineId: 'machine-fixture', session,
                transcriptSession: session, messageBuffer: {}, mcpServers: {}, permissionHandler: permission,
                getPermissionMode: () => 'default', setThinking() {}, memoryRecallGuidanceEnabled: false,
                resolveFreshSessionSystemPrompt: async () => currentPlan,
            } as never);
            try {
                expect(created.operations.readSessionStartupInstructionsSupport?.()).toBe(true);
                expect(created.operations.readSessionStartupInstructions?.()?.instructions).toBe('PLAN_V3');
                const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(mode => mode.permissionMode,
                    { batcher: combinePermissionModeQueuedPrompts });
                const inputConsumer = createSessionProviderInputConsumer({ messageQueue: queue,
                    session: createSessionProviderInputConsumerSessionAdapter(session) });
                const accepted = new Map<string, (() => void) | null>();
                created.nativeRuntime?.setOnPromptDeliveryOutcome(outcome => {
                    if (outcome.type === 'input-accepted') {
                        accepted.get('localInputId' in outcome ? outcome.localInputId : outcome.localId)?.();
                    }
                });
                const turns = [{ text: 'apply V3', plan: 'PLAN_V3' }, { text: 'apply V4', plan: 'PLAN_V4' },
                    { text: 'unchanged V4', plan: 'PLAN_V4' }];
                let index = 0;
                const enqueue = () => queue.push({ text: turns[index]!.text, localId: `input-${index}`, userMessageSeq: index + 1,
                    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } },
                { permissionMode: 'default' });
                enqueue();
                const failures: unknown[] = [];
                await runPermissionModePromptLoop({
                    providerName: 'Codex', agentMessageType: 'qwen', explicitPermissionMode: undefined,
                    session, messageQueue: queue, inputConsumer, permissionHandler: permission, runtime: created.operations,
                    createOverrideSynchronizer: () => ({ syncFromMetadata() {}, async flushPendingAfterStart() {} }),
                    messageBuffer: new MessageBuffer(), shouldExit: () => index === turns.length,
                    getAbortSignal: () => lifetime.signal, keepAlive() {}, setThinking() {},
                    sendReady: () => { index += 1; if (index < turns.length) { currentPlan = turns[index]!.plan; enqueue(); } },
                    currentPermissionModeUpdatedAt: 0, setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {},
                    initialResumeId: 'retained-thread', resolveFreshSessionSystemPrompt: async () => currentPlan,
                    readSessionPromptPlanDeliveryState: () => ({
                        startupInstructionsSupported: declaredAgent.capabilities.sessions.startupInstructions?.versions.includes(1) === true,
                        revisionChanges: declaredAgent.capabilities.sessions.startupInstructions?.revisionChanges,
                    }),
                    registerProviderAcceptedEffect: (localId, effect) => { accepted.set(localId, effect); },
                    onPromptFailure: error => { failures.push(error); }, formatPromptErrorMessage: String,
                });
                expect(failures).toEqual([]);
                expect(fixture.requests.filter(request => request.method === 'turn/start').map(request => request.params.input))
                    .toEqual(['apply V3', 'apply V4', 'unchanged V4']
                        .map(text => [expect.objectContaining({ type: 'text', text })]));
                const resumes = fixture.requests.filter(request => request.method === 'thread/resume');
                expect(resumes).toHaveLength(2);
                const injections = fixture.requests.filter(request => request.method === 'thread/inject_items');
                expect(injections).toHaveLength(2);
                expect(injections.map(request => request.params.items)).toEqual(['PLAN_V3', 'PLAN_V4'].map(text => [{
                    type: 'message', role: 'developer', content: [{ type: 'input_text', text: expect.stringContaining(text) }],
                }]));
                expect(fixture.nativeLaunches).toEqual([]);
            } finally {
                await created.operations.resetOrDisposeRuntime();
                await permission.reset();
            }
        }, { onTurnStart: ({ socket, params, turnId }) => {
            socket.send(JSON.stringify({ method: 'turn/completed', params: {
                threadId: params.threadId, turn: { id: turnId, status: 'completed' },
            } }));
        } });
    });

    it.each(['silent', 'rejected'] as const)('settles %s thread/read through real native-open before input admission', async mode => {
        let stage = 'fixture_setup';
        const methods: string[] = [];
        const diagnostics: { code: string; details: unknown }[] = [];
        const attestSessionOpen = vi.fn(async (_attestation: unknown) => {});
        const lifetime = new AbortController();
        onTestFinished(() => { lifetime.abort(); osBoundary.home = ''; });
        onTestFailed(() => {
            lifetime.abort();
            console.error('Native startup boundary evidence', { stage, methods, codes: diagnostics.map(item => item.code) });
        });
        await withCodexNativeAttachFixture(async fixture => {
            osBoundary.home = fixture.directory;
            stage = 'runtime_plan';
            if (mode === 'rejected') fixture.failRead();
            const agentId = 'acme-codex-startup-fixture';
            const contributions = createExternalContributionFixtures(agentId);
            const admittedManifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
            if (!admittedManifest.ok) throw new Error('Codex manifest fixture is invalid');
            const declaredAgent = admittedManifest.manifest.contributes.agents[0];
            if (!declaredAgent || !('primary' in declaredAgent) || declaredAgent.primary !== 'sessions') throw new Error('Codex Session Agent declaration is absent');
            const runtime = await createCodexAgentRuntime({
                plugin: { id: 'happier.agent.codex', version: '0.0.0' },
                agent: { id: 'codex' }, signal: new AbortController().signal,
            });
            const plan = await createNativeAgentRuntimeSessionPlanFixture({
                generationSignal: lifetime.signal,
                attestSessionOpen,
                runtime, lease: createLease(agentId), backend: contributions.backend,
                agent: { ...contributions.agent, richDefinition: {
                    ...contributions.agent.richDefinition,
                    definition: { ...contributions.agent.richDefinition.definition,
                        capabilities: declaredAgent.capabilities },
                } },
                sessionInput: buildPluginSessionBindingInput({
                    credentials: { token: 'fixture-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
                    directory: fixture.directory, backendTarget: { kind: 'backend', backendId: agentId },
                    resume: 'retained-thread',
                    resolveLateEnvironment: async () => ({
                        environmentVariables: { ...fixture.launchEnvironment.values,
                            // Use the existing configurable RPC owner budget.
                            HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '250' },
                        unsetEnvironmentVariables: [], sensitiveEnvironmentVariableNames: [],
                    }),
                }),
                createSessionHostServiceOwners,
                createInvocationServices: async () => ({ ...createUnavailablePluginServices(), exec: fixture.exec,
                    logger: { diagnostic() {}, debug(code: string) { diagnostics.push({ code, details: undefined }); }, info() {}, error() {}, warn(code: string, details?: unknown) {
                        diagnostics.push({ code, details });
                    } } }),
            });
            stage = 'native_open';
            const opening = plan.config.createSessionRuntime({
                directory: fixture.directory, metadata: {}, machineId: 'machine-fixture',
                session: createNativeSessionClientTestPort('session-fixture'), transcriptSession: {},
                messageBuffer: {}, mcpServers: {}, permissionHandler: {}, getPermissionMode: () => 'default',
                setThinking() {}, memoryRecallGuidanceEnabled: false,
            } as never);
            await expect(opening).rejects.toMatchObject({ name: 'AgentSessionContinuationUnreachableError',
                diagnostic: { code: 'codex_continuation_unreachable', severity: 'error' } });
            stage = 'refusal_assertions';
            expect(diagnostics).toContainEqual(expect.objectContaining({ code: 'codex_continuation_unreachable' }));
            if (mode === 'rejected') {
                expect(diagnostics).toContainEqual({ code: 'codex_continuation_unreachable',
                    details: expect.objectContaining({ phase: 'codex.thread_read', errorCode: '-32000' }) });
                expect(attestSessionOpen).toHaveBeenCalledWith(expect.objectContaining({
                    phase: 'refused',
                    request: expect.objectContaining({ sessionId: 'session-fixture' }),
                    failure: expect.objectContaining({
                        code: 'codex_continuation_unreachable',
                        failureCause: expect.objectContaining({
                            phase: 'client_start',
                            actionCause: {
                                phase: 'codex.thread_read', errorClass: 'JsonRpcApplicationError',
                                errorCode: '-32000', httpStatus: null,
                            },
                        }),
                    }),
                }));
                expect(JSON.stringify(attestSessionOpen.mock.calls)).not.toContain('rollout persistence failed');
            }
            expect(fixture.requests.some(request => request.method === 'thread/read')).toBe(true);
            expect(fixture.requests.some(request => request.method === 'thread/resume' || request.method === 'turn/start')).toBe(false);
            stage = 'fixture_cleanup';
        }, { ignoreThreadRead: mode === 'silent', observer: {
            recordAppServerRequest(method) { methods.push(method); }, recordLaunch() {},
        } });
    });
});
