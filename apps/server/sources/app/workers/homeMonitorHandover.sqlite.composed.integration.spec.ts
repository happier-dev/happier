import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { ActionIdSchema, createActionExecutor, getActionSpec, type ActionExecuteResult } from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { AutomationDefinitionCreateRequestSchema, HomeMonitorPlacementSetInputV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { registerPluginWebhookIngressRoute } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createAutomation } from '@/app/automations/automationCrudService';
import { deriveAccountEncryptionMigrationKeyFingerprints } from '@/app/encryption/accountEncryptionTransition';
import { createPluginWebhookEndpointActionsV1 } from '@/app/plugins/webhooks/endpointActions';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createAutomationClaimClient } from '../../../../cli/src/daemon/automation/automationClaimClient';
import { executeClaimedRun } from '../../../../cli/src/daemon/automation/automationRunExecutor';
import { createProductionWorkflowRunCoordinator } from '../../../../cli/src/daemon/workflows/production';
import { createWorkflowRunStorageClient } from '../../../../cli/src/daemon/workflows/workflowRunStorageClient';
import { signPluginInstallationPublisherHeader } from '../../../../cli/src/plugins/installations/publisherProof';
import { createUnavailableActionTransportDeps } from '../../../../cli/src/testkit/actionTransportDeps';
import { installAxiosFastifyAdapter } from '../../../../cli/src/testkit/http/axiosAdapter';
import { setHomeMonitor } from './homeMonitorPlacement';
import { startHomeMonitorWorker } from './homeMonitorWorker';

const FEATURES = { HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' };
const ORIGIN = 'http://check-home.test';
let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'home-check-handover-', initAuth: true,
        env: { ...FEATURES, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_PUBLIC_SERVER_URL: 'https://happier.example' } });
}, 120_000);
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await harness?.close(); });

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } };
const NOTIFY = { definition: { version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
    input: { message: { kind: 'literal', value: 'The check failed' } } }] }, executionTarget: { kind: 'session' } };
const INVESTIGATE = { definition: { version: 1, defaults: { agentTarget, conversation: { kind: 'fresh' } }, blocks: [{ kind: 'step',
    id: 'investigate', document: { text: 'Find out why the check failed', references: [], attachments: [] }, input: [],
    result: { kind: 'text' } }] }, executionTarget: { kind: 'detached_run' } };

