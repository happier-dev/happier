import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import type { AgentTextMessage, Message, UserTextMessage } from '@happier-dev/session-core/messages';
import type { DiskNodeV1 } from '@happier-dev/protocol/storage/storageV1';

import {
    buildTranscriptTurnUnits,
    type TranscriptTurnUnitSourceItem,
} from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurnUnits';
import { planDocSuggestionPaint, type DocSuggestion } from '@/components/artifacts/docSuggestionPaint';
import { buildInboxItems, type InboxItemsInput } from '@/components/inbox/inboxItems';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RunFollowOccurrenceV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { sortSessionSelectionCandidates } from '@/components/sessions/selection/sortSessionSelectionCandidates';
import { buildStorageDiskLevel } from '@/components/machines/storage/storageDiskModel';
import * as storagePileModel from '@/components/machines/storage/storagePileModel';
import { buildMachineProcessesView } from '@/components/machines/processes/processesPresentation';
import { createProcessesAnswer, processRow } from '@/components/machines/processes/testkit/processesAnswerFixture';
import { buildSessionViewShellSessionSignature } from '@/components/sessions/shell/sessionViewStableSession';
import {
    buildVisibleSessionNavigationEntries,
    moveSessionMruEntryToFront,
    resolveSessionMruNavigation,
} from '@/sync/domains/session/navigation/sessionNavigationOrder';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { useViewableItemIndices } from '@/components/ui/scroll/useViewableItemIndices';
import { renderHook, standardCleanup } from '@/dev/testkit';

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
});

