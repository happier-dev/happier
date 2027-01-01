import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { resolveTypeScriptCliInvocation } from '../../../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs';

import { describe, expect, it } from 'vitest';

import { BROWSER_ELEMENT_POSITION_RUNTIME, BROWSER_ELEMENT_REFERENCE_RUNTIME, BROWSER_LOCATOR_READERS_RUNTIME, parseLocator, readBrowserElementName, readBrowserElementRole, resolveBrowserLocatorElements, safeBrowserElementReference, type ParsedLocator } from './locators.js';

describe('browser locator grammar', () => {
  it('parses semantic locators and preserves CSS fallbacks', () => {
    expect(parseLocator(' role= Button[name="Sign in"] ')).toEqual({ strategy: 'role', role: 'button', name: 'Sign in' });
    expect(parseLocator("role=link[name='Go next']")).toEqual({ strategy: 'role', role: 'link', name: 'Go next' });
    expect(parseLocator('role=button[name=""]')).toEqual({ strategy: 'role', role: 'button' });
    expect(parseLocator('role=button[name=""][context=""]')).toEqual({ strategy: 'role', role: 'button', name: '', context: '' });
    expect(parseLocator('role=alert')).toEqual({ strategy: 'role', role: 'alert' });
    expect(parseLocator('text="Go next"')).toEqual({ strategy: 'text', text: 'Go next' });
    expect(parseLocator('data-testid=email-field')).toEqual({ strategy: 'testid', testId: 'email-field' });
    expect(parseLocator('testid=email-field')).toEqual({ strategy: 'testid', testId: 'email-field' });
    expect(parseLocator('css=.cta')).toEqual({ strategy: 'css', selector: 'css=.cta' });
    expect(parseLocator(' .cta ')).toEqual({ strategy: 'css', selector: '.cta' });
    expect(parseLocator('role=bad role')).toEqual({ strategy: 'role', role: 'bad role' });
  });
});

