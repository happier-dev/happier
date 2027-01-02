// @vitest-environment jsdom
/**
 * The public Workflow page as a visitor meets it: the browser entry the share page loads, mounted the way the page
 * mounts it, reading the page's own words.
 */
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';

import workflowReadOnlyViewer from './WorkflowReadOnlyViewer';
import { setIconFamily } from '@/components/ui/icons/iconFamily';

vi.unmock('@/components/ui/icons/iconRegistry.generated');
vi.unmock('@/components/ui/icons/iconRegistryHuge.generated');

// The public build resolves `@/text` to the words the page ships with.
vi.mock('@/text', async () => await import('@/components/artifacts/publicViewerText'));
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());

// jsdom lays nothing out, so the browser's size observer has nothing to report.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
// Nor does it scroll: this records which step the page brings into sight.
let inSight: string | null = null;
Element.prototype.scrollIntoView = function () { inSight = this.getAttribute('data-testid') ?? this.getAttribute('data-step'); };

const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const definition = WorkflowDefinitionV1Schema.parse({
    version: 1, inputs: [], defaults: { agentTarget: claude, executionTarget: { kind: 'session' } },
    blocks: [
        {
            kind: 'step', id: 'draft', name: 'Draft the notes',
            document: { text: 'Write the release notes.', references: [], attachments: [] }, input: [],
            execution: { environmentVariables: { DEPLOY_TOKEN: 'super-secret-value' } },
            result: { kind: 'json', schema: { type: 'object', properties: { ready: { type: 'boolean' } }, required: ['ready'], additionalProperties: false } },
        },
        {
            kind: 'if', id: 'gate',
            when: { kind: 'compare', left: { kind: 'result', producer: { blockId: 'draft', scope: { kind: 'current' } }, path: ['ready'] },
                operator: 'eq', right: { kind: 'literal', value: true } },
            then: [{
                kind: 'wait', id: 'approve', name: 'Approve the notes',
                document: { text: 'Ship these notes?', references: [], attachments: [] },
                choices: [{ id: 'yes', label: 'Ship' }, { id: 'no', label: 'Change', requireNote: true }],
            }],
            otherwise: [],
        },
        { kind: 'action', id: 'post', actionId: 'artifact.create', input: { title: { kind: 'literal', value: 'Notes' } } },
    ],
});

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => { for (const release of mounted.splice(0)) await release(); });

async function openPublicPage(workflow = definition, width = 1024) {
    const headerSlot = document.createElement('div');
    const root = document.createElement('div');
    Object.defineProperty(root, 'clientWidth', { value: width });
    document.body.append(headerSlot, root);
    const controller = new AbortController();
    let dispose: (() => void) | null = null;
    await act(async () => {
        dispose = workflowReadOnlyViewer.mount(root, {
            title: 'Release notes', header: { kind: 'workflow-definition.v1' }, networkOff: true, signal: controller.signal,
            body: { kind: 'text', text: JSON.stringify({ kind: 'workflow-definition.v1', definition: workflow }) },
            page: { headerSlot, appUrl: 'https://app.example.test/' },
        });
    });
    mounted.push(async () => { controller.abort(); await act(async () => dispose?.()); root.remove(); headerSlot.remove(); });
    expect(dispose).not.toBeNull();
    const button = (name: string) => [...root.querySelectorAll('button')]
        .find(entry => entry.getAttribute('aria-label') === name || entry.textContent === name);
    const press = async (name: string) => {
        const target = button(name);
        expect(target, name).toBeDefined();
        await act(async () => target!.click());
    };
    const details = () => root.querySelector('[aria-label="Step details"]')?.textContent ?? '';
    return { root, headerSlot, button, press, details };
}

it('draws the If glyph on a cold public share with HugeIcons selected', async () => {
    setIconFamily('hugeicons');
    const page = await openPublicPage();
    await page.press('Next step');
    const ifHeader = page.root.querySelector('.wfv-eyebrow');
    expect(ifHeader?.textContent).toContain('If');
    await vi.waitFor(async () => {
        await act(async () => {});
        const glyph = ifHeader?.querySelector<HTMLElement>('.wfv-glyph');
        expect(decodeURIComponent(glyph?.style.maskImage ?? '')).toContain('viewBox="0 0 256 256"');
    });
});

