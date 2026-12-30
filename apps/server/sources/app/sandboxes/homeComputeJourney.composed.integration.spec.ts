import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { createFileHomeConnectionDescriptorContinuityStore } from '@/app/features/homeConnectionDescriptorContinuity';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerTerminalAuthRequestRoutes } from '@/app/api/routes/auth/registerTerminalAuthRequestRoutes';
import { resolveTerminalAuthRequestPolicyFromEnv, terminalAuthRequestExpiresAt } from '@/app/api/routes/auth/terminalAuthRequestPolicy';
import { withAuthenticatedTestApp, type createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createE2bWeb, homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { readManagedAdmissionState } from '@/app/machines/managed/managedMachineProjection';
import { db } from '@/storage/db';
import { createConversionRecipientFixture } from '@/testkit/accountEncryption';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { CLAUDE_SUBSCRIPTION_MATERIALIZATION_CONTRACT_V1 } from '@happier-dev/protocol/agents/claude/connectedAccountMaterialization';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { bindManagedAgentStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { DIRECT_CLOUD_COMPUTER_START_OFFER_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';

import { resolveSessionEncryptionContext } from '../../../../cli/src/api/client/encryptionKey';
import { readAccountIdFromToken } from '../../../../cli/src/cloud/decodeJwtPayload';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { decryptStoredSessionPayload, openSessionForRead } from '../../../../cli/src/session/transport/encryption/sessionEncryptionContext';
import { postSessionCreationRequest } from '../../../../cli/src/session/transport/http/sessionCreation';
import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth, type TestAuth } from '../../../../../packages/tests/src/testkit/auth';
import { sendUserMessage } from '../../../../../packages/tests/src/testkit/sessionUserMessage';
import { fetchAllMessages, fetchSessionV2 } from '../../../../../packages/tests/src/testkit/sessions';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { connectJourneyApp, createHomeComputeJourneyRuntime } from './homeComputeJourney.composed.testkit';

vi.mock('expo-updates', async () => (await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@shopify/react-native-skia', async () => (await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('expo-secure-store', () => {
    const stored = new Map<string, string>();
    return {
        getItemAsync: async (key: string) => stored.get(key) ?? null,
        setItemAsync: async (key: string, value: string) => { stored.set(key, value); },
        deleteItemAsync: async (key: string) => { stored.delete(key); },
    };
});

// Match the App test harness's native storage boundary. The actual TokenStorage
// and Account connection still read and write through their normal owners.
vi.mock('@react-native-async-storage/async-storage', () => {
    const stored = new Map<string, string>();
    return { default: {
        getItem: async (key: string) => stored.get(key) ?? null,
        setItem: async (key: string, value: string) => { stored.set(key, value); },
        removeItem: async (key: string) => { stored.delete(key); },
        clear: async () => { stored.clear(); },
        getAllKeys: async () => Array.from(stored.keys()),
    } };
});

const homeId = `srv_${'j'.repeat(32)}`;
const funding = { kind: 'home', size: 'small' } as const;
type App = ReturnType<typeof createAuthenticatedTestApp>;
type Runtime = Awaited<ReturnType<typeof createHomeComputeJourneyRuntime>>;

type Journey = (fixtures: { app: App; url: string; runtime: Runtime; web: ReturnType<typeof createE2bWeb>; workerErrors: unknown[] }) => Promise<void>;

it('starts an encrypted Home computer, then a second device reads while it is stopped and wakes the same Session by replying',
    () => withHomeComputeJourney('optional', runJourney), 420_000);

it('starts a Run now on the guest the Home paid for, using the plain Account that pressed',
    () => withHomeComputeJourney('plaintext_only', runPlainWorkflowJourney), 420_000);

async function withHomeComputeJourney(storagePolicy: 'optional' | 'plaintext_only', journey: Journey) {
    const savedEnv = snapshotEnv();
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'home-compute-journey-', initAuth: true, initEncrypt: true,
        env: { ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: storagePolicy,
            HAPPIER_COMPUTE_PROVIDERS: JSON.stringify([{ id: 'first', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, state: 'active' }]),
            HAPPIER_COMPUTE_PROVIDER_KEYS: JSON.stringify({ first: 'provider-fixture-key' }) } });
    let journeyFailure: unknown;
    try {
        const host = Object.values(networkInterfaces()).flat().find(address => address?.family === 'IPv4' && !address.internal)?.address;
        if (!host) throw new Error('The hosted pairing fixture needs a non-loopback IPv4 interface');
        const tls = await createEphemeralTlsServerFixture({ additionalIpAddresses: [host] });
        try {
            const runtime = await createHomeComputeJourneyRuntime(harness.baseDir, tls.caCertificatePath);
            const web = createE2bWeb(homeId);
            web.state.sourceGuest = { storageRoot: harness.baseDir, caCertificatePath: tls.caCertificatePath, startDaemon: runtime.startDaemon };
            const workerErrors: unknown[] = [];
            const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request, onError: error => workerErrors.push(error) });
            try {
                const [cert, key] = await Promise.all([readFile(tls.leafCertificatePath), readFile(tls.privateKeyPath)]);
                await withAuthenticatedTestApp(async app => {
                    runtime.register(app);
                    if (storagePolicy === 'plaintext_only') automationRoutes(app);
                    const terminalAuthPolicy = resolveTerminalAuthRequestPolicyFromEnv(process.env);
                    registerTerminalAuthRequestRoutes(app, { terminalAuthPolicy,
                        isTerminalAuthExpired: createdAt => terminalAuthRequestExpiresAt(createdAt, terminalAuthPolicy) <= Date.now() });
                    await machinesRoutes(app);
                    featuresRoutes(app, { homeConnectionDescriptorContinuityStore: createFileHomeConnectionDescriptorContinuityStore(join(harness.baseDir, 'descriptor.json')) });
                }, async app => {
                    try {
                        const url = await app.listen({ host, port: 0 });
                        process.env.HAPPIER_CANONICAL_SERVER_URL = url;
                        process.env.HAPPIER_PUBLIC_SERVER_URL = url;
                        await journey({ app, url, runtime, web, workerErrors });
                    } catch (error) {
                        journeyFailure = error;
                        const daemon = await runtime.daemonDiagnostics();
                        if (daemon) console.error('Hosted guest diagnostics', daemon);
                        throw error;
                    } finally {
                        await worker.stop();
                        await runtime.close(app);
                    }
                }, { authentication: 'real', https: { cert, key } });
            } finally {
                await worker.stop();
                await runtime.close();
            }
        } finally { await tls.cleanup(); }
    } catch (error) {
        if (journeyFailure && journeyFailure !== error) {
            journeyFailure = new AggregateError([journeyFailure, error], 'Journey and runtime cleanup both failed');
        } else {
            journeyFailure = error;
        }
        throw journeyFailure;
    } finally {
        try { await harness.close(); }
        catch (error) {
            if (journeyFailure) throw new AggregateError([journeyFailure, error], 'Journey and SQLite fixture cleanup both failed');
            throw error;
        } finally { restoreEnv(savedEnv); }
    }
}

