import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    CLAUDE_LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE,
    CLAUDE_LOCAL_PERMISSION_BRIDGE_STOPPED_REASON,
} from '@happier-dev/plugins-claude/agent/permissions/requestSource';
import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionAccessFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { getServerUrl, setServerUrl } from '@/sync/domains/server/serverConfig';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import type { ToolCall, ToolCallMessage } from "@happier-dev/session-core/messages";
import type { SessionMessages } from '@/sync/store/domains/messages';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { projectSessionOpenApprovalRow } from '@/sync/domains/session/listing/sessionOpenApprovalRows';
import { resolveSessionViewConnectionStatus } from '@/components/sessions/shell/view/resolveSessionViewConnectionStatus';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                status: {
                    connected: '#11AA11',
                    connecting: '#2222AA',
                    actionRequired: '#AA7722',
                    disconnected: '#666666',
                    error: '#CC3333',
                    default: '#555555',
                },
                text: { secondary: '#454545' },
                state: { danger: { textForeground: '#992222' }, attention: { textForeground: '#885511' } },
            },
        },
    });
});

let previousState: ReturnType<typeof storage.getState>;
let previousServerUrl: string;

beforeAll(async () => {
    previousServerUrl = getServerUrl();
    await setServerUrl('https://session-utils.example.test');
});
afterAll(async () => { await setServerUrl(previousServerUrl || null); });
beforeEach(() => {
    previousState = storage.getState();
    storage.setState({
        sessions: {}, machines: {}, machineListByServerId: {}, sessionListRowsByServerId: {},
        sessionMessages: {}, sessionPending: {},
    });
    projectManager.clear();
});
afterEach(async () => {
    await standardCleanup();
    storage.setState(previousState, true);
    projectManager.clear();
});

function seedTranscriptFixtures(fixtures: Record<string, Partial<SessionMessages> & {
    messages?: Array<Omit<ToolCallMessage, 'tool'> & { tool: Partial<ToolCall> }>;
}>) {
    storage.setState({ sessionMessages: Object.fromEntries(Object.entries(fixtures).map(([id, fixture]) => {
        const { messages, ...state } = fixture;
        if (!messages) return [id, createSessionMessagesFixture(state)];
        const normalized = messages.map((message) => createToolCallMessageFixture({
            ...message,
            tool: { name: 'tool', state: 'running', input: {}, createdAt: message.createdAt,
                startedAt: null, completedAt: null, description: null, ...message.tool },
        }));
        return [id, createSessionMessagesFixture({
            ...state,
            messageIdsOldestFirst: normalized.map((message) => message.id),
            messagesById: Object.fromEntries(normalized.map((message) => [message.id, message])),
        })];
    })) });
}

function setWorkingTextAnimation(enabled: boolean) {
    storage.setState((state) => ({
        settings: { ...state.settings, sessionListWorkingStatusAnimatedTextEnabled: enabled },
    }));
}

describe('nullable static session presentation', () => {
    it('presents an archived Session beside Resume without announcing live presence', async () => {
        const { useSessionStatus } = await import('./sessionUtils');
        const session = createSessionFixture({ active: false, archivedAt: Date.now() - 1,
            presence: 'online', activeAt: Date.now(), encryptionMode: 'plain' });
        const hook = await renderHook(() => {
            const status = useSessionStatus(session, { subscribeToSession: false, subscribeToTranscript: false });
            return { status, line: resolveSessionViewConnectionStatus({
                connectedServicesRestartState: null, restartingText: 'Restarting', switchFailedText: 'Switch failed',
                inactiveStatusText: null, inactiveResumeAvailable: true, sessionStatusResuming: false,
                sessionStatusState: status.state, sessionStatusText: status.statusText,
                sessionStatusColor: status.statusColor, sessionStatusDotColor: status.statusDotColor,
                sessionStatusPulsing: status.isPulsing === true,
            }) };
        });
        try {
            expect(hook.getCurrent().status).toMatchObject({ state: 'archived', shouldShowStatus: false });
            expect(hook.getCurrent().line).toMatchObject({
                text: 'session.inactiveArchived', inactiveAction: 'resume', isPulsing: false,
            });
            expect(hook.getCurrent().line?.text).not.toBe('status.online');
        } finally {
            await hook.unmount();
        }
    });

    it('shows the native startup wait before a turn is observed and clears it when the turn runs', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const waiting = createSessionFixture({ encryptionMode: 'plain', active: true,
            presence: 'online', activeAt: 1_000, thinking: false, pendingCount: 1,
            agentState: { workStatus: 'waiting_for_startup_lock' } });
        const presentLine = (session: typeof waiting) => {
            const status = getSessionStatus(session, 1_001);
            return resolveSessionViewConnectionStatus({
                connectedServicesRestartState: null, restartingText: 'Restarting', switchFailedText: 'Switch failed',
                inactiveStatusText: null, sessionStatusResuming: false,
                sessionStatusState: status.state, sessionStatusText: status.statusText,
                sessionStatusColor: status.statusColor, sessionStatusDotColor: status.statusDotColor,
                sessionStatusPulsing: status.isPulsing === true,
                pendingQueue: { line: null, countText: '1 queued' },
            });
        };
        expect(getSessionStatus(waiting, 1_001)).toMatchObject({ state: 'waiting_for_startup_lock', bucket: 'working' });
        expect(presentLine(waiting)?.text).toBe('status.waitingForStartupLock · 1 queued');
        const running = createSessionFixture({ ...waiting, thinking: true, thinkingAt: 1_001,
            agentState: { workStatus: null } });
        expect(getSessionStatus(running, 1_001).state).toBe('thinking');
        expect(presentLine(running)?.text).not.toContain('status.waitingForStartupLock');
    });
    it('keeps waiting for tool servers visible before the first turn and while input is queued', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const { projectProtocolSessionAwareness } = await import('@/sync/domains/session/awareness/sessionAwareness');
        const { SessionAwarenessProjectionV1Schema } = await import('@happier-dev/protocol/sessions/awareness/projectionV1');
        const serverNames = ['reports', 'search'];
        const waiting = createSessionFixture({ encryptionMode: 'plain', active: true,
            presence: 'online', activeAt: 1_000, thinking: false, pendingCount: 1,
            agentState: { workStatus: { kind: 'waiting_for_mcp_servers', serverNames } } });
        const status = getSessionStatus(waiting, 1_001);
        expect(status).toMatchObject({ state: 'waiting', bucket: 'working', shouldShowStatus: true, statusText: 'status.waitingForMcpServers' });
        const published = SessionAwarenessProjectionV1Schema.parse(projectProtocolSessionAwareness(waiting, 1_001));
        expect(published.runtime).toBe('waiting');
        expect(published).not.toHaveProperty('workStatus');
        expect(JSON.stringify(published)).not.toContain('reports');
        expect(resolveSessionViewConnectionStatus({
            connectedServicesRestartState: null, restartingText: 'Restarting', switchFailedText: 'Switch failed',
            inactiveStatusText: null, inactiveResumeAvailable: true, sessionStatusResuming: false,
            sessionStatusState: status.state, sessionStatusText: status.statusText,
            sessionStatusColor: status.statusColor, sessionStatusDotColor: status.statusDotColor,
            sessionStatusPulsing: status.isPulsing === true, pendingQueue: { line: null, countText: '1 queued' },
        })?.text).toBe('status.waitingForMcpServers · 1 queued');
        expect(getSessionStatus({ ...waiting, agentState: { workStatus: null } }, 1_001).statusText)
            .not.toBe('status.waitingForMcpServers');
    });

    it('carries canonical blocked-input recovery through localized Session presentation', async () => {
        const { getSessionStatus, presentSessionAwarenessV1 } = await import('./sessionUtils');
        const blocked = createSessionListRenderableSessionFixture({ encryptionMode: 'plain', active: true,
            presence: 'online', activeAt: 1_000, pendingCount: 3, pendingBlockedCount: 3,
            hasPendingPermissionRequests: false, hasPendingUserActionRequests: false });
        const status = getSessionStatus(blocked, 1_001);
        expect(status).toMatchObject({ state: 'action_required', actionRequiredReason: 'blocked_input',
            bucket: 'needs_you', statusText: 'status.actionRequired' });
        expect(presentSessionAwarenessV1(status.awareness)).toMatchObject({
            state: 'action_required', actionRequiredReason: 'blocked_input', statusText: 'status.actionRequired',
        });
    });
    it('uses Protocol stopped state and static request chrome from the same canonical status', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const stopped = createSessionListRenderableSessionFixture({ encryptionMode: 'plain', active: false,
            metadata: { path: '/work', lifecycleState: 'stopped' } });
        expect(getSessionStatus(stopped, 1_000)).toMatchObject({ state: 'stopped', isPulsing: false });
        const permission = createSessionListRenderableSessionFixture({ encryptionMode: 'plain', active: true,
            presence: 'online', activeAt: 1_000, hasPendingPermissionRequests: true,
            hasPendingUserActionRequests: false, pendingRequestObservedAt: 1_000 });
        expect(getSessionStatus(permission, 1_001)).toMatchObject({ state: 'permission_required', isPulsing: false });
    });
    it('says who a request waits for when this person cannot answer it', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        // A colleague gets the count of waiting requests, never the owner's request itself.
        const steering = createSessionFixture({ encryptionMode: 'plain', active: true, activeAt: 1_000, presence: 'online',
            thinking: true, thinkingAt: 1_000, latestTurnStatus: 'in_progress', agentState: null,
            pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0, pendingRequestObservedAt: 1_000,
            access: createSessionAccessFixture('edit') });
        for (const session of [steering, buildSessionListRenderableFromSession(steering, undefined, [])]) {
            const status = getSessionStatus(session, 1_001);
            expect(status).toMatchObject({ state: 'permission_required', bucket: 'idle', tone: 'neutral',
                statusText: 'status.waitingForOwner', awareness: { waitsForOwner: true } });
            expect(status.statusLabelKey).toBeUndefined();
        }
        const access = createSessionAccessFixture('edit');
        const approver = { ...steering, access: { ...access,
            capabilities: { ...access.capabilities, approveRuntimePermissions: true } } };
        expect(getSessionStatus(approver, 1_001)).toMatchObject({ bucket: 'needs_you', statusText: 'status.permissionRequired' });
    });
    it('asks a person who may only view the Session for the answer to their own request', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createSessionFixture({ encryptionMode: 'plain', active: true, activeAt: 1_000, presence: 'online',
            thinking: false, agentState: null, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
            access: createSessionAccessFixture('view') });
        const row = projectSessionOpenApprovalRow(buildSessionListRenderableFromSession(session, undefined, []),
            { serverId: 'home-a', sessionId: session.id, observedAt: 1_000 });
        if (!row) throw new Error('Expected a row');
        for (const subject of [{ ...session, openApprovalObservedAt: 1_000 }, row]) {
            expect(getSessionStatus(subject, 1_001)).toMatchObject({ state: 'permission_required', bucket: 'needs_you',
                statusText: 'status.permissionRequired' });
        }
    });
    it('keeps an unbound presenter inert and uses canonical static work copy when it binds', async () => {
        const { useSessionStatus } = await import('./sessionUtils');
        setWorkingTextAnimation(true);
        const session = createSessionListRenderableSessionFixture({
            id: 'voice-work', encryptionMode: 'plain', active: true, activeAt: Date.now(),
            presence: 'online', thinking: true, thinkingAt: Date.now(),
        });
        const hook = await renderHook(({ bound }: { bound: boolean }) => useSessionStatus(bound ? session : null, {
            subscribeToSession: false, subscribeToTranscript: false,
        }), { initialProps: { bound: false } });
        expect(hook.getCurrent()).toBeNull();
        await hook.rerender({ bound: true });
        expect(hook.getCurrent()).toMatchObject({ state: 'thinking', statusText: 'status.working' });
        await hook.unmount();
    });
});

