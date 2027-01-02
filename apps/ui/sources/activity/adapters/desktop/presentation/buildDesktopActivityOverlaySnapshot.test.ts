import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { buildSessionPermissionRespondRpcParamsV1, NativePermissionChoicesV1Schema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { SESSION_STATUS_LABEL_KEYS_V1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';

import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { presentSessionAwarenessStateV1 } from '@/utils/sessions/sessionUtils';
import { resolveActivitySurfacePolicy } from '@/activity/attention/resolveActivitySurfacePolicy';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { buildActivitySurfaceSnapshot } from '@/activity/presentation/activitySurfaceSnapshot';
import { buildLiveActivitySnapshots } from '@/activity/adapters/ios/liveActivities/buildLiveActivitySnapshots';
import { buildActivityOverviewFromCandidates } from '@/activity/attention/buildActivityOverviewSnapshot';
import { buildActivityOverviewFromSource } from '@/activity/source/buildActivityOverviewFromSource';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { buildDesktopActivityOverlayModel } from '@/activity/adapters/desktop/presentation/buildDesktopActivityOverlayModel';
import type { DesktopOverlayPolicy } from '@/activity/adapters/desktop/runtime/resolveDesktopOverlayPolicy';
import { activityInstanceKey } from '@/sync/domains/session/sessionAddress';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createSessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { ConnectedServiceQuotaSummary } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';

import { buildDesktopActivityOverlaySnapshot } from './buildDesktopActivityOverlaySnapshot';
import type { DesktopActivityOverlaySource } from '../runtime/useDesktopActivityOverlaySource';
import { buildDesktopActivityOverlayRequestSnapshots } from './snapshot/buildDesktopActivityOverlayRequestSnapshots';
import { resolveDesktopActivityOverlayRequestCardActions } from '../ui/cards/resolveDesktopActivityOverlayCardActions';
import { ResolvedMcpToolIdentityV1Schema } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';

const EMPTY_SHARED_ACTIVITY = { visible: false, activity: 'quiet', word: '', entries: [], tray: [] } as const;

function createDesktopPolicy(overrides: Partial<DesktopOverlayPolicy> = {}): DesktopOverlayPolicy {
    return {
        enabled: true,
        visibilityMode: 'attention_only',

        alwaysOnTop: true,

        hoverExpandDelayMs: 500,

        dock: 'top',
        idle: 'tip',
        notchConversationPresentation: 'overlay',

        quickReplyPhrases: ['Continue', 'OK', 'Explain', 'Retry'],
        ...overrides,
    };
}

function createOverlaySource(params: Readonly<{
    sessions: ReadonlyArray<ReturnType<typeof createSessionFixture>>;
    quotaSummaries?: ReadonlyArray<ConnectedServiceQuotaSummary>;
}>): DesktopActivityOverlaySource {
    const sessions = params.sessions.map((session) => ({
        ...session,
        serverId: session.serverId ?? 'server-1',
    }));
    return {
        isDataReady: true,
        sessionsById: Object.fromEntries(sessions.map((session) => [session.id, session])),
        sessionListRowsByServerId: {
            'server-1': Object.fromEntries(
                sessions.map((session) => [session.id, buildSessionListRenderableFromSession(session)]),
            ),
        },
        ordinarySessionListMembershipByServerId: {
            'server-1': sessions.map((session) => session.id),
        },
        sessionListIndexByServerId: {
            'server-1': sessions.map((session) => ({
                type: 'session' as const,
                sessionId: session.id,
                serverId: 'server-1',
            })),
        },
        concurrentSessionListCacheByServerId: {},
        activeServerId: 'server-1',
        activeServer: {
            serverId: 'server-1',
            serverUrl: 'https://server-1.example.test',
            generation: 1,
        },
        quotaSummaries: params.quotaSummaries ?? [],
    };
}

describe('buildDesktopActivityOverlaySnapshot', () => {
    it('localizes the shared Session labels in the native extension', () => {
        const file = new URL('../../../../../widgets/native/LiveActivity.xcstrings', import.meta.url);
        const catalog = JSON.parse(readFileSync(file, 'utf8')) as {
            strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }>;
        };
        const locales = Object.keys(catalog.strings['liveActivity.allowOnce'].localizations);
        for (const key of Object.values(SESSION_STATUS_LABEL_KEYS_V1)) {
            expect(Object.keys(catalog.strings[key]?.localizations ?? {}).sort(), key).toEqual([...locales].sort());
            expect(catalog.strings[key].localizations.en.stringUnit.value, key).toBe(t(key));
        }
    });

    it.each([
        ['permission_required', 'needs_you', 'status.permissionRequired'],
        ['action_required', 'needs_you', 'status.actionRequired'],
        ['action_required', 'needs_you', 'workStatus.words.question'],
        ['thinking', 'working', 'status.working'],
        ['finished_unseen', 'finished', 'workStatus.buckets.finished'],
        ['waiting', 'idle', 'status.online'],
        ['disconnected', 'offline', 'status.disconnected'],
        ['failed', 'idle', 'status.error'],
    ] as const)('preserves the Session owner label on every surface for %s', (state, bucket, labelKey) => {
        const nowMs = 1_000;
        const question = labelKey === 'workStatus.words.question';
        const session = createSessionFixture({
            id: 'activity-label', serverId: 'server-1', encryptionMode: 'plain', active: true, presence: 'online',
            ...(question && {
                pendingUserActionRequestCount: 1, pendingRequestObservedAt: 950,
                agentState: { controlledByUser: null, requests: {
                    question: { tool: 'AskUserQuestion', kind: 'user_action', createdAt: 950, arguments: {} },
                } },
            }),
        });
        const source = createOverlaySource({ sessions: [session] });
        const policy = resolveActivitySurfacePolicy({
            activitySurfacePrivacyMode: 'include_preview', homeScreenWidgetsMode: 'summary',
        });
        const base = buildSessionActivityAttention({ session, nowMs });
        const presented = presentSessionAwarenessStateV1(state);
        const word = question ? base.workStatus.word : presented.statusText;
        const attentionType = state === 'permission_required' ? 'approval' : state === 'action_required' ? 'decision' : 'update';
        const overview = buildActivityOverviewFromCandidates([{ ...base, attentionState: state, hasAttention: true,
            statusLabelKey: question ? base.statusLabelKey : presented.statusLabelKey,
            reasons: { ...base.reasons, isThinking: true },
            workStatus: { ...base.workStatus, state, bucket, word, attentionType } }]);
        const [island] = buildLiveActivitySnapshots({ sessions: [session], overview, policy, nowMs });
        const widget = buildActivitySurfaceSnapshot({ sessions: [session], overview, policy, nowMs }).sessions[0];
        const notch = buildDesktopActivityOverlaySnapshot({
            source, sourceOverview: overview, activityPolicy: policy,
            desktopPolicy: createDesktopPolicy({ visibilityMode: 'always_when_enabled' }), nowMs,
        }).sessions[0];
        expect([island?.statusLabelKey, widget?.statusLabelKey, notch?.statusLabelKey]).toEqual([labelKey, labelKey, labelKey]);
        expect(widget?.statusText).toBe(word);
        expect(notch?.statusText).toBe(word);
    });

    it('delivers the same Workflow item to the notch and widget with an opaque open target under status-only privacy', () => {
        const scope = { serverId: 'server-1', accountId: 'account-1' };
        const summary = createWorkflowRunSummaryFixture({
            id: 'private-run', state: 'waiting_for_review', attentionRequired: true, invocationAttentionRequired: true,
            heldStep: { invocationId: '018f9427-ce27-4182-8f02-941f590b88ef', attempt: '0', label: 'Private step' },
        });
        const source = { ...createOverlaySource({ sessions: [] }), nonSession: { scope,
            workflowRuns: [{ id: summary.id, updatedAt: 950, metadata: null, summary }] } };
        const overview = buildActivityOverviewFromSource({ source, nowMs: 1_000 });
        const policy = resolveActivitySurfacePolicy({ widgetsEnabled: true, activitySurfacePrivacyMode: 'status_only' });
        const desktopPolicy = createDesktopPolicy();
        const notch = buildDesktopActivityOverlayModel({ policy: desktopPolicy, sharedActivity: EMPTY_SHARED_ACTIVITY,
            snapshot: buildDesktopActivityOverlaySnapshot({ source, sourceOverview: overview, activityPolicy: policy, desktopPolicy }) });
        const widget = buildActivitySurfaceSnapshot({ sessions: [], overview, policy });

        expect(overview.items?.[0]).toMatchObject({ scope, openTarget: {
            kind: 'workflow_run', serverId: scope.serverId, id: summary.id,
            invocationId: summary.heldStep?.invocationId, invocationAttempt: '0',
        } });
        expect(notch.visible).toBe(true);
        // The notch only adds where each item reads among its Session rows (none here: after every row).
        expect(notch.expanded.items).toEqual(widget.items?.map(item => ({ ...item, beforeRowKey: null })));
        expect(widget.primaryItem).toMatchObject({ subjectKind: 'workflow_run', template: 'status', subtitle: null,
            interactionTarget: expect.stringMatching(/^open-activity-item:[a-f0-9]{64}$/) });
        expect(JSON.stringify(widget.items)).not.toContain('private-run');
        expect(JSON.stringify(widget.items)).not.toContain('Private step');

        const nextSummary = createWorkflowRunSummaryFixture({ ...summary,
            heldStep: { invocationId: '018f9427-ce27-4182-8f02-941f590b88ee', attempt: '1', label: 'Another step' },
        });
        const nextOverview = buildActivityOverviewFromSource({ source: { ...source, nonSession: { scope,
            workflowRuns: [{ id: nextSummary.id, updatedAt: 960, metadata: null, summary: nextSummary }] } }, nowMs: 1_010 });
        const nextItem = buildActivitySurfaceSnapshot({ sessions: [], overview: nextOverview, policy }).primaryItem;
        expect(nextItem?.key).toBe(widget.primaryItem?.key);
        expect(nextItem?.interactionTarget).not.toBe(widget.primaryItem?.interactionTarget);
    });
    it('projects native approval choices into the desktop request snapshot', () => {
        const nativeChoices = NativePermissionChoicesV1Schema.parse({
            requirementId: 'native-overlay-request',
            source: 'native-agent',
            choices: [
                { id: 'allow_once', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
                { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' } },
            ],
        });
        const session = createSessionFixture({ id: 'native-overlay', serverId: 'server-1', active: true,
            metadata: { path: '/tmp/native-overlay', host: 'qa', flavor: 'codex' },
            agentState: { requests: { ask: { tool: 'Bash', kind: 'permission', arguments: { command: 'pwd' },
                nativeChoices, createdAt: 950 } } },
        });
        const candidate = buildSessionActivityAttention({ session, nowMs: 1_000 });
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({ sessions: [session] }),
            sourceOverview: { candidates: [candidate], counts: { unread: 0, permissionRequired: 1, actionRequired: 0, thinking: 0, totalAttention: 1 } },
            activityPolicy: resolveActivitySurfacePolicy({}), desktopPolicy: createDesktopPolicy(), nowMs: 1_000,
        });

        expect(snapshot.permissionRequests[0]?.permissionChoices?.map(choice => choice.id)).toEqual(['allow_once', 'deny']);
    });

    it('keeps the Session catalog Always allow choice for an external MCP ask', () => {
        const mcpTool = ResolvedMcpToolIdentityV1Schema.parse({ server: 'github', tool: 'edit_file',
            item: { serverId: 'github' }, serverTitle: 'GitHub',
            decision: { exposed: true, approval: 'ask', effectClass: 'unknown', source: 'server_default' } });
        const session = createSessionFixture({ id: 'mcp-session', serverId: 'server-1', active: true,
            metadata: { path: '/tmp/notch-choice-parity', host: 'qa', flavor: 'claude' },
            agentState: { requests: { mcp: { tool: 'mcp__github__edit_file', kind: 'permission',
                arguments: {}, mcpTool, createdAt: 950 } } },
        });
        const source = { ...createOverlaySource({ sessions: [session] }),
            audienceScopes: new Map([['server-1', { serverId: 'server-1', accountId: 'account-1' }]]) };
        const snapshot = buildDesktopActivityOverlaySnapshot({ source,
            sourceOverview: { candidates: [buildSessionActivityAttention({ session, nowMs: 1_000 })],
                counts: { unread: 0, permissionRequired: 1, actionRequired: 0, thinking: 0, totalAttention: 1 } },
            activityPolicy: resolveActivitySurfacePolicy({}), desktopPolicy: createDesktopPolicy(), nowMs: 1_000 });
        expect(snapshot.permissionRequests[0]?.permissionChoices?.map(choice => choice.id)).toContain('mcp_always_allow');
        const model = buildDesktopActivityOverlayModel({ snapshot, policy: createDesktopPolicy(), sharedActivity: EMPTY_SHARED_ACTIVITY });
        const card = model.expanded.cards?.find(card => card.kind === 'permission_request');
        expect(card?.actions?.find(action => action.id === 'mcp_always_allow')).toMatchObject({
            actionIdentifier: 'overlay-mcp-always-allow', data: { sessionId: 'mcp-session', requestId: 'mcp', serverId: 'server-1' },
        });
    });
    it('names a Happier Action ask by the title its card shows, never the raw tool id', () => {
        const session = createSessionFixture({ id: 'action-session', serverId: 'server-1', active: true,
            metadata: { path: '/tmp/action-ask', host: 'qa', flavor: 'claude' },
            agentState: { requests: { spec: { tool: 'mcp__happier__action_spec_get', kind: 'permission',
                arguments: { id: 'session.list' }, createdAt: 950 } } },
        });
        const snapshot = buildDesktopActivityOverlaySnapshot({ source: createOverlaySource({ sessions: [session] }),
            sourceOverview: { candidates: [buildSessionActivityAttention({ session, nowMs: 1_000 })],
                counts: { unread: 0, permissionRequired: 1, actionRequired: 0, thinking: 0, totalAttention: 1 } },
            activityPolicy: resolveActivitySurfacePolicy({}), desktopPolicy: createDesktopPolicy(), nowMs: 1_000 });
        const request = snapshot.permissionRequests[0];
        const title = t('actionPresentation.titles.action_spec_get');
        expect(request?.toolLabel).toBe(title);
        expect(request?.summary).toBe(t('tools.common.permissionSummary.required', { tool: title }));
        expect(request?.title).toBe(request?.summary);
    });
    it.each([
        { flavor: 'codex', ownerMetadata: false }, { flavor: 'claude', ownerMetadata: false },
        { flavor: 'codex', ownerMetadata: true }, { flavor: 'claude', ownerMetadata: true },
    ])('offers the Session choices for a $flavor file edit (owner metadata: $ownerMetadata), including scoped grants and Stop', ({ flavor, ownerMetadata }) => {
        const session = createSessionFixture({ id: 'edit-session', active: true,
            metadata: { path: '/tmp/notch-choice-parity', host: 'qa', ...(ownerMetadata ? {} : { flavor }) },
            ...(ownerMetadata ? { metadataLayoutVersion: 1, ownerMetadataView: { path: '/tmp/notch-choice-parity', host: 'qa', flavor } } : {}),
            agentState: { requests: { edit: { tool: 'Edit', kind: 'permission',
                arguments: { file_path: '/tmp/notch-choice-parity/file.txt', old_string: 'before', new_string: 'after' },
                createdAt: 950 } } },
        });
        const candidate = buildSessionActivityAttention({ session, nowMs: 1_000 });
        const snapshot = buildDesktopActivityOverlaySnapshot({ source: createOverlaySource({ sessions: [session] }),
            sourceOverview: { candidates: [candidate], counts: { unread: 0, permissionRequired: 1, actionRequired: 0, thinking: 0, totalAttention: 1 } },
            activityPolicy: resolveActivitySurfacePolicy({}), desktopPolicy: createDesktopPolicy(), nowMs: 1_000 });
        const model = buildDesktopActivityOverlayModel({ snapshot, policy: createDesktopPolicy(), sharedActivity: EMPTY_SHARED_ACTIVITY });
        const card = model.expanded.cards?.find(card => card.kind === 'permission_request');
        expect(card?.kind).toBe('permission_request');
        if (card?.kind !== 'permission_request') throw new Error('Missing file edit');
        const actions = resolveDesktopActivityOverlayRequestCardActions(card);
        expect(actions.map(action => action.id)).toEqual(flavor === 'codex'
            ? ['allow', 'always_allow', 'deny', 'stop'] : ['allow', 'allow_all_edits', 'deny', 'stop']);
        expect(actions.find(action => action.id === 'allow')?.label).toBe('Allow once');
        if (flavor === 'claude') {
            expect(actions.find(action => action.id === 'allow_all_edits')?.label).toBe(t('claude.permissions.yesAllowAllEdits'));
        }
        const actionSchema = getActionSpec('session.permission.respond').inputSchema;
        const allow = actionSchema.parse(actions.find(action => action.id === 'allow')?.data);
        expect(buildSessionPermissionRespondRpcParamsV1({ id: allow.requestId ?? '', decision: allow.decision }))
            .toEqual({ id: 'edit', approved: true, ...(flavor === 'codex' ? { decision: 'approved' } : {}) });
        expect(actions.find(action => action.id === 'stop')?.data).toMatchObject({ decision: flavor === 'codex' ? 'denied' : 'abort' });
        const scoped = actionSchema.parse(actions.find(action => action.id === (flavor === 'codex' ? 'always_allow' : 'allow_all_edits'))?.data);
        expect(buildSessionPermissionRespondRpcParamsV1({ id: scoped.requestId ?? '', decision: scoped.decision, ...(scoped.mode ? { mode: scoped.mode } : {}) }))
            .toEqual({ id: 'edit', approved: true, ...(flavor === 'codex' ? { decision: 'approved_for_session' } : { mode: 'acceptEdits' }) });
    });
    it('keeps the admitted pinned ask outside overview slots, with status-only privacy hiding it', () => {
        const session = createSessionFixture({ id: 'pinned', serverId: 'server-1', encryptionMode: 'plain',
            active: true, pendingPermissionRequestCount: 1, pendingRequestObservedAt: 950,
            agentState: { requests: { ask: { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: 950 } } },
        });
        const candidate = buildSessionActivityAttention({ session, nowMs: 1_000 });
        expect(candidate.address).toEqual({ serverId: 'server-1', sessionId: 'pinned' });
        expect(buildDesktopActivityOverlayRequestSnapshots({ candidates: [candidate], resolveCandidatePrivacyMode: () => 'include_preview' })
            .permissionRequests.map(request => request.requestId)).toEqual(['ask']);
        const params = { source: createOverlaySource({ sessions: [session] }),
            sourceOverview: { candidates: [candidate], counts: { unread: 0, permissionRequired: 1, actionRequired: 0, thinking: 0, totalAttention: 1 } },
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy(),
            pinnedCandidate: candidate,
            conversation: { serverId: 'server-1', accountId: 'account-server-1', sessionId: session.id, reply: { state: 'none' as const, messages: [] }, refreshing: false, reachable: true },
            nowMs: 1_000,
        };
        const snapshot = buildDesktopActivityOverlaySnapshot({ ...params, resolveCandidatePrivacyMode: () => 'include_preview' });
        expect(snapshot.sessions).toEqual([expect.objectContaining({ serverId: 'server-1', sessionId: 'pinned' })]);
        expect(snapshot.permissionRequests.map(request => request.requestId)).toEqual(['ask']);
        expect(snapshot.permissionRequests[0]?.askHeadline).toBeTruthy();
        expect(snapshot.sessions[0]).toMatchObject({ askHeadline: snapshot.permissionRequests[0]?.askHeadline, askSinceMs: 950 });
        const titleOnly = buildDesktopActivityOverlaySnapshot({ ...params, resolveCandidatePrivacyMode: () => 'title_only' });
        expect(titleOnly.sessions[0]).not.toHaveProperty('askHeadline');
        const hidden = buildDesktopActivityOverlaySnapshot({ ...params,
            conversation: { ...params.conversation, reply: { state: 'hidden', messages: [] } },
            resolveCandidatePrivacyMode: () => 'status_only' });
        expect(hidden.permissionRequests).toHaveLength(0);
        expect(hidden.sessions[0]).not.toHaveProperty('askHeadline');
        expect(hidden.sessions[0]?.askSinceMs).toBe(950);
        expect(hidden.conversation?.reply).toEqual({ state: 'hidden', messages: [] });
    });
    it('keeps reconciled lifecycle facts in a mixed-row desktop snapshot', () => {
        const base = createSessionFixture({ id: 'mixed-desktop', serverId: 'server-1',
            active: true, activeAt: 1_000, presence: 'online', updatedAt: 900,
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: 950 });
        const row = buildSessionListRenderableFromSession({ ...base, seq: base.seq + 1,
            active: false, activeAt: 100, updatedAt: 100 });
        const candidate = buildSessionActivityAttention({ session: row, nowMs: 1_000,
            presentationSource: createSessionListPresentationSource(row, { baseSession: base, serverId: 'server-1' }) });
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({ sessions: [base] }),
            sourceOverview: { candidates: [candidate],
                counts: { unread: 0, permissionRequired: 1, actionRequired: 0, thinking: 0, totalAttention: 1 } },
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy(),
            nowMs: 1_000,
        });
        expect(snapshot.primary).toMatchObject({ sessionId: base.id, active: true, updatedAt: 900 });
    });

    it('projects each row\'s work-status tone and Agent identity for the overlay window', () => {
        const base = createSessionFixture({ id: 'identity-desktop', serverId: 'server-1',
            active: true, activeAt: 1_000, presence: 'online', updatedAt: 900,
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: 950,
            metadata: { path: '/repo', host: 'host', flavor: 'claude', machineId: 'machine-1' } });
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({ sessions: [base] }),
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy(),
            nowMs: 1_000,
        });
        expect(snapshot.sessions[0]).toMatchObject({ sessionId: base.id, tone: 'attention', agentId: 'claude', machineId: 'machine-1' });
    });

    it.each(['status_only', 'title_only', 'include_preview'] as const)('applies %s workspace privacy to real-source overlay payloads', (privacyMode) => {
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: {
                ...createOverlaySource({ sessions: [createSessionFixture({
                    id: 'workspace-privacy',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    pendingRequestObservedAt: 950,
                    metadata: {
                        path: '/Users/tester/PRIVATE-WORKSPACE-SENTINEL',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                })] }),
                serverProfilesById: {
                    'server-1': {
                        id: 'server-1', name: 'Home A', serverUrl: 'https://server-1.example.test',
                        createdAt: 1, updatedAt: 1, lastUsedAt: 1, source: 'manual',
                    },
                },
            },
            activityPolicy: resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: privacyMode }),
            desktopPolicy: createDesktopPolicy(),
            nowMs: 1_000,
        });

        expect(snapshot.primary?.sessionId).toBe('workspace-privacy');
        expect(snapshot.primary?.subtitle ?? '').not.toContain('Home A');
        expect(JSON.stringify(snapshot.sessions).includes('PRIVATE-WORKSPACE-SENTINEL')).toBe(privacyMode === 'include_preview');
    });

    describe('who is asking', () => {
        const askingSession = (overrides: Parameters<typeof createSessionFixture>[0] = {}) => createSessionFixture({
            id: 'asker', serverId: 'server-1', encryptionMode: 'plain', active: true, presence: 'online',
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: 950,
            agentState: { requests: { ask: { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: 950 } } },
            metadata: { path: '/Users/tester/happier', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1' },
            ...overrides,
        });
        const buildFor = (
            session: ReturnType<typeof createSessionFixture> | readonly ReturnType<typeof createSessionFixture>[],
            machines: Record<string, Readonly<{ id: string; metadata: Readonly<{ displayName?: string; host?: string }> }>>,
            privacyMode?: 'status_only' | 'title_only' | 'include_preview',
        ) => buildDesktopActivityOverlaySnapshot({
            source: {
                ...createOverlaySource({ sessions: Array.isArray(session) ? [...session] : [session as ReturnType<typeof createSessionFixture>] }),
                serverProfilesById: { 'server-1': {
                    id: 'server-1', name: 'Home A', serverUrl: 'https://server-1.example.test',
                    createdAt: 1, updatedAt: 1, lastUsedAt: 1, source: 'manual',
                } },
            },
            machineDisplaysByServerId: { 'server-1': machines },
            activityPolicy: resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: 'include_preview' }),
            desktopPolicy: createDesktopPolicy(),
            nowMs: 1_000,
            ...(privacyMode ? { resolveCandidatePrivacyMode: () => privacyMode } : {}),
        });
        const devbox = { 'machine-1': { id: 'machine-1', metadata: { displayName: 'devbox', host: 'devbox.local' } } };

        it('names the project and Machine while it asks with previews enabled', () => {
            const snapshot = buildFor(askingSession(), devbox);

            expect(snapshot.permissionRequests).toHaveLength(1);
            expect(snapshot.primary?.subtitle).toBe('happier · devbox');
        });

        it('keeps the ask openable without revealing its workspace or Machine in Title only', () => {
            const session = askingSession();
            const preview = buildFor(session, devbox, 'include_preview');
            const title = buildFor(session, devbox, 'title_only');

            expect(preview.primary?.subtitle).toBe('happier · devbox');
            expect(title.permissionRequests[0]?.openActionIdentifier).toBe(preview.permissionRequests[0]?.openActionIdentifier);
            expect(title.permissionRequests).toHaveLength(1);
            expect(title.primary?.subtitle ?? '').not.toMatch(/happier|devbox/);
        });

        it('tells two same-named Machines apart', () => {
            const snapshot = buildFor(askingSession(), {
                'machine-1': { id: 'machine-1', metadata: { host: 'box' } },
                'machine-2': { id: 'machine-2', metadata: { host: 'box' } },
            });

            // Only one listed Machine is called box, so its name needs no suffix (owner 11-19).
            expect(snapshot.primary?.subtitle).toBe('happier · box');
        });

        it('tells two listed same-named Machines apart, and only then', () => {
            const snapshot = buildFor([
                askingSession(),
                askingSession({ id: 'asker-2', metadata: { path: '/Users/tester/happier', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-2' } }),
            ], {
                'machine-1': { id: 'machine-1', metadata: { host: 'box' } },
                'machine-2': { id: 'machine-2', metadata: { host: 'box' } },
                'machine-3': { id: 'machine-3', metadata: { host: 'box' } },
            });

            const lines = snapshot.sessions.map(session => session.subtitle);
            expect(lines).toHaveLength(2);
            expect(lines[0]).toMatch(/^happier · box · \S+/);
            expect(lines[1]).toMatch(/^happier · box · \S+/);
            expect(lines[0]).not.toBe(lines[1]);
        });

        it('names only the Machine for a Session without a folder', () => {
            const snapshot = buildFor(askingSession({ metadata: {
                path: '/managed/private', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1',
                sessionDirectoryV1: { v: 1, kind: 'managed' },
            } }), devbox);

            expect(snapshot.primary?.subtitle).toBe('devbox');
        });

        it('leaves the one Home unnamed when it knows neither project nor Machine', () => {
            const snapshot = buildFor(askingSession({ metadata: {
                path: '/managed/private', host: 'tester.local', sessionDirectoryV1: { v: 1, kind: 'managed' },
            } }), {});

            // Every listed Session runs on Home A, so naming it says nothing (owner 11-19).
            expect(snapshot.primary?.subtitle ?? '').not.toContain('Home A');
        });

        it('leaves a row that is not asking to the privacy preference', () => {
            const snapshot = buildFor(askingSession({ agentState: {} }), devbox);

            expect(snapshot.permissionRequests).toHaveLength(0);
            expect(snapshot.primary?.subtitle ?? '').not.toContain('Home A');
            expect(JSON.stringify(snapshot.sessions)).not.toContain('devbox');
        });

        it('says nothing more when the privacy preference withholds the ask itself', () => {
            const snapshot = buildFor(askingSession(), devbox, 'status_only');

            expect(snapshot.permissionRequests).toHaveLength(0);
            expect(JSON.stringify(snapshot.sessions)).not.toContain('devbox');
            expect(JSON.stringify(snapshot.sessions)).not.toContain('happier');
        });
    });

    it('carries the shared safe structural context independently of locked private content', () => {
        const session = createSessionFixture({
            encryptionMode: 'e2ee',
            encryptedContentAvailability: 'encrypted_access_pending',
            id: 'locked-context',
            serverId: 'server-1',
            active: true,
            presence: 'online',
            pendingPermissionRequestCount: 1,
            pendingRequestObservedAt: 950,
            agentState: {
                controlledByUser: null,
                requests: {
                    request_1: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: {},
                        createdAt: 950,
                    },
                },
            },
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
                address: { serverId: 'server-1', sessionId: session.id },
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
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({ sessions: [session] }),
            sourceOverview: {
                candidates: [candidate],
                counts: { unread: 0, permissionRequired: 1, actionRequired: 0, thinking: 0, totalAttention: 1 },
            },
            activityPolicy: resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: 'status_only' }),
            desktopPolicy: createDesktopPolicy(),
            nowMs: 1_000,
        });

        // One listed Home: the line starts after it (owner 11-19).
        expect(snapshot.primary?.subtitle).toBe(contextLine.replace('Home B · ', ''));
        expect(JSON.stringify(snapshot.primary)).not.toContain('PRIVATE-');
    });

    it('names each row\'s Home only when the listed Sessions span more than one Home', () => {
        const candidateOn = (serverId: string, id: string, home: string) => {
            const session = createSessionFixture({ encryptionMode: 'plain', id, serverId, active: true, presence: 'online',
                pendingPermissionRequestCount: 1, pendingRequestObservedAt: 950 });
            return {
                ...buildSessionActivityAttention({ session, nowMs: 1_000 }),
                address: { serverId, sessionId: id },
                context: { address: { serverId, sessionId: id }, segments: [{ kind: 'home' as const, label: home }],
                    contextLine: home, accessibilityContext: home, workspace: null, mayShowDecryptedContent: true },
            };
        };
        const build = (candidates: ReturnType<typeof candidateOn>[]) => buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({ sessions: [] }),
            sourceOverview: { candidates, counts: { unread: 0, permissionRequired: candidates.length, actionRequired: 0, thinking: 0, totalAttention: candidates.length } },
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy(),
            nowMs: 1_000,
        });

        const oneHome = build([candidateOn('server-1', 'a', 'Home A'), candidateOn('server-1', 'b', 'Home A')]);
        expect(oneHome.sessions.map(session => session.subtitle ?? '').join(' ')).not.toContain('Home A');

        const twoHomes = build([candidateOn('server-1', 'a', 'Home A'), candidateOn('server-2', 'c', 'Home B')]);
        expect(twoHomes.sessions.map(session => session.subtitle)).toEqual(['Home A', 'Home B']);
    });

    it('keeps the activity snapshot focused on the selected desktop activity session', () => {
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({
                sessions: [
                    createSessionFixture({
                        encryptionMode: 'plain',
                        id: 'permission-without-companion-policy',
                        active: true,
                        presence: 'online',
                        pendingPermissionRequestCount: 1,
                    }),
                ],
            }),
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy({
                visibilityMode: 'active_sessions',
            }),
            nowMs: 1_000,
        });

        expect(snapshot.primary?.sessionId).toBe('permission-without-companion-policy');
        expect(snapshot.state).toBe('content');
    });

    it('keeps active-session overlays focused on active sessions even when auto-show triggers are disabled', () => {
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({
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
                        summary: { text: 'Permission work', updatedAt: 3 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'thinking',
                    seq: 2,
                    lastViewedSessionSeq: 2,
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
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'quiet-active',
                    seq: 3,
                    lastViewedSessionSeq: 3,
                    active: true,
                    presence: 'online',
                    metadata: {
                        path: '/Users/tester/project/quiet-active',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Quiet active work', updatedAt: 1 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'inactive-unread',
                    seq: 10,
                    lastViewedSessionSeq: 1,
                    active: false,
                    presence: 1,
                    metadata: {
                        path: '/Users/tester/project/inactive-unread',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Inactive unread work', updatedAt: 4 },
                    },
                }),
                ],
            }),
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy({
                visibilityMode: 'active_sessions',
            }),
            nowMs: 1_000,
        });

        const model = buildDesktopActivityOverlayModel({
            snapshot,
            policy: createDesktopPolicy({
                visibilityMode: 'active_sessions',
            }),
            sharedActivity: EMPTY_SHARED_ACTIVITY,
        });

        expect(snapshot.sessions.map((session) => session.sessionId)).toEqual([
            'permission',
            'thinking',
            'quiet-active',
        ]);
        expect(model.collapsed.sessionCount).toBeNull();
    });

    it('keeps admitted expanded preview text after the collapsed preview preference retires', () => {
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({
                sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'preview-session',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    pendingRequestObservedAt: 950,
                    metadata: {
                        path: '/Users/tester/project/preview',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Need your approval', updatedAt: 3 },
                    },
                }),
                ],
            }),
            activityPolicy: resolveActivitySurfacePolicy({
                activitySurfacePrivacyMode: 'include_preview',
            }),
            desktopPolicy: createDesktopPolicy({}),
            nowMs: 1_000,
        });

        expect(snapshot.sessions[0]).toHaveProperty('previewText', 'Need your approval');
    });

    it('renders an explicit idle state in always-when-enabled mode when no active or attention-bearing sessions qualify', () => {
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({
                sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'quiet-inactive',
                    active: false,
                    presence: 'online',
                    thinking: false,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingCount: 0,
                    seq: 5,
                    lastViewedSessionSeq: 5,
                    metadata: {
                        path: '/Users/tester/project/quiet-inactive',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Quiet recent work', updatedAt: 5 },
                    },
                }),
                ],
            }),
            activityPolicy: resolveActivitySurfacePolicy({
                activitySurfacePrivacyMode: 'include_preview',
            }),
            desktopPolicy: createDesktopPolicy({
                visibilityMode: 'always_when_enabled',

            }),
            nowMs: 1_000,
        });

        expect(snapshot.state).toBe('idle');
        expect(snapshot.sessions).toEqual([]);
        expect(snapshot.primary).toBeNull();
        expect(snapshot.defaultTarget).toBe('open-inbox');
    });

    it('does not admit a hydrated Session while canonical ordinary membership lags', () => {
        const visibleSession = createSessionFixture({
            encryptionMode: 'plain',
            id: 'visible-session',
            active: true,
            presence: 'online',
            metadata: {
                path: '/Users/tester/project/visible',
                host: 'tester.local',
                homeDir: '/Users/tester',
                summary: { text: 'Visible work', updatedAt: 3 },
            },
        });
        const detachedSession = createSessionFixture({
            encryptionMode: 'plain',
            id: 'detached-session',
            active: true,
            presence: 'online',
            pendingPermissionRequestCount: 1,
            agentState: {
                requests: {
                    'detached-permission': {
                        tool: 'Bash',
                        arguments: {
                            command: 'git status',
                        },
                        createdAt: 900,
                    },
                },
            },
            metadata: {
                path: '/Users/tester/project/detached',
                host: 'tester.local',
                homeDir: '/Users/tester',
                summary: { text: 'Detached work', updatedAt: 5 },
            },
        });
        const source = createOverlaySource({
            sessions: [visibleSession, detachedSession],
        });

        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: {
                ...source,
                sessionListRowsByServerId: {
                    'server-1': {
                        [visibleSession.id]: source.sessionListRowsByServerId?.['server-1']?.[visibleSession.id]!,
                    },
                },
                ordinarySessionListMembershipByServerId: {
                    'server-1': [visibleSession.id],
                },
                sessionListIndexByServerId: {
                    'server-1': [
                        {
                            type: 'session',
                            sessionId: visibleSession.id,
                            serverId: 'server-1',
                        },
                    ],
                },
            },
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy({
                visibilityMode: 'active_sessions',
            }),
            nowMs: 1_000,
        });

        expect(snapshot.sessions.map((session) => session.sessionId)).toEqual([
            'visible-session',
        ]);
        expect(snapshot.permissionRequests).toEqual([]);
    });

    it('does not expose retained request copy or direct answers when selected content availability is unknown', () => {
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({ sessions: [createSessionFixture({
                id: 'locked-requests', encryptionMode: 'e2ee', encryptedContentAvailability: undefined,
                active: true, presence: 'online', pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 1,
                agentState: { requests: {
                    permission: { tool: 'Bash', arguments: { command: 'private-command' }, createdAt: 100 },
                    question: { tool: 'AskUserQuestion', kind: 'user_action', createdAt: 100,
                        arguments: { questions: [{ question: 'Private question?', options: [{ label: 'Private answer' }], multiSelect: false }] } },
                } },
            })] }),
            activityPolicy: resolveActivitySurfacePolicy({ activitySurfacePrivacyMode: 'include_preview' }),
            desktopPolicy: createDesktopPolicy({ visibilityMode: 'active_sessions' }),
            nowMs: 1_000,
        });
        expect(snapshot.primary?.sessionId).toBe('locked-requests');
        expect(snapshot.permissionRequests).toEqual([]);
        expect(snapshot.userQuestions).toEqual([]);
        expect(snapshot.defaultTarget).toContain('locked-requests');
    });

    it('derives permission-request and user-question snapshots for selected overlay sessions', () => {
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({
                sessions: [
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'session-permission',
                    active: true,
                    presence: 'online',
                    pendingPermissionRequestCount: 1,
                    agentState: {
                        requests: {
                            'perm-1': {
                                tool: 'Bash',
                                arguments: {
                                    command: 'npm test',
                                },
                                createdAt: 100,
                            },
                        },
                    },
                    metadata: {
                        path: '/Users/tester/project/permission',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Need approval', updatedAt: 3 },
                    },
                }),
                createSessionFixture({
                    encryptionMode: 'plain',
                    id: 'session-question',
                    active: true,
                    presence: 'online',
                    pendingUserActionRequestCount: 1,
                    agentState: {
                        requests: {
                            'question-1': {
                                tool: 'AskUserQuestion',
                                kind: 'user_action',
                                arguments: {
                                    questions: [
                                        {
                                            question: 'Which deployment target?',
                                            picture: { artifactId: 'private-question-image', bodyVersion: 4, description: 'Confidential deployment diagram' },
                                            page: { artifactId: 'private-question-page', bodyVersion: 1, description: 'Confidential deployment controls' },
                                            options: [
                                                {
                                                    label: 'Production',
                                                    description: 'Deploy to production',
                                                    picture: { artifactId: 'private-choice-image', bodyVersion: 1, description: 'Confidential production screenshot' },
                                                },
                                                { label: 'Staging', description: 'Deploy to staging' },
                                            ],
                                            multiSelect: false,
                                        },
                                    ],
                                },
                                createdAt: 110,
                            },
                        },
                    },
                    metadata: {
                        path: '/Users/tester/project/question',
                        host: 'tester.local',
                        homeDir: '/Users/tester',
                        summary: { text: 'Question pending', updatedAt: 4 },
                    },
                }),
                ],
            }),
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy({
                visibilityMode: 'active_sessions',
            }),
            nowMs: 1_000,
        });

        expect(snapshot.state).toBe('content');
        expect(snapshot.primary).toEqual(expect.objectContaining({
            serverId: 'server-1',
            sessionId: 'session-permission',
            attentionState: 'permission_required',
        }));
        expect(snapshot.permissionRequests).toEqual([
            expect.objectContaining({
                serverId: 'server-1',
                sessionId: 'session-permission',
                requestId: 'perm-1',
                kind: 'permission_request',
                openActionIdentifier: 'open-session:session-permission?serverId=server-1',
                allowActionIdentifier: 'session.permission.respond',
                denyActionIdentifier: 'session.permission.respond',
            }),
        ]);
        expect(snapshot.userQuestions).toEqual([
            expect.objectContaining({
                serverId: 'server-1',
                sessionId: 'session-question',
                requestId: 'question-1',
                kind: 'user_question',
                openActionIdentifier: 'open-session:session-question?serverId=server-1',
                questionText: 'Which deployment target?',
                directOptions: [
                    expect.objectContaining({
                        label: 'Production',
                        actionIdentifier: 'session.user_action.answer',
                        answers: [
                            {
                                question: 'Which deployment target?',
                                answer: 'Production',
                            },
                        ],
                    }),
                    expect.objectContaining({
                        label: 'Staging',
                        actionIdentifier: 'session.user_action.answer',
                    }),
                ],
            }),
        ]);
        expect(snapshot.defaultTarget).toBe('open-session:session-permission?serverId=server-1');
        const preview = JSON.stringify(snapshot);
        expect(preview).not.toContain('private-question-image');
        expect(preview).not.toContain('private-question-page');
        expect(preview).not.toContain('private-choice-image');
        expect(preview).not.toContain('Confidential deployment diagram');
        expect(preview).not.toContain('Confidential deployment controls');
        expect(preview).not.toContain('Confidential production screenshot');
    });

    it.each([
        { selection: 'multiple', minSelections: 2 },
        { multiSelect: true },
        { selection: 'single', projectSecret: { name: 'SHOP_KEY', choiceId: 'east' } },
        { selection: 'single' },
    ])('offers inline answers only for single choices (%j)', ({ projectSecret, ...selection }: Record<string, unknown>) => {
        const session = createSessionFixture({
            id: 'asking-session', encryptionMode: 'plain', active: true, presence: 'online',
            pendingUserActionRequestCount: 1,
            agentState: { requests: { question: {
                tool: 'AskUserQuestion', kind: 'user_action', createdAt: 950,
                arguments: { ...(projectSecret ? { projectSecret } : {}), questions: [{
                    question: 'Which regions?',
                    options: [{ id: 'east', label: 'East' }, { id: 'west', label: 'West' }],
                    ...selection,
                }] },
            } } },
        });
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({ sessions: [session] }),
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy(),
            nowMs: 1_000,
        });
        const card = buildDesktopActivityOverlayModel({
            snapshot, policy: createDesktopPolicy(), sharedActivity: EMPTY_SHARED_ACTIVITY,
        }).expanded.cards?.find(card => card.kind === 'user_question');

        expect(card?.actions?.at(-1)?.actionIdentifier).toBe(snapshot.userQuestions[0]?.openActionIdentifier);
        if (selection.selection === 'single' && !projectSecret) {
            expect(card?.actions?.filter(action => action.actionIdentifier === 'session.user_action.answer'))
                .toEqual(expect.arrayContaining([
                    expect.objectContaining({ label: 'East', data: expect.objectContaining({ answers: [{ question: 'Which regions?', answer: 'East' }] }) }),
                    expect.objectContaining({ label: 'West', data: expect.objectContaining({ answers: [{ question: 'Which regions?', answer: 'West' }] }) }),
                ]));
        } else {
            expect(card?.actions).toHaveLength(1);
        }
    });

    it('preserves canonical permission identity when a newer unread renderable supplies attention', () => {
        const canonicalSession = createSessionFixture({
            encryptionMode: 'plain',
            id: 'hidden-global-permission',
            serverId: 'server-1',
            seq: 3,
            lastViewedSessionSeq: 3,
            active: true,
            presence: 'online',
            agentStateVersion: 7,
            pendingPermissionRequestCount: 1,
            pendingRequestObservedAt: 900,
            agentState: {
                requests: {
                    'canonical-request-42': {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: {
                            command: 'git status --short',
                        },
                        createdAt: 900,
                    },
                },
            },
            metadata: {
                path: '/Users/tester/project/hidden-global-permission',
                host: 'tester.local',
                homeDir: '/Users/tester',
                systemSessionV1: {
                    v: 1,
                    key: 'voice_conversation_retired',
                    hidden: true,
                },
            },
        });
        const source = createOverlaySource({
            sessions: [canonicalSession],
        });
        const newerUnreadRenderable = {
            ...source.sessionListRowsByServerId?.['server-1']?.[canonicalSession.id]!,
            seq: 4,
            updatedAt: 950,
            latestReadyEventSeq: 4,
            hasUnreadMessages: true,
            hasPendingPermissionRequests: true,
            pendingRequestObservedAt: 900,
            agentStateVersion: 7,
        };

        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: {
                ...source,
                sessionListRowsByServerId: {
                    'server-1': { [canonicalSession.id]: newerUnreadRenderable },
                },
            },
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy({
                visibilityMode: 'active_sessions',
            }),
            nowMs: 1_000,
        });

        expect(snapshot.permissionRequests).toEqual([
            expect.objectContaining({
                requestId: 'canonical-request-42',
                sessionId: canonicalSession.id,
                serverId: 'server-1',
                toolLabel: 'Bash',
                summary: expect.stringContaining('git status --short'),
                allowActionIdentifier: 'session.permission.respond',
                denyActionIdentifier: 'session.permission.respond',
            }),
        ]);
    });

    it('keeps renderable-only request summaries openable without fabricating response actions', () => {
        const canonicalSession = createSessionFixture({
            encryptionMode: 'plain',
            id: 'hidden-summary-requests',
            serverId: 'server-1',
            seq: 4,
            lastViewedSessionSeq: 4,
            active: true,
            presence: 'online',
            agentStateVersion: 6,
            agentState: null,
            metadata: {
                path: '/Users/tester/project/hidden-summary-requests',
                host: 'tester.local',
                homeDir: '/Users/tester',
                systemSessionV1: {
                    v: 1,
                    key: 'voice_conversation_retired',
                    hidden: true,
                },
            },
        });
        const source = createOverlaySource({
            sessions: [canonicalSession],
        });

        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: {
                ...source,
                sessionListRowsByServerId: {
                    'server-1': { [canonicalSession.id]: {
                        ...source.sessionListRowsByServerId?.['server-1']?.[canonicalSession.id]!,
                        agentStateVersion: 7,
                        hasPendingPermissionRequests: true,
                        hasPendingUserActionRequests: true,
                        pendingRequestObservedAt: 950,
                    } },
                },
            },
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy(),
            nowMs: 1_000,
        });

        expect(snapshot.state).toBe('content');
        expect(snapshot.primary).toMatchObject({
            sessionId: canonicalSession.id,
            serverId: 'server-1',
            attentionState: 'permission_required',
        });
        expect(snapshot.permissionRequests).toEqual([]);
        expect(snapshot.userQuestions).toEqual([]);
    });

    it('keeps shell and edit summaries and Session choices without projecting risk', () => {
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({
                sessions: [
                    createSessionFixture({
                        encryptionMode: 'plain',
                        id: 'session-edit',
                        metadata: { path: '/repo', host: 'qa', flavor: 'claude' },
                        active: true,
                        presence: 'online',
                        pendingPermissionRequestCount: 1,
                        agentState: {
                            requests: {
                                'perm-edit': {
                                    tool: 'Edit',
                                    arguments: {
                                        file_path: 'src/auth/middleware.ts',
                                    },
                                    createdAt: 100,
                                },
                            },
                        },
                    }),
                    createSessionFixture({
                        encryptionMode: 'plain',
                        id: 'session-bash',
                        metadata: { path: '/repo', host: 'qa', flavor: 'claude' },
                        active: true,
                        presence: 'online',
                        pendingPermissionRequestCount: 1,
                        agentState: {
                            requests: {
                                'perm-bash': {
                                    tool: 'Bash',
                                    arguments: {
                                        command: 'git status --short',
                                    },
                                    createdAt: 110,
                                },
                            },
                        },
                    }),
                ],
            }),
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy({
                visibilityMode: 'active_sessions',
            }),
            nowMs: 1_000,
        });
        const model = buildDesktopActivityOverlayModel({
            snapshot,
            policy: createDesktopPolicy(),
            sharedActivity: EMPTY_SHARED_ACTIVITY,
        });

        expect(snapshot.permissionRequests).toEqual(expect.arrayContaining([
            expect.objectContaining({
                requestId: 'perm-edit',
            }),
            expect.objectContaining({
                requestId: 'perm-bash',
            }),
        ]));

        expect(snapshot.permissionRequests).toHaveLength(2);
        for (const request of snapshot.permissionRequests) {
            expect(request).not.toHaveProperty('risk');
        }
        const cards = model.expanded.cards ?? [];
        const editCard = cards.find((card) => card.id === activityInstanceKey(
            { serverId: 'server-1', sessionId: 'session-edit' },
            JSON.stringify(['permission_request', 'perm-edit']),
        ));
        const bashCard = cards.find((card) => card.id === activityInstanceKey(
            { serverId: 'server-1', sessionId: 'session-bash' },
            JSON.stringify(['permission_request', 'perm-bash']),
        ));

        if (editCard?.kind !== 'permission_request' || bashCard?.kind !== 'permission_request') {
            throw new Error('Expected permission request cards');
        }
        expect(editCard.subject).toMatchObject({ kind: 'edit', text: 'src/auth/middleware.ts' });
        expect(bashCard.subject).toMatchObject({ kind: 'command', text: 'git status --short' });
        expect(editCard).not.toHaveProperty('risk');
        expect(bashCard).not.toHaveProperty('risk');
        expect(editCard).toEqual(expect.objectContaining({
            kind: 'permission_request',
            actions: expect.arrayContaining([
                expect.objectContaining({ id: 'allow' }),
                expect.objectContaining({ id: 'allow_all_edits' }),
                expect.objectContaining({ id: 'deny' }),
                expect.objectContaining({ id: 'open:perm-edit' }),
            ]),
        }));
        expect(editCard).not.toEqual(expect.objectContaining({
            actions: expect.arrayContaining([
                expect.objectContaining({ id: 'always_allow' }),
            ]),
        }));
        expect(bashCard).toEqual(expect.objectContaining({
            kind: 'permission_request',
            actions: expect.arrayContaining([
                expect.objectContaining({ id: 'always_allow' }),
                expect.objectContaining({ id: 'allow' }),
            ]),
        }));
    });

    it('derives quota summaries and recent turn completion sessions into the snapshot contract', () => {
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({
                sessions: [
                    Object.assign(createSessionFixture({
                        encryptionMode: 'plain',
                        id: 'session-ready',
                        active: true,
                        presence: 'online',
                        seq: 5,
                        lastViewedSessionSeq: 5,
                        metadata: {
                            path: '/Users/tester/project/ready',
                            host: 'tester.local',
                            homeDir: '/Users/tester',
                            summary: { text: 'Ready session', updatedAt: 5 },
                        },
                    }), {
                        lastTurnCompletedAt: 990,
                    }),
                ],
                quotaSummaries: [
                    {
                        key: 'claude:default',
                        serviceGroupKey: 'happier.agent.claude/anthropic',
                        accountLabel: 'Claude',
                        accountEmail: null,
                        accountId: 'default',
                        recoveryCredits: null,
                        service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
                        legacyServiceId: 'anthropic',
                        serviceLabel: 'Anthropic',
                        profileId: 'default',
                        profileLabel: 'Claude',
                        planLabel: 'Pro',
                        fetchedAt: 900,
                        primaryMeter: {
                            meterId: 'requests',
                            label: 'Requests',
                            remainingPct: 12,
                            utilizationPct: 88,
                            status: 'estimated',
                            resetsAt: null,
                        },
                        meters: [
                            {
                                meterId: 'requests',
                                label: 'Requests',
                                remainingPct: 12,
                                utilizationPct: 88,
                                status: 'estimated',
                                resetsAt: null,
                            },
                        ],
                    },
                ],
            }),
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy({
                visibilityMode: 'active_sessions',
            }),
            nowMs: 1_000,
        });

        expect(snapshot.quotaSummaries).toEqual([
            expect.objectContaining({
                id: 'claude:default',
                title: 'Claude',
                summary: expect.stringContaining('12%'),
            }),
        ]);
        expect(snapshot.completionStates).toEqual([
            expect.objectContaining({
                sessionId: 'session-ready',
                completedAtMs: 990,
                serverId: 'server-1',
                title: 'Ready session',
                summary: expect.any(String),
                openActionIdentifier: 'open-session:session-ready?serverId=server-1',
                variant: 'turn_complete',
                autoDismissMs: 15000,
                sticky: false,
            }),
        ]);
    });

    it('keeps the quota numbers and dates only the old numbered reading', () => {
        const now = Date.now();
        const oldAt = now - 600_000;
        const meter = { meterId: 'requests', label: 'Requests', remainingPct: 32, utilizationPct: 68,
            status: 'ok' as const, resetsAt: null };
        const fresh: ConnectedServiceQuotaSummary = {
            key: 'fresh', serviceGroupKey: 'happier.agent.claude/anthropic',
            accountLabel: 'Fresh', accountEmail: null, accountId: 'fresh', recoveryCredits: null,
            service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
            legacyServiceId: 'anthropic', serviceLabel: 'Anthropic', profileId: 'fresh', profileLabel: 'Fresh',
            planLabel: 'Pro', fetchedAt: now, staleAfterMs: 300_000, primaryMeter: meter, meters: [meter],
        };
        const old = { ...fresh, key: 'old', accountId: 'old', profileId: 'old', fetchedAt: oldAt };
        const planOnly = { ...old, key: 'plan-only', accountId: 'plan-only', profileId: 'plan-only',
            primaryMeter: null, meters: [] };
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({ sessions: [], quotaSummaries: [old, fresh, planOnly] }),
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy({ visibilityMode: 'active_sessions' }),
            nowMs: now,
        });
        const summary = (id: string) => snapshot.quotaSummaries.find(row => row.id === id)?.summary;
        const usage = 'Requests: 32% remaining • 68% used';
        const oldAsOf = t('settingsOverview.asOf', { time: formatAsOfTime(oldAt) });

        expect(summary('fresh')).toBe(usage);
        expect(summary('plan-only')).toBe('Pro');
        expect(summary('old')).toBe(`${usage} • ${oldAsOf}`);
    });

    it('does not derive completion cards from stale completion timestamps or generic pending state', () => {
        const snapshot = buildDesktopActivityOverlaySnapshot({
            source: createOverlaySource({
                sessions: [
                    Object.assign(createSessionFixture({
                        encryptionMode: 'plain',
                        id: 'stale-ready',
                        active: true,
                        presence: 'online',
                        pendingCount: 1,
                        seq: 5,
                        lastViewedSessionSeq: 5,
                        metadata: {
                            path: '/Users/tester/project/stale',
                            host: 'tester.local',
                            homeDir: '/Users/tester',
                            summary: { text: 'Stale ready', updatedAt: 5 },
                        },
                    }), {
                        lastTurnCompletedAt: 1_000,
                    }),
                ],
            }),
            activityPolicy: resolveActivitySurfacePolicy({}),
            desktopPolicy: createDesktopPolicy({
                visibilityMode: 'active_sessions',
            }),
            nowMs: 31_001,
        });

        expect(snapshot.completionStates).toEqual([]);
    });

});
