import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { ActionIdSchema, createActionExecutor, createWorkflowAccountRunActionOwner, getActionSpec } from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { prepareMorningDigestScheduleV1, readMorningDigestV1 } from '@happier-dev/protocol/workflows';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createAutomationClaimClient } from '../../../../cli/src/daemon/automation/automationClaimClient';
import { executeClaimedRun } from '../../../../cli/src/daemon/automation/automationRunExecutor';
import { createProductionWorkflowRunCoordinator } from '../../../../cli/src/daemon/workflows/production';
import { buildWorkflowActionContext } from '../../../../cli/src/daemon/workflows/workflowActionContext';
import { createWorkflowRunStorageClient } from '../../../../cli/src/daemon/workflows/workflowRunStorageClient';
import { signPluginInstallationPublisherHeader } from '../../../../cli/src/plugins/installations/publisherProof';
import { createCliAwarenessActionDeps } from '../../../../cli/src/session/actions/cliActionDeps/awareness';
import { createUnavailableActionTransportDeps } from '../../../../cli/src/testkit/actionTransportDeps';
import { installAxiosFastifyAdapter } from '../../../../cli/src/testkit/http/axiosAdapter';
import { createAutomation } from './automationCrudService';
import { admitAutomationRunTx } from './automationRunAdmissionService';
import { decodeAutomationRunCause } from './automationRunCauseCodec';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';

const origin = 'http://morning-digest-home.test';
let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'morning-digest-occurrence-', initAuth: true,
        env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await harness?.close(); });