function seedDisplayTargetSession(session: Session, path: string) {
    const serverId = getActiveServerSnapshot().serverId;
    storage.setState({
        sessions: { [session.id]: { ...session, serverId, metadata: {
            ...session.metadata!, machineId: 'machine-target', path,
        } } },
        machines: { 'machine-target': createMachineFixture({ id: 'machine-target' }) },
    });
}

function createBaseSession(overrides: Partial<Session> = {}): Session {
    return {
        id: 's1',
        encryptionMode: 'plain',
        seq: 1,
        createdAt: 0,
        updatedAt: 0,
        active: true,
        activeAt: 0,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        ...overrides,
    };
}

it('carries an opened Session explanation beside the runtime-derived status', async () => {
    const { getSessionStatus } = await import('./sessionUtils');
    const nowMs = 1_700_000_000_000;
    const session = createBaseSession({ activeAt: nowMs, metadata: { path: '/workspace', host: 'dev' } });
    const baseline = getSessionStatus(session, nowMs);
    const explained = getSessionStatus({ ...session, metadata: { ...session.metadata!,
        work: { statusReason: 'Waiting for the build' } } }, nowMs);
    expect(explained).toMatchObject({ statusReason: 'Waiting for the build',
        awareness: { statusReason: 'Waiting for the build' } });
    expect(explained.state).toBe(baseline.state);
    expect(explained.statusText).toBe(baseline.statusText);
    expect(explained.awareness.operational).toEqual(baseline.awareness.operational);
});

function createPendingUserMessage(overrides: Partial<PendingMessage> = {}): PendingMessage {
    return {
        id: 'pending-first-turn',
        localId: 'pending-first-turn',
        createdAt: 999_000,
        updatedAt: 999_000,
        source: 'local_outbound',
        deliveryStatus: 'queued',
        text: 'Start here',
        displayText: 'Start here',
        rawRecord: {
            role: 'user',
            content: { type: 'text', text: 'Start here' },
            meta: {},
        },
        ...overrides,
    };
}

describe('shared transient session titles', () => {
    it('seeds Bots per Session, retains supplied rerolls and preserves ordinary folder identity', async () => {
        const { getSessionAvatarId } = await import('./sessionUtils');
        const metadata = { path: '/same-folder', host: 'host', machineId: 'machine' };
        const a = createBaseSession({ id: 'bot-a', metadata: { ...metadata, bot: { kind: 'bot' } } });
        const b = createBaseSession({ id: 'bot-b', metadata: { ...metadata, bot: { kind: 'bot' } } });
        expect(getSessionAvatarId(a)).toBe('bot-a');
        expect(getSessionAvatarId(b, 'another-local-profile')).toBe('bot-b');
        expect(getSessionAvatarId({ ...a, metadata: { ...a.metadata!, botFace: { seed: 'preview-seed' } } })).toBe('preview-seed');
        expect(getSessionAvatarId(createBaseSession({ metadata }))).toBe('machine:/same-folder');
    });
    it('can name a freshly authorized snapshot without adopting a cached same-id title', async () => {
        const { getSessionName, readSessionNameIfNamed } = await import('./sessionUtils');
        const session = createBaseSession({ serverId: 'home-a', metadata: { path: '/project', host: 'devbox' } });
        const cached = createSessionListRenderableSessionFixture({
            id: session.id, metadata: { path: '/private', summaryText: 'Previous Account private title' },
        });
        storage.setState({
            sessionListRowsByServerId: { 'home-a': { [session.id]: cached } },
            sessions: { [session.id]: { ...session, metadata: { path: '/private', host: 'old-host', machineId: 'old-machine' } } },
        });
        expect(getSessionName(session, 'home-a')).toBe('Previous Account private title');
        expect(readSessionNameIfNamed(session, 'home-a', { snapshotOnly: true })).toBe('project');
    });

    it('names a separated member\'s Session at its workspace root by the workspace, never by the member digest', async () => {
        const { getSessionName } = await import('./sessionUtils');
        const digest = '770cf64d44d259c85fd16505c1947428cd90e2221cf85cb580f86b68cc34fb1d';
        const metadata = { path: `/srv/happier/members/${digest}`, homeDir: `/var/lib/happier/members/${digest}`, host: 'lima' };
        expect(getSessionName(createBaseSession({ metadata }), undefined, { snapshotOnly: true })).not.toContain(digest.slice(0, 8));
        expect(getSessionName(createBaseSession({ metadata: { ...metadata, path: `${metadata.path}/api` } }), undefined, { snapshotOnly: true })).toBe('api');
    });

    it('names full Sessions and their roster/list/Talk rows consistently before a summary arrives', async () => {
        const { getSessionName } = await import('./sessionUtils');
        const session = createBaseSession({
            serverId: 'home-a', metadata: { path: '/tmp', host: 'devbox', bot: { kind: 'bot' } },
        });
        const row = buildSessionListRenderableFromSession(session, undefined, [{
            id: 'first-prompt', kind: 'user-text', localId: null, createdAt: 1,
            text: 'Internal prompt', displayText: '  Plan the\n release  ',
        }]);
        storage.setState({ sessionListRowsByServerId: { 'home-a': { [session.id]: row } } });

        expect(getSessionName(row, 'home-a')).toBe('Plan the release');
        expect(getSessionName(session)).toBe('Plan the release');
        expect(getSessionName({ ...session, metadata: { ...session.metadata!, name: 'Release bot' } })).toBe('Release bot');
        expect(getSessionName({ ...session, metadata: { ...session.metadata!, summary: { text: 'Saved title', updatedAt: 2 } } })).toBe('Saved title');
        const namedRow = { ...row, metadata: { ...row.metadata!, summaryText: 'User  chosen title' } };
        storage.setState({ sessionListRowsByServerId: { 'home-a': { [session.id]: namedRow } } });
        expect(getSessionName(session)).toBe(getSessionName(namedRow, 'home-a'));
    });

    it('keeps transient title lookup within the Session Home and does not revive unreadable metadata', async () => {
        const { getSessionName } = await import('./sessionUtils');
        const session = createBaseSession({ serverId: 'home-b', metadata: { path: '/tmp', host: 'devbox' } });
        const row = createSessionListRenderableSessionFixture({
            id: session.id, metadata: { path: '/tmp', summaryText: 'Other Home title' },
        });
        storage.setState({ sessionListRowsByServerId: { 'home-a': { [session.id]: row } } });
        expect(getSessionName(session)).toBe('tmp');
        expect(getSessionName({ ...session, serverId: 'home-a', metadata: null })).toBe('session.untitled');
    });
});

