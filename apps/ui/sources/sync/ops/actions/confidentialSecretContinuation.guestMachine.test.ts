import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PENDING_INPUT_PROTOCOL_VERSION_V4 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { PrivateActionInputContinuationV1Schema, PrivateSecretContinuationV1Schema, type PrivateSecretChoiceV1 } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { buildSettledSignedSessionApprovalOrigin } from '@/dev/testkit/fixtures/signedSessionApprovalOrigin';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { continueConfidentialActionInputs, continueConfidentialSecretFill } = await import('./confidentialSecretContinuation');
const { scopedHomeActionExecutor } = await import('./scopedHomeActionExecutor');
const restoreExecutor = await installRealActionExecutorModuleLoader();
afterAll(() => { restoreExecutor(); return network.dispose(); });

const serverUrl = 'https://guest-secret.example.test';
const serverIdentityId = 'srv_guest_secret';
const accountId = 'secret-guest';
const machineId = 'owners-machine';
const artifactId = 'asked-secret';
const sessionId = 'guests-session';
const typed = 'guest-typed-secret';
const saved = 'guest-saved-secret';
const savedRef = 'happier:shared-secret:v1:selected';
const once = (): PrivateSecretChoiceV1 => ({ kind: 'once', value: typed });
const locator = '/run/API_TOKEN';
const fromSaved = (): PrivateSecretChoiceV1 => ({ kind: 'saved', ref: savedRef, fingerprint: 'f', revision: 1 });

