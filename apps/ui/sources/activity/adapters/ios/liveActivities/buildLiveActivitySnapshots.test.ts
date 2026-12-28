import { countLiveActivityContentBytes, encodeHappierFocusLiveActivityContent } from '@happier-dev/protocol/activity/live/remoteUpdates';
import { describe, expect, it } from 'vitest';

import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { resolveActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import { resolveActivityItemForm } from '@/activity/presentation/activityItemForm';
import { buildActivitySurfaceViewModel } from '@/activity/presentation/buildActivitySurfaceViewModel';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { buildActivityOverviewFromCandidates } from '@/activity/attention/buildActivityOverviewSnapshot';
import { buildWorkflowActivityItem } from '@/activity/source/buildWorkflowActivityItem';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { buildAccountNoticeActivityItem } from '@/activity/source/buildAccountNoticeActivityItem';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { readInboxArtifactEntry } from '@/sync/domains/artifacts/inboxArtifacts';
import { REVIEW_TRIAGE_SOURCE_V1 } from '@happier-dev/triage-protocol';
import { projectHomeWidgetActivitySubjects } from '../widgets/homeWidgetActivitySubjects';
import { projectHomeWidgetEntity, projectHomeWidgetSnapshot } from '../widgets/homeWidgetData';

import { resolveIosActivitySurfacePolicies } from '../runtime/resolveIosActivitySurfacePolicies';
import {
    buildLiveActivitySnapshots,
    buildStableLiveActivitySnapshotFingerprint,
    resolveLiveActivitySnapshotFreshness,
} from './buildLiveActivitySnapshots';

import {
    buildHappierFocusLiveActivityIdentity,
    buildLiveActivityInstanceKey,
} from './liveActivityIdentity';

/** The production Activity identity encoder, so fixtures cannot drift from real keys. */
function liveActivityKey(serverId: string, sessionId: string): string {
    return buildLiveActivityInstanceKey(buildHappierFocusLiveActivityIdentity({ serverId, sessionId }));
}


function pendingAgentState(kind: 'permission' | 'user_action', createdAt = 950) {
    return {
        controlledByUser: null,
        requests: {
            request_1: {
                tool: kind === 'permission' ? 'Bash' : 'Read',
                kind,
                arguments: {},
                createdAt,
            },
        },
    };
}

describe('buildLiveActivitySnapshots', () => {
    it.each(['workflow', 'review', 'triage'] as const)('applies the Session ceiling to %s titles and secondary text', (glyph) => {
        const nowMs = 1_762_000_000_000;
        const scope = { serverId: 'home', accountId: 'account' };
        const summary = createWorkflowRunSummaryFixture({ id: 'run' });
        const workflow = buildWorkflowActivityItem({ id: summary.id, updatedAt: nowMs, summary, metadata: null }, scope)!;
        const privateTitle = `${glyph} title`;
        const safeDetail = "😀\"\\\n".repeat(4096);
        const item = { ...workflow, glyph, title: privateTitle, subtitle: safeDetail };
        const session = createSessionFixture({
            id: 'session', serverId: scope.serverId, active: true,
            metadata: { path: '/workspace', host: 'machine', summary: { text: privateTitle, updatedAt: nowMs } },
        });
        const sessionCandidate = buildSessionActivityAttention({ session, nowMs });
        // The runtime's device policy falls back to status only. The candidate's exact Home
        // admission supplies the effective ceiling, including when it permits more.
        const { liveActivityPolicy: policy } = resolveIosActivitySurfacePolicies({ localSettings: {} });
        expect(policy.privacyMode).toBe('status_only');
        for (const ceiling of ['status_only', 'title_only', 'include_preview'] as const) {
            const resolveCandidatePrivacyMode = () => ceiling;
            const sessionCard = buildActivitySurfaceViewModel({ candidate: sessionCandidate, policy,
                resolveCandidatePrivacyMode, showMachinePath: false, showPreviewText: true, isPrimary: true, liveActivity: {} });
            const [snapshot] = buildLiveActivitySnapshots({
                sessions: [], includeItems: true, nowMs, policy,
                overview: buildActivityOverviewFromCandidates([], [item]), resolveItemPrivacyMode: resolveCandidatePrivacyMode,
            });
            expect(snapshot?.title === privateTitle).toBe(sessionCard.title === privateTitle);
            if (ceiling === 'include_preview') {
                expect(snapshot?.subtitle).toMatch(/^😀/);
                expect(countLiveActivityContentBytes(encodeHappierFocusLiveActivityContent(snapshot))).toBeLessThanOrEqual(4096);
            } else {
                expect(snapshot?.subtitle).toBeNull();
            }
        }
    });

    it.each(['reported', 'settled'] as const)('retains a %s Review as finished', result => {
        const scope = { serverId: 'home', accountId: 'viewer' };
        const artifact = createAccountNoticeArtifactFixture({ ownerAccountId: scope.accountId, header: {
            type: 'decision', resolved: true,
            source: { kind: 'plugin', pluginId: REVIEW_TRIAGE_SOURCE_V1.pluginId, itemId: 'review-a' },
            noticeActivity: { kind: 'review', result, verdictOwed: false, findingsBySeverity: { medium: 4 } },
        } });
        const entry = readInboxArtifactEntry(artifact);
        if (!entry?.notice) throw new Error('Expected a readable Review notice');
        const item = buildAccountNoticeActivityItem(entry.notice, scope, 1_000)!;
        expect(item.workStatus.bucket).toBe('finished');
        const policy = resolveActivitySurfacePolicy({ activityLiveActivitiesEnabled: true, activitySurfacePrivacyMode: 'status_only' });
        const [snapshot] = buildLiveActivitySnapshots({ sessions: [], includeItems: true, nowMs: 1_000,
            policy: { ...policy, liveActivities: { ...policy.liveActivities, enabled: true, strategy: 'dynamic_primary' } },
            overview: buildActivityOverviewFromCandidates([], [item]),
        });
        expect(snapshot).toHaveProperty('item.review', { verdictOwed: false, findingsBySeverity: { medium: 4 }, result });
    });

    it('offers a Session picker mark only when the Session identity is exposed', () => {
        const scope = { serverId: 'home', accountId: 'viewer' };
        const policy = resolveActivitySurfacePolicy({});
        const session = createSessionFixture({ id: 'session', serverId: scope.serverId, encryptionMode: 'plain',
            metadata: { flavor: 'claude', path: '/workspace', host: 'machine' } });
        const candidate = buildSessionActivityAttention({ session, nowMs: 1_000 });
        for (const privacy of ['status_only', 'title_only', 'include_preview'] as const) {
            const [subject] = projectHomeWidgetActivitySubjects({ candidates: [candidate],
                fingerprint: '', privacyModeFor: () => privacy }, new Map([[scope.serverId, scope]]), policy);
            const entity = projectHomeWidgetEntity(subject!);
            if (privacy === 'status_only') expect(entity).not.toHaveProperty('agentId');
            else expect(entity).toMatchObject({ agentId: 'claude' });
        }
    });

    it('keeps an owner timestamp and known Workflow counts in locked item state', () => {
        const nowMs = 1_762_000_000_000;
        const sinceMs = nowMs - 90_000;
        const scope = { serverId: 'private-home', accountId: 'private-account' };
        const summary = createWorkflowRunSummaryFixture({
            id: 'private-run', createdAt: new Date(sinceMs).toISOString(), stepProgress: { completed: 2, total: 5 },
        });
        const workflow = buildWorkflowActivityItem({ id: summary.id, updatedAt: nowMs, summary, metadata: null }, scope)!;
        const policy = resolveActivitySurfacePolicy({ activityLiveActivitiesEnabled: true, activitySurfacePrivacyMode: 'status_only' });
        const snapshot = (item: typeof workflow) => buildLiveActivitySnapshots({
            sessions: [], includeItems: true, nowMs,
            policy: { ...policy, liveActivities: { ...policy.liveActivities, enabled: true, strategy: 'dynamic_primary' } },
            overview: buildActivityOverviewFromCandidates([], [item]),
        })[0];
        expect(snapshot(workflow)).toMatchObject({ item: { sinceMs, progress: { completed: 2, total: 5 } } });
        expect(JSON.stringify(snapshot(workflow))).not.toMatch(/private-(run|home|account)/);
        for (const glyph of ['review', 'triage'] as const) {
            const artifact = createAccountNoticeArtifactFixture({
                ownerAccountId: scope.accountId,
                header: { type: 'decision', source: { kind: 'plugin', pluginId: REVIEW_TRIAGE_SOURCE_V1.pluginId, itemId: 'private-item' },
                    ...(glyph === 'review' && { reviewAttention: { requestedVerdict: true, subjectKind: 'comparison' } }),
                    noticeActivity: glyph === 'review'
                        ? { kind: 'review', findingsBySeverity: { blocker: 1, low: 2 }, blockingCount: 1, verdictOwed: true }
                        : { kind: 'triage', sourceLabel: 'Project issues', outstanding: 4, partial: true,
                            headTitle: 'First task', tailTitles: ['Second task'] },
                },
            });
            const entry = readInboxArtifactEntry({ ...artifact, createdAt: sinceMs, updatedAt: nowMs });
            if (!entry?.notice) throw new Error('Expected an Account notice');
            const item = buildAccountNoticeActivityItem(entry.notice, scope, nowMs)!;
            const live = snapshot(item);
            expect(live).toMatchObject({ item: { glyph, sinceMs } });
            if (glyph === 'review') {
                expect(live).toHaveProperty('item.review', { findingsBySeverity: { blocker: 1, low: 2 }, blockingCount: 1, verdictOwed: true });
            } else {
                expect(item.triage).toEqual({ sourceLabel: 'Project issues', outstanding: 4, partial: true,
                    headTitle: 'First task', tailTitles: ['Second task'] });
                expect(live).toHaveProperty('item.triage', { outstanding: 4, partial: true });
                for (const privacy of ['status_only', 'title_only', 'include_preview'] as const) {
                    const [subject] = projectHomeWidgetActivitySubjects({
                        items: [item], candidates: [], fingerprint: '', privacyModeFor: () => privacy,
                    }, new Map([[scope.serverId, scope]]), policy);
                    expect(subject?.kind).toBe('triage');
                    expect(projectHomeWidgetSnapshot(subject!, false).data).toMatchObject({
                        template: 'list', count: { atLeast: 4 },
                        rows: privacy === 'status_only' ? [] : [{ title: 'First task' }, { title: 'Second task' }],
                    });
                }
            }
            expect(live).not.toHaveProperty('item.progress');
            expect(JSON.stringify(live)).not.toContain('private-item');
        }
    });

    it('selects an urgent Workflow in the existing dynamic slot and keeps Lock Screen content status-only', () => {
        const summary = createWorkflowRunSummaryFixture({
            id: 'private-run', state: 'waiting_for_review', attentionRequired: true, invocationAttentionRequired: true,
            heldStep: { invocationId: '018f9427-ce27-4182-8f02-941f590b88ef', label: 'PRIVATE-STEP' },
            stepProgress: { completed: 1, total: 4 },
        });
        const item = buildWorkflowActivityItem({ id: summary.id, updatedAt: 950, summary, metadata: null },
            { serverId: 'private-home', accountId: 'private-account' })!;
        const policy = resolveActivitySurfacePolicy({ activityLiveActivitiesEnabled: true, activitySurfacePrivacyMode: 'status_only' });
        const snapshots = buildLiveActivitySnapshots({ sessions: [], includeItems: true, nowMs: 1_000,
            policy: { ...policy, liveActivities: { ...policy.liveActivities, enabled: true, strategy: 'dynamic_primary' } },
            overview: buildActivityOverviewFromCandidates([], [item]),
        });
        expect(snapshots).toMatchObject([{ sessionId: null, serverId: null, attentionState: 'action_required',
            item: { kind: 'workflow_run', template: 'status', progress: { completed: 1, total: 4 } }, allowActionButtons: false,
        }]);
        // The Run owner has no hold-entry time; the Run's age must not read as time waiting on you.
        expect(snapshots[0]).not.toHaveProperty('item.sinceMs');
        expect(JSON.stringify(snapshots)).not.toMatch(/private-(run|home|account)|PRIVATE-STEP/);
    });
    it('carries the shared safe structural context independently of locked private content', () => {
        const session = createSessionFixture({
            encryptionMode: 'e2ee',
            encryptedContentAvailability: 'encrypted_access_pending',
            id: 'locked-context',
            serverId: 'home-b',
            active: true,
            presence: 'online',
            pendingPermissionRequestCount: 1,
            agentState: pendingAgentState('permission'),
            metadata: {
                path: '/private/PRIVATE-WORKSPACE-SENTINEL',
                host: 'PRIVATE-HOST-SENTINEL',
                summary: { text: 'PRIVATE-TITLE-SENTINEL', updatedAt: 3 },
            },
        });
        const contextLine = 'Home B · Offline · Last updated 18m ago · Developers · Assigned to you · Encrypted access pending';
        const candidate = {
            ...buildSessionActivityAttention({ session, nowMs: 1_000 }),
            context: {
                address: { serverId: 'home-b', sessionId: session.id },
                segments: contextLine.split(' · ').map((label, index) => ({
                    kind: (['home', 'freshness', 'freshness', 'audience', 'responsibility', 'content_availability'] as const)[index]!,
                    label,
                })),
                contextLine,
                accessibilityContext: contextLine,
                workspace: null,
                mayShowDecryptedContent: false,
            },
        };

        const snapshot = buildLiveActivitySnapshots({
            sessions: [session],
            overview: {
                candidates: [candidate],
                counts: { unread: 0, permissionRequired: 1, actionRequired: 0, thinking: 0, totalAttention: 1 },
            },
            policy: resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: 'status_only' }),
            nowMs: 1_000,
        })[0]!;

        expect(snapshot.subtitle).toBe(contextLine);
        expect(JSON.stringify(snapshot)).not.toContain('PRIVATE-');
    });
    it('does not promote ready unread sessions into focused live activities when includeReady is disabled', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'unread',
                    seq: 5,
                    lastViewedSessionSeq: 2,
                    metadata: {
                        path: '/Users/tester/project/unread',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Unread work', updatedAt: 3 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'thinking',
                    active: true,
                    presence: 'online',
                    thinking: true,
                    thinkingAt: 950,
                    metadata: {
                        path: '/Users/tester/project/thinking',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Thinking work', updatedAt: 2 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({
                liveActivitiesMode: 'focused',
                liveActivitiesIncludeReady: false,
                liveActivitiesIncludeThinking: true,
            }),
            nowMs: 1_000,
        });

        expect(snapshots.map((snapshot) => snapshot.sessionId)).toEqual(['thinking']);
    });

    it('builds one live activity entry per selected session', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'action',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingUserActionRequestCount: 1,
                    agentState: pendingAgentState('user_action'),
                    metadata: {
                        path: '/Users/tester/project/action',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Action work', updatedAt: 2 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'thinking',
                    active: true,
                    presence: 'online',
                    thinking: true,
                    thinkingAt: 950,
                    metadata: {
                        path: '/Users/tester/project/thinking',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Thinking work', updatedAt: 1 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({
                liveActivitiesMode: 'attention',
                liveActivitiesMaxConcurrent: 2,
                liveActivitiesIncludeThinking: false,
                activitySurfaceTapTarget: 'open_sessions',
                activitySurfacePrivacyMode: 'include_preview',
            }),
            nowMs: 1_000,
        });

        expect(snapshots).toHaveLength(2);
        expect(snapshots.map((snapshot) => snapshot.sessionId)).toEqual(['permission', 'action']);
        expect(snapshots[0]).toMatchObject({
            overflowCount: 0,
            defaultTarget: 'open-inbox',
            previewText: 'Permission work',
        });
        expect(snapshots[1]).toMatchObject({
            overflowCount: 0,
            defaultTarget: 'open-inbox',
            previewText: 'Action work',
        });
    });

    it('carries the action-button preference into the live activity snapshot', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({
                liveActivitiesAllowActionButtons: false,
            }),
            nowMs: 1_000,
        });

        expect(snapshots[0]).toMatchObject({
            allowActionButtons: false,
        });
    });

    it('pins the preferred primary session even in focused mode when pinned-primary strategy is requested', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'action',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingUserActionRequestCount: 1,
                    agentState: pendingAgentState('user_action'),
                    metadata: {
                        path: '/Users/tester/project/action',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Action work', updatedAt: 2 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({
                liveActivitiesMode: 'focused',
                liveActivitiesMaxConcurrent: 2,
                liveActivitiesStrategy: 'pinned_primary',
            }),
            preferredPrimaryAddress: { serverId: 'server-a', sessionId: 'action' },
            nowMs: 1_000,
        });

        expect(snapshots.map((snapshot) => snapshot.sessionId)).toEqual(['action']);
        expect(snapshots[0]?.overflowCount).toBe(1);
    });

    it('uses the provided clock for the rendered session status text', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'thinking',
                    active: true,
                    presence: 'online',
                    metadata: {
                        path: '/Users/tester/project/thinking',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Thinking work', updatedAt: 3 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({
                liveActivitiesMode: 'running',
                liveActivitiesIncludeThinking: true,
                liveActivitiesIncludeReady: false,
            }),
            nowMs: 1_000,
        });

        expect(snapshots[0]?.statusText).not.toBe('online');
    });

    it('drops live-activity preview text when previews are disabled while preserving status text', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Need your approval', updatedAt: 3 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({
                activitySurfacePrivacyMode: 'include_preview',
                liveActivitiesShowPreviewText: false,
            }),
            nowMs: 1_000,
        });

        expect(snapshots[0]?.previewText).toBeNull();
        expect(snapshots[0]?.attentionState).toBe('permission_required');
    });

    it('adds a stale timestamp to live activity snapshots', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({}),
            nowMs: 1_000,
        });

        expect(snapshots[0]?.staleAt).toBe(1_801_000);
    });

    it('uses the shared live activity stale window for snapshot stale timestamps', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({}),
            staleAfterMs: 60_000,
            nowMs: 1_000,
        });

        expect(snapshots[0]?.staleAt).toBe(61_000);
    });

    it('uses status-only privacy for lock-screen live activity snapshots by default', () => {
        const { liveActivityPolicy } = resolveIosActivitySurfacePolicies({
            localSettings: {},
        });
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
            ],
            policy: liveActivityPolicy,
            nowMs: 1_000,
        });

        expect(snapshots[0]?.title).not.toBe('Permission work');
        expect(snapshots[0]?.previewText).toBeNull();
        expect(snapshots[0]?.statusText).toBeNull();
    });

    it('keeps private E2EE transcript details out of remote Live Activity snapshots', () => {
        const privateTranscriptSummary = 'SECRET_E2EE_APPROVAL_CONTEXT';
        const { liveActivityPolicy } = resolveIosActivitySurfacePolicies({
            localSettings: {
                activitySurfacePrivacyMode: 'status_only',
                liveActivitiesShowPreviewText: true,
            },
        });
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'e2ee',
                    encryptedContentAvailability: 'ready',
                    id: 'private-session',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/private',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: privateTranscriptSummary, updatedAt: 3 },
                    },
                }),
            ],
            policy: liveActivityPolicy,
            nowMs: 1_000,
        });

        expect(JSON.stringify(snapshots)).not.toContain(privateTranscriptSummary);
        expect(snapshots[0]?.previewText).toBeNull();
        expect(snapshots[0]?.statusText).toBeNull();
    });

    it('classifies snapshots as stale only after their stale timestamp has elapsed', () => {
        const snapshot = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({}),
            nowMs: 1_000,
        })[0]!;

        expect(resolveLiveActivitySnapshotFreshness(snapshot, 1_800_999)).toBe('fresh');
        expect(resolveLiveActivitySnapshotFreshness(snapshot, 1_801_000)).toBe('stale');
    });

    it('classifies quiet and urgent snapshots with the Live Activity template metadata', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'thinking',
                    active: true,
                    presence: 'online',
                    thinking: true,
                    thinkingAt: 950,
                    metadata: {
                        path: '/Users/tester/project/thinking',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Thinking work', updatedAt: 2 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({
                liveActivitiesMode: 'running',
                liveActivitiesStrategy: 'session_specific',
                liveActivitiesMaxConcurrent: 2,
                liveActivitiesIncludeThinking: true,
            }),
            nowMs: 1_000,
        });

        expect(snapshots.map((snapshot) => ({
            sessionId: snapshot.sessionId,
            presentationTemplate: snapshot.presentationTemplate,
            apnsPriority: snapshot.apnsPriority,
            relevanceScore: snapshot.relevanceScore,
        }))).toEqual([
            {
                sessionId: 'permission',
                presentationTemplate: 'urgentAttention',
                apnsPriority: 10,
                relevanceScore: 90,
            },
            {
                sessionId: 'thinking',
                presentationTemplate: 'quietFocus',
                apnsPriority: 5,
                relevanceScore: 70,
            },
        ]);
    });

    it('surfaces a failed session above one that is merely waiting on a permission', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'failed',
                    viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }),
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    latestTurnStatus: 'failed',
                    latestTurnStatusObservedAt: 900,
                    metadata: {
                        path: '/Users/tester/project/failed',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Failed work', updatedAt: 4 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({
                liveActivitiesMode: 'running',
                liveActivitiesStrategy: 'session_specific',
                liveActivitiesMaxConcurrent: 2,
                liveActivitiesIncludeThinking: true,
            }),
            nowMs: 1_000,
        });

        const failed = snapshots.find((snapshot) => snapshot.sessionId === 'failed');
        const permission = snapshots.find((snapshot) => snapshot.sessionId === 'permission');

        expect(failed?.relevanceScore).toBeGreaterThan(permission?.relevanceScore ?? 0);
        expect(failed?.presentationTemplate).toBe('urgentAttention');
        expect(failed?.apnsPriority).toBe(10);
    });

    it('includes a server-scoped live activity identity key', () => {
        const snapshots = buildLiveActivitySnapshots({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    serverId: 'server-a',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: pendingAgentState('permission'),
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({}),
            nowMs: 1_000,
        });

        expect(snapshots[0]).toMatchObject({
            serverId: 'server-a',
            activityName: 'HappierFocusLiveActivity',
            activityInstanceKey: liveActivityKey('server-a', 'permission'),
            defaultTarget: 'open-session:permission?serverId=server-a',
            sessionTarget: 'open-session:permission?serverId=server-a',
        });
    });

    it('builds a stable fingerprint that ignores generated time', () => {
        const session = createSessionFixture({
     encryptionMode: 'plain',
            id: 'permission',

            serverId: 'server-a',
        active: true,
        presence: 'online',
        pendingPermissionRequestCount: 1,
        agentState: pendingAgentState('permission'),
        metadata: {
                path: '/Users/tester/project/permission',
                host: 'tester.local',
                homeDir: '/Users/tester',
                summary: { text: 'Permission work', updatedAt: 3 },
            },
        });
        const first = buildLiveActivitySnapshots({
            sessions: [session],
            policy: resolveActivitySurfacePolicy({}),
            nowMs: 1_000,
        });
        const second = buildLiveActivitySnapshots({
            sessions: [session],
            policy: resolveActivitySurfacePolicy({}),
            nowMs: 2_000,
        });

        expect(buildStableLiveActivitySnapshotFingerprint(first[0]!))
            .toBe(buildStableLiveActivitySnapshotFingerprint(second[0]!));
    });
});