const runPlainWorkflowJourney: Journey = async ({ url, runtime, web, workerErrors }) => {
    const requester = await createTestAuth(url, { allowPlain: true });
    const other = await createTestAuth(url, { allowPlain: true });
    const accountId = readAccountIdFromToken(requester.token);
    const otherAccountId = readAccountIdFromToken(other.token);
    if (!accountId || !otherAccountId) throw new Error('The plain Home did not provision both Accounts');
    expect(otherAccountId).not.toBe(accountId);
    expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { encryptionMode: true } }))
        .toEqual({ encryptionMode: 'plain' });

    const presetId = randomUUID();
    const runId = randomUUID();
    const project = { directory: '~', sessionPlacement: { kind: 'preset', homeId, presetId } } as const;

    // Run placement uses the same App producers as the button. Leave dispatch to the guest to prove its first start.
    async function placeRun() {
        const [
            { resolveWorkflowRunPresetMachine }, { readWorkflowRunStartForNewComputer }, { captureActiveServerAccountScopeLifetime },
        ] = await Promise.all([
            import('../../../../ui/sources/components/workflows/run/resolveWorkflowRunPresetMachine'),
            import('../../../../ui/sources/components/workflows/run/useWorkflowRunNowController'),
            import('../../../../ui/sources/sync/domains/scope/activeServerAccountScope'),
        ]);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('The App did not connect its active Account');
        const workflowRun = readWorkflowRunStartForNewComputer({
            runId,
            source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [
                { kind: 'action', id: 'check-guest', actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1,
                    input: { command: { kind: 'literal', value: 'printf home-workflow-guest' } } },
            ] } },
        });
        return await resolveWorkflowRunPresetMachine(project, { runId, start: { workflowRun }, computers: new Map(), onRequest: () => {} }, lifetime);
    }

    const device = await connectJourneyApp({ url, homeId, token: requester.token });
    try {
        const { createMachinePresetCollectionClient } = await import('../../../../ui/sources/sync/ops/machines/machinePresetCollectionClient');
        const saved = await createMachinePresetCollectionClient({ serverId: device.serverId, accountId }, homeId).saveDraft({
            id: presetId, owner: { kind: 'account', accountId },
            draft: { name: 'Plain Home Run computer', funding, workflowRunEndEffect: 'stop' },
        });
        expect(saved).toMatchObject({ kind: 'succeeded', value: { kind: 'saved' } });
    } finally { await device.close(); }

    const otherDevice = await connectJourneyApp({ url, homeId, token: other.token });
    try {
        await expect(placeRun()).rejects.toMatchObject({ rawCode: 'preset_not_found' });
        expect(web.state.created).toBe(0);
    } finally { await otherDevice.close(); }

    const pressingDevice = await connectJourneyApp({ url, homeId, token: requester.token });
    try {
        const placed = await placeRun();
        const managedId = placed.input?.managedCreation?.managedId;
        const machineId = placed.project.machineId;
        if (!managedId || !machineId) throw new Error('Run now did not return its guest Computer');
        await vi.waitFor(async () => {
            const started = await db.automationRun.findUnique({ where: { id: runId } });
            const machine = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId }, select: { admittedInput: true } });
            const { homeCreation, workflowRunId } = readManagedAdmissionState(machine.admittedInput);
            const diagnostic = JSON.stringify({ workerErrors: workerErrors.map(String), workflowRunId,
                pending: homeCreation?.pending, errorCode: homeCreation?.errorCode });
            expect(started, diagnostic).toMatchObject({
                id: runId, accountId, managedCreationId: managedId, claimedByMachineId: machineId, startedAt: expect.any(Date),
            });
        }, { timeout: 60_000, interval: 500 });
        const guest = await runtime.credentials(homeId);
        expect(guest.token).not.toBe(requester.token);
        expect(readAccountIdFromToken(guest.token)).toBe(accountId);
        expect(web.state.created).toBe(1);
    } finally { await pressingDevice.close(); }
};

