import { describe, expect, it, vi } from 'vitest';
import { SessionWorkflowActivityHeadlineV1Schema } from '@happier-dev/protocol/sessions/work/workflow/sessionWorkflowActivityHeadlineV1';
import { createSessionFixture, createSessionListRenderableSessionFixture, createSessionViewerFixture } from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '../listing/sessionListRenderable';
import { createSessionListPresentationSource } from '../listing/sessionListRenderableSessionProjection';
import { projectProtocolSessionAwareness, projectUiSessionAwareness } from './sessionAwareness';
import { SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { writeSessionAgentStatusV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { resolveSessionPersonalAttentionForViewer } from '../readState/sessionViewerAttention';
import { readUiSessionAwarenessWorkStatus } from '../attention/runtimePresentation';
import { parsePlainSessionAgentStateResult } from '../parsePlainSessionPayload';
import { encodeBase64 } from '@/encryption/base64';
import { SecretBoxEncryption } from '@/sync/encryption/encryptor';
import { EncryptionCache } from '@/sync/encryption/encryptionCache';
import { SessionEncryption } from '@/sync/encryption/sessionEncryption';

describe('UI Session awareness acquisition adapter', () => {
    it('keeps completed progress in Action output after the row badge is read', () => {
        const row = createSessionListRenderableSessionFixture({ encryptionMode: 'plain', metadata: {
            host: 'dev', path: '/work', work: { statusProgress: { done: 3, total: 3 } },
        } });
        const read = { ...row, viewer: createSessionViewerFixture() };
        const unread = { ...row, viewer: createSessionViewerFixture({ attention: {
            needsAttention: true, reasons: ['unread'], primary: 'unread', presentation: 'full',
        } }) };
        const progress = { done: 3, total: 3, complete: true };
        const unreadResult = projectProtocolSessionAwareness(unread, 1_001);
        expect(unreadResult.progress).toMatchObject(progress);
        expect(projectProtocolSessionAwareness(read, 1_001)).toEqual(unreadResult);
        expect(projectUiSessionAwareness(unread, 1_001).progress).toMatchObject(progress);
        expect(projectUiSessionAwareness(read, 1_001).progress).toBeUndefined();
    });

    it('distinguishes computer deletion and Stop from a disconnected Session', () => {
        const now = 1_700_000_000_000;
        const metadata = { path: '/work', host: 'host' };
        const initial = createSessionFixture({ id: 'same-session', encryptionMode: 'plain',
            active: true, presence: 'online', activeAt: now, latestTurnStatus: null, metadata });
        const status = (session: typeof initial) => readUiSessionAwarenessWorkStatus({
            awareness: projectUiSessionAwareness(buildSessionListRenderableFromSession(session, undefined, []), now),
        }).state;
        const disconnected = { ...initial, active: false, presence: now };
        expect(status(initial)).toBe('waiting');
        expect(status(disconnected)).toBe('disconnected');
        expect(status({ ...disconnected, metadata: { ...metadata, lifecycleState: 'stopped' } })).toBe('stopped');
        expect(status({ ...disconnected, lifecycleStateReason: 'machine_deleted' })).toBe('stopped');
    });

    it('publishes only changed question topics from the compact list projection', () => {
        const ask = { kind: 'user_action' as const, tool: 'AskUserQuestion', createdAt: 1_000,
            arguments: { questions: [{ question: 'Who gets rc.2 on TestFlight?' }] } };
        const source = createSessionFixture({ id: 'lead', encryptionMode: 'plain', active: true, activeAt: 1_000,
            presence: 'online', agentState: { requests: { ask } } });
        const buildRow = (session: typeof source, previous?: ReturnType<typeof buildSessionListRenderableFromSession>) =>
            buildSessionListRenderableFromSession(session, previous, []);
        const row = buildRow(source);
        expect(projectUiSessionAwareness(row, 1_001)).toHaveProperty('asksTopic', 'Who gets rc.2 on TestFlight?');
        const peerSessions = Array.from({ length: 999 }, (_, index) =>
            createSessionFixture({ id: `peer-${index}`, encryptionMode: 'plain', active: false }));
        const peers = peerSessions.map(peer => buildRow(peer));
        const initialRows = [row, ...peers];
        const changed = buildRow({ ...source, agentStateVersion: source.agentStateVersion + 1,
            agentState: { requests: { ask: { ...ask,
                arguments: { questions: [{ question: 'Which build should ship?' }] },
            } } } }, row);
        const publishedRows = [changed, ...peerSessions.map((peer, index) => buildRow(peer, peers[index]))];
        expect(publishedRows.filter((next, index) => next !== initialRows[index])).toEqual([changed]);
        expect(projectUiSessionAwareness(changed, 1_001)).toHaveProperty('asksTopic', 'Which build should ship?');
        expect(buildRow(source, row)).toBe(row);
        const cleared = buildRow({ ...source, agentStateVersion: source.agentStateVersion + 2,
            agentState: { requests: {} } }, changed);
        expect(projectUiSessionAwareness(cleared, 1_001)).not.toHaveProperty('asksTopic');
        expect(projectUiSessionAwareness({ ...row, encryptionMode: 'e2ee',
            encryptedContentAvailability: 'encrypted_content_unavailable' }, 1_001)).not.toHaveProperty('asksTopic');
    });

    it('retains compact server question attention without a request ledger only while running and unarchived', () => {
        const row = createSessionListRenderableSessionFixture({ active: true, activeAt: 1_000,
            hasPendingPermissionRequests: false, hasPendingUserActionRequests: true, pendingRequestObservedAt: 1_000 });
        expect(projectUiSessionAwareness({ ...row, archivedAt: 2_000 }, 1_001).operational.reasons)
            .not.toContain('action_required');
        expect(projectUiSessionAwareness({ ...row, active: false, archivedAt: null }, 1_001).operational.reasons)
            .not.toContain('action_required');
        expect(projectUiSessionAwareness({ ...row, archivedAt: null }, 1_001).operational.reasons)
            .toContain('action_required');
    });

    it('requires an open question ledger for a modern viewer question reason while retaining unrelated attention', () => {
        const row = createSessionListRenderableSessionFixture({ archivedAt: null, hasPendingUserActionRequests: true,
            viewer: createSessionViewerFixture({ attention: { needsAttention: true,
                reasons: ['user_action_required', 'unread'], primary: 'user_action_required', presentation: 'full' } }) });
        expect(resolveSessionPersonalAttentionForViewer(row, 1_001)).toMatchObject({
            needsAttention: true, reasons: ['unread'], primary: 'unread',
        });
    });

    it('reads startup progress from the admitted list source without reviving an older Agent state', () => {
        const session = createSessionFixture({ encryptionMode: 'plain', active: true, presence: 'online',
            activeAt: 1_000, agentStateVersion: 4, agentState: { workStatus: 'waiting_for_startup_lock' } });
        const row = buildSessionListRenderableFromSession(session, undefined, []);
        const source = createSessionListPresentationSource(row, { baseSession: session });
        expect(projectUiSessionAwareness(row, 1_001, { presentationSource: source }).workStatus)
            .toBe('waiting_for_startup_lock');
        const newerRow = { ...row, agentStateVersion: 5 };
        const newerSource = createSessionListPresentationSource(newerRow, { baseSession: session });
        expect(projectUiSessionAwareness(newerRow, 1_001, { presentationSource: newerSource }))
            .not.toHaveProperty('workStatus');
    });
    it('drops a retry the current row has cleared while an older opened Session still holds it', () => {
        const metadata = { path: '/work', host: 'host' };
        const opened = (metadataVersion: number, retrying: boolean) => createSessionFixture({ encryptionMode: 'plain',
            active: true, presence: 'online', activeAt: 1_000, thinking: true, thinkingAt: 1_000, metadataVersion, metadata: { ...metadata,
                ...(retrying ? { sessionTurnProgressV1: { turnId: 'turn', phase: 'retrying' as const, attempt: 3, reason: 'connection_failed' as const } } : {}) } });
        const base = opened(1, true);
        const project = (session: typeof base) => {
            const row = buildSessionListRenderableFromSession(session, undefined, []);
            return projectUiSessionAwareness(row, 1_001,
                { presentationSource: createSessionListPresentationSource(row, { baseSession: base }) }).turnRetry;
        };
        expect(project(base)).toMatchObject({ attempt: 3, reason: 'connection_failed' });
        expect(project(opened(2, false))).toBeUndefined();
    });
    it.each(['plain', 'e2ee'] as const)("shows and clears the Session's stored Agent status in the row and open Session (%s)", async mode => {
        const crypto = new SecretBoxEncryption(new Uint8Array(32).fill(7));
        const cipher = new SessionEncryption('status-session', crypto, new EncryptionCache());
        const open = async (version: number, stored: object, work: object = {}) => {
            const result = mode === 'plain'
                ? parsePlainSessionAgentStateResult(JSON.stringify(stored))
                : await cipher.decryptAgentStateResult(version, encodeBase64((await crypto.encrypt([stored]))[0]));
            if (result.status !== 'available') throw new Error('Expected the Agent state to open');
            return createSessionFixture({ id: 'status-session', encryptionMode: mode, active: true, activeAt: 1_000,
                agentStateVersion: version, agentState: result.value, metadata: { path: '/work', host: 'host', work } });
        };
        const shown = (session: Awaited<ReturnType<typeof open>>, shape: 'opened' | 'row') => {
            const row = buildSessionListRenderableFromSession(session, undefined, []);
            const subject = shape === 'opened' ? session : row;
            const { nowLine, nowLineKind, progress } = projectUiSessionAwareness(subject, 1_001,
                shape === 'opened' ? undefined : { presentationSource: createSessionListPresentationSource(row, { baseSession: session }) });
            const { canClearStatus } = createSessionActionTarget({ session: subject, ownerSession: session, serverId: 'home' });
            return { nowLine, nowLineKind, progress: progress && [progress.done, progress.total], canClearStatus };
        };
        const status = writeSessionAgentStatusV1(writeSessionAgentStatusV1({ controlledByUser: true, sessionAgentStatusV1: {} },
            { fieldId: 'display.statusReason', value: 'Waiting for the build' }, 20),
            { fieldId: 'display.statusProgress', value: { done: 1, total: 3 } }, 20);
        const initial = await open(4, status);
        const malformed = await open(5, { ...status, sessionAgentStatusV1: {
            ...status.sessionAgentStatusV1, statusProgress: { value: 'broken', setAt: 21 },
        } });
        const ownerNote = await open(6, status, { statusReason: 'By hand', statusReasonSetAt: 30 });
        const ownerClear = await open(7, status, { statusReasonSetAt: 31, statusProgressSetAt: 31 });
        expect(malformed.agentState?.controlledByUser).toBe(true);
        for (const shape of ['opened', 'row'] as const) {
            expect(shown(initial, shape)).toEqual({ nowLine: 'Waiting for the build', nowLineKind: 'note', progress: [1, 3], canClearStatus: true });
            expect(shown(malformed, shape)).toMatchObject({ nowLine: 'Waiting for the build', progress: undefined });
            expect(shown(ownerNote, shape)).toEqual({ nowLine: 'By hand', nowLineKind: 'note', progress: [1, 3], canClearStatus: true });
            expect(shown(ownerClear, shape)).toMatchObject({ nowLine: undefined, progress: undefined, canClearStatus: false });
        }
    });

    it('keeps canonical current work in the compact row without retaining work history', () => {
        const task = { id: 'task', kind: 'task' as const, origin: 'happier' as const,
            status: 'blocked' as const, statusReason: 'blocked' as const, title: 'Current task', updatedAt: 100 };
        const goal = { id: 'goal', kind: 'goal' as const, origin: 'happier' as const,
            status: 'active' as const, title: 'Active goal', updatedAt: 100 };
        const history = { id: 'history', kind: 'task' as const, origin: 'happier' as const,
            status: 'complete' as const, title: 'Private completed history', updatedAt: 100 };
        const session = createSessionFixture({ encryptionMode: 'plain', metadata: {
            path: '/work', host: 'host', sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 100,
                primaryItemId: task.id, items: [goal, task, history] },
        } });
        const row = buildSessionListRenderableFromSession(session, undefined, []);
        expect(row).toHaveProperty('workDisplay', { v: 1, primaryItem: {
            id: task.id, kind: task.kind, title: task.title, status: task.status, statusReason: task.statusReason,
        }, hasActiveGoal: true, currentGoalTitle: goal.title, taskProgress: { done: 1, total: 2 } });
        expect(row).not.toHaveProperty('workState');
        expect(JSON.stringify(row)).not.toContain(history.title);
        expect(projectUiSessionAwareness(row, 1_000).currentWork)
            .toEqual(projectUiSessionAwareness(session, 1_000).currentWork);
        const changedHistory = createSessionFixture({ ...session, metadata: { ...session.metadata!,
            sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 200,
                primaryItemId: task.id, items: [goal, task, { ...history, title: 'Changed private history', updatedAt: 200 }] },
        } });
        expect(buildSessionListRenderableFromSession(changedHistory, row, [])).toBe(row);
        expect(readSessionWorkStateV1FromMetadata(session.metadata)?.items).toHaveLength(3);
    });

    it('carries issue-bound recovery once through the keyed row and preserves unchanged row identity', () => {
        const recovery = SessionUsageLimitRecoveryV1Schema.parse({ v: 1, status: 'waiting',
            issueFingerprint: 'usage-limit:codex:turn-a:1000:5000', armedAtMs: 1_000,
            resetAtMs: 5_000, nextCheckAtMs: 5_000, attemptCount: 0, maxAttempts: 3,
            lastProbeError: null, selectedAuth: { kind: 'native' },
        });
        const session = createSessionFixture({ encryptionMode: 'plain', active: true, presence: 'online', activeAt: 1_000,
            latestTurnStatus: 'failed', metadata: { path: '/work', host: 'local', sessionUsageLimitRecoveryV1: recovery },
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit',
                agentId: 'codex', agentTurnId: 'turn-a', occurredAt: 1_000,
                usageLimit: { v: 1, resetAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } },
        });
        const row = buildSessionListRenderableFromSession(session, undefined, []);
        expect(row.metadata?.sessionUsageLimitRecoveryV1).toEqual(recovery);
        expect(buildSessionListRenderableFromSession(session, row, [])).toBe(row);
        const parse = vi.spyOn(SessionUsageLimitRecoveryV1Schema, 'safeParse');
        try {
            for (let index = 0; index < 20; index += 1) {
                expect(projectUiSessionAwareness(row, 1_001).operational.primary).toBe('usage_limited');
            }
            expect(parse).not.toHaveBeenCalled();
        } finally { parse.mockRestore(); }
    });
    it('retains a usage-limited failed turn through detail and list without automatic recovery data', () => {
        const session = createSessionFixture({ encryptionMode: 'plain', active: true, presence: 'online', activeAt: 1_000,
            latestTurnStatus: 'failed', latestTurnStatusObservedAt: 1_000,
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', occurredAt: 1_000 },
        });
        for (const source of [session, buildSessionListRenderableFromSession(session, undefined, [])]) {
            expect(projectUiSessionAwareness(source, 1_001).operational.primary).toBe('usage_limited');
        }
    });
    it('does not parse absent workflow headlines while projecting ordinary Sessions', () => {
        const session = createSessionFixture({ encryptionMode: 'plain', metadata: { path: '/work', host: 'host' } });
        const parse = vi.spyOn(SessionWorkflowActivityHeadlineV1Schema, 'safeParse');
        try {
            for (let index = 0; index < 20; index += 1) {
                expect(projectUiSessionAwareness(session, 1_000).encryption).toBe('plain');
            }
            expect(parse).not.toHaveBeenCalled();
        } finally { parse.mockRestore(); }
    });
    it('uses the same presentation title for detail and list awareness', () => {
        const session = createSessionFixture({ encryptionMode: 'plain', metadata: {
            path: '/work', host: 'host', name: 'Original name', summary: { text: 'Current summary', updatedAt: 100 },
        } });
        const detail = projectUiSessionAwareness(session, 1_000);
        const row = projectUiSessionAwareness(buildSessionListRenderableFromSession(session, undefined, []), 1_000);
        expect(detail.title).toBe('Current summary');
        expect(row.title).toBe(detail.title);
    });

    it('projects the running count for folded chrome without visiting checklist items', () => {
        let itemReads = 0;
        const session = createSessionFixture({
            active: true, presence: 'online', runtimeActivityState: 'active', runtimeActivityActiveCount: 3,
            metadata: { path: '/work', host: 'host', sessionWorkStateV1: {
                v: 1, backendId: 'claude', updatedAt: 100,
                get items() {
                    itemReads += 1;
                    return [{ id: 'step', kind: 'todo', origin: 'vendor', status: 'active', title: 'Write test', updatedAt: 100 }];
                },
            } },
        });
        const full = projectUiSessionAwareness(session, 100);
        expect(full.taskProgress).toEqual({ done: 0, total: 1 });
        expect(itemReads).toBeGreaterThan(0);
        itemReads = 0;
        const chrome = projectUiSessionAwareness(session, 100, {
            includeTitle: false, includeWorkspace: false, includeWork: false,
        });
        expect(chrome.runningWorkCount).toBe(3);
        expect(chrome.runningWorkCount).toEqual(full.runningWorkCount);
        expect(itemReads).toBe(0);
    });

    it('projects the same status facts without reading a title for summary consumers', () => {
        let titleReads = 0;
        const session = createSessionListRenderableSessionFixture({ active: true, activeAt: 1_000,
            hasPendingPermissionRequests: true, pendingRequestObservedAt: 1_000,
            metadata: { path: '/work', host: 'host', get name() { titleReads += 1; return 'Visible title'; } },
        });
        const full = projectUiSessionAwareness(session, 1_000);
        expect(full.title).toBe('Visible title');
        titleReads = 0;
        const status = projectUiSessionAwareness(session, 1_000, { includeTitle: false });
        expect(status.operational).toEqual(full.operational);
        expect(status.runtime).toEqual(full.runtime);
        expect(status.encryption).toEqual(full.encryption);
        expect(status).not.toHaveProperty('title');
        expect(titleReads).toBe(0);
    });

    it('preserves public step origin across locked detail and list projections', () => {
        const session = createSessionFixture({ encryptionMode: 'e2ee', metadata: null,
            origin: { kind: 'run_step', runId: 'workflow-run' }, workDepth: 3 });
        const row = buildSessionListRenderableFromSession(session, undefined, []);
        expect(projectUiSessionAwareness(session, 1_000).origin).toEqual({ kind: 'run_step', runId: 'workflow-run' });
        expect(projectUiSessionAwareness(row, 1_000).origin).toEqual({ kind: 'run_step', runId: 'workflow-run' });
        expect(buildSessionListRenderableFromSession(session, row, [])).toBe(row);
        expect(projectUiSessionAwareness(row, 1_000)).not.toHaveProperty('lineage');
    });

    it('projects readable metadata in detail and list and omits it when locked', () => {
        const session = createSessionFixture({ encryptionMode: 'plain', metadata: {
            path: '/work', host: 'host', name: 'Private workspace',
            forkV1: { v: 1, parentSessionId: 'parent', createdAtMs: 100, parentCutoffSeqInclusive: 1, strategy: 'replay' },
            sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 100,
                items: [{ id: 'private', kind: 'task', origin: 'happier', status: 'in_progress', title: 'Private task', updatedAt: 100 }],
            },
        } });
        const expected = { relation: 'fork', sourceSessionId: 'parent' };
        expect(projectUiSessionAwareness(session, 1_000).lineage).toEqual(expected);
        const row = buildSessionListRenderableFromSession(session, undefined, []);
        expect(projectUiSessionAwareness(row, 1_000).lineage).toEqual(expected);
        const locked = projectUiSessionAwareness({ ...row, encryptionMode: 'e2ee', metadataUnavailable: true }, 1_000);
        expect(locked).not.toHaveProperty('title');
        expect(locked).not.toHaveProperty('currentWork');
        expect(locked).not.toHaveProperty('workspace');
        expect(locked).not.toHaveProperty('lineage');
    });

    it('retains canonical paused work in list awareness and preserves unchanged row identity', () => {
        const session = createSessionFixture({ encryptionMode: 'plain', metadata: {
            path: '/work', host: 'host', sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 100,
                items: [{ id: 'paused', kind: 'task', origin: 'happier', status: 'paused', title: 'Review migration', updatedAt: 100 }],
            },
        } });
        const row = buildSessionListRenderableFromSession(session, undefined, []);
        const detail = projectUiSessionAwareness(session, 1_000);
        expect(detail.currentWork?.title).toBe('Review migration');
        expect(projectUiSessionAwareness(row, 1_000).currentWork).toEqual(detail.currentWork);
        expect(buildSessionListRenderableFromSession(session, row, [])).toBe(row);
    });

    it('preserves plain mode and operational state through the list projection', () => {
        const session = createSessionFixture({
            encryptionMode: 'plain', active: true, presence: 'online', activeAt: 1_000,
            latestTurnStatus: 'failed', pendingPermissionRequestCount: 1,
            pendingUserActionRequestCount: 0, pendingCount: 2,
        });
        const detail = projectUiSessionAwareness(session, 1_001);
        const row = projectUiSessionAwareness(buildSessionListRenderableFromSession(session, undefined, []), 1_001);
        expect(row.encryption).toBe('plain');
        expect(row.operational).toEqual(detail.operational);
        expect(detail.operational.primary).toBe('failed');
    });

    it('projects a hydrated native permission despite unstamped zero counters in both detail and list awareness', () => {
        const session = createSessionFixture({ encryptionMode: 'plain', active: true, presence: 'online', activeAt: 13_000,
            latestTurnStatus: 'in_progress', updatedAt: 13_000, pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0, pendingRequestObservedAt: null,
            agentState: { requests: { 'exec-native': { tool: 'Bash', kind: 'permission',
                arguments: { command: 'sleep 300' }, createdAt: 12_345, turnId: 'native-turn' } } },
        });
        for (const source of [session, buildSessionListRenderableFromSession(session, undefined, [])]) {
            expect(projectUiSessionAwareness(source, 13_001).operational.primary).toBe('permission_required');
        }
    });

    it('distinguishes missing pending evidence from an observed empty projection', () => {
        const base = createSessionFixture({
            encryptionMode: 'plain', latestTurnStatus: null,
            pendingPermissionRequestCount: undefined,
            pendingUserActionRequestCount: undefined,
            agentState: null,
        });

        expect(projectUiSessionAwareness(base, 1_000).availability).toBe('partial');
        expect(projectUiSessionAwareness(
            buildSessionListRenderableFromSession(base),
            1_000,
        ).availability).toBe('partial');
        expect(projectUiSessionAwareness({
            ...base,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }, 1_000).availability).toBe('complete');
    });

    it('preserves an omitted lifecycle projection as unobserved through the list adapter', () => {
        const session = createSessionFixture({
            encryptionMode: 'plain',
            metadata: { path: '/work', host: 'host' },
            active: false,
            // `presence` is 'online' or the last-seen timestamp; any number is offline.
            presence: 0,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
            agentState: {},
            latestTurnStatus: undefined,
            latestTurnStatusObservedAt: undefined,
        });

        expect(projectUiSessionAwareness(
            buildSessionListRenderableFromSession(session),
            1_000,
        ).availability).toBe('partial');
    });

    it('treats a positive ready-event sequence as observed lifecycle evidence for list awareness', () => {
        const session = createSessionFixture({
            encryptionMode: 'plain',
            metadata: { path: '/work', host: 'host' },
            active: false,
            // `presence` is 'online' or the last-seen timestamp; any number is offline.
            presence: 0,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
            agentState: {},
            archivedAt: undefined,
            latestTurnStatus: undefined,
            latestTurnStatusObservedAt: undefined,
            latestReadyEventSeq: 4,
        });

        expect(projectUiSessionAwareness(
            buildSessionListRenderableFromSession(session),
            1_000,
        )).toMatchObject({
            lifecycle: 'unknown',
            operational: { primary: 'ready' },
            availability: 'complete',
        });
    });

    it('does not promote active state into observed runtime reachability', () => {
        const session = createSessionFixture({
            encryptionMode: 'plain', active: true, latestTurnStatus: 'in_progress',
        });
        delete (session as { presence?: unknown }).presence;

        expect(projectUiSessionAwareness(session, 1_000)).toMatchObject({
            runtime: 'unknown', freshness: 'unknown',
            operational: { primary: 'working' },
        });
    });

    it('uses settled content availability for hydrated and list awareness', () => {
        const session = createSessionFixture({
            encryptionMode: 'e2ee',
            encryptedContentAvailability: 'encrypted_access_pending',
            metadata: { name: 'Retained private title', path: '/private', host: 'host' },
        });

        const detail = projectUiSessionAwareness(session, 1_000);
        const list = projectUiSessionAwareness(
            buildSessionListRenderableFromSession(session, undefined, []),
            1_000,
        );

        expect(detail).toMatchObject({ encryption: 'access_pending', availability: 'locked' });
        expect(list).toMatchObject({ encryption: 'access_pending', availability: 'locked' });
        expect(detail.title).toBeUndefined();
        expect(detail.workspace).toBeUndefined();
        expect(list.title).toBeUndefined();
        expect(list.workspace).toBeUndefined();
    });

    it('keeps absent availability unknown and hides retained private metadata', () => {
        const session = createSessionFixture({ encryptionMode: 'e2ee', encryptedContentAvailability: undefined,
            metadata: { name: 'Private title', path: '/private', host: 'host' },
        });
        for (const source of [session, buildSessionListRenderableFromSession(session, undefined, [])]) {
            const projection = projectUiSessionAwareness(source, 1_000);
            expect(projection.encryption).toBe('unknown');
            expect(projection.title).toBeUndefined();
            expect(projection.workspace).toBeUndefined();
        }
    });

    it('maps each settled encrypted-content outcome without inventing another crypto decision', () => {
        const cases = [
            ['ready', 'ready'],
            ['encrypted_access_pending', 'access_pending'],
            ['recipient_encryption_setup_required', 'setup_required'],
            ['encrypted_access_needs_repair', 'repair_needed'],
            ['encrypted_content_unavailable', 'content_unavailable'],
        ] as const;

        for (const [encryptedContentAvailability, encryption] of cases) {
            expect(projectUiSessionAwareness(createSessionFixture({
                encryptionMode: 'e2ee',
                encryptedContentAvailability,
                metadata: { name: 'Private title', path: '/private', host: 'host' },
            }), 1_000).encryption).toBe(encryption);
        }
    });

    it('keeps a plain Session with unavailable Account owner metadata locked in list and detail awareness', () => {
        const session = createSessionFixture({
            encryptionMode: 'plain',
            encryptedContentAvailability: 'encrypted_content_unavailable',
            metadata: null,
            ownerMetadataView: null,
            agentState: null,
        });
        for (const source of [session, buildSessionListRenderableFromSession(session, undefined, [])]) {
            const projection = projectUiSessionAwareness(source, 1_000);
            expect(projection.encryption).toBe('content_unavailable');
            expect(projection.title).toBeUndefined();
            expect(projection.workspace).toBeUndefined();
        }
    });

});
