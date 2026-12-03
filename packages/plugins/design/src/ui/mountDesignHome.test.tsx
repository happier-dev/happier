// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1, type ProjectsListOutputV1 } from '@happier-dev/plugin-sdk/actions';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { PluginHostedWebArtifactBinaryOperationV1 } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignPackageAssetV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { blendDesignSystem } from '../sources/blendDesignSystem.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { blockSandboxedFormSubmission } from '../testkit/sandboxedFormSubmission.js';
import { frameIdsUnder } from './editor/designWorkProjection.js';

type HomeScenario = Readonly<{ colorScheme?: 'light' | 'dark'; packagedSystem?: boolean; packagedWorks?: boolean; projectKey?: string }>;

const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aezQAAAAASUVORK5CYII='), char => char.charCodeAt(0));

async function mountHome(populated = false, projects: ProjectsListOutputV1['items'] = [], width = 1440, createFailures = 0,
    scenario: HomeScenario = {}) {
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
        { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-paper': '#172820', '--sc-ink': '#F4F5F6' } },
    ],
        provenance: [], specimens: [], assets: [] };
    // A design system saved as a Design package (assets alongside) arrives as a blob reference, not a JSON body.
    const systemBytes = encodeDesignPackageV1({ snapshot: JSON.stringify(system), assets: [], fontFaces: [] });
    const packagedSystem = { mime: DESIGN_PACKAGE_MIME_V1, blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf',
        sizeBytes: systemBytes.length, sha256: computeSha256HexDigest(systemBytes) };
    // M-N2 fixtures: a Work whose first frame draws a packaged PNG, and a sparse one-frame Work (one small Rectangle).
    const image = createDesignPackageAssetV1('image/png', PNG);
    const imageWork = createPricingWork();
    const imageFrame = imageWork.frames[imageWork.roots.flatMap(id => frameIdsUnder(imageWork, id))[0]!]!;
    imageFrame.layerTree.nodes['swatch'] = { kind: 'element', namespace: 'html', tag: 'img', children: [],
        attributes: { alt: 'Landing image swatch' }, styles: {}, assetId: image.assetId };
    imageFrame.layerTree.roots = ['swatch', ...imageFrame.layerTree.roots];
    imageWork.assets = [image.assetId];
    const sparseWork = createPricingWork();
    const sparseFrame = sparseWork.frames[sparseWork.roots.flatMap(id => frameIdsUnder(sparseWork, id))[0]!]!;
    sparseFrame.layerTree = importDesignHtml('<div data-name="Rectangle" style="width: 160px; height: 100px; background: #ffffff"></div>');
    const packaged = (bytes: Uint8Array) => ({ mime: DESIGN_PACKAGE_MIME_V1, blobId: '5b0f3a52-8f3d-4d65-9a43-0f6f8f0b6c11',
        sizeBytes: bytes.length, sha256: computeSha256HexDigest(bytes) });
    const workBytes = new Map(scenario.packagedWorks ? [
        ['pricing', encodeDesignPackageV1({ snapshot: JSON.stringify(imageWork), assets: [image], fontFaces: [] })],
        ['scratch', encodeDesignPackageV1({ snapshot: JSON.stringify(sparseWork), assets: [], fontFaces: [] })],
    ] : []);
    // Host boundary contract: the page's byte carrier holds one opened Artifact; opening another releases the previous read.
    let opened: string | undefined;
    const binaryRequest = vi.fn(async (operation: PluginHostedWebArtifactBinaryOperationV1) => {
        if (operation.operation !== 'artifact.blob.read') return { kind: 'data', value: 'released' };
        const { artifactId } = operation.arguments[0];
        if (opened !== artifactId) return { kind: 'error', error: { code: 'artifact_blob_stage_unavailable' } };
        opened = undefined;
        return { kind: 'data', value: encodeBase64(workBytes.get(artifactId) ?? systemBytes) };
    });
    const rows = [
        { artifactId: 'pricing', header: { kind: work.kind, title: 'Pricing', projectKey: scenario.projectKey ?? 'web' } },
        { artifactId: 'scratch', header: { kind: work.kind, title: 'Scratch' } },
        { artifactId: 'northstar', header: { kind: system.kind, title: 'Northstar' } },
    ];
    const executeAction = vi.fn(async (id: string, input: { artifactId?: string; ref?: { artifactId: string }; kind?: string }, _options: unknown) => {
        // Design's catalogs are the host's Artifact listings; `work/list` and `system/list` wait on a Machine receiver.
        if (id === 'artifact.list') return { items: populated ? rows.filter(row => row.header.kind === input.kind) : [] };
        if (id === 'projects.list') return { items: projects, coverage: 'complete', truncated: false };
        if (id === DESIGN_ACTION_IDS.create) {
            if (createFailures-- > 0) throw Object.assign(new Error('Your Home is offline.'), { code: 'home_unreachable' });
            return { artifactId: 'scratch' };
        }
        if (id === DESIGN_ACTION_IDS.update) return { artifactId: input.ref?.artifactId, revision: { headerVersion: 2, bodyVersion: 2 } };
        if (id === SESSION_INPUT_HANDOFF_ACTION_ID_V1) return { kind: 'sendResult' };
        if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as Parameters<typeof blendDesignSystem>[0] & typeof input);
        if (id === 'artifact.create') return { artifactId: 'imported' };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.commentsList) return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
        if (id === 'artifact.get') {
            opened = undefined;
            await Promise.resolve();
            const row = rows.find(row => row.artifactId === input.artifactId);
            const isSystem = row?.header.kind === system.kind;
            const bytes = workBytes.get(input.artifactId!);
            opened = input.artifactId;
            return { artifact: { ...row, ownerAccountId: 'person', access: 'owner', seq: 1, createdAt: 1, updatedAt: 1,
                revision: { headerVersion: 1, bodyVersion: 1 },
                body: bytes ? packaged(bytes) : isSystem && scenario.packagedSystem ? packagedSystem : JSON.stringify(isSystem ? system : work) } };
        }
        throw new Error(id);
    });
    const replacePageLocation = vi.fn(async (subPath: string) => ({ subPath }));
    // The host pushes its context (the shell's theme toggle) to the one `watchContext` subscriber.
    let pushContext: ((surface: { colorScheme: 'light' | 'dark' }) => void) | undefined;
    const watchContext = vi.fn(async (listener: typeof pushContext) => { pushContext = listener; return { dispose: () => {} }; });
    await act(() => mountDesignPageFixture({
        surface: { mount: { kind: 'page' }, target: { kind: 'app' }, accountScope: { serverId: 'home', accountId: 'person' },
            colorScheme: scenario.colorScheme ?? 'light' },
        signal: lifetime.signal, hostApi: { executeAction, replacePageLocation, watchContext },
        [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: {
            kind: 'available', acquireTransport: async () => ({ request: binaryRequest }),
        },
    }));
    const setColorScheme = (colorScheme: 'light' | 'dark') => act(async () => pushContext?.({ colorScheme }));
    const resizeTo = (next: number) => act(async () => {
        window.innerWidth = next;
        window.dispatchEvent(new Event('resize'));
    });
    return { root, executeAction, replacePageLocation, sandbox, binaryRequest, setColorScheme, resizeTo };
}