async function runJourney({ app, url, runtime, web, workerErrors }: {
    app: App; url: string; runtime: Runtime; web: ReturnType<typeof createE2bWeb>; workerErrors: unknown[];
}) {
    const { auth: deviceOne } = await createPqEnrolledTestAccount(url, homeId);
    const accountId = readAccountIdFromToken(deviceOne.token);
    if (!accountId) throw new Error('The recovery key did not provision an Account');
    const { recipient } = await createConversionRecipientFixture(accountId, deviceOne.accountSigningSeed);
    const headers = { authorization: `Bearer ${deviceOne.token}`, 'x-happier-account-stored-content-protocol': '4' };
    const presetId = randomUUID();
    const setupMarker = randomUUID();
    const chosenSecret = await createJourneySavedSecret(app, headers, recipient, 'Setup-only value', setupMarker);
    const agentAccount = await createJourneyClaudeAccount(app, headers, deviceOne.accountSigningSeed);
    const unchosenSecret = await createJourneySavedSecret(app, headers, recipient, 'Unpicked value', randomUUID());
    const setup: MachineSetupV1 = {
        scripts: [{ body: `printf '%s' "$SETUP_ONLY" > "$HOME/home-compute-creation-setup"`, affects: 'none' }],
        secretRefs: { v: 1, bindings: { SETUP_ONLY: { ref: chosenSecret.ref, revision: chosenSecret.revision } } },
    };
    const offer = await app.inject({ method: 'GET', url: DIRECT_CLOUD_COMPUTER_START_OFFER_PATH_V1, headers });
    expect(offer.json()).toMatchObject({ encryptedStartReady: true });
    const device = await connectJourneyApp({ url, homeId, token: deviceOne.token, recoverySecret: deviceOne.accountSigningSeed });
    const departure = new AbortController();
    const prompt = 'First message for this encrypted Home Session';
    let sessionId: string;
    let managedId: string;
    let firstAnswer: string;
    try {
        ({ sessionId, managedId } = await startFromApp({ accountId, serverId: device.serverId, presetId, setup, agentAccount, prompt, departure, workerErrors }));
        await expect(runtime.setupMarker()).resolves.toBe(setupMarker);
        firstAnswer = await runtime.answerFor(prompt);
        await vi.waitFor(async () => {
            expect(await readTranscript(url, deviceOne, sessionId)).toContainEqual(expect.stringContaining(firstAnswer));
        }, { timeout: 60_000, interval: 500 });
    } finally {
        departure.abort();
        await device.close();
    }

    await wakeFromSecondDevice({ app, url, accountId, managedId, sessionId, deviceOne, prompt, firstAnswer, web, workerErrors, runtime, unchosenSecret });
}

