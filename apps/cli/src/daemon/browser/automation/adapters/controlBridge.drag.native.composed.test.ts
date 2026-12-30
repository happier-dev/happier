import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { buildInjectedBrowserDiagnosticsRuntimeScript } from '@happier-dev/peer-mediation/browser/collector/build';
import { expect, it, vi } from 'vitest';
import { connectBrowserSidecarCdpTransport } from '../../sidecar/cdpTransport';
import { createBrowserSidecarCdpControlAdapter } from '../../sidecar/controlAdapter';
import { createControlAdapterAutomationTransport } from './controlBridge';

const executable = process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE;
const fixture = `
<style>
  section { display: flex; gap: 120px; }
  section > div { width: 120px; height: 75px; user-select: none; }
</style>
<section><div id="pointer">Item</div><div id="reorder">Destination</div></section>
<section><div id="native" draggable="true">Item</div><div id="drop">Destination</div></section>
<script>
  let held = false;
  pointer.onmousedown = () => { held = true; };
  document.onmouseup = () => { held = false; };
  reorder.onmousemove = event => {
    if (held && event.buttons === 1) reorder.append(pointer);
  };
  window.pointerHeld = () => held;
  native.ondragstart = event => event.dataTransfer.setData('text/plain', 'fixture-item');
  drop.ondragover = event => event.preventDefault();
  drop.ondrop = event => {
    event.preventDefault();
    drop.textContent = event.dataTransfer.getData('text/plain');
  };
</script>`;

