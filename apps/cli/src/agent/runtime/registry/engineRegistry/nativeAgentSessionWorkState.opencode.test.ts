import type { AgentRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginAgentSessionCapabilitiesV2Schema, readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

import type { Metadata } from '@/api/types';
import { CURSOR_PLUGIN } from '../../../../../../../packages/plugins/cursor/src/manifest';
import { createCursorTodoWorkStateUpdater } from '../../../../../../../packages/plugins/cursor/src/agent/acp/workState/projection';
import { OPENCODE_PLUGIN } from '../../../../../../../packages/plugins/opencode/src/manifest';
import { createOpenCodeRuntimeContext } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/server/runtimeContext';
import { createOpenCodeServerRuntime } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/server/runtime';
import type { OpenCodeServerClient } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/server/openCodeServerClient';

import { createNativeAgentSessionWorkStateService } from './nativeAgentSessionWorkState';

const localizedTodo = { content: '日本語の計画を見直して次の手順を確認する', status: 'in_progress' };
const namedTodo = { id: 'todo-1', content: 'Review the next step', status: 'pending' };

describe('Native todo host composition', () => {
    it('merges a native todo event into Session work-state using the OpenCode declaration', async () => {
        let metadata: Metadata = {
            path: '/repo', host: 'test', homeDir: '/tmp', happyHomeDir: '/tmp/.happier',
            happyLibDir: '/tmp/.happier/lib', happyToolsDir: '/tmp/.happier/tools',
        };
        let transcriptSeq = 10;
        const declaration = OPENCODE_PLUGIN.manifest.contributes?.agents?.find((agent) => agent.id === 'opencode');
        const workState = createNativeAgentSessionWorkStateService({
            session: {
                sessionId: 'happy-session-1',
                getLastObservedMessageSeq: () => transcriptSeq,
                async updateMetadata(updater) { metadata = updater(metadata); },
            },
            pluginId: OPENCODE_PLUGIN.manifest.id,
            contributionId: 'opencode',
            agentId: 'opencode',
            occurrenceId: 'opencode-occurrence',
            declarations: PluginAgentSessionCapabilitiesV2Schema.parse(Reflect.get(declaration?.capabilities ?? {}, 'sessions')).workStateSources ?? [],
            isCurrent: () => true,
        });
        const sessionStorage = new Map<string, unknown>();
        // Only the logger, storage and unused process/interaction boundaries are fixture ports.
        // The native event handler, OpenCode bridge and host work-state merge stay real.
        const context = {
            signal: new AbortController().signal,
            services: {
                logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
                exec: { systemTools: { resolve: vi.fn() } },
                managedServices: {},
                interactions: { askQuestions: vi.fn(), requestApproval: vi.fn() },
                storage: { daemonSession: {
                    get: async (key: string) => sessionStorage.get(key),
                    set: async (key: string, value: unknown) => { sessionStorage.set(key, value); },
                } },
            },
        } as unknown as AgentRuntimeContext;
        const ctx = createOpenCodeRuntimeContext({ kind: 'create', sessionId: 'happy-session-1', cwd: '/repo' }, context, workState);
        // The OpenCode HTTP/SSE client is the genuine external system boundary.
        const client = {
            sessionCreate: vi.fn(async () => ({ id: 'ses-1' })),
            sessionUpdatePermissions: vi.fn(async () => undefined),
            sessionSetAgent: vi.fn(async () => undefined),
            sessionSetInstructions: vi.fn(async () => undefined),
            sessionReadSelection: vi.fn(async () => ({ agent: null, model: null })),
            agentsList: vi.fn(async () => []),
            sessionSetModel: vi.fn(async () => undefined),
            sessionFork: vi.fn(async () => ({ id: 'ses-forked' })),
            sessionPromptAsync: vi.fn(async () => undefined),
            sessionCommand: vi.fn(async () => undefined),
            sessionAbort: vi.fn(async () => undefined),
            sessionSummarize: vi.fn(async () => undefined),
            sessionStatus: vi.fn(async () => ({ type: 'idle' })),
            sessionChildInventory: vi.fn(async () => null),
            sessionMessages: vi.fn(async () => []),
            sessionMessage: vi.fn(async () => undefined),
            sessionTodo: vi.fn(async () => [localizedTodo, namedTodo]),
            permissionList: vi.fn(async () => []),
            questionList: vi.fn(async () => []),
            permissionReply: vi.fn(async () => undefined),
            questionReply: vi.fn(async () => undefined),
            questionReject: vi.fn(async () => undefined),
            appSkills: vi.fn(async () => []),
            appCommands: vi.fn(async () => []),
            globalConfigGet: vi.fn(async () => ({})),
            subscribeGlobalEvents: vi.fn(async () => undefined),
            providersList: vi.fn(async () => []),
            defaultModelGet: vi.fn(async () => null),
            mcpAdd: vi.fn(async () => ({ status: 'connected' as const })),
            mcpRemove: vi.fn(async () => undefined),
            resetCatalogActivation() {},
        } satisfies OpenCodeServerClient;
        const runtime = createOpenCodeServerRuntime({
            ctx, directory: '/repo', happierSessionId: 'happy-session-1', client,
            mcpRegistration: Promise.resolve({ requiredHappier: { status: 'ready' }, registeredServers: [] }),
            mcpProjection: { registrations: [], requiredHappierServerName: null, requiredHappierConfigurationPresent: false },
        });
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
        try {
            await runtime.openSession({ kind: 'create' });
            await runtime.handleProviderEvent({ payload: { type: 'todo.updated', properties: { sessionID: 'ses-1' } } });

            const snapshot = readSessionWorkStateV1FromMetadata(metadata);
            expect(snapshot?.items).toEqual([
                expect.objectContaining({ kind: 'todo', status: 'active', title: localizedTodo.content, agentId: 'opencode', startedSeq: 10 }),
                expect.objectContaining({ title: namedTodo.content, vendorRef: namedTodo.id }),
            ]);
            expect(snapshot?.primaryItemId).toBe(snapshot?.items[0]?.id);

            now.mockReturnValue(1_001);
            transcriptSeq = 12;
            client.sessionTodo.mockResolvedValue([namedTodo, { ...localizedTodo, status: 'completed' }]);
            await runtime.handleProviderEvent({ payload: { type: 'todo.updated', properties: { sessionID: 'ses-1' } } });
            expect(readSessionWorkStateV1FromMetadata(metadata)?.items).toEqual(expect.arrayContaining([
                expect.objectContaining({ title: namedTodo.content, id: snapshot?.items[1]?.id, vendorRef: namedTodo.id }),
                expect.objectContaining({ title: localizedTodo.content, status: 'complete', startedSeq: 10, completedSeq: 12, order: 1 }),
            ]));

            now.mockReturnValue(1_002);
            client.sessionTodo.mockResolvedValue([]);
            await runtime.handleProviderEvent({ payload: { type: 'todo.updated', properties: { sessionID: 'ses-1' } } });
            expect(readSessionWorkStateV1FromMetadata(metadata)?.items).toEqual([]);
        } finally {
            now.mockRestore();
            await runtime.resetOrDisposeRuntime();
        }
    });
    it('keeps a localized Cursor todo and its transcript span across reordered snapshots', async () => {
        let metadata: Metadata = {
            path: '/repo', host: 'test', homeDir: '/tmp', happyHomeDir: '/tmp/.happier',
            happyLibDir: '/tmp/.happier/lib', happyToolsDir: '/tmp/.happier/tools',
        };
        let transcriptSeq = 10;
        const declaration = CURSOR_PLUGIN.manifest.contributes?.agents?.find(agent => agent.id === 'cursor');
        const workState = createNativeAgentSessionWorkStateService({
            session: {
                sessionId: 'happy-session-1',
                getLastObservedMessageSeq: () => transcriptSeq,
                async updateMetadata(updater) { metadata = updater(metadata); },
            },
            pluginId: CURSOR_PLUGIN.manifest.id,
            contributionId: 'cursor', agentId: 'cursor', occurrenceId: 'cursor-occurrence',
            declarations: PluginAgentSessionCapabilitiesV2Schema.parse(Reflect.get(declaration?.capabilities ?? {}, 'sessions')).workStateSources ?? [],
            isCurrent: () => true,
        });
        const updateTodos = createCursorTodoWorkStateUpdater({ workState });
        await updateTodos({ todos: [localizedTodo, namedTodo], merge: false });
        const first = readSessionWorkStateV1FromMetadata(metadata);
        expect(first?.items).toEqual([
            expect.objectContaining({ title: localizedTodo.content, status: 'active', startedSeq: 10 }),
            expect.objectContaining({ title: namedTodo.content, vendorRef: namedTodo.id }),
        ]);
        expect(first?.primaryItemId).toBe(first?.items[0]?.id);

        transcriptSeq = 12;
        await updateTodos({ todos: [namedTodo, { ...localizedTodo, status: 'completed' }], merge: false });
        expect(readSessionWorkStateV1FromMetadata(metadata)?.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ title: namedTodo.content, id: first?.items[1]?.id, vendorRef: namedTodo.id }),
            expect.objectContaining({ title: localizedTodo.content, status: 'complete', startedSeq: 10, completedSeq: 12, order: 1 }),
        ]));
    });

});
