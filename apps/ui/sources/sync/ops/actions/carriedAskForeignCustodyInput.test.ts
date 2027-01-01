import { afterAll, describe, expect, it } from 'vitest';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { computeOpenedTargetActionAskBodyDigestV1 } from '@happier-dev/protocol/approvals/openedTargetActionAskV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';

const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { carriedAskForeignCustodyInput } = await import('./targetActionApprovalReplay');
afterAll(() => network.dispose());

const serverUrl = 'https://built-in-ask.example.test';
const serverIdentityId = 'srv_built_in_ask';
const accountId = 'built-in-requester';
const artifactId = 'built-in-ask-1';

// A built-in Action's Ask (machines.command.run), not a plugin's: the Machine still cannot open this Account's Ask.
function builtInAsk(requesterAccountId: string) {
    const actionId = 'machines.command.run';
    const actionArgs = { command: 'printf carried' };
    return ApprovalRequestV2Schema.parse({
        v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
        summary: 'Run a command.', actionId, actionArgs, requestInputDigest: computeActionInputApprovalDigestV1(actionId, actionArgs),
        executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' }, serverId: serverIdentityId,
            serverIdentityId, accountId: requesterAccountId, actionId, requestId: 'run-req' },
    });
}

describe('a built-in Action\u2019s encrypted Ask on another person\u2019s Machine', () => {
    it.each([
        { asker: 'this Account', carries: true, keyOpens: true },
        { asker: 'another Account', carries: false, keyOpens: true },
        { asker: 'this Account', carries: false, keyOpens: false },
    ] as const)('carries its content key only when $asker requested it (key opens: $keyOpens)', async ({ asker, carries, keyOpens }) => {
        const credentials = {
            token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(31), 'base64url'),
        };
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const dataKey = new Uint8Array(32).fill(47);
        const cipher = new ArtifactEncryption(dataKey);
        const request = builtInAsk(asker === 'this Account' ? accountId : 'another-account');
        const row = {
            id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
            kindHint: null, seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 3, bodyVersion: 5,
            header: await cipher.encryptHeader(buildApprovalRequestArtifactHeaderV1(request)),
            body: await cipher.encryptBody({ body: JSON.stringify(request) }),
            dataEncryptionKey: keyOpens
                ? encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64')
                // Wrapped for someone else's Account key: this Account cannot unwrap it.
                : encodeBase64(await (await createEncryptionFromAuthCredentials({ token: credentials.token,
                    secret: encodeBase64(new Uint8Array(32).fill(77), 'base64url') })).encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64'),
        };
        const connection = await restoreServerAccountForTest({
            serverUrl, serverIdentityId, accountId, credentials,
            request: createSessionReadBatchFetchBoundary(async input => {
                const url = new URL(String(input));
                if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (url.pathname === '/v1/account/encryption/currentness') {
                    return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
                }
                if (url.pathname === `/v1/artifacts/${artifactId}`) return Response.json(row);
                return createEmptyAccountBootstrapHttpResponse(url.pathname, undefined);
            }),
        });
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected a restored Account');
            const account = await captureLazyActionAccountContext(lifetime.scope.serverId);
            const input = { artifactId, decision: 'approve', serverIdentityId, originServerId: serverIdentityId,
                triggerConsent: { kind: 'test-consent' }, narrowedInput: { command: 'printf narrowed' } };

            const carried = await carriedAskForeignCustodyInput(account, artifactId, input, { actionId: request.actionId, input: request.actionArgs })(undefined);

            if (!keyOpens && asker === 'this Account') {
                // Nothing is sent without the key: the person gets the App's typed refusal, not the other Machine's.
                expect(carried).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
                return;
            }
            if (!carries) {
                expect(carried).toBeNull();
                return;
            }
            expect(carried).toMatchObject({ input: { ...input, openedAsk: { dataEncryptionKey: row.dataEncryptionKey,
                headerVersion: 3, bodyVersion: 5, bodySha256: computeOpenedTargetActionAskBodyDigestV1(row.body) } } });
            const { dataKey: carriedKey } = (carried as { input: { openedAsk: { dataKey: string } } }).input.openedAsk;
            expect(decodeBase64(carriedKey, 'base64')).toEqual(dataKey);
            expect(JSON.stringify(carried)).not.toContain(credentials.secret);
        } finally {
            await connection.dispose();
        }
    });
});
