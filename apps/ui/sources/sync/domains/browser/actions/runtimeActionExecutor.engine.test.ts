import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { applyBrowserControlEvent, createBrowserControlState } from '../control';
import { buildBrowserAdapterCapabilities } from '../adapters/capabilities';
import { BrowserTargetPolicyDecisionV1Schema } from '@happier-dev/protocol/browser/policy/v1';
import { createBrowserRuntimeActionExecutor } from './runtimeActionExecutor';
import type { RuntimeActionExecute, RuntimeActionExecuteArgs } from '@happier-dev/protocol/actions/executor/types';

describe('portable Browser engine choice', () => {
    it('switches a mounted standalone page to the admitted Machine and keeps its Browser identity', async () => {
        const target = { kind: 'externalUrl', targetId: 'project-page', url: 'https://example.com/' } as const;
        const browserSessionId = 'project-browser';
        const viewId = 'project-page';
        const state = applyBrowserControlEvent(createBrowserControlState(), {
            kind: 'viewOpened', eventId: 'embedded-view', browserSessionId, viewId, target,
            platform: 'web', currentUrl: target.url, adapterKind: 'externalUrl', engineKind: 'webIframe', occurredAt: 1,
            adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'externalUrl',
                supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['webIframe'] }),
        });
        const executeOnMachine = vi.fn<RuntimeActionExecute>(async ({ input }) => ({
            v: 1, commandId: (input as { commandId: string }).commandId, status: 'dispatched',
            adapterKind: 'chromiumSidecar', events: [],
        }));
        const execute = createActionExecutor(createActionExecutorBoundaryFixture({
            runtimeActionExecute: createBrowserRuntimeActionExecutor({
                control: {
                    readState: () => state,
                    applyDispatchResult: () => {},
                    readDispatchOptions: () => ({ targetPolicyDecision: BrowserTargetPolicyDecisionV1Schema.parse({
                        targetKind: 'externalUrl', state: 'allowed',
                    }) }),
                },
                executeOnMachine,
            }),
        }));
        const result = await execute.execute('browser.view.open', { kind: 'openView', commandId: 'standalone-switch',
            browserSessionId, viewId, target, platform: 'web', engineOverride: 'managed' }, {
            surface: 'ui', authority: 'present_user', bypassApprovals: true,
            externalActionTarget: { kind: 'machine', machineId: 'project-machine' },
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'dispatched', adapterKind: 'chromiumSidecar' } });
        expect(executeOnMachine).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            actionId: 'browser.view.open',
            input: expect.objectContaining({ browserSessionId, viewId, engineOverride: 'managed' }),
            context: expect.objectContaining({ externalActionTarget: { kind: 'machine', machineId: 'project-machine' } }),
        }));
        expect(executeOnMachine.mock.calls[0]?.[0].context.defaultSessionId).toBeFalsy();
    });

    it.each(['agent', 'mcp', 'plugin', 'ui'] as const)('honors the %s typed engine choice through Action admission', async surface => {
        let state = createBrowserControlState();
        const machine = vi.fn(async (_args: RuntimeActionExecuteArgs) => ({ v: 1, commandId: 'switch-managed', status: 'dispatched',
            adapterKind: 'chromiumSidecar', events: [] }));
        const execute = createActionExecutor(createActionExecutorBoundaryFixture({
            runtimeActionExecute: createBrowserRuntimeActionExecutor({
                control: {
                    readState: () => state,
                    applyDispatchResult: result => { state = result.state; },
                    readDispatchOptions: () => ({ targetPolicyDecision: BrowserTargetPolicyDecisionV1Schema.parse({
                        targetKind: 'externalUrl', state: 'allowed',
                    }) }),
                },
                executeOnMachine: machine,
            }),
        }));
        const command = { kind: 'openView', commandId: 'switch-managed', browserSessionId: 'local-browser',
            viewId: 'page', platform: 'ios', target: { kind: 'externalUrl', targetId: 'site', url: 'https://example.com/' } } as const;
        const context = { surface, authority: 'account_automation', bypassApprovals: true,
            defaultSessionId: 'machine-session', externalActionTarget: { kind: 'machine', machineId: 'machine' },
            ...(surface === 'plugin' ? { actionCaller: { kind: 'plugin', pluginId: 'com.acme.browser',
                contributionLocalId: 'engine-choice', sourceCustody: { kind: 'development', registeredRootId: 'browser-fixture' } } } as const : {}),
        } as const;
        const admitted = await execute.execute('browser.view.open', { ...command, engineOverride: 'managed' }, context);
        expect(admitted, JSON.stringify(admitted))
            .toMatchObject({ ok: true, result: { status: 'dispatched', adapterKind: 'chromiumSidecar' } });
        expect(machine.mock.calls[0]?.[0]).toMatchObject({ input: { engineOverride: 'managed', browserSessionId: 'machine-session' } });
        machine.mockClear();
        expect(await execute.execute('browser.view.open', { ...command, commandId: 'switch-embedded', engineOverride: 'embedded' }, context))
            .toMatchObject({ ok: true, result: { status: 'dispatched', adapterKind: 'externalUrl' } });
        expect(state.viewsById.page).toMatchObject({ engineKind: 'nativeWebView' });
        expect(machine).not.toHaveBeenCalled();
    });

    it('routes a new Machine view to the Machine when the Session already has a mounted registry', async () => {
        let state = createBrowserControlState();
        const machine = vi.fn(async (_args: RuntimeActionExecuteArgs) => ({ v: 1, commandId: 'new-managed',
            status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] }));
        const execute = createActionExecutor(createActionExecutorBoundaryFixture({
            runtimeActionExecute: createBrowserRuntimeActionExecutor({
                resolveControl: () => ({ readState: () => state,
                    applyDispatchResult: result => { state = result.state; } }),
                executeOnMachine: machine,
            }),
        }));
        const result = await execute.execute('browser.view.open', {
            kind: 'openView', commandId: 'new-managed', browserSessionId: 'local-browser', viewId: 'new-page',
            platform: 'ios', target: { kind: 'externalUrl', targetId: 'site', url: 'https://example.com/' },
        }, { surface: 'agent', authority: 'account_automation', bypassApprovals: true,
            externalActionTarget: { kind: 'machine', machineId: 'machine' } });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true,
            result: { status: 'dispatched', adapterKind: 'chromiumSidecar' } });
        expect(state.viewsById).toEqual({});
    });

    it('carries an explicit user Browser open through a mounted viewer to daemon admission', async () => {
        const state = createBrowserControlState();
        const machine = vi.fn(async (_args: RuntimeActionExecuteArgs) => ({ v: 1, commandId: 'user-browser', status: 'failed',
            adapterKind: 'userBrowserExtension', error: { code: 'permission_denied', message: 'User browser disabled by policy' } }));
        const execute = createActionExecutor(createActionExecutorBoundaryFixture({
            runtimeActionExecute: createBrowserRuntimeActionExecutor({
                control: { readState: () => state, applyDispatchResult: () => {} },
                executeOnMachine: machine,
            }),
        }));
        expect(await execute.execute('browser.view.open', {
            kind: 'openView', commandId: 'user-browser', browserSessionId: 'machine-session', viewId: 'page',
            platform: 'web', engineOverride: 'userBrowser',
            target: { kind: 'externalUrl', targetId: 'site', url: 'https://example.com/' },
        }, { surface: 'ui', authority: 'present_user', bypassApprovals: true,
            defaultSessionId: 'machine-session', externalActionTarget: { kind: 'machine', machineId: 'machine' } }))
            .toMatchObject({ ok: false, errorCode: 'permission_denied' });
        expect(machine.mock.calls[0]?.[0]).toMatchObject({ input: { engineOverride: 'userBrowser', browserSessionId: 'machine-session' } });
    });

    it('keeps an explicit managed refusal visible instead of opening embedded', async () => {
        let state = createBrowserControlState();
        const execute = createActionExecutor(createActionExecutorBoundaryFixture({
            runtimeActionExecute: createBrowserRuntimeActionExecutor({
                control: {
                    readState: () => state,
                    applyDispatchResult: result => { state = result.state; },
                    readDispatchOptions: () => ({ targetPolicyDecision: BrowserTargetPolicyDecisionV1Schema.parse({
                        targetKind: 'externalUrl', state: 'allowed',
                    }) }),
                },
                executeOnMachine: async () => ({ v: 1, commandId: 'managed-refused', status: 'failed',
                    error: { code: 'adapter_unavailable', message: 'Managed browser unavailable' } }),
            }),
        }));
        expect(await execute.execute('browser.view.open', {
            kind: 'openView', commandId: 'managed-refused', browserSessionId: 'local-browser', viewId: 'page',
            platform: 'ios', engineOverride: 'managed',
            target: { kind: 'externalUrl', targetId: 'site', url: 'https://example.com/' },
        }, { surface: 'agent', authority: 'account_automation', bypassApprovals: true,
            defaultSessionId: 'machine-session', externalActionTarget: { kind: 'machine', machineId: 'machine' } }))
            .toMatchObject({ ok: false, errorCode: 'adapter_unavailable' });
        expect(state.viewsById).toEqual({});
    });

    it.each(['openView', 'setTarget'] as const)('switches an existing managed view to embedded through %s in the registered viewer', async kind => {
        let state = applyBrowserControlEvent(createBrowserControlState(), {
            kind: 'viewOpened', eventId: 'managed-view', browserSessionId: 'local-browser', viewId: 'page',
            platform: 'ios', target: { kind: 'externalUrl', targetId: 'site', url: 'https://example.com/' },
            currentUrl: 'https://example.com/', adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface',
            adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'chromiumSidecar',
                supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'] }), occurredAt: 1,
        });
        const machine = vi.fn(async (_args: RuntimeActionExecuteArgs) => ({ ok: false, errorCode: 'browser_control_unavailable' }));
        const execute = createActionExecutor(createActionExecutorBoundaryFixture({
            runtimeActionExecute: createBrowserRuntimeActionExecutor({
                resolveControl: () => ({
                    readState: () => state,
                    applyDispatchResult: result => { state = result.state; },
                    readDispatchOptions: () => ({ targetPolicyDecision: BrowserTargetPolicyDecisionV1Schema.parse({
                        targetKind: 'externalUrl', state: 'allowed',
                    }) }),
                }),
                executeOnMachine: machine,
            }),
        }));
        const switched = await execute.execute(kind === 'openView' ? 'browser.view.open' : 'browser.target.set', {
            kind, commandId: 'registered-embedded', browserSessionId: 'local-browser', viewId: 'page',
            ...(kind === 'openView' ? { platform: 'ios' } : {}), engineOverride: 'embedded',
            target: { kind: 'externalUrl', targetId: 'site', url: 'https://example.com/' },
        }, { surface: 'agent', authority: 'account_automation', bypassApprovals: true,
            externalActionTarget: { kind: 'machine', machineId: 'machine' } });
        expect(switched, JSON.stringify(switched))
            .toMatchObject({ ok: true, result: { status: 'dispatched', adapterKind: 'externalUrl' } });
        expect(state.viewsById.page).toMatchObject({ engineKind: 'nativeWebView' });
        expect(machine).not.toHaveBeenCalled();
    });
});
