import { describe, expect, it, vi } from 'vitest';

import type { Message, ToolCallMessage } from '@happier-dev/session-core/messages';
import { buildMessageRouteId } from '@happier-dev/session-core/messages';

import { resolvePermissionToolCallLocations } from './resolvePermissionToolCallLocations';

function makeToolMessage(params: Readonly<{
    id: string;
    seq: number;
    permissionId?: string;
    children?: ToolCallMessage[];
}>): ToolCallMessage {
    return {
        kind: 'tool-call',
        id: params.id,
        localId: null,
        createdAt: params.seq,
        tool: {
            id: `call:${params.id}`,
            name: 'Bash',
            state: params.permissionId ? 'running' : 'completed',
            input: { command: `cmd-${params.seq}` },
            createdAt: params.seq,
            startedAt: params.seq,
            completedAt: params.permissionId ? null : params.seq + 1,
            description: null,
            result: params.permissionId ? null : {},
            ...(params.permissionId ? { permission: { id: params.permissionId, status: 'pending' as const } } : {}),
        } as any,
        seq: params.seq,
        children: params.children ?? [],
    } as any;
}

function makeLargeTranscriptFixture(params: Readonly<{
    totalTopLevel: number;
    nestedEvery: number;
    tailKind: 'top' | 'nested';
    permissionId: string;
}>) {
    const ids: string[] = [];
    const rawById: Record<string, Message> = {};
    const toolIdToMessageId = new Map<string, string>();
    let seq = 1;

    for (let i = 0; i < params.totalTopLevel - 1; i += 1) {
        const id = `msg-${i}`;
        ids.push(id);
        if (i % 2 === 0) {
            const children: ToolCallMessage[] = [];
            if (i % params.nestedEvery === 0) {
                for (let c = 0; c < 3; c += 1) {
                    const childId = `${id}-child-${c}`;
                    const child = makeToolMessage({ id: childId, seq: seq++ });
                    children.push(child);
                    rawById[childId] = child;
                }
            }
            rawById[id] = makeToolMessage({ id, seq: seq++, children });
        } else {
            rawById[id] = {
                kind: 'agent-text',
                id,
                localId: null,
                createdAt: seq++,
                text: `text-${i}`,
                isThinking: false,
            } as any;
        }
    }

    if (params.tailKind === 'top') {
        const targetId = 'tail-tool';
        const targetSeq = seq++;
        ids.push(targetId);
        rawById[targetId] = makeToolMessage({ id: targetId, seq: targetSeq, permissionId: params.permissionId });
        toolIdToMessageId.set(params.permissionId, targetId);
        return { ids, rawById, toolIdToMessageId, expectedSeq: targetSeq };
    }

    const childId = 'tail-nested-child';
    const childSeq = seq + 1;
    const child = makeToolMessage({ id: childId, seq: childSeq, permissionId: params.permissionId });
    const parentId = 'tail-parent';
    const parent = makeToolMessage({ id: parentId, seq, children: [child] });
    ids.push(parentId);
    rawById[parentId] = parent;
    rawById[childId] = child;
    toolIdToMessageId.set(params.permissionId, childId);
    return { ids, rawById, toolIdToMessageId, expectedSeq: childSeq };
}

function createCountingById(rawById: Record<string, Message>) {
    let reads = 0;
    const proxy = new Proxy(rawById, {
        get(target, prop, receiver) {
            if (typeof prop === 'string') reads += 1;
            return Reflect.get(target, prop, receiver);
        },
    });
    return {
        proxy,
        getReads: () => reads,
    };
}

