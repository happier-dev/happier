import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { PrivateActionInputContinuationV1Schema, type PrivateSecretChoiceV1 } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { encodeBase64 } from '@/encryption/base64';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';

const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { continueConfidentialActionInputs } = await import('./confidentialSecretContinuation');
afterAll(() => network.dispose());

const serverUrl = 'https://guest-secret.example.test';
const serverIdentityId = 'srv_guest_secret';
const accountId = 'secret-guest';
const machineId = 'owners-machine';
const artifactId = 'asked-secret';
const typed = 'guest-typed-secret';
const saved = 'guest-saved-secret';
const savedRef = 'happier:shared-secret:v1:selected';
const once = (): PrivateSecretChoiceV1 => ({ kind: 'once', value: typed });
const fromSaved = (): PrivateSecretChoiceV1 => ({ kind: 'saved', ref: savedRef, fingerprint: 'f', revision: 1 });

/** The guest's Agent on somebody else's computer waits for this secret; everything of the App runs for real up to HTTP. */
async function answer(input: Readonly<{ mode: 'plain' | 'e2ee'; choice: PrivateSecretChoiceV1; savedIs?: 'owner' | 'recipient' }>) {
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        ...(input.mode === 'e2ee' ? { secret: encodeBase64(new Uint8Array(32).fill(31), 'base64url') } : {}) };
    const encrypted = input.mode === 'e2ee';
    const encryption = encrypted ? await createEncryptionFromAuthCredentials(credentials) : undefined;
    const request = { purpose: 'Deploy', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } };
    const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'session_agent', sessionId: 'guests-session' }, requestedSurface: 'agent',
        actionId: SECRET_REQUEST_ACTION_ID_V1, actionArgs: request,
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'session', sessionId: 'guests-session', starterDepth: 0, turnDepth: 0 },
            serverId: serverIdentityId, serverIdentityId, accountId, machineId, sessionId: 'guests-session',
            target: { kind: 'machine', machineId }, actionId: SECRET_REQUEST_ACTION_ID_V1, requestId: 'asked-1' },
        summary: 'Deploy' });
    const dataKey = new Uint8Array(32).fill(47);
    const cipher = new ArtifactEncryption(dataKey);
    const row = encryption && { id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
        kindHint: null, seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 3, bodyVersion: 5,
        header: await cipher.encryptHeader(buildApprovalRequestArtifactHeaderV1(approval)),
        body: await cipher.encryptBody({ body: JSON.stringify(approval) }),
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64') };
    const delivered: { input: unknown; secretAnswer: unknown }[] = [];
    const sent: string[] = [];
    const machine = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId, machineId,
        custodian: { accountId: 'machine-owner', displayName: 'Owner' }, accessClass: 'full', sessionStart: 'scoped',
        actionId: 'approval.request.decide', tokenEpoch: 0, ...(encryption ? { encryption } : {}), requesterInvocation: 'credentials',
        execute: (decision, context) => {
            delivered.push({ input: decision, secretAnswer: context.secretAnswer });
            return { kind: 'delivered', variable: 'API_TOKEN', locator: '/run/API_TOKEN' };
        } });
    const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials,
        request: createSessionReadBatchFetchBoundary(async (target, init) => {
            const url = new URL(String(target));
            sent.push(`${url.pathname} ${typeof init?.body === 'string' ? init.body : ''}`);
            if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: input.mode, updatedAt: 1 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(encrypted
                ? createAccountEncryptionCurrentnessFixtureForCredentials(credentials) : createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === `/v1/artifacts/${artifactId}` && row) return Response.json(row);
            if (url.pathname === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: [{
                resourceId: 'selected', encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'Selected', kind: 'token', value: saved } },
                entry: { ref: savedRef, source: 'shared_resource', relationship: input.savedIs ?? 'owner', name: 'Selected', kind: 'token',
                    encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] });
            return (await machine.handle(url, init)) ?? createEmptyAccountBootstrapHttpResponse(url.pathname, init);
        }) });
    onTestFinished(() => connection.dispose());
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected a restored Account');
    const continuation = PrivateActionInputContinuationV1Schema.parse({ v: 1, kind: 'action_inputs', artifactId, requestId: 'asked-1',
        actionId: SECRET_REQUEST_ACTION_ID_V1, request, serverId: lifetime.scope.serverId, machineId, accountEncryptionMode: input.mode,
        choices: [{ path: 'value', choice: input.choice }] });
    const result = await continueConfidentialActionInputs({ continuation, scope: lifetime.scope,
        expectedServerIdentityId: serverIdentityId, isCurrent: () => true });
    return { result, delivered, sent, continuation };
}

describe('answering the secret this person\u2019s Agent asked for on another person\u2019s computer', () => {
    it.each([
        { mode: 'e2ee', label: 'typed value', choice: once(), value: typed },
        { mode: 'plain', label: 'typed value', choice: once(), value: typed },
        { mode: 'plain', label: 'own saved secret', choice: fromSaved(), value: saved },
    ] as const)('sends the $label of a $mode Account sealed beside its signed approval, and only the value', async ({ mode, choice, value }) => {
        const { result, delivered, sent, continuation } = await answer({ mode, choice: { ...choice } });

        expect(result.execution).toEqual({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN', locator: '/run/API_TOKEN' } });
        expect(delivered).toEqual([{ input: expect.objectContaining({ artifactId, decision: 'approve' }), secretAnswer: { value } }]);
        // Neither the computer's Action input, nor anything Home sees, nor the result holds the value; no saved reference goes along.
        expect(JSON.stringify([delivered[0]!.input, sent, result])).not.toContain(value);
        expect(JSON.stringify(delivered)).not.toContain(savedRef);
        expect(continuation.choices[0]!.choice).toEqual(choice.kind === 'once' ? { kind: 'once', value: '' } : choice);
    });

    it('never sends a secret somebody else shared with this person', async () => {
        const { result, delivered, sent } = await answer({ mode: 'plain', choice: fromSaved(), savedIs: 'recipient' });
        expect(result.execution).toMatchObject({ ok: false, errorCode: 'saved_secret_forbidden' });
        expect(delivered).toEqual([]);
        expect(JSON.stringify(sent)).not.toContain(saved);
    });
});