describe('browser locator resolution', () => {
  it('resolves structural elements and preserves their identity through serialized execution', () => {
    const button = {
      id: 'continue', tagName: 'BUTTON', textContent: 'Continue', children: [],
      getAttribute(name: string) { return name === 'data-testid' ? 'continue' : null; },
    };
    const page = { querySelectorAll(_selector: string) { return [button]; } };
    for (const input of ['role=button[name="Continue"]', 'text=Continue', 'testid=continue', '#continue']) {
      const locator = parseLocator(input);
      expect(resolveBrowserLocatorElements(locator, page, readBrowserElementName, readBrowserElementRole)).toEqual([button]);
      const serialized = Function('locator', 'page', `${BROWSER_LOCATOR_READERS_RUNTIME} return (${resolveBrowserLocatorElements.toString()})(locator, page, readName, readRole);`);
      expect(serialized(locator, page)).toEqual([button]);
    }
  });

  it('finds a field by the label a person reads, without the text of the controls inside that label', () => {
    const node = (tagName: string, textContent: string, childNodes: unknown[] = [], labels?: unknown[]) =>
      ({ tagName, textContent, childNodes, children: [], labels, getAttribute: () => null });
    const outside = node('INPUT', '', [], [node('LABEL', 'Name', [{ textContent: 'Name' }])]);
    const options = node('SELECT', 'MondayTuesday');
    const wrapped = { ...options, labels: [node('LABEL', 'Day MondayTuesday', [{ textContent: 'Day ' }, options])] };
    const page = { querySelectorAll: (_selector: string) => [outside, wrapped] };
    const serialized = Function('locator', 'page', `${BROWSER_LOCATOR_READERS_RUNTIME} return (${resolveBrowserLocatorElements.toString()})(locator, page, readName, readRole);`);
    for (const find of [(locator: ParsedLocator) => resolveBrowserLocatorElements(locator, page, readBrowserElementName, readBrowserElementRole), (locator: ParsedLocator) => serialized(locator, page)]) {
      expect(find(parseLocator('role=textbox[name="Name"]'))).toEqual([outside]);
      expect(find(parseLocator('role=combobox[name="Day"]'))).toEqual([wrapped]);
    }
  });

  it('never names a field by what somebody typed into it', () => {
    const field = (tagName: string, facts: object = {}, ariaLabel: string | null = null) => ({ tagName, textContent: 'typed text', children: [],
      getAttribute: (name: string) => name === 'aria-label' ? ariaLabel : null, ...facts });
    const serialized = Function('element', `${BROWSER_LOCATOR_READERS_RUNTIME} return readName(element);`);
    for (const read of [readBrowserElementName, serialized]) {
      expect(read(field('TEXTAREA'))).toBe('');
      expect(read(field('SELECT'))).toBe('');
      expect(read(field('DIV', { isContentEditable: true }))).toBe('');
      expect(read(field('TEXTAREA', { placeholder: 'Your message' }))).toBe('Your message');
      expect(read(field('DIV', { isContentEditable: true }, 'Message'))).toBe('Message');
      expect(read(field('DIV', { isContentEditable: false }))).toBe('typed text');
    }
  });

  it('collectBrowserElementReferences avoids per-element document.querySelectorAll scans when a selector is already resolved while preserving read-only fallback', () => {
    type FakeEl = {
      nodeType: number;
      tagName: string;
      id: string;
      textContent: string | null;
      children: FakeEl[];
      childNodes: FakeEl[];
      parentElement: FakeEl | null;
      previousElementSibling: FakeEl | null;
      nextElementSibling: FakeEl | null;
      ownerDocument: { getElementById(id: string): FakeEl | null; querySelectorAll(sel: string): FakeEl[] };
      getAttribute(name: string): string | null;
      matches(selector: string): boolean;
      querySelector(selector: string): FakeEl | null;
    };
    let queryAllCalls = 0;
    let previousSiblingReads = 0;
    const all: FakeEl[] = [];
    const doc = {
      getElementById(id: string) { return all.find(n => n.id === id) ?? null; },
      querySelectorAll(sel: string) {
        queryAllCalls += 1;
        if (sel === '*') return all;
        if (sel.startsWith('#')) {
          const id = sel.slice(1);
          return all.filter(n => n.id === id);
        }
        return [];
      },
    };
    const makeEl = (tag: string, parent: FakeEl | null, opts: { id?: string; text?: string; testId?: string } = {}): FakeEl => {
      const siblings = parent ? parent.children : [];
      const prev = siblings[siblings.length - 1] ?? null;
      const el: FakeEl = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        id: opts.id ?? '',
        textContent: opts.text ?? '',
        children: [],
        childNodes: [],
        parentElement: parent,
        get previousElementSibling() { previousSiblingReads += 1; return prev; },
        nextElementSibling: null,
        ownerDocument: doc,
        getAttribute(name: string) {
          if (name === 'data-testid') return opts.testId ?? null;
          return null;
        },
        matches(selector: string) {
          return selector.split(',').some(part => part.trim().toLowerCase() === tag.toLowerCase());
        },
        querySelector() { return null; },
      };
      if (prev) prev.nextElementSibling = el;
      if (parent) { parent.children.push(el); parent.childNodes.push(el); }
      all.push(el);
      return el;
    };
    const html = makeEl('html', null);
    const body = makeEl('body', html);
    const main = makeEl('main', body);
    const section = makeEl('section', main);
    const form = makeEl('form', section);
    for (let i = 0; i < 20; i += 1) {
      makeEl('button', form, { id: `btn-${i}`, text: `Action ${i}` });
    }
    // Duplicate id negative control: must not claim '#dup', falls back to unique semantic role selector.
    makeEl('button', form, { id: 'dup', text: 'First duplicate' });
    makeEl('button', form, { id: 'dup', text: 'Second duplicate' });
    const run = Function('document', 'window', `
      ${BROWSER_ELEMENT_POSITION_RUNTIME}
      ${BROWSER_ELEMENT_REFERENCE_RUNTIME}
      return collectBrowserElementReferences();
    `) as (d: typeof doc, w: { CSS: { escape: (s: string) => string }; getComputedStyle: () => { visibility: string } }) => Array<{
      selector?: string; position?: string; anchorValue?: string; name?: string; context?: string; role?: string;
    }>;

    const refs = run(doc, { CSS: { escape: (s) => s }, getComputedStyle: () => ({ visibility: 'visible' }) });
    expect(refs).toHaveLength(22);
    expect(refs[0]?.selector).toBe('#btn-0');
    expect(refs[0]?.position).toBe('html:nth-of-type(1) > body:nth-of-type(1) > main:nth-of-type(1) > section:nth-of-type(1) > form:nth-of-type(1) > button:nth-of-type(1)');
    expect(refs[20]?.selector).toBe('role=button[name="First duplicate"][context=""]');
    expect(refs[21]?.selector).toBe('role=button[name="Second duplicate"][context=""]');
    // Redaction fallback still emits a valid tag+index-only read-only position when selector is rejected.
    expect(safeBrowserElementReference(refs[0]!, () => false)).toBe(`read-only=${refs[0]!.position}`);
    // Only the initial document.querySelectorAll('*') scan should run — zero per-element uniqueness scans.
    expect(queryAllCalls).toBe(1);
    expect(previousSiblingReads).toBeLessThanOrEqual(refs.length);
  });

  it('compiles strict non-DOM structural callers and retains real DOM element subtypes', async () => {
    const protocolRoot = resolve(import.meta.dirname, '../../..');
    const repositoryRoot = resolve(protocolRoot, '../..');
    const scratch = await mkdtemp(join(protocolRoot, '.tmp.locator-types-'));
    const prelude = `
      import { readBrowserElementName, readBrowserElementRole, resolveBrowserLocatorElements } from '../src/browser/automation/locators.js';
      type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
      type Expect<T extends true> = T;
    `;
    try {
      for (const [profile, lib, consumer] of [
        ['structural', ['ES2022'], `
          type Item = Readonly<{
            id: string; tagName: string; textContent: string | null;
            children: ArrayLike<Item>; getAttribute(name: string): string | null;
          }>;
          declare const page: { querySelectorAll(selector: string): ArrayLike<Item> };
          const items = resolveBrowserLocatorElements({ strategy: 'text', text: 'Continue' }, page, readBrowserElementName, readBrowserElementRole);
          type InferredItems = Expect<Equal<typeof items, Item[]>>;
          const id: string = items[0].id;
        `],
        ['dom', ['ES2022', 'DOM'], `
          declare const page: Document;
          const elements = resolveBrowserLocatorElements({ strategy: 'css', selector: '*' }, page, readBrowserElementName, readBrowserElementRole);
          type InferredElements = Expect<Equal<typeof elements, Element[]>>;
          const buttonPage = { querySelectorAll(selector: string) { return page.querySelectorAll<HTMLButtonElement>(selector); } };
          const buttons = resolveBrowserLocatorElements({ strategy: 'css', selector: 'button' }, buttonPage, readBrowserElementName, readBrowserElementRole);
          type InferredButtons = Expect<Equal<typeof buttons, HTMLButtonElement[]>>;
          const disabled: boolean = buttons[0].disabled;
        `],
      ] as const) {
        await writeFile(join(scratch, `${profile}.ts`), prelude + consumer);
        const config = join(scratch, `${profile}.json`);
        await writeFile(config, JSON.stringify({
          compilerOptions: {
            target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler',
            lib, strict: true, skipLibCheck: false, types: [], noEmit: true,
          },
          files: [`./${profile}.ts`],
        }));
        // This fixture imports only the standalone locator module. Use the canonical
        // compiler selection without preparing workspace declarations for it.
        const args = ['-p', config, '--pretty', 'false'];
        const invocation = resolveTypeScriptCliInvocation({ args, workspaceDir: repositoryRoot });
        const result = spawnSync(invocation.command, [
          ...invocation.argsPrefix, ...args, ...(invocation.argsSuffix ?? []), ...(invocation.compilerThreadArgs ?? []),
        ], { cwd: repositoryRoot, encoding: 'utf8', env: { ...process.env, ...invocation.compilerThreadEnv } });
        expect(result.status, `${profile}: ${result.stdout}\n${result.stderr}`).toBe(0);
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }, 60_000);
});
