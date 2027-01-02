import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutomationScheduleTriggerInputSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';

import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
    sealProviderConnectionsContentV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { writeAgentConnectedAccountPurposeDefault } from '@happier-dev/protocol/account/settings/connected-services';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { ArmedWorkflowRunMaterialV1Schema } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import {
    projectManagedMachinePresetForRecipientV1,
    sealManagedMachinePresetContentV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createOwnMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';

const harness = createHomeGovernanceHarness();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
installHomeGovernanceBoundaries(harness);

const { Modal } = await import('@/modal');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createUiConnectedAccountContent } = await import('@/sync/ops/connectedAccounts/connectedAccountContent');
const custody = await import('./managedMachinePresetCustody');
const { machinePresetEditDraftContent } = await import('@/sync/domains/machines/presets/machinePresetEditDraft');
const { prepareSavedSecretResourceCreateInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');

afterEach(async () => {
    standardCleanup();
    await harness.reset();
});

describe('Hosted Workflow arming through managed preset custody', () => {
    it('opens the exact owned preset and sends only a fresh scoped copy key', async () => {
        expect(typeof custody.prepareHostedWorkflowAutomationArmV1).toBe('function');

        const accountId = 'arm-owner';
        const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
        const presetId = 'hosted-preset';
        const recoverySecret = new Uint8Array(32).fill(17);
        const credentials = {
            token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(recoverySecret, 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Hosted preset Home', serverUrl: 'https://hosted-preset-arm.example',
            accountId, serverIdentityId: homeId, currentAccount: true, accountEncryptionMode: 'e2ee', credentials,
        });
        const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
        const requesterXWingPublicKey = await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret));
        const binding = {
            v: 2 as const, homeId, accountId,
            ed25519Pk: encodeBase64(deriveEd25519KeyPair(recoverySecret).publicKey, 'base64url'),
            mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
            xWingDraft11Pk: encodeBase64(requesterXWingPublicKey, 'base64url'),
            previousBindingDigest: encodeBase64(new Uint8Array(32).fill(3), 'base64url'),
            historyDigest: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
            expectedPasswordRevision: null, passwordEnvelopeDigest: null,
        };
        const requesterBinding = { binding, possessionSignature: encodeBase64(await signAccountMlDsa65(
            createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, getRandomBytes,
        ), 'base64url') };
        harness.answer(serverId, '/v1/account/encryption/currentness', {
            body: { ...currentness, signedXWingRecipient: requesterBinding, recipientEd25519Pk: binding.ed25519Pk },
        });
        const verified = await resolveVerifiedResourceRecipientV1({
            homeId, accountId, recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient: requesterBinding,
        });
        if (!verified || !currentness.contentKeyFingerprint) throw new Error('Expected the Account recipient fixture');

        const sourceKey = new Uint8Array(32).fill(21);
        const sourceMachineId = 'source-workstation';
        const sourceRow = await createOwnMachineRowFixture({ homeId, accountId,
            contentRoot: deriveAccountContentRootV2(recoverySecret), machineId: sourceMachineId, fill: 28 });
        harness.answer(serverId, `/v1/machines/${sourceMachineId}`, { body: { machine: sourceRow } });
        const resourceId = 'c123456789abcdefghijklmn';
        const resourceRevision = 3;
        const ref = { service: { pluginId: 'happier.machine.e2b', localId: 'e2b-account' }, accountId: 'selected-login' };
        const credentialRevision = 'csr_123456789ABCDEFGHJKMNPQRST';
        const token = 'test-only-held-wake-credential';
        const consent = { service: 'always_on', purpose: 'cloud_machine_wake' } as const;
        // What the preset editor saves with "Allow cloud runs" on.
        const { privateContent: content } = machinePresetEditDraftContent({ name: 'Scoped preset',
            setup: { scripts: [{ body: 'echo ready', affects: 'none' }] },
            projectFiles: { kind: 'copy_once' },
            creation: { launch: { provider: { pluginId: ref.service.pluginId, localId: 'e2b' }, schemaVersion: 1, name: 'Scoped hosted sandbox', choices: {} } },
            hostedProviderSecretRef: { resourceId, resourceRevision } });
        const contentForBroker = { v: 1 as const, name: 'Broker preset', funding: { kind: 'home' as const, size: 'small' as const } };
        const sealPreset = (content: Parameters<typeof sealManagedMachinePresetContentV1>[0]['content']) => sealManagedMachinePresetContentV1({
            homeId, presetId, mode: 'e2ee', content, copyDataKey: sourceKey, randomBytes: getRandomBytes,
            actor: { accountId, readXWingPublicKey: async () => requesterXWingPublicKey },
            recipientCensus: [{
                account: { kind: 'account', accountId, name: null, firstName: 'Owner', lastName: null, username: accountId, avatarUrl: null },
                readiness: {
                    status: 'available', contentPublicKey: encodeBase64(encryption.contentDataKey),
                    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey),
                },
                envelopeStatus: 'prepared',
                recipientEd25519Pk: binding.ed25519Pk,
                signedXWingRecipient: requesterBinding,
            }],
        });
        const sealed = await sealPreset(content);
        const account = await captureLazyActionAccountContext(serverId);
        const prepareArm = vi.spyOn(account, 'prepareAutomationArmingGrant');
        try {
            const credentialContent = await createUiConnectedAccountContent(account).seal('credential', 'e2ee', {
                v: 1, values: { token },
            });
            expect(credentialContent.t).toBe('encrypted');
            harness.answer(serverId, '/v4/connect/qualified/credential', { body: {
                ref, credentialRevision, revisionSemantics: 'revisioned', configurationRevision: null,
                authenticationModeId: 'token', content: credentialContent, metadata: { scopes: [] },
                health: { v: 1, status: 'connected', reconnectRequired: false },
            } });
            // The link the switch saves on this encrypted Account, as the Saved Secret owner prepares it.
            const { input: link } = await prepareSavedSecretResourceCreateInContext(account, 'e2ee', { resourceId, displayName: 'Selected login',
                kind: 'token', source: { kind: 'qualified-connected-account', ref }, hostedWorkerConsents: [consent],
                accountGrants: [], teamGrants: [], groupGrants: [] });
            if (link.storedContent.t !== 'plain') throw new Error('Expected a link the Home can read');
            const linked = link.storedContent.v;
            const answerConsent = (consents: readonly Readonly<{ service: string; purpose: string }>[], revision = resourceRevision) => harness.answer(serverId, '/v1/account/saved-secrets/resources/materials', {
                body: { resources: [{
                    resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                    entry: { source: 'shared_resource', ref: formatSharedSavedSecretRefV1(resourceId), revision,
                        relationship: 'owner', name: 'Selected login', kind: 'token', materialStatus: 'ready',
                        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                    storedContent: { t: 'plain', v: { ...linked, hostedWorkerConsents: consents } },
                }] },
            });
            // The step names no account; this person has a usual one for its Agent.
            const agent = { pluginId: 'happier.agent.claude', localId: 'claude' };
            const usual = { service: { pluginId: agent.pluginId, localId: 'anthropic' }, accountId: 'usual' };
            const defaults = createConnectedPurposeCatalogHttpBoundary({ mode: 'e2ee', material: { type: 'legacy', secret: recoverySecret } });
            defaults.replace(writeAgentConnectedAccountPurposeDefault({ consumer: agent, purpose: 'model_upstream_api_key',
                target: { kind: 'account', account: usual } }).connectedAccountPurposeBindingsV1);
            harness.answer(serverId, defaults.path, { select: async (_input, request) => {
                const response = await defaults.handle(request.url, request.init);
                return { status: response?.status ?? 404, body: await response?.json() };
            } });
            const input = {
                account, renewal: false,
                preset: {
                    homeId, id: presetId, revision: 4, setupRevision: 2,
                    owner: { kind: 'account' as const, accountId }, contentEncryptionMode: 'e2ee' as const,
                    recipientProjection: projectManagedMachinePresetForRecipientV1({ ...sealed, recipientAccountId: accountId }),
                },
                material: {
                    accountId, armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae',
                    contentRoot: deriveAccountContentRootV2(recoverySecret),
                    definition: {
                        automationId: 'auto_00000000000000000000000000', templateVersion: 3,
                        presetTarget: { homeId, presetId },
                        content: {
                            inlineDefinition: {
                                version: 1 as const, inputs: [],
                                blocks: [{ kind: 'step' as const, id: 'check',
                                    document: { text: 'Review the repository', references: [], attachments: [] },
                                    input: [], result: { kind: 'text' as const } }],
                                defaults: { agentTarget: { kind: 'agent' as const, identity: agent } },
                            },
                            workspace: { directory: '/workspace/project', sessionPlacement: {
                                kind: 'preset' as const, homeId, presetId,
                                projectFiles: { kind: 'copy_once' as const },
                                projectFilesSource: { target: { serverId: homeId, machineId: sourceMachineId }, directory: '/source/project' },
                            } },
                            executionTarget: { kind: 'session' as const },
                        },
                    },
                    settings: AccountSettingsSchema.parse({}),
                    runKeyCensus: {
                        ownerAccountId: accountId,
                        ownerAccountCurrentness: { mode: 'e2ee' as const, version: currentness.version, contentKeyFingerprint: currentness.contentKeyFingerprint },
                        ownerWriteRecipient: { kind: 'other' as const, publicKey: encodeBase64(verified.publicKey), bindingFingerprint: verified.bindingFingerprint },
                    },
                },
                authoring: {
                    resources: [],
                },
            };
            await expect(custody.prepareHostedWorkflowAutomationArmV1({ ...input,
                preset: { ...input.preset, controllerPoolId: '70111ae5-2285-4afe-b100-1521de365aaf' },
            })).resolves.toBeNull();
            // A row its Home sent without an exact Setup pin is refused with a typed cause, before any key is opened.
            const { setupRevision: _unpinned, ...unpinned } = input.preset;
            await expect(custody.prepareHostedWorkflowAutomationArmV1({ ...input, preset: unpinned }))
                .rejects.toMatchObject({ code: 'automation_hosted_escrow_not_supported' });
            expect(prepareArm).not.toHaveBeenCalled();

            answerConsent([{ ...consent, purpose: 'api_deploy' }]);
            await expect(custody.prepareHostedWorkflowAutomationArmV1(input)).resolves.toBeNull();
            expect(prepareArm).not.toHaveBeenCalled();
            answerConsent([consent]);
            const providerConnectionId = ProviderConnectionIdSchema.parse('arm-provider');
            const refusedDefinition = { ...input.material.definition.content.inlineDefinition, defaults: {
                ...input.material.definition.content.inlineDefinition.defaults,
                modelSelection: { v: 2 as const, updatedAt: 1, ref: { source: 'account_provider_connection' as const,
                    providerConnectionId, modelId: 'claude-sonnet', agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: agent }) } },
            } };
            const providerCatalog = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{
                v: 1 as const, id: providerConnectionId, source: { kind: 'contribution' as const, contributionKey: 'happier.provider.anthropic/anthropic' },
                role: 'default' as const, displayName: 'Workflow Provider', displayNameMode: 'custom' as const,
                deployment: { kind: 'external' as const }, revision: 1, createdAt: 1, updatedAt: 1,
            }] };
            harness.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
                content: sealProviderConnectionsContentV1({ mode: 'e2ee', catalog: providerCatalog,
                    material: { type: 'legacy', secret: recoverySecret, contentRoot: deriveAccountContentRootV2(recoverySecret) },
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) } });
            await expect(custody.prepareHostedWorkflowAutomationArmV1({ ...input, material: { ...input.material,
                definition: { ...input.material.definition, content: { ...input.material.definition.content, inlineDefinition: refusedDefinition } },
            } })).rejects.toMatchObject({ code: 'placement_cannot_use_provider',
                message: expect.stringContaining('All machines'),
                details: { connectionId: providerConnectionId, label: 'Workflow Provider', blockId: 'check' } });
            expect(prepareArm).not.toHaveBeenCalled();

            const sealedForBroker = await sealPreset(contentForBroker);
            const brokerInput = {
                ...input,
                preset: { ...input.preset, recipientProjection: projectManagedMachinePresetForRecipientV1({
                    ...sealedForBroker, recipientAccountId: accountId,
                }) },
                authoring: { resources: [], privateBroker: {
                    broker: { brokerId: 'private-broker', keyId: 'test-key', publicKey: binding.xWingDraft11Pk },
                    home: { v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: 'https://hosted-preset-arm.example',
                        revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://hosted-preset-arm.example' }] },
                    triggerId: AutomationTriggerIdSchema.parse('trigger-for-terms'),
                    trigger: AutomationScheduleTriggerInputSchema.parse({ kind: 'schedule', enabled: true, schedule: {
                        kind: 'interval', everyMs: 900_000, scheduleExpr: null, timezone: null } }),
                    withdrawalPublicKey: binding.mlDsa65Pk,
                } },
            };
            let hasAcceptedTerms = false;
            harness.answer(serverId, '/v1/account/legal/terms-acceptance', {
                select: (_input, request) => {
                    if (request.init?.method === 'POST') hasAcceptedTerms = true;
                    return { body: { accepted: hasAcceptedTerms } };
                },
            });
            vi.mocked(Modal.show).mockImplementationOnce(config => {
                queueMicrotask(() => (config.props as { onDecision(accepted: boolean): void }).onDecision(false));
                return 'terms-dialog';
            });
            await expect(custody.prepareHostedWorkflowAutomationArmV1({ ...brokerInput, interactiveTerms: true }))
                .rejects.toMatchObject({ code: 'cancelled' });
            expect(prepareArm).not.toHaveBeenCalled();
            expect(hasAcceptedTerms).toBe(false);
            await expect(custody.prepareHostedWorkflowAutomationArmV1({ ...brokerInput, renewal: true }))
                .rejects.toMatchObject({ code: 'terms_acceptance_required' });
            expect(prepareArm).not.toHaveBeenCalled();
            vi.mocked(Modal.show).mockImplementationOnce(config => {
                queueMicrotask(() => (config.props as { onDecision(accepted: boolean): void }).onDecision(true));
                return 'terms-dialog';
            });
            // The account-to-Broker boundary already owns real sealing. Observe what reaches it after consent.
            prepareArm.mockResolvedValueOnce(null);
            await custody.prepareHostedWorkflowAutomationArmV1({ ...brokerInput, interactiveTerms: true });
            expect(hasAcceptedTerms).toBe(true);
            expect(prepareArm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                privateBroker: brokerInput.authoring.privateBroker,
            }), undefined);
            prepareArm.mockClear();
            const grant = await custody.prepareHostedWorkflowAutomationArmV1(input);
            expect(prepareArm).toHaveBeenCalledOnce();
            if (!grant || grant.issuerMode !== 'hosted_escrow') throw new Error('Expected the hosted Workflow arm');
            const { definition, scopedPreset, hostedWakeCredential, launchFacts } = ArmedWorkflowRunMaterialV1Schema.parse(grant.hostedMaterial);
            expect(definition.workspace?.sessionPlacement).toEqual(input.material.definition.content.workspace?.sessionPlacement);
            expect(scopedPreset).toMatchObject({ homeId, id: presetId, revision: 4, setupRevision: 2, content });
            if (!scopedPreset?.copyDataKey) throw new Error('Expected the scoped preset data key');
            expect(decodeBase64(scopedPreset.copyDataKey)).toHaveLength(32);
            expect(scopedPreset.copyDataKey).not.toBe(encodeBase64(sourceKey));
            expect(hostedWakeCredential).toEqual({ ref, credentialRevision, token });
            expect(launchFacts.projectFilesCopySourceRecipient).toEqual({
                machineId: sourceMachineId, installationId: sourceRow.installationId,
                installationMlDsa65PublicKey: sourceRow.installationMlDsa65PublicKey!,
                installationXWingPublicKey: sourceRow.installationXWingPublicKey,
            });
            expect(grant.resources).toEqual([
                { kind: 'savedSecret', ownerAccountId: accountId, resourceId, resourceRevision },
                { kind: 'connectedService', ownerAccountId: accountId, ref, credentialRevision },
                // An account for the steps, unlike the one that makes the computer, is read as it is when the Run is due.
                { kind: 'connectedService', ownerAccountId: accountId, ref: usual },
            ]);
            expect(JSON.stringify(grant)).not.toContain(encodeBase64(sourceKey));

            // Renamed since the preset was saved: "Allow cloud runs" still counts, and the arm names the key as it is saved now.
            answerConsent([consent], resourceRevision + 1);
            const renamed = await custody.prepareHostedWorkflowAutomationArmV1(input);
            if (!renamed || renamed.issuerMode !== 'hosted_escrow') throw new Error('Expected the hosted Workflow arm');
            const current = { resourceId, resourceRevision: resourceRevision + 1 };
            expect(renamed.resources).toContainEqual({ kind: 'savedSecret', ownerAccountId: accountId, ...current });
            expect(ArmedWorkflowRunMaterialV1Schema.parse(renamed.hostedMaterial).scopedPreset?.content.hostedProviderSecretRef).toEqual(current);
        } finally {
            account.dispose();
            encryption.retireAccountMaterial();
        }
    });
});