describe('resolvePermissionToolCallLocations cost contract', () => {
    it('resolves a tail top-level permission via toolIdToMessageId in O(1) route resolutions and message reads (1000-message transcript)', () => {
        const fixture = makeLargeTranscriptFixture({
            totalTopLevel: 1000,
            nestedEvery: 4,
            tailKind: 'top',
            permissionId: 'perm-tail-top',
        });
        const counting = createCountingById(fixture.rawById);
        const resolveRouteMessageId = vi.fn((_id: string, msg: ToolCallMessage | undefined | null) =>
            msg ? buildMessageRouteId(msg) : null,
        );

        const out = resolvePermissionToolCallLocations({
            permissionIds: ['perm-tail-top'],
            messageIdsOldestFirst: fixture.ids,
            messagesById: counting.proxy,
            toolIdToMessageId: fixture.toolIdToMessageId,
            resolveRouteMessageId,
        });

        expect(out.get('perm-tail-top')).toEqual({
            kind: 'top',
            messageId: 'tool:call:tail-tool',
            seq: fixture.expectedSeq,
        });
        expect(resolveRouteMessageId).toHaveBeenCalledTimes(1);
        expect(counting.getReads()).toBeLessThanOrEqual(5);
    });

    it('resolves a tail top-level permission without toolIdToMessageId (AgentInput path) in O(1) visits', () => {
        const fixture = makeLargeTranscriptFixture({
            totalTopLevel: 1000,
            nestedEvery: 4,
            tailKind: 'top',
            permissionId: 'perm-tail-top-fallback',
        });
        const counting = createCountingById(fixture.rawById);
        const resolveRouteMessageId = vi.fn((_id: string, msg: ToolCallMessage | undefined | null) =>
            msg ? buildMessageRouteId(msg) : null,
        );

        const out = resolvePermissionToolCallLocations({
            permissionIds: ['perm-tail-top-fallback'],
            messageIdsOldestFirst: fixture.ids,
            messagesById: counting.proxy,
            resolveRouteMessageId,
        });

        expect(out.get('perm-tail-top-fallback')).toEqual({
            kind: 'top',
            messageId: 'tool:call:tail-tool',
            seq: fixture.expectedSeq,
        });
        expect(resolveRouteMessageId).toHaveBeenCalledTimes(1);
        expect(counting.getReads()).toBeLessThanOrEqual(5);
    });

    it('resolves a tail nested child permission via toolIdToMessageId without scanning earlier messages or resolving unrelated routes', () => {
        const fixture = makeLargeTranscriptFixture({
            totalTopLevel: 1000,
            nestedEvery: 4,
            tailKind: 'nested',
            permissionId: 'perm-tail-nested',
        });
        const counting = createCountingById(fixture.rawById);
        const resolveRouteMessageId = vi.fn((_id: string, msg: ToolCallMessage | undefined | null) =>
            msg ? buildMessageRouteId(msg) : null,
        );

        const out = resolvePermissionToolCallLocations({
            permissionIds: ['perm-tail-nested'],
            messageIdsOldestFirst: fixture.ids,
            messagesById: counting.proxy,
            toolIdToMessageId: fixture.toolIdToMessageId,
            resolveRouteMessageId,
        });

        expect(out.get('perm-tail-nested')).toEqual({
            kind: 'nested',
            parentMessageId: 'tool:call:tail-parent',
            messageId: 'tool:call:tail-nested-child',
            seq: fixture.expectedSeq,
        });
        expect(resolveRouteMessageId).toHaveBeenCalledTimes(2);
        expect(counting.getReads()).toBeLessThanOrEqual(5);
    });

    it('resolves a tail nested child permission without toolIdToMessageId without resolving unrelated parent routes', () => {
        const fixture = makeLargeTranscriptFixture({
            totalTopLevel: 1000,
            nestedEvery: 4,
            tailKind: 'nested',
            permissionId: 'perm-tail-nested-fallback',
        });
        const counting = createCountingById(fixture.rawById);
        const resolveRouteMessageId = vi.fn((_id: string, msg: ToolCallMessage | undefined | null) =>
            msg ? buildMessageRouteId(msg) : null,
        );

        const out = resolvePermissionToolCallLocations({
            permissionIds: ['perm-tail-nested-fallback'],
            messageIdsOldestFirst: fixture.ids,
            messagesById: counting.proxy,
            resolveRouteMessageId,
        });

        expect(out.get('perm-tail-nested-fallback')).toEqual({
            kind: 'nested',
            parentMessageId: 'tool:call:tail-parent',
            messageId: 'tool:call:tail-nested-child',
            seq: fixture.expectedSeq,
        });
        expect(resolveRouteMessageId).toHaveBeenCalledTimes(2);
        expect(counting.getReads()).toBeLessThanOrEqual(5);
    });
});
