import { describe, expect, it } from 'vitest';
import { createActionExecutor, ActionsSettingsV1Schema } from '@happier-dev/protocol/actions';
import { SIDE_CHAT_ACTION_IDS, isSideChatActionId } from '@happier-dev/protocol/actions/sideChatActionIds';

import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { useSessionComposerSeat } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { invokeSideChatAction, registerSideChatActionOwner } from './sideChatActionOwner';
import { createSideChatPresentation } from './sideChatPresentation';

describe('mounted Side Chat Actions', () => {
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
            presentation, isWindowPresented: () => true, open: target => presentation.openExisting(target, undefined, {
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