describe('getSessionStatus', () => {
    it.each(['cancelled', 'failed'] as const)('shows a cloud disconnect in the Session list when the turn is %s', async (latestTurnStatus) => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            active: false, presence: 10, latestTurnStatus, latestTurnStatusObservedAt: 20,
            latestReadyEventSeq: 1,
            lastRuntimeIssue: {
                v: 1, code: 'session_cloud_disconnected', scope: 'primary_session',
                source: 'stream_error', status: 'failed', occurredAt: 20,
            },
        });
        expect(getSessionStatus(buildSessionListRenderableFromSession(session, undefined, []), 30))
            .toMatchObject({ state: 'disconnected', isPulsing: false });
    });

    it('shares observed managed wake with Session faces while keeping runtime connectivity truthful', async () => {
        const { getSessionStatus, presentSessionAwarenessV1 } = await import('./sessionUtils');
        const { deriveManagedWakeProjection } = await import('@/sync/domains/pending/managedWakeProjection');
        const { readBotActivity } = await import('@/components/sessions/bots/botActivity');
        const session = createSessionFixture({ encryptionMode: 'plain', active: false, activeAt: 100, presence: 100 });
        const managed = { id: 'managed-a', homeId: 'home-a', creationState: 'active' as const,
            allocation: 'bound' as const, enrolledMachineId: 'guest-a', wakeOnAcceptedMessage: true,
            controller: { machineId: 'controller-a', installationId: 'installation-a' },
            observation: { observedAt: 200, availability: 'present' as const, power: 'stopped' as const, storage: 'retained' as const },
            submittedNativeEffect: { intent: 'start' as const, intentRevision: 2, requestId: 'wake-a',
                controller: { machineId: 'controller-a', installationId: 'installation-a' } },
        };
        const projection = deriveManagedWakeProjection({ managed,
            pending: { source: 'server_pending', pendingDeliveryStatus: 'server_queued' },
            activation: { requestId: 'pending-a', requestedAt: 200, status: 'waiting' },
            machineReachable: false, runtimeResuming: false });
        expect(projection?.kind).toBe('starting');
        expect(getSessionStatus(session, 300)).toMatchObject({ state: 'disconnected', isConnected: false });
        const terminal = { ...session, latestTurnStatus: 'completed' as const, latestTurnStatusObservedAt: 250,
            latestReadyEventSeq: 1 };
        const permission = { ...session, active: true, presence: 'online' as const, pendingPermissionRequestCount: 1,
            pendingUserActionRequestCount: 0, pendingRequestObservedAt: 290 };
        for (const facts of [{ managedWakeProjection: projection },
            { managedWakeMachine: { state: 'starting' as const, nativeReady: false, activationStatus: 'waiting' as const } }]) {
            for (const source of [session, buildSessionListRenderableFromSession(session, undefined, [])]) {
                const status = getSessionStatus(source, 300, facts);
                expect(status).toMatchObject({ state: 'resuming', bucket: 'working', isConnected: false, isPulsing: false });
                expect(presentSessionAwarenessV1(status.awareness).state).toBe('resuming');
                expect(readBotActivity(source, 300, status)).toBe('working');
            }
            expect(getSessionStatus(terminal, 300, facts).state).toBe('ready');
            expect(getSessionStatus(permission, 300, facts).state).toBe('permission_required');
        }
        expect(getSessionStatus(session, 300, { managedWakeMachine: {
            state: null, nativeReady: true, activationStatus: 'failed',
        } }).state).toBe('disconnected');
        expect(getSessionStatus(session, 300, { managedWakeMachine: {
            state: 'starting', nativeReady: false, activationStatus: 'failed',
        } }).state).toBe('resuming');
    });
    it.each([
        ['encrypted_access_pending', 'access_pending'],
        ['recipient_encryption_setup_required', 'setup_required'],
        ['encrypted_access_needs_repair', 'repair_needed'],
        ['encrypted_content_unavailable', 'content_unavailable'],
    ] as const)('keeps %s visible without working motion', async (encryptedContentAvailability, state) => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({ encryptionMode: 'e2ee', encryptedContentAvailability,
            metadata: null, latestTurnStatus: 'in_progress', activeAt: 1_000 });
        expect(getSessionStatus(session, 1_000)).toMatchObject({ state, isPulsing: false, shouldShowStatus: true });
    });
    it('keeps undecided content quiet without claiming a runtime state', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({ encryptionMode: 'e2ee', encryptedContentAvailability: undefined,
            metadata: null, latestTurnStatus: 'in_progress', activeAt: 1_000 });
        expect(getSessionStatus(session, 1_000)).toMatchObject({
            state: 'unknown', statusText: '—', isPulsing: false, shouldShowStatus: false,
        });
    });
    it('does not let presence age stop working motion: Session liveness is the server transition', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        // 2026-11-04 heartbeat ruling applied to Sessions: online/offline are
        // published as transitions; there is no per-beat clock to age out.
        const session = createBaseSession({ activeAt: 1, latestTurnStatus: 'in_progress' });
        expect(getSessionStatus(session, 200_000)).toMatchObject({ state: 'thinking', isPulsing: true });
    });

    it('returns disconnected when presence is not online', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({ presence: 123 });
        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('disconnected');
        expect(status.isConnected).toBe(false);
        expect(status.shouldShowStatus).toBe(true);
    });

    it('reads a hydrated Session the Home marked inactive as last seen, never as an unknown status', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        // HTTP hydration carries the durable `active: false` but no device-observed presence.
        const session = createBaseSession({ active: false, presence: undefined, activeAt: 1_000 });
        const status = getSessionStatus(session, 1_000 + 3 * 60 * 60 * 1_000, 0);
        expect(status.state).toBe('disconnected');
        expect(status.statusText).not.toBe('status.unknown');
    });

    it('surfaces recoverable session-control unserviceability without Runtime Activity state', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            active: false,
            presence: 123,
            metadata: {
                path: '/repo', host: 'local',
                terminal: {
                    mode: 'tmux', tmux: { target: 'happy:win-1' },
                    controlServiceabilityV1: { v: 1, state: 'recoverable_unservable', observedAt: 456 },
                },
            },
        });
        expect(getSessionStatus(session, 1_000, 0)).toMatchObject({
            state: 'recoverable_unservable', isConnected: false, shouldShowStatus: true,
        });
    });

    it('does not read private terminal control state from layout-v1 shared metadata', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            metadataLayoutVersion: 1,
            metadata: {
                v: 1,
                terminalControlServiceabilityV1: {
                    v: 1,
                    state: 'recoverable_unservable',
                    observedAt: 456,
                },
            } as unknown as Session['metadata'],
            ownerMetadataView: null,
        });

        expect(getSessionStatus(session, 1_000, 0).state).toBe('waiting');
    });

    it('formats last-seen without throwing when activeAt is missing or invalid', async () => {
        const { formatLastSeen } = await import('./sessionUtils');

        // Sessions can reach the disconnected status line without a usable
        // activeAt; the formatter must degrade instead of rendering garbage
        // (or crashing once the date formatting path throws on invalid dates).
        expect(() => formatLastSeen(undefined as unknown as number)).not.toThrow();
        expect(() => formatLastSeen(Number.NaN)).not.toThrow();
        expect(() => formatLastSeen(0)).not.toThrow();
        expect(typeof formatLastSeen(undefined as unknown as number)).toBe('string');
        expect(formatLastSeen(undefined as unknown as number).length).toBeGreaterThan(0);
        expect(formatLastSeen(undefined as unknown as number)).not.toContain('Invalid');
    });

    it('returns permission_required when the agent has pending requests', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: { tool: 'tool', arguments: {}, createdAt: 900 },
                },
                completedRequests: null,
            },
        });
        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('permission_required');
        expect(status.isConnected).toBe(true);
        expect(status.shouldShowStatus).toBe(true);
    });

    it('returns permission_required when pending transcript requests only exist in the registered storage state', async () => {
        const { getSessionStatus } = await import('./sessionUtils');

        seedTranscriptFixtures({
            s1: {
                messages: [
                    {
                        kind: 'tool-call',
                        id: 'm-tool-1',
                        localId: null,
                        createdAt: 10,
                        children: [],
                        tool: {
                            id: 'req1',
                            name: 'writeTextFile',
                            state: 'running',
                            input: { path: '/tmp/test.txt' },
                            createdAt: 10,
                            permission: {
                                id: 'req1',
                                status: 'pending',
                                kind: 'permission',
                            },
                        },
                    },
                ],
                messagesVersion: 1,
            },
        });
        const session = createBaseSession({
            agentState: {
                controlledByUser: null,
                requests: {},
                completedRequests: null,
            },
        });

        const status = getSessionStatus(session, 1_000, 0);

        expect(status.state).toBe('permission_required');
        expect(status.isConnected).toBe(true);
    });

    it('does not surface permission_required when a session is inactive (even if stale pending flags exist)', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const status = getSessionStatus({
            id: 's-renderable',
            encryptionMode: 'plain',
            seq: 1,
            createdAt: 0,
            updatedAt: 0,
            active: false,
            activeAt: 0,
            archivedAt: null,
            pendingVersion: 0,
            pendingCount: 0,
            metadataVersion: 0,
            agentStateVersion: 0,
            metadata: null,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
            accessLevel: undefined,
            canApprovePermissions: undefined,
            hasPendingPermissionRequests: true,
            hasPendingUserActionRequests: false,
        } as any, 1_000, 0);

        expect(status.state).toBe('waiting');
    });

    it('uses the current theme status colors in the status hook: the dot keeps the state colour, the words take a text role', async () => {
        const { useSessionStatus } = await import('./sessionUtils');
        const hook = await renderHook(() => useSessionStatus(createBaseSession({
            thinking: true,
            thinkingAt: Date.now(),
        })));

        expect(hook.getCurrent()).toMatchObject({
            state: 'thinking',
            statusColor: '#454545',
            statusDotColor: '#555555',
            isPulsing: true,
        });
    });

    it('uses static working text in the status hook when animated working text is disabled', async () => {
        setWorkingTextAnimation(false);
        const { useSessionStatus } = await import('./sessionUtils');
        const hook = await renderHook(() => useSessionStatus(createBaseSession({
            thinking: true,
            thinkingAt: Date.now(),
        })));

        expect(hook.getCurrent()).toMatchObject({
            state: 'thinking',
            statusText: 'status.working',
        });
    });

    it('presents the host-published retry of the working turn and keeps Stop available', async () => {
        const { getSessionStatus, presentSessionAwarenessV1, shouldShowAbortButtonForSessionState } = await import('./sessionUtils');
        const nowMs = Date.now();
        const retrying = getSessionStatus(createBaseSession({ thinking: true, thinkingAt: nowMs, metadata: { path: '/workspace', host: 'dev',
            sessionTurnProgressV1: { turnId: 'turn-1', phase: 'retrying', attempt: 3, reason: 'connection_failed' } } as Session['metadata'] }), nowMs);
        expect(retrying).toMatchObject({ state: 'thinking', statusText: 'status.tryingAgain', detailText: 'status.retryingAttempt',
            turnRetry: { attempt: 3, reason: 'connection_failed' } });
        // Whose answer is missing: the Agent by its name. An Agent that asks to wait was reached, so it keeps the plain words.
        const waitingForDevin = (reason: string) => getSessionStatus(createBaseSession({ thinking: true, thinkingAt: nowMs, metadata: { path: '/workspace', host: 'dev',
            flavor: 'devin', sessionTurnProgressV1: { turnId: 'turn-1', phase: 'retrying', reason } } as Session['metadata'] }), nowMs);
        for (const reason of ['connection_failed', 'server_error']) {
            const unreached = waitingForDevin(reason);
            expect(unreached.statusText).toBe('status.cantReachAgent');
            expect(unreached.awareness.turnRetryServiceLabel).toBe('Devin');
            // Nobody counted attempts, so none is claimed.
            expect(unreached.detailText).toBeUndefined();
            expect(presentSessionAwarenessV1(unreached.awareness).statusText).toBe(unreached.statusText);
        }
        expect(waitingForDevin('rate_limited').statusText).toBe('status.tryingAgain');
        expect(presentSessionAwarenessV1(retrying.awareness).statusText).toBe(retrying.statusText);
        expect(shouldShowAbortButtonForSessionState(retrying.state)).toBe(true);
        // The fact describes the working turn only; an idle Session never shows a stale retry.
        const idle = getSessionStatus(createBaseSession({ thinking: false, metadata: { path: '/workspace', host: 'dev',
            sessionTurnProgressV1: { turnId: 'turn-1', phase: 'retrying', attempt: 3, reason: 'connection_failed' } } as Session['metadata'] }), nowMs);
        expect(idle).not.toHaveProperty('turnRetry');
        expect(getSessionStatus(createBaseSession({ thinking: true, thinkingAt: nowMs }), nowMs)).not.toHaveProperty('turnRetry');
    });

    it('returns action_required when the agent has pending user-action requests', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: { tool: 'AskUserQuestion', kind: 'user_action', arguments: { q: 'x' }, createdAt: 1 },
                },
                completedRequests: null,
            },
        });
        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('action_required');
        expect(status.isConnected).toBe(true);
        expect(status.shouldShowStatus).toBe(true);
    });

    it('does not surface action_required when a session is inactive (even if stale pending flags exist)', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const status = getSessionStatus({
            id: 's-renderable',
            encryptionMode: 'plain',
            seq: 1,
            createdAt: 0,
            updatedAt: 0,
            active: false,
            activeAt: 0,
            archivedAt: null,
            pendingVersion: 0,
            pendingCount: 0,
            metadataVersion: 0,
            agentStateVersion: 0,
            metadata: null,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
            accessLevel: undefined,
            canApprovePermissions: undefined,
            hasPendingPermissionRequests: false,
            hasPendingUserActionRequests: true,
        } as any, 1_000, 0);

        expect(status.state).toBe('waiting');
    });

    it('does not return resuming for inactive sessions with only an optimistic prompt', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const status = getSessionStatus(createBaseSession({
            active: false,
            presence: 'online',
            optimisticThinkingAt: 1_000,
        }), 1_100, 0);

        expect(status.state).toBe('waiting');
        expect(status.shouldShowStatus).toBe(false);
        expect(status.isPulsing).toBeFalsy();
    });

    it('does not return permission_required when agentState.requests is stale relative to completedRequests', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 100 },
                },
                completedRequests: {
                    req1: {
                        tool: 'Bash',
                        arguments: { command: 'ls' },
                        createdAt: 100,
                        completedAt: 200,
                        status: 'canceled',
                        reason: null,
                        mode: null,
                        allowedTools: null,
                        decision: null,
                    },
                },
            },
        });
        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('waiting');
    });

    it('does not return action_required when transcript marks the same request as canceled', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 's-transcript-canceled',
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: { q: 'continue?' },
                        createdAt: 100,
                    },
                },
                completedRequests: null,
            },
        });

        seedTranscriptFixtures({
            's-transcript-canceled': {
                messages: [
                    {
                        kind: 'tool-call',
                        id: 'm-tool-1',
                        localId: null,
                        createdAt: 100,
                        children: [],
                        tool: {
                            id: 'req1',
                            name: 'AskUserQuestion',
                            state: 'error',
                            input: { q: 'continue?' },
                            createdAt: 100,
                            completedAt: 101,
                            permission: {
                                id: 'req1',
                                status: 'canceled',
                                kind: 'user_action',
                            },
                        },
                    },
                ],
                messagesVersion: 1,
            },
        });

        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('waiting');
    });

    it('does not return action_required when agentState user_action requests are stale relative to completedRequests', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: { q: 'continue?' },
                        createdAt: 100,
                    },
                },
                completedRequests: {
                    req1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: { q: 'continue?' },
                        createdAt: 100,
                        completedAt: 200,
                        status: 'canceled',
                        reason: null,
                        mode: null,
                        allowedTools: null,
                        decision: null,
                    },
                },
            },
        });

        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('waiting');
    });

    // Only an Agent that declares it lets a cancelled question cover its repeat (d86816c389f); for any other the person still answers.
    it.each([['claude', 'thinking'], ['codex', 'action_required']] as const)('reads a %s question repeated right after its canonical cancellation as %s', async (flavor, state) => {
        const { getSessionStatus } = await import('./sessionUtils');
        const question = { questions: [{ question: 'How should I proceed?', options: [{ label: 'Continue' }] }] };
        const session = createBaseSession({
            metadata: { path: '/workspace', host: 'dev', flavor },
            thinking: true,
            thinkingAt: 900,
            agentState: {
                controlledByUser: null,
                requests: {
                    perm_generated: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: question,
                        createdAt: 10_500,
                        source: CLAUDE_LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE,
                    },
                },
                completedRequests: {
                    toolu_canonical: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: question,
                        createdAt: 1_000,
                        completedAt: 10_000,
                        status: 'canceled',
                        reason: CLAUDE_LOCAL_PERMISSION_BRIDGE_STOPPED_REASON,
                        source: CLAUDE_LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE,
                    },
                },
            },
        });

        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe(state);
    });

    it('returns thinking when session.thinking is fresh', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({ thinking: true, thinkingAt: 900 });
        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('thinking');
        expect(status.isConnected).toBe(true);
        expect(status.shouldShowStatus).toBe(true);
        expect(status.isPulsing).toBe(true);
    });

    it('returns static translated working text when requested by list row callers', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({ thinking: true, thinkingAt: 900 });
        const status = getSessionStatus(session, 1_000, {
            vibingIndex: 0,
        });

        expect(status.state).toBe('thinking');
        expect(status.statusText).toBe('status.working');
    });

    it('uses caller-provided status colors when resolving session status', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({ thinking: true, thinkingAt: 900 });
        const status = getSessionStatus(session, 1_000, {
            statusColors: {
                connected: '#connected',
                connecting: '#connecting',
                actionRequired: '#action',
                disconnected: '#disconnected',
                error: '#error',
                default: '#default',
            },
        });

        expect(status.statusColor).toBe('#default');
        expect(status.statusDotColor).toBe('#default');
    });

    it('uses a neutral color token and distinct label for background activity', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;
        const session = createBaseSession({
            thinking: false,
            thinkingAt: 0,
            latestTurnStatus: null,
            latestTurnStatusObservedAt: now - 10_000,
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: now - 1_000,
            runtimeActivityRevision: now + 60_000,
        });

        const status = getSessionStatus(session, now, {
            statusColors: {
                connected: '#connected',
                connecting: '#connecting',
                actionRequired: '#action',
                disconnected: '#disconnected',
                error: '#error',
                default: '#default',
            },
        });

        expect(status.state).toBe('background_active');
        expect(status.statusText).toBe('status.backgroundActive');
        expect(status.shouldShowStatus).toBe(true);
        expect(status.statusColor).toBe('#default');
        expect(status.statusDotColor).toBe('#default');
        expect(status.isPulsing).toBe(false);
    });

    it('does not return thinking when session.thinking is stale', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            thinking: true,
            thinkingAt: 1_000,
        });
        const status = getSessionStatus(session, 130_001, 0);
        expect(status.state).toBe('waiting');
    });

    it('returns thinking when the latest primary turn is fresh in progress', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 900,
            thinking: false,
        });
        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('thinking');
        expect(status.isPulsing).toBe(true);
    });

    it('retains canonical in-progress work until a terminal update when runtime freshness is unknown', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 1_000,
            thinking: false,
        });
        const status = getSessionStatus(session, 130_001, 0);
        expect(status.state).toBe('thinking');
    });

    it('clears stale thinking after a completed primary turn projection', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = {
            ...createBaseSession({
                latestTurnStatus: 'completed',
                meaningfulActivityAt: 500,
                thinking: true,
            }),
            latestTurnStatusObservedAt: 1_000,
        };
        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('ready');
        expect(status.shouldShowStatus).toBe(true);
        expect(status.isPulsing).toBe(false);
    });

    it('does not keep active sessions working when only meaningful activity is newer than the completed turn projection', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = {
            ...createBaseSession({
                active: true,
                presence: 'online',
                meaningfulActivityAt: 1_500,
                thinking: false,
                latestTurnStatus: 'completed',
            }),
            latestTurnStatusObservedAt: 1_000,
        };
        const status = getSessionStatus(session, 1_600, 0);
        expect(status.state).toBe('ready');
        expect(status.shouldShowStatus).toBe(true);
        expect(status.isPulsing).toBe(false);
    });

    it('keeps a completed turn with continuing provider runtime activity as background work, not foreground work', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;
        const session = createBaseSession({
            active: true,
            presence: 'online',
            thinking: false,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: now - 10_000,
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: now - 1_000,
            runtimeActivityRevision: now + 60_000,
        });

        const status = getSessionStatus(session, now, 0);

        expect(status.state).toBe('background_active');
        expect(status.isPulsing).toBe(false);
        expect(status.awareness?.runtime).toBe('background_active');
    });

    it('keeps old background observations of an online Session in Working; awaiting-updates is for stale awareness', async () => {
        const { getSessionStatus, presentSessionAwarenessV1 } = await import('./sessionUtils');
        const now = 1_000_000;
        const session = createBaseSession({
            active: true,
            presence: 'online',
            activeAt: now - 300_000,
            thinking: false,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: now - 300_000,
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 2,
            runtimeActivityObservedAt: now - 300_000,
        });
        const status = getSessionStatus(session, now);
        expect(status).toMatchObject({
            state: 'background_active', bucket: 'working', statusText: 'status.backgroundActive',
            isPulsing: false, awareness: { runtime: 'background_active', freshness: 'live' },
        });
        expect(presentSessionAwarenessV1({ ...status.awareness!, freshness: 'stale' })).toMatchObject({
            state: 'background_active', statusText: 'status.awaitingUpdates',
        });
        expect(presentSessionAwarenessV1({ ...status.awareness!, freshness: 'stale', staleSinceObservationAtMs: now - 300_000 })).toMatchObject({
            state: 'background_active', statusText: 'status.updatedAtTime',
        });
        expect(getSessionStatus({ ...session, activeAt: now, runtimeActivityObservedAt: now }, now)).toMatchObject({
            state: 'background_active', bucket: 'working', statusText: 'status.backgroundActive',
            awareness: { freshness: 'live' },
        });
    });

    it('keeps offline precedence over provider runtime activity', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;

        expect(getSessionStatus(createBaseSession({
            active: false,
            presence: now - 10_000,
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 1,
        }), now)).toMatchObject({
            state: 'disconnected',
            isConnected: false,
        });
    });

    it('suppresses provider runtime activity status for archived sessions', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;

        expect(getSessionStatus(createBaseSession({
            archivedAt: now - 1,
            resumingAt: now - 2,
            pendingUserActionRequestCount: 1,
            pendingRequestObservedAt: now - 2,
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 1,
        }), now)).toMatchObject({
            state: 'archived',
            shouldShowStatus: false,
        });
    });

    it('ignores stale provider runtime activity after a completed foreground turn', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;
        const session = createBaseSession({
            active: true,
            presence: 'online',
            thinking: false,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: now - 10_000,
            runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: now - 300_000,
            runtimeActivityRevision: now - 1,
        });

        const status = getSessionStatus(session, now, 0);

        expect(status.state).toBe('ready');
        expect(status.shouldShowStatus).toBe(true);
        expect(status.isPulsing).toBe(false);
    });

    it('does not use legacy thinking after an older completed turn projection', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = {
            ...createBaseSession({
                active: true,
                presence: 'online',
                thinking: true,
                thinkingAt: 1_500,
                latestTurnStatus: 'completed',
            }),
            latestTurnStatusObservedAt: 1_000,
        };
        const status = getSessionStatus(session, 1_600, 0);
        expect(status.state).toBe('ready');
        expect(status.shouldShowStatus).toBe(true);
        expect(status.isPulsing).toBe(false);
    });

    it('shows working after a send even after it leaves the pending queue', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;
        const session = createBaseSession({ optimisticThinkingAt: now - 1_000 });
        const status = getSessionStatus(session, now, 0);
        expect(status.state).toBe('thinking');
    });

    it.each(['completed', 'cancelled'] as const)('shows working for a fresh local queue entry after a %s turn', async (latestTurnStatus) => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;
        const session = createBaseSession({ latestTurnStatus });
        const status = getSessionStatus(session, now, {
            hasPendingUserMessages: true,
            optimisticPendingUserMessageAt: now - 1_000,
        });
        expect(status.state).toBe('thinking');
        expect(status.statusText).toBe('status.working');
        expect(status.shouldShowStatus).toBe(true);
    });

    it.each([
        ['does not know yet whether it is online', undefined, 'thinking'],
        ['knows that it is offline', 999_000, 'ready'],
    ] as const)('reads a message just sent from a page that %s', async (_name, presence, state) => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;
        const session = createBaseSession({ active: true, presence, latestTurnStatus: 'completed', optimisticThinkingAt: now - 1_000 });
        expect(getSessionStatus(session, now).state).toBe(state);
    });

    it('does not return resuming when an inactive session only has recent optimistic send activity', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;
        const session = createBaseSession({
            active: false,
            presence: now - 10_000,
            optimisticThinkingAt: now - 1_000,
        });
        const status = getSessionStatus(session, now, 0);
        expect(status.state).toBe('disconnected');
        expect(status.shouldShowStatus).toBe(true);
        expect(status.isPulsing).toBeFalsy();
    });

    it('returns one shared resuming state while the explicit resume lifecycle marker is fresh', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;
        const status = getSessionStatus(createBaseSession({
            active: true,
            presence: 'online',
            resumingAt: now - 5_000,
        }), now, 0);

        expect(status).toMatchObject({
            state: 'resuming',
            isConnected: true,
            isPulsing: false,
        });
    });

    it('keeps the explicit resuming lifecycle visible through the temporary offline attach gap', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;
        const status = getSessionStatus(createBaseSession({
            active: false,
            presence: now - 10_000,
            resumingAt: now - 5_000,
        }), now, 0);

        expect(status).toMatchObject({
            state: 'resuming',
            isConnected: false,
            isPulsing: false,
        });
    });

    it('trusts the store-owned resuming marker instead of independently aging it out', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const now = 1_000_000;
        const status = getSessionStatus(createBaseSession({
            active: false,
            presence: now - 10_000,
            resumingAt: now - 30_001,
        }), now, 0);

        expect(status).toMatchObject({
            state: 'resuming',
            isConnected: false,
            isPulsing: false,
        });
    });

    it('does not treat stale optimisticThinkingAt as thinking', async () => {
        const { getSessionStatus, OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS } = await import('./sessionUtils');
        const now = 1_000_000;
        const session = createBaseSession({ optimisticThinkingAt: now - OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS - 1 });
        const status = getSessionStatus(session, now, 0);
        expect(status.state).toBe('waiting');
    });

    it('does not treat optimisticThinkingAt exactly at timeout as thinking', async () => {
        const { getSessionStatus, OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS } = await import('./sessionUtils');
        const now = 1_000_000;
        const session = createBaseSession({ optimisticThinkingAt: now - OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS });
        const status = getSessionStatus(session, now, 0);
        expect(status.state).toBe('waiting');
    });

    it('prioritizes permission_required over thinking state', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            thinking: true,
            thinkingAt: 900,
            agentState: {
                controlledByUser: false,
                requests: {
                    req1: { tool: 'tool', arguments: {}, createdAt: 900 },
                },
                completedRequests: null,
            },
        });
        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('permission_required');
    });

    it('prioritizes action_required over thinking state', async () => {
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            thinking: true,
            thinkingAt: 900,
            agentState: {
                controlledByUser: false,
                requests: {
                    req1: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 1 },
                },
                completedRequests: null,
            },
        });
        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('action_required');
    });
});

