import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    // The boot context is immutable. Start a real frame realm before any runtime imports.
    vi.resetModules();
    vi.stubGlobal('window', { location: new URL('https://app.example.test/embed/s1'), addEventListener() {}, removeEventListener() {} });
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createTestSessionTranscriptSource, pressTestInstanceAsync, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { t } from '@/text';

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { ApprovalPromptCard } = await import('../approvals/ApprovalPromptCard');
const { PermissionFooter } = await import('./PermissionFooter');
const actionResult: typeof import('@/sync/ops/actions/actionResult') = await import('@/sync/ops/actions/actionResult');
const { executeApiTokenAction } = await import('@/sync/ops/actions/apiTokenActionTransport');

/** The visitor's page as an Embed with Approve on admits it; the Home answers every step with `execution`. */
function visitorSource(execution: ActionExecuteResult = { ok: true, result: { ok: true } }) {
    const request = async () => Response.json({ v: 1, actionId: 'session.permission.respond', execution });
    return createTestSessionTranscriptSource({
        sessionId: 's1',
        interaction: { canSendMessages: true, canApprovePermissions: true, canApproveActions: true },
        actions: {
            respondToPermission: async ({ id }) => { actionResult.requireActionSuccess(await executeApiTokenAction({ request },
                'session.permission.respond', { sessionId: 's1', requestId: id, decision: 'allow' })); },
            answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {},
        },
    });
}

async function pressAllow(result: ActionExecuteResult) {
    const screen = await renderWithSessionTranscriptSource(<PermissionFooter permission={{ id: 'p1', status: 'pending' }}
        sessionId="s1" toolName="Bash" toolInput={{ command: 'pwd' }} metadata={{ path: '/repo', host: 'studio', flavor: 'claude' }} />, visitorSource(result));
    await pressTestInstanceAsync(screen.findByTestId('permission-footer.allow')!, 'allow');
    return screen;
}

describe('a visitor who answers in an Embed', () => {
    afterEach(() => standardCleanup());

    it('is not offered the request that only the owner can answer', async () => {
        const approval = ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'system', sessionId: 's1' }, requestedSurface: 'api',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'api', caller: { kind: 'host' }, serverId: 'home',
                serverIdentityId: 'srv_home', accountId: 'account-1', principalId: 'principal-1', credentialId: 'credential-1',
                sessionId: 's1', target: { kind: 'session', sessionId: 's1' }, actionId: 'session.permission.respond', requestId: 'request-1' },
            actionId: 'session.permission.respond', actionArgs: { sessionId: 's1', requestId: 'p1', decision: 'allow' },
            summary: 'Answer the question',
        });
        const screen = await renderWithSessionTranscriptSource(<ApprovalPromptCard artifact={{ id: 'approval-1', header: { title: null } }}
            approval={approval} sessionId="s1" canApprovePermissions chrome="inline" />, visitorSource());

        expect(screen.findByTestId('approval-prompt-card')).toBeTruthy();
        expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
        expect(screen.findByTestId('approval-prompt-reject')).toBeNull();
        expect(screen.getTextContent()).toContain(t('session.sharing.permissionApprovalsDisabledReadOnly'));
    });

    it('reads that the owner is asked when their answer waits for the owner', async () => {
        const screen = await pressAllow({ ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'session.permission.respond' } });

        expect(screen.getTextContent()).toContain(t('status.waitingForOwner'));
        expect(screen.findByTestId('permission-footer.action-error')).toBeNull();
    });

    it('still reads that a real failure failed', async () => {
        const screen = await pressAllow({ ok: false, errorCode: 'action_failed', error: 'action_failed' });

        expect(screen.findByTestId('permission-footer.action-error')).toBeTruthy();
        expect(screen.getTextContent()).toContain(t('errors.operationFailed'));
    });
});
