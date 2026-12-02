// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import type { ProjectsListOutputV1 } from '@happier-dev/plugin-sdk/actions';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { blendDesignSystem } from '../sources/blendDesignSystem.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { blockSandboxedFormSubmission } from '../testkit/sandboxedFormSubmission.js';

async function mountHome(populated = false, projects: ProjectsListOutputV1['items'] = [], width = 1440, createFailures = 0) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const previousWidth = window.innerWidth;
    window.innerWidth = width;
    const root = document.createElement('main');
    root.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    const lifetime = new AbortController();
    // The hosted frame has no `allow-forms`: a control that leans on native form submission does nothing here too.
    const sandbox = blockSandboxedFormSubmission();
    onTestFinished(async () => {
        sandbox.dispose();
        await act(async () => lifetime.abort());
        root.remove();
        window.innerWidth = previousWidth;
        vi.unstubAllGlobals();
    });
    const work = createPricingWork();
    const system = { v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '# Northstar', tokenModes: [
        { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-paper': '#FAF9F6', '--sc-ink': '#222222' } },
    ],
        provenance: [], specimens: [], assets: [] };
    const rows = [
        { artifactId: 'pricing', header: { kind: work.kind, title: 'Pricing', projectKey: 'web' } },
        { artifactId: 'scratch', header: { kind: work.kind, title: 'Scratch' } },
        { artifactId: 'northstar', header: { kind: system.kind, title: 'Northstar' } },
    ];
    const executeAction = vi.fn(async (id: string, input: { artifactId?: string; ref?: { artifactId: string } }, _options: unknown) => {
        if (id === DESIGN_ACTION_IDS.list) return { items: populated ? rows.slice(0, 2) : [] };
        if (id === DESIGN_ACTION_IDS.systemList) return { items: populated ? rows.slice(2) : [] };
        if (id === 'projects.list') return { items: projects, coverage: 'complete', truncated: false };
        if (id === DESIGN_ACTION_IDS.create) {
            if (createFailures-- > 0) throw Object.assign(new Error('Your Home is offline.'), { code: 'home_unreachable' });
            return { artifactId: 'scratch' };
        }
        if (id === DESIGN_ACTION_IDS.update) return { artifactId: input.ref?.artifactId, revision: { headerVersion: 2, bodyVersion: 2 } };
        if (id === DESIGN_ACTION_IDS.read) return {
            work: input.ref?.artifactId === 'pricing' ? work : { ...work, roots: [], nodes: {}, frames: {} },
        };
        if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as Parameters<typeof blendDesignSystem>[0] & typeof input);
        if (id === 'artifact.create') return { artifactId: 'imported' };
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
    await act(() => mountDesignPageFixture({
        surface: { mount: { kind: 'page' }, target: { kind: 'app' }, accountScope: { serverId: 'home', accountId: 'person' } },
        signal: lifetime.signal, hostApi: { executeAction, replacePageLocation },
    }));
    return { root, executeAction, replacePageLocation, sandbox };
}

function button(root: HTMLElement, label: string) {
    const match = [...root.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label);
    expect(match, label).toBeDefined();
    return match!;
}

it('shows the Design Home empty state and reads only the two catalogs when opened', async () => {
    const { root, executeAction } = await mountHome();
    expect(root.querySelector('h1')?.textContent).toBe('Design');
    expect(root.textContent).toContain('Screens and design systems you and your agents shape together');
    // First run is one invitation (Design Lab library-empty), not two bare "No … yet" lines.
    expect(root.querySelector('.dss-home-invite h2')?.textContent).toBe('Design right next to your code');
    expect(button(root, 'New design').className).toContain('primary');
    button(root, 'Import DESIGN.md');
    expect(root.textContent).not.toMatch(/No design (work|systems) yet/u);
    expect(root.querySelectorAll('select')).toHaveLength(0);
    expect(executeAction.mock.calls.map(([id, input]) => [id, input])).toEqual([
        [DESIGN_ACTION_IDS.list, {}], [DESIGN_ACTION_IDS.systemList, {}],
    ]);
});

it('H-5 presents real Work covers and system swatches and filters the loaded catalog', async () => {
    const { root } = await mountHome(true);
    expect(button(root, 'Pricing').querySelector('.dpc-host')?.shadowRoot?.textContent ?? '').toContain('Plans');
    expect(button(root, 'Northstar').textContent).toContain('Aa');
    expect(button(root, 'Northstar').textContent).toContain('2 tokens');
    await act(async () => button(root, 'Design systems 1').click());
    expect(button(root, 'Pricing').hidden).toBe(true);
    expect(button(root, 'Northstar')).toBeDefined();
    const search = root.querySelector<HTMLInputElement>('input[type=search]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'pricing');
        search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(button(root, 'Northstar').hidden).toBe(true);
    await act(async () => button(root, 'All 1').click());
    expect(button(root, 'Pricing')).toBeDefined();
});

it('L-4 shows project and frame metadata on phones and imports DESIGN.md through the Soul preview', async () => {
    const { root, executeAction } = await mountHome(true, [], 390);
    expect(button(root, 'Pricing').textContent).toMatch(/web.*\d+ frame/u);
    await act(async () => button(root, 'Import DESIGN.md').click());
    const picker = root.querySelector<HTMLInputElement>('input[type=file]')!;
    const markdown = '# Imported Soul\n\n## Voice\nShort and clear.';
    // jsdom's File implementation lacks Blob.text().
    const file = Object.assign(new File([markdown], 'DESIGN.md'), { text: async () => markdown });
    Object.defineProperty(picker, 'files', { value: [file] });
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    expect(root.querySelector('h1')?.textContent).toBe('Imported Soul');
    await act(async () => button(root, 'Soul').click());
    expect(root.textContent).toContain('Short and clear.');
    await act(async () => button(root, 'Save').click());
    expect(executeAction).toHaveBeenCalledWith('artifact.create', {
        header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Imported Soul' }, body: expect.stringContaining('Short and clear.'),
    }, expect.anything());
    expect(root.querySelector('h1')?.textContent).toBe('Design');
});

it('H-4 keeps Type and Colour alongside Components in the phone Specimens tab', async () => {
    const { root } = await mountHome(true, [], 390);
    await act(async () => button(root, 'Northstar').click());
    await act(async () => button(root, 'Specimens').click());
    const specimens = root.querySelector('[aria-label="System specimens"]');
    expect(specimens?.textContent ?? '').toContain('Display');
    expect(specimens?.textContent).toContain('Plans that grow');
    expect(specimens?.textContent).toContain('Colour and contrast');
    expect(specimens?.textContent).toContain('Foreground');
});

it('L-3 puts the Back control and the system heading in the same phone toolbar', async () => {
    const { root } = await mountHome(true, [], 390);
    await act(async () => button(root, 'Northstar').click());
    const back = button(root, 'Back');
    expect(back.closest('header')?.querySelector('h1')?.textContent).toBe('Northstar');
    await act(async () => back.click());
    expect(root.querySelector('h1')?.textContent).toBe('Design');
});

it('lists Project and Account Work alongside Design Systems and opens the existing Studio', async () => {
    const { root, executeAction, replacePageLocation } = await mountHome(true);
    button(root, 'Scratch');
    button(root, 'Northstar');
    await act(async () => button(root, 'Pricing').click());
    expect(root.querySelector('#work [data-dce-placement]')).not.toBeNull();
    expect(root.querySelector('#work')?.textContent).toContain('Pricing');
    expect(replacePageLocation).toHaveBeenCalledWith('work/pricing', expect.objectContaining({ backLocation: '' }));
    expect(executeAction.mock.calls.filter(([id, input]) => id === 'artifact.get' && input.artifactId === 'pricing')).toHaveLength(1);
});

it('opens a saved Design System in its existing preview', async () => {
    const { root } = await mountHome(true);
    await act(async () => button(root, 'Northstar').click());
    expect(root.querySelector('[aria-label="Back"]')).not.toBeNull();
    expect(root.textContent).toContain('Tokens');
    expect(root.textContent).toContain('Soul');
});

it('New design creates an Untitled Work at once and opens it in the Studio, with no form and no native submit', async () => {
    const { root, executeAction, replacePageLocation, sandbox } = await mountHome();
    await act(async () => button(root, 'New design').click());
    expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.create, { title: 'Untitled design' }, expect.anything());
    expect(replacePageLocation).toHaveBeenCalledWith('work/scratch', expect.objectContaining({ backLocation: '' }));
    expect(root.querySelector('#work [data-dce-placement]')).not.toBeNull();
    expect(root.querySelector('form[aria-label="New design"], select')).toBeNull();
    expect(sandbox.blocked.count).toBe(0);
});

it('keeps a failed New design on screen with its cause and creates the Work on Retry', async () => {
    const { root, executeAction } = await mountHome(true, [], 1440, 1);
    await act(async () => button(root, 'New design').click());
    const banner = root.querySelector('[role="alert"].dss-home-banner');
    expect(banner?.textContent).toContain('Your Home is offline.');
    expect(root.querySelector('#work [data-dce-placement]')).toBeNull();
    await act(async () => button(banner as HTMLElement, 'Retry').click());
    expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.create)).toHaveLength(2);
    expect(root.querySelector('#work [data-dce-placement]')).not.toBeNull();
});

