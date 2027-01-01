import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';

/** One stored way to help, as the Home keeps it: the work is stuck, and Sentry couldn't be read. */
export function createWayNoticeFixture(now: number, scope: ServerAccountScope | null) {
    const at = now - 50 * 60_000;
    const serverId = scope?.serverId ?? 'specimen-home';
    const artifact = createAccountNoticeArtifactFixture({ id: 'specimen-way', createdAt: at, sourceServerId: serverId, ...(scope ? { ownerAccountId: scope.accountId } : {}),
        title: 'Upload the new product photos', header: { type: 'update', page: undefined,
            source: { kind: 'host', topic: 'work_suggestion', sourceInstanceId: 'specimen-session', subject: 'photos', operation: { kind: 'new_session', target: { serverId } } },
            suggestion: { itemTitle: 'Upload the new product photos', sessionTitle: 'Spring catalogue', reason: { kind: 'item_blocked', sinceMs: at, statusReason: null },
                fingerprint: 'specimen', observation: { runId: 'specimen-run', stepId: 'read-work-state' }, observedAtMs: at } } });
    return { artifact, header: artifact.header };
}