describe('listPendingPermissionRequests', () => {
    it('returns an empty list when the session is inactive', async () => {
        const { listPendingPermissionRequests } = await import('./sessionUtils');
        const session = createBaseSession({
            active: false,
            presence: 123,
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 5 },
                },
                completedRequests: null,
            },
        });

        expect(listPendingPermissionRequests(session)).toEqual([]);
    });

    it('returns an empty list when session.active is missing/unknown (conservative)', async () => {
        const { listPendingPermissionRequests } = await import('./sessionUtils');
        const session = createBaseSession({
            active: undefined as any,
            presence: 'online',
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 5 },
                },
                completedRequests: null,
            },
        });

        expect(listPendingPermissionRequests(session)).toEqual([]);
    });

    it('filters out requests that are user-action prompts (kind=user_action) and custom-tool fallbacks', async () => {
        const { listPendingPermissionRequests } = await import('./sessionUtils');
        const session = createBaseSession({
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: { tool: 'AskUserQuestion', kind: 'user_action', arguments: { q: 'x' }, createdAt: 1 },
                    req2: { tool: 'ExitPlanMode', arguments: {}, createdAt: 2 },
                    req3: { tool: 'exit_plan_mode', arguments: {}, createdAt: 3 },
                    req4: { tool: 'AcpHistoryImport', arguments: {}, createdAt: 4 },
                    req4b: { tool: 'SomeNewInteractiveTool', kind: 'user_action', arguments: {}, createdAt: 4 },
                    req5: { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 5 },
                },
                completedRequests: null,
            },
        });

        expect(listPendingPermissionRequests(session)).toEqual([
            { id: 'req5', tool: 'Bash', kind: 'permission', arguments: { command: 'ls' }, createdAt: 5 },
        ]);
    });

    it('includes permissionSuggestions when present on agentState requests', async () => {
        const { listPendingPermissionRequests } = await import('./sessionUtils');
        const suggestions = [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }];
        const session = createBaseSession({
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 5, permissionSuggestions: suggestions },
                },
                completedRequests: null,
            },
        });

        expect(listPendingPermissionRequests(session)).toEqual([
            {
                id: 'req1',
                tool: 'Bash',
                kind: 'permission',
                arguments: { command: 'ls' },
                createdAt: 5,
                permissionSuggestions: suggestions,
            },
        ]);
    });

    it('falls back to pending transcript tool-call permissions when agentState is missing', async () => {
        const { listPendingPermissionRequests } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 's-transcript-perm',
            active: false,
            presence: 123,
            agentState: null,
        });

        expect(listPendingPermissionRequests(session, [
            {
                kind: 'tool-call',
                id: 'm-tool-1',
                localId: null,
                createdAt: 2,
                children: [],
                tool: {
                    id: 'perm_tool_1',
                    name: 'Bash',
                    state: 'completed',
                    input: { command: 'printf hello > hello.txt' },
                    createdAt: 2,
                    startedAt: 2,
                    completedAt: 3,
                    description: 'Write file',
                    result: {},
                    permission: {
                        id: 'perm_tool_1',
                        status: 'pending',
                    },
                },
            },
        ] as any)).toEqual([]);
    });

    it('reads pending transcript tool-call permissions from normalized stored session messages when no messages are passed', async () => {
        const { listPendingPermissionRequests } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 's-transcript-perm-normalized',
            agentState: null,
        });
        const transcriptMessage = {
            kind: 'tool-call',
            id: 'm-tool-1',
            localId: null,
            createdAt: 2,
            children: [],
            tool: {
                id: 'perm_tool_1',
                name: 'Bash',
                state: 'completed',
                input: { command: 'printf hello > hello.txt' },
                createdAt: 2,
                startedAt: 2,
                completedAt: 3,
                description: 'Write file',
                result: {},
                permission: {
                    id: 'perm_tool_1',
                    status: 'pending',
                },
            },
        } as any;

        seedTranscriptFixtures({
            ...storage.getState().sessionMessages,
            's-transcript-perm-normalized': {
                messageIdsOldestFirst: ['m-tool-1'],
                messagesById: {
                    'm-tool-1': transcriptMessage,
                },
                messagesMap: {
                    'm-tool-1': transcriptMessage,
                },
            } as any,
        });

        expect(listPendingPermissionRequests(session)).toEqual([
            {
                id: 'perm_tool_1',
                tool: 'Bash',
                kind: 'permission',
                arguments: { command: 'printf hello > hello.txt' },
                createdAt: 2,
                createdAtIsTranscriptOnly: true,
            },
        ]);
    });

    it('trusts zero projected pending request counts instead of scanning stored transcript tool calls', async () => {
        const { listPendingPermissionRequests } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 's-zero-projected-pending-counts',
            agentState: null,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        });
        const transcriptMessage = {
            kind: 'tool-call',
            id: 'm-tool-1',
            localId: null,
            createdAt: 2,
            children: [],
            tool: {
                id: 'perm_tool_1',
                name: 'Bash',
                state: 'completed',
                input: { command: 'printf stale > stale.txt' },
                createdAt: 2,
                startedAt: 2,
                completedAt: 3,
                description: 'Write file',
                result: {},
                permission: {
                    id: 'perm_tool_1',
                    status: 'pending',
                },
            },
        } as any;

        seedTranscriptFixtures({
            ...storage.getState().sessionMessages,
            's-zero-projected-pending-counts': {
                messageIdsOldestFirst: ['m-tool-1'],
                messagesById: {
                    'm-tool-1': transcriptMessage,
                },
                messagesMap: {
                    'm-tool-1': transcriptMessage,
                },
            } as any,
        });

        expect(listPendingPermissionRequests(session)).toEqual([]);
    });

});

