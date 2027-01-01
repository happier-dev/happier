import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { ArmedWorkflowRunMaterialV1Schema, projectWorkflowMaterializationLaunchFacts, type RestrictedWorkflowFirstStart } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { admitHeldWorkflowRunEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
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
import { BROKER_RENTAL_HOME_PATH_V1 } from '@/app/deployments/privateBroker/privateBrokerRentalWire';
import { computeProviderSettings } from '@/app/deployments/privateBroker/privateProvisionBroker.testFixture';
import { createPrivateProvisionBrokerReceipt } from '@/app/deployments/privateBroker/privateProvisionBrokerEffect';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { pauseWorkflowRun, resumeWorkflowRunBoundary } from '@/app/workflows/workflowRunService';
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
import { createProductionWorkflowRunCoordinator } from '../../../../../cli/src/daemon/workflows/production';
import { prepareWorkflowAcceptedWorkspaceTarget } from '../../../../../cli/src/daemon/workflows/resolveWorkflowWorkspace';
import { bindRestrictedStartToCredentials } from '../../../../../cli/src/daemon/workflows/restrictedWorkflowRunClaimPlaintext';
import { createInstalledRestrictedWorkflowFirstStartWorker, runInstalledRestrictedWorkflowFirstStart } from '../../../../../cli/src/daemon/workflows/runInstalledRestrictedWorkflowFirstStart';
import { finishArmedCreationSetup } from '../../../../../cli/src/machines/setup/armedCreationSetup';
import { ApiMachineClient } from '../../../../../cli/src/api/apiMachine';
import { logger } from '../../../../../cli/src/ui/logger';

import { enrollHostedPresetSandboxInTx } from './hostedPresetController';
import { storeOpaquePresetLaunch } from './managedRows';

const base64 = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');

/**
 * A computer the private Broker made for an encrypted Account's Workflow. The arm, the Broker's signed box, enrollment,
 * the guest's sign-in, its claim at the Home, its reader, its setup owner and its Workflow coordinator are real. Only the
 * provider that makes the sandbox isn't there.
 */
describe('a Broker-made computer\'s first start', () => {
    async function onBrokerGuest(script: (project: string) => string, exercise: (guest: Readonly<{
        /** The daemon takes its Run. Aborting the signal is the daemon stopping. */
        run(options?: Readonly<{ signal?: AbortSignal; presetId?: string; throws?: Error }>): Promise<unknown>;
        /** The computer's own worker of its Run, as the daemon keeps it. */
        work(leaseDurationMs: number): Readonly<{ worker: ReturnType<typeof createInstalledRestrictedWorkflowFirstStartWorker>; results: unknown[]; errors: unknown[] }>;
        /** What the person presses. */
        press(button: 'pause' | 'continue'): Promise<unknown>;
        /** Happens when this computer's request to begin the Run's first step has left it and before the Home reads it. */
        beforeItBegins(happens: () => Promise<void>): void;
        /** The folder the Workflow works in; nothing but setup makes it. */
        project: string;
        /** What the box brought the computer besides the start of the Workflow. */
        received: Array<RestrictedWorkflowFirstStart['creationSetup']>;
        /** Everything the Home was sent by this computer and everything this computer logged. */
        left(): Promise<string>;
        /** What the person's Home knows of the Run. */
        runAtHome(): Promise<unknown>;
        machineAtHome(): Promise<string>;
        expireLease(): Promise<unknown>;
        content: Readonly<{ setup: unknown }>; presetId: string; runId: string;
    }>) => Promise<void>) {
        await withConfiguredDaemonTestHome({ prefix: 'happier-broker-creation-setup-guest-' }, async ({ homeDir }) => {
            const homeId = `srv_${'r'.repeat(32)}`;
            const harness = await createLightSqliteHarness({ tempDirPrefix: 'broker-creation-setup-', initAuth: true, initEncrypt: true,
                env: { ...computeProviderSettings(['first'], 'e2b'), HAPPIER_SERVER_IDENTITY_ID: homeId } });
            const recoverySecret = new Uint8Array(32).fill(93);
            const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
            const delegateSigningSeed = randomBytes(32);
            const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
            try {
                const project = join(homeDir, 'project');
                const { accountId, currentRecipient } = await createRotatedE2eeAccount({ seed: 81 });
                const [presetId, automationId, armingGrantId] = [randomUUID(), randomUUID(), randomUUID()];
                const scheduledAt = Date.now();
                const { runId, managedId } = derivePrivateProvisionBrokerIdsV1({ homeId, accountId, armId: armingGrantId }, scheduledAt);
                const maxLeaseSeconds = 300;
                const funding = { kind: 'home', size: 'small' } as const;
                const content = { v: 1 as const, name: 'Funded sandbox', funding, setup: { scripts: [{ body: script(project), affects: 'none' as const }] } };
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
                // The person's device seals the Run's key to its Account as the Home proves it.
                const owner = await resolveVerifiedResourceRecipientV1({ homeId, accountId, ...census.recipients[0] });
                if (!owner) throw new Error('Expected the verified Account recipient');
                const material = ArmedWorkflowRunMaterialV1Schema.parse({
                    v: 1, scope: { homeId, accountId, automationId, templateVersion: 1, armingGrantId, presetId },
                    definition: { workspace: { directory: project }, executionTarget: { kind: 'session' }, inlineDefinition: { version: 1,
                        blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Look at the report', references: [], attachments: [] } }] } },
                    launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
                    runKeySeed: encodeBase64(randomBytes(32)),
                    runKeyCensus: { ownerAccountId: accountId,
                        ownerAccountCurrentness: await inTx(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, accountId)),
                        ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(owner.publicKey),
                            bindingFingerprint: owner.bindingFingerprint } },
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
                const installation = { installationId: identity.installationId, installationMlDsa65Pk: encodeBase64(deriveMachineInstallationMlDsa65PublicKey(decodeBase64(identity.privateKey, 'base64url')), 'base64url'),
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
                vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
                    const body = JSON.parse(String(init.body));
                    if (url.pathname === BROKER_RENTAL_HOME_PATH_V1 && body.command === 'due' && body.managedIds.length === 0) {
                        return Response.json({ ok: true, result: { standingManagedIds: [] } });
                    }
                    if (body.operation === 'managed.provision') return Response.json(receipt);
                    await db.machine.updateMany({ where: { accountId }, data: { active: true, lastActiveAt: new Date() } });
                    return Response.json({ state: 'completed' });
                });
                const workerErrors: unknown[] = [];
                const worker = startHostedPresetWorker({ serverRole: 'all', onError: error => workerErrors.push(error), now: () => new Date(),
                    provisionSandbox: async () => { throw new Error('Only the Broker makes this computer'); } });
                try { await worker.settled(); } finally { await worker.stop(); vi.unstubAllGlobals(); }
                expect(workerErrors).toEqual([]);
                const { nativeRegistration, nativeRegistrationIntentRevision, enrolledMachineId: machineId } = await inTx(tx => enrollHostedPresetSandboxInTx(tx, { job, managedId, nativeResource,
                    installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(identity.privateKey, 'base64url')), privateProvision: { arm, scheduledFor: scheduledAt, receipt } }));
                if (nativeRegistration?.kind !== 'hosted') throw new Error('Expected the Restricted guest sign-in');
                expect(machineId).toBe(deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId }));
                const { token } = nativeRegistration;
                enableSchemaValidation(app);
                enableErrorHandlers(app);
                enableAuthentication(app);
                const sent: string[] = [];
                let beginning: (() => Promise<void>) | undefined;
                app.addHook('preValidation', async request => { sent.push(JSON.stringify([request.method, request.url, request.headers, request.body])); });
                app.addHook('preHandler', async request => {
                    if ((request.body as { operation?: unknown } | null)?.operation !== 'initialize') return;
                    const happens = beginning;
                    beginning = undefined;
                    await happens?.();
                });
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
                    // The daemon's own owner of what this computer has: its terminals, its administrator access, its networks.
                    const metadata = { host: 'guest', platform: 'linux' as const, happyCliVersion: 'test', homeDir, happyHomeDir: homeDir };
                    const host = new ApiMachineClient(token, { id: machineId, encryptionMode: 'plain', metadata, metadataVersion: 0,
                        daemonState: { status: 'running' }, daemonStateVersion: 0 }, undefined, { resolveCurrentServerIdentityId: () => homeId });
                    const unexpected = async (): Promise<never> => { throw new Error('This Run starts nothing'); };
                    host.setRPCHandlers({ spawnSession: unexpected, stopSession: async () => true, requestShutdown() {} });
                    const received: Array<RestrictedWorkflowFirstStart['creationSetup']> = [];
                    const start = ({ signal, presetId: signedFor, throws }: NonNullable<Parameters<Parameters<typeof exercise>[0]['run']>[0]> = {}):
                        Parameters<typeof runInstalledRestrictedWorkflowFirstStart>[0] => ({ serverId: configuration.activeServerId, homeId, accountId, machineId,
                            installationId, managedEnrollment: { managedId, requestId: runId }, leaseDurationMs: 120_000,
                            hostedDelegation: nativeRegistration.installationBinding.delegation, installationPublicFacts: installation,
                            loadInstallationXWingSeed: () => readOrCreateInstallationXWingSeed(identity),
                            claimRun: claims.claimRun, heartbeatRun: claims.heartbeatRun, failRun: claims.failRun, ...(signal ? { signal } : {}),
                            finishCreationSetup: setup => finishArmedCreationSetup({ ...setup, homeId, machineId, accountId, installationId, host: throws
                                ? { getFiniteTerminalSessions: () => host.getFiniteTerminalSessions(), captureMachineAdminAccess: () => host.captureMachineAdminAccess(),
                                    getMachineReachabilitySnapshot: () => { throw throws; } } : host,
                                ...(signedFor ? { delegation: { ...setup.delegation, presetId: signedFor } } : {}) }),
                            coordinate: async (claim, start) => {
                                received.push(start.creationSetup);
                                const credentials = bindRestrictedStartToCredentials({ token, encryption: null }, runId, start);
                                const encryption = admitHeldWorkflowRunEncryptionV1({ kind: 'retry', witness: claim.accountCurrentness }, credentials.heldWorkflowRun);
                                if (encryption.kind !== 'available') throw new Error('Expected the Run key from the box');
                                return await createProductionWorkflowRunCoordinator({ token, accountId, machineId,
                                    resolveAccountEncryption: async () => encryption, isAcceptedAuthorizationCurrent: async () => true,
                                    resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
                                    resolveMaterializationHost: async () => ({ effects: { resolveTargetAvailability: async () => true }, admitLeaf: unexpected }),
                                    prepareAcceptedWorkspaceTarget: target => prepareWorkflowAcceptedWorkspaceTarget({ inspectLocation: async () => null, ...target }),
                                    workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
                                    execution: { credentials, serverId: configuration.activeServerId, serverIdentityId: homeId,
                                        machineAdmissionTransport: unexpected, resolveExistingSessionConversation: async () => null,
                                        detachedRun: { actionExecutor: { execute: unexpected }, buildActionContext: () => ({ surface: 'cli', authority: 'account_automation' }) } },
                                })(claim);
                            } });
                    await exercise({ project, received, content, presetId, runId,
                        run: options => runInstalledRestrictedWorkflowFirstStart(start(options)),
                        work: leaseDurationMs => {
                            const [results, errors]: [unknown[], unknown[]] = [[], []];
                            const worker = createInstalledRestrictedWorkflowFirstStartWorker({ ...start(), leaseDurationMs, canStart: () => true,
                                reportResult: result => { results.push(result); }, reportError: error => { errors.push(error); } });
                            return { worker, results, errors };
                        },
                        beforeItBegins: happens => { beginning = happens; },
                        press: async button => {
                            const { revision: expectedRevision } = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                            return (await (button === 'pause' ? pauseWorkflowRun : resumeWorkflowRunBoundary)({ accountId, runId, expectedRevision })).run.state;
                        },
                        left: async () => {
                            logger.warnLocalFile('the log is written here');
                            logger.flushSync();
                            const log = await readFile(logger.getLogPath(), 'utf8');
                            expect(log).toContain('the log is written here');
                            return `${sent.join('\n')}\n${log}`;
                        },
                        runAtHome: () => db.automationRun.findUniqueOrThrow({ where: { id: runId },
                            select: { state: true, errorCode: true, workflowInvocations: { select: { lifecycle: true } } } }),
                        machineAtHome: async () => JSON.stringify([await db.machine.findMany({ where: { id: machineId } }), await db.managedMachine.findMany({ where: { id: managedId } })],
                            (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value),
                        expireLease: () => db.automationRun.update({ where: { id: runId }, data: { leaseExpiresAt: new Date(0) } }),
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

    // Setup prints it, so it would be in anything that carries the script or its output.
    const word = 'hunter2-setup-word';
    const makesTheProject = (project: string) => `echo ${word}; mkdir -p ${JSON.stringify(project)}; printf '${word}' >> ${JSON.stringify(join(project, 'made'))}`;

    it('runs the Preset\'s setup before the first step, and its Home learns nothing of it', async () => {
        await onBrokerGuest(makesTheProject, async guest => {
            const { revision, setupRevision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: guest.presetId } });
            // The step's folder is one that setup made.
            expect(await guest.run()).toMatchObject({ state: 'waiting_for_review' });
            expect(await readFile(join(guest.project, 'made'), 'utf8')).toBe(word);
            // The box brings the setup and nothing else of the Preset.
            expect(guest.received).toEqual([{ preset: { id: guest.presetId, revision, setupRevision }, setup: guest.content.setup }]);
            expect(await guest.runAtHome()).toMatchObject({ state: 'waiting_for_review', errorCode: null });
            const left = await guest.left();
            expect(left).toContain(guest.runId);
            expect(left).not.toContain(word);
            expect(await guest.machineAtHome()).not.toContain(word);
        });
    }, 120_000);

    it('ends the Run before its first step when setup fails, and says only that', async () => {
        await onBrokerGuest(project => `${makesTheProject(project)}; echo ${word} >&2; : "\${MISSING:?${word}}"`, async guest => {
            expect(await guest.run()).toMatchObject({ state: 'failed', reason: 'machine_setup_setup_failed' });
            expect(await guest.runAtHome()).toEqual({ state: 'failed', errorCode: 'machine_setup_setup_failed', workflowInvocations: [{ lifecycle: 'failed' }] });
            const left = await guest.left();
            expect(left).toContain('machine_setup_setup_failed');
            expect(left).not.toContain(word);
            expect(await guest.machineAtHome()).not.toContain(word);
        });
    }, 120_000);

    it('sends its Home no code that came with an error from outside', async () => {
        await onBrokerGuest(makesTheProject, async guest => {
            const throws = Object.assign(new Error(`${word} failed`), { code: word });
            expect(await guest.run({ throws })).toMatchObject({ state: 'failed', reason: 'machine_setup_setup_failed' });
            expect(await guest.runAtHome()).toMatchObject({ state: 'failed', errorCode: 'machine_setup_setup_failed' });
            expect(await guest.left()).not.toContain(word);
        });
    }, 120_000);

    it('ends the Run as failed setup when the computer restarted during setup', async () => {
        await onBrokerGuest(project => `${makesTheProject(project)}; sleep 60`, async guest => {
            const daemon = new AbortController();
            const stopped = guest.run({ signal: daemon.signal }).catch(error => error);
            await vi.waitFor(() => expect(existsSync(join(guest.project, 'made'))).toBe(true), { timeout: 60_000 });
            daemon.abort();
            await stopped;
            await guest.expireLease();
            expect(await guest.run()).toMatchObject({ state: 'failed', reason: 'machine_setup_setup_failed' });
            // Half a setup isn't run again.
            expect(await readFile(join(guest.project, 'made'), 'utf8')).toBe(word);
            expect(await guest.runAtHome()).toEqual({ state: 'failed', errorCode: 'machine_setup_setup_failed', workflowInvocations: [{ lifecycle: 'failed' }] });
        });
    }, 120_000);

    it.each([['before its computer noticed', 120_000], ['after its computer noticed', 1_000]])(
        'lets setup finish when the Run is paused, and starts the Run once after Continue: setup ended %s', async (_when, leaseDurationMs) => {
            await onBrokerGuest(project => `${makesTheProject(project)}; until [ -e ${JSON.stringify(join(project, 'go'))} ]; do sleep 0.1; done`, async guest => {
                const { worker, results, errors } = guest.work(leaseDurationMs);
                try {
                    await worker.catchUp();
                    await vi.waitFor(() => expect(existsSync(join(guest.project, 'made'))).toBe(true), { timeout: 60_000 });
                    expect(await guest.press('pause')).toBe('paused');
                    if (leaseDurationMs < 60_000) await new Promise(resolve => setTimeout(resolve, leaseDurationMs * 2));
                    await writeFile(join(guest.project, 'go'), '');
                    await worker.liveWorkProducer.read();
                    expect(await guest.runAtHome()).toEqual({ state: 'paused', errorCode: null, workflowInvocations: [] });
                    expect(await guest.press('continue')).toBe('queued');
                    // The Home tells a connected computer of its Run in the same way.
                    await worker.catchUp();
                    await vi.waitFor(() => expect(results).toEqual([expect.objectContaining({ state: 'waiting_for_review' })]), { timeout: 30_000 })
                        .catch(error => { throw new Error(`${String(errors)}`, { cause: error }); });
                    expect(await readFile(join(guest.project, 'made'), 'utf8')).toBe(word);
                    expect(await guest.runAtHome()).toMatchObject({ state: 'waiting_for_review', errorCode: null });
                } finally { await worker.stop(); }
            });
        }, 120_000);

    it('begins a Run once that was paused after its Home accepted the start and before the first step', async () => {
        await onBrokerGuest(makesTheProject, async guest => {
            const { worker, results, errors } = guest.work(120_000);
            try {
                guest.beforeItBegins(async () => { expect(await guest.press('pause')).toBe('paused'); });
                await worker.catchUp();
                await vi.waitFor(async () => {
                    expect(await guest.runAtHome()).toEqual({ state: 'paused', errorCode: null, workflowInvocations: [] });
                    expect(await worker.liveWorkProducer.read()).toEqual({ coverage: 'complete', items: [] });
                }, { timeout: 30_000 }).catch(error => { throw new Error(String(errors), { cause: error }); });
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: guest.runId }, select: { workflowAcceptedSnapshotEnvelope: true } }))
                    .toEqual({ workflowAcceptedSnapshotEnvelope: expect.any(String) });
                expect(results).toEqual([]);
                expect(await guest.press('continue')).toBe('queued');
                await worker.catchUp();
                await vi.waitFor(() => expect(results).toEqual([expect.objectContaining({ state: 'waiting_for_review' })]), { timeout: 30_000 })
                    .catch(error => { throw new Error(`${String(errors)}`, { cause: error }); });
                expect(await readFile(join(guest.project, 'made'), 'utf8')).toBe(word);
                expect(await guest.runAtHome()).toMatchObject({ state: 'waiting_for_review', errorCode: null });
            } finally { await worker.stop(); }
        });
    }, 120_000);

    it('runs no setup of a Preset the person did not sign for', async () => {
        await onBrokerGuest(makesTheProject, async guest => {
            expect(await guest.run({ presetId: randomUUID() })).toMatchObject({ state: 'failed', reason: 'intent_changed' });
            expect(existsSync(guest.project)).toBe(false);
        });
    }, 120_000);
});