async function createJourneySavedSecret(app: App, headers: Record<string, string>,
    recipient: Awaited<ReturnType<typeof createConversionRecipientFixture>>['recipient'], name: string, value: string) {
    const resourceId = randomUUID();
    const resourceDataKey = tweetnacl.randomBytes(tweetnacl.secretbox.keyLength);
    const keyEnvelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient },
        purpose: 'saved-secret', dataKey: resourceDataKey, randomBytes: tweetnacl.randomBytes });
    const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey,
        content: { v: 1, name, kind: 'token', value }, randomBytes: tweetnacl.randomBytes });
    const created = await app.inject({ method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'), headers,
        payload: { resourceId, displayName: name, kind: 'token', encryptionMode: 'e2ee', storedContent,
            keyEnvelopes: [keyEnvelope] } });
    expect(created.statusCode, created.body).toBe(200);
    return { resourceId, ref: formatSharedSavedSecretRefV1(resourceId), revision: created.json<{ revision: number }>().revision };
}

async function createJourneyClaudeAccount(app: App, headers: Record<string, string>, recoverySecret: Uint8Array) {
    // The local Claude process represents a vendor-issued setup token. The Home stores it
    // through its real Connected Account route and the App picks it for this Session.
    const { service, setupToken } = CLAUDE_SUBSCRIPTION_MATERIALIZATION_CONTRACT_V1;
    const source = await app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, headers });
    expect(source.statusCode).toBe(200);
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(source.json());
    const ref = { service, accountId: randomUUID() };
    const content = sealQualifiedConnectedAccountContentEnvelope({
        kind: 'credential', accountMode: 'e2ee', writePolicy: admitAccountWritePolicy({
            mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null,
        }),
        material: { type: 'legacy', secret: recoverySecret, contentRoot: deriveAccountContentRootV2(recoverySecret) },
        payload: { v: 1, values: { setupToken: `sk-ant-oat01-${randomUUID()}` } }, randomBytes: tweetnacl.randomBytes,
    });
    const saved = await app.inject({ method: 'POST', url: '/v4/connect/qualified/credential', headers,
        payload: { ref, authenticationModeId: setupToken.authenticationModeId, expectedCredentialRevision: null,
            metadata: { kind: 'token', scopes: ['user:inference'] }, content } });
    expect(saved.statusCode, saved.body).toBe(200);
    return ref;
}