it('lets a visitor read the steps as a map, a list or a sentence with one open step', async () => {
    const page = await openPublicPage();
    expect(['Map', 'List', 'Sentence'].map(name => page.button(name)?.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    expect(page.details()).toContain('Draft the notes');

    // Previous and next walk the steps in the order they run, into and out of the branch.
    expect(page.button('Previous step')?.disabled).toBe(true);
    const next = page.button('Next step')!;
    next.focus();
    await act(async () => next.click());
    expect(document.activeElement).toBe(next);
    await act(async () => next.click());
    expect(document.activeElement).toBe(next);
    expect(page.details()).toContain('Approve the notes');
    expect(page.details()).toContain('When this step runs');
    expect(page.details()).toContain('Ship these notes?');
    expect(page.details()).toContain('Needs a note');
    await vi.waitFor(() => expect(inSight).toBe('workflow-preview-node-approve'));

    // The open step stays open whichever way the visitor reads.
    await page.press('Sentence');
    expect(page.root.querySelector('[data-step="approve"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(page.details()).toContain('Ship these notes?');
    await page.press('List');
    expect(page.button('List')?.getAttribute('aria-pressed')).toBe('true');
    expect(page.details()).toContain('Ship these notes?');
    await page.press('Next step');
    expect(page.details()).toContain('A fixed value');
    expect(page.button('Next step')?.disabled).toBe(true);

    // A step chosen in the sentence opens in the details.
    await page.press('Sentence');
    await act(async () => page.root.querySelector<HTMLButtonElement>('[data-step="draft"]')!.click());
    expect(page.details()).toContain('Write the release notes.');
});

it('hands the visitor a copy for their own Happier without the author’s environment values', async () => {
    const page = await openPublicPage();
    const open = page.headerSlot.querySelector<HTMLAnchorElement>('a[href]');
    expect(open?.textContent).toContain('Open in Happier');
    const href = new URL(open!.href);
    expect(`${href.origin}${href.pathname}${href.search}`).toBe('https://app.example.test/workflows/new?importJson=link');
    const handed = new TextDecoder().decode(decodeBase64(href.hash.replace(/^#workflow=/u, ''), 'base64url'));
    expect(JSON.parse(handed)).toMatchObject({ kind: 'happier.workflow', version: 1, definition: { blocks: [{ id: 'draft' }, { id: 'gate' }, { id: 'post' }] } });
    expect(handed).not.toContain('super-secret-value');
    expect(page.button('Run')).toBeUndefined();
});

it.each([420, 1024])('keeps a retained positional Always in the %dpx read-only page and raw Copy', async width => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
    try {
        const legacy = WorkflowDefinitionV1Schema.parse({
            ...definition, blocks: [definition.blocks[0], { ...definition.blocks[2], runWhen: 'always' }],
        });
        const page = await openPublicPage(legacy, width);
        const handoff = width === 420 ? page.root : page.headerSlot;
        expect.soft(handoff.querySelector('a[href]')).toBeNull();
        expect.soft(handoff.textContent).toContain('This older failure block needs a manual update before it can be edited.');
        expect(page.button(width === 420 ? 'List' : 'Map')?.getAttribute('aria-pressed')).toBe('true');
        expect(page.root.textContent).toContain('Draft the notes');
        const copy = [...handoff.querySelectorAll('button')].find(button => button.textContent === 'Copy workflow');
        expect(copy).toBeDefined();
        await act(async () => copy!.click());
        expect(JSON.parse(writeText.mock.calls[0]![0])).toMatchObject({
            kind: 'happier.workflow', definition: { blocks: [{ id: 'draft' }, { id: 'post', runWhen: 'always' }] },
        });
        expect(legacy.blocks[1]).toHaveProperty('runWhen', 'always');
    } finally {
        vi.unstubAllGlobals();
    }
});

it.each(['workflow', 'step text'] as const)('reports a refused clipboard write for %s and clears it after a successful copy', async target => {
    const writeText = vi.fn<(text: string) => Promise<void>>()
        .mockRejectedValueOnce(new DOMException('Clipboard access denied', 'NotAllowedError'))
        .mockResolvedValueOnce(undefined);
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
    try {
        const page = await openPublicPage();
        const open = page.headerSlot.querySelector<HTMLAnchorElement>('a[href]')!;
        const href = open.href;
        const copy = target === 'workflow'
            ? page.headerSlot.querySelector('button')!
            : page.button('Copy')!;
        const group = target === 'workflow' ? page.headerSlot : copy.closest('section')!;
        const status = () => group.querySelector('[role="status"]');

        await act(async () => copy.click());
        expect(status()?.textContent).toBe('Failed to copy to clipboard');
        expect(open.href).toBe(href);

        await act(async () => copy.click());
        expect(status()?.textContent).not.toContain('Failed to copy to clipboard');
        expect(copy.textContent).toBe('Copied');
        expect(open.href).toBe(href);
        expect(writeText).toHaveBeenCalledTimes(2);
        expect(writeText.mock.calls[0]?.[0]).toBe(writeText.mock.calls[1]?.[0]);
    } finally {
        vi.unstubAllGlobals();
    }
});