describe('listPendingTranscriptRequests', () => {
    it('returns transcript-backed user-action requests held in the current request ledger', async () => {
        const { listPendingTranscriptRequests } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 's-transcript-action',
            agentState: { requests: { ask_user_question_1: {
                tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 7,
            } } },
        });

        expect(listPendingTranscriptRequests(session, [
            {
                kind: 'tool-call',
                id: 'm-tool-action-1',
                localId: null,
                createdAt: 7,
                children: [],
                tool: {
                    id: 'ask_user_question_1',
                    name: 'AskUserQuestion',
                    state: 'completed',
                    input: {
                        questions: [
                            {
                                question: 'Should I continue with local voice QA?',
                                options: [{ label: 'Yes' }, { label: 'No' }],
                            },
                        ],
                    },
                    createdAt: 7,
                    startedAt: 7,
                    completedAt: 8,
                    description: 'Ask the user a question',
                    result: {},
                    permission: {
                        id: 'ask_user_question_1',
                        status: 'pending',
                        kind: 'user_action',
                    },
                },
            },
        ] as any)).toEqual([
            {
                id: 'ask_user_question_1',
                tool: 'AskUserQuestion',
                kind: 'user_action',
                arguments: {
                    questions: [
                        {
                            question: 'Should I continue with local voice QA?',
                            options: [{ label: 'Yes' }, { label: 'No' }],
                        },
                    ],
                },
                createdAt: 7,
            },
        ]);
    });
});

describe('listPendingUserActionRequests', () => {
    it('does not return requests that are terminal in the transcript even if agentState.requests still contains them', async () => {
        const { listPendingUserActionRequests } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 's-terminal-transcript',
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: { q: 'continue?' },
                        createdAt: 100,
                    },
                },
                completedRequests: null,
            },
        });

        expect(listPendingUserActionRequests(session, [
            {
                kind: 'tool-call',
                id: 'm-tool-1',
                localId: null,
                createdAt: 100,
                children: [],
                tool: {
                    id: 'req1',
                    name: 'AskUserQuestion',
                    state: 'error',
                    input: { q: 'continue?' },
                    createdAt: 100,
                    completedAt: 101,
                    permission: {
                        id: 'req1',
                        status: 'canceled',
                        kind: 'user_action',
                    },
                },
            } as any,
        ])).toEqual([]);
    });

    it('keeps requests pending when the transcript only shows a synthetic Request interrupted placeholder', async () => {
        const { listPendingUserActionRequests } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 's-interrupted-transcript',
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: { q: 'continue?' },
                        createdAt: 100,
                    },
                },
                completedRequests: null,
            },
        });

        expect(listPendingUserActionRequests(session, [
            {
                kind: 'tool-call',
                id: 'm-tool-1',
                localId: null,
                createdAt: 100,
                children: [],
                tool: {
                    id: 'req1',
                    name: 'AskUserQuestion',
                    state: 'error',
                    input: { q: 'continue?' },
                    createdAt: 100,
                    completedAt: 101,
                    result: { error: 'Request interrupted' },
                    permission: {
                        id: 'req1',
                        status: 'canceled',
                        kind: 'user_action',
                        reason: 'Request interrupted',
                    },
                },
            } as any,
        ])).toEqual([
            expect.objectContaining({
                id: 'req1',
                tool: 'AskUserQuestion',
                kind: 'user_action',
                arguments: { q: 'continue?' },
                createdAt: 100,
            }),
        ]);
    });

    it('keeps requests pending when a local Request interrupted placeholder carries an abort decision', async () => {
        const { listPendingUserActionRequests } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 's-aborted-transcript',
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: { q: 'continue?' },
                        createdAt: 100,
                    },
                },
                completedRequests: null,
            },
        });

        expect(listPendingUserActionRequests(session, [
            {
                kind: 'tool-call',
                id: 'm-tool-1',
                localId: null,
                createdAt: 100,
                children: [],
                tool: {
                    id: 'req1',
                    name: 'AskUserQuestion',
                    state: 'error',
                    input: { q: 'continue?' },
                    createdAt: 100,
                    completedAt: 101,
                    result: { error: 'Request interrupted' },
                    permission: {
                        id: 'req1',
                        status: 'canceled',
                        kind: 'user_action',
                        reason: 'Request interrupted',
                        decision: 'abort',
                    },
                },
            } as any,
        ])).toEqual([
            expect.objectContaining({
                id: 'req1',
                tool: 'AskUserQuestion',
                kind: 'user_action',
                arguments: { q: 'continue?' },
                createdAt: 100,
            }),
        ]);
    });
});

