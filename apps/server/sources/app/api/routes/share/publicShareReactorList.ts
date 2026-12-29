/// <reference lib="dom" />

import { formatExpressionFallbackV1, type MessageReactionV1 } from '@happier-dev/protocol/sharing/public-viewer';
import type { PublicShareGuestCommentReaction, PublicShareGuestReactor } from './publicShareReviewClient';

export function readReactionGlyph(reaction: MessageReactionV1): string {
    return reaction.kind === 'unicode' ? reaction.emoji : formatExpressionFallbackV1(reaction);
}

export function reactorVerificationBadge(person: PublicShareGuestReactor): string | undefined {
    return person.author === 'guest' ? 'Guest (unverified)' : undefined;
}

function monogram(name: string): string {
    return name.split(/\s+/u).filter(Boolean).slice(0, 2).map(word => [...word][0]!.toUpperCase()).join('');
}

/**
 * Who reacted to one comment: every reaction first, then one tab per emoji. It opens on press only, beside the
 * reaction on wide screens and as a sheet on phones, and lists people this guest may already read in the thread.
 */
export function openPublicShareReactorList(host: HTMLElement, input: Readonly<{
    anchor: Element;
    targetId: string;
    reactions: readonly PublicShareGuestCommentReaction[];
    /** The reaction whose tab opens; all of them when absent. */
    selected?: string;
    nameOf(person: PublicShareGuestReactor): string;
    /** Absent when this guest can no longer react. */
    remove?(reaction: PublicShareGuestCommentReaction): void;
    signal: AbortSignal;
}>): void {
    const document = host.ownerDocument;
    const element = <K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string> = {}, text?: string) => {
        const node = document.createElement(tag);
        for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
        if (text !== undefined) node.textContent = text;
        return node;
    };
    const dialog = element('dialog', { 'data-reactor-list': input.targetId, 'aria-label': 'Reactions' });
    const abort = new AbortController();
    const close = () => dialog.close();
    const listen = { signal: abort.signal };

    const people = new Map<string, { person: PublicShareGuestReactor; reactions: PublicShareGuestCommentReaction[] }>();
    for (const reaction of input.reactions) {
        for (const person of reaction.people) {
            // Signed-in people other than the owner arrive without an identity, so each of their reactions is its own row.
            const key = person.author === 'account' ? `account:${people.size}` : person.actorId;
            const row = people.get(key);
            if (row) row.reactions.push(reaction);
            else people.set(key, { person, reactions: [reaction] });
        }
    }
    const rows = [...people.values()].sort((left, right) => Number(right.person.mine) - Number(left.person.mine)).map(({ person, reactions }) => {
        const name = input.nameOf(person);
        const node = element('li', { 'data-reactor': '' });
        const label = element('span', { 'data-reactor-name': '' });
        label.append(element('b', {}, name));
        const badge = reactorVerificationBadge(person);
        if (badge) label.append(element('span', { 'data-guest-badge': '' }, badge));
        const glyphs = element('span', { 'data-reactor-glyphs': '' });
        for (const reaction of reactions) {
            const glyph = readReactionGlyph(reaction.reaction);
            if (!person.mine || !input.remove) { glyphs.append(element('span', {}, glyph)); continue; }
            const remove = element('button', { type: 'button', 'aria-label': `Remove ${glyph}` }, glyph);
            remove.addEventListener('click', () => { close(); input.remove!(reaction); }, listen);
            glyphs.append(remove);
        }
        if (person.mine && input.remove) label.append(element('small', {}, 'Select your reaction to remove it'));
        node.append(element('span', { 'data-reactor-mark': '', 'aria-hidden': 'true' }, monogram(name)), label, glyphs);
        return { node, keys: new Set(reactions.map(reaction => reaction.key)) };
    });

    const tabs = element('div', { role: 'tablist', 'aria-label': 'Reactions' });
    const list = element('ul', { role: 'tabpanel' });
    list.append(...rows.map(row => row.node));
    const total = input.reactions.reduce((sum, reaction) => sum + reaction.count, 0);
    const buttons = [{ key: null, label: 'All', count: total },
        ...input.reactions.map(reaction => ({ key: reaction.key, label: readReactionGlyph(reaction.reaction), count: reaction.count }))]
        .map(({ key, label, count }) => {
            const tab = element('button', { type: 'button', role: 'tab' }, `${label} `);
            tab.append(element('em', {}, String(count)));
            tab.addEventListener('click', () => show(key), listen);
            tabs.append(tab);
            return { key, tab };
        });
    function show(key: string | null) {
        for (const button of buttons) {
            button.tab.setAttribute('aria-selected', String(button.key === key));
            button.tab.tabIndex = button.key === key ? 0 : -1;
        }
        for (const row of rows) row.node.hidden = key !== null && !row.keys.has(key);
    }
    tabs.addEventListener('keydown', event => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (step === 0) return;
        event.preventDefault();
        const at = buttons.findIndex(button => button.tab.tabIndex === 0);
        const next = buttons[(at + step + buttons.length) % buttons.length]!;
        show(next.key);
        next.tab.focus();
    }, listen);
    show(input.selected ?? null);

    dialog.append(tabs, list);
    dialog.addEventListener('click', event => { if (event.target === dialog) close(); }, listen);
    dialog.addEventListener('close', () => { abort.abort(); dialog.remove(); }, { once: true });
    input.signal.addEventListener('abort', close, listen);
    host.append(dialog);
    dialog.showModal();

    const view = document.defaultView;
    const at = input.anchor.getBoundingClientRect();
    // The laid-out size: the box on screen is still scaled down by its opening.
    const size = { width: dialog.offsetWidth, height: dialog.offsetHeight };
    if (!view) return;
    const below = at.bottom + 6;
    dialog.style.setProperty('--x', `${Math.max(8, Math.min(at.left, view.innerWidth - size.width - 8))}px`);
    dialog.style.setProperty('--y', `${below + size.height + 8 <= view.innerHeight ? below : Math.max(8, at.top - size.height - 6)}px`);
}
