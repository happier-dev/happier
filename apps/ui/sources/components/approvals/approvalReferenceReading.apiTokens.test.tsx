import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ACCOUNT_API_TOKENS_APPROVAL_PROFILE_BIND_ACTION_ID_V1, ACCOUNT_API_TOKENS_APPROVAL_PROFILE_RETRY_ACTION_ID_V1,
    ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, AccountApiTokensListActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');
const { useApprovalRequestTitle } = await import('./approvalRequestTitle');

beforeEach(async () => { standardCleanup(); await harness.reset(); });
afterEach(() => { standardCleanup(); });

const createdAt = new Date(2024, 2, 9, 12);
const tokenId = '656be187-6b2e-4808-8f2a-a88023020c07';
const listed = { body: AccountApiTokensListActionOutputV1Schema.parse({ tokens: [{
    tokenId, label: { content: { t: 'plain', v: 'Desk assistant' }, recipientEnvelope: null }, displayPrefix: 'hap_v1_4c87c5ec', createdAt: createdAt.toISOString(),
    lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
    grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
}] }) };

async function review(actionId: ActionId, actionArgs: unknown, answer: Parameters<typeof harness.answer>[2]) {
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://api-tokens.test', accountId: 'person', accountEncryptionMode: 'plain' });
    harness.answer(serverId, `POST ${ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1}`, answer);
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId} actionArgs={actionArgs} preview={null}
        status="open" serverId={serverId} testID="api-token-review" />);
    const title = await renderHook(() => useApprovalRequestTitle({ storedTitle: null, actionId, actionArgs }, serverId));
    return { screen, title: () => title.getCurrent().title };
}

it.each([
    ACCOUNT_API_TOKENS_APPROVAL_PROFILE_BIND_ACTION_ID_V1,
    ACCOUNT_API_TOKENS_APPROVAL_PROFILE_RETRY_ACTION_ID_V1,
    ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1,
])('names the connection and the profile that %s is about', async (actionId) => {
    const revoke = actionId === ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1;
    const { screen, title } = await review(actionId, { tokenId, ...(revoke ? {} : { profileId: READ_ONLY_APPROVAL_PROFILE_ID }) }, listed);
    await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain('Desk assistant · Created Mar 9, 2024');
        expect(title()).toContain('Desk assistant');
    });
    if (!revoke) expect(screen.getTextContent()).toContain('Read-only actions');
    expect(screen.getTextContent()).not.toContain(tokenId);
    expect(screen.getTextContent()).not.toContain(READ_ONLY_APPROVAL_PROFILE_ID);
});

it('keeps the id within reach when the connection can’t be named', async () => {
    const { screen, title } = await review(ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1, { tokenId }, { status: 500, body: { error: 'internal' } });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Its name can’t be shown.'));
    expect(title()).toBe('Revoke API token');
    await screen.pressByTestIdAsync('approvals.technical-details.header');
    expect(screen.getTextContent()).toContain(tokenId);
});
