import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { NotificationChannelTopicsV1Schema } from '@happier-dev/protocol/account/settings/notificationChannels';

import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { resolveActivitySurfaceDeliveryAdmission } from './resolveActivitySurfaceDeliveryAdmission';
import { buildInboxWorkGroups } from '@/activity/presentation/buildInboxWorkGroups';
import type { InboxSessionAttentionEntry } from '@/activity/presentation/buildInboxSessionPresentation';
import {
    readSessionViewerAttentionSignature,
    resolveSessionPersonalAttentionForViewer,
} from '@/sync/domains/session/readState/sessionViewerAttention';
import {
    applyNotificationChannelCatalogSnapshot,
    getNotificationChannelCatalogValue,
    resetNotificationChannelCatalogSnapshotsForTests,
    subscribeNotificationChannelCatalogSnapshots,
} from '@/sync/store/settings/notificationChannelCatalogSnapshot';
import { localSettingsParse } from '@/sync/domains/settings/localSettings';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionPresentationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';

const NOW = new Date('2026-08-10T12:00:00.000Z');
const HOME_A = 'server-a';
const HOME_B = 'server-b';
const LOCAL_SETTINGS = localSettingsParse({});

function createAttentionSession(serverId: string, id: string, managerId?: string, managedTotal = 0): Session {
    return createSessionFixture({
        id,
        serverId,
        active: true,
        updatedAt: 1_000,
        pendingPermissionRequestCount: 1,
        pendingRequestObservedAt: 950,
        pendingVersion: 1,
        ...(managerId ? { manager: { sessionId: managerId } } : {}),
        ...(managedTotal > 0 ? {
            managedSessions: { total: managedTotal, working: managedTotal, needsYou: 0, stalled: 0, finished: 0, attentionPrimary: null },
        } : {}),
        agentState: {
            controlledByUser: null,
            requests: {
                [`perm-${id}`]: {
                    tool: 'Bash',
                    kind: 'permission',
                    arguments: {},
                    createdAt: 950,
                },
            },
        },
        viewer: createSessionViewerFixture({
            attention: {
                needsAttention: true,
                primary: 'permission_required',
                reasons: ['permission_required'],
                presentation: 'full',
            },
            ruleReadStates: [
                { ruleId: 'rule-1', ruleVersion: 2, readState: { state: 'tracking', lastViewedSessionSeq: 4, unreadSince: null } },
            ],
        }),
    } as Partial<Session>);
}

