import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { ArmedWorkflowRunMaterialV1Schema } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { getRandomBytes } from '@/platform/cryptoRandom';

const harness = createHomeGovernanceHarness();
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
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
async function createArmingHome(presetMode: 'e2ee' | 'plain' | 'archived-e2ee' = 'e2ee') {
    disposeLoader = await installRealActionExecutorModuleLoader();
    const recoverySecret = new Uint8Array(32).fill(17);
    const credentials = {
        token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(recoverySecret, 'base64url'),
    };
    const serverId = await harness.addHome({
        name: 'Hosted trigger Home', serverUrl: 'https://hosted-trigger-arm.example',
        accountId, serverIdentityId: homeId, currentAccount: true, accountEncryptionMode: 'e2ee', credentials,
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
    harness.answer(serverId, '/v1/account/encryption/currentness', {
        body: { ...currentness, signedXWingRecipient, recipientEd25519Pk: binding.ed25519Pk },
    });
    const verified = await resolveVerifiedResourceRecipientV1({
        homeId, accountId, recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient,
    });
    if (!verified || !currentness.contentKeyFingerprint) throw new Error('Expected the Account recipient fixture');

    const content = { v: 1, name: 'Scoped preset', setup: { scripts: [{ body: 'echo ready', affects: 'none' }] } };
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
        owner: { kind: 'account', accountId }, setup: content.setup }), setupRevision: 0 };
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
    return { ownerWriteRecipient, content, writes, rows, encryption };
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

    it('carries the arm refusal to the person unchanged when the preset can no longer be armed', async () => {
        // The preset was archived after the set chose it: custody is still hosted, but its arm can't be built.
        const home = await createArmingHome('archived-e2ee');
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const refused = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule }).then(() => null, (error: unknown) => error);
            expect(refused).toBeInstanceOf(WorkflowActionError);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe('automation_rearm_required');
            expect(resolveWorkflowProblemPresentation(refused)).toMatchObject({ code: 'automation_rearm_required',
                message: t('workflows.triggers.custody.refusals.rearmRequired') });
            expect(home.writes).toEqual([]);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('states no custody and arms nothing for a plain preset, which its Home can already read', async () => {
        const home = await createArmingHome('plain');
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule });
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            expect(home.writes[0]?.input).not.toHaveProperty('restrictedArmingGrant');
            expect(row.getTextContent()).not.toContain(t('workflows.triggers.custody.rowTitle'));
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
