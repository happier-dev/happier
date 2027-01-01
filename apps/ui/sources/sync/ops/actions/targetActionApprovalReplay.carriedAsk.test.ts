import { afterAll, describe, expect, it } from 'vitest';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { computeOpenedTargetActionAskBodyDigestV1 } from '@happier-dev/protocol/approvals/openedTargetActionAskV1';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-database-workbench/manifest';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { activate } from '../../../../../../packages/plugins/database-workbench/src/accountRuntime';

const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { createUiTargetActionApprovalReplay } = await import('./targetActionApprovalReplay');
const { executeOriginalAccountMachineAction } = await import('@/sync/api/externalActionAccountTransport');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
afterAll(() => network.dispose());

const serverUrl = 'https://carried-ask.example.test';
const serverIdentityId = 'srv_carried_ask';
const accountId = 'ask-requester';
const machineId = 'owners-machine';
const artifactId = 'carried-ask-1';

function openAsk(requesterAccountId: string, asked: Partial<Pick<TargetActionApprovalRequestV1, 'qualifiedActionId' | 'input'>> = {}): TargetActionApprovalRequestV1 {
    return TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'cli' }, requestedSurface: 'cli',
        qualifiedActionId: 'happier.machine.services/actions/health/heartbeat/manage',
        input: { operation: 'rotate', idempotencyKey: 'rotate-1' }, secretInputPaths: [],
        sourceCustody: { kind: 'development', registeredRootId: '/plugins/machine-services' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
        replayPlacement: { serverId: serverIdentityId, machineId },
        executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
            serverId: serverIdentityId, serverIdentityId, accountId: requesterAccountId, machineId,
            target: { kind: 'machine', machineId }, actionId: 'action.invoke', requestId: 'rotate-req' },
        summary: 'Rotate heartbeat', ...asked,
    });
}

