import { describe, expect, it } from 'vitest';

import { buildLiveActivitySnapshots } from '@/activity/adapters/ios/liveActivities/buildLiveActivitySnapshots';
import { resolveActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

describe('Live Activity content contract', () => {
    it('projects the current ask and timer while keeping private content off status-only surfaces', () => {
        const session = createSessionFixture({
            id: 'session', serverId: 'home', encryptionMode: 'plain', active: true, presence: 'online',
            latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 900,
            pendingPermissionRequestCount: 1,
            agentState: { controlledByUser: null, requests: {
                request_1: { kind: 'permission', tool: 'Bash', arguments: { command: 'echo PRIVATE' }, createdAt: 950 },
            } },
            metadata: { flavor: 'claude', path: '/private', host: 'host', summary: { text: 'PRIVATE title', updatedAt: 900 } },
        });
        const snapshot = (privacyMode: 'status_only' | 'include_preview') => buildLiveActivitySnapshots({
            sessions: [session], nowMs: 1_000,
            policy: resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: privacyMode }),
        })[0];
        expect(snapshot('include_preview')).toMatchObject({
            work: { bucket: 'needs_you', tone: 'attention' },
            turnStartedAtMs: 900,
            ask: { kind: 'permission', requestId: 'request_1', sinceMs: 950, summary: expect.stringContaining('PRIVATE') },
            identity: { kind: 'agent', assetKey: 'claude' },
            pendingAction: null,
        });
        expect(snapshot('status_only')).toMatchObject({
            ask: { summary: null },
            identity: { kind: 'planet', assetKey: 'planet' },
            previewText: null,
        });
        expect(JSON.stringify(snapshot('status_only'))).not.toContain('PRIVATE');
    });
});
