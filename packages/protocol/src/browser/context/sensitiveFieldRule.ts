type BrowserField = Readonly<{
    tag: string;
    type?: string;
    autocomplete?: string;
    name?: string;
    id?: string;
    label?: string;
    editable?: boolean;
    marked: boolean;
}>;

export const browserSensitiveFieldMarkers: readonly string[] = [
    'data-sensitive', 'data-happier-sensitive', 'data-secret', 'data-private',
];

const SENSITIVE_FIELD_TOKEN = /^(?:(?:current|new|old|confirm|repeat|user|login)?pass(?:word|wd|code|phrase)?|(?:totp|otp)(?:code)?|onetime(?:code)?|(?:payment|security|transaction)?pin(?:code)?|(?:creditcard)?(?:cvv|cvc)|(?:client)?secret(?:key)?|(?:auth|access|refresh|session)?token|apikey)\d*$/;

/** Use the same field policy for a projected CDP node and a real page element. */
export function isBrowserSensitiveField({ tag, type, autocomplete, name, id, label, editable, marked }: BrowserField): boolean {
    if (marked || type?.toLowerCase() === 'password') return true;
    if (autocomplete && /(?:^|\s)(?:current-password|new-password|one-time-code|cc-[a-z][a-z0-9-]*)(?=\s|$)/i.test(autocomplete)) return true;
    if (!(editable || tag === 'input' || tag === 'textarea' || tag === 'select') || !(name || id || label)) return false;
    // Split camelCase while keeping common compact field names such as otpcode.
    const identity = `${name ?? ''} ${id ?? ''} ${label ?? ''}`.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    const tokens = identity.toLowerCase().replace(/one[ _-]?time/g, 'onetime')
        .replace(/api[ _-]?key/g, 'apikey').split(/[^a-z0-9]+/);
    return tokens.some(token => SENSITIVE_FIELD_TOKEN.test(token));
}

export function isBrowserSensitiveTextStyle(style: string): boolean {
    return style !== '' && style !== 'none';
}

/** Page adapter shared by serialized active-tab capture and the native presence probe. */
export function isSensitiveElement(element: Element): boolean {
    if (!(element instanceof Element)) return false;
    let marked = false;
    for (let ancestor: Element | null = element; ancestor;
        ancestor = ancestor.parentElement ?? (ancestor.getRootNode?.() as Partial<ShadowRoot> | undefined)?.host ?? null) {
        const target = ancestor;
        if (browserSensitiveFieldMarkers.some(marker => target.hasAttribute(marker))) {
            marked = true;
            break;
        }
    }
    if (isBrowserSensitiveField({
        tag: element.tagName.toLowerCase(),
        type: element.getAttribute('type') ?? undefined,
        autocomplete: element.getAttribute('autocomplete') ?? undefined,
        name: element.getAttribute('name') ?? undefined,
        id: element.getAttribute('id') ?? undefined,
        label: element.getAttribute('aria-label') ?? undefined,
        editable: (element instanceof HTMLElement && element.isContentEditable) || element.getAttribute('role') === 'textbox',
        marked,
    })) return true;

    try {
        const style = window.getComputedStyle(element);
        return isBrowserSensitiveTextStyle(style.getPropertyValue('-webkit-text-security'))
            || isBrowserSensitiveTextStyle(style.getPropertyValue('text-security'));
    } catch {
        // A detached element may no longer have computed style.
        return false;
    }
}

/** Parents are visited before their descendants, including the children of open shadow roots. */
export function* browserCaptureElements(document: Document, documentElements?: Iterable<Element>): Generator<readonly [Element, Element | null]> {
    const roots: Array<Document | ShadowRoot> = [document];
    while (roots.length > 0) {
        const root = roots.pop()!;
        for (const element of (root === document && documentElements ? documentElements : root.querySelectorAll('*'))) {
            if (element.shadowRoot) roots.push(element.shadowRoot);
            const parent = element.parentElement ?? ('host' in root ? root.host : null);
            yield [element, parent];
        }
    }
}