it('marks the parent call as failed when a child step has the same ordinal as a completed parent step', () => {
    const observation = (recordId: string, lifecycle: 'completed' | 'failed') =>
        ({ recordId, lifecycle, sequence: '1', attempt: '1', contentRevision: '1' });
    const summary = createWorkflowRunSummaryFixture({
        state: 'failed',
        stepProgress: { completed: 1, total: 2, destinations: [
            { sourceKey: '$root', blockId: 'prepare', ordinal: 1, name: 'Prepare', sessionIds: [],
                observation: observation('018f9427-ce27-4182-8f02-941f590b88ea', 'completed') },
            { sourceKey: '$root', blockId: 'deploy', ordinal: 2, name: 'Deploy', sessionIds: [],
                observation: observation('018f9427-ce27-4182-8f02-941f590b88eb', 'failed') },
            { sourceKey: 'builtin:child', blockId: 'upload', ordinal: 1, name: 'Upload', sessionIds: [],
                observation: observation('018f9427-ce27-4182-8f02-941f590b88ec', 'failed') },
        ] },
    });
    const item = buildWorkflowActivityItem(
        { id: summary.id, updatedAt: 1_000, summary, metadata: null }, { serverId: 'home', accountId: 'account' },
    );
    expect(item && resolveActivityItemForm(item)).toMatchObject({
        kind: 'rail', names: ['Prepare', 'Deploy'], states: ['done', 'failed'],
    });
});