/** The guest's Agent on somebody else's computer waits for this secret; everything of the App runs for real up to HTTP. */
async function guestsAgentAsks(input: Readonly<{ mode: 'plain' | 'e2ee'; savedIs?: 'owner' | 'recipient' | 'of a Team'; ownerRole?: 'member' | 'guest';
    /** A tester of their Run asks for a page's field instead of the Agent's own request. */
    fill?: ApprovalRequestV2;
    /** The computer refuses the answer: the request stays open, or it is finished as failed. A lost reply comes after the delivery. */
    computer?: 'refuses' | 'fails' | 'reply lost' }>) {
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        ...(input.mode === 'e2ee' ? { secret: encodeBase64(new Uint8Array(32).fill(31), 'base64url') } : {}) };
    const encrypted = input.mode === 'e2ee';
    const encryption = encrypted ? await createEncryptionFromAuthCredentials(credentials) : undefined;
    const request = { purpose: 'Deploy', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } };
    const approval = input.fill ?? ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'session_agent', sessionId }, requestedSurface: 'agent',
        actionId: SECRET_REQUEST_ACTION_ID_V1, actionArgs: request,
        approval: { flow: 'deferred', result: 'required' },
        // The computer has every call of a guest's Agent signed by the Home, for that one Session.
        executionOriginV1: { ...buildSettledSignedSessionApprovalOrigin({ serverId: serverIdentityId, serverIdentityId, accountId, sessionId, machineId,
            custodianAccountId: 'machine-owner', installationId: 'installation-1', reason: '', ask: { actionId: SECRET_REQUEST_ACTION_ID_V1, input: request } }), sessionId },
        summary: 'Deploy' });
    const dataKey = new Uint8Array(32).fill(47);
    const cipher = new ArtifactEncryption(dataKey);
    const artifactKey = encryption ? encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64') : ARTIFACT_PLAIN_DATA_KEY_MARKER;
    const content = async (stored: ApprovalRequestV2) => ({ header: encrypted ? await cipher.encryptHeader(buildApprovalRequestArtifactHeaderV1(stored))
        : encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(stored)),
        body: encrypted ? await cipher.encryptBody({ body: JSON.stringify(stored) }) : encodePlainArtifactStoredContent({ body: JSON.stringify(stored) }) });
    let version = 5;
    let stored = await content(approval);
    const row = () => ({ id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: input.mode, publicAudience: 'none',
        kindHint: null, seq: version, createdAt: 1, updatedAt: version, headerVersion: version, bodyVersion: version,
        header: stored.header, body: stored.body, dataEncryptionKey: artifactKey });
    // The guest's Session: only their own devices open it when their Account is encrypted.
    const sessionKey = new Uint8Array(32).fill(53);
    const sessionCipher = new AES256Encryption(sessionKey);
    const { metadata } = createSessionFixture({ id: sessionId, metadata: { machineId, path: '/repo', host: 'owners.local' } });
    const session = encryption ? { id: sessionId, seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, archivedAt: null, encryptionMode: 'e2ee',
        metadataLayoutVersion: 0, metadata: encodeBase64((await sessionCipher.encrypt([metadata]))[0]!, 'base64'), metadataVersion: 1,
        agentState: null, agentStateVersion: 0, responsibleAccountId: null, responsibleAccount: null, share: null,
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: createSessionAccessFixture().capabilities },
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(sessionKey, { suite: 'legacy', purpose: 'session' }), 'base64') }
        : createPlainSessionWithDisplayRecordFixture({ id: sessionId, active: true, metadata });
    /** What waits at the Home as the Agent's next input, as the Session reads it. */
    const told: string[] = [];
    const delivered: { input: unknown; secretAnswer: unknown }[] = [];
    const sent: string[] = [];
    const features = createRootLayoutFeaturesResponse({ capabilities: { session: {
        ...createRootLayoutFeaturesResponse().capabilities.session, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 } } } });
    const machine = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId, machineId,
        custodian: { accountId: 'machine-owner', displayName: 'Owner' }, accessClass: 'full', sessionStart: 'scoped',
        actionId: 'approval.request.decide', tokenEpoch: 0, ...(encryption ? { encryption } : {}), requesterInvocation: 'credentials',
        failure: value => { const failure = ActionExecuteFailureSchema.safeParse(value); return failure.success ? failure.data : null; },
        execute: async (decision, context) => {
            delivered.push({ input: decision, secretAnswer: context.secretAnswer });
            const refusal = { ok: false as const, errorCode: 'target_unavailable', error: 'target_unavailable' };
            if (input.computer === 'refuses') return refusal;
            // The computer finishes the request at the Home before it answers this app. It can't write to the guest's Session.
            stored = await content(ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(approval), status: 'executed', updatedAtMs: 3,
                decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
                execution: { executedAtMs: 3, ok: true, result: { kind: 'delivered', variable: 'API_TOKEN', locator } },
                ...(input.computer === 'fails' ? { status: 'failed', execution: { executedAtMs: 3, ...refusal } } : {}) }));
            version++;
            if (input.computer === 'fails') return refusal;
            if (input.computer === 'reply lost') throw new Error('The connection broke after the delivery');
            return { kind: 'delivered', variable: 'API_TOKEN', locator };
        } });
    const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials,
        request: createSessionReadBatchFetchBoundary(async (target, init) => {
            const url = new URL(String(target));
            sent.push(`${url.pathname} ${typeof init?.body === 'string' ? init.body : ''}`);
            if (url.pathname.startsWith('/v1/features')) return Response.json(features);
            if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: input.mode, updatedAt: 1 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(encrypted
                ? createAccountEncryptionCurrentnessFixtureForCredentials(credentials) : createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === `/v1/artifacts/${artifactId}`) {
                if (init?.method !== 'POST') return Response.json(row());
                const update = JSON.parse(String(init.body)) as { header?: string; body?: string };
                stored = { ...stored, ...(update.header ? { header: update.header } : {}), ...(update.body ? { body: update.body } : {}) };
                version++;
                return Response.json({ success: true, headerVersion: version, bodyVersion: version });
            }
            if (url.pathname === `/v2/sessions/${sessionId}`) return Response.json({ session });
            if (url.pathname === `/v2/sessions/${sessionId}/pending` && init?.method === 'POST') {
                const queued = JSON.parse(String(init.body)) as { localId: string; ciphertext?: string; content?: { t: string; c?: string; v?: unknown } };
                const sealed = queued.ciphertext ?? queued.content?.c;
                const opened = sealed ? (await sessionCipher.decrypt([decodeBase64(sealed, 'base64')]))[0] : queued.content?.v;
                expect(queued.localId).toBe(`approval-result:${artifactId}`);
                told.push((opened as { content: { text: string } }).content.text);
                return Response.json({ requestedAction: { v: 1, kind: 'enqueue' }, pending: { localId: queued.localId } });
            }
            if (url.pathname === '/v1/teams/members/list') return Response.json({ nextCursor: null, items: [{ v: 1, id: 'membership', teamId: 'team', accountId: 'machine-owner',
                account: { name: null, firstName: null, lastName: null, username: 'owner', avatarUrl: null }, role: input.ownerRole ?? 'member', status: 'active', historyAccess: 'all_existing',
                management: { kind: 'native' }, joinedAt: 1, capabilities: { setRole: false, assignableRoles: [], suspend: false, reactivate: false, remove: false, setManagement: false } }] });
            if (url.pathname === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: [{
                resourceId: 'selected', encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'Selected', kind: 'token', value: saved } },
                entry: { ref: savedRef, source: 'shared_resource', relationship: input.savedIs === 'of a Team' ? 'recipient' : input.savedIs ?? 'owner', name: 'Selected',
                    ...(input.savedIs === 'of a Team' ? { accessSources: [{ kind: 'team', teamId: 'team', name: 'Team' }] } : {}), kind: 'token',
                    encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] });
            return (await machine.handle(url, init)) ?? createEmptyAccountBootstrapHttpResponse(url.pathname, init);
        }) });
    onTestFinished(() => connection.dispose());
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected a restored Account');
    // The card names whose computer gets the value, so the App knows that computer.
    storage.getState().applyMachines([createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, managedMachineRef: null,
        access: { custodian: { accountId: 'machine-owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain',
            accessState: 'ready', sessionStart: 'scoped' } })], true, { sourceServerId: lifetime.scope.serverId });
    return { delivered, sent, told,
        answer: async (choice: PrivateSecretChoiceV1, shown: Record<string, unknown> = request) => {
            const continuation = PrivateActionInputContinuationV1Schema.parse({ v: 1, kind: 'action_inputs', artifactId, requestId: 'asked-1',
                actionId: SECRET_REQUEST_ACTION_ID_V1, request: shown, serverId: lifetime.scope.serverId, machineId, accountEncryptionMode: input.mode,
                choices: [{ path: 'value', choice }] });
            const result = await continueConfidentialActionInputs({ continuation, scope: lifetime.scope,
                expectedServerIdentityId: serverIdentityId, isCurrent: () => true });
            return { result, continuation };
        },
        answerFill: async (shown: unknown) => await continueConfidentialSecretFill({ scope: lifetime.scope, expectedServerIdentityId: serverIdentityId, isCurrent: () => true,
            continuation: PrivateSecretContinuationV1Schema.parse({ v: 1, actionId: BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1, artifactId, requestId: 'asked-1',
                request: shown, accountEncryptionMode: input.mode, choice: fromSaved(), submit: false }) }),
        refuse: async () => await scopedHomeActionExecutor(lifetime.scope)('approval.request.decide', { artifactId, decision: 'reject' },
            { surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId }) };
}