describe('an encrypted Account deciding its own Ask on another person\u2019s Machine', () => {
    it.each([
        { machine: 'another person\u2019s', asker: 'self', carries: true },
        { machine: 'another person\u2019s', asker: 'self', carries: true, replaced: true },
        { machine: 'another person\u2019s', asker: 'another Account', carries: false },
        { machine: 'its own', asker: 'self', carries: false },
    ] as const)('on $machine Machine, carries the Ask\u2019s content key only for a foreign Machine and an Ask requested by $asker', async ({ machine: placement, asker, carries, ...ask }) => {
        const foreign = placement !== 'its own';
        const credentials = {
            token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(31), 'base64url'),
        };
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const dataKey = new Uint8Array(32).fill(47);
        const cipher = new ArtifactEncryption(dataKey);
        const request = openAsk(asker === 'self' ? accountId : 'another-account');
        // That Machine writes the Ask, so it can change between the two reads of one answer.
        const stored = 'replaced' in ask ? { ...request, input: { operation: 'rotate', idempotencyKey: 'never-read' } } : request;
        const row = {
            id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
            kindHint: null, seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 3, bodyVersion: 5,
            header: await cipher.encryptHeader(buildTargetActionApprovalArtifactHeaderV1(stored)),
            body: await cipher.encryptBody({ body: JSON.stringify(stored) }),
            dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64'),
        };
        const delivered: unknown[] = [];
        const execute = (input: unknown) => {
            delivered.push(input);
            return { status: 'executed' };
        };
        const machine = foreign ? await createExternalActionAccountHttpBoundary({
            serverUrl, serverIdentityId, accountId, machineId,
            custodian: { accountId: 'machine-owner', displayName: 'Owner' }, accessClass: 'full', sessionStart: 'scoped',
            actionId: 'approval.request.decide', tokenEpoch: 0, encryption, requesterInvocation: 'credentials', execute,
        }) : await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId, machineId,
            actionId: 'approval.request.decide', tokenEpoch: 0, encryption, requesterInvocation: 'none', execute });
        let askReads = 0;
        const connection = await restoreServerAccountForTest({
            serverUrl, serverIdentityId, accountId, credentials,
            request: createSessionReadBatchFetchBoundary(async (input, init) => {
                const url = new URL(String(input));
                if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (url.pathname === '/v1/account/encryption/currentness') {
                    return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
                }
                if (url.pathname === `/v1/artifacts/${artifactId}`) {
                    askReads += 1;
                    return Response.json(row);
                }
                return (await machine.handle(url, init)) ?? createEmptyAccountBootstrapHttpResponse(url.pathname, init);
            }),
        });
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected a restored Account');
            const account = await captureLazyActionAccountContext(lifetime.scope.serverId);
            const replay = createUiTargetActionApprovalReplay({ account, read: async () => request,
                update: async () => { throw new Error('The deciding Machine owns this Ask\u2019s transition'); },
                hasLocalInvocation: () => false });

            const narrowedInput = carries ? { text: 'Final answer' } : undefined;
            const result = await replay({ artifactId, decision: 'approve',
                ...(narrowedInput !== undefined ? { narrowedInput } : {}),
                context: { surface: 'ui', authority: 'present_user', actionRequestId: 'decide-1' } });

            if ('replaced' in ask) {
                expect({ result, delivered }).toMatchObject({ result: { ok: false, errorCode: 'approval_stale', effectAttempted: false }, delivered: [] });
                return;
            }
            expect(result).toMatchObject({ ok: true });
            expect(delivered).toHaveLength(1);
            const decided = delivered[0] as Record<string, unknown>;
            expect(decided).toMatchObject({ artifactId, decision: 'approve' });
            if (narrowedInput !== undefined) expect(decided.narrowedInput).toEqual(narrowedInput);
            if (carries) {
                // Exactly this stored row: its own wrapped key, revision and body hash, and nothing of the Account root.
                expect(decided.openedAsk).toEqual({ dataKey: expect.any(String), dataEncryptionKey: row.dataEncryptionKey,
                    headerVersion: 3, bodyVersion: 5, bodySha256: computeOpenedTargetActionAskBodyDigestV1(row.body) });
                const carried = decided.openedAsk as { dataKey: string };
                expect(decodeBase64(carried.dataKey, 'base64')).toEqual(dataKey);
                expect(JSON.stringify(decided)).not.toContain(credentials.secret);
            } else if (foreign) {
                expect(decided).not.toHaveProperty('openedAsk');
            } else {
                // The person's own Machine opens the Ask itself: today's exact input, and no extra read for it.
                expect(decided).toEqual({ artifactId, decision: 'approve', serverIdentityId, originServerId: serverIdentityId });
                expect(askReads).toBe(0);
            }
        } finally {
            await connection.dispose();
        }
    });

    it.each(['pressed', 'approved Ask', 'another plugin'] as const)('sends its own Project along when it opens Databases there (%s)', async way => {
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(new Uint8Array(32).fill(31), 'base64url') };
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const dataKey = new Uint8Array(32).fill(47);
        const cipher = new ArtifactEncryption(dataKey);
        const request = openAsk(accountId, { qualifiedActionId: 'happier.database/actions/targets/list', input: {} });
        const row = { id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
            kindHint: null, seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 3, bodyVersion: 5,
            header: await cipher.encryptHeader(buildTargetActionApprovalArtifactHeaderV1(request)),
            body: await cipher.encryptBody({ body: JSON.stringify(request) }),
            dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64') };
        const projects = createProjectAccountRowCipherV1({ mode: 'e2ee', randomBytes: getRandomBytes,
            material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(31)) },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
        const [here, elsewhere] = [machineId, 'own-machine'].map(id => ({ id: `project-on-${id}`, serverId: serverIdentityId, machineId: id, rootPath: '/project', createdAtMs: 1 }));
        const sent: unknown[] = [];
        const actionId = way === 'approved Ask' ? 'approval.request.decide' as const : 'action.invoke' as const;
        const machine = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId, machineId, actionId, tokenEpoch: 0, encryption,
            custodian: { accountId: 'machine-owner', displayName: 'Owner' }, accessClass: 'full', sessionStart: 'scoped',
            execute: (_input, { invocation }) => { sent.push(invocation.requesterPolicy?.projectRows); return { status: 'executed' }; } });
        const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials,
            request: createSessionReadBatchFetchBoundary(async (input, init) => {
                const url = new URL(String(input));
                if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
                if (url.pathname === `/v1/artifacts/${artifactId}`) return Response.json(row);
                if (url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json({ status: 'listed', coverage: 'complete', rows: [here!, elsewhere!].map(value => {
                    const key = { kind: 'workspace-ref' as const, serverId: serverIdentityId, id: value.id };
                    return { key, revision: 0, content: projects.seal({ key, value }) };
                }) });
                return (await machine.handle(url, init)) ?? createEmptyAccountBootstrapHttpResponse(url.pathname, init);
            }) });
        let installed: Awaited<ReturnType<typeof installPortableAccountPluginReleaseForTest>> | undefined;
        try {
            const account = await captureLazyActionAccountContext(captureActiveServerAccountScopeLifetime()!.scope.serverId);
            // The plugin's own part in the App says which saved rows the list needs: none here.
            installed = await installPortableAccountPluginReleaseForTest({ manifest: PLUGIN_MANIFEST, activate,
                accountLifetime: account.accountOnlyLifetime, publishProjection: true });
            const result = way !== 'approved Ask'
                ? await executeOriginalAccountMachineAction({ account, machineId, actionId: 'action.invoke', requestId: 'press-1', authority: 'present_user',
                    input: { action: { pluginId: way === 'another plugin' ? 'example.notes' : 'happier.database', localId: 'targets/list' }, input: {} } })
                : await createUiTargetActionApprovalReplay({ account, read: async () => request,
                    update: async () => { throw new Error('The deciding Machine owns this Ask\u2019s transition'); }, hasLocalInvocation: () => false,
                })({ artifactId, decision: 'approve', context: { surface: 'ui', authority: 'present_user', actionRequestId: 'decide-1' } });
            // Only the folders on that computer, and nothing about setup steps: reading a list runs none. Another plugin gets neither.
            expect(sent, JSON.stringify(result)).toEqual([way === 'another plugin' ? undefined : { workspaceRefs: [here] }]);
        } finally {
            await installed?.dispose();
            await connection.dispose();
        }
    });
});