describe('getSessionStatus', () => {
    it('treats transcript-backed pending permissions as permission_required when agentState is missing', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState((state: any) => ({
            ...state,
            sessionMessages: {
                ...(state.sessionMessages ?? {}),
                's-transcript-status': {
                    messages: [
                        {
                            kind: 'tool-call',
                            id: 'm-tool-2',
                            localId: null,
                            createdAt: 5,
                            children: [],
                            tool: {
                                id: 'perm_tool_2',
                                name: 'Bash',
                                state: 'completed',
                                input: { command: 'printf hi > hi.txt' },
                                createdAt: 5,
                                startedAt: 5,
                                completedAt: 6,
                                description: 'Write file',
                                result: {},
                                permission: {
                                    id: 'perm_tool_2',
                                    status: 'pending',
                                },
                            },
                        },
                    ],
                },
            },
        }));
        const { getSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 's-transcript-status',
            agentState: null,
        });

        const status = getSessionStatus(session, 1_000, 0);
        expect(status.state).toBe('permission_required');
    });
});

describe('useSessionStatus', () => {
    it('uses a fresh local pending message as the optimistic first-turn status after delayed session hydration', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        try {
            setWorkingTextAnimation(false);
            storage.setState({ sessions: {
                's-first-turn-late-hydration': createBaseSession({
                    id: 's-first-turn-late-hydration',
                    optimisticThinkingAt: null,
                }),
            } });
            storage.setState({ sessionPending: {
                's-first-turn-late-hydration': {
                    messages: [
                        createPendingUserMessage({
                            id: 'pending-first-turn',
                            localId: 'pending-first-turn',
                            createdAt: Date.now() - 1_000,
                            updatedAt: Date.now() - 1_000,
                            source: 'local_outbound',
                            deliveryStatus: 'queued',
                        }),
                    ],
                    discarded: [],
                    isLoaded: false,
                },
            } });

            const { useSessionStatus } = await import('./sessionUtils');
            const hook = await renderHook(() => useSessionStatus(createBaseSession({
                id: 's-first-turn-late-hydration',
                optimisticThinkingAt: null,
            })));

            expect(hook.getCurrent()).toMatchObject({
                state: 'thinking',
                statusText: 'status.working',
                shouldShowStatus: true,
                isPulsing: true,
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not use old server pending messages as optimistic working evidence', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        try {
            storage.setState({ sessions: {
                's-server-pending': createBaseSession({
                    id: 's-server-pending',
                    optimisticThinkingAt: null,
                }),
            } });
            storage.setState({ sessionPending: {
                's-server-pending': {
                    messages: [
                        createPendingUserMessage({
                            id: 'server-pending',
                            localId: 'server-pending',
                            createdAt: Date.now() - 1_000,
                            updatedAt: Date.now() - 1_000,
                            source: 'server_pending',
                            deliveryStatus: 'queued',
                        }),
                    ],
                    discarded: [],
                    isLoaded: true,
                },
            } });

            const { useSessionStatus } = await import('./sessionUtils');
            const hook = await renderHook(() => useSessionStatus(createBaseSession({
                id: 's-server-pending',
                optimisticThinkingAt: null,
            })));

            expect(hook.getCurrent().state).toBe('pending_input');
        } finally {
            vi.useRealTimers();
        }
    });

    it('exposes working status for a pending first turn from session pending storage', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        try {
            setWorkingTextAnimation(false);
            storage.setState({ sessions: {
                's-first-turn': createBaseSession({
                    id: 's-first-turn',
                    optimisticThinkingAt: Date.now() - 1_000,
                }),
            } });
            storage.setState({ sessionPending: {
                's-first-turn': {
                    messages: [
                        createPendingUserMessage({
                            id: 'pending-first-turn',
                            localId: 'pending-first-turn',
                            createdAt: Date.now() - 1_000,
                            updatedAt: Date.now() - 1_000,
                        }),
                    ],
                    discarded: [],
                    isLoaded: false,
                },
            } });

            const { useSessionStatus } = await import('./sessionUtils');
            const hook = await renderHook(() => useSessionStatus(createBaseSession({
                id: 's-first-turn',
                optimisticThinkingAt: Date.now() - 1_000,
            })));

            expect(hook.getCurrent()).toMatchObject({
                state: 'thinking',
                statusText: 'status.working',
                shouldShowStatus: true,
                isPulsing: true,
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('uses pending status-source counts when transcript subscriptions are skipped', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        try {
            setWorkingTextAnimation(false);
            const { useSessionStatus } = await import('./sessionUtils');
            const hook = await renderHook(() => useSessionStatus({
                ...createBaseSession({
                    id: 's-runtime-source-pending',
                    optimisticThinkingAt: Date.now() - 1_000,
                }),
                pendingCount: 1,
            } as any, {
                subscribeToSession: false,
                subscribeToTranscript: false,
            }));

            expect(hook.getCurrent()).toMatchObject({
                state: 'thinking',
                statusText: 'status.working',
                shouldShowStatus: true,
                isPulsing: true,
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('refreshes when fresh thinking expires without a storage update', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        try {
            const { useSessionStatus, SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS } = await import('./sessionUtils');
            const thinkingAt = Date.now() - SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS + 5;
            const hook = await renderHook(() => useSessionStatus(createBaseSession({
                thinking: true,
                thinkingAt,
            })));

            expect(hook.getCurrent().state).toBe('thinking');

            await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 5 });

            expect(hook.getCurrent().state).toBe('waiting');
        } finally {
            vi.useRealTimers();
        }
    });

    it('arms every later expiration, not only the first, from unchanged session facts', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        try {
            const { useSessionStatus, SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS } = await import('./sessionUtils');
            const { SESSION_OPTIMISTIC_PENDING_THINKING_MS } = await import('@/sync/domains/session/attention/runtimePresentation');
            // Immutable facts: the two deadlines below are the only things that change.
            const thinkingAt = Date.now() - SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS + 5;
            const optimisticThinkingAt = Date.now() - SESSION_OPTIMISTIC_PENDING_THINKING_MS + 1_005;
            const hook = await renderHook(() => useSessionStatus({ ...createBaseSession({
                thinking: true,
                thinkingAt,
                optimisticThinkingAt,
                activeAt: 1,
            }), pendingCount: 1 } as never));
            const first = hook.getCurrent().state;
            expect(first).toBe('thinking');

            await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 5 });
            expect(hook.getCurrent().state).toBe('thinking');

            await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 1_002 });
            expect(hook.getCurrent().state).not.toBe('thinking');
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not expire a canonical in-progress projection without a terminal update', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        try {
            const { useSessionStatus, SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS } = await import('./sessionUtils');
            const latestTurnStatusObservedAt = Date.now() - SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS + 5;
            const hook = await renderHook(() => useSessionStatus(createBaseSession({
                thinking: false,
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt,
            })));

            expect(hook.getCurrent().state).toBe('thinking');

            await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 5 });

            expect(hook.getCurrent().state).toBe('thinking');
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps a canonical in-progress projection working regardless of presence heartbeat age', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        try {
            const { useSessionStatus, SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS } = await import('./sessionUtils');
            const activeAt = Date.now() - SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS + 5;
            const hook = await renderHook(() => useSessionStatus(createBaseSession({
                activeAt,
                thinking: false,
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: Date.now() - SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS - 1_000,
            })));

            expect(hook.getCurrent().state).toBe('thinking');
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps a live permission visible across the former request-age expiry', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        try {
            const { useSessionStatus, listPendingPermissionRequests, SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS } = await import('./sessionUtils');
            const createdAt = Date.now() - SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS + 5;
            const session = createBaseSession({
                agentState: {
                    controlledByUser: null,
                    requests: {
                        req1: { tool: 'Bash', arguments: {}, createdAt },
                    },
                    completedRequests: null,
                },
            });
            const hook = await renderHook(() => useSessionStatus(session));

            expect(hook.getCurrent().state).toBe('permission_required');

            await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 5 });

            expect(hook.getCurrent().state).toBe('permission_required');
            expect(listPendingPermissionRequests(session)).toEqual([
                expect.objectContaining({ id: 'req1', tool: 'Bash', createdAt }),
            ]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps status readers quiet on unrelated transcript structure and shares their pending expiry timer', async () => {
        const { useSessionStatus, OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS } = await import('./sessionUtils');
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        const session = createBaseSession({ id: 'shared-status-deadline', optimisticThinkingAt: null });
        const createdAt = Date.now() - OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS + 100;
        const timersBefore = vi.getTimerCount();
        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return [useSessionStatus(session), useSessionStatus(session)];
        });
        try {
            const beforeAppend = renders;
            await act(async () => {
                seedTranscriptFixtures({ [session.id]: { transcriptStructureVersion: 1, messages: [{
                    id: 'ordinary-tool', kind: 'tool-call', localId: null, createdAt, tool: { id: 'ordinary-tool' }, children: [],
                }] } });
            });
            expect.soft(renders).toBe(beforeAppend);
            await act(async () => {
                storage.setState({ sessionPending: { [session.id]: {
                    messages: [createPendingUserMessage({ id: 'optimistic', createdAt, source: 'local_outbound' })],
                    discarded: [], isLoaded: true,
                } } });
            });
            expect(hook.getCurrent().map(status => status.state)).toEqual(['thinking', 'thinking']);
            expect.soft(vi.getTimerCount() - timersBefore).toBe(1);
            await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 100 });
            expect(hook.getCurrent().every(status => status.state !== 'thinking')).toBe(true);
        } finally {
            await hook.unmount();
            expect(vi.getTimerCount()).toBe(timersBefore);
            vi.useRealTimers();
        }
    });

    it('reschedules optimistic pending expiry when a newer local pending message replaces the previous one', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        try {
            const { useSessionStatus, OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS } = await import('./sessionUtils');
            const initialCreatedAt = Date.now() - OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS + 100;
            const refreshedCreatedAt = Date.now() - OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS + 500;
            storage.setState({ sessions: {
                's-replaced-local-pending': createBaseSession({
                    id: 's-replaced-local-pending',
                    optimisticThinkingAt: null,
                }),
            } });
            storage.setState({ sessionPending: {
                's-replaced-local-pending': {
                    messages: [
                        createPendingUserMessage({
                            id: 'pending-first-turn',
                            localId: 'pending-first-turn',
                            createdAt: initialCreatedAt,
                            updatedAt: initialCreatedAt,
                            source: 'local_outbound',
                        }),
                    ],
                    discarded: [],
                    isLoaded: false,
                },
            } });

            const hook = await renderHook(() => useSessionStatus(createBaseSession({
                id: 's-replaced-local-pending',
                optimisticThinkingAt: null,
            })));
            expect(hook.getCurrent().state).toBe('thinking');

            await act(async () => { storage.setState({ sessionPending: {
                's-replaced-local-pending': {
                    messages: [
                        createPendingUserMessage({
                            id: 'pending-replacement',
                            localId: 'pending-replacement',
                            createdAt: refreshedCreatedAt,
                            updatedAt: refreshedCreatedAt,
                            source: 'local_outbound',
                        }),
                    ],
                    discarded: [],
                    isLoaded: false,
                },
            } }); });
            await hook.rerender();

            await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 100 });
            expect(hook.getCurrent().state).toBe('thinking');

            await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 400 });
            expect(hook.getCurrent().state).toBe('pending_input');
        } finally {
            vi.useRealTimers();
        }
    });

    it('uses the raw session state when a renderable session still has stale pending flags', async () => {
        const { useSessionStatus } = await import('./sessionUtils');

        storage.setState({ sessions: {
            's-renderable-stale': createBaseSession({
                id: 's-renderable-stale',
                agentState: {
                    controlledByUser: null,
                    requests: {
                        req1: {
                            tool: 'AskUserQuestion',
                            kind: 'user_action',
                            arguments: { q: 'continue?' },
                            createdAt: 100,
                        },
                    },
                    completedRequests: null,
                },
            }),
        } });
        seedTranscriptFixtures({
            's-renderable-stale': {
                messages: [
                    {
                        kind: 'tool-call',
                        id: 'm-tool-1',
                        localId: null,
                        createdAt: 100,
                        children: [],
                        tool: {
                            id: 'req1',
                            name: 'AskUserQuestion',
                            state: 'error',
                            input: { q: 'continue?' },
                            createdAt: 100,
                            completedAt: 101,
                            permission: {
                                id: 'req1',
                                status: 'canceled',
                                kind: 'user_action',
                            },
                        },
                    },
                ],
                messagesVersion: 1,
            },
        });

        const hook = await renderHook(() => useSessionStatus({
            id: 's-renderable-stale',
            seq: 1,
            createdAt: 0,
            updatedAt: 0,
            active: true,
            activeAt: 0,
            archivedAt: null,
            pendingVersion: 0,
            pendingCount: 0,
            metadataVersion: 0,
            agentStateVersion: 0,
            metadata: null,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
            accessLevel: undefined,
            canApprovePermissions: undefined,
            hasPendingPermissionRequests: false,
            hasPendingUserActionRequests: true,
        } as any));

        expect(hook.getCurrent().state).toBe('waiting');
    });

    it('can skip transcript-version subscriptions for session-list rows', async () => {
        const { useSessionStatus } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 's-list-row',
            active: true,
            thinking: true,
            thinkingAt: Date.now(),
            presence: 'online',
        });
        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useSessionStatus(session, { subscribeToTranscript: false });
        });

        expect(hook.getCurrent().state).toBe('thinking');
        const initialRenders = renders;
        await act(async () => {
            seedTranscriptFixtures({ 's-list-row': { messagesVersion: 1 } });
        });
        expect(renders).toBe(initialRenders);
    });

    it('can skip full-session subscriptions for session-list rows', async () => {
        const { useSessionStatus } = await import('./sessionUtils');

        storage.setState({ sessions: {
            's-list-row': createBaseSession({
                id: 's-list-row',
                active: true,
                thinking: true,
                thinkingAt: 1_000,
                updatedAt: 1_000,
                presence: 'online',
            }),
        } });

        const session = createBaseSession({
            id: 's-list-row',
            active: true,
            thinking: false,
            thinkingAt: 0,
            updatedAt: 0,
            presence: 'online',
        });
        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useSessionStatus(session, {
                subscribeToSession: false,
                subscribeToTranscript: false,
            });
        });

        expect(hook.getCurrent().state).toBe('waiting');
        const initialRenders = renders;
        await act(async () => {
            storage.setState({ sessions: { 's-list-row': { ...session, thinking: true, thinkingAt: Date.now() } } });
        });
        expect(hook.getCurrent().state).toBe('waiting');
        expect(renders).toBe(initialRenders);
    });
});