function headerControls(root: HTMLElement) {
    return [...root.querySelectorAll('.dss-home .dss-sh1 button')].map(item => item.getAttribute('aria-label') ?? item.textContent?.trim());
}

const WEB_PROJECT: ProjectsListOutputV1['items'][number] = {
    serverId: 'home', rootPath: '/repo', label: 'happier-web', machineId: 'machine',
    workspaceAddress: { serverId: 'home', workspaceId: 'checkout', machineId: 'machine', rootPath: '/repo' },
    projectKey: { serverId: 'home', id: 'checkout' }, project: { serverId: 'home', projectKey: '0eb7b4c9-92c9-4941-9259-3aafa895474a' },
    sourceId: 'web-source', hidden: false, pinned: false, listed: true, reachable: true, worktrees: [],
};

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
        ['artifact.list', { kind: 'design_work.v1' }], ['artifact.list', { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 }],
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
    const { root, executeAction } = await mountHome(true, [{ ...WEB_PROJECT, project: { serverId: 'home', projectKey: 'web' } }], 390);
    expect(button(root, 'Pricing').textContent).toMatch(/happier-web.*\d+ frame/u);
    await act(async () => button(root, 'More actions').click());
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
    const pricingReads = () => executeAction.mock.calls.filter(([id, input]) => id === 'artifact.get' && input.artifactId === 'pricing').length;
    const coverReads = pricingReads();
    await act(async () => button(root, 'Pricing').click());
    expect(root.querySelector('#work [data-dce-placement]')).not.toBeNull();
    expect(root.querySelector('#work')?.textContent).toContain('Pricing');
    expect(replacePageLocation).toHaveBeenCalledWith('work/pricing', expect.objectContaining({ backLocation: '' }));
    expect(pricingReads() - coverReads).toBe(1);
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


