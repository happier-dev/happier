import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, AutomationDefinitionCreateRequestSchema, computeDeploymentTransitionRequestDigestV1,
    encodePlainArtifactStoredContent, type DeploymentTransitionInputV1 } from '@happier-dev/protocol';
import { matchActionAutomationCompletionV1 } from '@happier-dev/protocol/actions/executor/actionAutomationCompletion';
import { AutomationEventAdmitInputV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentContentV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { type BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { createDeploymentReceiptEventSourceAdapter, deploymentEvents } from '../../../../../packages/plugins/machine-services/src/deploymentEvents';
import { projectDeploymentReceiptInvalidationsForHost } from '../../../../cli/src/deployments/receiptEventInvalidation';
import { settleInterruptedDeploymentReceiptForHost } from '../../../../cli/src/deployments/receiptRecovery';
import { admitAutomationActionOccurrencesV1 } from '@/app/automations/automationActionAdmissionService';
import { createAutomation } from '@/app/automations/automationCrudService';
import { eventRouter } from '@/app/events/connectionEventRouter';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { readDeploymentEnvironmentInTx, readDeploymentReceiptInTx } from './deploymentReadService';
import { createDeploymentInTx, projectDeploymentReceiptHeader, requestCancelDeploymentInTx, transitionDeploymentInTx } from './deploymentService';

describe('After Deploy Receipt recovery (real database)', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'deployment-receipt-completion-', initEncrypt: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('waits for reviewed cancellation to settle and emits each genuine outcome once', async () => {
        const serverId = await getOrCreateServerIdentityId();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const accountId = account.id;
        const keys = installationKeyPairFixture();
        const controller = { machineId: randomUUID(), installationId: randomUUID() };
        await db.machine.create({ data: { id: controller.machineId, accountId, installationId: controller.installationId,
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        const source = await inTx(tx => createProjectSourceInTx(tx, accountId, { serverId, requestKey: randomUUID(),
            name: 'Interrupted deploy', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const content = DeploymentContentV1Schema.parse({ sourceIntent: { kind: 'stored', contentRevision: 1,
            composeDigest: `sha256:${'a'.repeat(64)}`, document: 'services: {}', profiles: [], services: [] },
            machines: [controller.machineId], buildMachineId: controller.machineId, onFailure: 'keepPartial',
            images: [], machineResults: [], steps: [] });
        const artifact = async (kind: string) => {
            const result = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Interrupted deploy' })),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(content) })),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!result.ok) throw new Error(result.error);
            return { contentArtifactId: result.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: accountId, controllerMachineId: controller.machineId, buildMachineId: controller.machineId,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            ...await artifact('deployment-environment.v1') } });
        const environmentId = environment.id;
        const link = await db.deploymentTargetLink.create({ data: { environmentId, createdByAccountId: accountId,
            role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
            machines: { create: [{ ...controller, position: 0, state: 'active' }] },
            ...await artifact('deployment-target-link.v1') } });
        await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { runtimeTargetLinkId: link.id } });
        const createRunningReceipt = async (requestedAt = 10) => projectDeploymentReceiptHeader(await db.deployment.create({ data: { environmentId,
            targetLinkId: link.id, operation: 'deploy', state: 'running', revision: 2, requestKey: randomUUID(),
            requestedByAccountId: accountId, actionOperationId: randomUUID(), requestedAt: new Date(requestedAt), startedAt: new Date(requestedAt + 1),
            acceptedControllerMachineId: controller.machineId, acceptedControllerInstallationId: controller.installationId,
            ...await artifact('deployment-receipt.v1') } }));
        const running = await createRunningReceipt();
        let transitionTime = 0;
        const settle = (receipt: typeof running, expectedRevision: number, state: 'outcome_unknown' | 'failed' | 'cancelled' | 'running_unverified' | 'succeeded',
            expectedTargetLinkRevision?: number, contentUpdate?: DeploymentTransitionInputV1['contentUpdate']) => {
            const body = { serverId, environmentId, deploymentId: receipt.id, actionOperationId: receipt.actionOperationId,
                ...controller, expectedRevision, kind: 'settle', state,
                ...(expectedTargetLinkRevision === undefined ? {} : { expectedTargetLinkRevision }),
                ...(contentUpdate ? { contentUpdate } : {}) } satisfies Omit<DeploymentTransitionInputV1, 'proof'>;
            return inTx(async tx => {
                const result = await transitionDeploymentInTx(tx, accountId, { ...body,
                    proof: signMachineInstallationProof({ payload: { version: 1, ...controller, accountId,
                        deploymentTransition: { serverId, environmentId, deploymentId: receipt.id, actionOperationId: receipt.actionOperationId,
                            expectedRevision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body) } }, privateKey: keys.secretKey }) });
                transitionTime = (await readTransactionDatabaseTime(tx)).getTime();
                return result;
            });
        };

        const subject = { kind: 'environment' as const, serverId, environmentId };
        const workflow = await createAutomation({ accountId, input: AutomationDefinitionCreateRequestSchema.parse({
            automationId: randomUUID(), name: 'After deploy', enabled: true, workflowDefinitionId: 'builtin:review-and-converge',
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, placement: 'action_invocation',
                workflow: { t: 'plain', v: { executionTarget: { kind: 'session' } } } },
            assignments: [], triggers: [{ triggerId: randomUUID(), trigger: { kind: 'action', phase: 'after', enabled: true,
                actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], subject } }],
        }) });
        const trigger = workflow.triggers[0]!;
        const triggers = [{ automationId: workflow.id, triggerId: trigger.id, triggerRevision: trigger.revision }];
        const admitted: Array<{ outcome: string | undefined; kind: string; occurredAt: number }> = [];
        const execute = async (actionId: string, input: unknown) => {
            if (actionId === 'deployments.receipts.get') {
                return inTx(tx => readDeploymentReceiptInTx(tx, accountId, input as Parameters<typeof readDeploymentReceiptInTx>[2]));
            }
            if (actionId === 'deployments.environments.get') {
                return inTx(tx => readDeploymentEnvironmentInTx(tx, accountId, input as Parameters<typeof readDeploymentEnvironmentInTx>[2]));
            }
            expect(actionId).toBe('automation.event.admit');
            const observation = AutomationEventAdmitInputV1Schema.parse(input);
            const declaration = deploymentEvents[observation.eventRef.localId]?.declaration.automation;
            if (!declaration || !observation.sourceInstanceId) throw new Error('Expected canonical Deploy Event');
            expect(observation.definitions).toEqual([]);
            const [evidence] = matchActionAutomationCompletionV1({ observation: { ...observation,
                sourceInstanceId: observation.sourceInstanceId, machineId: controller.machineId }, declaration,
                trigger: { kind: 'action', phase: 'after', actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], subject },
            });
            if (!evidence) throw new Error('Expected a native After Deploy occurrence');
            const { results } = await admitAutomationActionOccurrencesV1({ accountId, input: { evidence, triggers } });
            admitted.push({ outcome: evidence.outcome, kind: results[0]!.kind, occurredAt: evidence.occurredAt });
            return { results: [] };
        };

        let receive: ((event: unknown) => Promise<void>) | undefined;
        // Host Actions and delivery are the plugin boundaries. Their admitted Home services and event payloads are real.
        const context = { signal: new AbortController().signal, services: { actions: { execute }, events: { host: {
            subscribe(target: { eventId: string }, listener: (event: unknown) => Promise<void>) {
                if (target.eventId === '@happier/deployment/receipt-invalidated') receive = listener;
                return { dispose() {} };
            },
        } } } } as unknown as BackgroundServiceContext;
        const adapter = createDeploymentReceiptEventSourceAdapter(context.services.events.host, Date.now, context);
        const subscription = adapter.subscribeWake?.(async () => {});
        const wake = vi.spyOn(eventRouter, 'emitUpdate');
        type AccountWake = Extract<Parameters<typeof projectDeploymentReceiptInvalidationsForHost>[0], { t: 'account-change' }>;
        const takeReceiptWake = (): AccountWake => {
            const bodies = wake.mock.calls.splice(0).flatMap(([update]) => update.userId === accountId
                && update.payload.body.t === 'account-change' ? [update.payload.body] : []);
            const body = bodies.find(candidate => candidate.entityIds?.some(id => id.startsWith('deployment-receipt:')));
            if (!body) throw new Error('Receipt wake missing after committed transition');
            return body;
        };
        const deliver = async (body: AccountWake) => {
            if (!receive) throw new Error('Receipt listener missing');
            for (const event of await projectDeploymentReceiptInvalidationsForHost(body, async () => serverId)) await receive(event);
        };
        try {
            const cancelling = await createRunningReceipt();
            expect(await inTx(tx => requestCancelDeploymentInTx(tx, accountId, {
                serverId, environmentId, deploymentId: cancelling.id, expectedReceiptRevision: cancelling.revision,
            }))).toMatchObject({ ok: true, deploymentRevision: 3, state: 'outcome_unknown' });
            expect(await db.deployment.findUniqueOrThrow({ where: { id: cancelling.id } })).toMatchObject({
                cancelRequestedAt: expect.any(Date), settledAt: null,
            });
            const pendingWake = takeReceiptWake();
            await deliver(pendingWake);
            expect.soft(await db.automationRun.count({ where: { automationId: workflow.id } })).toBe(0);

            expect(await settle(cancelling, 3, 'cancelled')).toMatchObject({ ok: true, deploymentRevision: 4, state: 'cancelled' });
            const cancelled = await db.deployment.findUniqueOrThrow({ where: { id: cancelling.id } });
            const cancelledWake = takeReceiptWake();
            await deliver(cancelledWake);
            await deliver(pendingWake);
            await deliver(cancelledWake);
            expect.soft(admitted.splice(0)).toEqual([
                { kind: 'admitted', outcome: 'cancelled', occurredAt: cancelled.settledAt?.getTime() },
                { kind: 'rejoined', outcome: 'cancelled', occurredAt: cancelled.settledAt?.getTime() },
            ]);
            const runsBeforeControls = await db.automationRun.count({ where: { automationId: workflow.id } });
            expect.soft(runsBeforeControls).toBe(1);

            const exact = await createRunningReceipt();
            expect(await settle(exact, 2, 'cancelled')).toMatchObject({ ok: true, deploymentRevision: 3, state: 'cancelled' });
            const exactWake = takeReceiptWake();
            const exactCancelled = await db.deployment.findUniqueOrThrow({ where: { id: exact.id } });
            await deliver(exactWake);
            await deliver(exactWake);
            expect(admitted.splice(0)).toEqual([
                { kind: 'admitted', outcome: 'cancelled', occurredAt: exactCancelled.settledAt?.getTime() },
                { kind: 'rejoined', outcome: 'cancelled', occurredAt: exactCancelled.settledAt?.getTime() },
            ]);
            expect(await db.automationRun.count({ where: { automationId: workflow.id } })).toBe(runsBeforeControls + 1);

            expect(await settleInterruptedDeploymentReceiptForHost({ ...controller, accountId, environmentId,
                context: {}, nextAction: { requestKey: randomUUID(), operation: 'deploy' } }, {
                readInProgress: async () => [running], readOperation: async () => null, readReceipt: async () => ({ content }),
                writeTransition: async request => {
                    expect(request).toMatchObject({ expectedRevision: 2, state: 'outcome_unknown' });
                    const result = await settle(running, request.expectedRevision, 'outcome_unknown');
                    if (!result.ok || !('deploymentId' in result)) throw new Error(JSON.stringify(result));
                    return result;
                },
            })).toBeNull();
            const unknownWake = takeReceiptWake();
            const unknown = await db.deployment.findUniqueOrThrow({ where: { id: running.id } });
            expect(unknown).toMatchObject({ revision: 3, state: 'outcome_unknown', settledAt: null, cancelRequestedAt: null });
            const rollbackInput = { serverId, environmentId, targetLinkId: link.id, expectedRevision: environment.revision,
                expectedTargetLinkRevision: link.revision, deploymentId: unknown.id, requestKey: randomUUID(),
                actionOperationId: randomUUID(), ...await artifact('deployment-receipt.v1') };
            expect(await inTx(tx => createDeploymentInTx(tx, accountId, rollbackInput, 'rollback')))
                .toMatchObject({ ok: false, error: 'deployment_conflict' });
            const retained = await createRunningReceipt(1);
            await db.deployment.update({ where: { id: retained.id }, data: { state: 'succeeded', settledAt: new Date(3) } });
            expect(await inTx(tx => createDeploymentInTx(tx, accountId, { ...rollbackInput, deploymentId: retained.id }, 'rollback')))
                .toMatchObject({ ok: true, state: 'queued' });
            takeReceiptWake();
            await deliver(unknownWake);
            expect(admitted).toEqual([{ kind: 'admitted', outcome: 'outcome_unknown', occurredAt: transitionTime }]);
            const occurredAt = admitted[0]!.occurredAt;
            expect(await settle(running, 3, 'failed')).toMatchObject({ ok: true, deploymentRevision: 4, state: 'failed' });
            const failed = await db.deployment.findUniqueOrThrow({ where: { id: running.id } });
            const failedWake = takeReceiptWake();
            await deliver(failedWake);
            await deliver(unknownWake);
            await deliver(failedWake);
            expect.soft(admitted.splice(1)).toEqual([
                { kind: 'admitted', outcome: 'failed', occurredAt: failed.settledAt?.getTime() },
                { kind: 'rejoined', outcome: 'outcome_unknown', occurredAt },
                { kind: 'rejoined', outcome: 'failed', occurredAt: failed.settledAt?.getTime() },
            ]);
            const runsBeforeDirectFailure = await db.automationRun.count({ where: { automationId: workflow.id } });
            expect.soft(runsBeforeDirectFailure).toBe(runsBeforeControls + 3);

            const direct = await createRunningReceipt();
            expect(await settle(direct, 2, 'failed')).toMatchObject({ ok: true, deploymentRevision: 3, state: 'failed' });
            await deliver(takeReceiptWake());
            const settled = await db.deployment.findUniqueOrThrow({ where: { id: direct.id } });
            expect(admitted[1]).toEqual({ kind: 'admitted', outcome: 'failed', occurredAt: settled.settledAt?.getTime() });
            expect(await db.automationRun.count({ where: { automationId: workflow.id } })).toBe(runsBeforeDirectFailure + 1);

            // An app without health checks settles unverified. It is deployed, so After Deploy runs once.
            const unverified = await createRunningReceipt();
            const { revision: linkRevision } = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: link.id } });
            expect(await settle(unverified, 2, 'running_unverified', linkRevision)).toMatchObject({ ok: true, state: 'running_unverified' });
            const unverifiedWake = takeReceiptWake();
            await deliver(unverifiedWake);
            await deliver(unverifiedWake);
            expect(admitted.splice(2)).toMatchObject([{ kind: 'admitted', outcome: 'succeeded' }, { kind: 'rejoined', outcome: 'succeeded' }]);

            const interrupted = await createRunningReceipt(Date.now() + 1_000);
            expect(await settle(interrupted, 2, 'outcome_unknown')).toMatchObject({ ok: true, state: 'outcome_unknown' });
            takeReceiptWake();
            const healthProof = { expectedBodyVersion: 1, body: encodePlainArtifactStoredContent({ body: JSON.stringify({
                ...content, machineResults: [{ ...controller, actionOperationId: interrupted.actionOperationId, steps: [],
                    activation: 'succeeded', health: 'healthy', currentDeploymentId: interrupted.id }],
                steps: [{ id: 'health', label: 'Check health', state: 'succeeded' }],
            }) }) };
            const activeLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: link.id } });
            const runCount = await db.automationRun.count({ where: { automationId: workflow.id } });
            expect(await settle(interrupted, 3, 'succeeded', activeLink.revision, healthProof))
                .toMatchObject({ ok: true, state: 'succeeded', deploymentRevision: 4 });
            const succeededWake = takeReceiptWake();
            await deliver(succeededWake);
            await deliver(succeededWake);
            expect(admitted.splice(2)).toMatchObject([{ kind: 'admitted', outcome: 'succeeded' }, { kind: 'rejoined', outcome: 'succeeded' }]);
            expect(await db.automationRun.count({ where: { automationId: workflow.id } })).toBe(runCount + 1);
            // The earlier admission control has no native executor in this fixture.
            await db.deployment.update({ where: { environmentId_requestKey: {
                environmentId, requestKey: rollbackInput.requestKey,
            } }, data: { state: 'cancelled', settledAt: new Date() } });
            const serving = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: link.id } });
            expect(serving.activeDeploymentId).toBe(interrupted.id);
            const currentEnvironment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
            const nextInput = { serverId, environmentId, targetLinkId: link.id, expectedRevision: currentEnvironment.revision,
                expectedTargetLinkRevision: serving.revision, requestKey: randomUUID(), actionOperationId: randomUUID(),
                ...await artifact('deployment-receipt.v1') };
            expect(await inTx(tx => createDeploymentInTx(tx, accountId, nextInput, 'deploy')))
                .toMatchObject({ ok: true, state: 'queued' });
        } finally {
            subscription?.dispose();
            wake.mockRestore();
        }
    });
    it('carries approvalProfileId through deploy storage to profile-scoped After Deploy runs and withholds completion wakes from other Team audience accounts', async () => {
        const serverId = await getOrCreateServerIdentityId();
        const deployer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teammate = await db.account.create({ data: { encryptionMode: 'plain' } });
        const deployerId = deployer.id;
        const teammateId = teammate.id;
        await makeShareEligibleForTest(deployerId, teammateId);
        const keys = installationKeyPairFixture();
        const controller = { machineId: randomUUID(), installationId: randomUUID() };
        await db.machine.create({ data: { id: controller.machineId, accountId: deployerId, installationId: controller.installationId,
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        const source = await inTx(tx => createProjectSourceInTx(tx, deployerId, {
            serverId, requestKey: randomUUID(), name: 'Shared deploy source',
            audience: [{ principal: { kind: 'account', accountId: teammateId }, level: 'view' }],
        }));
        if (!source.ok) throw new Error(source.error);
        const content = DeploymentContentV1Schema.parse({ sourceIntent: { kind: 'stored', contentRevision: 1,
            composeDigest: `sha256:${'b'.repeat(64)}`, document: 'services: {}', profiles: [], services: [] },
            machines: [controller.machineId], buildMachineId: controller.machineId, onFailure: 'keepPartial',
            images: [], machineResults: [], steps: [] });
        const artifact = async (kind: string) => {
            const result = await createArtifact({ actorUserId: deployerId, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Profile after deploy' })),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(content) })),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!result.ok) throw new Error(result.error);
            return { contentArtifactId: result.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: deployerId, controllerMachineId: controller.machineId, buildMachineId: controller.machineId,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            ...await artifact('deployment-environment.v1') } });
        const environmentId = environment.id;
        const link = await db.deploymentTargetLink.create({ data: { environmentId, createdByAccountId: deployerId,
            role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
            machines: { create: [{ ...controller, position: 0, state: 'active' }] },
            ...await artifact('deployment-target-link.v1') } });
        await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { runtimeTargetLinkId: link.id } });

        const profileA = randomUUID();
        const profileB = randomUUID();
        const subjectA = { kind: 'approvalProfile' as const, serverId, profileId: profileA };
        const subjectB = { kind: 'approvalProfile' as const, serverId, profileId: profileB };
        const createProfileWorkflow = async (accountId: string, name: string, subject: typeof subjectA) => {
            const created = await createAutomation({ accountId, input: AutomationDefinitionCreateRequestSchema.parse({
                automationId: randomUUID(), name, enabled: true, workflowDefinitionId: 'builtin:review-and-converge',
                executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, placement: 'action_invocation',
                    workflow: { t: 'plain', v: { executionTarget: { kind: 'session' } } } },
                assignments: [], triggers: [{ triggerId: randomUUID(), trigger: { kind: 'action', phase: 'after', enabled: true,
                    actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], subject } }],
            }) });
            return { workflow: created, trigger: created.triggers[0]!, subject };
        };
        const matching = await createProfileWorkflow(deployerId, 'After deploy profile A', subjectA);
        const other = await createProfileWorkflow(deployerId, 'After deploy profile B', subjectB);
        const teammateWorkflow = await createProfileWorkflow(teammateId, 'Teammate profile A', subjectA);

        const admitCalls: string[] = [];
        const createConsumer = (ownerId: string, entries: Array<{ workflowId: string; triggerId: string; triggerRevision: number; subject: typeof subjectA }>) => {
            let receive: ((event: unknown) => Promise<void>) | undefined;
            const execute = async (actionId: string, input: unknown) => {
                if (actionId === 'deployments.receipts.get') {
                    return inTx(tx => readDeploymentReceiptInTx(tx, ownerId, input as Parameters<typeof readDeploymentReceiptInTx>[2]));
                }
                if (actionId === 'deployments.environments.get') {
                    return inTx(tx => readDeploymentEnvironmentInTx(tx, ownerId, input as Parameters<typeof readDeploymentEnvironmentInTx>[2]));
                }
                expect(actionId).toBe('automation.event.admit');
                admitCalls.push(ownerId);
                const observation = AutomationEventAdmitInputV1Schema.parse(input);
                const declaration = deploymentEvents[observation.eventRef.localId]?.declaration.automation;
                if (!declaration || !observation.sourceInstanceId) throw new Error('Expected canonical Deploy Event');
                for (const entry of entries) {
                    const [evidence] = matchActionAutomationCompletionV1({
                        observation: { ...observation, sourceInstanceId: observation.sourceInstanceId, machineId: controller.machineId },
                        declaration,
                        trigger: { kind: 'action', phase: 'after', actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], subject: entry.subject },
                    });
                    if (!evidence) continue;
                    await admitAutomationActionOccurrencesV1({
                        accountId: ownerId,
                        input: { evidence, triggers: [{ automationId: entry.workflowId, triggerId: entry.triggerId, triggerRevision: entry.triggerRevision }] },
                    });
                }
                return { results: [] };
            };
            const context = { signal: new AbortController().signal, services: { actions: { execute }, events: { host: {
                subscribe(target: { eventId: string }, listener: (event: unknown) => Promise<void>) {
                    if (target.eventId === '@happier/deployment/receipt-invalidated') receive = listener;
                    return { dispose() {} };
                },
            } } } } as unknown as BackgroundServiceContext;
            const adapter = createDeploymentReceiptEventSourceAdapter(context.services.events.host, Date.now, context);
            const subscription = adapter.subscribeWake?.(async () => {});
            const receivedEvents: unknown[] = [];
            return {
                subscription,
                receivedEvents,
                async deliver(body: Extract<Parameters<typeof projectDeploymentReceiptInvalidationsForHost>[0], { t: 'account-change' }>) {
                    if (!receive) throw new Error('Receipt listener missing');
                    for (const event of await projectDeploymentReceiptInvalidationsForHost(body, async () => serverId)) {
                        receivedEvents.push(event);
                        await receive(event);
                    }
                },
            };
        };

        const deployerConsumer = createConsumer(deployerId, [
            { workflowId: matching.workflow.id, triggerId: matching.trigger.id, triggerRevision: matching.trigger.revision, subject: subjectA },
            { workflowId: other.workflow.id, triggerId: other.trigger.id, triggerRevision: other.trigger.revision, subject: subjectB },
        ]);
        const teammateConsumer = createConsumer(teammateId, [
            { workflowId: teammateWorkflow.workflow.id, triggerId: teammateWorkflow.trigger.id, triggerRevision: teammateWorkflow.trigger.revision, subject: subjectA },
        ]);
        const wake = vi.spyOn(eventRouter, 'emitUpdate');
        type AccountWake = Extract<Parameters<typeof projectDeploymentReceiptInvalidationsForHost>[0], { t: 'account-change' }>;
        const takeReceiptWakesFor = (targetAccountId: string): AccountWake[] => {
            const bodies: AccountWake[] = [];
            const remaining: typeof wake.mock.calls = [];
            for (const call of wake.mock.calls.splice(0)) {
                const [update] = call;
                if (update.userId === targetAccountId && update.payload.body.t === 'account-change'
                    && update.payload.body.entityIds?.some(id => id.startsWith('deployment-receipt:'))) {
                    bodies.push(update.payload.body);
                } else {
                    remaining.push(call);
                }
            }
            wake.mock.calls.push(...remaining);
            return bodies;
        };

        try {
            const deployArtifact = await artifact('deployment-receipt.v1');
            const deployInput = {
                serverId, environmentId, targetLinkId: link.id,
                expectedRevision: environment.revision, expectedTargetLinkRevision: link.revision,
                requestKey: randomUUID(), actionOperationId: randomUUID(), approvalProfileId: profileA,
                ...deployArtifact,
            };
            const executionBinding = {
                serverIdentityId: serverId,
                accountId: deployerId,
                authentication: { kind: 'account' as const, tokenEpoch: 0 },
                actionId: 'deployments.deploy' as const,
                requestId: randomUUID(),
                target: { kind: 'machine' as const, machineId: controller.machineId },
                machineId: controller.machineId,
                installationId: controller.installationId,
                requestEnvelopeDigest: 'a'.repeat(43),
            };
            const accepted = await inTx(tx => createDeploymentInTx(tx, deployerId, deployInput as never, 'deploy', {}, executionBinding as never));
            expect(accepted).toMatchObject({ ok: true, state: 'queued', deploymentRevision: 1 });
            if (!accepted.ok || !('deploymentId' in accepted)) throw new Error(JSON.stringify(accepted));
            const deploymentId = accepted.deploymentId;

            expect(await inTx(tx => createDeploymentInTx(tx, deployerId, deployInput as never, 'deploy', {}, executionBinding as never)))
                .toMatchObject({ ok: true, deploymentId, deploymentRevision: 1 });
            expect(await inTx(tx => createDeploymentInTx(tx, deployerId, { ...deployInput, approvalProfileId: profileB } as never, 'deploy', {}, executionBinding as never)))
                .toMatchObject({ ok: false, error: 'deployment_conflict' });
            expect(await inTx(tx => createDeploymentInTx(tx, deployerId, { ...deployInput, approvalProfileId: undefined } as never, 'deploy', {}, executionBinding as never)))
                .toMatchObject({ ok: false, error: 'deployment_conflict' });

            const persisted = await inTx(tx => readDeploymentReceiptInTx(tx, deployerId, { serverId, environmentId, deploymentId }));
            expect(persisted).toMatchObject({ ok: true, deployment: { id: deploymentId, approvalProfileId: profileA } });

            const transition = (expectedRevision: number, state: 'running' | 'succeeded') => {
                const body = { serverId, environmentId, deploymentId, actionOperationId: deployInput.actionOperationId,
                    ...controller, expectedRevision, kind: 'settle', state,
                    ...(state === 'succeeded' ? { expectedTargetLinkRevision: link.revision } : {}) } satisfies Omit<DeploymentTransitionInputV1, 'proof'>;
                return inTx(tx => transitionDeploymentInTx(tx, deployerId, {
                    ...body,
                    proof: signMachineInstallationProof({ payload: { version: 1, ...controller, accountId: deployerId,
                        deploymentTransition: { serverId, environmentId, deploymentId, actionOperationId: deployInput.actionOperationId,
                            expectedRevision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body) } }, privateKey: keys.secretKey }),
                }));
            };

            wake.mockClear();
            expect(await transition(1, 'running')).toMatchObject({ ok: true, state: 'running', deploymentRevision: 2 });
            for (const body of takeReceiptWakesFor(deployerId)) await deployerConsumer.deliver(body);
            for (const body of takeReceiptWakesFor(teammateId)) await teammateConsumer.deliver(body);
            expect(admitCalls).toEqual([]);
            expect(await db.automationRun.count({ where: { automationId: matching.workflow.id } })).toBe(0);

            expect(await transition(2, 'succeeded')).toMatchObject({ ok: true, state: 'succeeded', deploymentRevision: 3 });
            const deployerWakes = takeReceiptWakesFor(deployerId);
            const teammateWakes = takeReceiptWakesFor(teammateId);
            expect(deployerWakes.length).toBeGreaterThan(0);
            expect(teammateWakes.length).toBeGreaterThan(0);

            for (const body of teammateWakes) await teammateConsumer.deliver(body);
            expect(teammateConsumer.receivedEvents).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    eventId: '@happier/deployment/receipt-invalidated',
                    payload: expect.objectContaining({ environmentId, deploymentId, completion: null }),
                }),
            ]));
            expect(admitCalls).toEqual([]);
            expect(await db.automationRun.count({ where: { automationId: teammateWorkflow.workflow.id } })).toBe(0);

            for (const body of deployerWakes) await deployerConsumer.deliver(body);
            expect(admitCalls).toEqual([deployerId]);
            expect(await db.automationRun.count({ where: { automationId: matching.workflow.id } })).toBe(1);
            expect(await db.automationRun.count({ where: { automationId: other.workflow.id } })).toBe(0);
            expect(await db.automationRun.count({ where: { automationId: teammateWorkflow.workflow.id } })).toBe(0);

            const rollbackArtifact = await artifact('deployment-receipt.v1');
            const rollback = await inTx(tx => createDeploymentInTx(tx, deployerId, {
                serverId, environmentId, targetLinkId: link.id, expectedRevision: environment.revision + 1,
                expectedTargetLinkRevision: link.revision + 1, deploymentId, requestKey: randomUUID(),
                actionOperationId: randomUUID(), approvalProfileId: profileA, ...rollbackArtifact,
            } as never, 'rollback'));
            expect(rollback).toMatchObject({ ok: true, state: 'queued' });
            if (rollback.ok && 'deploymentId' in rollback) {
                const rollbackRow = await db.deployment.findUniqueOrThrow({ where: { id: rollback.deploymentId } });
                expect(projectDeploymentReceiptHeader(rollbackRow)).not.toHaveProperty('approvalProfileId');
            }
        } finally {
            deployerConsumer.subscription?.dispose();
            teammateConsumer.subscription?.dispose();
            wake.mockRestore();
        }
    });
});
