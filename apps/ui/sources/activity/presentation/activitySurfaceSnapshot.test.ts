import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { buildLiveActivitySnapshots } from '@/activity/adapters/ios/liveActivities/buildLiveActivitySnapshots';
import { t } from '@/text';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { resolveActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';

import { buildActivitySurfaceSnapshot } from './activitySurfaceSnapshot';
import { buildActivityOverviewFromCandidates } from '@/activity/attention/buildActivityOverviewSnapshot';
import { buildWorkflowActivityItem } from '@/activity/source/buildWorkflowActivityItem';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { buildActivityOverviewWithWork, buildActivityWorkFromSource } from '@/activity/source/buildActivityOverviewFromSource';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';

describe('buildActivitySurfaceSnapshot', () => {
    it('nests observed children under the exact Home and parent in widget and Live Activity state', () => {
        const nowMs = 1_000;
        const scope = { serverId: 'home-b', accountId: 'account' };
        const candidates = ['home-a', 'home-b'].map(serverId => buildSessionActivityAttention({ nowMs,
            session: createSessionFixture({
                id: 'shared-parent', serverId, active: true, presence: 'online',
                pendingPermissionRequestCount: 1,
            }),
        }));
        const run = ExecutionRunPublicStateSchema.parse({ runId: 'run', callId: 'call', sidechainId: 'sidechain',
            intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'running', startedAtMs: 100, attention: { kind: 'permission_required', requestIds: ['ask'] },
        });
        const address = { serverId: scope.serverId, sessionId: 'shared-parent' };
        const work = buildActivityWorkFromSource({ scope, executionRuns: [
            { address, run }, { address, run: { ...run, runId: 'other', attention: undefined } },
        ] }, nowMs);
        const overview = buildActivityOverviewWithWork(candidates, work);
        expect(overview.candidates.find(candidate => candidate.serverId === 'home-a')).not.toHaveProperty('executionRun');
        const parent = overview.candidates.find(candidate => candidate.serverId === scope.serverId)!;
        expect(parent.executionRun).toMatchObject({ parent: { kind: 'session', serverId: 'home-b', id: 'shared-parent' },
            subagentCount: 2, waiting: true, children: [{ state: 'waiting' }, { state: 'running' }] });

        const policy = resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: 'status_only' });
        const parentOverview = buildActivityOverviewFromCandidates([parent]);
        const widget = buildActivitySurfaceSnapshot({ overview: parentOverview, sessions: [], policy, nowMs });
        expect(widget.sessions[0]?.executionRun).toEqual({ subagentCount: 2, waiting: true,
            children: [{ state: 'waiting' }, { state: 'running' }] });
        const [activity] = buildLiveActivitySnapshots({ overview: parentOverview, sessions: [], policy, nowMs });
        expect(activity?.executionRun).toEqual(widget.sessions[0]?.executionRun);
    });

    it('selects the highest-priority session as the focus candidate and preserves overview counts', () => {
        const snapshot = buildActivitySurfaceSnapshot({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'unread',
                    seq: 5,
                    latestReadyEventSeq: 5,
                    lastViewedSessionSeq: 2,
                    metadata: {
                        path: '/Users/tester/project/unread',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Unread work', updatedAt: 1 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    seq: 10,
                    lastViewedSessionSeq: 10,
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: {
                        controlledByUser: null,
                        requests: {
                            permission_1: {
                                tool: 'Bash',
                                kind: 'permission',
                                arguments: { command: 'deploy' },
                                createdAt: 950,
                            },
                        },
                    },
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 1 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'thinking',
                    seq: 11,
                    lastViewedSessionSeq: 11,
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
            policy: resolveActivitySurfacePolicy({}),
            nowMs: 1_000,
        });

        expect(snapshot.version).toBe(1);
        expect(snapshot.primary?.sessionId).toBe('permission');
        expect(snapshot.primary?.title).toBe('Permission work');
        expect(snapshot.primary?.attentionState).toBe('permission_required');
        // The default summary surface lists what is asking this Account for something. A running
        // Session is neutral, so it keeps its own running count without occupying a slot.
        expect(snapshot.sessions.map((entry) => entry.sessionId)).toEqual([
            'permission',
            'unread',
        ]);
        expect(snapshot.counts).toMatchObject({
            unread: 1,
            permissionRequired: 1,
            actionRequired: 0,
            thinking: 1,
            totalAttention: 2,
        });
        expect(snapshot.summaryCounts).toEqual({
            attentionCount: 2,
            runningCount: 1,
            permissionCount: 1,
        });
    });

    it('returns an empty primary candidate when there are no sessions', () => {
        const snapshot = buildActivitySurfaceSnapshot({
            sessions: [],
            policy: resolveActivitySurfacePolicy({}),
            nowMs: 1_000,
        });

        expect(snapshot.primary).toBeNull();
        expect(snapshot.sessions).toEqual([]);
        expect(snapshot.counts).toMatchObject({
            unread: 0,
            permissionRequired: 0,
            actionRequired: 0,
            thinking: 0,
            totalAttention: 0,
        });
    });

    it('filters widget sessions by the configured widget mode and hides machine paths when disabled', () => {
        const snapshot = buildActivitySurfaceSnapshot({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: {
                        controlledByUser: null,
                        requests: {
                            permission_1: {
                                tool: 'Bash',
                                kind: 'permission',
                                arguments: { command: 'deploy' },
                                createdAt: 950,
                            },
                        },
                    },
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
                    lastViewedSessionSeq: 1,
                    thinking: false,
                    metadata: {
                        path: '/Users/tester/project/thinking',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Thinking work', updatedAt: 2 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({
                homeScreenWidgetsMode: 'attention',
                homeScreenWidgetsShowMachinePath: false,
            }),
            nowMs: 1_000,
        });

        expect(snapshot.sessions.map((entry) => entry.sessionId)).toEqual(['permission']);
        expect(snapshot.primary?.subtitle).toBeNull();
    });

    it('removes preview text from widget snapshots when previews are disabled but keeps status text', () => {
        const snapshot = buildActivitySurfaceSnapshot({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: {
                        controlledByUser: null,
                        requests: {
                            permission_1: {
                                tool: 'Bash',
                                kind: 'permission',
                                arguments: { command: 'deploy' },
                                createdAt: 950,
                            },
                        },
                    },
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
                homeScreenWidgetsShowPreviewText: false,
            }),
            nowMs: 1_000,
        });

        expect(snapshot.primary?.previewText).toBeNull();
        expect(snapshot.primary?.statusText).toBeTruthy();
    });

    it('routes widget default taps to inbox when the shared tap target is configured for the sessions list', () => {
        const snapshot = buildActivitySurfaceSnapshot({
            sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'permission',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    pendingRequestObservedAt: 950,
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Need your approval', updatedAt: 3 },
                    },
                }),
            ],
            policy: resolveActivitySurfacePolicy({
                activitySurfaceTapTarget: 'open_sessions',
            }),
            nowMs: 1_000,
        });

        expect(snapshot.defaultTarget).toBe('open-inbox');
        expect(snapshot.primary?.target).toBe('open-session:permission');
    });
});

