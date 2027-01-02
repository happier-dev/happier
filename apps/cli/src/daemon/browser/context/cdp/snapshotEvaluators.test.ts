// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseLocator } from '@happier-dev/protocol/browser/automation/locators';
import { synthesizeLocatorElementsExpression } from '../../automation/locators';
import { describe, expect, it } from 'vitest';
import { interactiveElementsExpression, parseAxNodes, parseInteractiveElements } from './snapshotEvaluators';
import { readSnapshotMasking, snapshotTextMasker } from './snapshotMasking';
import { createSnapshotMaskingFixture } from './snapshotMasking.testkit';

// Vitest installs these JSDOM globals for this file. Keep their types local to the fixture.
interface FixtureElement {
  innerHTML: string;
  after(element: FixtureElement): void;
  querySelector(selector: string): FixtureElement | null;
}

declare const document: { implementation: { createHTMLDocument(): {
  body: FixtureElement;
  querySelector(selector: string): FixtureElement | null;
  querySelectorAll(selector: string): Iterable<FixtureElement>;
} } };
declare const window: { CSS?: { escape(value: string): string } };

describe('CDP editable AX values', () => {
  it('excludes secret fields and omits values without DOM evidence', () => {
    const tree = { nodes: [1, 2, 3].map(id => ({ backendDOMNodeId: id, role: { value: 'textbox' },
      value: { value: `field-${id}` }, properties: [{ name: 'editable', value: { value: 'plaintext' } }],
    })) };
    const masking = readSnapshotMasking(createSnapshotMaskingFixture([
      { backendNodeId: 1, type: 'PASSWORD', value: 'field-1' },
      { backendNodeId: 2, autocomplete: 'one-time-code', value: 'field-2' },
      { backendNodeId: 3, nodeName: 'TEXTAREA', value: 'field-3' },
    ]));
    expect(parseAxNodes(tree, masking).nodes).toEqual([
      { role: 'textbox' }, { role: 'textbox' }, { role: 'textbox', value: 'field-3' },
    ]);
    const unavailable = parseAxNodes(tree);
    expect(unavailable.nodes).toEqual([
      { role: 'textbox' }, { role: 'textbox' }, { role: 'textbox' },
    ]);
    expect(unavailable.truncated).toBe(true);
  });

  it('omits CSS-masked editable values using census node identities', () => {
    const masking = readSnapshotMasking(createSnapshotMaskingFixture([{ backendNodeId: 7,
      type: 'text', security: 'disc', value: 'css-secret' }]));
    expect(parseAxNodes({ nodes: [{ backendDOMNodeId: 7, role: { value: 'textbox' },
      properties: [{ name: 'editable', value: { value: 'plaintext' } }], value: { value: 'css-secret' },
    }] }, masking).nodes).toEqual([{ role: 'textbox' }]);
  });

  it('preserves ordinary whitespace while masking CSS-sensitive text', () => {
    const mask = snapshotTextMasker(readSnapshotMasking(createSnapshotMaskingFixture([
      { security: 'disc', text: true, value: ' ' }, { security: 'disc', text: true, value: '1234' },
    ])));
    expect(mask('Public page 1234 content')).toBe('Public page [MASKED] content');
    expect(mask('body > button')).toBe('body > button');
  });
});

const unmasked = (value: string) => value;

