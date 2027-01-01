import { buildBrowserElementAtPointExpression } from '@happier-dev/peer-mediation/browser/collector/elements';
import { BROWSER_ELEMENT_POSITION_RUNTIME, BROWSER_ELEMENT_REFERENCE_RUNTIME, parseLocator, readBrowserElementContext, readBrowserElementName, readBrowserElementRole, resolveBrowserLocatorElements } from '@happier-dev/protocol/browser/automation/locators';
import { BrowserDiagnosticsElementPickerResultV1Schema } from '@happier-dev/protocol/browser/diagnostics/v1';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

function pointPick(window: JSDOM['window'], picked: Element, options = { preview: false, includeSiblings: true }) {
    Object.defineProperty(window.document, 'elementFromPoint', { configurable: true, value: () => picked });
    const result: unknown = window.eval(buildBrowserElementAtPointExpression(
        { x: 1, y: 1 }, options.preview, options.includeSiblings,
    ));
    return BrowserDiagnosticsElementPickerResultV1Schema.parse(Object.assign({
        v: 1,
        pickerRequestId: 'picker-request',
        viewId: 'view',
        navigationGeneration: 1,
        tier: 'cdp',
        status: 'selected',
        audited: true,
    }, result));
}

function findByAddress(document: Document, address: string | undefined) {
    return address ? resolveBrowserLocatorElements(
        parseLocator(address), document, readBrowserElementName, readBrowserElementRole, readBrowserElementContext,
    ) : [];
}

it('resolves positions on a large page without returning every same-tag element for each reference', () => {
    const sections = 200;
    const { window } = new JSDOM(`<main>${Array.from({ length: sections }, (_, index) =>
        `<section><h2>Section</h2><button>Distinct ${index}</button><p>More context</p></section>`).join('')}</main>`,
    { runScripts: 'outside-only' });
    try {
        // JSDOM has no layout engine. Keep the style boundary stable and use its real selectors.
        Object.defineProperty(window, 'getComputedStyle', { value: () => ({ visibility: 'visible', display: 'block' }) });
        const document: Document = window.document;
        const query = document.querySelectorAll.bind(document);
        let returnedNodes = 0;
        document.querySelectorAll = ((selector: string) => {
            const found = query(selector);
            returnedNodes += found.length;
            return found;
        }) as typeof document.querySelectorAll;
        const observe = window.eval(`(() => {
            ${BROWSER_ELEMENT_POSITION_RUNTIME}
            ${BROWSER_ELEMENT_REFERENCE_RUNTIME}
            return collectBrowserElementReferences();
        })()`) as Array<{ el: Element; position: string }>;
        expect(observe).toHaveLength(sections * 2);
        for (const reference of observe) {
            expect(Array.from(query(reference.position))).toEqual([reference.el]);
        }
        // Document and section scans plus at most one result per verified position.
        expect(returnedNodes).toBeLessThanOrEqual(sections * 7 + 4);
    } finally {
        window.close();
    }
});

describe('Page Editor picker siblings', () => {
    it('returns immediate same-parent elements with replayable addresses and null at each end', () => {
        const { window } = new JSDOM(`
            <button>Outside before</button>
            <main><button>Previous</button> <!-- whitespace and comments are skipped -->
                <button id="chosen">Picked</button> <a href="/next">Next</a>
            </main>
            <button>Outside after</button>
        `, { runScripts: 'outside-only' });
        try {
            const document = window.document;
            const [previous, picked, next] = document.querySelectorAll('main > *');
            const selection = pointPick(window, picked);
            expect(selection).toMatchObject({ selectorPath: '#chosen', tag: 'button', role: 'button' });
            expect(selection.previous).toMatchObject({ tag: 'button', role: 'button', accessibleName: 'Previous' });
            expect(selection.next).toMatchObject({ tag: 'a', role: 'link', accessibleName: 'Next' });
            expect(findByAddress(document, selection.previous?.selectorPath)).toEqual([previous]);
            expect(findByAddress(document, selection.next?.selectorPath)).toEqual([next]);
            expect(pointPick(window, previous).previous).toBeNull();
            expect(pointPick(window, next).next).toBeNull();
            const annotation = pointPick(window, picked, { preview: false, includeSiblings: false });
            const hover = pointPick(window, picked, { preview: true, includeSiblings: true });
            for (const result of [annotation, hover]) {
                expect(result.previous).toBeUndefined();
                expect(result.next).toBeUndefined();
            }
        } finally {
            window.close();
        }
    });

    it('does not disclose a sensitive sibling or skip past it to a farther element', () => {
        const { window } = new JSDOM(`
            <input type="password" value="secret-value">
            <main><button>Previous</button><button>Picked</button>
                <button aria-label="secret-value"></button><button>Farther</button>
            </main>
        `, { runScripts: 'outside-only' });
        try {
            const [previous, picked] = window.document.querySelectorAll('main > *');
            const selection = pointPick(window, picked);
            expect(findByAddress(window.document, selection.previous?.selectorPath)).toEqual([previous]);
            expect(selection.next).toBeNull();
            expect(JSON.stringify(selection)).not.toContain('secret-value');
        } finally {
            window.close();
        }
    });

    it('replays contextual siblings after reordering rows that reuse position IDs and test IDs', () => {
        const { window } = new JSDOM(`
            <table><tbody>
                <tr><th scope="row">Alpha</th><td><button id="before-0">Before</button>
                    <button>Picked</button><button data-testid="after-0">After</button></td></tr>
                <tr><th scope="row">Beta</th><td><button id="before-1">Before</button>
                    <button>Picked</button><button data-testid="after-1">After</button></td></tr>
            </tbody></table>
        `, { runScripts: 'outside-only' });
        try {
            // These fixed fixture IDs need no transformation. Expose the browser API absent in JSDOM.
            Object.defineProperty(window, 'CSS', { value: { escape: (value: string) => value } });
            const document: Document = window.document;
            const [alpha, beta] = document.querySelectorAll('tr');
            const [previous, picked, next] = alpha.querySelectorAll('button');
            const selection = pointPick(window, picked);

            alpha.parentElement?.insertBefore(beta, alpha);
            for (const [position, row] of Array.from(document.querySelectorAll('tr')).entries()) {
                const [previous, , next] = row.querySelectorAll('button');
                previous.id = `before-${position}`;
                next.setAttribute('data-testid', `after-${position}`);
            }

            expect(findByAddress(document, selection.previous?.selectorPath)).toEqual([previous]);
            expect(findByAddress(document, selection.next?.selectorPath)).toEqual([next]);
        } finally {
            window.close();
        }
    });
});
