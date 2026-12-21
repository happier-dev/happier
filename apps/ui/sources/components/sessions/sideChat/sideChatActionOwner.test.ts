import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createActionExecutor, ActionsSettingsV1Schema } from '@happier-dev/protocol/actions';
import { SIDE_CHAT_ACTION_IDS, isSideChatActionId } from '@happier-dev/protocol/actions/sideChatActionIds';

import { resolveBoundPluginSurfaceContext } from '@/components/plugins/surfaces/boundPluginSurfaceController';
import { createPluginSurfaceActionHostApi } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { useSessionComposerSeat } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createLazyDefaultActionExecutor } from '@/sync/ops/actions/lazyDefaultActionExecutor';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveExecutorActionsSettingsV1 } from '@/sync/domains/settings/actionsSettings';
import { loadBrowserDaemonRuntimeForTests } from '@/dev/testkit/harness/browserDaemonRuntime';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { createEmptyActionAutomationPortV1 } from '../../../../../../packages/protocol/src/actions/executor/actionAutomationAdmission.testkit';
import { createUiClientActionReverseHandler } from '@/sync/ops/actions/clientActionReverseDispatch';
import type { SideChatActionId } from '@happier-dev/protocol/actions/sideChatActionIds';
import {
    deriveSessionRecordAssociationKeyV1,
    SESSION_RECORD_HISTORY_PATH_V1,
    SessionRecordHistoryRequestV1Schema,
} from '@happier-dev/protocol/sessions/listing/recordHistory';
import { invokeSideChatAction, registerSideChatActionOwner } from './sideChatActionOwner';
import { createSideChatPresentation } from './sideChatPresentation';

// The Machine admits at the real Protocol front door before the App consumes
// the admitted reverse request. The reverse receiver intentionally does not
// make a second Action-policy decision.
async function createAgentSideChatEntry(serverId: string, accountId: string) {
    const { createClientActionReverseDispatcher } = await loadBrowserDaemonRuntimeForTests();
    const account = await captureLazyActionAccountContext(serverId);
    let settings: Awaited<ReturnType<typeof account.readSettings>>;
    try { settings = await account.readSettings(); } finally { account.dispose(); }
    const answer = createUiClientActionReverseHandler({ serverId, accountId, isCurrent: () => true });
    const signal = new AbortController().signal;
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        readActionsSettings: () => resolveExecutorActionsSettingsV1(settings),
        actionAutomations: createEmptyActionAutomationPortV1(accountId),
        clientActionExecute: createClientActionReverseDispatcher(() => ({
            hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
            callConnectedClientRpc: async (_method, request, options) => {
                options?.onIssued?.();
                return { ok: true, result: await answer(request, { signal }) };
            },
        })),
    }));
    const sessionId = 'side-chat-agent-session';
    return {
        execute: (...[actionId, input, context]: Parameters<typeof executor.execute>) => executor.execute(actionId, input, {
            ...context, defaultSessionId: sessionId,
            actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({
                requestRef: 'side-chat-agent-turn', requester: { serverId, accountId },
                persona: { serverId, sessionId }, origin: null,
            }),
        }),
    };
}

