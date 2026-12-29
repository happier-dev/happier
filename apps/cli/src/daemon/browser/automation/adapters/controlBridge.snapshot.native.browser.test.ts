import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionExecutor } from '@happier-dev/protocol';
import { BrowserAutomationActionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { expect, it } from 'vitest';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { registerHappierMcpBuiltInTools, type ToolRegistrar } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createBrowserDaemonRuntimeActionExecutor } from '../../actions/runtimeActionExecutor';
import { createCdpBrowserContextSource } from '../../context/cdp/source';
import { createBrowserContextRoutes } from '../../context/routes';
import { connectBrowserSidecarCdpTransport } from '../../sidecar/cdpTransport';
import { createBrowserSidecarCdpControlAdapter } from '../../sidecar/controlAdapter';
import { createBrowserAutomationRoutes } from '../routes';
import { createBrowserAutomationDaemonService } from '../service';
import { createBrowserAutomationCdpAdapter } from './cdp';
import { createControlAdapterAutomationTransport } from './controlBridge';

const executable = process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE;
const secret = 'fixture-password-56xZ';
const longLabel = 'Production deployment group '.repeat(24).trim();
const fixture = `
<section><h2>Deployments</h2><table data-fixture="deployments">
 <tr><td>Production</td><td><label>Replicas<input value="1" disabled></label></td><td><button>Edit</button><button>Refresh</button></td></tr>
 <tr><td><label>Replicas<input value="3"></label><fieldset disabled><button>Edit</button></fieldset></td><td>Staging</td></tr>
 </table></section>
<input type="password" value="${secret}">
<table><tr><td>${secret}</td><td><button id="secret-adjacent">Edit</button></td></tr>
 <tr><th scope="row">${longLabel}</th><td><button>Edit</button></td></tr>
 ${Array.from({ length: 10 }, (_, index) => `<tr><td>Region ${index + 1}</td><td><button>Edit</button></td></tr>`).join('')}
</table>`;

