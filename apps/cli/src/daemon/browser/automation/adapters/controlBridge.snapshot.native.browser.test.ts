import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { buildInjectedBrowserDiagnosticsRuntimeScript } from '@happier-dev/peer-mediation/browser/collector/build';
import { buildBrowserElementDescriptionFunction } from '@happier-dev/peer-mediation/browser/collector/elements';
import { createActionExecutor } from '@happier-dev/protocol';
import { BrowserAutomationActionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { expect, it } from 'vitest';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { registerHappierMcpBuiltInTools, type ToolRegistrar } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createBrowserDaemonRuntimeActionExecutor } from '../../actions/runtimeActionExecutor';
import { createCdpBrowserContextSource } from '../../context/cdp/source';
import { createBrowserContextRoutes } from '../../context/routes';
import { createBrowserDiagnosticsInteractionTransport } from '../../diagnostics/interactionTransport';
import { connectBrowserSidecarCdpTransport } from '../../sidecar/cdpTransport';
import { createBrowserSidecarCdpControlAdapter } from '../../sidecar/controlAdapter';
import { createBrowserSidecarCdpControlAdapterFactory } from '../../sidecar/controlAdapterFactory';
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
        const cdp = await connectBrowserSidecarCdpTransport({ pipe: { writable: child.stdio[3] as Writable, readable: child.stdio[4] as Readable } });
        const view = { browserSessionId: 'native-snapshot', viewId: 'page' };
        const adapter = createBrowserSidecarCdpControlAdapter({ ...view, sidecarId: 'native', transport: cdp });
        try {
            await adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', focus: true, platform: 'web',
                target: { kind: 'externalUrl', targetId: 'fixture', url: 'about:blank' } });
            const handle = adapter.resolvePageHandle(view)!;
            const evaluate = async (expression: string, page = handle): Promise<unknown> => {
                const response = await cdp.dispatchPageCommand({ ...page, method: 'Runtime.evaluate', params: { expression, returnByValue: true } });
                const { result, exceptionDetails } = response as { result: { value?: unknown }; exceptionDetails?: unknown };
                if (exceptionDetails) throw new Error('Fixture evaluation failed');
                return result.value;
            };
            await evaluate(`document.open(); document.write(${JSON.stringify(fixture)}); document.close()`);
            const pageExpressions: string[] = [];
            const browserContext = createBrowserContextRoutes({
                ownerAccountId: 'owner',
                resolveGate: () => ({ featureEnabled: true, policyAllowed: true, runtimeAvailable: true }),
                source: createCdpBrowserContextSource({
                    transport: {
                        ...cdp,
                        dispatchPageCommand(command) {
                            if (typeof command.params?.expression === 'string') pageExpressions.push(command.params.expression);
                            return cdp.dispatchPageCommand(command);
                        },
                    },
                    resolveView: adapter.resolvePageHandle,
                    screenshotMediaWriter: { write: async () => { throw new Error('A masked page must omit pixels'); } },
                }),
            });
            let failFormRelease = false;
            let losePressReply = false;
            let failedReleases = 0;
            let positionReads = 0;
            const inputTransport: typeof cdp = {
                ...cdp,
                async dispatchPageCommand(command) {
                    if (typeof command.params?.expression === 'string' && command.params.expression.includes('const pointRect = el.getClientRects()[')) {
                        positionReads += 1;
                    }
                    if (failFormRelease && typeof command.params?.expression === 'string'
                        && command.params.expression.includes('const sent = releaseForms()?.sent;')) {
                        failedReleases += 1;
                        throw new Error('Chromium did not receive the form release');
                    }
                    const result = await cdp.dispatchPageCommand(command);
                    if (losePressReply && command.params?.type === 'mousePressed') {
                        throw new Error('Chromium reply was lost after the press');
                    }
                    return result;
                },
            };
            const transport = createControlAdapterAutomationTransport({ adapter, browserContext, contextCapture: {
                transport: inputTransport, resolvePageHandle: adapter.resolvePageHandle, getNavigationState: adapter.getNavigationState,
            } });
            for (const scenario of ['layout', 'meaning', 'meaning-reviewed', 'missing', 'ambiguous', 'coordinates', 'stationary', 'review', 'refusal-release', 'unknown-press', 'second-refusal-release'] as const) {
                await cdp.dispatchPageCommand({ ...handle, method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 0, y: 0 } });
                await evaluate(`(() => {
                    const scenario = ${JSON.stringify(scenario)};
                    document.body.innerHTML = '<div id="hover-fixture">' +
                        '<section><h3>Staging</h3><button id="first" type="button">Apply</button></section>' +
                        '<section><h3>Production</h3><button id="second" type="button">Apply</button></section></div>';
                    const fixture = document.querySelector('#hover-fixture');
                    const [first, second] = fixture.querySelectorAll('button');
                    for (const [i, button] of [first, second].entries()) {
                        button.style.cssText = 'position:fixed;top:45px;width:100px;height:40px;left:' + (40 + 200 * i) + 'px';
                    }
                    window.hoverPresses = [];
                    fixture.addEventListener('mousedown', event => {
                        const button = event.target.closest('button');
                        if (button) hoverPresses.push([button.id, button.closest('section').querySelector('h3').textContent]);
                    });
                    if (['review', 'refusal-release', 'second-refusal-release'].includes(scenario)) {
                        const form = document.createElement('form');
                        form.action = 'https://form.example.test/submit';
                        first.before(form);
                        form.append(first);
                        if (scenario === 'second-refusal-release') first.addEventListener('click', () => { first.type = 'submit'; });
                    }
                    first.addEventListener('mouseenter', () => {
                        if (scenario === 'missing') first.remove();
                        if (scenario === 'ambiguous') {
                            const duplicate = first.cloneNode(true);
                            duplicate.id = 'duplicate';
                            duplicate.style.top = '100px';
                            first.after(duplicate);
                        }
                        if (scenario === 'meaning' || scenario === 'meaning-reviewed') {
                            const [staging, production] = fixture.querySelectorAll('h3');
                            staging.textContent = 'Production';
                            production.textContent = 'Staging';
                        }
                        if (['layout', 'coordinates', 'review'].includes(scenario)) {
                            [first.style.left, second.style.left] = [second.style.left, first.style.left];
                        }
                        if (scenario === 'review' || scenario === 'refusal-release') first.type = 'submit';
                    }, { once: true });
                })()`);
                failFormRelease = ['refusal-release', 'unknown-press', 'second-refusal-release'].includes(scenario);
                losePressReply = scenario === 'unknown-press';
                failedReleases = 0;
                positionReads = 0;
                let activeTargets = 0;
                const result = await transport.dispatchInputCommand!({
                    ...view, actionKind: scenario === 'meaning' || scenario === 'review' ? 'tap' : 'click',
                    navigationGeneration: adapter.getNavigationState(view)?.navigationGeneration ?? 0,
                    onActiveTarget: () => { activeTargets += 1; },
                    payload: {
                        locator: 'role=button[name="Apply"][context="Staging"]',
                        ...(scenario === 'coordinates' ? { x: 90, y: 65 } : {}),
                        ...(['layout', 'second-refusal-release'].includes(scenario) ? { clickCount: 2 } : {}),
                        ...(scenario === 'review' || scenario === 'meaning-reviewed' || failFormRelease ? { reviewForm: true } : {}),
                    },
                });
                expect.soft(failedReleases, scenario).toBe(failFormRelease ? 2 : 0);
                if (scenario === 'stationary' || scenario === 'coordinates') {
                    expect.soft([positionReads, activeTargets], scenario).toEqual(scenario === 'stationary' ? [2, 1] : [0, 0]);
                }
                failFormRelease = false;
                losePressReply = false;
                const expected = {
                    layout: [['first', 'Staging'], ['first', 'Staging']],
                    meaning: [['second', 'Staging']],
                    'meaning-reviewed': [['second', 'Staging']],
                    missing: [],
                    ambiguous: [],
                    coordinates: [['second', 'Production']],
                    stationary: [['first', 'Staging']],
                    review: [],
                    'refusal-release': [],
                    'unknown-press': [['first', 'Staging']],
                    'second-refusal-release': [['first', 'Staging']],
                };
                expect.soft(await evaluate('window.hoverPresses'), scenario).toEqual(expected[scenario]);
                if (scenario === 'missing' || scenario === 'ambiguous') {
                    expect.soft(result, scenario).toMatchObject({ ok: false, errorCode: scenario === 'missing' ? 'selector_not_found' : 'selector_ambiguous' });
                } else if (scenario === 'refusal-release') {
                    expect.soft(result, scenario).toMatchObject({ ok: false, errorCode: 'policy_denied',
                        interruptionCompletion: 'uncertain', interactionResult: { kind: 'form' } });
                } else if (scenario === 'unknown-press' || scenario === 'second-refusal-release') {
                    expect.soft(result, scenario).toMatchObject({ ok: false, errorCode: 'runtime_unavailable', interruptionCompletion: 'uncertain' });
                    expect.soft(result, scenario).not.toHaveProperty('interactionResult');
                } else if (scenario === 'review') {
                    expect.soft(result, scenario).toMatchObject({ ok: false, errorCode: 'policy_denied', interactionResult: { kind: 'form' } });
                } else {
                    expect.soft(result, scenario).toMatchObject({ ok: true });
                }
            }
            await evaluate(`document.open(); document.write(${JSON.stringify(fixture)}); document.close()`);
            // Every case uses native input and records activation on the actual control.
            for (const [scenario, markup, install, locator, passes] of [
                ...['checkbox', 'radio'].flatMap(type => ['wrap', 'for'].map(label => {
                    const input = `<input id="target" type="${type}" style="opacity:0">`;
                    const text = '<span class="front">Select</span>';
                    return [`${type}-${label}`, label === 'wrap' ? `<label>${input}${text}</label>` : `${input}<label for="target">${text}</label>`, '', '#target', true] as const;
                })),
                ['shadow', '<div id="target"></div>', `target.attachShadow({mode:'open'}).innerHTML = '<button id="inner" style="width:80px;height:30px" type="button">Save</button>';`, '#target', true],
                ['nested-shadow', '<div id="target"></div>', `const outer = target.attachShadow({mode:'open'}); outer.innerHTML = '<div id="middle" style="width:80px;height:30px"></div>'; outer.firstElementChild.attachShadow({mode:'open'}).innerHTML = '<button id="inner" style="width:80px;height:30px" type="button">Save</button>';`, '#target', true],
                ['slot', '<my-button id="target">Save</my-button>', `target.attachShadow({mode:'open'}).innerHTML = '<button id="inner" style="width:80px;height:30px" type="button"><slot></slot></button>';`, '#target', true],
                ['slotted-icon', '<div id="host"><button slot="action" id="target" type="button"><span class="front">Save</span></button></div>', `document.querySelector('#host').attachShadow({mode:'open'}).innerHTML = '<slot name="action"></slot>';`, '#target', true],
                ['child-icon', '<button id="target" type="button"><svg class="front"><rect width="100%" height="100%"/></svg></button>', '', '#target', true],
                ['sticky-bar', '<button id="target" type="button">Save</button><div id="blocker" style="position:sticky;top:0;width:80px;height:30px">Bar</div>', '', '#target', false],
                ['overlay', '<button id="target" type="button">Save</button><div id="blocker" class="front" style="opacity:0"></div>', '', '#target', false],
            ] as const) {
                await evaluate(`(() => {
                    document.body.innerHTML = '<style>body{margin:0} #target{position:absolute;inset:0 auto auto 0;display:block;margin:0;width:100px;height:30px} .front{position:absolute;inset:0 auto auto 0;width:80px;height:30px}</style>' + ${JSON.stringify(markup)};
                    const target = document.querySelector('#target');
                    ${install}
                    let control = target;
                    while (control.shadowRoot) control = control.shadowRoot.firstElementChild;
                    window.hitEffects = [];
                    control.addEventListener('click', () => hitEffects.push('control'));
                    control.addEventListener('change', () => hitEffects.push(control.checked));
                    document.querySelector('#blocker')?.addEventListener('mousedown', () => hitEffects.push('blocker'));
                })()`);
                for (const reviewForm of [false, true]) {
                    const runClick = (payload: Record<string, unknown>) => transport.dispatchInputCommand!({
                        ...view, actionKind: 'click', navigationGeneration: adapter.getNavigationState(view)?.navigationGeneration ?? 0, payload,
                    });
                    const status = await runClick({ locator, reviewForm });
                    const effects = await evaluate('window.hitEffects.splice(0)');
                    const expected = scenario.startsWith('checkbox') || scenario.startsWith('radio') ? ['control', true] : ['control'];
                    const label = `${scenario}, reviewForm=${reviewForm}`;
                    if (passes) {
                        expect.soft(status, label).toMatchObject({ ok: true });
                        expect.soft(effects, label).toEqual(expected);
                    } else {
                        expect.soft(status, label).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                        expect.soft(effects, label).toEqual([]);
                    }
                    if (scenario === 'shadow' || scenario === 'nested-shadow' || scenario === 'slot') {
                        // Document-scoped selectors have never named controls inside a shadow root. Coordinate input can reach them.
                        const inner = await runClick({ locator: '#inner', reviewForm });
                        expect.soft(inner, label).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                        expect.soft(await evaluate('window.hitEffects.splice(0)'), label).toEqual([]);
                        expect.soft(await runClick({ x: 50, y: 15, reviewForm }), label).toMatchObject({ ok: true });
                        expect.soft(await evaluate('window.hitEffects.splice(0)'), label).toEqual(['control']);
                    }
                    await evaluate(`document.querySelector('#target').checked = false`);
                }
            }
            await evaluate(`document.open(); document.write(${JSON.stringify(fixture)}); document.close()`);
            const service = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({ transport }) });
            const pickerTransport = createBrowserDiagnosticsInteractionTransport({ contextCapture: {
                transport: cdp, resolvePageHandle: adapter.resolvePageHandle, getNavigationState: adapter.getNavigationState,
                subscribeViewLifecycle: adapter.subscribeViewLifecycle,
            } });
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
                const snapshotForAgent = async (automationRequestId: string, target = view) => {
                    const navigationGeneration = adapter.getNavigationState(target)?.navigationGeneration ?? 0;
                    const model = await handlers.get('action_execute')!({
                        ...call, input: { ...request, ...target, navigationGeneration, automationRequestId },
                    });
                    expect(model.isError).toBe(false);
                    const message = model.content[0];
                    if (message?.type !== 'text') throw new Error('Missing serialized Action result');
                    expect.soft(message.text).not.toContain(secret);
                    return BrowserAutomationActionResultV1Schema.parse(JSON.parse(message.text)).resultSummary;
                };
                type Element = { role?: string; name?: string; context?: string; selector: string; disabled?: boolean };
                const buttonFixture = '<main>' + '<div>'.repeat(8) + '<button></button>'.repeat(100)
                    + '</div>'.repeat(8) + '</main>' + `<input type="password" value="${secret}">`;
                await evaluate(`document.body.innerHTML = ${JSON.stringify(buttonFixture)}`);
                const denseRead = await snapshotForAgent('model-repeated-buttons');
                const repeatedButtons = (denseRead.elements as Element[]).filter(element => element.role === 'button');
                expect.soft(repeatedButtons).toHaveLength(100);
                expect.soft(repeatedButtons[0]?.selector).toBe('read-only=button:nth-of-type(1)');
                expect.soft(repeatedButtons[99]?.selector).toBe('read-only=button:nth-of-type(100)');
                await evaluate(`document.body.innerHTML = ${JSON.stringify(fixture)}`);

                const summary = await snapshotForAgent('model-plain-snapshot');
                expect.soft(summary.interactiveElements).toBeUndefined();
                expect.soft(summary.interactiveElementsTruncated ?? false).toBe(false);
                const elements = summary.elements as Element[];
                const refresh = elements.find(element => element.name === 'Refresh');
                const edits = elements.filter(element => element.name === 'Edit');
                expect.soft(edits).toHaveLength(14);
                expect.soft(edits.slice(0, 4)).toEqual([
                    expect.objectContaining({ context: 'Production Replicas EditRefresh', disabled: false }),
                    expect.objectContaining({ context: 'ReplicasEdit Staging', disabled: true }),
                    expect.objectContaining({ selector: expect.stringMatching(/^read-only=/u) }),
                    expect.objectContaining({ context: longLabel }),
                ]);
                expect.soft(edits[2]).not.toHaveProperty('context');
                expect.soft(edits.slice(4).map(element => element.context)).toEqual(
                    Array.from({ length: 10 }, (_, index) => `Region ${index + 1} Edit`),
                );
                const replicas = elements.filter(element => element.name === 'Replicas');
                expect.soft(replicas).toEqual([
                    expect.objectContaining({ context: 'Production Replicas EditRefresh', disabled: true }),
                    expect.objectContaining({ context: 'ReplicasEdit Staging', disabled: false }),
                ]);
                await evaluate(`(() => {
                    const [production, staging] = document.querySelector('[data-fixture="deployments"]').rows;
                    window.deployments = { production, staging };
                    window.effects = [];
                    for (const [label, row] of Object.entries(window.deployments)) {
                        row.querySelector('input').disabled = false;
                        for (const event of ['input', 'change', 'focusin', 'click']) {
                            row.addEventListener(event, () => window.effects.push([label, event]));
                        }
                    }
                    const anchor = document.createElement('button');
                    anchor.id = 'fixture-focus';
                    document.body.append(anchor);
                    anchor.focus();
                    staging.after(production);
                })()`);
                expect.soft(await transport.dispatchInputCommand!({
                    ...view, actionKind: 'setValue', navigationGeneration: request.navigationGeneration,
                    payload: { selector: replicas[1]?.selector, value: '2' },
                })).toMatchObject({ ok: true });
                expect.soft(await evaluate(`[
                    ...Object.values(deployments).map(row => row.querySelector('input').value),
                    document.activeElement.id, effects
                ]`)).toEqual(['1', '2', 'fixture-focus', [['staging', 'input'], ['staging', 'change']]]);
                await evaluate(`deployments.production.before(deployments.staging);
                    deployments.staging.before(deployments.production);
                    deployments.production.querySelector('input').value = '1';
                    deployments.staging.querySelector('input').value = '3';`);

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
                const anchoredElements = anchored.elements as Element[];
                expect.soft(anchoredElements.find(element => element.name === 'Private selector')?.selector).toBe('role=button[name="Private selector"][context=""]');
                const anchoredReplicas = anchoredElements.filter(element => element.name === 'Replicas');
                expect.soft(anchoredReplicas[0]?.selector).toBe('role=textbox[name="Replicas"][context="Production Replicas EditRefresh"]');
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

                await evaluate(`(() => {
                    const ids = ['private' + String.fromCharCode(92) + 'name', 'privatename'];
                    for (const [i, id] of ids.entries()) {
                        const button = document.createElement('button');
                        button.dataset.testid = id;
                        button.textContent = 'Test ID ' + i;
                        document.body.append(button);
                        const other = document.createElement('button');
                        other.id = id;
                        other.textContent = 'ID ' + i;
                        document.body.append(other);
                    }
                    const masked = document.createElement('button');
                    masked.setAttribute('aria-label', ${JSON.stringify(secret)});
                    document.body.append(masked);
                })()`);
                const escapedElements = (await snapshotForAgent('escaped-anchors')).elements as Element[];
                for (const label of ['ID 0', 'ID 1', 'Test ID 0', 'Test ID 1']) {
                    const selector = escapedElements.find(element => element.name === label)?.selector;
                    expect.soft(selector).toMatch(/^(?:#|\[data-testid=)/u);
                    expect.soft(await evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent`)).toBe(label);
                }
                const maskedName = escapedElements.find(element => element.name === '[MASKED]');
                expect(maskedName?.selector).toMatch(/^read-only=/u);
                const readOnlyQuery = await transport.dispatchPageQuery({
                    ...view, actionKind: 'queryElements', navigationGeneration: request.navigationGeneration,
                    payload: { locator: maskedName!.selector },
                });
                expect.soft(readOnlyQuery).toMatchObject({ ok: true, data: { elements: [{ tag: 'button', name: '[MASKED]' }] } });
                expect.soft(JSON.stringify(readOnlyQuery)).not.toContain(secret);

                const installedView = { ...view, viewId: 'installed' };
                await adapter.dispatchCommand({ ...installedView, kind: 'openView', commandId: 'open-installed', focus: true, platform: 'web',
                    target: { kind: 'externalUrl', targetId: 'installed-fixture', url: 'about:blank' } });
                for (const target of [view, installedView]) {
                    const installed = target === installedView;
                    const evaluatePage = (expression: string) => evaluate(expression, adapter.resolvePageHandle(target)!);
                    const navigationGeneration = adapter.getNavigationState(target)?.navigationGeneration ?? 0;
                    const identityFixture = `
                        <button id="fixture-focus">Anchor</button>
                        <section><h2>Deployments</h2><table>
                            <tr><th scope="row">Production</th><td><label>Replicas<input value="1"></label><button>Edit</button></td></tr>
                            <tr><th scope="row">Staging</th><td><label>Replicas<input value="3"></label><button>Edit</button></td></tr>
                        </table></section>
                        <button>Reorder</button><input type="password" value="${secret}">
                        <section id="mutable-scope"><button><span>Archive</span></button></section>
                        <p aria-label="Deployment overview">Overview</p>
                        <script>
                            window.effects = [];
                            const [production, staging] = document.querySelectorAll('tr');
                            const anchor = document.querySelector('#fixture-focus');
                            document.querySelector('section + button').onclick = () => staging.after(production);
                            document.addEventListener('focusin', e => { if (e.target.closest('tr')) effects.push(['focusin', e.target.closest('tr').dataset.fixture]); });
                            for (const name of ['input', 'change', 'click']) {
                                document.addEventListener(name, e => {
                                    const row = e.target.closest('tr');
                                    if (row) effects.push([name, row.dataset.fixture]);
                                });
                            }
                            production.dataset.fixture = 'production';
                            staging.dataset.fixture = 'staging';
                        </script>`;
                    await evaluatePage(`document.open(); document.write(${JSON.stringify(identityFixture)}); document.close()`);
                    if (installed) {
                        const collectorScript = buildInjectedBrowserDiagnosticsRuntimeScript(JSON.stringify({
                            ...target, navigationGeneration, desktopIpcDelivery: true,
                            collector: { collectorId: 'fixture', nonce: 'row-identity', version: '1.0.0' },
                        }));
                        await evaluatePage(`window.ipc = { postMessage: value => { window.lastReply = JSON.parse(value); } };
                            eval(${JSON.stringify(collectorScript)})`);
                    }
                    let sequence = 0;
                    const runCommand = (actionKind: 'setValue' | 'click' | 'focus' | 'scroll' | 'type' | 'select', payload: Record<string, unknown>) => {
                        if (!installed) return transport.dispatchInputCommand!({ ...target, actionKind, navigationGeneration, payload });
                        return evaluatePage(`(() => {
                            window.__happierBrowserRuntime.modules.automation.execute(${JSON.stringify({
                                ...target, navigationGeneration, v: 1, kind: 'browser.injectedRuntime.command',
                                runtimeId: `${target.browserSessionId}:${target.viewId}:${navigationGeneration}`,
                                collectorId: 'fixture', nonce: 'row-identity', commandId: `row-${++sequence}`,
                                capabilityVersion: '1.0.0', module: 'automation', commandName: actionKind, payload,
                            })});
                            return { ok: lastReply?.ok, errorCode: lastReply?.errorCode, data: lastReply?.data };
                        })()`);
                    };
                    const run = (actionKind: 'setValue' | 'click' | 'focus', selector: string, value?: string) =>
                        runCommand(actionKind, { selector, ...(value === undefined ? {} : { value }) });
                    const readElements = async () => (await snapshotForAgent(`${target.viewId}-rows-${++sequence}`, target)).elements as Element[];
                    const observations = () => evaluatePage(`[
                        ...['production', 'staging'].map(key => document.querySelector('[data-fixture="' + key + '"] input').value),
                        document.activeElement.closest('tr')?.dataset.fixture ?? document.activeElement.id,
                        effects
                    ]`);
                    const resetFocus = () => evaluatePage('anchor.focus(); effects.length = 0');
                    const pick = async (targetExpression: string, preview = false) => {
                        const point = await evaluatePage(`(() => {
                            const rect = (${targetExpression}).getBoundingClientRect();
                            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
                        })()`) as { x: number; y: number };
                        const result = installed
                            ? await evaluatePage(`(() => {
                                window.__happierBrowserRuntime.modules.diagnostics.elementPicker(${JSON.stringify({
                                    v: 1, kind: 'browser.diagnostics.elementPickerRequest', ...target, navigationGeneration,
                                    collector: { collectorId: 'fixture', nonce: 'row-identity', version: '1.0.0' },
                                    request: { v: 1, pickerRequestId: 'pick', viewId: target.viewId, navigationGeneration,
                                        tier: 'injectedPage', action: 'start', diagnosticsInteractionEnabled: true, point, ...(preview ? { preview } : {}) },
                                })});
                                return window.lastReply.result;
                            })()`)
                            : await pickerTransport.dispatch('browser.diagnostics.elementPicker.start', {
                                v: 1, pickerRequestId: 'pick', viewId: target.viewId, navigationGeneration,
                                tier: 'cdp', action: 'start', diagnosticsInteractionEnabled: true, point, ...(preview ? { preview } : {}),
                            }, target.browserSessionId);
                        return result as { selectorPath: string };
                    };
                    for (const [kind, sameStart] of [['id', false], ['data-testid', false], ['id', true]] as const) {
                        await evaluatePage(`(() => {
                            production.after(staging);
                            if (${sameStart}) for (const row of [production, staging]) {
                                row.cells[0].outerHTML = '<td>Healthy</td><td>' + row.cells[0].textContent + '</td>';
                            }
                            production.querySelector('input').value = '1';
                            staging.querySelector('input').value = '3';
                            const markSlots = () => [...document.querySelectorAll('tr input')].forEach((input, slot) => {
                                input.removeAttribute('id');
                                input.removeAttribute('data-testid');
                                input.setAttribute(${JSON.stringify(kind)}, 'replicas-' + slot);
                            });
                            markSlots();
                            window.sortDeployments = () => { staging.after(production); markSlots(); };
                        })()`);
                        const context = sameStart ? 'Healthy Staging ReplicasEdit' : 'Staging';
                        const observed = (await readElements()).find(element => element.name === 'Replicas' && element.context === context)!;
                        const { selectorPath } = await pick("staging.querySelector('input')");
                        expect.soft(selectorPath, `${target.viewId} ${kind} ${context}`).toBe(`role=textbox[name="Replicas"][context="${context}"]`);
                        expect.soft(selectorPath, `${target.viewId} ${kind} ${context}`).toBe(observed.selector);
                        await evaluatePage('sortDeployments()');
                        await resetFocus();
                        expect.soft(await run('setValue', selectorPath, '2'), `${target.viewId} ${kind} ${context}`).toMatchObject({ ok: true });
                        expect.soft(await observations(), `${target.viewId} ${kind}`).toEqual(['1', '2', installed ? 'staging' : 'fixture-focus',
                            [...(installed ? [['focusin', 'staging']] : []), ['input', 'staging'], ['change', 'staging']]]);
                    }
                    await evaluatePage(`production.after(staging);
                        for (const [row, value] of [[production, '1'], [staging, '3']]) {
                            row.deleteCell(0);
                            row.cells[0].outerHTML = '<th scope="row">' + row.cells[0].textContent + '</th>';
                            const input = row.querySelector('input');
                            input.removeAttribute('id');
                            input.removeAttribute('data-testid');
                            input.value = value;
                        }
                        effects.length = 0;`);
                    const rows = await readElements();
                    const stagingInput = rows.find(element => element.name === 'Replicas' && element.context === 'Staging')!.selector;
                    const stagingButton = rows.find(element => element.name === 'Edit' && element.context === 'Staging')!.selector;
                    const reorder = rows.find(element => element.name === 'Reorder')!.selector;
                    await evaluatePage(`window.identityScans = 0;
                        const queryAll = document.querySelectorAll.bind(document);
                        document.querySelectorAll = selector => {
                            if (selector === '*') identityScans++;
                            return queryAll(selector);
                        };`);
                    const preview = await pick("staging.querySelector('button')", true);
                    expect(preview).toMatchObject({ selectorPath: expect.stringMatching(/^read-only=/u), accessibleName: 'Edit' });
                    expect(await evaluatePage('identityScans')).toBe(0);
                    const picked = await pick("staging.querySelector('button')");
                    expect(await evaluatePage('identityScans')).toBe(1);
                    expect(await run('click', reorder)).toMatchObject({ ok: true });
                    expect.soft(await run('click', picked.selectorPath), target.viewId).toMatchObject({ ok: true });
                    expect.soft(await observations(), target.viewId).toEqual(['1', '3', 'staging', [['focusin', 'staging'], ['click', 'staging']]]);
                    expect.soft(picked.selectorPath, target.viewId).toBe(stagingButton);

                    for (const [targetSelector, role, name] of [
                        ['h2', 'heading', 'Deployments'],
                        ['[aria-label="Deployment overview"]', 'p', 'Deployment overview'],
                    ]) {
                        const locator = `role=${role}[name=${JSON.stringify(name)}][context=""]`;
                        expect.soft(rows.find(element => element.name === name)?.selector, target.viewId).toBe(locator);
                        expect.soft((await pick(`document.querySelector(${JSON.stringify(targetSelector)})`)).selectorPath, target.viewId).toBe(locator);
                    }

                    const anchorPick = await pick('anchor');
                    expect.soft(anchorPick.selectorPath, target.viewId).toBe('#fixture-focus');
                    await evaluatePage(`for (const [label, row] of Object.entries({ production, staging })) {
                        row.querySelector('td').insertAdjacentHTML('beforeend', '<i data-testid="note-' + label + '">Note</i>');
                    }`);
                    const notePick = await pick("staging.querySelector('i')");
                    expect.soft(notePick.selectorPath, target.viewId).toMatch(/^read-only=/u);
                    expect.soft(await run('click', notePick.selectorPath), target.viewId).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    await evaluatePage('window.replacementClicks = 0');
                    const iconPick = await pick('document.querySelector("#mutable-scope span")');
                    const archivedButton = rows.find(element => element.name === 'Archive')!;
                    expect.soft(iconPick.selectorPath, target.viewId).toBe('read-only=span');
                    expect.soft(archivedButton.selector, target.viewId).toBe('role=button[name="Archive"][context=""]');
                    await evaluatePage(`document.querySelector('#mutable-scope').innerHTML = '<button><span>Delete</span></button>';
                        document.querySelector('#mutable-scope button').onclick = () => window.replacementClicks++;`);
                    expect.soft(await run('click', iconPick.selectorPath), target.viewId).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    expect.soft(await run('click', archivedButton.selector), target.viewId).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    expect.soft(await evaluatePage('window.replacementClicks'), target.viewId).toBe(0);

                    await evaluatePage(`const root = document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' });
                        root.innerHTML = '<button id="shadow-control">Shadow control</button>';
                        window.shadowControl = root.firstElementChild;`);
                    const shadowPick = await evaluatePage(`(${buildBrowserElementDescriptionFunction()}).call(window.shadowControl)`);
                    expect.soft(shadowPick, target.viewId).toMatchObject({
                        selectorPath: expect.stringMatching(/^read-only=button:nth-of-type\(1\)$/u),
                        accessibleName: 'Shadow control',
                    });

                    await evaluatePage(`window.savedArrayFilter = Array.prototype.filter;
                        Array.prototype.filter = () => { throw new Error('page overrode filter'); };`);
                    try {
                        const overriddenPick = await pick('document.querySelector("#mutable-scope span")').catch(() => null);
                        expect.soft(overriddenPick, target.viewId).toMatchObject({ selectorPath: expect.stringMatching(/^read-only=/u) });
                    } finally {
                        await evaluatePage('Array.prototype.filter = window.savedArrayFilter');
                    }

                    await evaluatePage('production.after(staging)');
                    await resetFocus();
                    // The ordered group uses both operands from the same observation.
                    for (const step of [() => run('click', reorder), () => run('setValue', stagingInput, '2')]) {
                        expect(await step()).toMatchObject({ ok: true });
                    }
                    expect(await observations()).toEqual(['1', '2', installed ? 'staging' : '',
                        [...(installed ? [['focusin', 'staging']] : []), ['input', 'staging'], ['change', 'staging']]]);
                    await resetFocus();
                    expect(await run('click', stagingButton)).toMatchObject({ ok: true });
                    expect(await observations()).toEqual(['1', '2', 'staging', [['focusin', 'staging'], ['click', 'staging']]]);

                    await evaluatePage(`const replacement = staging.cloneNode(true);
                        replacement.querySelector('th').textContent = 'Preview';
                        staging.replaceWith(replacement);`);
                    await resetFocus();
                    expect(await run('setValue', stagingInput, '4')).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    expect(await observations()).toEqual(['1', '2', 'fixture-focus', []]);
                    const previewInput = (await readElements()).find(element => element.name === 'Replicas' && element.context === 'Preview')!.selector;
                    expect(await run('setValue', previewInput, '4')).toMatchObject({ ok: true });
                    expect(await observations()).toEqual(['1', '4', installed ? 'staging' : 'fixture-focus',
                        [...(installed ? [['focusin', 'staging']] : []), ['input', 'staging'], ['change', 'staging']]]);

                    await evaluatePage(`const hiddenCopy = replacement.querySelector('label').cloneNode(true);
                        hiddenCopy.querySelector('input').value = '9';
                        hiddenCopy.querySelector('input').style.display = 'none';
                        replacement.querySelector('label').after(hiddenCopy);`);
                    const hiddenSnapshot = (await readElements()).filter(element => element.name === 'Replicas');
                    const visibleReference = hiddenSnapshot.find(element => element.context === 'Preview')?.selector;
                    expect.soft(visibleReference, target.viewId).toBe(previewInput);
                    expect.soft((await pick("replacement.querySelector('input')")).selectorPath, target.viewId)
                        .toBe(previewInput);
                    expect.soft(await run('setValue', visibleReference ?? '', '5'), target.viewId).toMatchObject({ ok: true });
                    expect.soft(await evaluatePage("[replacement.querySelector('input').value, hiddenCopy.querySelector('input').value]"),
                        target.viewId).toEqual(['5', '9']);
                    await evaluatePage(`hiddenCopy.querySelector('input').style.display = ''`);
                    expect.soft(await run('setValue', visibleReference ?? '', '8'), target.viewId)
                        .toMatchObject({ ok: false, errorCode: 'selector_ambiguous' });
                    expect.soft(await evaluatePage("[replacement.querySelector('input').value, hiddenCopy.querySelector('input').value]"),
                        target.viewId).toEqual(['5', '9']);
                    await evaluatePage("hiddenCopy.remove(); replacement.querySelector('input').value = '4'");

                    await evaluatePage("production.querySelector('th').textContent = 'Preview'; production.hidden = true");
                    await resetFocus();
                    // The name was read while one row bore it. The visible row may not be that one.
                    expect.soft(await run('focus', previewInput), target.viewId).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    expect.soft(await observations(), target.viewId).toEqual(['1', '4', 'fixture-focus', []]);

                    await evaluatePage('production.hidden = false');
                    await resetFocus();
                    expect(await run('focus', previewInput)).toMatchObject({ ok: false, errorCode: 'selector_ambiguous' });
                    expect(await observations()).toEqual(['1', '4', 'fixture-focus', []]);
                    const unresolved = (await readElements()).filter(element => element.name === 'Replicas');
                    expect(unresolved).toHaveLength(2);
                    for (const entry of unresolved) {
                        expect(await run('setValue', entry.selector, '5')).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    }
                    expect(await observations()).toEqual(['1', '4', 'fixture-focus', []]);

                    await evaluatePage(`production.querySelector('th').textContent = 'Production';
                        replacement.querySelector('th').textContent = ${JSON.stringify(secret)};`);
                    const masked = (await readElements()).filter(element => element.name === 'Replicas');
                    expect(masked).toHaveLength(2);
                    expect.soft(pageExpressions.some(expression => expression.includes(secret))).toBe(false);
                    const protectedPick = await pick("replacement.querySelector('button')");
                    expect(protectedPick.selectorPath).toMatch(/^read-only=/u);
                    expect(JSON.stringify(protectedPick)).not.toContain(secret);
                    expect(await run('click', protectedPick.selectorPath)).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    const unreadable = masked.find(element => !element.context)!;
                    expect(await run('setValue', unreadable.selector, '6')).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    expect(await observations()).toEqual(['1', '4', 'fixture-focus', []]);


                    await evaluatePage(`replacement.querySelector('input').type = 'number'`);
                    for (const invalid of ['bad number', '  ']) {
                        await resetFocus();
                        expect.soft(await run('setValue', '[data-fixture="staging"] input', invalid))
                            .toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
                        expect.soft(await observations()).toEqual(['1', '4', 'fixture-focus', []]);
                    }
                    expect(await run('setValue', '[data-fixture="staging"] input', '5')).toMatchObject({ ok: true });
                    expect(await observations()).toEqual(['1', '5', installed ? 'staging' : 'fixture-focus',
                        [...(installed ? [['focusin', 'staging']] : []), ['input', 'staging'], ['change', 'staging']]]);
                    await resetFocus();
                    expect(await run('setValue', '[data-fixture="staging"] input', '')).toMatchObject({ ok: true });
                    expect(await observations()).toEqual(['1', '', installed ? 'staging' : 'fixture-focus',
                        [...(installed ? [['focusin', 'staging']] : []), ['input', 'staging'], ['change', 'staging']]]);

                    await evaluatePage(`document.body.insertAdjacentHTML('beforeend', \`
                        <ul>
                            <li><h3>List Production</h3><input value="1"></li>
                            <li><h3>List Staging</h3><input value="3"></li>
                        </ul>
                        <div role="article" aria-label="Article Production"><input value="1"></div>
                        <div role="listitem"><header><h3>Listitem Preview</h3></header><input value="4"></div>
                        <article aria-labelledby="external-article-title"><input value="3"></article>
                        <span id="external-article-title" hidden>Article Staging</span>
                        <textarea></textarea>
                        <form action="https://example.test/submit"><button>Submit fixture</button></form>
                        <button hidden aria-label="Menu">Menu</button><button>Menu</button>
                    \`)`);
                    const controls = await readElements();
                    expect.soft(controls.find(element => element.role === 'textbox' && !element.name && element.context === 'List Staging')?.selector)
                        .toBe('role=textbox[name=""][context="List Staging"]');
                    expect.soft(controls.find(element => element.role === 'textbox' && !element.name && element.context === 'Article Staging')?.selector)
                        .toBe('role=textbox[name=""][context="Article Staging"]');
                    expect.soft(controls.find(element => element.role === 'textbox' && !element.name && element.context === 'Listitem Preview')?.selector)
                        .toBe('role=textbox[name=""][context="Listitem Preview"]');
                    const listInput = controls.find(element => element.selector === 'role=textbox[name=""][context="List Staging"]');
                    const articleInput = controls.find(element => element.selector === 'role=textbox[name=""][context="Article Staging"]');
                    if (listInput && articleInput) {
                        await evaluatePage(`document.querySelector('ul').prepend(document.querySelector('li:last-child'))`);
                        expect(await run('setValue', listInput.selector, '8')).toMatchObject({ ok: true });
                        expect(await run('setValue', articleInput.selector, '9')).toMatchObject({ ok: true });
                        expect(await evaluatePage(`[...document.querySelectorAll('li input,[role=article] input,article input')].map(e => e.value)`))
                            .toEqual(['8', '1', '1', '9']);
                    }
                    const menu = controls.find(element => element.name === 'Menu')!.selector;
                    expect(menu).toMatch(/^read-only=/u);
                    expect(await run('click', menu)).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    expect(await run('click', 'role=button[name="Menu"]')).toMatchObject({ ok: true });
                    await evaluatePage(`[...document.querySelectorAll('button')].find(e => e.textContent === 'Menu').hidden = false`);
                    expect(await run('click', 'role=button[name="Menu"]')).toMatchObject({ ok: false, errorCode: 'selector_ambiguous' });

                    await evaluatePage(`document.body.innerHTML = '<table><tr><td>Completed</td><td><button>Retry</button></td></tr><tr><td>New job</td><td></td></tr></table><input type="password" value="${secret}">';
                        window.retried = false;
                        document.addEventListener('click', e => { if (e.target.textContent === 'Retry') window.retried = true; });`);
                    const retry = (await readElements()).find(element => element.name === 'Retry')!;
                    expect.soft(retry.context).toBe('Completed Retry');
                    await evaluatePage(`document.querySelector('tr:last-child td:last-child').append(document.querySelector('button'))`);
                    expect.soft(await run('click', retry.selector)).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    expect.soft(await evaluatePage('window.retried')).toBe(false);
                    expect.soft(await run('click', 'role=button[name=""]')).toMatchObject({ ok: true });
                    expect.soft(await evaluatePage('window.retried')).toBe(true);
                    const freshField = async (label: string, context: string) => {
                        const fields = (await readElements()).filter(el => el.name === label);
                        expect.soft(fields).toContainEqual(expect.objectContaining({ context }));
                        return fields.find(el => el.context === context)?.selector ?? fields[0]!.selector;
                    };
                    for (const inline of [null, '', 'style="display:none"', 'style="visibility:hidden"', 'aria-hidden="true"']) {
                        const cell = inline === null ? '<td hidden>INTERNAL-MARKER</td>' : '';
                        const span = inline ? `<span ${inline}>INTERNAL-MARKER</span>` : '';
                        await evaluatePage(`document.body.innerHTML = ${JSON.stringify(`
                            <button id="fixture-focus">Anchor</button><table>
                            <tr id="stage"><td>Healthy${span}</td>${cell}<td>Staging</td>
                                <td><label>Replicas<input value="3"></label></td><td><label>Notes<textarea>original</textarea></label></td></tr>
                            <tr id="prod"><td>Failed</td><td>Production</td>
                                <td><label>Replicas<input value="1"></label></td><td><label>Notes<textarea>production</textarea></label></td></tr>
                            </table><input type="password" value="${secret}">`)};
                            window.effects = [];
                            document.querySelectorAll('tr').forEach(row => ['focusin', 'input', 'change'].forEach(event =>
                                row.addEventListener(event, () => effects.push([row.id, event]))));
                            document.querySelector('#fixture-focus').focus();`);
                        const selector = await freshField('Replicas', 'Healthy Staging Replicas Notes');
                        expect.soft(JSON.stringify(await readElements())).not.toContain('INTERNAL-MARKER');
                        expect.soft(await run('click', 'text=INTERNAL-MARKER')).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                        await evaluatePage(`(() => { const stage = document.querySelector('#stage'), prod = document.querySelector('#prod');
                            const status = stage.cells[0].innerHTML;
                            stage.cells[0].textContent = 'Failed';
                            prod.cells[0].innerHTML = status;
                            if (stage.cells[1].hidden) prod.cells[0].after(stage.cells[1]);
                            stage.before(prod); })()`);
                        const rowEffects = () => evaluatePage(`[document.querySelector('#stage input').value,
                            document.querySelector('#prod input').value, document.activeElement.id, effects]`);
                        expect.soft(await run('setValue', selector, '7')).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                        expect.soft(await rowEffects()).toEqual(['3', '1', 'fixture-focus', []]);
                        const refreshed = await freshField('Replicas', 'Failed Staging Replicas Notes');
                        const notes = await freshField('Notes', 'Failed Staging Replicas Notes');
                        expect.soft(await run('setValue', notes, 'updated')).toMatchObject({ ok: true });
                        expect.soft(await run('setValue', refreshed, '7')).toMatchObject({ ok: true });
                        expect.soft(await evaluatePage(`[document.querySelector('#stage textarea').value,
                            document.querySelector('#stage input').value, document.querySelector('#prod input').value]`))
                            .toEqual(['updated', '7', '1']);
                    }
                    await evaluatePage(`document.body.innerHTML = '<table><tr id="prod"><th scope="row">Production <label>Replicas<input value="1"></label></th>'
                        + '<td>Failed</td></tr><tr id="stage"><th scope="row">Staging <label>Replicas<input value="3"></label></th><td>Healthy</td></tr></table><input type="password" value="${secret}">'`);
                    const insideHeader = await freshField('Replicas', 'Staging Replicas');
                    await evaluatePage(`document.querySelector('#stage').before(document.querySelector('#prod'))`);
                    expect.soft(await run('setValue', insideHeader, '7')).toMatchObject({ ok: true });
                    expect.soft(await evaluatePage(`[document.querySelector('#stage input').value, document.querySelector('#prod input').value]`))
                        .toEqual(['7', '1']);

                    for (const [kind, nameCell] of [
                        ['cell button', (name: string) => `<td><button value="command"><span>${name}</span></button></td>`],
                        ['header button', (name: string) => `<th scope="row"><button value="command"><span>${name}</span></button></th>`],
                        ['cell link', (name: string) => `<td><a href="#details"><span>${name}</span></a></td>`],
                        ['cell label', (name: string) => `<td><label><span>${name}</span><input value="auxiliary"></label></td>`],
                    ] as const) {
                        const caseName = `${target.viewId}: ${kind}`;
                        const explicitHeader = kind === 'header button';
                        await evaluatePage(`document.body.innerHTML = ${JSON.stringify(`
                            <button id="fixture-focus">Anchor</button><table>
                            <tr id="stage">${nameCell('Staging')}<td>Healthy</td>
                                <td><input aria-label="Replicas" value="3"></td><td><textarea aria-label="Notes">original</textarea></td></tr>
                            <tr id="prod">${nameCell('Production')}<td>Failed</td>
                                <td><input aria-label="Replicas" value="1"></td><td><textarea aria-label="Notes">production</textarea></td></tr>
                            </table><input type="password" value="${secret}">`)};
                            window.effects = [];
                            document.querySelectorAll('tr').forEach(row => ['focusin', 'input', 'change'].forEach(event =>
                                row.addEventListener(event, () => effects.push([row.id, event]))));
                            document.querySelector('#fixture-focus').focus();`);
                        const readFields = async (label: string) => (await readElements()).filter(el => el.name === label);
                        const initial = (await readFields('Replicas'))[0]!;
                        expect.soft(initial.context, caseName).toBe(explicitHeader ? 'Staging' : 'Staging Healthy');
                        await evaluatePage(`(() => {
                            const stage = document.querySelector('#stage'), prod = document.querySelector('#prod');
                            stage.cells[1].textContent = 'Failed';
                            prod.cells[1].textContent = 'Healthy';
                            stage.before(prod);
                        })()`);
                        const replicaState = () => evaluatePage(`[document.querySelector('#stage input[aria-label="Replicas"]').value,
                            document.querySelector('#prod input[aria-label="Replicas"]').value, document.activeElement.id, effects]`);
                        const moved = await run('setValue', initial.selector, '4');
                        if (explicitHeader) {
                            expect.soft(moved, caseName).toMatchObject({ ok: true });
                            expect.soft(await replicaState(), caseName).toMatchObject(['4', '1', expect.any(String), expect.any(Array)]);
                        } else {
                            expect.soft(moved, caseName).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                            expect.soft(await replicaState(), caseName).toEqual(['3', '1', 'fixture-focus', []]);
                        }

                        const beforeRename = (await readFields('Replicas'))[1]!;
                        await evaluatePage(`document.querySelector('#stage span').textContent = 'Preview';
                            document.querySelector('#fixture-focus').focus(); effects.length = 0;`);
                        expect.soft(await run('setValue', beforeRename.selector, '6'), caseName)
                            .toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                        expect.soft(await replicaState(), caseName).toEqual([explicitHeader ? '4' : '3', '1', 'fixture-focus', []]);

                        const refreshed = await readElements();
                        const notes = refreshed.filter(el => el.name === 'Notes')[1]!;
                        const replicas = refreshed.filter(el => el.name === 'Replicas')[1]!;
                        expect.soft(replicas.context, caseName).toBe(explicitHeader ? 'Preview' : 'Preview Failed');
                        expect.soft(await run('setValue', notes.selector, 'updated'), caseName).toMatchObject({ ok: true });
                        expect.soft(await run('setValue', replicas.selector, '7'), caseName).toMatchObject({ ok: true });
                        expect.soft(await evaluatePage(`[document.querySelector('#stage textarea').value,
                            document.querySelector('#stage input[aria-label="Replicas"]').value,
                            document.querySelector('#prod textarea').value,
                            document.querySelector('#prod input[aria-label="Replicas"]').value]`), caseName)
                            .toEqual(['updated', '7', 'production', '1']);
                    }

                    await evaluatePage(`document.body.innerHTML = '<button id="fixture-focus">Anchor</button>'
                        + '<select aria-label="Quantity"><option value="old">Old</option><option value="new">New</option></select><input type="password" value="${secret}">';
                        window.effects = [];
                        for (const event of ['focusin', 'input', 'change']) document.querySelector('select')
                            .addEventListener(event, () => effects.push(event));
                        document.querySelector('#fixture-focus').focus();`);
                    const quantity = (await readElements()).find(el => el.name === 'Quantity')!.selector;
                    expect.soft(await runCommand('type', { selector: quantity, text: 'x' }))
                        .toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
                    expect.soft(await evaluatePage("[document.querySelector('select').value, document.activeElement.id, effects]"))
                        .toEqual(['old', 'fixture-focus', []]);
                    if (!installed) expect.soft(await runCommand('select', { selector: quantity, value: 'new' })).toMatchObject({ ok: true });
                    if (!installed) expect.soft(await evaluatePage("document.querySelector('select').value")).toBe('new');

                    await evaluatePage(`document.body.innerHTML = '<input aria-label="Replace" value="old"><input type="password" value="${secret}">';
                        window.effects = [];
                        document.querySelector('input').addEventListener('change', event => {
                            effects.push(event.target.value);
                            event.target.replaceWith(event.target.cloneNode(), event.target.cloneNode());
                        });`);
                    const replacement = (await readElements()).find(el => el.name === 'Replace')!.selector;
                    expect.soft(await run('setValue', replacement, 'updated')).toMatchObject({ ok: false, errorCode: 'selector_ambiguous', data: { matched: true } });
                    expect.soft(await evaluatePage('effects')).toEqual(['updated']);
                    if (installed) {
                        await evaluatePage(`document.body.innerHTML = '<div data-testid="pane" style="height:40px;overflow:auto"><div style="height:250px"></div></div><div style="height:250vh"></div>'`);
                        expect.soft(await runCommand('scroll', { kind: 'testId', testId: 'pane', deltaY: 28 })).toMatchObject({ ok: true });
                        expect.soft(await evaluatePage(`[document.querySelector('[data-testid=pane]').scrollTop, scrollY]`)).toEqual([28, 0]);
                        expect.soft(await runCommand('scroll', { kind: 'testId', testId: 'absent', deltaY: 28 }))
                            .toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                        expect.soft(await evaluatePage('scrollY')).toBe(0);
                    }

                    await evaluatePage(`document.body.innerHTML = '<textarea></textarea><input type="password" aria-label="Password" value="${secret}">'`);
                    // With no same-role sibling, the unnamed textarea has a page-wide identity.
                    const onlyUnnamed = (await readElements()).find(element => element.role === 'textbox' && !element.name);
                    expect.soft(onlyUnnamed?.selector).toBe('role=textbox[name=""][context=""]');

                    expect(await run('setValue', 'role=textbox[name=""][context=""]', 'Draft')).toMatchObject({ ok: true });
                    expect(await evaluatePage('document.querySelector("textarea").value')).toBe('Draft');
                    await evaluatePage(`document.body.innerHTML =
                        '<section><button role="switch" aria-label="Toggle 1">Toggle</button><button>Other</button></section>'
                        + '<input data-private type="checkbox" value="1" checked>';`);
                    const shortValuePosition = (await readElements()).find(element => element.role === 'switch')?.selector;
                    expect.soft(shortValuePosition, target.viewId).toEqual(expect.stringMatching(/^read-only=.*button:nth-of-type\(1\)$/u));
                    const shortValuePick = await pick('document.querySelector("button")');
                    expect.soft(shortValuePick.selectorPath, target.viewId).toEqual(expect.stringMatching(/^read-only=.*button:nth-of-type\(1\)$/u));
                    expect.soft(shortValuePick.selectorPath, target.viewId).toBe(shortValuePosition);
                    if (shortValuePick.selectorPath) {
                        expect(await run('click', shortValuePick.selectorPath)).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    }

                }

                const protectedPage = adapter.resolvePageHandle(installedView)!;
                const origin = 'https://credential-fixture.invalid';
                const protectedFixture = '<input id="secret" type="password"><button id="submit" onclick="window.submitted = true">Sign in</button>';
                let loaded: () => void;
                const load = new Promise<void>(resolve => { loaded = resolve; });
                const unsubscribe = cdp.subscribeCdpEvents(event => {
                    if (event.sessionId !== protectedPage.sessionId) return;
                    if (event.method === 'Page.loadEventFired') loaded();
                    if (event.method !== 'Fetch.requestPaused') return;
                    void cdp.dispatchPageCommand({ ...protectedPage, method: 'Fetch.fulfillRequest', params: {
                        requestId: event.params?.requestId, responseCode: 200,
                        responseHeaders: [{ name: 'Content-Type', value: 'text/html' }],
                        body: Buffer.from(protectedFixture).toString('base64'),
                    } });
                });
                try {
                    await cdp.dispatchPageCommand({ ...protectedPage, method: 'Fetch.enable',
                        params: { patterns: [{ urlPattern: origin + '/*', resourceType: 'Document' }] } });
                    await adapter.dispatchCommand({ ...installedView, kind: 'navigate', commandId: 'protected-fixture', url: origin });
                    await load;
                } finally { unsubscribe(); }
                const evaluateProtected = (expression: string) => evaluate(expression, protectedPage);
                await evaluateProtected('document.querySelector("#secret").focus()');
                const { readFocusedCredentialTarget, prepareConfidentialFill } = transport;
                if (!readFocusedCredentialTarget || !prepareConfidentialFill) {
                    throw new Error('Expected the native protected-field transport to support credential fill');
                }
                const identity = await readFocusedCredentialTarget(installedView);
                expect(identity).toMatchObject({ origin, field: { locator: '#secret' } });
                if (!identity) throw new Error('Expected the native protected field to be identified');
                const submitNode = await cdp.dispatchPageCommand({ ...protectedPage, method: 'DOM.getDocument', params: {} }) as { root: { nodeId: number } };
                const { nodeId } = await cdp.dispatchPageCommand({ ...protectedPage, method: 'DOM.querySelector', params: {
                    nodeId: submitNode.root.nodeId, selector: '#submit',
                } }) as { nodeId: number };
                const { node } = await cdp.dispatchPageCommand({
                    ...protectedPage, method: 'DOM.describeNode', params: { nodeId },
                }) as { node: { backendNodeId: number } };
                const prepare = async (locator = '#submit') => {
                    const value = await prepareConfidentialFill({ ...identity, serverId: 'home',
                        sessionId: 'session', machineId: 'machine', purpose: 'Sign in',
                        submit: { controlId: String(node.backendNodeId), locator, label: 'Sign in', consequence: 'Submit fixture' },
                    });
                    if ('status' in value) throw new Error(value.code);
                    return value;
                };
                const oldPage = await prepareConfidentialFill({ ...identity, serverId: 'home',
                    origin: 'https://previous.example.test', machineId: 'machine', purpose: 'Sign in',
                    savedSecretReference: { ref: 'a-saved-secret' },
                    executionOrigin: { kind: 'run', runId: 'run', invocationRecordId: 'invocation' },
                });
                if ('status' in oldPage) throw new Error(oldPage.code);
                try {
                    expect(await oldPage.fill(new TextEncoder().encode('run-fixture-value')))
                        .toEqual({ status: 'refused', code: 'target_changed' });
                    expect(await evaluateProtected('document.querySelector("#secret").value')).toBe('');
                } finally { await oldPage.finish(); }
                await evaluateProtected('document.body.append(document.querySelector("#secret").cloneNode())');
                const runTarget = await prepareConfidentialFill({ ...identity, serverId: 'home',
                    machineId: 'machine', purpose: 'Sign in', savedSecretReference: { ref: 'a-saved-secret' },
                    executionOrigin: { kind: 'run', runId: 'run', invocationRecordId: 'invocation' },
                });
                if ('status' in runTarget) throw new Error(runTarget.code);
                try {
                    expect(await runTarget.fill(new TextEncoder().encode('run-fixture-value')))
                        .toEqual({ status: 'refused', code: 'target_changed' });
                    expect(await evaluateProtected('[...document.querySelectorAll("input")].map(e => e.value)')).toEqual(['', '']);
                } finally { await runTarget.finish(); }
                const duplicate = await prepare();
                try {
                    expect(await duplicate.fill(new TextEncoder().encode('fixture-value')))
                        .toEqual({ status: 'refused', code: 'target_changed' });
                    expect(await evaluateProtected('[...document.querySelectorAll("input")].map(e => e.value)')).toEqual(['', '']);
                } finally { await duplicate.finish(); }
                await evaluateProtected('document.querySelector("input:last-child").style.display = "none"');
                expect.soft(await readFocusedCredentialTarget(installedView)).toEqual(identity);
                expect.soft(await transport.dispatchPageQuery({
                    ...installedView, actionKind: 'queryElements', navigationGeneration: identity.navigationGeneration,
                    payload: { locator: '#secret' },
                })).toMatchObject({ ok: true, data: { count: 2, focusedCredentialTarget: identity } });
                const besideHidden = await prepare();
                try {
                    expect.soft(await besideHidden.fill(new TextEncoder().encode('fixture-value'))).toEqual({ status: 'filled', code: 'filled' });
                    expect.soft(await evaluateProtected('[...document.querySelectorAll("input")].map(e => e.value)')).toEqual(['fixture-value', '']);
                } finally { await besideHidden.finish(); }
                await evaluateProtected('document.querySelector("input:last-child").remove(); document.querySelector("#secret").value = ""');
                const unique = await prepare();
                try {
                    expect(await unique.fill(new TextEncoder().encode('fixture-value'))).toEqual({ status: 'filled', code: 'filled' });
                    await evaluateProtected('document.body.append(document.querySelector("#submit").cloneNode())');
                    expect(await unique.submit?.()).toEqual({ status: 'refused', code: 'submit_refused' });
                    expect(await evaluateProtected('Boolean(window.submitted)')).toBe(false);
                } finally { await unique.finish(); }

                await evaluateProtected(`(() => {
                    const [visible, copy] = document.querySelectorAll('#submit');
                    copy.style.visibility = 'hidden';
                    visible.focus();
                })()`);
                const hiddenCopy = await prepare('role=button[name="Sign in"]');
                try {
                    expect.soft(await hiddenCopy.fill(new TextEncoder().encode('fixture-value'))).toEqual({ status: 'filled', code: 'filled' });
                    expect.soft(await hiddenCopy.submit?.()).toEqual({ status: 'submitted', code: 'submitted' });
                    expect.soft(await evaluateProtected('Boolean(window.submitted)')).toBe(true);
                } finally { await hiddenCopy.finish(); }

                await evaluateProtected(`(() => {
                    const [visible, copy] = document.querySelectorAll('#submit');
                    copy.remove();
                    const fieldset = document.createElement('fieldset');
                    fieldset.disabled = true;
                    document.body.append(fieldset);
                    fieldset.append(visible);
                    window.submitted = false;
                })()`);
                const disabled = await prepare();
                try {
                    expect.soft(await disabled.fill(new TextEncoder().encode('fixture-value'))).toEqual({ status: 'filled', code: 'filled' });
                    expect.soft(await disabled.submit?.()).toEqual({ status: 'refused', code: 'submit_refused' });
                    expect.soft(await evaluateProtected('Boolean(window.submitted)')).toBe(false);
                } finally { await disabled.finish(); }
            } finally { pickerTransport.dispose(); service.dispose(); }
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
}, 60_000);
it.skipIf(!executable)('reads the requested document on the first snapshot while its response is pending', async () => {
    const requestReceived = Promise.withResolvers<void>();
    const respond = Promise.withResolvers<void>();
    const clicksReceived: string[] = [];
    const clickRequested = Promise.withResolvers<void>();
    const partSent = Promise.withResolvers<void>();
    const finishPart = Promise.withResolvers<void>();
    let filterRequests = 0;
    let rejectNavigation = false;
    const server = createServer(async (request, response) => {
        if (request.url === '/code') {
            response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
                <input id="code" oninput="location.href = '/checked?code=' + encodeURIComponent(this.value)">`);
            return;
        }
        if (request.url === '/checked?code=1234') {
            response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><p>Code accepted</p>');
            return;
        }
        if (request.url === '/never') return;
        if (request.url === '/no-content') { response.writeHead(204).end(); return; }
        if (request.url === '/download') {
            response.writeHead(200, { 'Content-Type': 'application/octet-stream',
                'Content-Disposition': 'attachment; filename="fixture.bin"' }).end('download');
            return;
        }
        if (request.url === '/unreachable') { response.destroy(); return; }
        if (request.url === '/sometimes') {
            if (rejectNavigation) { response.writeHead(204).end(); return; }
            response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
            response.end('<!doctype html><p>Sometimes available</p>');
            return;
        }
        if (request.url === '/evict-sometimes') {
            response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'bfcache-fixture=changed; HttpOnly' });
            response.end('<!doctype html><p>Changed session</p>');
            return;
        }
        if (request.url === '/route') {
            response.writeHead(200, { 'Content-Type': 'text/html' });
            response.end(`<!doctype html><button id="push">Go</button><main></main><script>
                document.querySelector('#push').onclick = () => setTimeout(() => {
                    history.pushState({}, '', '/later');
                    document.querySelector('main').innerHTML = '<button id="next">Next</button>';
                }, 200);
            </script>`);
            return;
        }
        if (request.url === '/filter') {
            if (filterRequests++ > 0) await delay(50);
            response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
            response.end(`<!doctype html>
                <select id="filter"><option value="all">All</option><option value="paid">Paid</option></select>
                <button id="save" onclick="document.querySelector('#result').textContent = document.querySelector('#filter').value">Save filter</button>
                <p id="result">all</p>`);
            return;
        }
        if (request.url?.startsWith('/clicked')) { clicksReceived.push(request.url); response.end(); return; }
        if (request.url === '/click') {
            clickRequested.resolve();
            await delay(250);
            response.writeHead(200, { 'Content-Type': 'text/html' });
            response.end(`<!doctype html><button id="save" onclick="fetch('/clicked/late-page')">Save</button>`);
            return;
        }
        if (request.url === '/part') {
            response.writeHead(200, { 'Content-Type': 'text/html' });
            response.write(`<!doctype html><title>First part</title><p>${'First part '.repeat(400)}</p>`);
            partSent.resolve();
            await finishPart.promise;
            response.end(`<button id="save" onclick="fetch('/clicked/late-part')">Save</button>`);
            return;
        }
        if (request.url === '/pending') {
            requestReceived.resolve();
            await respond.promise;
        }
        response.writeHead(200, { 'Content-Type': 'text/html' });
        response.end('<!doctype html><title>First document</title><p>First document contents</p>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Navigation fixture did not bind');
    const profile = await mkdtemp(join(tmpdir(), 'happier-native-first-document-'));
    const child = spawn(executable!, ['--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
        { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    try {
        const view = { browserSessionId: 'native-first-document', viewId: 'page' };
        const owner = await createBrowserSidecarCdpControlAdapterFactory({
            browserSessionId: view.browserSessionId, sidecarId: 'native',
            pipe: { writable: child.stdio[3] as Writable, readable: child.stdio[4] as Readable },
        })({ machineId: 'fixture' });
        if (!owner.ok || !owner.contextCapture) throw new Error('Chromium control unavailable');
        const { adapter, contextCapture } = owner;
        const browserContext = createBrowserContextRoutes({ ownerAccountId: 'owner',
            resolveGate: () => ({ featureEnabled: true, policyAllowed: true, runtimeAvailable: true }),
            source: createCdpBrowserContextSource({ transport: contextCapture.transport, resolveView: contextCapture.resolvePageHandle,
                screenshotMediaWriter: { write: async () => ({ ok: false, reason: 'capture_failed' }) } }),
        });
        const code = { ...view, viewId: 'code' };
        const typed = Promise.withResolvers<void>();
        const service = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({
            transport: createControlAdapterAutomationTransport({ adapter, browserContext, contextCapture: {
                ...contextCapture,
                transport: {
                    ...contextCapture.transport,
                    async dispatchPageCommand(command) {
                        const reply = await contextCapture.transport.dispatchPageCommand(command);
                        // Let the real navigation replace the document before the bridge can read the original field.
                        if (command.method === 'Input.insertText') await typed.promise;
                        return reply;
                    },
                },
            } }),
        }) });
        try {
            const open = (path: string, viewId: string) => adapter.dispatchCommand({ ...view, viewId, kind: 'openView',
                commandId: `open-${viewId}`, focus: true, platform: 'web',
                target: { kind: 'externalUrl', targetId: 'fixture', url: `http://127.0.0.1:${address.port}/${path}` },
            });
            const ready = Promise.withResolvers<void>();
            const unsubscribe = contextCapture.subscribeBrowserEvents?.(event => {
                if (event.kind === 'navigationStateChanged' && event.viewId === 'no-read' && event.loadingState === 'ready') ready.resolve();
            });
            if (!unsubscribe) throw new Error('Missing Chromium navigation events');
            try {
                expect(await open('immediate', 'no-read')).toMatchObject({ status: 'dispatched' });
                await ready.promise;
            } finally { unsubscribe(); }
            const offCode = contextCapture.subscribeBrowserEvents?.(event => {
                if (event.kind === 'navigationStateChanged' && event.viewId === code.viewId
                    && event.navigationGeneration === 1 && event.loadingState === 'ready') typed.resolve();
            });
            if (!offCode) throw new Error('Missing Chromium navigation events');
            try {
                expect(await open('code', code.viewId)).toMatchObject({ status: 'dispatched' });
                // A snapshot waits for the initial document before this native input is sent.
                const codeAction = {
                    v: 1, ...code, requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'fixture' }, timeoutMs: 5_000,
                } as const;
                expect(await service.execute({ ...codeAction, automationRequestId: 'read-code',
                    actionKind: 'snapshot', navigationGeneration: 0, payload: {},
                })).toMatchObject({ status: 'succeeded' });
                const typing = await service.execute({ ...codeAction, automationRequestId: 'type-code',
                    actionKind: 'type', navigationGeneration: 0, payload: { locator: '#code', text: '1234' },
                });
                expect.soft(typing, typing.errorCode).toMatchObject({ status: 'succeeded' });
                const checked = await service.execute({ ...codeAction, automationRequestId: 'read-checked',
                    actionKind: 'snapshot', navigationGeneration: 1, payload: {},
                });
                expect(checked.resultSummary?.visibleText).toContain('Code accepted');
            } finally { offCode(); typed.resolve(); }
            expect(await open('pending', view.viewId)).toMatchObject({ status: 'dispatched' });
            await requestReceived.promise;
            expect(contextCapture.getNavigationState?.(view)).toMatchObject({ navigationGeneration: 0, loadingState: 'loading' });
            const snapshot = (viewId: string, timeoutMs: number) => service.execute({
                v: 1, ...view, viewId, automationRequestId: `read-${viewId}`, actionKind: 'snapshot', payload: {},
                navigationGeneration: 0, requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'fixture' }, timeoutMs,
            });
            const result = snapshot(view.viewId, 15_000);
            await delay(250);
            respond.resolve();
            const snapshotResult = await result;
            expect(snapshotResult, snapshotResult.errorCode).toMatchObject({ status: 'succeeded',
                navigationGenerationBefore: 0, navigationGenerationAfter: 0,
                resultSummary: { visibleText: 'First document contents' } });

            const click = (viewId: string, selector: string, timeoutMs = 15_000) => service.execute({
                v: 1, ...view, viewId, automationRequestId: `click-${viewId}-${selector}`, actionKind: 'click', payload: { selector },
                navigationGeneration: 0,
                requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'fixture' }, timeoutMs,
            });
            expect(await open('click', 'click')).toMatchObject({ status: 'dispatched' });
            await clickRequested.promise;
            expect(await click('click', '#save')).toMatchObject({ status: 'succeeded' });
            await expect.poll(() => clicksReceived).toEqual(['/clicked/late-page']);
            expect(await click('click', '#missing')).toMatchObject({ status: 'failed', errorCode: 'selector_not_found' });

            expect(await open('part', 'part')).toMatchObject({ status: 'dispatched' });
            await partSent.promise;
            const partClick = click('part', '#save');
            await delay(250);
            finishPart.resolve();
            expect(await partClick).toMatchObject({ status: 'succeeded' });
            await expect.poll(() => clicksReceived).toEqual(['/clicked/late-page', '/clicked/late-part']);

            const filter = { ...view, viewId: 'filter' };
            expect(await open('filter', filter.viewId)).toMatchObject({ status: 'dispatched' });
            const act = (automationRequestId: string, action: Parameters<typeof service.execute>[0]['actionKind'],
                generation: number, payload: Record<string, unknown> = {}) => service.execute({
                v: 1, ...filter, automationRequestId, actionKind: action, payload, navigationGeneration: generation,
                requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'fixture' }, timeoutMs: 5_000,
            });
            let generation = 0;
            for (let iteration = 0; iteration < 20; iteration++) {
                expect(await act(`filter-look-${iteration}`, 'snapshot', generation)).toMatchObject({ status: 'succeeded' });
                expect(await act(`filter-select-${iteration}`, 'select', generation,
                    { locator: '#filter', value: 'paid' })).toMatchObject({ status: 'succeeded' });
                expect(await act(`filter-save-${iteration}`, 'click', generation,
                    { selector: '#save' })).toMatchObject({ status: 'succeeded' });
                expect((await act(`filter-check-saved-${iteration}`, 'snapshot', generation)).resultSummary?.visibleText).toContain('paid');
                const reload = await act(`filter-reload-${iteration}`, 'reload', generation);
                const after = await act(`filter-look-after-reload-${iteration}`, 'snapshot', reload.navigationGenerationAfter);
                expect({ reloadStatus: reload.status, generation: reload.navigationGenerationAfter,
                    lookStatus: after.status, lookError: after.errorCode, visibleText: after.resultSummary?.visibleText }).toEqual({
                    reloadStatus: 'succeeded', generation: generation + 1,
                    lookStatus: 'succeeded', lookError: undefined, visibleText: expect.stringMatching(/\ball$/),
                });
                generation = reload.navigationGenerationAfter;
            }
            expect(filterRequests).toBe(21);

            const routed = { ...view, viewId: 'route' };
            expect(await open('route', routed.viewId)).toMatchObject({ status: 'dispatched' });
            const routes = createBrowserAutomationRoutes({ service });
            const workflow = { authority: 'account_automation', actionCaller: { kind: 'workflowRun', runId: 'fixture',
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } } as const;
            const clickRoute = {
                v: 1 as const, ...routed, automationRequestId: 'route-click', actionKind: 'click', payload: { locator: '#push' },
                navigationGeneration: 0, requestedBy: 'system', requesterRef: { kind: 'workflow', id: 'fixture' }, timeoutMs: 5_000,
            };
            const changed = Promise.withResolvers<void>();
            const offRoute = contextCapture.subscribeBrowserEvents?.(event => {
                if (event.kind === 'navigationStateChanged' && event.viewId === routed.viewId
                    && event.navigationGeneration === 1) changed.resolve();
            });
            if (!offRoute) throw new Error('Missing Chromium navigation events');
            try {
                const first = BrowserAutomationActionResultV1Schema.parse(
                    await routes.dispatch('browser.automation.click', clickRoute, workflow));
                expect(first).toMatchObject({ status: 'succeeded', navigationGenerationAfter: 0 });
                await changed.promise;
                const next = {
                    ...clickRoute, automationRequestId: 'route-next', payload: { locator: '#next' },
                    navigationGeneration: first.navigationGenerationAfter,
                };
                expect(await routes.dispatch('browser.automation.click', next, workflow))
                    .toMatchObject({ status: 'succeeded', navigationGenerationBefore: 1, navigationGenerationAfter: 1 });
                expect(await service.execute({
                    ...next, actionKind: 'click', requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'fixture' },
                    automationRequestId: 'agent-old-route',
                })).toMatchObject({ status: 'failed', errorCode: 'stale_navigation' });
            } finally { offRoute(); }

            const navigate = (path: string) => adapter.dispatchCommand({ ...filter, kind: 'navigate', commandId: `nav-${path}`,
                url: `http://127.0.0.1:${address.port}/${path}` }, { deadlineMs: Date.now() + 5_000 });
            const history = (kind: 'goBack' | 'goForward') => adapter.dispatchCommand({ ...filter, kind, commandId: kind },
                { deadlineMs: Date.now() + 5_000 });
            expect(await navigate('immediate')).toMatchObject({ status: 'dispatched', events: [{ navigationGeneration: generation + 1 }] });
            expect(await history('goBack')).toMatchObject({ status: 'dispatched', events: [{ navigationGeneration: generation + 2 }] });
            expect((await act('back-document', 'snapshot', generation + 2)).resultSummary?.visibleText).toMatch(/\ball$/);
            expect(await history('goForward')).toMatchObject({ status: 'dispatched', events: [{ navigationGeneration: generation + 3 }] });
            expect((await act('forward-document', 'snapshot', generation + 3)).resultSummary?.visibleText).toBe('First document contents');

            expect(await navigate('no-content')).toMatchObject({ status: 'failed', completion: 'known', error: { code: 'adapter_unavailable' } });
            expect(await navigate('download')).toMatchObject({ status: 'failed', completion: 'known', error: { code: 'adapter_unavailable' } });
            expect(await navigate('unreachable')).toMatchObject({ status: 'failed', completion: 'known', error: { code: 'adapter_unavailable' } });

            // Chromium still shows the error page of the address before for a moment, and that page ends a navigation sent at once.
            await expect.poll(async () => (await navigate('sometimes')).status, { timeout: 5_000 }).toBe('dispatched');
            rejectNavigation = true;
            const rejectedReload = await adapter.dispatchCommand({ ...filter, kind: 'reload', commandId: 'reload-no-content' },
                { deadlineMs: Date.now() + 5_000 });
            expect(rejectedReload).toMatchObject({ status: 'failed', completion: 'known', error: { code: 'adapter_unavailable' } });

            // Chromium evicts the no-store document when the cookie changes, so going back hits the 204 endpoint.
            expect(await navigate('evict-sometimes')).toMatchObject({ status: 'dispatched' });
            const rejectedBack = await history('goBack');
            expect(rejectedBack).toMatchObject({ status: 'failed', completion: 'known', error: { code: 'adapter_unavailable' } });

            expect(await open('never', 'never')).toMatchObject({ status: 'dispatched' });
            expect(await click('never', '#save', 250)).toMatchObject({ status: 'timed_out', errorCode: 'timed_out' });
            expect(await snapshot('never', 250)).toMatchObject({ status: 'timed_out', errorCode: 'timed_out' });
        } finally {
            service.dispose();
            try {
                await contextCapture.transport.dispatchBrowserCommand?.({ method: 'Browser.close' });
                await closed;
            } finally { await owner.dispose?.(); }
        }
    } finally {
        respond.resolve();
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        await closed;
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await rm(profile, { recursive: true, force: true, maxRetries: 8 });
    }
}, 60_000);