describe('W34-G UI alerts, attention, inbox & channel catalog cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        resetNotificationChannelCatalogSnapshotsForTests();
    });

    it('resolveActivitySurfaceDeliveryAdmission: resolves Home settings once per Home and emits fingerprint with 0 JSON.stringify calls', () => {
        const audienceScopes = new Map([
            [HOME_A, { serverId: HOME_A, accountId: 'acc-a' }],
            [HOME_B, { serverId: HOME_B, accountId: 'acc-b' }],
        ]);
        const accountDeliveryMutesByServerId = {
            [HOME_A]: { scope: audienceScopes.get(HOME_A)!, scopes: [] },
            [HOME_B]: { scope: audienceScopes.get(HOME_B)!, scopes: [] },
        };
        const candidates = Array.from({ length: 60 }, (_, i) => {
            const serverId = i % 2 === 0 ? HOME_A : HOME_B;
            return buildSessionActivityAttention({
                session: createAttentionSession(serverId, `sess-${i}`),
                nowMs: NOW.getTime(),
            });
        });

        const settingsA = accountSettingsParse({});
        const settingsB = accountSettingsParse({});
        const resolveAccountSettings = vi.fn((serverId: string | null | undefined) => {
            if (serverId === HOME_A) return settingsA;
            if (serverId === HOME_B) return settingsB;
            return null;
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const admission = resolveActivitySurfaceDeliveryAdmission({
            candidates,
            surface: 'desktop_overlay',
            resolveAccountSettings,
            localSettings: LOCAL_SETTINGS,
            now: NOW,
            audienceScopes,
            accountDeliveryMutesByServerId,
        });
        expect(admission.candidates).toHaveLength(60);
        // Before fix: 60 calls to resolveAccountSettings and 61 fingerprint JSON.stringify calls
        // (60 per-entry [key, admitted, privacy] + 1 sorted-list fingerprint), plus 60 sessionAddressKey calls.
        // After fix: 2 calls (1 per Home) and 0 fingerprint JSON.stringify calls.
        expect(resolveAccountSettings).toHaveBeenCalledTimes(2);
        const fingerprintStringifies = stringifySpy.mock.calls.filter(
            ([arg]) => Array.isArray(arg)
                && typeof arg[0] === 'string'
                && (arg[0].startsWith('["') || arg[0].startsWith('s:') || arg[0].startsWith('i:')),
        );
        expect(fingerprintStringifies).toHaveLength(0);

        // With explicit_open intent (follow-free), cached plan + zero-stringify path executes 0 JSON.stringify total (was 121).
        stringifySpy.mockClear();
        const explicitAdmission = resolveActivitySurfaceDeliveryAdmission({
            candidates,
            surface: 'desktop_overlay',
            resolveAccountSettings,
            localSettings: LOCAL_SETTINGS,
            now: NOW,
            intent: { kind: 'explicit_open', scope: audienceScopes.get(HOME_A)! },
            audienceScopes,
            accountDeliveryMutesByServerId,
        });
        expect(explicitAdmission.candidates).toHaveLength(30);
        expect(stringifySpy).toHaveBeenCalledTimes(0);

        // Real-change control: muting one candidate changes both admitted set and fingerprint.
        const mutedAdmission = resolveActivitySurfaceDeliveryAdmission({
            candidates,
            surface: 'desktop_overlay',
            resolveAccountSettings,
            localSettings: LOCAL_SETTINGS,
            now: NOW,
            audienceScopes,
            accountDeliveryMutesByServerId: {
                ...accountDeliveryMutesByServerId,
                [HOME_A]: {
                    scope: audienceScopes.get(HOME_A)!,
                    scopes: [{ kind: 'sender_session', sessionId: 'sess-0' }],
                },
            },
        });
        expect(mutedAdmission.candidates).toHaveLength(59);
        expect(mutedAdmission.fingerprint).not.toBe(admission.fingerprint);
    });

    it('buildInboxWorkGroups: memoizes manager-chain walks and avoids Object.keys on identical candidate references', () => {
        // 10 manager chains of depth 5 (50 sessions total)
        const sessionMap = new Map<string, Session>();
        const entries: InboxSessionAttentionEntry[] = [];
        for (let chain = 0; chain < 10; chain += 1) {
            for (let depth = 0; depth < 5; depth += 1) {
                const id = `chain-${chain}-d${depth}`;
                const managerId = depth > 0 ? `chain-${chain}-d${depth - 1}` : undefined;
                const session = createAttentionSession(HOME_A, id, managerId, depth === 0 ? 4 : 0);
                sessionMap.set(id, session);
                entries.push({
                    candidate: buildSessionActivityAttention({ session, nowMs: NOW.getTime() }),
                    pendingPermissions: [],
                    pendingUserActions: [],
                });
            }
        }

        const resolveSession = vi.fn((sessionId: string): SessionPresentationRecord | null => {
            return (sessionMap.get(sessionId) as unknown as SessionPresentationRecord) ?? null;
        });

        const first = buildInboxWorkGroups({
            sessionEntries: entries,
            workflowRuns: [],
            automationRuns: [],
            automationServerId: HOME_A,
            openApprovals: [],
            stalledSessions: [],
            landings: [],
            snoozed: [],
            resolveSession,
            resolveOriginRunId: () => null,
        });
        expect(first).toHaveLength(10);
        // Before fix: walking depth 0..4 for all 50 sessions calls resolveSession ~160 times.
        // After fix: each of the 50 unique sessions is resolved at most once (<= 50).
        expect(resolveSession.mock.calls.length).toBeLessThanOrEqual(50);

        // Second reconciliation with identical references must not allocate Object.keys per candidate.
        const keysSpy = vi.spyOn(Object, 'keys');
        const second = buildInboxWorkGroups({
            sessionEntries: entries,
            workflowRuns: [],
            automationRuns: [],
            automationServerId: HOME_A,
            openApprovals: [],
            stalledSessions: [],
            landings: [],
            snoozed: [],
            resolveSession,
            resolveOriginRunId: () => null,
        }, first);
        expect(second).toBe(first);
        expect(keysSpy).toHaveBeenCalledTimes(0);
    });

    it('sessionViewerAttention: computes viewer signatures with 0 JSON.stringify calls and preserves attention identity on no-op rule matches', () => {
        const sessions = Array.from({ length: 100 }, (_, i) =>
            createAttentionSession(HOME_A, `sig-sess-${i}`),
        );
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const signatures = sessions.map((s) => readSessionViewerAttentionSignature(s));
        expect(signatures).toHaveLength(100);
        expect(stringifySpy).toHaveBeenCalledTimes(0);

        // Real-change control: changing ruleReadStates updates signature.
        const modified = createSessionFixture({
            ...sessions[0],
            viewer: createSessionViewerFixture({
                ...sessions[0]!.viewer,
                ruleReadStates: [
                    { ruleId: 'rule-1', ruleVersion: 3, readState: { state: 'tracking', lastViewedSessionSeq: 5, unreadSince: null } },
                ],
            }),
        } as Partial<Session>);
        expect(readSessionViewerAttentionSignature(modified)).not.toBe(signatures[0]);

        // No-op rule policy keeps exact existing attention reference.
        const quietSession = createSessionFixture({
            id: 'quiet-rule-session',
            serverId: HOME_A,
            viewer: createSessionViewerFixture({
                attention: {
                    needsAttention: true,
                    primary: 'unread',
                    reasons: ['unread'],
                    presentation: 'full',
                },
                readState: { state: 'tracking', lastViewedSessionSeq: 10, unreadSince: null },
            }),
            seq: 10,
        } as Partial<Session>);
        const projected = resolveSessionPersonalAttentionForViewer(
            quietSession,
            NOW.getTime(),
            undefined,
            [{ preset: 'quiet' }],
        );
        expect(projected).toBe(quietSession.viewer!.attention);
    });

    it('notificationChannelCatalogSnapshot: avoids JSON.stringify on steady-state refreshes and preserves exact references', () => {
        const scope = { serverId: HOME_A, accountId: 'acc-1' };
        const channels = Array.from({ length: 10 }, (_, i) => ({
            id: `wh-${i}`,
            v: 1 as const,
            kind: 'webhook' as const,
            topics: NotificationChannelTopicsV1Schema.parse({ ready: true, permissionRequest: true, userActionRequest: true }),
            enabled: true,
            url: `https://hooks.example.test/${i}`,
            signingSecretRef: null,
            readyIncludeMessageText: true,
            requestIncludeMessageText: true,
        }));
        const listener = vi.fn();
        const unsubscribe = subscribeNotificationChannelCatalogSnapshots(listener);
        try {
            applyNotificationChannelCatalogSnapshot(scope, {
                catalog: { status: 'ready', channels, diagnostics: [], revision: 1 },
                rawSettings: {},
                sourceSettingsVersion: 1,
            }, true);
            const baseline = getNotificationChannelCatalogValue(scope);
            expect(listener).toHaveBeenCalledTimes(1);

            const stringifySpy = vi.spyOn(JSON, 'stringify');
            for (let i = 0; i < 20; i += 1) {
                applyNotificationChannelCatalogSnapshot(scope, {
                    catalog: {
                        status: 'ready',
                        channels: channels.map((c) => ({ ...c })),
                        diagnostics: [],
                        revision: 1,
                    },
                    rawSettings: {},
                    sourceSettingsVersion: 1,
                }, true);
            }
            // Before fix: 6 * 20 = 120 JSON.stringify calls. After fix: 0.
            expect(stringifySpy).toHaveBeenCalledTimes(0);
            expect(getNotificationChannelCatalogValue(scope)).toBe(baseline);
            expect(listener).toHaveBeenCalledTimes(1);

            // Real-change control: modifying 1 channel publishes update and notifies listener.
            const updatedChannels = channels.map((c, idx) => (idx === 0 ? { ...c, enabled: false } : { ...c }));
            applyNotificationChannelCatalogSnapshot(scope, {
                catalog: { status: 'ready', channels: updatedChannels, diagnostics: [], revision: 2 },
                rawSettings: {},
                sourceSettingsVersion: 1,
            }, true);
            expect(listener).toHaveBeenCalledTimes(2);
            expect(getNotificationChannelCatalogValue(scope).channels[0]?.enabled).toBe(false);
        } finally {
            unsubscribe();
        }
    });
});
