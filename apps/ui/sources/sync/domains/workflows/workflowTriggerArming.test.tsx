import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { ArmedWorkflowRunMaterialV1Schema } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationArmingGrantV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { attestTeamControllerArmingKeyV1, type TeamControllerArmingScopeV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import {
    openPrivateProvisionBrokerArmV1, PRIVATE_PROVISION_BROKER_FUNDED_PROVIDER_V1, verifyPrivateProvisionBrokerArmV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { renderScreen, waitForTestEvent } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { getRandomBytes } from '@/platform/cryptoRandom';

const harness = createHomeGovernanceHarness();
const { prompt } = vi.hoisted(() => ({ prompt: vi.fn<() => Promise<string | null>>() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { prompt } }).module);
// The controller's installation answers over the Account socket; that transport is the boundary.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installHomeGovernanceBoundaries(harness);

const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { addWorkflowTrigger, updateWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
const { TriggerPresetCustodyRow } = await import('@/components/workflows/triggers/TriggerArmCustodyRow');
const { t } = await import('@/text');
const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');

const accountId = 'arm-owner';
const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
const presetId = 'hosted-preset';
const sourceKey = new Uint8Array(32).fill(21);
const schedule = { kind: 'schedule', enabled: true,
    schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } as const;

let disposeLoader: (() => void) | undefined;
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();
beforeEach(() => {
    prompt.mockReset().mockResolvedValue(null);
    previous = storage.getState(); applied = getAppliedActiveServerSnapshot(); available = isAppliedActiveServerRuntimeAvailable();
});
afterEach(async () => {
    disposeLoader?.();
    disposeLoader = undefined;
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    await harness.reset();
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(applied, available);
});

/** One person's E2EE Home with a verified Account recipient, their own controller-less preset and Automation persistence. */
async function createArmingHome(presetMode: 'e2ee' | 'plain' | 'archived-e2ee' = 'e2ee',
    controller?: Readonly<{ machineId: string; installationId: string }>, accountEncryptionMode: 'e2ee' | 'plain' = 'e2ee') {
    disposeLoader = await installRealActionExecutorModuleLoader();
    const recoverySecret = new Uint8Array(32).fill(17);
    const credentials = {
        token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(recoverySecret, 'base64url'),
    };
    const serverId = await harness.addHome({
        name: 'Hosted trigger Home', serverUrl: 'https://hosted-trigger-arm.example',
        accountId, serverIdentityId: homeId, currentAccount: true, accountEncryptionMode,
        // A plain Account holds no key material on this device.
        credentials: accountEncryptionMode === 'plain' ? { token: credentials.token } : credentials,
    });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId }, workflowTriggerSetsById: {}, workflowTriggerSetIdsByQuery: {} });
    const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const binding = {
        v: 2 as const, homeId, accountId,
        ed25519Pk: encodeBase64(deriveEd25519KeyPair(recoverySecret).publicKey, 'base64url'),
        mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
        xWingDraft11Pk: encodeBase64(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret)), 'base64url'),
        previousBindingDigest: encodeBase64(new Uint8Array(32).fill(3), 'base64url'),
        historyDigest: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
        expectedPasswordRevision: null, passwordEnvelopeDigest: null,
    };
    const signedXWingRecipient = { binding, possessionSignature: encodeBase64(await signAccountMlDsa65(
        createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, getRandomBytes,
    ), 'base64url') };
    if (accountEncryptionMode === 'e2ee') harness.answer(serverId, '/v1/account/encryption/currentness', {
        body: { ...currentness, signedXWingRecipient, recipientEd25519Pk: binding.ed25519Pk },
    });
    const verified = await resolveVerifiedResourceRecipientV1({
        homeId, accountId, recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient,
    });
    if (!verified || !currentness.contentKeyFingerprint) throw new Error('Expected the Account recipient fixture');

    const content = { v: 1, name: 'Scoped preset', setup: { scripts: [{ body: 'echo ready', affects: 'none' }] },
        funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        launch: { provider: PRIVATE_PROVISION_BROKER_FUNDED_PROVIDER_V1, schemaVersion: 1, name: 'Scoped preset', choices: {} } };
    const sealed = await sealManagedMachinePresetContentV1({
        homeId, presetId, mode: 'e2ee', content, copyDataKey: sourceKey, randomBytes: getRandomBytes,
        actor: { accountId, readXWingPublicKey: async () => deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret)) },
        recipientCensus: [{
            account: { kind: 'account', accountId, firstName: 'Owner', lastName: null, username: accountId, avatarUrl: null },
            readiness: { status: 'available', contentPublicKey: encodeBase64(encryption.contentDataKey),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey) },
            envelopeStatus: 'prepared', recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient,
        }],
    });
    // Home always returns the setup counter (it creates it at 0), and the arm pins it.
    const plainPreset = { ...createPlainManagedMachinePresetFixture({ id: presetId, homeId, revision: 4, name: 'Scoped preset',
        owner: { kind: 'account', accountId }, setup: content.setup, ...(controller ? { controller } : {}) }), setupRevision: 0 };
    const preset = presetMode === 'plain' ? plainPreset
        : ManagedMachinePresetV1Schema.parse({ ...plainPreset, ...sealed, contentEncryptionMode: 'e2ee',
            ...(presetMode === 'archived-e2ee' ? { archivedAt: 2 } : {}) });
    harness.answer(serverId, machinePresetActionEndpointPathV1('machines.presets.get'), { body: { kind: 'found', preset } });
    const ownerWriteRecipient = { kind: 'other' as const, publicKey: encodeBase64(verified.publicKey),
        bindingFingerprint: verified.bindingFingerprint };
    harness.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: input => {
        const operation = input as Readonly<{ operation?: unknown; runId?: unknown }>;
        if (operation.operation !== 'run-key.census') return { status: 404, body: { error: 'route_not_found' } };
        return { body: WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: operation.runId, ownerAccountId: accountId,
            access: 'owner', encryptionMode: 'e2ee', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
            visibleTeamId: null, ownerWriteRecipient,
            ownerAccountCurrentness: { mode: 'e2ee', version: currentness.version, contentKeyFingerprint: currentness.contentKeyFingerprint } }) };
    } });

    // The person let this Home hold encrypted Workflows; a case that did not says so.
    answerHostedEscrow(serverId, { body: { enabled: true } });

    // The trigger save retains requester custody on each assigned Machine; this person's own Machine needs none.
    harness.answer(serverId, 'POST /v1/machines/read-batch', { select: raw => ({ body: MachineReadBatchResponseV1Schema.parse({
        results: (raw as { machineIds: string[] }).machineIds.map(machineId => ({ machineId, status: 'found',
            machine: createPlainMachineRowFixture({ id: machineId, accountId }) })) }) }) });

    // Automation persistence goes through the canonical Automation HTTP boundary; the save's raw bodies are kept.
    const automations = createWorkflowAutomationHttpBoundary();
    const rows = automations.rows;
    const writes: Array<Readonly<{ method: 'POST' | 'PUT'; input: Record<string, unknown> }>> = [];
    const persist = (method: 'POST' | 'PUT') => async (raw: unknown, request: Readonly<{ url: string; init: RequestInit | undefined }>) => {
        writes.push({ method, input: raw as Record<string, unknown> });
        const response = await automations.handle(new URL(request.url), request.init);
        if (!response) throw new Error(`Automation boundary has no answer for ${method} ${request.url}`);
        const body: unknown = await response.json();
        if (method === 'POST' && response.ok) {
            const id = (body as { id: string }).id;
            harness.answer(serverId, `GET /v3/automations/${id}`, { select: () => ({ body: rows.get(id) }) });
            harness.answer(serverId, `PUT /v3/automations/${id}`, { select: persist('PUT') });
        }
        return { status: response.status, body };
    };
    harness.answer(serverId, 'POST /v3/automations', { select: persist('POST') });
    return { serverId, ownerWriteRecipient, content, writes, rows, encryption, credentials, recoverySecret, binding, signedXWingRecipient,
        accountSigningPublicKey: binding.mlDsa65Pk };
}