describe('shouldShowAbortButtonForSessionState', () => {
    it('returns false for waiting (idle online) sessions', async () => {
        const { shouldShowAbortButtonForSessionState } = await import('./sessionUtils');
        expect(shouldShowAbortButtonForSessionState('waiting')).toBe(false);
    });

    it('returns true for thinking sessions', async () => {
        const { shouldShowAbortButtonForSessionState } = await import('./sessionUtils');
        expect(shouldShowAbortButtonForSessionState('thinking')).toBe(true);
    });

    it('returns true for permission_required sessions', async () => {
        const { shouldShowAbortButtonForSessionState } = await import('./sessionUtils');
        expect(shouldShowAbortButtonForSessionState('permission_required')).toBe(true);
    });

    it('returns true for action_required sessions', async () => {
        const { shouldShowAbortButtonForSessionState } = await import('./sessionUtils');
        expect(shouldShowAbortButtonForSessionState('action_required')).toBe(true);
        expect(shouldShowAbortButtonForSessionState('action_required', 'request')).toBe(true);
    });

    it('returns false when action is required only because queued input is blocked: nothing is running', async () => {
        const { shouldShowAbortButtonForSessionState } = await import('./sessionUtils');
        expect(shouldShowAbortButtonForSessionState('action_required', 'blocked_input')).toBe(false);
    });

    it('returns false for disconnected sessions', async () => {
        const { shouldShowAbortButtonForSessionState } = await import('./sessionUtils');
        expect(shouldShowAbortButtonForSessionState('disconnected')).toBe(false);
    });

    it('returns false for resuming sessions before the provider process is attached', async () => {
        const { shouldShowAbortButtonForSessionState } = await import('./sessionUtils');
        expect(shouldShowAbortButtonForSessionState('resuming')).toBe(false);
    });

    it('returns false for background-only activity', async () => {
        const { shouldShowAbortButtonForSessionState } = await import('./sessionUtils');
        expect(shouldShowAbortButtonForSessionState('background_active')).toBe(false);
    });
});

describe('getSessionCarriedLine', () => {
    it('says a carried Session\'s state, then where it works, on one line (DnD lab C2 carried card)', async () => {
        const { getSessionCarriedLine, getSessionStatus } = await import('./sessionUtils');
        const row = createSessionListRenderableSessionFixture({ metadata: {
            path: '/Users/alice/projects/payments', homeDir: '/Users/alice', machineId: 'work-mac', host: 'MacBook Pro',
        } });
        const status = getSessionStatus(row);
        const line = getSessionCarriedLine(row);
        expect(line).toContain('MacBook Pro');
        expect(line).not.toContain('/projects/');
        // An idle, reachable Session's state is not news; any other state leads the line.
        if (!status.shouldShowStatus) expect(line).not.toContain(status.statusText);
        else expect(line?.startsWith(`${status.statusText} · `)).toBe(true);
    });
});

describe('getSessionName', () => {
    it('uses Voice only until the ordinary Session title projection names its carrier', async () => {
        const { getSessionName } = await import('./sessionUtils');
        const { buildSystemSessionMetadataV1 } = await import('@happier-dev/protocol/sessions/control/contract');
        const metadata = { path: '/private/voice-agent', host: 'mac',
            ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }) };
        const session = createBaseSession({ serverId: 'voice-home', metadata });
        const row = buildSessionListRenderableFromSession(session);
        expect(getSessionName(session)).toBe('voicePresence.title');
        expect(getSessionName(row, null, { snapshotOnly: true })).toBe('voicePresence.title');
        const contentRow = buildSessionListRenderableFromSession(session, undefined, [{
            id: 'voice-input', kind: 'user-text', localId: null, createdAt: 1,
            text: 'Internal prompt', displayText: 'Plan the release',
        }]);
        storage.setState({ sessionListRowsByServerId: { 'voice-home': { [session.id]: contentRow } } });
        expect(getSessionName(session)).toBe('Plan the release');
        expect(getSessionName(contentRow, 'voice-home', { snapshotOnly: true })).toBe('Plan the release');
        const named = createBaseSession({ metadata: { ...metadata, summary: { text: 'Plan the release', updatedAt: 1 } } });
        expect(getSessionName(named)).toBe('Plan the release');
        expect(getSessionName(buildSessionListRenderableFromSession(named), null, { snapshotOnly: true })).toBe('Plan the release');
    });

    it('presents work identity from the named machine, then the workspace owner, without an unknown placeholder', async () => {
        const { getSessionWorkContext } = await import('./sessionUtils');
        const row = createSessionListRenderableSessionFixture({ metadata: {
            path: '/Users/alice/projects/payments', homeDir: '/Users/alice', machineId: 'work-mac', host: 'MacBook Pro',
        } });
        expect(getSessionWorkContext(row)).toContain('MacBook Pro');
        expect(getSessionWorkContext(row)).not.toContain('/projects/');
        expect(getSessionWorkContext(createSessionListRenderableSessionFixture({ metadata: {
            path: 'C:\\Users\\alice\\projects\\payments', homeDir: 'C:\\Users\\alice',
        } }))).toBe('payments');
        expect(getSessionWorkContext(createSessionListRenderableSessionFixture({ metadata: null }))).toBeNull();
    });
    it('reads the owner name from a narrow layout-1 display projection', async () => {
        const { getSessionName } = await import('./sessionUtils');
        expect(getSessionName({
            id: 'source-session', metadata: null, metadataLayoutVersion: 1,
            ownerMetadataView: { name: 'Lead A', path: '/tmp/worktree', host: 'mac' },
        })).toBe('Lead A');
    });

    it('prefers metadata summary text over other fallbacks', async () => {
        const { getSessionName } = await import('./sessionUtils');
        const session = createBaseSession({
            metadata: {
                path: '/tmp/worktree',
                host: 'mac',
                name: 'Stored Name',
                summary: {
                    text: 'Summary Title',
                    updatedAt: 1,
                },
            },
        });
        expect(getSessionName(session)).toBe('Summary Title');
    });

    it('tells a title somebody gave from the first message Happier stored as one', async () => {
        const { getSessionName, readSessionGivenTitle } = await import('./sessionUtils');
        const named = (source?: 'background_task') => createBaseSession({ metadata: { path: '/tmp', host: 'mac',
            summary: { text: 'Look at the uncommitted changes in this project', updatedAt: 1, ...(source ? { source } : {}) } } });
        expect(getSessionName(named('background_task'))).toBe('Look at the uncommitted changes in this project');
        expect(readSessionGivenTitle(named('background_task'))).toBeNull();
        expect(readSessionGivenTitle(named())).toBe('Look at the uncommitted changes in this project');
    });

    // An imported or not-yet-summarized session with no name and no project path has no title. It
    // reads as untitled, not as "unknown" (which claimed Happier did not know something it had never
    // been told), and the untitled marker is recognised where a missing title matters.
    it('names a session with no title, name or path as untitled', async () => {
        const { getSessionName, isUntitledSessionName, resolveLockedSessionTitle } = await import('./sessionUtils');
        const session = createBaseSession({ metadata: { host: 'mac' } as never });
        const name = getSessionName(session);
        expect(name).toBe('session.untitled');
        expect(isUntitledSessionName(name)).toBe(true);
        expect(isUntitledSessionName('Linked Direct Session')).toBe(false);
        const blocked = { ...session, encryptionMode: 'e2ee' as const, encryptedContentAvailability: 'encrypted_content_unavailable' as const };
        expect(resolveLockedSessionTitle(blocked, name)).toBe('session.access.lockedTitleFallback');
    });

    it('falls back to metadata name before path segments', async () => {
        const { getSessionName } = await import('./sessionUtils');
        const session = createBaseSession({
            metadata: {
                path: '/tmp/worktree',
                host: 'mac',
                name: 'Linked Direct Session',
            },
        });
        expect(getSessionName(session)).toBe('Linked Direct Session');
    });

    it('uses the reachable target base path when path-derived names are stale after handoff', async () => {
        const { getSessionName } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 'session-1',
            metadata: {
                machineId: 'machine-stale',
                path: '/Users/test/workspace/stale-name',
                homeDir: '/Users/test',
                host: 'stale.local',
            } as never,
        });

        seedDisplayTargetSession(session, '/Users/test/workspace/live-name');

        expect(getSessionName(session)).toBe('live-name');
    });
});

