import { describe, expect, it } from 'vitest';

import type { NormalizedMessage } from '../typesRaw';
import type { AgentState } from '../domains/state/storageTypes';
import { createReducer, reducer } from './reducer';

function toolRevision(params: Readonly<{
    name: string;
    input: Record<string, unknown>;
    revision: number;
}>): NormalizedMessage {
    return {
        id: 'stable-server-row-id',
        localId: 'stable-tool-local-id',
        seq: 7,
        createdAt: 1_000,
        role: 'agent',
        isSidechain: false,
        content: [{
            type: 'tool-call',
            id: 'opaque-tool-call-id',
            name: params.name,
            input: {
                ...params.input,
                _acp: { snapshotRevision: params.revision },
            },
            description: null,
            uuid: 'stable-tool-body-id',
            parentUUID: null,
        }],
    };
}

describe('transcript reducer stable tool-call revisions', () => {
    it('updates one existing card with the latest authoritative ACP input snapshot', () => {
        const state = createReducer();

        reducer(state, [toolRevision({
            name: 'other',
            input: { path: 'old.ts', staleOnly: true },
            revision: 1,
        })]);
        const messageId = state.toolIdToMessageId.get('opaque-tool-call-id');

        const update = reducer(state, [toolRevision({
            name: 'Edit',
            input: { path: 'new.ts', diff: '@@ -1 +1 @@' },
            revision: 2,
        })]);

        expect(state.messages.size).toBe(1);
        expect(state.toolIdToMessageId.get('opaque-tool-call-id')).toBe(messageId);
        expect(update.messages).toHaveLength(1);
        expect(messageId ? state.messages.get(messageId)?.tool : null).toMatchObject({
            name: 'Edit',
            input: {
                path: 'new.ts',
                diff: '@@ -1 +1 @@',
                _acp: { snapshotRevision: 2 },
            },
        });
        expect(messageId ? state.messages.get(messageId)?.tool?.input : null)
            .not.toHaveProperty('staleOnly');
    });

    it.each(['main', 'sidechain', 'before call', 'buffered progress', 'legacy'])('accepts a final result on the same row as progress (%s)', (scope) => {
        const state = createReducer();
        const sidechainId = scope === 'sidechain' ? 'parent' : undefined;
        const call = {
            ...toolRevision({ name: 'Terminal', input: {}, revision: 1 }),
            isSidechain: Boolean(sidechainId),
            sidechainId,
        };
        const result = (content: unknown): NormalizedMessage => ({
            id: 'stable-result-row',
            localId: 'stable-result-local-id',
            seq: 8,
            createdAt: 1_001,
            role: 'agent',
            isSidechain: Boolean(sidechainId),
            sidechainId,
            content: [{
                type: 'tool-result', tool_use_id: 'opaque-tool-call-id', content, is_error: false,
                uuid: 'stable-result-uuid', parentUUID: null,
            }],
        });
        const progress = (stdoutChunk: string, offset: number) => result({
            stdoutChunk, _stream: true, _terminal: true,
            ...(scope === 'legacy' ? {} : { _streamOffset: offset }),
        });
        const final = result({ stdout: 'go12345678haha!', _terminal: true });
        const tool = () => {
            const ids = sidechainId ? state.sidechainToolIdToMessageId : state.toolIdToMessageId;
            return state.messages.get(ids.get('opaque-tool-call-id')!)?.tool;
        };

        if (scope === 'main' || scope === 'sidechain' || scope === 'legacy') reducer(state, [call]);
        for (const chunk of [progress('go', 0), progress('12345678', 2), progress('ha', 10), progress('ha', 12)]) {
            reducer(state, [chunk]);
            reducer(state, [chunk]);
        }
        if (scope === 'buffered progress') reducer(state, [call]);
        if (scope !== 'before call') {
            const stdout = scope === 'legacy' ? 'go' : 'go12345678haha';
            expect(tool()).toMatchObject({ state: 'running', result: { stdout } });
        }
        reducer(state, [final]);
        if (scope === 'before call') reducer(state, [call]);
        expect(tool()).toMatchObject({ state: 'completed', result: { stdout: 'go12345678haha!' } });
        expect(reducer(state, [final]).messages).toHaveLength(0);
    });

    it('keeps permission arguments authoritative while advancing ACP revision metadata', () => {
        const state = createReducer();
        const agentState: AgentState = {
            completedRequests: {
                'opaque-tool-call-id': {
                    tool: 'Edit',
                    arguments: { path: 'permission.ts', userApproved: true },
                    createdAt: 900,
                    completedAt: 950,
                    status: 'approved',
                },
            },
        };

        reducer(state, [toolRevision({
            name: 'Edit',
            input: { path: 'provider-old.ts' },
            revision: 1,
        })], agentState);
        const messageId = state.toolIdToMessageId.get('opaque-tool-call-id');

        const update = reducer(state, [toolRevision({
            name: 'Edit',
            input: { path: 'provider-new.ts', diff: '@@ -1 +1 @@' },
            revision: 2,
        })], agentState);

        expect(update.messages).toHaveLength(1);
        expect(messageId ? state.messages.get(messageId)?.tool?.input : null).toMatchObject({
            path: 'permission.ts',
            userApproved: true,
            _acp: { snapshotRevision: 2 },
        });
    });

    it('coalesces immutable legacy duplicate rows by call id without rewriting history', () => {
        const state = createReducer();
        const legacyRows: NormalizedMessage[] = [
            {
                id: 'legacy-row-sparse',
                localId: null,
                seq: 41,
                createdAt: 1_000,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: 'legacy-edit-001',
                    name: 'other',
                    input: { path: 'legacy.txt' },
                    description: null,
                    uuid: 'legacy-body-sparse',
                    parentUUID: null,
                }],
            },
            {
                id: 'legacy-row-enriched',
                localId: null,
                seq: 42,
                createdAt: 1_001,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: 'legacy-edit-001',
                    name: 'Edit',
                    input: { path: 'legacy.txt', old_string: 'before', new_string: 'after' },
                    description: null,
                    uuid: 'legacy-body-enriched',
                    parentUUID: null,
                }],
            },
            {
                id: 'legacy-row-result',
                localId: null,
                seq: 43,
                createdAt: 1_002,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-result',
                    tool_use_id: 'legacy-edit-001',
                    content: { success: true },
                    is_error: false,
                    uuid: 'legacy-result',
                    parentUUID: null,
                }],
            },
        ];
        const immutableHistory = JSON.stringify(legacyRows);

        reducer(state, legacyRows);

        expect(JSON.stringify(legacyRows)).toBe(immutableHistory);
        expect(state.messages.size).toBe(1);
        const messageId = state.toolIdToMessageId.get('legacy-edit-001');
        expect(messageId ? state.messages.get(messageId)?.tool : null).toMatchObject({
            id: 'legacy-edit-001',
            name: 'Edit',
            input: { path: 'legacy.txt', old_string: 'before', new_string: 'after' },
            state: 'completed',
            result: { success: true },
        });
    });
});
