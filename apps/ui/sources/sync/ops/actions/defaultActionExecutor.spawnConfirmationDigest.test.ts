import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openExternalActionRequesterAccountContextV1, type ExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import {
    ExternalActionExecutionAuthorizationRequestV1Schema,
    ExternalActionExecutionAuthorizationV1Schema,
    computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol/actions';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { admitPresentUserConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { buildManualSessionCreationKey } from './sessionSpawnNewAction';
import { createDefaultActionExecutor } from './defaultActionExecutor';

installApprovalCommonModuleMocks();

afterEach(() => {
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
    vi.restoreAllMocks();
});

describe('confirmed session.spawn_new presentUserConfirmation.inputDigest', () => {
    it('binds inputDigest to the exact Home-projected wire input when local profile serverId differs from serverIdentityId', async () => {
        const homeId = 'srv_home_identity_spawn_confirm';
        const target = await upsertServerProfile({ serverUrl: 'https://spawn-confirm-digest.test' });
        await setServerProfileIdentityForUrl(target.serverUrl, homeId);
        // Local profile id must differ from serverIdentityId to exercise Home projection.
        expect(target.id).not.toBe(homeId);

        const installation = installationKeyPairFixture();
        const machineId = 'machine-spawn-confirm';
        const accountId = 'spawn-owner';
        const custodian = { accountId, displayName: 'Spawn Owner' };
        const token = createAccountTokenForTests(accountId, { currentAccount: true });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });

        const machineRow = {
            ...createPlainMachineRowFixture({ id: machineId, accountId }),
            installationId: 'inst-spawn-confirm',
            installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            access: { custodian, role: 'manage' as const, resourceMode: 'plain' as const, accessState: 'ready' as const },
        };

        let sealedWireInput: unknown;
        let capturedConfirmation: ExternalActionRequesterInvocationV1['presentUserConfirmation'];
        let capturedAuthorization: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
        let capturedRequestId: string | undefined;

        setRuntimeFetch(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            expect(url.origin).toBe(target.serverUrl);
            if (url.pathname === '/v1/auth/ping' || url.pathname === '/health') return Response.json({ ok: true });
            if (url.pathname === '/v1/features') return Response.json({ features: {}, capabilities: {} });
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (url.pathname === '/v1/machines') return Response.json([machineRow]);
            if (url.pathname === '/v1/machines/managed/actions/list') return Response.json({ machines: [] });
            if (url.pathname === '/v1/machines/read-batch') {
                return createMachineReadBatchResponseFixture(init?.body, id => id === machineId ? machineRow : null);
            }
            if (url.pathname === `/v1/machines/${machineId}/access`) {
                return Response.json({
                    machineId,
                    custodian,
                    access: { custodian, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
                    canManage: true,
                    grants: [],
                    ownDirectGrant: true,
                    ownAccessSources: [],
                });
            }
            if (url.pathname === '/v1/actions/session.spawn_new/execution-authorization') {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                capturedAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
                    v: 1,
                    token: 'home-root',
                    installationRecipient: installationRecipientAnswerFixture(installation, 'inst-spawn-confirm'), binding: {
                        accountId,
                        authentication: { kind: 'account', tokenEpoch: 0 },
                        custodianAccountId: accountId,
                        serverIdentityId: homeId,
                        machineId,
                        installationId: 'inst-spawn-confirm',
                        accountEncryptionMode: 'plain',
                        actionId: 'session.spawn_new',
                        requestId: request.envelope.requestId,
                        target: request.envelope.target,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                    },
                });
                return Response.json(capturedAuthorization);
            }
            if (url.pathname === '/v1/actions/session.spawn_new') {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (request.envelope.v !== 1) throw new Error('Expected plain envelope');
                const opened = openExternalActionRequesterAccountContextV1({
                    authorization: request.executionAuthorization,
                    purpose: { kind: 'external_action' },
                    machineId,
                    installationId: 'inst-spawn-confirm',
                    serverIdentityId: homeId,
                    installationXWing: installationXWingFixture(installation.secretKey),
                    includeInvocation: true,
                });
                sealedWireInput = request.envelope.input;
                capturedConfirmation = opened?.invocation?.presentUserConfirmation;
                capturedRequestId = request.envelope.requestId;
                return Response.json({
                    v: 1,
                    actionId: 'session.spawn_new',
                    requestId: request.envelope.requestId,
                    execution: {
                        ok: true,
                        result: {
                            type: 'success',
                            disposition: 'created',
                            sessionId: 'created-session-1',
                            executionTarget: { serverId: homeId, machineId },
                            organizationPlacement: { sectionId: null, tagIds: [] },
                            initialInput: { status: 'notRequested' },
                        },
                    },
                });
            }
            throw new Error(`Unexpected fetch path: ${url.pathname}`);
        });

        const spawnInput = {
            executionTarget: { serverId: target.id, machineId },
            directory: { kind: 'path' as const, path: '/workspace/project' },
            agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            sessionPlacement: {
                kind: 'machine' as const,
                target: { serverId: target.id, machineId },
            },
            // Authoring-only field stripped before wire dispatch.
            modelSelectionInput: { modelId: 'gpt-5', updatedAt: 10 },
            creationKey: buildManualSessionCreationKey('spawn-confirm-digest-attempt'),
        };

        const result = await createDefaultActionExecutor().executeConfirmed('session.spawn_new', spawnInput, {
            surface: 'ui',
            authority: 'present_user',
            actionCaller: { kind: 'host' },
            serverId: target.id,
            expectedAccountId: accountId,
            actionRequestId: 'req-spawn-confirm-1',
        });

        expect(result).toMatchObject({ ok: true });
        expect(sealedWireInput).toMatchObject({
            executionTarget: { serverId: homeId, machineId },
            sessionPlacement: { kind: 'machine', target: { serverId: homeId, machineId } },
        });
        expect((sealedWireInput as Record<string, unknown>).modelSelectionInput).toBeUndefined();
        expect(capturedConfirmation).toBeDefined();

        const expectedDigest = computeActionInputApprovalDigestV1('session.spawn_new', sealedWireInput);
        expect(capturedConfirmation!.inputDigest).toBe(expectedDigest);

        // Daemon admission accepts the exact sealed wire input.
        const daemonContext = {
            surface: 'ui' as const,
            authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const },
            runtimeAccountId: accountId,
            serverId: homeId,
            serverIdentityId: homeId,
            actionRequestId: capturedRequestId,
            externalActionTarget: { kind: 'machine' as const, machineId },
            externalActionExecutionAuthorization: capturedAuthorization,
            presentUserConfirmation: { ...capturedConfirmation! },
        };
        expect(admitPresentUserConfirmationV1('session.spawn_new', sealedWireInput, daemonContext)).not.toBeNull();

        // Daemon admission still refuses a tampered wire input.
        const tamperedInput = {
            ...(sealedWireInput as Record<string, unknown>),
            directory: { kind: 'path', path: '/tampered/path' },
        };
        expect(admitPresentUserConfirmationV1('session.spawn_new', tamperedInput, {
            ...daemonContext,
            presentUserConfirmation: { ...capturedConfirmation! },
        })).toBeNull();
    });
});
