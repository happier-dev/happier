// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ProjectsListOutputV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { mountDesignPage } from './mountDesignPage.js';

const { renderContext } = vi.hoisted(() => ({ renderContext: vi.fn() }));
vi.mock('@happier-dev/plugin-sdk/ui/client', () => ({ createPluginUiRenderContext: renderContext }));

async function mountHome(populated = false, projects: ProjectsListOutputV1['items'] = []) {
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
    const system = { v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '# Northstar', tokenModes: [],
        provenance: [], specimens: [], assets: [] };
    const rows = [
        { artifactId: 'pricing', header: { kind: work.kind, title: 'Pricing', projectKey: 'web' } },
        { artifactId: 'scratch', header: { kind: work.kind, title: 'Scratch' } },
        { artifactId: 'northstar', header: { kind: system.kind, title: 'Northstar' } },
    ];
    const executeAction = vi.fn(async (id: string, input: { artifactId?: string }, _options: unknown) => {
        if (id === DESIGN_ACTION_IDS.list) return { items: populated ? rows.slice(0, 2) : [] };
        if (id === DESIGN_ACTION_IDS.systemList) return { items: populated ? rows.slice(2) : [] };
        if (id === 'projects.list') return { items: projects, coverage: 'complete', truncated: false };
        if (id === DESIGN_ACTION_IDS.create) return { artifactId: 'scratch' };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.commentsList) return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        if (id === 'artifact.get') {
            const row = rows.find(row => row.artifactId === input.artifactId);
            return { artifact: { ...row, ownerAccountId: 'person', access: 'owner', seq: 1, createdAt: 1, updatedAt: 1,
                revision: { headerVersion: 1, bodyVersion: 1 }, body: JSON.stringify(row?.header.kind === system.kind ? system : work) } };
        }
        throw new Error(id);
    });
    const replacePageLocation = vi.fn(async (subPath: string) => ({ subPath }));
    renderContext.mockResolvedValue({
        surface: { mount: { kind: 'page' }, target: { kind: 'app' }, accountScope: { serverId: 'home', accountId: 'person' } },
        signal: lifetime.signal, hostApi: { executeAction, replacePageLocation },
    });
    await act(mountDesignPage);
    return { root, executeAction, replacePageLocation };
}

function button(root: HTMLElement, label: string) {
    const match = [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    expect(match, label).toBeDefined();
    return match!;
}

it('shows the Design Home empty state and reads only the two catalogs when opened', async () => {
    const { root, executeAction } = await mountHome();
    expect(root.querySelector('h1')?.textContent).toBe('Design');
    expect(root.textContent).toContain('Screens and design systems you and your agents shape together');
    expect(root.textContent).toContain('No design work yet.');
    expect(root.textContent).toContain('No design systems yet.');
    expect(executeAction.mock.calls.map(([id, input]) => [id, input])).toEqual([
        [DESIGN_ACTION_IDS.list, {}], [DESIGN_ACTION_IDS.systemList, {}],
    ]);
});

it('lists Project and Account Work alongside Design Systems and opens the existing Studio', async () => {
    const { root, executeAction, replacePageLocation } = await mountHome(true);
    button(root, 'Scratch');
    button(root, 'Northstar');
    await act(async () => button(root, 'Pricing').click());
    expect(root.querySelector('#work [data-dce-placement]')).not.toBeNull();
    expect(root.querySelector('#work')?.textContent).toContain('Pricing');
    expect(replacePageLocation).toHaveBeenCalledWith('work/pricing', expect.objectContaining({ backLocation: '' }));
    expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.get')).toHaveLength(1);
});

it('opens a saved Design System in its existing preview', async () => {
    const { root } = await mountHome(true);
    await act(async () => button(root, 'Northstar').click());
    expect(root.querySelector('[aria-label="Back"]')).not.toBeNull();
    expect(root.textContent).toContain('Tokens');
    expect(root.textContent).toContain('Soul');
});

it('creates and opens a scratch Work with no Project or Machine', async () => {
    const { root, executeAction, replacePageLocation } = await mountHome();
    await act(async () => button(root, 'New Design').click());
    expect(root.querySelector('select')?.selectedOptions[0]?.textContent).toBe('Personal scratch');
    const title = root.querySelector<HTMLInputElement>('input[name="title"]')!;
    title.value = 'Scratch';
    await act(async () => title.dispatchEvent(new Event('input', { bubbles: true })));
    await act(async () => root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.create, { title: 'Scratch' }, expect.anything());
    expect(replacePageLocation).toHaveBeenCalledWith('work/scratch', expect.objectContaining({ backLocation: '' }));
    expect(root.querySelector('#work [data-dce-placement]')).not.toBeNull();
});

it('creates Work in the selected existing Project using its accepted key and Source', async () => {
    const workspace = { serverId: 'home', workspaceId: 'checkout', machineId: 'machine', rootPath: '/repo' };
    const { root, executeAction } = await mountHome(false, [{
        serverId: 'home', rootPath: '/repo', label: 'Web', machineId: 'machine', workspaceAddress: workspace,
        projectKey: { serverId: 'home', id: 'checkout' }, project: { serverId: 'home', projectKey: 'web' },
        sourceId: 'web-source', hidden: false, pinned: false, listed: true, reachable: false, worktrees: [],
    }]);
    await act(async () => button(root, 'New Design').click());
    const picker = root.querySelector('select')!;
    expect([...picker.options].map(option => option.textContent)).toEqual(['Personal scratch', 'Web']);
    picker.value = 'web';
    root.querySelector<HTMLInputElement>('input[name="title"]')!.value = 'Campaign';
    await act(async () => root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.create, {
        title: 'Campaign', projectKey: 'web', projectSourceId: 'web-source',
    }, expect.anything());
});
