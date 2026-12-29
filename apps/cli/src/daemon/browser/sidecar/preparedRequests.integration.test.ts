import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor, type RuntimeActionIdV1 } from '@happier-dev/protocol/actions';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowActionLeafV1, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { isWorkflowNotSetUpCodeV1 } from '@happier-dev/protocol';
import { readWorkflowTestOutcomeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { logger } from '@/ui/logger';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { createWorkflowCoordinator } from '../../workflows/coordinator';
import { buildWorkflowActionContext } from '../../workflows/workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore } from '../../workflows/workflowCoordinator.testkit';

import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createBrowserAutomationCdpAdapter } from '../automation/adapters/cdp';
import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import { createBrowserAutomationRoutes } from '../automation/routes';
import { createBrowserAutomationDaemonService } from '../automation/service';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from './launchOwner';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';

describe.skipIf(!process.env.HAPPIER_TEST_BROWSER_RUNTIME_HOME)('prepared requests in managed Chromium', () => {
    it.each(['first navigation and workers', 'pause and resume', 'pause and restart', 'stop and reuse', 'cleanup error', 'mixed suite', 'mixed suite reversed'] as const)(
        'settles prepared requests through %s', async scenario => {
        const root = await mkdtemp(join(tmpdir(), 'happier-browser-answers-'));
        vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', process.env.HAPPIER_TEST_BROWSER_RUNTIME_HOME);
        const leaked: string[] = [];
        const sealed = createServer((request, response) => {
            leaked.push(request.url ?? '');
            response.end('real service');
        });
        sealed.on('upgrade', (request, socket) => { leaked.push(request.url ?? 'upgrade'); socket.destroy(); });
        sealed.listen(0, '0.0.0.0');
        await once(sealed, 'listening');
        const sealedPort = (sealed.address() as AddressInfo).port;
        const address = `http://localhost:${sealedPort}`;
        const url = (path: string) => JSON.stringify(address + path);
        const appArrivals: string[] = [];
        const app = createServer((request, response) => {
            appArrivals.push(request.url ?? '');
            if (request.url === '/worker.js') {
                response.setHeader('content-type', 'text/javascript');
                response.end(`fetch(${url('/dedicated')}, {headers:{'X-Fixture':'present'}}).then(r=>r.text()).then(s=>postMessage(s))`);
            } else if (request.url === '/shared.js') {
                response.setHeader('content-type', 'text/javascript');
                response.end(`onconnect=e=>fetch(${url('/shared')}).then(r=>r.text()).then(s=>e.ports[0].postMessage(s))`);
            } else if (request.url === '/service.js') {
                response.setHeader('content-type', 'text/javascript');
                response.end(`self.onmessage=e=>e.waitUntil(fetch(${url('/service')}).then(r=>r.text()).then(s=>e.ports[0].postMessage(s)))`);
            } else {
                response.setHeader('content-type', 'text/html');
                response.end('<!doctype html><title>unsealed app</title>');
            }
        });
        app.listen(0, '0.0.0.0');
        await once(app, 'listening');
        const appPort = (app.address() as AddressInfo).port;
        const profileStore = createBrowserProfileStore({ storageRootDirectory: root,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
        const createRuntime = createProductBrowserSidecarControlAdapterFactory({
            profileStore,
            createLaunchOwnerFactory: options => {
                const launch = createBrowserSidecarLaunchOwnerControlAdapterFactory({
                    ...options,
                    ...(process.env.HAPPIER_TEST_FINITE_RENDER_NO_SANDBOX === '1' ? {
                        spawnProcess: (file, args) => spawn(file, [...args, '--no-sandbox'], {
                            stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
                        }),
                    } : {}),
                });
                return async input => {
                    const launched = await launch(input);
                    if (scenario !== 'cleanup error' || !launched.ok) return launched;
                    return { ...launched, dispose: async () => {
                        await launched.dispose?.();
                        throw new Error('test native disposal error');
                    } };
                };
            },
        });
        async function startRuntime() {
            const runtime = await createRuntime({ machineId: 'machine' });
            if (!runtime.ok || !runtime.contextCapture) throw new Error('Managed Chromium is required');
            const broker = createBrowserDaemonControlBroker();
            broker.registerAdapter(runtime.adapter);
            const control = createBrowserDaemonControlRoutes({ broker, requestRules: runtime.requestRules });
            const automationService = scenario.startsWith('mixed suite') ? createBrowserAutomationDaemonService({
                adapter: createBrowserAutomationCdpAdapter({ transport: createControlAdapterAutomationTransport({
                    adapter: runtime.adapter, contextCapture: runtime.contextCapture,
                }) }),
            }) : undefined;
            const execute = createBrowserDaemonRuntimeActionExecutor({
                control, automation: automationService ? createBrowserAutomationRoutes({ service: automationService }) : undefined,
                featureGate: { isEnabled: () => true, refresh: async () => {} },
            });
            return { runtime, control, execute, automationService, capture: runtime.contextCapture };
        }
        let current = await startRuntime();
        const warn = scenario === 'cleanup error' ? vi.spyOn(logger, 'warn') : undefined;
        try {
            const { runtime, control, execute, capture } = current;
            const browserSessionId = 'answers';
            if (scenario === 'first navigation and workers') {
                const viewId = 'view';
                const cors = {'access-control-allow-origin': '*'};
                const fixture = (path: string, type = 'text/plain') => ({
                    method: 'GET', path, status: 200, headers: { ...cors, 'content-type': type },
                    body: { encoding: 'utf8', data: path.slice(1) },
                });
                const set = () => execute({ actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, context: { surface: 'cli' }, input: { browserSessionId,
                    rules: { v: 1, services: [
                        { id: 'outside', name: 'Outside', mode: 'answers', origins: [address],
                            answers: [fixture('/first', 'text/html'), fixture('/dedicated'), fixture('/shared'),
                                fixture('/service'), fixture('/popup', 'text/html')] },
                        { id: 'secure', name: 'Secure', mode: 'answers', origins: [`https://localhost:${appPort}`],
                            answers: [fixture('/secure')] },
                        { id: 'frame', name: 'Frame', mode: 'answers', origins: [`http://127.0.0.1:${sealedPort}`],
                            answers: [{ ...fixture('/frame', 'text/html'), body: { encoding: 'utf8',
                                data: '<script>parent.postMessage("frame answered", "*")</script>' } }] },
                    ] },
                } });
                expect(await set()).toMatchObject({ ok: true });
                const opened = await execute({ actionId: 'browser.view.open', context: { surface: 'cli' }, input: {
                    kind: 'openView', commandId: 'open', browserSessionId, viewId, platform: 'web', engineOverride: 'managed',
                    target: { kind: 'externalUrl', targetId: 'page', url: address + '/first' },
                } });
                expect(opened, JSON.stringify(opened)).toMatchObject({ status: 'dispatched' });
                const page = capture.resolvePageHandle({ browserSessionId, viewId })!;
                async function evalJs(expression: string) {
                    return await capture.transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate',
                        params: { expression, awaitPromise: true, returnByValue: true } });
                }
                await vi.waitFor(async () => expect(await evalJs('document.body?.textContent'))
                    .toMatchObject({ result: { value: 'first' } }));
                expect(await set()).toMatchObject({ ok: false, errorCode: 'browser_request_rules_browser_open' });
                await capture.transport.dispatchPageCommand({ ...page, method: 'Page.navigate',
                    params: { url: `http://localhost:${appPort}/` } });
                await vi.waitFor(async () => expect(await evalJs('document.title'))
                    .toMatchObject({ result: { value: 'unsealed app' } }));
                const frame = JSON.stringify(`http://127.0.0.1:${sealedPort}/frame`);
                expect(await evalJs(`(async () => {
                    const withMessage = (target, launch) => new Promise(resolve => {target.onmessage=e=>resolve(e.data); launch?.()});
                    const port = new MessageChannel();
                    const sw = await navigator.serviceWorker.register('/service.js');
                    const ready = await navigator.serviceWorker.ready;
                    const frame = document.createElement('iframe'); frame.src=${frame};
                    const frameText = new Promise(resolve=>window.addEventListener('message', e=>resolve(e.data), {once:true}));
                    document.body.append(frame);
                    const socket = new WebSocket('ws://127.0.0.1:${sealedPort}/socket');
                    return await Promise.all([
                        fetch('https://localhost:${appPort}/secure', {headers:{'X-Fixture':'present'}}).then(r=>r.text()),
                        withMessage(new Worker('/worker.js')),
                        withMessage(new SharedWorker('/shared.js').port),
                        withMessage(port.port1,()=>ready.active.postMessage('',[port.port2])),
                        frameText,
                        new Promise(resolve=>{ socket.onerror=()=>resolve('blocked'); socket.onopen=()=>resolve('leaked') }),
                        fetch(${url('/missing?private=answer-canary')}).then(()=> 'unexpected', ()=> 'missing'),
                    ]);
                })()`)).toMatchObject({ result: { value: ['secure', 'dedicated', 'shared', 'service', 'frame answered', 'blocked', 'missing'] } });
                expect(await capture.transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate', params: {
                    expression: `Boolean(open(${url('/popup')}))`, userGesture: true, returnByValue: true,
                } })).toMatchObject({ result: { value: true } });
                expect(await execute({ actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.read, context: { surface: 'cli' },
                    input: { browserSessionId } })).toMatchObject({ unanswered: expect.arrayContaining([{ serviceId: 'outside', method: 'GET', address: address + '/missing' }]),
                        services: expect.arrayContaining([expect.objectContaining({ serviceId: 'outside', answeredCount: expect.any(Number) })]) });
                const popup = await vi.waitFor(() => {
                    const views = control.listViews(browserSessionId);
                    const popup = views.find(view => view.viewId !== viewId);
                    expect(popup).toBeDefined();
                    return capture.resolvePageHandle({ browserSessionId, viewId: popup!.viewId })!;
                }, { timeout: 15_000 });
                await vi.waitFor(async () => expect(await capture.transport.dispatchPageCommand({ ...popup, method: 'Runtime.evaluate',
                    params: { expression: 'document.body?.textContent', returnByValue: true } }))
                    .toMatchObject({ result: { value: 'popup' } }));
                expect(appArrivals).toContain('/');
                expect(appArrivals).not.toContain('/secure');

            }

            const workflowSession = 'prepared-run';
            const workflowView = { browserSessionId: workflowSession, viewId: 'run-page' };
            const workspace = { machineId: 'machine', directory: root, checkoutRootPath: root };
            await writeFile(join(root, 'prepared.har'), JSON.stringify({ log: { version: '1.2', entries: [{
                request: { method: 'GET', url: address + '/har' },
                response: { status: 200, headers: [{ name: 'access-control-allow-origin', value: '*' }],
                    content: { text: 'loaded from guarded workspace' } },
            }] } }));
            const leaf = (id: string, actionId: RuntimeActionIdV1 | 'session.message.send', input: Record<string, Extract<NonNullable<WorkflowActionLeafV1['input']>[string], { kind: 'literal' }>['value']>):
                WorkflowActionLeafV1 => ({ id, kind: 'action', actionId,
                    input: Object.fromEntries(Object.entries(input).map(([field, value]) => [field, { kind: 'literal', value }])) });
            const definition: WorkflowDefinitionV1 = { version: 1, defaults: {}, inputs: [], blocks: [
                leaf('prepare', BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, { browserSessionId: workflowSession, rules: { v: 1, services: [
                    { id: 'outside', name: 'Payments', mode: 'answers', origins: [address], recordingFile: 'prepared.har' },
                ] } }),
                leaf('open', 'browser.view.open', { kind: 'openView', commandId: 'workflow-open', ...workflowView, platform: 'web',
                    engineOverride: 'managed', target: { kind: 'externalUrl', targetId: 'run', url: `http://localhost:${appPort}/` } }),
                leaf('final', 'session.message.send', { sessionId: 'destination', reply: 'none', message: 'Run the final request' }),
            ] };
            const suite = scenario.startsWith('mixed suite');
            const suiteOrder = scenario === 'mixed suite reversed' ? ['red', 'missing'] as const : ['missing', 'red'] as const;
            const childRefs = { missing: randomUUID(), red: randomUUID() };
            const siblingView = { browserSessionId: 'sibling-test', viewId: 'sibling-page' };
            const check = leaf('check', BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, {
                v: 1, ...siblingView, automationRequestId: 'sibling-check', timeoutMs: 2000, requestedBy: 'system',
                requesterRef: { kind: 'workflow', id: 'sibling-test' }, actionKind: 'check',
                payload: { expect: { kind: 'url', match: 'equals', value: 'https://example.invalid/' } },
            });
            const children: Record<string, WorkflowDefinitionV1> = {
                [childRefs.missing]: { ...definition, purpose: 'test' },
                [childRefs.red]: { ...definition, purpose: 'test', blocks: [
                    leaf('sibling-open', 'browser.view.open', { kind: 'openView', commandId: 'sibling-open', ...siblingView,
                        platform: 'web', engineOverride: 'managed',
                        target: { kind: 'externalUrl', targetId: 'sibling', url: `http://localhost:${appPort}/` } }),
                    leaf('sibling-views', 'browser.view.list', { browserSessionId: siblingView.browserSessionId }),
                    { ...check, input: { ...check.input, navigationGeneration: {
                        kind: 'result', producer: { blockId: 'sibling-views', scope: { kind: 'current' } },
                        path: ['views', 0, 'events', 'last', 'navigationGeneration'],
                    } } },
                ] },
            };
            const accepted = await materializeWorkflowAcceptedSnapshotV1({
                definition: suite ? { ...definition, purpose: 'suite', blocks: suiteOrder.map(id => ({
                    id, kind: 'workflow', workflowRef: childRefs[id], input: {}, onFailure: { then: 'continue' },
                })) } : definition,
                context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' },
                    workspaceTarget: { project: workspace }, authorization: { principal: { kind: 'host' } } },
                admission: { kind: 'user' },
                effects: { resolveTargetAvailability: async () => true,
                    readWorkflowDefinition: async ref => ref.kind === 'artifact' && children[ref.artifactId]
                        ? { sourceKey: ref.artifactId, definition: children[ref.artifactId] } : null,
                    resolveSessionTarget: async sessionId => typeof sessionId === 'string'
                        ? { address: { serverId: 'home', sessionId }, machineId: 'machine' } : null,
                    readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
                },
            });
            if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
            let finalObserved: unknown;
            let checkResult: unknown;
            const actionOrder: string[] = [];
            const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute: async args => {
                if (args.actionId === 'browser.view.list') {
                    // In this fixture, wait for the real page to finish its initial navigation before listing its view.
                    await vi.waitFor(() => expect(current.capture.getNavigationState?.(siblingView)).toMatchObject({
                        currentUrl: `http://localhost:${appPort}/`, loadingState: 'ready',
                    }));
                }
                const result = await current.execute(args);
                if (args.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1) {
                    checkResult = result;
                    actionOrder.push('red');
                }
                return result;
            },
                sessionSendMessage: async () => {
                    const { capture } = current;
                    const handle = capture.resolvePageHandle(workflowView)!;
                    await vi.waitFor(async () => expect(await capture.transport.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate',
                        params: { expression: 'document.title', returnByValue: true } }))
                        .toMatchObject({ result: { value: 'unsealed app' } }));
                    finalObserved = await capture.transport.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate', params: {
                        expression: `(async()=>[await fetch(${url('/har')}).then(r=>r.text()),
                            await fetch(${url('/final?private=answer-canary')}).then(()=> 'unexpected', ()=> 'missing')])()`,
                        awaitPromise: true, returnByValue: true,
                    } });
                    actionOrder.push('missing');
                    return { status: 'accepted', localId: 'message' };
                } });
            const store = createInMemoryWorkflowCoordinatorStore();
            let pauseRequested = scenario === 'pause and resume' || scenario === 'pause and restart';
            const createCoordinator = () => createWorkflowCoordinator({ store: { ...store,
                readControl: async () => pauseRequested && store.list().some(row => row.blockId === 'prepare' && row.lifecycle === 'completed')
                    ? 'pause_requested' : 'running',
                ensureIntent: async intent => {
                    if (pauseRequested && intent.blockId === 'open') throw new Error('Run admission refused while paused');
                    return await store.ensureIntent(intent);
                },
            }, resolveWorkspace: async () => ({ ok: true, workspace }),
                executeStep: async () => { throw new Error('No Agent step in this Run'); },
                action: { executor, buildContext: async params => ({
                    ...buildWorkflowActionContext(params),
                    actionsSettings: setActionApprovalOverride({ settings: normalizeActionsSettingsV1(undefined),
                        actionId: 'browser.view.open', surface: 'agent', approvalRequired: false }),
                }),
                    observeRun: async () => { throw new Error('No observed child Run'); } } });
            const run = { ...accepted.snapshot, runId: 'prepared-workflow', observesRunFromStart: true };
            const coordinator = createCoordinator();
            if (pauseRequested) {
                await expect(coordinator.run(run)).resolves.toEqual({ state: 'paused' });
                expect(store.list().find(row => row.blockId === 'prepare')).toMatchObject({ lifecycle: 'completed' });
                expect(store.list().find(row => row.blockId === 'open')).toBeUndefined();
                expect(leaked).toEqual([]);
                pauseRequested = false;
                if (scenario === 'pause and restart') {
                    await runtime.dispose?.();
                    current = await startRuntime();
                }
                const resumed = await (scenario === 'pause and restart' ? createCoordinator() : coordinator).run({ ...run, observesRunFromStart: false });
                expect.soft(leaked).toEqual([]);
                if (!resumed.reason || !isWorkflowNotSetUpCodeV1(resumed.reason)) {
                    expect.soft(resumed.state).toBe('succeeded');
                    expect(finalObserved).toMatchObject({ result: { value: ['loaded from guarded workspace', 'missing'] } });
                } else {
                    expect(resumed.state).toBe('failed');
                    if (resumed.reason === 'browser_request_unanswered') {
                        expect(finalObserved).toMatchObject({ result: { value: ['loaded from guarded workspace', 'missing'] } });
                    } else {
                        expect(store.list().find(row => row.blockId === 'open')).toBeUndefined();
                    }
                }
                return;
            }
            const result = await coordinator.run(run);
            expect(store.list().find(row => row.blockId === 'final'), JSON.stringify({ result, rows: store.list().map(row => ({ id: row.blockId, lifecycle: row.lifecycle, reason: row.reason })) })).toMatchObject({ lifecycle: 'completed' });
            expect(finalObserved).toMatchObject({ result: { value: ['loaded from guarded workspace', 'missing'] } });
            if (suite) {
                expect(actionOrder).toEqual(suiteOrder);
                expect(checkResult).toMatchObject({ status: 'succeeded', check: { met: false } });
                expect(leaked).toEqual([]);
                const outcome = (id: string) => {
                    const row = store.list().find(candidate => candidate.blockId === id);
                    if (!row) throw new Error('Missing test invocation: ' + id);
                    return readWorkflowTestOutcomeV1([{ index: { lifecycle: row.lifecycle },
                        progress: { reason: row.reason ? { code: row.reason, message: row.reasonMessage } : undefined } }]);
                };
                expect.soft(outcome('red')).toBe('failed');
                expect.soft(store.list().find(row => row.blockId === 'check')).toMatchObject({
                    lifecycle: 'failed', reason: 'browser_check_not_met',
                });
                expect.soft(outcome('missing')).toBe('not_set_up');
                expect.soft(store.list().find(row => row.blockId === 'missing')).toMatchObject({
                    reason: 'browser_request_unanswered',
                    reasonMessage: 'Payments · GET ' + address + '/final',
                });
                expect(result).toMatchObject({ state: 'failed', reason: 'workflow_tests_failed' });
                return;
            }
            expect(result).toMatchObject({ state: 'failed', reason: 'browser_request_unanswered',
                reasonMessage: 'Payments · GET ' + address + '/final',
            });
            expect(result.reason && isWorkflowNotSetUpCodeV1(result.reason)).toBe(true);
            expect(await execute({ actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.read, context: { surface: 'cli' },
                input: { browserSessionId: workflowSession } })).toMatchObject({
                unanswered: [{ serviceId: 'outside', method: 'GET', address: address + '/final' }],
            });
            if (scenario === 'stop and reuse' || scenario === 'cleanup error') {
                if (warn) expect(warn).toHaveBeenCalledWith('[browser] Prepared Browser cleanup failed after Run execution.');
                expect(capture.resolvePageHandle(workflowView)).toBeNull();
                expect(leaked).toEqual([]);
                if (scenario === 'cleanup error') return;
                const reopened = await execute({ actionId: 'browser.view.open', context: { surface: 'cli' }, input: {
                    kind: 'openView', commandId: 'reopen', ...workflowView, platform: 'web', engineOverride: 'managed',
                    target: { kind: 'externalUrl', targetId: 'fresh-page', url: address + '/har' },
                } });
                expect(reopened).toMatchObject({ status: 'dispatched' });
                const handle = capture.resolvePageHandle(workflowView)!;
                await vi.waitFor(async () => expect(await capture.transport.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate',
                    params: { expression: 'document.body?.textContent', returnByValue: true },
                })).toMatchObject({ result: { value: 'real service' } }));
                expect(leaked).toContain('/har');
                return;
            }
            const openBrowser = runtime.readResourceTargets?.().find(target => target.ownerRef === browserSessionId);
            expect(openBrowser?.root.live).toBe(true);
            const savedDuringRun = await profileStore.readRetainedSessionPages();
            await runtime.dispose?.();
            const restarted = await createRuntime({ machineId: 'machine' });
            if (!restarted.ok) throw new Error(restarted.errorCode);
            try {
                expect({
                    resourceReopen: openBrowser?.wayBack,
                    persistedPage: savedDuringRun.find(page => page.browserSessionId === browserSessionId),
                    terminalPages: restarted.adapter.listTerminalViews?.(browserSessionId),
                }).toEqual({ resourceReopen: undefined, persistedPage: undefined, terminalPages: [] });
            } finally { await restarted.dispose?.(); }
            expect(leaked).toEqual([]);
        } finally {
            warn?.mockRestore();
            current.automationService?.dispose();
            await current.runtime.dispose?.();
            await Promise.all([new Promise<void>(resolve => app.close(() => resolve())),
                new Promise<void>(resolve => sealed.close(() => resolve()))]);
            vi.unstubAllEnvs();
            await rm(root, { recursive: true, force: true });
        }
    }, 60_000);
});