describe('mounted Side Chat Actions', () => {
    it('reads one Work history from the mounted plugin and preserves the foreign-Home outcome', async () => {
        const accountId = 'plugin-side-chat-account';
        const record = { kind: 'design-work', id: 'selected-work' };
        const latest = { sessionId: 'refinement-session', createdAt: 12 };
        const associationKey = deriveSessionRecordAssociationKeyV1({ accountId, record });
        const sockets = installDisconnectedServerSocketBoundary();
        const homes = await serveAccountHomes({
            homes: [
                { key: 'foreign', serverUrl: 'https://plugin-side-chat-foreign.test', accountId, currentAccount: true },
                { key: 'main', serverUrl: 'https://plugin-side-chat.test', accountId, currentAccount: true },
            ],
            route(request) {
                if (request.path !== SESSION_RECORD_HISTORY_PATH_V1) return undefined;
                const target = SessionRecordHistoryRequestV1Schema.parse(request.body);
                expect(target.associationKey).toBe(associationKey);
                return Response.json({ sessions: [latest], nextCursor: null });
            },
        }).catch(error => {
            sockets.dispose();
            throw error;
        });
        const serverId = homes.homes.main!.id;
        const lifetime = { scope: { serverId, accountId }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const presentation = createSideChatPresentation(serverId, true);
        const release = registerSideChatActionOwner({
            lifetime, presentation, isWindowPresented: () => true,
            open: async () => { throw new Error('Listing must not open a Side Chat'); },
            close: presentation.close,
        });
        try {
            const surfaceContext = resolveBoundPluginSurfaceContext({
                pluginId: 'com.acme.fixture',
                contributionId: 'work-list',
                surfaceId: 'work-list-mount',
                placement: 'appSurface',
                platform: 'web',
                accountLifetime: lifetime,
                interactionEnabled: true,
                daemonInteractionEnabled: false,
            });
            const app = createLazyDefaultActionExecutor();
            const mounted = createPluginSurfaceActionHostApi({
                surfaceContext,
                accountLifetime: lifetime,
                actionAccountLifetime: lifetime,
                callerBinding: {
                    pluginId: surfaceContext.pluginId,
                    contributionLocalId: surfaceContext.contributionId,
                    occurrenceId: 'side-chat-list-mount',
                },
                hostAction: { execute: app.execute, context: {
                    surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: accountId,
                } },
            });
            const read = (home: string) => mounted.handleRequest({
                version: 1, method: 'executeAction', requestId: `side-chats-${home}`, surface: surfaceContext,
                payload: { action: SIDE_CHAT_ACTION_IDS.list, input: { record, serverId: home } },
            });
            expect(await read(serverId)).toEqual({ status: 'ready', sessions: [{ ...latest, serverId }], nextCursor: null });
            expect(await read(homes.homes.foreign!.id)).toEqual({ status: 'unavailable' });
            const historyRequests = homes.httpRequests.filter(request => request.path === SESSION_RECORD_HISTORY_PATH_V1);
            expect(historyRequests.map(request => request.home)).toEqual(['main']);
        } finally {
            release();
            try { await homes.dispose(); } finally { sockets.dispose(); }
        }
    });

    it.each([
        { surface: 'ui', authority: 'present_user' },
        { surface: 'agent', authority: 'account_automation' },
    ] as const)('reads paged bodyless record history in the requested Home from $surface', async invoker => {
        const accountId = 'side-chat-action-account';
        const record = { kind: 'workflow' as const, id: 'my-workflow' };
        const first = { sessionId: 'side-chat-action-first', createdAt: 12 };
        const second = { sessionId: 'side-chat-action-second', createdAt: 10 };
        const associationKey = deriveSessionRecordAssociationKeyV1({ accountId, record });
        const sockets = installDisconnectedServerSocketBoundary();
        const homes = await serveAccountHomes({
            homes: [{ key: 'main', serverUrl: 'https://side-chat-actions.test', accountId, currentAccount: true }],
            route(request) {
                if (request.path !== SESSION_RECORD_HISTORY_PATH_V1) return undefined;
                const input = SessionRecordHistoryRequestV1Schema.parse(request.body);
                expect(input.associationKey).toBe(associationKey);
                return Response.json(input.cursor
                    ? { sessions: [second], nextCursor: null }
                    : { sessions: [first], nextCursor: first });
            },
        }).catch(error => {
            sockets.dispose();
            throw error;
        });
        const serverId = homes.homes.main!.id;
        const scope = { serverId, accountId };
        const presentation = createSideChatPresentation(serverId, true);
        const release = registerSideChatActionOwner({
            lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            presentation, isWindowPresented: () => true,
            open: () => { throw new Error('Listing history must not open a window'); },
            close: presentation.close,
        });
        const app = createLazyDefaultActionExecutor();
        const agent = await createAgentSideChatEntry(serverId, accountId);
        const execute = async (actionId: SideChatActionId, input: unknown) => invoker.surface === 'ui'
            ? app.execute(actionId, input, { ...invoker, serverId, expectedAccountId: accountId })
            : agent.execute(actionId, input, { ...invoker, serverId, runtimeAccountId: accountId });
        try {
            expect(await execute(SIDE_CHAT_ACTION_IDS.list, { serverId, record })).toMatchObject({
                ok: true, result: { status: 'ready', sessions: [{ ...first, serverId }], nextCursor: first },
            });
            expect(await execute(SIDE_CHAT_ACTION_IDS.list, { serverId, record, cursor: first })).toMatchObject({
                ok: true, result: { status: 'ready', sessions: [{ ...second, serverId }], nextCursor: null },
            });
            const otherHome = 'foreign-home';
            expect(await execute(SIDE_CHAT_ACTION_IDS.list, {
                serverId: otherHome, record,
            })).toMatchObject({ ok: true, result: { status: 'unavailable' } });
            expect(homes.httpRequests.filter(request => request.path === SESSION_RECORD_HISTORY_PATH_V1)).toHaveLength(2);
        } finally {
            release();
            try { await homes.dispose(); } finally { sockets.dispose(); }
        }
    });

    it('operates on one mounted Account’s active windows and stops on unmount', async () => {
        const scope = { serverId: 'home', accountId: 'account' };
        const first = { serverId: scope.serverId, sessionId: 'one' };
        const second = { serverId: scope.serverId, sessionId: 'two' };
        const presentation = createSideChatPresentation(scope.serverId, true, { recents: [], rects: {}, placement: 'floating' });
        const page = await renderHook(focused => useSessionComposerSeat(second, {
            placement: 'route', presented: focused, focused,
        }), { initialProps: false });
        const release = registerSideChatActionOwner({
            lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            presentation, isWindowPresented: () => true, openDraft: () => { throw new Error('Opened another Account’s draft'); },
            open: target => presentation.openExisting(target, undefined, {
                isCurrent: () => true, resolve: async () => target.sessionId === 'missing' ? 'not_found' : null,
                claim: async () => ({ status: 'applied' }),
            }), close: presentation.close,
        });
        const applied = { ok: true, result: { status: 'applied' } };
        const unavailable = { ok: true, result: { status: 'unavailable' } };
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
            appShellAction: ({ actionId, input, context }) => {
                if (!isSideChatActionId(actionId)) throw new Error('Unexpected app-shell Action');
                return Promise.resolve(invokeSideChatAction(actionId, input, context));
            },
        }));
        const context = { surface: 'agent', authority: 'account_automation', serverId: scope.serverId,
            runtimeAccountId: scope.accountId, bypassApprovals: true } as const;
        try {
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.open, {
                fresh: true, serverId: scope.serverId, record: { kind: 'workflowRun', id: 'foreign-run' },
            }, { ...context, runtimeAccountId: 'another' })).toEqual(unavailable);
            for (const target of [first, second]) {
                expect(await executor.execute(SIDE_CHAT_ACTION_IDS.open, { target }, context)).toEqual(applied);
                presentation.place(target.sessionId, 'floating');
            }
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.switch, { target: first, placement: 'docked' }, context)).toEqual(applied);
            expect(presentation.read().find(chat => chat.address.sessionId === first.sessionId)?.placement).toBe('docked');
            expect(presentation.readDevice().placement).toBe('floating');
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.switch, { target: first, minimize: true }, context)).toEqual(applied);
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.focus, { target: second }, context)).toEqual(applied);
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.focus, { target: first }, context)).toEqual(applied);
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.list, {}, context)).toEqual({ ok: true, result: {
                status: 'ready', chats: [{ target: second, collapsed: false, bodyVisible: true, focused: false }, { target: first, collapsed: true, bodyVisible: false, focused: true }],
            } });
            await page.rerender(true);
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.list, {}, context)).toMatchObject({ ok: true, result: {
                chats: [{ target: second, collapsed: false, bodyVisible: false }, { target: first, collapsed: true, bodyVisible: false }],
            } });
            await page.rerender(false);
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.list, {}, context)).toMatchObject({ ok: true, result: {
                chats: [{ target: second, collapsed: false, bodyVisible: true }, { target: first, collapsed: true, bodyVisible: false }],
            } });
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.open, {
                target: { serverId: scope.serverId, sessionId: 'missing' },
            }, context)).toEqual({ ok: true, result: { status: 'unavailable', reason: 'not_found' } });
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.switch, { target: first }, context)).toEqual(applied);
            expect(presentation.read().at(-1)?.collapsed).toBe(false);
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.close, { target: second }, context)).toEqual(applied);
            expect(presentation.read().map(chat => chat.address)).toEqual([first]);
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.list, {}, { ...context, runtimeAccountId: 'another' })).toEqual(unavailable);
            expect(await executor.execute(SIDE_CHAT_ACTION_IDS.open, { target: { ...second, serverId: 'another' } }, context)).toEqual(unavailable);
        } finally {
            release();
            await page.unmount();
        }
        expect(await executor.execute(SIDE_CHAT_ACTION_IDS.list, {}, context)).toEqual(unavailable);
    });

    it('propagates abort and returns schema-valid unavailable when ui.side_chat.switch cannot apply', async () => {
        const scope = { serverId: 'home', accountId: 'account' };
        const target = { serverId: scope.serverId, sessionId: 'one' };
        const presentation = createSideChatPresentation(scope.serverId, true);
        presentation.open(target);

        let receivedIsCurrent: (() => boolean) | undefined;
        const release = registerSideChatActionOwner({
            lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            presentation,
            isWindowPresented: () => true,
            open: async (_target, _recordRef, isCurrent) => {
                receivedIsCurrent = isCurrent;
                return { status: 'unavailable', reason: 'side_chat_scope_retired' };
            },
            close: presentation.close,
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
            appShellAction: ({ actionId, input, context }) => {
                if (!isSideChatActionId(actionId)) throw new Error('Unexpected app-shell Action');
                return Promise.resolve(invokeSideChatAction(actionId, input, context));
            },
        }));
        const controller = new AbortController();
        try {
            const outcome = await executor.execute(
                SIDE_CHAT_ACTION_IDS.switch,
                { target },
                {
                    surface: 'agent',
                    authority: 'account_automation',
                    serverId: scope.serverId,
                    runtimeAccountId: scope.accountId,
                    bypassApprovals: true,
                    signal: controller.signal,
                },
            );
            expect(receivedIsCurrent).toBeTypeOf('function');
            expect(receivedIsCurrent?.()).toBe(true);
            controller.abort();
            expect(receivedIsCurrent?.()).toBe(false);
            expect(outcome).toEqual({ ok: true, result: { status: 'unavailable', reason: 'side_chat_scope_retired' } });
        } finally {
            release();
        }
    });

    it('AUDIT-W7B-BR: opens a fresh Side Chat draft when ui.side_chat.open receives fresh: true instead of reusing an existing session chat', async () => {
        const scope = { serverId: 'home', accountId: 'account' };
        const existingTarget = { serverId: scope.serverId, sessionId: 'existing-session' };
        const presentation = createSideChatPresentation(scope.serverId, true);
        presentation.open(existingTarget);

        const openedDrafts: Array<Readonly<{ draftId: string; prompt?: string }>> = [];
        const existingOpenCalls: string[] = [];
        const release = registerSideChatActionOwner({
            lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            presentation,
            isWindowPresented: () => true,
            open: async (target) => {
                existingOpenCalls.push(target.sessionId);
                return { status: 'applied' };
            },
            openDraft: (options) => {
                openedDrafts.push(options);
                return true;
            },
            close: presentation.close,
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
            appShellAction: ({ actionId, input, context }) => {
                if (!isSideChatActionId(actionId)) throw new Error('Unexpected app-shell Action');
                return Promise.resolve(invokeSideChatAction(actionId, input, context));
            },
        }));
        const context = {
            surface: 'agent',
            authority: 'account_automation',
            serverId: scope.serverId,
            runtimeAccountId: scope.accountId,
            bypassApprovals: true,
        } as const;
        try {
            const firstOutcome = await executor.execute(
                SIDE_CHAT_ACTION_IDS.open,
                { fresh: true, prompt: 'Captured page summary' },
                context,
            );
            const secondOutcome = await executor.execute(
                SIDE_CHAT_ACTION_IDS.open,
                { fresh: true, prompt: 'Second captured page summary' },
                context,
            );
            expect(firstOutcome).toEqual({ ok: true, result: { status: 'applied' } });
            expect(secondOutcome).toEqual({ ok: true, result: { status: 'applied' } });
            expect(openedDrafts).toHaveLength(2);
            expect(openedDrafts[0]?.prompt).toBe('Captured page summary');
            expect(openedDrafts[1]?.prompt).toBe('Second captured page summary');
            expect(openedDrafts[0]?.draftId).toEqual(expect.any(String));
            expect(openedDrafts[1]?.draftId).toEqual(expect.any(String));
            expect(openedDrafts[0]?.draftId.length).toBeGreaterThan(0);
            expect(openedDrafts[1]?.draftId.length).toBeGreaterThan(0);
            expect(openedDrafts[0]?.draftId).not.toBe(openedDrafts[1]?.draftId);
            expect(existingOpenCalls).toEqual([]);
        } finally {
            release();
        }
    });
});
