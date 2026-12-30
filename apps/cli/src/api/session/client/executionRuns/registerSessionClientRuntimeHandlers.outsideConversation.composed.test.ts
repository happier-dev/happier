import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import type { OwnConversationAddress } from '@/api/session/readOutsideConversation';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { reloadConfiguration } from '@/configuration';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { readOwnConversation } from '@/daemon/agentRuntime/readOwnConversation';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createSessionRpcAuthorization } from '../sessionRpcAuthorization';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';
import * as actionHarness from '@/session/actions/createCliActionExecutorHarness';

const [guests, others] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];

// The guest's Session runs on somebody else's computer. The Home holds no message and doesn't answer here at all.
it('answers a guest from the conversation its running Agent named, whatever conversation the request names', async () => {
    await withTempDir('happier-outside-conversation-', async (directory) => {
        const codexHome = join(directory, 'codex');
        vi.stubEnv('HAPPIER_HOME_DIR', join(directory, 'home'));
        vi.stubEnv('CODEX_HOME', codexHome);
        reloadConfiguration();
        const folder = join(codexHome, 'sessions', '2026', '12', '25');
        await mkdir(folder, { recursive: true });
        const timestamp = '2026-12-25T00:00:00.000Z';
        for (const [id, texts] of [[guests, ['guest question', 'guest answer']], [others, ['owner question', 'owner answer']]] as const) {
            await writeFile(join(folder, `rollout-2026-12-25T00-00-00-${id}.jsonl`), [
                { timestamp, type: 'session_meta', payload: { id, timestamp, cwd: directory } },
                { timestamp, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: texts[0] }] } },
                { timestamp, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: texts[1] }] } },
            ].map(line => `${JSON.stringify(line)}\n`).join(''));
        }
        const [machineId, homeId, sessionId] = ['owner-machine', 'home', 'guest-session'];
        const serverUrl = 'http://127.0.0.1:1';
        const metadata = createTestMetadata({ path: directory, machineId });
        let address: OwnConversationAddress | null = null;
        const rpc = new RpcHandlerManager({
            scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId, encryptionMode: 'plain',
            authorizeRequest: createSessionRpcAuthorization({ sessionId, localMachineId: machineId, serverUrl,
                isClosed: () => false, readHomeServerIdentityId: () => homeId }),
            logger: () => {},
        });
        const session = createMutableApiSessionClientFixture({ sessionId, metadata, serverBinding: { serverId: homeId, serverUrl }, overrides: {
            setExecutionRunWorkerUpdateSource: () => {},
            isTranscriptKeptOutsideHome: () => true,
            readOwnConversationAddress: () => address,
            observeOutsideConversationContent: () => () => {},
        } });
        const unexpected = async (): Promise<never> => { throw new Error('Unexpected Session write'); };
        // The background program holds the Agents' readers; only its process boundary is a fixture.
        const agents = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
        const startedSeparately: unknown[] = [];
        const readAfterDeadlines: (number | undefined)[] = [];
        const daemon = await createSessionDaemonAuthorityFixture({ sessionId, execute: unexpected, dispatchService: async ({ operation }) => {
            if (operation.kind !== 'own_conversation.page' && operation.kind !== 'own_conversation.read_after') throw new Error(operation.kind);
            startedSeparately.push(operation.agentRunsAsAnotherUser);
            if (operation.kind === 'own_conversation.read_after') {
                readAfterDeadlines.push(operation.deadlineAtMs);
            }
            return await readOwnConversation(operation);
        } });
        const environment = { ...process.env };
        const harness = vi.spyOn(actionHarness, 'createCliActionExecutorHarness');
        const registration = hostedSessionScope.run({
            sessionId, environment, termination: undefined, runtimeConfiguration: new SessionRuntimeConfiguration(environment),
        }, () => registerSessionClientRuntimeHandlers({
            rpcHandlerManager: rpc, session, sessionId, serverId: homeId, serverUrl, localMachineId: machineId,
            token: `header.${Buffer.from(JSON.stringify({ sub: 'guest-account' })).toString('base64url')}.signature`,
            metadata, metadataPath: directory, getSessionMetadata: () => metadata,
            readOwnerAccountCredentials: async () => null,
            actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }) },
            enqueueSessionUserMessage: unexpected, enqueueUserTextMessageCommitted: unexpected,
            enqueueAgentMessageCommitted: unexpected, enqueueVoiceAgentTranscriptTurnCommitted: unexpected,
            sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
            getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
            persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
        }));
        const page = async (input: Readonly<Record<string, unknown>> = {}) => JSON.stringify(await rpc.handleRequest({
            method: `${sessionId}:${RPC_METHODS.TRANSCRIPT_PAGE}`, callerAuthority: 'present_user',
            params: { sessionId, maxBytes: 1_000_000, ...input },
            authorization: { kind: 'session.read', sessionId },
        }, undefined, 'authenticated_home_socket'));
        const follow = async (cursor: string, timeoutMs?: number) => await rpc.handleRequest({
            timeoutMs, method: `${sessionId}:${RPC_METHODS.TRANSCRIPT_FOLLOW}`, callerAuthority: 'present_user',
            params: { sessionId, cursor, leaseId: 'history', maxBytes: 1_000_000 },
            authorization: { kind: 'session.read', sessionId },
        }, undefined, 'authenticated_home_socket');
        try {
            expect(harness.mock.calls.length).toBe(0);
            expect(JSON.parse(await page()), 'the Agent has named no conversation yet').toMatchObject({ ok: false });

            address = { agentId: 'codex', remoteSessionId: guests, source: { kind: 'codexHome', home: 'user', homePath: codexHome } };
            const whole = await page();
            expect(whole).toContain('guest question');
            expect(whole).toContain('guest answer');

            const newest = await page({ maxItems: 1 });
            expect(newest).not.toContain('guest question');
            expect(await page({ maxItems: 1, cursor: JSON.parse(newest).nextCursor })).toContain('guest question');

            const named = await page({ agentId: 'codex', remoteSessionId: others, machineId,
                source: { kind: 'codexHome', home: 'user', homePath: codexHome } });
            expect(named).toContain('guest answer');
            expect(named).not.toContain('owner');

            const attached = await follow('tail');
            expect(attached).toMatchObject({ ok: true, items: [], nextCursor: expect.any(String) });
            const readCursor = (result: unknown) => JSON.parse(JSON.stringify(result)).nextCursor as string;
            expect(readCursor(attached)).not.toBe('tail');
            await appendFile(join(folder, `rollout-2026-12-25T00-00-00-${guests}.jsonl`), `${JSON.stringify({
                timestamp, type: 'response_item', payload: { type: 'message', role: 'user',
                    content: [{ type: 'input_text', text: 'question after attachment' }] },
            })}\n`);
            const budgetMs = 5_000;
            const earliestDeadline = Date.now() + budgetMs;
            const update = await follow(readCursor(attached), budgetMs);
            expect(readAfterDeadlines).toEqual([expect.any(Number)]);
            expect(readAfterDeadlines[0]).toBeGreaterThanOrEqual(earliestDeadline);
            expect(readAfterDeadlines[0]).toBeLessThanOrEqual(Date.now() + budgetMs);
            expect(JSON.stringify(update)).toContain('question after attachment');
            expect(JSON.stringify(update)).not.toContain('guest question');
            expect(await follow(readCursor(update))).toMatchObject({ ok: true, items: [] });

            const search = async (cursor: string) => await rpc.handleRequest({
                method: `${sessionId}:${RPC_METHODS.TRANSCRIPT_SEARCH}`, callerAuthority: 'present_user',
                params: { sessionId, cursor, query: 'needle', maxItems: 2 },
                authorization: { kind: 'session.read', sessionId },
            }, undefined, 'authenticated_home_socket');
            await appendFile(join(folder, `rollout-2026-12-25T00-00-00-${guests}.jsonl`),
                ['first needle', 'unrelated', 'third needle', 'fourth needle'].map(text => `${JSON.stringify({
                    timestamp, type: 'response_item', payload: { type: 'message', role: 'user',
                        content: [{ type: 'input_text', text }] },
                })}
`).join(''));
            const found = await search(readCursor(update));
            expect(found).toMatchObject({ ok: true, items: [expect.any(Object), expect.any(Object)], truncated: true });
            expect(JSON.stringify(found)).toContain('first needle');
            expect(JSON.stringify(found)).toContain('third needle');
            const resumed = await search(readCursor(found));
            expect(resumed).toMatchObject({ ok: true, items: [expect.any(Object)] });
            expect(JSON.stringify(resumed)).toContain('fourth needle');

            address = { ...address, agentRunsAsAnotherUser: true };
            startedSeparately.length = 0;
            await page({ agentRunsAsAnotherUser: false });
            expect(startedSeparately, 'the computer learns how the Agent was started, not what a reader says').toEqual([true]);
        } finally {
            harness.mockRestore();
            await registration.disposeExecutionRuns();
            await registration.dispose();
            await daemon.close();
            try { await agents.dispose(); } finally { await pluginReloadController.shutdown(); }
            vi.unstubAllEnvs();
            reloadConfiguration();
        }
    });
});
