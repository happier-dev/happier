// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { prepareCanvasDiscussionMutationV1 } from '@happier-dev/plugin-sdk/actions';
import { readDiscussionMessageExpressionV1 } from '@happier-dev/plugin-sdk/protocol';

import { projectDesignLinkReview } from '../../actions/designCommentActions.js';
import { createPricingWork, layerIdByName } from '../../testkit/pricingWork.js';
import { DesignCanvasEditor, type DesignCanvasEditorProps } from './DesignCanvasEditor.js';
import { buildDesignCommentParts, designPresenceViewers, designProposedFrame, type DesignCommentThread, type DesignProposalReviewItem } from './designCollaboration.js';

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
const containers: HTMLElement[] = [];
afterEach(() => {
    for (const container of containers.splice(0)) container.remove();
});

const account = (accountId: string, name: string) => ({ accountId, name, firstName: null, lastName: null, username: null, avatarUrl: null });
const proposalRef = { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'thread' }, messageId: 'p1' } as const;

async function mount(props: Partial<DesignCanvasEditorProps>) {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(<DesignCanvasEditor work={createPricingWork()} title="Checkout redesign" chrome="studio" onEdit={vi.fn()} readCode={async () => ''} {...props} />);
    });
    const button = (name: string) => [...container.querySelectorAll('button')].find((candidate) => (candidate.getAttribute('aria-label') ?? candidate.textContent ?? '').includes(name));
    return { container, button,
        update: (next: Partial<DesignCanvasEditorProps>) => act(async () => {
            root.render(<DesignCanvasEditor work={createPricingWork()} title="Checkout redesign" chrome="studio" onEdit={vi.fn()} readCode={async () => ''} {...props} {...next} />);
        }),
        unmount: () => act(async () => root.unmount()),
    };
}

