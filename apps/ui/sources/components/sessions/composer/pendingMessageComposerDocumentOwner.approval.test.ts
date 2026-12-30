import { afterEach, beforeAll, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { ActionsSettingsV1Schema} from '@happier-dev/protocol/actions/actionSettings';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPlainAccountActionAdmissionHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { resetPendingQueueState } from '@/sync/engine/pending/pendingQueueV2.testHelpers';
import { storage } from '@/sync/domains/state/storage';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { createEphemeralComposerDocumentOwner } from './composerDocumentOwner';
import { withdrawPendingMessageToComposerWithActionApproval } from './pendingMessageComposerDocumentOwner';

installApprovalCommonModuleMocks();
beforeAll(loadSyncSingletonForTests);
afterEach(() => { resetRuntimeFetch(); invalidateAccountEncryptionModeCache(); vi.restoreAllMocks(); });

// A withdrawal from the person's own pending row confirms in place under Ask: no Inbox Artifact is created, and the
// composer's original document stays untouched until that confirmation settles.
describe('pending withdrawal in-place Ask confirmation', () => {
    it.each(['declined', 'withdrawn', 'confirmed'] as const)('retains the original document until the confirmation settles (%s)', async (answer) => {
        const scope = { serverId: 'server-a', accountId: 'approval-owner' };
        await resetPendingQueueState(scope);
        expect(await setServerProfileIdentityForUrl('https://server-a', 'srv_composer_approval')).toMatchObject({ serverIdentityId: 'srv_composer_approval' });
        // The active Account's live Settings are the canonical policy owner;
        // an HTTP baseline alone does not replace that already-mounted record.
        storage.getState().applySettings({ ...storage.getState().settings,
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.pending.withdraw': { approvalRequiredSurfaces: ['ui'] } } }),
        }, 1);
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: createAccountTokenForTests(scope.accountId) });
        let registered = false;
        const mutations: string[] = [];
        const requestPaths: string[] = [];
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => scope.accountId, encryptionMode: 'plain' });
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            requestPaths.push(url.pathname);
            expect(url.origin).toBe('https://server-a');
            const plainAccount = createPlainAccountActionAdmissionHttpResponse(url.pathname);
            if (plainAccount) return plainAccount;
            if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {
                actionsSettingsV1: { v: 1, actions: { 'session.pending.withdraw': { approvalRequiredSurfaces: ['ui'] } } },
            } }, version: 1 });
            const response = artifacts.handle(url.pathname, init);
            if (!response) throw new Error(`Unexpected pending withdrawal boundary: ${url.pathname}`);
            const served = await response;
            if (init?.method === 'POST' && url.pathname === '/v1/artifacts') mutations.push(url.pathname);
            return served;
        });
        const composer = createEphemeralComposerDocumentOwner({
            ref: { kind: 'session', sessionId: 'session-a' }, capabilities: { text: true, references: true, attachments: true, submit: true },
        });
        const original = { text: 'Original typed input', structuredInputMentions: [], composerAttachments: [] };
        const cancellation = new AbortController();
        let settled = false;
        const executor = createDefaultActionExecutor();
        let refusalCode: string | undefined;
        onTestFailed(() => console.error('Pending withdrawal admission boundary', { refusalCode, requestPaths, settled }));
        const confirmation = holdNativeConfirmation();
        const result = withdrawPendingMessageToComposerWithActionApproval({
            composer, document: original, isCurrent: () => !cancellation.signal.aborted,
            actionExecutor: { execute: async (...args: Parameters<typeof executor.execute>) => {
                const outcome = await executor.execute(...args);
                if (!outcome.ok) refusalCode = outcome.errorCode;
                return outcome;
            } }, scope, signal: cancellation.signal,
            withdrawInput: { sessionId: 'session-a', localId: 'pending-a', serverId: scope.serverId },
            context: { serverId: scope.serverId, expectedAccountId: scope.accountId, surface: 'ui', defaultSessionId: 'session-a' },
            registerApproval: () => { registered = true; },
        }).then((value) => { settled = true; return value; });
        onTestFinished(async () => { cancellation.abort(); await result; });
        await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
        expect(settled).toBe(false);
        expect(composer.read().document.text).toBe('');
        const withdrawRequests = () => requestPaths.filter(path => path.includes('/pending'));
        expect(withdrawRequests()).toEqual([]);
        if (answer === 'withdrawn') cancellation.abort();
        confirmation.settle(answer === 'confirmed');
        const recovery = await result;
        if (answer === 'declined') expect(recovery).toMatchObject({
            outcome: 'delivery_unknown', status: 'not_removed', failure: { errorCode: 'approval_canceled' },
        });
        if (answer === 'withdrawn') expect(recovery).toEqual({ outcome: 'delivery_unknown', status: 'not_removed' });
        expect(composer.read().document.text).toBe(recovery.status === 'restored' ? original.text : '');
        // Ask never becomes an Inbox request for the person's own press.
        expect(registered).toBe(false);
        expect(mutations).toEqual([]);
        expect(artifacts.list()).toHaveLength(0);
    });
});
