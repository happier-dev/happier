import { expect, it } from 'vitest';
import { buildLiveActivitySnapshots } from '@/activity/adapters/ios/liveActivities/buildLiveActivitySnapshots';
import { resolveActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

it('fits the encoded native ContentState without truncating session or request identities', () => {
    const display = '🚀"\\'.repeat(8_192);
    const snapshot = buildLiveActivitySnapshots({
        nowMs: 1_000,
        sessions: [createSessionFixture({
            id: 'session', serverId: 'home', encryptionMode: 'plain', active: true, presence: 'online',
            pendingPermissionRequestCount: 1,
            agentState: { controlledByUser: null, requests: {
                request_1: { kind: 'permission', tool: 'Bash', arguments: { command: display }, createdAt: 950 },
            } },
            metadata: { flavor: 'claude', path: '/private/' + display, host: 'host', summary: { text: display, updatedAt: 900 } },
        })],
        policy: resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: 'include_preview' }),
    })[0];
    const encoded = { name: snapshot.activityName, props: JSON.stringify(snapshot) };
    const bytes = new TextEncoder().encode(JSON.stringify(encoded)).byteLength;
    console.info('[live-activity-content-case] bytes:', bytes);
    expect(bytes).toBeLessThanOrEqual(4096);
    expect(snapshot).toMatchObject({ serverId: 'home', sessionId: 'session', ask: { requestId: 'request_1' } });
});
