// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/plugin-sdk/ui/client';
import type { MountedRenderGuestTransport, MountedRenderRequestV1, MountedRenderResponseV1 } from '@happier-dev/plugin-sdk/ui/client';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import type { JsonValue } from '@happier-dev/plugin-sdk';

import { renderFiniteDocuments } from '../../../../../apps/cli/src/daemon/browser/sidecar/finiteRender.js';
import type { BrowserSidecarCdpEventSubscriber } from '../../../../../apps/cli/src/daemon/browser/sidecar/controlAdapter.js';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { runDesignRenderAction, type DesignRenderEffects } from '../actions/designRenderActions.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { connectMountedDesignRender } from '../render/mountedDesignRender.js';
import { mountDesignEditor } from './mountDesignEditor.js';

const shape = (left: number, paint = 'background-color:black') =>
    `<div style="position:absolute;left:${left}px;top:0;width:150px;height:60px;${paint}"></div>`;
const text = '<div style="position:absolute;left:8px;top:8px;width:62px;height:19px;color:black;font-size:16px">Caption</div>';

// jsdom supplies DOM and computed inline paint. Only the native layout, style loading,
// mounted transport and Chrome CDP boundary are supplied by the fixture.
function installLayout(window: Window & typeof globalThis) {
    return vi.spyOn(window.Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const { style } = this as HTMLElement;
        return new window.DOMRect(parseFloat(style?.left) || 0, parseFloat(style?.top) || 0,
            parseFloat(style?.width) || 0, parseFloat(style?.height) || 0);
    });
}

const render: DesignRenderEffects['render'] = async frames => {
    const page = { sessionId: 'render-session', targetId: 'render-target' };
    let notify: BrowserSidecarCdpEventSubscriber | undefined;
    let host: HTMLElement | undefined;
    try {
        return await renderFiniteDocuments({
            resolvePageHandle: () => page,
            subscribeCdpEvents(listener) {
                notify = listener;
                return () => { notify = undefined; };
            },
            transport: {
                closed: new Promise(() => {}),
                async dispatchPageCommand({ method, params }) {
                    if (method === 'Page.navigate') {
                        const markup = await (await fetch(String(params?.url))).text();
                        const parsed = new DOMParser().parseFromString(markup, 'text/html');
                        host = parsed.querySelector<HTMLElement>('[data-sc-finite-host]')!;
                        const template = host.querySelector('template')!;
                        host.attachShadow({ mode: 'open' }).append(template.content);
                        document.body.append(host);
                        notify?.({ sessionId: page.sessionId, method: 'Page.lifecycleEvent', params: { name: 'load', loaderId: 'work' } });
                        return { loaderId: 'work' };
                    }
                    if (method === 'Runtime.evaluate') {
                        if (params?.awaitPromise) return { result: { value: true } };
                        // Evaluate the actual serialised collector emitted by the daemon.
                        const value: unknown = Function('document', `return ${String(params?.expression)}`)(document);
                        return { result: { value } };
                    }
                    return {};
                },
            },
        }, async () => page, frames);
    } finally {
        host?.remove();
    }
};

