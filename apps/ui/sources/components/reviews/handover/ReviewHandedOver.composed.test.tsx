import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { deriveSessionRecordAssociationKeyV1, SESSION_RECORD_HISTORY_PATH_V1 } from '@happier-dev/protocol/sessions/listing/recordHistory';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { SessionAgentCatalogIdentityIcon } = await import('@/components/sessions/presentation/SessionAgentCatalogIdentityIcon');
const { ReviewLimitReached } = await import('../detail/ReviewLimitReached');
const { useReviewHandoverHistory } = await import('./ReviewHandedOver');
const { reviewHandoverRecord } = await import('./reviewHandover');

afterEach(async () => { await homes.reset(); });

const path = `POST ${SESSION_RECORD_HISTORY_PATH_V1}`;
const reviewId = 'totals-review';
const giveTestId = 'review-detail:improve-hand-over';
const retryTestId = 'review-detail:handover-history:retry';
const holderTestId = 'review-detail:handed-over';
const emptyHistory = { sessions: [], nextCursor: null };

async function addHome(name: string, accountId = 'reviewer') {
    const serverId = await homes.addHome({ name, serverUrl: `https://${name}.handover.test`, accountId });
    return { serverId, accountId };
}

function Limit({ scope, round = 1 }: { scope: ServerAccountScope; round?: number }) {
    const history = useReviewHandoverHistory(scope, reviewId, round);
    return <ReviewLimitReached threads={[]} rounds={[round]} onOpen={() => {}}
        handedOver={{ scope, history, round, worker: 'Reviewer' }}
        waysOn={[{ id: 'give', testID: giveTestId, icon: 'arrow-right', title: 'Give', line: 'Choose who goes on.', onPress: () => {} }]} />;
}

it('waits for handover history and offers Give only after retry confirms it is empty', async () => {
    const scope = await addHome('cold-history');
    const releaseRead = createDeferred<void>();
    homes.answer(scope.serverId, path, { respondAfter: releaseRead.promise, status: 503 });
    const screen = await renderScreenWithHappierUi(<Limit scope={scope} />);
    try {
        await waitForHomeGovernance(() => expect(homes.requestsFor(SESSION_RECORD_HISTORY_PATH_V1)[0]?.serverId).toBe(scope.serverId));
        expect(screen.findHostByTestId(giveTestId)).toBeNull();

        await act(async () => releaseRead.resolve());
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(retryTestId)).not.toBeNull());
        expect(screen.findHostByTestId(giveTestId)).toBeNull();

        homes.answer(scope.serverId, path, { body: emptyHistory });
        await screen.pressByTestIdAsync(retryTestId);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(giveTestId)).not.toBeNull());
        expect(screen.findHostByTestId(retryTestId)).toBeNull();
    } finally {
        releaseRead.resolve();
        await screen.unmount();
    }
});

it.each([
    { layout: 'older', metadataLayoutVersion: 0 }, { layout: 'current', metadataLayoutVersion: 1 },
])('names the Agent that has it from its Session list row ($layout layout), without that Session being open', async ({ layout, metadataLayoutVersion }) => {
    const scope = await addHome(`listed-holder-${layout}`);
    homes.answer(scope.serverId, path, { body: { sessions: [{ sessionId: 'listed-holder', createdAt: 1 }], nextCursor: null } });
    const row = createSessionListRenderableSessionFixture({ id: 'listed-holder', serverId: scope.serverId, metadataLayoutVersion });
    const previous = storage.getState().sessionListRowsByServerId;
    storage.setState({ sessionListRowsByServerId: { ...previous,
        [scope.serverId]: { [row.id]: { ...row, metadata: { ...row.metadata!, flavor: 'claude' } } } } });
    const screen = await renderScreenWithHappierUi(<Limit scope={scope} />);
    try {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(holderTestId)).not.toBeNull());
        expect(storage.getState().sessions['listed-holder']).toBeUndefined();
        expect(screen.getTextContent()).toContain(t('reviewImprove.hasIt', { name: 'Claude' }));
        expect(screen.findByType(SessionAgentCatalogIdentityIcon).props.agentId).toBe('claude');
    } finally {
        await screen.unmount();
        storage.setState({ sessionListRowsByServerId: previous });
    }
});

it.each(['Home', 'Account', 'round'] as const)('clears the previous holder when the %s changes with history pending', async dimension => {
    const initial = await addHome(`original-${dimension.toLowerCase()}`);
    homes.answer(initial.serverId, path, { body: { sessions: [{ sessionId: 'original-holder', createdAt: 1 }], nextCursor: null } });
    const screen = await renderScreenWithHappierUi(<Limit scope={initial} />);
    const releaseRead = createDeferred<void>();
    try {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(holderTestId)).not.toBeNull());
        const next = dimension === 'Home' ? await addHome('other-home')
            : dimension === 'Account' ? { ...initial, accountId: 'next-reviewer' } : initial;
        const round = dimension === 'round' ? 2 : 1;
        const associationKey = deriveSessionRecordAssociationKeyV1({ accountId: next.accountId, record: reviewHandoverRecord(reviewId, round) });
        homes.answer(next.serverId, path, { respondAfter: releaseRead.promise, body: emptyHistory });
        if (dimension === 'Account') await homes.switchAccount(next.serverId, next.accountId);
        await screen.update(<Limit scope={next} round={round} />);
        await waitForHomeGovernance(() => expect(homes.requestsFor(SESSION_RECORD_HISTORY_PATH_V1).at(-1)).toMatchObject({
            serverId: next.serverId, input: { associationKey },
        }));
        expect(screen.findHostByTestId(holderTestId)).toBeNull();
        expect(screen.findHostByTestId(giveTestId)).toBeNull();

        await act(async () => releaseRead.resolve());
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(giveTestId)).not.toBeNull());
    } finally {
        releaseRead.resolve();
        await screen.unmount();
    }
});
