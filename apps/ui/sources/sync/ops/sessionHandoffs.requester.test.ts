import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createSealingLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { HandoffTargetReplacementApprovalV1 } from '@happier-dev/protocol/sessions/control/handoff/handoffTargetReplacementApprovalV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionHttpErrorSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { upsertServerProfile, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { answerOtherComputerSignInForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';

const rawRpc = vi.hoisted(() => vi.fn(async () => ({ ok: true, handoffId: 'moved',
    status: { handoffId: 'moved', status: 'completed', phase: 'finalizing', recoveryActions: [] }, workspace: { kind: 'none' } })));
// The Machine network adapter is the boundary. Account capture, admission framing and codecs run for real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rawRpc }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});
afterEach(() => { resetRuntimeFetch(); rawRpc.mockClear(); });
const { startSessionHandoff } = await import('./sessionHandoffs');

describe('human requester handoff transport', () => {
    // An encrypted Account's keys never go to another person's computer, so its direct move stops here; the App moves such a Session by recap.
    // The receiving computer admits only what Home signed, so a move from the person's own computer to a shared one takes the same road.
    it.each([['plain', 'asks the confirmed question', 'shared source'], ['plain', 'asks about a changed folder', 'shared source'],
        ['plain', 'asks one thing more', 'shared source'], ['plain', 'moves', 'shared source'], ['plain', 'refuses', 'shared source'], ['e2ee', 'moves', 'shared source'], ['plain', 'moves', 'shared target']] as const)('carries the own Session tuple through Home admission for %s when the computer %s on a %s', async (mode, computer, shared) => {
        const homeId = `srv_fx14-${mode}-${computer.replaceAll(' ', '-')}-${shared.replace(' ', '-')}`;
        const ownSource = shared === 'shared target';
        const alice = { accountId: 'alice', displayName: 'Alice' };
        const serverUrl = `https://${homeId}.example.test`;
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
        const profile = await upsertServerProfile({ serverUrl, name: 'Handoff Home' });
        expect(await setServerProfileIdentityForUrl(serverUrl, homeId)).not.toBeNull();
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: profile.id }, { token,
            ...(mode === 'e2ee' ? { secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') } : {}) })).toBe(true);
        const installation = installationKeyPairFixture();
        const installationMlDsa65PublicKey = encodeBase64(installation.publicKey, 'base64url');
        const asks = computer.startsWith('asks');
        const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
        const confirmed: HandoffTargetReplacementApprovalV1 = { v: 1, consequences: ['replace_nonempty_workspace_target'], serverId: homeId,
            machineId: 'target', canonicalRoot: '/target', rootFingerprint: 'a'.repeat(64), operationId: 'human-handoff' };
        const started: unknown[] = [];
        // The other computer's real executor; its boundaries are the look into the target folder and the move itself.
        const otherComputer = createActionExecutor({
            sessionHandoffTargetReplacementApprovalPreflight: async () => ({ type: 'approval_required', approval: {
                ...confirmed, rootFingerprint: (computer === 'asks about a changed folder' ? 'b' : 'a').repeat(64) } }),
            sessionHandoffStart: async request => { started.push(request); return await rawRpc(); },
            ...(computer === 'asks one thing more' ? { buildApprovalPreview: async ({ defaultPreview }) => ({
                ...(defaultPreview as object), teamCredentialSources: [{ name: 'Team key' }] }) } : {}),
        });
        const admissions: unknown[] = [];
        const actions: unknown[] = [];
        const failureCause = { phase: 'rpc.handler', errorClass: 'RpcError', errorCode: 'target_unavailable', httpStatus: null } as const;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            const otherComputerSignIn = answerOtherComputerSignInForTests(url, init, 'bob');
            if (otherComputerSignIn) return otherComputerSignIn;
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(mode === 'e2ee'
                ? await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(7), homeId, accountId: 'bob' }) : createPlainAccountEncryptionCurrentnessFixture());
            // The Action Machine is read by id through the Machine rows reader (a532f4a1e0).
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, id => (
                id === 'source' && ownSource ? { ...createPlainMachineRowFixture({ id, accountId: 'bob' }), accessClass: 'full' as const, installationId: 'source-install', installationMlDsa65PublicKey }
                    : id === 'source' || id === 'target' && ownSource ? { ...createPlainMachineRowFixture({ id, accountId: 'alice' }), accessClass: 'full' as const, installationId: `${id}-install`, installationMlDsa65PublicKey,
                        access: { custodian: alice, role: 'manage', resourceMode: 'plain', accessState: 'ready' } } : null));
            const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
            if (path.includes('/execution-authorization')) {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                admissions.push(request.envelope);
                return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed',
                    installationRecipient: installationRecipientAnswerFixture({ publicKey: decodeBase64(installationMlDsa65PublicKey, 'base64url') }, 'source-install'), binding: {
                    serverIdentityId: homeId, accountId: 'bob', accountEncryptionMode: mode,
                    authentication: { kind: 'account', tokenEpoch: 1 }, machineId: 'source', custodianAccountId: ownSource ? 'bob' : 'alice',
                    installationId: 'source-install', actionId: 'session.handoff', requestId: request.envelope.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope), target: request.envelope.target,
                    ...(request.envelope.v === 2 && request.envelope.machineRuntimeDemand ? { machineRuntimeDemand: request.envelope.machineRuntimeDemand } : {}),
                    handoffAdmission: { ...request.envelope.handoffAdmission, sourceInstallationId: 'source-install', targetInstallationId: 'target-install' },
                } }));
            }
            if (path === '/v1/actions/session.handoff') {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                actions.push(request);
                if (asks) {
                    if (!('input' in request.envelope)) throw new Error('Expected a readable hand-off request');
                    const invocation = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                        purpose: { kind: 'external_action' }, machineId: 'source', installationId: 'source-install', serverIdentityId: homeId,
                        installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true })?.invocation
                        // The receiving computer reads a request without one as the person's own press.
                        ?? { surface: 'ui' as const, authority: 'present_user' as const, caller: { kind: 'host' as const }, presentUserConfirmation: undefined };
                    const execution = await otherComputer.execute('session.handoff', request.envelope.input, {
                        surface: invocation.surface, authority: invocation.authority, actionCaller: invocation.caller, serverId: homeId,
                        runtimeAccountId: 'bob', actionRequestId: request.envelope.requestId, externalActionTarget: request.envelope.target,
                        ...(invocation.presentUserConfirmation ? { presentUserConfirmation: invocation.presentUserConfirmation } : {}) });
                    return Response.json({ v: 1, actionId: 'session.handoff', requestId: request.envelope.requestId, execution });
                }
                if (computer === 'refuses') return Response.json(ExternalActionHttpErrorSchema.parse({ error: 'invalid_request',
                    code: 'target_unavailable', requestId: request.envelope.requestId, failureCause }), { status: 409 });
                return Response.json({ v: 1, actionId: 'session.handoff', requestId: request.envelope.requestId,
                    execution: { ok: true, result: { handoffId: 'moved', status: { handoffId: 'moved', status: 'completed',
                        phase: 'finalizing', recoveryActions: [] }, workspace: { kind: 'none' } } } });
            }
            throw new Error(`Unexpected boundary: ${path}`);
        });
        const result = await startSessionHandoff({ sessionId: 'bob-session', sourceMachineId: 'source',
            targetMachineId: 'target', serverId: profile.id, actionRequestId: 'human-handoff',
            ...(asks ? { targetPath: '/target', handoffTargetReplacementApproval: confirmed, workspaceAction: { kind: 'copy_once',
                contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } } } : {}) });
        if (asks) {
            // The person answered this question a moment ago here; any other one is not answered for them.
            const same = computer === 'asks the confirmed question';
            expect(result, JSON.stringify(result)).toMatchObject(same ? { ok: true, result: { handoffId: 'moved' } }
                : { ok: false, errorCode: 'action_interactive_review_required' });
            expect(actions).toHaveLength(same ? 2 : 1);
            expect(started).toEqual(same ? [expect.objectContaining({ handoffTargetReplacementApproval: confirmed })] : []);
            return;
        }
        expect(admissions, JSON.stringify(result)).toHaveLength(1);
        expect(admissions[0]).toMatchObject({ handoffAdmission: {
            sessionId: 'bob-session', sourceMachineId: 'source', targetMachineId: 'target' } });
        expect(rawRpc).not.toHaveBeenCalled();
        if (mode === 'e2ee') {
            expect(result).toMatchObject({ ok: false, errorCode: 'pq_account_foreign_machine', effectAttempted: false });
            expect(actions).toEqual([]);
            return;
        }
        expect(actions, JSON.stringify(result)).toHaveLength(1);
        expect(actions[0]).toMatchObject({ executionAuthorization: { token: 'home-signed', binding: {
            accountId: 'bob', custodianAccountId: ownSource ? 'bob' : 'alice', installationId: 'source-install' } } });
        expect(result).toMatchObject(computer === 'moves' ? { ok: true, result: { handoffId: 'moved' } }
            : { ok: false, errorCode: 'target_unavailable', failureCause, requestId: 'human-handoff', effectAttempted: false });
    });
});
