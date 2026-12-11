import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalRequestV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { Message, ToolCallMessage } from '@happier-dev/session-core/messages';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            radii: { xs: 2, sm: 4, md: 8, lg: 12, xl: 16, full: 9999 },
            space: { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 },
            colors: {
                status: {
                    connected: '#11AA11',
                    connecting: '#2222AA',
                    actionRequired: '#AA7722',
                    disconnected: '#666666',
                    error: '#CC3333',
                    default: '#555555',
                },
                text: { primary: '#111111', secondary: '#454545' },
                surface: { sunken: '#F5F5F5' },
                state: { danger: { textForeground: '#992222' }, attention: { textForeground: '#885511' } },
            },
        },
    });
});

import * as pendingModule from '@/sync/domains/session/pending/listPendingSessionRequests';
import { resolveApprovalToolCallLocations } from './approvals/resolveApprovalToolCallLocations';
import { getSessionStatus } from './sessionUtils';
import type { Session } from '@/sync/domains/state/storageTypes';

function makeToolMessage(index: number): ToolCallMessage {
    return {
        kind: 'tool-call',
        id: `msg-${index}`,
        localId: null,
        createdAt: index,
        seq: index,
        tool: {
            id: `call-${index}`,
            name: index === 999 ? 'target_tool' : 'other_tool',
            state: 'completed',
            input: { index },
            createdAt: index,
            startedAt: index,
            completedAt: index + 1,
            description: null,
            result: {},
        } as any,
        children: [],
    } as any;
}

function makeApproval(origin: ApprovalRequestV1['origin']): ApprovalRequestV1 {
    return {
        v: 1,
        status: 'open',
        createdAtMs: 1,
        updatedAtMs: 1,
        createdBy: { surface: 'agent', sessionId: 's1' },
        actionId: 'session.list',
        actionArgs: {},
        summary: 'Approval',
        origin,
    };
}

describe('W20-I UI approvals & session status cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('resolveApprovalToolCallLocations resolves direct messageId & tail toolCallId in O(1) without scanning 1,000 messages', () => {
        const N = 1_000;
        const messageIdsOldestFirst: string[] = [];
        const rawMessages: Record<string, Message> = {};
        for (let i = 0; i < N; i += 1) {
            const msg = makeToolMessage(i);
            messageIdsOldestFirst.push(msg.id);
            rawMessages[msg.id] = msg;
        }

        let mapReads = 0;
        const messagesById = new Proxy(rawMessages, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && prop.startsWith('msg-')) {
                    mapReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        let routeCalls = 0;
        const resolveRouteMessageId = (id: string) => {
            routeCalls += 1;
            return `route:${id}`;
        };

        // 1) Direct messageId anchor
        const directOut = resolveApprovalToolCallLocations({
            approvals: [{
                artifactId: 'appr-direct',
                approval: makeApproval({
                    kind: 'transcript_tool_call',
                    sessionId: 's1',
                    messageId: 'msg-999',
                }),
            }],
            sessionId: 's1',
            messageIdsOldestFirst,
            messagesById,
            resolveRouteMessageId,
        });

        expect(directOut.get('appr-direct')).toEqual({
            kind: 'top',
            messageId: 'route:msg-999',
            seq: 999,
        });
        // Baseline: 1,000 routeCalls and 1,000 mapReads.
        expect(routeCalls).toBeLessThanOrEqual(2);
        expect(mapReads).toBeLessThanOrEqual(2);

        // 2) Tail toolCallId anchor (newest-to-oldest early exit)
        routeCalls = 0;
        mapReads = 0;
        const toolCallOut = resolveApprovalToolCallLocations({
            approvals: [{
                artifactId: 'appr-tail',
                approval: makeApproval({
                    kind: 'transcript_tool_call',
                    sessionId: 's1',
                    toolCallId: 'call-999',
                }),
            }],
            sessionId: 's1',
            messageIdsOldestFirst,
            messagesById,
            resolveRouteMessageId,
        });

        expect(toolCallOut.get('appr-tail')).toEqual({
            kind: 'top',
            messageId: 'route:msg-999',
            seq: 999,
        });
        expect(routeCalls).toBeLessThanOrEqual(2);
        expect(mapReads).toBeLessThanOrEqual(2);

        // 3) Foreign-session approvals perform 0 transcript reads
        routeCalls = 0;
        mapReads = 0;
        const foreignOut = resolveApprovalToolCallLocations({
            approvals: [{
                artifactId: 'appr-foreign',
                approval: makeApproval({
                    kind: 'transcript_tool_call',
                    sessionId: 'other-session',
                    messageId: 'msg-1',
                }),
            }],
            sessionId: 's1',
            messageIdsOldestFirst,
            messagesById,
            resolveRouteMessageId,
        });
        expect(foreignOut.get('appr-foreign')).toBeNull();
        expect(routeCalls).toBe(0);
        expect(mapReads).toBe(0);
    });

    it('getSessionStatus derives pending request flags at most once (zero duplicate calls across getSessionStatus + awareness)', () => {
        const summarySpy = vi.spyOn(pendingModule, 'readPendingRequestSummaryFromSession');
        const flagsSpy = vi.spyOn(pendingModule, 'derivePendingRequestFlagsFromSession');
        const observedAtSpy = vi.spyOn(pendingModule, 'deriveLatestPendingRequestObservedAtFromSession');

        const session: Session = {
            id: 'sess-status-1',
            seq: 10,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_010_000,
            active: true,
            activeAt: 1_700_000_010_000,
            metadata: { path: '/repo', host: 'devbox', name: 'Status Session' },
            metadataVersion: 1,
            agentState: { requests: {} },
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as unknown as Session;

        const status = getSessionStatus(session, 1_700_000_015_000);
        expect(status.state).toBeDefined();

        // Baseline: getSessionStatus derived the flags 2x and awareness derived them again (= 3x), and read the
        // observed-at 2x even with no pending request. The single pending summary owner now derives both once;
        // neither status nor awareness derives them again.
        expect(summarySpy).toHaveBeenCalledTimes(1);
        expect(flagsSpy).toHaveBeenCalledTimes(0);
        expect(observedAtSpy).toHaveBeenCalledTimes(0);
    });
});