describe('answering the secret this person\u2019s Agent asked for on another person\u2019s computer', () => {
    it.each([
        { mode: 'e2ee', label: 'typed value', choice: once(), value: typed },
        { mode: 'plain', label: 'typed value', choice: once(), value: typed },
        { mode: 'plain', label: 'own saved secret', choice: fromSaved(), value: saved },
    ] as const)('sends the $label of a $mode Account sealed beside its signed approval, and only the value', async ({ mode, choice, value }) => {
        const { answer, delivered, sent, told } = await guestsAgentAsks({ mode });
        const { result, continuation } = await answer({ ...choice });

        expect(result.execution).toEqual({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN', locator: '/run/API_TOKEN' } });
        expect(delivered).toEqual([{ input: expect.objectContaining({ artifactId, decision: 'approve' }), secretAnswer: { value } }]);
        // The Agent that asked learns where the file is and goes on.
        expect(told.map(message => JSON.parse(message))).toEqual([expect.objectContaining({ artifactId, actionId: SECRET_REQUEST_ACTION_ID_V1, status: 'executed',
            execution: expect.objectContaining({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN', locator } }) })]);
        expect(JSON.stringify(told)).not.toContain(value);
        // Neither the computer's Action input, nor anything Home sees, nor the result holds the value; no saved reference goes along.
        expect(JSON.stringify([delivered[0]!.input, sent, result])).not.toContain(value);
        expect(JSON.stringify(delivered)).not.toContain(savedRef);
        expect(continuation.choices[0]!.choice).toEqual(choice.kind === 'once' ? { kind: 'once', value: '' } : choice);
    });

    it.each(['plain', 'e2ee'] as const)('tells the Agent of a %s Account that the person refused', async mode => {
        const { refuse, delivered, told } = await guestsAgentAsks({ mode });
        const refused = await refuse();
        expect(refused, JSON.stringify(refused)).toMatchObject({ ok: true });
        expect(told.map(message => JSON.parse(message))).toEqual([expect.objectContaining({ artifactId, actionId: SECRET_REQUEST_ACTION_ID_V1, status: 'rejected' })]);
        expect(delivered).toEqual([]);
    });

    it('approves nothing again and tells nothing while the refused request still waits for its secret', async () => {
        const { answer, delivered, told } = await guestsAgentAsks({ mode: 'plain', computer: 'refuses' });
        const { result } = await answer(once());
        expect(result.execution).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(delivered).toHaveLength(1);
        expect(told).toEqual([]);
    });

    it.each([
        { computer: 'fails', status: 'failed' },
        { computer: 'reply lost', status: 'executed' },
    ] as const)('tells the Agent what the request says when the computer $computer', async ({ computer, status }) => {
        const { answer, delivered, told } = await guestsAgentAsks({ mode: 'plain', computer });
        await answer(once());
        expect(delivered).toHaveLength(1);
        expect(told.map(message => JSON.parse(message))).toEqual([expect.objectContaining({ artifactId, status })]);
    });

    it('sends no secret when the request asks for something else than the person read', async () => {
        const { answer, delivered, told } = await guestsAgentAsks({ mode: 'e2ee' });
        const { result } = await answer(once(), { purpose: 'Something else', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } });
        expect({ result, delivered, told }).toMatchObject({ result: { execution: { ok: false, errorCode: 'approval_stale' } }, delivered: [], told: [] });
    });

    it('goes on with the field that a tester of their Run asks for only while the request is the one the person read', async () => {
        const fill = { serverId: serverIdentityId, machineId, purpose: '#password', browserSessionId: 'browser', viewId: 'page', tabId: 'tab', frameId: 'frame',
            documentId: 'document', navigationGeneration: 1, origin: 'https://example.test', field: { locator: '#password', fieldId: 'field', focusId: 'focus' },
            executionOrigin: { kind: 'run', runId: 'run', invocationRecordId: 'asked-1' }, savedSecretReference: { ref: savedRef, revision: 1 } };
        let asked: unknown;
        const created = await createActionExecutor({ approvalsCreate: async ({ request }) => { asked = request; return { artifactId }; } })
            .execute(BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1, fill, { surface: 'agent', authority: 'account_automation', serverId: serverIdentityId, serverIdentityId,
                defaultSessionMachineId: machineId, runtimeAccountId: accountId, actionRequestId: 'asked-1', executionRunWorkflowRunId: 'run',
                actionCaller: { kind: 'workflowRun', runId: 'run', authenticatedStarterV1: { requestRef: 'run-start', requester: { accountId, serverId: serverIdentityId } },
                    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
                workflowSessionInput: { purpose: 'invocation', runId: 'run', invocationRecordId: 'asked-1' } });
        expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
        const { answerFill, delivered } = await guestsAgentAsks({ mode: 'e2ee', fill: ApprovalRequestV2Schema.parse(asked) });
        expect(await answerFill({ ...fill, origin: 'https://elsewhere.test' })).toMatchObject({ fill: { status: 'refused', code: 'approval_changed' } });
        // This Run's start proved no computer, which is checked after the request itself.
        expect(await answerFill(fill)).toMatchObject({ fill: { status: 'refused', code: 'run_start_recipient_unavailable' } });
        expect(delivered).toEqual([]);
    });

    it('sends a secret of a Team that the computer\u2019s owner is a member of', async () => {
        const { answer, delivered, sent } = await guestsAgentAsks({ mode: 'plain', savedIs: 'of a Team' });
        const { result } = await answer(fromSaved());
        expect(result.execution, JSON.stringify(result.execution)).toMatchObject({ ok: true });
        expect(delivered).toEqual([expect.objectContaining({ secretAnswer: { value: saved } })]);
        expect(sent.filter(request => request.startsWith('/v1/teams/members/list'))).toEqual([
            `/v1/teams/members/list ${JSON.stringify({ v: 1, teamId: 'team', filter: 'all', query: 'machine-owner' })}`]);
    });

    it.each([{ savedIs: 'recipient' }, { savedIs: 'of a Team', ownerRole: 'guest' }] as const)(
        'never sends a secret somebody else shared with this person ($savedIs, $ownerRole)', async shared => {
        const { answer, delivered, sent, told } = await guestsAgentAsks({ mode: 'plain', ...shared });
        const { result } = await answer(fromSaved());
        expect(result.execution).toMatchObject({ ok: false, errorCode: 'saved_secret_forbidden' });
        expect(delivered).toEqual([]);
        expect(told).toEqual([]);
        expect(JSON.stringify(sent)).not.toContain(saved);
    });
});
