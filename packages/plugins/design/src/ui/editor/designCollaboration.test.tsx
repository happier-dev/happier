// @vitest-environment jsdom

import { act, type ContextType } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { prepareCanvasDiscussionMutationV1 } from '@happier-dev/plugin-sdk/actions';
import { readDiscussionMessageExpressionV1 } from '@happier-dev/plugin-sdk/protocol';

import { designProposalChanges, projectDesignLinkReview } from '../../actions/designCommentActions.js';
import { editDesignWorkLayers } from '../../artifacts/designWorkV1.js';
import { createPricingWork, layerIdByName } from '../../testkit/pricingWork.js';
import { readDesignHandoff } from '../designMessages.js';
import { DesignCanvasEditor, type DesignCanvasEditorProps } from './DesignCanvasEditor.js';
import { DesignDiscussionDemand, type DesignReactionChange, buildDesignCommentParts, designPresenceViewers, designProposedFrame, type DesignCommentThread, type DesignProposalReviewItem } from './designCollaboration.js';

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
const containers: HTMLElement[] = [];
afterEach(() => {
    for (const container of containers.splice(0)) container.remove();
});

const account = (accountId: string, name: string) => ({ accountId, name, firstName: null, lastName: null, username: null, avatarUrl: null });
const proposalRef = { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'thread' }, messageId: 'p1' } as const;
const proposalTarget = (work: ReturnType<typeof createPricingWork>, baseRevision = { headerVersion: 1, bodyVersion: 14 }) => ({
    v: 1 as const,
    ref: { serverId: 'home', artifactId: 'pricing' },
    frameId: 'pricing-page',
    frameRevision: work.frames['pricing-page']!.frameRevision,
    nodeId: work.frames['pricing-page']!.layerTree.roots[0]!,
    baseRevision,
});

async function mount(props: Partial<DesignCanvasEditorProps>, discussionDemand?: ContextType<typeof DesignDiscussionDemand>) {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(<DesignDiscussionDemand.Provider value={discussionDemand ?? null}>
            <DesignCanvasEditor work={createPricingWork()} title="Checkout redesign" chrome="studio" onEdit={vi.fn()} readCode={async () => ''} {...props} />
        </DesignDiscussionDemand.Provider>);
    });
    const button = (name: string) => [...container.querySelectorAll('button')].find((candidate) => (candidate.getAttribute('aria-label') ?? candidate.textContent ?? '').includes(name));
    return { container, button,
        update: (next: Partial<DesignCanvasEditorProps>) => act(async () => {
            root.render(<DesignDiscussionDemand.Provider value={discussionDemand ?? null}>
                <DesignCanvasEditor work={createPricingWork()} title="Checkout redesign" chrome="studio" onEdit={vi.fn()} readCode={async () => ''} {...props} {...next} />
            </DesignDiscussionDemand.Provider>);
        }),
        unmount: () => act(async () => root.unmount()),
    };
}

