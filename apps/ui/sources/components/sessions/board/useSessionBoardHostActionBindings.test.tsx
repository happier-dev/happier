import { act } from 'react-test-renderer';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createSessionAccessFixture, createSessionFixture, renderHook } from '@/dev/testkit';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { SessionSurfaceItemV1Schema } from '@happier-dev/protocol/sessions/board';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { RuntimeActionExecute } from '@happier-dev/protocol/actions/executor/types';
import { Modal } from '@/modal';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { storage } from '@/sync/domains/state/storage';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';

import { useSessionBoardHostActionBindings } from './useSessionBoardHostActionBindings';

describe('useSessionBoardHostActionBindings', () => {
    it('binds declared Actions to the exact reachable editable Session and presents typed refusal', async () => {
        retirePresentationNotice();
        storage.setState({ sessions: { 'session-a': createSessionFixture({ id: 'session-a', serverId: 'server-a' }) } });
        const execute = vi.fn(async () => ({ ok: false as const, errorCode: 'action_disabled', error: 'Disabled here' }));
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
        onTestFinished(() => alert.mockRestore());
        const hook = await renderHook(() => useSessionBoardHostActionBindings({
            serverId: 'server-a',
            sessionId: 'session-a',
            enabled: true,
            execute,
        }));

        const binding = hook.getCurrent()('item-a');
        expect(binding.enabled).toBe(true);
        await act(async () => {
            binding.invoke({ actionId: 'session.stop', input: { reason: 'done' } });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(execute).toHaveBeenCalledWith('session.stop', { reason: 'done' }, {
            serverId: 'server-a',
            defaultSessionId: 'session-a',
            surface: 'ui',
            agentAuthoredContent: true,
        });
        expect(alert).toHaveBeenCalledOnce();
        expect(alert.mock.calls[0]?.[1]).toMatch(/\S/);
        expect(readPresentationNotice()).toBeNull();
        await hook.unmount();
    });

    it('reports an empty Commit from a Board item', async () => {
        storage.setState({ sessions: { 'session-a': createSessionFixture({ id: 'session-a', serverId: 'server-a' }) } });
        const execute = vi.fn(async () => ({ ok: true as const, result: {
            success: false, errorCode: 'COMMIT_REQUIRED', error: 'No included changes to commit',
        } }));
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
        onTestFinished(() => alert.mockRestore());
        const hook = await renderHook(() => useSessionBoardHostActionBindings({
            serverId: 'server-a', sessionId: 'session-a', enabled: true, execute,
        }));
        await act(async () => {
            hook.getCurrent()('item-a').invoke({ actionId: 'scm.commit.create', input: { message: 'Save changes' } });
        });
        expect(alert).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/nothing to commit/i), expect.any(Array));
        await hook.unmount();
    });

    it('says which presses are on an item that another person wrote', async () => {
        storage.setState({ sessions: { 'session-a': createSessionFixture({ id: 'session-a', serverId: 'server-a' }) } });
        const execute = vi.fn(async (..._call: unknown[]) => ({ ok: true as const, result: null }));
        const guestItem = SessionSurfaceItemV1Schema.parse({ v: 1, title: 'Guest item', frame: 'card',
            fromAnotherPerson: true, height: { mode: 'auto', fallback: 'regular' },
            source: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Guest content' } } } });
        const hook = await renderHook(() => useSessionBoardHostActionBindings({ serverId: 'server-a', sessionId: 'session-a',
            enabled: true, execute, readItem: itemId => itemId === 'theirs'
                ? { itemId, revision: 'guest-revision', state: { kind: 'ready', item: guestItem } } : undefined }));
        for (const itemId of ['theirs', 'own']) {
            await act(async () => { hook.getCurrent()(itemId).invoke({ actionId: 'session.stop' }); });
            await vi.waitFor(() => expect(hook.getCurrent()(itemId).pending).toBe(false));
        }
        expect(execute.mock.calls.map(call => (call[2] as { contentFromAnotherPerson?: true }).contentFromAnotherPerson)).toEqual([true, undefined]);
        await hook.unmount();
    });

    it('keeps Actions disabled offline and maps transport failure to the Board offline notice', async () => {
        retirePresentationNotice();
        const offline = await renderHook(() => useSessionBoardHostActionBindings({
            serverId: 'server-a',
            sessionId: 'session-a',
            enabled: false,
            execute: vi.fn(),
        }));
        expect(offline.getCurrent()('item-a').enabled).toBe(false);
        await offline.unmount();

        const reachable = await renderHook(() => useSessionBoardHostActionBindings({
            serverId: 'server-a',
            sessionId: 'session-a',
            enabled: true,
            execute: vi.fn(async () => { throw new Error('offline'); }),
        }));
        await act(async () => {
            reachable.getCurrent()('item-a').invoke({ actionId: 'session.stop' });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(readPresentationNotice()).toMatchObject({ severity: 'error' });
        expect(readPresentationNotice()?.message).toBeTruthy();
        await reachable.unmount();
    });

    it('keeps action notice identity distinct for delimiter-colliding Session and item tuples', async () => {
        retirePresentationNotice();
        const execute = vi.fn(async () => { throw new Error('offline'); });
        const first = await renderHook(() => useSessionBoardHostActionBindings({
            serverId: 'home:a',
            sessionId: 'session',
            enabled: true,
            execute,
        }));
        const second = await renderHook(() => useSessionBoardHostActionBindings({
            serverId: 'home',
            sessionId: 'a:session',
            enabled: true,
            execute,
        }));

        await act(async () => {
            first.getCurrent()('item:one').invoke({ actionId: 'session.stop' });
            await Promise.resolve();
            await Promise.resolve();
        });
        const firstKey = readPresentationNotice()?.key;

        await act(async () => {
            second.getCurrent()('item:one').invoke({ actionId: 'session.stop' });
            await Promise.resolve();
            await Promise.resolve();
        });
        const secondKey = readPresentationNotice()?.key;

        expect(firstKey).toBe(JSON.stringify(['session-board-action', '["home:a","session"]', 'item:one', 'session.stop']));
        expect(secondKey).toBe(JSON.stringify(['session-board-action', '["home","a:session"]', 'item:one', 'session.stop']));
        expect(secondKey).not.toBe(firstKey);
        await first.unmount();
        await second.unmount();
    });

    // A Board in a Session someone else owns: the viewer's own policy for someone else's Session content decides,
    // as it does for that Session's HTML. The front door and executor are real; the browser runtime leaf and the
    // approvals store are the boundaries.
    describe('a Board in a Session someone else owns', () => {
        const input = { browserSessionId: 'mounted-session', viewId: 'mounted-view', kind: 'reload', commandId: 'board-reload' };
        const foreign = (mode: 'allowed' | 'ask_first' | 'off') => ActionsSettingsV1Schema.parse({ v: 1, actions: {},
            callerSurfacePolicies: { foreign_session_html: { 'browser.reload': mode } } });

        async function pressAs(level: 'owner' | 'edit', settings: ActionsSettingsV1) {
            retirePresentationNotice();
            storage.setState({ sessions: { 'board-session': createSessionFixture({ id: 'board-session', serverId: 'server-a', access: createSessionAccessFixture(level) }) } });
            const leaf = vi.fn<RuntimeActionExecute>(async () => ({ v: 1, status: 'dispatched', commandId: 'board-reload',
                adapterKind: 'localPreview', events: [] }));
            const approvals = vi.fn(async () => ({ artifactId: 'board-approval' }));
            const sheet = vi.fn(async () => true);
            const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({ readActionsSettings: () => settings,
                isApprovalExecutionOriginCurrent: async () => true, runtimeActionExecute: leaf, approvalsCreate: approvals,
                presentUserActionConfirmation: sheet }));
            const frontDoor = createFrontDoorActionExecute(executor);
            // The default executor stamps a signed-in Account's press with the authority its owner resolves.
            const execute: NonNullable<Parameters<typeof useSessionBoardHostActionBindings>[0]['execute']> = (actionId, actionInput, context) =>
                frontDoor(actionId, actionInput, { ...context, actionCaller: { kind: 'host' },
                    authority: resolveInvocationAuthority({ credential: 'account', surface: 'ui' }) });
            const hook = await renderHook(() => useSessionBoardHostActionBindings({ serverId: 'server-a', sessionId: 'board-session',
                enabled: true, execute }));
            await act(async () => { hook.getCurrent()('item').invoke({ actionId: 'browser.reload', input }); });
            await vi.waitFor(() => expect(hook.getCurrent()('item').pending).toBe(false));
            const said = alert.mock.calls.length;
            alert.mockRestore();
            await hook.unmount();
            return { ran: leaf.mock.calls.length, approvals: approvals.mock.calls.length, sheets: sheet.mock.calls.length, said };
        }

        it('runs the owner\'s own press as today', async () => {
            expect(await pressAs('owner', foreign('off'))).toMatchObject({ ran: 1, approvals: 0, sheets: 0, said: 0 });
        });

        it('does nothing for a viewer who has not turned it on', async () => {
            const viewer = await pressAs('edit', ActionsSettingsV1Schema.parse({ v: 1, actions: {} }));
            expect(viewer).toMatchObject({ ran: 0, approvals: 0, sheets: 0, said: 1 });
            expect(await pressAs('edit', foreign('off'))).toMatchObject({ ran: 0, approvals: 0, sheets: 0 });
        });

        it('asks a viewer who chose Ask first, once, through the approval flow', async () => {
            expect(await pressAs('edit', foreign('ask_first'))).toMatchObject({ ran: 0, approvals: 1, sheets: 0, said: 1 });
        });

        it('runs as the viewer for a viewer who allowed it', async () => {
            expect(await pressAs('edit', foreign('allowed'))).toMatchObject({ ran: 1, approvals: 0, sheets: 0, said: 0 });
        });

        // A press that names a plugin Action: that Action's own row decides, as the settings page saves it. The generic
        // `action.invoke` row decides only a press that names no plugin Action. The contributed runtime is the boundary.
        describe('a press that names a plugin Action', () => {
            const plugin = { pluginId: 'happier.channels', localId: 'binding/update-v1' };
            const qualified = formatQualifiedPluginActionId(plugin);
            const policies = (rows: Record<string, 'allowed' | 'ask_first' | 'off'>) => ActionsSettingsV1Schema.parse({ v: 1, actions: {},
                callerSurfacePolicies: { foreign_session_html: rows } });

            async function pressPluginAs(settings: ActionsSettingsV1) {
                retirePresentationNotice();
                storage.setState({ sessions: { 'board-session': createSessionFixture({ id: 'board-session', serverId: 'server-a', accessLevel: 'edit' }) } });
                const contributed = vi.fn(async () => ({ ok: true as const, result: { saved: true } }));
                const approvals = vi.fn(async () => ({ artifactId: 'board-approval' }));
                const sheet = vi.fn(async () => true);
                const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
                const executor = createActionExecutor(createActionExecutorBoundaryFixture({ readActionsSettings: () => settings,
                    isApprovalExecutionOriginCurrent: async () => true, invokeContributedAction: contributed, approvalsCreate: approvals,
                    presentUserActionConfirmation: sheet }));
                const frontDoor = createFrontDoorActionExecute(executor);
                const execute: NonNullable<Parameters<typeof useSessionBoardHostActionBindings>[0]['execute']> = (actionId, actionInput, context) =>
                    frontDoor(actionId, actionInput, { ...context, actionCaller: { kind: 'host' },
                        authority: resolveInvocationAuthority({ credential: 'account', surface: 'ui' }) });
                const hook = await renderHook(() => useSessionBoardHostActionBindings({ serverId: 'server-a', sessionId: 'board-session',
                    enabled: true, execute }));
                await act(async () => { hook.getCurrent()('item').invoke({ actionId: 'action.invoke',
                    input: { action: plugin, input: { bindingId: 'binding-1' } } }); });
                await vi.waitFor(() => expect(hook.getCurrent()('item').pending).toBe(false));
                const said = alert.mock.calls.length;
            alert.mockRestore();
                await hook.unmount();
                return { ran: contributed.mock.calls.length, approvals: approvals.mock.calls.length, sheets: sheet.mock.calls.length, said };
            }

            it('runs once for a viewer who allowed only that plugin Action', async () => {
                expect(await pressPluginAs(policies({ [qualified]: 'allowed' })))
                    .toMatchObject({ ran: 1, approvals: 0, sheets: 0, said: 0 });
            });

            it('keeps the default for that plugin Action when only the generic row is allowed', async () => {
                expect(await pressPluginAs(policies({ 'action.invoke': 'allowed' })))
                    .toMatchObject({ ran: 0, approvals: 0, sheets: 0, said: 1 });
            });

            it('does nothing for a viewer who allowed nothing', async () => {
                expect(await pressPluginAs(ActionsSettingsV1Schema.parse({ v: 1, actions: {} })))
                    .toMatchObject({ ran: 0, approvals: 0, sheets: 0, said: 1 });
            });
        });
    });
});
