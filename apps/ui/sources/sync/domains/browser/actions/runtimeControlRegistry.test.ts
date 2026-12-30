import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultRuntimeActionExecutor } from '@/sync/ops/actions/defaultRuntimeActionExecutor';
import { openExternalUrl } from '@/utils/url/openExternalUrl';
import type { BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import { dispatchBrowserControlCommand } from '../control/commands';
import { createBrowserControlState } from '../control/reducer';
import {
    clearBrowserRuntimeControlRegistryForTests,
    readRegisteredBrowserRuntimeControlAdapter,
    registerBrowserRuntimeControlAdapter,
} from './runtimeControlRegistry';

function mountedView(viewId: string, target: BrowserViewTargetV1 = { kind: 'localServicePreview', targetId: viewId, sessionId: 'session', machineId: 'machine' }) {
    let state = dispatchBrowserControlCommand(createBrowserControlState(), {
        kind: 'openView', commandId: `open:${viewId}`, browserSessionId: 'session', viewId,
        target,
        platform: 'web', currentUrl: `https://${viewId}.example.test/`, focus: true,
    }).state;
    return {
        readState: () => state,
        applyDispatchResult: (result: ReturnType<typeof dispatchBrowserControlCommand>) => { state = result.state; },
    };
}

// Opening a page in the person's own browser is the platform boundary.
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: vi.fn(async () => true) }));

describe('mounted Browser runtime control routing', () => {
    afterEach(clearBrowserRuntimeControlRegistryForTests);

    it('answers a page call only for the Account whose Browser shows that page', async () => {
        const evaluated = vi.fn();
        const accounts = ['alice', 'bob'].map(accountId => {
            const lifetime = { scope: { serverId: 'home', accountId }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
            const page = mountedView(`${accountId}-page`, { kind: 'externalUrl', targetId: `${accountId}-site`, url: `https://${accountId}.example.test/`,
                display: { title: accountId, addressLabel: `${accountId}.example.test` } });
            registerBrowserRuntimeControlAdapter({ browserSessionId: 'session', control: { ...page, accountLifetime: lifetime },
                diagnostics: { execute: async () => { evaluated(accountId); return { ok: true, page: accountId }; } } });
            return accountId;
        });
        const execute = createDefaultRuntimeActionExecutor({});
        const call = (accountId: string | undefined, page: string, actionId: 'browser.diagnostics.eval' | 'browser.view.openExternal') => execute({ actionId,
            input: actionId === 'browser.view.openExternal' ? { commandId: 'open', browserSessionId: 'session', viewId: `${page}-page` }
                : { v: 1, evalRequestId: 'eval', browserSessionId: 'session', viewId: `${page}-page`, navigationGeneration: 0,
                    tier: 'injectedPage', expression: 'document.title', objectGroupId: 'group', diagnosticsInteractionEnabled: true },
            context: { surface: 'ui', authority: 'present_user', serverId: 'home', ...(accountId ? { runtimeAccountId: accountId } : {}) } });
        expect(accounts).toHaveLength(2);
        for (const actionId of ['browser.diagnostics.eval', 'browser.view.openExternal'] as const) {
            expect.soft(await call('bob', 'alice', actionId)).toMatchObject({ ok: false, errorCode: 'runtime_action_disabled' });
        }
        expect(await call(undefined, 'alice', 'browser.diagnostics.eval')).toMatchObject({ ok: false });
        expect(evaluated).not.toHaveBeenCalled();
        expect(openExternalUrl).not.toHaveBeenCalled();
        expect(await call('alice', 'alice', 'browser.diagnostics.eval')).toEqual({ ok: true, page: 'alice' });
        expect(await call('alice', 'alice', 'browser.view.openExternal')).toMatchObject({ status: 'dispatched' });
    });

    it('keeps two mounted views of one Session independently reachable through their owning adapters', () => {
        const first = mountedView('first');
        const second = mountedView('second');
        const closeFirst = registerBrowserRuntimeControlAdapter({ browserSessionId: 'session', control: first });
        const closeSecond = registerBrowserRuntimeControlAdapter({ browserSessionId: 'session', control: second });
        const command = { kind: 'reload', commandId: 'reload-first', browserSessionId: 'session', viewId: 'first' } as const;
        const owner = readRegisteredBrowserRuntimeControlAdapter('session', command.viewId);
        const state = owner?.readState();
        expect(state?.viewsById.first).toBeDefined();
        if (owner && state) owner.applyDispatchResult(dispatchBrowserControlCommand(state, command));
        expect(first.readState().viewsById.first?.navigationGeneration).toBe(1);
        expect(second.readState().viewsById.second?.navigationGeneration).toBe(0);
        closeFirst();
        expect(readRegisteredBrowserRuntimeControlAdapter('session', 'second')?.readState()?.viewsById.second).toBeDefined();
        closeSecond();
        expect(readRegisteredBrowserRuntimeControlAdapter('session', 'second')).toBeNull();
    });
});
