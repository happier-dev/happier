import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { COMMUNITY_INDEX_ACTION_IDS_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { CommunityIndexListingV1Schema } from '@happier-dev/protocol/registries';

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

const slug = 'weekly-review';
const live = { body: CommunityIndexListingV1Schema.parse({ status: 'live',
    summary: { sourceId: 'community', kind: 'workflow', itemId: slug, title: 'Weekly review',
        version: '3.0.0', publisher: { name: 'Current Publisher' } },
    markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null, versions: [] }) };

async function review(actionId: ActionId, extra: Record<string, unknown>, answer: Parameters<typeof harness.answer>[2]) {
    const actionArgs = { slug, ...extra };
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://store-listing.test', accountId: 'person', accountEncryptionMode: 'plain' });
    harness.answer(serverId, `GET /v1/community-index/listings/${slug}`, answer);
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId} actionArgs={actionArgs} preview={null}
        status="open" serverId={serverId} testID="store-listing-review" />);
    const title = await renderHook(() => useApprovalRequestTitle({ storedTitle: null, actionId, actionArgs }, serverId));
    return { screen, title: () => title.getCurrent().title };
}

it('names the listing and shows the publication submitted for approval', async () => {
    const { screen } = await review(COMMUNITY_INDEX_ACTION_IDS_V1.verificationGrant, {
        reason: 'Reviewed',
        reviewedPublication: { version: '2.0.0', publisherByline: 'Original Publisher' },
    }, live);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Weekly review'));
    expect(screen.getTextContent()).toContain('2.0.0');
    expect(screen.getTextContent()).toContain('Original Publisher');
    expect(screen.getTextContent()).not.toContain('3.0.0');
    expect(screen.getTextContent()).not.toContain('Current Publisher');
    expect(screen.getTextContent()).toContain('Listing');
    expect(screen.getTextContent()).not.toContain('Slug');
});

it('shows the listing’s link name when the listing is restricted, so the person still knows which one it is', async () => {
    const { screen } = await review(COMMUNITY_INDEX_ACTION_IDS_V1.restore, { reason: 'Appeal accepted' },
        { status: 403, body: { status: 'restricted', reason: 'Under review' } });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(slug));
    expect(screen.getTextContent()).toContain('Listing');
    expect(screen.getTextContent()).not.toContain('Slug');
});

it('never borrows the name of this Home’s listing for one on another Index', async () => {
    const { screen } = await review(COMMUNITY_INDEX_ACTION_IDS_V1.withdraw, { destination: { kind: 'account_service',
        endpoint: 'https://directory.example.test', serverIdentityId: 'directory-service', accountId: 'publisher' } }, live);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(slug));
    expect(screen.getTextContent()).toContain('Listing');
    expect(screen.getTextContent()).not.toContain('Weekly review');
});