it('projects the Run observations and the other admitted forms through the privacy ceiling', () => {
    const scope = { serverId: 'home', accountId: 'account' };
    const invocationId = '018f9427-ce27-4182-8f02-941f590b88ef';
    const observation = (recordId: string, lifecycle: 'waiting_for_review' | 'failed') =>
        ({ recordId, lifecycle, sequence: '1', attempt: '1', contentRevision: '1' });
    const summary = createWorkflowRunSummaryFixture({
        state: 'waiting_for_review', attentionRequired: true,
        heldStep: { invocationId, label: 'Review it' },
        stepProgress: { completed: 0, total: 2, destinations: [
            { sourceKey: '$root', blockId: 'first', ordinal: 1, name: 'Test', sessionIds: [],
                observation: observation('018f9427-ce27-4182-8f02-941f590b88ee', 'failed') },
            { sourceKey: '$root', blockId: 'second', ordinal: 2, name: 'Deploy', sessionIds: [],
                observation: observation(invocationId, 'waiting_for_review') },
        ] },
    });
    const workflow = buildWorkflowActivityItem({ id: summary.id, updatedAt: 1_000, summary, metadata: null }, scope)!;
    const review = { ...workflow, subject: { kind: 'account_notice', artifactId: 'a', pluginId: 'p', itemId: 'i' } as const,
        activityInstanceKey: 'review', priority: workflow.priority - 1, glyph: 'review' as const };
    const overview = buildActivityOverviewFromCandidates([], [review, workflow]);
    function project(privacyMode: 'include_preview' | 'title_only' | 'status_only') {
        const policy = resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: privacyMode });
        return buildLiveActivitySnapshots({ overview, policy, sessions: [], includeItems: true, nowMs: 1_000 })[0];
    }
    expect(project('title_only')).toMatchObject({
        previewCeiling: 'title_only',
        item: { workflow: { stepNames: ['Test', 'Deploy'], currentStepIndex: 1, heldStepIndex: 1, failedStepIndex: 0 } },
        otherItems: [{ kind: 'account_notice', glyph: 'review', form: 'needs_you' }],
    });
    expect(project('status_only')).toMatchObject({ item: { workflow: { heldStepIndex: 1, failedStepIndex: 0 } } });
    expect(project('status_only')).not.toHaveProperty('item.workflow.stepNames');
    // The held step's label is the ask the island leads with, and only where previews show.
    expect(project('include_preview')).toMatchObject({ askHeadline: 'Review it' });
    expect(project('title_only')).not.toHaveProperty('askHeadline');
});