describe('a no-folder session', () => {
    const privatePath = '/Users/test/.happier/servers/s/session-directories/3f9a0c21';
    const managedMetadata = {
        machineId: 'machine-a',
        path: privatePath,
        homeDir: '/Users/test',
        host: 'mbp.local',
        sessionDirectoryV1: { v: 1, kind: 'managed' },
    } satisfies NonNullable<Session['metadata']>;

    it('is named “New chat” until it has a summary, never after its private folder', async () => {
        const { getSessionName } = await import('./sessionUtils');
        expect(getSessionName(createBaseSession({ metadata: managedMetadata }))).toBe('session.folderless.untitledChat');
        expect(getSessionName(createBaseSession({
            metadata: { ...managedMetadata, name: '   ' },
        }))).toBe('session.folderless.untitledChat');
        expect(getSessionName(createBaseSession({
            metadata: { path: '/Users/test/project', host: 'mbp.local', name: '   ' },
        }))).toBe('project');
        expect(getSessionName(createBaseSession({
            metadata: { ...(managedMetadata as object), summary: { text: 'Haiku in notes.md', updatedAt: 1 } } as never,
        }))).toBe('Haiku in notes.md');
    });

    it('takes its avatar from the machine and the session, and its subtitle from the machine', async () => {
        const { getSessionAvatarId, getSessionSubtitle } = await import('./sessionUtils');
        storage.setState({
            machines: { 'machine-a': createMachineFixture({ id: 'machine-a', metadata: { displayName: 'MacBook Pro' } as never }) },
        });
        const first = createBaseSession({ id: 'chat-1', metadata: managedMetadata });
        const second = createBaseSession({ id: 'chat-2', metadata: managedMetadata });
        expect(getSessionAvatarId(first)).not.toBe(getSessionAvatarId(second));
        expect(getSessionAvatarId(first)).not.toContain('session-directories');
        expect(getSessionSubtitle(first)).toBe('MacBook Pro');
    });

    it('says nothing more for a no-folder session on its own Machine page, and keeps the path of a folder session', async () => {
        const { getSessionSubtitle, getSessionSubtitleOnItsMachine } = await import('./sessionUtils');
        storage.setState({
            machines: { 'machine-a': createMachineFixture({ id: 'machine-a', metadata: { displayName: 'MacBook Pro' } as never }) },
        });
        expect(getSessionSubtitleOnItsMachine(createBaseSession({ id: 'chat-4', metadata: managedMetadata }))).toBeNull();
        const folder = createBaseSession({ id: 'chat-5', metadata: { path: '/Users/u/workspace/shop', homeDir: '/Users/u' } as never });
        expect(getSessionSubtitleOnItsMachine(folder)).toBe(getSessionSubtitle(folder));
    });

    it('never prints the hydrating placeholder as a machine name: the Session keeps the host it published', async () => {
        const { getSessionSubtitle } = await import('./sessionUtils');
        // The presence shell a heartbeat leaves for a machine this device never read (another Home, offline).
        const { buildMachineActivityPlaceholder } = await import('@/sync/domains/machines/machineActivity');
        const machineId = 'machine-never-read';
        storage.setState({ machines: { [machineId]: buildMachineActivityPlaceholder({ id: machineId, active: false, activeAt: 1 }) } });
        const session = createBaseSession({ id: 'chat-3', metadata: { ...managedMetadata, machineId, host: 'studio.local' } });
        expect(getSessionSubtitle(session)).toBe('studio.local');
    });
});

describe('getSessionName for a list row', () => {
    // A list row has no separate owner view: its composed `metadata` is this viewer's projection.
    // The row and the detail header must call an owner's untitled Session the same thing.
    it('names a layout-1 owner row exactly as its Session is named', async () => {
        const { getSessionName, getSessionSubtitle } = await import('./sessionUtils');
        const { buildSessionFromListRenderable } = await import('@/sync/domains/session/listing/sessionListRenderableSessionProjection');
        const row = createSessionListRenderableSessionFixture({
            id: 'owner-row',
            encryptionMode: 'e2ee',
            metadataLayoutVersion: 1,
            metadata: { path: '/Users/u/workspace/project', homeDir: '/Users/u', summaryText: null },
        });

        expect(getSessionName(row)).toBe('project');
        expect(getSessionName(row)).toBe(getSessionName(buildSessionFromListRenderable(row)));
        expect(getSessionSubtitle(row)).toBe(getSessionSubtitle(buildSessionFromListRenderable(row)));
    });

    it('never reads private workspace facts from a layout-1 recipient row', async () => {
        const { getSessionName } = await import('./sessionUtils');
        const row = createSessionListRenderableSessionFixture({
            id: 'recipient-row',
            encryptionMode: 'e2ee',
            access: createSessionAccessFixture('view'),
            metadataLayoutVersion: 1,
            metadata: { path: '/injected/private/path', summaryText: null },
        });

        expect(getSessionName(row)).toBe('session.untitled');
    });
});

describe('reachable target session display helpers', () => {
    it('uses Session identity on Bot promotion and reload, restoring ordinary identity on demotion', async () => {
        const { getSessionAvatarId } = await import('./sessionUtils');
        const { MetadataSchema } = await import('@happier-dev/session-core/state');
        const { writeSessionStateFieldToMetadata } = await import('@happier-dev/agents/session/state/metadataWriters');
        const inputs = [
            { path: '/project', host: 'host', machineId: 'machine' },
            { path: '/private/session-directory', host: 'host', machineId: 'machine',
                sessionDirectoryV1: { v: 1, kind: 'managed' } },
            {},
        ];
        for (const input of inputs) {
            const metadata = MetadataSchema.parse(input);
            const session = createBaseSession({ id: 'same-session', metadata });
            const seed = getSessionAvatarId(session);
            const promoted = MetadataSchema.parse(writeSessionStateFieldToMetadata(metadata, 'display.bot', { kind: 'bot' }));
            const demoted = MetadataSchema.parse(writeSessionStateFieldToMetadata(promoted, 'display.bot', null));
            for (const next of [promoted, MetadataSchema.parse(JSON.parse(JSON.stringify(promoted)))]) {
                expect(getSessionAvatarId({ ...session, metadata: next })).toBe(session.id);
            }
            expect(getSessionAvatarId({ ...session, metadata: demoted })).toBe(seed);
        }
        expect(getSessionAvatarId(createBaseSession({ id: 'same-session', metadata: null }))).toBe('same-session');
    });
    it('uses the owner compatibility view for layout-v1 private workspace fallbacks', async () => {
        const { getSessionAvatarId, getSessionName, getSessionSubtitle } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 'layout-v1-session',
            metadataLayoutVersion: 1,
            metadata: {
                v: 1,
                summary: {
                    text: 'Shared title',
                    updatedAt: 1,
                },
            } as unknown as Session['metadata'],
            ownerMetadataView: {
                name: 'Private name',
                machineId: 'private-machine',
                path: '/Users/private/workspace',
                host: 'private-host',
                homeDir: '/Users/private',
            } as Session['metadata'],
        });

        expect(getSessionName(session)).toBe('Shared title');
        expect(getSessionSubtitle(session)).toBe('~/workspace');
        expect(getSessionAvatarId(session)).toBe('private-machine:/Users/private/workspace');
    });

    it('does not fall back to layout-v1 shared metadata for private workspace display facts', async () => {
        const { getSessionAvatarId, getSessionName, getSessionSubtitle } = await import('./sessionUtils');
        const session = createBaseSession({
            id: 'layout-v1-owner-view-missing',
            metadataLayoutVersion: 1,
            metadata: {
                v: 1,
                summary: {
                    text: 'Shared title',
                    updatedAt: 1,
                },
                machineId: 'injected-shared-machine',
                path: '/injected/shared/private-path',
                host: 'injected.shared',
                homeDir: '/injected',
            } as unknown as Session['metadata'],
            ownerMetadataView: null,
        });

        expect(getSessionName(session)).toBe('Shared title');
        expect(getSessionSubtitle(session)).toBe('');
        expect(getSessionAvatarId(session)).toBe('layout-v1-owner-view-missing');
    });

    it('uses the reachable target base path for session subtitles when metadata is stale after handoff', async () => {
        const { getSessionSubtitle } = await import('./sessionUtils');

        const session = createBaseSession({
            id: 'session-1',
            metadata: {
                machineId: 'machine-stale',
                path: '/Users/test/workspace/stale',
                homeDir: '/Users/test',
                host: 'stale.local',
            } as Session['metadata'],
        });

        seedDisplayTargetSession(session, '/Users/test/workspace/live');

        expect(getSessionSubtitle(session)).toBe('~/workspace/live');
    });

    it('uses the reachable target machine and base path for session avatar ids when metadata is stale after handoff', async () => {
        const { getSessionAvatarId } = await import('./sessionUtils');

        const session = createBaseSession({
            id: 'session-1',
            metadata: {
                machineId: 'machine-stale',
                path: '/Users/test/workspace/stale',
                homeDir: '/Users/test',
                host: 'stale.local',
            } as Session['metadata'],
        });

        seedDisplayTargetSession(session, '/Users/test/workspace/live');

        expect(getSessionAvatarId(session)).toBe('machine-target:/Users/test/workspace/live');
    });
});

it.each(['C:\\work\\demo\\', 'C:/work/demo/', 'C:/work\\demo\\'])(
    'names an unnamed Session by the Windows folder in %s',
    async (path) => {
        const { getSessionName } = await import('./sessionUtils');
        const session = createBaseSession({ metadata: { host: 'devbox', path } });
        expect(getSessionName(session, undefined, { snapshotOnly: true })).toBe('demo');
    },
);