async function startFromApp({ accountId, serverId, presetId, setup, agentAccount, prompt, departure, workerErrors }: {
    accountId: string; serverId: string; presetId: string; setup: MachineSetupV1;
    agentAccount: Awaited<ReturnType<typeof createJourneyClaudeAccount>>;
    prompt: string; departure: AbortController; workerErrors: unknown[];
}) {
    const [{ runManagedMachineCreation }, { createManagedMachineSelectionDraft, managedMachinePresetOrigin },
        { executeManualSessionSpawnNewAction }, { buildManualSessionCreationKey }, { createMachinePresetCollectionClient }] = await Promise.all([
        import('../../../../ui/sources/components/settings/machines/managed/managedMachineCreation'),
        import('../../../../ui/sources/sync/domains/state/newSessionManagedMachineDraft'),
        import('../../../../ui/sources/sync/ops/actions/sessionSpawnNewAction'),
        import('../../../../ui/sources/sync/domains/session/spawn/manualSessionSpawnOperation'),
        import('../../../../ui/sources/sync/ops/machines/machinePresetCollectionClient'),
    ]);
    const scope = { serverId, accountId };
    const saved = await createMachinePresetCollectionClient(scope, homeId).saveDraft({ id: presetId,
        owner: { kind: 'account', accountId }, draft: { name: 'Encrypted Home computer', funding, setup },
    });
    if (saved.kind !== 'succeeded' || saved.value.kind !== 'saved') {
        throw new Error(`The App could not save its selected Preset: ${saved.kind === 'failed' ? saved.code : saved.kind === 'succeeded' ? saved.value.kind : saved.kind}`);
    }
    const preset = saved.value.preset;
    expect(preset).toMatchObject({ contentEncryptionMode: 'e2ee', recipientProjection: { content: { t: 'encrypted' } }, setup });
    const selection = { kind: 'preset', homeId: preset.homeId, id: preset.id, revision: preset.revision } as const;
    const requestId = randomUUID();
    const progress: string[] = [];
    const creation = await runManagedMachineCreation({
        draft: createManagedMachineSelectionDraft({ deferredAuthorPreset: true, selection,
            presetContentOverride: { content: preset.recipientProjection.content },
            presetOrigin: { ...managedMachinePresetOrigin(preset), name: preset.name, homeCreates: true, homeFunding: funding } }),
        acquisition: { requestId, selection }, scope, signal: departure.signal,
        isCurrent: () => !departure.signal.aborted, onAcquisitionChange: () => {},
        onProgress: update => progress.push(update.kind === 'failed' ? update.code : update.kind),
        onApprovalPending: () => { throw new Error('Start unexpectedly requested another approval'); },
    });
    if (creation.kind !== 'enrolled' || !creation.foregroundCreationSetup) {
        throw new Error(`App Start did not yield an enrolled guest and its Setup: ${JSON.stringify({ outcome: creation.kind, progress, workerErrors: workerErrors.map(error => error instanceof Error ? error.message : String(error)) })}`);
    }
    expect(creation.foregroundCreationSetup.creationSetup).toEqual({ preset: { id: preset.id, revision: preset.revision,
        setupRevision: preset.setupRevision }, setup });
    const creationKey = buildManualSessionCreationKey(requestId);
    const spawnInput = bindManagedAgentStartV1({
        directory: { kind: 'managed' }, creationKey,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, initialInput: { text: prompt },
        connectedServices: { v: 2, bindingsByServiceId: {
            [buildQualifiedPluginContributionKey(agentAccount.service)]: { source: 'connected', selection: 'profile', profileId: agentAccount.accountId },
        } },
    }, {
        executionTarget: { serverId, machineId: creation.machine.enrolledMachineId },
        managedCreation: { homeId: creation.machine.homeId, managedId: creation.machine.id, controller: creation.machine.controller },
    });
    const started = await executeManualSessionSpawnNewAction({ ...spawnInput, creationKey }, {
        surface: 'ui', actionRequestId: requestId, signal: departure.signal, foregroundCreationSetup: creation.foregroundCreationSetup,
    }, { scope, machineHomeDir: '', userAttemptId: requestId });
    if (started.status !== 'executed') throw new Error(`Manual Start custody: ${started.reason}`);
    if (!started.action.ok) {
        const { errorCode, error, failureCause, details } = started.action;
        throw new Error(`App could not Start the Session: ${JSON.stringify({ errorCode, error, failureCause, details })}`);
    }
    const result = started.action.result;
    if (result.type !== 'success') throw new Error(`The Session did not start: ${result.type === 'error' ? result.code : result.type}`);
    return { sessionId: result.sessionId, managedId: creation.machine.id };
}

