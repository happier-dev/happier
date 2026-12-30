import {
    parseLocator, readBrowserElementName, readBrowserElementRole, resolveBrowserLocatorElements,
} from '@happier-dev/protocol/browser/automation/locators';
import { browserSensitiveFieldMarkers, isSensitiveElement } from '@happier-dev/protocol/browser/context/sensitiveFieldRule';

import { pageUrl, resolvePageTarget } from '../../../../../../../packages/visitor-script/src/pageEditDom';
import { pageEditorStyleProperties, type PageEditorListedPart, type PageEditorPartKind, type PageEditorPartReference, type PageEditorPoint } from './types';
import type { PageEditorPreviewReply } from './preview';

type LocatorReference = { role: string; name: string; selector?: string };
export type CollectPagePartReferences = (element: Element, nodes: NodeListOf<Element>) => LocatorReference[];

const protectedDescendants = [
    '[contenteditable]:not([contenteditable="false"])', ...browserSensitiveFieldMarkers.map(marker => `[${marker}]`),
].join(',');
const numberOfSwatches = 7;

function pageEditorPartKind(role: string, tag: string): PageEditorPartKind {
    if (role === 'button') return 'button';
    if (role === 'link' || tag === 'a') return 'link';
    if (role === 'img' || tag === 'img') return 'image';
    if (role === 'form' || tag === 'form') return 'form';
    if (role === 'heading' || /^h[1-6]$/u.test(tag)) return 'heading';
    if (role === 'paragraph' || /^(?:p|span)$/u.test(tag)) return 'text';
    return 'box';
}

function authoredWords(element: Element): string | null {
    if (element.matches('input,textarea')) return element.getAttribute('placeholder');
    if (element.childElementCount || element.matches('select,script,style,template')
        || ('isContentEditable' in element && element.isContentEditable)) return null;
    return element.textContent?.trim() || null;
}

function authoredHeading(parent: Element): string | null {
    const heading = parent.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6,legend)');
    return heading && !isSensitiveElement(heading) ? authoredWords(heading) : null;
}

function address(document: Document, value: string | null): string | null {
    if (!value) return null;
    try {
        return pageUrl(document, value);
    } catch {
        return null;
    }
}

function pageColors(nodes: Iterable<Element>, window: Window): string[] {
    const counts = new Map<string, number>();
    for (const element of nodes) {
        const style = window.getComputedStyle(element);
        if (style.display === 'none' || style.visibility !== 'visible') continue;
        for (const color of [style.color, style.backgroundColor]) {
            if (color && color !== 'transparent' && !/^rgba\(.+,\s*0\)$/u.test(color)) {
                counts.set(color, (counts.get(color) ?? 0) + 1);
            }
        }
    }
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, numberOfSwatches).map(([color]) => color);
}

/** What people press, send or look at; the text between them is not listed. */
const listable = 'a[href],button,summary,input[type="submit"],input[type="button"],[role="button"],[role="link"],form,img,h1,h2,h3,h4,h5,h6,section,article,nav,footer';
const longestListedName = 80;

function hasProtectedContent(element: Element): boolean {
    return ('isContentEditable' in element && element.isContentEditable === true) || !!element.querySelector(protectedDescendants);
}

function listedName(element: Element): string {
    const label = element.getAttribute('aria-label')?.trim();
    if (label || hasProtectedContent(element)) return label ?? '';
    if (element.matches('form,section,article,nav,footer')) return authoredHeading(element) ?? '';
    return readBrowserElementName(element) || element.getAttribute('alt') || '';
}

/** The parts a described one is looked for among. What people typed is never read. */
export function listPageParts(document: Document): Readonly<{ elements: Element[]; parts: PageEditorListedPart[] }> {
    const elements: Element[] = [];
    const parts: PageEditorListedPart[] = [];
    for (const element of document.querySelectorAll(listable)) {
        const { width, height } = element.getBoundingClientRect();
        if (!width || !height || isSensitiveElement(element)) continue;
        const name = listedName(element).replace(/\s+/gu, ' ').trim().slice(0, longestListedName);
        if (!name && !element.matches('form')) continue;
        let under: string | null = null;
        for (let parent = element.parentElement; parent && !under; parent = parent.parentElement) {
            if (parent.matches('section,article,nav,footer,form,main,aside,fieldset')) under = listedName(parent).trim().slice(0, longestListedName) || null;
        }
        elements.push(element);
        parts.push({ kind: pageEditorPartKind(readBrowserElementRole(element), element.tagName.toLowerCase()), name, under });
    }
    return { elements, parts };
}