describe('W69 UI screens algorithms & Hermes Intl cost contracts', () => {
    it('merges synthetic pending user actions in O(N + K) without O(K*N) getMessageById scans or splice shifts', () => {
        const turnCount = 300;
        const syntheticCount = 60;
        const messagesById: Record<string, Message> = {};
        const items: TranscriptTurnUnitSourceItem[] = [];

        for (let i = 0; i < turnCount; i += 1) {
            const ts = (i + 1) * 100;
            const userId = `u-${i}`;
            const agentId = `a-${i}`;
            const userMsg: UserTextMessage = {
                kind: 'user-text',
                id: userId,
                localId: null,
                createdAt: ts,
                seq: i * 2 + 1,
                text: `prompt ${i}`,
            };
            const agentMsg: AgentTextMessage = {
                kind: 'agent-text',
                id: agentId,
                localId: null,
                createdAt: ts + 10,
                seq: i * 2 + 2,
                text: `reply ${i}`,
            };
            messagesById[userId] = userMsg;
            messagesById[agentId] = agentMsg;
            items.push({
                kind: 'turn',
                id: `turn-${i}`,
                turn: {
                    id: `turn-${i}`,
                    userMessageId: userId,
                    content: [{ kind: 'message', messageId: agentId }],
                },
            });
        }

        for (let k = 0; k < syntheticCount; k += 1) {
            const ts = (k * 5 + 1) * 100 + 50;
            items.push({
                kind: 'pending-user-action',
                id: `pua-${k}`,
                createdAt: ts,
                request: {
                    id: `req-${k}`,
                    kind: 'user_action' as const,
                    tool: 'AskUserQuestion',
                    arguments: {},
                    createdAt: ts,
                },
            });
        }

        let lookups = 0;
        const getMessageById = (id: string) => {
            lookups += 1;
            return messagesById[id] ?? null;
        };
        const spliceSpy = vi.spyOn(Array.prototype, 'splice');

        const result = buildTranscriptTurnUnits({
            items,
            getMessageById,
            isGroupExpanded: () => true,
            collapsedPreviewCount: 0,
        });

        expect(result.length).toBe(turnCount * 2 + syntheticCount);
        expect(spliceSpy).toHaveBeenCalledTimes(0);
        // Each turn reads its messages during decomposition + at most once during linear merge.
        expect(lookups).toBeLessThanOrEqual(turnCount * 4);
    });

    it('paints Doc suggestions in O(B + S) without quadratic blocks.find scans', () => {
        const blockCount = 300;
        const paragraphs: string[] = [];
        const offsets: number[] = [];
        let pos = 0;
        for (let i = 0; i < blockCount; i += 1) {
            offsets.push(pos);
            const text = `Paragraph ${i} discusses deployment invariant token_${i} clearly.`;
            paragraphs.push(text);
            pos += text.length + 2;
        }
        const markdown = paragraphs.join('\n\n');
        const suggestions: DocSuggestion[] = [];
        for (let i = 0; i < blockCount; i += 2) {
            const needle = `token_${i}`;
            const start = offsets[i]! + paragraphs[i]!.indexOf(needle);
            suggestions.push({
                id: `s-${i}`,
                range: { start, end: start + needle.length },
                after: `verified_${i}`,
            });
        }

        const findSpy = vi.spyOn(Array.prototype, 'find');
        const plan = planDocSuggestionPaint({ markdown, suggestions });

        expect(plan).not.toBeNull();
        expect(plan!.painted.size).toBe(suggestions.length);
        expect(findSpy).toHaveBeenCalledTimes(0);
    });

    it('reconciles unchanged Inbox rows with zero JSON.stringify allocations', () => {
        const makeEntries = () => Array.from({ length: 120 }, (_, i) => {
            const run = ExecutionRunPublicStateSchema.parse({
                runId: `run-${i}`,
                callId: `call-${i}`,
                sidechainId: `sc-${i}`,
                intent: 'review',
                backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                display: { title: `Review changes ${i}` },
                permissionMode: 'read_only',
                retentionPolicy: 'ephemeral',
                runClass: 'bounded',
                ioMode: 'request_response',
                status: 'succeeded',
                startedAtMs: 1_000 + i,
                finishedAtMs: 2_000 + i,
            });
            const onceDelivery = RunFollowOccurrenceV1Schema.parse({
                original: {
                    source: { kind: 'execution_run', sessionId: `sess-${i}`, runId: run.runId },
                    terminalEventId: `term-${i}`,
                },
                event: { kind: 'finished' },
            });
            return {
                address: { serverId: 'home-a', sessionId: `sess-${i}` },
                run,
                onceDeliveries: [onceDelivery],
            };
        });
        const makeSource = (): InboxItemsInput => ({
            sessionPresentation: {
                sessionsNeedingAttention: [],
                readySessions: [],
                markAllReadTargets: [],
                pendingRequestHydrationTargets: [],
            },
            workGroups: [],
            executionRuns: makeEntries(),
            workflowServerId: 'home-a',
            accountServerId: 'home-a',
            notices: [],
        });

        const first = buildInboxItems(makeSource());
        expect(first.length).toBe(120);

        const refreshedSource = makeSource();
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const second = buildInboxItems(refreshedSource, first);

        expect(second).toBe(first);
        // Only the key construction (if any) may exist; reconciliation must not JSON.stringify payloads for equality.
        expect(stringifySpy.mock.calls.filter(([arg]) => arg && typeof arg === 'object' && !Array.isArray(arg))).toHaveLength(0);
    });

    it('sorts Session chooser candidates in O(N) key projections rather than O(N log N) comparator reallocations', () => {
        const count = 400;
        let activityReads = 0;
        const candidates = Array.from({ length: count }, (_, i) => {
            const rawActivityAt = 10_000_000 + ((i * 73) % count) * 600_000;
            return {
                id: `sess-${String(i).padStart(4, '0')}`,
                serverId: 'home-a',
                createdAt: 1_000 + i,
                get meaningfulActivityAt() {
                    activityReads += 1;
                    return rawActivityAt;
                },
            };
        });
        const mruOrder = Array.from({ length: 100 }, (_, i) => `home-a:sess-${String(i * 3).padStart(4, '0')}`);

        const sorted = sortSessionSelectionCandidates(candidates, {
            focusedSession: { serverId: 'home-a', sessionId: 'sess-0009' },
            mruOrder,
        });

        expect(sorted).toHaveLength(count);
        expect(sorted[0]!.id).toBe('sess-0009');
        expect(activityReads).toBeLessThanOrEqual(count * 2);
    });

    it('resolves session MRU ordering and navigation in O(N + M) without O(M * N) known-entry scans', () => {
        const entries = buildVisibleSessionNavigationEntries(
            Array.from({ length: 1_000 }, (_, i) => ({
                type: 'session',
                sessionId: `sess-${String(i).padStart(4, '0')}`,
                serverId: 'home-a',
            })),
        );
        const legacyMru = Array.from({ length: 200 }, (_, i) => `home-a:sess-${String(i * 4).padStart(4, '0')}`);

        const findSpy = vi.spyOn(entries, 'find');
        const filterSpy = vi.spyOn(entries, 'filter');

        const ordered = moveSessionMruEntryToFront({
            order: legacyMru,
            activeSessionKey: 'home-a:sess-0008',
            knownSessionEntries: entries,
            maxEntries: entries.length,
        });
        const navTarget = resolveSessionMruNavigation({
            order: legacyMru,
            knownSessionEntries: entries,
            activeSessionKey: entries[8]!.sessionKey,
            cursorSessionKey: null,
            direction: 'next',
        });

        expect(ordered).toHaveLength(200);
        expect(ordered[0]).toBe(entries[8]!.sessionKey);
        expect(navTarget?.sessionId).toBe('sess-0004');
        expect(findSpy).toHaveBeenCalledTimes(0);
        expect(filterSpy).toHaveBeenCalledTimes(0);
    });

    it('avoids duplicate top-level collect projections in storageDiskModel and eliminates localeCompare on synthetic keys in processes & session shell signatures', () => {
        const diskNodes: DiskNodeV1[] = [
            {
                nodeId: '/root',
                name: 'root',
                kind: 'folder',
                size: { allocatedBytes: 1_000_000, freesBytes: 1_000_000, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false },
                logicalBytes: 1_000_000,
                items: 200,
                changedAt: 1,
                verdict: 'safe',
                collectable: true,
                flags: { happier: false, protection: 'none', atLeast: false, inUse: false },
                childCount: 200,
            },
            ...Array.from({ length: 200 }, (_, i): DiskNodeV1 => ({
                nodeId: `/root/dir-${String(200 - i).padStart(3, '0')}`,
                parentId: '/root',
                name: `dir-${String(200 - i).padStart(3, '0')}`,
                kind: 'folder',
                size: { allocatedBytes: 4096, freesBytes: 4096, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false },
                logicalBytes: 4096,
                items: 1,
                changedAt: 1,
                verdict: 'safe',
                collectable: true,
                flags: { happier: false, protection: 'none', atLeast: false, inUse: false },
                childCount: 0,
            })),
        ];

        const collectSpy = vi.spyOn(storagePileModel, 'describeStorageCollect');
        const level = buildStorageDiskLevel({
            nodes: diskNodes,
            rootId: '/root',
            pile: [],
            sort: { by: 'name', direction: 'asc' },
        });
        expect(level.rows).toHaveLength(200);
        expect(level.rows[0]!.node.name).toBe('dir-001');
        expect(level.chart).toHaveLength(200);
        // Top-level chart nodes must reuse row collect state rather than computing it twice per node.
        expect(collectSpy).toHaveBeenCalledTimes(200);

        const localeCompareSpy = vi.spyOn(String.prototype, 'localeCompare');
        const idleProcesses = createProcessesAnswer({
            owners: [
                {
                    rowId: 'session:s1',
                    owner: { kind: 'session', sessionId: 's1' },
                    state: 'running',
                    totals: { cpuPercent: 0, memoryBytes: 1024, processCount: 150 },
                    root: { ref: 'p-001', level: 'proven' },
                    members: Array.from({ length: 150 }, (_, i) =>
                        processRow(`p-${String(150 - i).padStart(3, '0')}`, 'session:s1', {
                            pid: 1000 + i,
                            name: `worker-${i}`,
                            cpuPercent: 0,
                            memoryBytes: 1024,
                            startedAtMs: 1000,
                        }),
                    ),
                },
            ],
            leftBehind: [],
        });
        const procView = buildMachineProcessesView({
            answer: idleProcesses,
            scope: 'happier',
            sort: { key: 'cpu', direction: 'descending' },
        });
        expect(procView.items.length).toBeGreaterThan(0);

        const requests: Record<string, { tool: string; kind: string; createdAt: number; arguments: Record<string, unknown> }> = {};
        for (let i = 0; i < 80; i += 1) {
            requests[`req-${String(80 - i).padStart(3, '0')}`] = {
                tool: 'bash',
                kind: 'permission',
                createdAt: i,
                arguments: { cmd: `echo ${i}` },
            };
        }
        const sig = buildSessionViewShellSessionSignature(createSessionFixture({
            id: 'sig-sess',
            agentState: { requests, completedRequests: {} },
        }));
        expect(sig.length).toBeGreaterThan(0);

        expect(localeCompareSpy).toHaveBeenCalledTimes(0);
    });

    it('deduplicates viewable indices in O(N) without Array.prototype.splice', async () => {
        const hook = await renderHook(() => useViewableItemIndices({ enabled: true, debounceMs: 0 }));
        const duplicateHeavy = Array.from({ length: 400 }, (_, i) => ({ index: i % 40 }));
        const spliceSpy = vi.spyOn(Array.prototype, 'splice');

        act(() => {
            hook.getCurrent().onViewableItemsChanged({ viewableItems: duplicateHeavy });
        });

        expect(hook.getCurrent().viewableIndices).toHaveLength(40);
        expect(spliceSpy).toHaveBeenCalledTimes(0);
    });
});