function widgetSession(id: string, ask = false, title = 'PRIVATE title') {
    return createSessionFixture({
        id, serverId: 'home', encryptionMode: 'plain', active: true, presence: 'online',
        thinking: true, thinkingAt: 900, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 900,
        pendingPermissionRequestCount: ask ? 1 : 0,
        ...(ask ? { agentState: { controlledByUser: null, requests: {
            permission: { kind: 'permission', tool: 'Bash', arguments: { command: 'echo PRIVATE' }, createdAt: 950 },
        } } } : {}),
        metadata: { flavor: 'claude', path: '/private', host: 'host', summary: { text: title, updatedAt: 900 } },
    });
}

describe('native widget snapshot contract', () => {
    it('shares the Live Activity work, identity and timer and keeps status-only Sessions generic', () => {
        const sessions = [widgetSession('ask', true)];
        const nowMs = 1_000;
        for (const privacyMode of ['include_preview', 'status_only'] as const) {
            const policy = resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: privacyMode });
            const [live] = buildLiveActivitySnapshots({ sessions, policy, nowMs });
            const widget = buildActivitySurfaceSnapshot({ sessions, policy, nowMs });
            if (!live) throw new Error('Expected a Live Activity for the fixture');
            expect(widget.primary).toMatchObject({
                work: live.work,
                identity: live.identity,
                sinceMs: live.ask?.sinceMs ?? live.turnStartedAtMs,
            });
            expect(widget.staleAt).toBe(live.staleAt);
            expect(widget.defaultRoute).toBe('/session/ask?serverId=home');
            expect(widget.inboxRoute).toBe('/inbox');
            if (privacyMode === 'status_only') {
                expect(widget.primary?.title).toBeTruthy();
                expect(JSON.stringify(widget)).not.toContain('PRIVATE');
                expect(widget.primary?.identity).toEqual({ kind: 'planet', assetKey: 'planet' });
            }
        }
        const running = buildActivitySurfaceSnapshot({
            sessions: [widgetSession('running')],
            policy: resolveActivitySurfacePolicy({ homeScreenWidgetsMode: 'running' }),
            nowMs,
        });
        expect(running.primary).toMatchObject({ work: { bucket: 'working' }, sinceMs: 900 });
    });

    it('serializes the stored fields read by the Swift widget decoder', () => {
        const swift = (name: string) => readFileSync(new URL('../../../widgets/native/' + name, import.meta.url), 'utf8');
        const widgets = swift('HappierActivityWidgets.swift');
        const design = swift('HappierActivityDesign.swift');
        // These structs use synthesized Decodable. Read their stored property names so a
        // rename on either side breaks this test, including fields Swift would silently skip.
        const expectSwiftKeys = (source: string, name: string, value: Record<string, unknown>) => {
            const body = source.match(new RegExp(`^struct ${name}: [^{]+\\{([\\s\\S]*?)^\\}`, 'm'))?.[1] ?? '';
            const keys = [...body.matchAll(/^  let (\w+):/gm)].map((match) => match[1]);
            expect(keys.length, name).toBeGreaterThan(0);
            expect(Object.keys(value), name).toEqual(expect.arrayContaining(keys));
        };
        const snapshot = buildActivitySurfaceSnapshot({
            sessions: [widgetSession('ask', true)],
            policy: resolveActivitySurfacePolicy({ activitySurfaceTapTarget: 'open_sessions' }),
            nowMs: 1_000,
        });
        const json = JSON.parse(JSON.stringify(snapshot));
        expectSwiftKeys(widgets, 'WidgetSurfaceSession', json.primary);
        expectSwiftKeys(widgets, 'WidgetSurfaceSession', json.sessions[0]);
        expectSwiftKeys(widgets, 'WidgetSurfaceCounts', json.summaryCounts);
        expectSwiftKeys(widgets, 'WidgetSurfaceLabels', json.labels);
        expectSwiftKeys(design, 'ActivityWork', json.primary.work);
        expectSwiftKeys(design, 'ActivityIdentity', json.primary.identity);
        expect(json.defaultRoute).toBe(json.inboxRoute);
        expect(json.labels.emptyLine).toBe(t('inbox.work.empty.title'));
        expect(json.labels.staleLabel).toBe('liveActivity.stale');

        // Workflow items: a run on its step and a held step, so every item field the decoder reads is serialized.
        const scope = { serverId: 'home', accountId: 'account' };
        const running = buildWorkflowActivityItem({ id: 'run-a', updatedAt: 990, metadata: null,
            summary: createWorkflowRunSummaryFixture({ id: 'run-a', stepProgress: { completed: 2, total: 5 } }) }, scope)!;
        const held = buildWorkflowActivityItem({ id: 'run-b', updatedAt: 995, metadata: null,
            summary: createWorkflowRunSummaryFixture({ id: 'run-b', state: 'waiting_for_review', attentionRequired: true,
                invocationAttentionRequired: true, heldStep: { invocationId: '018f9427-ce27-4182-8f02-941f590b88ef', label: 'Approve' } }) }, scope)!;
        const withItems = JSON.parse(JSON.stringify(buildActivitySurfaceSnapshot({
            sessions: [], nowMs: 1_000, policy: resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: 'include_preview' }),
            overview: buildActivityOverviewFromCandidates([], [running, held]),
        })));
        const items = Object.assign({}, ...withItems.items);
        // Only a snapshot holding items serializes `items` and `primaryItem`, so it carries the top-level check.
        expectSwiftKeys(widgets, 'WidgetSurfaceSnapshot', withItems);
        expectSwiftKeys(widgets, 'WidgetSurfaceItemSnapshot', items);
        expectSwiftKeys(widgets, 'WidgetItemWorkStatus', items.workStatus);
        expectSwiftKeys(widgets, 'WidgetItemProgress', items.progress);
    });
});
