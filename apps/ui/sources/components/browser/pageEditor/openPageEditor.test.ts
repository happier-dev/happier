import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { RuntimeActionExecute } from '@happier-dev/protocol/actions/executor/types';
import { BrowserOpenViewCommandV1Schema, type BrowserDaemonViewV1 } from '@happier-dev/protocol/browser/control/v1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserRequestRulesV1Schema } from '@happier-dev/protocol/browser/requestRules/v1';
import type { BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import { expect, it, vi } from 'vitest';

import { requestWorkspaceBrowserOpen } from '@/components/browser/surfaces/openBrowserTargetInWorkspace';
import { createBrowserWorkspaceOpeningFixture } from '@/dev/testkit/fixtures/browserWorkspaceOpening';
import { createBrowserRuntimeActionExecutor } from '@/sync/domains/browser/actions/runtimeActionExecutor';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { createBrowserRequestRulesOwner } from '../../../../../cli/src/daemon/browser/sidecar/requestRulesOwner';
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

it('reopens an isolated managed draft after a restart and delivers new answers to the recovered view', async () => {
    const lifetime = accountLifetime('requester');
    const change = { projectSourceId: request.projectSourceId, environmentId: request.environmentId, address: request.address };
    const views: BrowserDaemonViewV1[] = [];
    const makeRules = () => createBrowserRequestRulesOwner({
        isOpen: id => views.some(view => view.browserSessionId === id),
        stop: async () => { views.length = 0; },
    });
    let installed = makeRules();
    const changes = ['Before restart', 'After restart'];
    const reloads: string[] = [];
    machineRpc.mockImplementation(async ({ payload }) => ({
        protocolVersion: 1, views: views.filter(view => view.browserSessionId === payload.browserSessionId),
    }));
    const executeOnMachine: RuntimeActionExecute = async ({ actionId, input }) => {
        if (actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set) {
            const registration = input as { browserSessionId: string; liveAnswers: boolean; rules: unknown };
            const rules = BrowserRequestRulesV1Schema.parse(registration.rules);
            expect(rules.services[0]).toMatchObject({ origins: ['https://site.test'], unanswered: 'pass' });
            return installed.set(registration.browserSessionId, rules, {
                liveAnswers: registration.liveAnswers, readRecording: async () => { throw new Error('Live answers have no recording'); },
            });
        }
        if (actionId === 'browser.view.open') {
            const command = BrowserOpenViewCommandV1Schema.parse(input);
            if (!installed.forBrowser(command.browserSessionId)) return { ok: false, errorCode: 'rules_missing', error: 'rules_missing' };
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
            const answer = installed.forBrowser(views[0]!.browserSessionId)?.answerRequest({ method: 'GET', address: change.address });
            expect(answer).toMatchObject({ kind: 'answer', answer: { status: 200, body: { encoding: 'utf8', data: changes[reloads.length] } } });
            reloads.push(changes[reloads.length]!);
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
        const rulesFor = (text: string) => BrowserRequestRulesV1Schema.parse({ v: 1, services: [{
            id: 'page-editor', name: 'Page editor', origins: ['https://site.test'], mode: 'answers', unanswered: 'pass',
            answers: [{ method: 'GET', path: '/shop', status: 200, headers: {}, body: { encoding: 'utf8', data: text } }],
        }] });
        await expect(delivered?.deliveryControl?.setLiveRequestRules?.(rulesFor(changes[0]!)))
            .resolves.toMatchObject({ ok: true, changed: true });
        await expect(delivered?.deliveryControl?.reload?.()).resolves.toEqual({ status: 'dispatched' });

        const previous = views.pop()!;
        installed = makeRules();
        // The person had walked on to another page of the site before the computer stopped.
        await expect(delivered?.deliveryControl?.reopenPage?.('https://site.test/signup')).resolves.toEqual({ kind: 'ok' });
        expect(views).toHaveLength(1);
        expect(views[0]!.target).toMatchObject({ url: 'https://site.test/signup' });
        expect(views[0]).toMatchObject({ browserSessionId: previous.browserSessionId, viewId: previous.viewId });
        const recovered = takePageEditorRequest(lifetime, views[0]!);
        await expect(recovered?.deliveryControl?.setLiveRequestRules?.(rulesFor(changes[1]!)))
            .resolves.toMatchObject({ ok: true, changed: true });
        await expect(recovered?.deliveryControl?.reload?.()).resolves.toEqual({ status: 'dispatched' });
        expect(reloads).toEqual(changes);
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
