// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { mountDesignPage } from './mountDesignPage.js';

const { renderContext } = vi.hoisted(() => ({ renderContext: vi.fn() }));
vi.mock('@happier-dev/plugin-sdk/ui/client', () => ({ createPluginUiRenderContext: renderContext }));

it('cancels the superseded Work open and starts follow-up reads only for the selected Work', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = document.createElement('main');
    root.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    const lifetime = new AbortController();
    onTestFinished(async () => {
        await act(async () => lifetime.abort());
        root.remove();
        vi.unstubAllGlobals();
    });
    const work = createPricingWork();
    let firstRequest: AbortSignal | undefined;
    const executeAction = vi.fn(async (id: string, input: { artifactId?: string }, options: { signal: AbortSignal }) => {
        if (id === DESIGN_ACTION_IDS.list) return { items: ['First', 'Second'].map(artifactId => ({ artifactId, header: { title: artifactId } })) };
        if (id === 'artifact.get' && input.artifactId === 'First') {
            firstRequest = options.signal;
            return new Promise((_resolve, reject) => {
                options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
            });
        }
        if (id === 'artifact.get') return { artifact: { artifactId: input.artifactId, header: { kind: work.kind, title: 'Second' },
            ownerAccountId: 'owner', access: 'owner', body: JSON.stringify(work), revision: { headerVersion: 1, bodyVersion: 2 },
            seq: 1, createdAt: 1, updatedAt: 1 } };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.commentsList) return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        throw new Error(id);
    });
    renderContext.mockResolvedValue({
        surface: { mount: { kind: 'page' }, target: { kind: 'session', sessionId: 'session', project: { projectKey: 'project' } },
            accountScope: { serverId: 'home', accountId: 'owner' } },
        signal: lifetime.signal, hostApi: { executeAction },
    });
    await mountDesignPage();
    expect(executeAction.mock.calls.map(([id]) => id)).toEqual([DESIGN_ACTION_IDS.list]);
    const [first, second] = root.querySelectorAll<HTMLButtonElement>('#works button');
    await act(async () => first!.click());
    expect(firstRequest?.aborted).toBe(false);
    await act(async () => second!.click());
    expect(firstRequest?.aborted).toBe(true);
    expect(root.querySelector('[aria-label="Design canvas"]')).toBeTruthy();
    expect(executeAction.mock.calls.map(([id]) => id)).toEqual([
        DESIGN_ACTION_IDS.list, 'artifact.get', 'artifact.get', DESIGN_ACTION_IDS.settings, DESIGN_ACTION_IDS.commentsList,
    ]);
    expect(root.querySelector('#status')?.textContent).toBe('');
});

it('keeps only the active Figma import diagnostics and retires them with the page', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = document.createElement('main');
    root.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    const lifetime = new AbortController();
    onTestFinished(async () => {
        await act(async () => lifetime.abort());
        root.remove();
        vi.unstubAllGlobals();
    });
    const work = createPricingWork();
    let imports = 0;
    const executeAction = vi.fn(async (id: string, input: { artifactId?: string }) => {
        if (id === 'artifact.get') return { artifact: { artifactId: input.artifactId, header: { kind: work.kind, title: 'Imported' },
            ownerAccountId: 'owner', access: 'owner', body: JSON.stringify(work), revision: { headerVersion: 1, bodyVersion: 2 },
            seq: 1, createdAt: 1, updatedAt: 1 } };
        if (id === DESIGN_ACTION_IDS.importFigma) {
            imports += 1;
            return { artifactId: `import-${imports}`, diagnostics: imports === 3 ? [] : [{ code: 'unsupported_gradient', sourceNodeId: `node-${imports}` }] };
        }
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.commentsList) return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        throw new Error(id);
    });
    renderContext.mockResolvedValue({
        surface: { mount: { kind: 'page' }, target: { kind: 'project', projectKey: 'project' },
            accountScope: { serverId: 'home', accountId: 'owner' } },
        subPath: 'work/original', signal: lifetime.signal,
        hostApi: { executeAction, replacePageLocation: async () => {} },
    });
    await act(mountDesignPage);
    async function importFigma() {
        const input = root.querySelector<HTMLInputElement>('input[type=file]')!;
        Object.defineProperty(input, 'files', { value: [{ name: 'design.json', text: async () => '{}' }], configurable: true });
        await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    }
    const diagnostics = () => [...root.querySelectorAll('li')].map(row => row.textContent)
        .filter(row => row?.startsWith('unsupported gradient'));
    await importFigma();
    expect(diagnostics()).toEqual(['unsupported gradient · node-1']);
    await importFigma();
    expect(diagnostics()).toEqual(['unsupported gradient · node-2']);
    await importFigma();
    expect(diagnostics()).toEqual([]);
    await importFigma();
    expect(diagnostics()).toEqual(['unsupported gradient · node-4']);
    await act(async () => lifetime.abort());
    expect(diagnostics()).toEqual([]);
});