it('opens the same Morning brief after replaying its scheduled occurrence', async () => {
    const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const keys = tweetnacl.sign.keyPair();
    const identity = { version: 1 as const, installationId: randomUUID(), createdAt: Date.now(),
        publicKey: encodeBase64(keys.publicKey, 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url') };
    const { id: machineId } = await db.machine.create({ data: { id: randomUUID(), accountId, active: true, metadata: '{}',
        installationId: identity.installationId, installationPublicKey: new Uint8Array(keys.publicKey) } });
    const directory = process.cwd();
    const { id: sessionId } = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain',
        metadata: JSON.stringify({ t: 'plain', v: { path: directory, host: 'worker', machineId } }) } });
    const dueAt = new Date(Date.now() + 60_000);
    const schedule = prepareMorningDigestScheduleV1({ project: { machineId, directory }, leads: [sessionId],
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: dueAt.getTime() } } });
    if (schedule.target?.kind !== 'inline') throw new Error('Expected the Morning brief starter');
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const automation = await createAutomation({ accountId, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Morning digest', enabled: true, assignments: [{ machineId }],
        triggers: [{ triggerId, trigger: schedule.trigger }],
        executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'plain', v: {
            inlineDefinition: schedule.target.definition, workspace: { directory }, executionTarget: { kind: 'session' },
            inputs: schedule.inputs,
        } } },
    }) });
    const where = { accountId, automationId: automation.id };
    expect(await db.automationRun.count({ where })).toBe(0);
    vi.setSystemTime(dueAt);
    await expect(runAutomationScheduleWorkerPass({ now: dueAt })).resolves.toMatchObject({ progressed: true, failed: false });
    const scheduledRuns = await db.automationRun.findMany({ where });
    expect(scheduledRuns).toHaveLength(1);
    const run = scheduledRuns[0]!;
    const cause = decodeAutomationRunCause(run);
    expect(cause).toMatchObject({ kind: 'trigger', triggerId, triggerKind: 'schedule',
        evidence: { scheduledFor: dueAt.getTime() } });

    const token = await auth.createToken(accountId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const credentials = { token, encryption: null };
    const serverId = await getOrCreateServerIdentityId();
    await withAuthenticatedTestApp(app => {
        registerAutomationV3Routes(app);
        registerWorkflowRunStorageRoutes(app);
        registerSessionListingRoutes(app);
        registerAccountEncryptionRoutes(app);
    }, async app => {
        const restore = installAxiosFastifyAdapter({ app, origin });
        try {
            await runWithServerHttpBaseUrl(origin, async () => {
                const createPublisherHeader = (request: Omit<Parameters<typeof signPluginInstallationPublisherHeader>[0], 'identity' | 'machineId'>) =>
                    signPluginInstallationPublisherHeader({ ...request, identity, machineId });
                const claimClient = createAutomationClaimClient({ token, createPublisherHeader });
                const storage = createWorkflowRunStorageClient({ token, serverHttpBaseUrl: origin, machineId, createPublisherHeader });
                const claimed = await claimClient.claimRun({ machineId, leaseDurationMs: 30_000, scope: 'workflow' });
                if (claimed.run === null) throw new Error('Expected the scheduled Run to be claimed');
                expect(claimed.run.id).toBe(run.id);
                const encryption = { kind: 'available' as const, witness: claimed.accountCurrentness };
                const workflowContext = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' } as const;
                const readActionContract = async (id: string) =>
                    freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id))));
                const unexpected = async (): Promise<never> => { throw new Error("The Morning brief reads the step's exact Sessions, each checked by the Home for this Account"); };
                const actions = createActionExecutor({ ...createUnavailableActionTransportDeps(),
                    ...createCliAwarenessActionDeps({ credentials, token, serverId }, {
                        isSameActionHomeId: id => id === serverId,
                        resolveServerRequestHeaders: () => ({ authorization: `Bearer ${token}` }),
                        readServerFeaturesSnapshot: async () => undefined,
                    }),
                });
                const coordinate = createProductionWorkflowRunCoordinator({
                    token, accountId, machineId, storage, resolveAccountEncryption: async () => encryption,
                    isAcceptedAuthorizationCurrent: async () => true, resolveControllerContext: async () => workflowContext,
                    resolveMaterializationHost: async ({ workDepth }) => ({
                        effects: { resolveTargetAvailability: async () => true, readActionContract },
                        admitLeaf: async () => ({ ok: true, stamped: { workDepth } }),
                    }),
                    workspaceScm: { realizeWorktree: unexpected, inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
                    prepareAcceptedWorkspaceTarget: async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: {
                        machineId, directory: projectTarget.directory!, checkoutRootPath: projectTarget.directory!,
                    } } }),
                    execution: { credentials, serverId, serverIdentityId: serverId, machineAdmissionTransport: unexpected,
                        resolveExistingSessionConversation: unexpected,
                        detachedRun: { actionExecutor: { execute: unexpected }, buildActionContext: () => workflowContext },
                        action: { executor: actions, buildContext: async execution => ({
                            ...buildWorkflowActionContext(execution), serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
                        }), observeRun: unexpected },
                    },
                });
                await executeClaimedRun({ machineId, claimClient, claimed, heartbeatMs: 5_000, leaseDurationMs: 30_000,
                    resolveAutomationAccountEncryption: async () => encryption, coordinateWorkflowRun: coordinate });

                // Replay the scheduler's retained occurrence through the same admission owner after execution.
                const replay = await inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: automation.id, now: dueAt, cause }));
                expect(replay).toMatchObject({ kind: 'rejoined', run: { id: run.id } });
                expect(await db.automationRun.count({ where })).toBe(1);

                const reader = createWorkflowAccountRunActionOwner({ storage, resolveAccountId: async () => accountId,
                    definitions: { get: unexpected }, resolveEncryption: async () => encryption, normalizeAbsolutePath: path => path,
                    randomBytes, prepareWorkspace: unexpected, resolveMaterializationContext: unexpected,
                });
                const context = { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default' } as const;
                const opened = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(await reader.execute({
                    actionId: 'workflow.run.get', input: { runId: run.id }, context,
                }));
                expect(opened.run).toMatchObject({ id: run.id, state: 'succeeded' });
                const history = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(await reader.execute({
                    actionId: 'workflow.run.invocations.list', input: { runId: run.id, includeContent: true }, context,
                }));
                expect(readMorningDigestV1(opened, history.invocationDetails ?? [])).toMatchObject({
                    runId: run.id, leads: [{ source: { sessionId }, state: { sessionId } }],
                });
            });
        } finally {
            restore();
        }
    }, { authentication: 'real' });
});