async function writeNote(parent: Element, text: string) {
    const field = parent.querySelector('textarea')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

/** A mouse on the comparison's divider; without `type`, one press and release. */
function pressComparison(target: Element, clientX: number, type?: string) {
    for (const event of type ? [type] : ['mousedown', 'mouseup']) {
        target.dispatchEvent(new MouseEvent(event, { bubbles: true, clientX, button: 0, buttons: event === 'mouseup' ? 0 : 1 }));
    }
}

describe('Design collaboration', () => {
    it.each([256, 257])('writes and reopens a Studio sticker with a %i-code-point caption', (size) => {
        const sticker = { kind: 'pack_asset' as const, packId: 'waves', assetId: 'wave', version: '2', label: '🌊'.repeat(size) };
        const target = { v: 1, ref: { serverId: 'home', artifactId: 'work-1' },
            baseRevision: { headerVersion: 1, bodyVersion: 1 }, frameId: 'pricing-page', frameRevision: 1, nodeId: 'headline' };
        const parts = buildDesignCommentParts({ text: '', expressions: [sticker] });
        const prepared = prepareCanvasDiscussionMutationV1({ target, localId: 'sticker-comment', content: { v: 1, parts } }, 'home');
        if (prepared.actionId !== 'discussion.create') throw new Error('Expected a new canvas Discussion');
        const content = prepared.input.firstMessage.content;
        if (!('kind' in content) || content.kind !== 'canvas_node_comment') throw new Error('Expected the authored canvas note');
        expect(content.content.parts.map(readDiscussionMessageExpressionV1)).toEqual([sticker]);
    });

    it.each(['studio', 'touch'] as const)('opens read-only reactor names in %s without hovering', async chrome => {
        const work = createPricingWork();
        const thread: DesignCommentThread = {
            id: 't1', frameId: 'pricing-page', nodeId: layerIdByName(work, 'pricing-page', 'Start a Team'),
            where: 'Pricing', resolved: false, parent: { messageId: 'm1' },
            messages: [{ id: 'm1', author: { name: 'Jules', initials: 'J', color: '#888', agent: false }, text: 'Ready?', at: '10:14',
                reactions: [{ actorId: 'mira', equalityToken: 'reaction-one', reaction: { kind: 'unicode', emoji: '👍' } }] }],
        };
        const editor = await mount({ work, chrome, comments: [thread], initialSelection: null },
            { viewerAccountId: 'viewer', openThread: () => undefined, readPeople: async () => new Map([['mira', { name: 'Mira', initials: 'M', color: '#888' }]]) });
        onTestFinished(editor.unmount);
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        const who = editor.button('Who reacted');
        expect(who).toBeDefined();
        who!.focus();
        expect(document.activeElement).toBe(who);
        await act(async () => who!.click());
        const dialog = editor.container.querySelector('[role="dialog"][aria-label="Who reacted"]');
        expect(dialog?.textContent).toContain('Mira');
        expect(editor.button('Add reaction')).toBeUndefined();
        await act(async () => who!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        expect(editor.container.querySelector('[role="dialog"][aria-label="Who reacted"]')).toBeNull();
        expect(document.activeElement).toBe(who);
    });

    it('shows an unverified guest monogram for each public link reactor, including guests who only reacted', async () => {
        const work = createPricingWork();
        const reactions = [
            { actorId: 'commenter-grant', equalityToken: 'one', reaction: { kind: 'unicode', emoji: '👍' } as const, guest: true as const, mine: false },
            { actorId: 'reactor-grant', equalityToken: 'two', reaction: { kind: 'unicode', emoji: '👍' } as const, guest: true as const, mine: false },
            { actorId: 'owner-account', equalityToken: 'three', reaction: { kind: 'unicode', emoji: '👍' } as const, mine: true },
        ];
        const nodeId = layerIdByName(work, 'pricing-page', 'Start a Team');
        const comments = projectDesignLinkReview([{
            id: 'guest-comment', createdAt: 1, hidden: false, author: 'guest', guestActorId: 'commenter-grant', reactions,
            content: { parts: [{ t: 'text', text: 'Ready?' }], publicReview: { name: 'Mira Chen', pin: { frameId: 'pricing-page', nodeId, x: 0.5, y: 0.5 } } },
        }], { artifactId: 'work-1', shareId: 'share-1' }, work);
        const editor = await mount({ work, comments, initialSelection: null },
            { viewerAccountId: 'owner-account', openThread: () => undefined });
        onTestFinished(editor.unmount);
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        await act(async () => editor.button('Who reacted')!.click());
        const dialog = editor.container.querySelector('[role="dialog"][aria-label="Who reacted"]');
        const rows = [...(dialog?.querySelectorAll('.people li') ?? [])];
        expect(rows.map(row => row.textContent)).toEqual([
            'You', 'MCMira ChenGuest (unverified)', 'GGuest (unverified)',
        ]);
        expect(rows.slice(1).map(row => row.querySelector('.dce-av.more')?.textContent)).toEqual(['MC', 'G']);
        const reaction = editor.container.querySelector('[aria-label="Reactions"] [title]');
        expect(reaction?.getAttribute('title')).toBe('You, Mira Chen Guest (unverified) and Guest (unverified)');
    });

    it('shows and records a recent custom emoji through the Studio expression host', async () => {
        const work = createPricingWork();
        const reaction = { kind: 'pack_asset', packId: 'team', assetId: 'ship', version: 'v1', label: 'Ship' } as const;
        const thread: DesignCommentThread = {
            id: 't1', frameId: 'pricing-page', nodeId: layerIdByName(work, 'pricing-page', 'Start a Team'),
            where: 'Pricing', resolved: false, parent: { messageId: 'm1' },
            messages: [{ id: 'm1', author: { name: 'Jules', initials: 'J', color: '#888', agent: false }, text: 'Ready?', at: '10:14' }],
        };
        const changeReaction = vi.fn(async () => {});
        const expressionHost = {
            readQuickReactions: async () => [reaction, { kind: 'unicode', emoji: '👍' } as const],
            recordQuickReaction: vi.fn(async () => {}),
        };
        const editor = await mount({ work, comments: [thread], initialSelection: null, expressionHost },
            { viewerAccountId: 'me', changeReaction, openThread: () => undefined });
        onTestFinished(editor.unmount);
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.reactions button.react')!.click());
        const first = editor.container.querySelector<HTMLButtonElement>('.dce-react .quick button');
        expect(first?.getAttribute('aria-label')).toContain('Ship');
        await act(async () => first!.click());
        expect(expressionHost.recordQuickReaction).toHaveBeenCalledExactlyOnceWith(reaction);
        expect(changeReaction).toHaveBeenCalledExactlyOnceWith('t1', 'm1', { operation: 'add', reaction });
    });

    it('announces my pressed reaction and keeps focus in the thread after its pill is removed', async () => {
        const work = createPricingWork();
        const thread: DesignCommentThread = {
            id: 't1', frameId: 'pricing-page', nodeId: layerIdByName(work, 'pricing-page', 'Start a Team'),
            where: 'Pricing', resolved: false, parent: { messageId: 'm1' },
            messages: [{ id: 'm1', author: { name: 'Jules', initials: 'J', color: '#888', agent: false }, text: 'Ready?', at: '10:14',
                reactions: [{ actorId: 'me', equalityToken: 'my-token', reaction: { kind: 'unicode', emoji: '👍' } }] }],
        };
        const changeReaction = vi.fn(async () => {});
        const editor = await mount({ work, comments: [thread], initialSelection: null },
            { viewerAccountId: 'me', changeReaction, openThread: () => undefined });
        onTestFinished(editor.unmount);
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        const pill = editor.button('Remove reaction 👍')!;
        expect(pill.tabIndex).toBe(0);
        expect(pill.getAttribute('aria-pressed')).toBe('true');
        expect.soft(pill.getAttribute('aria-description')).toBe('You');
        pill.focus();
        expect(document.activeElement).toBe(pill);
        // jsdom omits the native Enter/Space default action on buttons.
        await act(async () => pill.click());
        expect(changeReaction).toHaveBeenCalledExactlyOnceWith('t1', 'm1', { operation: 'remove', equalityToken: 'my-token' });
        await editor.update({ comments: [{ ...thread, messages: [{ ...thread.messages[0]!, reactions: [] }] }] });
        expect(editor.button('Remove reaction 👍')).toBeUndefined();
        expect(editor.container.querySelector('.dce-thread')?.contains(document.activeElement)).toBe(true);
    });

    it('removes my custom reaction when I reopen More and choose it again', async () => {
        const work = createPricingWork();
        const reaction = { kind: 'pack_asset', packId: 'team', assetId: 'ship', version: 'v1', label: 'Ship' } as const;
        const thread: DesignCommentThread = {
            id: 't1', frameId: 'pricing-page', nodeId: layerIdByName(work, 'pricing-page', 'Start a Team'),
            where: 'Pricing', resolved: false, parent: { messageId: 'm1' },
            messages: [{ id: 'm1', author: { name: 'Jules', initials: 'J', color: '#888', agent: false }, text: 'Ready?', at: '10:14' }],
        };
        let reactions: NonNullable<DesignCommentThread['messages'][number]['reactions']> = [];
        const changeReaction = vi.fn(async (_discussion: string, _message: string, change: DesignReactionChange) => {
            reactions = change.operation === 'remove' ? reactions.filter(row => row.equalityToken !== change.equalityToken)
                : [{ actorId: 'me', equalityToken: 'my-token', reaction: change.reaction }];
        });
        const editor = await mount({ work, comments: [thread], initialSelection: null,
            expressionHost: { openExpressionPicker: async () => reaction } },
        { viewerAccountId: 'me', changeReaction, openThread: () => undefined });
        onTestFinished(editor.unmount);
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        const choose = async () => {
            await act(async () => editor.container.querySelector<HTMLButtonElement>('.reactions button.react')!.click());
            await act(async () => editor.button('More reactions')!.click());
            await editor.update({ comments: [{ ...thread, messages: [{ ...thread.messages[0]!, reactions }] }] });
        };
        await choose();
        expect(editor.button('Remove reaction')).toBeDefined();
        await choose();
        expect(editor.button('Remove reaction')).toBeUndefined();
        expect(changeReaction.mock.calls.map(([, , change]) => change)).toEqual([
            { operation: 'add', reaction }, { operation: 'remove', equalityToken: 'my-token' },
        ]);
    });

    it.each(['studio', 'touch'] as const)('shows the feedback target with the shared canvas selection and clears it on close (%s)', async (chrome) => {
        const work = createPricingWork();
        const layerId = layerIdByName(work, 'pricing-page', 'Start a Team');
        const editor = await mount({
            work, chrome, initialSelection: null, onComment: vi.fn(),
            initialFeedback: { frameId: 'pricing-page', layerId, audience: 'discussion' },
        });
        onTestFinished(editor.unmount);
        const box = editor.container.querySelector<HTMLElement>('.dce-selbox:not(.twin)')!;
        expect(box.style.display).toBe('block');
        expect(box.querySelector('em')?.textContent).toBe('Start a Team');
        const thread = editor.container.querySelector('.dce-thread')!;
        await act(async () => thread.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        expect(editor.container.querySelector('.dce-thread')).toBeNull();
        expect(box.style.display).toBe('none');
    });

    it('names the phone feedback sheet and posts through its primary action', async () => {
        const work = createPricingWork();
        const layerId = layerIdByName(work, 'pricing-page', 'Start a Team');
        const onComment = vi.fn(async () => ({ accepted: true }));
        const editor = await mount({
            work, chrome: 'touch', initialSelection: null, onComment,
            initialFeedback: { frameId: 'pricing-page', layerId, audience: 'discussion' },
        });
        onTestFinished(editor.unmount);
        const sheet = editor.container.querySelector('.dce-sheet[role=dialog]')!;
        const title = sheet.querySelector('h2');
        expect(title?.textContent).toBe('Feedback on Start a Team');
        expect(sheet.getAttribute('aria-labelledby')).toBe(title?.id);
        await writeNote(sheet, 'The call to action needs more space.');
        await act(async () => editor.button('Post comment')!.click());
        expect(onComment).toHaveBeenCalledWith({ frameId: 'pricing-page', nodeId: layerId }, 'The call to action needs more space.', null, undefined, undefined, expect.any(String));
        await act(async () => editor.button('Cancel')!.click());
        expect(editor.container.querySelector('.dce-sheet[role=dialog]')).toBeNull();
    });

    it('lists comments on a phone over the lower part of the art, with their total and no keyboard advice', async () => {
        const work = createPricingWork();
        const thread = (id: string, resolved: boolean): DesignCommentThread => ({ id, frameId: 'pricing-page', nodeId: layerIdByName(work, 'pricing-page', 'Start a Team'),
            where: 'Start a Team', resolved, parent: null,
            messages: [{ id: `${id}-1`, author: { name: 'Ana', initials: 'A', color: '#888888', agent: false }, at: 'now', text: 'Looks good.' }] });
        const open = async (props: Partial<DesignCanvasEditorProps>, demand?: ContextType<typeof DesignDiscussionDemand>) => {
            const editor = await mount({ work, chrome: 'touch', initialSelection: null, onComment: vi.fn(async () => ({ accepted: true })), ...props }, demand);
            onTestFinished(editor.unmount);
            await act(async () => editor.button('More')!.click());
            const entry = [...editor.container.querySelectorAll('button')].find(candidate => candidate.textContent === 'Comments')!;
            await act(async () => entry.click());
            return editor.container.querySelector('.dce-sheet[role=dialog]')!;
        };
        const listed = await open({ comments: [thread('a', false), thread('b', false), thread('c', true)] });
        expect(listed.classList.contains('medium')).toBe(true);
        expect(listed.querySelector('.dce-sheethead')?.textContent).toBe('Comments3');
        expect(listed.querySelector('h2')?.textContent).toBe('Comments');
        // The resolved comments weren't read, so their total isn't known.
        const partly = await open({ comments: [thread('a', false)] }, { openThread: () => undefined, counted: true, resolvedCounted: false });
        expect(partly.querySelector('.dce-sheethead')?.textContent).toBe('Comments');
        const empty = await open({ comments: [] });
        expect(empty.querySelector('.dce-empty')?.textContent).toBe('No comments yet.');
    });

    it.each([
        ['studio', 'touch', 'Comment on design'], ['touch', 'studio', 'Tell the agent'],
    ] as const)('keeps the selected feedback recipient from %s to %s', async (from, to, recipient) => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const onComment = vi.fn(async () => ({ accepted: true }));
        const onAskAgent = vi.fn(async () => ({ accepted: true }));
        let persisted = { text: '' };
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') persisted = { ...persisted, ...mutation.set };
            return { status: 'ready', value: persisted };
        };
        const writingToAgent = recipient === 'Tell the agent';
        const editor = await mount({
            work, chrome: from, onComment, onAskAgent, tellsThisSession: true,
            initialFeedback: { frameId, layerId, audience: writingToAgent ? 'discussion' : 'agent' },
            commentDraftDevice: { request, key: 'pricing-draft' },
        });
        onTestFinished(editor.unmount);
        const composer = () => editor.container.querySelector('.dce-thread')!;
        const text = 'There is a gap above this label.';
        await act(async () => editor.button(recipient)!.click());
        await writeNote(composer(), text);
        await editor.update({ chrome: to });
        expect(composer().querySelector('textarea')?.value).toBe(text);
        expect(composer().querySelector('[role=radio][aria-checked=true]')?.textContent).toBe(recipient);
        await act(async () => editor.button(writingToAgent ? 'Send' : 'Post comment')!.click());
        if (writingToAgent) expect(onAskAgent).toHaveBeenCalledWith({ frameId, nodeId: layerId }, text, null);
        else expect(onComment).toHaveBeenCalledWith({ frameId, nodeId: layerId }, text, null, undefined, undefined, expect.any(String));
        expect(writingToAgent ? onComment : onAskAgent).not.toHaveBeenCalled();
    });

    it('names the Session\'s Agent under the note once its name is known', async () => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        let named!: (name: string) => void;
        const readTellAgentName = vi.fn(() => new Promise<string>(resolve => { named = resolve; }));
        const editor = await mount({
            work, chrome: 'studio', onComment: async () => ({ accepted: true }), onAskAgent: async () => ({ accepted: true }),
            tellsThisSession: true, readTellAgentName,
            initialFeedback: { frameId, layerId: layerIdByName(work, frameId, 'Start a Team'), audience: 'agent' },
        });
        onTestFinished(editor.unmount);
        const note = () => editor.container.querySelector('.dce-thread')!.textContent;
        expect(note()).toContain('Goes to this session');
        await act(async () => named('Codex'));
        expect(note()).toContain('Goes to Codex in this session');
        expect(readTellAgentName).toHaveBeenCalledTimes(1);
    });

    it.each(['reopens the same pin', 'loses edit access'] as const)('keeps the feedback route when the editor %s mid-draft', async scenario => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const nodeId = layerIdByName(work, frameId, 'Start a Team');
        const parent = { messageId: 'm1' };
        const thread: DesignCommentThread = {
            id: 't1', frameId, nodeId, where: 'Start a Team', resolved: false, parent,
            messages: [{ id: 'm1', author: { name: 'Jules', initials: 'J', color: '#888', agent: false }, text: 'Ready?', at: '10:14' }],
        };
        const onComment = vi.fn(async () => ({ accepted: true }));
        const onAskAgent = vi.fn(async () => ({ accepted: true }));
        const editor = await mount({ work, comments: [thread], onComment, onAskAgent, initialSelection: null });
        onTestFinished(editor.unmount);
        const pin = editor.container.querySelector<HTMLButtonElement>('.dce-pin')!;
        await act(async () => pin.click());
        const composer = editor.container.querySelector('.dce-thread')!;
        const reopening = scenario === 'reopens the same pin';
        if (reopening) await act(async () => editor.button('Comment on design')!.click());
        const text = 'There is a gap above this label.';
        await writeNote(composer, text);
        if (reopening) await act(async () => pin.click());
        else await editor.update({ canEdit: false });
        expect(composer.querySelector('textarea')?.value).toBe(text);
        expect(composer.querySelector('[role=radio][aria-checked=true]')?.textContent)
            .toBe(reopening ? 'Comment on design' : 'Tell the agent');
        await act(async () => editor.button('Send')!.click());
        if (reopening) expect(onComment).toHaveBeenCalledExactlyOnceWith({ frameId, nodeId }, text, parent, undefined, undefined, expect.any(String));
        else expect(onAskAgent).toHaveBeenCalledExactlyOnceWith({ frameId, nodeId }, text, parent);
        expect(reopening ? onAskAgent : onComment).not.toHaveBeenCalled();
    });

    it('reopens a Team thread with its saved Agent recipient and keeps the usual default for older drafts', async () => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const nodeId = layerIdByName(work, frameId, 'Start a Team');
        const parent = { messageId: 'm1' };
        const thread: DesignCommentThread = {
            id: 't1', frameId, nodeId, where: 'Start a Team', resolved: false, parent,
            messages: [{ id: 'm1', author: { name: 'Jules', initials: 'J', color: '#888', agent: false }, text: 'Ready?', at: '10:14' }],
        };
        let persisted = { text: '' };
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') persisted = { ...persisted, ...mutation.set };
            return { status: 'ready', value: persisted };
        };
        const onComment = vi.fn(async () => ({ accepted: true }));
        const onAskAgent = vi.fn(async () => ({ accepted: true }));
        const editor = await mount({ work, comments: [thread], canEdit: false, onComment, onAskAgent,
            initialSelection: null, commentDraftDevice: { request, key: 'pricing-draft' } });
        onTestFinished(editor.unmount);
        const open = () => act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        const close = () => act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
        const composer = () => editor.container.querySelector('.dce-thread')!;
        const route = () => composer().querySelector('[role=radio][aria-checked=true]')?.textContent;
        await open();
        expect(route()).toBe('Comment on design');
        await act(async () => editor.button('Tell the agent')!.click());
        await writeNote(composer(), 'Keep this with the Agent.');
        await close();
        await open();
        expect(composer().querySelector('textarea')?.value).toBe('Keep this with the Agent.');
        expect(route()).toBe('Tell the agent');
        await act(async () => editor.button('Send')!.click());
        expect(onAskAgent).toHaveBeenCalledExactlyOnceWith({ frameId, nodeId }, 'Keep this with the Agent.', parent);
        expect(onComment).not.toHaveBeenCalled();

        await close();
        persisted = { text: 'A draft from before recipients were saved.' };
        await editor.update({ canEdit: true });
        await open();
        expect(composer().querySelector('textarea')?.value).toBe(persisted.text);
        expect(route()).toBe('Tell the agent');
    });

    it('keeps Tell in the device draft until Clear after both refusal and delivery', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const target = { frameId: 'pricing-page', nodeId: cta };
        // The Session's own answers, read by the one reader the editor uses.
        let answer: unknown = { kind: 'unavailable' };
        const onAskAgent = vi.fn(async () => {
            const handoff = readDesignHandoff(answer);
            return { accepted: handoff.delivered && handoff.sendResult !== undefined, handoff };
        });
        const onComment = vi.fn(async () => ({ accepted: true }));
        let persisted = { text: '' };
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update' && typeof mutation.set?.text === 'string') persisted = { text: mutation.set.text };
            return { status: 'ready', value: persisted };
        };
        const editor = await mount({ work, chrome: 'touch', initialSelection: { frameId: 'pricing-page', layerId: cta }, onAskAgent, onComment, tellsThisSession: true,
            commentDraftDevice: { request, key: 'pricing-draft' } });
        const open = () => act(async () => editor.button('Ask agent')!.click());
        await open();
        const note = () => editor.container.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        const chosen = () => editor.container.querySelector('.dce-thread [role=radio][aria-checked=true]')!;
        const agentChoice = chosen().textContent;
        await writeNote(editor.container.querySelector('.dce-thread')!, 'The picker sits too low.');
        await act(async () => editor.button('Send')!.click());
        expect(onAskAgent).toHaveBeenLastCalledWith(target, 'The picker sits too low.', null);
        expect(note().value).toBe('The picker sits too low.');
        expect(editor.container.querySelector('.dce-thread [role=alert]')).not.toBeNull();
        answer = { kind: 'sendResult', session: { serverId: 'home', sessionId: 's1' }, result: { status: 'accepted', localId: 'l1' } };
        await act(async () => editor.button('Send')!.click());
        expect(note().value).toBe('The picker sits too low.');
        expect(editor.container.querySelector('.dce-thread [role=alert]')).toBeNull();
        expect(editor.container.querySelector('.dce-thread [role=status]')).not.toBeNull();
        expect(onComment).not.toHaveBeenCalled();

        const close = () => act(async () => { note().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        await close();
        await open();
        expect(note().value).toBe('The picker sits too low.');
        await act(async () => editor.button('Clear')!.click());
        expect(note().value).toBe('');
        await close();
        await open();
        expect(note().value).toBe('');

        // The other audience, reached with the arrow keys; it tells no agent, and the next opening is the agent's again.
        await act(async () => { chosen().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
        expect(chosen().textContent).not.toBe(agentChoice);
        expect(document.activeElement).toBe(chosen());
        await writeNote(editor.container.querySelector('.dce-thread')!, 'Love the picker.');
        await act(async () => editor.button('Post comment')!.click());
        expect(onComment).toHaveBeenLastCalledWith(target, 'Love the picker.', null, undefined, undefined, expect.any(String));
        expect(onAskAgent).toHaveBeenCalledTimes(2);
        await act(async () => { note().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        await open();
        expect(chosen().textContent).toBe(agentChoice);
        await editor.unmount();
    });

    it('keeps a plain Tell awaiting approval in the current composer', async () => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = work.frames[frameId]!.layerTree.roots[0]!;
        const onAskAgent = vi.fn(async () => ({ accepted: false, handoff: readDesignHandoff({
            kind: 'approval_request_created', artifactId: 'tell-approval', actionId: 'session.input.handoff',
        }) }));
        const editor = await mount({ work, chrome: 'touch', initialFeedback: { frameId, layerId, audience: 'agent' },
            onAskAgent, tellsThisSession: true });
        onTestFinished(editor.unmount);
        const field = editor.container.querySelector('.dce-thread')!;
        await writeNote(field, 'Review the footer.');
        await act(async () => editor.button('Send')!.click());
        expect(field.textContent).toContain('Waiting for approval');
        await act(async () => editor.button('Send')!.click());
        expect(onAskAgent).toHaveBeenCalledOnce();
        expect(field.querySelector('textarea')?.value).toBe('Review the footer.');
        expect(editor.button('Cancel')).toBeDefined();
    });

    it('restores a pending Tell receipt on reopening and releases Send when that approval settles', async () => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = work.frames[frameId]!.layerTree.roots[0]!;
        const handoff = readDesignHandoff({
            kind: 'approval_request_created', artifactId: 'tell-approval', actionId: 'session.input.handoff',
        });
        const onAskAgent = vi.fn(async () => ({ accepted: false, handoff }));
        let stored = {};
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') stored = { ...stored, ...mutation.set };
            return { status: 'ready', value: stored };
        };
        let settle!: (result: { settled: boolean; handoff: { delivered: boolean; outcome: string } }) => void;
        const settlement = new Promise<Parameters<typeof settle>[0]>(resolve => { settle = resolve; });
        const observe = vi.fn(() => settlement);
        const open = (chrome: 'studio' | 'touch') => mount({ work, chrome, onComment: async () => ({ accepted: true }),
            initialFeedback: { frameId, layerId, audience: chrome === 'studio' ? 'agent' : 'discussion' }, onAskAgent, tellsThisSession: true,
            onSettleMarkupApproval: observe, commentDraftDevice: { request, key: 'pricing-draft' },
        });
        const desktop = await open('studio');
        try {
            await writeNote(desktop.container.querySelector('.dce-thread')!, 'Review the footer.');
            await act(async () => desktop.button('Send')!.click());
            expect(desktop.container.textContent).toContain('Waiting for approval');
        } finally { await desktop.unmount(); }

        const phone = await open('touch');
        try {
            const composer = phone.container.querySelector('.dce-thread')!;
            expect(composer.querySelector<HTMLTextAreaElement>('textarea[aria-label="Feedback for the agent"]')?.value).toBe('Review the footer.');
            expect(composer.textContent).toContain('Waiting for approval');
            expect(phone.button('Send')?.disabled).toBe(true);
            await act(async () => phone.button('Send')!.click());
            expect(onAskAgent).toHaveBeenCalledOnce();
            expect(observe).toHaveBeenLastCalledWith(handoff.approvalPending, expect.any(AbortSignal), undefined);
            await act(async () => settle({ settled: true, handoff: { delivered: false, outcome: 'Not sent.' } }));
            expect(composer.textContent).toContain('Not sent.');
            expect(phone.button('Send')?.disabled).toBe(false);
        } finally { await phone.unmount(); }

        const reopened = await open('touch');
        onTestFinished(reopened.unmount);
        expect(reopened.container.querySelector('.dce-thread')?.textContent).not.toContain('Waiting for approval');
        expect(reopened.button('Send')?.disabled).toBe(false);
        expect(onAskAgent).toHaveBeenCalledOnce();
    });

    it('shows failed note saves and clears, and retries them for the next surface', async () => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = work.frames[frameId]!.layerTree.roots[0]!;
        let stored = { text: '' };
        let failure: 'unavailable' | 'rejected' | undefined;
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') {
                if (failure === 'unavailable') return { status: 'unavailable', reason: 'scope_unavailable' };
                if (failure === 'rejected') throw new Error('device storage failed');
                stored = { ...stored, ...mutation.set };
            }
            return { status: 'ready', value: stored };
        };
        const open = async (chrome: 'studio' | 'touch') => {
            const editor = await mount({ work, chrome, initialFeedback: { frameId, layerId, audience: 'agent' },
                onAskAgent: async () => undefined, commentDraftDevice: { request, key: 'pricing-draft' } });
            const thread = editor.container.querySelector('.dce-thread')!;
            return { ...editor, thread, note: thread.querySelector('textarea')!, alert: () => thread.querySelector('[role=alert]') };
        };
        const studio = await open('studio');
        try {
            await writeNote(studio.thread, 'First draft.');
            expect(studio.alert()).toBeNull();
            failure = 'unavailable';
            await writeNote(studio.thread, 'Revised draft.');
            expect(studio.note.value).toBe('Revised draft.');
            expect(stored.text).toBe('First draft.');
            expect(studio.alert()).not.toBeNull();
            failure = undefined;
            await act(async () => studio.button('Retry')!.click());
            expect(studio.alert()).toBeNull();
        } finally { await studio.unmount(); }

        const phone = await open('touch');
        try {
            expect(phone.note.value).toBe('Revised draft.');
            failure = 'rejected';
            await act(async () => phone.button('Clear')!.click());
            expect(phone.note.value).toBe('');
            expect(stored.text).toBe('Revised draft.');
            expect(phone.alert()).not.toBeNull();
            failure = undefined;
            await act(async () => phone.button('Retry')!.click());
            expect(phone.alert()).toBeNull();
        } finally { await phone.unmount(); }

        const reopened = await open('studio');
        onTestFinished(reopened.unmount);
        expect(reopened.note.value).toBe('');
    });

    it.each(['unavailable', 'rejected'] as const)('restores the saved note after a %s first read', async failure => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = work.frames[frameId]!.layerTree.roots[0]!;
        let stored = { text: 'Original note', audience: 'comment', localId: 'original-comment' };
        let first = true;
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'read' && first) {
                first = false;
                if (failure === 'rejected') throw new Error('device storage failed');
                return { status: 'unavailable', reason: 'scope_unavailable' };
            }
            if (mutation.operation === 'update') stored = { ...stored, ...mutation.set };
            return { status: 'ready', value: stored };
        };
        const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>().mockResolvedValue({ accepted: false });
        const editor = await mount({ work, chrome: 'touch', initialFeedback: { frameId, layerId, audience: 'discussion' },
            onComment, commentDraftDevice: { request, key: 'pricing-draft' } });
        onTestFinished(editor.unmount);
        const field = editor.container.querySelector('.dce-thread')!;
        expect(field.querySelector('[role=alert]')).not.toBeNull();
        expect(field.querySelector('textarea')?.readOnly).toBe(true);
        await writeNote(field, 'Unseen replacement');
        expect(stored.text).toBe('Original note');
        await act(async () => editor.button('Retry')!.click());
        expect(field.querySelector('[role=alert]')).toBeNull();
        expect(field.querySelector('textarea')?.value).toBe('Original note');
        await act(async () => editor.button('Post comment')!.click());
        expect(onComment.mock.calls[0]?.[1]).toBe('Original note');
        expect(onComment.mock.calls[0]?.[5]).toBe('original-comment');
    });

    const refusedMedia = [
        { kind: 'pack_asset', packId: 'waves', assetId: 'wave', version: '2', label: 'Wave' },
        { kind: 'linked_gif', providerId: 'klipy', vendorId: 'wave-gif', label: 'Waving', attribution: 'via KLIPY' },
    ] as const;

    it.each(refusedMedia.flatMap(choice => ['', 'Keep this text.'].map(text => ({ choice, text }))))(
        'reopens refused one-press $choice.kind with draft text "$text" and posts it once', async ({ choice, text }) => {
            const work = createPricingWork();
            const frameId = 'pricing-page';
            const layerId = layerIdByName(work, frameId, 'Start a Team');
            let persisted: Extract<Parameters<PluginUiHostApi['deviceState']>[0], { operation: 'update' }>['initial'] | null = null;
            const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
                if (mutation.operation === 'update') persisted = { ...(persisted ?? mutation.initial), ...mutation.set };
                return { status: 'ready', value: persisted };
            };
            const posted: ReturnType<typeof buildDesignCommentParts>[] = [];
            const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>()
                .mockResolvedValueOnce({ accepted: false })
                .mockImplementation(async (_target, draft) => {
                    posted.push(buildDesignCommentParts(draft));
                    return { accepted: true };
                });
            const open = () => mount({
                work, chrome: 'studio', initialSelection: null, onComment,
                initialFeedback: { frameId, layerId, audience: 'discussion' },
                commentDraftDevice: { request, key: 'refused-media' },
                expressionHost: { openExpressionPicker: async () => ({ kind: 'compose', delivery: 'send', choice }) },
            });
            const first = await open();
            try {
                if (text) await writeNote(first.container.querySelector('.dce-thread')!, text);
                await act(async () => first.button('Add expression')!.click());
                expect(onComment).toHaveBeenCalledExactlyOnceWith({ frameId, nodeId: layerId },
                    { text: '', expressions: [expect.objectContaining(choice)] }, null, undefined, undefined, expect.any(String));
                expect(posted).toHaveLength(0);
                expect(first.container.querySelector('.dce-expr-tray')?.textContent ?? '').toContain(choice.label);
            } finally { await first.unmount(); }

            const reopened = await open();
            onTestFinished(reopened.unmount);
            expect(reopened.container.querySelector('.dce-thread textarea')).toHaveProperty('value', text);
            expect(reopened.container.querySelector('.dce-expr-tray')?.textContent ?? '').toContain(choice.label);
            await act(async () => reopened.button('Send')!.click());
            expect(onComment).toHaveBeenCalledTimes(2);
            expect(onComment).toHaveBeenLastCalledWith({ frameId, nodeId: layerId },
                { text, expressions: [expect.objectContaining(choice)] }, null, undefined, undefined, expect.any(String));
            expect(posted).toHaveLength(1);
            expect(reopened.container.querySelector('.dce-expr-tray')).toBeNull();
        });

    it('keeps restored feedback pinned until the writer starts a new comment on the reopened Work', async () => {
        const work = createPricingWork();
        const feedback = { frameId: 'pricing-page', layerId: layerIdByName(work, 'pricing-page', 'Start a Team'), audience: 'discussion' as const };
        const target = { frameId: feedback.frameId, nodeId: feedback.layerId };
        let persisted = { text: '' };
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') persisted = { ...persisted, ...mutation.set };
            return { status: 'ready', value: persisted };
        };
        const onComment = vi.fn(async () => ({ accepted: false }));
        const open = (mode: 'plain' | 'e2ee') => mount({
            work, chrome: 'touch', initialSelection: null, initialFeedback: feedback, onComment,
            commentDraftDevice: { request, key: 'pricing-draft' }, commentItemEncryptionMode: mode,
        });
        const first = await open('plain');
        const field = (editor: Awaited<ReturnType<typeof open>>) => editor.container.querySelector('.dce-thread')!;
        await writeNote(field(first), 'Keep this draft.');
        await act(async () => first.button('Post comment')!.click());
        expect(onComment).toHaveBeenLastCalledWith(target, 'Keep this draft.', null, 'plain', undefined, expect.any(String));
        await first.unmount();

        const reopened = await open('e2ee');
        onTestFinished(reopened.unmount);
        expect(field(reopened).querySelector('textarea')?.value).toBe('Keep this draft.');
        await act(async () => reopened.button('Post comment')!.click());
        expect(onComment).toHaveBeenLastCalledWith(target, 'Keep this draft.', null, 'plain', undefined, expect.any(String));

        await writeNote(field(reopened), '');
        await writeNote(field(reopened), 'A new comment here.');
        await act(async () => reopened.button('Post comment')!.click());
        expect(onComment).toHaveBeenLastCalledWith(target, 'A new comment here.', null, 'e2ee', undefined, expect.any(String));
    });

    it.each(['same note', 'newer note', 'unsaved send identity'] as const)(
        'settles a posted note after dismissal with the %s on the device', async scenario => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const posted = Promise.withResolvers<{ accepted: true }>();
        const onComment = vi.fn(() => posted.promise);
        let stored = { text: '' };
        let failIdentityWrite = scenario === 'unsaved send identity';
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') {
                if (failIdentityWrite && typeof mutation.set.localId === 'string') {
                    failIdentityWrite = false;
                    throw new Error('Device write failed');
                }
                stored = { ...stored, ...mutation.set };
            }
            return { status: 'ready', value: stored };
        };
        const editor = await mount({ work, chrome: 'touch', initialSelection: { frameId, layerId },
            onComment, onAskAgent: async () => undefined, tellsThisSession: true, commentDraftDevice: { request, key: 'pricing-draft' } });
        onTestFinished(editor.unmount);
        const field = () => editor.container.querySelector('.dce-thread')!;
        const close = () => act(async () => field().querySelector('textarea')!
            .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        const open = () => act(async () => editor.button('Ask agent')!.click());
        await open();
        const audience = editor.container.querySelector('[role=radio][aria-checked=true]')!;
        await act(async () => audience.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
        await writeNote(field(), 'Posted note 👍');
        await act(async () => editor.button('Post comment')!.click());
        await close();
        expect(editor.container.querySelector('.dce-thread')).toBeNull();

        if (scenario === 'newer note') {
            await open();
            await writeNote(field(), 'New note');
        }
        await act(async () => posted.resolve({ accepted: true }));
        if (scenario === 'newer note') await close();
        await open();
        expect(field().querySelector('textarea')?.value).toBe(scenario === 'newer note' ? 'New note' : '');
        expect(onComment).toHaveBeenCalledOnce();
    });

    it.each(refusedMedia.flatMap(choice => [true, false].map(accepted => ({ choice, accepted }))))(
        'keeps a replacement draft when a one-press $choice.kind settles (accepted: $accepted)', async ({ choice, accepted }) => {
            const work = createPricingWork();
            const frameId = 'pricing-page';
            const layerId = layerIdByName(work, frameId, 'Start a Team');
            const posted = Promise.withResolvers<{ accepted: boolean; threadId?: string }>();
            const onComment = vi.fn(() => posted.promise);
            type DraftValue = Extract<Parameters<PluginUiHostApi['deviceState']>[0], { operation: 'update' }>['initial'];
            const drafts = new Map<string, DraftValue>();
            const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
                if (mutation.operation === 'update') {
                    drafts.set(mutation.key, { ...(drafts.get(mutation.key) ?? mutation.initial), ...mutation.set });
                }
                return { status: 'ready', value: drafts.get(mutation.key) ?? null };
            };
            const editor = await mount({ work, chrome: 'touch', initialSelection: { frameId, layerId }, onComment,
                onAskAgent: async () => undefined, tellsThisSession: true, commentDraftDevice: { request, key: 'pricing-draft' },
                expressionHost: { openExpressionPicker: async () => ({ kind: 'compose', delivery: 'send', choice }) } });
            onTestFinished(editor.unmount);
            const field = () => editor.container.querySelector('.dce-thread')!;
            const close = () => act(async () => editor.button('Cancel')!.click());
            const open = async () => {
                await act(async () => editor.button('Ask agent')!.click());
                const audience = field().querySelector('[role=radio][aria-checked=true]')!;
                await act(async () => audience.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
            };
            await open();
            await writeNote(field(), 'Earlier note');
            await act(async () => editor.button('Add expression')!.click());
            expect(onComment).toHaveBeenCalledOnce();
            await close();
            await open();
            await writeNote(field(), 'New note');
            await act(async () => posted.resolve(accepted ? { accepted, threadId: 'earlier-thread' } : { accepted }));
            await close();
            await open();
            expect(field().querySelector('textarea')?.value).toBe('New note');
            expect(field().querySelector('.dce-expr-tray')?.textContent?.includes(choice.label) ?? false).toBe(!accepted);
            expect([...drafts.values()].map(item => item.text)).toEqual(['New note']);
            expect(onComment).toHaveBeenCalledOnce();
        });

    it.each(['write', 'read'] as const)('replays a lost sticker after a failed device %s without posting its companion note', async failure => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const sticker = refusedMedia[0];
        let stored = { text: '' };
        let fail = false;
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (fail && (failure === 'read' ? mutation.operation === 'read'
                : mutation.operation === 'update' && Boolean(mutation.set.standalonePost))) {
                fail = false;
                return { status: 'unavailable', reason: 'scope_unavailable' };
            }
            if (mutation.operation === 'update') stored = { ...stored, ...mutation.set };
            return { status: 'ready', value: stored };
        };
        const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>()
            .mockImplementationOnce(async () => {
                fail = true;
                return { accepted: false, outcomeUnknown: true };
            })
            .mockResolvedValue({ accepted: true });
        const editor = await mount({ work, chrome: 'touch', initialFeedback: { frameId, layerId, audience: 'discussion' },
            onComment, commentDraftDevice: { request, key: 'pricing-draft' },
            expressionHost: { openExpressionPicker: async () => ({ kind: 'compose', delivery: 'send', choice: sticker }) } });
        onTestFinished(editor.unmount);
        const field = editor.container.querySelector('.dce-thread')!;
        const text = 'Keep this note aside';
        await writeNote(field, text);
        await act(async () => editor.button('Add expression')!.click());
        expect(onComment.mock.calls[0]?.[1]).toEqual({ text: '', expressions: [expect.objectContaining(sticker)] });
        expect(field.querySelector('[role=alert]')).not.toBeNull();

        await act(async () => editor.button('Post comment')!.click());
        expect(onComment.mock.calls[1]).toEqual(onComment.mock.calls[0]);
        expect(field.querySelector('textarea')?.value).toBe(text);
        expect(stored.text).toBe(text);
        expect(editor.button('Remove Wave')).toBeUndefined();
        expect(field.querySelector('[role=alert]')).toBeNull();
    });

    it.each(['new comment', 'guest reply'] as const)('locks an unconfirmed first sticker in a %s until the exact submission is retried', async entry => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const pin = { frameId, nodeId: layerId, x: 0.5, y: 0.5 };
        const guest = (id: string, name: string) => ({
            id, guestActorId: id, createdAt: 1, hidden: false, author: 'guest' as const,
            content: { parts: [{ t: 'text' as const, text: 'Looks good' }], publicReview: { name, pin } },
        });
        const comments = entry === 'guest reply' ? projectDesignLinkReview([guest('first-guest', 'Alex'),
            { ...guest('second-guest', 'Bella'), replyTo: 'first-guest' }], { artifactId: 'work-1', shareId: 'share-1' }, work) : [];
        type DraftValue = Extract<Parameters<PluginUiHostApi['deviceState']>[0], { operation: 'update' }>['initial'];
        const drafts = new Map<string, DraftValue>();
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') drafts.set(mutation.key, { ...(drafts.get(mutation.key) ?? mutation.initial), ...mutation.set });
            return { status: 'ready', value: drafts.get(mutation.key) ?? null };
        };
        const pending = Promise.withResolvers<{ accepted: boolean; outcomeUnknown: true }>();
        const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>()
            .mockImplementationOnce(() => pending.promise)
            .mockResolvedValueOnce({ accepted: true });
        const props = {
            work, chrome: 'touch' as const, comments, onComment,
            ...(entry === 'new comment' ? { initialFeedback: { frameId, layerId, audience: 'discussion' as const } } : {}),
            commentDraftDevice: { request, key: 'pricing-draft' },
            expressionHost: {
                openExpressionPicker: async () => ({ kind: 'compose' as const, delivery: 'send' as const, choice: refusedMedia[0] }),
                suggestExpressions: async () => ({ rows: [] }),
            },
        };
        const open = async () => {
            const editor = await mount(props);
            if (entry === 'guest reply') {
                const marker = editor.container.querySelector<HTMLButtonElement>('.dce-pin')!;
                await act(async () => marker.click());
            }
            return editor;
        };
        const field = (editor: Awaited<ReturnType<typeof open>>) => editor.container.querySelector('.dce-thread')!;
        const recipient = (editor: Awaited<ReturnType<typeof open>>) => field(editor).querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
        const expectLocked = (editor: Awaited<ReturnType<typeof open>>) => {
            expect(editor.button('Add expression')?.disabled).toBe(true);
            expect(field(editor).querySelector('textarea')?.getAttribute('aria-autocomplete')).toBeNull();
            expect(field(editor).querySelector('textarea')?.readOnly).toBe(true);
            if (entry === 'guest reply') {
                expect(recipient(editor)?.getAttribute('aria-label')).toBe('Bella');
                expect(recipient(editor)?.disabled).toBe(true);
            }
        };

        const first = await open();
        try {
            expect(first.button('Add expression')?.disabled).toBe(false);
            expect(field(first).querySelector('textarea')?.getAttribute('aria-autocomplete')).toBe('list');
            if (entry === 'guest reply') {
                await act(async () => recipient(first)!.click());
                const bella = [...field(first).querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
                    .find(option => option.textContent?.trim() === 'Bella')!;
                await act(async () => bella.click());
            }
            await act(async () => first.button('Add expression')!.click());
            expect(onComment.mock.calls[0]?.[1]).toMatchObject({ text: '', expressions: [refusedMedia[0]] });
            if (entry === 'guest reply') expect(onComment.mock.calls[0]?.[4]).toBe('second-guest');
            expectLocked(first);
            await act(async () => pending.resolve({ accepted: false, outcomeUnknown: true }));
            expectLocked(first);
        } finally {
            await first.unmount();
        }

        const resumed = await open();
        onTestFinished(resumed.unmount);
        expectLocked(resumed);
        await act(async () => resumed.button('Post comment')!.click());
        expect(onComment.mock.calls).toEqual([onComment.mock.calls[0], onComment.mock.calls[0]]);
        expect(resumed.button('Add expression')?.disabled).toBe(false);
    });

    it('shows the original guest on a pending sticker retry until it settles', async () => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const guest = (id: string, name: string) => ({
            id, createdAt: 1, hidden: false, author: 'guest' as const,
            content: { parts: [{ t: 'text' as const, text: 'Looks good' }], publicReview: { name, pin: { frameId, nodeId: layerId, x: 0.5, y: 0.5 } } },
        });
        const first = guest('first-guest', 'Alex');
        const second = guest('second-guest', 'Bella');
        const comments = projectDesignLinkReview([first, { ...second, replyTo: first.id }],
            { artifactId: 'work-1', shareId: 'share-1' }, work);
        let stored = { text: '' };
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') stored = { ...stored, ...mutation.set };
            return { status: 'ready', value: stored };
        };
        const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>()
            .mockResolvedValueOnce({ accepted: false, outcomeUnknown: true })
            .mockResolvedValue({ accepted: true });
        const editor = await mount({ work, chrome: 'touch', comments, initialSelection: null, onComment,
            commentDraftDevice: { request, key: 'pricing-draft' },
            expressionHost: { openExpressionPicker: async () => ({ kind: 'compose', delivery: 'send', choice: refusedMedia[0] }) } });
        onTestFinished(editor.unmount);
        const pin = editor.container.querySelector<HTMLButtonElement>('.dce-pin')!;
        const thread = () => editor.container.querySelector('.dce-thread')!;
        const recipient = () => thread().querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
        const choose = async (name: string) => {
            await act(async () => recipient().click());
            const option = [...thread().querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
                .find(item => item.textContent?.trim() === name);
            await act(async () => option?.click());
        };

        await act(async () => pin.click());
        await choose('Bella');
        expect(recipient().getAttribute('aria-label')).toBe('Bella');
        const text = 'Notes for later';
        await writeNote(thread(), text);
        await act(async () => editor.button('Add expression')!.click());
        expect(onComment.mock.calls[0]?.[4]).toBe(second.id);
        await choose('Alex');
        await act(async () => editor.button('Cancel')!.click());
        await act(async () => pin.click());

        const displayedGuest = recipient().getAttribute('aria-label');
        await act(async () => editor.button('Post comment')!.click());
        expect({ displayedGuest, retry: onComment.mock.calls[1] }).toEqual({ displayedGuest: 'Bella', retry: onComment.mock.calls[0] });
        expect(thread().querySelector('textarea')?.value).toBe(text);

        await choose('Alex');
        expect(recipient().getAttribute('aria-label')).toBe('Alex');
        await act(async () => editor.button('Post comment')!.click());
        expect(onComment.mock.calls[2]?.[1]).toBe(text);
        expect(onComment.mock.calls[2]?.[4]).toBeUndefined();
    });

    it.each([
        { outcome: 'refused', replyTo: 'Alex', replyOutcome: 'already uncertain' },
        { outcome: 'accepted', replyTo: 'Alex', replyOutcome: 'already uncertain' },
        { outcome: 'uncertain', replyTo: 'Alex', replyOutcome: 'already uncertain' },
        { outcome: 'refused', replyTo: 'Bella', replyOutcome: 'uncertain' },
        { outcome: 'refused', replyTo: 'Bella', replyOutcome: 'accepted' },
    ] as const)(
        'keeps $replyTo’s $replyOutcome reply separate after Bella’s older sticker is $outcome', async ({ outcome, replyTo, replyOutcome }) => {
            const work = createPricingWork();
            const frameId = 'pricing-page';
            const layerId = layerIdByName(work, frameId, 'Start a Team');
            const guest = (id: string, name: string) => ({
                id, createdAt: 1, hidden: false, author: 'guest' as const,
                content: { parts: [{ t: 'text' as const, text: 'Looks good' }], publicReview: { name, pin: { frameId, nodeId: layerId, x: 0.5, y: 0.5 } } },
            });
            const alex = guest('first-guest', 'Alex');
            const bella = guest('second-guest', 'Bella');
            const comments = projectDesignLinkReview([alex, { ...bella, replyTo: alex.id }],
                { artifactId: 'work-1', shareId: 'share-1' }, work);
            const sticker = Promise.withResolvers<{ accepted: boolean; outcomeUnknown?: true }>();
            const reply = Promise.withResolvers<{ accepted: boolean; outcomeUnknown?: true }>();
            const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>()
                .mockReturnValueOnce(sticker.promise)
                .mockReturnValueOnce(replyOutcome === 'already uncertain' ? Promise.resolve({ accepted: false, outcomeUnknown: true }) : reply.promise)
                .mockResolvedValue({ accepted: true });
            let stored = { text: '' };
            const request: PluginUiHostApi['deviceState'] = async mutation => {
                if (mutation.operation === 'update') stored = { ...stored, ...mutation.set };
                return { status: 'ready', value: stored };
            };
            const pickExpression = vi.fn(async () => ({ kind: 'compose' as const, delivery: 'send' as const, choice: refusedMedia[0] }));
            const editor = await mount({ work, chrome: 'touch', comments, initialSelection: null, onComment,
                commentDraftDevice: { request, key: 'pricing-draft' },
                expressionHost: { openExpressionPicker: pickExpression } });
            onTestFinished(editor.unmount);
            const thread = () => editor.container.querySelector('.dce-thread')!;
            const recipient = () => thread().querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
            const open = () => act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
            const close = () => act(async () => editor.button('Cancel')!.click());
            const choose = async (name: string) => {
                await act(async () => recipient().click());
                const option = [...thread().querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
                    .find(item => item.textContent?.trim() === name);
                await act(async () => option!.click());
            };

            await open();
            await choose('Bella');
            await writeNote(thread(), 'Bella’s companion note');
            await act(async () => editor.button('Add expression')!.click());
            expect(onComment.mock.calls[0]?.[4]).toBe(bella.id);
            await close();

            await open();
            await choose(replyTo);
            const text = `Reply for ${replyTo}`;
            await writeNote(thread(), text);
            await act(async () => editor.button('Post comment')!.click());
            const replyAttempt = onComment.mock.calls[1];
            expect(replyAttempt?.[1]).toBe(text);
            expect(replyAttempt?.[4]).toBe(replyTo === 'Bella' ? bella.id : undefined);
            expect(replyAttempt?.[5]).toEqual(expect.any(String));
            await close();
            await act(async () => sticker.resolve(outcome === 'uncertain'
                ? { accepted: false, outcomeUnknown: true }
                : { accepted: outcome === 'accepted' }));
            if (replyOutcome !== 'already uncertain') {
                await act(async () => reply.resolve(replyOutcome === 'accepted'
                    ? { accepted: true } : { accepted: false, outcomeUnknown: true }));
            }

            await open();
            expect(thread().querySelector('textarea')?.value).toBe(replyOutcome === 'accepted' ? '' : text);
            const retainedRecipient = recipient().getAttribute('aria-label');
            const remove = editor.button('Remove Wave') ?? editor.button('Wave ×');
            if (outcome !== 'accepted') {
                const picker = editor.button('Add expression')!;
                expect(picker.disabled).toBe(true);
                pickExpression.mockResolvedValueOnce({ kind: 'compose', delivery: 'send', choice: refusedMedia[1] });
                await act(async () => picker.click());
                expect(pickExpression).toHaveBeenCalledTimes(1);
                expect(remove).toBeDefined();
                await act(async () => remove!.click());
                expect(editor.button('Add expression')!.disabled).toBe(false);
            } else expect(remove).toBeUndefined();
            expect(retainedRecipient).toBe(outcome === 'accepted' ? 'Alex' : 'Bella');
            if (replyOutcome === 'accepted') {
                expect(editor.button('Post comment')?.disabled).toBe(true);
                expect(onComment).toHaveBeenCalledTimes(2);
            } else {
                await act(async () => editor.button('Post comment')!.click());
                expect(onComment.mock.calls[2]).toEqual(replyAttempt);
            }
        });

    it.each(['Alex', 'Bella'])('reopens a guest reply after a lost response and posts to %s', async finalGuest => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const guest = (id: string, name: string) => ({
            id, createdAt: 1, hidden: false, author: 'guest' as const,
            content: { parts: [{ t: 'text' as const, text: 'Looks good' }], publicReview: { name, pin: { frameId, nodeId: layerId, x: 0.5, y: 0.5 } } },
        });
        const first = guest('first-guest', 'Alex');
        const second = guest('second-guest', 'Bella');
        const comments = projectDesignLinkReview([first, { ...second, replyTo: first.id }],
            { artifactId: 'work-1', shareId: 'share-1' }, work);
        let stored = { text: '' };
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') stored = { ...stored, ...mutation.set };
            return { status: 'ready', value: stored };
        };
        const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>()
            .mockResolvedValueOnce({ accepted: false, outcomeUnknown: true })
            .mockResolvedValueOnce({ accepted: true });
        const editor = await mount({ work, chrome: 'touch', comments, initialSelection: null, onComment,
            commentDraftDevice: { request, key: 'pricing-draft' } });
        onTestFinished(editor.unmount);
        const pin = editor.container.querySelector<HTMLButtonElement>('.dce-pin')!;
        const thread = () => editor.container.querySelector('.dce-thread')!;
        const recipient = () => thread().querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
        const choose = async (name: string) => {
            await act(async () => recipient().click());
            const option = [...thread().querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
                .find(item => item.textContent?.trim() === name);
            await act(async () => option!.click());
        };

        await act(async () => pin.click());
        await choose('Bella');
        await writeNote(thread(), 'Thanks for your feedback.');
        await act(async () => editor.button('Post comment')!.click());
        await choose('Alex');
        if (finalGuest === 'Bella') await choose('Bella');
        await act(async () => editor.button('Cancel')!.click());
        await act(async () => pin.click());
        expect(recipient().getAttribute('aria-label')).toBe(finalGuest);
        await act(async () => editor.button('Post comment')!.click());

        const [submitted, retried] = onComment.mock.calls;
        expect(submitted?.[4]).toBe(second.id);
        if (finalGuest === 'Bella') expect(retried).toEqual(submitted);
        else {
            expect(retried?.[1]).toBe(submitted?.[1]);
            expect(retried?.[4]).toBeUndefined();
            expect(retried?.[5]).not.toBe(submitted?.[5]);
        }
        expect(thread().querySelector('textarea')?.value).toBe('');
    });

    it('keeps the existing reply when a sticker retry opens its thread', async () => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const thread: DesignCommentThread = {
            id: 'wave-thread', frameId, nodeId: layerId, where: 'Pricing', resolved: false,
            parent: { messageId: 'wave-message' }, messages: [],
        };
        type DraftValue = Extract<Parameters<PluginUiHostApi['deviceState']>[0], { operation: 'update' }>['initial'];
        const drafts = new Map<string, DraftValue>();
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') drafts.set(mutation.key, { ...(drafts.get(mutation.key) ?? mutation.initial), ...mutation.set });
            return { status: 'ready', value: drafts.get(mutation.key) ?? null };
        };
        const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>()
            .mockResolvedValueOnce({ accepted: false, outcomeUnknown: true })
            .mockResolvedValueOnce({ accepted: true, threadId: thread.id });
        const props = { work, chrome: 'touch' as const, initialFeedback: { frameId, layerId, audience: 'discussion' as const }, comments: [thread],
            onComment, commentDraftDevice: { request, key: 'pricing-draft' },
            expressionHost: { openExpressionPicker: async () => ({ kind: 'compose' as const, delivery: 'send' as const, choice: refusedMedia[0] }) } };
        const editor = await mount(props);
        const field = () => editor.container.querySelector('.dce-thread')!;
        const root = field();
        await writeNote(root, 'Unsent companion note');
        await act(async () => editor.button('Add expression')!.click());
        await act(async () => editor.button('Cancel')!.click());
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        await writeNote(field(), 'Newer reply');
        await editor.unmount();
        const reopened = await mount(props);
        onTestFinished(reopened.unmount);
        expect(reopened.container.querySelector('textarea')?.value).toBe('Unsent companion note');
        await act(async () => reopened.button('Post comment')!.click());
        expect(onComment.mock.calls[1]).toEqual(onComment.mock.calls[0]);
        expect(reopened.container.querySelector('textarea')?.value).toBe('Newer reply');
        expect([...drafts.values()]).toContainEqual(expect.objectContaining({ text: 'Unsent companion note' }));
    });

    it.each(['unknown', 'accepted'] as const)('keeps the newer sticker retry when an older answer is %s', async older => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const first = Promise.withResolvers<{ accepted: boolean; outcomeUnknown?: boolean }>();
        const second = Promise.withResolvers<{ accepted: boolean; outcomeUnknown: boolean }>();
        const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>();
        if (older === 'accepted') onComment.mockResolvedValueOnce({ accepted: false, outcomeUnknown: true });
        onComment.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValue({ accepted: false, outcomeUnknown: true });
        type DraftValue = Extract<Parameters<PluginUiHostApi['deviceState']>[0], { operation: 'update' }>['initial'];
        const drafts = new Map<string, DraftValue>();
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') drafts.set(mutation.key, { ...(drafts.get(mutation.key) ?? mutation.initial), ...mutation.set });
            return { status: 'ready', value: drafts.get(mutation.key) ?? null };
        };
        let choice: (typeof refusedMedia)[number] = refusedMedia[0];
        const props = { work, chrome: 'touch' as const, initialFeedback: { frameId, layerId, audience: 'discussion' as const },
            onComment, commentDraftDevice: { request, key: 'pricing-draft' },
            expressionHost: { openExpressionPicker: async () => ({ kind: 'compose' as const, delivery: 'send' as const, choice }) } };
        const before = await mount(props);
        await writeNote(before.container.querySelector('.dce-thread')!, 'Older note');
        await act(async () => before.button('Add expression')!.click());
        if (older === 'accepted') await act(async () => before.button('Post comment')!.click());
        await before.unmount();

        const current = await mount(props);
        if (older === 'accepted') await act(async () => current.button(`Remove ${choice.label}`)!.click());
        await writeNote(current.container.querySelector('.dce-thread')!, 'Newer note');
        choice = refusedMedia[1];
        await act(async () => current.button('Add expression')!.click());
        await act(async () => second.resolve({ accepted: false, outcomeUnknown: true }));
        await act(async () => first.resolve(older === 'unknown' ? { accepted: false, outcomeUnknown: true } : { accepted: true }));
        await current.unmount();

        const reopened = await mount(props);
        onTestFinished(reopened.unmount);
        expect(reopened.container.querySelector('textarea')?.value).toBe('Newer note');
        await act(async () => reopened.button('Post comment')!.click());
        const newerCall = older === 'accepted' ? 2 : 1;
        expect(onComment.mock.calls[newerCall + 1]).toEqual(onComment.mock.calls[newerCall]);
    });

    it('reuses the comment retry id across an audience detour and after a sticker opens its thread', async () => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const thread: DesignCommentThread = {
            id: 'sticker-thread', frameId, nodeId: layerId, where: 'Pricing', resolved: false,
            parent: { messageId: 'sticker-message' }, messages: [],
        };
        type DraftValue = Extract<Parameters<PluginUiHostApi['deviceState']>[0], { operation: 'update' }>['initial'];
        const drafts = new Map<string, DraftValue>();
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') {
                drafts.set(mutation.key, { ...(drafts.get(mutation.key) ?? mutation.initial), ...mutation.set });
            }
            return { status: 'ready', value: drafts.get(mutation.key) ?? null };
        };
        const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>()
            .mockResolvedValueOnce({ accepted: false })
            .mockResolvedValueOnce({ accepted: false })
            .mockResolvedValueOnce({ accepted: true, threadId: thread.id })
            .mockResolvedValueOnce({ accepted: true });
        const props = { work, chrome: 'touch' as const, initialSelection: { frameId, layerId }, onComment,
            onAskAgent: async () => undefined, tellsThisSession: true, commentDraftDevice: { request, key: 'pricing-draft' },
            expressionHost: { openExpressionPicker: async () => ({ kind: 'compose' as const, delivery: 'send' as const, choice: refusedMedia[0] }) } };
        const editor = await mount(props);
        try {
            await act(async () => editor.button('Ask agent')!.click());
            const audience = editor.container.querySelector('[role=radio][aria-checked=true]')!;
            await act(async () => audience.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
            await writeNote(editor.container.querySelector('.dce-thread')!, 'Retry this comment.');
            await act(async () => editor.button('Post comment')!.click());
            const firstAttempt = onComment.mock.calls[0];
            expect(firstAttempt?.[1]).toBe('Retry this comment.');
            await act(async () => editor.container.querySelector('[role=radio][aria-checked=true]')!
                .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
            expect(editor.button('Send')).toBeTruthy();
            await act(async () => editor.container.querySelector('[role=radio][aria-checked=true]')!
                .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
            await act(async () => editor.button('Post comment')!.click());
            expect(onComment.mock.calls[1]?.[5]).toBe(firstAttempt?.[5]);
            await act(async () => editor.button('Add expression')!.click());
            expect(onComment.mock.calls[2]?.[1]).toMatchObject({ text: '', expressions: [refusedMedia[0]] });
            expect(onComment.mock.calls[2]?.[5]).not.toBe(firstAttempt?.[5]);
        } finally {
            await editor.unmount();
        }
        const reopened = await mount({ ...props, comments: [thread] });
        try {
            await act(async () => reopened.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
            expect(reopened.container.querySelector('textarea')?.value).toBe('Retry this comment.');
            await act(async () => reopened.button('Post comment')!.click());
            expect(onComment).toHaveBeenCalledTimes(4);
            expect(onComment.mock.calls[3]?.[5]).toBe(onComment.mock.calls[0]?.[5]);
        } finally {
            await reopened.unmount();
        }
    });

    it.each(['unknown before sticker', 'unknown after sticker', 'accepted after sticker'] as const)(
        'reopens a root comment and keeps its destination when the answer is %s', async answer => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const thread: DesignCommentThread = {
            id: 'wave-thread', frameId, nodeId: layerId, where: 'Pricing', resolved: false,
            parent: { messageId: 'wave-message' }, messages: [],
        };
        type DraftValue = Extract<Parameters<PluginUiHostApi['deviceState']>[0], { operation: 'update' }>['initial'];
        const drafts = new Map<string, DraftValue>();
        const request: NonNullable<PluginUiHostApi['deviceState']> = async mutation => {
            if (mutation.operation === 'update') drafts.set(mutation.key, { ...(drafts.get(mutation.key) ?? mutation.initial), ...mutation.set });
            return { status: 'ready', value: drafts.get(mutation.key) ?? null };
        };
        const first = Promise.withResolvers<{ accepted: boolean; outcomeUnknown?: true }>();
        const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>()
            .mockImplementationOnce(() => first.promise)
            .mockResolvedValueOnce({ accepted: true, threadId: thread.id })
            .mockResolvedValueOnce({ accepted: true });
        const props = { work, chrome: 'touch' as const, initialFeedback: { frameId, layerId, audience: 'discussion' as const },
            comments: [thread], onComment, commentDraftDevice: { request, key: 'pricing-draft' },
            expressionHost: { openExpressionPicker: async () => ({ kind: 'compose' as const, delivery: 'send' as const, choice: refusedMedia[0] }) } };
        const editor = await mount(props);
        try {
            await writeNote(editor.container.querySelector('.dce-thread')!, 'Retry this root.');
            await act(async () => editor.button('Post comment')!.click());
            expect(onComment.mock.calls[0]?.[2]).toBeNull();
            if (answer === 'unknown before sticker') {
                await act(async () => first.resolve({ accepted: false, outcomeUnknown: true }));
            }
        } finally {
            await editor.unmount();
        }
        const reopened = await mount(props);
        try {
            expect(reopened.container.querySelector('textarea')?.value).toBe('Retry this root.');
            await act(async () => reopened.button('Add expression')!.click());
            expect(onComment.mock.calls[1]?.[1]).toMatchObject({ text: '', expressions: [refusedMedia[0]] });
            if (answer === 'unknown after sticker') {
                await act(async () => first.resolve({ accepted: false, outcomeUnknown: true }));
            } else if (answer === 'accepted after sticker') {
                await act(async () => first.resolve({ accepted: true }));
            }
            expect(reopened.container.querySelector('textarea')?.value).toBe('');
        } finally {
            await reopened.unmount();
        }
        const root = await mount(props);
        onTestFinished(root.unmount);
        if (answer === 'accepted after sticker') {
            expect(root.container.querySelector('textarea')?.value).toBe('');
            expect(root.button('Post comment')?.disabled).toBe(true);
        } else {
            expect(root.container.querySelector('textarea')?.value).toBe('Retry this root.');
            await act(async () => root.button('Post comment')!.click());
            expect(onComment.mock.calls[2]).toEqual(onComment.mock.calls[0]);
        }
    });

    it('addresses the first note of someone who can only look to the design, and leaves the agent as their other choice', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const onComment = vi.fn(async () => ({ accepted: true }));
        const onAskAgent = vi.fn();
        const thread: DesignCommentThread = {
            id: 't1', frameId: 'pricing-page', nodeId: cta, where: 'Pricing › Start a Team', resolved: false, parent: { messageId: 'm1' },
            messages: [{ id: 'm1', author: { name: 'Jules Ortega', initials: 'JO', color: '#E0862D', agent: false, relation: 'Friend' }, text: 'Can this carry more contrast?', at: '10:14' }],
        };
        const editor = await mount({ work, comments: [thread], onComment, onAskAgent, canEdit: false, initialSelection: null });
        await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        await writeNote(editor.container.querySelector('.dce-thread')!, 'Yes please.');
        await act(async () => editor.button('Send')!.click());
        expect(onComment).toHaveBeenCalledWith({ frameId: 'pricing-page', nodeId: cta }, 'Yes please.', { messageId: 'm1' }, undefined, undefined, expect.any(String));
        expect(onAskAgent).not.toHaveBeenCalled();
        await editor.unmount();

        // Ask agent, on a phone, still asks the agent.
        const phone = await mount({ work, chrome: 'touch', onComment, onAskAgent, canEdit: false, initialSelection: { frameId: 'pricing-page', layerId: cta } });
        await act(async () => phone.button('Ask agent')!.click());
        await writeNote(phone.container.querySelector('.dce-thread')!, 'Try a darker one.');
        await act(async () => phone.button('Send')!.click());
        expect(onAskAgent).toHaveBeenCalledWith({ frameId: 'pricing-page', nodeId: cta }, 'Try a darker one.', null);
        await phone.unmount();
    });

    it('sends fresh viewer feedback to the Session unless the viewer explicitly chooses a shared comment', async () => {
        const work = createPricingWork();
        const feedback = { frameId: 'pricing-page', layerId: layerIdByName(work, 'pricing-page', 'Start a Team') };
        const target = { frameId: feedback.frameId, nodeId: feedback.layerId };
        const onAskAgent = vi.fn(async () => ({ accepted: true }));
        const onComment = vi.fn(async () => ({ accepted: true }));
        const open = () => mount({ work, chrome: 'details', readOnly: true, canEdit: false,
            initialFeedback: feedback, onAskAgent, onComment, tellsThisSession: true });
        const first = await open();
        await writeNote(first.container.querySelector('.dce-thread')!, 'Which colour works better?');
        await act(async () => first.button('Send')!.click());
        expect(onAskAgent).toHaveBeenCalledExactlyOnceWith(target, 'Which colour works better?', null);
        expect(onComment).not.toHaveBeenCalled();
        await first.unmount();

        const shared = await open();
        await act(async () => shared.button('Comment on design')!.click());
        await writeNote(shared.container.querySelector('.dce-thread')!, 'Leave this here for the team.');
        await act(async () => shared.button('Send')!.click());
        expect(onComment).toHaveBeenCalledExactlyOnceWith(target, 'Leave this here for the team.', null, undefined, undefined, expect.any(String));
        expect(onAskAgent).toHaveBeenCalledOnce();
        await shared.unmount();
    });

    it('shows the pushed room without the viewer, and nobody once access is withdrawn', () => {
        const snapshot = { state: 'active' as const, viewers: [{ account: account('me', 'Lee Brun'), typing: false }, { account: account('mt', 'Mika Tanaka'), typing: true }] };
        expect(designPresenceViewers(snapshot, 'me').map((viewer) => [viewer.name, viewer.initials, viewer.typing])).toEqual([['Mika Tanaka', 'MT', true]]);
        expect(designPresenceViewers({ ...snapshot, state: 'withdrawn' }, 'me')).toEqual([]);
        expect(designPresenceViewers(null, 'me')).toEqual([]);
    });

    it('pins a thread on its layer; the pin opens the thread, and telling the agent or replying carries the thread parent', async () => {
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
        // The thread as it stands goes to the agent; a reply is the person's explicit other choice.
        await act(async () => editor.button('Send')!.click());
        expect(onAskAgent).toHaveBeenCalledWith({ frameId: 'pricing-page', nodeId: cta }, '', { messageId: 'm1' });
        await act(async () => editor.button('Comment on design')!.click());
        await writeNote(popover, 'Agreed, raise it.');
        await act(async () => editor.button('Send')!.click());
        expect(onComment).toHaveBeenCalledWith({ frameId: 'pricing-page', nodeId: cta }, 'Agreed, raise it.', { messageId: 'm1' }, undefined, undefined, expect.any(String));
        expect(onAskAgent).toHaveBeenCalledOnce();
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
        await act(async () => editor.button('Send')!.click());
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

    it('lets a person review a second arrival without changing what the first Accept would do', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const baseRevision = { headerVersion: 1, bodyVersion: 14 };
        const first: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, target: proposalTarget(work), proposer: "Ari's agent", frameTitle: 'Pricing', source: 'From a comment',
            currentRevision: baseRevision,
            operations: [{ op: 'set_styles', nodeId: cta, styles: { background: '#FFFFFF' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Start a trial' }],
        };
        const second: DesignProposalReviewItem = {
            ...first, id: 'p2', ref: { ...proposalRef, messageId: 'p2' }, proposer: "Jules's agent",
            operations: [{ op: 'set_styles', nodeId: cta, styles: { background: '#2D4A3E' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'See pricing' }],
        };
        const onDecideProposal = vi.fn();
        const onAskForAnotherChange = vi.fn(async () => ({ accepted: true }));
        const editor = await mount({ work, proposals: [first], canEdit: true, onAskForAnotherChange, onDecideProposal });
        onTestFinished(editor.unmount);
        await act(async () => editor.button('proposed a change')!.click());
        await act(async () => editor.button('Ask for another change')!.click());
        await writeNote(editor.container.querySelector('.dce-propview')!, 'Try a pricing link instead.');
        await act(async () => editor.button('Send')!.click());
        expect(onAskForAnotherChange).toHaveBeenCalledWith(first, 'Try a pricing link instead.');

        await editor.update({ proposals: [second, first] });
        expect(editor.container.querySelector('.dce-propchanges')?.textContent).toContain('Start a trial');
        const openSecond = editor.button("Jules's agent proposed a change");
        expect(openSecond).toBeDefined();
        await act(async () => openSecond!.click());
        expect(editor.container.querySelector('.dce-propchanges')?.textContent).toContain('See pricing');
        await act(async () => editor.button('Accept')!.click());
        expect(onDecideProposal.mock.calls).toEqual([[second, 'accept']]);
    });

    it('reviews a proposal side by side; only an editor can decide, and a stale proposal cannot be accepted', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, target: proposalTarget(work), proposer: "Ari's agent", frameTitle: 'Pricing', source: "From Jules's comment",
            currentRevision: { headerVersion: 1, bodyVersion: 14 }, operations: [{ op: 'set_styles', nodeId: cta, styles: { background: '#FFFFFF' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Contrast 2.1 → 4.8 : 1' }],
        };
        expect(designProposedFrame(work, proposal)?.frames['pricing-page']?.layerTree.nodes[cta]).toMatchObject({ styles: { background: '#FFFFFF' } });
        const onDecideProposal = vi.fn();
        const editor = await mount({ work, proposals: [proposal], canEdit: true, onDecideProposal, initialSelection: null });
        await act(async () => editor.button('proposed a change')!.click());
        expect(editor.container.querySelectorAll('[data-testid="design-comparison"] [role=figure]')).toHaveLength(2);
        expect(editor.container.querySelector('.dce-propchanges')?.textContent).toContain('Contrast 2.1 → 4.8 : 1');
        await act(async () => editor.button('Slider')!.click());
        expect(editor.container.querySelector('[role=slider]')).not.toBeNull();
        await act(async () => editor.button('Accept')!.click());
        expect(onDecideProposal).toHaveBeenCalledWith(proposal, 'accept');
        await editor.unmount();

        // Only the design's title changed since: the drawing the change was made for is the one on screen.
        const renamed = await mount({ work, proposals: [{ ...proposal, currentRevision: { headerVersion: 2, bodyVersion: 14 } }], canEdit: true, onDecideProposal, initialSelection: null });
        await act(async () => renamed.button('proposed a change')!.click());
        expect(renamed.container.querySelectorAll('[data-testid="design-comparison"] [role=figure]')).toHaveLength(2);
        expect(renamed.button('Accept')).toBeDefined();
        await renamed.unmount();

        const stale = await mount({ work, proposals: [{ ...proposal, currentRevision: { headerVersion: 1, bodyVersion: 15 } }], canEdit: true, onDecideProposal, onComment: vi.fn(), initialSelection: null,
            comments: [{ id: 'thread', frameId: 'pricing-page', nodeId: cta, where: 'Pricing', resolved: false, messages: [], parent: null }] });
        await act(async () => stale.button('proposed a change')!.click());
        expect(stale.container.querySelector('.dce-propfoot .warn')?.textContent).toContain('the design is now at 15');
        expect(stale.container.querySelectorAll('[data-testid="design-comparison"] [role=figure]')).toHaveLength(0);
        expect(stale.button('Accept')).toBeUndefined();
        expect(stale.button("Ask Ari's agent to update it")).toBeDefined();
        await stale.unmount();

        const viewer = await mount({ work, proposals: [proposal], canEdit: false, onDecideProposal, initialSelection: null });
        await act(async () => viewer.button('proposed a change')!.click());
        expect(viewer.button('Accept')).toBeUndefined();
        expect(viewer.button('Decline')).toBeUndefined();
        await viewer.unmount();
    });

    it.each(['named', 'chip'] as const)('draws the %s proposal in the addressed frame context', async entry => {
        const work = createPricingWork();
        const frame = work.frames.checkout!;
        const text = Object.entries(frame.layerTree.nodes).find(([, node]) => node.kind === 'text')?.[0];
        if (!text) throw new Error('Expected checkout text');
        if (entry === 'named') frame.modeId = 'dark';
        else delete frame.viewportId;
        const proposal: DesignProposalReviewItem = {
            id: 'context', ref: proposalRef, proposer: 'Agent', frameTitle: 'Checkout', source: 'Refinement', changes: [],
            target: { ...proposalTarget(work), frameId: 'checkout', frameRevision: frame.frameRevision, nodeId: text, modeId: 'dark', viewportId: 'mobile' },
            currentRevision: { headerVersion: 1, bodyVersion: 14 },
            operations: [{ op: 'set_text', nodeId: text, text: 'Checkout with a card' }],
        };
        const editor = await mount({ work, proposals: [proposal], initialSelection: null,
            ...(entry === 'named' ? { initialProposalId: proposal.id } : {}) });
        onTestFinished(editor.unmount);
        if (entry === 'chip') await act(async () => editor.button('proposed a change')!.click());
        const drawings = [...editor.container.querySelectorAll('[data-testid="design-comparison"] .dpc-host')].map(host =>
            host.shadowRoot?.querySelector<HTMLElement>('[data-sc-frame]'));
        expect(drawings.map(root => root?.style.getPropertyValue('--sc-background'))).toEqual(['#141A17', '#141A17']);
        expect(drawings.map(root => root?.style.width)).toEqual(['390px', '390px']);
        expect(drawings[0]?.textContent).not.toContain('Checkout with a card');
        expect(drawings[1]?.textContent).toContain('Checkout with a card');
    });

    it('uses the editor’s opened image and font in both proposal drawings', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const frame = work.frames['pricing-page']!;
        work.assets = ['review-brand'];
        frame.layerTree.roots.push('review-logo');
        frame.layerTree.nodes['review-logo'] = { kind: 'element', namespace: 'html', tag: 'img', children: [],
            attributes: { alt: 'Review brand' }, styles: { 'font-family': 'Opened Brand' }, assetId: 'review-brand' };
        const proposal: DesignProposalReviewItem = {
            id: 'media', ref: proposalRef, target: proposalTarget(work), proposer: 'Agent', frameTitle: 'Pricing', source: 'Refinement',
            currentRevision: { headerVersion: 1, bodyVersion: 14 },
            operations: [{ op: 'set_styles', nodeId: cta, styles: { 'font-family': 'Opened Brand' } }], changes: [],
        };
        const image = 'data:image/png;base64,AQ==';
        const font = 'data:font/woff2;base64,AQ==';
        const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
        class BrowserFontFace {
            constructor(readonly family: string, readonly source: string) {}
            async load() { return this; }
        }
        const faces = new Set<BrowserFontFace>();
        Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(faces, { addEventListener() {}, removeEventListener() {} }) });
        vi.stubGlobal('FontFace', BrowserFontFace);
        onTestFinished(() => {
            vi.unstubAllGlobals();
            if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
            else Reflect.deleteProperty(document, 'fonts');
        });
        const editor = await mount({ work, proposals: [proposal], resolveAsset: id => id === 'review-brand' ? image : null,
            fonts: [{ family: 'Opened Brand', url: font }] });
        try {
            await act(async () => editor.button('proposed a change')!.click());
            const logos = [...editor.container.querySelectorAll('[data-testid="design-comparison"] .dpc-host')]
                .map(host => host.shadowRoot?.querySelector<HTMLImageElement>('img[alt="Review brand"]'));
            expect(logos.map(logo => logo?.getAttribute('src'))).toEqual([image, image]);
            expect(logos.map(logo => logo?.style.fontFamily)).toEqual(['Opened Brand', 'Opened Brand']);
            expect([...faces]).toContainEqual(new BrowserFontFace('Opened Brand', `url("${font}")`));
        } finally { await editor.unmount(); }
    });

    it('counts a proposal by the parts it changes, not by its operations', () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const headline = layerIdByName(work, 'pricing-page', 'Headline');
        const changes = designProposalChanges([
            { op: 'set_text', nodeId: cta, text: 'Start a trial' }, { op: 'set_styles', nodeId: headline, styles: { 'font-size': '64px' } },
            { op: 'set_styles', nodeId: cta, styles: { background: '#2D4A3E' } },
        ], work.frames['pricing-page']!, headline);
        expect(changes.map(change => change.nodeId)).toEqual([cta, headline]);
        expect(changes[0]!.detail).toContain('Start a trial');
    });

    it('withholds Accept when the proposal preview fails and restores it when the preview opens', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, target: proposalTarget(work), proposer: 'Agent', frameTitle: 'Pricing', source: 'From a comment',
            currentRevision: { headerVersion: 1, bodyVersion: 14 },
            operations: [{ op: 'duplicate', nodeId: cta, parentId: null }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Duplicate the button' }],
        };
        // The real edit succeeds with the real randomness source before the platform fault is introduced.
        expect(designProposedFrame(work, proposal)).not.toBeNull();
        const onDecideProposal = vi.fn();
        const onAskForAnotherChange = vi.fn();
        const props = { work, proposals: [proposal], canEdit: true, onDecideProposal, onAskForAnotherChange };
        const editor = await mount(props);
        // Randomness is an OS/browser boundary. Keep the scene reducer and proposal preview real.
        const randomUUID = vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => {
            throw new DOMException('The browser random source failed.', 'OperationError');
        });
        try {
            await act(async () => editor.button('proposed a change')!.click());
            expect(editor.container.querySelector('.dce-propview [role="alert"]')?.textContent).toContain('preview is unavailable');
            expect(editor.container.querySelectorAll('.dce-propview .dpc-preview')).toHaveLength(1);
            expect(editor.button('Accept')).toBeUndefined();
            expect(editor.button('Ask for another change')).toBeDefined();
            expect(editor.button('Decline')?.disabled).toBe(false);
            // Nothing to compare: the views are gone with the After they would show.
            expect(editor.button('Slider')).toBeUndefined();
            expect(editor.container.querySelector('.dce-propview [role="slider"]')).toBeNull();
            expect(editor.container.querySelector('[data-testid="design-comparison-slider"]')).toBeNull();
            expect(editor.container.querySelector('[data-testid="design-comparison"]')?.textContent).not.toContain('After');
            await act(async () => editor.button('Decline')!.click());
            expect(onDecideProposal).toHaveBeenCalledWith(proposal, 'decline');
            expect(editor.container.querySelector('[aria-label="Proposal"]')).toBeNull();
        } finally {
            randomUUID.mockRestore();
            await editor.unmount();
        }

        const recovered = await mount(props);
        try {
            await act(async () => recovered.button('proposed a change')!.click());
            expect(recovered.container.querySelectorAll('.dce-propview .dpc-preview')).toHaveLength(2);
            await act(async () => recovered.button('Accept')!.click());
            expect(onDecideProposal).toHaveBeenLastCalledWith(proposal, 'accept');
        } finally {
            await recovered.unmount();
        }
    });

    it('reviews on a phone one drawing at a time, and Escape returns to the proposal chip', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, target: proposalTarget(work), proposer: 'Agent', frameTitle: 'Pricing', source: 'Refinement',
            currentRevision: { headerVersion: 1, bodyVersion: 14 },
            operations: [{ op: 'set_styles', nodeId: cta, styles: { background: '#2D4A3E' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Contrast' }],
        };
        const editor = await mount({ work, chrome: 'touch', proposals: [proposal], canEdit: true, onDecideProposal: vi.fn(), initialSelection: null });
        // The pencil's inks stand where the proposal's note does; it is back when the pencil is put down.
        await act(async () => editor.button('Draw')!.click());
        expect(editor.container.querySelector('.dce-penpill')).not.toBeNull();
        expect(editor.container.querySelector('.dce-propchip')).toBeNull();
        await act(async () => editor.button('Done')!.click());
        await act(async () => editor.button('proposed a change')!.click());
        const review = editor.container.querySelector<HTMLElement>('[aria-label="Proposal"]')!;
        expect(review.contains(document.activeElement)).toBe(true);
        expect(review.querySelector('[role=slider]')).not.toBeNull();
        await act(async () => editor.button('Before')!.click());
        expect(review.querySelectorAll('.dpc-preview')).toHaveLength(1);
        expect(review.querySelector('.dpc-mark')).toBeNull();
        await act(async () => editor.button('After')!.click());
        expect(review.querySelectorAll('.dpc-preview')).toHaveLength(1);
        expect(review.querySelector('.dpc-mark')).not.toBeNull();
        await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        expect(editor.container.querySelector('[aria-label="Proposal"]')).toBeNull();
        expect(document.activeElement).toBe(editor.button('proposed a change'));
        await editor.unmount();
    });

    it('unlocks the group that holds the lock when a proposal changes a part inside it', async () => {
        const base = createPricingWork();
        const cta = layerIdByName(base, 'pricing-page', 'Start a Team');
        const frame = base.frames['pricing-page']!;
        const holder = Object.entries(frame.layerTree.nodes).find(([, node]) => node.kind === 'element' && node.children.includes(cta))![0];
        const work = editDesignWorkLayers(base, 'pricing-page', [{ op: 'set_attributes', nodeId: holder, attributes: { 'data-design-lock': 'full' } }], frame.frameRevision + 1).work;
        const onEdit = vi.fn();
        const editor = await mount({ work, onEdit, canEdit: true, onDecideProposal: vi.fn(), initialSelection: null, proposals: [{
            id: 'p1', ref: proposalRef, target: proposalTarget(work), proposer: 'Agent', frameTitle: 'Pricing', source: 'Refinement',
            currentRevision: { headerVersion: 1, bodyVersion: 14 },
            operations: [{ op: 'set_styles', nodeId: cta, styles: { background: '#2D4A3E' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Contrast' }],
        }] });
        await act(async () => editor.button('proposed a change')!.click());
        expect(editor.button('Accept')).toBeUndefined();
        await act(async () => editor.button('Unlock')!.click());
        expect(onEdit).toHaveBeenCalledWith('pricing-page', [expect.objectContaining({ nodeId: holder })], { allowLocked: true });
        await editor.unmount();
    });

    it('asks for another change in the review, keeping the words until they are delivered', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const revision = { headerVersion: 1, bodyVersion: 4 };
        const proposal: DesignProposalReviewItem = {
            id: 'ask', ref: proposalRef, target: proposalTarget(work, revision), proposer: 'Claude', frameTitle: 'Pricing', source: 'Refinement',
            currentRevision: revision, operations: [{ op: 'set_styles', nodeId: cta, styles: { padding: '24px' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'New padding' }],
        };
        let deliver: (result: { accepted: boolean }) => void = () => {};
        const onAskForAnotherChange = vi.fn(() => new Promise<{ accepted: boolean }>((resolve) => { deliver = resolve; }));
        const editor = await mount({ work, proposals: [proposal], canEdit: true, onDecideProposal: vi.fn(), onAskForAnotherChange });
        await act(async () => editor.button('proposed a change')!.click());
        const review = () => editor.container.querySelector('[aria-label=Proposal]')!;
        await act(async () => editor.button('Ask for another change')!.click());
        expect(document.activeElement).toBe(review().querySelector('textarea'));
        expect(editor.button('Accept')).toBeUndefined();
        expect(editor.button('Send')!.disabled).toBe(true);
        await writeNote(review(), 'Make the header quieter.');
        await act(async () => editor.button('Send')!.click());
        await act(async () => editor.button('Send')!.click());
        expect(onAskForAnotherChange.mock.calls).toEqual([[proposal, 'Make the header quieter.']]);
        await act(async () => deliver({ accepted: false }));
        expect(review().querySelector('textarea')!.value).toBe('Make the header quieter.');
        expect(review().querySelector('[role=alert]')).not.toBeNull();
        await act(async () => editor.button('Send')!.click());
        await act(async () => deliver({ accepted: true }));
        // Delivered: the decision is back, and this proposal can still be accepted.
        expect(review().querySelector('textarea')).toBeNull();
        expect(editor.button('Accept')!.disabled).toBe(false);
        await act(async () => editor.button('Ask for another change')!.click());
        await act(async () => review().querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        expect(review().querySelector('textarea')).toBeNull();
        expect(document.activeElement).toBe(editor.button('Ask for another change'));
        await editor.unmount();
    });

    it('a frozen public preview shows its revision and no live room or pins, and Share is offered only when the host can open it', async () => {
        const work = createPricingWork();
        const thread: DesignCommentThread = { id: 't1', frameId: 'pricing-page', nodeId: layerIdByName(work, 'pricing-page', 'Hero'), where: 'Pricing › Hero', resolved: false, parent: null,
            messages: [{ id: 'm1', author: { name: 'Mika Tanaka', initials: 'MT', color: '#E0567C', agent: false }, text: 'x', at: '10:16' }] };
        const editor = await mount({ work, frozenPreview: { revision: 12 }, comments: [thread], presence: designPresenceViewers({ state: 'active', viewers: [{ account: account('mt', 'Mika Tanaka'), typing: false }] }, null), initialSelection: null });
        expect(editor.container.querySelector('.dce-frozen')?.textContent).toBe('Public preview · version 12');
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
            id: 'p1', ref: proposalRef, target: proposalTarget(work), proposer: 'Agent', frameTitle: 'Pricing', source: 'From a comment',
            currentRevision: { headerVersion: 1, bodyVersion: 14 }, operations: [], changes: [],
        };
        const editor = await mount({ work, proposals: [proposal] });
        try {
            await act(async () => editor.button('proposed a change')!.click());
            await act(async () => editor.button('Slider')!.click());
            const slider = editor.container.querySelector<HTMLElement>('[data-testid="design-comparison-slider"]')!;
            vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 480));
            await act(async () => { pressComparison(slider, 60, 'mousedown'); pressComparison(slider, 65, 'mousemove'); });
            const divider = () => editor.container.querySelector('[role=slider]')?.getAttribute('aria-valuenow');
            expect(divider()).toBe('65');
            await act(async () => editor.button('Side by side')!.click());
            await act(async () => pressComparison(document.body, 20, 'mousemove'));
            await act(async () => editor.button('Slider')!.click());
            expect(divider()).toBe('65');
        } finally {
            await editor.unmount();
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
        const thread: DesignCommentThread = { id: 't1', frameId: 'pricing-page', nodeId: cta, where: 'Pricing › Start a Team', resolved: false, canResolve: true, parent: null,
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
        expect(editor.container.querySelector('.dce-tpill')!.closest('[hidden]')).not.toBeNull();
        await editor.unmount();
    });

    it('numbers each proposed change on the After frame, matching the change list', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const headline = layerIdByName(work, 'pricing-page', 'Headline');
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, target: proposalTarget(work), proposer: "Ari's agent", frameTitle: 'Pricing', source: 'From a comment',
            currentRevision: { headerVersion: 1, bodyVersion: 14 },
            operations: [{ op: 'set_styles', nodeId: cta, styles: { background: '#2D4A3E' } }, { op: 'set_styles', nodeId: headline, styles: { 'font-size': '64px' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Contrast' }, { nodeId: headline, label: 'Headline', detail: 'One line' }],
        };
        const editor = await mount({ work, proposals: [proposal], initialSelection: null });
        await act(async () => editor.button('proposed a change')!.click());
        const [before, after] = [...editor.container.querySelectorAll('[data-testid="design-comparison"] [role=figure]')];
        expect(before!.querySelectorAll('.dpc-mark')).toHaveLength(0);
        expect([...after!.querySelectorAll('.dpc-mark')].map((mark) => mark.textContent)).toEqual(['1', '2']);
        const change = editor.button('Headline');
        expect(change).toBeDefined();
        await act(async () => change!.click());
        expect(change!.getAttribute('aria-pressed')).toBe('true');
        expect([...after!.querySelectorAll('.dpc-mark')].map((mark) => mark.textContent)).toEqual(['2']);
        await act(async () => editor.button('Slider')!.click());
        expect(editor.container.querySelector('[data-testid="design-comparison-after"] .dpc-mark')?.textContent).toBe('2');
        await editor.unmount();
    });

    it('numbers reworded text on the element that draws it, with that element’s other change', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const label = work.frames['pricing-page']!.layerTree.nodes[cta]!;
        const text = label.kind === 'element' ? label.children[0]! : '';
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, target: proposalTarget(work), proposer: "Ari's agent", frameTitle: 'Pricing', source: 'From a comment',
            currentRevision: { headerVersion: 1, bodyVersion: 14 },
            operations: [{ op: 'set_text', nodeId: text, text: 'Try it free' }, { op: 'set_styles', nodeId: cta, styles: { background: '#2D4A3E' } }],
            changes: [{ nodeId: text, label: 'Start a Team', detail: 'Now reads “Try it free”' }, { nodeId: cta, label: 'Start a Team', detail: 'New background' }],
        };
        const editor = await mount({ work, proposals: [proposal], initialSelection: null });
        await act(async () => editor.button('proposed a change')!.click());
        const marks = () => [...editor.container.querySelectorAll('[data-testid="design-comparison"] [role=figure]')[1]!.querySelectorAll('.dpc-mark')].map((mark) => mark.textContent);
        expect(marks()).toEqual(['1, 2']);
        await act(async () => editor.button('Now reads')!.click());
        expect(marks()).toEqual(['1']);
        await editor.unmount();
    });

    it('keeps each change number on the visible After side while the slider covers its ring', async () => {
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const proposal: DesignProposalReviewItem = {
            id: 'p1', ref: proposalRef, target: proposalTarget(work), proposer: "Ari's agent", frameTitle: 'Pricing', source: 'From a comment',
            currentRevision: { headerVersion: 1, bodyVersion: 14 },
            operations: [{ op: 'set_styles', nodeId: cta, styles: { background: '#2D4A3E' } }],
            changes: [{ nodeId: cta, label: 'Start a Team', detail: 'Contrast' }],
        };
        // Layout boundary: a 200 px frame box whose changed layer starts 20 px in.
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.classList.contains('dpc-preview') || this.getAttribute('data-testid') === 'design-comparison-slider') return new DOMRect(0, 0, 200, 480);
            if (this.hasAttribute('data-sc-layer')) return new DOMRect(20, 40, 100, 30);
            return new DOMRect(0, 0, 0, 0);
        });
        const editor = await mount({ work, proposals: [proposal], initialSelection: null });
        try {
            await act(async () => editor.button('proposed a change')!.click());
            await act(async () => editor.button('Slider')!.click());
            const slider = editor.container.querySelector<HTMLElement>('[data-testid="design-comparison-slider"]')!;
            await act(async () => pressComparison(slider, 100));
            // The split sits at 100 px across a ring drawn from 17 to 123 px: its 18 px number, centred on the ring's
            // corner, moves 83 + 9 px right so all of it sits on the uncovered side.
            const badge = slider.querySelector<HTMLElement>('[data-testid="design-comparison-after"] .dpc-mark b')!;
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
            { messageId: 'm1' }, undefined, undefined, expect.any(String),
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
                    publicReview: { name: 'Guest', pin: { frameId: 'pricing-page', nodeId: cta, x: 0.5, y: 0.5 } },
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