describe('CDP interactive element extraction', () => {
  it('runs the expression serialized by the daemon source loader in the page', () => {
    const loader = resolve('../../packages/cli-common/registerSourceRuntime.mjs');
    const moduleUrl = pathToFileURL(resolve('src/daemon/browser/context/cdp/snapshotEvaluators.ts')).href;
    const expression = execFileSync(process.execPath, ['--conditions=happier-source', '--import', loader,
      '--input-type=module', '-e', `import { interactiveElementsExpression } from ${JSON.stringify(moduleUrl)};
        process.stdout.write(interactiveElementsExpression());`], { encoding: 'utf8' });
    const page = document.implementation.createHTMLDocument();
    page.body.innerHTML = '<table><tr><td>Production</td><td><button>Retry</button></td></tr>'
      + '<tr><td>Staging</td><td><button>Retry</button></td></tr></table>';
    const entries = Function('document', 'window', `return ${expression}`)(page, window);
    expect(entries.map((entry: { context: string }) => entry.context)).toEqual(['Production Retry', 'Staging Retry']);
  });

  it('refuses the only control of a row once another row has taken its place in an identified table', () => {
    const page = document.implementation.createHTMLDocument();
    page.body.innerHTML = '<section id="deployments"><ul><li><h3>Production</h3><button>Save</button></li></ul></section>';
    const evaluate = (expression: string) => Function('document', 'window', 'CSS', `return ${expression}`)(page, { CSS: { escape: String } }, null);
    const save = parseInteractiveElements(evaluate(interactiveElementsExpression()), unmasked).elements.find(element => element.name === 'Save')!;
    expect(save.context).toBe('Production');
    page.querySelector('ul')!.innerHTML = '<li><h3>Staging</h3><button>Save</button></li>';
    expect(evaluate(synthesizeLocatorElementsExpression(parseLocator(save.selector)))).toEqual([]);
  });

  it('names repeated controls in unlabelled items by the section around them', () => {
    const page = document.implementation.createHTMLDocument();
    page.body.innerHTML = '<section><h2>Profile</h2><ul><li><button>Save</button></li></ul></section>'
      + '<section><h2>Billing</h2><ul><li><button>Save</button></li></ul></section>';
    const evaluate = (expression: string) => Function('document', 'window', 'CSS', `return ${expression}`)(page, window, window.CSS);
    const elements = parseInteractiveElements(evaluate(interactiveElementsExpression()), unmasked).elements;
    expect(elements.filter(element => element.name === 'Save').map(element => element.selector))
      .toEqual(['role=button[name="Save"][context="Profile"]', 'role=button[name="Save"][context="Billing"]']);
  });

  it('keeps a unique link in an unlabelled list usable by its role and name', () => {
    const page = document.implementation.createHTMLDocument();
    page.body.innerHTML = '<nav><ul><li><a href="/">Home</a></li><li><a href="/docs">Docs</a></li></ul></nav>';
    const evaluate = (expression: string) => Function('document', 'window', 'CSS', `return ${expression}`)(page, window, window.CSS);
    const link = parseInteractiveElements(evaluate(interactiveElementsExpression()), unmasked).elements.find(element => element.name === 'Docs')!;
    expect(link.selector).toBe('role=link[name="Docs"][context=""]');
    expect(evaluate(synthesizeLocatorElementsExpression(parseLocator(link.selector)))).toEqual([page.querySelector('li:last-child a')]);
  });

  it.each(['id', 'data-testid'])('keeps the original named row when a renderer reuses slot %s', anchor => {
    const page = document.implementation.createHTMLDocument();
    const render = (rows: readonly string[]) => {
      page.body.innerHTML = '<table>' + rows.map((row, index) =>
        `<tr><th scope="row">${row}</th><td><label>Replicas<input ${anchor}="replicas-${index}"></label></td></tr>`).join('')
        + '</table><input id="stable" aria-label="Region">';
    };
    const evaluate = (expression: string) => Function('document', 'window', 'CSS', `return ${expression}`)(page, { CSS: { escape: String } }, null);
    render(['Staging', 'Production']);
    const elements = parseInteractiveElements(evaluate(interactiveElementsExpression()), unmasked).elements;
    const staging = elements.find(element => element.context === 'Staging')!;
    const stable = elements.find(element => element.name === 'Region')!;
    expect(stable.selector).toBe('#stable');
    render(['Production', 'Staging']);
    const find = (selector: string) => evaluate(synthesizeLocatorElementsExpression(parseLocator(selector)));
    const [production, reorderedStaging] = page.querySelectorAll('tr input');
    expect(find(anchor === 'id' ? '#replicas-0' : '[data-testid="replicas-0"]')).toEqual([production]);
    expect(find(staging.selector)).toEqual([reorderedStaging]);
    expect(find(stable.selector)).toEqual([page.querySelector('#stable')]);
  });

  it('resolves a repeated control in its original row after the rows swap', () => {
    const page = document.implementation.createHTMLDocument();
    page.body.innerHTML = '<table><tr><th scope="row">Production</th><td><label>Replicas<input value="1"></label></td></tr>'
      + '<tr><th scope="row">Staging</th><td><label>Replicas<input value="3"></label></td></tr></table>';
    const [production, staging] = page.querySelectorAll('tr');
    const evaluate = (expression: string) => Function('document', 'window', 'CSS', `return ${expression}`)(page, window, window.CSS);
    const raw = evaluate(interactiveElementsExpression());
    const locator = parseLocator(parseInteractiveElements(raw, unmasked).elements.find(element => element.context === 'Staging')!.selector);
    staging.after(production);
    expect(evaluate(synthesizeLocatorElementsExpression(locator))).toEqual([staging.querySelector('input')]);
  });

  it.each([
    ['a list without list markup', (row: string, slot: number) => `<div><span>${row}</span><button id="slot-${slot}" data-row="${row}">Edit</button></div>`],
    ['the same without IDs', (row: string) => `<div><p><b>${row}</b></p><p><button data-row="${row}">Edit</button></p></div>`],
    ['controls with names of their own', (row: string, slot: number) => `<div><button id="slot-${slot}" data-row="${row}">Edit ${row}</button></div>`],
    ['rows that differ only in a later cell', (row: string, slot: number) => `<tr><td>Web</td><td><button id="slot-${slot}" data-row="${row}">Edit</button></td><td>${row}</td></tr>`],
  ] as const)('reaches the control that was read after its place is taken: %s', (_name, render) => {
    const page = document.implementation.createHTMLDocument();
    const evaluate = (expression: string) => Function('document', 'window', 'CSS', `return ${expression}`)(page, window, { escape: String });
    const draw = (rows: readonly string[]) => {
      const html = rows.map((row, slot) => render(row, slot)).join('');
      page.body.innerHTML = `<h1>Services</h1>${html.startsWith('<tr') ? `<table>${html}</table>` : `<main>${html}</main>`}`;
    };
    draw(['Staging', 'Production', 'Preview']);
    const read = parseInteractiveElements(evaluate(interactiveElementsExpression()), unmasked).elements.filter(element => element.role === 'button');
    draw(['Preview', 'Production', 'Staging']);
    const reached = read.map(element => (evaluate(synthesizeLocatorElementsExpression(parseLocator(element.selector))) as Element[])
      .map(element => element.getAttribute('data-row')));
    expect(reached).toEqual([['Staging'], ['Production'], ['Preview']]);
  });

  it('keeps an ID where nothing else tells two controls apart, or where it names the control', () => {
    const page = document.implementation.createHTMLDocument();
    page.body.innerHTML = '<div><input id="qty-0" aria-label="Quantity"></div><div><input id="qty-1" aria-label="Quantity"></div>'
      + '<div><span>Production</span><input id="production-replicas" aria-label="Replicas"></div><div><span>Staging</span><input id="staging-replicas" aria-label="Replicas"></div>';
    const evaluate = (expression: string) => Function('document', 'window', 'CSS', `return ${expression}`)(page, window, { escape: String });
    expect(parseInteractiveElements(evaluate(interactiveElementsExpression()), unmasked).elements.map(element => element.selector))
      .toEqual(['#qty-0', '#qty-1', '#production-replicas', '#staging-replicas']);
  });

  it('preserves every valid control and its full accessible name through evaluator and parser', () => {
    const name = 'Accessible label '.repeat(20).trim();
    const nodes = Array.from({ length: 513 }, (_, index) => ({
      id: `element-${index}`, tagName: 'BUTTON', nodeType: 1, textContent: name, parentElement: null,
      matches: (selector: string) => selector !== ':disabled', closest: () => null,
      getAttribute: () => null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
    }));
    const document = { querySelectorAll: (selector: string) => selector.startsWith('#') ? nodes.filter(node => `#${node.id}` === selector) : nodes };
    const raw = Function('document', 'window', 'CSS', `return ${interactiveElementsExpression()};`)(document, { CSS: { escape: String } }, { escape: String });
    const parsed = parseInteractiveElements(raw, unmasked);
    expect(parsed.elements).toHaveLength(513);
    expect(parsed.elements.every(element => element.name === name)).toBe(true);
    expect(parsed.truncated).toBe(false);
  });
  it('preserves complete executable selectors through evaluator and parser', () => {
    const id = 'element-'.repeat(200);
    const name = 'Accessible label '.repeat(12).trim();
    const element = { id, tagName: 'BUTTON', nodeType: 1, textContent: name, matches: (selector: string) => selector !== ':disabled', closest: () => null, getAttribute: () => null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 40, height: 20 }) };
    const document = { querySelectorAll: (selector: string) => selector === `#${id}` ? [element] : [element] };
    const raw = Function('document', 'window', 'CSS', `return ${interactiveElementsExpression()}`)(document, { CSS: { escape: (value: string) => value } }, { escape: (value: string) => value });
    const parsed = parseInteractiveElements(raw, unmasked);
    expect(parsed.elements[0]?.selector).toBe(`#${id}`);
    expect(parsed.elements[0]?.name).toBe(name);
    expect(parsed.truncated).toBe(false);
  });

  it('marks incomplete extraction when a malformed control has no executable selector', () => {
    const parsed = parseInteractiveElements([{ role: 'button', selector: 42, rect: { x: 0, y: 0, width: 1, height: 1 } }], unmasked);
    expect(parsed.elements).toEqual([]);
    expect(parsed.truncated).toBe(true);
  });
});