it('H-N1 names a linked Work by its Project from the host Project list, never its key, on one meta line', async () => {
    const { root, executeAction } = await mountHome(true, [WEB_PROJECT], 1440, 0, { projectKey: WEB_PROJECT.project.projectKey });
    const meta = () => button(root, 'Pricing').querySelector('.dss-home-meta')!;
    expect(meta().textContent).not.toContain(WEB_PROJECT.project.projectKey);
    expect([...meta().children].map(part => part.textContent)).toEqual(['happier-web', expect.stringMatching(/^\d+ frames?$/u)]);
    expect(executeAction.mock.calls.filter(([id]) => id === 'projects.list')).toHaveLength(1);
});

it('H-N1 names an unlabeled Project by its checkout folder, never the full checkout path', async () => {
    const { label: _, ...unlabeled } = WEB_PROJECT;
    const { root } = await mountHome(true, [{ ...unlabeled, rootPath: '/tmp/happier-r3-eizL2O/Landing' }], 1440, 0,
        { projectKey: WEB_PROJECT.project.projectKey });
    const meta = button(root, 'Pricing').querySelector('.dss-home-meta')!;
    expect(meta.firstElementChild?.textContent).toBe('Landing');
    expect(meta.textContent).not.toContain('/tmp');
});

it('H-N1 falls back to "Linked to a Project" when the host does not list the Project', async () => {
    const { root } = await mountHome(true, [], 1440, 0, { projectKey: '0eb7b4c9-92c9-4941-9259-3aafa895474a' });
    const meta = button(root, 'Pricing').querySelector('.dss-home-meta')!;
    expect(meta.textContent).not.toMatch(/0eb7b4c9/u);
    expect(meta.firstElementChild?.textContent).toBe('Linked to a Project');
});

it('M-N2 draws Work covers from the stored Work through the host Artifact read, not the Machine-placed work/read', async () => {
    const { root, executeAction } = await mountHome(true);
    expect(button(root, 'Pricing').querySelector('.dpc-host')).not.toBeNull();
    expect(executeAction.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.read || id === DESIGN_ACTION_IDS.list)).toBe(false);
});

it('M-3 starts Home covers in the host colour scheme even when the frame carries no html.dark class', async () => {
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    const { root } = await mountHome(true, [], 1440, 0, { colorScheme: 'dark' });
    const cover = button(root, 'Northstar').querySelector<HTMLElement>('.xs-cover');
    expect(cover?.style.getPropertyValue('--x-bg').toLowerCase()).toBe('#172820');
    await act(async () => button(root, 'Northstar').click());
    // The Soul preview opens in the same scheme (its Light/Dark tabs).
    const selected = [...root.querySelectorAll('[role="tab"][aria-selected="true"]')].map(tab => tab.textContent);
    expect(selected).toContain('Dark');
});

it('M-3 follows the host switching to dark and back while Home and the Soul preview stay open', async () => {
    const { root, setColorScheme } = await mountHome(true);
    const coverPaper = () => button(root, 'Northstar').querySelector<HTMLElement>('.xs-cover')?.style.getPropertyValue('--x-bg').toLowerCase();
    expect(coverPaper()).toBe('#faf9f6');
    await setColorScheme('dark');
    expect(coverPaper()).toBe('#172820');
    await act(async () => button(root, 'Northstar').click());
    const selectedMode = () => [...root.querySelectorAll('[role="tablist"][aria-label="Specimen mode"] [aria-selected="true"]')].map(tab => tab.textContent);
    expect(selectedMode()).toEqual(['Dark']);
    await setColorScheme('light');
    expect(selectedMode()).toEqual(['Light']);
});

it('M-N5 recomposes for a phone when the guest narrows to 390 after opening wide, and back when it widens', async () => {
    const { root, resizeTo } = await mountHome(true, [], 1440);
    expect(headerControls(root)).toEqual(['Import DESIGN.md', 'New design']);
    expect(root.querySelector('.dss-home-fab')).toBeNull();
    await resizeTo(390);
    expect(headerControls(root)).toEqual(['More actions']);
    expect(root.querySelector('.dss.ph .dss-home-fab')?.getAttribute('aria-label')).toBe('New design');
    await resizeTo(1440);
    expect(headerControls(root)).toEqual(['Import DESIGN.md', 'New design']);
    expect(root.querySelector('.dss.ph')).toBeNull();
});

it('M-N1 renders a design system saved as a Design package with its "Aa" swatch cover and token source line', async () => {
    const { root, binaryRequest } = await mountHome(true, [], 1440, 0, { packagedSystem: true });
    const card = button(root, 'Northstar');
    expect(card.querySelector('.xs-cover .aa')?.textContent).toBe('Aa');
    expect(card.querySelectorAll('.xs-cover .sws i').length).toBeGreaterThan(0);
    expect([...card.querySelector('.dss-home-meta')!.children].map(part => part.textContent)).toEqual(['2 tokens', 'from DESIGN.md']);
    expect(card.textContent).not.toContain('Preview unavailable');
    expect(binaryRequest.mock.calls.some(([operation]) => operation.operation === 'artifact.blob.read')).toBe(true);
});

