import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { RuntimeActionExecute } from '@happier-dev/protocol/actions/executor/types';
import { BrowserOpenViewCommandV1Schema, type BrowserDaemonViewV1 } from '@happier-dev/protocol/browser/control/v1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import { expect, it, vi } from 'vitest';

import { requestWorkspaceBrowserOpen } from '@/components/browser/surfaces/openBrowserTargetInWorkspace';
import { createBrowserWorkspaceOpeningFixture } from '@/dev/testkit/fixtures/browserWorkspaceOpening';
import { createBrowserRuntimeActionExecutor } from '@/sync/domains/browser/actions/runtimeActionExecutor';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { openPageEditor, takePageEditorRequest } from './openPageEditor';

const request = {
    projectSourceId: 'site', environmentId: 'production', address: 'https://site.test/shop',
    event: { key: 'purchased', name: 'Purchase' }, from: { key: 'shop-layout', versionId: 'a' },
} as const;
const openedView = { browserSessionId: 'managed-browser', viewId: 'shop-view' };
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpc,
}));

function accountLifetime(accountId: string): ServerAccountScopeLifetime {
    return { scope: { serverId: 'home', accountId }, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) };
}

it('hands the request only to the exact managed view returned by the workspace opener', async () => {
    const lifetime = accountLifetime('requester');
    const opened = await openPageEditor(request, {
        lifetime,
        open: async (target: BrowserViewTargetV1, options): Promise<ActionExecuteResult> => {
            expect(target).toMatchObject({ kind: 'externalUrl', url: request.address });
            expect(options.engineOverride).toBe('managed');
            options.onOpened(openedView);
            return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched',
                adapterKind: 'chromiumSidecar', events: [], outcome: 'workspaceTab' } };
        },
    });

    expect(opened).toEqual({ kind: 'ok' });
    expect(takePageEditorRequest(accountLifetime('someone-else'), openedView)).toBeNull();
    expect(takePageEditorRequest(lifetime, { ...openedView, viewId: 'another-tab' })).toBeNull();
    expect(takePageEditorRequest(lifetime, openedView)).toEqual(request);
    expect(takePageEditorRequest(lifetime, openedView)).toBeNull();
});

it('leaves a refused workspace open without an editor request and carries the refusal', async () => {
    const lifetime = accountLifetime('requester');
    const failure = { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' } as const;
    await expect(openPageEditor(request, { lifetime, open: async () => failure }))
        .resolves.toEqual({ kind: 'refused', failure });
    expect(takePageEditorRequest(lifetime, openedView)).toBeNull();
});

it('opens an isolated managed draft with live answers from the same view that reloads it', async () => {
    const lifetime = accountLifetime('requester');
    const change = { projectSourceId: request.projectSourceId, environmentId: request.environmentId, address: request.address };
    const installed = new Set<string>();
    const views: BrowserDaemonViewV1[] = [];
    machineRpc.mockImplementation(async ({ payload }) => ({
        protocolVersion: 1, views: views.filter(view => view.browserSessionId === payload.browserSessionId),
    }));
    const executeOnMachine: RuntimeActionExecute = async ({ actionId, input }) => {
        if (actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set) {
            const registration = input as { browserSessionId: string; liveAnswers: boolean; rules: { services: unknown[] } };
            expect(registration.liveAnswers).toBe(true);
            expect(registration.rules.services[0]).toMatchObject({ origins: ['https://site.test'], unanswered: 'pass' });
            installed.add(registration.browserSessionId);
            return { ok: true, changed: true };
        }
        if (actionId === 'browser.view.open') {
            const command = BrowserOpenViewCommandV1Schema.parse(input);
            if (!installed.has(command.browserSessionId)) return { ok: false, errorCode: 'rules_missing', error: 'rules_missing' };
            const sourceId = 'shop-stream';
            views.push({ browserSessionId: command.browserSessionId, viewId: command.viewId, sourceId, target: command.target,
                platform: 'web', adapterKind: 'chromiumSidecar', events: [], captureSource: {
                    v: 1, sourceId, sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
                    inputMode: 'shared', sidebands: [], health: { status: 'available' },
                } });
            return { v: 1, commandId: command.commandId, status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] };
        }
        if (actionId === 'browser.reload') {
            expect(input).toMatchObject({ browserSessionId: views[0]?.browserSessionId, viewId: views[0]?.viewId });
            return { status: 'dispatched' };
        }
        throw new Error('Unexpected Machine action: ' + actionId);
    };
    const openDetailsTab = vi.fn();
    const browser = createBrowserWorkspaceOpeningFixture({
        accountLifetime: lifetime, scope: 'sessionDetails', platform: 'web', openDetailsTab,
        localServiceAddressScope: { machineId: 'machine_1', sessionId: 'existing-session' },
        browserFeatureDecision: { featureId: 'browser', state: 'enabled', blockedBy: null, blockerCode: 'none',
            diagnostics: [], evaluatedAt: 1, scope: { scopeKind: 'runtime' } },
    }, { runtimeActionExecute: createBrowserRuntimeActionExecutor({ executeOnMachine }) });
    try {
        await expect(openPageEditor(change, {
            lifetime,
            open: (target, options) => requestWorkspaceBrowserOpen({
                scopeId: 'workspace_1', accountLifetime: lifetime, target, ...options,
                actionExecute: (actionId, input, context) => browser.executor.execute(actionId, input, { ...context, ...browser.context }),
            }),
        })).resolves.toEqual({ kind: 'ok' });
        expect(views).toHaveLength(1);
        expect(views[0]!.browserSessionId).not.toBe('existing-session');
        expect(openDetailsTab).toHaveBeenCalledOnce();
        const delivered = takePageEditorRequest(lifetime, views[0]!);
        expect(delivered).toMatchObject(change);
        await expect(delivered?.deliveryControl?.reload?.()).resolves.toEqual({ status: 'dispatched' });
        machineRpc.mockResolvedValueOnce({ ok: true, pngBase64: 'iVBORw0KGgo=', title: null });
        await expect(delivered?.deliveryControl?.capturePagePicture?.(change.address, new AbortController().signal))
            .resolves.toEqual('data:image/png;base64,iVBORw0KGgo=');
        expect(machineRpc).toHaveBeenLastCalledWith(expect.objectContaining({
            method: RPC_METHODS.DAEMON_BROWSER_PAGE_PICTURE, machineId: 'machine_1',
            serverId: 'home', accountId: 'requester', payload: { url: change.address },
        }));
    } finally {
        browser.dispose();
        machineRpc.mockReset();
    }
});