describe('Design collaboration', () => {
    it('shows the pushed room without the viewer, and nobody once access is withdrawn', () => {
        const snapshot = { state: 'active' as const, viewers: [{ account: account('me', 'Lee Brun'), typing: false }, { account: account('mt', 'Mika Tanaka'), typing: true }] };
        expect(designPresenceViewers(snapshot, 'me').map((viewer) => [viewer.name, viewer.initials, viewer.typing])).toEqual([['Mika Tanaka', 'MT', true]]);
        expect(designPresenceViewers({ ...snapshot, state: 'withdrawn' }, 'me')).toEqual([]);
        expect(designPresenceViewers(null, 'me')).toEqual([]);
    });

    it('pins a thread on its layer; the pin opens the thread, replies and Ask agent go out with the thread parent', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const thread: DesignCommentThread = {
            id: 't1', frameId: 'pricing-page', nodeId: cta, where: 'Pricing › Start a Team', resolved: false, parent: { messageId: 'm1' },
            messages: [{ id: 'm1', author: { name: 'Jules Ortega', initials: 'JO', color: '#E0862D', agent: false, relation: 'Friend' }, text: 'Can this carry more contrast?', at: '10:14' }],
        };
        const onComment = vi.fn(async () => ({ accepted: true }));
        const onAskAgent = vi.fn();
        const editor = await mount({ work, comments: [thread], onComment, onAskAgent, presence: designPresenceViewers({ state: 'active', viewers: [{ account: account('mt', 'Mika Tanaka'), typing: false }] }, null), initialSelection: null });
        expect(editor.container.querySelector('.dce-band .dce-pres')?.getAttribute('aria-label')).toBe('Here now: Mika Tanaka');
        const pin = editor.container.querySelector<HTMLButtonElement>('.dce-pin')!;
        expect(pin.getAttribute('aria-label')).toBe('Comment by Jules Ortega on Pricing › Start a Team');
        await act(async () => pin.click());
        const popover = editor.container.querySelector('.dce-thread')!;
        expect(popover.textContent).toContain('Can this carry more contrast?');
        const input = popover.querySelector('input')!;
        await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
            setter.call(input, 'Agreed, raise it.');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => editor.button('Send')!.click());
        expect(onComment).toHaveBeenCalledWith({ frameId: 'pricing-page', nodeId: cta }, 'Agreed, raise it.', { messageId: 'm1' });
        await act(async () => editor.button('Ask agent')!.click());
        expect(onAskAgent).toHaveBeenCalledWith({ frameId: 'pricing-page', nodeId: cta }, '', { messageId: 'm1' });
        await act(async () => editor.button('Comments')!.click());
        expect(editor.container.querySelector('.dce-cms')?.textContent).toContain('Jules Ortega');
        await editor.unmount();
    });

    it('shows preview-link guest comments: pinned when the layer exists, grouped as earlier-version otherwise, moderated by the owner', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const guest = { name: 'Jules Roche', initials: 'JR', color: 'var(--dce-accent)', agent: false, relation: 'Guest (unverified)' };
        const current: DesignCommentThread = {
            id: 'link:c1', frameId: 'pricing-page', nodeId: cta, where: 'Pricing › Start a Team', resolved: false, source: 'link',
            parent: { kind: 'link-review', artifactId: 'preview-1', shareId: 'share-1', commentId: 'c1' },
            messages: [{ id: 'c1', author: guest, text: 'Show the yearly price?', at: '10:14', email: 'jules@example.test', hidden: false }],
        };
        const earlier: DesignCommentThread = {
            id: 'link:c0', frameId: 'pricing-page', nodeId: 'removed-node', where: 'Pricing', resolved: false, source: 'link',
            earlier: true, unpinned: true, parent: { kind: 'link-review', artifactId: 'preview-1', shareId: 'share-1', commentId: 'c0' },
            messages: [{ id: 'c0', author: guest, text: 'The old headline is too long.', at: '09:02', hidden: true }],
        };
        const onModerateComment = vi.fn();
        const onComment = vi.fn();
        const onAskAgent = vi.fn();
        const editor = await mount({ work, comments: [current, earlier], onComment, onAskAgent, onModerateComment, initialSelection: null });
        expect(editor.container.querySelectorAll('.dce-pin')).toHaveLength(1);
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        const popover = editor.container.querySelector('.dce-thread')!;
        expect(popover.textContent).toContain('Guest (unverified)');
        expect(popover.textContent).toContain('jules@example.test');
        // cfc437f0304 enables the owner's private Side Chat for link-review threads.
        await act(async () => editor.button('Ask agent')!.click());
        expect(onAskAgent).toHaveBeenCalledWith({ frameId: 'pricing-page', nodeId: cta }, '', current.parent);
        await act(async () => editor.button('Hide from guests')!.click());
        expect(onModerateComment).toHaveBeenCalledWith(current, 'c1', 'hide');
        await act(async () => editor.button('Delete comment')!.click());
        expect(onModerateComment).toHaveBeenCalledWith(current, 'c1', 'delete');
        await act(async () => editor.button('Comments')!.click());
        const list = editor.container.querySelector('.dce-cms')!;
        expect(list.textContent).toContain('On an earlier version');
        expect(list.textContent).toContain('The old headline is too long.');
        const earlierRow = [...list.querySelectorAll<HTMLButtonElement>('.dce-cm')].find(row => row.textContent?.includes('old headline'))!;
        await act(async () => earlierRow.click());
        expect(editor.container.querySelector('.dce-thread')?.textContent).toContain('Hidden from guests');
        await act(async () => editor.button('Show to guests')!.click());
        expect(onModerateComment).toHaveBeenCalledWith(earlier, 'c0', 'show');
        await editor.unmount();
    });

    it('reviews a proposal side by side; only an editor can decide, and a stale proposal cannot be accepted', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, proposer: "Ari's agent", frameId: 'pricing-page', frameTitle: 'Pricing', source: "From Jules's comment",
            baseRevision: 14, currentRevision: 14, operations: [{ op: 'set_styles', nodeId: cta, styles: { background: '#FFFFFF' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Contrast 2.1 → 4.8 : 1' }],
        };
        expect(designProposedFrame(work, proposal)?.frames['pricing-page']?.layerTree.nodes[cta]).toMatchObject({ styles: { background: '#FFFFFF' } });
        const onDecideProposal = vi.fn();
        const editor = await mount({ work, proposals: [proposal], canEdit: true, onDecideProposal, initialSelection: null });
        await act(async () => editor.button('proposed a change')!.click());
        expect(editor.container.querySelectorAll('.dce-propfig')).toHaveLength(2);
        expect(editor.container.querySelector('.dce-propchanges')?.textContent).toContain('Contrast 2.1 → 4.8 : 1');
        await act(async () => editor.button('Slider')!.click());
        expect(editor.container.querySelector('[role=slider]')).not.toBeNull();
        await act(async () => editor.button('Accept')!.click());
        expect(onDecideProposal).toHaveBeenCalledWith(proposal, 'accept');
        await editor.unmount();

        const stale = await mount({ work, proposals: [{ ...proposal, currentRevision: 15 }], canEdit: true, onDecideProposal, onComment: vi.fn(), initialSelection: null,
            comments: [{ id: 'thread', frameId: 'pricing-page', nodeId: cta, where: 'Pricing', resolved: false, messages: [], parent: null }] });
        await act(async () => stale.button('proposed a change')!.click());
        expect(stale.button('Accept')).toBeUndefined();
        expect(stale.button("Ask Ari's agent to update it")).toBeDefined();
        await stale.unmount();

        const viewer = await mount({ work, proposals: [proposal], canEdit: false, onDecideProposal, initialSelection: null });
        await act(async () => viewer.button('proposed a change')!.click());
        expect(viewer.button('Accept')).toBeUndefined();
        expect(viewer.button('Reject')).toBeUndefined();
        await viewer.unmount();
    });

    it('keeps decisions available after a browser randomness failure and omits comparison controls without After', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, proposer: 'Agent', frameId: 'pricing-page', frameTitle: 'Pricing', source: 'From a comment',
            baseRevision: 14, currentRevision: 14,
            operations: [{ op: 'duplicate', nodeId: cta, parentId: null }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Duplicate the button' }],
        };
        // The real edit succeeds with the real randomness source before the platform fault is introduced.
        expect(designProposedFrame(work, proposal)).not.toBeNull();
        const onDecideProposal = vi.fn();
        const editor = await mount({ work, proposals: [proposal], canEdit: true, onDecideProposal });
        // Randomness is an OS/browser boundary. Keep the scene reducer and proposal preview real.
        const randomUUID = vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => {
            throw new DOMException('The browser random source failed.', 'OperationError');
        });
        try {
            await act(async () => editor.button('proposed a change')!.click());
            expect(editor.container.querySelector('.dce-propview [role="alert"]')?.textContent).toContain('preview is unavailable');
            expect(editor.container.querySelectorAll('.dce-propview .dpc-preview')).toHaveLength(1);
            expect(editor.button('Accept')?.disabled).toBe(false);
            expect(editor.button('Reject')?.disabled).toBe(false);
            await act(async () => editor.button('Slider')!.click());
            expect(editor.container.querySelector('.dce-propview [role="slider"]')).toBeNull();
            expect(editor.container.querySelector('.dce-propview .rule')).toBeNull();
            expect(editor.container.querySelector('.dce-propview .slider')).toBeNull();
            expect(editor.container.querySelector('.dce-propview figcaption')?.textContent).not.toContain('After');
            expect(editor.button('Accept')?.disabled).toBe(false);
            await act(async () => editor.button('Accept')!.click());
            expect(onDecideProposal).toHaveBeenCalledWith(proposal, 'accept');
            expect(editor.container.querySelector('[aria-label="Proposal"]')).toBeNull();
        } finally {
            randomUUID.mockRestore();
            await editor.unmount();
        }
    });

    it('a frozen public preview shows its revision and no live room or pins, and Share is offered only when the host can open it', async () => {
        const work = createPricingWork();
        const thread: DesignCommentThread = { id: 't1', frameId: 'pricing-page', nodeId: layerIdByName(work, 'pricing-page', 'Hero'), where: 'Pricing › Hero', resolved: false, parent: null,
            messages: [{ id: 'm1', author: { name: 'Mika Tanaka', initials: 'MT', color: '#E0567C', agent: false }, text: 'x', at: '10:16' }] };
        const editor = await mount({ work, frozenPreview: { revision: 12 }, comments: [thread], presence: designPresenceViewers({ state: 'active', viewers: [{ account: account('mt', 'Mika Tanaka'), typing: false }] }, null), initialSelection: null });
        expect(editor.container.querySelector('.dce-frozen')?.textContent).toBe('Public preview · revision 12');
        expect(editor.container.querySelector('.dce-band .dce-pres')).toBeNull();
        expect(editor.container.querySelector('.dce-pin')).toBeNull();
        expect(editor.button('Share')).toBeUndefined();
        // Comments belong to the live Work: a frozen preview offers no Comments tab at all.
        expect([...editor.container.querySelectorAll('[role=tab]')].map((tab) => tab.textContent)).not.toContainEqual(expect.stringContaining('Comments'));
        await editor.unmount();
    });

    it('releases the proposal comparison drag when switching away from the slider', async () => {
        const work = createPricingWork();
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, proposer: 'Agent', frameId: 'pricing-page', frameTitle: 'Pricing', source: 'From a comment',
            baseRevision: 14, currentRevision: 14, operations: [], changes: [],
        };
        const editor = await mount({ work, proposals: [proposal] });
        const add = vi.spyOn(window, 'addEventListener');
        const remove = vi.spyOn(window, 'removeEventListener');
        try {
            await act(async () => editor.button('proposed a change')!.click());
            await act(async () => editor.button('Slider')!.click());
            const slider = editor.container.querySelector<HTMLElement>('.dce-propframe.slider')!;
            vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 480));
            await act(async () => slider.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, clientX: 65 }), { pointerId: 7 })));
            expect(editor.container.querySelector('[role=slider]')?.getAttribute('aria-valuenow')).toBe('65');
            const move = add.mock.calls.find(([type]) => type === 'pointermove')?.[1];
            expect(move).toBeDefined();
            await act(async () => editor.button('Side by side')!.click());
            expect(remove).toHaveBeenCalledWith('pointermove', move);
        } finally {
            await editor.unmount();
            add.mockRestore();
            remove.mockRestore();
        }
    });

    it('a frozen preview is outside the live room and read-only: no agent at work, edit tools or slots', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const editor = await mount({
            work, frozenPreview: { revision: 12 }, initialSelection: { frameId: 'pricing-page', layerId: cta },
            agent: { frameId: 'pricing-page', layerId: cta, name: 'Claude', activity: 'Editing the headline' },
            onCreateFrame: vi.fn(), onAddViewport: vi.fn(), onCreatePage: vi.fn(),
        });
        expect(editor.container.querySelector('.dce-frl .ed')).toBeNull();
        expect(editor.container.querySelector('.dce-hand')?.getAttribute('style') ?? '').not.toContain('display: flex');
        expect(editor.container.querySelector('.dce-addvp')).toBeNull();
        expect(editor.button('New page')).toBeUndefined();
        expect([...editor.container.querySelectorAll('.dce-tools .tb')].map((tool) => tool.getAttribute('aria-label'))).toEqual(['Select', 'Hand']);
        const fields = [...editor.container.querySelectorAll<HTMLInputElement>('.dce-ins .dce-f input')];
        expect(fields.length).toBeGreaterThan(0);
        expect(fields.every((field) => field.readOnly)).toBe(true);
        expect(editor.button('Make token')).toBeUndefined();
        await editor.unmount();
    });

    it('a thread can be resolved from its head', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const thread: DesignCommentThread = { id: 't1', frameId: 'pricing-page', nodeId: cta, where: 'Pricing › Start a Team', resolved: false, parent: null,
            messages: [{ id: 'm1', author: { name: 'Jules Ortega', initials: 'JO', color: '#E0862D', agent: false }, text: 'More contrast?', at: '10:14' }] };
        const onResolveThread = vi.fn(async () => true);
        const editor = await mount({ work, comments: [thread], onResolveThread, initialSelection: null });
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        await act(async () => editor.button('Resolve')!.click());
        expect(onResolveThread).toHaveBeenCalledWith('t1');
        expect(editor.container.querySelector('.dce-thread')).toBeNull();
        await editor.unmount();
    });

    it('on a phone the thread opens in the bottom sheet', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const thread: DesignCommentThread = { id: 't1', frameId: 'pricing-page', nodeId: cta, where: 'Pricing › Start a Team', resolved: false, parent: null,
            messages: [{ id: 'm1', author: { name: 'Jules Ortega', initials: 'JO', color: '#E0862D', agent: false }, text: 'More contrast?', at: '10:14' }] };
        const editor = await mount({ work, chrome: 'touch', comments: [thread], initialSelection: null });
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        const sheet = editor.container.querySelector('.dce-sheet[aria-label="Comment thread"]');
        expect(sheet?.textContent).toContain('More contrast?');
        expect(editor.container.querySelector('.dce-tpill')).toBeNull();
        await editor.unmount();
    });

    it('numbers each proposed change on the After frame, matching the change list', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const headline = layerIdByName(work, 'pricing-page', 'Headline');
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, proposer: "Ari's agent", frameId: 'pricing-page', frameTitle: 'Pricing', source: 'From a comment',
            baseRevision: 14, currentRevision: 14,
            operations: [{ op: 'set_styles', nodeId: cta, styles: { background: '#2D4A3E' } }, { op: 'set_styles', nodeId: headline, styles: { 'font-size': '64px' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Contrast' }, { nodeId: headline, label: 'Headline', detail: 'One line' }],
        };
        const editor = await mount({ work, proposals: [proposal], initialSelection: null });
        await act(async () => editor.button('proposed a change')!.click());
        const [before, after] = [...editor.container.querySelectorAll('.dce-propfig')];
        expect(before!.querySelectorAll('.dpc-mark')).toHaveLength(0);
        expect([...after!.querySelectorAll('.dpc-mark')].map((mark) => mark.textContent)).toEqual(['1', '2']);
        const change = editor.button('Headline');
        expect(change).toBeDefined();
        await act(async () => change!.click());
        expect(change!.getAttribute('aria-pressed')).toBe('true');
        expect([...after!.querySelectorAll('.dpc-mark')].map((mark) => mark.textContent)).toEqual(['2']);
        await act(async () => editor.button('Slider')!.click());
        expect(editor.container.querySelector('.after .dpc-mark')?.textContent).toBe('2');
        await editor.unmount();
    });

    it('keeps each change number on the visible After side while the slider covers its ring', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, proposer: "Ari's agent", frameId: 'pricing-page', frameTitle: 'Pricing', source: 'From a comment',
            baseRevision: 14, currentRevision: 14,
            operations: [{ op: 'set_styles', nodeId: cta, styles: { background: '#2D4A3E' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Contrast' }],
        };
        // Layout boundary: a 200 px frame box whose changed layer starts 20 px in.
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.classList.contains('dpc-preview') || this.classList.contains('slider')) return new DOMRect(0, 0, 200, 480);
            if (this.hasAttribute('data-sc-layer')) return new DOMRect(20, 40, 100, 30);
            return new DOMRect(0, 0, 0, 0);
        });
        const editor = await mount({ work, proposals: [proposal], initialSelection: null });
        try {
            await act(async () => editor.button('proposed a change')!.click());
            await act(async () => editor.button('Slider')!.click());
            const slider = editor.container.querySelector<HTMLElement>('.dce-propframe.slider')!;
            await act(async () => slider.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, clientX: 100 }), { pointerId: 3 })));
            // The split sits at 100 px across a ring drawn from 17 to 123 px: its 18 px number, centred on the ring's
            // corner, moves 83 + 9 px right so all of it sits on the uncovered side.
            const badge = slider.querySelector<HTMLElement>('.after .dpc-mark b')!;
            expect(badge.textContent).toBe('1');
            expect(badge.style.transform).toBe('translateX(92px)');
            await act(async () => editor.button('Side by side')!.click());
            expect(editor.container.querySelector<HTMLElement>('.dpc-mark b')!.style.transform).toBe('');
        } finally {
            await editor.unmount();
            rect.mockRestore();
        }
    });

    it('retains a resolved Studio GIF on equal comment updates and retires it when the host changes', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const expression = {
            kind: 'linked_gif' as const, providerId: 'klipy', vendorId: 'celebration',
            label: 'Celebration', attribution: 'via KLIPY',
        };
        const parts = buildDesignCommentParts({ text: '', expressions: [expression] }).map(part => ({
            text: expression.label, expression: readDiscussionMessageExpressionV1(part) ?? undefined,
        }));
        const thread: DesignCommentThread = {
            id: 'mounted-gif', frameId: 'pricing-page', nodeId: cta, where: 'Pricing',
            resolved: false, parent: { messageId: 'gif-comment' },
            messages: [{ id: 'gif-comment', author: { name: 'Jules Ortega', initials: 'JO',
                color: 'var(--dce-accent)', agent: false }, text: expression.label, parts, at: '10:14' }],
        };
        // The resolver is the external App Host API boundary. Keep the comment mounted
        // while a replacement admission remains pending, as readiness or consent changes.
        const resolveLinkedGif = vi.fn(async () => ({
            kind: 'linked' as const, url: 'https://media.example.test/celebration.gif',
            label: expression.label, attribution: expression.attribution,
        }));
        const editor = await mount({ work, comments: [thread], initialSelection: null,
            expressionHost: { resolveLinkedGif } });
        let settle!: (result: { kind: 'unavailable'; label: string }) => void;
        const replacement = new Promise<{ kind: 'unavailable'; label: string }>(resolve => { settle = resolve; });
        try {
            await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
            const mountedThread = editor.container.querySelector('.dce-thread');
            expect(mountedThread?.querySelector('img.dce-expr-gif')?.getAttribute('src'))
                .toBe('https://media.example.test/celebration.gif');
            expect(resolveLinkedGif).toHaveBeenCalledTimes(1);
            await editor.update({ comments: [structuredClone(thread)] });
            expect(mountedThread?.querySelector('img.dce-expr-gif')?.getAttribute('src'))
                .toBe('https://media.example.test/celebration.gif');
            expect(resolveLinkedGif).toHaveBeenCalledTimes(1);
            await editor.update({ expressionHost: { resolveLinkedGif: () => replacement } });
            expect(editor.container.querySelector('.dce-thread')).toBe(mountedThread);
            expect(mountedThread?.querySelector('img.dce-expr-gif')).toBeNull();
            expect(mountedThread?.textContent).toContain(expression.label);
            await act(async () => settle({ kind: 'unavailable', label: expression.label }));
            expect(mountedThread?.textContent).toContain('GIF unavailable');
        } finally {
            await act(async () => settle({ kind: 'unavailable', label: expression.label }));
            await editor.unmount();
        }
    });

    it('E-R-03: authors expression-only comments and keeps the posted reference readable after asset access is withdrawn', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const admittedSticker = {
            kind: 'pack_asset' as const,
            packId: 'party-pack',
            assetId: 'ship',
            version: '2',
            label: 'Ship it',
        };
        const deniedSticker = {
            kind: 'pack_asset' as const,
            packId: 'private-pack',
            assetId: 'secret',
            version: '1',
            label: 'Secret',
        };
        const consentedGif = {
            kind: 'linked_gif' as const,
            providerId: 'klipy',
            vendorId: 'gif-1',
            label: 'Celebration',
            attribution: 'via KLIPY',
        };
        const unavailableGif = {
            kind: 'linked_gif' as const,
            providerId: 'disabled-provider',
            vendorId: 'gif-2',
            label: 'Offline dance',
        };
        const thread: DesignCommentThread = {
            id: 't-expr', frameId: 'pricing-page', nodeId: cta, where: 'Pricing › Start a Team', resolved: false, parent: { messageId: 'm1' },
            messages: [{
                id: 'm1',
                author: { name: 'Jules Ortega', initials: 'JO', color: '#E0862D', agent: false },
                text: ':Ship it: :Secret: Celebration Offline dance',
                parts: [
                    { text: ':Ship it:', expression: admittedSticker },
                    { text: ':Secret:', expression: deniedSticker },
                    { text: 'Celebration', expression: consentedGif },
                    { text: 'Offline dance', expression: unavailableGif },
                ],
                at: '10:14',
            }],
        };
        const onComment = vi.fn();
        let canReadTeamPack = true;
        const props: Partial<DesignCanvasEditorProps> = {
            work,
            comments: [thread],
            onComment,
            initialSelection: null,
            expressionHost: {
                resolvePackAsset: async (ref) => canReadTeamPack && ref.packId === admittedSticker.packId
                    && ref.assetId === admittedSticker.assetId && ref.version === admittedSticker.version
                    ? { mediaType: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }
                    : null,
                resolveLinkedGif: async (ref, options) => {
                    if (ref.providerId !== 'klipy') return { kind: 'unavailable', label: ref.label };
                    if (!options?.consent) return { kind: 'consent_required', label: ref.label };
                    return { kind: 'linked', url: 'https://media.example.test/celebration.gif', label: ref.label, attribution: ref.attribution };
                },
                openExpressionPicker: async () => admittedSticker,
            },
        };
        const editor = await mount(props);
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        const popover = editor.container.querySelector('.dce-thread')!;

        // Admitted sticker renders as <img>; denied sticker renders fallback label only.
        const stickerImg = popover.querySelector<HTMLImageElement>('img.dce-expr-img');
        expect(stickerImg?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
        expect(popover.textContent).toContain(':Secret:');

        // The linked GIF requires an explicit load. An unavailable GIF keeps its label.
        expect(popover.querySelector('img.dce-expr-gif')).toBeNull();
        await act(async () => editor.button('Load GIF')!.click());
        const gifImg = popover.querySelector<HTMLImageElement>('img.dce-expr-gif');
        expect(gifImg?.getAttribute('src')).toBe('https://media.example.test/celebration.gif');
        expect(popover.textContent).toContain('via KLIPY');
        expect(popover.textContent).toContain('Offline dance');
        expect(popover.textContent).toContain('GIF unavailable');

        // Author an expression-only comment without typing text.
        await act(async () => editor.button('Add expression')!.click());
        await act(async () => editor.button('Send')!.click());
        expect(onComment).toHaveBeenCalledWith(
            { frameId: 'pricing-page', nodeId: cta },
            { text: '', expressions: [admittedSticker] },
            { messageId: 'm1' },
        );

        // The same attached sticker must pass the native canvas Discussion write before it can reopen.
        const target = { v: 1, ref: { serverId: 'home', artifactId: 'work-1' },
            baseRevision: { headerVersion: 1, bodyVersion: 1 }, frameId: 'pricing-page', frameRevision: 1, nodeId: cta };
        const parts = buildDesignCommentParts({ text: '', expressions: [admittedSticker] });
        const prepared = prepareCanvasDiscussionMutationV1({ target, localId: 'sticker-comment', content: { v: 1, parts } }, 'home');
        if (prepared.actionId !== 'discussion.create') throw new Error('Expected a new canvas Discussion');
        const content = prepared.input.firstMessage.content;
        if (!('kind' in content) || content.kind !== 'canvas_node_comment') throw new Error('Expected the authored canvas note');
        expect(content.content.parts.map(readDiscussionMessageExpressionV1)).toEqual([admittedSticker]);

        // Link review projection preserves expression-only guest comments through canonical expression parts.
        const projected = projectDesignLinkReview([
            {
                id: 'g1',
                createdAt: 1700000000000,
                hidden: false,
                author: 'guest',
                content: {
                    parts: content.content.parts,
                    publicReview: { name: 'Guest', pin: { frameId: 'pricing-page', nodeId: cta } },
                },
            },
        ], { artifactId: 'work-1', shareId: 'share-1' }, work);
        expect(projected[0]?.messages[0]?.text).toBe(':Ship it:');
        expect(projected[0]?.messages[0]?.parts?.[0]?.expression).toEqual(admittedSticker);

        await editor.unmount();
        canReadTeamPack = false;
        const reopened = await mount({ ...props, comments: projected });
        try {
            await act(async () => reopened.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
            const postedComment = reopened.container.querySelector('.dce-thread')!;
            expect(postedComment.textContent).toContain(':Ship it:');
            expect(postedComment.querySelector('img.dce-expr-img')).toBeNull();
        } finally {
            await reopened.unmount();
        }
    });
});