it('sorts and filters through Happier controls, never a native select', async () => {
    const { root } = await mountHome(true);
    expect(root.querySelectorAll('select')).toHaveLength(0);
    const titles = () => [...root.querySelectorAll<HTMLButtonElement>('.dss-home-card:not(.sk)')]
        .filter(card => !card.hidden).map(card => card.getAttribute('aria-label'));
    await act(async () => button(root, 'Sort designs: Recently edited').click());
    const menu = root.querySelector('[role="menu"][aria-label="Sort designs"]')!;
    expect([...menu.querySelectorAll('[role="menuitemradio"]')].map(item => [item.textContent, item.getAttribute('aria-checked')]))
        .toEqual([['Recently edited', 'true'], ['Name', 'false']]);
    await act(async () => (menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[1]!).click());
    expect(root.querySelector('[role="menu"][aria-label="Sort designs"]')).toBeNull();
    button(root, 'Sort designs: Name');
    expect(titles()).toEqual(['Pricing', 'Scratch', 'Northstar']);
});

it('shows a section invitation when only one catalog is empty', async () => {
    const { root } = await mountHome(true);
    await act(async () => button(root, 'Design systems 1').click());
    expect(root.querySelector('.dss-home-empty')).toBeNull();
    const search = root.querySelector<HTMLInputElement>('input[type=search]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'nothing like this');
        search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(root.querySelector('.dss-home-none')?.textContent).toBe('No matching designs.');
});

it('renames the opened Work and links it to a Project from the Studio title through work/update', async () => {
    const workspace = { serverId: 'home', workspaceId: 'checkout', machineId: 'machine', rootPath: '/repo' };
    const { root, executeAction } = await mountHome(true, [{
        serverId: 'home', rootPath: '/repo', label: 'Web', machineId: 'machine', workspaceAddress: workspace,
        projectKey: { serverId: 'home', id: 'checkout' }, project: { serverId: 'home', projectKey: 'web' },
        sourceId: 'web-source', hidden: false, pinned: false, listed: true, reachable: false, worktrees: [],
    }]);
    await act(async () => button(root, 'Scratch').click());
    const band = root.querySelector('#work .dce-band')!;
    expect(band.querySelectorAll('select')).toHaveLength(0);
    await act(async () => button(band as HTMLElement, 'Scratch: rename or link to a Project').click());
    const name = root.querySelector<HTMLInputElement>('[role="dialog"][aria-label="Name and Project"] input[name="title"]')!;
    expect(name.value).toBe('Scratch');
    name.value = 'Campaign';
    await act(async () => name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.update, {
        ref: { serverId: 'home', artifactId: 'scratch' }, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, title: 'Campaign',
    }, expect.anything());
    expect(band.querySelector('.dce-title')?.textContent).toContain('Campaign');
    await act(async () => button(band as HTMLElement, 'Campaign: rename or link to a Project').click());
    const projects = root.querySelector('[role="menu"][aria-label="Project"]')!;
    expect([...projects.querySelectorAll('[role="menuitemradio"]')].map(item => [item.textContent, item.getAttribute('aria-checked')]))
        .toEqual([['Not linked to a Project', 'true'], ['Web', 'false']]);
    await act(async () => (projects.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[1]!).click());
    expect(executeAction).toHaveBeenLastCalledWith(DESIGN_ACTION_IDS.update, {
        ref: { serverId: 'home', artifactId: 'scratch' }, expectedRevision: { headerVersion: 2, bodyVersion: 2 },
        projectKey: 'web', projectSourceId: 'web-source',
    }, expect.anything());
    expect(root.querySelector('[role="dialog"][aria-label="Name and Project"]')).toBeNull();
});