async function wakeFromSecondDevice({ app, url, accountId, managedId, sessionId, deviceOne, prompt, firstAnswer, web, workerErrors, runtime, unchosenSecret }: {
    app: App; url: string; accountId: string; managedId: string; sessionId: string;
    deviceOne: TestAuth; prompt: string; firstAnswer: string; web: ReturnType<typeof createE2bWeb>; workerErrors: unknown[]; runtime: Runtime;
    unchosenSecret: Awaited<ReturnType<typeof createJourneySavedSecret>>;
}) {
    const deviceTwo = await createTestAccountRecoveryAuth(url, deviceOne, 'ml-dsa-65', undefined, { requireExistingAccount: true, expectedServerId: homeId });
    expect(deviceTwo.token).not.toBe(deviceOne.token);
    expect(readAccountIdFromToken(deviceTwo.token)).toBe(accountId);
    const headers = { authorization: `Bearer ${deviceTwo.token}` };
    const retained = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
    const stopped = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', headers, payload: {
        action: 'machines.managed.power.set', requestId: randomUUID(),
        input: { homeId, managedId, when: 'now', expectedRevision: retained.intentRevision, intent: 'stop' },
    } });
    expect(stopped.statusCode, stopped.body).toBe(200);
    const lease = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
    await vi.waitFor(async () => {
        expect(await lease(), JSON.stringify(workerErrors)).toMatchObject({ status: 'hibernated', providerResourceId: 'sandbox-1' });
        expect(web.sandboxes.get('sandbox-1')?.state).toBe('paused');
    }, { timeout: 60_000 });

    const earlier = await readTranscript(url, deviceTwo, sessionId);
    expect(earlier).toContainEqual(expect.stringContaining(prompt));
    expect(earlier).toContainEqual(expect.stringContaining(firstAnswer));
    expect(await lease()).toMatchObject({ status: 'hibernated', providerResourceId: 'sandbox-1' });
    expect(web.sandboxes.get('sandbox-1')?.state).toBe('paused');

    const followup = 'Reply from the second device while the computer sleeps';
    await sendUserMessage({ fixture: { serverBaseUrl: url, auth: deviceTwo, accountSecret: deviceTwo.accountSigningSeed }, sessionId, text: followup });
    const answer = await runtime.answerFor(followup);
    await vi.waitFor(async () => {
        const resumed = await readTranscript(url, deviceTwo, sessionId);
        expect(resumed.slice(earlier.length)).toContainEqual(expect.stringContaining(followup));
        expect(resumed.slice(earlier.length)).toContainEqual(expect.stringContaining(answer));
        expect(resumed.slice(0, earlier.length)).toEqual(earlier);
        expect(await lease()).toMatchObject({ status: 'running', providerResourceId: 'sandbox-1' });
        expect(web.state.created).toBe(1);
    }, { timeout: 90_000, interval: 500 });

    const guestCredential = await runtime.credentials(homeId);
    expect(guestCredential.encryption).toBeNull();
    const unrelated = await createUnrelatedSession(url, deviceTwo);
    expect(unrelated).not.toBe(sessionId);
    await expect(fetchSessionV2(url, deviceTwo.token, unrelated)).resolves.toMatchObject({ id: unrelated, encryptionMode: 'e2ee' });
    const refused = await fetch(`${url}/v2/sessions/${unrelated}`, { headers: { authorization: `Bearer ${guestCredential.token}` } });
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toMatchObject({ error: 'credential_scope_denied' });

    const materialPath = `/v1/account/saved-secrets/resources/materials?resourceId=${unchosenSecret.resourceId}&expectedRevision=${unchosenSecret.revision}`;
    const ownerRead = await fetch(`${url}${materialPath}`, { headers: { authorization: `Bearer ${deviceTwo.token}` } });
    expect(ownerRead.status).toBe(200);
    await expect(ownerRead.json()).resolves.toMatchObject({ resources: [{ storedContent: { t: 'encrypted' } }] });
    const guestRead = await fetch(`${url}${materialPath}`, { headers: { authorization: `Bearer ${guestCredential.token}` } });
    expect(guestRead.status).toBe(403);
    await expect(guestRead.json()).resolves.toMatchObject({ error: 'present_user_required' });
}