it.each([
    { name: 'over a solid sibling', markup: shape(0) + text, paper: 'white', contrast: 'issues', label: 'Issues', issue: 'low_contrast' },
    { name: 'beside a solid sibling', markup: shape(160) + text, paper: 'white', contrast: 'passed', label: 'Passed', issue: undefined },
    { name: 'over a solid ancestor', markup: shape(160) + text, paper: 'black', contrast: 'issues', label: 'Issues', issue: 'low_contrast' },
    { name: 'over a partly covering sibling', markup: shape(30) + text, paper: 'white', contrast: 'not_checked', label: 'Not checked', issue: 'contrast_not_checked' },
    { name: 'over a gradient', markup: shape(0, 'background-image:linear-gradient(black,white)') + text, paper: 'white', contrast: 'not_checked', label: 'Not checked', issue: 'contrast_not_checked' },
    { name: 'over a white sibling on black paper', markup: shape(0, 'background-color:white') + text, paper: 'black',
        contrast: 'passed', label: 'Passed', issue: undefined },
    { name: 'over a blended sibling', markup: shape(0, 'background-color:black;mix-blend-mode:multiply') + text, paper: 'white',
        contrast: 'not_checked', label: 'Not checked', issue: 'contrast_not_checked' },
    { name: 'over layered shapes', markup: shape(0) + shape(2, 'background-color:rgba(255,255,255,.5)') + text, paper: 'white', contrast: 'not_checked', label: 'Not checked', issue: 'contrast_not_checked' },
    { name: 'under a foreground sibling', markup: text + shape(0), paper: 'white', contrast: 'not_checked', label: 'Not checked', issue: 'contrast_not_checked' },
])('reports contrast $name through Studio and the Agent Action on the saved Work', async ({ markup, paper, contrast, label, issue }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('CSS', { supports: () => true });
    const restoreLayout = installLayout(window);
    const userAgent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/617.1');
    const sheets = vi.spyOn(HTMLLinkElement.prototype, 'sheet', 'get').mockReturnValue({} as CSSStyleSheet);
    const fonts = Object.getOwnPropertyDescriptor(document, 'fonts');
    Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new Set(), {
        status: 'loaded', addEventListener() {}, removeEventListener() {},
    }) });
    const viewport = { id: 'desktop', name: 'Desktop', width: 320, height: 120 };
    const body = JSON.stringify(DesignWorkV1Schema.parse({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Caption', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, viewportId: viewport.id,
            stylesheet: '', styles: { 'background-color': paper }, layerTree: importDesignHtml(markup) } },
        viewports: [viewport], themeModes: [], assets: [],
    }));
    const saved = { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 }, body };
    const opened = { ...saved, title: 'Caption', work: DesignWorkV1Schema.parse(JSON.parse(saved.body)) };
    const lifetime = new AbortController();
    const host = document.createElement('main');
    document.body.append(host);
    let detach: (() => void) | undefined;
    onTestFinished(async () => {
        await act(async () => detach?.());
        lifetime.abort();
        host.remove();
        if (fonts) Object.defineProperty(document, 'fonts', fonts);
        else Reflect.deleteProperty(document, 'fonts');
        sheets.mockRestore();
        userAgent.mockRestore();
        restoreLayout.mockRestore();
        vi.unstubAllGlobals();
    });

    let deliver: ((message: unknown) => void) | undefined;
    let reply: ((response: MountedRenderResponseV1) => void) | undefined;
    const transport: MountedRenderGuestTransport = {
        send(message) { if (message.kind === 'result') reply?.(message.response); },
        subscribe(listener) { deliver = listener; return () => { deliver = undefined; }; },
    };
    const mountedRender = connectMountedDesignRender({ context: { [PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY]: transport },
        document, signal: lifetime.signal, requesterAccountId: 'designer' });
    const unused = async () => { throw new Error('This check does not read a checkout or persist media'); };
    const agent: DesignRenderEffects = {
        requesterAccountId: 'designer', signal: lifetime.signal, open: async () => ({ artifact: saved }),
        openRepo: unused, persist: unused, render,
        reverse: async () => ({ v: 1, status: 'unavailable', reason: 'mount_unavailable' }),
    };
    const studio: DesignRenderEffects = { ...agent, open: unused, render: unused,
        reverse: (request: MountedRenderRequestV1) => new Promise(resolve => {
            reply = resolve;
            deliver?.({ kind: 'capture', requestId: 'check', request });
        }),
    };
    let submitted: JsonValue = null;
    await act(async () => {
        detach = mountDesignEditor({ element: host, signal: lifetime.signal, chrome: 'studio', canEdit: true, serverId: 'home',
            opened, mountedRender, onStatus() {},
            async executeAction(id, input) {
                if (id === 'discussion.list') return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
                expect(id).toBe(DESIGN_ACTION_IDS.lint);
                submitted = input;
                return runDesignRenderAction(DESIGN_ACTION_IDS.lint, input, studio);
            },
        });
    });
    async function click(label: string) {
        const button = [...host.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label);
        expect(button, label).toBeDefined();
        await act(async () => button!.click());
    }
    await click('Export / Code');
    await click('Image');
    await click('Run checks');
    expect(submitted).toMatchObject({ ref: { serverId: 'home', artifactId: saved.artifactId }, revision: saved.revision });
    const agentReport = await runDesignRenderAction(DESIGN_ACTION_IDS.lint, submitted, agent);
    expect.soft(agentReport).toMatchObject({ placement: 'daemon', checks: { contrast },
        issues: issue ? [expect.objectContaining({ code: issue })] : [],
    });
    expect(host.querySelector('[aria-label="Design checks"]')?.textContent).toContain(`Contrast AA: ${label}`);
});
