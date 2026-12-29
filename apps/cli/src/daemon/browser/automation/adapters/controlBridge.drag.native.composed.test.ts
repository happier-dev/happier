import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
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
                const response = await cdp.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate', params: { expression, returnByValue: true } });
                return (response as { result: { value?: unknown } }).result.value;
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
