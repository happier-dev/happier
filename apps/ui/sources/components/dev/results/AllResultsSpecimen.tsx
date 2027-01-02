import * as React from 'react';

import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { AllResults } from '@/components/results/AllResultsScreen';
import type { ListedReview } from '@/components/results/useListedReviews';
import type { ReturnedTasks } from '@/components/results/returnedTasks';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { t } from '@/text';

/** Dev-only: the real All results table over fixtures. */
export const ALL_RESULTS_SPECIMEN_STATES = ['rows', 'empty', 'loading', 'failed', 'stale', 'partial', 'otherHome', 'reviewed', 'onlyReviews'] as const;
export type AllResultsSpecimenState = typeof ALL_RESULTS_SPECIMEN_STATES[number];

const HOUR = 3_600_000;
const NOW = Date.now();

const accepted = (displayName: string | null, actor: 'person' | 'session' = 'person') => [{ bodyVersion: 1, acceptedAt: NOW - HOUR, acceptedBy: { bodyVersion: 1, displayName }, actor: { kind: actor } }];
/** Whether somebody accepted each of them; the last row's Home doesn't say. */
const ACCEPTANCE: Readonly<Record<string, ReturnType<typeof accepted>>> = { r1: [], r2: accepted(null), r3: accepted(null), r4: accepted('Sam') };

function row(id: string, title: string | null, mime: string, path: string, bodyVersion: number, ageMs: number, excerpt?: string): ReturnedResultRow {
    const at = NOW - ageMs;
    return {
        key: id, serverId: 'specimen', returnedVersion: 1, latestVersion: bodyVersion,
        returned: { v: 1, at, by: { kind: 'session', id: 'specimen-s1' } },
        artifact: {
            id, title, header: { title, mime, excerpt }, rawHeader: { title, mime, excerpt }, body: null, headerVersion: 1, bodyVersion, seq: 1,
            createdAt: at, updatedAt: at, isDecrypted: true, access: 'owner', ...(ACCEPTANCE[id] ? { acceptedVersions: ACCEPTANCE[id] } : {}),
            provenance: { savedBy: { kind: 'agent', accountId: 'specimen', sessionId: 'specimen-s1' }, source: { sessionId: 'specimen-s1', machineId: 'specimen-m1', path, sha: 'specimen' } },
        },
    };
}

const ROWS: readonly ReturnedResultRow[] = [
    row('r1', 'Thank-you letter', 'text/markdown', 'letters/thank-you.md', 1, HOUR, '# Thank you, from Nora and Sam\n\nHello,\nyour order is on its way. We packed every piece ourselves.\n\nIf anything arrives broken, write to us and we’ll put it right.\n\nNora and Sam'),
    row('r2', 'Catalogue pictures', 'image/png', 'shots/catalogue.png', 1, 26 * HOUR),
    row('r3', 'Sale page', 'text/html', 'sale/index.html', 2, 30 * HOUR),
    row('r4', 'Prices and stock for the spring sale', 'text/csv', 'sale/prices.csv', 1, 49 * HOUR, 'product,price,sale price\nBreakfast mug,24.00,19.20\nSoup bowl,28.00,22.40\nTall vase,62.00,49.60\nDinner plate,32.00,25.60'),
    row('r5', null, 'text/markdown', 'notes/what-changed.md', 1, 72 * HOUR, '# What changed\n\n- New prices for twelve products\n- The oil jug has a larger photo\n- Delivery text is shorter'),
];

function review(id: string, title: string, round: string | null, outcome: string, ageMs: number): ListedReview {
    return { key: `review:${id}:1`, serverId: 'specimen', reference: { kind: 'review', icon: 'git-diff', title, fact: null }, kind: t('detailsSurface.review.title'), round, outcome, ordinal: 1, state: 'completed',
        at: NOW - ageMs, sessionId: 'specimen-s1', route: reviewViewRoute(id, { serverId: 'specimen' }) };
}

const REVIEWS = {
    rounds: [
        review('v1', '#418 Show the delivery price before checkout · shop/web', t('reviewWalkthrough.detail.round', { round: 2 }), t('reviewWalkthrough.detail.glanceToDecide', { count: 3 }), 4 * HOUR),
        review('v2', 'free-delivery · shop', null, t('reviewWalkthrough.detail.glanceNoFindings'), 28 * HOUR),
    ],
    // The letter was reviewed as it is; the sale page has another version since.
    outcomes: new Map([
        ['r1', { bodyVersion: 1, outcome: t('reviewWalkthrough.detail.glanceNoFindings'), reviewers: 'Claude', at: NOW, reviewAddress: { reviewId: 'v3', roundOrdinal: 1 } }],
        ['r3', { bodyVersion: 1, outcome: t('reviewWalkthrough.detail.glanceToDecide', { count: 2 }), reviewers: 'Claude', at: NOW, reviewAddress: { reviewId: 'v4', roundOrdinal: 1 } }],
    ]),
    more: null,
};

/** The letter came back for a Task that waits for its Accept. */
const TASKS: ReturnedTasks = { known: true, tasks: [{ address: { ownerAccountId: 'specimen', taskId: 'letter' }, version: 2, returnToAccept: 2,
    returned: { results: [{ artifactId: 'r1', bodyVersion: 1 }] } }] };

export function AllResultsSpecimen({ state }: Readonly<{ state: AllResultsSpecimenState }>): React.ReactElement {
    return <AllResults rows={state === 'rows' || state === 'reviewed' || state === 'stale' || state === 'partial' ? ROWS : []}
        reviews={state === 'reviewed' || state === 'onlyReviews' ? REVIEWS : undefined}
        tasks={TASKS}
        purpose={t('sessionWork.allResults.inProject', { project: 'shop' })} onRetry={() => {}}
        state={state === 'loading' || state === 'partial' ? 'reading' : state === 'failed' || state === 'stale' ? 'failed' : state === 'otherHome' ? 'otherHome' : 'ready'} />;
}
