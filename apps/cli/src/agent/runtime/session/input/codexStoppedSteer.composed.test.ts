import { expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import {
    bindSessionProviderInputOutcome,
    createSessionProviderInputOutcomeNormalizer,
    projectSessionProviderInputRuntimeIssue,
    type SessionProviderInputOutcome,
} from '@happier-dev/agent-session-host/providerInputOutcome';
import { INPUT_STOPPED_BEFORE_READ, INPUT_STOPPED_DELIVERY_UNCERTAIN } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';

import { createCodexAppServerRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime';
import { createCodexNativeAppServerSessionRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/native';
import type { DisposableCodexAppServerClient } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/client';
import { createNativeAgentSessionOperations } from '../../registry/engineRegistry/nativeAgentSession';

it.each(['item completed', 'retained item', 'retained without steer', 'history unavailable', 'interrupt before steer reply'] as const)(
    'settles a stopped steer from Codex evidence (%s) and answers the next message', async evidence => {
        const sessionId = 'stop-session';
        const threadId = 'codex-thread';
        const handlers = new Map<string, (params: unknown) => void | Promise<void>>();
        const requests: string[] = [];
        const started = Promise.withResolvers<string>();
        const steered = Promise.withResolvers<string>();
        const interrupt = Promise.withResolvers<void>();
        const steerReply = Promise.withResolvers<{ turnId: string }>();
        const item = (clientUserMessageId: string) => ({
            type: 'userMessage', id: 'item-' + clientUserMessageId, clientId: clientUserMessageId,
            content: [{ type: 'text', text: clientUserMessageId }],
        });
        let turnNumber = 0;
        const client: DisposableCodexAppServerClient = {
            launchFeatures: { realtimeConversationAdvertised: false, nativeVersion: '0.162.1' },
            onNativeEvent: () => () => undefined,
            request: async (method, params) => {
                requests.push(method);
                if (method === 'thread/start') return { thread: { id: threadId } };
                if (method === 'turn/start') {
                    if (++turnNumber === 1) started.resolve(String((params as { clientUserMessageId: string }).clientUserMessageId));
                    return { turnId: 'native-' + turnNumber };
                }
                if (method === 'turn/steer') {
                    steered.resolve(String((params as { clientUserMessageId: string }).clientUserMessageId));
                    return steerReply.promise;
                }
                if (method === 'turn/interrupt') {
                    expect(params).toEqual({ threadId, turnId: 'native-1' });
                    interrupt.resolve();
                    return {};
                }
                if (method === 'thread/read') {
                    expect(params).toEqual({ threadId, includeTurns: true });
                    if (evidence === 'history unavailable') throw new Error('Retained thread unavailable');
                    const items = [item(await started.promise)];
                    if (evidence === 'retained item') items.push(item(await steered.promise));
                    return { thread: { id: threadId, turns: [{ id: 'native-1', status: 'interrupted', itemsView: 'full', items }] } };
                }
                if (method === 'account/read') return { account: null };
                if (method === 'account/rateLimits/read') return { rateLimits: null };
                throw new Error('Unexpected Codex method ' + method);
            },
            notify: async () => undefined,
            registerRequestHandler: () => () => undefined,
            registerNotificationHandler: (method, handler) => { handlers.set(method, handler); return () => handlers.delete(method); },
            onExit: () => () => undefined,
            dispose: async () => undefined,
        };
        const runtime = createCodexAppServerRuntime({ happierSessionId: sessionId, directory: '/tmp',
            host: { baseProcessEnv: {}, logger: { debug: vi.fn(), warn: vi.fn() }, createClient: async () => client } });
        const native = createCodexNativeAppServerSessionRuntime(runtime, sessionId);
        if (!native.cancel) throw new Error('Missing native cancellation');
        const host = createNativeAgentSessionOperations(native, sessionId,
            undefined, undefined, undefined, undefined, undefined, {
                context: { signal: new AbortController().signal } as AgentSessionRuntimeContext, cwd: '/tmp', connectedAccounts: [],
                capabilities: { open: ['create'], delivery: ['newTurn', 'steer'], cancel: true },
                cancellation: { declared: true, cancel: native.cancel }, configuration: { declared: false }, compaction: { capability: null },
            });
        const outcomes: SessionProviderInputOutcome[] = [];
        const unbind = bindSessionProviderInputOutcome({
            runtime: host, wakePendingMaterialization: () => undefined,
            observe: createSessionProviderInputOutcomeNormalizer({ getTarget: () => ({
                sessionId, hasPendingProviderInput: id => id === 'second',
                observeProviderInputSettlement: outcome => { outcomes.push(outcome); },
            }) }),
        });
        const events: AgentSessionRuntimeEvent[] = [];
        const unsubscribe = host.subscribeRuntimeEvents(event => events.push(event));
        const notify = async (method: string, params: object) => {
            const handler = handlers.get(method);
            if (!handler) throw new Error('Missing Codex handler ' + method);
            await handler({ threadId, ...params });
        };
        try {
            await host.sendTurnPrompt('first', { localId: 'first', turnId: 'host-1' });
            await notify('turn/started', { turn: { id: 'native-1', status: 'inProgress' } });
            await notify('item/agentMessage/delta', { turnId: 'native-1', itemId: 'reply-1', delta: 'First answer' });
            const steer = host.steerInFlightTurn('second', { localId: 'second' }).then(
                () => ({ status: 'settled' as const }),
                (error: unknown) => ({ status: 'rejected' as const, error }),
            );
            const second = await steered.promise;
            expect(second).toBe('second');
            if (evidence !== 'interrupt before steer reply') {
                steerReply.resolve({ turnId: 'native-1' });
                await steerReply.promise;
            }
            const stop = host.cancelTurnById('host-1');
            await interrupt.promise;
            if (evidence === 'item completed') {
                await notify('item/completed', { turnId: 'native-1', item: item(second) });
            }
            await notify('turn/completed', { turn: { id: 'native-1', status: 'interrupted', itemsView: 'notLoaded', items: [] } });
            const [steerResult] = await Promise.all([steer, stop]);
            if (evidence === 'interrupt before steer reply') steerReply.resolve({ turnId: 'native-1' });

            await host.sendTurnPrompt('third', { localId: 'third', turnId: 'host-3' });
            await notify('turn/started', { turn: { id: 'native-2', status: 'inProgress' } });
            await notify('item/agentMessage/delta', { turnId: 'native-2', itemId: 'reply-3', delta: 'Third answer' });
            await notify('turn/completed', { turn: { id: 'native-2', status: 'completed' } });
            expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', turnId: 'host-3', text: 'Third answer' }));
            expect(requests.filter(method => method.startsWith('turn/'))).toEqual(['turn/start', 'turn/steer', 'turn/interrupt', 'turn/start']);
            expect(outcomes).toHaveLength(1);
            const [outcome] = outcomes;
            if (!outcome) throw new Error('Missing steer outcome');
            if (evidence === 'item completed' || evidence === 'retained item') {
                expect(outcome).toMatchObject({ localId: second, kind: 'accepted' });
                expect(steerResult.status).toBe('settled');
            } else if (evidence === 'history unavailable') {
                expect(outcome).toMatchObject({ localId: second, kind: 'effect_may_have_occurred' });
                expect(projectSessionProviderInputRuntimeIssue(outcome, 1)).toMatchObject({ code: INPUT_STOPPED_DELIVERY_UNCERTAIN });
                expect(steerResult.status).toBe('settled');
            } else {
                expect(outcome).toMatchObject({
                    localId: second, kind: 'rejected_before_effect', retryable: false, diagnostic: { code: INPUT_STOPPED_BEFORE_READ },
                });
                expect(steerResult).toMatchObject({ status: 'rejected', error: {
                    rejection: { diagnostic: { code: INPUT_STOPPED_BEFORE_READ }, retryable: false },
                } });
            }
            expect(requests.filter(method => method === 'thread/read')).toHaveLength(evidence === 'item completed' ? 0 : 1);
        } finally {
            unbind();
            unsubscribe();
            await host.resetOrDisposeRuntime('runtime_recovery');
        }
    },
);