async function createUnrelatedSession(url: string, device: TestAuth): Promise<string> {
    const credentials = { token: device.token, encryption: { type: 'legacy', secret: device.accountSigningSeed } } as const;
    const currentnessResponse = await fetch(`${url}${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`, {
        headers: { authorization: `Bearer ${device.token}` },
    });
    expect(currentnessResponse.status).toBe(200);
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(await currentnessResponse.json());
    const { encryptionKey, encryptionVariant, dataEncryptionKey } = await resolveSessionEncryptionContext(credentials, { suite: 'self' });
    if (!dataEncryptionKey) throw new Error('The unrelated Session needs a key sealed to its owner');
    const preparedFinalSessionId = randomUUID();
    const metadata = buildSessionMetadataEnvelopeCreateFields({
        credentials, accountEncryptionMode: currentness.mode, storedContentMode: 'e2ee',
        writePolicy: admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null }),
        metadata: { name: 'Separate encrypted Session' }, agentState: null, preparedFinalSessionId, encryptionKey, encryptionVariant,
    });
    const response = await postSessionCreationRequest<{ session: { id: string }; created: boolean }>({
        serverUrl: url, token: device.token, body: { ...metadata, tag: randomUUID(), preparedFinalSessionId, encryptionMode: 'e2ee',
            dataEncryptionKey: Buffer.from(dataEncryptionKey).toString('base64') },
    });
    expect(response.status).toBe(200);
    expect(response.data).toMatchObject({ created: true, session: { id: preparedFinalSessionId } });
    return response.data.session.id;
}

async function readTranscript(url: string, device: { token: string; accountSigningSeed: Uint8Array }, sessionId: string): Promise<string[]> {
    const rawSession = await fetchSessionV2(url, device.token, sessionId);
    const { crypto } = await openSessionForRead({ rawSession, accountEncryptionMode: 'e2ee', credentials: {
        token: device.token, encryption: { type: 'legacy', secret: device.accountSigningSeed },
    } });
    if (crypto?.mode !== 'e2ee') throw new Error('The device could not open the Session key');
    const rows = await fetchAllMessages(url, device.token, sessionId);
    return rows.map(row => JSON.stringify(decryptStoredSessionPayload({ ...crypto, value: row.content.c })));
}