it.skipIf(!executable)('shows safe row identities in the serialized Agent Action and edits the same row after reordering', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'happier-native-snapshot-'));
    const child = spawn(executable!, ['--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
        { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    try {
        const cdp = await connectBrowserSidecarCdpTransport({ pipe: { writable: child.stdio[3]!, readable: child.stdio[4]! } });
        const view = { browserSessionId: 'native-snapshot', viewId: 'page' };
        const adapter = createBrowserSidecarCdpControlAdapter({ ...view, sidecarId: 'native', transport: cdp });
        try {
            await adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', focus: true, platform: 'web',
                target: { kind: 'externalUrl', targetId: 'fixture', url: 'about:blank' } });
            const handle = adapter.resolvePageHandle(view)!;
            const evaluate = async (expression: string): Promise<unknown> => {
                const response = await cdp.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate', params: { expression, returnByValue: true } });
                const { result, exceptionDetails } = response as { result: { value?: unknown }; exceptionDetails?: unknown };
                if (exceptionDetails) throw new Error('Fixture evaluation failed');
                return result.value;
            };
            await evaluate(`document.open(); document.write(${JSON.stringify(fixture)}); document.close()`);
            const browserContext = createBrowserContextRoutes({
                ownerAccountId: 'owner',
                resolveGate: () => ({ featureEnabled: true, policyAllowed: true, runtimeAvailable: true }),
                source: createCdpBrowserContextSource({
                    transport: cdp, resolveView: adapter.resolvePageHandle,
                    screenshotMediaWriter: { write: async () => { throw new Error('A masked page must omit pixels'); } },
                }),
            });
            const transport = createControlAdapterAutomationTransport({ adapter, browserContext, contextCapture: {
                transport: cdp, resolvePageHandle: adapter.resolvePageHandle, getNavigationState: adapter.getNavigationState,
            } });
            const service = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({ transport }) });
            try {
                const runtimeActionExecute = createBrowserDaemonRuntimeActionExecutor({
                    automation: createBrowserAutomationRoutes({ service }),
                    featureGate: { isEnabled: () => true, refresh: async () => {} },
                });
                const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute });
                const bridge = createActionToolExecutorBridge({ executor: {
                    execute: (id, args, context) => executor.execute(id, args, { ...context, bypassApprovals: true }),
                }, surface: 'agent' });
                type Handler = Parameters<ToolRegistrar['registerTool']>[2];
                const handlers = new Map<string, Handler>();
                registerHappierMcpBuiltInTools({ registerTool: (name, _meta, handler) => { handlers.set(name, handler); } }, {
                    sessionId: view.browserSessionId, surface: 'agent',
                    deps: { executeActionByToolName: bridge.executeActionByToolName, changeTitle: async () => ({ success: true }) },
                });
                const request = { v: 1, ...view, automationRequestId: 'plain-snapshot', requestedBy: 'agent',
                    requesterRef: { kind: 'agent', id: 'fixture' }, actionKind: 'semanticSnapshot',
                    navigationGeneration: adapter.getNavigationState(view)?.navigationGeneration ?? 0, timeoutMs: 5_000, payload: {},
                };
                const call = { actionId: 'browser.automation.semanticSnapshot', input: request };
                const publicResult = await bridge.executeActionByToolName('action_execute', call, view.browserSessionId);
                expect(publicResult).toMatchObject({ ok: true, result: { status: 'succeeded' } });
                if (!publicResult.ok) throw new Error(publicResult.error);
                const { resultSummary } = BrowserAutomationActionResultV1Schema.parse(publicResult.result);
                expect(resultSummary.elements).toEqual(resultSummary.interactiveElements);
                const snapshotForAgent = async (automationRequestId: string) => {
                    const model = await handlers.get('action_execute')!({ ...call, input: { ...request, automationRequestId } });
                    expect(model.isError).toBe(false);
                    const message = model.content[0];
                    if (message?.type !== 'text') throw new Error('Missing serialized Action result');
                    expect.soft(message.text).not.toContain(secret);
                    return BrowserAutomationActionResultV1Schema.parse(JSON.parse(message.text)).resultSummary;
                };
                const summary = await snapshotForAgent('model-plain-snapshot');
                expect.soft(summary.interactiveElements).toBeUndefined();
                expect.soft(summary.interactiveElementsTruncated ?? false).toBe(false);
                type Element = { name?: string; context?: string; selector: string; disabled?: boolean };
                const elements = summary.elements as Element[];
                const refresh = elements.find(element => element.name === 'Refresh');
                expect.soft(elements.find(element => element.selector === '#secret-adjacent')).not.toHaveProperty('context');
                const edits = elements.filter(element => element.name === 'Edit');
                expect.soft(edits).toHaveLength(14);
                expect.soft(edits.slice(0, 4)).toEqual([
                    expect.objectContaining({ context: 'Production', disabled: false }),
                    expect.objectContaining({ context: 'Staging', disabled: true }),
                    expect.objectContaining({ selector: '#secret-adjacent' }),
                    expect.objectContaining({ context: longLabel }),
                ]);
                expect.soft(edits.slice(4).map(element => element.context)).toEqual(
                    Array.from({ length: 10 }, (_, index) => `Region ${index + 1}`),
                );
                const replicas = elements.filter(element => element.name === 'Replicas');
                expect.soft(replicas).toEqual([
                    expect.objectContaining({ context: 'Production', disabled: true }),
                    expect.objectContaining({ context: 'Staging', disabled: false }),
                ]);
                const position = [replicas[0]?.selector, replicas[1]?.selector, refresh?.selector];
                expect.soft(await evaluate(`${JSON.stringify(position)}.map(selector => {
                    const element = document.querySelector(selector);
                    return element instanceof HTMLInputElement ? element.value : element?.textContent;
                })`)).toEqual(['1', '3', 'Refresh']);

                await evaluate(`(() => {
                    const [production, staging] = document.querySelector('[data-fixture="deployments"]').rows;
                    production.id = 'production';
                    production.querySelector('input').id = 'prod-count';
                    staging.dataset.testid = 'staging';
                    const button = document.createElement('button');
                    button.id = ${JSON.stringify(secret)};
                    button.textContent = 'Private selector';
                    document.body.append(button);
                })()`);
                const anchored = await snapshotForAgent('model-anchored-snapshot');
                expect.soft(anchored.interactiveElementsTruncated).toBe(true);
                const anchoredElements = anchored.elements as Element[];
                expect.soft(anchoredElements.some(element => element.name === 'Private selector')).toBe(false);
                const anchoredReplicas = anchoredElements.filter(element => element.name === 'Replicas');
                expect.soft(anchoredReplicas[0]?.selector).toBe('#prod-count');
                const stagingSelector = anchoredReplicas[1]?.selector;
                expect(stagingSelector).toBeTruthy();
                await evaluate(`document.querySelector('#prod-count').disabled = false;
                    document.querySelector('[data-testid="staging"]').after(document.querySelector('#production'))`);
                expect(adapter.getNavigationState(view)?.navigationGeneration ?? 0).toBe(request.navigationGeneration);
                expect.soft(await transport.dispatchInputCommand!({
                    ...view, actionKind: 'setValue', navigationGeneration: request.navigationGeneration,
                    payload: { selector: stagingSelector, value: '2' },
                })).toMatchObject({ ok: true });
                expect.soft(await evaluate(`[document.querySelector('#prod-count').value, document.querySelector('[data-testid="staging"] input').value]`))
                    .toEqual(['1', '2']);
            } finally { service.dispose(); }
        } finally {
            adapter.dispose();
            try {
                await cdp.dispatchBrowserCommand({ method: 'Browser.close' });
                await closed;
            } finally { cdp.dispose(); }
        }
    } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        await closed;
        await rm(profile, { recursive: true, force: true });
    }
}, 30_000);
