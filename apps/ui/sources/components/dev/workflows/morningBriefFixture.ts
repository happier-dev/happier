import type { MorningDigestV1 } from '@happier-dev/protocol/workflows/builtins/morningDigestProjection';

const HOUR = 3_600_000;
const source = (sessionId: string, title: string) => ({ sessionId, title });
export const BRIEF_LEADS = {
    checkout: source('checkout', 'Checkout rounding'), traffic: source('traffic', 'Monthly traffic'), desk: source('desk', 'Support desk'), release: source('release', 'Release checklist'),
} as const;
const session = (sessionId: string, requestId?: string) => ({ kind: 'session' as const, sessionId, ...(requestId ? { requestId } : {}) });

/** One brief made at `at`: one question, three things that are new, a quiet lead and one that could only be read in part. */
export function createMorningBriefFixture(at: number, over: Partial<MorningDigestV1> = {}): MorningDigestV1 {
    const { checkout, traffic, release } = BRIEF_LEADS;
    return {
        runId: 'brief-run', at, since: at - 24 * HOUR, leads: Object.values(BRIEF_LEADS).map(lead => ({ source: lead })),
        needsYou: [{ at: at - 2 * HOUR, source: traffic, link: session(traffic.sessionId, 'which-file'),
            decision: { sessionId: traffic.sessionId, requestId: 'which-file', at: at - 2 * HOUR, kind: 'question', status: 'pending', subject: 'Which traffic file should December’s report use?' } }],
        changes: [
            { at: at - 5 * HOUR, source: checkout, link: session(checkout.sessionId), recap: { source: 'synopsis', text: '24 of 24 currency cases pass, up from 22 of 24. It is on staging.', atMs: at - 5 * HOUR } },
            { at: at - 9 * HOUR, source: checkout, link: session(checkout.sessionId, 'merge'),
                decision: { sessionId: checkout.sessionId, requestId: 'merge', at: at - 9 * HOUR, kind: 'approval', status: 'approved', subject: 'Merge the rounding fix' } },
        ],
        usefulResults: [{ at: at - 7 * HOUR, source: traffic, link: { kind: 'artifact', artifactId: 'traffic-notes', bodyVersion: 3 }, title: 'What changed in November’s traffic' }],
        gaps: [
            { at, source: release, link: session(release.sessionId), read: 'recap', reason: 'unavailable' },
            { at, source: release, link: session(release.sessionId), read: 'decisions', reason: 'shared_projection' },
        ],
        ...over,
    };
}
