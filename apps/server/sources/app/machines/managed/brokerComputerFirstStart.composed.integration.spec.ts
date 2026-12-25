import { randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { ArmedWorkflowRunMaterialV1Schema, projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import {
    createPrivateProvisionBrokerArmSigningInputV1,
    derivePrivateProvisionBrokerIdsV1,
    digestPrivateProvisionBrokerSetupV1,
    type PrivateProvisionBrokerArmV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { computeProviderSettings } from '@/app/deployments/privateBroker/privateProvisionBroker.testFixture';
import { createPrivateProvisionBrokerReceipt } from '@/app/deployments/privateBroker/privateProvisionBrokerEffect';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { registerAndPersistRestrictedBootstrapEnrollment, verifyRestrictedBootstrapEnrollment } from '../../../../../cli/src/auth/restrictedBootstrapEnrollment';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { configuration } from '../../../../../cli/src/configuration';
import { createAutomationClaimClient } from '../../../../../cli/src/daemon/automation/automationClaimClient';
import { readOrCreateInstallationIdentity, readOrCreateInstallationXWingSeed } from '../../../../../cli/src/daemon/identity/store';
import { readInstallationXWingPublicKey } from '../../../../../cli/src/daemon/identity/readInstallationXWingPublicKey';
import { withConfiguredDaemonTestHome } from '../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { runInstalledRestrictedWorkflowFirstStart } from '../../../../../cli/src/daemon/workflows/runInstalledRestrictedWorkflowFirstStart';

import { enrollHostedPresetSandboxInTx } from './hostedPresetController';
import { storeOpaquePresetLaunch } from './managedRows';

const base64 = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');

/**
 * A computer the private Broker made for an encrypted Account's Workflow. The arm, the Broker's signed box, enrollment,
 * the guest's sign-in, its claim at the Home and its reader are real. Only the provider that makes the sandbox isn't there.
 */
describe('a Broker-made computer\'s first start', () => {
    async function onBrokerGuest(exercise: (guest: Readonly<{
        /** The daemon takes its Run. Reaching the coordinator is the first step starting. */
        run(): Promise<Readonly<{ directory?: unknown; result: unknown }>>;
    }>) => Promise<void>) {
        await withConfiguredDaemonTestHome({ prefix: 'happier-broker-creation-setup-guest-' }, async () => {
            const homeId = `srv_${'r'.repeat(32)}`;
            const harness = await createLightSqliteHarness({ tempDirPrefix: 'broker-creation-setup-', initAuth: true, initEncrypt: true,
                env: { ...computeProviderSettings(['first'], 'e2b'), HAPPIER_SERVER_IDENTITY_ID: homeId } });
            const recoverySecret = new Uint8Array(32).fill(93);
            const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
            const delegateSigningSeed = randomBytes(32);
            const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
            try {
                const { accountId, currentRecipient } = await createRotatedE2eeAccount({ seed: 81 });
                const [presetId, automationId, armingGrantId] = [randomUUID(), randomUUID(), randomUUID()];
                const scheduledAt = Date.now();
                const { runId, managedId } = derivePrivateProvisionBrokerIdsV1({ homeId, accountId, armId: armingGrantId }, scheduledAt);
                const maxLeaseSeconds = 300;
                const funding = { kind: 'home', size: 'small' } as const;
                const content = { v: 1 as const, name: 'Funded sandbox', funding };
                const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
                    ownerAccountId: accountId, accountIds: [], teamIds: [], groupIds: [], envelopes: [] }));
                const sealed = await sealManagedMachinePresetContentV1({ homeId, presetId, mode: 'e2ee', content, recipientCensus: census.recipients,
                    randomBytes, actor: { accountId, readXWingPublicKey: async () => currentRecipient.publicKey } });
                await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: accountId, name: content.name,
                    launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content, recipients: [...sealed.recipients] }) } });
                const { revision, setupRevision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });

                const accountSigningPublicKey = base64(await deriveAccountMlDsa65PublicKey(signingSeed));
                const delegation = await signRestrictedArmingDelegationV1({ scope: { v: 1, homeId, accountId, automationId, templateVersion: 1,
                    armingGrantId, presetId, resources: [], capability: 'restrictedEnrollmentAndFirstRun', delegate: { kind: 'home', keyId: armingGrantId,
                        mlDsa65Pk: base64(await deriveAccountMlDsa65PublicKey(delegateSigningSeed)) } },
                    accountMlDsa65Pk: accountSigningPublicKey, recoverySecret, randomBytes });
                if (!delegation) throw new Error('Expected the signed Account standing delegation');
                const material = ArmedWorkflowRunMaterialV1Schema.parse({
                    v: 1, scope: { homeId, accountId, automationId, templateVersion: 1, armingGrantId, presetId },
                    definition: { workspace: { directory: '/work' }, executionTarget: { kind: 'session' }, inlineDefinition: { version: 1,
                        blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Look at the report', references: [], attachments: [] } }] } },
                    launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
                    runKeyCensus: { ownerAccountId: accountId,
                        ownerAccountCurrentness: await inTx(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, accountId)),
                        ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(currentRecipient.publicKey),
                            bindingFingerprint: computeContentPublicKeyFingerprint(currentRecipient.publicKey) } },
                    scopedPreset: { homeId, id: presetId, revision, setupRevision, content, copyDataKey: encodeBase64(randomBytes(32)) },
                });
                const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
                const unsigned = { v: 1 as const, homeId, accountId, automationId, templateVersion: 1, brokerId: 'private-broker', armId: armingGrantId,
                    startsAt: scheduledAt, home: { v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                        endpoints: [{ kind: 'https' as const, url: 'https://home.example.test' }] },
                    accountSigningPublicKey, withdrawalPublicKey: delegation.delegate.mlDsa65Pk, presetId, triggerId,
                    trigger: { kind: 'schedule' as const, enabled: true, schedule: { kind: 'once' as const, scheduledAt } },
                    funding, maxLeaseSeconds, setupDigest: digestPrivateProvisionBrokerSetupV1(material.scopedPreset!), issuedAt: scheduledAt - 1000,
                    armingDelegation: delegation, envelope: { keyId: 'broker-wrap', ciphertext: 'AA' } };
                const arm: PrivateProvisionBrokerArmV1 = { ...unsigned, accountSignature: base64(await signAccountMlDsa65(
                    createPrivateProvisionBrokerArmSigningInputV1(unsigned), signingSeed, randomBytes)) };
                // An encrypted Account's definition stays sealed at its Home; the computer reads its own sealed start.
                const recipe = { v: 2 as const, templateVersion: 1, workflow: { t: 'encrypted' as const, c: 'sealed-definition' },
                    presetTarget: { homeId, presetId }, triggerEvidence: null };
                const stored = serializeAutomationStoredWorkflowDefinitionRecipeV2(recipe);
                if (stored.kind !== 'available') throw new Error('Expected the stored definition');
                await db.automation.create({ data: { id: automationId, accountId, name: 'Funded sandbox', enabled: true, templateVersion: 1,
                    templateCiphertext: stored.serialized, armedWorkflowGrant: { v: 1, homeId, accountId, automationId, templateVersion: 1, armingGrantId,
                        resources: [], issuerMode: 'private_provision_broker', brokerArm: arm, tokenEpoch: 0, recipientBindingDigest: base64(randomBytes(32)) } } });
                await db.automationRun.create({ data: { id: runId, accountId, linkedAccountId: accountId, automationId,
                    scheduledAt: new Date(scheduledAt), dueAt: new Date(scheduledAt), triggerId, causeTriggerKind: 'schedule', causeTriggerRevision: 1,
                    causeScheduledFor: new Date(scheduledAt), causeOccurredAt: new Date(scheduledAt),
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: scheduledAt } }),
                    originKind: 'automation', workflowCustodyState: 'pending', executionInputEnvelope: createCanonicalJsonSigningInput(recipe.workflow),
                    admittedPresetPlacement: { kind: 'hosted', homeId, presetId, templateVersion: 1 } } });

                const job = { kind: 'hosted_runtime_controller_job' as const, homeId, requesterAccountId: accountId, requestId: runId, presetId,
                    privateProvision: { arm, scheduledFor: scheduledAt } };
                await inTx(tx => recordSandboxCreditEntryInTx(tx, { accountId, kind: 'purchased', credits: 10_000, key: 'broker-setup-test-credit' }));
                const identity = await readOrCreateInstallationIdentity();
                const installation = { installationId: identity.installationId, installationEd25519Pk: identity.publicKey,
                    installationXWingPk: await readInstallationXWingPublicKey(identity) };
                const { installationId } = installation;
                const nativeResource = { sandboxId: 'exact-native-guest' };
                const receipt = await createPrivateProvisionBrokerReceipt({ arm, installation,
                    operation: { scheduledFor: scheduledAt, expiresAt: scheduledAt + maxLeaseSeconds * 1_000 },
                    material: { material, delegateSigningSeed: base64(delegateSigningSeed) }, nativeResult: { kind: 'bound', resource: {
                        contributionRef: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, value: nativeResource } } });
                if (!receipt) throw new Error('Expected the Broker to sign for the computer it made');
                // The Home's worker asks the Broker for the computer and takes in what it signed.
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.test');
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'worker-submit-token');
                vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
                    if (JSON.parse(String(init.body)).operation === 'managed.provision') return Response.json(receipt);
                    await db.machine.updateMany({ where: { accountId }, data: { active: true, lastActiveAt: new Date() } });
                    return Response.json({ state: 'completed' });
                });
                const workerErrors: unknown[] = [];
                const worker = startHostedPresetWorker({ serverRole: 'all', onError: error => workerErrors.push(error), now: () => new Date(),
                    provisionSandbox: async () => { throw new Error('Only the Broker makes this computer'); } });
                try { await worker.settled(); } finally { await worker.stop(); vi.unstubAllGlobals(); }
                expect(workerErrors).toEqual([]);
                const { nativeRegistration, nativeRegistrationIntentRevision, enrolledMachineId: machineId } = await inTx(tx => enrollHostedPresetSandboxInTx(tx, { job, managedId, nativeResource,
                    installationPublicKey: decodeBase64(identity.publicKey, 'base64url'), privateProvision: { arm, scheduledFor: scheduledAt, receipt } }));
                if (nativeRegistration?.kind !== 'hosted') throw new Error('Expected the Restricted guest sign-in');
                expect(machineId).toBe(deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId }));
                const { token } = nativeRegistration;
                enableSchemaValidation(app);
                enableErrorHandlers(app);
                enableAuthentication(app);
                registerExternalActionRoutes(app);
                machinesRoutes(app);
                accountRoutes(app);
                automationRoutes(app);
                featuresRoutes(app);
                const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
                await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                    // The computer checks what it was given and registers with its own keys, as its installer does.
                    await registerAndPersistRestrictedBootstrapEnrollment({ verified: await verifyRestrictedBootstrapEnrollment({ registration: nativeRegistration,
                        enrollment: { homeId, managedId, requestId: runId, expectedIntentRevision: nativeRegistrationIntentRevision! } }),
                        runtimeOrigin: serverHttpBaseUrl, serverId: configuration.activeServerId, timeoutMs: () => 10_000 });
                    const claims = createAutomationClaimClient({ token });
                    await exercise({
                        run: async () => {
                            let directory: unknown;
                            const result = await runInstalledRestrictedWorkflowFirstStart({ serverId: configuration.activeServerId, homeId, accountId, machineId,
                                installationId, managedEnrollment: { managedId, requestId: runId }, leaseDurationMs: 120_000,
                                hostedDelegation: nativeRegistration.installationBinding.delegation, installationPublicFacts: installation,
                                loadInstallationXWingSeed: () => readOrCreateInstallationXWingSeed(identity),
                                claimRun: claims.claimRun, heartbeatRun: claims.heartbeatRun,
                                coordinate: async (_claim, start) => {
                                    directory = start.definition.workspace;
                                    return { state: 'succeeded' };
                                } });
                            return { directory, result };
                        },
                    });
                });
            } finally {
                vi.unstubAllGlobals();
                vi.unstubAllEnvs();
                recoverySecret.fill(0);
                signingSeed.fill(0);
                delegateSigningSeed.fill(0);
                await app.close();
                await harness.close();
            }
        });
    }

    it('takes its due Run from the Home and reads the start the Broker sealed for it', async () => {
        await onBrokerGuest(async guest => {
            expect(await guest.run()).toEqual({ directory: { directory: '/work' }, result: { state: 'succeeded' } });
        });
    }, 120_000);
});
