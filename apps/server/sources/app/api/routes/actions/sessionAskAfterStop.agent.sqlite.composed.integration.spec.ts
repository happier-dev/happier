import { installationXWingPublicKeyFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import nacl from 'tweetnacl';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, SessionAgentSpawnPolicyV1Schema } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '../account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '../account/registerAccountSettingsRoutes';
import { artifactsRoutes } from '../artifacts/artifactsRoutes';
import { registerAutomationActionIndexRoutes } from '../automations/registerAutomationActionIndexRoutes';
import { registerSessionListingRoutes } from '../session/registerSessionListingRoutes';
import { registerSessionOrganizationRoutes } from '../session/registerSessionOrganizationRoutes';
import { featuresRoutes } from '../features/featuresRoutes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { fetchAccountProfile } from '../../../../../../cli/src/api/accountProfile';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { prepareExternalActionRequesterAccountAuthorization, verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '../../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { admitRequesterAccountActionContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { createCliApprovalsArtifactStore } from '../../../../../../cli/src/session/actions/approvals/artifactStore';
import { createCliActionDeps } from '../../../../../../cli/src/session/actions/createCliActionDeps';
import { createUnavailableActionTransportDeps } from '../../../../../../cli/src/testkit/actionTransportDeps';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const actionId = 'session.attention.set';

describe('an Agent\'s Ask that its Session does not outlive', () => {
    it.each([
        ['still runs', 'runs once'],
        ['has stopped', 'runs once'],
        ['was deleted', 'is refused'],
    ] as const)('when the Session %s, the person\'s Approve %s', async (session, outcome) => {
        const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-ask-after-stop-', initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableErrorHandlers(app);
        let running = true;
        try {
            const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
            const accountId = account.id;
            const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(41));
            const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId,
                metadata: encodePlainMachineStoredContent({ host: 'ask-host', platform: 'linux', happyCliVersion: 'test' }),
                metadataVersion: 1, daemonStateVersion: 0, installationId: crypto.randomUUID(),
                installationPublicKey: keys.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
            const installationId = machine.installationId!;
            const [asker, other] = await Promise.all([0, 1].map(() => db.session.create({ data: { accountId, tag: crypto.randomUUID(),
                metadata: '{}', encryptionMode: 'plain', active: true, lastActiveAt: new Date() } })));
            await db.accessKey.create({ data: { accountId, machineId: machine.id, sessionId: asker!.id, data: 'source' } });
            const token = await auth.createToken(accountId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const homeId = await getOrCreateServerIdentityId();
            const serverId = 'ask-local-profile';
            // The Agent's process is the boundary: Home sees its publisher, the daemon its tracked Session.
            app.decorate('resolveCurrentSessionMachine', async ({ sessionId }: Readonly<{ sessionId: string }>) =>
                running && sessionId === asker!.id ? machine.id : null);
            enableAuthentication(app);
            registerExternalActionRoutes(app, { dispatch: async () => ({ kind: 'placement_error', code: 'target_unavailable' }) });
            registerAccountEncryptionRoutes(app);
            registerAccountProfileRoute(app);
            registerAccountSettingsRoutes(app);
            artifactsRoutes(app);
            registerAutomationActionIndexRoutes(app);
            registerSessionListingRoutes(app);
            registerSessionOrganizationRoutes(app);
            featuresRoutes(app);
            const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                const credentials = { token, encryption: null };
                const target = { kind: 'machine' as const, machineId: machine.id };
                const input = { sessionIds: [other!.id], standing: false };
                const origin = SessionActionRpcOriginV1Schema.parse({ v: 1, requestId: crypto.randomUUID(), sourceTurnId: 'asking-turn',
                    callerPermissionMode: 'default', caller: { kind: 'session', sessionId: asker!.id, starterDepth: 0, turnDepth: 0 } });
                const authorization = await prepareExternalActionRequesterAccountAuthorization({ actionId, input,
                    requestId: origin.requestId, target, machineId: machine.id, sourceMachineId: machine.id, accountId,
                    accountEncryptionMode: 'plain', tokenEpochHint: account.tokenEpoch, token, serverId, serverIdentityId: homeId,
                    serverHttpBaseUrl, installationId, privateKey: keys.secretKey, sessionActionOrigin: origin, isCurrent: async () => true });
                if (!authorization) throw new Error('Expected the running Session\'s signed Action');
                const reasons: string[] = [];
                const current = createDaemonApprovalExecutionOriginCurrentness({ accountId, machineId: machine.id, serverId,
                    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: machine.id, serverIdentityId: homeId }),
                    resolveTarget: createDaemonExternalActionTargetResolver({ credentials, serverApiUrl: serverHttpBaseUrl }),
                    isAccountCurrent: async () => (await fetchAccountProfile({ token })).id === accountId,
                    listAccountApiTokens: async () => ({ tokens: [] }), externalActionMachinePublicKey: keys.publicKey,
                    isSessionCallerCurrent: async ({ caller }) => running && caller.sessionId === asker!.id,
                    resolveCurrentPermissionMode: async () => 'default',
                    resolveCurrentSessionAgentSpawnPolicyV1: async () => SessionAgentSpawnPolicyV1Schema.parse({}),
                    verifyExternalExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
                        privateKey: keys.secretKey, installationId, serverHttpBaseUrl }),
                });
                const artifacts = createCliApprovalsArtifactStore({ credentials, serverId });
                const { actionAutomations, sessionAttentionSet } = createCliActionDeps({ token, credentials,
                    sessionId: 'cli-global', mode: 'plain', ctx: null, serverId, serverIdentityId: homeId, serverHttpBaseUrl,
                    runtimeActionMachineId: machine.id, externalActionMachineRequestPrivateKey: keys.secretKey,
                    externalActionMachineInstallationId: installationId });
                let effects = 0;
                const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...artifacts, actionAutomations,
                    isApprovalExecutionOriginCurrent: args => current({ ...args, reportStale: (reason, cause) => {
                        reasons.push(reason); args.reportStale?.(reason, cause); } }),
                    prepareApprovalExecutionAuthorization: async ({ authorization: retained }) => {
                        const requester = await admitRequesterAccountActionContext({ authorization: retained, credentials,
                            serverId, serverIdentityId: homeId, serverHttpBaseUrl, isCurrent: async () => true });
                        return requester ? { authorization: requester.authorization, dispose: requester.dispose } : null;
                    },
                    sessionAttentionSet: async args => { effects++; return await sessionAttentionSet!(args); },
                });
                const ask = await executor.execute(actionId, input, { surface: 'agent', authority: 'account_automation',
                    actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }),
                    serverId, serverIdentityId: homeId, runtimeAccountId: accountId, defaultSessionId: asker!.id,
                    defaultSessionMachineId: machine.id, actionCaller: origin.caller, actionRequestId: origin.requestId,
                    callerPermissionMode: origin.callerPermissionMode, externalActionTarget: target,
                    sessionInputSource: { sourceSessionId: asker!.id, sourceTurnId: origin.sourceTurnId, via: 'action' },
                    externalActionExecutionAuthorization: authorization,
                    signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ ...args,
                        authorizationToken: args.authorization.token, privateKey: keys.secretKey }) });
                expect(ask, JSON.stringify(ask)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                const artifactId = (await artifacts.approvalsList({ serverId })).items[0]?.artifactId;
                if (!artifactId) throw new Error('Expected the stored Ask');

                if (session !== 'still runs') running = false;
                if (session === 'was deleted') {
                    await db.accessKey.deleteMany({ where: { sessionId: asker!.id } });
                    await db.session.delete({ where: { id: asker!.id } });
                }

                const approve = () => executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId,
                    serverIdentityId: homeId, runtimeAccountId: accountId });
                const decided = await approve();
                const stored = ApprovalRequestV2Schema.parse(await artifacts.approvalsGet({ artifactId, serverId }));
                const seen = JSON.stringify({ decided, status: stored.status, execution: stored.execution, reasons });
                const standing = () => db.sessionAttentionStanding.count({ where: { accountId, sessionId: other!.id } });
                if (outcome === 'is refused') {
                    expect(reasons, seen).toEqual(['session_changed']);
                    expect(stored, seen).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: 'approval_stale', effectAttempted: false } });
                    expect([effects, await standing()]).toEqual([0, 0]);
                    return;
                }
                expect(stored, seen).toMatchObject({ status: 'executed', execution: { ok: true } });
                expect([effects, await standing()]).toEqual([1, 1]);
                await approve();
                expect([effects, await standing()]).toEqual([1, 1]);
            });
        } finally { await app.close(); await harness.close(); }
    }, 300_000);
});