it('M-N5 keeps the phone header inside the column: "…" holds Import and the floating + creates a Work', async () => {
    const { root, executeAction } = await mountHome(true, [], 390);
    const header = root.querySelector('.dss-home .dss-sh1')!;
    expect([...header.querySelectorAll('button')].map(item => item.getAttribute('aria-label') ?? item.textContent?.trim())).toEqual(['More actions']);
    await act(async () => button(header as HTMLElement, 'More actions').click());
    expect([...root.querySelectorAll('[role="menu"][aria-label="More actions"] [role="menuitem"]')].map(item => item.textContent)).toEqual(['Import DESIGN.md']);
    // Every filter stays in one scrollable chip row; none is dropped at phone width.
    expect([...root.querySelectorAll('.dss-home-filters .dss-home-chip')].map(chip => chip.firstChild?.textContent?.trim()))
        .toEqual(['All', 'Shared with Team', 'Linked to a Project', 'Design systems']);
    const fab = root.querySelector<HTMLButtonElement>('.dss-home-fab')!;
    expect(fab.getAttribute('aria-label')).toBe('New design');
    await act(async () => fab.click());
    expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.create, { title: 'Untitled design' }, expect.anything());
});

it('M-N6 offers the Design Lab "Or start from" starters on an empty Home, each through an existing owner', async () => {
    const { root, executeAction } = await mountHome();
    const starts = root.querySelector('[aria-label="Or start from"]')!;
    expect([...starts.querySelectorAll('.dss-home-start b')].map(title => title.textContent))
        .toEqual(['From a Project’s DESIGN.md', 'Redesign a live page', 'Blank canvas']);
    const picker = root.querySelector<HTMLInputElement>('input[type=file]')!;
    const pick = vi.spyOn(picker, 'click');
    await act(async () => button(starts as HTMLElement, 'From a Project’s DESIGN.mdBring in its tokens, type and voice').click());
    expect(pick).toHaveBeenCalledOnce();
    await act(async () => button(starts as HTMLElement, 'Redesign a live pagePaste a URL; your agent rebuilds it as frames').click());
    const url = starts.querySelector<HTMLInputElement>('input[aria-label="Page URL"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(url, 'example.com/pricing');
        url.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => url.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(executeAction).toHaveBeenCalledWith(SESSION_INPUT_HANDOFF_ACTION_ID_V1, expect.objectContaining({
        input: { text: expect.stringContaining('https://example.com/pricing') },
    }), expect.anything());
    expect(starts.textContent).toContain('Sent to your Session.');
    await act(async () => button(starts as HTMLElement, 'Blank canvasDesktop and phone frames, ready to sketch').click());
    expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.create, { title: 'Untitled design' }, expect.anything());
});

it('M-N2 every packaged Work cover opens on every mount, draws its PNG as a data URL, and fits a sparse frame to the card', async () => {
    // Layout boundary: a 300 × 188 cover, a 1440 px frame, and the one small Rectangle at the frame's top-left.
    const rect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('dpc-preview')) return DOMRect.fromRect({ width: 300, height: 188 });
        if (this.hasAttribute('data-sc-frame')) return DOMRect.fromRect({ width: 1440, height: 900 });
        if (this.getAttribute('data-name') === 'Rectangle') return DOMRect.fromRect({ width: 160, height: 100 });
        return rect.call(this);
    });
    for (const colorScheme of ['light', 'dark'] as const) {
        for (const width of [1440, 390]) {
            const { root } = await mountHome(true, [], width, 0, { colorScheme, packagedWorks: true, packagedSystem: true });
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
            expect(root.textContent, `${colorScheme} ${width}`).not.toContain('Preview unavailable');
            const drawn = button(root, 'Pricing').querySelector('.dpc-host')?.shadowRoot;
            expect(drawn?.querySelector('img')?.getAttribute('src'), `${colorScheme} ${width}`).toMatch(/^data:image\/png;base64,/u);
            // The sparse frame's content box fills the card, centred, instead of a 1440 px frame scaled to a corner.
            const stage = button(root, 'Scratch').querySelector<HTMLElement>('.dpc-stage')!;
            expect(stage.style.transform, `${colorScheme} ${width}`).toBe('translate(70px, 44px) scale(1)');
            expect(button(root, 'Northstar').textContent).toContain('Aa');
            root.remove();
        }
    }
});