export function readPagePart(
    document: Document,
    at: PageEditorPoint | Element | undefined,
    collect: CollectPagePartReferences,
    readWithoutEdits: <T>(read: () => T) => T,
    onPicked: (element: Element, rect: { x: number; y: number; width: number; height: number }) => void,
): PageEditorPreviewReply {
    const listed = at && 'tagName' in at ? at : null;
    listed?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const selected = listed ?? (at && 'x' in at ? document.elementFromPoint(at.x, at.y) : null);
    if (!selected || selected.matches('html,body')) return { kind: 'noElement' };
    if (selected.matches('iframe,frame')) return { kind: 'frame' };
    const { x, y, width, height } = selected.getBoundingClientRect();

    // The point and overlay belong to the displayed frame. All authored facts use the same DOM node in Today.
    const reply = readWithoutEdits((): PageEditorPreviewReply => {
        if (!selected.isConnected) return { kind: 'noElement' };
        const window = document.defaultView!;
        const nodes = document.querySelectorAll('*');

        function identify(element: Element) {
            if (isSensitiveElement(element)) return null;
            const authoredLabel = element.getAttribute('aria-label')?.trim() || null;
            const protectedContent = hasProtectedContent(element);
            const identity = collect(element, nodes)[0];
            if (!identity?.selector) return null;
            const locator = parseLocator(identity.selector);
            if (locator.strategy === 'role' && protectedContent && !authoredLabel) return null;
            const tag = element.tagName.toLowerCase();
            const name = authoredLabel ?? (protectedContent ? '' : identity.name);
            const reference: PageEditorPartReference & { target: { kind: 'selector'; selector: string; matchCount: number } } = {
                kind: pageEditorPartKind(identity.role, tag), tag, partName: name || null,
                target: { kind: 'selector', selector: identity.selector, matchCount: 1 },
            };
            return { reference, name, role: identity.role };
        }

        const picked = identify(selected);
        if (!picked) return { kind: 'unavailable' };
        const { reference, role, name } = picked;
        const parents: typeof reference[] = [];
        let nearestParent: Element | null = null;
        for (let parent = selected.parentElement; parent && !parent.matches('html,body'); parent = parent.parentElement) {
            if (!parent.matches('[aria-label],[id],[data-testid],section,fieldset,nav,main,aside,article')) continue;
            const described = identify(parent)?.reference;
            if (!described) continue;
            const partName = parent.getAttribute('aria-label')?.trim()
                || authoredHeading(parent)
                || parent.id || parent.getAttribute('data-testid');
            if (partName) {
                nearestParent ??= parent;
                parents.push({ ...described, partName });
            }
        }

        const groupLocator = { strategy: 'role', role, name } as const;
        const group = name && /^[a-z][\w-]*$/u.test(role)
            ? resolveBrowserLocatorElements(groupLocator, document, readBrowserElementName, readBrowserElementRole)
            : [];
        const allTarget = group.length > 1 && group.includes(selected)
            && group.every(element => element.tagName === selected.tagName && !isSensitiveElement(element))
            ? { kind: 'selector' as const, selector: `role=${role}[name=${JSON.stringify(name)}][context=""]`, matchCount: group.length }
            : undefined;
        const groupTarget = allTarget && typeof resolvePageTarget(document, allTarget) !== 'string' ? allTarget : undefined;
        const peers = group.length > 0 ? group.filter(element => !nearestParent || nearestParent.contains(element))
            : Array.from(selected.parentElement?.children ?? []).filter(element => element.tagName === selected.tagName);
        const ordinal = peers.indexOf(selected) + 1;
        const computed = window.getComputedStyle(selected);

        return { kind: 'picked', part: {
            ...reference,
            words: authoredWords(selected),
            styles: Object.fromEntries(pageEditorStyleProperties.map(property => [property, computed.getPropertyValue(property)])),
            rect: { x, y, width, height },
            fallback: ordinal > 0 ? { ordinal, within: parents[0]?.target.selector ?? null } : null,
            matchCount: reference.target.matchCount,
            parents,
            previous: selected.previousElementSibling ? identify(selected.previousElementSibling)?.reference ?? null : null,
            next: selected.nextElementSibling ? identify(selected.nextElementSibling)?.reference ?? null : null,
            pageColors: pageColors(nodes, window),
            linkAddress: selected.matches('a') ? address(document, selected.getAttribute('href')) : null,
            imageAddress: selected.matches('img') ? address(document, selected.getAttribute('src') || (selected as HTMLImageElement).currentSrc) : null,
            sameParts: groupTarget?.matchCount ?? 1,
            ...(groupTarget ? { allTarget: groupTarget } : {}),
        } };
    });
    if (reply.kind === 'picked') onPicked(selected, reply.part.rect);
    return reply;
}