it.skipIf(!executable)('moves pointer-driven items, releases canceled input, and delivers native drag data', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'happier-native-drag-'));
    const child = spawn(executable!, ['--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
        { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    try {
        const cdp = await connectBrowserSidecarCdpTransport({ pipe: { writable: child.stdio[3] as Writable, readable: child.stdio[4] as Readable } });
        const view = { browserSessionId: 'native-drag', viewId: 'page' };
        const adapter = createBrowserSidecarCdpControlAdapter({ ...view, sidecarId: 'native', transport: cdp });
        try {
            await adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', focus: true, platform: 'web',
                target: { kind: 'externalUrl', targetId: 'fixture', url: 'about:blank' } });
            const handle = adapter.resolvePageHandle(view)!;
            const evaluate = async (expression: string): Promise<unknown> => {
                const response = await cdp.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } });
                const { result, exceptionDetails } = response as { result: { value?: unknown }; exceptionDetails?: unknown };
                if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails));
                return result.value;
            };
            await evaluate(`document.open(); document.write(${JSON.stringify(fixture)}); document.close()`);
            await vi.waitFor(async () => expect(await evaluate('Boolean(window.pointerHeld)')).toBe(true));
            let cancelAfterPress: AbortController | undefined;
            const transport = {
                ...cdp,
                async dispatchPageCommand(command: Parameters<typeof cdp.dispatchPageCommand>[0]) {
                    const result = await cdp.dispatchPageCommand(command);
                    if (command.method === 'Input.dispatchMouseEvent' && command.params?.type === 'mousePressed') cancelAfterPress?.abort();
                    return result;
                },
            };
            const bridge = createControlAdapterAutomationTransport({ adapter, contextCapture: {
                transport, resolvePageHandle: adapter.resolvePageHandle, getNavigationState: adapter.getNavigationState,
            } });
            const drag = (from: string, to: string, signal?: AbortSignal) => bridge.dispatchInputCommand!({
                ...view, actionKind: 'drag', navigationGeneration: adapter.getNavigationState(view)?.navigationGeneration ?? 0,
                payload: { from, to }, signal,
            });

            cancelAfterPress = new AbortController();
            const canceled = await drag('#pointer', '#reorder', cancelAfterPress.signal);
            const heldAfterCancel = await evaluate('window.pointerHeld()');
            cancelAfterPress = undefined;
            const reordered = await drag('#pointer', '#reorder');
            const reorderedItem = await evaluate('document.querySelector("#reorder > #pointer")?.id');
            const dropped = await drag('#native', '#drop');
            const receivedData = await evaluate('document.querySelector("#drop").textContent');
            expect({ canceled, heldAfterCancel, reordered, reorderedItem, dropped, receivedData }).toMatchObject({
                canceled: { ok: false, errorCode: 'user_canceled', interruptionCompletion: 'stopped' },
                heldAfterCancel: false, reordered: { ok: true }, reorderedItem: 'pointer',
                dropped: { ok: true }, receivedData: 'fixture-item',
            });

            const generation = adapter.getNavigationState(view)?.navigationGeneration ?? 0;
            const collector = { collectorId: 'fixture', nonce: 'pointer-fixture', version: '1.0.0' };
            const collectorScript = buildInjectedBrowserDiagnosticsRuntimeScript(JSON.stringify({
                ...view, navigationGeneration: generation, desktopIpcDelivery: true, collector,
            }));
            await evaluate(`window.ipc = { postMessage: value => { window.lastReply = JSON.parse(value); } };
                eval(${JSON.stringify(collectorScript)})`);
            let sequence = 0;
            for (const carrier of ['managed', 'mounted'] as const) {
                const runCommand = (actionKind: 'hover' | 'drag' | 'scroll', payload: Record<string, unknown>) => {
                    if (carrier === 'managed') return bridge.dispatchInputCommand!({
                        ...view, actionKind, navigationGeneration: generation, payload,
                    });
                    return evaluate(`(() => {
                        window.lastReply = undefined;
                        window.__happierBrowserRuntime.modules.automation.execute(${JSON.stringify({
                            ...view, navigationGeneration: generation, v: 1, kind: 'browser.injectedRuntime.command',
                            runtimeId: `${view.browserSessionId}:${view.viewId}:${generation}`,
                            collectorId: collector.collectorId, nonce: collector.nonce, commandId: `pointer-${++sequence}`,
                            capabilityVersion: '1.0.0', module: 'automation', commandName: actionKind, payload,
                        })});
                        return { ok: lastReply?.ok, errorCode: lastReply?.errorCode };
                    })()`);
                };
                const render = (visibleDuplicate?: string) => evaluate(`(async () => {
                    document.body.innerHTML = \`
                    <button class="hover" id="other-hover" hidden>Other</button><button id="hover" class="hover">Hover</button>
                    <div style="display:flex;gap:100px">
                        <div class="source" id="other-source" style="width:100px;height:60px" draggable="true" hidden>Other</div>
                        <div class="destination" id="other-destination" style="width:100px;height:60px" hidden>Other</div>
                        <div id="source" class="source" style="width:100px;height:60px" draggable="true" tabindex="0">Source</div>
                        <div id="destination" class="destination" style="width:100px;height:60px">Target</div>
                    </div>
                    <div class="pane" id="other-pane" style="height:40px;width:200px;overflow:auto" hidden><div style="height:250px"></div></div>
                    <div class="pane" data-testid="pane" style="height:40px;width:200px;overflow:auto"><div style="height:250px"></div></div>
                    <div style="height:250vh"></div>
                \`;
                    const duplicate = document.getElementById(${JSON.stringify(visibleDuplicate ?? '')});
                    if (duplicate) duplicate.hidden = false;
                    if (duplicate?.id === 'other-destination') document.querySelector('#source').style.marginTop = '150vh';
                    document.querySelector('#source').ondragstart = e => e.dataTransfer.setData('text/plain', 'moved');
                    document.querySelector('#destination').ondragover = e => e.preventDefault();
                    document.querySelector('#destination').ondrop = e => { e.preventDefault(); e.target.textContent = e.dataTransfer.getData('text/plain'); };
                    window.scrollTo(0, 0);
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                    pointerEffects.length = 0;
                })()`);
                await evaluate(`
                    window.pointerEffects = [];
                    window.pointerFixture = new AbortController();
                    for (const name of ['mouseover', 'mousedown', 'mousemove', 'dragstart', 'drop', 'focusin', 'wheel']) {
                        document.addEventListener(name, e => pointerEffects.push([name, e.target.id]), { signal: pointerFixture.signal });
                    }
                `);
                const scrollPosition = () => evaluate(`[document.querySelector('[data-testid=pane]').scrollTop,
                    document.querySelector('#other-pane').scrollTop, scrollY]`);
                const pointerEffects = () => evaluate('window.pointerEffects');
                const scenarios = [
                    ['hover', 'hover', { selector: '.hover' }, 'other-hover'],
                    ['drag source', 'drag', { from: '.source', to: '#destination' }, 'other-source'],
                    ['drag destination', 'drag', { from: '#source', to: '.destination' }, 'other-destination'],
                    ['scroll', 'scroll', { selector: '.pane', deltaY: 28 }, 'other-pane'],
                ] as const;
                for (const [label, action, payload, duplicate] of scenarios) {
                    const hidden = `${carrier} ${label} with a hidden first match`;
                    await render();
                    expect.soft(await runCommand(action, payload), hidden).toMatchObject({ ok: true });
                    if (action === 'hover') {
                        expect.soft(await pointerEffects(), hidden).toContainEqual(['mousemove', 'hover']);
                    } else if (action === 'drag') {
                        expect.soft(await evaluate('document.querySelector("#destination").textContent'), hidden).toBe('moved');
                    } else {
                        const scrolled = await vi.waitFor(async () => {
                            const position = await scrollPosition();
                            expect(position).toEqual([28, 0, 0]);
                            return position;
                        }).catch(scrollPosition);
                        expect.soft(scrolled, hidden).toEqual([28, 0, 0]);
                    }

                    const visible = `${carrier} ${label} with two visible matches`;
                    await render(duplicate);
                    expect.soft(await runCommand(action, payload), visible).toMatchObject({ ok: false, errorCode: 'selector_ambiguous' });
                    expect.soft(await pointerEffects(), visible).toEqual([]);
                    expect.soft(await scrollPosition(), visible).toEqual([0, 0, 0]);
                }
                await render();
                expect(await runCommand('scroll', { deltaY: 28 })).toMatchObject({ ok: true });
                await vi.waitFor(async () => expect(await scrollPosition()).toEqual([0, 0, 28]));
                await render();
                expect.soft(await runCommand('scroll', { kind: 'testId', testId: 'absent', deltaY: 28 }))
                    .toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                expect.soft(await scrollPosition()).toEqual([0, 0, 0]);
                await evaluate('window.pointerFixture.abort()');
            }
        } finally {
            adapter.dispose();
            cdp.dispose();
        }
    } finally {
        child.kill('SIGTERM');
        await closed;
        await rm(profile, { recursive: true, force: true });
    }
});