const hostedEscrowPath = '/v3/automations/settings/hosted-escrow';
function answerHostedEscrow(serverId: string, answer: Parameters<typeof harness.answer>[2]) {
    harness.answer(serverId, `GET ${hostedEscrowPath}`, answer);
}

/** No request carried the arm, the opened preset or the arm's signing seed. */
function expectNoMaterialSent() {
    const sent = JSON.stringify(harness.requests.map(request => request.input));
    for (const marker of ['restrictedArmingGrant', 'hostedMaterial', 'delegateSigningSeed', 'echo ready']) expect(sent).not.toContain(marker);
}

function readHostedArm(input: Record<string, unknown>) {
    const grant = input.restrictedArmingGrant as { issuerMode?: unknown; hostedMaterial?: unknown } | undefined;
    if (!grant || grant.issuerMode !== 'hosted_escrow') throw new Error(`Expected a hosted arm, got ${JSON.stringify(grant)}`);
    return { grant, material: ArmedWorkflowRunMaterialV1Schema.parse(grant.hostedMaterial) };
}

describe('saving an unattended trigger held by Happier', () => {
    it('arms every revision of a set on the person\'s own preset', async () => {
        const home = await createArmingHome();
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            // Runs on states the custody before the save; this Home is self-hosted, so the Home holds it.
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            await vi.waitFor(() => expect(row.getTextContent()).toContain(t('workflows.triggers.custody.heldByThisHome')));
            expect(row.getTextContent()).toContain(t('workflows.triggers.custody.armedState'));
            const added = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule });

            // The one create carries the arm.
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            const created = home.writes[0]!.input;
            const { grant, material } = readHostedArm(created);
            expect(grant).toMatchObject({ homeId, automationId: added.set.automationId, templateVersion: 1 });
            expect(material.scope).toMatchObject({ homeId, presetId, accountId, automationId: added.set.automationId, templateVersion: 1 });
            expect(material.runKeyCensus.ownerWriteRecipient).toEqual(home.ownerWriteRecipient);
            expect(material.scopedPreset).toMatchObject({ homeId, id: presetId, revision: 4, setupRevision: 0, content: home.content });
            expect(material.definition.workspace).toMatchObject({ directory: '/repo', sessionPlacement: project.sessionPlacement });
            expect(JSON.stringify(created)).not.toContain(encodeBase64(sourceKey));

            // A later revision names only its Automation; the saved set's Runs on still selects the arm.
            await updateWorkflowTrigger({ automationId: added.set.automationId, expectedRevision: 1, patch: { enabled: true } });
            expect(home.writes.slice(1).map(write => write.method)).toEqual(['PUT']);
            const updated = home.writes[1]!.input;
            expect(readHostedArm(updated).grant).toMatchObject({ automationId: added.set.automationId, templateVersion: 2 });
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each([
        ['off', { body: { enabled: false } }, 'automation_hosted_escrow_not_enabled'],
        ['unreachable', { status: 503, body: { error: 'unavailable' } }, 'automation_hosted_escrow_unavailable'],
        ['malformed', { body: { enabled: 'yes' } }, 'automation_hosted_escrow_unavailable'],
        ['signed out', { status: 401, body: { error: 'not_authenticated' } }, 'not_authenticated'],
    ] as const)('sends this Home nothing to hold and says why while the person\'s opt-in is %s', async (_state, setting, code) => {
        const home = await createArmingHome();
        try {
            answerHostedEscrow(home.serverId, setting);
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const refused = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule }).then(() => null, (error: unknown) => error);
            expectNoMaterialSent();
            expect(home.writes).toEqual([]);
            expect(refused).toBeInstanceOf(WorkflowActionError);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe(code);
            expect(resolveWorkflowProblemPresentation(refused)).toMatchObject({ code });
            expect(harness.requestsFor(hostedEscrowPath).length).toBeGreaterThan(0);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('reads the opt-in again when a saved set is turned back on', async () => {
        const home = await createArmingHome();
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const added = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: { ...schedule, enabled: false } });
            answerHostedEscrow(home.serverId, { body: { enabled: false } });
            const refused = await updateWorkflowTrigger({ automationId: added.set.automationId, expectedRevision: 1,
                patch: { enabled: true } }).then(() => null, (error: unknown) => error);
            expectNoMaterialSent();
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe('automation_hosted_escrow_not_enabled');
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('arms a preset with a controller on that verified computer, which the Account classifies as the person\'s own', async () => {
        const controller = { machineId: 'own-computer', installationId: 'own-installation' };
        const home = await createArmingHome('e2ee', controller);
        const signer = deriveEd25519KeyPair(new Uint8Array(32).fill(49));
        const opener = await createXWingDraft11Recipient(new Uint8Array(32).fill(50));
        opener.secretKey.fill(0);
        const installation = await signMachineInstallationBindingV1({
            payload: { v: 1, homeId, accountId, ...controller,
                installationEd25519Pk: encodeBase64(signer.publicKey, 'base64url'),
                installationXWingPk: encodeBase64(opener.publicKey, 'base64url') },
            recoverySecret: home.recoverySecret, accountMlDsa65Pk: home.binding.mlDsa65Pk, randomBytes: getRandomBytes,
        });
        if (!installation) throw new Error('Expected the installation binding fixture');
        const attested: TeamControllerArmingScopeV1[] = [];
        const socket = installDisconnectedServerSocketBoundary(peer => {
            configureConnectedServerSocketBoundary(peer);
            peer.emitWithAck = vi.fn<typeof peer.emitWithAck>(async (event, packet) => {
                if (event !== SOCKET_RPC_EVENTS.CALL) return {};
                expect(packet).toMatchObject({ method: `${controller.machineId}:${RPC_METHODS.CAPABILITIES_INVOKE}` });
                const request = (packet as { params: { method: string; params: TeamControllerArmingScopeV1 } }).params;
                if (request.method === 'readAutomationArmingInstallation') {
                    return { ok: true, result: { ok: true, result: { installation,
                        signedXWingRecipient: home.signedXWingRecipient, recipientEd25519Pk: home.binding.ed25519Pk } } };
                }
                attested.push(request.params);
                return { ok: true, result: { ok: true, result: { installation,
                    ...await attestTeamControllerArmingKeyV1({ scope: request.params, installationSecretKey: signer.secretKey }) } } };
            });
        }, { serverUrl: 'https://hosted-trigger-arm.example', token: home.credentials.token });
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            const added = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule });
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            const grant = home.writes[0]!.input.restrictedArmingGrant as Record<string, unknown> | undefined;
            expect(grant).toMatchObject({ homeId, automationId: added.set.automationId, templateVersion: 1,
                sealedContent: expect.any(String),
                armingDelegation: { delegate: { kind: 'teamController', accountId, ...controller } } });
            expect(grant).not.toHaveProperty('issuerMode');
            expect(grant).not.toHaveProperty('hostedMaterial');
            expect(attested).toEqual([expect.objectContaining({ homeId, presetId, accountId,
                automationId: added.set.automationId, templateVersion: 1 })]);
            expect(JSON.stringify(home.writes[0]!.input)).not.toContain(home.credentials.secret);
            // Before the save, the row names the preset's computer; own or Team is the Account's call.
            await waitForTestEvent(row.subscribe, () =>
                expect(row.getTextContent()).toContain(t('workflows.triggers.custody.presetComputer')));
            expect(row.getTextContent()).not.toContain(t('workflows.triggers.custody.heldByThisHome'));
        } finally {
            socket.dispose();
            home.encryption.retireAccountMaterial();
        }
    });

    it('keeps one-time triggers on ordinary Home escrow without selecting the private Broker', async () => {
        const home = await createArmingHome();
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const trigger = { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } } as const;
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger });
            expect(prompt).not.toHaveBeenCalled();
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            expect(readHostedArm(home.writes[0]!.input).grant).toMatchObject({ issuerMode: 'hosted_escrow' });
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('seals one signed occurrence for a funded preset to the enrolled broker', async () => {
        const home = await createArmingHome();
        answerHostedEscrow(home.serverId, { body: { enabled: false } });
        const brokerKey = await createXWingDraft11Recipient(getRandomBytes(32));
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const trigger = { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } } as const;
            prompt.mockResolvedValue(JSON.stringify({ v: 1, homeId, accountId,
                brokerId: 'broker-test', fundingGrantId: 'funded-test', accountSigningPublicKey: home.accountSigningPublicKey,
                wrappingKey: { keyId: 'wrap-test', publicKey: encodeBase64(brokerKey.publicKey, 'base64url') },
            }));
            const added = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger, armingCustody: 'hosted', ...{ armingIssuer: 'private_provision_broker' as const } });

            expect(harness.requestsFor(hostedEscrowPath)).toEqual([]);
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            const created = home.writes[0]!.input;
            const grant = AutomationArmingGrantV1Schema.parse(created.restrictedArmingGrant);
            if (grant.issuerMode !== 'private_provision_broker') throw new Error('Expected the broker-signed Run authority');
            expect(grant).toMatchObject({ homeId, automationId: added.set.automationId, templateVersion: 1 });
            expect(grant.brokerArm).toMatchObject({ homeId, accountId, presetId, trigger, fundingGrantId: 'funded-test' });
            expect(await verifyPrivateProvisionBrokerArmV1(grant.brokerArm, home.accountSigningPublicKey)).toBe(true);
            const opened = await openPrivateProvisionBrokerArmV1({
                keyId: 'wrap-test', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey,
            }, grant.brokerArm);
            const material = opened?.material;
            if (!material) throw new Error('Expected a private scoped preset');
            expect(material.scope).toMatchObject({ homeId, presetId, accountId, automationId: added.set.automationId, templateVersion: 1 });
            expect(material.runKeyCensus.ownerWriteRecipient).toEqual(home.ownerWriteRecipient);
            expect(material.scopedPreset).toMatchObject({ homeId, id: presetId, revision: 4, setupRevision: 0, content: home.content });
            expect(material.definition.workspace).toMatchObject({ directory: '/repo', sessionPlacement: project.sessionPlacement });
            expect(JSON.stringify(created)).not.toContain(encodeBase64(sourceKey));
        } finally {
            brokerKey.secretKey.fill(0);
            home.encryption.retireAccountMaterial();
        }
    });

    it('refuses a selected Broker after cancellation without arming at Home', async () => {
        const home = await createArmingHome();
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const request = {
                target: { kind: 'inline' as const, definition: createWorkflowDefinitionFixture({
                    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                }) }, project, armingCustody: 'hosted' as const, armingIssuer: 'private_provision_broker' as const,
                trigger: { kind: 'schedule' as const, enabled: true,
                    schedule: { kind: 'once' as const, scheduledAt: Date.now() + 60_000 } },
            };
            await expect(addWorkflowTrigger(request)).rejects.toMatchObject({ rawCode: 'automation_rearm_required' });
            expect(prompt).toHaveBeenCalledOnce();
            expect(home.writes).toEqual([]);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('carries the arm refusal to the person unchanged when the preset can no longer be armed', async () => {
        // The preset was archived before the requested arm could be built.
        const home = await createArmingHome('archived-e2ee');
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const refused = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, armingCustody: 'hosted', trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } } }).then(() => null, (error: unknown) => error);
            expect(refused).toBeInstanceOf(WorkflowActionError);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe('automation_rearm_required');
            expect(resolveWorkflowProblemPresentation(refused)).toMatchObject({ code: 'automation_rearm_required',
                message: t('workflows.triggers.custody.refusals.rearmRequired') });
            expect(home.writes).toEqual([]);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each(['e2ee', 'plain'] as const)('states no custody, arms nothing and needs no opt-in for a plain preset, which its Home can already read (%s Account)', async (mode) => {
        const home = await createArmingHome('plain', undefined, mode);
        try {
            answerHostedEscrow(home.serverId, { body: { enabled: false } });
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule });
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            expect(home.writes[0]?.input).not.toHaveProperty('restrictedArmingGrant');
            expect(row.getTextContent()).not.toContain(t('workflows.triggers.custody.rowTitle'));
            expect(harness.requestsFor(hostedEscrowPath)).toEqual([]);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('saves an add on a Machine with no arm', async () => {
        const home = await createArmingHome();
        try {
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project: { machineId: 'm1', directory: '/repo' }, trigger: schedule });
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            expect(home.writes[0]?.input).not.toHaveProperty('restrictedArmingGrant');
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });
});