/** What the Home writes when a check fails is taken by the person's computer, whose first step then runs. */
it.each([
    ['heartbeat', 'plain', NOTIFY, 'notifications.notify_me'],
    ['http', 'plain', NOTIFY, 'notifications.notify_me'],
    ['http', 'plain', INVESTIGATE, 'execution.run.start'],
    ['heartbeat', 'e2ee', NOTIFY, 'notifications.notify_me'],
    ['http', 'e2ee', INVESTIGATE, 'execution.run.start'],
] as const)('runs what a failed %s check starts on a computer (%s Account)', async (kind, mode, onFailure, firstAction) => {
    const machineKey = randomBytes(32);
    const recoverySecret = tweetnacl.randomBytes(32);
    const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'dataKey', machineKey, contentRoot: deriveAccountContentRootV2(recoverySecret) }, dataKeyPublicKey: contentPublicKey });
    const { id: accountId } = await db.account.create({ data: mode === 'plain' ? { publicKey: randomUUID(), encryptionMode: mode }
        : { encryptionMode: mode, ...createSignedAccountContentBinding(contentPublicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) } });
    if (mode === 'e2ee') await enrollE2eeFixtureAccount(accountId, recoverySecret);
    const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: account.accountScopedWriteV2At?.getTime() ?? null });
    const keys = installationKeyPairFixture();
    const identity = { version: 1 as const, installationId: randomUUID(), createdAt: Date.now(),
        publicKey: encodeBase64(keys.secretKey.slice(32), 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url') };
    const { id: machineId } = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, active: true, metadata: '{}',
        installationId: identity.installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
    const workflow = { inlineDefinition: onFailure.definition, workspace: { directory: process.cwd() },
        executionTarget: onFailure.executionTarget };
    const automation = await createAutomation({ accountId: account.id, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: randomUUID(), name: 'Nightly backup', enabled: true,
        executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: mode === 'plain' ? { t: 'plain', v: workflow }
            : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'automation_template_payload', material: material.material, payload: workflow,
                randomBytes, writePolicy }) } },
        assignments: [{ machineId }], triggers: [],
    }) });

    // The Home's clock only moves with the checks it runs.
    let now = Date.now();
    vi.setSystemTime(now);
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    expect(await setHomeMonitor({ accountId: account.id, now: new Date(now), input: HomeMonitorPlacementSetInputV1Schema.parse({
        placement: 'server', automationId: automation.id, triggerId, expectedRevision: null, definition: { kind,
            target: kind === 'heartbeat' ? { graceMs: 0 } : { endpoint: 'https://example.com/health', expectStatus: 200 },
            intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 } }) })).toMatchObject({ ok: true });

    const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    await withAuthenticatedTestApp(app => {
        registerAutomationV3Routes(app);
        registerWorkflowRunStorageRoutes(app);
        registerPluginWebhookIngressRoute(app as never, { env: FEATURES, distributedAdmission: null });
    }, async app => {
        const restore = installAxiosFastifyAdapter({ app, origin: ORIGIN });
        const timers = new Map<number, () => void>();
        let httpStatus = 200;
        const worker = startHomeMonitorWorker({ now: () => now, http: async () => httpStatus, arm: (at, wake) => {
            timers.set(at, wake);
            return () => { timers.delete(at); };
        } });
        const advance = async () => {
            now += 60_000;
            vi.setSystemTime(now);
            for (const [at, wake] of [...timers]) if (at <= now) { timers.delete(at); wake(); }
            await worker.settled();
        };
        try {
            await worker.settled();
            if (kind === 'heartbeat') {
                const { definitionEnvelope } = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
                const { webhookEndpointId } = JSON.parse(definitionEnvelope!).definition.target;
                const { publicUrl } = await createPluginWebhookEndpointActionsV1().read({ accountId: account.id, input: { webhookEndpointId } });
                expect((await app.inject({ method: 'POST', url: new URL(publicUrl).pathname })).statusCode).toBe(202);
            }
            await advance();
            expect(await db.automationRun.count({ where: { accountId: account.id } })).toBe(0);
            httpStatus = 500;
            for (let check = 0; check < 3; check++) await advance();
            const run = await db.automationRun.findFirstOrThrow({ where: { accountId: account.id } });

            const createPublisherHeader = (request: Omit<Parameters<typeof signPluginInstallationPublisherHeader>[0], 'identity' | 'machineId'>) =>
                signPluginInstallationPublisherHeader({ ...request, identity, machineId });
            const claimClient = runWithServerHttpBaseUrl(ORIGIN, () => createAutomationClaimClient({ token, createPublisherHeader }));
            const storage = createWorkflowRunStorageClient({ token, serverHttpBaseUrl: ORIGIN, machineId, createPublisherHeader });
            const claimed = await claimClient.claimRun({ machineId, leaseDurationMs: 30_000 });
            if (claimed.run === null) throw new Error('Expected the computer to take the Run');
            expect(claimed.run.id).toBe(run.id);
            const encryption = mode === 'plain' ? { kind: 'available' as const, witness: { mode, version: account.seq, contentKeyFingerprint: null } }
                : { kind: 'available' as const, writePolicy, material, witness: { mode, version: account.seq,
                    contentKeyFingerprint: deriveAccountEncryptionMigrationKeyFingerprints(account).contentKeyFingerprint! } };
            // The Actions the steps call act outside this computer's Workflow owner: they are recorded, never carried out.
            const started: string[] = [];
            const actions = { execute: async (actionId: string): Promise<ActionExecuteResult> => {
                started.push(actionId);
                return { ok: false, errorCode: 'recorded_only', error: 'recorded only' };
            } };
            const notifications = createActionExecutor({ ...createUnavailableActionTransportDeps(), notificationsNotifyMe: async () => {
                started.push('notifications.notify_me');
                return { ok: false, errorCode: 'recorded_only', error: 'recorded only' };
            } });
            const unexpected = async (): Promise<never> => { throw new Error('No Session belongs to this Run'); };
            const context = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' } as const;
            const coordinate = createProductionWorkflowRunCoordinator({ token, accountId: account.id, machineId, storage,
                resolveAccountEncryption: async () => encryption, isAcceptedAuthorizationCurrent: async () => true,
                resolveControllerContext: async () => context,
                resolveMaterializationHost: async () => ({ effects: { resolveTargetAvailability: async () => true,
                    readActionContract: async id =>
                        freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) }, admitLeaf: async () => ({ ok: true }) }) as never,
                workspaceScm: { realizeWorktree: unexpected, inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
                prepareAcceptedWorkspaceTarget: async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: {
                    machineId, directory: projectTarget.directory!, checkoutRootPath: projectTarget.directory! } } }),
                execution: { credentials: { token, encryption: null }, serverId: 'home', machineAdmissionTransport: unexpected,
                    resolveExistingSessionConversation: unexpected,
                    detachedRun: { actionExecutor: actions, buildActionContext: () => context },
                    action: { executor: notifications, buildContext: async () => context, observeRun: unexpected } } });
            const results: unknown[] = [];
            await executeClaimedRun({ machineId, claimClient, claimed, heartbeatMs: 5_000, leaseDurationMs: 30_000,
                resolveAutomationAccountEncryption: async () => encryption,
                coordinateWorkflowRun: async claim => {
                    const result = await coordinate(claim);
                    results.push(result);
                    return result;
                } });
            const settled = await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { errorCode: true } });
            expect(started, JSON.stringify({ results, settled })).toContain(firstAction);
        } finally {
            await worker.stop();
            restore();
        }
    }, { authentication: 'real' });
}, 60_000);
